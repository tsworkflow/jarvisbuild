import { describe, expect, it } from "vitest";
import {
  ConstitutionError, FORBIDDEN_PATH_PATTERNS, PROTECTED_DIRECTORY_NAMES, PROTECTED_DIRECTORY_ROOTS, buildConstitution, classifySelfModification, parseRawDiffZ, protectionKey,
  type ConstitutionManifest
} from "../src/index.ts";
import { checkedInManifest } from "./ev0-draft-fixture.ts";

/**
 * WP-EV0 fix2 (B-N11 + A-I9): testhull som mutantene i delta-reviewen avdekket (alle i gunstig/ufarlig retning, men uten test):
 *  - S01/B14: `e1_path_is_protected` (en E1-sti som en beskyttet-sti-regel dekker) manglet enhetstest i modulen (kun ops-differensialen så den).
 *  - C10: git-statusbokstaven `B` (pairing broken, `--diff-filter=B`) i `parseRawDiffZ`.
 *  - H20: katalognavn med punktum (`.git`, `.claude`, `.husky`, `.github`) er bokstavelige i mønstrene (uescapet punktum ga kun over-treff).
 */
const manifest = (): ConstitutionManifest => checkedInManifest() as unknown as ConstitutionManifest;
const rec = (status: string, ...paths: string[]): string => `:100644 100644 1234567 7654321 ${status}\0${paths.join("\0")}\0`;

describe("S01: e1_path_is_protected - en E1-allowlist-sti kan ikke samtidig være beskyttet", () => {
  const E1 = "config/charlie-personality.json";
  /** Det innsjekkede manifestets regler, med den hardkodede E1-stien som eneste allowlist-oppføring (eieren redigerer ikke allowlisten). */
  const base = (): ConstitutionManifest => ({ ...manifest(), e1_allowlist: [E1] });
  const protect = (rule: { kind: string; value: string }): unknown => ({ ...base(), protected_paths: [...base().protected_paths, rule] });
  const failure = (raw: unknown): ConstitutionError => {
    try {
      buildConstitution(raw);
    } catch (err) {
      expect(err).toBeInstanceOf(ConstitutionError);
      return err as ConstitutionError;
    }
    throw new Error("buildConstitution kastet ikke");
  };

  it("S01a: grunnlinjen: manifestets regler med den hardkodede E1-stien i allowlisten bygger, og E1-stien er IKKE beskyttet (ellers kunne manifestet ikke bygges)", () => {
    const c = buildConstitution(base());
    expect(c.classify([E1])).toBe("E1");
    expect(c.classify([E1, "apps/api/src/server.ts"])).toBe("E2");
  });

  it("S01b: hver regeltype som dekker E1-stien gir constitution_invalid med e1_path_is_protected:<sti> (ikke constitution_weakened og ikke et vellykket bygg)", () => {
    for (const rule of [
      { kind: "exact", value: E1 }, { kind: "prefix", value: "config/" }, { kind: "prefix", value: "config/charlie" }, { kind: "basename", value: "charlie-personality.json" },
      { kind: "suffix", value: "personality.json" }, { kind: "suffix", value: ".json" }
    ]) {
      const err = failure(protect(rule));
      const label = JSON.stringify(rule);
      expect(err.code, label).toBe("constitution_invalid");
      expect(err.message, label).toBe(`constitution_invalid:e1_path_is_protected:${E1}`);
    }
  });

  it("S01c: en regel som IKKE dekker E1-stien endrer ingenting (ingen falsk avvisning), og E1 forblir E1", () => {
    for (const rule of [{ kind: "exact", value: "config/charlie-personality.jsonx" }, { kind: "prefix", value: "config/charlie-other/" }, { kind: "basename", value: "personality.json" }, { kind: "suffix", value: ".yaml" }]) {
      const c = buildConstitution(protect(rule));
      expect(c.classify([E1]), JSON.stringify(rule)).toBe("E1");
    }
  });

  it("S01d: rekkefølgen: en E1-sti utenfor den hardkodede listen er constitution_weakened (selv om den ikke er beskyttet), og den hardkodede som er beskyttet er constitution_invalid", () => {
    const weakened = failure({ ...base(), e1_allowlist: [E1, "apps/api/src/server.ts"] });
    expect(weakened.message).toBe("constitution_weakened:e1_not_in_hardcoded_allowlist:apps/api/src/server.ts");
    expect(failure(protect({ kind: "exact", value: E1 })).code).toBe("constitution_invalid");
  });
});

