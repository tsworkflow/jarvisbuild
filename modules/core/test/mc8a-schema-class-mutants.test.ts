import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "@jarvis/core";
import {
  DEFAULT_ISOLATION_CONTEXT,
  checkTableIsolation,
  createRuntimeLogin,
  extractCatalog,
  fingerprintRls,
  formatFailures,
  loadManifest,
  markIsolationFixtureDatabase,
  personSettings,
  readMigrationFiles,
  runSchemaClassChecks,
  savepointRunner,
  seedIsolationRows,
  startLeasedEmbeddedPostgres,
  stripForIsolation,
  type Catalog,
  type IsolationEnv,
  type Manifest,
  type MigrationFile,
  type TableIsolationReport,
  type Violation
} from "@jarvis/core/testing";

/**
 * WP-MC8a K6: MUTANTER. Hver mutant er en ekte skjemaendring (DDL i en transaksjon som alltid rulles tilbake - DDL er transaksjonelt i Postgres) som bryter en
 * av isolasjonskontrollene. Linten (`runSchemaClassChecks` mot den STRENGE databasen) MÅ rapportere forventet regel på forventet tabell; for policy-mutantene som
 * åpner for lekkasje MÅ i tillegg atferdsharnisken (savepoint-runner mot fixture-databasen, runtime-rolle) feile. En mutant som ingen av delene fanger er en overlevende.
 *  - del A: mutanter mot det eksisterende skjemaet (FORCE, WITH CHECK, true-policyer, FK/indeks/NOT NULL, GRANT, eier, roller, DEFINER, klassebrudd, visning, skjema)
 *  - del B: mutanter som NYE migrasjoner (annotasjon + DDL): ny tabell uten klasse, uten RLS, feil klasse, PLATFORM med GRANT, lekk ny tabell, korrekt ny tabell (kontroll)
 */
const MIGRATIONS_DIR = fileURLToPath(new URL("../src/db/migrations", import.meta.url));
const FILES = readMigrationFiles(MIGRATIONS_DIR);
const MANIFEST = loadManifest();
const CTX = DEFAULT_ISOLATION_CONTEXT;
const LOGIN = "jarvis_mut_app";
const TENANT = "tenant_id = current_setting('jarvis.tenant_id', true)";
const DEFINER_FN = "prune_policy_decisions(integer,integer)";

let stop: (() => Promise<void>) | undefined;
let port = 0;
let adminStrict: pg.Pool;
let adminIso: pg.Pool;
let catalogStrict: Catalog;
let catalogIso: Catalog;

interface Picks {
  /** ORG_OWNED-tabell med alle fire rettigheter, tenant_id utenfor primærnøkkelen og en direkte FK til tenants. */
  table: string;
  policy: string;
  fk: string;
  /** Tabell der en vanlig (ikke-PK) indeks er den ENESTE tenant-ledende. */
  indexTable: string;
  index: string;
}
let pick: Picks;

const open = (database: string, user = "postgres", password = "pw"): pg.Pool => {
  const pool = new pg.Pool({ host: "127.0.0.1", port, database, user, password });
  pool.on("error", () => undefined);
  return pool;
};

async function inTx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    return await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    c.release();
  }
}

/** Som `inTx`, men på en NY tilkobling: GUC-en `jarvis.tenant_id` er da aldri satt (NULL, ikke ''), som på en fersk produksjonstilkobling (fiks-runde 1, L7). */
async function inFreshTx<T>(database: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ host: "127.0.0.1", port, database, user: "postgres", password: "pw" });
  c.on("error", () => undefined);
  await c.connect();
  try {
    await c.query("BEGIN");
    return await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
}

const has = (failures: readonly Violation[], rule: string, table?: string | null): boolean => failures.some((f) => f.rule === rule && (table === undefined || f.table === table));

function choose(catalog: Catalog): Picks {
  const orgTables = catalog.columns.filter((c) => c.name === "tenant_id").map((c) => c.table);
  const priv = new Map(catalog.tablePrivileges.map((p) => [p.table, p]));
  const primaryCols = (t: string): readonly string[] => catalog.indexes.find((i) => i.table === t && i.primary)?.columns ?? [];
  const table = orgTables
    .filter((t) => t !== "tenants" && t !== "audit_events")
    .sort()
    .find((t) => {
      const p = priv.get(t);
      const fk = catalog.foreignKeys.find((f) => f.table === t && f.columns.length === 1 && f.columns[0] === "tenant_id" && f.refTable === "tenants");
      const pol = catalog.policies.find((x) => x.table === t && x.permissive && x.appliesToRuntime && x.command === "ALL");
      const notNullTenant = catalog.columns.find((c) => c.table === t && c.name === "tenant_id")?.notNull === true;
      // Kun den direkte FK-en forankrer tenant_id (ingen sammensatt FK med tenant_id): ellers er tabellen fortsatt forankret via en forelder når FK-en droppes.
      const soleAnchor = catalog.foreignKeys.filter((f) => f.table === t && f.columns.includes("tenant_id")).length === 1;
      return p?.select === true && p.insert && p.update && p.delete && fk !== undefined && pol !== undefined && notNullTenant && soleAnchor && !primaryCols(t).includes("tenant_id");
    });
  if (table === undefined) throw new Error("mutant_pick_failed:table");
  const policy = (catalog.policies.find((x) => x.table === table && x.permissive && x.appliesToRuntime && x.command === "ALL") as { name: string }).name;
  const fk = (catalog.foreignKeys.find((f) => f.table === table && f.columns.length === 1 && f.columns[0] === "tenant_id" && f.refTable === "tenants") as { name: string }).name;
  const indexed = orgTables
    .sort()
    .map((t) => ({ t, tenantIdx: catalog.indexes.filter((i) => i.table === t && i.valid && !i.partial && !i.hasExpressions && i.method === "btree" && i.columns[0] === "tenant_id") }))
    .find((x) => x.tenantIdx.length === 1 && !x.tenantIdx[0]?.primary && !x.tenantIdx[0]?.unique);
  if (indexed === undefined) throw new Error("mutant_pick_failed:index");
  return { table, policy, fk, indexTable: indexed.t, index: (indexed.tenantIdx[0] as { name: string }).name };
}

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-pg-mc8a-mut-"));
  const leased = await startLeasedEmbeddedPostgres((p) => new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port: p, persistent: false }));
  stop = leased.stop;
  port = leased.port;
  await leased.postgres.createDatabase("jarvis_base");
  const base = open("jarvis_base");
  await runMigrations(base);
  await base.end();
  const maintenance = open("postgres");
  await maintenance.query("CREATE DATABASE jarvis_strict TEMPLATE jarvis_base");
  await maintenance.query("CREATE DATABASE jarvis_iso TEMPLATE jarvis_base");
  await maintenance.end();
  adminStrict = open("jarvis_strict");
  adminIso = open("jarvis_iso");
  await createRuntimeLogin(adminIso, LOGIN, "mut-pw-3");
  await markIsolationFixtureDatabase(adminIso);
  await stripForIsolation(adminIso);
  catalogStrict = await extractCatalog(adminStrict);
  catalogIso = await extractCatalog(adminIso);
  pick = choose(catalogStrict);
  const isoEnv: IsolationEnv = { admin: adminIso, asRuntime: async () => Promise.reject(new Error("unused")), catalog: catalogIso, ctx: CTX };
  await seedIsolationRows(isoEnv, pick.table);
  console.info(`[mc8a-mut] valgt tabell for policy/atferd: ${pick.table} (policy ${pick.policy}, FK ${pick.fk}); indeks-tabell: ${pick.indexTable} (${pick.index}); DEFINER: ${DEFINER_FN}`);
}, 300_000);

afterAll(async () => {
  console.info(`[mc8a-mut] mutanter kjørt: ${results.length} | drept av lint: ${results.filter((r) => r.lint).length} | drept av atferdsharnisken (i tillegg): ${results.filter((r) => r.behavior).length} | overlevende: ${results.filter((r) => !r.lint && !r.behavior).length}`);
  await Promise.all([adminStrict?.end(), adminIso?.end()]);
  await stop?.();
}, 120_000);

const results: Array<{ id: string; lint: boolean; behavior: boolean }> = [];

type Op = "read" | "noContext" | "insert" | "update" | "updateMove" | "delete";
interface Mutant {
  readonly id: string;
  readonly desc: string;
  readonly sql: () => string;
  /** Regler linten MÅ rapportere (tabell og presis detalj valgfritt). */
  readonly lint: ReadonlyArray<{ rule: string; table?: () => string | null; detail?: string; detailIncludes?: string }>;
  /** Atferdsharnisken MÅ feile på disse operasjonene (kun policy-mutanter som er atferdsmessig synlige): kontroll (egen tenant virker ikke) eller lekkasje. */
  readonly behavior?: ReadonlyArray<Op>;
  /** Operasjoner der harnisken MÅ melde en LEKKASJE (angrepet lyktes), ikke bare en feilet kontroll. */
  readonly behaviorLeak?: ReadonlyArray<Op>;
  /** Atferdsmessig ekvivalent (kun lint kan drepe): harnisken skal fortsatt være grønn, og det dokumenteres. */
  readonly behaviorEquivalent?: boolean;
  /** Operasjoner der harnisken MÅ feile med akkurat denne årsaken (f.eks. «avvist av noe annet enn RLS»: et angrep stoppet av en constraint/trigger er IKKE et RLS-bevis). */
  readonly behaviorMsg?: Partial<Record<Op, RegExp>>;
}

const T = (): string => pick.table;
const P = (): string => pick.policy;
const q = (id: string): string => `"${id}"`;

