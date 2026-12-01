import { z } from "zod";
import {
  EpochOverflowError,
  EpochStateError,
  GRANT_INVALIDATION_TABLE,
  issuesOf,
  parseEpochEvent,
  parseEpochScope,
  type EpochEvent,
  type EpochReading,
  type EpochScope,
  type EpochSource,
  type Epochs,
  type GrantInvalidationRule
} from "./epochs.ts";
import { EpochNumberSchema, IdentifierSchema, compareStrings } from "./identifiers.ts";

/**
 * K5 (WP-MCE0, E09): prosess-lokal epoketeller bak `EpochSource`-porten. `apply(event)` er ATOMISK (validering og overflyt-sjekk skjer før den ene mutasjonen; JS er entråds og
 * metodene har ingen await), `read(scope)` er ren. Tellerne er MONOTONE: ingenting her senker en teller eller fjerner et tilbakekall.
 *
 * Boken evicter aldri noe: en utkastet teller ville senke en epoke og et glemt tilbakekall ville gjøre et dødt grant levende (fail-open). Minnet er avgrenset av antallet virkelige
 * entiteter/brukere/sesjoner/enheter (hver nøkkel er validert og maks 128 tegn). MCE2 bytter boken ut med en varig implementasjon av samme port; `exportState()`/`initial` er
 * persistensgrensesnittet (JSON-sikker, deterministisk).
 */

const KeyedEpochSchema = z.object({ entity_id: IdentifierSchema, epoch: EpochNumberSchema }).strict();
const EmpireEpochSchema = z.object({ empire_id: IdentifierSchema, epoch: EpochNumberSchema }).strict();
const EmpireEntityEpochSchema = z.object({ empire_id: IdentifierSchema, entity_id: IdentifierSchema, epoch: EpochNumberSchema }).strict();
const MembershipEpochSchema = z.object({ user_id: IdentifierSchema, entity_id: IdentifierSchema, epoch: EpochNumberSchema }).strict();
const RiskMarkSchema = z.object({ user_id: IdentifierSchema, at_ms: EpochNumberSchema }).strict();

/** Serialiserbar tilstand (JSON-sikker). Alle lister er sortert og uten duplikater i det `exportState()` leverer; `initial` avviser duplikater. */
export const EpochBookStateSchema = z
  .object({
    seq: EpochNumberSchema,
    policy_global: EpochNumberSchema,
    tier: z.array(KeyedEpochSchema),
    company_lock: z.array(KeyedEpochSchema),
    entity_lifecycle: z.array(KeyedEpochSchema),
    empire_composition: z.array(EmpireEpochSchema),
    empire_entity_removal: z.array(EmpireEntityEpochSchema),
    membership: z.array(MembershipEpochSchema),
    revoked_devices: z.array(IdentifierSchema),
    revoked_sessions: z.array(IdentifierSchema),
    risk_void_before: z.array(RiskMarkSchema),
    finance_restricted: z.array(IdentifierSchema)
  })
  .strict();
export type EpochBookState = z.infer<typeof EpochBookStateSchema>;

export interface EpochBookOptions {
  readonly initial?: EpochBookState;
}

export interface AppliedEpochEvent {
  /** Raden i invalideringstabellen som gjelder hendelsen. */
  readonly rule: GrantInvalidationRule;
  /** Løpenummeret etter anvendelsen (teller hver anvendte hendelse). */
  readonly seq: number;
}

function checkedAdd(total: number, addend: number): number {
  if (total > Number.MAX_SAFE_INTEGER - addend) throw new EpochOverflowError("epoch_sum_overflow");
  return total + addend;
}

/** Tellere per nøkkel. Bump kaster FØR noe endres hvis telleren ikke kan økes eksakt. */
class Counters {
  private readonly values = new Map<string, number>();

  value(key: string): number {
    return this.values.get(key) ?? 0;
  }

  bump(key: string): void {
    const current = this.value(key);
    if (current >= Number.MAX_SAFE_INTEGER) throw new EpochOverflowError("epoch_counter_overflow");
    this.values.set(key, current + 1);
  }

  load(key: string, epoch: number, label: string): void {
    if (this.values.has(key)) throw new EpochStateError("duplicate_state_entry", [label]);
    this.values.set(key, epoch);
  }

  sum(keys: readonly string[], seed = 0): number {
    let total = seed;
    for (const key of keys) total = checkedAdd(total, this.value(key));
    return total;
  }

  rows(): Array<{ key: string; epoch: number }> {
    return [...this.values].map(([key, epoch]) => ({ key, epoch })).sort((a, b) => compareStrings(a.key, b.key));
  }
}

