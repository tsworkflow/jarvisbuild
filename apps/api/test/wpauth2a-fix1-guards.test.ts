import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { businessClassCAdapters } from "@jarvis/business";
import { growthClassCAdapters } from "@jarvis/growth";
import {
  assessClassCAdapterReads,
  defaultClassCAdapters,
  isClassCReadAllowed,
  parseClassCMode,
  type ClassCAdapter,
  type ClassCAdapterReadSample,
  type ToolDefinition
} from "@jarvis/tool-gateway";
import { createClassCWiring } from "../src/class-c-wiring.ts";
import { productionClassCUniverse } from "./support/class-c-universe.ts";

/**
 * WP-AUTH2a fiks-runde 1, vakter i apps/api: A-L6 (alle adapterlesinger er klasse A-lesehandlinger, statisk over produksjonsuniverset), B-L9/A-I5 (kildevakt: en NY `*ToolDefinitions(...)`-fabrikk i apps/api/src MÅ
 * speiles i `support/class-c-universe.ts`, ellers er dekningsvakten blind for den), W06/W11 (oppstartsloggen i `main.ts`/`worker-main.ts` er pinnet) og A-L2 (oppstartsadvarselen for en ukjent modusverdi).
 * Ren filtest (ingen database). Vaktene er selv mutasjonstestet: hver ligger sammen med en test som viser at den feller det den skal.
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

const defs = productionClassCUniverse();
const adapters: ClassCAdapter[] = [...defaultClassCAdapters(), ...growthClassCAdapters(), ...businessClassCAdapters()];

// ---------------------------------------------------------------------------------------------------------------------
// A-L6: alle lesinger en adapter kan foreta er klasse A-lesehandlinger (eller handlingens egen preflight_action)
// ---------------------------------------------------------------------------------------------------------------------

/** Gyldige eksempelkall per adapter (inkl. de formene som gir ulike lesinger: forelder oppgitt/ikke, kryss-fork-head). En NY adapter MÅ legges hit (vakten feller en adapter uten eksempel). */
const SAMPLES: Record<string, ClassCAdapterReadSample[]> = {
  "github.create_pr": [
    { parameters: { repo: "owner/repo", branch: "feature/x", title: "Tittel" }, mutation: { external_id: "1", data: { created: true } } },
    { parameters: { repo: "owner/repo", branch: "forkeier:feature/x", title: "Tittel", base: "main" }, mutation: { external_id: "2", data: { created: false } } }
  ],
  "drive.create_file": [
    { parameters: { name: "ny.txt", content: "x" }, mutation: { external_id: "file-9", data: null } },
    { parameters: { name: "ny.txt", content: "x", parent_folder_id: "folder-a" }, mutation: { external_id: "file-9", data: null } },
    { parameters: { name: "ny.txt", content: "x", parent_folder_id: "" }, mutation: { external_id: "file-9", data: null } }
  ],
  "drive.update_content": [{ parameters: { file_id: "file-1", content: "ny" }, mutation: { external_id: "file-1", data: null } }],
  "drive.rename": [{ parameters: { file_id: "file-1", new_name: "nytt.txt" }, mutation: { external_id: "file-1", data: null } }],
  "drive.move": [{ parameters: { file_id: "file-1", new_parent_folder_id: "folder-b" }, mutation: { external_id: "file-1", data: null } }],
  "drive.trash": [{ parameters: { file_id: "file-1" }, mutation: { external_id: "file-1", data: null } }],
  "growth.set_campaign_status": [{ parameters: { tenant_id: "tenant-x", campaign_id: "camp-1", status: "active" }, mutation: { external_id: "camp-1", data: null } }],
  "business.update_lead_status": [{ parameters: { tenant_id: "tenant-x", lead_id: "lead-1", status: "qualified" }, mutation: { external_id: "lead-1", data: null } }]
};

/** En syntetisk adapter (basert på en ekte) som foretar de oppgitte lesingene. */
function adapterReading(key: string, before: string[], after: string[] | null = []): ClassCAdapter {
  const base = defaultClassCAdapters()[0]!;
  return {
    ...base,
    key,
    validate: () => null,
    before: { ...base.before, reads: () => before.map((action, i) => ({ id: `b${i}`, action, parameters: {} })) },
    after: { ...base.after, reads: () => (after === null ? null : after.map((action, i) => ({ id: `a${i}`, action, parameters: {} }))) }
  };
}
const sample: ClassCAdapterReadSample = { parameters: {} };

