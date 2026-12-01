import { createHash } from "node:crypto";
import { canonicalStringify } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import {
  AGGREGATE_CACHE_CLOCK_SKEW_MS,
  AGGREGATE_CACHE_DEFAULT_MAX_ENTRIES,
  AGGREGATE_CACHE_DEFAULT_TTL_MS,
  AGGREGATE_CACHE_MAX_TTL_MS,
  AGGREGATE_DENY_REASONS,
  AGGREGATE_VIEW_EXCLUSIONS,
  AggregateCacheError,
  CachedAggregateSchema,
  ProcessLocalAggregateCache,
  aggregateCacheKey,
  type AggregateCacheStore,
  type AggregateReadResult,
  type AggregateWriteResult,
  type CachedAggregate
} from "../src/index.ts";
import { instantFromMs } from "../src/instant.ts";
import {
  CACHE_NOW_MS,
  ENTITY_A,
  ENTITY_B,
  ENTITY_C,
  contribution,
  count,
  makeCacheWorld,
  nok,
  proofFor,
  type CacheWorld
} from "./support/cache-fixtures.ts";
import { NOW_MS, activeEntity, USER } from "./support/grant-fixtures.ts";

const HASH = "a".repeat(64);
const keyParts = { empire_id: "empire-1", entity_set_hash: HASH, metric_id: "open_tasks", metric_version: 1 };

function stored(result: AggregateWriteResult): Extract<AggregateWriteResult, { status: "stored" }> {
  if (result.status !== "stored") throw new Error(`forventet stored, fikk ${JSON.stringify(result)}`);
  return result;
}

function hit(result: AggregateReadResult): Extract<AggregateReadResult, { status: "hit" }>["view"] {
  if (result.status !== "hit") throw new Error(`forventet hit, fikk ${JSON.stringify(result)}`);
  return result.view;
}

function entryOf(overrides: Partial<CachedAggregate> = {}): CachedAggregate {
  const base: CachedAggregate = {
    key: aggregateCacheKey(keyParts),
    empire_id: "empire-1",
    entity_set_hash: HASH,
    metric_id: "open_tasks",
    metric_version: 1,
    contributions: [{ entity_id: ENTITY_A, value: count(1), source_version: 1, as_of: instantFromMs(NOW_MS) }],
    stored_at_ms: NOW_MS,
    expires_at_ms: NOW_MS + 60_000,
    stamp: { policy_epoch: 0, tier_epoch: 0, empire_epoch: 0 }
  };
  return { ...base, ...overrides };
}

/** Skriver standardbidrag (A=3, B=4) for en metrikk og returnerer nøkkelen. */
async function seed(cw: CacheWorld, metric: { id?: string; version?: number } = {}): Promise<string> {
  const proof = await proofFor(cw.world);
  const result = await cw.cache.write({
    proof,
    metric_id: metric.id ?? "open_tasks",
    metric_version: metric.version ?? 1,
    now_ms: CACHE_NOW_MS,
    contributions: [contribution(ENTITY_A, count(3)), contribution(ENTITY_B, count(4))]
  });
  return stored(result).key;
}

