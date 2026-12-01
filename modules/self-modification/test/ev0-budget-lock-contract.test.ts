import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BUDGET_HARD_CEILINGS, BudgetLock, CATEGORY_CAP_KEYS, EVOLUTION_COST_CATEGORIES, buildConstitution, type BudgetCaps, type BudgetVerdict, type LedgerCounter, type UsageCounter, type UsageKind
} from "../src/index.ts";

/**
 * WP-EV0 fix1 (B-M3 + BL03/BL27): BudgetLock-KONTRAKTEN. (F) en sjekk er ikke en reservasjon: kalleren må serialisere; (G) låsen håndhever selv de harde takene i koden, ikke bare
 * manifestet; (H) «ikke målt» er aldri «0 brukt» (`used: null`, `measured: false`); (I) en ugyldig per-endring-sum er fail-closed; (J) hvem som teller hva (klasser/beslutninger).
 */
const CAPS: BudgetCaps = {
  max_auto_merges_per_day: 5, max_deploys_per_day: 4, max_deploys_per_hour: 2, max_owner_proposals_per_day: 6, max_evolution_cost_ore_per_month: 1000,
  max_radar_cost_ore_per_month: 100, max_eval_cost_ore_per_month: 200, max_redteam_cost_ore_per_month: 150, max_shadow_cost_ore_per_month: 250, max_review_cost_ore_per_month: 300,
  owner_time_budget_minutes_per_week: 120, max_owner_minutes_per_autonomous_change: 20
};
const NOW = "2026-12-09T12:30:45.678Z";
const fixed = (iso: string) => () => new Date(iso);
const HUGE = 1e12;
const ledgerConst = (n: unknown): LedgerCounter => ({ countSince: async () => n as number });

interface UsageOpts { spend?: Partial<Record<string, number>>; ownerWeek?: number; byChange?: Record<string, number> }
const usageOf = (opts: UsageOpts): UsageCounter => ({
  sumSince: async (kind: UsageKind, categories) => {
    if (kind === "spend") {
      return Object.entries(opts.spend ?? {}).filter(([c]) => categories === null || categories.includes(c)).reduce((n, [, v]) => n + (v ?? 0), 0);
    }
    return opts.ownerWeek ?? 0;
  },
  sumForChange: async (_kind, changeId) => opts.byChange?.[changeId] ?? 0
});
const lock = (caps: BudgetCaps, ledger: LedgerCounter = ledgerConst(0), usage?: UsageCounter) => new BudgetLock(caps, ledger, fixed(NOW), usage);
const withCap = (key: keyof BudgetCaps, value: number): BudgetCaps => ({ ...CAPS, [key]: value });

