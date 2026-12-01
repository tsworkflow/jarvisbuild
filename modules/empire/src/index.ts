/**
 * @jarvis/empire (WP-MCE0): REN kjerne for Empire-laget (HF4 §03-§07). Ingen DB, ingen nettverk, ingen fil-I/O, ingen nøkkelhåndtering, ingen
 * klokke/tilfeldighet (alt injiseres), ingen importør i apps/* ennå. Empire er KUN en grant og en cache over MC-lagets organisasjoner/sesjoner
 * (org = tenant): pakken eier ikke identitet, credentials, ACL, selskapsdata eller varig kryssselskapsminne.
 *
 * DEN OFFENTLIGE FLATEN ER EN EKSPLISITT LISTE (fiks-runde 1, B-L7): `export *` lekket interne hjelpere (`issuesOf`, `compareStrings`, `isIdentifier`, `isJti`, `parseInstantMs`,
 * `instantFromMs`) som MCE2/MCE3 ellers ville begynt å avhenge av. Nye eksporter føres hit BEVISST, og `test/public-surface.test.ts` låser listen. Testene i pakken importerer interne
 * hjelpere direkte fra `src/<fil>.ts`, aldri via denne indeksen.
 */

// identifiers.ts / instant.ts
export {
  ED25519_SIGNATURE_BASE64_PATTERN,
  ENTITY_ROLE_PATTERN,
  Ed25519SignatureSchema,
  EntityRoleSchema,
  EpochNumberSchema,
  HEX_SHA256_PATTERN,
  IDENTIFIER_MAX_LENGTH,
  IDENTIFIER_PATTERN,
  IdentifierSchema,
  JTI_MAX_LENGTH,
  JTI_MIN_LENGTH,
  JTI_PATTERN,
  JtiSchema,
  Sha256HexSchema
} from "./identifiers.ts";
export { InstantSchema } from "./instant.ts";

// tiers.ts / tier-change.ts (K1/K2)
export {
  AUTHORITY_CLASSES,
  AuthorityClassSchema,
  DATA_CLASSES,
  DataClassSchema,
  MAX_TIER_SIGNALS,
  REGULATORY_FLAGS,
  RESOURCE_KINDS,
  RegulatoryFlagSchema,
  ResourceKindSchema,
  TIERS,
  TIER_FLOOR_TABLE,
  TIER_POLICY_VERSION,
  TierInputError,
  TierInputsSchema,
  TierSchema,
  computeEffectiveTier,
  maxTier,
  parseTier,
  parseTierInputs,
  tierPolicyDigest,
  tierRank
} from "./tiers.ts";
export type {
  AuthorityClass,
  DataClass,
  FloorSource,
  RegulatoryFlag,
  ResourceKind,
  Tier,
  TierComputation,
  TierFloor,
  TierFloorTable,
  TierInputs,
  TierRequestDisposition
} from "./tiers.ts";
export { TIER_CHANGE_OUTCOMES, evaluateTierChange } from "./tier-change.ts";
export type { TierChangeDecision, TierChangeEvidence, TierChangeOutcome, TierChangeReason } from "./tier-change.ts";

// grant.ts (K3)
export {
  EMPIRE_GRANT_DEFAULT_CLOCK_SKEW_MS,
  EMPIRE_GRANT_MAX_CLOCK_SKEW_MS,
  EMPIRE_GRANT_MAX_ENTITIES,
  EMPIRE_GRANT_MAX_TTL_MS,
  EMPIRE_GRANT_MIN_AUTH_STRENGTH,
  EMPIRE_GRANT_SCHEMA_VERSION,
  EMPIRE_POSSESSION_WINDOW_MS,
  EmpireGrantContractError,
  EmpireGrantPayloadSchema,
  EmpireGrantSchema,
  EmpirePossessionPayloadSchema,
  EntityGrantEntrySchema,
  EntitySetError,
  canonicalizeEntities,
  computeEntitySetHash,
  empireGrantSigningBytes,
  empirePossessionSigningBytes,
  isCanonicalEntityList
} from "./grant.ts";
export type { EmpireGrant, EmpireGrantPayload, EmpirePossessionPayload, EntityGrantEntry } from "./grant.ts";

