import { describe, expect, it } from "vitest";
import {
  AGGREGATE_CACHE_DEFAULT_MAX_SOURCE_VERSION_MARKS,
  AggregateCache,
  AggregateCacheError,
  CACHE_INVALIDATION_TABLE,
  ProcessLocalAggregateCache,
  aggregateCacheKey,
  createMetricRegistry,
  type AggregateCacheStore,
  type AggregateReadResult,
  type AggregateWriteResult,
  type CachedAggregate,
  type EntityAccessSource,
  type KpiValue,
  type PurgeSelector
} from "../src/index.ts";
import { instantFromMs } from "../src/instant.ts";
import { CACHE_NOW_MS, ENTITY_A, ENTITY_B, ENTITY_C, METRICS, contribution, count, makeCacheWorld, nok, proofFor, type CacheWorld } from "./support/cache-fixtures.ts";
import { NOW_MS } from "./support/grant-fixtures.ts";

/**
 * Fiks-runde 1 for aggregat-cachen (review B): M1 (partial/dekning), M2 (restricted finans), L2 (kildeversjon-høyvannsmerke), L8 (nedre grense for now_ms) og L9 (svar fra
 * tilgangsporten kopieres). Reviewer Bs prober (P1, P2, P6, P7b, P8) er gjort om til varige tester med SYNTETISKE data.
 */

const OPEN = { metric_id: "open_tasks", metric_version: 1 } as const;

function hit(result: AggregateReadResult): Extract<AggregateReadResult, { status: "hit" }>["view"] {
  if (result.status !== "hit") throw new Error(`forventet hit, fikk ${JSON.stringify(result)}`);
  return result.view;
}

function stored(result: AggregateWriteResult): Extract<AggregateWriteResult, { status: "stored" }> {
  if (result.status !== "stored") throw new Error(`forventet stored, fikk ${JSON.stringify(result)}`);
  return result;
}

function gate<T>(): { readonly promise: Promise<T>; readonly release: (value: T) => void } {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** En komplett oppføring [A=3, B=4] skrevet av bruker 1 (alle autorisert). */
async function writeComplete(cw: CacheWorld): Promise<string> {
  const proof = await proofFor(cw.world);
  return stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(3)), contribution(ENTITY_B, count(4))] })).key;
}

async function readAs(cw: CacheWorld, nowMs = CACHE_NOW_MS, metric: { metric_id: string; metric_version: number } = OPEN): Promise<AggregateReadResult> {
  return cw.cache.read({ proof: await proofFor(cw.world), ...metric, now_ms: nowMs });
}

describe("B-M1: partial måles mot grantets entitetssett (en manglende entitet er alltid delvis, ikke komplett)", () => {
  it("P1a: skriveren leverte kun A for settet {A,B}: lesingen er et hit, men DELVIS (B er fraværende, ikke stille borte), og sammenslåingen er kun over A", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    expect(proof.entities.map((entity) => entity.entity_id)).toEqual([ENTITY_A, ENTITY_B]);
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(3))] }));
    const view = hit(await readAs(cw));
    expect(view.partial).toBe(true);
    expect(view.contributions.map((c) => c.entity_id)).toEqual([ENTITY_A]);
    expect(view.rollup).toEqual(count(3));
  });

  it("P1c: en skriving for en delmengde av settet godtas (sparse metrikker kan legitimt mangle bidrag), og lesingen er delvis", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world, { entities: [{ entity_id: ENTITY_A, role: "owner" }, { entity_id: ENTITY_B, role: "owner" }, { entity_id: ENTITY_C, role: "owner" }] });
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_B, count(1))] }));
    const reader = await proofFor(cw.world, { entities: [{ entity_id: ENTITY_A, role: "owner" }, { entity_id: ENTITY_B, role: "owner" }, { entity_id: ENTITY_C, role: "owner" }] });
    const view = hit(await cw.cache.read({ proof: reader, ...OPEN, now_ms: CACHE_NOW_MS }));
    expect(view.partial).toBe(true);
    expect(view.contributions.map((c) => c.entity_id)).toEqual([ENTITY_B]);
  });

  it("er IKKE delvis når alle entitetene i grantet har et vist bidrag, og er delvis så snart én mangler fordi leseren ikke har tilgang", async () => {
    const cw = makeCacheWorld();
    await writeComplete(cw);
    expect(hit(await readAs(cw)).partial).toBe(false);
    cw.access.allowed = new Set([ENTITY_A]);
    expect(hit(await readAs(cw)).partial).toBe(true);
  });
});