/**
 * Tellere per ORDNET PAR (første, andre) som NESTEDE kart: to ulike par kan aldri kollidere, uansett hvilke tegn delene har (ingen sammensatt strengnøkkel som kan tvetydes).
 */
class PairCounters {
  private readonly outer = new Map<string, Map<string, number>>();

  value(first: string, second: string): number {
    return this.outer.get(first)?.get(second) ?? 0;
  }

  bump(first: string, second: string): void {
    const current = this.value(first, second);
    if (current >= Number.MAX_SAFE_INTEGER) throw new EpochOverflowError("epoch_counter_overflow");
    let inner = this.outer.get(first);
    if (inner === undefined) {
      inner = new Map<string, number>();
      this.outer.set(first, inner);
    }
    inner.set(second, current + 1);
  }

  load(first: string, second: string, epoch: number, label: string): void {
    let inner = this.outer.get(first);
    if (inner === undefined) {
      inner = new Map<string, number>();
      this.outer.set(first, inner);
    }
    if (inner.has(second)) throw new EpochStateError("duplicate_state_entry", [label]);
    inner.set(second, epoch);
  }

  /** Summen over `second`-verdiene for en fast `first`. */
  sum(first: string, seconds: readonly string[], seed = 0): number {
    let total = seed;
    for (const second of seconds) total = checkedAdd(total, this.value(first, second));
    return total;
  }

  rows(): Array<{ first: string; second: string; epoch: number }> {
    const out: Array<{ first: string; second: string; epoch: number }> = [];
    for (const [first, inner] of this.outer) for (const [second, epoch] of inner) out.push({ first, second, epoch });
    return out.sort((a, b) => compareStrings(a.first, b.first) || compareStrings(a.second, b.second));
  }
}

function loadSet(target: Set<string>, values: readonly string[], label: string): void {
  for (const value of values) {
    if (target.has(value)) throw new EpochStateError("duplicate_state_entry", [label]);
    target.add(value);
  }
}

export class EpochBook implements EpochSource {
  private seq = 0;
  private policyGlobal = 0;
  private readonly tier = new Counters();
  private readonly companyLock = new Counters();
  private readonly entityLifecycle = new Counters();
  private readonly empireComposition = new Counters();
  private readonly empireEntityRemoval = new PairCounters();
  private readonly membership = new PairCounters();
  private readonly revokedDevices = new Set<string>();
  private readonly revokedSessions = new Set<string>();
  private readonly riskVoidBefore = new Map<string, number>();
  private readonly financeRestricted = new Set<string>();

  constructor(options: EpochBookOptions = {}) {
    if (options.initial !== undefined) this.restore(options.initial);
  }

  private restore(initial: unknown): void {
    let parsed: ReturnType<typeof EpochBookStateSchema.safeParse>;
    try {
      parsed = EpochBookStateSchema.safeParse(initial);
    } catch {
      throw new EpochStateError("invalid_epoch_state");
    }
    if (!parsed.success) throw new EpochStateError("invalid_epoch_state", issuesOf(parsed.error));
    const state = parsed.data;
    this.seq = state.seq;
    this.policyGlobal = state.policy_global;
    for (const row of state.tier) this.tier.load(row.entity_id, row.epoch, "tier");
    for (const row of state.company_lock) this.companyLock.load(row.entity_id, row.epoch, "company_lock");
    for (const row of state.entity_lifecycle) this.entityLifecycle.load(row.entity_id, row.epoch, "entity_lifecycle");
    for (const row of state.empire_composition) this.empireComposition.load(row.empire_id, row.epoch, "empire_composition");
    for (const row of state.empire_entity_removal) this.empireEntityRemoval.load(row.empire_id, row.entity_id, row.epoch, "empire_entity_removal");
    for (const row of state.membership) this.membership.load(row.user_id, row.entity_id, row.epoch, "membership");
    loadSet(this.revokedDevices, state.revoked_devices, "revoked_devices");
    loadSet(this.revokedSessions, state.revoked_sessions, "revoked_sessions");
    loadSet(this.financeRestricted, state.finance_restricted, "finance_restricted");
    for (const mark of state.risk_void_before) {
      if (this.riskVoidBefore.has(mark.user_id)) throw new EpochStateError("duplicate_state_entry", ["risk_void_before"]);
      this.riskVoidBefore.set(mark.user_id, mark.at_ms);
    }
  }

  /** Antall anvendte hendelser. */
  get sequence(): number {
    return this.seq;
  }

