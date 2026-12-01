import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as empire from "../src/index.ts";
import {
  EMPIRE_FLAG_PATTERN,
  EMPIRE_TABLE_PATTERN,
  ROOT,
  SCANNED_FILE,
  SKIPPED_DIRECTORIES,
  findDynamicPackageSpecifiers,
  findEmpireReferences,
  findFieldNames,
  findIdentifiers,
  importSpecifiers,
  isKeyManagementName,
  nameTokens,
  readRepoFiles,
  stripComments,
  type SourceFile
} from "./support/repo-scan.ts";

/** Kode uten kommentarer og uten innholdet i «...»/'...'-strenger: det kildevaktene mønstermatcher mot (en tekst som NEVNER `Date.now()` er ikke et kall). */
const codeOnly = (text: string): string => stripComments(text, { blankQuotedStrings: true });

/**
 * K7 (WP-MCE0, E17/E18, N01/N02/N06/N07): TRIPWIRES. Disse testene feiler hvis Empire-laget blir noe det aldri skal være. Hver vakt har en POSITIV KONTROLL (syntetiske filer som
 * SKAL felles), så en vakt som ikke lenger ser noe (ny katalogstruktur, ødelagt regex) ikke kan bli stille grønn.
 */

const SCANNED_DIRECTORIES = ["apps", "packages", "modules", "ops", "infra"] as const;
const SCANNED_ROOT_FILES = ["vitest.config.ts", "package.json", "tsconfig.base.json", "eslint.config.mjs"] as const;

/**
 * Filer UTENFOR `modules/empire` som får nevne pakken, med begrunnelse. Tom for annet enn testoppsettet: pakken er DORMANT (ingen importør i `apps/*`). MCE2/MCE3 legger til sine
 * importører HER, bevisst, i samme endring som kobler dem (og en forbudt importør kan aldri føres inn, se neste test).
 */
const ALLOWED_REFERENCES: Readonly<Record<string, string>> = {
  "vitest.config.ts": "alias @jarvis/empire for testkjøring (stioppslag, ingen import i produksjonskode)"
};

/**
 * Testfiler utenfor `modules/empire` som NEVNER en empire-sti som ren DATA, uten å importere pakken (fiks-runde 1, B-L6): D-396-vakten teller referanseimplementasjoner som
 * `fil#klasse`-nøkler, og nøklene for `ProcessLocal*` og `EpochBook` er stier inn i pakken. Hver oppføring må være en testfil, og `importSpecifiers` beviser under at den ikke importerer pakken.
 */
const DATA_ONLY_MENTIONS: Readonly<Record<string, string>> = {
  "modules/core/test/d396-fake-export-guard.test.ts": "D-396-baseline: fil#klasse-nøkler for ProcessLocalAggregateCache, ProcessLocalReplayGuard og EpochBook (ingen import)"
};

/** Pakker som ALDRI skal kunne bruke empire-laget: minne, kunnskap, ekspertise og kontekst (retrieval-flatene), og portvokterne (policy, tool-gateway, core, contracts). */
const FORBIDDEN_IMPORTER_PREFIXES = [
  "modules/memory/",
  "modules/knowledge/",
  "modules/expertise/",
  "modules/context/",
  "modules/tool-gateway/",
  "modules/policy/",
  "modules/core/",
  "packages/contracts/"
] as const;

const repoFiles: SourceFile[] = readRepoFiles(SCANNED_DIRECTORIES, SCANNED_ROOT_FILES);
const empireSources: SourceFile[] = readRepoFiles(["modules/empire/src"]);

