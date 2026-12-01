import { describe, expect, it } from "vitest";
import {
  AggregateCache,
  AggregateCacheError,
  CACHE_INVALIDATION_TABLE,
  CACHE_INVALIDATION_TRIGGERS,
  EPOCH_EVENT_TYPES,
  GRANT_INVALIDATION_TABLE,
  ProcessLocalAggregateCache,
  aggregateCacheKey,
  type AggregateCacheStore,
  type CacheInvalidationEvent,
  type CachedAggregate,
  type PurgeSelector
} from "../src/index.ts";
import { instantFromMs } from "../src/instant.ts";
import { METRICS, count, makeCacheWorld, nok } from "./support/cache-fixtures.ts";
import { ENTITY_A, ENTITY_B, ENTITY_C, NOW_MS } from "./support/grant-fixtures.ts";

const H1 = "1".repeat(64);
const H2 = "2".repeat(64);
const H3 = "3".repeat(64);
const H4 = "4".repeat(64);

function entry(label: string, empire: string, hash: string, metric: { id: string; version: number }, contributions: ReadonlyArray<readonly [string, number]>): readonly [string, CachedAggregate] {
  const value = metric.id === "revenue_30d" ? nok(1) : count(1);
  const e: CachedAggregate = {
    key: aggregateCacheKey({ empire_id: empire, entity_set_hash: hash, metric_id: metric.id, metric_version: metric.version }),
    empire_id: empire,
    entity_set_hash: hash,
    metric_id: metric.id,
    metric_version: metric.version,
    contributions: contributions.map(([entity_id, source_version]) => ({ entity_id, value, source_version, as_of: instantFromMs(NOW_MS) })),
    stored_at_ms: NOW_MS,
    expires_at_ms: NOW_MS + 60_000,
    stamp: { policy_epoch: 0, tier_epoch: 0, empire_epoch: 0 }
  };
  return [label, e];
}

const ENTRIES = [
  entry("E1", "empire-1", H1, { id: "open_tasks", version: 1 }, [[ENTITY_A, 1], [ENTITY_B, 1]]),
  entry("E2", "empire-1", H2, { id: "open_tasks", version: 1 }, [[ENTITY_A, 1]]),
  entry("E3", "empire-2", H3, { id: "open_tasks", version: 1 }, [[ENTITY_A, 1], [ENTITY_C, 1]]),
  entry("E4", "empire-1", H1, { id: "revenue_30d", version: 1 }, [[ENTITY_B, 5]]),
  entry("E5", "empire-2", H4, { id: "open_tasks", version: 1 }, [[ENTITY_C, 1]])
] as const;
const ALL_LABELS = ENTRIES.map(([label]) => label);

function populated(): { store: ProcessLocalAggregateCache; cache: AggregateCache; survivors: () => string[] } {
  const cw = makeCacheWorld();
  const store = new ProcessLocalAggregateCache();
  for (const [, e] of ENTRIES) store.put(e);
  const cache = new AggregateCache(METRICS, { ...cw.ports, store });
  const survivors = (): string[] => ENTRIES.filter(([, e]) => store.get(e.key, NOW_MS) !== undefined).map(([label]) => label);
  return { store, cache, survivors };
}

