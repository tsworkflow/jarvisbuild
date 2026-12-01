import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  RAW_DIFF_GIT_ARGS, REQUIRED_PROTECTED_DIRECTORY_PROBES, REQUIRED_PROTECTED_PROBES, buildConstitution, classifyRawDiff, classifySelfModification, isInvalidPathKey, parseRawDiffZ, protectionKey,
  type ConstitutionManifest
} from "../src/index.ts";
import { checkedInManifest } from "./ev0-draft-fixture.ts";

/**
 * WP-EV0 fix2 (A-N1, A-N2, A-N3): tre kanter ved `diff-paths.ts` og `protectionKey` som delta-reviewen fant.
 *  - N1: `parseRawDiffZ` godtok avkortet utdata (siste sti uten avsluttende NUL): `...M\0modules/polic` ble E2 (en ubeskyttet katalogprefiks i stedet for den ekte stien).
 *  - N2: den dokumenterte git-kommandoen skjulte gitlink-endringer når `diff.ignoreSubmodules=all` (git-konfig) eller `ignore = all` (`.gitmodules`) var satt.
 *  - N3: `protectionKey` foldet ikke `ı` (U+0131) til `i`, men NTFS' store/små-tabell avbilder `ı` til `I`: `.gıthub/...` var et alias for en beskyttet katalog på en Windows-arbeidskopi, men ble E2.
 * Tegn utenfor ASCII bygges med `String.fromCodePoint` (aldri skrevet som rå tegn i kildekoden).
 */
const manifest = (): ConstitutionManifest => checkedInManifest() as unknown as ConstitutionManifest;
const constitution = buildConstitution(manifest());
const cp = (...codes: number[]): string => String.fromCodePoint(...codes);
const rec = (status: string, oldMode: string, newMode: string, ...paths: string[]): string => `:${oldMode} ${newMode} 1234567 7654321 ${status}\0${paths.join("\0")}\0`;
const asE3 = (p: string, label = p): void => {
  expect(classifySelfModification([p]), `legacy ${label}`).toBe("forbidden");
  expect(constitution.classify([p]), `E ${label}`).toBe("E3");
};

describe("N1: avkortet utdata fra `git diff --raw -z` er ikke tolkbart (fail-closed)", () => {
  it("N1a: siste sti uten avsluttende NUL gir null og E3 (tidligere: `modules/polic` ble tolket som en ekte, ubeskyttet sti = E2)", () => {
    const truncated = ":100644 100644 1234567 7654321 M\0modules/polic";
    expect(parseRawDiffZ(truncated)).toBeNull();
    expect(classifyRawDiff(constitution, truncated)).toBe("E3");
    expect(constitution.classify(["modules/polic"])).toBe("E2"); // forutsetningen: selve den avkortede stien er ubeskyttet - derfor må avkortingen avvises
    // også etter en komplett post, og for en omdøping der kun den andre stien mangler sin NUL
    expect(parseRawDiffZ(`${rec("M", "100644", "100644", "docs/a.md")}:100644 100644 1234567 7654321 M\0modules/policy/src/gateway.t`)).toBeNull();
    expect(parseRawDiffZ(":100644 100644 1234567 7654321 R087\0modules/policy/a.ts\0modules/policy-x/a.ts")).toBeNull();
  });

  it("N1b: egenskap: av ALLE prefikser av en gyldig utdata er kun de som slutter nøyaktig mellom to poster tolkbare (inkludert den tomme)", () => {
    const records = [rec("M", "100644", "100644", "docs/a.md"), rec("D", "100644", "000000", "modules/policy/src/gateway.ts"), `:100644 100644 1234567 7654321 R087\0old/a.ts\0new/a.ts\0`, rec("A", "000000", "120000", "x/link")];
    const full = records.join("");
    const boundaries = new Set<number>([0]);
    let at = 0;
    for (const r of records) { at += r.length; boundaries.add(at); }
    let parsed = 0;
    for (let n = 0; n <= full.length; n++) {
      const result = parseRawDiffZ(full.slice(0, n));
      expect(result !== null, `prefiks ${n}: ${JSON.stringify(full.slice(Math.max(0, n - 12), n))}`).toBe(boundaries.has(n));
      if (result !== null) parsed++;
    }
    expect(parsed).toBe(records.length + 1);
  });

  it("N1c: hele utdata uten NUL i det hele tatt (en sti uten terminator) og tomme poster er fortsatt null; tom streng er fortsatt en tom, gyldig diff", () => {
    expect(parseRawDiffZ("modules/policy/src/gateway.ts")).toBeNull();
    expect(parseRawDiffZ("\0")).toBeNull();
    expect(parseRawDiffZ("")!.paths).toEqual([]);
    expect(classifyRawDiff(constitution, "")).toBe("E3"); // tom diff er aldri «trygg»
  });
});

