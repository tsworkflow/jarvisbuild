import { createHash } from "node:crypto";
import { canonicalStringify, type JsonValue } from "@jarvis/contracts";
import { z } from "zod";
import { EPOCH_EVENT_TYPES, EpochEventSchema, type EpochSource } from "./epochs.ts";
import { EMPIRE_GRANT_MAX_ENTITIES } from "./grant.ts";
import { EpochNumberSchema, IdentifierSchema, Sha256HexSchema, compareStrings } from "./identifiers.ts";
import { InstantSchema, parseInstantMs } from "./instant.ts";
import {
  KpiValueSchema,
  MetricIdSchema,
  MetricVersionSchema,
  isFinanceMetric,
  rollupKpi,
  validateKpiValue,
  type KpiValue,
  type MetricRegistry
} from "./metrics.ts";
import { callPort } from "./ports.ts";
import { revalidateNavigationProof, type EmpireSecurityEvent, type EntityStateSource, type NavigationProof, type VerifyDenyReason } from "./verify-grant.ts";

/**
 * K6 (WP-MCE0, E16/E17, N06): reglene for Empire-dashbordets aggregat-cache. En AFLEDET visning for fremvisning (ikke en datapool og aldri en autoritet), regenererbar fra
 * selskapenes egne kilder:
 *
 *  - NØKKEL: `empire_id` + `entity_set_hash` + metrikk (id + versjon). Samme nøkkel gir samme sett; et annet sett (nytt grant) gir en annen nøkkel.
 *  - INNHOLD: kun NORMALISERTE KPI-er (`metrics.ts`): registrerte metrikker, typede skalarverdier, ingen fritekst/rader/identifikatorer. Oppføringen lagrer ett bidrag per
 *    kildeentitet (`entity_id`, verdi, `source_version`, `as_of`), så et bidrag kan utelates uten at resten forurenses.
 *  - KORT TTL: standard 60 s, tak 5 min (en lengre levetid avvises ved skriving OG ved lesing), og utløpte oppføringer returneres aldri.
 *  - UGYLDIGGJØRING: (a) PUSH: `invalidate(hendelse)` fjerner berørte oppføringer umiddelbart (medlemskap, grant-scope, tier, entitet, kildeversjon; `CACHE_INVALIDATION_TABLE`),
 *    og (b) PULL: oppføringen bærer et epokestempel (policy/tier/empire) fra grantet som skrev den, og en lesing med et bevis med andre epoker er en miss. Mangler en hendelse, fanger
 *    stempelet det likevel.
 *  - LESING BEVISER TILGANG TIL HVER bidragende entitet NÅ: beviset revalideres mot gjeldende tilstand, og `EntityAccessSource` må bekrefte hver bidragende entitet. Mangler bekreftelsen,
 *    er den entitetens bidrag FRAVÆRENDE (ikke maskert, ikke en tom plassholder, og sammenslåingen regnes uten det), og visningen merkes `partial`. Ingen autoriserte bidrag = miss.
 *  - `partial` MÅLES MOT GRANTETS ENTITETSSETT (fiks-runde 1, B-M1): visningen er delvis så snart minst én entitet i grantet mangler et vist bidrag - enten fordi leseren ikke har
 *    tilgang, eller fordi skriveren ikke leverte et bidrag for den (sparse metrikker kan legitimt mangle bidrag; «mangler ett bidrag => delvis» er semantikken, ikke avvisning ved skriving).
 *  - EN SKRIVING NEDGRADERER ALDRI: en oppføring erstatter aldri en levende, gjeldende oppføring med strengt flere dekkede entiteter (`entryReplaces`), med mindre den gamle er utløpt eller
 *    foreldet (annen epoketilstand, eller eldre kildeversjon enn den nye for en felles entitet). Regelen håndheves både av tjenesten og atomisk av lagringen (`put`).
 *  - KILDEVERSJON-HØYVANNSMERKE (B-L2): `invalidate(source_version_changed)` setter et begrenset høyvannsmerke per entitet; en skriving med lavere kildeversjon enn merket lagres ikke
 *    (heller ikke når hendelsen kom mens skrivingen var underveis). Merket er prosess-lokalt og begrenset (eldste kastes ut; standard 10 000); TTL (maks 5 min) er det aksepterte vinduet utenom.
 *    MERKET SJEKKES KUN FØR `put` (synkront, uten `await`): en asynkron lagring (MCE3) kan lagre en gammel versjon ETTER at purge har kjørt, så lagringen MÅ sjekke merket atomisk i selve `put` (delta-review B N4).
 *  - RESTRICTED FINANS (B-M2, minimal løsning): visningen oppgir hvilke VISTE entiteter som er restricted finans (`restricted_finance_entity_ids`, fra gjeldende epokekilde ved hver
 *    lesing), så MCE2/MCE3 kan kreve step-up; og hendelsen `finance_restricted` rydder allerede cachede pengebeløp-metrikker med entiteten. Full håndheving (dataklasse `finance` på
 *    metrikkdefinisjonen og utelatelse uten step-up) er DEFERRED til MCE3: cachen avgjør IKKE selv hvem som har step-up.
 *  - ALDRI RETRIEVAL: det finnes ingen søk/liste/utlisting; kun oppslag på nøkkel med bevis. Visningen er `dashboard_display_only` og sier maskinlesbart hva den IKKE er
 *    (`AGGREGATE_VIEW_EXCLUSIONS`). Ingen modul utenfor denne pakken skal importere den (tripwire-test).
 */

