import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXCEPTION_ELIGIBLE_RULES, RULES, SCHEMA_CLASSES, loadManifest } from "@jarvis/core/testing";

/**
 * WP-MC8a K7: runbooken (`docs/runbooks/WPMC8A_SCHEMA_CLASSIFICATION.md`) er den eneste forklaringen på hvordan en ny tabell klassifiseres. Vakten hindrer at den råtner:
 * hver regel-ID, hver klasse, kommandoene og de FROSNE tallene (baseline) må stå i dokumentet, og dokumentet må si ærlig hva som ikke er verifisert.
 */
const RUNBOOK = readFileSync(fileURLToPath(new URL("../../../docs/runbooks/WPMC8A_SCHEMA_CLASSIFICATION.md", import.meta.url)), "utf8");
const MANIFEST = loadManifest();

describe("runbook-vakt", () => {
  it("hver regel-ID (alle 49) og hver klasse står i runbooken som `kode`", () => {
    expect(RULES).toHaveLength(49);
    for (const rule of RULES) expect(RUNBOOK, `regel ${rule.id}`).toContain(`\`${rule.id}\``);
    for (const klass of SCHEMA_CLASSES) expect(RUNBOOK, `klasse ${klass}`).toContain(`\`${klass}\``);
    expect(EXCEPTION_ELIGIBLE_RULES.size).toBe(17);
  });

  it("kommandoene, annotasjonsformatet og de frosne tallene stemmer med manifestet", () => {
    for (const needle of ["pnpm check:schema-classes --static", "pnpm check:schema-classes", "-- jarvis-class:", "-- jarvis-definer:", "tenant-payload=", "isolation-factories", "assertTenantIsolation"]) {
      expect(RUNBOOK, needle).toContain(needle);
    }
    const counts = SCHEMA_CLASSES.map((c) => MANIFEST.classes[c].length);
    expect(counts).toEqual([2, 1, 173, 7]);
    expect(RUNBOOK).toContain("**183 tabeller** = 173 `ORG_OWNED` + 1 `USER_OWNED` (`people`) + 2 `GLOBAL` (`capabilities`, `schema_migrations`) + 7 `PLATFORM`");
    expect(RUNBOOK).toContain(`de ${MANIFEST.exceptions.length} KJENTE bruddene`);
    expect(RUNBOOK).toContain(`(${Object.keys(MANIFEST.frozen_migrations).length} filer)`);
    expect(RUNBOOK).toContain("Frosset gjennom migrasjon 148");
    expect(RUNBOOK).toContain(`de ${MANIFEST.definer_allowlist.length} eksisterende DEFINER-funksjonene`);
    for (const id of new Set(MANIFEST.exceptions.map((e) => e.finding))) expect(RUNBOOK, String(id)).toContain(`\`${String(id)}\``);
  });

  it("fiks-runde 1: runbooken dokumenterer manifestnøklene, ratchet i testkode, exit-kontrakten, --database-url, NULL-kontekst, USER_OWNED-malen og hva som er DEFERRED (ikke stille utelatt)", () => {
    for (const needle of [
      "`runtime_parent_allowlist`",
      "`definer_access`",
      "`isolation_read_exceptions`",
      "mc8a-baseline-ratchet.test.ts",
      "KUN DIFF-SYNLIG",
      "process.exit(code)",
      "--database-url",
      "JARVIS_SCHEMA_CLASSES_DATABASE_URL",
      "`markIsolationFixtureDatabase`",
      "BEGGE RETNINGER",
      "FERSK tilkobling",
      "115 FULLT bevist",
      "58 DELVIS bevist",
      "KOMPLEMENTÆRE",
      "HAND_TESTED_USER_TABLES",
      "-- jarvis-class: usr_example USER_OWNED",
      "DEFERRED, begrunnet",
      "delte SEKVENSER",
      "EKSISTENSORAKEL",
      "BOKSTAVELIG `CREATE",
      "Extension-eide RUTINER",
      "M83",
      "ALLE dens MEDLEMMER",
      "M84-M91",
      "ops/acceptance/nas-hf1-hf2-gate.sh"
    ]) {
      expect(RUNBOOK, needle).toContain(needle);
    }
    // Det som ble overdrevet før: ingen påstand om at baseline «aldri» kan utvides uten at det står hvor det fanges.
    expect(RUNBOOK).not.toContain("baseline-unntak kan aldri utvides");
    expect(RUNBOOK).not.toMatch(/kan ikke overskrides \(`manifest_invalid`\), tabeller/);
    expect(MANIFEST.runtime_parent_allowlist).toEqual([]);
    expect(MANIFEST.isolation_read_exceptions).toEqual([]);
    expect(Object.keys(MANIFEST.definer_access)).toHaveLength(8);
  });

  it("fiks-runde 2 (N1-N3): runbooken dokumenterer sitert identifikator som feil lukket, definer-policyer via foreldre, brukbare/ignorerte/SUPERUSER-medlemmer, den kjente atferden og at manifestet er uendret", () => {
    for (const needle of [
      "### 2b. Presiseringer fra fiks-runde 2",
      "`hasQuotedIdentifier`",
      "feil lukket",
      "`pg_has_role(.., 'MEMBER')`",
      "`inherit_option`",
      "`set_option`",
      "BRUKBAR når den har arv ELLER SET",
      "ignorerte medlemskap av jarvis_app uten arv og uten SET",
      "NØYAKTIG én gang som `runtime_role_unsafe`",
      "Kjent og bevisst atferd",
      "Ikke `GRANT jarvis_app` til admin-roller",
      "`CatalogPolicy.appliesToDefiner`",
      "## 14. Fiks-runde 2",
      "mc8a-lint-soundness.test.ts",
      "mc8a-lint-soundness-units.test.ts",
      "37 drept, 0 overlevende",
      "Ingen migrasjon, ingen flagg, ingen runtime-kode, manifestet er uendret"
    ]) {
      expect(RUNBOOK, needle).toContain(needle);
    }
    // Manifestet er uendret av fiks-runde 2: de frosne tallene og listene er de samme.
    expect(Object.keys(MANIFEST.definer_access)).toHaveLength(8);
    expect(MANIFEST.exceptions).toHaveLength(29);
    expect(MANIFEST.runtime_parent_allowlist).toEqual([]);
  });

  it("er ærlig om status: NOT VERIFIED, CI-kobling som eierhandling, ingen migrasjon/flagg, forslag til byggeregel", () => {
    for (const needle of ["IKKE KJØRT MOT NAS-en", "INGENTING ER `VERIFIED`", "NOT VERIFIED", "CI-kobling gjenstår (eierhandling)", "**Migrasjon: ingen. Flagg: ingen. Runtime-kode: uendret**", "Ny tabell => klasseannotasjon"]) {
      expect(RUNBOOK, needle).toContain(needle);
    }
  });
});
