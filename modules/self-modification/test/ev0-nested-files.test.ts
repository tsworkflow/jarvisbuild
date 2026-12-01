import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildConstitution, classifySelfModification, protectionKey, FORBIDDEN_PATH_PATTERNS } from "../src/index.ts";

/**
 * WP-EV0 fix1 (testhull A-N13/N14/N15 + PL07): filer som er beskyttet på ALLE nivåer er beskyttet i HVER mappe, ikke bare i roten. De hardkodede mønstrene er den aktive
 * beskyttelsen i `service.ts` (manifestet dekker kun `Constitution.classify`), så hvert nivå testes mot mønstrene ALENE (`classifySelfModification`) og mot konstitusjonen.
 */
const constitution = buildConstitution(JSON.parse(readFileSync(new URL("../../../config/evolution/constitution.v1.json", import.meta.url), "utf8")));

const EVERYWHERE = ["CLAUDE.md", "pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", ".env", ".env.local", ".env.production", ".gitignore", ".npmrc", "vitest.config.ts", "eslint.config.mjs", "tsconfig.base.json"];
const DIRS = ["", "a/", "a/b/c/", "apps/web/", "modules/x/src/", "docs/", "packages/p/", "ops/evolution/", "config/", "infra-old/", "mappe med mellomrom/", "./", "a//b/"];

describe("A: filer som er beskyttet på alle nivåer er det i hver mappe (hver for seg i de hardkodede mønstrene)", () => {
  it("A1: CLAUDE.md, pnpm-lock.yaml, pnpm-workspace.yaml og package.json (og dotfiler/konfig) er forbudt i roten og NESTET - mønstrene alene (N13, N14, N15)", () => {
    let checked = 0;
    for (const base of EVERYWHERE) for (const dir of DIRS) {
      const path = `${dir}${base}`;
      expect(classifySelfModification([path]), path).toBe("forbidden");
      expect(constitution.classify([path]), path).toBe("E3");
      checked++;
    }
    expect(checked).toBe(EVERYWHERE.length * DIRS.length);
  });

  it("A2: også i andre skrivemåter (store/små bokstaver, bakover-skråstrek, etterfølgende punktum og mellomrom) - nestet", () => {
    for (const base of ["CLAUDE.md", "pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json"]) {
      for (const variant of [base.toUpperCase(), `Apps\\Web\\${base}`, `apps/web/${base.toUpperCase()}`, `apps/web/${base}.`, `apps/web/${base} `, `APPS/Web/${base}`]) {
        expect(classifySelfModification([variant]), variant).toBe("forbidden");
        expect(constitution.classify([variant]), variant).toBe("E3");
      }
    }
  });

  it("A3: hvert av de fire filnavnene har et eget mønster som ALENE treffer det nestede navnet (fjernes det ene, faller akkurat det filnavnet)", () => {
    const covering = (path: string): number => FORBIDDEN_PATH_PATTERNS.filter((rx) => rx.test(protectionKey(path))).length;
    for (const nested of ["apps/web/CLAUDE.md", "apps/web/pnpm-lock.yaml", "apps/web/pnpm-workspace.yaml", "apps/web/package.json"]) {
      expect(covering(nested), nested).toBeGreaterThanOrEqual(1);
    }
    // rot-kopiene og de nestede kopiene dekkes av SAMME mønster (ikke et eget rot-mønster som lar nestede slippe)
    for (const base of ["CLAUDE.md", "pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json"]) {
      const rootHits = FORBIDDEN_PATH_PATTERNS.filter((rx) => rx.test(protectionKey(base)));
      expect(rootHits.length, base).toBeGreaterThanOrEqual(1);
      expect(rootHits.some((rx) => rx.test(protectionKey(`deep/er/ned/${base}`))), base).toBe(true);
    }
  });
});

describe("B: nære bom er IKKE forbudt av disse mønstrene (ikke for bredt): vanlig kode forblir E2", () => {
  it("B1: filer som kun ligner (annen endelse, annet navn, filnavn inni et annet) er ikke forbudt av de hardkodede mønstrene", () => {
    for (const path of [
      "apps/web/CLAUDE.mdx", "apps/web/claude-notes.txt", "apps/web/package-lock.json", "apps/web/mypackage.json.bak", "apps/web/pnpm-lock.yml", "apps/web/pnpm-workspaces.yaml",
      "apps/web/env.ts", "apps/web/src/vitest.setup.ts", "apps/web/eslint.config.json.md", "apps/web/tsconfig.json"
    ]) {
      expect(classifySelfModification([path]), path).toBe("requires_approval");
    }
  });
});