describe("B-M1: en skriving erstatter aldri en oppføring som dekker STRENGT FLERE entiteter med en som dekker færre", () => {
  it("P1b: en annen bruker (samme sett og roller => samme nøkkel) med smalere tilgang kan ikke nedgradere en komplett oppføring", async () => {
    const cw = makeCacheWorld();
    await writeComplete(cw);
    const proof2 = await proofFor(cw.world, { user_id: "user-2", session_id: "sess-2" });
    cw.access.allowed = new Set([ENTITY_A]);
    const narrow = await cw.cache.write({ proof: proof2, ...OPEN, now_ms: CACHE_NOW_MS + 10, contributions: [contribution(ENTITY_A, count(1))] });
    expect(narrow).toEqual({ status: "not_stored", reason: "existing_entry_kept" });
    cw.access.allowed = null;
    const view = hit(await readAs(cw, CACHE_NOW_MS + 20));
    expect(view.contributions.map((c) => [c.entity_id, c.value])).toEqual([[ENTITY_A, count(3)], [ENTITY_B, count(4)]]);
    expect(view.partial).toBe(false);
    expect(view.rollup).toEqual(count(7));
    expect(view.stored_at_ms).toBe(CACHE_NOW_MS);
  });

  it("en like bred (eller bredere) skriving erstatter fortsatt: nyeste vinner når dekningen ikke minker", async () => {
    const cw = makeCacheWorld();
    await writeComplete(cw);
    const proof = await proofFor(cw.world);
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS + 10, contributions: [contribution(ENTITY_A, count(10)), contribution(ENTITY_B, count(20))] }));
    expect(hit(await readAs(cw, CACHE_NOW_MS + 20)).rollup).toEqual(count(30));
  });

  it("en smalere skriving erstatter når den gamle er UTLØPT (TTL), og lesingen viser da den smalere (delvise) oppføringen", async () => {
    const cw = makeCacheWorld();
    await writeComplete(cw);
    const later = CACHE_NOW_MS + 61_000;
    const proof = await proofFor(cw.world);
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: later, contributions: [contribution(ENTITY_A, count(1))] }));
    const view = hit(await readAs(cw, later + 1));
    expect(view.contributions.map((c) => c.entity_id)).toEqual([ENTITY_A]);
    expect(view.partial).toBe(true);
  });

  it("en smalere skriving erstatter når den gamle har FORELDET EPOKE (stempelet stemmer ikke lenger med gjeldende tilstand)", async () => {
    const cw = makeCacheWorld();
    await writeComplete(cw);
    cw.world.book.apply({ type: "company_lock_changed", entity_id: ENTITY_A });
    const proof = await proofFor(cw.world);
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS + 10, contributions: [contribution(ENTITY_A, count(1))] }));
    const view = hit(await readAs(cw, CACHE_NOW_MS + 20));
    expect(view.contributions.map((c) => c.entity_id)).toEqual([ENTITY_A]);
    expect(view.partial).toBe(true);
  });

  it("en smalere skriving erstatter når den gamle har FORELDET KILDEVERSJON (den nye bærer en nyere kildeversjon for en felles entitet)", async () => {
    const cw = makeCacheWorld();
    await writeComplete(cw);
    const proof = await proofFor(cw.world);
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS + 10, contributions: [contribution(ENTITY_A, count(9), { source_version: 2 })] }));
    const view = hit(await readAs(cw, CACHE_NOW_MS + 20));
    expect(view.contributions.map((c) => [c.entity_id, c.source_version, c.value])).toEqual([[ENTITY_A, 2, count(9)]]);
    expect(view.partial).toBe(true);
  });

  it("en smalere skriving med LIK eller LAVERE kildeversjon erstatter ikke (kun en nyere kildeversjon gjør den gamle foreldet)", async () => {
    const cw = makeCacheWorld();
    await writeComplete(cw);
    const proof = await proofFor(cw.world);
    for (const sourceVersion of [1, 0]) {
      const result = await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS + 10, contributions: [contribution(ENTITY_A, count(1), { source_version: sourceVersion })] });
      expect(result, String(sourceVersion)).toEqual({ status: "not_stored", reason: "existing_entry_kept" });
    }
    expect(hit(await readAs(cw, CACHE_NOW_MS + 20)).rollup).toEqual(count(7));
  });

  it("en eldre skriving (lavere lagringstid) erstatter aldri en nyere, uansett bredde (uendret regel)", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS + 100, contributions: [contribution(ENTITY_A, count(1)), contribution(ENTITY_B, count(1))] }));
    expect(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(9)), contribution(ENTITY_B, count(9))] })).toEqual({
      status: "not_stored",
      reason: "existing_entry_kept"
    });
    expect(hit(await readAs(cw, CACHE_NOW_MS + 200)).rollup).toEqual(count(2));
  });

  describe("lagringen håndhever regelen selv (atomisk): put svarer kept_existing for en smalere oppføring og stored ellers", () => {
    const HASH = "a".repeat(64);
    const key = aggregateCacheKey({ empire_id: "empire-1", entity_set_hash: HASH, metric_id: "open_tasks", metric_version: 1 });
    const entry = (ids: readonly string[], overrides: Partial<CachedAggregate> = {}, sourceVersion = 1): CachedAggregate => ({
      key,
      empire_id: "empire-1",
      entity_set_hash: HASH,
      metric_id: "open_tasks",
      metric_version: 1,
      contributions: ids.map((entity_id) => ({ entity_id, value: count(1), source_version: sourceVersion, as_of: instantFromMs(NOW_MS) })),
      stored_at_ms: NOW_MS,
      expires_at_ms: NOW_MS + 60_000,
      stamp: { policy_epoch: 0, tier_epoch: 0, empire_epoch: 0 },
      ...overrides
    });

    it("smalere beholder den eksisterende; like bred eller bredere erstatter; eldre lagringstid erstatter aldri en nyere", () => {
      const store = new ProcessLocalAggregateCache();
      expect(store.put(entry([ENTITY_A, ENTITY_B]))).toBe("stored");
      expect(store.put(entry([ENTITY_A], { stored_at_ms: NOW_MS + 1 }))).toBe("kept_existing");
      expect(store.get(key, NOW_MS + 2)?.contributions).toHaveLength(2);
      expect(store.put(entry([ENTITY_A, ENTITY_C], { stored_at_ms: NOW_MS + 2 }))).toBe("stored");
      expect(store.get(key, NOW_MS + 3)?.contributions.map((c) => c.entity_id)).toEqual([ENTITY_A, ENTITY_C]);
      expect(store.put(entry([ENTITY_A, ENTITY_B, ENTITY_C], { stored_at_ms: NOW_MS + 1 }))).toBe("kept_existing");
      expect(store.put(entry([ENTITY_A, ENTITY_B, ENTITY_C], { stored_at_ms: NOW_MS + 3 }))).toBe("stored");
      expect(store.size).toBe(1);
    });

    it("dekningen telles i DISTINKTE entiteter: dupliserte bidrag kan ikke blåse opp en smal oppføring", () => {
      const store = new ProcessLocalAggregateCache();
      store.put(entry([ENTITY_A, ENTITY_B]));
      expect(store.put(entry([ENTITY_A, ENTITY_A, ENTITY_A], { stored_at_ms: NOW_MS + 1 }))).toBe("kept_existing");
      expect(store.get(key, NOW_MS + 2)?.contributions.map((c) => c.entity_id)).toEqual([ENTITY_A, ENTITY_B]);
    });

    it("den eksisterende er UTLØPT: den smalere erstatter (utløp <= lagringstiden til den nye)", () => {
      const store = new ProcessLocalAggregateCache();
      store.put(entry([ENTITY_A, ENTITY_B]));
      expect(store.put(entry([ENTITY_A], { stored_at_ms: NOW_MS + 59_999, expires_at_ms: NOW_MS + 119_999 }))).toBe("kept_existing");
      expect(store.put(entry([ENTITY_A], { stored_at_ms: NOW_MS + 60_000, expires_at_ms: NOW_MS + 120_000 }))).toBe("stored");
      expect(store.get(key, NOW_MS + 60_001)?.contributions).toHaveLength(1);
    });

    it.each([
      ["policy_epoch", { policy_epoch: 1, tier_epoch: 0, empire_epoch: 0 }],
      ["tier_epoch", { policy_epoch: 0, tier_epoch: 1, empire_epoch: 0 }],
      ["empire_epoch", { policy_epoch: 0, tier_epoch: 0, empire_epoch: 1 }]
    ] as const)("den eksisterende har FORELDET EPOKE (%s): den smalere erstatter", (_label, stamp) => {
      const store = new ProcessLocalAggregateCache();
      store.put(entry([ENTITY_A, ENTITY_B]));
      expect(store.put(entry([ENTITY_A], { stored_at_ms: NOW_MS + 1, stamp }))).toBe("stored");
      expect(store.get(key, NOW_MS + 2)?.contributions).toHaveLength(1);
    });

    it("den eksisterende har FORELDET KILDEVERSJON (den nye har en nyere versjon for en felles entitet): den smalere erstatter; lik eller lavere versjon gjør ikke det", () => {
      const store = new ProcessLocalAggregateCache();
      store.put(entry([ENTITY_A, ENTITY_B], {}, 3));
      expect(store.put(entry([ENTITY_A], { stored_at_ms: NOW_MS + 1 }, 3))).toBe("kept_existing");
      expect(store.put(entry([ENTITY_A], { stored_at_ms: NOW_MS + 1 }, 2))).toBe("kept_existing");
      expect(store.put(entry([ENTITY_A], { stored_at_ms: NOW_MS + 1 }, 4))).toBe("stored");
      // Nyere kildeversjon for en entitet som IKKE er felles gjør ikke den gamle foreldet.
      const other = new ProcessLocalAggregateCache();
      other.put(entry([ENTITY_A, ENTITY_B], {}, 3));
      expect(other.put(entry([ENTITY_C], { stored_at_ms: NOW_MS + 1 }, 9))).toBe("kept_existing");
    });
  });

  it("kappløp: to samtidige skrivinger (bred og smal) der begge leser «ingenting» FØR noen av dem lagrer, ender alltid med den brede, uavhengig av rekkefølge", async () => {
    for (const narrowFirst of [false, true]) {
      const cw = makeCacheWorld();
      const inner = new ProcessLocalAggregateCache();
      const arrived = gate<void>();
      let reads = 0;
      const racing: AggregateCacheStore = {
        get: async (key, now) => {
          reads += 1;
          if (reads === 2) arrived.release(undefined);
          await arrived.promise;
          return inner.get(key, now);
        },
        put: (entry) => inner.put(entry),
        purge: (selector) => inner.purge(selector)
      };
      const cache = new AggregateCache(METRICS, { ...cw.ports, store: racing });
      const proof = await proofFor(cw.world);
      const startWide = (): Promise<AggregateWriteResult> => cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(3)), contribution(ENTITY_B, count(4))] });
      const startNarrow = (): Promise<AggregateWriteResult> => cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] });
      await Promise.all(narrowFirst ? [startNarrow(), startWide()] : [startWide(), startNarrow()]);
      expect(reads, "begge skrivingene leste FØR noen lagret").toBeGreaterThanOrEqual(2);
      const view = hit(await cache.read({ proof, ...OPEN, now_ms: CACHE_NOW_MS }));
      expect(view.contributions.map((c) => c.entity_id), String(narrowFirst)).toEqual([ENTITY_A, ENTITY_B]);
      expect(view.partial).toBe(false);
      expect(view.rollup).toEqual(count(7));
    }
  });

  it("en lagring som svarer void (eldre porter) regnes som lagret; et ukjent svar fra put er store_unavailable (fail-closed), aldri en falsk stored", async () => {
    const voidStore = new ProcessLocalAggregateCache();
    const cw = makeCacheWorld({ store: { get: (k, n) => voidStore.get(k, n), put: (e) => void voidStore.put(e), purge: (s) => voidStore.purge(s) } });
    const proof = await proofFor(cw.world);
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] }));
    const garbage = makeCacheWorld({ store: { get: () => undefined, put: () => 42 as never, purge: () => 0 } });
    const proof2 = await proofFor(garbage.world);
    expect(await garbage.cache.write({ proof: proof2, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] })).toEqual({ status: "not_stored", reason: "store_unavailable" });
    const keeping = makeCacheWorld({ store: { get: () => undefined, put: () => "kept_existing", purge: () => 0 } });
    const proof3 = await proofFor(keeping.world);
    expect(await keeping.cache.write({ proof: proof3, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] })).toEqual({ status: "not_stored", reason: "existing_entry_kept" });
  });

  it("tjenesten forhåndssjekker regelen selv: en naiv lagring uten entryReplaces nedgraderer likevel aldri en komplett oppføring i sekvens", async () => {
    const map = new Map<string, CachedAggregate>();
    const naive: AggregateCacheStore = {
      get: (key) => map.get(key),
      put: (entry) => {
        map.set(entry.key, entry);
      },
      purge: () => 0
    };
    const cw = makeCacheWorld({ store: naive });
    const proof = await proofFor(cw.world);
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(3)), contribution(ENTITY_B, count(4))] }));
    expect(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS + 10, contributions: [contribution(ENTITY_A, count(1))] })).toEqual({ status: "not_stored", reason: "existing_entry_kept" });
    expect([...map.values()].map((entry) => entry.contributions.length)).toEqual([2]);
  });

  it("en lagring som feiler ved oppslag av eksisterende oppføring gir not_stored(store_unavailable) (fail-closed: vi vet ikke om vi nedgraderer)", async () => {
    for (const get of [
      (): never => {
        throw new Error("db down");
      },
      (): Promise<never> => Promise.reject(new Error("db down"))
    ]) {
      const cw = makeCacheWorld({ store: { get, put: () => undefined, purge: () => 0 } });
      const proof = await proofFor(cw.world);
      expect(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] })).toEqual({ status: "not_stored", reason: "store_unavailable" });
    }
  });

  it("en ugyldig eksisterende oppføring fra lagringen (porten er ikke betrodd) blokkerer aldri en ny skriving", async () => {
    for (const bogus of [{ garbage: true }, null, 7, "x"]) {
      const inner = new ProcessLocalAggregateCache();
      const cw = makeCacheWorld({ store: { get: () => bogus as never, put: (e) => inner.put(e), purge: (s) => inner.purge(s) } });
      const proof = await proofFor(cw.world);
      stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] }));
      expect(inner.size, JSON.stringify(bogus)).toBe(1);
    }
  });
});

