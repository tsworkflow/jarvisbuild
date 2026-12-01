import { describe, expect, it } from "vitest";
import {
  EPOCH_EVENT_TYPES,
  EPOCH_NAMES,
  EpochBook,
  EpochEventError,
  EpochOverflowError,
  EpochStateError,
  GRANT_INVALIDATION_TABLE,
  eventInvalidatesGrant,
  invalidatesGrant,
  type EpochEvent,
  type EpochReading,
  type EpochScope,
  type EpochSource,
  type Epochs
} from "../src/index.ts";
import { Rng } from "./support/prng.ts";

const U1 = "user-1";
const U2 = "user-2";
const A = "ent-alpha";
const B = "ent-beta";
const C = "ent-gamma";
const E1 = "empire-1";
const E2 = "empire-2";
const S1 = "sess-1";
const S2 = "sess-2";
const D1 = "dev-key-1";
const D2 = "dev-key-2";

function scope(overrides: Partial<EpochScope> = {}): EpochScope {
  return { user_id: U1, session_id: S1, device_key_id: D1, empire_id: E1, entity_ids: [A, B], ...overrides };
}

const EVENTS: Record<(typeof EPOCH_EVENT_TYPES)[number], EpochEvent> = {
  membership_changed: { type: "membership_changed", user_id: U1, entity_id: A },
  entity_suspended: { type: "entity_suspended", entity_id: A },
  entity_removed: { type: "entity_removed", entity_id: A },
  entity_removed_from_empire: { type: "entity_removed_from_empire", empire_id: E1, entity_id: A },
  empire_composition_changed: { type: "empire_composition_changed", empire_id: E1 },
  tier_changed: { type: "tier_changed", entity_id: A },
  company_lock_changed: { type: "company_lock_changed", entity_id: A },
  security_policy_changed: { type: "security_policy_changed" },
  device_revoked: { type: "device_revoked", device_key_id: D1 },
  session_revoked: { type: "session_revoked", session_id: S1 },
  risk_escalated: { type: "risk_escalated", user_id: U1, at_ms: 5_000 },
  finance_restricted: { type: "finance_restricted", entity_id: A }
};

/** Uavhengig fasit for invalideringstabellen (type -> [invaliderer, modus, hvilke epoker som bumpes, trinnoppgradering]). */
const GOLDEN_TABLE: Record<string, [boolean, string, string[], boolean]> = {
  membership_changed: [true, "epoch_bump", ["membership_epoch"], false],
  entity_suspended: [true, "epoch_bump", ["empire_epoch"], false],
  entity_removed: [true, "epoch_bump", ["empire_epoch"], false],
  entity_removed_from_empire: [true, "epoch_bump", ["empire_epoch"], false],
  empire_composition_changed: [true, "epoch_bump", ["empire_epoch"], false],
  tier_changed: [true, "epoch_bump", ["tier_epoch"], false],
  company_lock_changed: [true, "epoch_bump", ["policy_epoch"], true],
  security_policy_changed: [true, "epoch_bump", ["policy_epoch"], true],
  device_revoked: [true, "immediate_revocation", [], false],
  session_revoked: [true, "immediate_revocation", [], false],
  risk_escalated: [true, "immediate_revocation", [], true],
  finance_restricted: [false, "none", [], true]
};

/** Er et grant med disse epokene/utstedelsestidspunktet fortsatt gyldig mot `reading`? (speiler verifikasjonens avgjørelse) */
function stillValid(reading: EpochReading, grantEpochs: Epochs, issuedAtMs: number): boolean {
  if (reading.device_key_revoked || reading.session_revoked) return false;
  if (reading.risk_void_before_ms !== null && issuedAtMs <= reading.risk_void_before_ms) return false;
  return EPOCH_NAMES.every((name) => reading.epochs[name] === grantEpochs[name]);
}

