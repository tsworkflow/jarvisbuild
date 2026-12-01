import { describe, expect, it } from "vitest";
import {
  KPI_KINDS,
  KpiValueError,
  KpiValueSchema,
  MetricDefinitionError,
  MetricVersionSchema,
  createMetricRegistry,
  rollupKpi,
  validateKpiValue,
  type KpiValue,
  type MetricDefinition
} from "../src/index.ts";
import { isFinanceMetric } from "../src/metrics.ts";
import { METRICS, count, nok } from "./support/cache-fixtures.ts";

const def = (id: string, version = 1): MetricDefinition => {
  const found = METRICS.get(id, version);
  if (found === undefined) throw new Error(`mangler ${id}@${version}`);
  return found;
};

describe("K6: metrikkregisteret (kun registrerte, typede metrikker kan caches)", () => {
  it("slår opp (metrikk, versjon) og kjenner ikke andre", () => {
    expect(METRICS.get("open_tasks", 1)?.kind).toBe("count");
    expect(METRICS.get("revenue_30d", 1)).toMatchObject({ kind: "amount_minor", currency: "NOK" });
    expect(METRICS.get("revenue_30d", 2)).toMatchObject({ kind: "amount_minor", currency: "EUR" });
    expect(METRICS.get("open_tasks", 2)).toBeUndefined();
    expect(METRICS.get("customer_list", 1)).toBeUndefined();
    expect(METRICS.list()).toHaveLength(6);
  });

  it("registeret og definisjonene er uforanderlige", () => {
    expect(Object.isFrozen(METRICS)).toBe(true);
    expect(Object.isFrozen(METRICS.list())).toBe(true);
    expect(Object.isFrozen(def("open_tasks"))).toBe(true);
    const health = def("health");
    expect(health.kind === "status" && Object.isFrozen(health.labels)).toBe(true);
  });

  const invalid: ReadonlyArray<readonly [string, unknown]> = [
    ["ugyldig id (stor bokstav)", { metric_id: "OpenTasks", version: 1, kind: "count", rollup: "sum" }],
    ["id med mellomrom", { metric_id: "open tasks", version: 1, kind: "count", rollup: "sum" }],
    ["id for lang", { metric_id: `a${"b".repeat(64)}`, version: 1, kind: "count", rollup: "sum" }],
    ["versjon 0", { metric_id: "m", version: 0, kind: "count", rollup: "sum" }],
    ["versjon flyttall", { metric_id: "m", version: 1.5, kind: "count", rollup: "sum" }],
    ["ukjent type", { metric_id: "m", version: 1, kind: "rows", rollup: "sum" }],
    ["forhold kan ikke summeres", { metric_id: "m", version: 1, kind: "ratio", rollup: "sum" }],
    ["status kan ikke summeres", { metric_id: "m", version: 1, kind: "status", labels: ["ok", "bad"], rollup: "sum" }],
    ["status med én etikett", { metric_id: "m", version: 1, kind: "status", labels: ["ok"], rollup: "max" }],
    ["status med dupliserte etiketter", { metric_id: "m", version: 1, kind: "status", labels: ["ok", "ok"], rollup: "max" }],
    ["status med fritekst-etikett", { metric_id: "m", version: 1, kind: "status", labels: ["ok", "Not OK at all"], rollup: "max" }],
    ["beløp uten valuta", { metric_id: "m", version: 1, kind: "amount_minor", rollup: "sum" }],
    ["valuta med små bokstaver", { metric_id: "m", version: 1, kind: "amount_minor", currency: "nok", rollup: "sum" }],
    ["ukjent felt", { metric_id: "m", version: 1, kind: "count", rollup: "sum", description: "fritekst" }],
    ["ukjent rollup", { metric_id: "m", version: 1, kind: "count", rollup: "avg" }]
  ];

  it.each(invalid.map((i) => [i[0], i[1]] as const))("ugyldig definisjon avvises: %s", (_label, definition) => {
    expect(() => createMetricRegistry([definition as never])).toThrow(MetricDefinitionError);
  });

  describe("grenser i definisjoner og verdier (B-L3: MT03/MT04/MT05/MT12/MT15)", () => {
    const base = { metric_id: "m", version: 1, kind: "count", rollup: "sum" } as const;
    const status = (labels: readonly string[]): unknown => ({ metric_id: "m", version: 1, kind: "status", labels, rollup: "max" });

    it("metrikkversjon: 1 og 1 000 000 er gyldige; 0 og 1 000 001 er ikke (MT03)", () => {
      expect(createMetricRegistry([{ ...base, version: 1_000_000 }]).get("m", 1_000_000)?.kind).toBe("count");
      expect(() => createMetricRegistry([{ ...base, version: 1_000_001 }])).toThrow(MetricDefinitionError);
      expect(() => createMetricRegistry([{ ...base, version: 0 }])).toThrow(MetricDefinitionError);
      expect(MetricVersionSchema.safeParse(1_000_000).success).toBe(true);
      expect(MetricVersionSchema.safeParse(1_000_001).success).toBe(false);
    });

    it("statusetikett: 32 tegn er gyldig, 33 er ikke (MT04); må starte med liten bokstav, ikke stor bokstav, siffer eller understrek (MT05)", () => {
      const thirtyTwo = `a${"b".repeat(31)}`;
      const thirtyThree = `a${"b".repeat(32)}`;
      expect(createMetricRegistry([status([thirtyTwo, "ok"]) as never]).list()).toHaveLength(1);
      expect(() => createMetricRegistry([status([thirtyThree, "ok"]) as never])).toThrow(MetricDefinitionError);
      for (const bad of ["Ok", "OK", "1ok", "_ok", "o k", "ok-1", "øk"]) {
        expect(() => createMetricRegistry([status([bad, "fine"]) as never]), bad).toThrow(MetricDefinitionError);
      }
      const registry = createMetricRegistry([status([thirtyTwo, "ok"]) as never]);
      const definition = registry.get("m", 1) as MetricDefinition;
      expect(validateKpiValue(definition, { kind: "status", label: thirtyTwo })).toEqual({ kind: "status", label: thirtyTwo });
      for (const bad of [thirtyThree, "Ok", "1ok", "_ok"]) {
        expect(() => validateKpiValue(definition, { kind: "status", label: bad }), bad).toThrow(KpiValueError);
        expect(KpiValueSchema.safeParse({ kind: "status", label: bad }).success, bad).toBe(false);
      }
    });

    it("antall statusetiketter: 2 og 8 er gyldig; 1 og 9 er ikke (MT15)", () => {
      const labels = (n: number): string[] => Array.from({ length: n }, (_, i) => `l${i}`);
      expect(createMetricRegistry([status(labels(2)) as never]).list()).toHaveLength(1);
      expect(createMetricRegistry([status(labels(8)) as never]).list()).toHaveLength(1);
      expect(() => createMetricRegistry([status(labels(9)) as never])).toThrow(MetricDefinitionError);
      expect(() => createMetricRegistry([status(labels(1)) as never])).toThrow(MetricDefinitionError);
    });

    it("hver KPI-type avviser ukjente nøkler (MT12): .strict() på alle fem verdityper, også status", () => {
      const withExtra: ReadonlyArray<readonly [string, unknown]> = [
        ["count", { kind: "count", value: 1, extra: 1 }],
        ["amount_minor", { kind: "amount_minor", value: 1, currency: "NOK", extra: 1 }],
        ["duration_ms", { kind: "duration_ms", value: 1, extra: 1 }],
        ["ratio", { kind: "ratio", value: 0.5, extra: 1 }],
        ["status", { kind: "status", label: "ok", extra: 1 }]
      ];
      for (const [kind, value] of withExtra) {
        expect(KpiValueSchema.safeParse(value).success, kind).toBe(false);
      }
      expect(withExtra.map(([kind]) => kind).sort()).toEqual([...KPI_KINDS].sort());
      expect(() => validateKpiValue(def("health"), { kind: "status", label: "ok", note: "fritekst" })).toThrow(KpiValueError);
    });
  });

  it("duplikat (metrikk, versjon) avvises, men samme metrikk i en ny versjon er lov", () => {
    const base = { metric_id: "m", version: 1, kind: "count", rollup: "sum" } as const;
    expect(() => createMetricRegistry([base, base])).toThrow(MetricDefinitionError);
    expect(createMetricRegistry([base, { ...base, version: 2 }]).list()).toHaveLength(2);
    expect(createMetricRegistry([]).list()).toHaveLength(0);
  });
});