describe("K6: cache-nøkkelen (empire_id + entity_set_hash + metrikkskjema/versjon)", () => {
  it("er en domeneseparert SHA-256 over kanonisk JSON (uavhengig gjenberegning)", () => {
    const independent = createHash("sha256").update(`jarvis.empire.aggregate-key.v1\n${canonicalStringify(keyParts)}`, "utf8").digest("hex");
    expect(aggregateCacheKey(keyParts)).toBe(independent);
    expect(aggregateCacheKey(keyParts)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("er deterministisk og uavhengig av nøkkelrekkefølge i inngangen", () => {
    const reordered = { metric_version: 1, metric_id: "open_tasks", entity_set_hash: HASH, empire_id: "empire-1" };
    expect(aggregateCacheKey(reordered)).toBe(aggregateCacheKey(keyParts));
  });

  it("hver del er med: ulikt empire, entitetssett, metrikk eller versjon gir en annen nøkkel", () => {
    const base = aggregateCacheKey(keyParts);
    const variants = [
      { ...keyParts, empire_id: "empire-2" },
      { ...keyParts, entity_set_hash: "b".repeat(64) },
      { ...keyParts, metric_id: "revenue_30d" },
      { ...keyParts, metric_version: 2 }
    ];
    const keys = variants.map((v) => aggregateCacheKey(v));
    expect(new Set([base, ...keys]).size).toBe(5);
  });

  it("er injektiv over feltgrenser (ingen tegnkombinasjon kan flytte seg mellom empire og metrikk)", () => {
    const a = aggregateCacheKey({ ...keyParts, empire_id: "ab", metric_id: "c" });
    const b = aggregateCacheKey({ ...keyParts, empire_id: "a", metric_id: "bc" });
    const c = aggregateCacheKey({ ...keyParts, empire_id: "a.b", metric_id: "c" });
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("ugyldige deler avvises (aldri en nøkkel for søppel)", () => {
    for (const bad of [
      { ...keyParts, empire_id: "" },
      { ...keyParts, empire_id: "bad id" },
      { ...keyParts, entity_set_hash: "ABC" },
      { ...keyParts, entity_set_hash: "a".repeat(63) },
      { ...keyParts, metric_id: "Bad" },
      { ...keyParts, metric_version: 0 },
      { ...keyParts, metric_version: 1.5 },
      { ...keyParts, extra: 1 },
      { empire_id: "empire-1" }
    ]) {
      expect(() => aggregateCacheKey(bad as never), JSON.stringify(bad)).toThrow(AggregateCacheError);
    }
  });
});

describe("K6: ProcessLocalAggregateCache (lagringsporten, kun nøkkeloppslag)", () => {
  it("lagrer og returnerer en frossen kopi; kalleren kan ikke mutere det som er lagret", () => {
    const store = new ProcessLocalAggregateCache();
    const entry = entryOf();
    store.put(entry);
    const got = store.get(entry.key, NOW_MS) as CachedAggregate;
    expect(got).toEqual(entry);
    expect(got).not.toBe(entry);
    expect(Object.isFrozen(got)).toBe(true);
    expect(Object.isFrozen(got.contributions)).toBe(true);
    expect(Object.isFrozen(got.contributions[0])).toBe(true);
    (entry.contributions as unknown[]).push("tamper");
    expect(store.get(entry.key, NOW_MS)?.contributions).toHaveLength(1);
  });

  it("returnerer aldri en utløpt oppføring (utløp <= nå), og fjerner den", () => {
    const store = new ProcessLocalAggregateCache();
    const entry = entryOf();
    store.put(entry);
    expect(store.get(entry.key, entry.expires_at_ms - 1)).toBeDefined();
    expect(store.get(entry.key, entry.expires_at_ms)).toBeUndefined();
    expect(store.size).toBe(0);
    expect(store.get("f".repeat(64), NOW_MS)).toBeUndefined();
  });

  it("en eldre oppføring overskriver aldri en nyere for samme nøkkel; lik eller nyere erstatter", () => {
    const store = new ProcessLocalAggregateCache();
    const newer = entryOf({ stored_at_ms: NOW_MS + 10, expires_at_ms: NOW_MS + 60_010, contributions: [{ entity_id: ENTITY_A, value: count(9), source_version: 2, as_of: instantFromMs(NOW_MS) }] });
    store.put(newer);
    store.put(entryOf({ stored_at_ms: NOW_MS, expires_at_ms: NOW_MS + 60_000 }));
    expect(store.get(newer.key, NOW_MS + 11)?.contributions[0]?.value).toEqual(count(9));
    store.put({ ...newer, contributions: [{ entity_id: ENTITY_A, value: count(10), source_version: 3, as_of: instantFromMs(NOW_MS) }] });
    expect(store.get(newer.key, NOW_MS + 11)?.contributions[0]?.value).toEqual(count(10));
    expect(store.size).toBe(1);
  });

  it("begrenset størrelse: eldste kastes ut når tabellen er full (cachen er regenererbar), og utløpte ryddes først", () => {
    const store = new ProcessLocalAggregateCache({ maxEntries: 3 });
    const keyFor = (i: number): string => aggregateCacheKey({ ...keyParts, metric_version: i });
    for (let i = 1; i <= 3; i += 1) store.put(entryOf({ key: keyFor(i), metric_version: i }));
    store.put(entryOf({ key: keyFor(4), metric_version: 4 }));
    expect(store.size).toBe(3);
    expect(store.get(keyFor(1), NOW_MS)).toBeUndefined();
    expect([2, 3, 4].every((i) => store.get(keyFor(i), NOW_MS) !== undefined)).toBe(true);
    // Utløpt oppføring ryddes før en levende kastes ut.
    const second = new ProcessLocalAggregateCache({ maxEntries: 2 });
    second.put(entryOf({ key: keyFor(2), metric_version: 2 }));
    second.put(entryOf({ key: keyFor(1), metric_version: 1, expires_at_ms: NOW_MS + 1_000 }));
    second.put(entryOf({ key: keyFor(3), metric_version: 3, stored_at_ms: NOW_MS + 2_000, expires_at_ms: NOW_MS + 62_000 }));
    expect(second.size).toBe(2);
    // Den utløpte (nr. 1, satt inn sist) ryddes; den levende eldste (nr. 2) kastes IKKE ut.
    expect(second.get(keyFor(2), NOW_MS + 2_000)).toBeDefined();
    expect(second.get(keyFor(3), NOW_MS + 2_000)).toBeDefined();
    expect(second.get(keyFor(1), NOW_MS + 2_000)).toBeUndefined();
    expect(AGGREGATE_CACHE_DEFAULT_MAX_ENTRIES).toBe(10_000);
  });

  it("ugyldige oppføringer og grenser avvises (aldri lagret)", () => {
    const store = new ProcessLocalAggregateCache();
    for (const bad of [
      entryOf({ contributions: [] }),
      entryOf({ key: "short" }),
      { ...entryOf(), extra: 1 },
      entryOf({ contributions: [{ entity_id: ENTITY_A, value: { kind: "count", value: "fritekst" } as never, source_version: 1, as_of: instantFromMs(NOW_MS) }] }),
      entryOf({ stamp: { policy_epoch: -1, tier_epoch: 0, empire_epoch: 0 } })
    ]) {
      expect(() => store.put(bad as never)).toThrow(AggregateCacheError);
    }
    expect(store.size).toBe(0);
    expect(() => new ProcessLocalAggregateCache({ maxEntries: 0 })).toThrow(AggregateCacheError);
    expect(() => new ProcessLocalAggregateCache({ maxEntries: 1.5 })).toThrow(AggregateCacheError);
    expect(CachedAggregateSchema.safeParse(entryOf()).success).toBe(true);
  });

  it("sweep fjerner kun utløpte", () => {
    const store = new ProcessLocalAggregateCache();
    store.put(entryOf({ key: aggregateCacheKey({ ...keyParts, metric_version: 1 }), metric_version: 1, expires_at_ms: NOW_MS + 1_000 }));
    store.put(entryOf({ key: aggregateCacheKey({ ...keyParts, metric_version: 2 }), metric_version: 2, expires_at_ms: NOW_MS + 2_000 }));
    expect(store.sweep(NOW_MS + 999)).toBe(0);
    expect(store.sweep(NOW_MS + 1_000)).toBe(1);
    expect(store.size).toBe(1);
  });
});

describe("K6: skriving (kun normaliserte KPI-er for registrerte metrikker, innenfor beviset)", () => {
  it("lagrer ett bidrag per entitet, sortert, med epokestempel fra beviset og standard TTL 60 s", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    const result = stored(
      await cw.cache.write({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_B, count(4)), contribution(ENTITY_A, count(3))] })
    );
    expect(result.expires_at_ms).toBe(CACHE_NOW_MS + AGGREGATE_CACHE_DEFAULT_TTL_MS);
    expect(result.key).toBe(aggregateCacheKey({ empire_id: proof.empire_id, entity_set_hash: proof.entity_set_hash, metric_id: "open_tasks", metric_version: 1 }));
    const entry = cw.store.get(result.key, CACHE_NOW_MS) as CachedAggregate;
    expect(entry.contributions.map((c) => c.entity_id)).toEqual([ENTITY_A, ENTITY_B]);
    expect(entry.stored_at_ms).toBe(CACHE_NOW_MS);
    expect(entry.stamp).toEqual({ policy_epoch: 0, tier_epoch: 0, empire_epoch: 0 });
    expect(entry.empire_id).toBe(proof.empire_id);
    expect(entry.entity_set_hash).toBe(proof.entity_set_hash);
    expect(AGGREGATE_CACHE_DEFAULT_TTL_MS).toBe(60_000);
    expect(AGGREGATE_CACHE_MAX_TTL_MS).toBe(300_000);
  });

  it("TTL: oppgitt TTL brukes, taket er 5 minutter, og alt utenfor 1 ms-5 min er invalid_request", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    const write = (ttl_ms: number): Promise<AggregateWriteResult> =>
      cw.cache.write({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))], ttl_ms });
    expect(stored(await write(1)).expires_at_ms).toBe(CACHE_NOW_MS + 1);
    expect(stored(await write(AGGREGATE_CACHE_MAX_TTL_MS)).expires_at_ms).toBe(CACHE_NOW_MS + AGGREGATE_CACHE_MAX_TTL_MS);
    for (const ttl of [0, -1, AGGREGATE_CACHE_MAX_TTL_MS + 1, 3_600_000, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await write(ttl), String(ttl)).toEqual({ status: "denied", reason: "invalid_request" });
    }
  });

  const invalid: ReadonlyArray<readonly [string, string, ReturnType<typeof contribution>, string]> = [
    ["fritekst i stedet for tall", "open_tasks", contribution(ENTITY_A, { kind: "count", value: "12 customers in Bergen" } as never), "invalid_contribution"],
    ["rader som verdi", "open_tasks", contribution(ENTITY_A, [{ id: 1 }] as never), "invalid_contribution"],
    ["feil type for metrikken", "open_tasks", contribution(ENTITY_A, nok(5)), "invalid_contribution"],
    ["feil valuta", "revenue_30d", contribution(ENTITY_A, { kind: "amount_minor", value: 5, currency: "EUR" }), "invalid_contribution"],
    ["ekstra felt på bidraget", "open_tasks", { ...contribution(ENTITY_A, count(1)), note: "fritekst" } as never, "invalid_contribution"],
    ["ugyldig as_of", "open_tasks", contribution(ENTITY_A, count(1), { as_of: "i går" }), "invalid_contribution"],
    ["as_of i fremtiden", "open_tasks", contribution(ENTITY_A, count(1), { as_of: instantFromMs(CACHE_NOW_MS + AGGREGATE_CACHE_CLOCK_SKEW_MS + 1) }), "invalid_contribution"],
    ["ugyldig kildeversjon", "open_tasks", contribution(ENTITY_A, count(1), { source_version: -1 }), "invalid_contribution"],
    ["ugyldig entitets-ID", "open_tasks", contribution("bad id", count(1)), "invalid_contribution"],
    ["entitet utenfor beviset", "open_tasks", contribution(ENTITY_C, count(1)), "contribution_outside_scope"]
  ];

  it.each(invalid.map((i) => [i[0], i[1], i[2], i[3]] as const))("avvises: %s", async (_label, metric, bad, reason) => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    const result = await cw.cache.write({ proof, metric_id: metric, metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [bad] });
    expect(result).toEqual({ status: "denied", reason });
    expect(cw.store.size).toBe(0);
  });

  it("as_of på grensen (nå + 5 s) er innenfor", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    const result = await cw.cache.write({
      proof,
      metric_id: "open_tasks",
      metric_version: 1,
      now_ms: CACHE_NOW_MS,
      contributions: [contribution(ENTITY_A, count(1), { as_of: instantFromMs(CACHE_NOW_MS + AGGREGATE_CACHE_CLOCK_SKEW_MS) })]
    });
    expect(result.status).toBe("stored");
  });

  it("ukjent metrikk/versjon, dupliserte bidrag, tomme og for mange bidrag, og ugyldig forespørsel", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    const base = { proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS };
    expect(await cw.cache.write({ ...base, metric_id: "customer_list", contributions: [contribution(ENTITY_A, count(1))] })).toEqual({ status: "denied", reason: "unknown_metric" });
    expect(await cw.cache.write({ ...base, metric_version: 9, contributions: [contribution(ENTITY_A, count(1))] })).toEqual({ status: "denied", reason: "unknown_metric" });
    expect(await cw.cache.write({ ...base, contributions: [contribution(ENTITY_A, count(1)), contribution(ENTITY_A, count(2))] })).toEqual({ status: "denied", reason: "duplicate_contribution" });
    expect(await cw.cache.write({ ...base, contributions: [] })).toEqual({ status: "denied", reason: "invalid_contribution" });
    expect(await cw.cache.write({ ...base, contributions: Array.from({ length: 65 }, (_, i) => contribution(`ent-${i}`, count(1))) })).toEqual({ status: "denied", reason: "invalid_contribution" });
    for (const bad of [undefined, null, 7, {}, { ...base, now_ms: Number.NaN, contributions: [] }, { ...base, metric_id: "Bad", contributions: [] }, { ...base, contributions: "x" }]) {
      expect(await cw.cache.write(bad as never), JSON.stringify(bad)).toEqual({ status: "denied", reason: "invalid_request" });
    }
    expect(cw.store.size).toBe(0);
  });

  it("skriveren må selv ha bevist tilgang til hver entitet den legger inn (contribution_not_authorized), og tilgangsporten feiler lukket", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    cw.access.allowed = new Set([ENTITY_A]);
    const base = { proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1)), contribution(ENTITY_B, count(2))] };
    expect(await cw.cache.write(base)).toEqual({ status: "denied", reason: "contribution_not_authorized" });
    expect(cw.store.size).toBe(0);
    cw.access.allowed = null;
    cw.access.mode = "throw";
    expect(await cw.cache.write(base)).toEqual({ status: "denied", reason: "access_source_unavailable" });
    cw.access.mode = "reject";
    expect(await cw.cache.write(base)).toEqual({ status: "denied", reason: "access_source_unavailable" });
    for (const mode of ["not_a_set", "extra_id", "non_string"] as const) {
      cw.access.mode = mode;
      expect(await cw.cache.write(base), mode).toEqual({ status: "denied", reason: "access_source_invalid" });
    }
    expect(cw.store.size).toBe(0);
  });

  it("beviset må være verifisert og gyldig NÅ: håndlaget bevis, utløpt bevis og et bevis som er blitt stale avvises før noe lagres", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    const base = { metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] };
    expect(await cw.cache.write({ ...base, proof: { ...proof } })).toEqual({ status: "denied", reason: "invalid_proof" });
    expect(await cw.cache.write({ ...base, proof, now_ms: proof.expires_at_ms })).toEqual({ status: "denied", reason: "expired" });
    cw.world.book.apply({ type: "tier_changed", entity_id: ENTITY_A });
    expect(await cw.cache.write({ ...base, proof })).toEqual({ status: "denied", reason: "stale_tier_epoch" });
    expect(cw.store.size).toBe(0);
  });

  it("revokert enhet gir avvisning med sikkerhetshendelsen fra revalideringen", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    cw.world.book.apply({ type: "device_revoked", device_key_id: proof.device_key_id });
    const result = await cw.cache.write({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] });
    expect(result).toMatchObject({ status: "denied", reason: "device_revoked", security_event: { kind: "revoked_credential_used", claims_verified: true } });
  });

  it("lagringsfeil gir not_stored (aldri et kast, aldri en falsk stored)", async () => {
    const failing: AggregateCacheStore = { get: () => undefined, put: () => { throw new Error("db down"); }, purge: () => 0 };
    const cw = makeCacheWorld({ store: failing });
    const proof = await proofFor(cw.world);
    const result = await cw.cache.write({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] });
    expect(result).toEqual({ status: "not_stored", reason: "store_unavailable" });
  });

  it("alle avvisningsgrunner for aggregat er unike, kjente koder", () => {
    expect(new Set(AGGREGATE_DENY_REASONS).size).toBe(AGGREGATE_DENY_REASONS.length);
    for (const reason of AGGREGATE_DENY_REASONS) expect(reason).toMatch(/^[a-z_]+$/);
  });
});

