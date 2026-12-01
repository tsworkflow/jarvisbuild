import { describe, expect, it } from "vitest";
import * as empire from "../src/index.ts";
import * as aggregateCacheModule from "../src/aggregate-cache.ts";
import * as epochBookModule from "../src/epoch-book.ts";
import * as epochsModule from "../src/epochs.ts";
import * as grantModule from "../src/grant.ts";
import * as identifiersModule from "../src/identifiers.ts";
import * as instantModule from "../src/instant.ts";
import * as metricsModule from "../src/metrics.ts";
import * as portsModule from "../src/ports.ts";
import * as replayGuardModule from "../src/replay-guard.ts";
import * as tierChangeModule from "../src/tier-change.ts";
import * as tiersModule from "../src/tiers.ts";
import * as verifyGrantModule from "../src/verify-grant.ts";
import {
  AGGREGATE_VIEW_EXCLUSIONS,
  EPOCH_NAMES,
  NAVIGATION_PROOF_EXCLUSIONS,
  VERIFY_DENY_REASONS,
  revalidateNavigationProof,
  type EmpireGrantVerification,
  type NavigationProof
} from "../src/index.ts";
import { CACHE_NOW_MS, ENTITY_A, ENTITY_B, contribution, count, makeCacheWorld, proofFor } from "./support/cache-fixtures.ts";
import { NOW_MS, issueGrant, makeWorld, verifyWith } from "./support/grant-fixtures.ts";

/**
 * Fiks-runde 1 (A-M2 + B-L1): ALLE eksporterte sikkerhetsarrays er frosne. `as const` er kun typenivå; en ufrosset eksportert array er delt, muterbar prosesstilstand
 * (`EPOCH_NAMES.length = 0` slo av alle epokesjekker; `proof.does_not_cover` VAR den delte modul-arrayen, så en mottaker av ett bevis kunne endre feltet for alle bevis).
 */

/** Alle runtime-eksporterte arrays (fasit: at denne listen stemmer med virkeligheten er selv en test, så en ny array ikke kan slippe forbi uten å bli klassifisert). */
const VOCABULARY_ARRAYS = [
  "AGGREGATE_DENY_REASONS",
  "AGGREGATE_VIEW_EXCLUSIONS",
  "AUTHORITY_CLASSES",
  "CACHE_INVALIDATION_TRIGGERS",
  "DATA_CLASSES",
  "ENTITY_LIFECYCLES",
  "EPOCH_EVENT_TYPES",
  "EPOCH_NAMES",
  "KPI_KINDS",
  "NAVIGATION_PROOF_EXCLUSIONS",
  "REGULATORY_FLAGS",
  "RESOURCE_KINDS",
  "TIERS",
  "TIER_CHANGE_OUTCOMES",
  "VERIFY_DENY_REASONS"
] as const;

const exportsByName = empire as unknown as Record<string, unknown>;

function ok(result: EmpireGrantVerification): NavigationProof {
  if (!result.ok) throw new Error(`forventet ok, fikk ${result.reason}`);
  return result.proof;
}