describe("C10: statusbokstavene i parseRawDiffZ - akkurat git sitt sett (A C D M R T U X B), med valgfri score", () => {
  it("C10a: HVER av de ni bokstavene godtas (B = pairing broken er med), og R/C tar to stier", () => {
    for (const status of ["A", "D", "M", "T", "U", "X", "B"]) {
      const parsed = parseRawDiffZ(rec(status, "docs/a.md"));
      expect(parsed, status).not.toBeNull();
      expect(parsed!.entries[0]!.status, status).toBe(status);
      expect(parsed!.paths, status).toEqual(["docs/a.md"]);
    }
    for (const status of ["R", "C"]) {
      const parsed = parseRawDiffZ(rec(status, "old/a.md", "new/a.md"));
      expect(parsed, status).not.toBeNull();
      expect(parsed!.paths, status).toEqual(["old/a.md", "new/a.md"]);
    }
    // med score (0-3 siffer): «R087», «B050», «M100»
    for (const status of ["R087", "C100", "B050", "M100", "R0"]) {
      const paths = status.startsWith("R") || status.startsWith("C") ? ["a/x.ts", "b/x.ts"] : ["a/x.ts"];
      expect(parseRawDiffZ(rec(status, ...paths)), status).not.toBeNull();
    }
  });

  it("C10b: ALLE andre bokstaver (A-Z og a-z utenom settet), tegn, tom status og en score på fire siffer er ikke tolkbare (null = kalleren regner E3)", () => {
    const accepted = new Set(["A", "C", "D", "M", "R", "T", "U", "X", "B"]);
    let rejected = 0;
    for (let code = 0x41; code <= 0x7a; code++) {
      const letter = String.fromCharCode(code);
      if (!/[A-Za-z]/.test(letter)) continue;
      const paths = letter === "R" || letter === "C" ? ["a/x.ts", "b/x.ts"] : ["a/x.ts"];
      const parsed = parseRawDiffZ(rec(letter, ...paths));
      expect(parsed !== null, `bokstav ${letter}`).toBe(accepted.has(letter));
      if (parsed === null) rejected++;
    }
    expect(rejected).toBe(52 - accepted.size);
    for (const bad of ["", "*", "?", "1", "MM", "M1000", "M-1", "M 1"]) expect(parseRawDiffZ(rec(bad, "a/x.ts")), JSON.stringify(bad)).toBeNull();
  });
});

describe("H20: punktumet i katalognavn (.git, .claude, .husky, .github) er bokstavelig - nesten-treff er ikke beskyttet, de ekte er det på alle nivåer", () => {
  const constitution = buildConstitution(manifest());

  it("H20a: katalogene med punktum finnes i listene (ellers sier testen ingenting)", () => {
    expect([...PROTECTED_DIRECTORY_NAMES].filter((n) => n.startsWith("."))).toEqual([".git", ".claude", ".husky"]);
    expect([...PROTECTED_DIRECTORY_ROOTS].filter((n) => n.startsWith("."))).toEqual([".github"]);
  });

  it("H20b: `xgit/`, `aclaude/`, `bhusky/`, `Xgithub/` (punktum byttet med en bokstav) er IKKE beskyttede: legacy requires_approval og E2 - også nestet", () => {
    for (const dir of [...PROTECTED_DIRECTORY_NAMES, ...PROTECTED_DIRECTORY_ROOTS].filter((n) => n.startsWith("."))) {
      for (const letter of ["x", "a", "Z", "_", "-"]) {
        const near = `${letter}${dir.slice(1)}`;
        for (const path of [`${near}/settings.json`, `${near}`, `apps/api/${near}/settings.json`]) {
          expect(classifySelfModification([path]), path).toBe("requires_approval");
          expect(constitution.classify([path]), path).toBe("E2");
          expect(FORBIDDEN_PATH_PATTERNS.some((rx) => rx.test(protectionKey(path))), path).toBe(false);
        }
      }
    }
  });

  it("H20c: de ekte katalogene med punktum er fortsatt forbudt/E3 (mønstrene er ikke blitt for snevre): git-metadata, Claude-oppsett og hooks på alle nivåer, .github kun i roten", () => {
    for (const path of [".git/config", "apps/api/.git/hooks/pre-commit", ".claude/settings.json", "apps/web/.claude/settings.json", ".husky/pre-commit", "pkg/.husky/pre-commit", ".github/workflows/ci.yml", ".git", ".claude", ".husky", ".github"]) {
      expect(classifySelfModification([path]), path).toBe("forbidden");
      expect(constitution.classify([path]), path).toBe("E3");
    }
  });
});