describe("K5: invalideringstabellen (hendelsestype -> hva som skjer med levende grants)", () => {
  it("dekker nøyaktig de tolv hendelsestypene, og stemmer med den uavhengige fasiten", () => {
    expect([...EPOCH_EVENT_TYPES].sort()).toEqual(Object.keys(GOLDEN_TABLE).sort());
    expect(Object.keys(GRANT_INVALIDATION_TABLE).sort()).toEqual([...EPOCH_EVENT_TYPES].sort());
    for (const type of EPOCH_EVENT_TYPES) {
      const row = GRANT_INVALIDATION_TABLE[type];
      const [invalidates, mode, bumps, stepUp] = GOLDEN_TABLE[type] as [boolean, string, string[], boolean];
      expect(row.invalidates_grants, type).toBe(invalidates);
      expect(row.mode, type).toBe(mode);
      expect([...row.bumps], type).toEqual(bumps);
      expect(row.step_up_required, type).toBe(stepUp);
      expect(row.rationale.length, type).toBeGreaterThan(10);
    }
    expect(Object.isFrozen(GRANT_INVALIDATION_TABLE)).toBe(true);
    expect(Object.isFrozen(GRANT_INVALIDATION_TABLE.tier_changed)).toBe(true);
  });

  it("invalidatesGrant(event) slår opp raden for hendelsestypen og avviser ugyldige hendelser", () => {
    for (const type of EPOCH_EVENT_TYPES) expect(invalidatesGrant(EVENTS[type])).toBe(GRANT_INVALIDATION_TABLE[type]);
    expect(() => invalidatesGrant({ type: "nope" } as never)).toThrow(EpochEventError);
    expect(() => invalidatesGrant({ type: "tier_changed" } as never)).toThrow(EpochEventError);
    expect(() => invalidatesGrant({ type: "tier_changed", entity_id: A, extra: 1 } as never)).toThrow(EpochEventError);
  });

  it("restricted finans ugyldiggjør IKKE grants (navigasjon kan fortsette), men krever step-up for restricted kapabilitet", () => {
    expect(invalidatesGrant(EVENTS.finance_restricted)).toMatchObject({ invalidates_grants: false, mode: "none", step_up_required: true });
  });
});

