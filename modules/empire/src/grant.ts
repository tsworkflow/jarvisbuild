import { createHash } from "node:crypto";
import { AuthStrengthSchema, canonicalStringify, type JsonValue } from "@jarvis/contracts";
import { z } from "zod";
import {
  Ed25519SignatureSchema,
  EntityRoleSchema,
  EpochNumberSchema,
  IdentifierSchema,
  JtiSchema,
  Sha256HexSchema,
  compareStrings
} from "./identifiers.ts";
import { InstantSchema } from "./instant.ts";
import { TierSchema } from "./tiers.ts";

/**
 * K3 (WP-MCE0, E08): EmpireGrant-kontrakten. EGEN `.strict()`-kontrakt i denne pakken - `IdentityContext` i `packages/contracts` er `.strict()` og brukt i hundrevis av filer og
 * utvides ikke her (MCE2 flytter kontrakten dit senere). Et grant er et KORTLEVD NAVIGASJONSBEVIS over et sett av entiteter (org = tenant), aldri en identitet, aldri et
 * verktøy-/DB-token og aldri en credential: se `verify-grant.ts` for hva som verifiseres og hva beviset IKKE dekker.
 */

/** Grantets maksimale levetid (utløp minus utstedelse): 5 minutter, en EGEN konstant. Aldri `SESSION_GRANT_TTL_MS` (15 min) - verifikasjonen avviser lengre uansett hva utsteder sier. */
export const EMPIRE_GRANT_MAX_TTL_MS = 5 * 60 * 1000;
/** Toleranse for at utstedelsen ligger «i fremtiden» mot verifikasjonsklokken. Gjelder aldri utløpet (skjev gir aldri lengre levetid). */
export const EMPIRE_GRANT_DEFAULT_CLOCK_SKEW_MS = 5_000;
/** Øvre grense for konfigurerbar toleranse (samme størrelsesorden som godkjenningenes klokketoleranse). */
export const EMPIRE_GRANT_MAX_CLOCK_SKEW_MS = 30_000;
/** Hvor langt presentasjonstiden i besittelsesbeviset kan avvike fra verifikasjonsklokken (begge retninger): et gammelt avlyttet bevis dør raskt. */
export const EMPIRE_POSSESSION_WINDOW_MS = 30_000;
/** Laveste autentiseringsstyrke et grant kan utstedes på (`passive` gir aldri et grant). Konteksten kan bare stramme inn. */
export const EMPIRE_GRANT_MIN_AUTH_STRENGTH = "active" as const;
/** Maks antall entiteter i ett grant (samme grense som i epoketellerne). */
export const EMPIRE_GRANT_MAX_ENTITIES = 64;
export const EMPIRE_GRANT_SCHEMA_VERSION = 1 as const;

const GRANT_SIGNING_DOMAIN = "jarvis.empire.grant.v1";
const POSSESSION_SIGNING_DOMAIN = "jarvis.empire.pop.v1";
const ENTITY_SET_HASH_DOMAIN = "jarvis.empire.entity-set.v1";

/** Feil for ugyldig kontraktinnhold i signeringsfunksjonene (aldri signer eller bind noe som ikke er kontraktsgyldig). */
export class EmpireGrantContractError extends Error {
  readonly issues: readonly string[];
  constructor(message: string, issues: readonly string[] = []) {
    super(message);
    this.name = "EmpireGrantContractError";
    this.issues = issues;
  }
}

/** Feil for ugyldig/duplisert/ukanonisk entitetssett. */
export class EntitySetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EntitySetError";
  }
}

/** En entitet i grantets navigasjonsscope med rollen brukeren har der. Rollen er scope-informasjon i beviset, ikke en autorisasjon. */
export const EntityGrantEntrySchema = z.object({ entity_id: IdentifierSchema, role: EntityRoleSchema }).strict();
export type EntityGrantEntry = z.infer<typeof EntityGrantEntrySchema>;

/** Strukturell form av en liste (1-64 gyldige oppføringer). Duplikater og rekkefølge avgjøres av `canonicalizeEntities`/`isCanonicalEntityList`, ikke av skjemaet. */
const EntityListSchema = z.array(EntityGrantEntrySchema).min(1).max(EMPIRE_GRANT_MAX_ENTITIES);

/**
 * Nyttelasten som signeres (alt unntatt selve signaturen). Feltene følger planens grant-tabell: jti, bruker/sesjon/enhetsnøkkel, empire + entitetssett + roller, tier,
 * FIRE epoker, auth_strength, utstedt/utløp og `entity_set_hash` (hindrer at entitetssettet stille utvides).
 */