// epochs.ts / epoch-book.ts (K5)
export {
  EPOCH_EVENT_TYPES,
  EPOCH_NAMES,
  EpochEventError,
  EpochEventSchema,
  EpochOverflowError,
  EpochReadingSchema,
  EpochScopeSchema,
  EpochStateError,
  EpochsSchema,
  GRANT_INVALIDATION_TABLE,
  eventInvalidatesGrant,
  invalidatesGrant,
  parseEpochEvent,
  parseEpochScope
} from "./epochs.ts";
export type { EpochEvent, EpochEventType, EpochGrantView, EpochName, EpochReading, EpochScope, EpochSource, Epochs, GrantInvalidationRule } from "./epochs.ts";
export { EpochBook, EpochBookStateSchema } from "./epoch-book.ts";
export type { AppliedEpochEvent, EpochBookOptions, EpochBookState } from "./epoch-book.ts";

// replay-guard.ts (K4)
export {
  ProcessLocalReplayGuard,
  REPLAY_GUARD_DEFAULT_MAX_ENTRIES,
  REPLAY_GUARD_DEFAULT_MAX_RETENTION_MS,
  REPLAY_GUARD_DEFAULT_SWEEP_INTERVAL_MS,
  ReplayGuardCapacityError,
  ReplayGuardInputError
} from "./replay-guard.ts";
export type { ProcessLocalReplayGuardOptions, ReplayEntry, ReplayGuard, ReplayVerdict } from "./replay-guard.ts";

// verify-grant.ts (K4/K8)
export {
  ENTITY_LIFECYCLES,
  EntityStateSchema,
  NAVIGATION_PROOF_EXCLUSIONS,
  VERIFY_DENY_REASONS,
  isNavigationProofUnexpired,
  isVerifiedNavigationProof,
  revalidateNavigationProof,
  verifyEmpireGrant
} from "./verify-grant.ts";
export type {
  Denial,
  EmpireGrantVerification,
  EmpireSecurityEvent,
  EntityLifecycle,
  EntityState,
  EntityStateSource,
  GrantPresenter,
  GrantVerifier,
  NavigationProof,
  NavigationProofExclusion,
  NavigationProofRevalidation,
  PossessionProof,
  RevalidateNavigationProofContext,
  SecurityEventKind,
  VerifyDenyReason,
  VerifyEmpireGrantContext,
  navigationProofBrand
} from "./verify-grant.ts";

// metrics.ts / aggregate-cache.ts (K6)
export {
  KPI_KINDS,
  KpiValueError,
  KpiValueSchema,
  METRIC_ID_PATTERN,
  MetricDefinitionError,
  MetricDefinitionSchema,
  MetricIdSchema,
  MetricVersionSchema,
  createMetricRegistry,
  rollupKpi,
  validateKpiValue
} from "./metrics.ts";
export type { KpiKind, KpiValue, MetricDefinition, MetricRegistry, MetricRollup } from "./metrics.ts";
export {
  AGGREGATE_CACHE_CLOCK_SKEW_MS,
  AGGREGATE_CACHE_DEFAULT_MAX_ENTRIES,
  AGGREGATE_CACHE_DEFAULT_MAX_SOURCE_VERSION_MARKS,
  AGGREGATE_CACHE_DEFAULT_TTL_MS,
  AGGREGATE_CACHE_MAX_TTL_MS,
  AGGREGATE_DENY_REASONS,
  AGGREGATE_VIEW_EXCLUSIONS,
  AggregateCache,
  AggregateCacheError,
  CACHE_INVALIDATION_TABLE,
  CACHE_INVALIDATION_TRIGGERS,
  CachedAggregateSchema,
  ContributionSchema,
  ProcessLocalAggregateCache,
  aggregateCacheKey,
  entryReplaces
} from "./aggregate-cache.ts";
export type {
  AggregateCacheOptions,
  AggregateCachePorts,
  AggregateCacheStore,
  AggregateDenied,
  AggregateDenyReason,
  AggregateKeyParts,
  AggregateNotStoredReason,
  AggregateReadRequest,
  AggregateReadResult,
  AggregateView,
  AggregateViewExclusion,
  AggregateWriteRequest,
  AggregateWriteResult,
  CacheInvalidationEvent,
  CacheInvalidationRule,
  CacheInvalidationTrigger,
  CachePurgeScope,
  CachedAggregate,
  Contribution,
  ContributionInput,
  EntityAccessRequest,
  EntityAccessSource,
  MetricRef,
  PurgeSelector,
  PutVerdict
} from "./aggregate-cache.ts";