describe("K5: EpochBook - atomiske, monotone tellere bak EpochSource-porten", () => {
  it("implementerer EpochSource og returnerer frosne avlesninger; nytt bok = alle epoker 0", () => {
    const book = new EpochBook();
    const source: EpochSource = book;
    const reading = source.read(scope()) as EpochReading;
    expect(reading.epochs).toEqual({ membership_epoch: 0, policy_epoch: 0, tier_epoch: 0, empire_epoch: 0 });
    expect(reading).toMatchObject({ device_key_revoked: false, session_revoked: false, risk_void_before_ms: null, restricted_finance_entity_ids: [] });
    expect(Object.isFrozen(reading)).toBe(true);
    expect(Object.isFrozen(reading.epochs)).toBe(true);
  });

  it.each(EPOCH_EVENT_TYPES.map((t) => [t] as const))("hendelsen %s: bumper nøyaktig de epokene tabellen sier, og kun for berørte grants", (type) => {
    const book = new EpochBook();
    const before = book.read(scope());
    const applied = book.apply(EVENTS[type]);
    const after = book.read(scope());
    const row = GRANT_INVALIDATION_TABLE[type];
    expect(applied.rule).toBe(row);
    expect(applied.seq).toBe(1);
    for (const name of EPOCH_NAMES) {
      const bumped = row.bumps.includes(name);
      expect(after.epochs[name] - before.epochs[name], `${type}:${name}`).toBe(bumped ? 1 : 0);
    }
    // Revokasjonsfakta og finans-markeringen.
    expect(after.device_key_revoked).toBe(type === "device_revoked");
    expect(after.session_revoked).toBe(type === "session_revoked");
    expect(after.risk_void_before_ms).toBe(type === "risk_escalated" ? 5_000 : null);
    expect(after.restricted_finance_entity_ids).toEqual(type === "finance_restricted" ? [A] : []);
  });

  it("presisjon: en hendelse berører KUN grants der entitet/bruker/empire/enhet/sesjon stemmer (differensial mot eventInvalidatesGrant)", () => {
    const issuedAtMs = 4_000;
    const scopes: EpochScope[] = [
      scope(),
      scope({ user_id: U2 }),
      scope({ entity_ids: [B, C] }),
      scope({ entity_ids: [A] }),
      scope({ empire_id: E2 }),
      scope({ session_id: S2 }),
      scope({ device_key_id: D2 }),
      scope({ user_id: U2, session_id: S2, device_key_id: D2, empire_id: E2, entity_ids: [C] })
    ];
    const events: EpochEvent[] = [
      ...Object.values(EVENTS),
      { type: "membership_changed", user_id: U2, entity_id: C },
      { type: "entity_removed_from_empire", empire_id: E2, entity_id: C },
      { type: "empire_composition_changed", empire_id: E2 },
      { type: "device_revoked", device_key_id: D2 },
      { type: "session_revoked", session_id: S2 },
      { type: "risk_escalated", user_id: U2, at_ms: 9_999 },
      { type: "risk_escalated", user_id: U1, at_ms: 3_999 },
      { type: "risk_escalated", user_id: U1, at_ms: 4_000 }
    ];
    let invalidated = 0;
    let survived = 0;
    for (const event of events) {
      for (const s of scopes) {
        const book = new EpochBook();
        const before = book.read(s);
        book.apply(event);
        const after = book.read(s);
        const view = { ...s, issued_at_ms: issuedAtMs };
        const predicted = eventInvalidatesGrant(event, view);
        const actuallyDied = stillValid(before, before.epochs, issuedAtMs) && !stillValid(after, before.epochs, issuedAtMs);
        expect(actuallyDied, `${JSON.stringify(event)} mot ${JSON.stringify(s)}`).toBe(predicted);
        if (predicted) invalidated += 1;
        else survived += 1;
      }
    }
    // Begge utfall er faktisk eksersert (testen er ikke vakuøs).
    expect(invalidated).toBeGreaterThan(20);
    expect(survived).toBeGreaterThan(20);
  });

  it("risikohendelse: grants utstedt ved eller før hendelsen ugyldiggjøres, senere grants er upåvirket", () => {
    const book = new EpochBook();
    book.apply({ type: "risk_escalated", user_id: U1, at_ms: 10_000 });
    const reading = book.read(scope());
    expect(stillValid(reading, reading.epochs, 9_999)).toBe(false);
    expect(stillValid(reading, reading.epochs, 10_000)).toBe(false);
    expect(stillValid(reading, reading.epochs, 10_001)).toBe(true);
    expect(book.read(scope({ user_id: U2 })).risk_void_before_ms).toBeNull();
  });

  it("risikovannmerket er monotont: en tidligere risikohendelse senker det aldri", () => {
    const book = new EpochBook();
    book.apply({ type: "risk_escalated", user_id: U1, at_ms: 10_000 });
    book.apply({ type: "risk_escalated", user_id: U1, at_ms: 2_000 });
    expect(book.read(scope()).risk_void_before_ms).toBe(10_000);
    book.apply({ type: "risk_escalated", user_id: U1, at_ms: 20_000 });
    expect(book.read(scope()).risk_void_before_ms).toBe(20_000);
  });

  it("revokasjoner er monotone og idempotente (aldri angret), og sekvensen teller hver anvendt hendelse", () => {
    const book = new EpochBook();
    expect(book.apply(EVENTS.device_revoked).seq).toBe(1);
    expect(book.apply(EVENTS.device_revoked).seq).toBe(2);
    expect(book.read(scope()).device_key_revoked).toBe(true);
    expect(book.read(scope({ device_key_id: D2 })).device_key_revoked).toBe(false);
    expect(book.sequence).toBe(2);
  });

  it("epoker for et grant er SUMMEN av tellerne for entitetene i settet (entitet C påvirker ikke {A,B}; A påvirker {A,B} og {A})", () => {
    const book = new EpochBook();
    book.apply({ type: "tier_changed", entity_id: C });
    expect(book.read(scope({ entity_ids: [A, B] })).epochs.tier_epoch).toBe(0);
    book.apply({ type: "tier_changed", entity_id: A });
    book.apply({ type: "tier_changed", entity_id: B });
    book.apply({ type: "tier_changed", entity_id: A });
    expect(book.read(scope({ entity_ids: [A, B] })).epochs.tier_epoch).toBe(3);
    expect(book.read(scope({ entity_ids: [A] })).epochs.tier_epoch).toBe(2);
    expect(book.read(scope({ entity_ids: [A, B, C] })).epochs.tier_epoch).toBe(4);
  });

  it("policy_epoch = global policy + per-entitet Company Lock; empire_epoch = empire + entitetens livssyklus + fjerning fra DENNE empire", () => {
    const book = new EpochBook();
    book.apply({ type: "security_policy_changed" });
    expect(book.read(scope()).epochs.policy_epoch).toBe(1);
    expect(book.read(scope({ empire_id: E2, entity_ids: [C] })).epochs.policy_epoch).toBe(1);
    book.apply({ type: "company_lock_changed", entity_id: A });
    expect(book.read(scope()).epochs.policy_epoch).toBe(2);
    expect(book.read(scope({ entity_ids: [B] })).epochs.policy_epoch).toBe(1);
    book.apply({ type: "entity_suspended", entity_id: A });
    book.apply({ type: "entity_removed", entity_id: B });
    book.apply({ type: "empire_composition_changed", empire_id: E1 });
    expect(book.read(scope()).epochs.empire_epoch).toBe(3);
    // Fjerning fra en ANNEN empire berører ikke empire 1.
    book.apply({ type: "entity_removed_from_empire", empire_id: E2, entity_id: A });
    expect(book.read(scope()).epochs.empire_epoch).toBe(3);
    // Empire 2 ser entitetenes livssyklus (A, B: 2) og fjerningen av A fra empire 2 (1), men ikke empire 1 sin sammensetning.
    expect(book.read(scope({ empire_id: E2 })).epochs.empire_epoch).toBe(3);
  });

  it("medlemskapsnøkkelen (bruker, entitet) kan ikke kollidere på tvers av feltgrenser", () => {
    const book = new EpochBook();
    book.apply({ type: "membership_changed", user_id: "u-a", entity_id: "b-c" });
    expect(book.read(scope({ user_id: "u-a-b", entity_ids: ["c"] })).epochs.membership_epoch).toBe(0);
    expect(book.read(scope({ user_id: "u-a", entity_ids: ["b-c"] })).epochs.membership_epoch).toBe(1);
  });

  it("restricted finans: avlesningen lister berørte entiteter i settet, uten å bumpe noen epoke", () => {
    const book = new EpochBook();
    book.apply({ type: "finance_restricted", entity_id: B });
    book.apply({ type: "finance_restricted", entity_id: B });
    book.apply({ type: "finance_restricted", entity_id: C });
    const reading = book.read(scope());
    expect(reading.restricted_finance_entity_ids).toEqual([B]);
    expect(reading.epochs).toEqual({ membership_epoch: 0, policy_epoch: 0, tier_epoch: 0, empire_epoch: 0 });
  });

  it("egenskap (fast seed): tellerne er monotone under en tilfeldig hendelsesstrøm, og epoker går aldri ned", () => {
    const rng = new Rng(424242);
    const book = new EpochBook();
    const types = [...EPOCH_EVENT_TYPES];
    const users = [U1, U2];
    const entities = [A, B, C];
    const empires = [E1, E2];
    const scopes = [scope(), scope({ user_id: U2, entity_ids: [B, C] }), scope({ empire_id: E2, entity_ids: [A, C] })];
    let last = scopes.map((s) => book.read(s));
    for (let i = 0; i < 400; i += 1) {
      const type = rng.pick(types);
      const event = ((): EpochEvent => {
        switch (type) {
          case "membership_changed": return { type, user_id: rng.pick(users), entity_id: rng.pick(entities) };
          case "entity_suspended":
          case "entity_removed":
          case "tier_changed":
          case "company_lock_changed":
          case "finance_restricted": return { type, entity_id: rng.pick(entities) };
          case "entity_removed_from_empire": return { type, empire_id: rng.pick(empires), entity_id: rng.pick(entities) };
          case "empire_composition_changed": return { type, empire_id: rng.pick(empires) };
          case "security_policy_changed": return { type };
          case "device_revoked": return { type, device_key_id: rng.pick([D1, D2]) };
          case "session_revoked": return { type, session_id: rng.pick([S1, S2]) };
          case "risk_escalated": return { type, user_id: rng.pick(users), at_ms: rng.int(100_000) };
        }
      })();
      book.apply(event);
      const next = scopes.map((s) => book.read(s));
      next.forEach((reading, idx) => {
        const prev = last[idx] as EpochReading;
        for (const name of EPOCH_NAMES) expect(reading.epochs[name]).toBeGreaterThanOrEqual(prev.epochs[name]);
        if (prev.device_key_revoked) expect(reading.device_key_revoked).toBe(true);
        if (prev.session_revoked) expect(reading.session_revoked).toBe(true);
        expect(reading.risk_void_before_ms ?? -1).toBeGreaterThanOrEqual(prev.risk_void_before_ms ?? -1);
      });
      last = next;
    }
    expect(book.sequence).toBe(400);
  });
});