describe("K6: lesing beviser tilgang til HVER bidragende entitet (fraværende, ikke maskert)", () => {
  it("alle autorisert: visning med alle bidrag, sammenslått verdi, eldste as_of og maskinlesbar avgrensning", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    await cw.cache.write({
      proof,
      metric_id: "open_tasks",
      metric_version: 1,
      now_ms: CACHE_NOW_MS,
      contributions: [contribution(ENTITY_A, count(3), { as_of: instantFromMs(NOW_MS - 10_000) }), contribution(ENTITY_B, count(4), { as_of: instantFromMs(NOW_MS - 90_000) })]
    });
    const view = hit(await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS + 5 }));
    expect(view).toMatchObject({
      kind: "empire_aggregate_view",
      purpose: "dashboard_display_only",
      empire_id: proof.empire_id,
      entity_set_hash: proof.entity_set_hash,
      metric_id: "open_tasks",
      metric_version: 1,
      partial: false,
      rollup: count(7),
      as_of: instantFromMs(NOW_MS - 90_000),
      stored_at_ms: CACHE_NOW_MS,
      expires_at_ms: CACHE_NOW_MS + 60_000
    });
    expect(view.contributions.map((c) => [c.entity_id, c.value])).toEqual([[ENTITY_A, count(3)], [ENTITY_B, count(4)]]);
    expect([...view.does_not_serve].sort()).toEqual(["authority_or_source_of_truth", "expert_acquisition", "memory_recall", "retrieval_source", "tool_or_db_authorization"]);
    expect([...AGGREGATE_VIEW_EXCLUSIONS]).toEqual(view.does_not_serve);
    expect(Object.isFrozen(view)).toBe(true);
    expect(Object.isFrozen(view.contributions)).toBe(true);
    expect(Object.isFrozen(view.contributions[0])).toBe(true);
  });

  it("tilgangsporten spørres med brukeren, sesjonen, empire og NØYAKTIG de bidragende entitetene", async () => {
    const cw = makeCacheWorld();
    await seed(cw);
    cw.access.calls.length = 0;
    const proof = await proofFor(cw.world);
    hit(await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS }));
    expect(cw.access.calls).toEqual([{ user_id: USER, session_id: proof.session_id, empire_id: proof.empire_id, entity_ids: [ENTITY_A, ENTITY_B] }]);
  });

  it("mangler tilgang til én entitet: bidraget er FRAVÆRENDE (ikke maskert), sammenslåingen regnes uten det, og visningen er delvis", async () => {
    const cw = makeCacheWorld();
    await seed(cw);
    cw.access.allowed = new Set([ENTITY_A]);
    const proof = await proofFor(cw.world);
    const view = hit(await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS }));
    expect(view.partial).toBe(true);
    expect(view.contributions.map((c) => c.entity_id)).toEqual([ENTITY_A]);
    expect(view.rollup).toEqual(count(3));
    // Ikke maskert: ingen plassholder, ingen spor av entiteten eller verdien i det som returneres.
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(ENTITY_B);
    expect(serialized).not.toContain('"value":4');
    expect(Object.keys(view).sort()).toEqual(
      ["as_of", "contributions", "does_not_serve", "empire_id", "entity_set_hash", "expires_at_ms", "kind", "metric_id", "metric_version", "partial", "purpose", "restricted_finance_entity_ids", "rollup", "stored_at_ms"].sort()
    );
  });

  it("ingen autoriserte bidrag gir miss (absent) - aldri en tom eller maskert visning", async () => {
    const cw = makeCacheWorld();
    await seed(cw);
    cw.access.allowed = new Set([ENTITY_C]);
    const proof = await proofFor(cw.world);
    expect(await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS })).toEqual({ status: "miss", reason: "absent" });
    expect(cw.store.size).toBe(1);
  });

  it("tilgangsporten feiler lukket: kast, avvist løfte og ugyldige svar gir denied, aldri data", async () => {
    const cw = makeCacheWorld();
    await seed(cw);
    const proof = await proofFor(cw.world);
    const read = (): Promise<AggregateReadResult> => cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS });
    cw.access.mode = "throw";
    expect(await read()).toEqual({ status: "denied", reason: "access_source_unavailable" });
    cw.access.mode = "reject";
    expect(await read()).toEqual({ status: "denied", reason: "access_source_unavailable" });
    for (const mode of ["not_a_set", "extra_id", "non_string"] as const) {
      cw.access.mode = mode;
      expect(await read(), mode).toEqual({ status: "denied", reason: "access_source_invalid" });
    }
  });

  it("sammenslåing av beløp og status regnes kun over de viste bidragene", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    await cw.cache.write({ proof, metric_id: "revenue_30d", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, nok(1000)), contribution(ENTITY_B, nok(500))] });
    await cw.cache.write({
      proof,
      metric_id: "health",
      metric_version: 1,
      now_ms: CACHE_NOW_MS,
      contributions: [contribution(ENTITY_A, { kind: "status", label: "ok" }), contribution(ENTITY_B, { kind: "status", label: "critical" })]
    });
    const all = await cw.cache.read({ proof, metric_id: "revenue_30d", metric_version: 1, now_ms: CACHE_NOW_MS });
    expect(hit(all).rollup).toEqual(nok(1500));
    expect(hit(await cw.cache.read({ proof, metric_id: "health", metric_version: 1, now_ms: CACHE_NOW_MS })).rollup).toEqual({ kind: "status", label: "critical" });
    cw.access.allowed = new Set([ENTITY_A]);
    expect(hit(await cw.cache.read({ proof, metric_id: "revenue_30d", metric_version: 1, now_ms: CACHE_NOW_MS })).rollup).toEqual(nok(1000));
    expect(hit(await cw.cache.read({ proof, metric_id: "health", metric_version: 1, now_ms: CACHE_NOW_MS })).rollup).toEqual({ kind: "status", label: "ok" });
  });
});