describe("F: kontrakten - en SJEKK, ikke en reservasjon (kalleren må serialisere sjekk -> utfør -> registrer)", () => {
  it("F1: parallelle sjekker som leser samme forbruk slipper ALLE gjennom selv om de til sammen overskrider taket (TOCTOU) - derfor må kalleren serialisere", async () => {
    const l = lock(CAPS, ledgerConst(0), usageOf({ spend: { radar: 0 } }));
    const verdicts = await Promise.all(Array.from({ length: 5 }, () => l.checkCategorySpend("radar", 60)));
    expect(verdicts.map((v) => v.allowed)).toEqual([true, true, true, true, true]);
    expect(5 * 60).toBeGreaterThan(CAPS.max_radar_cost_ore_per_month); // 300 øre «tillatt» mot et tak på 100
  });

  it("F2: det samme gjelder alle sjekkene (auto-merge, deploy, eier-forslag, eier-tid): ingen av dem reserverer noe", async () => {
    const ledger = ledgerConst(0);
    const usage = usageOf({ ownerWeek: 0 });
    const l = lock(CAPS, ledger, usage);
    const results = await Promise.all([
      ...Array.from({ length: 9 }, () => l.checkAutoMerge()),
      ...Array.from({ length: 9 }, () => l.checkDeploy()),
      ...Array.from({ length: 9 }, () => l.checkDeployHour()),
      ...Array.from({ length: 9 }, () => l.checkOwnerProposal()),
      ...Array.from({ length: 9 }, () => l.checkOwnerTime(100))
    ]);
    expect(results.every((v) => v.allowed)).toBe(true);
    expect(results).toHaveLength(45);
  });

  it("F3: når KALLEREN serialiserer (én kø rundt sjekk + registrering) og registrerer forbruket, stopper låsen ved taket: kun én av fem 60-øres-forespørsler mot et tak på 100", async () => {
    let recorded = 0;
    const live: UsageCounter = { sumSince: async () => recorded, sumForChange: async () => 0 };
    const l = lock(CAPS, ledgerConst(0), live);
    let tail: Promise<unknown> = Promise.resolve();
    const serialized = <T>(fn: () => Promise<T>): Promise<T> => {
      const run = tail.then(fn, fn);
      tail = run.catch(() => undefined);
      return run;
    };
    const results = await Promise.all(Array.from({ length: 5 }, () => serialized(async () => {
      const v = await l.checkCategorySpend("radar", 60);
      if (v.allowed) recorded += 60; // «utfør -> registrer» inne i køen
      return v;
    })));
    expect(results.map((v) => v.allowed)).toEqual([true, false, false, false, false]);
    expect(recorded).toBe(60);
    expect(results[1]).toMatchObject({ allowed: false, reason: "budget_exhausted", used: 60, limit: 100 });
  });

  it("F4: kontrakten står i kildens doc-kommentar (SJEKK, IKKE RESERVASJON; kalleren må serialisere; appendWithinCap er DEFERRED) og på hver check-metode", () => {
    const src = readFileSync(new URL("../src/budget-lock.ts", import.meta.url), "utf8");
    expect(src).toContain("KONTRAKT: SJEKK, IKKE RESERVASJON");
    expect(src).toContain("MÅ derfor serialisere");
    expect(src).toContain("appendWithinCap");
    expect(src).toContain("DEFERRED til WP-EV0b");
    for (const method of ["checkAutoMerge", "checkCategorySpend", "checkOwnerTime"]) {
      const at = src.indexOf(`${method}(`);
      expect(at, method).toBeGreaterThan(0);
      expect(src.slice(Math.max(0, at - 700), at), method).toMatch(/SJEKK, ikke en reservasjon|SJEKK, IKKE RESERVASJON/);
    }
  });
});