describe("A-M2/B-L1: eksporterte sikkerhetsarrays er frosne", () => {
  it("fasiten stemmer: de runtime-eksporterte arrayene er nøyaktig de femten kjente (en ny array må klassifiseres bevisst)", () => {
    const actual = Object.entries(exportsByName)
      .filter(([, value]) => Array.isArray(value))
      .map(([name]) => name)
      .sort();
    expect(actual).toEqual([...VOCABULARY_ARRAYS].sort());
  });

  it.each(VOCABULARY_ARRAYS.map((name) => [name] as const))("%s er frosset (Object.isFrozen) og kan ikke endres (push, pop, length = 0, indeksskriving, sort, reverse, splice kaster)", (name) => {
    const list = exportsByName[name] as string[];
    expect(Array.isArray(list)).toBe(true);
    expect(Object.isFrozen(list), name).toBe(true);
    const before = [...list];
    expect(before.length, name).toBeGreaterThan(1);
    expect(() => list.push("x")).toThrow(TypeError);
    expect(() => list.pop()).toThrow(TypeError);
    expect(() => list.shift()).toThrow(TypeError);
    expect(() => list.unshift("x")).toThrow(TypeError);
    expect(() => list.splice(0, 1)).toThrow(TypeError);
    expect(() => list.sort()).toThrow(TypeError);
    expect(() => list.reverse()).toThrow(TypeError);
    expect(() => {
      list.length = 0;
    }).toThrow(TypeError);
    expect(() => {
      list[0] = "x";
    }).toThrow(TypeError);
    expect(() => {
      list[list.length] = "x";
    }).toThrow(TypeError);
    expect([...list], name).toEqual(before);
  });

  it("de store tabellene er fortsatt frosne (uendret): invalideringstabellene og tier-gulvene", () => {
    for (const name of ["GRANT_INVALIDATION_TABLE", "CACHE_INVALIDATION_TABLE", "TIER_FLOOR_TABLE"]) {
      expect(Object.isFrozen(exportsByName[name]), name).toBe(true);
    }
  });

  it("alle andre eksporterte objekter er skjema (zod), regulære uttrykk eller de kjente frosne tabellene: ingen ukjent, muterbar eksport", () => {
    const known = new Set(["GRANT_INVALIDATION_TABLE", "CACHE_INVALIDATION_TABLE", "TIER_FLOOR_TABLE"]);
    const unclassified: string[] = [];
    for (const [name, value] of Object.entries(exportsByName)) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
      const isSchema = "_def" in value && "safeParse" in value;
      if (isSchema || value instanceof RegExp || known.has(name)) continue;
      unclassified.push(name);
    }
    expect(unclassified).toEqual([]);
  });

  it("NAVIGATION_PROOF_EXCLUSIONS og VERIFY_DENY_REASONS har fortsatt sitt innhold (frysingen endrer ikke vokabularet)", () => {
    expect([...NAVIGATION_PROOF_EXCLUSIONS]).toEqual(["tool_or_db_authorization", "class_d_action", "finance_restricted_capability", "higher_tier_entity", "cross_empire"]);
    expect(VERIFY_DENY_REASONS).toContain("stale_tier_epoch");
    expect(VERIFY_DENY_REASONS).toContain("internal_error");
    expect([...AGGREGATE_VIEW_EXCLUSIONS]).toEqual(["memory_recall", "retrieval_source", "expert_acquisition", "authority_or_source_of_truth", "tool_or_db_authorization"]);
  });
});

describe("A-M2: navigasjonsbeviset og aggregatvisningen bærer frosne lister (A-O2b, B-P3a/P3b)", () => {
  it("proof.does_not_cover er frosset: en mottaker kan ikke endre listen, og ingen senere bevis påvirkes", async () => {
    const world = makeWorld();
    const proof = ok(await verifyWith(world, issueGrant(world)));
    const expected = ["tool_or_db_authorization", "class_d_action", "finance_restricted_capability", "higher_tier_entity", "cross_empire"];
    expect(Object.isFrozen(proof.does_not_cover)).toBe(true);
    const list = proof.does_not_cover as unknown as string[];
    expect(() => list.pop()).toThrow(TypeError);
    expect(() => {
      list.length = 0;
    }).toThrow(TypeError);
    expect(() => list.push("tool_authorization_granted")).toThrow(TypeError);
    expect([...proof.does_not_cover]).toEqual(expected);
    const next = ok(await verifyWith(world, issueGrant(world)));
    expect([...next.does_not_cover]).toEqual(expected);
    expect([...NAVIGATION_PROOF_EXCLUSIONS]).toEqual(expected);
  });

  it("de øvrige listene i beviset er frosne (entiteter, oppføringer, epoker, finansliste)", async () => {
    const world = makeWorld();
    world.book.apply({ type: "finance_restricted", entity_id: ENTITY_B });
    const proof = ok(await verifyWith(world, issueGrant(world)));
    expect(Object.isFrozen(proof)).toBe(true);
    expect(Object.isFrozen(proof.entities)).toBe(true);
    for (const entity of proof.entities) expect(Object.isFrozen(entity)).toBe(true);
    expect(Object.isFrozen(proof.epochs)).toBe(true);
    expect(Object.isFrozen(proof.restricted_finance_entity_ids)).toBe(true);
    expect(proof.restricted_finance_entity_ids).toEqual([ENTITY_B]);
    expect(() => (proof.restricted_finance_entity_ids as unknown as string[]).push(ENTITY_A)).toThrow(TypeError);
  });

  it("view.does_not_serve er frosset fra første stund (ikke først etter en lesing), og kan ikke endres", async () => {
    const cw = makeCacheWorld();
    const proof = await proofFor(cw.world);
    expect(Object.isFrozen(AGGREGATE_VIEW_EXCLUSIONS)).toBe(true);
    await cw.cache.write({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS, contributions: [contribution(ENTITY_A, count(1)), contribution(ENTITY_B, count(2))] });
    const read = await cw.cache.read({ proof, metric_id: "open_tasks", metric_version: 1, now_ms: CACHE_NOW_MS });
    if (read.status !== "hit") throw new Error(`forventet hit, fikk ${JSON.stringify(read)}`);
    expect(Object.isFrozen(read.view.does_not_serve)).toBe(true);
    expect(() => (read.view.does_not_serve as unknown as string[]).length = 0).toThrow(TypeError);
    expect(read.view.does_not_serve).toEqual([...AGGREGATE_VIEW_EXCLUSIONS]);
  });
});

