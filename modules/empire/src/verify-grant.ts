import { AuthStrengthSchema, type AuthStrength } from "@jarvis/contracts";
import { z } from "zod";
import { EPOCH_NAMES, EpochReadingSchema, type EpochReading, type EpochScope, type EpochSource, type Epochs } from "./epochs.ts";
import {
  EMPIRE_GRANT_DEFAULT_CLOCK_SKEW_MS,
  EMPIRE_GRANT_MAX_CLOCK_SKEW_MS,
  EMPIRE_GRANT_MAX_ENTITIES,
  EMPIRE_GRANT_MAX_TTL_MS,
  EMPIRE_GRANT_MIN_AUTH_STRENGTH,
  EMPIRE_POSSESSION_WINDOW_MS,
  EmpireGrantSchema,
  computeEntitySetHash,
  empireGrantSigningBytes,
  empirePossessionSigningBytes,
  isCanonicalEntityList,
  type EntityGrantEntry
} from "./grant.ts";
import { Ed25519SignatureSchema, IdentifierSchema, compareStrings } from "./identifiers.ts";
import { parseInstantMs } from "./instant.ts";
import { callPort } from "./ports.ts";
import type { ReplayGuard } from "./replay-guard.ts";
import { TierInputsSchema, TierSchema, computeEffectiveTier, maxTier, tierRank, type Tier } from "./tiers.ts";

/**
 * K4/K8 (WP-MCE0, E08-E10, E17): verifikasjon av et EmpireGrant. Resultatet er et NAVIGASJONSBEVIS - et punktvis, tidsbegrenset faktum om at «denne enheten/sesjonen kan navigere
 * mellom disse entitetene akkurat nå». Det er ALDRI en identitet, aldri en verktøy-/DB-autorisasjon, aldri en credential og aldri nok til en klasse D-handling:
 * Policy Gateway og Tool Gateway kjenner det ikke (det er ikke en `IdentityContext`, og det dekker eksplisitt ikke verktøy-/DB-autorisasjon, klasse D, restricted finans, høyere tier
 * eller andre empire; se `NAVIGATION_PROOF_EXCLUSIONS`). Hver sensitiv handling avgjøres av gjeldende autoritativ tilstand, ikke av grantet.
 *
 * Rekkefølgen er fastlagt og testet: ingen kildeoppslag og ingen replay-forbruk skjer før grantets signatur OG besittelsesbevis er verifisert, og jti forbrukes SIST - en avvisning
 * (uansett grunn) brenner aldri et grant. Alle porter feiler lukket. Funksjonen kaster aldri: enhver feil er en avvisning (`ok: false`).
 */

/**
 * Hva et navigasjonsbevis IKKE dekker (maskinlesbart, så en bruker av beviset ikke kan «glemme» det). FROSSET (fiks-runde 1, A-M2): beviset deler denne listen
 * (`proof.does_not_cover`), så en ufrosset liste ville latt en mottaker av ett bevis endre feltet for ALLE bevis.
 */
export const NAVIGATION_PROOF_EXCLUSIONS = Object.freeze([
  "tool_or_db_authorization",
  "class_d_action",
  "finance_restricted_capability",
  "higher_tier_entity",
  "cross_empire"
] as const);
export type NavigationProofExclusion = (typeof NAVIGATION_PROOF_EXCLUSIONS)[number];

/**
 * Avvisningsgrunner. `reason` er for REVISJON og intern bruk (fiks-runde 1, A-I9): uten gyldig utstedersignatur kan en uautentisert part kun få `malformed_grant`, `invalid_signature` eller
 * `invalid_context`, men dypere årsaker (stale, tier, tilbakekall) når en innehaver av et signert grant. MCE2 bør ikke eksponere `reason` utad (generisk avvisning mot klienten).
 * `verifyEmpireGrant` verifiserer heller ikke at brukeren HAR medlemskap/rolle i hver entitet nå, kun at ingen hendelse har skjedd siden utstederens snapshot (A-I4): annen navigasjon enn
 * aggregat-lesing (som sjekker `EntityAccessSource` per lesing) må ha en egen per-entitet-sjekk.
 */