describe("K6: KPI-verdier er normaliserte skalarer (avviser fritekst, rader og identifikatorer)", () => {
  it("gyldige verdier for hver type godtas og fryses", () => {
    expect(validateKpiValue(def("open_tasks"), count(0))).toEqual(count(0));
    expect(validateKpiValue(def("revenue_30d"), nok(-1250))).toEqual(nok(-1250));
    expect(validateKpiValue(def("uptime"), { kind: "ratio", value: 0.999 })).toEqual({ kind: "ratio", value: 0.999 });
    expect(validateKpiValue(def("uptime"), { kind: "ratio", value: 1 })).toEqual({ kind: "ratio", value: 1 });
    expect(validateKpiValue(def("response_time"), { kind: "duration_ms", value: 250 })).toEqual({ kind: "duration_ms", value: 250 });
    expect(validateKpiValue(def("health"), { kind: "status", label: "warn" })).toEqual({ kind: "status", label: "warn" });
    expect(Object.isFrozen(validateKpiValue(def("open_tasks"), count(3)))).toBe(true);
    expect([...KPI_KINDS]).toEqual(["count", "amount_minor", "duration_ms", "ratio", "status"]);
  });

  const rejected: ReadonlyArray<readonly [string, string, unknown]> = [
    ["fritekst i stedet for tall", "open_tasks", { kind: "count", value: "42 open tasks for the Nordic customers" }],
    ["rader", "open_tasks", { kind: "count", value: [{ row: 1 }, { row: 2 }] }],
    ["rader som verdi-objekt", "open_tasks", { kind: "count", value: 1, rows: [{ id: "r1" }] }],
    ["liste av tall", "open_tasks", { kind: "count", value: [1, 2, 3] }],
    ["objekt", "open_tasks", { kind: "count", value: { total: 3 } }],
    ["identifikator som tekst", "open_tasks", { kind: "count", value: "cust-000123" }],
    ["fritekst som statusetikett", "health", { kind: "status", label: "everything is on fire at the Oslo site" }],
    ["identifikator som statusetikett", "health", { kind: "status", label: "cust_000123" }],
    ["statusetikett utenfor den lukkede listen", "health", { kind: "status", label: "fine" }],
    ["statusverdi som tall", "health", { kind: "status", label: 1 }],
    ["ekstra felt (kommentar)", "open_tasks", { kind: "count", value: 1, note: "fritekst" }],
    ["ekstra felt (kilde-ID)", "open_tasks", { kind: "count", value: 1, entity_id: "ent-alpha" }],
    ["negativt antall", "open_tasks", count(-1)],
    ["brøk som antall", "open_tasks", count(1.5)],
    ["antall over trygt heltall", "open_tasks", count(Number.MAX_SAFE_INTEGER + 1)],
    ["NaN", "open_tasks", count(Number.NaN)],
    ["uendelig", "open_tasks", count(Number.POSITIVE_INFINITY)],
    ["forhold over 1", "uptime", { kind: "ratio", value: 1.0001 }],
    ["forhold under 0", "uptime", { kind: "ratio", value: -0.1 }],
    ["forhold NaN", "uptime", { kind: "ratio", value: Number.NaN }],
    ["feil type for metrikken", "open_tasks", nok(5)],
    ["feil valuta for metrikken", "revenue_30d", { kind: "amount_minor", value: 5, currency: "EUR" }],
    ["beløp uten valuta", "revenue_30d", { kind: "amount_minor", value: 5 }],
    ["beløp med brøkdel", "revenue_30d", nok(0.5)],
    ["null", "open_tasks", null],
    ["tall uten type", "open_tasks", 5],
    ["streng", "open_tasks", "5"],
    ["tom liste", "open_tasks", []]
  ];

  it.each(rejected.map((r) => [r[0], r[1], r[2]] as const))("avvises: %s", (_label, metric, value) => {
    expect(() => validateKpiValue(def(metric), value)).toThrow(KpiValueError);
  });

  it("skjemaet alene avviser alle strukturer som ikke er en skalar (ingen rader, ingen fritekst)", () => {
    for (const bad of [[], [1], {}, { kind: "count" }, { kind: "count", value: {} }, { kind: "unknown", value: 1 }, { value: 1 }, "text", 1, undefined]) {
      expect(KpiValueSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("K6: sammenslåing (rollup) over bidragene", () => {
  it("sum, min og maks per type, og tom liste gir null", () => {
    expect(rollupKpi(def("open_tasks"), [count(3), count(4), count(0)])).toEqual(count(7));
    expect(rollupKpi(def("revenue_30d"), [nok(1000), nok(-250), nok(50)])).toEqual(nok(800));
    expect(rollupKpi(def("uptime"), [{ kind: "ratio", value: 0.99 }, { kind: "ratio", value: 0.5 }, { kind: "ratio", value: 1 }])).toEqual({ kind: "ratio", value: 0.5 });
    expect(rollupKpi(def("response_time"), [{ kind: "duration_ms", value: 10 }, { kind: "duration_ms", value: 90 }])).toEqual({ kind: "duration_ms", value: 90 });
    expect(rollupKpi(def("open_tasks"), [])).toBeNull();
  });

  it("sammenslåingen beholder metrikkens VALUTA (ikke hardkodet): EUR gir EUR, NOK gir NOK (B-L3/MT26)", () => {
    const eur = (value: number): KpiValue => ({ kind: "amount_minor", value, currency: "EUR" });
    expect(rollupKpi(def("revenue_30d", 2), [eur(100), eur(50)])).toEqual({ kind: "amount_minor", value: 150, currency: "EUR" });
    expect(rollupKpi(def("revenue_30d", 1), [nok(1), nok(2)])).toEqual({ kind: "amount_minor", value: 3, currency: "NOK" });
    const usd = createMetricRegistry([{ metric_id: "fx", version: 1, kind: "amount_minor", currency: "USD", rollup: "max" }]).get("fx", 1) as MetricDefinition;
    expect(rollupKpi(usd, [{ kind: "amount_minor", value: 7, currency: "USD" }, { kind: "amount_minor", value: 9, currency: "USD" }])).toEqual({ kind: "amount_minor", value: 9, currency: "USD" });
  });

  it("isFinanceMetric: kun pengebeløp (amount_minor) regnes som finans i dag (avgrensningen er dokumentert, full dataklasse er DEFERRED til MCE3)", () => {
    for (const definition of METRICS.list()) expect(isFinanceMetric(definition), `${definition.metric_id}@${definition.version}`).toBe(definition.kind === "amount_minor");
    expect(METRICS.list().filter(isFinanceMetric).map((definition) => `${definition.metric_id}@${definition.version}`)).toEqual(["revenue_30d@1", "revenue_30d@2"]);
  });

  it("status slås sammen etter etikettenes rekkefølge (siste = verst), uavhengig av inndatarekkefølge", () => {
    const status = (label: "ok" | "warn" | "critical"): KpiValue => ({ kind: "status", label });
    expect(rollupKpi(def("health"), [status("ok"), status("critical"), status("warn")])).toEqual(status("critical"));
    expect(rollupKpi(def("health"), [status("warn"), status("ok")])).toEqual(status("warn"));
    expect(rollupKpi(def("health"), [status("ok")])).toEqual(status("ok"));
    const best = createMetricRegistry([{ metric_id: "best", version: 1, kind: "status", labels: ["bad", "good"], rollup: "min" }]).get("best", 1) as MetricDefinition;
    expect(rollupKpi(best, [{ kind: "status", label: "good" }, { kind: "status", label: "bad" }])).toEqual({ kind: "status", label: "bad" });
  });

  it("en sum som ikke kan representeres eksakt gir null (aldri en avrundet sum), og negative beløp kan oppheve hverandre", () => {
    const big = Number.MAX_SAFE_INTEGER;
    expect(rollupKpi(def("open_tasks"), [count(big), count(1)])).toBeNull();
    expect(rollupKpi(def("open_tasks"), [count(big), count(0)])).toEqual(count(big));
    expect(rollupKpi(def("revenue_30d"), [nok(big), nok(1)])).toBeNull();
    expect(rollupKpi(def("revenue_30d"), [nok(big), nok(-big)])).toEqual(nok(0));
  });

  it("verdier som ikke passer definisjonen avvises (også i sammenslåingen)", () => {
    expect(() => rollupKpi(def("open_tasks"), [count(1), nok(2)])).toThrow(KpiValueError);
    expect(() => rollupKpi(def("health"), [{ kind: "status", label: "ok" }, { kind: "status", label: "meltdown" }])).toThrow(KpiValueError);
  });

  it("sammenslåingen endrer ikke inngangen", () => {
    const values: readonly KpiValue[] = Object.freeze([count(1), count(2)]);
    expect(rollupKpi(def("open_tasks"), values)).toEqual(count(3));
    expect(values).toEqual([count(1), count(2)]);
  });
});