export const AGGREGATE_CACHE_DEFAULT_TTL_MS = 60_000;
export const AGGREGATE_CACHE_MAX_TTL_MS = 300_000;
export const AGGREGATE_CACHE_DEFAULT_MAX_ENTRIES = 10_000;
/** Hvor langt frem i tid en `as_of` (og en lagringstid fra en annen prosess) kan ligge mot klokken. */
export const AGGREGATE_CACHE_CLOCK_SKEW_MS = 5_000;
/** Øvre grense for antall entiteter tjenesten husker et kildeversjon-høyvannsmerke for (eldste kastes ut). */
export const AGGREGATE_CACHE_DEFAULT_MAX_SOURCE_VERSION_MARKS = 10_000;

/** FROSSET (fiks-runde 1, A-M2/B-L1): visningen deler denne listen (`view.does_not_serve`), så den må være uforanderlig fra første stund. */
export const AGGREGATE_VIEW_EXCLUSIONS = Object.freeze([
  "memory_recall",
  "retrieval_source",
  "expert_acquisition",
  "authority_or_source_of_truth",
  "tool_or_db_authorization"
] as const);
export type AggregateViewExclusion = (typeof AGGREGATE_VIEW_EXCLUSIONS)[number];

export class AggregateCacheError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AggregateCacheError";
  }
}

/** Domeneseparator (ingen hemmelighet): hindrer at samme kanoniske JSON gir samme hash i en annen bruk. */
const AGGREGATE_HASH_DOMAIN = "jarvis.empire.aggregate-key.v1";

const KeyPartsSchema = z
  .object({ empire_id: IdentifierSchema, entity_set_hash: Sha256HexSchema, metric_id: MetricIdSchema, metric_version: MetricVersionSchema })
  .strict();
export type AggregateKeyParts = z.infer<typeof KeyPartsSchema>;

/**
 * Cache-nøkkelen: SHA-256 (hex) over domeneseparert kanonisk JSON av `empire_id`, `entity_set_hash`, metrikk-ID og metrikkversjon. Injektiv (ingen tegnkombinasjon i delene kan
 * flytte seg mellom feltene), og ulik for ulikt empire, entitetssett, metrikk eller versjon. Ugyldige deler kaster `AggregateCacheError`.
 */
export function aggregateCacheKey(parts: AggregateKeyParts): string {
  const parsed = KeyPartsSchema.safeParse(parts);
  if (!parsed.success) throw new AggregateCacheError("invalid_aggregate_key_parts");
  return createHash("sha256").update(`${AGGREGATE_HASH_DOMAIN}\n${canonicalStringify(parsed.data as unknown as JsonValue)}`, "utf8").digest("hex");
}

const SourceVersionSchema = EpochNumberSchema;

/**
 * Ett bidrag: den NORMALISERTE KPI-en for ÉN kildeentitet, med kildeversjon og `as_of` (når kildedataene gjaldt). `as_of` valideres kun for form og at den ikke ligger i fremtiden (nå + 5 s);
 * det finnes INGEN alderstak (1970 godtas, fiks-runde 1, B-I1): ferskhet er kildeversjon og kort TTL, og en alderstak per metrikk hører til MCE3.
 */
export const ContributionSchema = z
  .object({ entity_id: IdentifierSchema, value: KpiValueSchema, source_version: SourceVersionSchema, as_of: InstantSchema })
  .strict();
export type Contribution = z.infer<typeof ContributionSchema>;

/** Stempelet av den autoritative tilstanden oppføringen er utledet fra (kun de epokene som er uavhengige av hvem som leser; medlemskap avgjøres per lesing av tilgangsbeviset). */
const StampSchema = z.object({ policy_epoch: EpochNumberSchema, tier_epoch: EpochNumberSchema, empire_epoch: EpochNumberSchema }).strict();

export const CachedAggregateSchema = z
  .object({
    key: Sha256HexSchema,
    empire_id: IdentifierSchema,
    entity_set_hash: Sha256HexSchema,
    metric_id: MetricIdSchema,
    metric_version: MetricVersionSchema,
    contributions: z.array(ContributionSchema).min(1).max(EMPIRE_GRANT_MAX_ENTITIES),
    stored_at_ms: EpochNumberSchema,
    expires_at_ms: EpochNumberSchema,
    stamp: StampSchema
  })
  .strict();
export type CachedAggregate = z.infer<typeof CachedAggregateSchema>;

/** En metrikk (id + versjon): metrikkregisteret er autoriteten for hva den er. */
export interface MetricRef {
  readonly metric_id: string;
  readonly metric_version: number;
}

export type PurgeSelector =
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "entity"; readonly entity_id: string }
  | { readonly kind: "entity_in_empire"; readonly empire_id: string; readonly entity_id: string }
  | { readonly kind: "empire"; readonly empire_id: string }
  | { readonly kind: "entity_set"; readonly empire_id: string; readonly entity_set_hash: string }
  | { readonly kind: "entity_below_source_version"; readonly entity_id: string; readonly source_version: number }
  /** Oppføringer som har et bidrag fra entiteten OG er skrevet for en av de oppgitte metrikkene (restricted finans: pengemetrikkene). */
  | { readonly kind: "entity_metrics"; readonly entity_id: string; readonly metrics: readonly MetricRef[] }
  | { readonly kind: "all" };

/** Lagringens svar på `put`: `stored` (lagret), eller `kept_existing` (den eksisterende oppføringen ble beholdt, se `entryReplaces`). `void` (eldre porter) regnes som `stored`. */
export type PutVerdict = "stored" | "kept_existing";