export const VERIFY_DENY_REASONS = Object.freeze([
  "invalid_context",
  "malformed_grant",
  "invalid_signature",
  "verifier_unavailable",
  "entities_not_canonical",
  "entity_set_hash_mismatch",
  "ttl_exceeded",
  "expired",
  "issued_in_future",
  "auth_too_weak",
  "tier_not_grantable",
  "session_mismatch",
  "device_mismatch",
  "pop_invalid",
  "pop_not_fresh",
  "device_revoked",
  "session_revoked",
  "risk_revoked",
  "epoch_source_unavailable",
  "epoch_source_invalid",
  "epoch_ahead",
  "stale_membership_epoch",
  "stale_policy_epoch",
  "stale_tier_epoch",
  "stale_empire_epoch",
  "entity_source_unavailable",
  "entity_unresolved",
  "entity_not_active",
  "tier_exceeds_grant",
  "tier_mismatch",
  "replay_guard_unavailable",
  "grant_replayed",
  "invalid_proof",
  "internal_error"
] as const);
export type VerifyDenyReason = (typeof VERIFY_DENY_REASONS)[number];

/**
 * PORT: kryptografisk verifikasjon. Pakken har INGEN nøkkelhåndtering - MCE2 kobler porten til eksisterende enhets-/sesjonsnøkler (Ed25519). Begge metoder må svare NØYAKTIG `true`
 * for å bestå (truthy/ikke-boolsk = avvist); et kast eller avvist løfte er `verifier_unavailable` (fail-closed, aldri «ok»).
 *  - `verifyGrantSignature`: utsteders Ed25519-signatur over `signing_bytes` (= `empireGrantSigningBytes`).
 *  - `verifyPossession`: signaturen er laget av PRIVATNØKKELEN til `device_key_id` over besittelsesbytes (= `empirePossessionSigningBytes`).
 * Porten har ingen tidsavbrudd her: kalleren (MCE2) setter frister, og en hengende port gir et hengende kall, aldri et bestått.
 */
export interface GrantVerifier {
  verifyGrantSignature(input: { readonly signing_bytes: Uint8Array; readonly signature: string }): boolean | Promise<boolean>;
  verifyPossession(input: { readonly device_key_id: string; readonly signing_bytes: Uint8Array; readonly signature: string }): boolean | Promise<boolean>;
}

export const ENTITY_LIFECYCLES = Object.freeze(["active", "suspended", "removed"] as const);
export type EntityLifecycle = (typeof ENTITY_LIFECYCLES)[number];

/**
 * Levende tilstand for en entitet (fra MC-laget, org = tenant): livssyklus, DAGENS inventar for tier-gulvet (K1) og eventuelt LAGRET tier. Lagret tier kan ligge over gulvet
 * (nedgradering krever klasse D), og teller da som entitetens effektive tier.
 */
export const EntityStateSchema = z
  .object({
    lifecycle: z.enum(ENTITY_LIFECYCLES),
    tier_inputs: TierInputsSchema,
    held_tier: TierSchema.optional()
  })
  .strict();
export type EntityState = z.infer<typeof EntityStateSchema>;

/**
 * PORT: levende entitetstilstand for en liste av entitets-ID-er. Må svare med et `Map`; alt annet, et kast eller et avvist løfte er `entity_source_unavailable` (fail-closed).
 * KILDEN MÅ GARANTERE FULLSTENDIGHET (fiks-runde 1, A-I3): «tomt inventar» og «ukjent inventar» gir begge gulvet T1 (en ukjent entitet gir derimot `entity_unresolved`), så et ufullstendig
 * inventar kan SENKE den effektive tieren. MCE2 bør kreve `held_tier` fra den autoritative tabellen (lagret tier teller som MAKS mot gulvet og kan aldri senke det).
 */
export interface EntityStateSource {
  statesOf(entityIds: readonly string[]): ReadonlyMap<string, EntityState> | Promise<ReadonlyMap<string, EntityState>>;
}

export interface PossessionProof {
  /** Ed25519-signatur (base64) over `empirePossessionSigningBytes`, laget med enhetens privatnøkkel. */
  readonly signature: string;
  /** Presentasjonstidspunktet beviset er signert over (kanonisk instant). Må ligge innenfor `EMPIRE_POSSESSION_WINDOW_MS` av verifikasjonsklokken. */
  readonly presented_at: string;
}