const MUTANTS: Mutant[] = [
  { id: "M01", desc: "FORCE ROW LEVEL SECURITY fjernet (eier omgår RLS)", sql: () => `ALTER TABLE ${q(T())} NO FORCE ROW LEVEL SECURITY`, lint: [{ rule: "rls_not_forced", table: T }], behaviorEquivalent: true },
  { id: "M02", desc: "RLS slått helt av", sql: () => `ALTER TABLE ${q(T())} DISABLE ROW LEVEL SECURITY`, lint: [{ rule: "rls_not_forced", table: T }], behavior: ["read", "noContext", "update", "delete"], behaviorLeak: ["read", "noContext", "update", "delete"] },
  { id: "M03", desc: "policy USING (true) WITH CHECK (true)", sql: () => `ALTER POLICY ${q(P())} ON ${q(T())} USING (true) WITH CHECK (true)`, lint: [{ rule: "policy_scope", table: T }, { rule: "policy_true", table: T }], behavior: ["read", "insert", "update", "delete"], behaviorLeak: ["read", "insert", "update", "delete"] },
  { id: "M04", desc: "WITH CHECK (true) (USING uendret)", sql: () => `ALTER POLICY ${q(P())} ON ${q(T())} WITH CHECK (true)`, lint: [{ rule: "policy_scope", table: T }, { rule: "policy_true", table: T }], behavior: ["insert", "updateMove"], behaviorLeak: ["insert", "updateMove"] },
  { id: "M05", desc: "WITH CHECK fjernet (kun USING; Postgres bruker USING som sjekk)", sql: () => `DROP POLICY ${q(P())} ON ${q(T())}; CREATE POLICY ${q(P())} ON ${q(T())} USING (${TENANT})`, lint: [{ rule: "policy_with_check_missing", table: T }], behaviorEquivalent: true },
  { id: "M06", desc: "policy med `OR true`", sql: () => `ALTER POLICY ${q(P())} ON ${q(T())} USING (${TENANT} OR true) WITH CHECK (${TENANT} OR true)`, lint: [{ rule: "policy_scope", table: T }], behavior: ["read", "insert", "update", "delete"], behaviorLeak: ["read", "insert", "update", "delete"] },
  { id: "M07", desc: "policy leser feil innstilling (jarvis.other)", sql: () => `ALTER POLICY ${q(P())} ON ${q(T())} USING (tenant_id = current_setting('jarvis.other', true)) WITH CHECK (tenant_id = current_setting('jarvis.other', true))`, lint: [{ rule: "policy_scope", table: T }], behavior: ["read", "insert"] },
  { id: "M08", desc: "tenant-policyen droppet (kun RESTRICTIVE igjen: default deny)", sql: () => `DROP POLICY ${q(P())} ON ${q(T())}`, lint: [{ rule: "policy_coverage_missing", table: T }], behavior: ["read", "insert"] },
  { id: "M09", desc: "kun SELECT-policy (INSERT/UPDATE/DELETE uten policy)", sql: () => `DROP POLICY ${q(P())} ON ${q(T())}; CREATE POLICY ${q(P())} ON ${q(T())} FOR SELECT USING (${TENANT})`, lint: [{ rule: "policy_coverage_missing", table: T }], behavior: ["insert", "update", "delete"] },
  {
    id: "M10",
    desc: "delte policyer, INSERT-policy med WITH CHECK (true)",
    sql: () =>
      `DROP POLICY ${q(P())} ON ${q(T())}; CREATE POLICY p_sel ON ${q(T())} FOR SELECT USING (${TENANT}); CREATE POLICY p_upd ON ${q(T())} FOR UPDATE USING (${TENANT}) WITH CHECK (${TENANT}); CREATE POLICY p_del ON ${q(T())} FOR DELETE USING (${TENANT}); CREATE POLICY p_ins ON ${q(T())} FOR INSERT WITH CHECK (true)`,
    lint: [{ rule: "policy_scope", table: T }, { rule: "policy_true", table: T }],
    behavior: ["insert"],
    behaviorLeak: ["insert"]
  },
  { id: "M11", desc: "ekstra PERMISSIVE policy USING (true) for PUBLIC", sql: () => `CREATE POLICY leak ON ${q(T())} USING (true) WITH CHECK (true)`, lint: [{ rule: "policy_true", table: T }, { rule: "policy_scope", table: T }], behavior: ["read", "update", "delete"], behaviorLeak: ["read", "update", "delete"] },
  { id: "M12", desc: "policyen flyttet til en annen rolle (runtime uten policy)", sql: () => `ALTER POLICY ${q(P())} ON ${q(T())} TO jarvis_definer`, lint: [{ rule: "policy_coverage_missing", table: T }], behavior: ["read", "insert"] },
  { id: "M13", desc: "tenant_id gjort nullable", sql: () => `ALTER TABLE ${q(T())} ALTER COLUMN tenant_id DROP NOT NULL`, lint: [{ rule: "tenant_id_nullable", table: T }], behaviorEquivalent: true },
  { id: "M14", desc: "FK fra tenant_id til tenants droppet", sql: () => `ALTER TABLE ${q(T())} DROP CONSTRAINT ${q(pick.fk)}`, lint: [{ rule: "tenant_fk_missing", table: T }] },
  { id: "M15", desc: "tenant-indeksen droppet", sql: () => `DROP INDEX ${q(pick.index)}`, lint: [{ rule: "tenant_index_missing", table: () => pick.indexTable }], behaviorEquivalent: true },
  { id: "M16", desc: "tenant_id-kolonnen droppet fra en ORG_OWNED-tabell", sql: () => `ALTER TABLE ${q(T())} DROP COLUMN tenant_id CASCADE`, lint: [{ rule: "org_no_tenant_id", table: T }] },
  { id: "M17", desc: "TRUNCATE gitt til runtime-rollen (omgår RLS)", sql: () => `GRANT TRUNCATE ON ${q(T())} TO jarvis_app`, lint: [{ rule: "app_dangerous_privilege", table: T }], behaviorEquivalent: true },
  { id: "M18", desc: "REFERENCES gitt til runtime-rollen (eksistensorakel)", sql: () => `GRANT REFERENCES ON ${q(T())} TO jarvis_app`, lint: [{ rule: "app_dangerous_privilege", table: T }], behaviorEquivalent: true },
  { id: "M19", desc: "TRIGGER gitt til runtime-rollen", sql: () => `GRANT TRIGGER ON ${q(T())} TO jarvis_app`, lint: [{ rule: "app_dangerous_privilege", table: T }], behaviorEquivalent: true },
  { id: "M20", desc: "runtime-rollen gjort til tabelleier", sql: () => `ALTER TABLE ${q(T())} OWNER TO jarvis_app`, lint: [{ rule: "owner_is_runtime", table: T }], behaviorEquivalent: true },
  { id: "M21", desc: "runtime-rollen får BYPASSRLS", sql: () => "ALTER ROLE jarvis_app BYPASSRLS", lint: [{ rule: "runtime_role_unsafe", table: () => null }] },
  { id: "M22", desc: "runtime-rollen gjort til superuser", sql: () => "ALTER ROLE jarvis_app SUPERUSER", lint: [{ rule: "runtime_role_unsafe", table: () => null }] },
  { id: "M23", desc: "et medlem av runtime-rollen med BYPASSRLS", sql: () => "CREATE ROLE mut_member NOLOGIN BYPASSRLS; GRANT jarvis_app TO mut_member", lint: [{ rule: "runtime_role_unsafe", table: () => null }] },
  { id: "M24", desc: "runtime-rollen kan opprette objekter i public", sql: () => "GRANT CREATE ON SCHEMA public TO jarvis_app", lint: [{ rule: "runtime_create_in_public", table: () => null }] },
  { id: "M25", desc: "ny SECURITY DEFINER-funksjon utenfor allowlisten", sql: () => "CREATE FUNCTION mut_definer() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$ SELECT 1 $$", lint: [{ rule: "definer_not_allowlisted", table: () => null }] },
  { id: "M26", desc: "allowlistet DEFINER-funksjon eid av en superuser", sql: () => `ALTER FUNCTION ${DEFINER_FN} OWNER TO postgres`, lint: [{ rule: "definer_owner_privileged", table: () => null }] },
  { id: "M27", desc: "allowlistet DEFINER-funksjon uten låst search_path", sql: () => `ALTER FUNCTION ${DEFINER_FN} RESET search_path`, lint: [{ rule: "definer_search_path", table: () => null }] },
  { id: "M28", desc: "allowlistet DEFINER-funksjon med EXECUTE for PUBLIC", sql: () => `GRANT EXECUTE ON FUNCTION ${DEFINER_FN} TO PUBLIC`, lint: [{ rule: "definer_public_execute", table: () => null }] },
  { id: "M29", desc: "allowlisten peker på en funksjon som ikke lenger er DEFINER", sql: () => `ALTER FUNCTION ${DEFINER_FN} SECURITY INVOKER`, lint: [{ rule: "definer_allowlist_stale", table: () => null }] },
  { id: "M30", desc: "PLATFORM-tabell får utvidet GRANT til runtime-rollen (utover baseline-unntaket)", sql: () => "GRANT DELETE ON evolution_change_ledger TO jarvis_app", lint: [{ rule: "platform_app_access", table: () => "evolution_change_ledger" }, { rule: "exception_stale", table: () => "evolution_change_ledger" }] },
  { id: "M31", desc: "GLOBAL-tabell skrivbar for runtime-rollen", sql: () => "GRANT INSERT ON capabilities TO jarvis_app", lint: [{ rule: "global_app_write", table: () => "capabilities" }] },
  { id: "M32", desc: "GLOBAL-tabell får tenant-nyttelast (tenant_id)", sql: () => "ALTER TABLE capabilities ADD COLUMN tenant_id text", lint: [{ rule: "global_tenant_payload", table: () => "capabilities" }] },
  { id: "M33", desc: "USER_OWNED-policy USING (true)", sql: () => "ALTER POLICY people_via_membership ON people USING (true)", lint: [{ rule: "policy_true", table: () => "people" }, { rule: "user_policy_context", table: () => "people" }] },
  { id: "M34", desc: "USER_OWNED-tabell får tenant_id", sql: () => "ALTER TABLE people ADD COLUMN tenant_id text", lint: [{ rule: "user_has_tenant_id", table: () => "people" }] },
  { id: "M35", desc: "visning over en tenant-tabell (RLS-omgåelse)", sql: () => `CREATE VIEW mut_view AS SELECT * FROM ${q(T())}`, lint: [{ rule: "unmanaged_relation", table: () => "mut_view" }] },
  { id: "M36", desc: "tabell i et annet skjema", sql: () => "CREATE SCHEMA mut_schema; CREATE TABLE mut_schema.t1 (a int)", lint: [{ rule: "unmanaged_relation", table: () => "t1" }] },
  { id: "M37", desc: "tabell opprettet utenom migrasjonene", sql: () => "CREATE TABLE mut_direct (id text)", lint: [{ rule: "static_db_mismatch", table: () => null }, { rule: "unclassified_table", table: () => "mut_direct" }] },
  {
    id: "M38",
    desc: "policyer for SELECT/INSERT/UPDATE men INGEN for DELETE",
    sql: () => `DROP POLICY ${q(P())} ON ${q(T())}; CREATE POLICY p_sel ON ${q(T())} FOR SELECT USING (${TENANT}); CREATE POLICY p_ins ON ${q(T())} FOR INSERT WITH CHECK (${TENANT}); CREATE POLICY p_upd ON ${q(T())} FOR UPDATE USING (${TENANT}) WITH CHECK (${TENANT})`,
    lint: [{ rule: "policy_coverage_missing", table: T, detail: "DELETE" }],
    behavior: ["delete"]
  },
  { id: "M39", desc: "GLOBAL-tabell får DELETE for runtime-rollen", sql: () => "GRANT DELETE ON capabilities TO jarvis_app", lint: [{ rule: "global_app_write", table: () => "capabilities", detail: "DELETE" }] },
  { id: "M40", desc: "GLOBAL-tabell får UPDATE for runtime-rollen", sql: () => "GRANT UPDATE ON capabilities TO jarvis_app", lint: [{ rule: "global_app_write", table: () => "capabilities", detail: "UPDATE" }] },
  { id: "M41", desc: "DEFINER-funksjon med search_path uten pg_temp sist", sql: () => `ALTER FUNCTION ${DEFINER_FN} SET search_path = pg_catalog, public`, lint: [{ rule: "definer_search_path", table: () => null }] },
  { id: "M42", desc: "kolonne-REFERENCES (kun én kolonne) gitt til runtime-rollen", sql: () => `GRANT REFERENCES (tenant_id) ON ${q(T())} TO jarvis_app`, lint: [{ rule: "app_dangerous_privilege", table: T, detail: "REFERENCES" }], behaviorEquivalent: true },
  {
    id: "M43",
    desc: "asymmetrisk policy: tenanten 'iso-tenant-b' ser ALT (A->B er tett, B->A lekker)",
    sql: () => `ALTER POLICY ${q(P())} ON ${q(T())} USING (${TENANT} OR current_setting('jarvis.tenant_id', true) = '${CTX.tenantB}') WITH CHECK (${TENANT})`,
    lint: [{ rule: "policy_scope", table: T }],
    behavior: ["read"],
    behaviorLeak: ["read"]
  },
  // --- fiks-runde 1, M1: runtime-rollens FORELDRE (roller den er medlem av; SET ROLE/arv) og skjemaomfattende rolle-/rettighetsmutanter (L9, M5) ---
  { id: "M44", desc: "runtime-rollen gjort til MEDLEM av en BYPASSRLS-rolle (forelder: SET ROLE omgår RLS)", sql: () => "CREATE ROLE mut_bypass_parent NOLOGIN BYPASSRLS; GRANT mut_bypass_parent TO jarvis_app", lint: [{ rule: "runtime_role_unsafe", table: () => null, detail: "parent:mut_bypass_parent:BYPASSRLS" }, { rule: "runtime_parent_not_allowlisted", table: () => null, detail: "mut_bypass_parent" }] },
  { id: "M45", desc: "runtime-rollen gjort til MEDLEM av en SUPERUSER-rolle (forelder)", sql: () => "CREATE ROLE mut_super_parent NOLOGIN SUPERUSER; GRANT mut_super_parent TO jarvis_app", lint: [{ rule: "runtime_role_unsafe", table: () => null, detail: "parent:mut_super_parent:SUPERUSER" }, { rule: "runtime_parent_not_allowlisted", table: () => null, detail: "mut_super_parent" }] },
  { id: "M46", desc: "NOINHERIT-medlemskap i en BYPASSRLS-rolle (SET ROLE er fortsatt mulig)", sql: () => "CREATE ROLE mut_bypass_parent2 NOLOGIN BYPASSRLS; GRANT mut_bypass_parent2 TO jarvis_app WITH INHERIT FALSE, SET TRUE", lint: [{ rule: "runtime_role_unsafe", table: () => null, detail: "parent:mut_bypass_parent2:BYPASSRLS" }, { rule: "runtime_parent_not_allowlisted", table: () => null, detail: "mut_bypass_parent2" }] },
  { id: "M47", desc: "TRANSITIVT medlem av runtime-rollen (m2 -> m1 -> jarvis_app) med BYPASSRLS", sql: () => "CREATE ROLE mut_m1 NOLOGIN; GRANT jarvis_app TO mut_m1; CREATE ROLE mut_m2 NOLOGIN BYPASSRLS; GRANT mut_m1 TO mut_m2", lint: [{ rule: "runtime_role_unsafe", table: () => null, detail: "mut_m2:BYPASSRLS" }] },
  { id: "M48", desc: "forelder to ledd opp (jarvis_app -> mut_p -> mut_gp med BYPASSRLS): begge må på allowlisten", sql: () => "CREATE ROLE mut_gp NOLOGIN BYPASSRLS; CREATE ROLE mut_p NOLOGIN; GRANT mut_gp TO mut_p; GRANT mut_p TO jarvis_app", lint: [{ rule: "runtime_role_unsafe", table: () => null, detail: "parent:mut_gp:BYPASSRLS" }, { rule: "runtime_parent_not_allowlisted", table: () => null, detail: "mut_p" }, { rule: "runtime_parent_not_allowlisted", table: () => null, detail: "mut_gp" }] },
  { id: "M49", desc: "et MEDLEM av runtime-rollen (innloggingsrollen) er selv medlem av en BYPASSRLS-rolle", sql: () => "CREATE ROLE mut_login NOLOGIN; GRANT jarvis_app TO mut_login; CREATE ROLE mut_bp NOLOGIN BYPASSRLS; GRANT mut_bp TO mut_login", lint: [{ rule: "runtime_role_unsafe", table: () => null, detail: "parent:mut_bp:BYPASSRLS" }, { rule: "runtime_parent_not_allowlisted", table: () => null, detail: "mut_bp" }] },
  { id: "M50", desc: "runtime-rollen gjort til medlem av jarvis_definer (arver definer-rettighetene via SET ROLE)", sql: () => "GRANT jarvis_definer TO jarvis_app", lint: [{ rule: "runtime_parent_not_allowlisted", table: () => null, detail: "jarvis_definer" }] },
  { id: "M51", desc: "runtime-rollen gjort til medlem av en predefinert rolle (pg_execute_server_program)", sql: () => "GRANT pg_execute_server_program TO jarvis_app", lint: [{ rule: "runtime_parent_not_allowlisted", table: () => null, detail: "pg_execute_server_program" }] },
  { id: "M52", desc: "runtime-rollen kan opprette objekter/skjemaer i databasen (GRANT CREATE ON DATABASE)", sql: () => "GRANT CREATE ON DATABASE jarvis_strict TO jarvis_app", lint: [{ rule: "runtime_create_in_database", table: () => null, detail: "jarvis_app" }] },
  { id: "M53", desc: "utvidelses-eid visning (pg_buffercache) gitt til runtime-rollen: extension-eide relasjoner er IKKE unntatt", sql: () => "CREATE EXTENSION pg_buffercache; GRANT SELECT ON pg_buffercache TO jarvis_app", lint: [{ rule: "unmanaged_relation", table: () => "pg_buffercache" }] },
  { id: "M83", desc: "SECURITY DEFINER-funksjon som er MEDLEM av en extension (ALTER EXTENSION ... ADD FUNCTION): funksjonsskanningen unntar ikke extension-eide rutiner (default deny gjelder dem også)", sql: () => "CREATE EXTENSION pg_buffercache; CREATE FUNCTION mut_ext_definer() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$ SELECT 1 $$; ALTER EXTENSION pg_buffercache ADD FUNCTION mut_ext_definer()", lint: [{ rule: "definer_not_allowlisted", table: () => null, detail: "mut_ext_definer()" }, { rule: "definer_owner_unexpected", table: () => null, detail: "mut_ext_definer()" }] },
  // --- finisher, fiks-runde 1: privilegier, eierskap og policyer evalueres for runtime-rollen OG ALLE dens MEDLEMMER (union). Produksjonsrollen (`jarvis_runtime`) er et MEDLEM av `jarvis_app`:
  // en direkte GRANT/eierskap/policy/CREATE til den (f.eks. en manuell `GRANT ... TO jarvis_runtime` på NAS-en) var usynlig for linten, som kun evaluerte gruppe-rollen `jarvis_app`. ---
  { id: "M84", desc: "et MEDLEM av runtime-rollen får en DIREKTE TRUNCATE-rettighet (usynlig når kun gruppe-rollen evalueres)", sql: () => `CREATE ROLE mut_member NOLOGIN; GRANT jarvis_app TO mut_member; GRANT TRUNCATE ON ${q(T())} TO mut_member`, lint: [{ rule: "app_dangerous_privilege", table: T, detail: "TRUNCATE" }] },
  { id: "M85", desc: "et MEDLEM får en DIREKTE DELETE-rettighet på en PLATFORM-tabell (utover baseline-unntaket)", sql: () => "CREATE ROLE mut_member NOLOGIN; GRANT jarvis_app TO mut_member; GRANT DELETE ON evolution_change_ledger TO mut_member", lint: [{ rule: "platform_app_access", table: () => "evolution_change_ledger", detail: "SELECT,INSERT,DELETE" }, { rule: "exception_stale", table: () => "evolution_change_ledger" }] },
  { id: "M86", desc: "et MEDLEM av runtime-rollen EIER en tabell (eieren kan endre tabellen og slå av RLS)", sql: () => `CREATE ROLE mut_member NOLOGIN; GRANT jarvis_app TO mut_member; ALTER TABLE ${q(T())} OWNER TO mut_member`, lint: [{ rule: "owner_is_runtime", table: T, detail: "mut_member" }] },
  { id: "M87", desc: "en policy rettet KUN mot et MEDLEM (TO mut_member) med svak USING (tenant_id IS NOT NULL): gjelder runtime og må være strengt tenant-avgrenset", sql: () => `CREATE ROLE mut_member NOLOGIN; GRANT jarvis_app TO mut_member; CREATE POLICY mut_md_weak ON ${q(T())} FOR SELECT TO mut_member USING (tenant_id IS NOT NULL)`, lint: [{ rule: "policy_scope", table: T, detail: "mut_md_weak:using" }] },
  { id: "M88", desc: "et MEDLEM får CREATE på skjemaet public", sql: () => "CREATE ROLE mut_member NOLOGIN; GRANT jarvis_app TO mut_member; GRANT CREATE ON SCHEMA public TO mut_member", lint: [{ rule: "runtime_create_in_public", table: () => null, detail: "jarvis_app" }] },
  { id: "M89", desc: "et MEDLEM får CREATE på databasen", sql: () => "CREATE ROLE mut_member NOLOGIN; GRANT jarvis_app TO mut_member; GRANT CREATE ON DATABASE jarvis_strict TO mut_member", lint: [{ rule: "runtime_create_in_database", table: () => null, detail: "jarvis_app" }] },
  { id: "M90", desc: "et MEDLEM får et DIREKTE KOLONNE-GRANT (UPDATE på én kolonne) på en PLATFORM-tabell", sql: () => `CREATE ROLE mut_member NOLOGIN; GRANT jarvis_app TO mut_member; GRANT UPDATE (${q((catalogStrict.columns.find((c) => c.table === "evolution_change_ledger") as { name: string }).name)}) ON evolution_change_ledger TO mut_member`, lint: [{ rule: "platform_app_access", table: () => "evolution_change_ledger", detail: "SELECT,INSERT,UPDATE" }] },
  { id: "M91", desc: "TRANSITIVT medlem (mut_m2 -> mut_m1 -> jarvis_app) med en DIREKTE TRUNCATE-rettighet", sql: () => `CREATE ROLE mut_m1 NOLOGIN; GRANT jarvis_app TO mut_m1; CREATE ROLE mut_m2 NOLOGIN; GRANT mut_m1 TO mut_m2; GRANT TRUNCATE ON ${q(T())} TO mut_m2`, lint: [{ rule: "app_dangerous_privilege", table: T, detail: "TRUNCATE" }] },
  { id: "M54", desc: "runtime-rollen får CREATEDB", sql: () => "ALTER ROLE jarvis_app CREATEDB", lint: [{ rule: "runtime_role_unsafe", table: () => null, detail: "jarvis_app:CREATEDB" }] },
  { id: "M55", desc: "runtime-rollen får CREATEROLE", sql: () => "ALTER ROLE jarvis_app CREATEROLE", lint: [{ rule: "runtime_role_unsafe", table: () => null, detail: "jarvis_app:CREATEROLE" }] },
  { id: "M56", desc: "runtime-rollen får REPLICATION", sql: () => "ALTER ROLE jarvis_app REPLICATION", lint: [{ rule: "runtime_role_unsafe", table: () => null, detail: "jarvis_app:REPLICATION" }] },
  { id: "M57", desc: "allowlistet DEFINER-funksjon eid av en BYPASSRLS-rolle (ikke superuser)", sql: () => `CREATE ROLE mut_bypass_owner NOLOGIN BYPASSRLS; ALTER FUNCTION ${DEFINER_FN} OWNER TO mut_bypass_owner`, lint: [{ rule: "definer_owner_privileged", table: () => null, detail: DEFINER_FN }] },
  { id: "M58", desc: "DEFINER-funksjon med search_path der pg_catalog ikke står først (public, pg_catalog, pg_temp)", sql: () => `ALTER FUNCTION ${DEFINER_FN} SET search_path = public, pg_catalog, pg_temp`, lint: [{ rule: "definer_search_path", table: () => null, detail: DEFINER_FN }] },
  { id: "M59", desc: "runtime-rollen er MEDLEM av tabelleieren (eier tabellen via arv)", sql: () => `CREATE ROLE mut_tbl_owner NOLOGIN; GRANT mut_tbl_owner TO jarvis_app; ALTER TABLE ${q(T())} OWNER TO mut_tbl_owner`, lint: [{ rule: "owner_is_runtime", table: T, detail: "mut_tbl_owner" }, { rule: "runtime_parent_not_allowlisted", table: () => null, detail: "mut_tbl_owner" }] },
  {
    id: "M60",
    desc: "UPDATE-policy uten eksplisitt WITH CHECK (Postgres bruker USING som sjekk)",
    sql: () =>
      `DROP POLICY ${q(P())} ON ${q(T())}; CREATE POLICY p_sel ON ${q(T())} FOR SELECT USING (${TENANT}); CREATE POLICY p_ins ON ${q(T())} FOR INSERT WITH CHECK (${TENANT}); CREATE POLICY p_upd ON ${q(T())} FOR UPDATE USING (${TENANT}); CREATE POLICY p_del ON ${q(T())} FOR DELETE USING (${TENANT})`,
    lint: [{ rule: "policy_with_check_missing", table: T, detail: "p_upd" }],
    behaviorEquivalent: true
  },
  { id: "M61", desc: "policy for BLANDEDE roller (jarvis_definer + runtime) med USING (true): ikke 'betrodd' når bare noen av rollene er det", sql: () => `CREATE POLICY mut_mixed ON ${q(T())} FOR SELECT TO jarvis_definer, jarvis_app USING (true)`, lint: [{ rule: "policy_true", table: T, detail: "mut_mixed:using" }], behavior: ["read"], behaviorLeak: ["read"] },
  { id: "M62", desc: "tenant-indeksen er UGYLDIG (indisvalid = false): teller ikke som indeks", sql: () => `UPDATE pg_index SET indisvalid = false WHERE indexrelid = '${pick.index}'::regclass`, lint: [{ rule: "tenant_index_missing", table: () => pick.indexTable }], behaviorEquivalent: true },
  { id: "M63", desc: "PROSEDYRE med SECURITY DEFINER utenfor allowlisten (kun prokind 'p'; katalogen må se prosedyrer)", sql: () => "CREATE PROCEDURE mut_proc() LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$ SELECT 1 $$", lint: [{ rule: "definer_not_allowlisted", table: () => null, detail: "mut_proc()" }] },
  // --- fiks-runde 1, M3: jarvis_definer sin tilgang (GRANT og policyer `TO jarvis_definer`) er frosset i manifestets `definer_access` og kan bare krympe ---
  { id: "M64", desc: "policy FOR ALL TO jarvis_definer USING (true) WITH CHECK (true) på en baseline ORG-tabell (blast radius for DEFINER-funksjonene)", sql: () => "CREATE POLICY definer_all ON sites FOR ALL TO jarvis_definer USING (true) WITH CHECK (true)", lint: [{ rule: "definer_access_unlisted", table: () => "sites", detailIncludes: "policy:definer_all|" }] },
  { id: "M65", desc: "GRANT ALL ON en baseline ORG-tabell TO jarvis_definer", sql: () => "GRANT ALL ON sites TO jarvis_definer", lint: ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"].map((p) => ({ rule: "definer_access_unlisted", table: () => "sites", detail: `priv:${p}` })) },
  { id: "M66", desc: "kolonne-GRANT utvidet for en allerede listet tabell (UPDATE (contract) ON tasks): den frosne kolonnelisten stemmer ikke lenger", sql: () => "GRANT UPDATE (contract) ON tasks TO jarvis_definer", lint: [{ rule: "definer_access_unlisted", table: () => "tasks", detailIncludes: "priv:UPDATE(" }, { rule: "definer_access_stale", table: () => "tasks", detailIncludes: "priv:UPDATE(" }] },
  { id: "M67", desc: "en listet definer-policy svekkes (USING true på approvals_definer_prune): ny tekst er ikke i manifestet, den frosne er foreldet", sql: () => "ALTER POLICY approvals_definer_prune ON approvals USING (true)", lint: [{ rule: "definer_access_unlisted", table: () => "approvals", detailIncludes: "policy:approvals_definer_prune|" }, { rule: "definer_access_stale", table: () => "approvals", detailIncludes: "policy:approvals_definer_prune|" }] },
  { id: "M68", desc: "en listet rettighet fjernes (REVOKE DELETE ON approvals): oppføringen i manifestet er foreldet (kan bare krympe)", sql: () => "REVOKE DELETE ON approvals FROM jarvis_definer", lint: [{ rule: "definer_access_stale", table: () => "approvals", detail: "priv:DELETE" }] },
  { id: "M69", desc: "DEFINER-funksjon eid av en annen rolle enn jarvis_definer (definer_access dekker kun jarvis_definer)", sql: () => `CREATE ROLE mut_other_owner NOLOGIN; ALTER FUNCTION ${DEFINER_FN} OWNER TO mut_other_owner`, lint: [{ rule: "definer_owner_unexpected", table: () => null, detail: DEFINER_FN }] },
  // --- fiks-runde 1, L7 + M5: harnisk-blindsoner (NULL-kontekst, angrep fra begge retninger, årsaken til at et angrep feiler) ---
  { id: "M70", desc: "uten kontekst ser ALT når GUC-en er NULL (`... OR current_setting(..) IS NULL`): kun en FERSK tilkobling viser NULL (ikke '')", sql: () => `ALTER POLICY ${q(P())} ON ${q(T())} USING (${TENANT} OR current_setting('jarvis.tenant_id', true) IS NULL) WITH CHECK (${TENANT})`, lint: [{ rule: "policy_scope", table: T }], behavior: ["noContext"], behaviorLeak: ["noContext"], behaviorMsg: { noContext: /^failed:LEKKASJE: uten kontekst \(innstillingen aldri satt \(NULL\)\)/ } },
  { id: "M71", desc: "asymmetrisk WRITE-policy: tenanten 'iso-tenant-b' kan skrive rader for andre (B->A lekker for insert og flytting; A->B er tett)", sql: () => `ALTER POLICY ${q(P())} ON ${q(T())} USING (${TENANT}) WITH CHECK (${TENANT} OR current_setting('jarvis.tenant_id', true) = '${CTX.tenantB}')`, lint: [{ rule: "policy_scope", table: T }], behavior: ["insert", "updateMove"], behaviorLeak: ["insert", "updateMove"] },
  { id: "M72", desc: "insert uten kontekst godtas når kontekst er TOM streng (WITH CHECK ... OR setting = '')", sql: () => `ALTER POLICY ${q(P())} ON ${q(T())} USING (${TENANT}) WITH CHECK (${TENANT} OR current_setting('jarvis.tenant_id', true) = '')`, lint: [{ rule: "policy_scope", table: T }], behavior: ["insert"], behaviorLeak: ["insert"] },
  {
    id: "M73",
    desc: "lekk WITH CHECK (true) skjult av en CHECK-constraint: angrepet stoppes av constrainten, ikke av RLS - harnisken må IKKE kalle det et RLS-bevis (insert og flytting)",
    sql: () => `ALTER POLICY ${q(P())} ON ${q(T())} WITH CHECK (true); ALTER TABLE ${q(T())} ADD CONSTRAINT mut_not_b CHECK (tenant_id <> '${CTX.tenantB}') NOT VALID`,
    lint: [{ rule: "policy_true", table: T }],
    behavior: ["insert", "updateMove"],
    behaviorMsg: { insert: /^failed:angreps-insert avvist av noe annet enn RLS/, updateMove: /^failed:flytting avvist av noe annet enn RLS/ }
  },
  {
    id: "M74",
    desc: "lekk USING (true) der UPDATE/DELETE av andres rader stoppes av en trigger (ikke RLS): angrepet «feiler uventet» og er ikke et RLS-bevis",
    sql: () =>
      `ALTER POLICY ${q(P())} ON ${q(T())} USING (true) WITH CHECK (true); CREATE FUNCTION mut_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.tenant_id = '${CTX.tenantB}' THEN RAISE EXCEPTION 'mut_boom'; END IF; RETURN COALESCE(NEW, OLD); END $$; CREATE TRIGGER mut_boom_upd BEFORE UPDATE ON ${q(T())} FOR EACH ROW EXECUTE FUNCTION mut_boom(); CREATE TRIGGER mut_boom_del BEFORE DELETE ON ${q(T())} FOR EACH ROW EXECUTE FUNCTION mut_boom()`,
    lint: [{ rule: "policy_true", table: T }],
    behavior: ["update", "delete"],
    behaviorMsg: { update: /^failed:angreps-update feilet uventet/, delete: /^failed:angreps-delete feilet uventet/ }
  },
  {
    id: "M80",
    desc: "uten kontekst ser ALT når eier-innstillingen er TOM STRENG (`... OR setting = ''`), men ikke når den er aldri satt (NULL = '' er NULL): kun tom-streng-varianten av noContext ser det",
    sql: () => `ALTER POLICY ${q(P())} ON ${q(T())} USING (${TENANT} OR current_setting('jarvis.tenant_id', true) = '') WITH CHECK (${TENANT})`,
    lint: [{ rule: "policy_scope", table: T }],
    behavior: ["noContext"],
    behaviorLeak: ["noContext"],
    behaviorMsg: { noContext: /^failed:LEKKASJE: uten kontekst \(tom streng\)/ }
  },
  {
    id: "M81",
    desc: "lekk UPDATE-/DELETE-policy uten kontekst (separate per-kommando-policyer; SELECT/INSERT er tette): kun noContext-bevisets UPDATE/DELETE uten WHERE og uten kolonnereferanser ser det",
    sql: () =>
      `DROP POLICY ${q(P())} ON ${q(T())}; CREATE POLICY p_sel ON ${q(T())} FOR SELECT USING (${TENANT}); CREATE POLICY p_ins ON ${q(T())} FOR INSERT WITH CHECK (${TENANT}); ` +
      `CREATE POLICY p_upd ON ${q(T())} FOR UPDATE USING (${TENANT} OR current_setting('jarvis.tenant_id', true) IS NULL) WITH CHECK (${TENANT} OR current_setting('jarvis.tenant_id', true) IS NULL); ` +
      `CREATE POLICY p_del ON ${q(T())} FOR DELETE USING (${TENANT} OR current_setting('jarvis.tenant_id', true) IS NULL)`,
    lint: [{ rule: "policy_scope", table: T, detail: "p_upd:using" }, { rule: "policy_scope", table: T, detail: "p_upd:check" }, { rule: "policy_scope", table: T, detail: "p_del:using" }],
    behavior: ["noContext"],
    behaviorLeak: ["noContext"],
    behaviorMsg: { noContext: /^failed:LEKKASJE: uten kontekst \(innstillingen aldri satt \(NULL\)\) (endret UPDATE|UPDATE nådde rader)/ }
  },
  {
    id: "M82",
    desc: "lekk DELETE-policy uten kontekst alene (UPDATE tett): noContext må se DELETE uten WHERE",
    sql: () =>
      `DROP POLICY ${q(P())} ON ${q(T())}; CREATE POLICY p_sel ON ${q(T())} FOR SELECT USING (${TENANT}); CREATE POLICY p_ins ON ${q(T())} FOR INSERT WITH CHECK (${TENANT}); ` +
      `CREATE POLICY p_upd ON ${q(T())} FOR UPDATE USING (${TENANT}) WITH CHECK (${TENANT}); CREATE POLICY p_del ON ${q(T())} FOR DELETE USING (${TENANT} OR current_setting('jarvis.tenant_id', true) IS NULL)`,
    lint: [{ rule: "policy_scope", table: T, detail: "p_del:using" }],
    behavior: ["noContext"],
    behaviorLeak: ["noContext"],
    behaviorMsg: { noContext: /^failed:LEKKASJE: uten kontekst \(innstillingen aldri satt \(NULL\)\) slettet DELETE/ }
  },
  // --- fiks-runde 1, M5: GLOBAL-regler som ingen test låste (reviewerens RL18/RL19/RL20) ---
  { id: "M75", desc: "GLOBAL-tabell skrivbar KUN via et kolonne-GRANT (INSERT (action)): kolonne-INSERT teller som skriving", sql: () => "GRANT INSERT (action) ON capabilities TO jarvis_app", lint: [{ rule: "global_app_write", table: () => "capabilities", detail: "INSERT" }] },
  { id: "M76", desc: "GLOBAL-tabell får person_id (tenant-nyttelast via person-kolonne)", sql: () => "ALTER TABLE capabilities ADD COLUMN person_id text", lint: [{ rule: "global_tenant_payload", table: () => "capabilities", detail: "column:person_id" }] },
  { id: "M77", desc: "GLOBAL-tabell får en FK til people (tenant-nyttelast via fremmednøkkel, ikke via kolonnenavn)", sql: () => "ALTER TABLE capabilities ADD COLUMN owner_ref text REFERENCES people (person_id)", lint: [{ rule: "global_tenant_payload", table: () => "capabilities", detail: "fk:people" }] },
  { id: "M78", desc: "GLOBAL-tabell får en FK til tenants (tenant-nyttelast via fremmednøkkel)", sql: () => "ALTER TABLE capabilities ADD COLUMN tenant_ref text REFERENCES tenants (tenant_id)", lint: [{ rule: "global_tenant_payload", table: () => "capabilities", detail: "fk:tenants" }] },
  { id: "M79", desc: "GLOBAL-tabell skrivbar via kolonne-UPDATE (UPDATE (action)): kolonne-UPDATE teller som skriving", sql: () => "GRANT UPDATE (action) ON capabilities TO jarvis_app", lint: [{ rule: "global_app_write", table: () => "capabilities", detail: "UPDATE" }] }
];

describe("A: mutanter mot det eksisterende skjemaet (DDL i en transaksjon som rulles tilbake)", () => {
  it("kontroll: umutert skjema er grønt (lint mot streng DB, atferd mot fixture-DB)", async () => {
    const lint = await inTx(adminStrict, (c) => runSchemaClassChecks({ files: FILES, manifest: MANIFEST, db: c }));
    expect(formatFailures(lint.failures)).toBe("(ingen)");
    const behavior = await inFreshTx("jarvis_iso", async (c) => checkTableIsolation({ admin: c, asRuntime: savepointRunner(c, LOGIN, CTX.space), catalog: await extractCatalog(c), ctx: CTX }, pick.table));
    expect(behavior.ok, JSON.stringify(behavior)).toBe(true);
  });

  for (const m of MUTANTS) {
    it(`${m.id} drept: ${m.desc}`, async () => {
      const strictResult = await inTx(adminStrict, async (c) => {
        await c.query(m.sql());
        return runSchemaClassChecks({ files: FILES, manifest: MANIFEST, db: c });
      });
      for (const want of m.lint) {
        const table = want.table === undefined ? undefined : want.table();
        const hit = strictResult.failures.some(
          (f) => f.rule === want.rule && (table === undefined || f.table === table) && (want.detail === undefined || f.detail === want.detail) && (want.detailIncludes === undefined || f.detail.includes(want.detailIncludes))
        );
        expect(hit, `${m.id}: forventet [${want.rule}]${table === undefined ? "" : ` på ${table}`}${want.detail === undefined ? "" : ` (${want.detail})`}${want.detailIncludes === undefined ? "" : ` (detail inneholder ${want.detailIncludes})`} fra linten, fikk:\n${formatFailures(strictResult.failures)}`).toBe(true);
      }
      let behaviorKilled = false;
      if (m.behavior !== undefined || m.behaviorEquivalent === true) {
        const report: TableIsolationReport = await inFreshTx("jarvis_iso", async (c) => {
          await c.query(m.sql());
          return checkTableIsolation({ admin: c, asRuntime: savepointRunner(c, LOGIN, CTX.space), catalog: await extractCatalog(c), ctx: CTX }, pick.table);
        });
        if (m.behavior !== undefined) {
          for (const op of m.behavior) expect(report[op].startsWith("failed:"), `${m.id}: atferdsharnisken skal feile på ${op}, fikk ${report[op]}`).toBe(true);
          for (const op of m.behaviorLeak ?? []) expect(report[op], `${m.id}: ${op} skal melde en LEKKASJE (angrepet lyktes), ikke bare en feilet kontroll`).toMatch(/^failed:LEKKASJE/);
          for (const [op, re] of Object.entries(m.behaviorMsg ?? {}) as Array<[Op, RegExp]>) expect(report[op], `${m.id}: ${op} skal feile med en bestemt årsak`).toMatch(re);
          behaviorKilled = true;
        } else {
          expect(report.ok, `${m.id} er ment atferdsmessig ekvivalent (kun lint kan drepe den), men harnisken feilet: ${JSON.stringify(report)}`).toBe(true);
        }
      }
      results.push({ id: m.id, lint: m.lint.length > 0, behavior: behaviorKilled });
    }, 120_000);
  }

  it("L3 kontroll: initplan-formen `tenant_id = (SELECT current_setting(..))` er GODTATT av linten og atferdsmessig lik den vanlige (var en falsk positiv, hostile C02)", async () => {
    const initplan = "tenant_id = (SELECT current_setting('jarvis.tenant_id', true))";
    const sql = `ALTER POLICY ${q(P())} ON ${q(T())} USING (${initplan}) WITH CHECK (${initplan})`;
    const lint = await inTx(adminStrict, async (c) => {
      await c.query(sql);
      return runSchemaClassChecks({ files: FILES, manifest: MANIFEST, db: c });
    });
    expect(formatFailures(lint.failures)).toBe("(ingen)");
    const behavior = await inFreshTx("jarvis_iso", async (c) => {
      await c.query(sql);
      return checkTableIsolation({ admin: c, asRuntime: savepointRunner(c, LOGIN, CTX.space), catalog: await extractCatalog(c), ctx: CTX }, pick.table);
    });
    expect(behavior.ok, JSON.stringify(behavior)).toBe(true);
  }, 120_000);

  it("M84-M91 kontroll: produksjonsmønsteret (`ensureRuntimeRole`: LOGIN, NOSUPERUSER, NOBYPASSRLS, medlem av jarvis_app, INGEN direkte GRANT/eierskap/policy) er grønt: ingen falsk positiv av at medlemmer evalueres", async () => {
    const out = await inTx(adminStrict, async (c) => {
      await c.query("CREATE ROLE mut_prod_login LOGIN PASSWORD 'mut-prod-1' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; GRANT jarvis_app TO mut_prod_login");
      const catalog = await extractCatalog(c);
      // Roller er KLYNGE-globale: harniskens egen innloggingsrolle (jarvis_mut_app) er også et medlem. Begge evalueres, og ingen av dem har noe utover det jarvis_app gir.
      expect(catalog.runtimeMembers.map((m) => m.name)).toContain("mut_prod_login");
      return (await runSchemaClassChecks({ files: FILES, manifest: MANIFEST, db: c })).failures;
    });
    expect(formatFailures(out)).toBe("(ingen)");
  }, 120_000);

  it("L3 negativ: en delspørring som IKKE er et rent skalaroppslag (FROM/UNION) åpner ikke for tautologier - linten avviser den", async () => {
    for (const expr of ["tenant_id = (SELECT current_setting('jarvis.tenant_id', true) FROM tenants LIMIT 1)", "tenant_id = (SELECT current_setting('jarvis.tenant_id', true) UNION SELECT tenant_id FROM tenants)", "tenant_id IN (SELECT tenant_id FROM tenants)"]) {
      const lint = await inTx(adminStrict, async (c) => {
        await c.query(`ALTER POLICY ${q(P())} ON ${q(T())} USING (${expr}) WITH CHECK (${TENANT})`);
        return runSchemaClassChecks({ files: FILES, manifest: MANIFEST, db: c });
      });
      expect(has(lint.failures, "policy_scope", T()), `${expr}\n${formatFailures(lint.failures)}`).toBe(true);
    }
  }, 120_000);
});

describe("B: mutanter som NYE migrasjoner (annotasjon + DDL kjørt i transaksjonen)", () => {
  const file = (sql: string): MigrationFile => ({ name: "900_mutant.sql", sql });
  const OK_TABLE = (name: string, klass: string, extra = ""): string => `-- jarvis-class: ${name} ${klass}${extra}
CREATE TABLE ${name} (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants (tenant_id),
  payload text NOT NULL DEFAULT ''
);
CREATE INDEX ${name}_tenant_idx ON ${name} (tenant_id);
ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${name} FORCE ROW LEVEL SECURITY;
CREATE POLICY ${name}_tenant ON ${name} USING (${TENANT}) WITH CHECK (${TENANT});
GRANT SELECT, INSERT, UPDATE, DELETE ON ${name} TO jarvis_app;
`;

  async function runNew(sql: string): Promise<{ failures: readonly Violation[]; behavior: TableIsolationReport | null }> {
    return inTx(adminStrict, async (c) => {
      await c.query(sql);
      const checked = await runSchemaClassChecks({ files: [...FILES, file(sql)], manifest: MANIFEST, db: c });
      return { failures: checked.failures, behavior: null };
    });
  }

  it("N00 kontroll: en korrekt ny ORG_OWNED-tabell er grønn for linten OG bevist av A/B-harnisken (uten manuelt oppsett)", async () => {
    const sql = OK_TABLE("mut_ok", "ORG_OWNED");
    const out = await inFreshTx("jarvis_strict", async (c) => {
      await c.query(sql);
      const checked = await runSchemaClassChecks({ files: [...FILES, file(sql)], manifest: MANIFEST, db: c });
      await c.query("INSERT INTO tenants (tenant_id, name, kind) VALUES ($1, 'A', 'business'), ($2, 'B', 'business')", [CTX.tenantA, CTX.tenantB]);
      const env: IsolationEnv = { admin: c, asRuntime: savepointRunner(c, "jarvis_app_probe", CTX.space), catalog: await extractCatalog(c), ctx: CTX };
      await c.query("CREATE ROLE jarvis_app_probe NOLOGIN NOSUPERUSER NOBYPASSRLS; GRANT jarvis_app TO jarvis_app_probe");
      await seedIsolationRows(env, "mut_ok");
      return { failures: checked.failures, report: await checkTableIsolation(env, "mut_ok") };
    });
    expect(formatFailures(out.failures)).toBe("(ingen)");
    expect(out.report, JSON.stringify(out.report)).toMatchObject({ ok: true, read: "proven", insert: "proven", update: "proven", updateMove: "proven", delete: "proven" });
  });

  it("N01 drept: ny tabell uten klasse (ingen annotasjon)", async () => {
    const sql = OK_TABLE("mut_new", "ORG_OWNED").replace(/^-- jarvis-class:.*\n/, "");
    const { failures } = await runNew(sql);
    expect(has(failures, "unclassified_table", "mut_new"), formatFailures(failures)).toBe(true);
    results.push({ id: "N01", lint: true, behavior: false });
  });

  it("N02 drept: ny ORG_OWNED-tabell uten RLS, policyer, GRANT-vern og indeks", async () => {
    const sql = "-- jarvis-class: mut_naked ORG_OWNED\nCREATE TABLE mut_naked (id text PRIMARY KEY, tenant_id text NOT NULL);\nGRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON mut_naked TO jarvis_app;\n";
    const { failures } = await runNew(sql);
    for (const rule of ["rls_not_forced", "policy_coverage_missing", "tenant_fk_missing", "tenant_index_missing", "app_dangerous_privilege"]) {
      expect(has(failures, rule, "mut_naked"), `${rule}\n${formatFailures(failures)}`).toBe(true);
    }
    results.push({ id: "N02", lint: true, behavior: false });
  });

  it("N03 drept: ny ORG_OWNED-tabell der RLS er på men IKKE forced", async () => {
    const sql = OK_TABLE("mut_noforce", "ORG_OWNED").replace("ALTER TABLE mut_noforce FORCE ROW LEVEL SECURITY;\n", "");
    const { failures } = await runNew(sql);
    expect(has(failures, "rls_not_forced", "mut_noforce"), formatFailures(failures)).toBe(true);
    results.push({ id: "N03", lint: true, behavior: false });
  });

  it("N04 drept: ny tabell med feil klasse - GLOBAL med tenant_id (uten tenant-payload-flagg)", async () => {
    const { failures } = await runNew(OK_TABLE("mut_global", "GLOBAL"));
    expect(has(failures, "global_tenant_payload", "mut_global"), formatFailures(failures)).toBe(true);
    results.push({ id: "N04", lint: true, behavior: false });
  });

  it("N05 kontroll: GLOBAL med eksplisitt tenant-payload-flagg + begrunnelse slipper gjennom tenant-payload-regelen, men en skrivbar GLOBAL-tabell feiler fortsatt", async () => {
    const flagged = OK_TABLE("mut_global_ok", "GLOBAL", ' tenant-payload="Delt oppslagstabell med tenant-referanse, gjennomgått"');
    const { failures } = await runNew(flagged);
    expect(has(failures, "global_tenant_payload", "mut_global_ok")).toBe(false);
    expect(has(failures, "global_app_write", "mut_global_ok"), formatFailures(failures)).toBe(true);
    const readOnly = flagged.replace("GRANT SELECT, INSERT, UPDATE, DELETE ON mut_global_ok TO jarvis_app;", "GRANT SELECT ON mut_global_ok TO jarvis_app;");
    expect(formatFailures((await runNew(readOnly)).failures)).toBe("(ingen)");
    results.push({ id: "N05", lint: true, behavior: false });
  });

  it("N06 drept: ny PLATFORM-tabell gitt til runtime-rollen (nye tabeller kan aldri ha baseline-unntak)", async () => {
    const sql = "-- jarvis-class: mut_platform PLATFORM\nCREATE TABLE mut_platform (id text PRIMARY KEY);\nGRANT SELECT ON mut_platform TO jarvis_app;\n";
    const { failures } = await runNew(sql);
    expect(has(failures, "platform_app_access", "mut_platform"), formatFailures(failures)).toBe(true);
    const clean = await runNew("-- jarvis-class: mut_platform PLATFORM\nCREATE TABLE mut_platform (id text PRIMARY KEY);\n");
    expect(formatFailures(clean.failures)).toBe("(ingen)");
    results.push({ id: "N06", lint: true, behavior: false });
  });

  it("N11 drept: ny PLATFORM-tabell med KUN et kolonne-GRANT (SELECT på én kolonne) til runtime-rollen", async () => {
    const sql = "-- jarvis-class: mut_platform_col PLATFORM\nCREATE TABLE mut_platform_col (id text PRIMARY KEY, secret text);\nGRANT SELECT (id) ON mut_platform_col TO jarvis_app;\n";
    const { failures } = await runNew(sql);
    expect(failures.some((f) => f.rule === "platform_app_access" && f.table === "mut_platform_col" && f.detail === "SELECT"), formatFailures(failures)).toBe(true);
    results.push({ id: "N11", lint: true, behavior: false });
  });

  it("N07 drept: ORG_OWNED-annotasjon på en tabell uten tenant_id, og USER_OWNED med tenant_id", async () => {
    const noTenant = (await runNew("-- jarvis-class: mut_wrong ORG_OWNED\nCREATE TABLE mut_wrong (id text PRIMARY KEY);\n")).failures;
    expect(has(noTenant, "org_no_tenant_id", "mut_wrong"), formatFailures(noTenant)).toBe(true);
    const userTenant = (await runNew(OK_TABLE("mut_user", "USER_OWNED"))).failures;
    expect(has(userTenant, "user_has_tenant_id", "mut_user"), formatFailures(userTenant)).toBe(true);
    results.push({ id: "N07", lint: true, behavior: false });
  });

  it("N08 drept: ny ORG_OWNED-tabell der policyen lekker (USING true) fanges av BÅDE linten og A/B-harnisken", async () => {
    const leaky = OK_TABLE("mut_leaky", "ORG_OWNED").replace(`USING (${TENANT}) WITH CHECK (${TENANT})`, "USING (true) WITH CHECK (true)");
    const out = await inFreshTx("jarvis_strict", async (c) => {
      await c.query(leaky);
      const checked = await runSchemaClassChecks({ files: [...FILES, file(leaky)], manifest: MANIFEST, db: c });
      await c.query("INSERT INTO tenants (tenant_id, name, kind) VALUES ($1, 'A', 'business'), ($2, 'B', 'business')", [CTX.tenantA, CTX.tenantB]);
      await c.query("CREATE ROLE jarvis_app_probe NOLOGIN NOSUPERUSER NOBYPASSRLS; GRANT jarvis_app TO jarvis_app_probe");
      const env: IsolationEnv = { admin: c, asRuntime: savepointRunner(c, "jarvis_app_probe", CTX.space), catalog: await extractCatalog(c), ctx: CTX };
      await seedIsolationRows(env, "mut_leaky");
      return { failures: checked.failures, report: await checkTableIsolation(env, "mut_leaky") };
    });
    expect(has(out.failures, "policy_true", "mut_leaky")).toBe(true);
    expect(has(out.failures, "policy_scope", "mut_leaky")).toBe(true);
    expect(out.report.ok).toBe(false);
    expect(out.report.read).toMatch(/^failed:LEKKASJE/);
    results.push({ id: "N08", lint: true, behavior: true });
  });

  it("N09 drept: ny SECURITY DEFINER-funksjon uten allowlist-direktiv (statisk) og uten allowlist (katalog)", async () => {
    const sql = "CREATE FUNCTION mut_fn() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$ SELECT 1 $$;\n";
    const { failures } = await runNew(sql);
    expect(has(failures, "definer_directive_missing"), formatFailures(failures)).toBe(true);
    expect(has(failures, "definer_not_allowlisted"), formatFailures(failures)).toBe(true);
    const compliant = `-- jarvis-definer: mut_fn() reason="Smal katalogfunksjon uten tenant-kontekst, gjennomgått"\n${sql}ALTER FUNCTION mut_fn() OWNER TO jarvis_definer;\nREVOKE ALL ON FUNCTION mut_fn() FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION mut_fn() TO jarvis_app;\n`;
    const annotated = compliant;
    expect(formatFailures((await runNew(annotated)).failures)).toBe("(ingen)");
    results.push({ id: "N09", lint: true, behavior: false });
  });

  it("N10 drept: forsøk på å skjule et brudd ved å legge et unntak for en NY tabell i baseline-manifestet", async () => {
    const sql = "-- jarvis-class: mut_naked ORG_OWNED\nCREATE TABLE mut_naked (id text PRIMARY KEY, tenant_id text NOT NULL);\n";
    const hidden = { ...MANIFEST, exceptions: [...MANIFEST.exceptions, { rule: "rls_not_forced", table: "mut_naked", detail: "disabled,not-forced", reason: "Forsøk på å skjule et brudd for en ny tabell" }], exception_ceiling: { total: MANIFEST.exceptions.length + 1, per_rule: { ...MANIFEST.exception_ceiling.per_rule, rls_not_forced: 1 } } };
    const out = await inTx(adminStrict, async (c) => {
      await c.query(sql);
      return runSchemaClassChecks({ files: [...FILES, file(sql)], manifest: hidden, db: c });
    });
    // Selv et unntak som matcher bruddet NØYAKTIG kan ikke gjelde en ny tabell: manifestet avvises (unntak kun for frosne baseline-tabeller).
    expect(out.failures.filter((f) => f.rule === "manifest_invalid").map((f) => f.detail)).toEqual(["manifest_exception_unknown_table:mut_naked"]);
    results.push({ id: "N10", lint: true, behavior: false });
  });

  it("N12 drept (RN02): DEFINER-funksjon MED argumenter - direktivet må ha den EKSAKTE kanoniske signaturen (både statisk og mot katalogen); feil argumenter gir not_allowlisted + allowlist_stale", async () => {
    const fn = `CREATE FUNCTION mut_fn2(a text, b int) RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$ SELECT 1 $$;
ALTER FUNCTION mut_fn2(text, int) OWNER TO jarvis_definer;
REVOKE ALL ON FUNCTION mut_fn2(text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mut_fn2(text, int) TO jarvis_app;
`;
    const ok = `-- jarvis-definer: mut_fn2(text,integer) reason="Smal katalogfunksjon uten tenant-kontekst, gjennomgått"\n${fn}`;
    expect(formatFailures((await runNew(ok)).failures)).toBe("(ingen)");
    const wrong = `-- jarvis-definer: mut_fn2(text) reason="Smal katalogfunksjon uten tenant-kontekst, gjennomgått"\n${fn}`;
    const { failures } = await runNew(wrong);
    const pairs = failures.map((f) => `${f.rule}:${f.detail}`).sort();
    expect(pairs, formatFailures(failures)).toEqual(["definer_allowlist_stale:mut_fn2(text)", "definer_directive_missing:mut_fn2", "definer_directive_unknown:mut_fn2(text)", "definer_not_allowlisted:mut_fn2(text,integer)"]);
    results.push({ id: "N12", lint: true, behavior: false });
  });

  it("N13 drept (L2): PROSEDYRE med SECURITY DEFINER og ALTER FUNCTION ... SECURITY DEFINER krever direktiv (statisk) og står ellers utenfor allowlisten (katalog); med direktiv er prosedyren grønn", async () => {
    const proc = `CREATE PROCEDURE mut_proc3(a text) LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$ SELECT 1 $$;
ALTER PROCEDURE mut_proc3(text) OWNER TO jarvis_definer;
REVOKE ALL ON PROCEDURE mut_proc3(text) FROM PUBLIC;
GRANT EXECUTE ON PROCEDURE mut_proc3(text) TO jarvis_app;
`;
    const bare = (await runNew(proc)).failures;
    expect(has(bare, "definer_directive_missing"), formatFailures(bare)).toBe(true);
    expect(bare.some((f) => f.rule === "definer_not_allowlisted" && f.detail === "mut_proc3(text)"), formatFailures(bare)).toBe(true);
    const annotated = `-- jarvis-definer: mut_proc3(text) reason="Smal prosedyre uten tenant-kontekst, gjennomgått"\n${proc}`;
    expect(formatFailures((await runNew(annotated)).failures)).toBe("(ingen)");
    const altered = (await runNew("CREATE FUNCTION mut_plain() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nALTER FUNCTION mut_plain() SECURITY DEFINER;\n")).failures;
    expect(has(altered, "definer_directive_missing"), formatFailures(altered)).toBe(true);
    expect(altered.some((f) => f.rule === "definer_not_allowlisted" && f.detail === "mut_plain()"), formatFailures(altered)).toBe(true);
    results.push({ id: "N13", lint: true, behavior: false });
  });
});

describe("IS09/IS10: fingerprintRls er følsomt for ALT som avgjør isolasjon (policy, kolonne-GRANT, tabell-GRANT, eier, FORCE, DEFINER) - ellers beviser den ikke at fixture-DB = streng DB", () => {
  /** Fingeravtrykket FØR og ETTER `change` i samme transaksjon (etter `setup`): kun endringen kan forklare en forskjell. */
  const digestChange = (setup: string, change: string): Promise<[string, string]> =>
    inTx(adminStrict, async (c) => {
      if (setup !== "") await c.query(setup);
      const before = fingerprintRls(await extractCatalog(c)).digest;
      await c.query(change);
      return [before, fingerprintRls(await extractCatalog(c)).digest];
    });

  it("deterministisk uten endring, og hver endring i en isolasjonsrelevant egenskap gir et ANNERLEDES fingeravtrykk (hver for seg)", async () => {
    const [a, b] = await digestChange("", "SELECT 1");
    expect(b).toBe(a);
    const changes: Array<[string, string, string]> = [
      ["policy: USING-tekst", "", `ALTER POLICY ${q(P())} ON ${q(T())} USING (${TENANT} OR true)`],
      ["policy: WITH CHECK-tekst", "", `ALTER POLICY ${q(P())} ON ${q(T())} WITH CHECK (true)`],
      ["policy: rolle", "", `ALTER POLICY ${q(P())} ON ${q(T())} TO jarvis_definer`],
      ["policy: ekstra RESTRICTIVE", "", `CREATE POLICY fp_extra ON ${q(T())} AS RESTRICTIVE USING (true)`],
      ["KUN kolonne-GRANT SELECT (tabellen har ingen tabell-GRANT: kun kolonne-linjene endres)", "CREATE TABLE fp_t (a text, b text)", "GRANT SELECT (a) ON fp_t TO jarvis_app"],
      ["KUN kolonne-GRANT UPDATE", "CREATE TABLE fp_t (a text, b text)", "GRANT UPDATE (a) ON fp_t TO jarvis_app"],
      ["KUN kolonne-GRANT INSERT", "CREATE TABLE fp_t (a text, b text)", "GRANT INSERT (a) ON fp_t TO jarvis_app"],
      ["tabell-GRANT (TRUNCATE)", "", `GRANT TRUNCATE ON ${q(T())} TO jarvis_app`],
      ["FORCE RLS", "", `ALTER TABLE ${q(T())} NO FORCE ROW LEVEL SECURITY`],
      ["RLS av", "", `ALTER TABLE ${q(T())} DISABLE ROW LEVEL SECURITY`],
      ["tabelleier", "CREATE ROLE fp_owner NOLOGIN", `ALTER TABLE ${q(T())} OWNER TO fp_owner`],
      ["DEFINER-funksjon: search_path", "", `ALTER FUNCTION ${DEFINER_FN} SET search_path = pg_catalog, public`],
      ["DEFINER-funksjon: PUBLIC-EXECUTE", "", `GRANT EXECUTE ON FUNCTION ${DEFINER_FN} TO PUBLIC`],
      ["DEFINER-funksjon: eier", "", `ALTER FUNCTION ${DEFINER_FN} OWNER TO postgres`]
    ];
    for (const [what, setup, change] of changes) {
      const [before, after] = await digestChange(setup, change);
      expect(after, `fingeravtrykket endres ikke ved: ${what}`).not.toBe(before);
    }
  }, 120_000);
});

describe("C: runtime-rollens forelder-allowlist i manifestet (M1: tom i dag, kan bare krympe)", () => {
  const withAllowlist = (entries: Array<{ role: string; reason: string }>): Manifest => ({ ...MANIFEST, runtime_parent_allowlist: entries }) as unknown as Manifest;
  const check = (sql: string, manifest: Manifest): Promise<readonly Violation[]> =>
    inTx(adminStrict, async (c) => {
      await c.query(sql);
      return (await runSchemaClassChecks({ files: FILES, manifest, db: c })).failures;
    });

  it("manifestet har ingen godkjente foreldre i dag, og en uvanlig forelder uten oppføring feiler", async () => {
    expect(MANIFEST.runtime_parent_allowlist).toEqual([]);
    const failures = await check("CREATE ROLE mut_ok_parent NOLOGIN; GRANT mut_ok_parent TO jarvis_app", MANIFEST);
    expect(failures.map((f) => `${f.rule}:${f.detail}`)).toEqual(["runtime_parent_not_allowlisted:mut_ok_parent"]);
  });

  it("en allowlistet, harmløs forelder gir ingen brudd (kontroll)", async () => {
    const failures = await check("CREATE ROLE mut_ok_parent NOLOGIN; GRANT mut_ok_parent TO jarvis_app", withAllowlist([{ role: "mut_ok_parent", reason: "Gruppe-rolle uten rettigheter, kun for testen" }]));
    expect(formatFailures(failures)).toBe("(ingen)");
  });

  it("allowlisten kan IKKE skjule en farlig forelder: BYPASSRLS/SUPERUSER er `runtime_role_unsafe` selv om rollen står på listen", async () => {
    const failures = await check("CREATE ROLE mut_bp_parent NOLOGIN BYPASSRLS; GRANT mut_bp_parent TO jarvis_app", withAllowlist([{ role: "mut_bp_parent", reason: "Forsøk på å godkjenne en BYPASSRLS-forelder" }]));
    expect(failures.map((f) => `${f.rule}:${f.detail}`)).toEqual(["runtime_role_unsafe:parent:mut_bp_parent:BYPASSRLS"]);
  });

  it("en oppføring uten tilsvarende medlemskap er foreldet: `runtime_parent_allowlist_stale` (allowlisten kan bare krympe)", async () => {
    const failures = await check("SELECT 1", withAllowlist([{ role: "mut_gone_parent", reason: "Rollen er ikke lenger forelder til runtime" }]));
    expect(failures.map((f) => `${f.rule}:${f.detail}`)).toEqual(["runtime_parent_allowlist_stale:mut_gone_parent"]);
  });
});

describe("Y08: forelder-rollen er en ÆRLIG RLS-omgåelse (bevist som en ekte innlogging), og linten fanger den nå", () => {
  it("innloggingen (medlem av jarvis_app) kan SET ROLE til en BYPASSRLS-forelder og ser begge tenants (1 -> 2 rader); linten er RØD (var grønn før fiks-runde 1)", async () => {
    const maintenance = open("postgres");
    await maintenance.query("CREATE DATABASE jarvis_esc TEMPLATE jarvis_base");
    await maintenance.end();
    const escAdmin = open("jarvis_esc");
    let appPool: pg.Pool | undefined;
    try {
      await createRuntimeLogin(escAdmin, "jarvis_esc_app", "esc-pw-1");
      await escAdmin.query("INSERT INTO tenants (tenant_id, name, kind) VALUES ($1, 'A', 'business'), ($2, 'B', 'business')", [CTX.tenantA, CTX.tenantB]);
      await escAdmin.query("INSERT INTO sites (site_id, tenant_id, name) VALUES ('esc-site-a', $1, 'A'), ('esc-site-b', $2, 'B')", [CTX.tenantA, CTX.tenantB]);
      await escAdmin.query("CREATE ROLE esc_bypass NOLOGIN BYPASSRLS");
      await escAdmin.query("GRANT SELECT ON ALL TABLES IN SCHEMA public TO esc_bypass");
      await escAdmin.query("GRANT esc_bypass TO jarvis_app");
      appPool = open("jarvis_esc", "jarvis_esc_app", "esc-pw-1");
      const c = await appPool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('jarvis.tenant_id', $1, true)", [CTX.tenantA]);
        const before = Number((await c.query("SELECT count(*)::int AS n FROM sites")).rows[0]?.["n"]);
        await c.query("SET LOCAL ROLE esc_bypass");
        const after = Number((await c.query("SELECT count(*)::int AS n FROM sites")).rows[0]?.["n"]);
        expect({ before, after }, "omgåelsen er ekte: som medlem av jarvis_app kan innloggingen bli BYPASSRLS").toEqual({ before: 1, after: 2 });
        await c.query("ROLLBACK");
      } finally {
        c.release();
      }
      const lint = await runSchemaClassChecks({ files: FILES, manifest: MANIFEST, db: escAdmin });
      expect(lint.failures.map((f) => `${f.rule}:${f.detail}`).sort()).toEqual(["runtime_parent_not_allowlisted:esc_bypass", "runtime_role_unsafe:parent:esc_bypass:BYPASSRLS"]);
    } finally {
      await appPool?.end();
      // Roller og medlemskap er KLYNGE-globale (ikke per database): rydd opp slik at senere tester i denne filen ikke ser forelderen.
      await escAdmin.query("REVOKE esc_bypass FROM jarvis_app").catch(() => undefined);
      await escAdmin.query("DROP OWNED BY esc_bypass").catch(() => undefined);
      await escAdmin.query("DROP ROLE IF EXISTS esc_bypass").catch(() => undefined);
      await escAdmin.end();
    }
  }, 120_000);
});

