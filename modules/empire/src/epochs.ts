import { z } from "zod";
import { EMPIRE_GRANT_MAX_ENTITIES } from "./grant.ts";
import { EpochNumberSchema, IdentifierSchema } from "./identifiers.ts";

/**
 * K5 (WP-MCE0, E09): epokene, invalideringstabellen og porten for avlesning. Et Empire-grant er en KORTLEVD CACHE av autoritet, aldri autoriteten selv: det bærer FIRE epoker
 * (stempel av den autoritative tilstanden det ble utledet fra), og enhver eldre epoke gir avvisning umiddelbart - ikke først ved TTL. Telleren og bump-API-et ligger i
 * `epoch-book.ts`; her ligger kontrakten alle implementasjoner (prosess-lokal i denne pakken, DB i MCE2) deler.
 *
 * Modellen: hver epoke er en SUM av monotone tellere for nøyaktig de entitetene/brukeren/empire som grantet dekker. En hendelse bumper én teller; summen for de grantene som
 * berøres vokser strengt, summen for alle andre er uendret. Dermed trengs ingen oppslag av «hvilke grants er levende»: et grant dør av at epokene det bærer ikke lenger stemmer.
 *
 *  - membership_epoch: (bruker, entitet) for hver entitet i settet. Bumpes av medlemskap/rolle endret.
 *  - policy_epoch: global sikkerhetspolicy + Company Lock per entitet i settet.
 *  - tier_epoch: tier per entitet i settet.
 *  - empire_epoch: empire-sammensetning + entitetens livssyklus (suspendert/fjernet) + fjerning av entiteten fra DENNE empire.
 *
 * Tre hendelser endrer ikke en epoke, men er likevel autoritative: enhet/sesjon tilbakekalt og risiko eskalert er monotone FAKTA (tilbakekalling aldri angres) som avlesningen
 * rapporterer, og restricted finans er kun en merking (navigasjon kan fortsette, restricted kapabilitet krever step-up).
 */

/** Frosset (fiks-runde 1, A-M2): `as const` er kun typenivå, og verifikasjonen itererer denne listen kjøretid, så en muterbar eksport ville vært delt, muterbar sikkerhetstilstand. */
export const EPOCH_NAMES = Object.freeze(["membership_epoch", "policy_epoch", "tier_epoch", "empire_epoch"] as const);
export type EpochName = (typeof EPOCH_NAMES)[number];
export type Epochs = { readonly [Name in EpochName]: number };

export const EpochsSchema = z
  .object({
    membership_epoch: EpochNumberSchema,
    policy_epoch: EpochNumberSchema,
    tier_epoch: EpochNumberSchema,
    empire_epoch: EpochNumberSchema
  })
  .strict();

export class EpochEventError extends Error {
  readonly issues: readonly string[];
  constructor(message: string, issues: readonly string[] = []) {
    super(message);
    this.name = "EpochEventError";
    this.issues = issues;
  }
}

export class EpochOverflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EpochOverflowError";
  }
}

export class EpochStateError extends Error {
  readonly issues: readonly string[];
  constructor(message: string, issues: readonly string[] = []) {
    super(message);
    this.name = "EpochStateError";
    this.issues = issues;
  }
}

export const EPOCH_EVENT_TYPES = Object.freeze([
  "membership_changed",
  "entity_suspended",
  "entity_removed",
  "entity_removed_from_empire",
  "empire_composition_changed",
  "tier_changed",
  "company_lock_changed",
  "security_policy_changed",
  "device_revoked",
  "session_revoked",
  "risk_escalated",
  "finance_restricted"
] as const);
export type EpochEventType = (typeof EPOCH_EVENT_TYPES)[number];

export const EpochEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("membership_changed"), user_id: IdentifierSchema, entity_id: IdentifierSchema }).strict(),
  z.object({ type: z.literal("entity_suspended"), entity_id: IdentifierSchema }).strict(),
  z.object({ type: z.literal("entity_removed"), entity_id: IdentifierSchema }).strict(),
  z.object({ type: z.literal("entity_removed_from_empire"), empire_id: IdentifierSchema, entity_id: IdentifierSchema }).strict(),
  z.object({ type: z.literal("empire_composition_changed"), empire_id: IdentifierSchema }).strict(),
  z.object({ type: z.literal("tier_changed"), entity_id: IdentifierSchema }).strict(),
  z.object({ type: z.literal("company_lock_changed"), entity_id: IdentifierSchema }).strict(),
  z.object({ type: z.literal("security_policy_changed") }).strict(),
  z.object({ type: z.literal("device_revoked"), device_key_id: IdentifierSchema }).strict(),
  z.object({ type: z.literal("session_revoked"), session_id: IdentifierSchema }).strict(),
  z.object({ type: z.literal("risk_escalated"), user_id: IdentifierSchema, at_ms: EpochNumberSchema }).strict(),
  z.object({ type: z.literal("finance_restricted"), entity_id: IdentifierSchema }).strict()
]);
export type EpochEvent = z.infer<typeof EpochEventSchema>;