/**
 * PORT: lagring av oppføringer. Bevisst SMAL: oppslag på nøkkel, skriving og fjerning - ingen søk, ingen utlisting (cachen er aldri en retrieval-kilde). MCE3 kobler porten til
 * databasen. `get` skal ikke returnere utløpte oppføringer (tjenesten sjekker det likevel).
 *
 * `put` MÅ anvende `entryReplaces(eksisterende, ny)` ATOMISK (i databasen: betinget oppdatering): en eldre eller smalere skriving erstatter ikke en nyere/mer fullstendig oppføring. Tjenesten
 * sjekker det samme på forhånd (for et presist svar), men en forhåndssjekk alene er ikke atomisk mot samtidige skrivere. Svarer `put` `kept_existing`, ble den nye oppføringen IKKE lagret.
 */
export interface AggregateCacheStore {
  get(key: string, now_ms: number): CachedAggregate | undefined | Promise<CachedAggregate | undefined>;
  put(entry: CachedAggregate): void | PutVerdict | Promise<void | PutVerdict>;
  /** Fjerner alle oppføringer som matcher og returnerer antallet. */
  purge(selector: PurgeSelector): number | Promise<number>;
}

function distinctEntityCount(entry: CachedAggregate): number {
  return new Set(entry.contributions.map((contribution) => contribution.entity_id)).size;
}

/** Er den eksisterende oppføringen foreldet sett fra den nye skrivingen? Utløpt, annen epoketilstand, eller eldre kildeversjon enn den nye for en FELLES entitet. */
function existingIsOutdated(existing: CachedAggregate, next: CachedAggregate): boolean {
  if (existing.expires_at_ms <= next.stored_at_ms) return true;
  if (
    existing.stamp.policy_epoch !== next.stamp.policy_epoch ||
    existing.stamp.tier_epoch !== next.stamp.tier_epoch ||
    existing.stamp.empire_epoch !== next.stamp.empire_epoch
  ) {
    return true;
  }
  const known = new Map(existing.contributions.map((contribution) => [contribution.entity_id, contribution.source_version] as const));
  return next.contributions.some((contribution) => {
    const before = known.get(contribution.entity_id);
    return before !== undefined && contribution.source_version > before;
  });
}

/**
 * Skal `next` erstatte `existing` (samme nøkkel)? Fiks-runde 1 (B-M1): (1) en eldre oppføring (lavere lagringstid) erstatter aldri en nyere; (2) en oppføring erstatter aldri en
 * levende, gjeldende oppføring som dekker STRENGT FLERE entiteter (en skriving med smalere tilgang kan ikke nedgradere en komplett oppføring); (3) en gammel oppføring som er utløpt eller
 * foreldet (annen epoketilstand, eller eldre kildeversjon enn den nye for en felles entitet) kan alltid erstattes. Lik eller større dekning erstatter (nyeste vinner).
 */