describe("L6: stripForIsolation nekter å kjøre mot en database uten fixture-markør (vern mot en ekte database)", () => {
  it("uten markør: kaster `isolation_strip_refused` og FJERNER INGENTING; markøren i en annen database (jarvis_iso er markert) gjelder ikke; med markør virker den", async () => {
    const maintenance = open("postgres");
    await maintenance.query("CREATE DATABASE jarvis_guard TEMPLATE jarvis_base");
    await maintenance.end();
    const guard = open("jarvis_guard");
    try {
      const countConstraints = async (): Promise<number> =>
        Number((await guard.query("SELECT count(*)::int AS n FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid WHERE c.relnamespace = 'public'::regnamespace AND k.contype IN ('c','f','x')")).rows[0]?.["n"]);
      const triggersOn = async (): Promise<number> =>
        Number((await guard.query("SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal AND t.tgenabled <> 'D'")).rows[0]?.["n"]);
      const before = { constraints: await countConstraints(), triggers: await triggersOn() };
      expect(before.constraints).toBeGreaterThan(1000);
      expect(before.triggers).toBeGreaterThan(10);
      await expect(stripForIsolation(guard)).rejects.toThrow(/isolation_strip_refused:jarvis_guard/);
      expect({ constraints: await countConstraints(), triggers: await triggersOn() }, "ingenting fjernet ved avvisning").toEqual(before);
      await markIsolationFixtureDatabase(guard);
      const summary = await stripForIsolation(guard);
      expect(summary.checksDropped).toBeGreaterThan(500);
      expect(await countConstraints()).toBe(0);
      expect(await triggersOn()).toBeLessThan(before.triggers);
    } finally {
      await guard.end();
    }
  }, 120_000);
});