describe("K6: nøkkelisolasjon og forespørselsvalidering", () => {
  it("annen metrikk, annen versjon, annet empire eller annet entitetssett gir miss - aldri en annen nøkkels data", async () => {
    const cw = makeCacheWorld();
    await seed(cw);
    const proof = await proofFor(cw.world);
    const miss = { status: "miss", reason: "absent" };
    expect(await cw.cache.read({ proof, metric_id: "response_time", metric_version: 1, now_ms: CACHE_NOW_MS })).toEqual(miss);
    expect(await cw.cache.read({ proof, metric_id: "revenue_30d", metric_version: 2, now_ms: CACHE_NOW_MS })).toEqual(miss);
    const otherEmpire = await proofFor(cw.world, { empire_id: "empire-2" });
    expect(await cw.cache.read({ proof: otherEmpire, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS })).toEqual(miss);
    const subset = await proofFor(cw.world, { entities: [{ entity_id: ENTITY_A, role: "owner" }] });
    expect(await cw.cache.read({ proof: subset, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS })).toEqual(miss);
    const sameSet = await proofFor(cw.world);
    expect(hit(await cw.cache.read({ proof: sameSet, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS })).partial).toBe(false);
  });

  it("ukjent metrikk og ugyldig forespørsel avvises før noen port brukes", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    const calls = cw.access.calls.length;
    expect(await cw.cache.read({ proof, metric_id: "customer_list", metric_version: 1, now_ms: CACHE_NOW_MS })).toEqual({ status: "denied", reason: "unknown_metric" });
    for (const bad of [undefined, null, 5, {}, { proof, metric_id: "Open", metric_version: 1, now_ms: CACHE_NOW_MS }, { proof, metric_id: "open_tasks", metric_version: 0, now_ms: CACHE_NOW_MS }, { proof, metric_id: "open_tasks", metric_version: 1, now_ms: Number.NaN }]) {
      expect(await cw.cache.read(bad as never), JSON.stringify(bad)).toEqual({ status: "denied", reason: "invalid_request" });
    }
    expect(cw.access.calls.length).toBe(calls);
  });

  it("lesing krever et verifisert, levende og gjeldende bevis (håndlaget, utløpt og stale avvises)", async () => {
    const cw = makeCacheWorld();
    await seed(cw);
    const proof = await proofFor(cw.world);
    const req = { metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS };
    expect(await cw.cache.read({ ...req, proof: { ...proof } })).toEqual({ status: "denied", reason: "invalid_proof" });
    expect(await cw.cache.read({ ...req, proof: JSON.parse(JSON.stringify(proof)) })).toEqual({ status: "denied", reason: "invalid_proof" });
    expect(await cw.cache.read({ ...req, proof, now_ms: proof.expires_at_ms })).toEqual({ status: "denied", reason: "expired" });
    cw.world.book.apply({ type: "membership_changed", user_id: USER, entity_id: ENTITY_B });
    expect(await cw.cache.read({ ...req, proof })).toEqual({ status: "denied", reason: "stale_membership_epoch" });
  });
});