/** Den som PRESENTERER grantet: sesjonen og enhetsnøkkelen kallet faktisk kommer fra (fra transportens autentiserte sesjon, aldri fra grantet) og besittelsesbeviset. */
export interface GrantPresenter {
  readonly session_id: string;
  readonly device_key_id: string;
  readonly proof: PossessionProof;
}

export interface VerifyEmpireGrantContext {
  /** Verifikasjonsklokken (ms siden epoken). Injiseres: pakken leser aldri systemklokken. */
  readonly now_ms: number;
  /** Toleranse for utstedelse «i fremtiden» (0-30 s, standard 5 s). Gjelder aldri utløpet. */
  readonly clock_skew_ms?: number;
  /** Kan bare STRAMME INN (standard `active`; `passive` gir aldri et grant). */
  readonly min_auth_strength?: AuthStrength;
  readonly presenter: GrantPresenter;
  readonly verifier: GrantVerifier;
  readonly epochs: EpochSource;
  readonly entities: EntityStateSource;
  readonly replay: ReplayGuard;
}

export type SecurityEventKind =
  | "grant_forged_suspected"
  | "grant_theft_suspected"
  | "revoked_credential_used"
  | "grant_epoch_inconsistent"
  | "grant_integrity_violation"
  | "grant_replayed";

/**
 * Sikkerhetshendelse som DATA (pakken skriver aldri revisjon selv; MCE2 ruter den til audit/incident). `claims_verified: false` betyr at signaturen ikke er bekreftet, og da
 * tilskrives INGEN påstand i grantet noen (ingen bruker/sesjon/jti): en forfalsker kan ikke få en annen bruker til å se mistenkelig ut.
 */
export interface EmpireSecurityEvent {
  readonly kind: SecurityEventKind;
  readonly reason: VerifyDenyReason;
  readonly claims_verified: boolean;
  readonly jti?: string;
  readonly user_id?: string;
  readonly empire_id?: string;
  readonly grant_session_id?: string;
  readonly grant_device_key_id?: string;
  readonly presenter_session_id?: string;
  readonly presenter_device_key_id?: string;
}

/** Kun en typemerking (ingen kjøretidsverdi): hindrer at en håndlaget objektliteral typesjekker som et verifisert bevis. Kjøretidsvakten er `isVerifiedNavigationProof`. */
export declare const navigationProofBrand: unique symbol;

/** Verifisert, frosset navigasjonsbevis. Typen er «merket»: bare `verifyEmpireGrant` lager verdier som `isVerifiedNavigationProof` godtar. */
export interface NavigationProof {
  readonly [navigationProofBrand]: true;
  readonly kind: "empire_navigation_proof";
  readonly purpose: "navigation_only";
  readonly jti: string;
  readonly user_id: string;
  readonly session_id: string;
  readonly device_key_id: string;
  readonly empire_id: string;
  readonly tier: Tier;
  readonly auth_strength: AuthStrength;
  readonly entities: readonly EntityGrantEntry[];
  readonly entity_set_hash: string;
  readonly epochs: Epochs;
  readonly issued_at_ms: number;
  readonly expires_at_ms: number;
  readonly verified_at_ms: number;
  /** Entiteter i settet der restricted finans/kapabilitet krever step-up selv om navigasjon er lov. */
  readonly restricted_finance_entity_ids: readonly string[];
  readonly does_not_cover: readonly NavigationProofExclusion[];
}

export type Denial = { readonly ok: false; readonly reason: VerifyDenyReason; readonly security_event?: EmpireSecurityEvent };

export type EmpireGrantVerification = { readonly ok: true; readonly proof: NavigationProof } | Denial;

const verifiedProofs = new WeakSet<object>();

/** Sant bare for et objekt `verifyEmpireGrant` selv har laget (identitet, ikke form): en kopi, en JSON-runde, en klone eller et objekt med proof som prototype er ikke verifisert. */
export function isVerifiedNavigationProof(value: unknown): value is NavigationProof {
  return typeof value === "object" && value !== null && verifiedProofs.has(value);
}

/**
 * Verifisert og IKKE UTLØPT på tidspunktet `nowMs` - dette sier KUN noe om tid (fiks-runde 1, A-L3; tidligere `isNavigationProofLive`, omdøpt fordi «live» lovet mer enn det holder). Utløpet er
 * eksklusivt: ved `expires_at_ms` er beviset dødt. Et ikke-utløpt bevis kan fortsatt være ugyldig: en tier-bump, et tilbakekall eller en fjernet entitet etter verifikasjonen sees IKKE her.
 * REVALIDER (`revalidateNavigationProof`) mot gjeldende tilstand før en sensitiv navigasjon eller en handling som bygger på beviset.
 */