describe("B-L2: kildeversjon-høyvannsmerke (push-ugyldiggjøring alene har en race)", () => {
  it("P6a: source_version_changed kommer mens en skriving er underveis: den foreldede skrivingen lagres IKKE (not_stored), og ingenting blir liggende", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    const open = gate<ReadonlySet<string>>();
    const slow: EntityAccessSource = { authorized: () => open.promise };
    const cache = new AggregateCache(METRICS, { ...cw.ports, access: slow });
    const pending = cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(3), { source_version: 1 })] });
    expect(await cache.invalidate({ type: "source_version_changed", entity_id: ENTITY_A, source_version: 2 })).toBe(0);
    open.release(new Set([ENTITY_A]));
    expect(await pending).toEqual({ status: "not_stored", reason: "stale_source_version" });
    expect(cw.store.size).toBe(0);
    expect(await readAs(cw)).toEqual({ status: "miss", reason: "absent" });
  });

  it("P6b: etter at hendelsen er behandlet kan en sen skriver ikke lagre en ELDRE kildeversjon; lik eller nyere godtas", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    await cw.cache.invalidate({ type: "source_version_changed", entity_id: ENTITY_A, source_version: 5 });
    const write = (version: number, entity = ENTITY_A): Promise<AggregateWriteResult> =>
      cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(entity, count(3), { source_version: version })] });
    expect(await write(3)).toEqual({ status: "not_stored", reason: "stale_source_version" });
    expect(await write(4)).toEqual({ status: "not_stored", reason: "stale_source_version" });
    expect(await write(0)).toEqual({ status: "not_stored", reason: "stale_source_version" });
    expect(cw.store.size).toBe(0);
    stored(await write(5));
    stored(await write(6));
    // En annen entitet er upåvirket av høyvannsmerket for A.
    stored(await write(1, ENTITY_B));
  });

  it("høyvannsmerket er monotont (en senere hendelse med lavere versjon senker det aldri), og gjelder per entitet i et bidrag blant flere", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    await cw.cache.invalidate({ type: "source_version_changed", entity_id: ENTITY_A, source_version: 5 });
    await cw.cache.invalidate({ type: "source_version_changed", entity_id: ENTITY_A, source_version: 2 });
    const both = (versionA: number): Promise<AggregateWriteResult> =>
      cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1), { source_version: versionA }), contribution(ENTITY_B, count(1), { source_version: 1 })] });
    expect(await both(3)).toEqual({ status: "not_stored", reason: "stale_source_version" });
    stored(await both(5));
  });

  it("høyvannsmerket er begrenset (maxSourceVersionMarks): det eldste merket kastes ut ved overflyt, og nylig oppdaterte beholdes", async () => {
    const cw = makeCacheWorld();
    const cache = new AggregateCache(METRICS, cw.ports, { maxSourceVersionMarks: 2 });
    const proof = await proofFor(cw.world, { entities: [{ entity_id: ENTITY_A, role: "owner" }, { entity_id: ENTITY_B, role: "owner" }, { entity_id: ENTITY_C, role: "owner" }] });
    const write = (entity: string, version: number): Promise<AggregateWriteResult> =>
      cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(entity, count(1), { source_version: version })] });
    await cache.invalidate({ type: "source_version_changed", entity_id: ENTITY_A, source_version: 5 });
    await cache.invalidate({ type: "source_version_changed", entity_id: ENTITY_B, source_version: 5 });
    await cache.invalidate({ type: "source_version_changed", entity_id: ENTITY_A, source_version: 6 });
    await cache.invalidate({ type: "source_version_changed", entity_id: ENTITY_C, source_version: 5 });
    // B er eldst (A ble oppdatert etter B) og er kastet ut; A og C beholdes.
    stored(await write(ENTITY_B, 1));
    expect(await write(ENTITY_A, 5)).toEqual({ status: "not_stored", reason: "stale_source_version" });
    expect(await write(ENTITY_C, 4)).toEqual({ status: "not_stored", reason: "stale_source_version" });
    stored(await write(ENTITY_A, 6));
  });

  it("konstruktøren avviser ugyldige grenser for høyvannsmerket", () => {
    const cw = makeCacheWorld();
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "5"]) {
      expect(() => new AggregateCache(METRICS, cw.ports, { maxSourceVersionMarks: bad as never }), String(bad)).toThrow(AggregateCacheError);
    }
    expect(() => new AggregateCache(METRICS, cw.ports, { maxSourceVersionMarks: 1 })).not.toThrow();
    expect(() => new AggregateCache(METRICS, cw.ports, {})).not.toThrow();
  });

  it("høyvannsmerket settes FØR fjerningen: også når purge kaster (invalidate melder feilen, men en foreldet skriving avvises likevel)", async () => {
    const cw = makeCacheWorld({
      store: {
        get: () => undefined,
        put: () => undefined,
        purge: () => {
          throw new Error("db down");
        }
      }
    });
    const proof = await proofFor(cw.world);
    await expect(cw.cache.invalidate({ type: "source_version_changed", entity_id: ENTITY_A, source_version: 3 })).rejects.toThrow(AggregateCacheError);
    expect(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1), { source_version: 2 })] })).toEqual({
      status: "not_stored",
      reason: "stale_source_version"
    });
  });

  it("en ugyldig hendelse setter ikke et høyvannsmerke", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    await expect(cw.cache.invalidate({ type: "source_version_changed", entity_id: ENTITY_A, source_version: -1 } as never)).rejects.toThrow(AggregateCacheError);
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1), { source_version: 0 })] }));
  });
});

