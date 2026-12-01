import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  EXCEPTION_ELIGIBLE_RULES,
  RULES,
  RULE_IDS,
  SCHEMA_CLASSES,
  SqlScanError,
  analyseSql,
  analyzeMigrations,
  baselineTables,
  checksumOf,
  hasQuotedIdentifier,
  isPersonScoped,
  isTenantScoped,
  loadManifest,
  manifestShapeProblems,
  normalizeSignature,
  parseDirectives,
  readMigrationFiles,
  scanSql,
  splitStatements,
  validateManifest,
  type Manifest,
  type MigrationFile,
  type Violation
} from "@jarvis/core/testing";
import { migrationChecksum } from "../src/db/migrator.ts";

/**
 * WP-MC8a (HF3 MC-8 del a), STATISK del - ingen database: SQL-skanneren, annotasjonsgrammatikken, manifestvalideringen og den statiske analysen av
 * migrasjonsfilene (frosne filer, annotasjoner, baseline som kun kan krympe). Hver mutant under er en NY migrasjon eller et endret manifest som MÅ feile.
 */
const MIGRATIONS_DIR = fileURLToPath(new URL("../src/db/migrations", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../scripts/check-schema-classes.ts", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
/** ALLE ekte migrasjonsfiler: også de som kom etter fryseskillet (f.eks. 149 fra WP-S1 og senere pakker). */
const ALL_REAL = readMigrationFiles(MIGRATIONS_DIR);
const MANIFEST = loadManifest();
/**
 * Det FROSSE settet: filene til og med `frozen_through_migration`. Filer etter fryseskillet er «nye» migrasjoner: linten sjekker dem, men de står ikke i manifestet.
 * Testene som bruker `REAL` som baseline (og legger syntetiske nye filer oppå) skal ikke endre utfall når en ekte ny migrasjon lander, og de syntetiske filene
 * bruker prefikset 900, som aldri kolliderer med en ekte migrasjon (HF-områdene ender på 319).
 */
const REAL = ALL_REAL.filter((f) => Number.parseInt(f.name, 10) <= MANIFEST.frozen_through_migration);

interface Draft {
  version: number;
  frozen_through_migration: number;
  frozen_migrations: Record<string, string>;
  bootstrap_tables: string[];
  classes: Record<string, string[]>;
  class_notes: Record<string, string>;
  definer_allowlist: Array<{ signature: string; reason: string }>;
  runtime_parent_allowlist: Array<{ role: string; reason: string }>;
  isolation_read_exceptions: Array<{ table: string; reason: string }>;
  definer_access: Record<string, { reason: string; privileges: string[]; policies: string[] }>;
  exceptions: Array<{ rule: string; table: string; detail?: string; reason: string; finding?: string }>;
  exception_ceiling: { total: number; per_rule: Record<string, number> };
}
function mutated(change: (m: Draft) => void): Manifest {
  const copy = JSON.parse(JSON.stringify(MANIFEST)) as Draft;
  change(copy);
  return copy as unknown as Manifest;
}
const withNew = (...extra: MigrationFile[]): MigrationFile[] => [...REAL, ...extra];
const ruleSet = (v: readonly Violation[]): string[] => [...new Set(v.map((x) => x.rule))].sort();
const analyse = (files: readonly MigrationFile[], manifest: Manifest = MANIFEST): readonly Violation[] => analyzeMigrations(files, manifest).violations;
const NEW = (sql: string, name = "900_mc8a_probe.sql"): MigrationFile => ({ name, sql });

describe("A: SQL-skanneren", () => {
  it("samler kommentarer med linjenummer og blanker dem ut (samme lengde, samme linjeskift)", () => {
    const sql = "SELECT 1; -- jarvis-class: x ORG_OWNED\nSELECT 2;";
    const scan = scanSql(sql);
    expect(scan.comments).toEqual([{ line: 1, text: " jarvis-class: x ORG_OWNED" }]);
    expect(scan.code).toHaveLength(sql.length);
    expect(scan.code).not.toContain("--");
    expect(scan.code.split("\n")).toHaveLength(2);
  });

  it("nestede blokkommentarer blankes og beholder linjetellingen", () => {
    const scan = scanSql("a /* x /* y\n */ z */ b;\nCREATE TABLE real_t (a int);");
    expect(scan.code).not.toMatch(/[xyz]/i); // z står etter den INDRE avslutningen: kun en nestet skanner blanker den også
    expect(scan.code).toContain("CREATE TABLE real_t");
    expect(splitStatements(scan).map((s) => s.line)).toEqual([1, 3]);
  });

  it("literaler: ';' og '--' inni en streng deler eller kommenterer ikke; '' og E'..\\'..' er escapes", () => {
    const scan = scanSql(String.raw`SELECT 'a;b -- c'; SELECT 'it''s; here'; SELECT E'q\'s;x'; SELECT 4;`);
    const statements = splitStatements(scan);
    expect(statements).toHaveLength(4);
    expect(scan.comments).toEqual([]);
  });

  it("dollar-siterte kropper blankes, men beholdes råt; $1 og identifikatorer med $ er ikke dollar-sitater", () => {
    const scan = scanSql("DO $body$ BEGIN CREATE TABLE hidden (a int); END $body$; SELECT $1, a$b$c FROM t;");
    expect(scan.dollarBlocks).toHaveLength(1);
    expect(scan.dollarBlocks[0]?.tag).toBe("body");
    expect(scan.dollarBlocks[0]?.body).toContain("CREATE TABLE hidden");
    expect(scan.code).not.toContain("hidden");
    expect(scan.code).toContain("$1");
    expect(splitStatements(scan)).toHaveLength(2);
  });

  it("uavsluttet streng/kommentar/dollar-sitat/identifikator feiler høyt med linjenummer", () => {
    const kind = (sql: string): string | undefined => {
      try {
        scanSql(sql);
      } catch (err) {
        return err instanceof SqlScanError ? `${err.kind}@${err.line}` : String(err);
      }
      return undefined;
    };
    expect(kind("SELECT 1;\nSELECT 'abc")).toBe("unterminated_string@2");
    expect(kind("/* aldri lukket")).toBe("unterminated_comment@1");
    expect(kind("DO $$ BEGIN")).toBe("unterminated_dollar_quote@1");
    expect(kind('SELECT "abc')).toBe("unterminated_identifier@1");
  });
});

describe("B: tabellhendelser, ustøttet DDL og DEFINER-funksjoner", () => {
  const creates = (sql: string): string[] => analyseSql(sql).events.filter((e) => e.op === "create").map((e) => `${e.table.schema ?? ""}.${e.table.name}${e.table.quoted ? "(q)" : ""}`);

  it("finner CREATE TABLE i alle former, men ikke i kommentarer eller strenger", () => {
    expect(creates("CREATE TABLE a (x int); create table if not exists B (x int);")).toEqual([".a", ".b"]);
    expect(creates("CREATE TABLE IF NOT EXISTS public.Foo (x int)")).toEqual(["public.foo"]);
    expect(creates('CREATE TABLE "MixedCase" (x int)')).toEqual([".MixedCase(q)"]);
    expect(creates("CREATE UNLOGGED TABLE u (x int)")).toEqual([".u"]);
    expect(creates("-- CREATE TABLE in_comment (x int)\n/* CREATE TABLE in_block (x int) */ SELECT 'CREATE TABLE in_string (x int)'")).toEqual([]);
    expect(analyseSql("CREATE TEMP TABLE t (x int)").events[0]).toMatchObject({ op: "create", temporary: true });
  });

  it("DROP TABLE (flere navn, IF EXISTS, CASCADE) gir én drop-hendelse per tabell", () => {
    const drops = analyseSql("DROP TABLE IF EXISTS a, public.b CASCADE; DROP TABLE c").events.filter((e) => e.op === "drop").map((e) => e.table.name);
    expect(drops).toEqual(["a", "b", "c"]);
  });

  it("ustøttet DDL rapporteres (RENAME TO, SET SCHEMA, VIEW, MATERIALIZED VIEW, FOREIGN TABLE, SCHEMA, PARTITION OF) - men RENAME COLUMN er greit", () => {
    const what = (sql: string): number => analyseSql(sql).unsupported.length;
    expect(what("ALTER TABLE a RENAME TO b")).toBe(1);
    expect(what("ALTER TABLE a RENAME COLUMN x TO y")).toBe(0);
    expect(what("ALTER TABLE a SET SCHEMA other")).toBe(1);
    expect(what("CREATE VIEW v AS SELECT 1")).toBe(1);
    expect(what("CREATE OR REPLACE VIEW v AS SELECT 1")).toBe(1);
    expect(what("CREATE MATERIALIZED VIEW v AS SELECT 1")).toBe(1);
    expect(what("CREATE FOREIGN TABLE f (x int) SERVER s")).toBe(1);
    expect(what("CREATE SCHEMA s")).toBe(1);
    expect(what("CREATE TABLE child PARTITION OF parent FOR VALUES IN (1)")).toBe(1);
    expect(what("CREATE INDEX i ON t (a)")).toBe(0);
  });

  it("DO-blokker: vanlig CREATE TABLE inni telles, EXECUTE-bygd CREATE TABLE meldes som dynamisk, RLS-løkker (EXECUTE format ALTER TABLE) er ikke dynamisk DDL", () => {
    const plain = analyseSql("DO $$\nBEGIN\n  CREATE TABLE inner_t (a int);\nEND\n$$;");
    expect(plain.events).toMatchObject([{ op: "create", viaDo: true }]);
    expect(plain.dynamicCreates).toEqual([]);
    const dynamic = analyseSql("DO $$\nDECLARE t text;\nBEGIN\n  FOREACH t IN ARRAY ARRAY['a','b'] LOOP\n    EXECUTE format('CREATE TABLE %I (id int)', t);\n  END LOOP;\nEND\n$$;");
    expect(dynamic.events).toEqual([]);
    expect(dynamic.dynamicCreates).toEqual([1]);
    const rls = analyseSql("DO $$\nDECLARE t text;\nBEGIN\n  FOREACH t IN ARRAY ARRAY['a'] LOOP\n    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);\n  END LOOP;\nEND\n$$;");
    expect(rls.dynamicCreates).toEqual([]);
  });

  it("SECURITY DEFINER-funksjoner: kun når nøkkelordene står i selve setningen (ikke i kropp eller kommentar)", () => {
    const names = (sql: string): string[] => analyseSql(sql).definerFunctions.map((f) => f.name);
    expect(names("CREATE OR REPLACE FUNCTION foo(a text) RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$")).toEqual(["foo"]);
    expect(names("CREATE FUNCTION bar() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$ SECURITY DEFINER")).toEqual(["bar"]);
    expect(names("CREATE FUNCTION baz() RETURNS int LANGUAGE sql AS $$ SELECT 'SECURITY DEFINER' $$")).toEqual([]);
    expect(names("CREATE FUNCTION qux() RETURNS int LANGUAGE sql SECURITY INVOKER AS $$ SELECT 1 $$ -- SECURITY DEFINER")).toEqual([]);
  });
});

describe("C: annotasjonsgrammatikken (-- jarvis-class / -- jarvis-definer)", () => {
  const parse = (...lines: string[]) => parseDirectives(scanSql(lines.map((l) => `-- ${l}`).join("\n")).comments);

  it("gyldige direktiver (med og uten public.-prefiks, tenant-payload kun for GLOBAL)", () => {
    const p = parse(
      "jarvis-class: public.org_members ORG_OWNED",
      "jarvis-class: region_codes GLOBAL",
      'jarvis-class: shared_blob GLOBAL tenant-payload="Delt katalog med tenant-referanser, gjennomgått av eier"',
      "jarvis-class: user_prefs USER_OWNED",
      "jarvis-class: platform_ops PLATFORM",
      'jarvis-definer: prune_things(integer, text[]) reason="Retensjon med faste gulv, eid av definer-rollen"'
    );
    expect(p.malformed).toEqual([]);
    expect(p.directives).toMatchObject([
      { kind: "class", table: "org_members", class: "ORG_OWNED", tenantPayload: null },
      { kind: "class", table: "region_codes", class: "GLOBAL", tenantPayload: null },
      { kind: "class", table: "shared_blob", class: "GLOBAL", tenantPayload: "Delt katalog med tenant-referanser, gjennomgått av eier" },
      { kind: "class", table: "user_prefs", class: "USER_OWNED" },
      { kind: "class", table: "platform_ops", class: "PLATFORM" },
      { kind: "definer", signature: "prune_things(integer,text[])", name: "prune_things" }
    ]);
  });

  it("alt som ligner et direktiv men ikke følger grammatikken er en FEIL (aldri stille ignorert)", () => {
    const bad = [
      "jarvis-class: x org_owned", // små bokstaver
      "jarvis-class: x TENANT_OWNED", // ukjent klasse
      'jarvis-class: x ORG_OWNED tenant-payload="Lang nok begrunnelse her"', // tenant-payload kun for GLOBAL
      'jarvis-class: x GLOBAL tenant-payload="kort"', // for kort begrunnelse
      "jarvis-class public.x ORG_OWNED", // mangler kolon
      "jarvis_class: x ORG_OWNED", // understrek i stedet for bindestrek
      "jarvis-class: other.x ORG_OWNED", // annet skjema
      "jarvis-class: x ORG_OWNED ekstra", // rester
      "jarvis-class: X ORG_OWNED", // store bokstaver i tabellnavn
      "jarvis-definer: f(text)", // mangler reason
      'jarvis-definer: f(text) reason="kort"', // for kort reason
      'jarvis-definer: F(text) reason="Gyldig lang begrunnelse"', // store bokstaver i funksjonsnavn
      'jarvis-definer: f reason="Gyldig lang begrunnelse"' // mangler parenteser
    ];
    for (const line of bad) {
      const p = parse(line);
      expect(p.directives, line).toEqual([]);
      expect(p.malformed, line).toHaveLength(1);
    }
    expect(parse("en helt vanlig kommentar om jarvis og klasser").malformed).toEqual([]);
  });

  it("signaturer normaliseres til Postgres' regprocedure-form", () => {
    expect(normalizeSignature("Foo", " text ,  INTEGER , text[] ")).toBe("foo(text,integer,text[])");
    expect(normalizeSignature("f", "")).toBe("f()");
  });
});

describe("D: tenant-avgrenset uttrykk (isTenantScoped)", () => {
  const T = "(tenant_id = current_setting('jarvis.tenant_id'::text, true))";
  it("godtar den kanoniske formen og konjunksjoner med ekstra ledd; avviser alt annet", () => {
    expect(isTenantScoped(T)).toBe(true);
    expect(isTenantScoped(`(${T} AND (diagnosis_id IN ( SELECT d.diagnosis_id\n   FROM incident_diagnoses d\n  WHERE (d.tenant_id = current_setting('jarvis.tenant_id'::text, true)))))`)).toBe(true);
    expect(isTenantScoped("(current_setting('jarvis.tenant_id'::text, true) = tenant_id)")).toBe(true);
    expect(isTenantScoped(`(${T} OR true)`)).toBe(false);
    expect(isTenantScoped(`(true OR ${T})`)).toBe(false);
    expect(isTenantScoped(`(${T} OR (tenant_id = current_setting('jarvis.tenant_id'::text, true)))`)).toBe(true);
    expect(isTenantScoped("true")).toBe(false);
    expect(isTenantScoped(null)).toBe(false);
    expect(isTenantScoped("(tenant_id = current_setting('jarvis.other'::text, true))")).toBe(false);
    expect(isTenantScoped("(other_id = current_setting('jarvis.tenant_id'::text, true))")).toBe(false);
    expect(isTenantScoped("(tenant_id IS NOT NULL)")).toBe(false);
    expect(isTenantScoped(`(NOT ${T})`)).toBe(false);
  });
});

describe("D2: person-avgrenset uttrykk (isPersonScoped, USER_OWNED) og skalaroppslag-formen (L3)", () => {
  const P = "(person_id = current_setting('jarvis.person_id'::text, true))";
  const TEN = "current_setting('jarvis.tenant_id'::text, true)";
  const member = (where: string, from = "person_tenants pt"): string => `(EXISTS ( SELECT 1\n   FROM ${from}\n  WHERE ${where}))`;
  const MEMBER_PEOPLE = member(`((pt.person_id = people.person_id) AND (pt.tenant_id = ${TEN}))`);

  it("godtar det ankrede atomet (begge retninger), konjunksjoner med ekstra ledd og skalaroppslag-formen", () => {
    expect(isPersonScoped(P, "usr")).toBe(true);
    expect(isPersonScoped("(current_setting('jarvis.person_id'::text, true) = person_id)", "usr")).toBe(true);
    expect(isPersonScoped("(person_id = current_setting('jarvis.person_id'::text))", "usr")).toBe(true);
    expect(isPersonScoped(`(${P} AND (kind = 'x'::text))`, "usr")).toBe(true);
    expect(isPersonScoped(`(${P} OR ${P})`, "usr")).toBe(true);
    expect(isPersonScoped("(person_id = ( SELECT current_setting('jarvis.person_id'::text, true) AS current_setting))", "usr")).toBe(true);
    expect(isPersonScoped("((kind = 'x'::text) AND (person_id = ( SELECT current_setting('jarvis.person_id'::text, true))))", "usr")).toBe(true);
  });

  it("godtar medlemskapsformen til people (korrelert + tenant-innstilling, i begge rekkefølger, med og uten alias)", () => {
    expect(isPersonScoped(MEMBER_PEOPLE, "people")).toBe(true);
    expect(isPersonScoped(member(`((pt.tenant_id = ${TEN}) AND (people.person_id = pt.person_id))`), "people")).toBe(true);
    expect(isPersonScoped(member(`((person_tenants.person_id = people.person_id) AND (person_tenants.tenant_id = ${TEN}))`, "person_tenants"), "people")).toBe(true);
    expect(isPersonScoped(member(`((pt.person_id = people.person_id) AND (pt.tenant_id = ${TEN}) AND (pt.active))`), "people")).toBe(true);
    expect(isPersonScoped(`(${MEMBER_PEOPLE} OR ${P})`, "people")).toBe(true);
  });

  it("avviser alt som bare REFERERER innstillingen (IS NOT NULL, x = x, OR true, feil innstilling/kolonne, NOT) - reviewerens U01/U02/U04/U05", () => {
    for (const bad of [
      "true",
      "(current_setting('jarvis.person_id'::text, true) IS NOT NULL)",
      "(current_setting('jarvis.tenant_id'::text, true) = current_setting('jarvis.tenant_id'::text, true))",
      "(current_setting('jarvis.person_id'::text, true) = current_setting('jarvis.person_id'::text, true))",
      `(${P} OR true)`,
      `(true OR ${P})`,
      `(NOT ${P})`,
      "(person_id = current_setting('jarvis.other'::text, true))",
      "(owner_id = current_setting('jarvis.person_id'::text, true))",
      "(tenant_id = current_setting('jarvis.tenant_id'::text, true))",
      "(person_id IS NOT NULL)",
      "(person_id = ( SELECT current_setting('jarvis.person_id'::text, true) FROM people))",
      "(person_id = ( SELECT current_setting('jarvis.person_id'::text, true) UNION SELECT person_id FROM people))",
      "(person_id = ANY (ARRAY[current_setting('jarvis.person_id'::text, true), 'x'::text]))"
    ]) {
      expect(isPersonScoped(bad, "usr"), bad).toBe(false);
    }
    expect(isPersonScoped(null, "usr")).toBe(false);
    expect(isPersonScoped("", "usr")).toBe(false);
  });

  it("medlemskapsformen krever BÅDE korrelasjon til raden OG tenant-innstillingen (reviewerens U08: ukorrelert ser alle personer i tenanten)", () => {
    for (const bad of [
      member(`(pt.tenant_id = ${TEN})`), // ingen korrelasjon
      member("(pt.person_id = people.person_id)"), // ingen tenant-innstilling
      member(`((pt.person_id = people.person_id) AND (pt.tenant_id = current_setting('jarvis.other'::text, true)))`),
      member(`((pt.person_id = other.person_id) AND (pt.tenant_id = ${TEN}))`), // korrelerer mot en annen tabell
      member(`((pt.person_id = people.person_id) AND (pt.tenant_id = pt.tenant_id))`),
      member(`(((pt.person_id = people.person_id) AND (pt.tenant_id = ${TEN})) OR true)`), // OR true inni
      member(`((pt.person_id = people.person_id) AND (pt.tenant_id = ${TEN}))`, "other_tenants pt"), // feil oppslagstabell
      `(NOT ${MEMBER_PEOPLE})`
    ]) {
      expect(isPersonScoped(bad, "people"), bad).toBe(false);
    }
    // Korrelasjonen er mot DENNE tabellen: people-formen er ikke gyldig for en tabell som heter noe annet.
    expect(isPersonScoped(MEMBER_PEOPLE, "usr")).toBe(false);
  });

  it("skalaroppslag-formen `tenant_id = (SELECT current_setting(..))` godtas av isTenantScoped (L3), men ikke hvis den er mer enn et rent oppslag", () => {
    expect(isTenantScoped("(tenant_id = ( SELECT current_setting('jarvis.tenant_id'::text, true) AS current_setting))")).toBe(true);
    expect(isTenantScoped("(tenant_id = ( SELECT current_setting('jarvis.tenant_id'::text, true)))")).toBe(true);
    expect(isTenantScoped("(( SELECT current_setting('jarvis.tenant_id'::text, true) AS x) = tenant_id)")).toBe(true);
    expect(isTenantScoped("((tenant_id = ( SELECT current_setting('jarvis.tenant_id'::text, true) AS x)) AND (a = b))")).toBe(true);
    expect(isTenantScoped("((tenant_id = ( SELECT current_setting('jarvis.tenant_id'::text, true) AS x)) OR true)")).toBe(false);
    expect(isTenantScoped("(tenant_id = ( SELECT current_setting('jarvis.tenant_id'::text, true) FROM tenants))")).toBe(false);
    expect(isTenantScoped("(tenant_id = ( SELECT current_setting('jarvis.tenant_id'::text, true) UNION SELECT tenant_id FROM tenants))")).toBe(false);
    expect(isTenantScoped("(tenant_id = ( SELECT tenant_id FROM tenants))")).toBe(false);
    expect(isTenantScoped("(tenant_id = ( SELECT current_setting('jarvis.other'::text, true) AS x))")).toBe(false);
    expect(isTenantScoped("(tenant_id IN ( SELECT tenant_id FROM tenants))")).toBe(false);
  });

  it("nøstede AND/OR følger samme regler (en AND-gren med en uavgrenset OR gjør ikke uttrykket avgrenset, men en avgrenset gren gjør det)", () => {
    const T = "(tenant_id = current_setting('jarvis.tenant_id'::text, true))";
    expect(isTenantScoped(`((${T} OR true) AND (a = b))`)).toBe(false);
    expect(isTenantScoped(`((${T} OR true) AND ${T})`)).toBe(true);
    expect(isTenantScoped(`((a = b) AND ((c = d) AND ${T}))`)).toBe(true);
    expect(isTenantScoped(`(${T} OR ((c = d) AND ${T}))`)).toBe(true);
    expect(isTenantScoped(`(${T} OR ((c = d) AND (e = f)))`)).toBe(false);
  });
});

describe("D3: sitert identifikator (N3, fiks-runde 2): tokenizeren kjenner ikke `\"...\"`, så et uttrykk med sitert identifikator kan ikke bevises avgrenset (feil lukket)", () => {
  const S = "tenant_id = current_setting('jarvis.tenant_id'::text, true)";
  const PS = "person_id = current_setting('jarvis.person_id'::text, true)";
  // pg_get_expr siterer et navn som `"a'"`; tegnene under er de som lurte den naive `'`-vekslingen (en streng som aldri lukkes, eller en parentes/OR/AND som skjules eller dukker opp).
  const QUOTED = ["\"a'\"", "\"b(\"", "\"c)\"", "\"x--y\"", "\"a\"\"b\"", "\"a\"\"b'\"", "\"it's (here\"", "\"x OR true\"", "\"p AND q\"", "\"semi;colon\"", "\"Order\"", "\"user\""];

  it("reviewerens N3-uttrykk er IKKE tenant-/person-avgrenset (var `true`: `(\"a'\" IS NULL) OR ((\"a'\" IS NULL) AND <avgrenset> AND ...)` er `true` når kolonnen er NULL)", () => {
    const tenant = `(("a'" IS NULL) OR (("a'" IS NULL) AND (${S}) AND ("b(" = 2)))`;
    expect(isTenantScoped(tenant), tenant).toBe(false);
    const person = `(("a'" IS NULL) OR (("a'" IS NULL) AND (${PS}) AND ("b(" = 2)))`;
    expect(isPersonScoped(person, "usr"), person).toBe(false);
    // escape-sitat `""` i navnet (samme feil: en `'` inni et sitert navn åpner en «streng» som skjuler resten)
    const escaped = `(("a""b'" IS NULL) OR (("a""b'" IS NULL) AND (${S}) AND ("z(" = 1)))`;
    expect(isTenantScoped(escaped), escaped).toBe(false);
  });

  it("ingen kombinasjon av sitert identifikator (', (, ), --, \"\", mellomrom, OR/AND, ;) i en OR-gren, et AND-ledd eller en NOT gir et godkjent uttrykk (tenant og person)", () => {
    for (const q of QUOTED) {
      const shapes = [
        `((${q} IS NULL) OR ((${q} IS NULL) AND (${S}) AND ("b(" = 2)))`,
        `((${q} IS NOT NULL) OR (${S}))`,
        `((${S}) OR (${q} = 1))`,
        `(((${q} = 1) AND (${S})) OR (true))`,
        `((${q} = 1) OR true)`,
        `(NOT (${q} = 1))`,
        `(NOT ((${q} = 1) AND (${S})))`,
        `((${q} = 1) OR ((${q} = 2) AND (${S})))`
      ];
      for (const shape of shapes) {
        expect(isTenantScoped(shape), shape).toBe(false);
        const person = shape.replaceAll("tenant_id", "person_id"); // også `jarvis.tenant_id` -> `jarvis.person_id`
        expect(isPersonScoped(person, "usr"), person).toBe(false);
      }
    }
  });

  it("FEIL LUKKET (bevisst): selv en konjunksjon som ER avgrenset avvises når et ledd bruker sitert identifikator - kanoniske policyer bruker aldri sitert identifikator; skriv om uttrykket", () => {
    for (const q of QUOTED) {
      expect(isTenantScoped(`((${S}) AND (${q} > 1))`), q).toBe(false);
      expect(isTenantScoped(`((${q} > 1) AND (${S}))`), q).toBe(false);
      expect(isPersonScoped(`((${PS}) AND (${q} > 1))`, "usr"), q).toBe(false);
    }
    // også medlemskapsformen (people) og skalaroppslag-formen
    const member = `(EXISTS ( SELECT 1\n   FROM person_tenants pt\n  WHERE ((pt.person_id = people.person_id) AND (pt.tenant_id = current_setting('jarvis.tenant_id'::text, true)) AND ("Active" IS TRUE))))`;
    expect(isPersonScoped(member, "people")).toBe(false);
    expect(isPersonScoped(member.replace(` AND ("Active" IS TRUE)`, ""), "people")).toBe(true);
    expect(isTenantScoped(`(tenant_id = ( SELECT current_setting('jarvis.tenant_id'::text, true) AS "Current"))`)).toBe(false);
    expect(isTenantScoped(`(tenant_id = ( SELECT current_setting('jarvis.tenant_id'::text, true) AS current_setting))`)).toBe(true);
    // pg_get_expr siterer også typenavn som `"char"` og `"bit"` (målt mot Postgres 16): en cast til dem er en sitert identifikator og avvises likt
    expect(isTenantScoped(`((c = 'a'::"char") AND (${S}))`)).toBe(false);
    expect(isTenantScoped(`((b = '101'::"bit") AND (${S}))`)).toBe(false);
    expect(isTenantScoped(`((b = '101'::bit) AND (${S}))`)).toBe(true);
  });

  it("et `\"` INNI en streng-literal er ikke en identifikator: uttrykk med slike strenger godtas fortsatt (ingen falsk avvisning), også med `''`-escape og blandede tegn", () => {
    expect(isTenantScoped(`((${S}) AND (note = 'say "hi"'::text))`)).toBe(true);
    expect(isTenantScoped(`((${S}) AND (note = 'a''"b'::text))`)).toBe(true);
    expect(isTenantScoped(`((${S}) AND (note = '"'::text))`)).toBe(true);
    expect(isTenantScoped(`((${S}) AND (note = ''''::text))`)).toBe(true);
    expect(isTenantScoped(`((${S}) AND (note = ' OR "x" AND ('::text))`)).toBe(true);
    expect(isPersonScoped(`((${PS}) AND (note = 'say "hi"'::text))`, "usr")).toBe(true);
    // men et `"` UTENFOR strengen rett etter en slik streng avvises (strengtilstanden er riktig også etter `''`)
    expect(isTenantScoped(`((${S}) AND (note = ''''::text) AND ("q" = 1))`)).toBe(false);
    expect(isTenantScoped(`((${S}) AND (note = 'a''b'::text) AND ("q" = 1))`)).toBe(false);
  });

  it("hasQuotedIdentifier: `\"` UTENFOR en streng er en identifikator; inni en streng (`''` som escape) er det ikke", () => {
    for (const yes of [`"a"`, `("a'" IS NULL)`, `x."Col" = 1`, `"a""b" = 1`, `(note = 'x') AND "q" = 1`, `(note = ''''::text) AND "q" = 1`, `note = 'a''b' AND "q"`, `'abc' = "d'e"`]) {
      expect(hasQuotedIdentifier(yes), yes).toBe(true);
    }
    for (const no of ["", "tenant_id = 1", `note = 'say "hi"'`, `note = 'a''"b'`, `note = '"'`, `note = ''''`, `note = ' OR "x" AND ('`, `(a = 'x"y') AND (b = 'p"q')`]) {
      expect(hasQuotedIdentifier(no), no).toBe(false);
    }
  });

  it("uttrykk UTEN sitert identifikator klassifiseres som før (kanoniske former, skalaroppslag, OR/AND-regler)", () => {
    expect(isTenantScoped(`(${S})`)).toBe(true);
    expect(isTenantScoped(`((${S}) OR true)`)).toBe(false);
    expect(isTenantScoped(`((a = b) AND ((c = d) AND (${S})))`)).toBe(true);
    expect(isPersonScoped(`(${PS})`, "usr")).toBe(true);
    expect(isPersonScoped(`((${PS}) OR true)`, "usr")).toBe(false);
    expect(isTenantScoped(null)).toBe(false);
    expect(isPersonScoped(null, "usr")).toBe(false);
  });
});

describe("E: manifestet (frosset baseline) er gyldig, og hver manifest-mutant avvises", () => {
  it("det ekte manifestet er gyldig; klassene dekker nøyaktig de frosne tabellene (183), og reglene er registrert", () => {
    expect(validateManifest(MANIFEST, EXCEPTION_ELIGIBLE_RULES)).toEqual([]);
    expect(baselineTables(MANIFEST).size).toBe(183);
    expect(SCHEMA_CLASSES.map((c) => MANIFEST.classes[c].length)).toEqual([2, 1, 173, 7]);
    expect(MANIFEST.frozen_through_migration).toBe(148);
    expect(Object.keys(MANIFEST.frozen_migrations)).toHaveLength(REAL.length);
    for (const ex of MANIFEST.exceptions) expect(RULE_IDS.has(ex.rule), ex.rule).toBe(true);
    expect(new Set(RULES.map((r) => r.id)).size).toBe(RULES.length);
  });

  const mutants: Array<[string, (m: Draft) => void, RegExp]> = [
    ["klasseliste ikke sortert", (m) => m.classes["ORG_OWNED"]?.reverse(), /not_sorted:ORG_OWNED/],
    ["tabell i to klasser", (m) => m.classes["GLOBAL"]?.push("tenants"), /in_two_classes:tenants/],
    ["ukjent klassenøkkel", (m) => (m.classes["SECRET"] = []), /unknown_class:SECRET/],
    ["manglende klasseliste", (m) => delete m.classes["PLATFORM"], /class_list_missing:PLATFORM/],
    ["ugyldig versjon", (m) => (m.version = 2), /version_unsupported/],
    ["ugyldig frozen_through", (m) => (m.frozen_through_migration = 0), /frozen_through_invalid/],
    ["ugyldig frossen filnavn", (m) => (m.frozen_migrations["bad.sql"] = "0".repeat(64)), /frozen_file_name_invalid:bad.sql/],
    ["ugyldig sjekksum", (m) => (m.frozen_migrations["001_identity.sql"] = "xyz"), /frozen_checksum_invalid:001_identity.sql/],
    ["frossen fil over cut", (m) => (m.frozen_migrations["200_x.sql"] = "0".repeat(64)), /frozen_file_above_cut:200_x.sql/],
    ["bootstrap-tabell uten klasse", (m) => m.bootstrap_tables.push("ghost"), /bootstrap_table_not_classified:ghost/],
    ["notat for ukjent tabell", (m) => (m.class_notes["ghost"] = "Notat om en tabell som ikke finnes"), /class_note_for_unknown_table:ghost/],
    ["for kort notat", (m) => (m.class_notes["people"] = "kort"), /class_note_too_short:people/],
    ["unntak med ukjent regel", (m) => m.exceptions.push({ rule: "no_such_rule", table: "tenants", reason: "En gyldig lang begrunnelse" }), /exception_unknown_rule:no_such_rule/],
    ["unntak for struktur-regel (kan aldri ha unntak)", (m) => m.exceptions.push({ rule: "unclassified_table", table: "tenants", reason: "En gyldig lang begrunnelse" }), /exception_unknown_rule:unclassified_table/],
    ["unntak for ukjent tabell", (m) => m.exceptions.push({ rule: "tenant_index_missing", table: "ghost", reason: "En gyldig lang begrunnelse" }), /exception_unknown_table:ghost/],
    ["unntak uten begrunnelse", (m) => m.exceptions.push({ rule: "tenant_index_missing", table: "tenants", reason: "kort" }), /exception_reason_missing/],
    ["duplisert unntak", (m) => m.exceptions.push(m.exceptions[0] as Draft["exceptions"][number]), /exception_duplicate/],
    ["unntak over totaltak (baseline vokser)", (m) => m.exceptions.push({ rule: "tenant_index_missing", table: "tenants", reason: "En gyldig lang begrunnelse" }), /exceptions_above_ceiling/],
    ["unntak over regeltak (baseline vokser)", (m) => {
      m.exception_ceiling.total += 1;
      m.exceptions.push({ rule: "tenant_index_missing", table: "tenants", reason: "En gyldig lang begrunnelse" });
    }, /exceptions_above_rule_ceiling:tenant_index_missing/],
    ["ugyldig definer-signatur", (m) => m.definer_allowlist.push({ signature: "Foo(text)", reason: "En gyldig lang begrunnelse" }), /definer_signature_invalid/],
    ["definer uten begrunnelse", (m) => m.definer_allowlist.push({ signature: "foo(text)", reason: "kort" }), /definer_reason_missing/],
    ["definer_access for en ukjent tabell", (m) => (m.definer_access["ghost"] = { reason: "En gyldig lang begrunnelse", privileges: ["DELETE"], policies: [] }), /definer_access_unknown_table:ghost/],
    ["definer_access uten begrunnelse", (m) => (m.definer_access["tasks"] = { ...(m.definer_access["tasks"] as Draft["definer_access"][string]), reason: "kort" }), /definer_access_reason_missing:tasks/],
    ["definer_access tom oppføring", (m) => (m.definer_access["tasks"] = { reason: "En gyldig lang begrunnelse", privileges: [], policies: [] }), /definer_access_empty:tasks/],
    ["definer_access ikke sortert", (m) => m.definer_access["tasks"]?.privileges.reverse(), /definer_access_not_sorted_unique:tasks.privileges/],
    ["definer_access med duplikat", (m) => m.definer_access["approvals"]?.privileges.push("DELETE"), /definer_access_not_sorted_unique:approvals.privileges/],
    ["runtime_parent_allowlist: ugyldig rollenavn", (m) => m.runtime_parent_allowlist.push({ role: "Bad Role", reason: "En gyldig lang begrunnelse" }), /runtime_parent_role_invalid:Bad Role/],
    ["runtime_parent_allowlist: uten begrunnelse", (m) => m.runtime_parent_allowlist.push({ role: "some_role", reason: "kort" }), /runtime_parent_reason_missing:some_role/],
    ["runtime_parent_allowlist: duplikat", (m) => m.runtime_parent_allowlist.push({ role: "some_role", reason: "En gyldig lang begrunnelse" }, { role: "some_role", reason: "En gyldig lang begrunnelse" }), /runtime_parent_duplicate:some_role/],
    ["isolation_read_exceptions: tabell som ikke er ORG_OWNED", (m) => m.isolation_read_exceptions.push({ table: "people", reason: "En gyldig lang begrunnelse" }), /read_exception_not_org_owned:people/],
    ["isolation_read_exceptions: ukjent tabell", (m) => m.isolation_read_exceptions.push({ table: "ghost", reason: "En gyldig lang begrunnelse" }), /read_exception_not_org_owned:ghost/],
    ["isolation_read_exceptions: uten begrunnelse", (m) => m.isolation_read_exceptions.push({ table: "tenants", reason: "kort" }), /read_exception_reason_missing:tenants/],
    ["isolation_read_exceptions: duplikat", (m) => m.isolation_read_exceptions.push({ table: "tenants", reason: "En gyldig lang begrunnelse" }, { table: "tenants", reason: "En gyldig lang begrunnelse" }), /read_exception_duplicate:tenants/]
  ];
  for (const [name, change, expected] of mutants) {
    it(`manifest-mutant avvises: ${name}`, () => {
      const problems = validateManifest(mutated(change), EXCEPTION_ELIGIBLE_RULES);
      expect(problems.join("\n")).toMatch(expected);
    });
  }

  it("manifestShapeProblems: hver påkrevde nøkkel som mangler gir `manifest_shape:<nøkkel>` (klar melding i stedet for en TypeError langt inne i analysen); også fra validateManifest", () => {
    const keys = [
      "version",
      "frozen_through_migration",
      "frozen_migrations",
      "bootstrap_tables",
      "classes",
      "class_notes",
      "definer_allowlist",
      "runtime_parent_allowlist",
      "isolation_read_exceptions",
      "definer_access",
      "exceptions",
      "exception_ceiling"
    ];
    expect(manifestShapeProblems(MANIFEST)).toEqual([]);
    for (const key of keys) {
      const broken = JSON.parse(JSON.stringify(MANIFEST)) as Record<string, unknown>;
      delete broken[key];
      expect(manifestShapeProblems(broken), key).toEqual([expect.stringContaining(`manifest_shape:${key}:`)]);
      expect(validateManifest(broken as unknown as Manifest, EXCEPTION_ELIGIBLE_RULES), key).toEqual([expect.stringContaining(`manifest_shape:${key}:`)]);
    }
    expect(manifestShapeProblems(null)).toEqual(["manifest_shape:rot: forventet et JSON-objekt"]);
    expect(manifestShapeProblems([])).toEqual(["manifest_shape:rot: forventet et JSON-objekt"]);
  });

  it("manifestShapeProblems: feil ELEMENTTYPE inni en nøkkel avvises (ikke bare manglende nøkler)", () => {
    const bad = (change: (m: Record<string, unknown>) => void): string[] => {
      const copy = JSON.parse(JSON.stringify(MANIFEST)) as Record<string, unknown>;
      change(copy);
      return manifestShapeProblems(copy);
    };
    expect(bad((m) => (m["isolation_read_exceptions"] = [{ table: 1, reason: "x" }]))).toEqual([expect.stringContaining("manifest_shape:isolation_read_exceptions:")]);
    expect(bad((m) => (m["runtime_parent_allowlist"] = [{ role: "r" }]))).toEqual([expect.stringContaining("manifest_shape:runtime_parent_allowlist:")]);
    expect(bad((m) => (m["definer_access"] = { tasks: { reason: "x", privileges: "DELETE", policies: [] } }))).toEqual([expect.stringContaining("manifest_shape:definer_access:")]);
    expect(bad((m) => (m["exceptions"] = [{ rule: "r", table: "t" }]))).toEqual([expect.stringContaining("manifest_shape:exceptions:")]);
    expect(bad((m) => (m["exception_ceiling"] = { total: "29", per_rule: {} }))).toEqual([expect.stringContaining("manifest_shape:exception_ceiling:")]);
    expect(bad((m) => (m["classes"] = { ORG_OWNED: "tenants" }))).toEqual([expect.stringContaining("manifest_shape:classes:")]);
    expect(bad((m) => (m["frozen_migrations"] = { "001_a.sql": 1 }))).toEqual([expect.stringContaining("manifest_shape:frozen_migrations:")]);
  });
});

describe("F: statisk analyse av de EKTE migrasjonsfilene", () => {
  it("ingen brudd; statisk tabellsett = baseline (183 tabeller, inkl. migratorens egen schema_migrations)", () => {
    const a = analyzeMigrations(REAL, MANIFEST);
    expect(a.violations).toEqual([]);
    expect([...a.tables.keys()].sort()).toEqual([...baselineTables(MANIFEST)].sort());
    expect(a.tables.get("schema_migrations")?.file).toBe("(migrator)");
    expect(REAL.length).toBe(121);
  });

  it("ALLE ekte migrasjonsfiler, også de etter fryseskillet (f.eks. 149 fra WP-S1), består linten: en ny ekte migrasjon uten klasse/direktiv feiler HER", () => {
    expect(ALL_REAL.length).toBeGreaterThanOrEqual(REAL.length);
    expect(analyzeMigrations(ALL_REAL, MANIFEST).violations).toEqual([]);
    const names = ALL_REAL.map((f) => f.name);
    expect(new Set(names.map((n) => n.slice(0, 3))).size, "unike migrasjonsprefikser").toBe(names.length);
  });

  it("sjekksummen er den samme som migratorens (migrationChecksum), også med CRLF", () => {
    for (const f of REAL) expect(checksumOf(f.sql), f.name).toBe(migrationChecksum(f.sql));
    expect(checksumOf("a\r\nb")).toBe(migrationChecksum("a\nb"));
  });

  it("ingen frossen fil har direktiver (kun nye filer annoteres)", () => {
    for (const f of analyzeMigrations(REAL, MANIFEST).files) {
      expect(f.classDirectives, f.name).toEqual([]);
      expect(f.definerDirectives, f.name).toEqual([]);
    }
  });
});

describe("G: statiske mutanter - en NY migrasjon (eller manifestendring) som MÅ feile", () => {
  it("kontroll: ny tabell MED direktiv er grønn", () => {
    expect(analyse(withNew(NEW("-- jarvis-class: probe_one ORG_OWNED\nCREATE TABLE probe_one (id text PRIMARY KEY, tenant_id text NOT NULL);")))).toEqual([]);
  });

  it("ny tabell uten klasse => unclassified_table med fil:linje og forslag", () => {
    const v = analyse(withNew(NEW("CREATE TABLE probe_one (id text PRIMARY KEY);")));
    expect(ruleSet(v)).toEqual(["unclassified_table"]);
    expect(v[0]?.message).toContain("900_mc8a_probe.sql:1");
    expect(v[0]?.message).toContain("jarvis-class: probe_one");
  });

  it("to tabeller, kun én annotert => nøyaktig den andre feiler", () => {
    const v = analyse(withNew(NEW("-- jarvis-class: probe_a GLOBAL\nCREATE TABLE probe_a (id text);\nCREATE TABLE probe_b (id text);")));
    expect(v.map((x) => `${x.rule}:${x.table}`)).toEqual(["unclassified_table:probe_b"]);
  });

  it("annotasjon for en tabell migrasjonen ikke oppretter => annotation_unknown_table", () => {
    expect(ruleSet(analyse(withNew(NEW("-- jarvis-class: ghost ORG_OWNED\nSELECT 1;"))))).toEqual(["annotation_unknown_table"]);
  });

  it("to klasser for samme tabell (samme fil og på tvers av filer) => class_declared_twice", () => {
    expect(ruleSet(analyse(withNew(NEW("-- jarvis-class: probe_a GLOBAL\n-- jarvis-class: probe_a ORG_OWNED\nCREATE TABLE probe_a (id text);"))))).toEqual(["class_declared_twice"]);
    const v = analyse(withNew(NEW("-- jarvis-class: probe_a GLOBAL\nCREATE TABLE probe_a (id text);"), NEW("-- jarvis-class: probe_a GLOBAL\nSELECT 1;", "150_mc8a_probe2.sql")));
    expect(ruleSet(v)).toContain("class_declared_twice");
  });

  it("omklassifisering av en frossen tabell via annotasjon => annotation_for_frozen_table", () => {
    expect(ruleSet(analyse(withNew(NEW("-- jarvis-class: tenants GLOBAL\nSELECT 1;"))))).toEqual(["annotation_for_frozen_table"]);
  });

  it("direktiv som ikke følger grammatikken => directive_malformed (aldri stille ignorert), og tabellen står uklassifisert", () => {
    const v = analyse(withNew(NEW("-- jarvis-class: probe_a org_owned\nCREATE TABLE probe_a (id text);")));
    expect(ruleSet(v)).toEqual(["directive_malformed", "unclassified_table"]);
  });

  it("en frossen migrasjon som endres => frozen_migration_changed (kun innholdet teller, ikke CRLF)", () => {
    const files = REAL.map((f) => (f.name === "005_rls.sql" ? { ...f, sql: `${f.sql}\n-- sniket inn` } : f));
    expect(analyse(files).map((x) => `${x.rule}:${x.detail}`)).toEqual(["frozen_migration_changed:005_rls.sql"]);
    expect(analyse(REAL.map((f) => (f.name === "005_rls.sql" ? { ...f, sql: f.sql.replace(/\n/g, "\r\n") } : f)))).toEqual([]);
  });

  it("grensen går ved 148: filen 148 er frossen (endring avvises), en NY fil over grensen trenger ikke stå i manifestet", () => {
    const edited = REAL.map((f) => (f.name === "148_situation_autonomy_scope.sql" ? { ...f, sql: `${f.sql}\n-- sniket inn` } : f));
    expect(analyse(edited).map((x) => `${x.rule}:${x.detail}`)).toEqual(["frozen_migration_changed:148_situation_autonomy_scope.sql"]);
    expect(analyse(withNew(NEW("SELECT 1;", "900_boundary.sql")))).toEqual([]);
  });

  it("baseline som mangler en frossen tabell => unclassified_table (klassen kan ikke bare fjernes fra manifestet)", () => {
    const v = analyse(REAL, mutated((m) => (m.classes["ORG_OWNED"] = (m.classes["ORG_OWNED"] ?? []).filter((t) => t !== "tenants"))));
    expect(v.map((x) => `${x.rule}:${x.table}`)).toEqual(["unclassified_table:tenants"]);
  });

  it("en frossen migrasjon som fjernes => frozen_migration_missing", () => {
    const v = analyse(REAL.filter((f) => f.name !== "100_finance_reconciliation.sql"));
    expect(v.map((x) => `${x.rule}:${x.detail}`)).toContain("frozen_migration_missing:100_finance_reconciliation.sql");
  });

  it("en fil som settes inn i den frosne nummerrekken (≤ 148) => frozen_migration_added", () => {
    expect(ruleSet(analyse(withNew(NEW("SELECT 1;", "095_late_insert.sql"))))).toEqual(["frozen_migration_added"]);
  });

  it("filnavn som ikke følger NNN_navn.sql => migration_file_name_invalid", () => {
    expect(ruleSet(analyse(withNew(NEW("SELECT 1;", "150-feil-navn.sql"))))).toEqual(["migration_file_name_invalid"]);
  });

  it("baseline som vokser (en tabell fra en NY migrasjon føres inn i manifestet) => baseline_grew", () => {
    const grown = mutated((m) => m.classes["ORG_OWNED"]?.push("probe_a"));
    const v = analyse(withNew(NEW("-- jarvis-class: probe_a ORG_OWNED\nCREATE TABLE probe_a (id text, tenant_id text NOT NULL);")), grown);
    expect(v.map((x) => `${x.rule}:${x.table}`)).toContain("baseline_grew:probe_a");
  });

  it("baseline med en tabell som ikke finnes => baseline_stale_table; en droppet baseline-tabell likeså", () => {
    expect(analyse(REAL, mutated((m) => m.classes["GLOBAL"]?.push("ghost"))).map((x) => `${x.rule}:${x.table}`)).toEqual(["baseline_stale_table:ghost"]);
    const dropped = analyse(withNew(NEW("DROP TABLE situation_domain_pauses;")));
    expect(dropped.map((x) => `${x.rule}:${x.table}`)).toEqual(["baseline_stale_table:situation_domain_pauses"]);
  });

  it("migratorens egen tabell: uten bootstrap_tables i manifestet finnes schema_migrations ikke statisk", () => {
    const v = analyse(REAL, mutated((m) => (m.bootstrap_tables = [])));
    expect(v.map((x) => `${x.rule}:${x.table}`)).toEqual(["baseline_stale_table:schema_migrations"]);
  });

  it("ustøttet DDL i en ny migrasjon => unsupported_ddl (RENAME, VIEW, SCHEMA, annet skjema, sitert navn)", () => {
    for (const sql of [
      "ALTER TABLE tenants RENAME TO orgs;",
      "CREATE VIEW v AS SELECT 1;",
      "CREATE MATERIALIZED VIEW v AS SELECT 1;",
      "CREATE SCHEMA other;",
      "-- jarvis-class: t ORG_OWNED\nCREATE TABLE other.t (id text);",
      '-- jarvis-class: "T" ORG_OWNED\nCREATE TABLE "T" (id text);'
    ]) {
      expect(ruleSet(analyse(withNew(NEW(sql)))), sql).toContain("unsupported_ddl");
    }
  });

  it("CREATE TABLE bygd med EXECUTE i en DO-blokk => dynamic_create_table", () => {
    const sql = "DO $$\nDECLARE t text;\nBEGIN\n  FOREACH t IN ARRAY ARRAY['a'] LOOP\n    EXECUTE format('CREATE TABLE %I (id int)', t);\n  END LOOP;\nEND\n$$;";
    expect(ruleSet(analyse(withNew(NEW(sql))))).toEqual(["dynamic_create_table"]);
  });

  it("DEFINER-funksjon uten direktiv => definer_directive_missing; med direktiv grønn; direktiv uten funksjon => definer_directive_unknown", () => {
    const fn = "CREATE FUNCTION probe_fn(a text) RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$ SELECT 1 $$;";
    expect(ruleSet(analyse(withNew(NEW(fn))))).toEqual(["definer_directive_missing"]);
    expect(analyse(withNew(NEW(`-- jarvis-definer: probe_fn(text) reason="Smal katalogfunksjon uten tenant-kontekst"\n${fn}`)))).toEqual([]);
    expect(ruleSet(analyse(withNew(NEW('-- jarvis-definer: probe_fn(text) reason="Smal katalogfunksjon uten tenant-kontekst"\nSELECT 1;'))))).toEqual(["definer_directive_unknown"]);
  });

  it("CREATE OR REPLACE av en allerede allowlistet DEFINER-funksjon trenger ikke nytt direktiv", () => {
    const sql = "CREATE OR REPLACE FUNCTION claim_next_task(a text, b integer, c text[]) RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;";
    expect(analyse(withNew(NEW(sql)))).toEqual([]);
  });
});

describe("I: L2/M5 - statiske hull som tidligere kun katalogsjekken (full modus) fanget (fiks-runde 1)", () => {
  /** Baksnarvei bygd dynamisk: Write-verktøyet dekoder escape-sekvenser, så tegnet bygges her. */
  const BS = String.fromCharCode(92);
  const events = (sql: string): string[] => analyseSql(sql).events.map((e) => `${e.op}:${e.table.schema ?? ""}.${e.table.name}${e.table.quoted ? "(q)" : ""}`);
  const dynamic = (body: string): number[] => analyseSql(`DO $$\nBEGIN\n${body}\nEND\n$$;`).dynamicCreates;
  const rules = (sql: string, name = "900_mc8a_probe.sql"): string[] => ruleSet(analyse(withNew(NEW(sql, name))));
  const definerNames = (sql: string): string[] => analyseSql(sql).definerFunctions.map((f) => f.name);

  it("SS01 E-streng med liten e: backslash-escape (\\') holder strengen åpen, så ; og -- inni deler/kommenterer ikke", () => {
    const sql = `SELECT e'it${BS}'s; -- x'; SELECT 2;`;
    expect(splitStatements(scanSql(sql))).toHaveLength(2);
    expect(scanSql(sql).comments).toEqual([]);
    expect(splitStatements(scanSql(`SELECT E'it${BS}'s; -- x'; SELECT 2;`))).toHaveLength(2);
  });

  it("SS02 typet literal (date'..') er IKKE en E-streng: en ende-escape i den skal ikke holde strengen åpen", () => {
    expect(events(`SELECT date'a${BS}'; CREATE TABLE after_t (x int);`)).toEqual(["create:.after_t"]);
    // ... mens en ekte E-streng (e/E alene foran anførselstegnet) tolkes med backslash-escape
    expect(events(`SELECT e'a${BS}'; CREATE TABLE hidden_t (x int)'; CREATE TABLE after_e (y int);`)).toEqual(["create:.after_e"]);
  });

  it("SS07 dynamisk CREATE UNLOGGED/TEMP/GLOBAL TEMPORARY TABLE i EXECUTE oppdages (ikke bare vanlig CREATE TABLE)", () => {
    expect(dynamic(`EXECUTE format('CREATE UNLOGGED TABLE %I (id int)', 'x');`)).toHaveLength(1);
    expect(dynamic(`EXECUTE format('CREATE TEMP TABLE %I (id int)', 'x');`)).toHaveLength(1);
    expect(dynamic(`EXECUTE format('CREATE GLOBAL TEMPORARY TABLE %I (id int)', 'x');`)).toHaveLength(1);
    expect(dynamic(`EXECUTE format('CREATE TABLE %I (id int)', 'x');`)).toHaveLength(1);
    // ingen falsk positiv for DDL som ikke lager tabeller, eller for tekst i en kommentar
    expect(dynamic(`EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', 'x');\n-- CREATE TABLE in_comment (x int)`)).toEqual([]);
    expect(dynamic(`EXECUTE format('CREATE INDEX %I ON t (a)', 'x');`)).toEqual([]);
  });

  it("L2 E'CREATE\\nTABLE': escape-sekvenser (\\n, \\t, \\x20, \\040, \\u0020) og || mellom bokstaver skjuler ikke en dynamisk CREATE TABLE", () => {
    expect(dynamic(`EXECUTE E'CREATE${BS}nTABLE foo (id int)';`)).toHaveLength(1);
    expect(dynamic(`EXECUTE E'CREATE${BS}tTABLE foo (id int)';`)).toHaveLength(1);
    expect(dynamic(`EXECUTE E'CREATE${BS}x20TABLE foo (id int)';`)).toHaveLength(1);
    expect(dynamic(`EXECUTE E'CREATE${BS}040TABLE foo (id int)';`)).toHaveLength(1);
    expect(dynamic(`EXECUTE E'CREATE${BS}u0020TABLE foo (id int)';`)).toHaveLength(1);
    expect(dynamic(`EXECUTE 'CREATE ' || 'TABLE foo (id int)';`)).toHaveLength(1);
    expect(dynamic(`EXECUTE E'CREATE ' || E'UNLOGGED ' || 'TABLE foo (id int)';`)).toHaveLength(1);
    expect(rules(`DO $$\nBEGIN\n  EXECUTE E'CREATE${BS}nTABLE foo (id int)';\nEND\n$$;`)).toEqual(["dynamic_create_table"]);
    // en backslash-n i en tekst uten CREATE TABLE er ufarlig
    expect(dynamic(`RAISE NOTICE E'hei${BS}nverden';`)).toEqual([]);
  });

  it("SS09 SECURITY DEFINER med flere mellomrom, tab eller linjeskift mellom ordene gjenkjennes", () => {
    for (const between of ["  ", "\t", "\n", " \n  "]) {
      const sql = `CREATE FUNCTION spaced() RETURNS int LANGUAGE sql SECURITY${between}DEFINER AS $$ SELECT 1 $$`;
      expect(definerNames(sql), JSON.stringify(between)).toEqual(["spaced"]);
    }
    expect(definerNames("CREATE FUNCTION inv() RETURNS int LANGUAGE sql SECURITY  INVOKER AS $$ SELECT 1 $$")).toEqual([]);
  });

  it('L2 "a;b": ; i et sitert navn deler ikke setningen; tabellen er sitert og avvises (unsupported_ddl), og neste tabell uten klasse oppdages', () => {
    expect(splitStatements(scanSql('CREATE TABLE "a;b" (x int); CREATE TABLE c (y int)'))).toHaveLength(2);
    const found = events('CREATE TABLE "a;b" (x int); CREATE TABLE c (y int)');
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/^create:\.a.b\(q\)$/);
    expect(found[1]).toBe("create:.c");
    const v = analyse(withNew(NEW('CREATE TABLE "a;b" (x int);\nCREATE TABLE after_q (y int);')));
    expect(ruleSet(v)).toEqual(["unclassified_table", "unsupported_ddl"]);
    expect(v.find((x) => x.rule === "unclassified_table")?.table).toBe("after_q");
  });

  it("L2 `public . x RENAME`: mellomrom rundt punktum, ONLY/*, sitert skjema og SET SCHEMA hindrer ikke at RENAME/SET SCHEMA flagges", () => {
    for (const sql of [
      "ALTER TABLE public . x RENAME TO y",
      "ALTER TABLE ONLY public . x RENAME TO y",
      'ALTER TABLE "public" . "x" RENAME TO y',
      "ALTER TABLE IF EXISTS public\n  .\n  x RENAME TO y",
      "ALTER TABLE x * RENAME TO y",
      "ALTER TABLE public . x SET SCHEMA other",
      "ALTER TABLE ONLY public . x SET SCHEMA other"
    ]) {
      expect(analyseSql(sql).unsupported, sql).toHaveLength(1);
    }
    expect(analyseSql("ALTER TABLE public . x RENAME COLUMN a TO b").unsupported).toEqual([]);
    expect(analyseSql("ALTER TABLE public . x RENAME CONSTRAINT a TO b").unsupported).toEqual([]);
  });

  it("L2 ikke-ASCII tabellnavn: navnet kuttes ikke ved første ikke-ASCII-tegn, og tabellen avvises som ikke-snake_case (unsupported_ddl)", () => {
    const created = analyseSql("CREATE TABLE tåble (id int)").events;
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ op: "create", table: { name: "tåble", quoted: true } });
    expect(rules("-- jarvis-class: tåble ORG_OWNED\nCREATE TABLE tåble (id int, tenant_id text);")).toContain("unsupported_ddl");
    expect(events("CREATE TABLE ordinær_t (id int)")[0]).toContain("ordinær_t");
  });

  it("L2 CREATE PROCEDURE ... SECURITY DEFINER gjenkjennes som en DEFINER-rutine, og direktivet kan skrives for den", () => {
    const proc = "CREATE PROCEDURE mut_proc(a text) LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$ SELECT 1 $$;";
    expect(definerNames(proc)).toEqual(["mut_proc"]);
    expect(rules(proc)).toEqual(["definer_directive_missing"]);
    expect(analyse(withNew(NEW(`-- jarvis-definer: mut_proc(text) reason="Smal prosedyre uten tenant-kontekst, gjennomgått"\n${proc}`)))).toEqual([]);
    expect(definerNames("CREATE OR REPLACE PROCEDURE plain_proc() LANGUAGE sql AS $$ SELECT 1 $$;")).toEqual([]);
  });

  it("L2 ALTER FUNCTION/PROCEDURE/ROUTINE ... SECURITY DEFINER gjør en eksisterende rutine til DEFINER uten CREATE: krever direktiv", () => {
    expect(definerNames("ALTER FUNCTION some_fn(text) SECURITY DEFINER")).toEqual(["some_fn"]);
    expect(definerNames("ALTER PROCEDURE some_proc() SECURITY DEFINER")).toEqual(["some_proc"]);
    expect(definerNames("ALTER ROUTINE public.some_r(integer) EXTERNAL SECURITY DEFINER")).toEqual(["some_r"]);
    expect(definerNames("ALTER FUNCTION some_fn(text) SECURITY INVOKER")).toEqual([]);
    expect(definerNames("ALTER FUNCTION some_fn(text) OWNER TO jarvis_definer")).toEqual([]);
    expect(rules("ALTER FUNCTION some_fn(text) SECURITY DEFINER;")).toEqual(["definer_directive_missing"]);
    expect(analyse(withNew(NEW('-- jarvis-definer: some_fn(text) reason="Gjort DEFINER fordi funksjonen må lese på tvers, gjennomgått"\nALTER FUNCTION some_fn(text) SECURITY DEFINER;')))).toEqual([]);
  });

  it("L2 signaturnormalisering: argumentnavn, modus, DEFAULT, aliaser og typemodifikatorer fjernes (Postgres' kanoniske regprocedure-tekst); OUT-argumenter er ikke en del av identiteten", () => {
    const sig = (args: string): string | null => analyseSql(`CREATE FUNCTION f(${args}) RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$`).definerFunctions[0]?.signature ?? null;
    expect(sig("")).toBe("f()");
    expect(sig("a text, b int")).toBe("f(text,integer)");
    expect(sig("IN a text, OUT b int")).toBe("f(text)");
    expect(sig("INOUT a text, OUT b text, OUT c int")).toBe("f(text)");
    expect(sig("VARIADIC a int[]")).toBe("f(integer[])");
    expect(sig("a double precision, b timestamp with time zone, c character varying(10), d varchar, e timestamptz")).toBe("f(double precision,timestamp with time zone,character varying,character varying,timestamp with time zone)");
    expect(sig("double precision, text")).toBe("f(double precision,text)");
    expect(sig("a numeric(10,2), b text[] DEFAULT ARRAY['x','y'], c int = 5")).toBe("f(numeric,text[],integer)");
    expect(sig("a public.my_type, b pg_catalog.text")).toBe("f(my_type,text)");
    expect(sig("a text [], b int4[3]")).toBe("f(text[],integer[])");
    expect(sig("a bool, b float8, c float4, d int2, e int8, f decimal, g char, h timestamp, i time, j bpchar")).toBe(
      "f(boolean,double precision,real,smallint,bigint,numeric,character,timestamp without time zone,time without time zone,character)"
    );
    expect(sig("a text DEFAULT 'x'")).toBe("f(text)");
  });

  it("L2 overload av et allowlistet navn: en NY signatur med samme navn krever eget direktiv (sjekker signaturen, ikke bare navnet); aliaser og argumentnavn normaliseres", () => {
    const overload = "CREATE FUNCTION claim_next_task(a integer) RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;";
    expect(rules(overload)).toEqual(["definer_directive_missing"]);
    const sameArity = "CREATE FUNCTION claim_next_task(a text, b integer, c text) RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;";
    expect(rules(sameArity)).toEqual(["definer_directive_missing"]);
    // den EKSAKTE allowlistede signaturen (med argumentnavn og aliaser int/varchar-stil) trenger ikke nytt direktiv
    expect(analyse(withNew(NEW("CREATE OR REPLACE FUNCTION claim_next_task(w text, ttl int, profiles text[]) RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;")))).toEqual([]);
    expect(analyse(withNew(NEW("CREATE OR REPLACE FUNCTION claim_next_task(IN w text, ttl int4 DEFAULT 30, profiles text[] DEFAULT '{}') RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;")))).toEqual([]);
    // et direktiv for en annen signatur enn funksjonen har: direktivet er «ukjent» (peker på en funksjon filen ikke lager) og funksjonen står uten direktiv
    const mismatch = `-- jarvis-definer: mut_two(text) reason="Gyldig lang begrunnelse for testen"\nCREATE FUNCTION mut_two(a text, b integer) RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;`;
    expect(rules(mismatch)).toEqual(["definer_directive_missing", "definer_directive_unknown"]);
    const exact = `-- jarvis-definer: mut_two(text,integer) reason="Gyldig lang begrunnelse for testen"\nCREATE FUNCTION mut_two(a text, b int) RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;`;
    expect(analyse(withNew(NEW(exact)))).toEqual([]);
  });
});