describe("G: låsen håndhever de HARDE takene i koden selv (min(manifest, tak)) - en håndbygd lås med et skyhøyt tak gir aldri mer enn taket", () => {
  const C = BUDGET_HARD_CEILINGS;

  it("G1: alle 12 felt: et tak på 1e12 gir effektiv grense = det harde taket (nektet ved taket, med limit = taket; ett under taket er tillatt med remaining 1)", async () => {
    const covered = new Set<string>();
    // auto-merger / døgn
    covered.add("max_auto_merges_per_day");
    expect(await lock(withCap("max_auto_merges_per_day", HUGE), ledgerConst(C.max_auto_merges_per_day)).checkAutoMerge())
      .toMatchObject({ allowed: false, reason: "budget_exhausted", used: C.max_auto_merges_per_day, limit: C.max_auto_merges_per_day });
    expect(await lock(withCap("max_auto_merges_per_day", HUGE), ledgerConst(C.max_auto_merges_per_day - 1)).checkAutoMerge())
      .toMatchObject({ allowed: true, limit: C.max_auto_merges_per_day, remaining: 1 });
    // deploys / døgn (døgnet sjekkes først) og / time
    covered.add("max_deploys_per_day");
    expect(await lock(withCap("max_deploys_per_day", HUGE), ledgerConst(C.max_deploys_per_day)).checkDeploy())
      .toMatchObject({ allowed: false, kind: "deploy", reason: "budget_exhausted", limit: C.max_deploys_per_day });
    covered.add("max_deploys_per_hour");
    expect(await lock(withCap("max_deploys_per_hour", HUGE), ledgerConst(C.max_deploys_per_hour)).checkDeployHour())
      .toMatchObject({ allowed: false, kind: "deploy_hour", reason: "budget_exhausted", limit: C.max_deploys_per_hour });
    expect(await lock(withCap("max_deploys_per_hour", HUGE), ledgerConst(C.max_deploys_per_hour - 1)).checkDeployHour())
      .toMatchObject({ allowed: true, limit: C.max_deploys_per_hour, remaining: 1 });
    // eier-forslag / døgn
    covered.add("max_owner_proposals_per_day");
    expect(await lock(withCap("max_owner_proposals_per_day", HUGE), ledgerConst(C.max_owner_proposals_per_day)).checkOwnerProposal())
      .toMatchObject({ allowed: false, reason: "budget_exhausted", limit: C.max_owner_proposals_per_day });
    // total kostnad (checkSpend og checkCategorySpend)
    covered.add("max_evolution_cost_ore_per_month");
    const bigTotal = withCap("max_evolution_cost_ore_per_month", HUGE);
    expect(lock(bigTotal).checkSpend(C.max_evolution_cost_ore_per_month - 1000, 1001)).toMatchObject({ allowed: false, reason: "budget_exhausted", limit: C.max_evolution_cost_ore_per_month });
    expect(lock(bigTotal).checkSpend(C.max_evolution_cost_ore_per_month - 1000, 1000)).toMatchObject({ allowed: true, limit: C.max_evolution_cost_ore_per_month, remaining: 0 });
    expect(await lock(bigTotal, ledgerConst(0), usageOf({ spend: { eval: C.max_evolution_cost_ore_per_month } })).checkCategorySpend("radar", 1))
      .toMatchObject({ allowed: false, reason: "budget_exhausted", scope: "total", used: C.max_evolution_cost_ore_per_month, limit: C.max_evolution_cost_ore_per_month });
    // kategori-tak (alle fem)
    for (const category of EVOLUTION_COST_CATEGORIES) {
      const key = CATEGORY_CAP_KEYS[category];
      covered.add(key);
      const verdict = await lock(withCap(key, HUGE), ledgerConst(0), usageOf({ spend: { [category]: C[key] } })).checkCategorySpend(category, 1);
      expect(verdict, category).toMatchObject({ allowed: false, reason: "budget_exhausted", scope: `category:${category}`, used: C[key], limit: C[key] });
    }
    // eier-tid: uke og pr. endring
    covered.add("owner_time_budget_minutes_per_week");
    expect(await lock(withCap("owner_time_budget_minutes_per_week", HUGE), ledgerConst(0), usageOf({ ownerWeek: C.owner_time_budget_minutes_per_week })).checkOwnerTime(1))
      .toMatchObject({ allowed: false, reason: "budget_exhausted", scope: "week", limit: C.owner_time_budget_minutes_per_week });
    covered.add("max_owner_minutes_per_autonomous_change");
    expect(await lock(withCap("max_owner_minutes_per_autonomous_change", HUGE), ledgerConst(0), usageOf({ byChange: { c: C.max_owner_minutes_per_autonomous_change } })).checkOwnerTime(1, "c"))
      .toMatchObject({ allowed: false, reason: "budget_exhausted", scope: "change", limit: C.max_owner_minutes_per_autonomous_change });
    // ingen felt glemt: hvert hardt tak er dekket av minst én sjekk ovenfor
    expect([...covered].sort()).toEqual(Object.keys(C).sort());
  });

  it("G2: et tak UNDER det harde taket gjelder uendret (min velger manifestet), og taket kan aldri gjøre en grense STRENGERE enn manifestet", async () => {
    expect(await lock(CAPS, ledgerConst(0)).checkAutoMerge()).toMatchObject({ allowed: true, limit: 5, remaining: 5 });
    expect(await lock(CAPS, ledgerConst(5)).checkAutoMerge()).toMatchObject({ allowed: false, limit: 5 });
    expect(await lock(CAPS, ledgerConst(0), usageOf({ spend: { radar: 90 } })).checkCategorySpend("radar", 10)).toMatchObject({ allowed: true, limit: 100, remaining: 0 });
  });

  it("G3: nøyaktig på taket (manifest = hardt tak) er uendret; og repoets manifest gir de samme grensene gjennom fromConstitution (taket påvirker ikke et gyldig manifest)", async () => {
    const exact = withCap("max_deploys_per_day", C.max_deploys_per_day);
    expect(await lock(exact, ledgerConst(C.max_deploys_per_day - 1)).checkDeploy()).toMatchObject({ allowed: false, kind: "deploy_hour" }); // døgn OK (9 < 10), timen (CAPS: 2) nådd
    const c = buildConstitution(JSON.parse(readFileSync(new URL("../../../config/evolution/constitution.v1.json", import.meta.url), "utf8")));
    const viaConstitution = BudgetLock.fromConstitution(c, ledgerConst(0), fixed(NOW));
    expect(await viaConstitution.checkAutoMerge()).toMatchObject({ allowed: true, limit: c.budget.max_auto_merges_per_day });
    expect(await viaConstitution.checkOwnerProposal()).toMatchObject({ allowed: true, limit: c.budget.max_owner_proposals_per_day });
    expect(await viaConstitution.checkDeployHour()).toMatchObject({ allowed: true, limit: c.budget.max_deploys_per_hour });
  });

  it("G4: negative/NaN/uendelige tak er fortsatt fail-closed (ikke bare «min» med taket): aldri «ubegrenset» og aldri 0 brukt", async () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, "5" as unknown as number, null as unknown as number, undefined as unknown as number]) {
      const verdicts = [
        await lock(withCap("max_auto_merges_per_day", bad), ledgerConst(0)).checkAutoMerge(),
        await lock(withCap("max_deploys_per_day", bad), ledgerConst(0)).checkDeploy(),
        lock(withCap("max_evolution_cost_ore_per_month", bad)).checkSpend(0, 0)
      ];
      for (const v of verdicts) expect(v, String(bad)).toMatchObject({ allowed: false, reason: "budget_check_failed", used: null, measured: false });
    }
  });
});