describe("B-L8: now_ms har en nedre grense (en klokke satt tilbake kan ikke forlenge bevisets og oppføringens levetid)", () => {
  it("P7b: skriving og lesing ved now_ms langt FØR beviset ble verifisert avvises (invalid_context)", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    expect(proof.verified_at_ms).toBe(NOW_MS);
    for (const now of [1, 0, NOW_MS - 60_000, NOW_MS - 5_001]) {
      expect(await cw.cache.write({ proof, ...OPEN, now_ms: now, contributions: [contribution(ENTITY_A, count(1), { as_of: instantFromMs(0) })] }), String(now)).toEqual({ status: "denied", reason: "invalid_context" });
      expect(await cw.cache.read({ proof, ...OPEN, now_ms: now }), String(now)).toEqual({ status: "denied", reason: "invalid_context" });
    }
    expect(cw.store.size).toBe(0);
  });

  it("grensen er verifikasjonstidspunktet minus klokkeskjev (5 s): akkurat på grensen godtas", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    expect((await cw.cache.write({ proof, ...OPEN, now_ms: NOW_MS - 5_000, contributions: [contribution(ENTITY_A, count(1))] })).status).toBe("stored");
    expect((await cw.cache.read({ proof, ...OPEN, now_ms: NOW_MS - 5_000 })).status).toBe("hit");
  });
});