describe("K6: kort TTL og ugyldiggjøring (pull: utløp og epokestempel)", () => {
  it("utløpt oppføring gir miss(expired) og fjernes; levende oppføring til og med utløp - 1", async () => {
    const cw = makeCacheWorld();
    const key = await seed(cw);
    const proof = await proofFor(cw.world);
    const expires = CACHE_NOW_MS + AGGREGATE_CACHE_DEFAULT_TTL_MS;
    expect((await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: expires - 1 })).status).toBe("hit");
    const result = await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: expires });
    expect(result).toEqual({ status: "miss", reason: "absent" });
    expect(cw.store.get(key, CACHE_NOW_MS)).toBeUndefined();
  });

  it("en lagring som returnerer en utløpt oppføring likevel (feilaktig port) gir miss(expired) og purge", async () => {
    const cw0 = makeCacheWorld();
    const key = await seed(cw0);
    const entry = cw0.store.get(key, CACHE_NOW_MS) as CachedAggregate;
    const purged: string[] = [];
    const leaky: AggregateCacheStore = { get: () => entry, put: () => undefined, purge: (selector) => { if (selector.kind === "key") purged.push(selector.key); return 1; } };
    const cw = makeCacheWorld({ store: leaky });
    const proof = await proofFor(cw.world);
    const result = await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: entry.expires_at_ms });
    expect(result).toEqual({ status: "miss", reason: "expired" });
    expect(purged).toEqual([key]);
  });

  it("en oppføring med lengre TTL enn taket (porten er ikke betrodd) er ugyldig og fjernes", async () => {
    const cw0 = makeCacheWorld();
    const key = await seed(cw0);
    const entry = cw0.store.get(key, CACHE_NOW_MS) as CachedAggregate;
    const purged: string[] = [];
    const long = { ...entry, expires_at_ms: entry.stored_at_ms + AGGREGATE_CACHE_MAX_TTL_MS + 1 };
    const store: AggregateCacheStore = { get: () => long, put: () => undefined, purge: (s) => { if (s.kind === "key") purged.push(s.key); return 1; } };
    const cw = makeCacheWorld({ store });
    const proof = await proofFor(cw.world);
    expect(await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS })).toEqual({ status: "miss", reason: "invalid_entry" });
    expect(purged).toEqual([key]);
  });

  it("epokestempel: en oppføring skrevet under en annen tier-/policy-/empire-tilstand er stale og fjernes (selv om ingen push-hendelse kom)", async () => {
    for (const event of [
      { type: "tier_changed", entity_id: ENTITY_A },
      { type: "company_lock_changed", entity_id: ENTITY_B },
      { type: "security_policy_changed" },
      { type: "entity_suspended", entity_id: ENTITY_A },
      { type: "empire_composition_changed", empire_id: "empire-1" }
    ] as const) {
      const cw = makeCacheWorld();
      const key = await seed(cw);
      cw.world.book.apply(event);
      const fresh = await proofFor(cw.world);
      expect(await cw.cache.read({ proof: fresh, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS }), event.type).toEqual({ status: "miss", reason: "stale_epochs" });
      expect(cw.store.get(key, CACHE_NOW_MS)).toBeUndefined();
    }
  });

  it.each([
    ["tier_changed", { type: "tier_changed", entity_id: ENTITY_A }, "tier_epoch"],
    ["company_lock_changed", { type: "company_lock_changed", entity_id: ENTITY_B }, "policy_epoch"],
    ["security_policy_changed", { type: "security_policy_changed" }, "policy_epoch"],
    ["empire_composition_changed", { type: "empire_composition_changed", empire_id: "empire-1" }, "empire_epoch"]
  ] as const)("B-L3/P10: en oppføring skrevet ETTER en epoke-bump (%s) bærer de bumpede epokene og leses som hit av et ferskt bevis (ikke en evig stale miss)", async (_label, event, epoch) => {
    const cw = makeCacheWorld();
    cw.world.book.apply(event);
    const writer = await proofFor(cw.world);
    expect(writer.epochs[epoch]).toBeGreaterThan(0);
    const written = stored(await cw.cache.write({ proof: writer, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(3)), contribution(ENTITY_B, count(4))] }));
    const entry = cw.store.get(written.key, CACHE_NOW_MS) as CachedAggregate;
    expect(entry.stamp[epoch]).toBe(writer.epochs[epoch]);
    const reader = await proofFor(cw.world);
    expect(hit(await cw.cache.read({ proof: reader, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS })).rollup).toEqual(count(7));
  });

  it("B-L3/P10: stempelet bærer hver av de tre epokene fra RIKTIG felt i beviset (ulike verdier, ingen forveksling)", async () => {
    const cw = makeCacheWorld();
    cw.world.book.apply({ type: "tier_changed", entity_id: ENTITY_A });
    cw.world.book.apply({ type: "company_lock_changed", entity_id: ENTITY_A });
    cw.world.book.apply({ type: "company_lock_changed", entity_id: ENTITY_A });
    for (let i = 0; i < 3; i += 1) cw.world.book.apply({ type: "empire_composition_changed", empire_id: "empire-1" });
    const proof = await proofFor(cw.world);
    expect(proof.epochs).toMatchObject({ policy_epoch: 2, tier_epoch: 1, empire_epoch: 3 });
    const written = stored(await cw.cache.write({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] }));
    expect((cw.store.get(written.key, CACHE_NOW_MS) as CachedAggregate).stamp).toEqual({ policy_epoch: 2, tier_epoch: 1, empire_epoch: 3 });
  });

  it("B-L3/P11: sammenslåingen beholder metrikkens valuta (ikke-NOK): revenue_30d versjon 2 (EUR) summerer til EUR", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    const eur = (value: number): { kind: "amount_minor"; value: number; currency: "EUR" } => ({ kind: "amount_minor", value, currency: "EUR" });
    stored(await cw.cache.write({ proof, metric_id: "revenue_30d", metric_version: 2, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, eur(100)), contribution(ENTITY_B, eur(50))] }));
    expect(hit(await cw.cache.read({ proof, metric_id: "revenue_30d", metric_version: 2, now_ms: CACHE_NOW_MS })).rollup).toEqual({ kind: "amount_minor", value: 150, currency: "EUR" });
  });

  it("medlemskapsendring påvirker ikke stempelet (medlemskap avgjøres per lesing av tilgangsbeviset)", async () => {
    const cw = makeCacheWorld();
    await seed(cw);
    cw.world.book.apply({ type: "membership_changed", user_id: "user-2", entity_id: ENTITY_A });
    const proof = await proofFor(cw.world);
    expect((await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS })).status).toBe("hit");
  });

  it("lagringsfeil ved lesing gir miss(store_unavailable), ikke et kast", async () => {
    const cw = makeCacheWorld({ store: { get: () => { throw new Error("db down"); }, put: () => undefined, purge: () => 0 } });
    const proof = await proofFor(cw.world);
    expect(await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS })).toEqual({ status: "miss", reason: "store_unavailable" });
    const rejecting = makeCacheWorld({ store: { get: () => Promise.reject(new Error("db down")), put: () => undefined, purge: () => 0 } });
    const proof2 = await proofFor(rejecting.world);
    expect(await rejecting.cache.read({ proof: proof2, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS })).toEqual({ status: "miss", reason: "store_unavailable" });
  });
});