export function isNavigationProofUnexpired(proof: NavigationProof, nowMs: number): boolean {
  return isVerifiedNavigationProof(proof) && Number.isSafeInteger(nowMs) && nowMs < proof.expires_at_ms;
}

const AUTH_RANK: Readonly<Record<AuthStrength, number>> = Object.freeze({ passive: 0, active: 1, signed: 2 });

const PresenterSchema = z
  .object({
    session_id: IdentifierSchema,
    device_key_id: IdentifierSchema,
    proof: z.object({ signature: z.string().min(1).max(512), presented_at: z.string().min(1).max(64) }).strict()
  })
  .strict();

interface NormalizedContext {
  readonly now: number;
  readonly skew: number;
  readonly minAuth: AuthStrength;
  readonly presenter: z.infer<typeof PresenterSchema>;
  readonly verifier: GrantVerifier;
  readonly epochs: EpochSource;
  readonly entities: EntityStateSource;
  readonly replay: ReplayGuard;
}

function hasMethods(port: unknown, ...names: readonly string[]): boolean {
  if (typeof port !== "object" || port === null) return false;
  const record = port as Record<string, unknown>;
  return names.every((name) => typeof record[name] === "function");
}

function normalizeContext(ctx: unknown): NormalizedContext | undefined {
  try {
    if (typeof ctx !== "object" || ctx === null) return undefined;
    const c = ctx as Record<string, unknown>;
    const now = c["now_ms"];
    if (typeof now !== "number" || !Number.isSafeInteger(now) || now < 0) return undefined;
    const skewInput = c["clock_skew_ms"];
    let skew = EMPIRE_GRANT_DEFAULT_CLOCK_SKEW_MS;
    if (skewInput !== undefined) {
      if (typeof skewInput !== "number" || !Number.isSafeInteger(skewInput) || skewInput < 0 || skewInput > EMPIRE_GRANT_MAX_CLOCK_SKEW_MS) return undefined;
      skew = skewInput;
    }
    let minAuth: AuthStrength = EMPIRE_GRANT_MIN_AUTH_STRENGTH;
    const minAuthInput = c["min_auth_strength"];
    if (minAuthInput !== undefined) {
      const parsedAuth = AuthStrengthSchema.safeParse(minAuthInput);
      if (!parsedAuth.success) return undefined;
      // Kan bare stramme inn: en lavere verdi enn standarden svekker aldri kravet.
      if (AUTH_RANK[parsedAuth.data] > AUTH_RANK[minAuth]) minAuth = parsedAuth.data;
    }
    const presenter = PresenterSchema.safeParse(c["presenter"]);
    if (!presenter.success) return undefined;
    if (!hasMethods(c["verifier"], "verifyGrantSignature", "verifyPossession")) return undefined;
    if (!hasMethods(c["epochs"], "read")) return undefined;
    if (!hasMethods(c["entities"], "statesOf")) return undefined;
    if (!hasMethods(c["replay"], "consume")) return undefined;
    return {
      now,
      skew,
      minAuth,
      presenter: presenter.data,
      verifier: c["verifier"] as GrantVerifier,
      epochs: c["epochs"] as EpochSource,
      entities: c["entities"] as EntityStateSource,
      replay: c["replay"] as ReplayGuard
    };
  } catch {
    return undefined;
  }
}

function deny(reason: VerifyDenyReason, security_event?: EmpireSecurityEvent): Denial {
  return security_event === undefined ? { ok: false, reason } : { ok: false, reason, security_event };
}