describe("A-M2: å tømme EPOCH_NAMES slår ikke av epokesjekkene (A-O2a, B-P12)", () => {
  it("forsøket kaster, og et grant med foreldet epoke avvises fortsatt både ved verifikasjon og revalidering", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const proof = ok(await verifyWith(world, issueGrant(world)));
    world.book.apply({ type: "tier_changed", entity_id: ENTITY_A });
    let tampered = false;
    try {
      (EPOCH_NAMES as unknown as string[]).length = 0;
      tampered = true;
    } catch (error) {
      expect(error).toBeInstanceOf(TypeError);
    } finally {
      if (tampered) (EPOCH_NAMES as unknown as string[]).push("membership_epoch", "policy_epoch", "tier_epoch", "empire_epoch");
    }
    expect(tampered).toBe(false);
    expect(EPOCH_NAMES.length).toBe(4);
    expect(await verifyWith(world, grant)).toMatchObject({ ok: false, reason: "stale_tier_epoch" });
    expect(await revalidateNavigationProof(proof, { now_ms: NOW_MS + 1_000, epochs: world.book, entities: world.entities })).toMatchObject({ ok: false, reason: "stale_tier_epoch" });
  });
});

describe("fiks-runde 2 (delta-review A, L-4): ALLE runtime-eksporter i ALLE src-moduler (ikke bare indeksen) er frosne når de er arrays/tabeller, og ingen eksportert Set/Map/WeakSet er delt muterbar tilstand", () => {
  const MODULES: Record<string, Record<string, unknown>> = {
    "aggregate-cache": aggregateCacheModule as never,
    "epoch-book": epochBookModule as never,
    epochs: epochsModule as never,
    grant: grantModule as never,
    identifiers: identifiersModule as never,
    instant: instantModule as never,
    metrics: metricsModule as never,
    ports: portsModule as never,
    "replay-guard": replayGuardModule as never,
    "tier-change": tierChangeModule as never,
    tiers: tiersModule as never,
    "verify-grant": verifyGrantModule as never
  };

  /** `array:MUTABLE`/`object:MUTABLE`/`collection:MUTABLE` = delt muterbar tilstand. Regexer og zod-skjema er kjente unntak (zod/`lastIndex` kan ikke fryses; se runbook §2/§8: pakken forsvarer seg ikke mot kode i samme prosess). */
  function classify(value: unknown): string {
    if (Array.isArray(value)) return Object.isFrozen(value) ? "array:frozen" : "array:MUTABLE";
    if (value instanceof RegExp) return "regexp:known-exception";
    if (value instanceof Set || value instanceof Map || value instanceof WeakSet || value instanceof WeakMap) return "collection:MUTABLE";
    if (typeof value === "object" && value !== null) {
      if ("_def" in value && "safeParse" in value) return "zod-schema:known-exception";
      return Object.isFrozen(value) ? "object:frozen" : "object:MUTABLE";
    }
    return typeof value;
  }

  it("ingen modul eksporterer en ufrosset array, et ufrosset tabellobjekt eller en delt Set/Map (positiv kontroll under)", () => {
    const bad: string[] = [];
    let inspected = 0;
    for (const [file, mod] of Object.entries(MODULES)) {
      for (const [name, value] of Object.entries(mod)) {
        inspected += 1;
        if (classify(value).includes("MUTABLE")) bad.push(`${file}.${name}: ${classify(value)}`);
      }
    }
    expect(inspected, "oppdagelsen må faktisk se eksporter (en tom oppdagelse ville vært en vakuøs test)").toBeGreaterThan(100);
    expect(bad).toEqual([]);
  });

  it("positiv kontroll: klassifikatoren fanger en ufrosset array, et ufrosset objekt og en delt Set/Map, og lar frosne verdier passere", () => {
    expect(classify([1])).toBe("array:MUTABLE");
    expect(classify(Object.freeze([1]))).toBe("array:frozen");
    expect(classify({ a: 1 })).toBe("object:MUTABLE");
    expect(classify(Object.freeze({ a: 1 }))).toBe("object:frozen");
    expect(classify(new Set([1]))).toBe("collection:MUTABLE");
    expect(classify(new Map())).toBe("collection:MUTABLE");
  });
});