describe("K7(a)/(d): importgrafen - ingen modul utenfor empire bruker pakken (cachen er aldri retrieval-/minne-/ekspertkilde)", () => {
  it("vakten ser repoet (ikke en tom skanning): mange filer, og alle forbudte importør-kataloger som finnes er med", () => {
    expect(repoFiles.length).toBeGreaterThan(500);
    for (const prefix of ["modules/memory/", "modules/knowledge/", "modules/context/", "modules/tool-gateway/", "modules/policy/", "modules/core/", "packages/contracts/"]) {
      expect(repoFiles.some((file) => file.path.startsWith(prefix)), prefix).toBe(true);
    }
    expect(repoFiles.some((file) => file.path === "vitest.config.ts")).toBe(true);
  });

  it("B-L5 positiv kontroll: skanningen dekker KJENTE filer i HVER skannet katalog og filtype (apps, packages, modules/*/src, ops, infra; .ts, .mjs, .mts, .yml, .sql, package.json)", () => {
    const paths = new Set(repoFiles.map((file) => file.path));
    for (const known of [
      "apps/api/src/main.ts",
      "packages/contracts/src/index.ts",
      "modules/policy/src/policy-gateway.ts",
      "modules/memory/src/index.ts",
      "ops/claude-worker/supervisor.mjs",
      "infra/local/service-env.mjs",
      "infra/local/docker-compose.yml",
      "infra/local/bootstrap-databases.sql",
      "modules/tasks/src/job-container-spec.d.mts",
      "package.json",
      "modules/core/package.json"
    ]) {
      expect(paths.has(known), `skanningen ser ikke ${known}`).toBe(true);
    }
    for (const [directory, extension] of [
      ["apps/", ".ts"],
      ["packages/", ".ts"],
      ["ops/", ".mjs"],
      ["infra/", ".yml"],
      ["infra/", ".sql"],
      ["modules/core/src/db/migrations/", ".sql"]
    ] as const) {
      expect(repoFiles.some((file) => file.path.startsWith(directory) && file.path.endsWith(extension)), `${directory}*${extension}`).toBe(true);
    }
    expect(repoFiles.filter((file) => /^modules\/[^/]+\/src\//.test(file.path)).length).toBeGreaterThan(100);
  });

  it("B-L5: filutvalget er forklart av én regel (SCANNED_FILE) som tar alle JS/TS-varianter, konfig og SQL, og aldri skipper src (positive og negative navn)", () => {
    for (const name of ["a.ts", "a.tsx", "a.mts", "a.cts", "a.js", "a.jsx", "a.mjs", "a.cjs", "a.d.mts", "x/compose.yml", "x/compose.yaml", "db/schema.sql", "package.json", "modules/x/package.json", "tsconfig.json", "tsconfig.base.json", "a/tsconfig.build.json"]) {
      expect(SCANNED_FILE.test(name), name).toBe(true);
    }
    for (const name of ["a.md", "a.png", "a.json", "notes.txt", "a.tsx.bak", "Dockerfile"]) expect(SCANNED_FILE.test(name), name).toBe(false);
    expect([...SKIPPED_DIRECTORIES].sort()).toEqual(["coverage", "dist", ".git", "node_modules", "var"].sort());
    expect(SKIPPED_DIRECTORIES.has("src")).toBe(false);
    expect([...SCANNED_DIRECTORIES]).toEqual(["apps", "packages", "modules", "ops", "infra"]);
    expect([...SCANNED_ROOT_FILES]).toEqual(["vitest.config.ts", "package.json", "tsconfig.base.json", "eslint.config.mjs"]);
  });

  it("ingen fil utenfor modules/empire refererer til pakken, unntatt de navngitte listene (testoppsettet, og rene data-nevnelser i en vakt-test)", () => {
    const offenders = findEmpireReferences(repoFiles).filter((path) => !(path in ALLOWED_REFERENCES) && !(path in DATA_ONLY_MENTIONS));
    expect(offenders).toEqual([]);
    expect(findEmpireReferences(repoFiles).sort()).toEqual([...Object.keys(ALLOWED_REFERENCES), ...Object.keys(DATA_ONLY_MENTIONS)].sort());
  });

  it("minne, kunnskap, ekspertise, kontekst, tool-gateway, policy, core og contracts importerer aldri @jarvis/empire (hver for seg; kun de navngitte data-nevnelsene er unntatt)", () => {
    for (const prefix of FORBIDDEN_IMPORTER_PREFIXES) {
      const refs = findEmpireReferences(repoFiles).filter((path) => path.startsWith(prefix) && !(path in DATA_ONLY_MENTIONS));
      expect(refs, prefix).toEqual([]);
    }
  });

  it("den tillatte listen kan aldri inneholde en forbudt importør", () => {
    for (const allowed of Object.keys(ALLOWED_REFERENCES)) {
      for (const prefix of FORBIDDEN_IMPORTER_PREFIXES) expect(allowed.startsWith(prefix), `${allowed} mot ${prefix}`).toBe(false);
    }
  });

  it("data-nevnelsene er testfiler uten noen import av pakken (ingen @jarvis/empire, ingen sti inn i den, ingen dynamisk bygd navn), og er nøyaktig de som nevner en empire-sti", () => {
    for (const path of Object.keys(DATA_ONLY_MENTIONS)) {
      expect(path, path).toMatch(/\/test\/[^/]+\.test\.ts$/);
      const file = repoFiles.find((candidate) => candidate.path === path);
      expect(file, `${path} finnes og er skannet`).toBeDefined();
      const specs = importSpecifiers(stripComments((file as SourceFile).text));
      expect(specs.filter((spec) => /empire/i.test(spec)), path).toEqual([]);
      expect(findDynamicPackageSpecifiers([file as SourceFile]), path).toEqual([]);
      expect(findEmpireReferences([file as SourceFile]), `${path} nevner faktisk en empire-sti (ellers skal den ut av listen)`).toEqual([path]);
    }
  });

  it("ingen workspace-pakke har @jarvis/empire som avhengighet (heller ikke dev/peer/optional)", () => {
    const manifests = repoFiles.filter((file) => /(^|\/)package\.json$/.test(file.path) && file.path !== "modules/empire/package.json");
    expect(manifests.length).toBeGreaterThan(20);
    for (const manifest of manifests) {
      const parsed = JSON.parse(manifest.text) as Record<string, Record<string, string> | undefined>;
      for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
        expect(Object.keys(parsed[field] ?? {}), `${manifest.path} ${field}`).not.toContain("@jarvis/empire");
      }
    }
  });

  it("B-L5: ingen fil utenfor modules/empire BYGGER et @jarvis/-pakkenavn dynamisk (streng-konkatenering, malstreng med uttrykk) - den enkleste omgåelsen av tekstskanningen", () => {
    expect(findDynamicPackageSpecifiers(repoFiles)).toEqual([]);
  });

  describe("positive kontroller (vakten SER det den skal felle)", () => {
    const file = (path: string, text: string): SourceFile => ({ path, text });
    const flagged = (files: SourceFile[]): string[] => findEmpireReferences(files);

    it.each([
      ["streng-konkatenering (IA05)", 'const name = "@jarvis/" + "empire";\nexport const p = () => import(name);'],
      ["malstreng med uttrykk (IA18)", 'export const p = () => import(`@jarvis/${"emp" + "ire"}`);'],
      ["delt midt i navnet", 'const n = "@jarvis/emp" + "ire";'],
      ["delt etter første bokstav", "const n = '@jarvis/e' + 'mpire';"],
      ["delt ved scopet", 'const n = "@jarvis" + "/empire";'],
      ["delt ved @", 'const n = "@" + "jarvis/empire";'],
      ["malstreng med prefiks av navnet", "const n = `@jarvis/emp${rest}`;"],
      ["malstreng med uttrykk rett etter scopet", "const n = `@jarvis/${name}`;"]
    ])("dynamisk pakkenavn felles: %s", (_label, text) => {
      expect(findDynamicPackageSpecifiers([file("modules/memory/src/x.ts", text)])).toEqual(["modules/memory/src/x.ts"]);
    });

    it("vanlige pakkenavn og lovlige delnavn felles ikke av den dynamiske vakten, og filer i modules/empire er unntatt", () => {
      expect(findDynamicPackageSpecifiers([file("modules/memory/src/x.ts", 'import { a } from "@jarvis/contracts"; const s = "@jarvis/memory" + "";')])).toEqual([]);
      expect(findDynamicPackageSpecifiers([file("modules/memory/src/x.ts", "const p = `@jarvis/connector-sdk/${sub}`; const q = \"@\" + name;")])).toEqual([]);
      expect(findDynamicPackageSpecifiers([file("modules/empire/src/x.ts", 'const n = "@jarvis/" + "x";')])).toEqual([]);
    });

    it.each([
      [".jsx (IA06)", "modules/memory/src/x.jsx"],
      [".mts", "modules/memory/src/x.mts"],
      [".cjs", "modules/memory/src/x.cjs"],
      [".mjs", "ops/tools/x.mjs"],
      [".yml", "infra/local/x.yml"]
    ])("filtypen %s er med i skanningen (en importør i den filtypen felles)", (_label, path) => {
      expect(SCANNED_FILE.test(path)).toBe(true);
      expect(flagged([file(path, 'import "@jarvis/empire";')])).toEqual([path]);
    });

    it("importSpecifiers (importvaktens øyne) finner alle importformer (B-L5 / GM10)", () => {
      const code = [
        'import { a } from "zod";',
        'import type { B } from "@jarvis/contracts";',
        'export * from "./local.ts";',
        'export { c } from "node:crypto";',
        'import "side-effect-pkg";',
        'const d = await import("dynamic-pkg");',
        'const e = require("required-pkg");'
      ].join("\n");
      expect(importSpecifiers(code)).toEqual(["./local.ts", "@jarvis/contracts", "dynamic-pkg", "node:crypto", "required-pkg", "side-effect-pkg", "zod"]);
      expect(importSpecifiers("")).toEqual([]);
      expect(importSpecifiers("const notAnImport = 1;")).toEqual([]);
    });

    it.each([
      ["statisk import", 'import { verifyEmpireGrant } from "@jarvis/empire";'],
      ["eksport fra", 'export * from "@jarvis/empire";'],
      ["dypimport", "import x from '@jarvis/empire/src/index.ts';"],
      ["dynamisk import", 'const m = await import("@jarvis/empire");'],
      ["require", 'const m = require("@jarvis/empire");'],
      ["relativ sti inn i pakken", 'import { x } from "../../empire/src/index.ts";'],
      ["relativ sti via modules", 'import { x } from "../../../modules/empire/src/index.ts";'],
      ["rotrelativ sti", 'const p = "modules/empire/src/index.ts";'],
      ["avhengighet i package.json", '{ "dependencies": { "@jarvis/empire": "workspace:*" } }']
    ])("felles: %s", (_label, text) => {
      expect(flagged([file("modules/memory/src/retriever.ts", text)])).toEqual(["modules/memory/src/retriever.ts"]);
    });

    it("felles også i apps, packages, ops og infra", () => {
      for (const path of ["apps/api/src/server.ts", "packages/contracts/src/x.ts", "ops/tools/run.mjs", "infra/local/service-env.mjs"]) {
        expect(flagged([file(path, 'import "@jarvis/empire";')]), path).toEqual([path]);
      }
    });

    it("felles ikke: filer INNE i modules/empire, og filer som ikke nevner pakken", () => {
      expect(flagged([file("modules/empire/src/x.ts", 'import "@jarvis/empire";')])).toEqual([]);
      expect(flagged([file("modules/memory/src/x.ts", 'import { z } from "zod"; const empireMetaphor = "empire of dirt";')])).toEqual([]);
      expect(flagged([file("modules/memory/src/x.ts", 'import { a } from "@jarvis/empirical";')])).toEqual([]);
    });
  });
});

describe("K7(c): strukturell vakt - ren pakke uten DB/fil/nettverk, uten nøkkelhåndtering og uten varig tilstand", () => {
  it("vakten ser pakkens kilde", () => {
    const names = empireSources.map((file) => file.path.replace("modules/empire/src/", "")).sort();
    for (const expected of ["aggregate-cache.ts", "epoch-book.ts", "epochs.ts", "grant.ts", "index.ts", "metrics.ts", "replay-guard.ts", "tier-change.ts", "tiers.ts", "verify-grant.ts"]) {
      expect(names).toContain(expected);
    }
  });

  /** Det EKSAKTE settet pakken har lov til å importere utenfra (alt på listen brukes, og ingenting utover). En utvidelse er en bevisst endring her, aldri en stille. */
  const ALLOWED_EXTERNAL_IMPORTS = ["@jarvis/contracts", "node:crypto", "zod"] as const;

  it("importerer kun zod, @jarvis/contracts, node:crypto og egne filer (ingen DB-, fil-, nettverks- eller prosessmoduler), og allowlisten er EKSAKT: alt på den brukes, og ingenting utover (B-L5)", () => {
    const used = new Set<string>();
    for (const source of empireSources) {
      for (const spec of importSpecifiers(stripComments(source.text))) {
        if (spec.startsWith("./")) continue;
        used.add(spec);
        expect((ALLOWED_EXTERNAL_IMPORTS as readonly string[]).includes(spec), `${source.path} importerer ${spec}`).toBe(true);
      }
    }
    expect([...used].sort()).toEqual([...ALLOWED_EXTERNAL_IMPORTS]);
  });

  it("det eneste som hentes fra node:crypto er createHash (ingen nøkkelhåndtering, signering eller tilfeldighet)", () => {
    for (const source of empireSources) {
      for (const m of stripComments(source.text).matchAll(/import\s*\{([^}]*)\}\s*from\s*"node:crypto"/g)) {
        const names = (m[1] as string).split(",").map((name) => name.trim()).filter(Boolean);
        expect(names, source.path).toEqual(["createHash"]);
      }
    }
  });

  const FORBIDDEN_CODE: ReadonlyArray<readonly [string, RegExp]> = [
    // Fiks-runde 1 (B-L4): mønstrene feller REFERANSER, ikke bare kall (`const f = Date.now; f()` omgikk kall-mønsteret), og alias/indeksert tilgang til de samme globalene.
    ["systemklokke", /\bDate\s*\.\s*now\b/],
    ["systemklokke (new Date uten argument)", /\bnew\s+Date\s*\(\s*\)|\bDate\s*\(\s*\)/],
    ["systemklokke via alias, indeksert tilgang eller globalThis", /\bDate\s*\[|[=,(:]\s*Date\s*[;,)}]|\bglobalThis\b/],
    ["performance-klokke", /\bperformance\b/],
    ["tilfeldighet", /\b(Math\.random|randomUUID|randomBytes|randomInt|getRandomValues)\b/],
    ["miljø og prosess", /\bprocess\s*\.\s*(env|argv|cwd|exit|stdout|stderr)\b/],
    ["nettverk", /\b(fetch|XMLHttpRequest|WebSocket|EventSource)\b/],
    ["timere", /\b(setTimeout|setInterval|setImmediate|queueMicrotask)\b/],
    ["dynamisk kode", /\b(eval|Function)\s*\(/],
    ["dynamisk import/require", /\b(require|import)\s*\(/],
    ["nøkkelhåndtering og kryptoprimitiver", /\b(createSign|createVerify|generateKeyPair(?:Sync)?|createPrivateKey|createPublicKey|createSecretKey|createHmac|createCipheriv|createDecipheriv|scrypt|pbkdf2)\b|\b(sign|verify)\s*\(/],
    ["statisk klassetilstand (static-felt eller -blokk: delt tilstand utenfor enhver instans)", /\bstatic\s+(?:readonly\s+)?[\w$#]+\s*[:=;]|\bstatic\s*\{/],
    ["fil og lagring", /\b(readFile|writeFile|appendFile|createReadStream|createWriteStream|localStorage|sessionStorage|indexedDB)\b/],
    ["modulnivå muterbar tilstand (let/var)", /^(?:export\s+)?(?:let|var)\s/m],
    ["modulnivå samling som kan samle data (Map/Set/tom liste/tomt objekt)", /^(?:export\s+)?const\s+\w+(?:\s*:[^=]+)?\s*=\s*(?:new\s+(?:Map|Set)\b|\[\s*\]|\{\s*\})/m],
    // Fiks-runde 1 (A-M2/B-L1): `as const` er kun typenivå. En eksportert liste/et eksportert objekt som ikke går gjennom Object.freeze/deepFreeze er delt, muterbar sikkerhetstilstand.
    ["eksportert array/objekt uten Object.freeze (delt, muterbar tilstand)", /^export\s+const\s+\w+(?:\s*:[^=]+)?\s*=\s*[[{]/m]
  ];

  it.each(FORBIDDEN_CODE.map((f) => [f[0], f[1]] as const))("pakkekoden bruker ikke: %s", (_label, pattern) => {
    for (const source of empireSources) {
      expect(pattern.test(codeOnly(source.text)), `${source.path} (${pattern})`).toBe(false);
    }
  });

  it("positive kontroller: mønstrene felle kode som BRUKER det forbudte, men ikke en kommentar som nevner det", () => {
    const bad: ReadonlyArray<readonly [string, string]> = [
      ["systemklokke", "const t = Date.now();"],
      ["systemklokke", "const f = Date.now; void f();"],
      ["systemklokke via alias, indeksert tilgang eller globalThis", "const { now } = Date; now();"],
      ["systemklokke (new Date uten argument)", "const t = new Date();"],
      ["systemklokke (new Date uten argument)", "const t = Date();"],
      ["systemklokke via alias, indeksert tilgang eller globalThis", "const D = Date; D.now();"],
      ["systemklokke via alias, indeksert tilgang eller globalThis", 'const t = Date["now"]();'],
      ["systemklokke via alias, indeksert tilgang eller globalThis", "const t = (globalThis as { Date: DateConstructor }).Date.now();"],
      ["systemklokke via alias, indeksert tilgang eller globalThis", "run(Date);"],
      ["performance-klokke", "const t = performance.now();"],
      ["performance-klokke", "const p = performance; p.now();"],
      ["tilfeldighet", "const r = Math.random();"],
      ["tilfeldighet", "const r = Math.random;"],
      ["tilfeldighet", "const id = randomUUID();"],
      ["tilfeldighet", "const salt = randomBytes(16);"],
      ["nettverk", "const x = new XMLHttpRequest();"],
      ["timere", "setInterval(() => 1, 5);"],
      ["miljø og prosess", "const k = process.env.KEY;"],
      ["nettverk", "await fetch(url);"],
      ["nettverk", "const f = fetch; await f(url);"],
      ["nettverk", "const S = WebSocket; new S(u);"],
      ["timere", "setTimeout(() => 1, 5);"],
      ["timere", "const t = setTimeout; t(fn, 1);"],
      ["dynamisk kode", "eval(code);"],
      ["dynamisk import/require", 'const m = await import("x");'],
      ["nøkkelhåndtering og kryptoprimitiver", "const s = sign(null, bytes, key);"],
      ["nøkkelhåndtering og kryptoprimitiver", "const k = generateKeyPairSync('ed25519');"],
      ["nøkkelhåndtering og kryptoprimitiver", "const h = createHmac;"],
      ["nøkkelhåndtering og kryptoprimitiver", "const v = verify(null, bytes, key, sig);"],
      ["statisk klassetilstand (static-felt eller -blokk: delt tilstand utenfor enhver instans)", "export class Zz { static seen = new Map<string, string>(); }"],
      ["statisk klassetilstand (static-felt eller -blokk: delt tilstand utenfor enhver instans)", "class A { static readonly limit: number = 3; }"],
      ["statisk klassetilstand (static-felt eller -blokk: delt tilstand utenfor enhver instans)", "class B { static pool; }"],
      ["statisk klassetilstand (static-felt eller -blokk: delt tilstand utenfor enhver instans)", "class C { static { init(); } }"],
      ["fil og lagring", "await readFile(path);"],
      ["modulnivå muterbar tilstand (let/var)", "let counter = 0;"],
      ["modulnivå samling som kan samle data (Map/Set/tom liste/tomt objekt)", "const seen = new Map<string, string>();"],
      ["modulnivå samling som kan samle data (Map/Set/tom liste/tomt objekt)", "export const log = [];"],
      ["eksportert array/objekt uten Object.freeze (delt, muterbar tilstand)", 'export const NAMES = ["a", "b"] as const;'],
      ["eksportert array/objekt uten Object.freeze (delt, muterbar tilstand)", 'export const NAMES: readonly string[] = ["a", "b"];'],
      ["eksportert array/objekt uten Object.freeze (delt, muterbar tilstand)", 'export const MORE = [...NAMES, "c"] as const;'],
      ["eksportert array/objekt uten Object.freeze (delt, muterbar tilstand)", "export const TABLE = { a: 1 };"],
      ["eksportert array/objekt uten Object.freeze (delt, muterbar tilstand)", 'export const TABLE: Readonly<Record<string, number>> = {\n  a: 1\n};'],
      ["eksportert array/objekt uten Object.freeze (delt, muterbar tilstand)", 'export const SPLIT =\n  ["a", "b"] as const;']
    ];
    for (const [label, code] of bad) {
      const pattern = FORBIDDEN_CODE.find(([name]) => name === label)?.[1] as RegExp;
      expect(pattern.test(codeOnly(code)), `${label}: ${code}`).toBe(true);
    }
    const harmless = [
      "// Date.now() og Math.random() brukes aldri her\nconst x = 1;",
      "/* process.env.KEY */ const y = 2;",
      'const s = "Date.now()";',
      "const verified = verifyEmpireGrant(grant, ctx);",
      "const bytes = empireGrantSigningBytes(payload);",
      "const proofs = new WeakSet<object>();",
      "function f() { const local = new Map<string, number>(); return local; }",
      "const d = new Date(ms).toISOString();",
      "const p = Date.parse(value);",
      "const u = Date.UTC(2026, 0, 1);",
      "const fetched = await store.get(key); const verifier = ctx.verifier;",
      "const signatureResult = await callPort(() => verifier.verifyGrantSignature(input));",
      "class Maker { static make(): Maker { return new Maker(); } private readonly entries = new Map<string, number>(); }",
      'const timerLabel = "setTimeout is never used"; const performed = 1;',
      'export const FROZEN = Object.freeze(["a", "b"] as const);',
      'export const MORE_FROZEN = Object.freeze([...FROZEN, "c"] as const);',
      "export const TABLE_FROZEN: Readonly<Record<string, number>> = deepFreeze({ a: 1 });",
      "export const SCHEMA = z.object({ a: z.string() }).strict();",
      'const internalList = ["a", "b"] as const;'
    ];
    for (const code of harmless) {
      for (const [label, pattern] of FORBIDDEN_CODE) {
        expect(pattern.test(codeOnly(code)), `${label}: ${code}`).toBe(false);
      }
    }
  });

  it("stripComments beholder strenger og fjerner kun kommentarer; blankQuotedStrings tømmer «...»-/'...'-strenger men beholder malstrenger", () => {
    expect(stripComments('const a = "// ikke en kommentar"; // kommentar\nconst b = 1;')).toBe('const a = "// ikke en kommentar"; \nconst b = 1;');
    expect(stripComments("a /* blokk\nover linjer */ b")).toBe("a  b");
    expect(stripComments("const c = 'it\\'s /* fine */';")).toBe("const c = 'it\\'s /* fine */';");
    expect(stripComments("const d = `x // y`;")).toBe("const d = `x // y`;");
    expect(codeOnly('const e = "Date.now()"; const f = \'process.env\'; // x')).toBe('const e = ""; const f = \'\'; ');
    expect(codeOnly("const g = `${Date.now()}`;")).toBe("const g = `${Date.now()}`;");
    expect(codeOnly('const h = "a\\"b"; call();')).toBe('const h = ""; call();');
  });

  it("package.json: kun zod og @jarvis/contracts som kjøretidsavhengigheter, ingen DB-driver, og kun typecheck-skript", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "modules/empire/package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    expect(Object.keys(manifest.dependencies).sort()).toEqual(["@jarvis/contracts", "zod"]);
    expect(Object.keys(manifest.devDependencies).sort()).toEqual(["@jarvis/policy", "@jarvis/tool-gateway"]);
    expect(Object.keys(manifest.scripts)).toEqual(["typecheck"]);
  });

  describe("kontraktene har ingen credential-/secret-/token-felt", () => {
    const FORBIDDEN_FIELD = /(pass(word|wd)|secret|credential|token|api[_-]?key|private[_-]?key|access[_-]?key|secret[_-]?key|bearer|cookie|authorization|auth[_-]?header)/i;

    /** Løvtyper uten barn (ingenting å vandre inn i). Alt annet som ikke har en egen gren under KASTER (B-L4): en kombinator vandringen ikke forstår skal feile høyt, aldri hoppes stille over. */
    const LEAF_TYPES = new Set([
      "ZodString", "ZodNumber", "ZodBigInt", "ZodBoolean", "ZodDate", "ZodLiteral", "ZodEnum", "ZodNativeEnum", "ZodNull", "ZodUndefined", "ZodNaN", "ZodVoid", "ZodUnknown", "ZodAny", "ZodNever", "ZodSymbol"
    ]);

    function collectKeys(schema: unknown, seen: Set<unknown> = new Set(), out: Set<string> = new Set()): Set<string> {
      if (typeof schema !== "object" || schema === null || seen.has(schema)) return out;
      seen.add(schema);
      const def = (schema as { _def?: Record<string, unknown> })._def;
      if (def === undefined) return out;
      const walk = (next: unknown): void => {
        collectKeys(next, seen, out);
      };
      const typeName = String(def["typeName"]);
      switch (typeName) {
        case "ZodObject":
          for (const [key, value] of Object.entries((def["shape"] as () => Record<string, unknown>)())) {
            out.add(key);
            walk(value);
          }
          walk(def["catchall"]);
          break;
        case "ZodArray":
        case "ZodSet":
        case "ZodPromise":
        case "ZodBranded":
          walk(def["type"] ?? def["valueType"]);
          break;
        case "ZodOptional":
        case "ZodNullable":
        case "ZodDefault":
        case "ZodReadonly":
        case "ZodCatch":
          walk(def["innerType"]);
          break;
        case "ZodEffects":
          walk(def["schema"]);
          break;
        case "ZodUnion":
        case "ZodDiscriminatedUnion":
          for (const option of def["options"] as unknown[]) walk(option);
          break;
        case "ZodIntersection":
          walk(def["left"]);
          walk(def["right"]);
          break;
        case "ZodLazy":
          walk((def["getter"] as () => unknown)());
          break;
        case "ZodRecord":
        case "ZodMap":
          walk(def["keyType"]);
          walk(def["valueType"]);
          break;
        case "ZodTuple":
          for (const item of def["items"] as unknown[]) walk(item);
          walk(def["rest"]);
          break;
        case "ZodPipeline":
          walk(def["in"]);
          walk(def["out"]);
          break;
        default:
          if (!LEAF_TYPES.has(typeName)) throw new Error(`tripwire: ukjent zod-type ${typeName} (vandringen må utvides, ikke hoppe over den)`);
          break;
      }
      return out;
    }

    const schemas = Object.entries(empire).filter(([, value]) => typeof value === "object" && value !== null && "_def" in value && "safeParse" in value);

    it("vakten ser kontraktene: alle de sentrale skjemaene er funnet, og de bærer de forventede feltene", () => {
      const names = schemas.map(([name]) => name);
      for (const expected of ["EmpireGrantSchema", "EmpireGrantPayloadSchema", "EpochEventSchema", "EpochReadingSchema", "EpochBookStateSchema", "CachedAggregateSchema", "KpiValueSchema", "MetricDefinitionSchema", "EntityStateSchema", "TierInputsSchema"]) {
        expect(names).toContain(expected);
      }
      const grantKeys = collectKeys(empire.EmpireGrantSchema);
      for (const key of ["jti", "user_id", "session_id", "device_key_id", "empire_id", "entities", "tier", "membership_epoch", "policy_epoch", "tier_epoch", "empire_epoch", "auth_strength", "issued_at", "expires_at", "entity_set_hash", "signature"]) {
        expect(grantKeys.has(key), key).toBe(true);
      }
    });

    it("ingen felt i noe eksportert skjema har et credential-/secret-/token-navn", () => {
      const all = new Set<string>();
      for (const [, schema] of schemas) collectKeys(schema, new Set(), all);
      expect(all.size).toBeGreaterThan(40);
      expect([...all].filter((key) => FORBIDDEN_FIELD.test(key))).toEqual([]);
    });

    it("positiv kontroll: et skjema med slike felt (også nøstet i liste/union/valgfritt) felles", () => {
      const nested = z.object({ ok: z.string(), inner: z.array(z.union([z.object({ api_key: z.string() }), z.object({ fine: z.number() })])).optional() });
      expect([...collectKeys(nested)].filter((key) => FORBIDDEN_FIELD.test(key))).toEqual(["api_key"]);
      for (const bad of ["password", "client_secret", "access_token", "refresh_token", "private_key", "Authorization", "bearer", "session_cookie", "credentials"]) {
        expect(FORBIDDEN_FIELD.test(bad), bad).toBe(true);
      }
      for (const fine of ["device_key_id", "signature", "auth_strength", "entity_set_hash", "jti"]) expect(FORBIDDEN_FIELD.test(fine), fine).toBe(false);
    });

    it("B-L4 positive kontroller: vandringen går inn i intersection, lazy, record, map, tuple (med rest), pipeline, branded, catch, set og promise (TC14) - og kaster på en type den ikke kjenner", () => {
      const secret = (): z.ZodObject<{ client_secret: z.ZodString }> => z.object({ client_secret: z.string() });
      const schemas: ReadonlyArray<readonly [string, unknown]> = [
        ["intersection", z.intersection(z.object({ a: z.string() }), secret())],
        ["lazy", z.lazy(() => secret())],
        ["record", z.record(z.string(), secret())],
        ["map", z.map(z.string(), secret())],
        ["tuple", z.tuple([z.string(), secret()])],
        ["tuple rest", z.tuple([z.string()]).rest(secret())],
        ["pipeline", z.object({ a: z.string() }).pipe(secret())],
        ["branded", secret().brand<"x">()],
        ["catch", secret().catch({ client_secret: "" })],
        ["set", z.set(secret())],
        ["promise", z.promise(secret())],
        ["effects", secret().refine(() => true)],
        ["default", secret().default({ client_secret: "" })],
        ["readonly", secret().readonly()],
        ["nullable i union", z.union([z.null(), secret().nullable()])]
      ];
      for (const [label, schema] of schemas) {
        expect([...collectKeys(schema)].filter((key) => FORBIDDEN_FIELD.test(key)), label).toEqual(["client_secret"]);
      }
      expect(() => collectKeys({ _def: { typeName: "ZodMystery" } })).toThrow(/ukjent zod-type ZodMystery/);
      expect(() => collectKeys(z.function())).toThrow(/ukjent zod-type/);
    });

    it("B-L4 kildeskann: INGEN feltnavn (skjema - også ikke-eksporterte -, interface, type, objekt eller parameter) i NOEN src-fil har et credential-/secret-/token-navn", () => {
      const offenders = empireSources.flatMap((source) => findFieldNames(source.text, FORBIDDEN_FIELD).map((name) => `${source.path}: ${name}`));
      expect(offenders).toEqual([]);
      // Ikke vakuøst: skanneren finner et stort antall (ufarlige) feltnavn i kilden.
      const total = empireSources.reduce((sum, source) => sum + findFieldNames(source.text, /./).length, 0);
      expect(total).toBeGreaterThan(80);
    });

    it("B-L4 positive kontroller for kildeskanneren (TC12 ikke-eksportert skjema, TC13 interface, TC14 intersection, sitert nøkkel, parameter, type-literal, objektliteral)", () => {
      const bad = [
        "const PresenterSchema = z.object({ session_id: z.string(), access_token: z.string().optional() });",
        "export interface GrantPresenter { readonly session_id: string; readonly access_token?: string; }",
        "export const Z = z.intersection(z.object({ a: z.string() }), z.object({ api_key: z.string() }));",
        'const Q = z.object({ "client_secret": z.string() });',
        "function f(token: string): void { void token; }",
        "type T = { password?: string };",
        "const o = { Authorization: header };",
        "const l = z.lazy(() => z.object({ session_cookie: z.string() }));"
      ];
      for (const code of bad) expect(findFieldNames(code, FORBIDDEN_FIELD).length, code).toBeGreaterThan(0);
      const harmless = [
        "const s = z.object({ device_key_id: z.string(), signature: z.string() });",
        'switch (x) { case "revoked_credential_used": return 1; }',
        "const k = cond ? 1 : 2;",
        'export const AUTH = Object.freeze(["tool_or_db_authorization"] as const);',
        "// access_token: z.string()\nconst a = 1;",
        'const message = "token: secret";',
        "/* password: string */ const b = 2;",
        "const kind: SecurityEventKind = 'revoked_credential_used';"
      ];
      for (const code of harmless) expect(findFieldNames(code, FORBIDDEN_FIELD), code).toEqual([]);
    });

    it("B-L4 nøkkelhåndtering: INGEN identifikator i noen src-fil er en nøkkelpool/-butikk/-ring/-materiale (TC15: klassebasert nøkkelpool)", () => {
      const offenders = empireSources.flatMap((source) => findIdentifiers(source.text).filter(isKeyManagementName).map((name) => `${source.path}: ${name}`));
      expect(offenders).toEqual([]);
      expect(empireSources.reduce((sum, source) => sum + findIdentifiers(source.text).length, 0)).toBeGreaterThan(500);
      const tc15 = "export class KeyPool { private readonly entries = new Map<string, string>(); put(id: string, material: string): void { this.entries.set(id, material); } }";
      expect(findIdentifiers(tc15).filter(isKeyManagementName)).toEqual(["KeyPool", "material"]);
      for (const bad of ["KeyPool", "keyStore", "KeyRing", "PRIVATE_KEY", "signingKey", "apiKey", "material", "keyMaterial", "KeyVault", "keyRegistry", "masterKey", "KEY_CACHE", "secret_key", "keystore", "vault"]) {
        expect(isKeyManagementName(bad), bad).toBe(true);
      }
      for (const fine of ["deviceKeyId", "device_key_id", "device_key_revoked", "presenter_device_key_id", "signing_bytes", "GRANT_SIGNING_DOMAIN", "empireGrantSigningBytes", "keys", "aggregateCacheKey", "AggregateKeyParts", "KeyPartsSchema", "key", "entries", "verifyPossession"]) {
        expect(isKeyManagementName(fine), fine).toBe(false);
      }
    });
  });

  describe("eksportflaten har ingen identitetstjeneste, innlogging, sesjons-/token-utstedelse, credential- eller hemmelighetsfunksjoner", () => {
    const FORBIDDEN_TOKENS = new Set(["login", "logout", "signin", "signup", "signout", "authenticate", "oauth", "mint", "vault", "credential", "credentials", "secret", "secrets", "password", "token", "tokens"]);
    const FORBIDDEN_PAIRS = [["issue", "grant"], ["issue", "session"], ["issue", "token"], ["create", "session"], ["create", "token"], ["create", "grant"], ["sign", "grant"]] as const;
    const forbidden = (name: string): boolean => {
      const tokens = nameTokens(name);
      if (tokens[0] === "sign") return true;
      if (tokens.some((token) => FORBIDDEN_TOKENS.has(token))) return true;
      return tokens.some((token, index) => FORBIDDEN_PAIRS.some(([first, second]) => token === first && tokens[index + 1] === second));
    };

    it("ingen eksportert funksjon/konstant har et slikt navn", () => {
      const names = Object.keys(empire);
      expect(names.length).toBeGreaterThan(100);
      expect(names.filter(forbidden)).toEqual([]);
    });

    it("positive kontroller: navn som ville vært en identitets-/credential-flate felles, og de ekte navnene i pakken (SigningBytes, verify, revalidate) gjør det ikke", () => {
      for (const bad of ["signEmpireGrant", "loginUser", "issueGrant", "createSession", "mintToken", "getCredential", "vaultRead", "refreshToken", "CLIENT_SECRET", "readPassword", "oauthCallback"]) {
        expect(forbidden(bad), bad).toBe(true);
      }
      for (const fine of ["empireGrantSigningBytes", "empirePossessionSigningBytes", "verifyEmpireGrant", "revalidateNavigationProof", "EMPIRE_GRANT_MAX_TTL_MS", "NAVIGATION_PROOF_EXCLUSIONS", "isVerifiedNavigationProof", "EpochBook"]) {
        expect(forbidden(fine), fine).toBe(false);
      }
      expect(nameTokens("empireGrantSigningBytes")).toEqual(["empire", "grant", "signing", "bytes"]);
      expect(nameTokens("EMPIRE_GRANT_MAX_TTL_MS")).toEqual(["empire", "grant", "max", "ttl", "ms"]);
      expect(nameTokens("ProcessLocalReplayGuard")).toEqual(["process", "local", "replay", "guard"]);
    });
  });
});

describe("K7: DORMANT - ingen migrasjon, ingen flagg, ingen tabell for Empire i denne leveransen", () => {
  const outsideEmpire = (file: SourceFile): boolean => !file.path.startsWith("modules/empire/");
  const tableOffenders = (files: readonly SourceFile[]): string[] => files.filter((file) => file.path.endsWith(".sql") && outsideEmpire(file) && EMPIRE_TABLE_PATTERN.test(file.text)).map((file) => file.path);
  const flagOffenders = (files: readonly SourceFile[]): string[] => files.filter((file) => outsideEmpire(file) && EMPIRE_FLAG_PATTERN.test(file.text)).map((file) => file.path);

  it("ingen migrasjon nevner empire-tabeller eller tier-lagring", () => {
    const directory = join(ROOT, "modules/core/src/db/migrations");
    const files = readdirSync(directory).filter((name) => name.endsWith(".sql"));
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter((name) => EMPIRE_TABLE_PATTERN.test(readFileSync(join(directory, name), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("B-L5: ingen SQL-fil i NOEN skannet katalog (migrasjoner, ops, infra, moduler) nevner empire-tabeller eller tier-lagring", () => {
    const sql = repoFiles.filter((file) => file.path.endsWith(".sql"));
    expect(sql.filter((file) => file.path.startsWith("modules/core/src/db/migrations/")).length).toBeGreaterThan(100);
    expect(sql.filter((file) => !file.path.startsWith("modules/core/src/db/migrations/")).length).toBeGreaterThanOrEqual(3);
    expect(tableOffenders(repoFiles)).toEqual([]);
  });

  it("ingen miljøflagg JARVIS_EMPIRE* i konfigurasjon, compose (.yml/.yaml), skript eller kode utenfor pakken (flagg kommer med MCE1/MCE2)", () => {
    expect(repoFiles.filter((file) => /\.ya?ml$/.test(file.path)).length).toBeGreaterThanOrEqual(3);
    expect(flagOffenders(repoFiles)).toEqual([]);
    expect(EMPIRE_FLAG_PATTERN.test(readFileSync(join(ROOT, ".env.example"), "utf8"))).toBe(false);
  });

  describe("B-L5 positive kontroller (DORMANT-vaktene SER syntetiske forbudte filer)", () => {
    const file = (path: string, text: string): SourceFile => ({ path, text });

    it.each([
      ["migrasjon (empires)", "modules/core/src/db/migrations/9999_x.sql", "CREATE TABLE empires (id text);"],
      ["SQL utenfor migrasjoner (empire_sessions)", "infra/local/zz.sql", "CREATE TABLE empire_sessions (id text);"],
      ["SQL i ops (entity_security_tiers)", "ops/memory/zz.sql", "CREATE TABLE entity_security_tiers (id text);"],
      ["entity_security_tier (entall)", "modules/memory/src/zz.sql", "ALTER TABLE entity_security_tier ADD COLUMN x int;"],
      ["store bokstaver", "ops/x/zz.sql", "create table EMPIRE_GRANTS (id text);"]
    ])("tabellvakten felles: %s", (_label, path, text) => {
      expect(tableOffenders([file(path, text)])).toEqual([path]);
    });

    it("tabellvakten felles IKKE: andre SQL-filer, og filer inne i modules/empire", () => {
      expect(tableOffenders([file("infra/local/ok.sql", "CREATE TABLE organizations (id text); -- empirical note")])).toEqual([]);
      expect(tableOffenders([file("modules/empire/test/x.sql", "CREATE TABLE empires (id text);")])).toEqual([]);
      expect(tableOffenders([file("infra/local/not-sql.yml", "CREATE TABLE empires (id text);")])).toEqual([]);
    });

    it.each([
      ["compose .yml", "infra/local/zz.yml", 'environment:\n  JARVIS_EMPIRE_GRANTS: "false"\n'],
      ["compose .yaml", "infra/local/zz.yaml", "- JARVIS_EMPIRE_DASHBOARD=true"],
      ["skript .mjs", "infra/local/zz.mjs", 'export const f = "JARVIS_EMPIRE_GRANTS";'],
      ["kode i apps", "apps/api/src/zz.ts", 'const f = process.env["JARVIS_EMPIRE_GRANTS"];'],
      ["ops-skript", "ops/tools/zz.mjs", "JARVIS_EMPIRE_X=1"]
    ])("flaggvakten felles: %s", (_label, path, text) => {
      expect(flagOffenders([file(path, text)])).toEqual([path]);
    });

    it("flaggvakten felles IKKE: filer inne i modules/empire og filer uten flagget", () => {
      expect(flagOffenders([file("modules/empire/test/x.ts", "JARVIS_EMPIRE_GRANTS")])).toEqual([]);
      expect(flagOffenders([file("infra/local/ok.yml", "JARVIS_MEMORY_X: 1")])).toEqual([]);
    });
  });
});