describe("H: «ikke målt» er aldri «0 brukt» - budget_check_failed har used: null og measured: false; målte utfall har aldri `measured`", () => {
  const boomLedger: LedgerCounter = { countSince: async () => { throw new Error("db nede"); } };
  const boomUsage: UsageCounter = { sumSince: async () => { throw new Error("db nede"); }, sumForChange: async () => { throw new Error("db nede"); } };
  const nanUsage: UsageCounter = { sumSince: async () => Number.NaN, sumForChange: async () => Number.NaN };
  const failures: Array<[string, () => Promise<BudgetVerdict> | BudgetVerdict]> = [
    ["ledger kaster: auto-merge", () => lock(CAPS, boomLedger).checkAutoMerge()],
    ["ledger kaster: deploy", () => lock(CAPS, boomLedger).checkDeploy()],
    ["ledger kaster: time", () => lock(CAPS, boomLedger).checkDeployHour()],
    ["ledger kaster: forslag", () => lock(CAPS, boomLedger).checkOwnerProposal()],
    ["ledger gir NaN", () => lock(CAPS, ledgerConst(Number.NaN)).checkAutoMerge()],
    ["ledger gir negativ", () => lock(CAPS, ledgerConst(-1)).checkDeploy()],
    ["usage kaster: kategori", () => lock(CAPS, ledgerConst(0), boomUsage).checkCategorySpend("radar", 1)],
    ["usage kaster: eier-tid", () => lock(CAPS, ledgerConst(0), boomUsage).checkOwnerTime(1)],
    ["usage gir NaN: kategori", () => lock(CAPS, ledgerConst(0), nanUsage).checkCategorySpend("radar", 1)],
    ["usage gir NaN: eier-tid", () => lock(CAPS, ledgerConst(0), nanUsage).checkOwnerTime(1, "c")],
    ["ingen forbrukskilde: kategori", () => lock(CAPS).checkCategorySpend("radar", 1)],
    ["ingen forbrukskilde: eier-tid", () => lock(CAPS).checkOwnerTime(1)],
    ["ugyldig kategori", () => lock(CAPS, ledgerConst(0), usageOf({})).checkCategorySpend("nei" as never, 1)],
    ["ugyldig beløp", () => lock(CAPS, ledgerConst(0), usageOf({})).checkCategorySpend("radar", -1)],
    ["ugyldig endrings-id", () => lock(CAPS, ledgerConst(0), usageOf({})).checkOwnerTime(1, "  ")],
    ["ugyldig tak", () => lock(withCap("max_deploys_per_hour", -1), ledgerConst(0)).checkDeployHour()],
    ["ugyldig klokke", () => new BudgetLock(CAPS, ledgerConst(0), () => new Date(Number.NaN), usageOf({})).checkAutoMerge()],
    ["checkSpend ugyldig tall", () => lock(CAPS).checkSpend(Number.NaN, 1)]
  ];

  it("H1: hver «kunne ikke måles»-verdikt har used === null og measured === false (aldri 0, aldri udefinert), og limit er et tall", async () => {
    for (const [label, run] of failures) {
      const v = await run();
      expect(v, label).toMatchObject({ allowed: false, reason: "budget_check_failed" });
      expect((v as { used: unknown }).used, label).toBeNull();
      expect((v as { measured: unknown }).measured, label).toBe(false);
      expect(typeof v.limit, label).toBe("number");
      expect(Number.isFinite(v.limit), label).toBe(true);
    }
    expect(failures.length).toBeGreaterThanOrEqual(18);
  });

  it("H2: et MÅLT utfall (tillatt eller tomt) har et tall i `used` (også målt 0) og ingen `measured`-egenskap - en målt 0 kan ikke forveksles med «ikke målt»", async () => {
    const measured: BudgetVerdict[] = [
      await lock(CAPS, ledgerConst(0)).checkAutoMerge(),
      await lock(CAPS, ledgerConst(5)).checkAutoMerge(),
      await lock(CAPS, ledgerConst(0)).checkDeploy(),
      lock(CAPS).checkSpend(0, 0),
      lock(CAPS).checkSpend(1000, 1),
      await lock(CAPS, ledgerConst(0), usageOf({})).checkCategorySpend("radar", 0),
      await lock(CAPS, ledgerConst(0), usageOf({ spend: { radar: 100 } })).checkCategorySpend("radar", 1),
      await lock(CAPS, ledgerConst(0), usageOf({})).checkOwnerTime(0),
      await lock(CAPS, ledgerConst(0), usageOf({ ownerWeek: 120 })).checkOwnerTime(1)
    ];
    for (const v of measured) {
      expect(typeof (v as { used: unknown }).used, JSON.stringify(v)).toBe("number");
      expect("measured" in v, JSON.stringify(v)).toBe(false);
      if (!v.allowed) expect(v.reason, JSON.stringify(v)).toBe("budget_exhausted");
    }
    expect(measured[0]).toMatchObject({ allowed: true, used: 0 }); // målt 0 er «0 brukt»
    expect(failures.length).toBeGreaterThan(0);
  });

  it("H3: `limit` på en feilet verdikt er den effektive (gyldige) grensen når den er kjent, ellers 0", async () => {
    expect(await lock(CAPS, boomLedger).checkAutoMerge()).toMatchObject({ limit: 5 });
    expect(await lock(withCap("max_auto_merges_per_day", HUGE), boomLedger).checkAutoMerge()).toMatchObject({ limit: BUDGET_HARD_CEILINGS.max_auto_merges_per_day });
    expect(await lock(withCap("max_auto_merges_per_day", -5), ledgerConst(0)).checkAutoMerge()).toMatchObject({ limit: 0, used: null, measured: false });
  });
});

