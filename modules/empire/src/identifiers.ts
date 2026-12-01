import { z } from "zod";

/**
 * Felles, STRENGE identifikatorer for Empire-laget (bruker, sesjon, enhetsnøkkel, empire, entitet, jti, rolle, signatur).
 *
 * Alt her er data fra en ikke-betrodd kant (et grant, en hendelse, en presentasjon): derfor ren ASCII, kort og uten mellomrom/linjeskift/kontrolltegn, slik at verdiene
 * aldri kan bli logg-injeksjon, nøkkelkollisjon (skilletegn) eller en uendelig streng i en teller-/replay-tabell.
 */

export const IDENTIFIER_MAX_LENGTH = 128;

/**
 * Bruker-, sesjons-, enhetsnøkkel-, empire- og entitets-ID: 1-128 tegn, starter med bokstav/siffer (aldri symbol), ellers bokstav/siffer og `._:-`. Mønsteret bygges av lengdekonstanten
 * (fiks-runde 1, A-I7: konstantene var ubrukte og kunne drive fra mønsteret).
 */
export const IDENTIFIER_PATTERN = new RegExp(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,${IDENTIFIER_MAX_LENGTH - 1}}$`);
export const IdentifierSchema = z.string().regex(IDENTIFIER_PATTERN);

export const JTI_MIN_LENGTH = 16;
export const JTI_MAX_LENGTH = 128;
/** jti (grant-ID) er engangs-ID for replay-vernet: minst 16 tegn (høy entropi forventes av utsteder), samme tegnsett som en ID pluss understrek først. Bygges av lengdekonstantene. */
export const JTI_PATTERN = new RegExp(`^[A-Za-z0-9_.:-]{${JTI_MIN_LENGTH},${JTI_MAX_LENGTH}}$`);
export const JtiSchema = z.string().regex(JTI_PATTERN);

/** Rolle i et entitetssett: liten bokstav først, deretter små bokstaver/siffer/understrek (maks 32). */
export const ENTITY_ROLE_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
export const EntityRoleSchema = z.string().regex(ENTITY_ROLE_PATTERN);

/** Sammendrag (SHA-256, liten hex). */
export const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/;
export const Sha256HexSchema = z.string().regex(HEX_SHA256_PATTERN);

/**
 * Ed25519-signatur i KANONISK standard-base64: 64 byte = 86 datategn + `==`, og siste datategn har fire nullbiter (A, Q, g, w). Det gjør at to ulike strenger aldri
 * kan dekode til samme signatur (ingen kodingsmalleabilitet).
 */
export const ED25519_SIGNATURE_BASE64_PATTERN = /^[A-Za-z0-9+/]{85}[AQgw]==$/;
export const Ed25519SignatureSchema = z.string().regex(ED25519_SIGNATURE_BASE64_PATTERN);

/** En teller (epoke): ikke-negativt, TRYGT heltall. En teller som ikke kan representeres eksakt kunne se uendret ut etter en bump og er derfor aldri tillatt. */
export const EpochNumberSchema = z.number().int().nonnegative().safe();

export function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value);
}

export function isJti(value: unknown): value is string {
  return typeof value === "string" && JTI_PATTERN.test(value);
}

/** Streng sammenligning på kodeenheter (aldri locale): samme rekkefølge på alle maskiner. */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