export const EmpireGrantPayloadSchema = z
  .object({
    schema_version: z.literal(EMPIRE_GRANT_SCHEMA_VERSION),
    jti: JtiSchema,
    user_id: IdentifierSchema,
    session_id: IdentifierSchema,
    device_key_id: IdentifierSchema,
    empire_id: IdentifierSchema,
    /** Skal være kanonisk (sortert stigende på entity_id, ingen duplikater): verifikasjonen avviser alt annet. */
    entities: EntityListSchema,
    tier: TierSchema,
    membership_epoch: EpochNumberSchema,
    policy_epoch: EpochNumberSchema,
    tier_epoch: EpochNumberSchema,
    empire_epoch: EpochNumberSchema,
    auth_strength: AuthStrengthSchema,
    issued_at: InstantSchema,
    expires_at: InstantSchema,
    entity_set_hash: Sha256HexSchema
  })
  .strict();
export type EmpireGrantPayload = z.infer<typeof EmpireGrantPayloadSchema>;

export const EmpireGrantSchema = EmpireGrantPayloadSchema.extend({ signature: Ed25519SignatureSchema }).strict();
export type EmpireGrant = z.infer<typeof EmpireGrantSchema>;

/** Sortert (stigende på entity_id, kodeenhetsrekkefølge), frosset kopi. Kaster `EntitySetError` for tomt/for stort sett, ugyldige oppføringer og duplikat-entiteter. Endrer aldri inngangen. */
export function canonicalizeEntities(entities: readonly EntityGrantEntry[]): readonly EntityGrantEntry[] {
  const parsed = EntityListSchema.safeParse(entities);
  if (!parsed.success) throw new EntitySetError("invalid_entity_set");
  const sorted = [...parsed.data].sort((a, b) => compareStrings(a.entity_id, b.entity_id));
  sorted.forEach((entry, index) => {
    const previous = sorted[index - 1];
    if (previous !== undefined && previous.entity_id === entry.entity_id) throw new EntitySetError("duplicate_entity");
  });
  return Object.freeze(sorted.map((entry) => Object.freeze({ entity_id: entry.entity_id, role: entry.role })));
}

/** Sant bare for en gyldig liste (1-64) som er STRENGT stigende på entity_id (altså sortert og uten duplikater). */
export function isCanonicalEntityList(entities: readonly EntityGrantEntry[]): boolean {
  const parsed = EntityListSchema.safeParse(entities);
  if (!parsed.success) return false;
  return parsed.data.every((entry, index) => {
    const previous = parsed.data[index - 1];
    return previous === undefined || compareStrings(previous.entity_id, entry.entity_id) < 0;
  });
}

/**
 * K3: `entity_set_hash` = SHA-256 (hex) over domeneseparert kanonisk JSON av det SORTERTE settet av (entity_id, rolle). Uavhengig av innkommende rekkefølge, følsom for hver entitet og
 * hver rolle, og injektiv (kanonisk JSON skiller feltgrenser). Kaster `EntitySetError` for ugyldig sett.
 */
export function computeEntitySetHash(entities: readonly EntityGrantEntry[]): string {
  const canonical = canonicalizeEntities(entities);
  const payload: JsonValue = canonical.map((entry) => ({ entity_id: entry.entity_id, role: entry.role }));
  return createHash("sha256").update(`${ENTITY_SET_HASH_DOMAIN}\n${canonicalStringify(payload)}`, "utf8").digest("hex");
}

/** Kanoniske bytes utsteder-signaturen binder: ALLE nyttelastfelt, domeneseparert. Ugyldig nyttelast kan ikke signeres (kaster `EmpireGrantContractError`). */
export function empireGrantSigningBytes(payload: EmpireGrantPayload): Uint8Array {
  const parsed = EmpireGrantPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new EmpireGrantContractError("invalid_grant_payload", parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}:${issue.code}`));
  }
  return new TextEncoder().encode(`${GRANT_SIGNING_DOMAIN}\n${canonicalStringify(parsed.data as unknown as JsonValue)}`);
}

export const EmpirePossessionPayloadSchema = z
  .object({
    jti: JtiSchema,
    device_key_id: IdentifierSchema,
    session_id: IdentifierSchema,
    entity_set_hash: Sha256HexSchema,
    presented_at: InstantSchema
  })
  .strict();
export type EmpirePossessionPayload = z.infer<typeof EmpirePossessionPayloadSchema>;

/**
 * Bytes enhetsnøkkelen signerer som BESITTELSESBEVIS (proof of possession). Eget domene (kan aldri forveksles med grant-bytes), og beviset binder grantet (jti + entitetssett-hash),
 * enheten, sesjonen og PRESENTASJONSTIDEN: et bevis for ett grant kan ikke gjenbrukes for et annet, og et gammelt bevis faller ut av tidsvinduet.
 */
export function empirePossessionSigningBytes(payload: EmpirePossessionPayload): Uint8Array {
  const parsed = EmpirePossessionPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new EmpireGrantContractError("invalid_possession_payload", parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}:${issue.code}`));
  }
  return new TextEncoder().encode(`${POSSESSION_SIGNING_DOMAIN}\n${canonicalStringify(parsed.data as unknown as JsonValue)}`);
}