/** Golden: hendelse -> hvilke oppføringer som SKAL fjernes (skrevet ut for hånd, ikke avledet av tabellen). */
const GOLDEN: ReadonlyArray<readonly [string, CacheInvalidationEvent, readonly string[]]> = [
  ["membership_changed (A)", { type: "membership_changed", user_id: "user-1", entity_id: ENTITY_A }, ["E1", "E2", "E3"]],
  ["membership_changed (B)", { type: "membership_changed", user_id: "user-1", entity_id: ENTITY_B }, ["E1", "E4"]],
  ["entity_suspended (B)", { type: "entity_suspended", entity_id: ENTITY_B }, ["E1", "E4"]],
  ["entity_removed (C)", { type: "entity_removed", entity_id: ENTITY_C }, ["E3", "E5"]],
  ["entity_removed (ukjent entitet)", { type: "entity_removed", entity_id: "ent-unknown" }, []],
  ["entity_removed_from_empire (empire-1, A)", { type: "entity_removed_from_empire", empire_id: "empire-1", entity_id: ENTITY_A }, ["E1", "E2"]],
  ["entity_removed_from_empire (empire-2, A)", { type: "entity_removed_from_empire", empire_id: "empire-2", entity_id: ENTITY_A }, ["E3"]],
  ["entity_removed_from_empire (empire-2, B)", { type: "entity_removed_from_empire", empire_id: "empire-2", entity_id: ENTITY_B }, []],
  ["empire_composition_changed (empire-2)", { type: "empire_composition_changed", empire_id: "empire-2" }, ["E3", "E5"]],
  ["empire_composition_changed (empire-1)", { type: "empire_composition_changed", empire_id: "empire-1" }, ["E1", "E2", "E4"]],
  ["tier_changed (A)", { type: "tier_changed", entity_id: ENTITY_A }, ["E1", "E2", "E3"]],
  ["company_lock_changed (C)", { type: "company_lock_changed", entity_id: ENTITY_C }, ["E3", "E5"]],
  ["security_policy_changed", { type: "security_policy_changed" }, ALL_LABELS],
  ["device_revoked", { type: "device_revoked", device_key_id: "dev-key-1" }, []],
  ["session_revoked", { type: "session_revoked", session_id: "sess-1" }, []],
  ["risk_escalated", { type: "risk_escalated", user_id: "user-1", at_ms: NOW_MS }, []],
  ["finance_restricted (A): ingen pengemetrikk med A", { type: "finance_restricted", entity_id: ENTITY_A }, []],
  ["finance_restricted (B): kun pengemetrikken med B (E4), ikke antall-metrikken E1 med B", { type: "finance_restricted", entity_id: ENTITY_B }, ["E4"]],
  ["finance_restricted (C): ingen pengemetrikk med C", { type: "finance_restricted", entity_id: ENTITY_C }, []],
  ["source_version_changed (B, 5): ingen eldre bidrag", { type: "source_version_changed", entity_id: ENTITY_B, source_version: 5 }, ["E1"]],
  ["source_version_changed (B, 1): ingen eldre bidrag", { type: "source_version_changed", entity_id: ENTITY_B, source_version: 1 }, []],
  ["source_version_changed (B, 6)", { type: "source_version_changed", entity_id: ENTITY_B, source_version: 6 }, ["E1", "E4"]],
  ["source_version_changed (A, 2)", { type: "source_version_changed", entity_id: ENTITY_A, source_version: 2 }, ["E1", "E2", "E3"]],
  ["grant_scope_changed (empire-1, H1)", { type: "grant_scope_changed", empire_id: "empire-1", entity_set_hash: H1 }, ["E1", "E4"]],
  ["grant_scope_changed (empire-2, H1): feil empire", { type: "grant_scope_changed", empire_id: "empire-2", entity_set_hash: H1 }, []],
  ["grant_scope_changed (empire-1, H3): feil sett", { type: "grant_scope_changed", empire_id: "empire-1", entity_set_hash: H3 }, []]
];

describe("K6: ugyldiggjøring (push) - hendelse -> eksakt hvilke oppføringer som fjernes", () => {
  it.each(GOLDEN.map((g) => [g[0], g[1], g[2]] as const))("%s", async (_label, event, purged) => {
    const { cache, survivors } = populated();
    const removed = await cache.invalidate(event);
    expect(removed).toBe(purged.length);
    expect(survivors()).toEqual(ALL_LABELS.filter((label) => !purged.includes(label)));
  });

  it("alle hendelsestypene (tolv epoke-hendelser + kildeversjon + grant-scope) er dekket av tabellen og av golden", () => {
    expect([...CACHE_INVALIDATION_TRIGGERS].sort()).toEqual([...EPOCH_EVENT_TYPES, "source_version_changed", "grant_scope_changed"].sort());
    expect(Object.keys(CACHE_INVALIDATION_TABLE).sort()).toEqual([...CACHE_INVALIDATION_TRIGGERS].sort());
    const covered = new Set(GOLDEN.map(([, event]) => event.type));
    expect([...covered].sort()).toEqual([...CACHE_INVALIDATION_TRIGGERS].sort());
    expect(Object.isFrozen(CACHE_INVALIDATION_TABLE)).toBe(true);
    for (const rule of Object.values(CACHE_INVALIDATION_TABLE)) {
      expect(Object.isFrozen(rule)).toBe(true);
      expect(rule.rationale.length).toBeGreaterThan(10);
    }
  });

  it("tabellen stemmer med koden: hver hendelse ber lagringen om en fjerning av nøyaktig tabellens type (ingen hendelse for «none»)", async () => {
    const seen: PurgeSelector[] = [];
    const recording: AggregateCacheStore = { get: () => undefined, put: () => undefined, purge: (selector) => { seen.push(selector); return 0; } };
    const cw = makeCacheWorld({ store: recording });
    for (const [, event] of GOLDEN) {
      seen.length = 0;
      await cw.cache.invalidate(event);
      const rule = CACHE_INVALIDATION_TABLE[event.type];
      if (rule.purges === "none") expect(seen, event.type).toEqual([]);
      else expect(seen.map((s) => s.kind), event.type).toEqual([rule.purges]);
    }
  });

  it("kobling til grant-tabellen: hver hendelse som bumper en epoke (tier/policy/empire/medlemskap) fjerner noe fra cachen; tilbakekall gjør det ikke; restricted finans rydder kun pengemetrikkene (B-M2)", () => {
    for (const type of EPOCH_EVENT_TYPES) {
      const grantRule = GRANT_INVALIDATION_TABLE[type];
      const cacheRule = CACHE_INVALIDATION_TABLE[type];
      if (grantRule.mode === "epoch_bump") expect(cacheRule.purges, type).not.toBe("none");
      else if (type === "finance_restricted") expect(cacheRule.purges, type).toBe("entity_metrics");
      else expect(cacheRule.purges, type).toBe("none");
    }
  });

  it("ugyldig hendelse avvises (AggregateCacheError) uten å røre lagringen", async () => {
    const { cache, store } = populated();
    const before = store.size;
    for (const bad of [null, undefined, "tier_changed", {}, { type: "nope" }, { type: "tier_changed" }, { type: "tier_changed", entity_id: "bad id" }, { type: "source_version_changed", entity_id: ENTITY_A, source_version: -1 }, { type: "source_version_changed", entity_id: ENTITY_A }, { type: "grant_scope_changed", empire_id: "empire-1", entity_set_hash: "short" }, { type: "tier_changed", entity_id: ENTITY_A, extra: 1 }]) {
      await expect(cache.invalidate(bad as never), JSON.stringify(bad)).rejects.toThrow(AggregateCacheError);
    }
    expect(store.size).toBe(before);
  });

  it("en fjerning som mislykkes MELDES (kast), aldri en stille 0: kast, avvist løfte og ugyldig antall", async () => {
    for (const purge of [
      (): number => { throw new Error("db down"); },
      (): Promise<number> => Promise.reject(new Error("db down")),
      (): number => Number.NaN,
      (): number => -1,
      (): number => 1.5,
      (): string => "3"
    ]) {
      const cw = makeCacheWorld({ store: { get: () => undefined, put: () => undefined, purge: purge as never } });
      await expect(cw.cache.invalidate({ type: "tier_changed", entity_id: ENTITY_A }), String(purge)).rejects.toThrow(AggregateCacheError);
    }
  });

  it("hendelser uten cache-effekt gir 0 uten å kalle lagringen i det hele tatt", async () => {
    let calls = 0;
    const cw = makeCacheWorld({ store: { get: () => undefined, put: () => undefined, purge: () => { calls += 1; return 9; } } });
    for (const event of [
      { type: "device_revoked", device_key_id: "dev-key-1" },
      { type: "session_revoked", session_id: "sess-1" },
      { type: "risk_escalated", user_id: "user-1", at_ms: NOW_MS }
    ] as const) {
      expect(await cw.cache.invalidate(event)).toBe(0);
    }
    expect(calls).toBe(0);
  });
});