describe("I: en ugyldig per-endring-sum er fail-closed (BL27) - også når uke-summen er gyldig", () => {
  it("I1: sumForChange gir NaN/negativ/brøk/uendelig/tekst/null/undefined mens sumSince er gyldig: budget_check_failed, aldri «tillatt»", async () => {
    for (const bad of [Number.NaN, -1, 0.5, Number.POSITIVE_INFINITY, "5", null, undefined]) {
      const u: UsageCounter = { sumSince: async () => 10, sumForChange: async () => bad as number };
      const v = await lock(CAPS, ledgerConst(0), u).checkOwnerTime(1, "chg");
      expect(v, String(bad)).toMatchObject({ allowed: false, reason: "budget_check_failed", used: null, measured: false, scope: "week" });
    }
  });

  it("I2: uten endrings-id leses per-endring-summen aldri (en ødelagt sumForChange påvirker ikke ukesjekken), og med endrings-id leses den nøyaktig én gang med riktig id og art", async () => {
    const calls: Array<[string, string]> = [];
    const u: UsageCounter = { sumSince: async () => 10, sumForChange: async (kind, id) => { calls.push([kind, id]); return Number.NaN; } };
    expect(await lock(CAPS, ledgerConst(0), u).checkOwnerTime(1)).toMatchObject({ allowed: true, scope: "week" });
    expect(calls).toEqual([]);
    await lock(CAPS, ledgerConst(0), u).checkOwnerTime(1, "chg-1");
    expect(calls).toEqual([["owner_time", "chg-1"]]);
  });

  it("I3: en ugyldig uke-sum er også fail-closed når endrings-id er satt (begge summene må være gyldige)", async () => {
    for (const bad of [Number.NaN, -1, 1.5, "7"]) {
      const u: UsageCounter = { sumSince: async () => bad as number, sumForChange: async () => 0 };
      expect(await lock(CAPS, ledgerConst(0), u).checkOwnerTime(1, "chg"), String(bad)).toMatchObject({ allowed: false, reason: "budget_check_failed", used: null });
    }
  });
});