describe("B-L9: svaret fra tilgangsporten kopieres (aldri stol på et objekt etter validering)", () => {
  async function seeded(): Promise<CacheWorld> {
    const cw = makeCacheWorld();
    await writeComplete(cw);
    return cw;
  }

  it("P8a: en Set-subklasse som itererer tomt, men svarer has() = true, gir ingen autorisasjon (lesing: miss, skriving: ikke autorisert)", async () => {
    class Liar extends Set<string> {
      override has(): boolean {
        return true;
      }
    }
    const cw = await seeded();
    const evil: EntityAccessSource = { authorized: () => new Liar() };
    const cache = new AggregateCache(METRICS, { ...cw.ports, access: evil });
    const proof = await proofFor(cw.world);
    expect(await cache.read({ proof, ...OPEN, now_ms: CACHE_NOW_MS })).toEqual({ status: "miss", reason: "absent" });
    expect(await cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] })).toEqual({ status: "denied", reason: "contribution_not_authorized" });
  });

  it("en iterator som gir ulike svar ved første og andre gjennomgang gir ett konsistent øyeblikksbilde (ingen TOCTOU mellom validering og bruk)", async () => {
    const cw = await seeded();
    const flipping = new Set<string>([ENTITY_A, ENTITY_B]);
    let passes = 0;
    Object.defineProperty(flipping, Symbol.iterator, {
      value: function* (): Generator<string> {
        passes += 1;
        yield passes === 1 ? ENTITY_A : ENTITY_B;
      }
    });
    const cache = new AggregateCache(METRICS, { ...cw.ports, access: { authorized: () => flipping } });
    const proof = await proofFor(cw.world);
    const view = hit(await cache.read({ proof, ...OPEN, now_ms: CACHE_NOW_MS }));
    expect(view.contributions.map((c) => c.entity_id)).toEqual([ENTITY_A]);
    expect(passes).toBe(1);
  });

  it("en fiendtlig port kan ikke holde oss i en uendelig løkke eller kaste oss ut: en iterator som aldri tar slutt, og en som kaster, er access_source_invalid", async () => {
    const cw = await seeded();
    const proof = await proofFor(cw.world);
    const endless = new Set<string>([ENTITY_A]);
    Object.defineProperty(endless, Symbol.iterator, {
      value: function* (): Generator<string> {
        for (;;) yield ENTITY_A;
      }
    });
    const throwing = new Set<string>([ENTITY_A]);
    Object.defineProperty(throwing, Symbol.iterator, {
      value: function* (): Generator<string> {
        yield ENTITY_A;
        throw new Error("iterator down");
      }
    });
    for (const answer of [endless, throwing]) {
      const cache = new AggregateCache(METRICS, { ...cw.ports, access: { authorized: () => answer } });
      expect(await cache.read({ proof, ...OPEN, now_ms: CACHE_NOW_MS })).toEqual({ status: "denied", reason: "access_source_invalid" });
      expect(await cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1))] })).toEqual({ status: "denied", reason: "access_source_invalid" });
    }
  });

  it("L-3 (delta-review A): iterasjonstaket er testet UTEN hang: en uendelig iterator trekkes høyst antall spurte entiteter + 1 ganger (mutant A07 feller en assertion, ikke en tidsavbrudd)", async () => {
    const cw = await seeded();
    const proof = await proofFor(cw.world);
    let pulled = 0;
    const endless = new Set<string>([ENTITY_A]);
    Object.defineProperty(endless, Symbol.iterator, {
      value: function* (): Generator<string> {
        for (;;) {
          pulled += 1;
          // Uten taket ville dette vært en hang; med denne grensen blir det et rent testfall (pulled > forventet).
          if (pulled > 1_000) throw new Error("iterator trukket for mange ganger: iterasjonstaket virker ikke");
          yield ENTITY_A;
        }
      }
    });
    const cache = new AggregateCache(METRICS, { ...cw.ports, access: { authorized: () => endless } });
    expect(await cache.read({ proof, ...OPEN, now_ms: CACHE_NOW_MS })).toEqual({ status: "denied", reason: "access_source_invalid" });
    expect(pulled).toBeLessThanOrEqual(proof.entities.length + 1);
  });

  it("D47 (delta-review B): standard grense for kildeversjon-merker er pinnet til 10 000 (en for lav grense kaster ut vernet for flere entiteter)", () => {
    expect(AGGREGATE_CACHE_DEFAULT_MAX_SOURCE_VERSION_MARKS).toBe(10_000);
  });

  it("P8b: en ReadonlySet som ikke er et ekte Set avvises fortsatt som access_source_invalid (fail-closed)", async () => {
    const cw = await seeded();
    const inner = new Set([ENTITY_A]);
    const custom = { size: inner.size, has: (v: string) => inner.has(v), forEach: inner.forEach.bind(inner), entries: () => inner.entries(), keys: () => inner.keys(), values: () => inner.values(), [Symbol.iterator]: () => inner[Symbol.iterator]() } as unknown as ReadonlySet<string>;
    const cache = new AggregateCache(METRICS, { ...cw.ports, access: { authorized: () => custom } });
    const proof = await proofFor(cw.world);
    expect(await cache.read({ proof, ...OPEN, now_ms: CACHE_NOW_MS })).toEqual({ status: "denied", reason: "access_source_invalid" });
  });

  it("svar om entiteter det ikke ble spurt om og ikke-streng-elementer er fortsatt access_source_invalid (uendret)", async () => {
    const cw = await seeded();
    const proof = await proofFor(cw.world);
    for (const answer of [new Set([ENTITY_A, ENTITY_C]), new Set([42])]) {
      const cache = new AggregateCache(METRICS, { ...cw.ports, access: { authorized: () => answer as never } });
      expect(await cache.read({ proof, ...OPEN, now_ms: CACHE_NOW_MS })).toEqual({ status: "denied", reason: "access_source_invalid" });
    }
  });
});