describe("N2: gitlink-endringer kan ikke skjules av git-konfig - den dokumenterte kommandoen har `--ignore-submodules=none`", () => {
  const dirs: string[] = [];
  afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync("git", ["-c", "user.name=ev0-test", "-c", "user.email=ev0-test@example.invalid", "-c", "commit.gpgsign=false", ...args], {
      cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} feilet: ${r.stderr}`);
    return r.stdout;
  };
  const sha = (c: string): string => c.repeat(40);
  /** To commits: basen har en gitlink `vendor/sub` (sha a...); hodet flytter den til sha b... og endrer en vanlig fil. `gitmodulesIgnore` legger `ignore = all` i en `.gitmodules` som allerede finnes i basen. */
  const repo = (config: { repoConfig?: boolean; gitmodulesIgnore?: boolean }): { dir: string; base: string; head: string } => {
    const dir = mkdtempSync(join(tmpdir(), "ev0-gitlink-"));
    dirs.push(dir);
    git(dir, "init", "-q");
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs/a.md"), "x\n");
    if (config.gitmodulesIgnore === true) writeFileSync(join(dir, ".gitmodules"), "[submodule \"vendor/sub\"]\n\tpath = vendor/sub\n\turl = ./sub\n\tignore = all\n");
    git(dir, "add", "-A");
    git(dir, "update-index", "--add", "--cacheinfo", `160000,${sha("a")},vendor/sub`);
    git(dir, "commit", "-q", "-m", "base");
    const base = git(dir, "rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "docs/a.md"), "y\n");
    git(dir, "add", "-A");
    git(dir, "update-index", "--add", "--cacheinfo", `160000,${sha("b")},vendor/sub`); // `git add -A` fjerner gitlinken (katalogen finnes ikke), så den legges inn på nytt med ny sha
    git(dir, "commit", "-q", "-m", "head");
    const head = git(dir, "rev-parse", "HEAD").trim();
    if (config.repoConfig === true) git(dir, "config", "diff.ignoreSubmodules", "all");
    return { dir, base, head };
  };

  it("N2a: kommandoen er data (`RAW_DIFF_GIT_ARGS`) med `--no-renames`, `--ignore-submodules=none`, `--raw` og `-z`, og er frosset", () => {
    expect([...RAW_DIFF_GIT_ARGS]).toEqual(expect.arrayContaining(["diff", "--no-renames", "--ignore-submodules=none", "--raw", "-z"]));
    expect(RAW_DIFF_GIT_ARGS[0]).toBe("diff");
    expect(Object.isFrozen(RAW_DIFF_GIT_ARGS)).toBe(true);
  });

  it("N2b: uten konfig viser begge kommandoene gitlinken (kontroll): `160000:vendor/sub` -> E3", () => {
    const { dir, base, head } = repo({});
    for (const args of [["diff", "--no-renames", "--raw", "-z"], [...RAW_DIFF_GIT_ARGS]]) {
      const raw = git(dir, ...args, base, head);
      expect(parseRawDiffZ(raw)!.special_modes, args.join(" ")).toEqual(["160000:vendor/sub", "160000:vendor/sub"]);
      expect(classifyRawDiff(constitution, raw)).toBe("E3");
    }
  });

  it("N2c: `diff.ignoreSubmodules=all` (git-konfig): den GAMLE kommandoen skjuler gitlinken (kun den vanlige filen vises = E2), `RAW_DIFF_GIT_ARGS` viser den (E3)", () => {
    const { dir, base, head } = repo({ repoConfig: true });
    const old = git(dir, "diff", "--no-renames", "--raw", "-z", base, head);
    expect(parseRawDiffZ(old)!.paths).toEqual(["docs/a.md"]); // forutsetningen for testen: den gamle kommandoen er blind for gitlinken
    expect(classifyRawDiff(constitution, old)).toBe("E2");
    const fixed = git(dir, ...RAW_DIFF_GIT_ARGS, base, head);
    expect(parseRawDiffZ(fixed)!.paths.sort()).toEqual(["docs/a.md", "vendor/sub"]);
    expect(parseRawDiffZ(fixed)!.special_modes).toEqual(["160000:vendor/sub", "160000:vendor/sub"]);
    expect(classifyRawDiff(constitution, fixed)).toBe("E3");
  });

  it("N2d: `ignore = all` i en `.gitmodules` som allerede står i basen (uendret i diffen): samme resultat - gammel kommando blind, ny viser gitlinken (E3)", () => {
    const { dir, base, head } = repo({ gitmodulesIgnore: true });
    const old = git(dir, "diff", "--no-renames", "--raw", "-z", base, head);
    expect(parseRawDiffZ(old)!.paths).toEqual(["docs/a.md"]);
    expect(classifyRawDiff(constitution, old)).toBe("E2");
    const fixed = git(dir, ...RAW_DIFF_GIT_ARGS, base, head);
    expect(parseRawDiffZ(fixed)!.special_modes.length).toBeGreaterThan(0);
    expect(classifyRawDiff(constitution, fixed)).toBe("E3");
  });

  it("N2a2: kontrakten er nøyaktig den dokumenterte kommandoen, i denne rekkefølgen (å fjerne en bryter er en kontraktsendring som må skje bevisst, med doc-kommentaren i diff-paths.ts)", () => {
    expect([...RAW_DIFF_GIT_ARGS]).toEqual(["diff", "--no-renames", "--no-ext-diff", "--ignore-submodules=none", "--no-relative", "--raw", "-z"]);
  });

  /** To commits der BÅDE `docs/a.md` og en beskyttet fil endres; kommandoene kjøres fra underkatalogen `docs/`. */
  const twoDirRepo = (): { dir: string; base: string; head: string } => {
    const dir = mkdtempSync(join(tmpdir(), "ev0-relative-"));
    dirs.push(dir);
    git(dir, "init", "-q");
    mkdirSync(join(dir, "docs"), { recursive: true });
    mkdirSync(join(dir, "modules/policy/src"), { recursive: true });
    writeFileSync(join(dir, "docs/a.md"), "x\n");
    writeFileSync(join(dir, "modules/policy/src/gateway.ts"), "x\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    const base = git(dir, "rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "docs/a.md"), "y\n");
    writeFileSync(join(dir, "modules/policy/src/gateway.ts"), "y\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "head");
    return { dir, base, head: git(dir, "rev-parse", "HEAD").trim() };
  };

  it("N2e: `diff.relative=true` (git-konfig) og kjøring fra en UNDERKATALOG skjuler endringer utenfor katalogen og gjør stiene relative (`a.md`): den gamle kommandoen ser da en beskyttet fil som ikke finnes (E2); `--no-relative` gir alle stier fra repo-roten (E3)", () => {
    const { dir, base, head } = twoDirRepo();
    git(dir, "config", "diff.relative", "true");
    const sub = join(dir, "docs");
    const withoutFlag = git(sub, ...RAW_DIFF_GIT_ARGS.filter((a) => a !== "--no-relative"), base, head);
    expect(parseRawDiffZ(withoutFlag)!.paths).toEqual(["a.md"]); // forutsetningen: uten `--no-relative` er kommandoen blind for `modules/policy/src/gateway.ts`
    expect(classifyRawDiff(constitution, withoutFlag)).toBe("E2");
    const fixed = git(sub, ...RAW_DIFF_GIT_ARGS, base, head);
    expect(parseRawDiffZ(fixed)!.paths).toEqual(["docs/a.md", "modules/policy/src/gateway.ts"]);
    expect(classifyRawDiff(constitution, fixed)).toBe("E3");
    // fra repo-roten gir kommandoen det samme (kjøresteder påvirker ikke resultatet)
    expect(git(dir, ...RAW_DIFF_GIT_ARGS, base, head)).toBe(fixed);
  });

  it("N2f: en ekstern diff-driver (`diff.external`, og en `diff=`-attributt med `diff.<driver>.command`) kalles ikke for `--raw -z`: utdata er byte-lik med og uten konfig (`--no-ext-diff` er forsvar i dybden; kontroll: patch-utdata kaller driveren og feiler)", () => {
    const { dir, base, head } = twoDirRepo();
    const plain = git(dir, ...RAW_DIFF_GIT_ARGS, base, head);
    const driver = join(dir, ".git", "ext-diff.sh");
    writeFileSync(driver, "#!/bin/sh\necho EXTERNAL-DIFF-RAN >&2\nexit 1\n", { mode: 0o755 });
    git(dir, "config", "diff.external", driver);
    expect(() => git(dir, "diff", base, head), "kontroll: konfigurasjonen er aktiv").toThrow(/external diff died|EXTERNAL-DIFF-RAN/);
    expect(git(dir, ...RAW_DIFF_GIT_ARGS, base, head)).toBe(plain);
    expect(git(dir, ...RAW_DIFF_GIT_ARGS.filter((a) => a !== "--no-ext-diff"), base, head)).toBe(plain); // også uten bryteren: git bruker ikke driveren for råformatet
    git(dir, "config", "--unset", "diff.external");
    writeFileSync(join(dir, ".git", "info", "attributes"), "*.md diff=evil\n");
    git(dir, "config", "diff.evil.command", driver);
    expect(git(dir, ...RAW_DIFF_GIT_ARGS, base, head)).toBe(plain);
  });
});

describe("N3: `protectionKey` folder de lokale i-formene (ı U+0131, İ U+0130) - og alt annet som kan være et filsystem-alias for en ASCII-bokstav", () => {
  const dotless = cp(0x131);
  const dottedCapital = cp(0x130);

  it("N3a: `ı` i stedet for `i` i beskyttede stier gir samme nøkkel og E3 i begge lag (.github, infra, modules/policy, ops/security, docs/security, config/evolution, capability.ts)", () => {
    for (const p of [
      ".github/workflows/ci.yml", "infra/local/docker-compose.yml", "modules/policy/src/gateway.ts", "ops/security/sign-constitution.mjs", "docs/security/SECURITY_MODEL.md",
      "config/evolution/constitution.v1.json", "packages/contracts/src/capability.ts", "modules/self-modification/src/policy.ts", "apps/api/src/http-guard.ts", "modules/tool-gateway/src/chat-read-tier.ts"
    ]) {
      for (const ch of [dotless, dottedCapital]) {
        const alias = p.replace(/i/g, ch);
        expect(alias, `forutsetning: ${p}`).not.toBe(p);
        expect(protectionKey(alias), JSON.stringify(alias)).toBe(protectionKey(p));
        asE3(alias, JSON.stringify(alias));
        asE3(alias.toUpperCase(), JSON.stringify(alias.toUpperCase()));
      }
      // kun ÉN bokstav byttet (hver forekomst for seg)
      for (let at = p.indexOf("i"); at !== -1; at = p.indexOf("i", at + 1)) asE3(`${p.slice(0, at)}${dotless}${p.slice(at + 1)}`, `${p} @${at}`);
    }
  });

  it("N3b: `İ` (U+0130) og dens nedbrutte form (`I` + U+0307) foldes også: NFKC setter dem sammen til `İ`, som foldes til `i`", () => {
    const decomposed = `I${cp(0x307)}`;
    for (const form of [dottedCapital, decomposed]) {
      expect(protectionKey(`.g${form}thub/x`), JSON.stringify(form)).toBe(".github/x");
      asE3(`.g${form}thub/workflows/ci.yml`, JSON.stringify(form));
      asE3(`modules/pol${form}cy/src/gateway.ts`, JSON.stringify(form));
    }
    expect(isInvalidPathKey(protectionKey(`docs/i${cp(0x307)}.md`))).toBe(false); // et kombinerende tegn alene er ikke ugyldig (kun kontroll-/formattegn er det)
  });

  it("N3c: de andre lokale/Unicode-foldene gir fortsatt E3: lang s (U+017F), Kelvin (U+212A), fullbredde bokstaver og skråstrek, romertall-i (U+2170/U+2160), sirklede og matematiske bokstaver", () => {
    const longS = cp(0x17f);
    const kelvin = cp(0x212a);
    const fullwidth = (s: string): string => s.replace(/[a-z]/g, (c) => cp(c.charCodeAt(0) - 0x61 + 0xff41));
    const aliases: Array<[string, string]> = [
      [`ops/${longS}ecurity/x.mjs`, "ops/security/x.mjs"], [`apps/api/pac${kelvin}age.json`, "apps/api/package.json"], [`${fullwidth("infra")}/x.yml`, "infra/x.yml"],
      [`modules${cp(0xff0f)}policy${cp(0xff0f)}x.ts`, "modules/policy/x.ts"], [`modules/pol${cp(0x2170)}cy/x.ts`, "modules/policy/x.ts"], [`modules/pol${cp(0x2160)}cy/x.ts`, "modules/policy/x.ts"],
      [`.g${cp(0x24d8)}thub/x`, ".github/x"], [`modules/policy/src/gateway.t${cp(0x1d42c)}`, "modules/policy/src/gateway.ts"],
      [`ops/${longS}${longS}ecurity/x`, "ops/ssecurity/x"]
    ];
    for (const [alias, expected] of aliases) expect(protectionKey(alias), JSON.stringify(alias)).toBe(expected);
    for (const [alias] of aliases.slice(0, 7)) asE3(alias, JSON.stringify(alias));
  });

  it("N3d: uttømmende: for HVERT kodepunkt som JS' store/små-omforming eller NFKC avbilder til én ASCII-bokstav, foldes tegnet til den bokstaven (ingen flere hull som ı)", () => {
    const hits: string[] = [];
    let aliases = 0;
    for (let code = 0x80; code <= 0x10ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const ch = String.fromCodePoint(code);
      const nfkc = ch.normalize("NFKC");
      const candidates = new Set([ch.toLowerCase(), ch.toUpperCase(), nfkc, nfkc.toLowerCase(), nfkc.toUpperCase(), ch.toUpperCase().toLowerCase(), ch.toLowerCase().toUpperCase().toLowerCase()]);
      for (const c of candidates) {
        if (!/^[A-Za-z]$/.test(c)) continue;
        aliases++;
        const key = protectionKey(`a${ch}b`);
        if (key !== `a${c.toLowerCase()}b`) hits.push(`U+${code.toString(16).toUpperCase().padStart(4, "0")} -> ${c} (nøkkel ${JSON.stringify(key)})`);
      }
    }
    expect(hits).toEqual([]);
    expect(aliases).toBeGreaterThan(1000); // fullbredde, matematiske alfabeter, sirklede, Kelvin, lang s, ı ... - testen ser faktisk på mange tegn
  }, 120_000);

  it("N3e: alle sondene (fil og katalog) i alle i-former: nøkkelen er uendret og klassen E3", () => {
    let n = 0;
    for (const probe of [...REQUIRED_PROTECTED_PROBES, ...REQUIRED_PROTECTED_DIRECTORY_PROBES]) {
      if (!/i/.test(probe)) continue;
      for (const ch of [dotless, dottedCapital]) {
        const alias = probe.replace(/i/g, ch);
        expect(protectionKey(alias), JSON.stringify(alias)).toBe(protectionKey(probe));
        asE3(alias, JSON.stringify(alias));
        n++;
      }
    }
    expect(n).toBeGreaterThan(200);
  });

  it("N3f: foldingen er kun for beskyttelse: allowlisten for E1 er fortsatt EKSAKT (en `ı`-variant av personlighetsfilen er aldri E1), og ikke-i-tegn som er vanlig tekst foldes ikke", () => {
    expect(constitution.classify(["config/charlie-personality.json"])).toBe("E1");
    expect(constitution.classify([`config/charl${dotless}e-personality.json`])).not.toBe("E1");
    expect(classifySelfModification([`config/charl${dotless}e-personality.json`])).toBe("requires_approval");
    expect(protectionKey(`docs/${cp(0xe9)}.md`)).toBe(`docs/${cp(0xe9)}.md`); // é er ikke et alias for e
    expect(protectionKey(`docs/${cp(0x131)}stanbul.md`)).toBe("docs/istanbul.md"); // over-treff: også et ekte tyrkisk navn foldes (beskyttelsen er aldri løsere enn nødvendig)
  });
});