describe("A-L6: ingen adapter kan lese med en handling som ikke er en klasse A-lesehandling", () => {
  it("produksjonsuniverset: alle lesinger i alle adaptere (før og etter, alle eksempelformer) er klasse A i samme verktøy eller handlingens egen preflight_action", () => {
    expect(assessClassCAdapterReads(defs, adapters, SAMPLES)).toEqual([]);
  });

  it("hver adapter har eksempler (og ingen eksempler for en adapter som ikke finnes): en ny adapter kan ikke gå forbi vakten", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(adapters.map((a) => a.key).sort());
  });

  it("de faktiske lesehandlingene er pinnet (en endring er en bevisst beslutning): github 3, drive 1, vekst 1, forretning 1 (skjult preflight_action)", () => {
    const actions = (key: string): string[] => {
      const adapter = adapters.find((a) => a.key === key)!;
      return [...new Set(SAMPLES[key]!.flatMap((s) => [...adapter.before.reads(s.parameters), ...(adapter.after.reads(s.parameters, s.mutation ?? { external_id: null, data: null }, { state: {}, context: {} }) ?? [])].map((r) => r.action)))].sort();
    };
    expect(actions("github.create_pr")).toEqual(["get_branch", "get_pull_request", "list_pull_requests"]);
    for (const k of ["drive.create_file", "drive.update_content", "drive.rename", "drive.move", "drive.trash"]) expect(actions(k), k).toEqual(["get_metadata"]);
    expect(actions("growth.set_campaign_status")).toEqual(["get_campaign"]);
    expect(actions("business.update_lead_status")).toEqual(["inspect_lead"]);
    // inspect_lead er IKKE registrert som klasse A: den er handlingens preflight_action (skjult leseaksjon)
    expect(defs.find((d) => d.tool_id === "business" && d.action === "inspect_lead")).toBeUndefined();
    expect(defs.find((d) => d.tool_id === "business" && d.action === "update_lead_status")?.preflight_action).toBe("inspect_lead");
  });

  it("vakten feller en adapter som leser en muterende handling (klasse D, C og B), en uregistrert handling og en klasse A-handling fra et ANNET verktøy", () => {
    const check = (adapter: ClassCAdapter): string[] => assessClassCAdapterReads(defs, [adapter], { [adapter.key]: [sample] });
    expect(check(adapterReading("github.create_pr", ["get_branch", "merge_pr"]))).toEqual([expect.stringContaining("leser «merge_pr» (klasse D)")]);
    expect(check(adapterReading("github.create_pr", ["get_branch"], ["create_pr"]))).toEqual([expect.stringContaining("leser «create_pr» (klasse C)")]);
    expect(check(adapterReading("github.create_pr", ["get_branch"], ["update_pr"]))).toEqual([expect.stringMatching(/leser «update_pr» \(klasse [BC]\)/)]);
    expect(check(adapterReading("github.create_pr", ["finnes_ikke_zz"]))).toEqual([expect.stringContaining("leser «finnes_ikke_zz» (ikke registrert i verktøyet)")]);
    // get_metadata er klasse A, men i `drive`, ikke i `github`
    expect(check(adapterReading("github.create_pr", ["get_metadata"]))).toEqual([expect.stringContaining("leser «get_metadata» (ikke registrert i verktøyet)")]);
  });

  it("vakten godtar handlingens egen preflight_action selv når den ikke er registrert (som `business.inspect_lead`), og feller den samme handlingen for en annen adapter", () => {
    const hidden = { ...defs.find((d) => d.tool_id === "business" && d.action === "update_lead_status")!, tool_id: "zz", action: "do_it", preflight_action: "hidden_read" } as ToolDefinition;
    const universe = [...defs, hidden];
    expect(assessClassCAdapterReads(universe, [adapterReading("zz.do_it", ["hidden_read"])], { "zz.do_it": [sample] })).toEqual([]);
    expect(assessClassCAdapterReads(universe, [adapterReading("zz.do_it", ["other_hidden"])], { "zz.do_it": [sample] })).toEqual([expect.stringContaining("leser «other_hidden»")]);
  });

  it("vakten feller også: adapter uten eksempel, ugyldig eksempel, adapter som ikke leser noe, adapter som kaster, og adapter uten definisjon", () => {
    const ok = adapterReading("github.create_pr", ["get_branch"]);
    expect(assessClassCAdapterReads(defs, [ok], {})).toEqual([expect.stringContaining("ingen eksempelparametre")]);
    expect(assessClassCAdapterReads(defs, [{ ...ok, validate: () => "repo_invalid" }], { "github.create_pr": [sample] })).toEqual([expect.stringContaining("eksempel 0 er ugyldig (repo_invalid)")]);
    expect(assessClassCAdapterReads(defs, [adapterReading("github.create_pr", [], null)], { "github.create_pr": [sample] })).toEqual([expect.stringContaining("gir ingen lesinger")]);
    const throwing = { ...ok, before: { ...ok.before, reads: () => { throw new Error("boom"); } } } as ClassCAdapter;
    expect(assessClassCAdapterReads(defs, [throwing], { "github.create_pr": [sample] })).toEqual([expect.stringContaining("kaste ved lesing (boom)")]);
    expect(assessClassCAdapterReads(defs, [adapterReading("ingen.handling", ["get_x"])], { "ingen.handling": [sample] })).toEqual([expect.stringContaining("adapter uten definisjon")]);
  });

  it("isClassCReadAllowed: kun klasse A i samme verktøy eller preflight_action", () => {
    const lookup = (toolId: string, action: string) => defs.find((d) => d.tool_id === toolId && d.action === action);
    const def = { tool_id: "github", preflight_action: "get_branch" };
    expect(isClassCReadAllowed(def, "get_pull_request", lookup)).toBe(true);
    expect(isClassCReadAllowed(def, "merge_pr", lookup)).toBe(false);
    expect(isClassCReadAllowed(def, "get_metadata", lookup)).toBe(false);
    expect(isClassCReadAllowed({ tool_id: "business" }, "inspect_lead", lookup)).toBe(false);
    expect(isClassCReadAllowed({ tool_id: "business", preflight_action: "inspect_lead" }, "inspect_lead", lookup)).toBe(true);
    // en handling som ikke finnes og en definisjon uten preflight_action er aldri en tillatt lesing
    expect(isClassCReadAllowed({ tool_id: "github" }, "undefined", lookup)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// B-L9 / A-I5: en NY verktøyfabrikk i apps/api/src må speiles i universet (ellers er dekningsvakten blind for den)
// ---------------------------------------------------------------------------------------------------------------------

/** Kommentarer fjernes (en `//` teller kun som kommentar etter blank/linjestart, så URL-er i strenger står). */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((line) => line.replace(/(^|\s)\/\/.*$/, "$1")).join("\n");
}

/** Navn på verktøyfabrikker som KALLES (spredt eller direkte; ikke en metode, ikke en deklarasjon): `*ToolDefinitions(...)` og `homeAssistantTools(...)`. */
function factoryCalls(source: string): string[] {
  const code = stripComments(source);
  const names = new Set<string>();
  for (const m of code.matchAll(/(\.{0,3})\b([A-Za-z0-9_]*ToolDefinitions|homeAssistantTools)\s*\(/g)) {
    if (m[1] !== "" && m[1] !== "...") continue; // `objekt.metode(` er ikke en fabrikk
    if (/function\s+$/.test(code.slice(Math.max(0, m.index! - 20), m.index!))) continue; // en deklarasjon
    names.add(m[2]!);
  }
  return [...names].sort();
}

/** Fabrikker som kalles i kildene, men ikke i universet. */
function unmirrored(sources: Record<string, string>, universeSource: string): string[] {
  const universe = stripComments(universeSource);
  const out: string[] = [];
  for (const [file, source] of Object.entries(sources)) for (const name of factoryCalls(source)) if (!universe.includes(`${name}(`)) out.push(`${file}: ${name}`);
  return out;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
  return out.sort();
}

describe("B-L9/A-I5: kildevakt for verktøyfabrikker (en ny fabrikk må med i universet)", () => {
  const universeSource = read("apps/api/test/support/class-c-universe.ts");
  const sources = Object.fromEntries(sourceFiles(join(ROOT, "apps/api/src")).map((file) => [relative(ROOT, file), readFileSync(file, "utf8")]));

  it("hver `*ToolDefinitions(...)`/`homeAssistantTools(...)` som kalles noe sted i apps/api/src finnes også i `class-c-universe.ts`", () => {
    expect(unmirrored(sources, universeSource)).toEqual([]);
  });

  it("vakten ser fabrikkene (ikke tom): main.ts og worker-main.ts bruker dem, og universet kaller firstWaveTools og de samme fabrikkene", () => {
    const main = factoryCalls(sources["apps/api/src/main.ts"]!);
    expect(main).toEqual(expect.arrayContaining(["cloudControlToolDefinitions", "executiveToolDefinitions", "governanceToolDefinitions", "growthWriteToolDefinitions", "homeAssistantTools", "memoryToolDefinitions", "ownerControlsToolDefinitions", "situationsToolDefinitions"]));
    expect(factoryCalls(sources["apps/api/src/worker-main.ts"]!)).toEqual(expect.arrayContaining(["executiveToolDefinitions", "homeAssistantTools", "memoryToolDefinitions"]));
    expect(factoryCalls(sources["apps/api/src/comms-wiring.ts"]!)).toEqual(["commsToolDefinitions"]);
    expect(factoryCalls(sources["apps/api/src/personal-wiring.ts"]!)).toEqual(["carCriticalToolDefinitions", "homeCriticalToolDefinitions"]);
    expect(stripComments(universeSource)).toContain("firstWaveTools(");
  });

  it("vakten feller en NY fabrikk i main.ts, i worker-main.ts og i en wiring-fil (og en fabrikk som er fjernet fra universet), men ikke metodekall, deklarasjoner og kommentarer", () => {
    const withNew = (file: string, line: string): Record<string, string> => ({ ...sources, [file]: `${sources[file]}\n${line}\n` });
    expect(unmirrored(withNew("apps/api/src/main.ts", "...zzNyToolDefinitions(new ZzTransport()),"), universeSource)).toEqual(["apps/api/src/main.ts: zzNyToolDefinitions"]);
    expect(unmirrored(withNew("apps/api/src/worker-main.ts", "const t = zzNyToolDefinitions(x);"), universeSource)).toEqual(["apps/api/src/worker-main.ts: zzNyToolDefinitions"]);
    expect(unmirrored(withNew("apps/api/src/personal-wiring.ts", "tools.push(...zzNyToolDefinitions(t));"), universeSource)).toEqual(["apps/api/src/personal-wiring.ts: zzNyToolDefinitions"]);
    // en fabrikk som kalles i main.ts, men som ikke lenger står i universet
    expect(unmirrored(sources, universeSource.replace("governanceToolDefinitions(", "governanceRenamed("))).toContain("apps/api/src/main.ts: governanceToolDefinitions");
    // ikke fabrikker: metodekall, deklarasjon, kommentar og streng med URL før kallet
    const harmless = [
      "personal.zzNyToolDefinitions(x);", "export function zzNyToolDefinitions(x: number) { return x; }", "// ...zzNyToolDefinitions(x) står kun i en kommentar", "/* zzNyToolDefinitions(x) */"
    ].join("\n");
    expect(unmirrored({ "apps/api/src/x.ts": harmless }, universeSource)).toEqual([]);
    expect(unmirrored({ "apps/api/src/x.ts": 'const u = "https://x.invalid/a"; const t = zzNyToolDefinitions(u);' }, universeSource)).toEqual(["apps/api/src/x.ts: zzNyToolDefinitions"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// W06/W11: oppstartsloggen er operatørens eneste bekreftelse på hvilken modus som faktisk kjører
// ---------------------------------------------------------------------------------------------------------------------

describe("W06/W11: oppstartsloggen for klasse C-modus er pinnet i begge prosessene", () => {
  const LOG_LINE = "if (classCWiring.log) (classCWiring.invalid ? console.error : console.log)(JSON.stringify(classCWiring.log));";
  for (const file of ["apps/api/src/main.ts", "apps/api/src/worker-main.ts"]) {
    it(`${file}: nøyaktig én loggslinje (error ved ugyldig verdi, ellers log), og den står etter fabrikkallet`, () => {
      const lines = read(file).split("\n");
      expect(lines.filter((l) => l.trim() === LOG_LINE)).toHaveLength(1);
      const factory = lines.findIndex((l) => l.includes("createClassCWiring(process.env)"));
      const log = lines.findIndex((l) => l.trim() === LOG_LINE);
      expect(factory).toBeGreaterThanOrEqual(0);
      expect(log).toBeGreaterThan(factory);
      expect(read(file).match(/JSON\.stringify\(classCWiring\.log\)/g) ?? []).toHaveLength(1);
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// A-L2: modusflagget følger kodebasens konvensjon for flerverdige modus-flagg; en ukjent verdi meldes tydelig
// ---------------------------------------------------------------------------------------------------------------------

describe("A-L2: modusverdien tolkes som øvrige flerverdige modus-flagg, og en ukjent verdi gir en tydelig advarsel", () => {
  const FLAG = "JARVIS_CLASS_C_PIPELINE";

  it("konvensjonen er kjent og pinnet: JARVIS_MODEL_ADVISOR (off/observe/active) leses med trim + små bokstaver, så det gjør også dette flagget - en BEVISST avgjørelse, ikke en glipp", () => {
    expect(read("modules/model-gateway/src/model-gateway.ts")).toContain('process.env["JARVIS_MODEL_ADVISOR"]?.trim().toLowerCase()');
    for (const raw of ["ENFORCE", " enforce ", "Enforce\n", "\tenforce"]) expect(parseClassCMode(raw), JSON.stringify(raw)).toEqual({ mode: "enforce", invalid: false });
    for (const raw of [" observe ", "OBSERVE", "Observe"]) expect(parseClassCMode(raw), JSON.stringify(raw)).toEqual({ mode: "observe", invalid: false });
    for (const raw of [undefined, "", "   ", "Off", " OFF "]) expect(parseClassCMode(raw), JSON.stringify(raw)).toEqual({ mode: "off", invalid: false });
  });

  it("en ukjent verdi gir off, ingen option, og en advarsel som sier hva som ble lest, hva som er gyldig og hva som gjelder nå", () => {
    for (const raw of ["enfroce", "on", "true", "1", "observer", "enforce,observe", "enforce observe"]) {
      const w = createClassCWiring({ [FLAG]: raw });
      expect(w.options, raw).toEqual({});
      expect(w.invalid, raw).toBe(true);
      expect(w.log, raw).toMatchObject({ msg: "class_c_pipeline_mode_invalid", flag: FLAG, received: raw, expected: ["off", "observe", "enforce"], effective_mode: "off" });
      expect(String((w.log as Record<string, unknown>)["hint"])).toContain("Gyldige verdier er off, observe og enforce");
    }
  });

  it("verdien i advarselen er aldri en lekkasjevei: kontrolltegn blir `?`, den kuttes til 24 tegn, og et hemmelighetslignende token (bygget ved kjøring) blir sladdet", () => {
    const control = createClassCWiring({ [FLAG]: `ob\nserve${String.fromCharCode(7)}x` }).log as Record<string, unknown>;
    expect(control["received"]).toBe("ob?serve?x");
    const long = createClassCWiring({ [FLAG]: "x".repeat(200) }).log as Record<string, unknown>;
    expect(String(long["received"]).length).toBeLessThanOrEqual(24);
    const token = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
    const secret = createClassCWiring({ [FLAG]: token }).log as Record<string, unknown>;
    expect(JSON.stringify(secret)).not.toContain(token.slice(4));
    expect(JSON.stringify(secret)).not.toContain("A1b2C3d4");
  });

  it("gyldige verdier gir INGEN advarsel (kun observe/enforce gir en vanlig modus-logg uten received/expected)", () => {
    expect(createClassCWiring({ [FLAG]: " Enforce " })).toMatchObject({ invalid: false, log: { msg: "class_c_pipeline", mode: "enforce" } });
    expect(createClassCWiring({ [FLAG]: "OFF" })).toEqual({ options: {}, log: null, invalid: false });
    const log = createClassCWiring({ [FLAG]: "observe" }).log as Record<string, unknown>;
    expect(log["received"]).toBeUndefined();
    expect(log["expected"]).toBeUndefined();
  });
});
