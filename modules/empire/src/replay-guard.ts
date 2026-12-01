import { EMPIRE_GRANT_MAX_CLOCK_SKEW_MS, EMPIRE_GRANT_MAX_TTL_MS } from "./grant.ts";
import { isJti } from "./identifiers.ts";

/**
 * K4 (WP-MCE0, E10/E11): replay-vern for grants. Et grant (jti) kan brukes ÉN gang; enhver senere presentasjon av samme jti er replay og avvises med en sikkerhetshendelse.
 *
 * `ReplayGuard` er en PORT: MCE2 kobler den til en delt/varig lagring. Kontrakten (som `ProcessLocalReplayGuard` oppfyller og som en annen implementasjon MÅ oppfylle):
 *  - ATOMISK sjekk-og-sett: to samtidige `consume` av samme jti gir nøyaktig ÉN `fresh`.
 *  - Avgjørelsen tas av jti alene (et annet utløp på samme jti er fortsatt replay, og det opprinnelige utløpet beholdes).
 *  - Utløpte oppføringer er glemt (en oppføring er levende til og med `expires_at_ms - 1`).
 *  - BEGRENSET størrelse og FAIL-CLOSED: en full tabell kaster i stedet for å kaste ut en levende jti (utkasting ville latt en angriper presse ut et gammelt grant og så spille det av).
 *  - Alt som feiler (kast, avvist løfte, ukjent svar) betyr at verifikasjonen avviser (`replay_guard_unavailable`) - aldri at et grant slipper gjennom.
 */

export type ReplayVerdict = "fresh" | "replayed";

export interface ReplayEntry {
  readonly jti: string;
  /** Når grantet utløper (ms). Oppføringen huskes til da. */
  readonly expires_at_ms: number;
}

export interface ReplayGuard {
  consume(entry: ReplayEntry, now_ms: number): ReplayVerdict | Promise<ReplayVerdict>;
}

export const REPLAY_GUARD_DEFAULT_MAX_ENTRIES = 100_000;
export const REPLAY_GUARD_DEFAULT_SWEEP_INTERVAL_MS = 1_000;
/** Lengste tid en oppføring kan huskes: et grant utstedes høyst `skjev` frem i tid og lever høyst TTL, så alt utover er søppel (og ville bundet minne). */
export const REPLAY_GUARD_DEFAULT_MAX_RETENTION_MS = EMPIRE_GRANT_MAX_TTL_MS + EMPIRE_GRANT_MAX_CLOCK_SKEW_MS;

export class ReplayGuardInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReplayGuardInputError";
  }
}

/** Tabellen er full av levende oppføringer: guarden nekter heller enn å glemme en. */
export class ReplayGuardCapacityError extends Error {
  constructor(message = "replay_guard_capacity_exhausted") {
    super(message);
    this.name = "ReplayGuardCapacityError";
  }
}

export interface ProcessLocalReplayGuardOptions {
  readonly maxEntries?: number;
  /** Minste tid mellom to automatiske ryddinger (en full tabell rydder uansett først). */
  readonly sweepIntervalMs?: number;
  readonly maxRetentionMs?: number;
}

function positiveSafeInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new ReplayGuardInputError(`invalid_${name}`);
  return value;
}

function checkedNow(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new ReplayGuardInputError("invalid_now_ms");
  return value;
}

/**
 * Prosess-lokal implementasjon: ett `Map<jti, utløp>` (aldri et vanlig objekt: `__proto__`/`constructor` er helt vanlige nøkler). `consume` er synkron og dermed atomisk i en
 * entrådet runtime. Delt tilstand på tvers av prosesser (flere API-instanser) krever en annen implementasjon av porten - dette er referanseimplementasjonen for en prosess.
 *
 * KLOKKE (fiks-runde 1, A-L2): den injiserte klokken er ikke nødvendigvis monoton. Guarden husker den HØYESTE klokken den har sett (høyvannsmerke) og bruker `max(nå, høyvannsmerke)` for
 * utløp og rydding: en klokke som hopper forbi utløpet (så oppføringen ryddes) og så tilbake gir aldri en dobbel aksept. Dette er ingen ny avvisningsgrunn: en oppføring som er utløpt fra
 * guardens ståsted kaster som før `entry_already_expired` (verifikasjonen gir `replay_guard_unavailable`). Prisen er tilgjengelighet, ikke sikkerhet: en klokke som hopper langt FREM gjør at
 * guarden avviser alt som utløper før merket. Kun godkjente `consume`-kall løfter merket fritt (en ugyldig oppføring med en fjern klokke gjør ikke guarden ubrukelig).
 * `sweep` (offentlig; kalles av en vedlikeholdsløkke med serverklokken) løfter merket HØYST til `høyeste godkjente consume-klokke + maxRetentionMs` (fiks-runde 2, delta-review A L-2): ingen oppføring
 * kan utløpe senere enn det, så et høyere merke fjerner ikke noe mer, men en ENKELT feilavlesning av klokken (`sweep(Number.MAX_SAFE_INTEGER)`) ville ellers ha låst guarden til omstart. Med taket er
 * skaden en tilgjengelighetsulempe på høyst `maxRetentionMs` (standard ca. 5,5 minutter) til klokken har tatt igjen merket. Den godkjente klokken er kallerens EGEN klokke (ikke den effektive), så en
 * gjentatt (sweep, consume)-veksling kan ikke skru merket stadig lenger frem.
 * Merket er prosess-lokalt akkurat som tabellen: en varig, delt implementasjon (MCE2) må ha samme regler.
 */