/** Hva en hendelse gjør med levende grants (`invalidatesGrant`). */
export interface GrantInvalidationRule {
  /** Ugyldiggjør hendelsen (noen) levende grants? */
  readonly invalidates_grants: boolean;
  /** `epoch_bump`: berørte grants dør fordi en epoke de bærer er eldre. `immediate_revocation`: et monotont tilbakekallsfaktum avvises uavhengig av epoker. `none`: ingen effekt på grants. */
  readonly mode: "epoch_bump" | "immediate_revocation" | "none";
  /** Hvilke av de fire epokene hendelsen bumper (for berørte grants). */
  readonly bumps: readonly EpochName[];
  /** Hendelsen krever at restricted/sensitive kapabiliteter går via step-up (evaluert av Policy Gateway, ikke her). */
  readonly step_up_required: boolean;
  readonly rationale: string;
}

function rule(
  invalidates_grants: boolean,
  mode: GrantInvalidationRule["mode"],
  bumps: readonly EpochName[],
  step_up_required: boolean,
  rationale: string
): GrantInvalidationRule {
  return Object.freeze({ invalidates_grants, mode, bumps: Object.freeze([...bumps]), step_up_required, rationale });
}

/**
 * INVALIDERINGSTABELLEN: hendelsestype -> effekt på levende grants. Tabell (data), ikke en if-kjede, dypfrosset, og verifisert mot den faktiske `EpochBook`-oppførselen
 * av en differensialtest. Endring av hva en hendelse ugyldiggjør er en endring av sikkerhetspolicyen.
 */
export const GRANT_INVALIDATION_TABLE: Readonly<Record<EpochEventType, GrantInvalidationRule>> = Object.freeze({
  membership_changed: rule(true, "epoch_bump", ["membership_epoch"], false, "Medlemskap eller rolle endret: neste bruk av grant for samme bruker og entitet avvises."),
  entity_suspended: rule(true, "epoch_bump", ["empire_epoch"], false, "Entitet suspendert: alle grants som inneholder entiteten avvises."),
  entity_removed: rule(true, "epoch_bump", ["empire_epoch"], false, "Entitet fjernet: alle grants som inneholder entiteten avvises."),
  entity_removed_from_empire: rule(true, "epoch_bump", ["empire_epoch"], false, "Entitet fjernet fra empire: grants for den empire som inneholder entiteten avvises."),
  empire_composition_changed: rule(true, "epoch_bump", ["empire_epoch"], false, "Empire-sammensetning endret: alle grants for empire avvises."),
  tier_changed: rule(true, "epoch_bump", ["tier_epoch"], false, "Tier omklassifisert: alle grants som inneholder entiteten avvises."),
  company_lock_changed: rule(true, "epoch_bump", ["policy_epoch"], true, "Company Lock endret: grants med entiteten avvises og ny vurdering/step-up kreves."),
  security_policy_changed: rule(true, "epoch_bump", ["policy_epoch"], true, "Global sikkerhetspolicy endret: alle grants avvises og ny vurdering/step-up kreves."),
  device_revoked: rule(true, "immediate_revocation", [], false, "Enhetsnøkkel tilbakekalt: grants bundet til enheten avvises, også for et bevis signert med nøkkelen."),
  session_revoked: rule(true, "immediate_revocation", [], false, "Sesjon tilbakekalt: grants bundet til sesjonen avvises."),
  risk_escalated: rule(true, "immediate_revocation", [], true, "Risiko eskalert for bruker: grants utstedt til og med tidspunktet avvises og step-up kreves."),
  finance_restricted: rule(false, "none", [], true, "Finans/restricted: navigasjon kan fortsette, men restricted kapabilitet krever step-up.")
});

