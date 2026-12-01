import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as empire from "../src/index.ts";
import { ROOT, stripComments } from "./support/repo-scan.ts";

/**
 * Fiks-runde 1 (B-L7): den offentlige flaten er en EKSPLISITT liste i `src/index.ts`, ikke `export *` (som lekket interne hjelpere: `issuesOf`, `compareStrings`, `isIdentifier`, `isJti`,
 * `parseInstantMs`, `instantFromMs`). Denne testen låser flaten: en ny eksport må føres inn i indeksen OG her, bevisst. Typene (som ikke finnes ved kjøring) låses av at testene og
 * `tsc --noEmit` importerer dem fra indeksen.
 */
const PUBLIC_RUNTIME_EXPORTS: readonly string[] = [
  "AGGREGATE_CACHE_CLOCK_SKEW_MS", "AGGREGATE_CACHE_DEFAULT_MAX_ENTRIES", "AGGREGATE_CACHE_DEFAULT_MAX_SOURCE_VERSION_MARKS",
  "AGGREGATE_CACHE_DEFAULT_TTL_MS", "AGGREGATE_CACHE_MAX_TTL_MS", "AGGREGATE_DENY_REASONS", "AGGREGATE_VIEW_EXCLUSIONS", "AUTHORITY_CLASSES",
  "AggregateCache", "AggregateCacheError", "AuthorityClassSchema", "CACHE_INVALIDATION_TABLE", "CACHE_INVALIDATION_TRIGGERS", "CachedAggregateSchema",
  "ContributionSchema", "DATA_CLASSES", "DataClassSchema", "ED25519_SIGNATURE_BASE64_PATTERN", "EMPIRE_GRANT_DEFAULT_CLOCK_SKEW_MS",
  "EMPIRE_GRANT_MAX_CLOCK_SKEW_MS", "EMPIRE_GRANT_MAX_ENTITIES", "EMPIRE_GRANT_MAX_TTL_MS", "EMPIRE_GRANT_MIN_AUTH_STRENGTH",
  "EMPIRE_GRANT_SCHEMA_VERSION", "EMPIRE_POSSESSION_WINDOW_MS", "ENTITY_LIFECYCLES", "ENTITY_ROLE_PATTERN", "EPOCH_EVENT_TYPES", "EPOCH_NAMES",
  "Ed25519SignatureSchema", "EmpireGrantContractError", "EmpireGrantPayloadSchema", "EmpireGrantSchema", "EmpirePossessionPayloadSchema",
  "EntityGrantEntrySchema", "EntityRoleSchema", "EntitySetError", "EntityStateSchema", "EpochBook", "EpochBookStateSchema", "EpochEventError",
  "EpochEventSchema", "EpochNumberSchema", "EpochOverflowError", "EpochReadingSchema", "EpochScopeSchema", "EpochStateError", "EpochsSchema",
  "GRANT_INVALIDATION_TABLE", "HEX_SHA256_PATTERN", "IDENTIFIER_MAX_LENGTH", "IDENTIFIER_PATTERN", "IdentifierSchema", "InstantSchema",
  "JTI_MAX_LENGTH", "JTI_MIN_LENGTH", "JTI_PATTERN", "JtiSchema", "KPI_KINDS", "KpiValueError", "KpiValueSchema", "MAX_TIER_SIGNALS",
  "METRIC_ID_PATTERN", "MetricDefinitionError", "MetricDefinitionSchema", "MetricIdSchema", "MetricVersionSchema", "NAVIGATION_PROOF_EXCLUSIONS",
  "ProcessLocalAggregateCache", "ProcessLocalReplayGuard", "REGULATORY_FLAGS", "REPLAY_GUARD_DEFAULT_MAX_ENTRIES",
  "REPLAY_GUARD_DEFAULT_MAX_RETENTION_MS", "REPLAY_GUARD_DEFAULT_SWEEP_INTERVAL_MS", "RESOURCE_KINDS", "RegulatoryFlagSchema",
  "ReplayGuardCapacityError", "ReplayGuardInputError", "ResourceKindSchema", "Sha256HexSchema", "TIERS", "TIER_CHANGE_OUTCOMES", "TIER_FLOOR_TABLE",
  "TIER_POLICY_VERSION", "TierInputError", "TierInputsSchema", "TierSchema", "VERIFY_DENY_REASONS", "aggregateCacheKey", "canonicalizeEntities",
  "computeEffectiveTier", "computeEntitySetHash", "createMetricRegistry", "empireGrantSigningBytes", "empirePossessionSigningBytes", "entryReplaces",
  "evaluateTierChange", "eventInvalidatesGrant", "invalidatesGrant", "isCanonicalEntityList", "isNavigationProofUnexpired",
  "isVerifiedNavigationProof", "maxTier", "parseEpochEvent", "parseEpochScope", "parseTier", "parseTierInputs", "revalidateNavigationProof",
  "rollupKpi", "tierPolicyDigest", "tierRank", "validateKpiValue", "verifyEmpireGrant"
];

/** Interne hjelpere som IKKE skal være offentlige (og det gamle navnet som er omdøpt). */
const INTERNAL_HELPERS = ["issuesOf", "compareStrings", "isIdentifier", "isJti", "parseInstantMs", "instantFromMs", "isFinanceMetric", "callPort", "deepFreeze", "isNavigationProofLive"];

describe("B-L7: den offentlige flaten er en eksplisitt, låst liste", () => {
  it("runtime-eksportene er NØYAKTIG listen (ingen lekkede hjelpere, ingen glemte eksporter)", () => {
    const actual = Object.keys(empire).sort();
    const expected = [...PUBLIC_RUNTIME_EXPORTS].sort();
    expect(actual.filter((name) => !expected.includes(name)), "eksporter som ikke er på listen").toEqual([]);
    expect(expected.filter((name) => !actual.includes(name)), "listeoppføringer uten eksport").toEqual([]);
    expect(actual).toEqual(expected);
    expect(actual.length).toBe(113);
    expect(new Set(PUBLIC_RUNTIME_EXPORTS).size).toBe(PUBLIC_RUNTIME_EXPORTS.length);
  });

  it("interne hjelpere er ikke offentlige", () => {
    for (const name of INTERNAL_HELPERS) expect(name in empire, name).toBe(false);
  });

  it("listen er sortert og alle navn er gyldige identifikatorer (fasiten kan diffes)", () => {
    expect([...PUBLIC_RUNTIME_EXPORTS]).toEqual([...PUBLIC_RUNTIME_EXPORTS].sort());
    for (const name of PUBLIC_RUNTIME_EXPORTS) expect(name).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
  });

  it("indeksen er en eksplisitt liste: ingen `export *` (kun navngitte re-eksporter), og hver kildefil er enten eksportert fra eller bevisst intern (ports.ts)", () => {
    const index = stripComments(readFileSync(join(ROOT, "modules/empire/src/index.ts"), "utf8"));
    expect(index).not.toMatch(/export\s*\*/);
    const reExported = [...index.matchAll(/from\s+"\.\/([a-z-]+)\.ts"/g)].map((m) => m[1] as string);
    expect([...new Set(reExported)].sort()).toEqual(["aggregate-cache", "epoch-book", "epochs", "grant", "identifiers", "instant", "metrics", "replay-guard", "tier-change", "tiers", "verify-grant"]);
  });
});