describe("B2: NYE USER_OWNED-tabeller (fiks-runde 1, M2): person-avgrenset policy i linten OG atferdsbevis med jarvis.person_id", () => {
  const file = (sql: string): MigrationFile => ({ name: "900_mutant_user.sql", sql });
  const PERSON = "person_id = current_setting('jarvis.person_id', true)";
  const USR = (name: string, using: string, check: string = using): string => `-- jarvis-class: ${name} USER_OWNED
CREATE TABLE ${name} (id text PRIMARY KEY, person_id text NOT NULL, payload text NOT NULL DEFAULT '');
ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${name} FORCE ROW LEVEL SECURITY;
CREATE POLICY ${name}_p ON ${name} USING (${using}) WITH CHECK (${check});
GRANT SELECT, INSERT, UPDATE, DELETE ON ${name} TO jarvis_app;
`;
  const PERSONS = { tenantA: "iso-person-a", tenantB: "iso-person-b", space: CTX.space };

  async function runUser(name: string, sql: string): Promise<{ failures: readonly Violation[]; report: TableIsolationReport }> {
    // FERSK tilkobling: NULL-konteksten (innstillingen aldri satt) finnes kun der (se `savepointRunner`).
    return inFreshTx("jarvis_strict", async (c) => {
      await c.query(sql);
      const checked = await runSchemaClassChecks({ files: [...FILES, file(sql)], manifest: MANIFEST, db: c });
      await c.query("CREATE ROLE jarvis_app_probe NOLOGIN NOSUPERUSER NOBYPASSRLS; GRANT jarvis_app TO jarvis_app_probe");
      const env: IsolationEnv = { admin: c, asRuntime: savepointRunner(c, "jarvis_app_probe", CTX.space, { settings: personSettings }), catalog: await extractCatalog(c), ctx: PERSONS, ownerColumn: "person_id" };
      await seedIsolationRows(env, name);
      return { failures: checked.failures, report: await checkTableIsolation(env, name) };
    });
  }
  const ruleDetails = (v: readonly Violation[], rule: string): string[] => v.filter((f) => f.rule === rule).map((f) => f.detail);

  it("U00 kontroll: korrekt person-avgrenset USER_OWNED-tabell er grønn for linten OG bevist av person-harnisken (alle seks bevis)", async () => {
    const out = await runUser("usr_ok", USR("usr_ok", PERSON));
    expect(formatFailures(out.failures)).toBe("(ingen)");
    expect(out.report, JSON.stringify(out.report)).toMatchObject({ ok: true, read: "proven", noContext: "proven", insert: "proven", update: "proven", updateMove: "proven", delete: "proven" });
  });

  it("U01 drept: USING (current_setting('jarvis.person_id') IS NOT NULL) - refererer innstillingen, men avgrenser ingenting", async () => {
    const out = await runUser("usr_u01", USR("usr_u01", "current_setting('jarvis.person_id', true) IS NOT NULL"));
    expect(ruleDetails(out.failures, "user_policy_context")).toContain("usr_u01_p:using");
    expect(out.report.read).toMatch(/^failed:LEKKASJE/);
    expect(out.report.ok).toBe(false);
    results.push({ id: "U01", lint: true, behavior: true });
  });

  it("U02 drept: person-avgrenset OR true", async () => {
    const out = await runUser("usr_u02", USR("usr_u02", `${PERSON} OR true`));
    expect(ruleDetails(out.failures, "user_policy_context")).toContain("usr_u02_p:using");
    expect(out.report.read).toMatch(/^failed:LEKKASJE/);
    results.push({ id: "U02", lint: true, behavior: true });
  });

  it("U04 drept: tautologi uten kolonne (x = x på tenant-innstillingen): variabelfri, så Postgres feiler eller gir ingen rader - kontrollen (egne rader synlige) kan aldri bli grønn i harnisken", async () => {
    const out = await runUser("usr_u04", USR("usr_u04", "current_setting('jarvis.tenant_id', true) = current_setting('jarvis.tenant_id', true)"));
    expect(ruleDetails(out.failures, "user_policy_context")).toContain("usr_u04_p:using");
    expect(out.report.ok).toBe(false);
    expect(out.report.read).toMatch(/^failed:(kontroll|egen lesing feilet)/);
    results.push({ id: "U04", lint: true, behavior: true });
  });

  it("U05 drept: feil innstilling (jarvis.other) selv om kolonnen er person_id", async () => {
    const out = await runUser("usr_u05", USR("usr_u05", "person_id = current_setting('jarvis.other', true)"));
    expect(ruleDetails(out.failures, "user_policy_context")).toContain("usr_u05_p:using");
    expect(out.report.ok).toBe(false);
    results.push({ id: "U05", lint: true, behavior: true });
  });

  it("U06 drept: USING er person-avgrenset, men WITH CHECK er svakt (IS NOT NULL): en annen persons rad kan settes inn", async () => {
    const out = await runUser("usr_u06", USR("usr_u06", PERSON, "current_setting('jarvis.person_id', true) IS NOT NULL"));
    expect(ruleDetails(out.failures, "user_policy_context")).toEqual(["usr_u06_p:check"]);
    expect(out.report.insert).toMatch(/^failed:LEKKASJE/);
    expect(out.report.updateMove).toMatch(/^failed:LEKKASJE/);
    results.push({ id: "U06", lint: true, behavior: true });
  });

  it("U09 drept: separate per-kommando-policyer der INSERT-policyen mangler WITH CHECK: ufullstendig (Postgres avviser da ALLE inserts: ingen lekkasje, men tabellen er ubrukelig for appen); linten melder :check, og harniskens egen-insert-kontroll feiler", async () => {
    const sql = `-- jarvis-class: usr_u09 USER_OWNED
CREATE TABLE usr_u09 (id text PRIMARY KEY, person_id text NOT NULL, payload text NOT NULL DEFAULT '');
ALTER TABLE usr_u09 ENABLE ROW LEVEL SECURITY;
ALTER TABLE usr_u09 FORCE ROW LEVEL SECURITY;
CREATE POLICY usr_u09_sel ON usr_u09 FOR SELECT USING (${PERSON});
CREATE POLICY usr_u09_ins ON usr_u09 FOR INSERT;
CREATE POLICY usr_u09_upd ON usr_u09 FOR UPDATE USING (${PERSON}) WITH CHECK (${PERSON});
CREATE POLICY usr_u09_del ON usr_u09 FOR DELETE USING (${PERSON});
GRANT SELECT, INSERT, UPDATE, DELETE ON usr_u09 TO jarvis_app;
`;
    const out = await runUser("usr_u09", sql);
    expect(ruleDetails(out.failures, "user_policy_context")).toEqual(["usr_u09_ins:check"]);
    expect(out.report.insert).toMatch(/^failed:kontroll-insert \(egen eier A\) feilet: new row violates row-level security/);
    results.push({ id: "U09", lint: true, behavior: true });
  });

  it("U10 drept: UPDATE-policy med person-avgrenset USING men svak WITH CHECK (flytting til en annen person) og en SELECT-policy som er person-avgrenset: kun :check er feil", async () => {
    const sql = `-- jarvis-class: usr_u10 USER_OWNED
CREATE TABLE usr_u10 (id text PRIMARY KEY, person_id text NOT NULL, payload text NOT NULL DEFAULT '');
ALTER TABLE usr_u10 ENABLE ROW LEVEL SECURITY;
ALTER TABLE usr_u10 FORCE ROW LEVEL SECURITY;
CREATE POLICY usr_u10_sel ON usr_u10 FOR SELECT USING (${PERSON});
CREATE POLICY usr_u10_ins ON usr_u10 FOR INSERT WITH CHECK (${PERSON});
CREATE POLICY usr_u10_upd ON usr_u10 FOR UPDATE USING (${PERSON}) WITH CHECK (current_setting('jarvis.person_id', true) IS NOT NULL);
CREATE POLICY usr_u10_del ON usr_u10 FOR DELETE USING (${PERSON});
GRANT SELECT, INSERT, UPDATE, DELETE ON usr_u10 TO jarvis_app;
`;
    const out = await runUser("usr_u10", sql);
    expect(ruleDetails(out.failures, "user_policy_context")).toEqual(["usr_u10_upd:check"]);
    expect(out.report.updateMove).toMatch(/^failed:LEKKASJE/);
    expect(out.report.insert).toBe("proven");
    results.push({ id: "U10", lint: true, behavior: true });
  });

  it("U07 kontroll: medlemskapsformen (EXISTS mot person_tenants med jarvis.tenant_id, som people) godtas av linten for en ny USER_OWNED-tabell", async () => {
    const member = "EXISTS (SELECT 1 FROM person_tenants pt WHERE pt.person_id = usr_u07.person_id AND pt.tenant_id = current_setting('jarvis.tenant_id', true))";
    const out = await inTx(adminStrict, async (c) => {
      const sql = USR("usr_u07", member);
      await c.query(sql);
      return (await runSchemaClassChecks({ files: [...FILES, file(sql)], manifest: MANIFEST, db: c })).failures;
    });
    expect(formatFailures(out)).toBe("(ingen)");
  });

  it("U08 drept: medlemskapsform uten korrelasjon til raden (EXISTS ... WHERE tenant_id = innstilling): ser alle personer i tenanten", async () => {
    const uncorrelated = "EXISTS (SELECT 1 FROM person_tenants pt WHERE pt.tenant_id = current_setting('jarvis.tenant_id', true))";
    const out = await inTx(adminStrict, async (c) => {
      const sql = USR("usr_u08", uncorrelated);
      await c.query(sql);
      return (await runSchemaClassChecks({ files: [...FILES, file(sql)], manifest: MANIFEST, db: c })).failures;
    });
    expect(ruleDetails(out, "user_policy_context")).toContain("usr_u08_p:using");
    results.push({ id: "U08", lint: true, behavior: false });
  });
});