describe("K5: atomisitet, overflyt og tilstandsrunde", () => {
  it("en ugyldig hendelse endrer ingenting (ingen delvis mutasjon, sekvensen står)", () => {
    const book = new EpochBook();
    book.apply(EVENTS.tier_changed);
    const snapshot = JSON.stringify(book.exportState());
    const bad: unknown[] = [
      null,
      "tier_changed",
      {},
      { type: "unknown_event" },
      { type: "tier_changed" },
      { type: "tier_changed", entity_id: "" },
      { type: "tier_changed", entity_id: "ent alpha" },
      { type: "tier_changed", entity_id: A, extra: true },
      { type: "membership_changed", user_id: U1 },
      { type: "risk_escalated", user_id: U1, at_ms: -1 },
      { type: "risk_escalated", user_id: U1, at_ms: 1.5 },
      { type: "risk_escalated", user_id: U1, at_ms: "5" }
    ];
    for (const event of bad) expect(() => book.apply(event as never), JSON.stringify(event)).toThrow(EpochEventError);
    expect(JSON.stringify(book.exportState())).toBe(snapshot);
    expect(book.sequence).toBe(1);
  });

  it("overflyt: en teller på MAX_SAFE_INTEGER kan ikke bumpes (kaster, tilstanden er uendret)", () => {
    const book = new EpochBook({
      initial: { ...new EpochBook().exportState(), tier: [{ entity_id: A, epoch: Number.MAX_SAFE_INTEGER }] }
    });
    const snapshot = JSON.stringify(book.exportState());
    expect(() => book.apply(EVENTS.tier_changed)).toThrow(EpochOverflowError);
    expect(JSON.stringify(book.exportState())).toBe(snapshot);
    expect(book.sequence).toBe(0);
    // En annen entitet kan fortsatt bumpes.
    expect(book.apply({ type: "tier_changed", entity_id: B }).seq).toBe(1);
  });

  const MAX = Number.MAX_SAFE_INTEGER;
  const OVERFLOW_CASES: ReadonlyArray<readonly [string, EpochEvent, Record<string, unknown>]> = [
    ["membership_changed (par bruker/entitet)", EVENTS.membership_changed, { membership: [{ user_id: U1, entity_id: A, epoch: MAX }] }],
    ["entity_suspended (livssyklus)", EVENTS.entity_suspended, { entity_lifecycle: [{ entity_id: A, epoch: MAX }] }],
    ["entity_removed (livssyklus)", EVENTS.entity_removed, { entity_lifecycle: [{ entity_id: A, epoch: MAX }] }],
    ["entity_removed_from_empire (par empire/entitet)", EVENTS.entity_removed_from_empire, { empire_entity_removal: [{ empire_id: E1, entity_id: A, epoch: MAX }] }],
    ["empire_composition_changed", EVENTS.empire_composition_changed, { empire_composition: [{ empire_id: E1, epoch: MAX }] }],
    ["tier_changed", EVENTS.tier_changed, { tier: [{ entity_id: A, epoch: MAX }] }],
    ["company_lock_changed", EVENTS.company_lock_changed, { company_lock: [{ entity_id: A, epoch: MAX }] }],
    ["security_policy_changed (global)", EVENTS.security_policy_changed, { policy_global: MAX }]
  ];

  it.each(OVERFLOW_CASES.map((c) => [c[0], c[1], c[2]] as const))("overflyt for hver teller: %s kan ikke bumpes forbi MAX_SAFE_INTEGER (kaster, tilstand og sekvens uendret)", (_label, event, patch) => {
    const book = new EpochBook({ initial: { ...new EpochBook().exportState(), ...patch } as never });
    const snapshot = JSON.stringify(book.exportState());
    expect(() => book.apply(event)).toThrow(EpochOverflowError);
    expect(JSON.stringify(book.exportState())).toBe(snapshot);
    expect(book.sequence).toBe(0);
  });

  it("overflyt i summen avvises ved lesing (aldri en upresis epoke som kunne se uendret ut)", () => {
    const book = new EpochBook({
      initial: {
        ...new EpochBook().exportState(),
        tier: [
          { entity_id: A, epoch: Number.MAX_SAFE_INTEGER },
          { entity_id: B, epoch: 1 }
        ]
      }
    });
    expect(() => book.read(scope({ entity_ids: [A, B] }))).toThrow(EpochOverflowError);
    expect(book.read(scope({ entity_ids: [A] })).epochs.tier_epoch).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("sekvenstelleren selv kan ikke gå over MAX_SAFE_INTEGER", () => {
    const book = new EpochBook({ initial: { ...new EpochBook().exportState(), seq: Number.MAX_SAFE_INTEGER } });
    expect(() => book.apply(EVENTS.tier_changed)).toThrow(EpochOverflowError);
    expect(book.read(scope()).epochs.tier_epoch).toBe(0);
  });

  it("exportState -> initial gir identiske avlesninger (persistens-runde for MCE2)", () => {
    const book = new EpochBook();
    for (const type of EPOCH_EVENT_TYPES) book.apply(EVENTS[type]);
    book.apply({ type: "membership_changed", user_id: U2, entity_id: B });
    const state = JSON.parse(JSON.stringify(book.exportState()));
    const restored = new EpochBook({ initial: state });
    for (const s of [scope(), scope({ user_id: U2, entity_ids: [B] }), scope({ empire_id: E2, entity_ids: [C] })]) {
      expect(restored.read(s)).toEqual(book.read(s));
    }
    expect(restored.sequence).toBe(book.sequence);
    expect(restored.exportState()).toEqual(book.exportState());
  });

  it("exportState er deterministisk uavhengig av rekkefølgen hendelsene ble anvendt i, og HVER liste er sortert (A-M1/B17/S08/S09)", () => {
    const events: EpochEvent[] = [
      { type: "tier_changed", entity_id: "ent-b" },
      { type: "tier_changed", entity_id: "ent-a" },
      { type: "company_lock_changed", entity_id: "ent-c" },
      { type: "company_lock_changed", entity_id: "ent-a" },
      { type: "entity_suspended", entity_id: "ent-z" },
      { type: "entity_removed", entity_id: "ent-y" },
      { type: "empire_composition_changed", empire_id: "emp-2" },
      { type: "empire_composition_changed", empire_id: "emp-1" },
      { type: "membership_changed", user_id: "user-2", entity_id: "ent-a" },
      { type: "membership_changed", user_id: "user-1", entity_id: "ent-b" },
      { type: "entity_removed_from_empire", empire_id: "emp-2", entity_id: "ent-a" },
      { type: "entity_removed_from_empire", empire_id: "emp-1", entity_id: "ent-b" },
      { type: "device_revoked", device_key_id: "dev-2" },
      { type: "device_revoked", device_key_id: "dev-1" },
      { type: "session_revoked", session_id: "sess-2" },
      { type: "session_revoked", session_id: "sess-1" },
      { type: "risk_escalated", user_id: "user-2", at_ms: 5 },
      { type: "risk_escalated", user_id: "user-1", at_ms: 7 },
      { type: "finance_restricted", entity_id: "ent-b" },
      { type: "finance_restricted", entity_id: "ent-a" }
    ];
    const forward = new EpochBook();
    const backward = new EpochBook();
    for (const event of events) forward.apply(event);
    for (const event of [...events].reverse()) backward.apply(event);
    expect(JSON.stringify(backward.exportState())).toBe(JSON.stringify(forward.exportState()));

    const state = forward.exportState();
    const keyed = (rows: ReadonlyArray<Record<string, unknown>>, ...fields: string[]): string[] => rows.map((row) => fields.map((field) => String(row[field])).join("|"));
    const lists: Array<[string, string[]]> = [
      ["tier", keyed(state.tier, "entity_id")],
      ["company_lock", keyed(state.company_lock, "entity_id")],
      ["entity_lifecycle", keyed(state.entity_lifecycle, "entity_id")],
      ["empire_composition", keyed(state.empire_composition, "empire_id")],
      ["empire_entity_removal", keyed(state.empire_entity_removal, "empire_id", "entity_id")],
      ["membership", keyed(state.membership, "user_id", "entity_id")],
      ["revoked_devices", [...state.revoked_devices]],
      ["revoked_sessions", [...state.revoked_sessions]],
      ["risk_void_before", keyed(state.risk_void_before, "user_id")],
      ["finance_restricted", [...state.finance_restricted]]
    ];
    for (const [name, list] of lists) {
      expect(list.length, name).toBeGreaterThanOrEqual(2);
      expect(list, name).toEqual([...list].sort());
    }
  });

  it("alle tolv hendelsestyper er .strict(): en ukjent nøkkel avvises og endrer ingenting (A-M1/S01)", () => {
    const book = new EpochBook();
    const snapshot = JSON.stringify(book.exportState());
    for (const type of EPOCH_EVENT_TYPES) {
      expect(() => book.apply({ ...EVENTS[type], extra: 1 } as never), type).toThrow(EpochEventError);
      expect(() => invalidatesGrant({ ...EVENTS[type], extra: 1 } as never), type).toThrow(EpochEventError);
    }
    expect(JSON.stringify(book.exportState())).toBe(snapshot);
    expect(book.sequence).toBe(0);
  });

  it("ugyldig initial tilstand avvises (negative, ikke-heltall, duplikater, ukjente felt)", () => {
    const base = new EpochBook().exportState();
    const bad: unknown[] = [
      { ...base, seq: -1 },
      { ...base, policy_global: 1.5 },
      { ...base, tier: [{ entity_id: A, epoch: -1 }] },
      { ...base, tier: [{ entity_id: A, epoch: 1 }, { entity_id: A, epoch: 2 }] },
      { ...base, membership: [{ user_id: U1, entity_id: A, epoch: 1 }, { user_id: U1, entity_id: A, epoch: 1 }] },
      { ...base, revoked_sessions: [S1, S1] },
      { ...base, extra: 1 },
      { ...base, tier: [{ entity_id: "bad id", epoch: 1 }] },
      "state"
    ];
    for (const initial of bad) expect(() => new EpochBook({ initial: initial as never }), JSON.stringify(initial)).toThrow(EpochStateError);
  });

  it("read(scope) avviser ugyldig omfang (tomt sett, duplikater, ugyldige id-er, for mange)", () => {
    const book = new EpochBook();
    expect(() => book.read(scope({ entity_ids: [] }))).toThrow(EpochEventError);
    expect(() => book.read(scope({ entity_ids: [A, A] }))).toThrow(EpochEventError);
    expect(() => book.read(scope({ entity_ids: ["bad id"] }))).toThrow(EpochEventError);
    expect(() => book.read(scope({ user_id: "" }))).toThrow(EpochEventError);
    expect(() => book.read(scope({ entity_ids: Array.from({ length: 65 }, (_, i) => `e${i}`) }))).toThrow(EpochEventError);
    expect(() => book.read({ ...scope(), extra: 1 } as never)).toThrow(EpochEventError);
  });
});

describe("fiks-runde 2 (delta-review A, S05): exportState er uavhengig av innsettingsrekkefølge også for par med SAMME første nøkkel", () => {
  it("membership og empire_entity_removal sorteres på begge nøklene (første: bruker/imperium, andre: entitet)", () => {
    const forward = new EpochBook();
    const backward = new EpochBook();
    const events = [
      { type: "membership_changed", user_id: "user-1", entity_id: "ent-a" },
      { type: "membership_changed", user_id: "user-1", entity_id: "ent-b" },
      { type: "membership_changed", user_id: "user-1", entity_id: "ent-c" },
      { type: "entity_removed_from_empire", empire_id: "empire-1", entity_id: "ent-a" },
      { type: "entity_removed_from_empire", empire_id: "empire-1", entity_id: "ent-b" },
      { type: "entity_removed_from_empire", empire_id: "empire-1", entity_id: "ent-c" }
    ] as const;
    for (const event of events) forward.apply(event);
    for (const event of [...events].reverse()) backward.apply(event);
    expect(JSON.stringify(backward.exportState())).toBe(JSON.stringify(forward.exportState()));
    expect(forward.exportState().membership.map((row) => row.entity_id)).toEqual(["ent-a", "ent-b", "ent-c"]);
    expect(forward.exportState().empire_entity_removal.map((row) => row.entity_id)).toEqual(["ent-a", "ent-b", "ent-c"]);
  });
});