describe("J: hva hver sjekk teller (beslutning og klasse) og hvilket vindu - E0 teller mot auto-merge (BL03)", () => {
  it("J1: auto-merge teller `merged` i klassene E0 og E1 (ikke E2), siden UTC-midnatt", async () => {
    const calls: Array<{ since: string; decisions: readonly string[]; classes: readonly string[] }> = [];
    const spy: LedgerCounter = { countSince: async (since, decisions, classes) => { calls.push({ since, decisions, classes }); return 0; } };
    await lock(CAPS, spy).checkAutoMerge();
    expect(calls).toEqual([{ since: "2026-12-09T00:00:00.000Z", decisions: ["merged"], classes: ["E0", "E1"] }]);
  });

  it("J2: eier-forslag teller `proposed` E2 siden midnatt; deploys teller `deployed` E0/E1/E2 (døgn, så time)", async () => {
    const calls: Array<{ since: string; decisions: readonly string[]; classes: readonly string[] }> = [];
    const spy: LedgerCounter = { countSince: async (since, decisions, classes) => { calls.push({ since, decisions, classes }); return 0; } };
    await lock(CAPS, spy).checkOwnerProposal();
    await lock(CAPS, spy).checkDeploy();
    expect(calls).toEqual([
      { since: "2026-12-09T00:00:00.000Z", decisions: ["proposed"], classes: ["E2"] },
      { since: "2026-12-09T00:00:00.000Z", decisions: ["deployed"], classes: ["E0", "E1", "E2"] },
      { since: "2026-12-09T12:00:00.000Z", decisions: ["deployed"], classes: ["E0", "E1", "E2"] }
    ]);
  });
});