describe("K6: en lagring er ikke betrodd (ugyldige oppføringer fra porten gir miss og fjernes)", () => {
  async function entryFromStore(): Promise<{ entry: CachedAggregate; key: string }> {
    const cw = makeCacheWorld();
    const key = await seed(cw);
    return { entry: cw.store.get(key, CACHE_NOW_MS) as CachedAggregate, key };
  }

  const corruptions: ReadonlyArray<readonly [string, (e: CachedAggregate) => unknown]> = [
    ["annen nøkkel enn forespurt", (e) => ({ ...e, key: "c".repeat(64) })],
    ["annet empire", (e) => ({ ...e, empire_id: "empire-evil" })],
    ["annet entitetssett", (e) => ({ ...e, entity_set_hash: "d".repeat(64) })],
    ["annen metrikk", (e) => ({ ...e, metric_id: "response_time" })],
    ["annen versjon", (e) => ({ ...e, metric_version: 2 })],
    ["bidrag fra entitet utenfor beviset", (e) => ({ ...e, contributions: [...e.contributions, { entity_id: ENTITY_C, value: count(1), source_version: 1, as_of: e.contributions[0]?.as_of }] })],
    ["usorterte bidrag", (e) => ({ ...e, contributions: [...e.contributions].reverse() })],
    ["dupliserte bidrag", (e) => ({ ...e, contributions: [e.contributions[0], e.contributions[0]] })],
    ["verdi som ikke passer metrikken", (e) => ({ ...e, contributions: [{ ...e.contributions[0], value: nok(5) }] })],
    ["fritekst i verdien", (e) => ({ ...e, contributions: [{ ...e.contributions[0], value: { kind: "count", value: "kunde-liste" } }] })],
    ["ekstra felt", (e) => ({ ...e, extra: "x" })],
    ["lagret i fremtiden", (e) => ({ ...e, stored_at_ms: CACHE_NOW_MS + AGGREGATE_CACHE_CLOCK_SKEW_MS + 1, expires_at_ms: CACHE_NOW_MS + 100_000 })],
    ["utløp før lagring", (e) => ({ ...e, expires_at_ms: e.stored_at_ms })],
    ["søppel", () => ({ garbage: true })],
    ["null", () => null]
  ];

  it.each(corruptions.map((c) => [c[0], c[1]] as const))("%s", async (_label, corrupt) => {
    const { entry, key } = await entryFromStore();
    const purged: string[] = [];
    const store: AggregateCacheStore = { get: () => corrupt(entry) as never, put: () => undefined, purge: (s) => { if (s.kind === "key") purged.push(s.key); return 1; } };
    const cw = makeCacheWorld({ store });
    const proof = await proofFor(cw.world);
    const result = await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS });
    expect(result).toEqual({ status: "miss", reason: "invalid_entry" });
    expect(purged).toEqual([key]);
  });

  it("lagringstid akkurat på klokkegrensen (nå + 5 s) godtas; 1 ms senere er en ugyldig oppføring", async () => {
    const { entry } = await entryFromStore();
    for (const [offset, status] of [[AGGREGATE_CACHE_CLOCK_SKEW_MS, "hit"], [AGGREGATE_CACHE_CLOCK_SKEW_MS + 1, "miss"]] as const) {
      const shifted = { ...entry, stored_at_ms: CACHE_NOW_MS + offset, expires_at_ms: CACHE_NOW_MS + offset + 60_000 };
      const store: AggregateCacheStore = { get: () => shifted, put: () => undefined, purge: () => 1 };
      const cw = makeCacheWorld({ store });
      const proof = await proofFor(cw.world);
      const result = await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS });
      expect(result.status, String(offset)).toBe(status);
    }
  });

  it("purge som feiler ved opprydding endrer ikke utfallet (miss)", async () => {
    const { entry } = await entryFromStore();
    const store: AggregateCacheStore = { get: () => ({ ...entry, extra: 1 }) as never, put: () => undefined, purge: () => { throw new Error("db down"); } };
    const cw = makeCacheWorld({ store });
    const proof = await proofFor(cw.world);
    expect(await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS })).toEqual({ status: "miss", reason: "invalid_entry" });
  });
});