export class ProcessLocalReplayGuard implements ReplayGuard {
  private readonly entries = new Map<string, number>();
  private readonly maxEntries: number;
  private readonly sweepIntervalMs: number;
  private readonly maxRetentionMs: number;
  private lastSweepMs: number | null = null;
  private highWaterMs = 0;
  /** Høyeste klokke fra et GODKJENT `consume`-kall (kallerens egen klokke; setter taket for hva `sweep` kan løfte merket til). */
  private approvedHighMs = 0;

  constructor(options: ProcessLocalReplayGuardOptions = {}) {
    this.maxEntries = options.maxEntries === undefined ? REPLAY_GUARD_DEFAULT_MAX_ENTRIES : positiveSafeInteger(options.maxEntries, "max_entries");
    this.sweepIntervalMs = options.sweepIntervalMs === undefined ? REPLAY_GUARD_DEFAULT_SWEEP_INTERVAL_MS : positiveSafeInteger(options.sweepIntervalMs, "sweep_interval_ms");
    this.maxRetentionMs = options.maxRetentionMs === undefined ? REPLAY_GUARD_DEFAULT_MAX_RETENTION_MS : positiveSafeInteger(options.maxRetentionMs, "max_retention_ms");
  }

  get size(): number {
    return this.entries.size;
  }

  /** Fjerner oppføringer med utløp <= nå (justert mot høyvannsmerket). Returnerer antallet. */
  sweep(nowMs: number): number {
    // Taket (L-2): aldri lenger frem enn det en godkjent oppføring kan utløpe på (høyeste godkjente klokke + maks oppbevaring).
    const target = Math.min(checkedNow(nowMs), this.approvedHighMs + this.maxRetentionMs);
    const now = Math.max(target, this.highWaterMs);
    this.highWaterMs = now;
    let removed = 0;
    for (const [jti, expiresAt] of this.entries) {
      if (expiresAt <= now) {
        this.entries.delete(jti);
        removed += 1;
      }
    }
    this.lastSweepMs = now;
    return removed;
  }

  consume(entry: ReplayEntry, nowMs: number): ReplayVerdict {
    // Aldri tidligere enn den høyeste klokken guarden har sett (A-L2). Merket løftes først etter at oppføringen er godkjent.
    const callerNowMs = checkedNow(nowMs);
    const now = Math.max(callerNowMs, this.highWaterMs);
    if (typeof entry !== "object" || entry === null) throw new ReplayGuardInputError("invalid_entry");
    const { jti, expires_at_ms: expiresAt } = entry;
    if (!isJti(jti)) throw new ReplayGuardInputError("invalid_jti");
    if (typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt)) throw new ReplayGuardInputError("invalid_expires_at_ms");
    if (expiresAt <= now) throw new ReplayGuardInputError("entry_already_expired");
    if (expiresAt - now > this.maxRetentionMs) throw new ReplayGuardInputError("entry_expires_too_far_ahead");
    this.highWaterMs = now;
    this.approvedHighMs = Math.max(this.approvedHighMs, callerNowMs);

    if (this.lastSweepMs === null || now - this.lastSweepMs >= this.sweepIntervalMs) this.sweep(now);

    const existing = this.entries.get(jti);
    // En oppføring som er utløpt men ennå ikke ryddet regnes som utløpt: avgjørelsen avhenger ikke av når ryddingen sist kjørte.
    if (existing !== undefined && existing > now) return "replayed";

    if (existing === undefined && this.entries.size >= this.maxEntries) {
      this.sweep(now);
      if (this.entries.size >= this.maxEntries) throw new ReplayGuardCapacityError();
    }
    this.entries.set(jti, expiresAt);
    return "fresh";
  }
}