describe("K6/E17/N06: cachen er aldri en retrieval-/minne-/ekspertkilde (ingen søke-, liste- eller utlistings-API)", () => {
  const FORBIDDEN = /(search|query|retriev|recall|embed|list|scan|find|all$|dump|export|iterate|similar|nearest|lookup_by_text)/i;

  /** Interne hjelpemetoder (TypeScript `private`, men likevel på prototypen). En ny metode må føres hit BEVISST - ellers feiler testen. */
  const PRIVATE_HELPERS = ["authorizedAmong", "dropAndMiss", "readInner", "validEntry", "writeInner"];
  const methods = (proto: object): string[] => Object.getOwnPropertyNames(proto).filter((name) => name !== "constructor");

  it("tjenesten eksponerer kun skriv/les/ugyldiggjør (alt annet er en navngitt intern hjelper), og lagringen kun nøkkeloppslag, skriv, fjerning og rydding", () => {
    expect(methods(AggregateCache.prototype).filter((name) => !PRIVATE_HELPERS.includes(name)).sort()).toEqual(["invalidate", "read", "write"]);
    expect(methods(AggregateCache.prototype).filter((name) => PRIVATE_HELPERS.includes(name)).sort()).toEqual([...PRIVATE_HELPERS].sort());
    expect(methods(ProcessLocalAggregateCache.prototype).sort()).toEqual(["get", "purge", "put", "size", "sweep"]);
  });

  it("ingen metode (offentlig eller intern) har et navn som antyder søk, utlisting, utleding eller gjenfinning", () => {
    for (const name of [...methods(AggregateCache.prototype), ...methods(ProcessLocalAggregateCache.prototype)]) {
      expect(name, name).not.toMatch(FORBIDDEN);
    }
  });

  it("fjerning tar en LUKKET velger (nøkkel, entitet, empire, entitetssett, kildeversjon eller alt) - aldri et tekstsøk", () => {
    const store = new ProcessLocalAggregateCache();
    const selectors: PurgeSelector[] = [
      { kind: "key", key: "a".repeat(64) },
      { kind: "entity", entity_id: ENTITY_A },
      { kind: "entity_in_empire", empire_id: "empire-1", entity_id: ENTITY_A },
      { kind: "empire", empire_id: "empire-1" },
      { kind: "entity_set", empire_id: "empire-1", entity_set_hash: H1 },
      { kind: "entity_below_source_version", entity_id: ENTITY_A, source_version: 1 },
      { kind: "entity_metrics", entity_id: ENTITY_A, metrics: [{ metric_id: "revenue_30d", metric_version: 1 }] },
      { kind: "all" }
    ];
    expect(selectors.map((s) => store.purge(s))).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });
});