export function issuesOf(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join(".") || "(root)"}:${issue.code}`);
}

export function parseEpochEvent(value: unknown): EpochEvent {
  let parsed: ReturnType<typeof EpochEventSchema.safeParse>;
  try {
    parsed = EpochEventSchema.safeParse(value);
  } catch {
    throw new EpochEventError("invalid_epoch_event");
  }
  if (!parsed.success) throw new EpochEventError("invalid_epoch_event", issuesOf(parsed.error));
  return parsed.data;
}

/** Raden i invalideringstabellen for hendelsen (samme objekt som tabellen). Ugyldig hendelse kaster `EpochEventError`. */
export function invalidatesGrant(event: EpochEvent): GrantInvalidationRule {
  return GRANT_INVALIDATION_TABLE[parseEpochEvent(event).type];
}

/** Hva en avlesning gjelder: hvem/hva et grant dekker. `entity_ids` er unike og 1-64. */
export const EpochScopeSchema = z
  .object({
    user_id: IdentifierSchema,
    session_id: IdentifierSchema,
    device_key_id: IdentifierSchema,
    empire_id: IdentifierSchema,
    entity_ids: z
      .array(IdentifierSchema)
      .min(1)
      .max(EMPIRE_GRANT_MAX_ENTITIES)
      .refine((ids) => new Set(ids).size === ids.length, { message: "duplicate_entity_ids" })
  })
  .strict();
export interface EpochScope {
  readonly user_id: string;
  readonly session_id: string;
  readonly device_key_id: string;
  readonly empire_id: string;
  readonly entity_ids: readonly string[];
}

export function parseEpochScope(value: unknown): EpochScope {
  let parsed: ReturnType<typeof EpochScopeSchema.safeParse>;
  try {
    parsed = EpochScopeSchema.safeParse(value);
  } catch {
    throw new EpochEventError("invalid_epoch_scope");
  }
  if (!parsed.success) throw new EpochEventError("invalid_epoch_scope", issuesOf(parsed.error));
  return parsed.data;
}

export interface EpochReading {
  readonly epochs: Epochs;
  readonly device_key_revoked: boolean;
  readonly session_revoked: boolean;
  /** Grants utstedt ved eller før dette tidspunktet (ms) for brukeren er ugyldige; `null` = ingen risikohendelse. */
  readonly risk_void_before_ms: number | null;
  /** Entitetene i settet som er merket restricted finans (navigasjon kan fortsette; restricted kapabilitet krever step-up). */
  readonly restricted_finance_entity_ids: readonly string[];
}

/** Streng form av en avlesning (verifikasjonen validerer alt en `EpochSource` leverer: en ugyldig avlesning er aldri «ok»). */
export const EpochReadingSchema = z
  .object({
    epochs: EpochsSchema,
    device_key_revoked: z.boolean(),
    session_revoked: z.boolean(),
    risk_void_before_ms: EpochNumberSchema.nullable(),
    restricted_finance_entity_ids: z.array(IdentifierSchema).max(EMPIRE_GRANT_MAX_ENTITIES)
  })
  .strict();

/** PORT: leverer gjeldende epoker og tilbakekallsfakta for et grants scope. Kast/avvist løfte/ugyldig svar = verifikasjonen avviser (fail-closed). */
export interface EpochSource {
  read(scope: EpochScope): EpochReading | Promise<EpochReading>;
}

export type EpochGrantView = EpochScope & { readonly issued_at_ms: number };
const EpochGrantViewSchema = EpochScopeSchema.extend({ issued_at_ms: EpochNumberSchema }).strict();

/**
 * Ugyldiggjør `event` et grant med dette scopet og utstedelsestidspunktet? Presis (kun grants der bruker/entitet/empire/enhet/sesjon/tid stemmer), og i samsvar med
 * invalideringstabellen: en hendelse tabellen sier ikke ugyldiggjør, ugyldiggjør aldri (restricted finans).
 */
export function eventInvalidatesGrant(event: EpochEvent, grant: EpochGrantView): boolean {
  const parsedEvent = parseEpochEvent(event);
  let parsedGrant: ReturnType<typeof EpochGrantViewSchema.safeParse>;
  try {
    parsedGrant = EpochGrantViewSchema.safeParse(grant);
  } catch {
    throw new EpochEventError("invalid_epoch_scope");
  }
  if (!parsedGrant.success) throw new EpochEventError("invalid_epoch_scope", issuesOf(parsedGrant.error));
  const g = parsedGrant.data;
  if (!GRANT_INVALIDATION_TABLE[parsedEvent.type].invalidates_grants) return false;
  switch (parsedEvent.type) {
    case "membership_changed":
      return g.user_id === parsedEvent.user_id && g.entity_ids.includes(parsedEvent.entity_id);
    case "entity_suspended":
    case "entity_removed":
    case "tier_changed":
    case "company_lock_changed":
      return g.entity_ids.includes(parsedEvent.entity_id);
    case "entity_removed_from_empire":
      return g.empire_id === parsedEvent.empire_id && g.entity_ids.includes(parsedEvent.entity_id);
    case "empire_composition_changed":
      return g.empire_id === parsedEvent.empire_id;
    case "security_policy_changed":
      return true;
    case "device_revoked":
      return g.device_key_id === parsedEvent.device_key_id;
    case "session_revoked":
      return g.session_id === parsedEvent.session_id;
    case "risk_escalated":
      return g.user_id === parsedEvent.user_id && g.issued_at_ms <= parsedEvent.at_ms;
    case "finance_restricted":
      return false;
  }
}