describe("K6/T07: ingen data for en fjernet entitet", () => {
  it("fjernet entitet: det gamle grantet er dødt, et nytt grant uten entiteten gir en annen nøkkel (ingen data for den fjernede)", async () => {
    const cw = makeCacheWorld();
    await seed(cw);
    const oldProof = await proofFor(cw.world);
    cw.world.book.apply({ type: "entity_removed", entity_id: ENTITY_B });
    cw.world.entities.set(ENTITY_B, { ...activeEntity(), lifecycle: "removed" });
    expect(await cw.cache.read({ proof: oldProof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS })).toEqual({ status: "denied", reason: "stale_empire_epoch" });
    const newProof = await proofFor(cw.world, { entities: [{ entity_id: ENTITY_A, role: "owner" }] });
    const result = await cw.cache.read({ proof: newProof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS });
    expect(result).toEqual({ status: "miss", reason: "absent" });
    expect(JSON.stringify(result)).not.toContain(ENTITY_B);
  });

  it("entitet som ikke lenger kan leses av brukeren (men fortsatt i grantet): kun den andre entitetens bidrag vises", async () => {
    const cw = makeCacheWorld();
    await seed(cw);
    cw.access.allowed = new Set([ENTITY_B]);
    const proof = await proofFor(cw.world);
    const view = hit(await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS }));
    expect(view.contributions.map((c) => c.entity_id)).toEqual([ENTITY_B]);
    expect(view.rollup).toEqual(count(4));
    expect(view.partial).toBe(true);
  });
});
