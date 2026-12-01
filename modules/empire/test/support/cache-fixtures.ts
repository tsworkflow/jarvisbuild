import {
  AggregateCache,
  ProcessLocalAggregateCache,
  createMetricRegistry,
  type AggregateCachePorts,
  type ContributionInput,
  type EntityAccessRequest,
  type EntityAccessSource,
  type KpiValue,
  type NavigationProof
} from "../../src/index.ts";
import { instantFromMs } from "../../src/instant.ts";
import { ENTITY_A, ENTITY_B, ENTITY_C, NOW_MS, issueGrant, makeWorld, verifyWith, type GrantOverrides, type World } from "./grant-fixtures.ts";

/** Tidspunktet cache-testene leser/skriver ved: etter at beviset er verifisert (ved `NOW_MS`), men godt innenfor grantets levetid. */
export const CACHE_NOW_MS = NOW_MS + 1_000;

export const METRICS = createMetricRegistry([
  { metric_id: "open_tasks", version: 1, kind: "count", rollup: "sum" },
  { metric_id: "revenue_30d", version: 1, kind: "amount_minor", currency: "NOK", rollup: "sum" },
  { metric_id: "revenue_30d", version: 2, kind: "amount_minor", currency: "EUR", rollup: "sum" },
  { metric_id: "uptime", version: 1, kind: "ratio", rollup: "min" },
  { metric_id: "health", version: 1, kind: "status", labels: ["ok", "warn", "critical"], rollup: "max" },
  { metric_id: "response_time", version: 1, kind: "duration_ms", rollup: "max" }
]);

export const count = (value: number): KpiValue => ({ kind: "count", value });
export const nok = (value: number): KpiValue => ({ kind: "amount_minor", value, currency: "NOK" });

export function contribution(entityId: string, value: KpiValue, overrides: Partial<ContributionInput> = {}): ContributionInput {
  return { entity_id: entityId, value, source_version: 1, as_of: instantFromMs(NOW_MS - 60_000), ...overrides };
}

/** Tilgangsport for test: standard er «alt som spørres om er tillatt», eller en fast mengde; feilmoduser for fail-closed-tester. */
export class TestAccess implements EntityAccessSource {
  allowed: ReadonlySet<string> | null = null;
  mode: "normal" | "throw" | "reject" | "not_a_set" | "extra_id" | "non_string" = "normal";
  readonly calls: EntityAccessRequest[] = [];

  authorized(request: EntityAccessRequest): ReadonlySet<string> | Promise<ReadonlySet<string>> {
    this.calls.push({ ...request, entity_ids: [...request.entity_ids] });
    switch (this.mode) {
      case "throw":
        throw new Error("mc down");
      case "reject":
        return Promise.reject(new Error("mc down"));
      case "not_a_set":
        return ["ent-alpha"] as never;
      case "extra_id":
        return new Set([...request.entity_ids, "ent-never-asked"]);
      case "non_string":
        return new Set([42]) as never;
      case "normal":
        return this.allowed === null ? new Set(request.entity_ids) : new Set(request.entity_ids.filter((id) => (this.allowed as ReadonlySet<string>).has(id)));
    }
  }
}

export interface CacheWorld {
  readonly world: World;
  readonly store: ProcessLocalAggregateCache;
  readonly access: TestAccess;
  readonly cache: AggregateCache;
  readonly ports: AggregateCachePorts;
}

export function makeCacheWorld(portOverrides: Partial<AggregateCachePorts> = {}): CacheWorld {
  const world = makeWorld();
  const store = new ProcessLocalAggregateCache();
  const access = new TestAccess();
  const ports: AggregateCachePorts = { store, epochs: world.book, entities: world.entities, access, ...portOverrides };
  return { world, store, access, cache: new AggregateCache(METRICS, ports), ports };
}

/** Utsteder og VERIFISERER et grant (standard: entitetene A og B, T2) og returnerer det verifiserte beviset. */
export async function proofFor(world: World, overrides: GrantOverrides = {}): Promise<NavigationProof> {
  const result = await verifyWith(world, issueGrant(world, overrides));
  if (!result.ok) throw new Error(`forventet ok, fikk ${result.reason}`);
  return result.proof;
}

export { ENTITY_A, ENTITY_B, ENTITY_C };