describe("H: CLI (statisk modus) - `pnpm check:schema-classes --static`", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, ["--experimental-transform-types", "--no-warnings", SCRIPT, ...args], { cwd: REPO_ROOT, encoding: "utf8", timeout: 120_000 });

  it("exit 0 og oppsummering mot de ekte filene", () => {
    const r = run("--static");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("modus: static");
    expect(r.stdout).toContain("GLOBAL=2 USER_OWNED=1 ORG_OWNED=173 PLATFORM=7 (sum 183)");
    expect(r.stdout).toContain("schemaklassifisering OK");
  });

  it("exit 1 med regel-ID og fil:linje når en ny migrasjon mangler klasse (kopi av mappen + én ny fil)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-mc8a-cli-"));
    for (const f of REAL) await writeFile(join(dir, f.name), f.sql);
    await writeFile(join(dir, "900_cli_probe.sql"), "CREATE TABLE cli_probe (id text PRIMARY KEY);\n");
    const r = run("--static", "--migrations-dir", dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("[unclassified_table] cli_probe");
    expect(r.stderr).toContain("900_cli_probe.sql:1");
    const json = run("--static", "--json", "--migrations-dir", dir);
    expect(json.status).toBe(1);
    expect((JSON.parse(json.stdout) as { failures: Array<{ rule: string }> }).failures.map((f) => f.rule)).toEqual(["unclassified_table"]);
  });

  it("exit 2 på et ukjent argument", () => {
    const r = run("--no-such-flag");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("ukjent argument");
  });
});