describe("B-M2: restricted finans - eksponeres i visningen så MCE2/MCE3 kan håndheve step-up, og finans-metrikker ryddes når en entitet blir restricted", () => {
  it("P2a: visningen oppgir hvilke VISTE entiteter som er restricted finans (sortert, frosset), også for beløpsmetrikker", async () => {
    const cw = makeCacheWorld();
    cw.world.book.apply({ type: "finance_restricted", entity_id: ENTITY_A });
    const proof = await proofFor(cw.world);
    expect(proof.restricted_finance_entity_ids).toEqual([ENTITY_A]);
    stored(await cw.cache.write({ proof, metric_id: "revenue_30d", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, nok(1000)), contribution(ENTITY_B, nok(500))] }));
    const view = hit(await cw.cache.read({ proof, metric_id: "revenue_30d", metric_version: 1, now_ms: CACHE_NOW_MS }));
    expect(view.restricted_finance_entity_ids).toEqual([ENTITY_A]);
    expect(Object.isFrozen(view.restricted_finance_entity_ids)).toBe(true);
    expect(view.rollup).toEqual(nok(1500));
  });

  it("kun de som faktisk er i viste bidrag: er restricted-entiteten ikke vist (ingen tilgang eller ingen bidrag), oppgis den ikke", async () => {
    const cw = makeCacheWorld();
    cw.world.book.apply({ type: "finance_restricted", entity_id: ENTITY_A });
    cw.world.book.apply({ type: "finance_restricted", entity_id: ENTITY_B });
    const proof = await proofFor(cw.world);
    expect(proof.restricted_finance_entity_ids).toEqual([ENTITY_A, ENTITY_B]);
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1)), contribution(ENTITY_B, count(2))] }));
    expect(hit(await cw.cache.read({ proof, ...OPEN, now_ms: CACHE_NOW_MS })).restricted_finance_entity_ids).toEqual([ENTITY_A, ENTITY_B]);
    cw.access.allowed = new Set([ENTITY_B]);
    expect(hit(await cw.cache.read({ proof, ...OPEN, now_ms: CACHE_NOW_MS })).restricted_finance_entity_ids).toEqual([ENTITY_B]);
    // Kun A har et bidrag i en annen metrikk: B er restricted, men har ikke noe bidrag der og oppgis ikke.
    cw.access.allowed = null;
    stored(await cw.cache.write({ proof, metric_id: "response_time", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, { kind: "duration_ms", value: 5 })] }));
    expect(hit(await cw.cache.read({ proof, metric_id: "response_time", metric_version: 1, now_ms: CACHE_NOW_MS })).restricted_finance_entity_ids).toEqual([ENTITY_A]);
  });

  it("ingen restricted entiteter gir en tom, frosset liste (feltet finnes alltid)", async () => {
    const cw = makeCacheWorld();
    await writeComplete(cw);
    const view = hit(await readAs(cw));
    expect(view.restricted_finance_entity_ids).toEqual([]);
    expect(Object.isFrozen(view.restricted_finance_entity_ids)).toBe(true);
  });

  it("restricted-merkingen leses fra GJELDENDE epokekilde ved hver lesing (ikke fra oppføringen): en entitet som blir restricted etter skrivingen oppgis ved neste lesing", async () => {
    const cw = makeCacheWorld();
    await writeComplete(cw);
    cw.world.book.apply({ type: "finance_restricted", entity_id: ENTITY_B });
    expect(hit(await readAs(cw)).restricted_finance_entity_ids).toEqual([ENTITY_B]);
  });

  it("P2b: finance_restricted rydder ALLEREDE cachede finans-metrikker (beløp) med entiteten, men ikke andre metrikker eller andre entiteter", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    const proofB = await proofFor(cw.world, { entities: [{ entity_id: ENTITY_B, role: "owner" }] });
    const eur = (value: number): KpiValue => ({ kind: "amount_minor", value, currency: "EUR" });
    const both = [contribution(ENTITY_A, nok(10)), contribution(ENTITY_B, nok(20))];
    stored(await cw.cache.write({ proof, metric_id: "revenue_30d", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: both }));
    stored(await cw.cache.write({ proof, metric_id: "revenue_30d", metric_version: 2, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, eur(5))] }));
    stored(await cw.cache.write({ proof, ...OPEN, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1)), contribution(ENTITY_B, count(2))] }));
    stored(await cw.cache.write({ proof, metric_id: "uptime", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, { kind: "ratio", value: 0.5 })] }));
    stored(await cw.cache.write({ proof: proofB, metric_id: "revenue_30d", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_B, nok(7))] }));
    expect(cw.store.size).toBe(5);

    expect(await cw.cache.invalidate({ type: "finance_restricted", entity_id: ENTITY_A })).toBe(2);
    expect(cw.store.size).toBe(3);
    expect(await cw.cache.read({ proof, metric_id: "revenue_30d", metric_version: 1, now_ms: CACHE_NOW_MS })).toEqual({ status: "miss", reason: "absent" });
    expect(await cw.cache.read({ proof, metric_id: "revenue_30d", metric_version: 2, now_ms: CACHE_NOW_MS })).toEqual({ status: "miss", reason: "absent" });
    expect(hit(await cw.cache.read({ proof, ...OPEN, now_ms: CACHE_NOW_MS })).rollup).toEqual(count(3));
    expect((await cw.cache.read({ proof, metric_id: "uptime", metric_version: 1, now_ms: CACHE_NOW_MS })).status).toBe("hit");
    // Finans-oppføringen som kun har entitet B er urørt (hendelsen gjaldt A).
    expect(hit(await cw.cache.read({ proof: proofB, metric_id: "revenue_30d", metric_version: 1, now_ms: CACHE_NOW_MS })).rollup).toEqual(nok(7));
    // Gjentakelse er idempotent.
    expect(await cw.cache.invalidate({ type: "finance_restricted", entity_id: ENTITY_A })).toBe(0);
  });

  it("avgrensningen er pengebeløp (amount_minor): andre KPI-typer ryddes ikke (kjent hull, DEFERRED til MCE3: dataklasse finance på metrikkdefinisjonen)", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    for (const [metric, value] of [
      ["open_tasks", count(1)],
      ["uptime", { kind: "ratio", value: 0.5 } as KpiValue],
      ["health", { kind: "status", label: "ok" } as KpiValue],
      ["response_time", { kind: "duration_ms", value: 3 } as KpiValue]
    ] as const) {
      stored(await cw.cache.write({ proof, metric_id: metric, metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, value)] }));
    }
    expect(await cw.cache.invalidate({ type: "finance_restricted", entity_id: ENTITY_A })).toBe(0);
    expect(cw.store.size).toBe(4);
  });

  it("uten registrerte pengemetrikker finnes ingenting å rydde: 0 uten å kalle lagringen", async () => {
    let calls = 0;
    const registry = createMetricRegistry([{ metric_id: "open_tasks", version: 1, kind: "count", rollup: "sum" }]);
    const cache = new AggregateCache(registry, { ...makeCacheWorld().ports, store: { get: () => undefined, put: () => undefined, purge: () => { calls += 1; return 9; } } });
    expect(await cache.invalidate({ type: "finance_restricted", entity_id: ENTITY_A })).toBe(0);
    expect(calls).toBe(0);
  });

  it("tabellraden og velgeren: finance_restricted er nå en rydding av typen entity_metrics, med nøyaktig pengemetrikkene fra registeret", async () => {
    expect(CACHE_INVALIDATION_TABLE.finance_restricted.purges).toBe("entity_metrics");
    expect(CACHE_INVALIDATION_TABLE.finance_restricted.rationale).not.toMatch(/avgjøres av tilgangsbeviset per lesing, ikke av cachen/);
    const seen: PurgeSelector[] = [];
    const cw = makeCacheWorld({ store: { get: () => undefined, put: () => undefined, purge: (selector) => { seen.push(selector); return 0; } } });
    await cw.cache.invalidate({ type: "finance_restricted", entity_id: ENTITY_C });
    expect(seen).toEqual([
      {
        kind: "entity_metrics",
        entity_id: ENTITY_C,
        metrics: [
          { metric_id: "revenue_30d", metric_version: 1 },
          { metric_id: "revenue_30d", metric_version: 2 }
        ]
      }
    ]);
  });

  it("lagringens entity_metrics-velger treffer kun oppføringer som BÅDE har entiteten og en av de oppgitte (metrikk, versjon)", () => {
    const store = new ProcessLocalAggregateCache();
    const make = (metric_id: string, metric_version: number, entities: readonly string[]): CachedAggregate => ({
      key: aggregateCacheKey({ empire_id: "empire-1", entity_set_hash: "b".repeat(64), metric_id, metric_version }),
      empire_id: "empire-1",
      entity_set_hash: "b".repeat(64),
      metric_id,
      metric_version,
      contributions: entities.map((entity_id) => ({ entity_id, value: count(1), source_version: 1, as_of: instantFromMs(NOW_MS) })),
      stored_at_ms: NOW_MS,
      expires_at_ms: NOW_MS + 60_000,
      stamp: { policy_epoch: 0, tier_epoch: 0, empire_epoch: 0 }
    });
    store.put(make("revenue_30d", 1, [ENTITY_A, ENTITY_B]));
    store.put(make("revenue_30d", 2, [ENTITY_B]));
    store.put(make("open_tasks", 1, [ENTITY_A]));
    store.put(make("uptime", 1, [ENTITY_A]));
    expect(store.purge({ kind: "entity_metrics", entity_id: ENTITY_A, metrics: [{ metric_id: "revenue_30d", metric_version: 1 }, { metric_id: "revenue_30d", metric_version: 2 }] })).toBe(1);
    expect(store.purge({ kind: "entity_metrics", entity_id: ENTITY_A, metrics: [] })).toBe(0);
    expect(store.purge({ kind: "entity_metrics", entity_id: ENTITY_A, metrics: [{ metric_id: "revenue_30d", metric_version: 3 }] })).toBe(0);
    expect(store.size).toBe(3);
  });
});