  /** Bumper/registrerer hendelsen atomisk. Ugyldig hendelse (`EpochEventError`) eller overflyt (`EpochOverflowError`) endrer ingenting. */
  apply(event: EpochEvent): AppliedEpochEvent {
    const parsed = parseEpochEvent(event);
    if (this.seq >= Number.MAX_SAFE_INTEGER) throw new EpochOverflowError("epoch_sequence_overflow");
    switch (parsed.type) {
      case "membership_changed":
        this.membership.bump(parsed.user_id, parsed.entity_id);
        break;
      case "entity_suspended":
      case "entity_removed":
        this.entityLifecycle.bump(parsed.entity_id);
        break;
      case "entity_removed_from_empire":
        this.empireEntityRemoval.bump(parsed.empire_id, parsed.entity_id);
        break;
      case "empire_composition_changed":
        this.empireComposition.bump(parsed.empire_id);
        break;
      case "tier_changed":
        this.tier.bump(parsed.entity_id);
        break;
      case "company_lock_changed":
        this.companyLock.bump(parsed.entity_id);
        break;
      case "security_policy_changed":
        if (this.policyGlobal >= Number.MAX_SAFE_INTEGER) throw new EpochOverflowError("epoch_counter_overflow");
        this.policyGlobal += 1;
        break;
      case "device_revoked":
        this.revokedDevices.add(parsed.device_key_id);
        break;
      case "session_revoked":
        this.revokedSessions.add(parsed.session_id);
        break;
      case "risk_escalated":
        // Monotont: en tidligere risikohendelse senker aldri vannmerket.
        this.riskVoidBefore.set(parsed.user_id, Math.max(this.riskVoidBefore.get(parsed.user_id) ?? 0, parsed.at_ms));
        break;
      case "finance_restricted":
        this.financeRestricted.add(parsed.entity_id);
        break;
    }
    this.seq += 1;
    return Object.freeze({ rule: GRANT_INVALIDATION_TABLE[parsed.type], seq: this.seq });
  }

  /** Gjeldende epoker (summer for nøyaktig scopet) og tilbakekallsfakta. Frosset. En sum som ikke kan representeres eksakt kaster `EpochOverflowError`. */
  read(scope: EpochScope): EpochReading {
    const s = parseEpochScope(scope);
    const epochs: Epochs = Object.freeze({
      membership_epoch: this.membership.sum(s.user_id, s.entity_ids),
      policy_epoch: this.companyLock.sum(s.entity_ids, this.policyGlobal),
      tier_epoch: this.tier.sum(s.entity_ids),
      empire_epoch: this.empireEntityRemoval.sum(s.empire_id, s.entity_ids, this.entityLifecycle.sum(s.entity_ids, this.empireComposition.value(s.empire_id)))
    });
    return Object.freeze({
      epochs,
      device_key_revoked: this.revokedDevices.has(s.device_key_id),
      session_revoked: this.revokedSessions.has(s.session_id),
      risk_void_before_ms: this.riskVoidBefore.get(s.user_id) ?? null,
      restricted_finance_entity_ids: Object.freeze(s.entity_ids.filter((entityId) => this.financeRestricted.has(entityId)).sort(compareStrings))
    });
  }

  /** JSON-sikker, deterministisk tilstand (sorterte lister). `new EpochBook({ initial })` gir identiske avlesninger. */
  exportState(): EpochBookState {
    const keyed = (counters: Counters): Array<{ entity_id: string; epoch: number }> => counters.rows().map((row) => ({ entity_id: row.key, epoch: row.epoch }));
    return {
      seq: this.seq,
      policy_global: this.policyGlobal,
      tier: keyed(this.tier),
      company_lock: keyed(this.companyLock),
      entity_lifecycle: keyed(this.entityLifecycle),
      empire_composition: this.empireComposition.rows().map((row) => ({ empire_id: row.key, epoch: row.epoch })),
      empire_entity_removal: this.empireEntityRemoval.rows().map((row) => ({ empire_id: row.first, entity_id: row.second, epoch: row.epoch })),
      membership: this.membership.rows().map((row) => ({ user_id: row.first, entity_id: row.second, epoch: row.epoch })),
      revoked_devices: [...this.revokedDevices].sort(compareStrings),
      revoked_sessions: [...this.revokedSessions].sort(compareStrings),
      risk_void_before: [...this.riskVoidBefore].map(([user_id, at_ms]) => ({ user_id, at_ms })).sort((a, b) => compareStrings(a.user_id, b.user_id)),
      finance_restricted: [...this.financeRestricted].sort(compareStrings)
    };
  }
}