function parseGrant(grant: unknown): z.infer<typeof EmpireGrantSchema> | undefined {
  try {
    // Billig størrelsesgrense FØR skjemaet: zod parser alle elementer i en array selv om lengden er for stor.
    if (typeof grant === "object" && grant !== null) {
      const entities = (grant as { entities?: unknown }).entities;
      if (Array.isArray(entities) && entities.length > EMPIRE_GRANT_MAX_ENTITIES) return undefined;
    }
    const parsed = EmpireGrantSchema.safeParse(grant);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Det en hendelse tilskriver (kun etter at signaturen er bekreftet): grantets egne, verifiserte identifikatorer. */
interface EventSubject {
  readonly jti: string;
  readonly user_id: string;
  readonly empire_id: string;
  readonly session_id: string;
  readonly device_key_id: string;
}

function verifiedEvent(
  kind: SecurityEventKind,
  reason: VerifyDenyReason,
  subject: EventSubject,
  presenter?: NormalizedContext["presenter"]
): EmpireSecurityEvent {
  return {
    kind,
    reason,
    claims_verified: true,
    jti: subject.jti,
    user_id: subject.user_id,
    empire_id: subject.empire_id,
    grant_session_id: subject.session_id,
    grant_device_key_id: subject.device_key_id,
    ...(presenter === undefined ? {} : { presenter_session_id: presenter.session_id, presenter_device_key_id: presenter.device_key_id })
  };
}

/** Effektiv tier for en entitet: MAKS av gulvet fra levende inventar (K1) og lagret tier. Forespurt tier i inventaret teller aldri. */
function entityEffectiveTier(state: EntityState): Tier {
  const floor = computeEffectiveTier(state.tier_inputs).effective_tier;
  return state.held_tier === undefined ? floor : maxTier(floor, state.held_tier);
}

/**
 * K4/K8: verifiserer et grant mot konteksten. Kaster aldri. Se filhodet for rekkefølge og garantier; avvisningsgrunnene er `VERIFY_DENY_REASONS`, og
 * sikkerhetshendelser (forfalskning, tyveri/replay, tilbakekalt credential, epoke-inkonsistens) leveres som data i `security_event`.
 */
export async function verifyEmpireGrant(grant: unknown, ctx: VerifyEmpireGrantContext): Promise<EmpireGrantVerification> {
  try {
    return await verifyInner(grant, ctx);
  } catch {
    return deny("internal_error");
  }
}

async function verifyInner(grant: unknown, ctx: unknown): Promise<EmpireGrantVerification> {
  const context = normalizeContext(ctx);
  if (context === undefined) return deny("invalid_context");

  const parsed = parseGrant(grant);
  if (parsed === undefined) return deny("malformed_grant");
  const { signature, ...payload } = parsed;
  const presenter = context.presenter;

  // 1. Autentisitet først: ingen påstand i grantet brukes (eller tilskrives noen) før utsteders signatur er bekreftet.
  const signingBytes = empireGrantSigningBytes(payload);
  const signatureResult = await callPort(() => context.verifier.verifyGrantSignature({ signing_bytes: signingBytes, signature }));
  if (!signatureResult.ok) return deny("verifier_unavailable");
  if (signatureResult.value !== true) {
    return deny("invalid_signature", { kind: "grant_forged_suspected", reason: "invalid_signature", claims_verified: false });
  }

  // 2. Intern konsistens (utsteder har signert, men settet må være kanonisk og stemme med hashen): avvik tyder på utstederfeil eller kompromittert utstedernøkkel.
  if (!isCanonicalEntityList(payload.entities)) {
    return deny("entities_not_canonical", verifiedEvent("grant_integrity_violation", "entities_not_canonical", payload, presenter));
  }
  if (computeEntitySetHash(payload.entities) !== payload.entity_set_hash) {
    return deny("entity_set_hash_mismatch", verifiedEvent("grant_integrity_violation", "entity_set_hash_mismatch", payload, presenter));
  }

  // 3. Levetid: tak 5 minutter UANSETT hva utsteder sier, og utløpet har ingen toleranse (klokkeskjev gir aldri lengre levetid).
  const issuedAt = parseInstantMs(payload.issued_at);
  const expiresAt = parseInstantMs(payload.expires_at);
  if (issuedAt === undefined || expiresAt === undefined) return deny("malformed_grant");
  const ttl = expiresAt - issuedAt;
  if (ttl <= 0 || ttl > EMPIRE_GRANT_MAX_TTL_MS) return deny("ttl_exceeded");
  if (issuedAt > context.now + context.skew) return deny("issued_in_future");
  if (expiresAt <= context.now) return deny("expired");

  // 4. Autentiseringsstyrke og tier-grense.
  if (AUTH_RANK[payload.auth_strength] < AUTH_RANK[context.minAuth]) return deny("auth_too_weak");
  if (payload.tier === "T4") return deny("tier_not_grantable");

  // 5. Binding til sesjon og enhet (stjålet grant fra en annen sesjon/enhet).
  if (presenter.session_id !== payload.session_id) {
    return deny("session_mismatch", verifiedEvent("grant_theft_suspected", "session_mismatch", payload, presenter));
  }
  if (presenter.device_key_id !== payload.device_key_id) {
    return deny("device_mismatch", verifiedEvent("grant_theft_suspected", "device_mismatch", payload, presenter));
  }

  // 6. Besittelsesbevis (PoP): enhetsnøkkelen har signert NÅ over dette grantet.
  const popDenied = deny("pop_invalid", verifiedEvent("grant_theft_suspected", "pop_invalid", payload, presenter));
  const presentedAt = parseInstantMs(presenter.proof.presented_at);
  if (presentedAt === undefined || !Ed25519SignatureSchema.safeParse(presenter.proof.signature).success) return popDenied;
  if (Math.abs(presentedAt - context.now) > EMPIRE_POSSESSION_WINDOW_MS) return deny("pop_not_fresh");
  const possessionBytes = empirePossessionSigningBytes({
    jti: payload.jti,
    device_key_id: payload.device_key_id,
    session_id: payload.session_id,
    entity_set_hash: payload.entity_set_hash,
    presented_at: presenter.proof.presented_at
  });
  const possessionResult = await callPort(() =>
    context.verifier.verifyPossession({ device_key_id: payload.device_key_id, signing_bytes: possessionBytes, signature: presenter.proof.signature })
  );
  if (!possessionResult.ok) return deny("verifier_unavailable");
  if (possessionResult.value !== true) return popDenied;

  // 7-8. Gjeldende autoritativ tilstand: epoker, tilbakekall, entitetenes livssyklus og tier (K8). Samme sjekk gjøres igjen av `revalidateNavigationProof`.
  const authoritative = await checkAuthoritativeState(
    {
      jti: payload.jti,
      user_id: payload.user_id,
      session_id: payload.session_id,
      device_key_id: payload.device_key_id,
      empire_id: payload.empire_id,
      tier: payload.tier,
      entity_ids: payload.entities.map((entity) => entity.entity_id),
      epochs: {
        membership_epoch: payload.membership_epoch,
        policy_epoch: payload.policy_epoch,
        tier_epoch: payload.tier_epoch,
        empire_epoch: payload.empire_epoch
      },
      issued_at_ms: issuedAt
    },
    context,
    presenter
  );
  if (!authoritative.ok) return authoritative.denial;

  // 9. Replay: jti forbrukes SIST, atomisk, og først når alt annet er bestått.
  const replayResult = await callPort(() => context.replay.consume({ jti: payload.jti, expires_at_ms: expiresAt }, context.now));
  if (!replayResult.ok) return deny("replay_guard_unavailable");
  if (replayResult.value === "replayed") return deny("grant_replayed", verifiedEvent("grant_replayed", "grant_replayed", payload, presenter));
  if (replayResult.value !== "fresh") return deny("replay_guard_unavailable");

  const proof: NavigationProof = Object.freeze({
    kind: "empire_navigation_proof",
    purpose: "navigation_only",
    jti: payload.jti,
    user_id: payload.user_id,
    session_id: payload.session_id,
    device_key_id: payload.device_key_id,
    empire_id: payload.empire_id,
    tier: payload.tier,
    auth_strength: payload.auth_strength,
    entities: Object.freeze(payload.entities.map((entity) => Object.freeze({ entity_id: entity.entity_id, role: entity.role }))),
    entity_set_hash: payload.entity_set_hash,
    epochs: Object.freeze({
      membership_epoch: payload.membership_epoch,
      policy_epoch: payload.policy_epoch,
      tier_epoch: payload.tier_epoch,
      empire_epoch: payload.empire_epoch
    }),
    issued_at_ms: issuedAt,
    expires_at_ms: expiresAt,
    verified_at_ms: context.now,
    restricted_finance_entity_ids: authoritative.restricted_finance_entity_ids,
    does_not_cover: NAVIGATION_PROOF_EXCLUSIONS
    // Typemerket (`navigationProofBrand`) finnes ikke på kjøretid: den eneste måten å få et verdi `isVerifiedNavigationProof` godtar er å lage det her.
  }) as unknown as NavigationProof;
  verifiedProofs.add(proof);
  return { ok: true, proof };
}

const STALE_REASON: Readonly<Record<(typeof EPOCH_NAMES)[number], VerifyDenyReason>> = Object.freeze({
  membership_epoch: "stale_membership_epoch",
  policy_epoch: "stale_policy_epoch",
  tier_epoch: "stale_tier_epoch",
  empire_epoch: "stale_empire_epoch"
});

/** Validerer avlesningen STRENGT og at finans-listen kun peker på entiteter i settet. */
function parseReading(value: unknown, entityIds: readonly string[]): EpochReading | undefined {
  try {
    const parsed = EpochReadingSchema.safeParse(value);
    if (!parsed.success) return undefined;
    const known = new Set(entityIds);
    const restricted = parsed.data.restricted_finance_entity_ids;
    if (new Set(restricted).size !== restricted.length || restricted.some((entityId) => !known.has(entityId))) return undefined;
    return parsed.data;
  } catch {
    return undefined;
  }
}

function revocationReason(reading: EpochReading, issuedAtMs: number): "device_revoked" | "session_revoked" | "risk_revoked" | undefined {
  if (reading.device_key_revoked) return "device_revoked";
  if (reading.session_revoked) return "session_revoked";
  if (reading.risk_void_before_ms !== null && issuedAtMs <= reading.risk_void_before_ms) return "risk_revoked";
  return undefined;
}

/** Det som avgjøres mot gjeldende autoritativ tilstand: hvem/hva grantet (eller beviset) dekker, hvilke epoker det bærer og når det ble utstedt. */
interface AuthoritativeSubject extends EventSubject {
  readonly tier: Tier;
  readonly entity_ids: readonly string[];
  readonly epochs: Epochs;
  readonly issued_at_ms: number;
}

type AuthoritativeOutcome =
  | { readonly ok: true; readonly restricted_finance_entity_ids: readonly string[] }
  | { readonly ok: false; readonly denial: Denial };

/**
 * Steg 7-8 (samme logikk for et nytt grant og for en revalidering av et eksisterende bevis): epoker og tilbakekall fra `EpochSource`, deretter levende entitetstilstand fra
 * `EntityStateSource`. Rekkefølgen er fastlagt: tilbakekall (enhet, sesjon, risiko) -> epoke foran -> stale epoke (medlemskap, policy, tier, empire) -> kildefeil/ugyldig
 * entitet -> ikke aktiv -> tier høyere -> tier lavere. Begge kilder feiler lukket.
 */
async function checkAuthoritativeState(
  subject: AuthoritativeSubject,
  ports: { readonly epochs: EpochSource; readonly entities: EntityStateSource },
  presenter?: NormalizedContext["presenter"]
): Promise<AuthoritativeOutcome> {
  const scope: EpochScope = {
    user_id: subject.user_id,
    session_id: subject.session_id,
    device_key_id: subject.device_key_id,
    empire_id: subject.empire_id,
    entity_ids: subject.entity_ids
  };
  const readResult = await callPort(() => ports.epochs.read(scope));
  if (!readResult.ok) return { ok: false, denial: deny("epoch_source_unavailable") };
  const reading = parseReading(readResult.value, subject.entity_ids);
  if (reading === undefined) return { ok: false, denial: deny("epoch_source_invalid") };
  const revoked = revocationReason(reading, subject.issued_at_ms);
  if (revoked !== undefined) return { ok: false, denial: deny(revoked, verifiedEvent("revoked_credential_used", revoked, subject, presenter)) };
  if (EPOCH_NAMES.some((name) => subject.epochs[name] > reading.epochs[name])) {
    // Et grant kan ikke ha en epoke FORAN den autoritative tilstanden: epokekilden er satt tilbake, eller grantet er utstedt mot en annen tilstand.
    return { ok: false, denial: deny("epoch_ahead", verifiedEvent("grant_epoch_inconsistent", "epoch_ahead", subject, presenter)) };
  }
  for (const name of EPOCH_NAMES) {
    if (subject.epochs[name] < reading.epochs[name]) return { ok: false, denial: deny(STALE_REASON[name]) };
  }

  // Levende entitetstilstand og tier (K8): hver entitet må være aktiv, og effektiv tier (K1) må være nøyaktig grantets (same-tier).
  const entityResult = await callPort(() => ports.entities.statesOf(subject.entity_ids));
  if (!entityResult.ok || !(entityResult.value instanceof Map)) return { ok: false, denial: deny("entity_source_unavailable") };
  const states: EntityState[] = [];
  for (const entityId of subject.entity_ids) {
    const raw: unknown = entityResult.value.get(entityId);
    const state = raw === undefined ? undefined : EntityStateSchema.safeParse(raw);
    if (state === undefined || !state.success) return { ok: false, denial: deny("entity_unresolved") };
    states.push(state.data);
  }
  if (states.some((state) => state.lifecycle !== "active")) return { ok: false, denial: deny("entity_not_active") };
  const entityTiers = states.map(entityEffectiveTier);
  if (entityTiers.some((tier) => tierRank(tier) > tierRank(subject.tier))) return { ok: false, denial: deny("tier_exceeds_grant") };
  if (entityTiers.some((tier) => tierRank(tier) < tierRank(subject.tier))) return { ok: false, denial: deny("tier_mismatch") };

  return { ok: true, restricted_finance_entity_ids: Object.freeze([...reading.restricted_finance_entity_ids].sort(compareStrings)) };
}

export interface RevalidateNavigationProofContext {
  readonly now_ms: number;
  readonly epochs: EpochSource;
  readonly entities: EntityStateSource;
}

export type NavigationProofRevalidation = { readonly ok: true; readonly restricted_finance_entity_ids: readonly string[] } | Denial;

/**
 * Et navigasjonsbevis er en CACHE av autoritet: før en sensitiv navigasjon (eller en handling som bygger på beviset) skal innehaveren avgjøre mot GJELDENDE tilstand på nytt, ikke
 * stole på at beviset var gyldig da det ble laget. Revalideringen gjør nøyaktig de samme epoke-, tilbakekalls-, entitets- og tier-sjekkene som verifikasjonen (en tier-bump eller et
 * tilbakekall gjør et allerede verifisert bevis ugyldig umiddelbart), men forbruker ikke jti og krever ikke signatur/besittelse på nytt (beviset er allerede verifisert og er tidsbegrenset).
 * Kun bevis laget av `verifyEmpireGrant` godtas (`invalid_proof` ellers). Kaster aldri.
 */
export async function revalidateNavigationProof(proof: NavigationProof, ctx: RevalidateNavigationProofContext): Promise<NavigationProofRevalidation> {
  try {
    const c = ctx as unknown as Record<string, unknown> | null | undefined;
    const now = typeof c === "object" && c !== null ? c["now_ms"] : undefined;
    if (typeof now !== "number" || !Number.isSafeInteger(now) || now < 0 || !hasMethods(c?.["epochs"], "read") || !hasMethods(c?.["entities"], "statesOf")) {
      return deny("invalid_context");
    }
    if (!isVerifiedNavigationProof(proof)) return deny("invalid_proof");
    // Nedre grense (fiks-runde 1, B-L8): en klokke som står FØR verifikasjonstidspunktet (minus vanlig klokkeskjev) kan ikke forlenge bevisets levetid eller gi lesing/skriving mot en
    // «tilbakestilt» klokke. Gjelder alle som revaliderer (aggregat-cachen leser og skriver gjennom denne funksjonen).
    if (now < proof.verified_at_ms - EMPIRE_GRANT_DEFAULT_CLOCK_SKEW_MS) return deny("invalid_context");
    if (proof.expires_at_ms <= now) return deny("expired");
    const outcome = await checkAuthoritativeState(
      {
        jti: proof.jti,
        user_id: proof.user_id,
        session_id: proof.session_id,
        device_key_id: proof.device_key_id,
        empire_id: proof.empire_id,
        tier: proof.tier,
        entity_ids: proof.entities.map((entity) => entity.entity_id),
        epochs: proof.epochs,
        issued_at_ms: proof.issued_at_ms
      },
      ctx,
      undefined
    );
    return outcome.ok ? { ok: true, restricted_finance_entity_ids: outcome.restricted_finance_entity_ids } : outcome.denial;
  } catch {
    return deny("internal_error");
  }
}