export function entryReplaces(existing: CachedAggregate, next: CachedAggregate): boolean {
  if (existing.stored_at_ms > next.stored_at_ms) return false;
  if (distinctEntityCount(next) >= distinctEntityCount(existing)) return true;
  return existingIsOutdated(existing, next);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function matches(selector: PurgeSelector, entry: CachedAggregate): boolean {
  switch (selector.kind) {
    case "key":
      return entry.key === selector.key;
    case "entity":
      return entry.contributions.some((c) => c.entity_id === selector.entity_id);
    case "entity_in_empire":
      return entry.empire_id === selector.empire_id && entry.contributions.some((c) => c.entity_id === selector.entity_id);
    case "empire":
      return entry.empire_id === selector.empire_id;
    case "entity_set":
      return entry.empire_id === selector.empire_id && entry.entity_set_hash === selector.entity_set_hash;
    case "entity_below_source_version":
      return entry.contributions.some((c) => c.entity_id === selector.entity_id && c.source_version < selector.source_version);
    case "entity_metrics":
      return (
        entry.contributions.some((c) => c.entity_id === selector.entity_id) &&
        selector.metrics.some((metric) => metric.metric_id === entry.metric_id && metric.metric_version === entry.metric_version)
      );
    case "all":
      return true;
  }
}

/**
 * Prosess-lokal lagring (referanseimplementasjon): `Map<nøkkel, oppføring>`, BEGRENSET størrelse (eldste utkastes - cachen er regenererbar, så utkasting taper aldri noe som ikke kan
 * bygges på nytt), utløpte oppføringer returneres aldri, en nyere eller mer fullstendig oppføring overskrives ikke av en eldre eller smalere (`entryReplaces`, atomisk i `put`), og lagrede
 * oppføringer er dypfrosne kopier (kalleren kan ikke mutere dem). Erstatter for MCE3 med en varig implementasjon av samme port (D-396: referanseimplementasjon, ikke en prod-lagring).
 */
// Utkastingen er etter ANTALL oppføringer (høyst 10 000 x 64 bidrag), ikke etter byte, og en autorisert skriver kan presse ut andres (regenererbare) oppføringer (B-I2): byte- og per-skriver-kvoter
// hører til den varige lagringen i MCE3.
export class ProcessLocalAggregateCache implements AggregateCacheStore {
  private readonly entries = new Map<string, CachedAggregate>();
  private readonly maxEntries: number;

  constructor(options: { readonly maxEntries?: number } = {}) {
    const max = options.maxEntries ?? AGGREGATE_CACHE_DEFAULT_MAX_ENTRIES;
    if (!Number.isSafeInteger(max) || max < 1) throw new AggregateCacheError("invalid_max_entries");
    this.maxEntries = max;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string, nowMs: number): CachedAggregate | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expires_at_ms <= nowMs) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  put(entry: CachedAggregate): PutVerdict {
    const parsed = CachedAggregateSchema.safeParse(entry);
    if (!parsed.success) throw new AggregateCacheError("invalid_cache_entry");
    const next = deepFreeze(parsed.data);
    const existing = this.entries.get(next.key);
    if (existing !== undefined && !entryReplaces(existing, next)) return "kept_existing";
    this.entries.delete(next.key);
    if (this.entries.size >= this.maxEntries) {
      this.sweep(next.stored_at_ms);
      while (this.entries.size >= this.maxEntries) {
        const oldest = this.entries.keys().next();
        if (oldest.done === true) break;
        this.entries.delete(oldest.value);
      }
    }
    this.entries.set(next.key, next);
    return "stored";
  }

  /** Fjerner utløpte oppføringer (utløp <= nå). */
  sweep(nowMs: number): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.expires_at_ms <= nowMs) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  purge(selector: PurgeSelector): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (matches(selector, entry)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

/** PORT: avgjør HVILKE av entitetene brukeren kan lese dashbord-KPI-er for NÅ (MC-laget: medlemskap/rolle, aktiv entitet, i denne empire). Feil/ugyldig svar = ingen lesing. */
export interface EntityAccessRequest {
  readonly user_id: string;
  readonly session_id: string;
  readonly empire_id: string;
  readonly entity_ids: readonly string[];
}
export interface EntityAccessSource {
  authorized(request: EntityAccessRequest): ReadonlySet<string> | Promise<ReadonlySet<string>>;
}

const InvalidationEventSchema = z.union([
  EpochEventSchema,
  z.object({ type: z.literal("source_version_changed"), entity_id: IdentifierSchema, source_version: SourceVersionSchema }).strict(),
  z.object({ type: z.literal("grant_scope_changed"), empire_id: IdentifierSchema, entity_set_hash: Sha256HexSchema }).strict()
]);
export type CacheInvalidationEvent = z.infer<typeof InvalidationEventSchema>;

export const CACHE_INVALIDATION_TRIGGERS = Object.freeze([...EPOCH_EVENT_TYPES, "source_version_changed", "grant_scope_changed"] as const);
export type CacheInvalidationTrigger = (typeof CACHE_INVALIDATION_TRIGGERS)[number];

export type CachePurgeScope = PurgeSelector["kind"] | "none";

export interface CacheInvalidationRule {
  /** Hvilke oppføringer som fjernes (`none`: hendelsen berører ikke cachen). */
  readonly purges: CachePurgeScope;
  readonly rationale: string;
}

function cacheRule(purges: CachePurgeScope, rationale: string): CacheInvalidationRule {
  return Object.freeze({ purges, rationale });
}

/**
 * UGYLDIGGJØRINGSTABELLEN (data): hendelse -> hvilke oppføringer som fjernes. Konservativ: en oppføring som kan være utledet fra endret autoritativ tilstand fjernes og regenereres fra
 * selskapets kilder. Tilbakekall av enhet/sesjon og risiko berører ikke cachen (den er ikke bundet til et grant; HVER lesing krever et revalidert bevis). Restricted finans (fiks-runde 1,
 * B-M2) rydder allerede cachede PENGEBELØP-metrikker (`amount_minor`, se `isFinanceMetric`) med entiteten; selve step-up-kravet avgjøres IKKE av cachen men av den som viser visningen,
 * som får de restricted entitetene i `AggregateView.restricted_finance_entity_ids`.
 */
export const CACHE_INVALIDATION_TABLE: Readonly<Record<CacheInvalidationTrigger, CacheInvalidationRule>> = Object.freeze({
  membership_changed: cacheRule("entity", "Medlemskap eller rolle endret: oppføringer med entiteten fjernes."),
  entity_suspended: cacheRule("entity", "Entitet suspendert: ingen bidrag fra entiteten skal bli liggende."),
  entity_removed: cacheRule("entity", "Entitet fjernet: ingen data for en fjernet entitet skal bli liggende."),
  entity_removed_from_empire: cacheRule("entity_in_empire", "Entitet fjernet fra empire: oppføringer for den empire med entiteten fjernes."),
  empire_composition_changed: cacheRule("empire", "Empire-sammensetning endret: alle oppføringer for empire fjernes."),
  tier_changed: cacheRule("entity", "Tier omklassifisert: oppføringer med entiteten fjernes."),
  company_lock_changed: cacheRule("entity", "Company Lock endret: oppføringer med entiteten fjernes."),
  security_policy_changed: cacheRule("all", "Global sikkerhetspolicy endret: hele cachen tømmes."),
  device_revoked: cacheRule("none", "Enhetstilbakekall berører bevis, ikke cachen (lesing krever et revalidert bevis)."),
  session_revoked: cacheRule("none", "Sesjonstilbakekall berører bevis, ikke cachen."),
  risk_escalated: cacheRule("none", "Risiko berører bevis, ikke cachen."),
  finance_restricted: cacheRule("entity_metrics", "Restricted finans: allerede cachede pengebeløp-metrikker med entiteten fjernes (step-up avgjøres av den som viser visningen, ikke av cachen)."),
  source_version_changed: cacheRule("entity_below_source_version", "Kildeversjon endret: oppføringer med et eldre bidrag fra entiteten fjernes."),
  grant_scope_changed: cacheRule("entity_set", "Grantets entitetssett endret/trukket: oppføringer under det gamle settet fjernes.")
});

function selectorFor(event: CacheInvalidationEvent, registry: MetricRegistry): PurgeSelector | undefined {
  switch (event.type) {
    case "membership_changed":
    case "entity_suspended":
    case "entity_removed":
    case "tier_changed":
    case "company_lock_changed":
      return { kind: "entity", entity_id: event.entity_id };
    case "entity_removed_from_empire":
      return { kind: "entity_in_empire", empire_id: event.empire_id, entity_id: event.entity_id };
    case "empire_composition_changed":
      return { kind: "empire", empire_id: event.empire_id };
    case "security_policy_changed":
      return { kind: "all" };
    case "source_version_changed":
      return { kind: "entity_below_source_version", entity_id: event.entity_id, source_version: event.source_version };
    case "grant_scope_changed":
      return { kind: "entity_set", empire_id: event.empire_id, entity_set_hash: event.entity_set_hash };
    case "finance_restricted": {
      const metrics = registry
        .list()
        .filter(isFinanceMetric)
        .map((definition) => ({ metric_id: definition.metric_id, metric_version: definition.version }));
      return metrics.length === 0 ? undefined : { kind: "entity_metrics", entity_id: event.entity_id, metrics };
    }
    case "device_revoked":
    case "session_revoked":
    case "risk_escalated":
      return undefined;
  }
}

export const AGGREGATE_DENY_REASONS = Object.freeze([
  "invalid_request",
  "unknown_metric",
  "invalid_contribution",
  "duplicate_contribution",
  "contribution_outside_scope",
  "contribution_not_authorized",
  "access_source_unavailable",
  "access_source_invalid",
  "internal_error"
] as const);
export type AggregateDenyReason = VerifyDenyReason | (typeof AGGREGATE_DENY_REASONS)[number];

export type AggregateDenied = {
  readonly status: "denied";
  readonly reason: AggregateDenyReason;
  /** Hendelsen fra revalideringen av beviset, uendret. */
  readonly security_event?: EmpireSecurityEvent;
};

export interface ContributionInput {
  readonly entity_id: string;
  readonly value: KpiValue;
  readonly source_version: number;
  readonly as_of: string;
}

export interface AggregateWriteRequest {
  readonly proof: NavigationProof;
  readonly metric_id: string;
  readonly metric_version: number;
  readonly now_ms: number;
  readonly contributions: readonly ContributionInput[];
  /** Standard 60 s; aldri over 5 min. */
  readonly ttl_ms?: number;
}

/**
 * `not_stored`: skrivingen er gyldig og autorisert, men ble ikke lagret. `store_unavailable`: lagringen feilet (eller svarte noe ukjent). `existing_entry_kept`: en levende, gjeldende
 * oppføring som er nyere eller dekker flere entiteter ble beholdt (`entryReplaces`). `stale_source_version`: et bidrag har lavere kildeversjon enn det kjente høyvannsmerket for entiteten.
 */
export type AggregateNotStoredReason = "store_unavailable" | "existing_entry_kept" | "stale_source_version";

export type AggregateWriteResult =
  | { readonly status: "stored"; readonly key: string; readonly expires_at_ms: number }
  | { readonly status: "not_stored"; readonly reason: AggregateNotStoredReason }
  | AggregateDenied;

export interface AggregateReadRequest {
  readonly proof: NavigationProof;
  readonly metric_id: string;
  readonly metric_version: number;
  readonly now_ms: number;
}

/** Visningen av et aggregat: KUN de bidragene leseren har bevist tilgang til nå. For fremvisning - aldri minne, retrieval, ekspertkilde, autoritet eller verktøy-/DB-autorisasjon. */
export interface AggregateView {
  readonly kind: "empire_aggregate_view";
  readonly purpose: "dashboard_display_only";
  readonly empire_id: string;
  readonly entity_set_hash: string;
  readonly metric_id: string;
  readonly metric_version: number;
  /**
   * Sant når minst én entitet i grantet ikke har et vist bidrag: enten fordi leseren ikke har bevist tilgang til entiteten, eller fordi oppføringen ikke har et bidrag for den (sparse
   * metrikk, eller en skriver som ikke leverte det). Målt mot GRANTETS entitetssett, ikke mot oppføringens bidrag. Det utelatte bidraget er fraværende, ikke maskert.
   */
  readonly partial: boolean;
  /**
   * De VISTE entitetene som er merket restricted finans (gjeldende epokekilde ved denne lesingen), sortert. Cachen håndhever ikke step-up selv: den som viser visningen må kreve step-up
   * for finansdata fra disse entitetene (MCE2/MCE3). Se `isFinanceMetric` for hva cachen i dag regner som finans (pengebeløp).
   */
  readonly restricted_finance_entity_ids: readonly string[];
  readonly contributions: readonly Contribution[];
  /** Sammenslått verdi over de viste bidragene (aldri over de utelatte), eller `null` (ingen verdi eller en sum som ikke kan representeres eksakt). */
  readonly rollup: KpiValue | null;
  /** Eldste `as_of` blant de viste bidragene. */
  readonly as_of: string;
  readonly stored_at_ms: number;
  readonly expires_at_ms: number;
  readonly does_not_serve: readonly AggregateViewExclusion[];
}

export type AggregateReadResult =
  | { readonly status: "hit"; readonly view: AggregateView }
  | { readonly status: "miss"; readonly reason: "absent" | "expired" | "stale_epochs" | "invalid_entry" | "store_unavailable" }
  | AggregateDenied;

export interface AggregateCachePorts {
  readonly store: AggregateCacheStore;
  readonly epochs: EpochSource;
  readonly entities: EntityStateSource;
  readonly access: EntityAccessSource;
}

const TtlSchema = z.number().int().min(1).max(AGGREGATE_CACHE_MAX_TTL_MS);

const ContributionInputSchema = z
  .object({ entity_id: IdentifierSchema, value: z.unknown(), source_version: SourceVersionSchema, as_of: InstantSchema })
  .strict();

function denied(reason: AggregateDenyReason, security_event?: EmpireSecurityEvent): AggregateDenied {
  return security_event === undefined ? { status: "denied", reason } : { status: "denied", reason, security_event };
}

function validNow(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function sortedUnique(ids: readonly string[]): boolean {
  return ids.every((id, index) => index === 0 || compareStrings(ids[index - 1] as string, id) < 0);
}

export interface AggregateCacheOptions {
  /** Øvre grense for antall entiteter det huskes et kildeversjon-høyvannsmerke for (standard 10 000; eldste kastes ut). */
  readonly maxSourceVersionMarks?: number;
}

/**
 * Kildeversjon-høyvannsmerke per entitet (B-L2): høyeste versjon en `source_version_changed`-hendelse har meldt. BEGRENSET (eldste merke kastes ut ved overflyt; et utkastet merke gir kun
 * tap av dette ekstra vernet for den entiteten, og TTL tar resten) og monotont (et merke senkes aldri).
 */
class SourceVersionMarks {
  private readonly marks = new Map<string, number>();

  constructor(private readonly max: number) {}

  raise(entityId: string, version: number): void {
    const current = this.marks.get(entityId);
    const next = current === undefined ? version : Math.max(current, version);
    // Slett og sett på nytt: en nylig oppdatert entitet er den NYESTE i utkastingsrekkefølgen.
    this.marks.delete(entityId);
    this.marks.set(entityId, next);
    if (this.marks.size > this.max) {
      const oldest = this.marks.keys().next();
      if (oldest.done !== true) this.marks.delete(oldest.value);
    }
  }

  /** Har noen av bidragene en lavere kildeversjon enn høyvannsmerket for sin entitet? */
  isStale(contributions: readonly Contribution[]): boolean {
    return contributions.some((contribution) => {
      const mark = this.marks.get(contribution.entity_id);
      return mark !== undefined && contribution.source_version < mark;
    });
  }
}

/**
 * Tjenesten over en `AggregateCacheStore`: skriving og lesing under reglene i filhodet. Alle porter feiler lukket (lagringsfeil = miss/ikke lagret, tilgangs-/epokekilder = avvist),
 * og ingen metode kaster for ugyldige forespørsler (unntatt `invalidate`, som MÅ si fra hvis en fjerning mislyktes).
 */
export class AggregateCache {
  private readonly marks: SourceVersionMarks;

  constructor(
    private readonly registry: MetricRegistry,
    private readonly ports: AggregateCachePorts,
    options: AggregateCacheOptions = {}
  ) {
    const max = options.maxSourceVersionMarks ?? AGGREGATE_CACHE_DEFAULT_MAX_SOURCE_VERSION_MARKS;
    if (typeof max !== "number" || !Number.isSafeInteger(max) || max < 1) throw new AggregateCacheError("invalid_max_source_version_marks");
    this.marks = new SourceVersionMarks(max);
  }

  async write(request: AggregateWriteRequest): Promise<AggregateWriteResult> {
    try {
      return await this.writeInner(request);
    } catch {
      return denied("internal_error");
    }
  }

  async read(request: AggregateReadRequest): Promise<AggregateReadResult> {
    try {
      return await this.readInner(request);
    } catch {
      return denied("internal_error");
    }
  }
  // Det finnes bevisst ingen søk-, liste- eller utlistingsmetode: cachen er aldri en retrieval-kilde (tripwire-test over metodenavnene).

  /** Fjerner oppføringene hendelsen berører (se `CACHE_INVALIDATION_TABLE`) og returnerer antallet. Kaster `AggregateCacheError` hvis hendelsen er ugyldig eller fjerningen mislyktes. */
  async invalidate(event: CacheInvalidationEvent): Promise<number> {
    let parsed: ReturnType<typeof InvalidationEventSchema.safeParse>;
    try {
      parsed = InvalidationEventSchema.safeParse(event);
    } catch {
      throw new AggregateCacheError("invalid_invalidation_event");
    }
    if (!parsed.success) throw new AggregateCacheError("invalid_invalidation_event");
    // Høyvannsmerket settes FØR fjerningen (og selv om fjerningen mislykkes): en skriving som er underveis og når merket-sjekken etterpå, lagres ikke (B-L2).
    if (parsed.data.type === "source_version_changed") this.marks.raise(parsed.data.entity_id, parsed.data.source_version);
    const selector = selectorFor(parsed.data, this.registry);
    if (selector === undefined) return 0;
    const purged = await callPort(() => this.ports.store.purge(selector));
    if (!purged.ok || typeof purged.value !== "number" || !Number.isSafeInteger(purged.value) || purged.value < 0) throw new AggregateCacheError("purge_failed");
    return purged.value;
  }

  private async writeInner(request: AggregateWriteRequest): Promise<AggregateWriteResult> {
    if (typeof request !== "object" || request === null) return denied("invalid_request");
    const { proof, metric_id: metricId, metric_version: metricVersion, now_ms: now, contributions, ttl_ms: ttlInput } = request;
    const wellFormed = MetricIdSchema.safeParse(metricId).success && MetricVersionSchema.safeParse(metricVersion).success && validNow(now);
    if (!wellFormed || !Array.isArray(contributions)) return denied("invalid_request");
    const ttl = ttlInput === undefined ? AGGREGATE_CACHE_DEFAULT_TTL_MS : ttlInput;
    if (!TtlSchema.safeParse(ttl).success) return denied("invalid_request");
    const definition = this.registry.get(metricId, metricVersion);
    if (definition === undefined) return denied("unknown_metric");

    const revalidated = await revalidateNavigationProof(proof, { now_ms: now, epochs: this.ports.epochs, entities: this.ports.entities });
    if (!revalidated.ok) return denied(revalidated.reason, revalidated.security_event);

    if (contributions.length < 1 || contributions.length > EMPIRE_GRANT_MAX_ENTITIES) return denied("invalid_contribution");
    const inScope = new Set(proof.entities.map((entity) => entity.entity_id));
    const normalized: Contribution[] = [];
    for (const raw of contributions) {
      const parsed = ContributionInputSchema.safeParse(raw);
      if (!parsed.success) return denied("invalid_contribution");
      let value: KpiValue;
      try {
        value = validateKpiValue(definition, parsed.data.value);
      } catch {
        return denied("invalid_contribution");
      }
      const asOf = parseInstantMs(parsed.data.as_of);
      if (asOf === undefined || asOf > now + AGGREGATE_CACHE_CLOCK_SKEW_MS) return denied("invalid_contribution");
      if (!inScope.has(parsed.data.entity_id)) return denied("contribution_outside_scope");
      normalized.push({ entity_id: parsed.data.entity_id, value, source_version: parsed.data.source_version, as_of: parsed.data.as_of });
    }
    normalized.sort((a, b) => compareStrings(a.entity_id, b.entity_id));
    if (!sortedUnique(normalized.map((c) => c.entity_id))) return denied("duplicate_contribution");

    // Skriveren må selv kunne lese hver entitet den legger inn (ingen bidrag for en entitet skriveren ikke har bevist tilgang til).
    const access = await this.authorizedAmong(proof, normalized.map((c) => c.entity_id));
    if (access.kind !== "ok") return denied(access.reason);
    if (normalized.some((c) => !access.allowed.has(c.entity_id))) return denied("contribution_not_authorized");

    const entry: CachedAggregate = {
      key: aggregateCacheKey({ empire_id: proof.empire_id, entity_set_hash: proof.entity_set_hash, metric_id: metricId, metric_version: metricVersion }),
      empire_id: proof.empire_id,
      entity_set_hash: proof.entity_set_hash,
      metric_id: metricId,
      metric_version: metricVersion,
      contributions: normalized,
      stored_at_ms: now,
      expires_at_ms: now + ttl,
      stamp: { policy_epoch: proof.epochs.policy_epoch, tier_epoch: proof.epochs.tier_epoch, empire_epoch: proof.epochs.empire_epoch }
    };
    // En skriving nedgraderer aldri: en levende, gjeldende oppføring med flere dekkede entiteter (eller nyere lagringstid) beholdes (B-M1). Feiler oppslaget vet vi ikke om vi ville nedgradert,
    // og da lagres ingenting (fail-closed). En ugyldig eksisterende oppføring (lagringen er ikke betrodd) blokkerer aldri en ny skriving: den erstattes.
    const existing = await callPort(() => this.ports.store.get(entry.key, now));
    if (!existing.ok) return { status: "not_stored", reason: "store_unavailable" };
    const current = CachedAggregateSchema.safeParse(existing.value);
    if (current.success && current.data.key === entry.key && !entryReplaces(current.data, entry)) return { status: "not_stored", reason: "existing_entry_kept" };

    // Kildeversjon-høyvannsmerket sjekkes HELT TIL SLUTT og SYNKRONT med put-kallet (ingen `await` mellom): en `source_version_changed`-hendelse som kom mens skrivingen var underveis, er
    // da allerede registrert, og en foreldet skriving lagres ikke (B-L2).
    if (this.marks.isStale(normalized)) return { status: "not_stored", reason: "stale_source_version" };
    const stored = await callPort(() => this.ports.store.put(entry));
    if (!stored.ok) return { status: "not_stored", reason: "store_unavailable" };
    if (stored.value === "kept_existing") return { status: "not_stored", reason: "existing_entry_kept" };
    // `void` (eldre porter) og `stored` er lagret; alt annet er et svar vi ikke kjenner (fail-closed: aldri en falsk `stored`).
    if (stored.value !== undefined && stored.value !== "stored") return { status: "not_stored", reason: "store_unavailable" };
    return { status: "stored", key: entry.key, expires_at_ms: entry.expires_at_ms };
  }

  private async readInner(request: AggregateReadRequest): Promise<AggregateReadResult> {
    if (typeof request !== "object" || request === null) return denied("invalid_request");
    const { proof, metric_id: metricId, metric_version: metricVersion, now_ms: now } = request;
    if (!MetricIdSchema.safeParse(metricId).success || !MetricVersionSchema.safeParse(metricVersion).success || !validNow(now)) return denied("invalid_request");
    const definition = this.registry.get(metricId, metricVersion);
    if (definition === undefined) return denied("unknown_metric");

    // Beviset må fortsatt være gyldig mot GJELDENDE tilstand (tier-bump, tilbakekall, fjernet entitet ... avviser her, før noe data leses).
    const revalidated = await revalidateNavigationProof(proof, { now_ms: now, epochs: this.ports.epochs, entities: this.ports.entities });
    if (!revalidated.ok) return denied(revalidated.reason, revalidated.security_event);

    const key = aggregateCacheKey({ empire_id: proof.empire_id, entity_set_hash: proof.entity_set_hash, metric_id: metricId, metric_version: metricVersion });
    const fetched = await callPort(() => this.ports.store.get(key, now));
    if (!fetched.ok) return { status: "miss", reason: "store_unavailable" };
    if (fetched.value === undefined) return { status: "miss", reason: "absent" };

    const entry = this.validEntry(fetched.value, key, proof, metricId, metricVersion, now);
    if (entry === undefined) return this.dropAndMiss(key, "invalid_entry");
    if (entry.expires_at_ms <= now) return this.dropAndMiss(key, "expired");
    if (entry.stamp.policy_epoch !== proof.epochs.policy_epoch || entry.stamp.tier_epoch !== proof.epochs.tier_epoch || entry.stamp.empire_epoch !== proof.epochs.empire_epoch) {
      return this.dropAndMiss(key, "stale_epochs");
    }

    const access = await this.authorizedAmong(proof, entry.contributions.map((c) => c.entity_id));
    if (access.kind !== "ok") return denied(access.reason);
    const shown = entry.contributions.filter((c) => access.allowed.has(c.entity_id));
    if (shown.length === 0) return { status: "miss", reason: "absent" };
    const shownIds = new Set(shown.map((c) => c.entity_id));

    const oldest = shown.reduce((best, c) => ((parseInstantMs(c.as_of) ?? 0) < (parseInstantMs(best.as_of) ?? 0) ? c : best));
    const view: AggregateView = {
      kind: "empire_aggregate_view",
      purpose: "dashboard_display_only",
      empire_id: entry.empire_id,
      entity_set_hash: entry.entity_set_hash,
      metric_id: entry.metric_id,
      metric_version: entry.metric_version,
      // Delvis = minst én entitet i GRANTETS sett mangler et vist bidrag (ikke tilgang, eller aldri levert), ikke bare «færre enn oppføringen har» (B-M1).
      partial: shown.length < proof.entities.length,
      restricted_finance_entity_ids: revalidated.restricted_finance_entity_ids.filter((entityId) => shownIds.has(entityId)),
      contributions: shown,
      rollup: rollupKpi(definition, shown.map((c) => c.value)),
      as_of: oldest.as_of,
      stored_at_ms: entry.stored_at_ms,
      expires_at_ms: entry.expires_at_ms,
      does_not_serve: AGGREGATE_VIEW_EXCLUSIONS
    };
    return { status: "hit", view: deepFreeze(view) };
  }

  /** Strenge krav til en oppføring fra lagringen (den er en port og dermed ikke betrodd): form, nøkkelsamsvar, TTL-tak, rekkefølge og at hvert bidrag ligger innenfor beviset. */
  private validEntry(raw: unknown, key: string, proof: NavigationProof, metricId: string, metricVersion: number, now: number): CachedAggregate | undefined {
    const parsed = CachedAggregateSchema.safeParse(raw);
    if (!parsed.success) return undefined;
    const entry = parsed.data;
    if (entry.key !== key || entry.empire_id !== proof.empire_id || entry.entity_set_hash !== proof.entity_set_hash) return undefined;
    if (entry.metric_id !== metricId || entry.metric_version !== metricVersion) return undefined;
    const ttl = entry.expires_at_ms - entry.stored_at_ms;
    if (ttl < 1 || ttl > AGGREGATE_CACHE_MAX_TTL_MS || entry.stored_at_ms > now + AGGREGATE_CACHE_CLOCK_SKEW_MS) return undefined;
    const ids = entry.contributions.map((c) => c.entity_id);
    if (!sortedUnique(ids)) return undefined;
    const inScope = new Set(proof.entities.map((entity) => entity.entity_id));
    if (ids.some((id) => !inScope.has(id))) return undefined;
    const definition = this.registry.get(metricId, metricVersion);
    if (definition === undefined) return undefined;
    try {
      for (const contribution of entry.contributions) validateKpiValue(definition, contribution.value);
    } catch {
      return undefined;
    }
    return entry;
  }

  private async dropAndMiss(key: string, reason: "expired" | "stale_epochs" | "invalid_entry"): Promise<AggregateReadResult> {
    // Best effort: en oppføring som ikke lenger kan brukes fjernes, men en feil her endrer ikke utfallet (miss).
    await callPort(() => this.ports.store.purge({ kind: "key", key }));
    return { status: "miss", reason };
  }

  private async authorizedAmong(
    proof: NavigationProof,
    entityIds: readonly string[]
  ): Promise<{ readonly kind: "ok"; readonly allowed: ReadonlySet<string> } | { readonly kind: "failed"; readonly reason: "access_source_unavailable" | "access_source_invalid" }> {
    const answered = await callPort(() =>
      this.ports.access.authorized({ user_id: proof.user_id, session_id: proof.session_id, empire_id: proof.empire_id, entity_ids: entityIds })
    );
    if (!answered.ok) return { kind: "failed", reason: "access_source_unavailable" };
    const answer: unknown = answered.value;
    if (!(answer instanceof Set)) return { kind: "failed", reason: "access_source_invalid" };
    const asked = new Set(entityIds);
    // ÉN gjennomgang validerer OG tar øyeblikksbildet (B-L9): svaret er et objekt vi ikke eier, så `has()`/iteratoren stoles aldri på etter valideringen (en Set-subklasse med tom iterasjon og
    // `has() = true` autoriserer ingenting, og en iterator som svarer ulikt andre gang gir ikke et annet svar enn det som ble validert). Et gyldig svar har høyst like mange elementer
    // som det ble spurt om; flere (en iterator som aldri tar slutt) er ugyldig, så en fiendtlig port kan ikke holde oss i en uendelig løkke.
    const allowed = new Set<string>();
    let steps = 0;
    try {
      for (const id of answer as Set<unknown>) {
        steps += 1;
        // Et svar om en entitet vi ikke spurte om er en kilde som ikke kan stoles på.
        if (steps > asked.size || typeof id !== "string" || !asked.has(id)) return { kind: "failed", reason: "access_source_invalid" };
        allowed.add(id);
      }
    } catch {
      return { kind: "failed", reason: "access_source_invalid" };
    }
    return { kind: "ok", allowed };
  }
}
