import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "@jarvis/core";
import {
  extractCatalog,
  formatFailures,
  hasQuotedIdentifier,
  isTenantScoped,
  loadManifest,
  readMigrationFiles,
  runSchemaClassChecks,
  startLeasedEmbeddedPostgres,
  summarize,
  type Catalog,
  type MigrationFile,
  type Violation
} from "@jarvis/core/testing";

/**
 * WP-MC8a fiks-runde 2 (lint-soliditet): hullene den uavhengige delta-reviewen fant i selve linten, som varige tester mot en ekte migrert Postgres.
 *  - N3 (LOW): tokenizeren kjente ikke sitert identifikator (`"a'"`): `isTenantScoped` godkjente et uttrykk som er `true` for alle rader der kolonnen er NULL. Feil lukket nå.
 *  - N2 (LOW): en policy rettet mot en FORELDER til `jarvis_definer` var usynlig for `definer_access` (kun policyer som lister jarvis_definer selv ble samlet).
 *  - N1 (LOW): ALLE medlemmer av `jarvis_app` ble regnet som runtime-identitet (admin-medlemskap uten arve-/bytte-rett og SUPERUSER-medlemmer ga falske positiver).
 * Hvert tilfelle kjøres i en transaksjon som alltid rulles tilbake (DDL, inkl. roller og medlemskap, er transaksjonell i Postgres). Syntetiske migrasjoner bruker prefikset 900.
 */
const MIGRATIONS_DIR = fileURLToPath(new URL("../src/db/migrations", import.meta.url));
const FILES = readMigrationFiles(MIGRATIONS_DIR);
const MANIFEST = loadManifest();
const TENANT = "tenant_id = current_setting('jarvis.tenant_id', true)";
const PERSON = "person_id = current_setting('jarvis.person_id', true)";

let stop: (() => Promise<void>) | undefined;
let port = 0;
let admin: pg.Pool;

const open = (database: string): pg.Pool => {
  const pool = new pg.Pool({ host: "127.0.0.1", port, database, user: "postgres", password: "pw" });
  pool.on("error", () => undefined);
  return pool;
};

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-pg-mc8a-sound-"));
  const leased = await startLeasedEmbeddedPostgres((p) => new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port: p, persistent: false }));
  stop = leased.stop;
  port = leased.port;
  await leased.postgres.createDatabase("jarvis_sound");
  admin = open("jarvis_sound");
  await runMigrations(admin);
}, 300_000);

afterAll(async () => {
  await admin?.end();
  await stop?.();
}, 120_000);

/** Kjør `fn` i en transaksjon som alltid rulles tilbake (DDL inkl. roller er transaksjonell). */
async function inTx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    return await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    c.release();
  }
}

/** `sql` (kjørt som superbruker) + hele linten mot det migrerte skjemaet; `extra` er syntetiske nye migrasjonsfiler (prefiks 900). */
async function lintAfter(sql: string, extra: readonly MigrationFile[] = []): Promise<{ failures: readonly Violation[]; catalog: Catalog }> {
  return inTx(async (c) => {
    if (sql !== "") await c.query(sql);
    const result = await runSchemaClassChecks({ files: [...FILES, ...extra], manifest: MANIFEST, db: c });
    return { failures: result.failures, catalog: result.catalog as Catalog };
  });
}

/** `regel:detalj` for alle brudd, sortert: sammenlignes eksakt (ikke bare «minst ett brudd»). */
const pairs = (failures: readonly Violation[]): string[] => failures.map((f) => `${f.rule}:${f.table ?? ""}:${f.detail}`).sort();

describe("kontroll: det umuterte, migrerte skjemaet er grønt (utgangspunktet for alle tilfellene under)", () => {
  it("ingen brudd, ingen medlemmer, ingen foreldre", async () => {
    const { failures, catalog } = await lintAfter("");
    expect(formatFailures(failures)).toBe("(ingen)");
    expect(catalog.runtimeMembers).toEqual([]);
    expect(catalog.runtimeParents).toEqual([]);
  });
});

describe("N3: sitert identifikator i en policy (tokenizeren veksler på `'` også inni `\"...\"`): feil lukket", () => {
  const file = (sql: string): MigrationFile => ({ name: "900_n3.sql", sql });
  const TABLE = (name: string, using: string, check: string, cls: "ORG_OWNED" | "USER_OWNED" = "ORG_OWNED"): string => `-- jarvis-class: ${name} ${cls}
CREATE TABLE ${name} (
  id text PRIMARY KEY,
  ${cls === "ORG_OWNED" ? "tenant_id text NOT NULL REFERENCES tenants (tenant_id)," : "person_id text NOT NULL,"}
  "a'" text,
  "b(" integer,
  "Order" integer
);
${cls === "ORG_OWNED" ? `CREATE INDEX ${name}_tenant_idx ON ${name} (tenant_id);\n` : ""}ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${name} FORCE ROW LEVEL SECURITY;
CREATE POLICY ${name}_p ON ${name} USING (${using}) WITH CHECK (${check});
GRANT SELECT, INSERT, UPDATE, DELETE ON ${name} TO jarvis_app;
`;
  const REVIEWER = (setting: string): string => `("a'" IS NULL) OR (("a'" IS NULL) AND (${setting}) AND ("b(" = 2))`;
  const run = (sql: string): Promise<{ failures: readonly Violation[] }> => lintAfter(sql, [file(sql)]);

  it("kontroll: den kanoniske ORG_OWNED-tabellen med de samme sitert-navn-kolonnene (ingen sitert identifikator i policyen) er grønn", async () => {
    const { failures } = await run(TABLE("n3_ok", TENANT, TENANT));
    expect(formatFailures(failures)).toBe("(ingen)");
  });

  it("reviewerens N3-policy på en ORG_OWNED-tabell gir `policy_scope` på USING - og lekkasjen er EKTE (en annen tenants rader er synlige under tenant-kontekst A)", async () => {
    const sql = TABLE("n3_leak", REVIEWER(TENANT), TENANT);
    const { failures } = await run(sql);
    expect(pairs(failures)).toEqual(["policy_scope:n3_leak:n3_leak_p:using"]);
    // Beviset for at bruddet er ekte: med runtime-rollen under tenant A ser vi B-radene (kolonnen «a'» er NULL).
    const seen = await inTx(async (c) => {
      await c.query(sql);
      await c.query("INSERT INTO tenants (tenant_id, name, kind) VALUES ('n3-a', 'A', 'business'), ('n3-b', 'B', 'business')");
      await c.query("INSERT INTO n3_leak (id, tenant_id) VALUES ('r-a', 'n3-a'), ('r-b', 'n3-b')");
      await c.query("SET LOCAL ROLE jarvis_app");
      await c.query("SELECT set_config('jarvis.tenant_id', 'n3-a', true)");
      return (await c.query("SELECT tenant_id FROM n3_leak ORDER BY tenant_id")).rows.map((r) => String(r["tenant_id"]));
    });
    expect(seen, "policyen lekker B-raden til tenant A").toEqual(["n3-a", "n3-b"]);
  });

  it("samme uttrykk i WITH CHECK (en annen tenants rad kan settes inn) gir `policy_scope` på :check", async () => {
    const { failures } = await run(TABLE("n3_check", TENANT, REVIEWER(TENANT)));
    expect(pairs(failures)).toEqual(["policy_scope:n3_check:n3_check_p:check"]);
  });

  it("USER_OWNED: reviewerens form med person-innstillingen gir `user_policy_context` (isPersonScoped har samme vakt)", async () => {
    const { failures } = await run(TABLE("n3_user", REVIEWER(PERSON), PERSON, "USER_OWNED"));
    expect(pairs(failures)).toEqual(["user_policy_context:n3_user:n3_user_p:using"]);
  });

  it("FEIL LUKKET (bevisst): en policy som ER trygg, men bruker en sitert kolonne (`\"Order\"`), avvises også; skrevet om uten sitert identifikator er den grønn", async () => {
    const quoted = await run(TABLE("n3_fc", `(${TENANT}) AND ("Order" > 1)`, TENANT));
    expect(pairs(quoted.failures)).toEqual(["policy_scope:n3_fc:n3_fc_p:using"]);
    const rewritten = await run(TABLE("n3_fc2", TENANT, TENANT));
    expect(formatFailures(rewritten.failures)).toBe("(ingen)");
  });

  it("ingen ekte policy i det migrerte skjemaet bruker sitert identifikator: vakten endrer ikke klassifiseringen av noen eksisterende policy (kontroll mot den ekte katalogen)", async () => {
    const catalog = await extractCatalog(admin);
    expect(catalog.policies.length).toBeGreaterThan(300);
    const quoted = catalog.policies.filter((p) => [p.using, p.withCheck].some((e) => e !== null && /"/.test(e.replace(/'(?:[^']|'')*'/g, "''"))));
    expect(quoted.map((p) => `${p.table}.${p.name}`)).toEqual([]);
  });

  it("linten leser pg_get_expr-teksten, ikke migrasjonsteksten: Postgres siterer `\"a'\"` og `\"b(\"` i policyen, så vakten ser dem", async () => {
    const out = await inTx(async (c) => {
      await c.query(TABLE("n3_deparse", REVIEWER(TENANT), TENANT));
      return (await c.query("SELECT pg_get_expr(polqual, polrelid) AS q FROM pg_policy WHERE polname = 'n3_deparse_p'")).rows[0]?.["q"];
    });
    expect(String(out)).toContain(`"a'"`);
    expect(String(out)).toContain(`"b("`);
  });

  it("pg_get_expr skriver aldri E'..' eller dollar-siterte konstanter, og bakstrek/linjeskift/apostrof i strenger endrer ikke klassifiseringen: tokenizeren leser dem riktig", async () => {
    const out = await inTx(async (c) => {
      await c.query("CREATE TABLE n3_const (id text PRIMARY KEY, note text, tenant_id text)");
      const forms = [`note = E'it\\'s' AND ${TENANT}`, `note = $$a'b$$ AND ${TENANT}`, `note = 'back\\slash' AND ${TENANT}`, `note = E'x\\\\y\\nz' AND ${TENANT}`, `note = 'a\nb' AND ${TENANT}`, `note = 'say "hi" it''s' AND ${TENANT}`];
      const texts: string[] = [];
      let n = 0;
      for (const form of forms) {
        n += 1;
        await c.query(`CREATE POLICY n3_const_${n} ON n3_const USING (${form})`);
        texts.push(String((await c.query("SELECT pg_get_expr(polqual, polrelid) AS q FROM pg_policy WHERE polname = $1", [`n3_const_${n}`])).rows[0]?.["q"]));
      }
      return texts;
    });
    expect(out).toHaveLength(6);
    for (const text of out) {
      expect(text, text).not.toMatch(/\bE'/);
      expect(text, text).not.toContain("$$");
      expect(hasQuotedIdentifier(text), text).toBe(false);
      expect(isTenantScoped(text), text).toBe(true);
    }
  });
});

describe("N2: en policy rettet mot en ROLLE jarvis_definer arver gjennom (en forelder) er en definer-policy: `definer_access` frosset", () => {
  /** `definer_access`-teksten for en policy (se `CatalogDefinerAccess.policies`): navn|P/R|kommando|using=..|check=.. */
  const text = (name: string, kind: "P" | "R", cmd: string, using: string, check = "-"): string => `policy:${name}|${kind}|${cmd}|using=${using}|check=${check}`;
  const WEAK = "(tenant_id IS NOT NULL)";
  const policy = (name: string, to: string, table = "tasks", using = "tenant_id IS NOT NULL", kind = "PERMISSIVE", cmd = "SELECT"): string => `CREATE POLICY ${name} ON ${table} AS ${kind} FOR ${cmd} TO ${to} USING (${using});`;
  const Q19 = `CREATE ROLE q_dpar NOLOGIN; GRANT q_dpar TO jarvis_definer; ${policy("q19", "q_dpar")}`;

  it("kontroll: `definer_access` i manifestet (8 tabeller) er NØYAKTIG det katalogen leser: ingen manifestendring følger av fiksen", async () => {
    const { catalog } = await lintAfter("");
    expect(catalog.definerAccess.map((a) => a.table)).toEqual(Object.keys(MANIFEST.definer_access).sort());
    expect(Object.keys(MANIFEST.definer_access)).toHaveLength(8);
    for (const a of catalog.definerAccess) {
      expect(a.privileges, a.table).toEqual(MANIFEST.definer_access[a.table]?.privileges);
      expect(a.policies, a.table).toEqual(MANIFEST.definer_access[a.table]?.policies);
    }
  });

  it("Q19 (reviewerens MISS): `GRANT q TO jarvis_definer` + policy `TO q USING (tenant_id IS NOT NULL)` på tasks gir `definer_access_unlisted` (var grønn: policyen listet ikke jarvis_definer selv)", async () => {
    const { failures, catalog } = await lintAfter(Q19);
    expect(pairs(failures)).toEqual([`definer_access_unlisted:tasks:${text("q19", "P", "SELECT", WEAK)}`]);
    expect(catalog.definerAccess.find((a) => a.table === "tasks")?.policies).toContain(`q19|P|SELECT|using=${WEAK}|check=-`);
  });

  it("transitivt: definer er medlem av p som er medlem av gp, og policyen er rettet mot gp - også på en tabell definer ikke har noen GRANT på (policyen alene utvider radsynet)", async () => {
    const { failures } = await lintAfter(`CREATE ROLE gp NOLOGIN; CREATE ROLE p NOLOGIN; GRANT gp TO p; GRANT p TO jarvis_definer; ${policy("q19b", "gp", "sites")}`);
    expect(pairs(failures)).toEqual([`definer_access_unlisted:sites:${text("q19b", "P", "SELECT", WEAK)}`]);
  });

  it("konservativt: også et medlemskap uten arv (`INHERIT FALSE`, `SET FALSE`: `pg_has_role(.., 'MEMBER')`) teller; en SECURITY DEFINER-kropp kan ikke SET ROLE, men listen skal ikke avhenge av en senere ALTER/GRANT", async () => {
    const { failures } = await lintAfter(`CREATE ROLE q_noinh NOLOGIN; GRANT q_noinh TO jarvis_definer WITH INHERIT FALSE, SET FALSE; ${policy("q19c", "q_noinh")}`);
    expect(pairs(failures)).toEqual([`definer_access_unlisted:tasks:${text("q19c", "P", "SELECT", WEAK)}`]);
  });

  it("RESTRICTIVE og flere kommandoer: markøren (P/R) og kommandoen står i teksten; en FOR ALL-policy med WITH CHECK listes med begge uttrykk", async () => {
    const restrictive = await lintAfter(`CREATE ROLE q_dpar NOLOGIN; GRANT q_dpar TO jarvis_definer; ${policy("q19r", "q_dpar", "tasks", "tenant_id IS NOT NULL", "RESTRICTIVE")}`);
    expect(pairs(restrictive.failures)).toEqual([`definer_access_unlisted:tasks:${text("q19r", "R", "SELECT", WEAK)}`]);
    const all = await lintAfter("CREATE ROLE q_dpar NOLOGIN; GRANT q_dpar TO jarvis_definer; CREATE POLICY q19a ON sites FOR ALL TO q_dpar USING (tenant_id IS NOT NULL) WITH CHECK (tenant_id IS NOT NULL);");
    expect(pairs(all.failures)).toEqual([`definer_access_unlisted:sites:${text("q19a", "P", "ALL", WEAK, WEAK)}`]);
  });

  it("en policy for BÅDE en forelder og runtime-rollen gir både `policy_scope` (runtime) og `definer_access_unlisted` (definer); `policy_true` på forelderen gir i tillegg `policy_true`", async () => {
    const both = await lintAfter("CREATE ROLE q_dpar NOLOGIN; GRANT q_dpar TO jarvis_definer; CREATE POLICY q19m ON tasks FOR SELECT TO q_dpar, jarvis_app USING (tenant_id IS NOT NULL);");
    expect(pairs(both.failures)).toEqual([`definer_access_unlisted:tasks:${text("q19m", "P", "SELECT", WEAK)}`, "policy_scope:tasks:q19m:using"]);
    const tautology = await lintAfter(`CREATE ROLE q_dpar NOLOGIN; GRANT q_dpar TO jarvis_definer; ${policy("q19t", "q_dpar", "sites", "true")}`);
    expect(pairs(tautology.failures)).toEqual([`definer_access_unlisted:sites:${text("q19t", "P", "SELECT", "true")}`, "policy_true:sites:q19t:using"]);
  });

  it("grensen er uendret: en policy for PUBLIC er ikke en definer-policy (den gjelder alle og lintes som runtime-policy), og en policy for et MEDLEM av jarvis_definer (feil retning) gjelder ikke definer", async () => {
    const pub = await lintAfter("CREATE POLICY q19p ON tasks FOR SELECT USING (tenant_id IS NOT NULL);");
    expect(pairs(pub.failures)).toEqual(["policy_scope:tasks:q19p:using"]);
    const child = await lintAfter(`CREATE ROLE q_child NOLOGIN; GRANT jarvis_definer TO q_child; ${policy("q19child", "q_child")}`);
    expect(formatFailures(child.failures)).toBe("(ingen)");
  });

  it("utvei: en bevisst policy for en definer-forelder FRYSES i manifestets `definer_access` (en synlig, pinnet endring: ratchet-testen); da er den grønn, og uten oppføringen feiler den", async () => {
    const tasks = MANIFEST.definer_access["tasks"];
    expect(tasks).toBeDefined();
    const frozen = { ...MANIFEST, definer_access: { ...MANIFEST.definer_access, tasks: { ...tasks, policies: [...(tasks?.policies ?? []), `q19|P|SELECT|using=${WEAK}|check=-`].sort() } } } as unknown as typeof MANIFEST;
    const withEntry = await inTx(async (c) => {
      await c.query(Q19);
      return (await runSchemaClassChecks({ files: FILES, manifest: frozen, db: c })).failures;
    });
    expect(formatFailures(withEntry)).toBe("(ingen)");
    const without = await lintAfter(Q19);
    expect(without.failures.map((f) => f.rule)).toEqual(["definer_access_unlisted"]);
  });
});

describe("N1: medlemmer av jarvis_app som ikke er runtime-identiteter (ren admin-delegering, SUPERUSER) gir ingen falske positiver; et ekte medlem med arve-/bytte-rett slippes aldri gjennom", () => {
  const PLAIN = "LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE";
  const member = (role: string, options = ""): string => `GRANT jarvis_app TO ${role}${options === "" ? "" : ` WITH ${options}`};`;
  const names = (roles: readonly { name: string }[]): string[] => roles.map((r) => r.name).sort();
  const lint = (sql: string): Promise<{ failures: readonly Violation[]; catalog: Catalog }> => lintAfter(sql);

  it("kontroll (Q00/Q21): produksjonsmønsteret (`ensureRuntimeRole`: LOGIN-medlem, NOSUPERUSER/NOBYPASSRLS, ingen direkte GRANT) er grønt, og medlemmet evalueres", async () => {
    const { failures, catalog } = await lint(`CREATE ROLE q_prod ${PLAIN} PASSWORD 'q-prod-1'; ${member("q_prod")}`);
    expect(formatFailures(failures)).toBe("(ingen)");
    expect(names(catalog.runtimeMembers)).toEqual(["q_prod"]);
  });

  it("kontroll (Q05/Q06): harmløse direkte rettigheter på et medlem (CONNECT, USAGE public, search_path) er grønne, og en rolle med pg_monitor som IKKE er medlem av jarvis_app er usynlig", async () => {
    const harmless = await lint(`CREATE ROLE q_ok ${PLAIN}; ${member("q_ok")} GRANT CONNECT ON DATABASE jarvis_sound TO q_ok; GRANT USAGE ON SCHEMA public TO q_ok; ALTER ROLE q_ok SET search_path = public;`);
    expect(formatFailures(harmless.failures)).toBe("(ingen)");
    const monitor = await lint(`CREATE ROLE q_mon LOGIN NOSUPERUSER; GRANT pg_monitor TO q_mon; CREATE ROLE q_ok2 ${PLAIN}; ${member("q_ok2")}`);
    expect(formatFailures(monitor.failures)).toBe("(ingen)");
  });

  it("Q01: en SUPERUSER-rolle med GRANT jarvis_app (SET ROLE-testmønsteret) gir ÉN melding (`runtime_role_unsafe`), ikke hundrevis av privilegie-/eierskapsbrudd på hver tabell", async () => {
    const { failures, catalog } = await lint(`CREATE ROLE q_su LOGIN SUPERUSER; ${member("q_su")}`);
    expect(pairs(failures)).toEqual(["runtime_role_unsafe::q_su:SUPERUSER"]);
    expect(failures[0]?.message).toContain("SUPERUSER-medlem");
    expect(names(catalog.runtimeMembers)).toEqual(["q_su"]);
  });

  it("Q01 variasjoner: en SUPERUSER-medlem som også er medlem av en annen rolle (forelder), og en SUPERUSER-medlem NEDERST i en kjede (medlem av et vanlig medlem), gir fortsatt kun den ene meldingen", async () => {
    const withParent = await lint(`CREATE ROLE q_grp NOLOGIN; CREATE ROLE q_su LOGIN SUPERUSER IN ROLE q_grp; ${member("q_su")}`);
    expect(pairs(withParent.failures)).toEqual(["runtime_role_unsafe::q_su:SUPERUSER"]);
    const transitive = await lint(`CREATE ROLE q_m1 ${PLAIN}; ${member("q_m1")} CREATE ROLE q_su LOGIN SUPERUSER; GRANT q_m1 TO q_su;`);
    expect(pairs(transitive.failures)).toEqual(["runtime_role_unsafe::q_su:SUPERUSER"]);
    expect(names(transitive.catalog.runtimeMembers)).toEqual(["q_m1", "q_su"]);
  });

  it("hull-kontroll: kun SUPERUSER utelates fra evalueringen. Et BYPASSRLS-medlem (ikke superuser) med en direkte TRUNCATE gir fortsatt BÅDE `runtime_role_unsafe` og `app_dangerous_privilege`", async () => {
    const { failures } = await lint(`CREATE ROLE q_bp LOGIN NOSUPERUSER BYPASSRLS; ${member("q_bp")} GRANT TRUNCATE ON tasks TO q_bp;`);
    expect(pairs(failures)).toEqual(["app_dangerous_privilege:tasks:TRUNCATE", "runtime_role_unsafe::q_bp:BYPASSRLS"]);
  });

  it("Q02 (kjent atferd, dokumentert): en CREATEROLE-admin som er ekte medlem (arv og SET, standardvalgene) flagges fortsatt: den kan ikke skilles fra en kompromittert runtime-innlogging; ikke GRANT jarvis_app til admin-roller", async () => {
    const { failures } = await lint(`CREATE ROLE q_cr LOGIN CREATEROLE; ${member("q_cr")}`);
    expect(pairs(failures)).toEqual(["runtime_role_unsafe::q_cr:CREATEROLE"]);
  });

  it("Q03: en delegert admin med KUN ADMIN OPTION (INHERIT FALSE, SET FALSE) er ingen runtime-identitet: grønt, men synlig som ignorert medlem", async () => {
    const { failures, catalog } = await lint(`CREATE ROLE q_adm LOGIN CREATEROLE; ${member("q_adm", "ADMIN OPTION, INHERIT FALSE, SET FALSE")}`);
    expect(formatFailures(failures)).toBe("(ingen)");
    expect(names(catalog.runtimeMembers)).toEqual([]);
    expect(names(catalog.runtimeIgnoredMembers)).toEqual(["q_adm"]);
  });

  it("Q03 variasjoner: den ignorerte admin-en kan ha direkte rettigheter og være medlem av andre roller uten at det telles som runtime-risiko (den er ikke runtime), også når den er SUPERUSER", async () => {
    const { failures } = await lint(`CREATE ROLE q_adm2 LOGIN CREATEROLE; ${member("q_adm2", "ADMIN OPTION, INHERIT FALSE, SET FALSE")} GRANT pg_monitor TO q_adm2; GRANT TRUNCATE ON tasks TO q_adm2;`);
    expect(formatFailures(failures)).toBe("(ingen)");
    const superAdmin = await lint(`CREATE ROLE q_adm3 LOGIN SUPERUSER; ${member("q_adm3", "ADMIN OPTION, INHERIT FALSE, SET FALSE")}`);
    expect(formatFailures(superAdmin.failures)).toBe("(ingen)");
    expect(names(superAdmin.catalog.runtimeIgnoredMembers)).toEqual(["q_adm3"]);
  });

  it("Q04: PG16 skaper-medlemskap (en CREATEROLE-bruker oppretter runtime-innloggingen `IN ROLE jarvis_app` og får selv kun ADMIN OPTION på den) er grønt; innloggingen er et ekte medlem", async () => {
    const { failures, catalog } = await lint(
      `CREATE ROLE q_cr4 LOGIN CREATEROLE; ${member("q_cr4", "ADMIN OPTION, INHERIT FALSE, SET FALSE")} SET ROLE q_cr4; CREATE ROLE q_rt4 ${PLAIN} IN ROLE jarvis_app; RESET ROLE;`
    );
    expect(formatFailures(failures)).toBe("(ingen)");
    expect(names(catalog.runtimeMembers)).toEqual(["q_rt4"]);
    expect(names(catalog.runtimeIgnoredMembers)).toEqual(["q_cr4"]);
  });

  it("Q20: CREATEROLE-brukeren oppretter runtime-innloggingen uten IN ROLE, en superbruker gir GRANT jarvis_app: skaperen har kun ADMIN OPTION på innloggingen (forutsetningen er asserter) og er ikke medlem av jarvis_app: grønt", async () => {
    const { failures, catalog } = await inTx(async (c) => {
      await c.query(`CREATE ROLE q_cr20 LOGIN CREATEROLE; SET ROLE q_cr20; CREATE ROLE q_rt20 ${PLAIN}; RESET ROLE; ${member("q_rt20")}`);
      // Forutsetningen (PG 16): skaperen er medlem av den NYE rollen med admin_option, men uten arv og uten SET (createrole_self_grant er tom som standard).
      const edge = (await c.query("SELECT admin_option, inherit_option, set_option FROM pg_auth_members WHERE roleid = 'q_rt20'::regrole AND member = 'q_cr20'::regrole")).rows[0];
      expect(edge, "PG skaper-medlemskap").toEqual({ admin_option: true, inherit_option: false, set_option: false });
      const result = await runSchemaClassChecks({ files: FILES, manifest: MANIFEST, db: c });
      return { failures: result.failures, catalog: result.catalog as Catalog };
    });
    expect(formatFailures(failures)).toBe("(ingen)");
    expect(names(catalog.runtimeMembers)).toEqual(["q_rt20"]);
    expect(names(catalog.runtimeIgnoredMembers)).toEqual(["q_cr20"]);
  });

  it("sikkerhetsregelen: et medlem med KUN arv (SET FALSE), KUN SET (INHERIT FALSE) eller begge (standard) slippes aldri gjennom: BYPASSRLS-medlemmer flagges i alle tre, og kun (FALSE, FALSE) ignoreres", async () => {
    for (const [options, flagged] of [["INHERIT TRUE, SET FALSE", true], ["INHERIT FALSE, SET TRUE", true], ["INHERIT TRUE, SET TRUE", true], ["ADMIN OPTION, INHERIT TRUE, SET FALSE", true], ["ADMIN OPTION, INHERIT FALSE, SET TRUE", true], ["INHERIT FALSE, SET FALSE", false], ["ADMIN OPTION, INHERIT FALSE, SET FALSE", false]] as const) {
      const { failures } = await lint(`CREATE ROLE q_h LOGIN BYPASSRLS; ${member("q_h", options)}`);
      expect(pairs(failures), options).toEqual(flagged ? ["runtime_role_unsafe::q_h:BYPASSRLS"] : []);
    }
  });

  it("sikkerhetsregelen, transitivt: et medlem NEDERST i en kjede ignoreres kun når en kant på veien til jarvis_app er (FALSE, FALSE); ellers flagges det", async () => {
    const chain = (edge: string): string => `CREATE ROLE q_m1 NOLOGIN; ${member("q_m1", edge)} CREATE ROLE q_m2 LOGIN BYPASSRLS; GRANT q_m1 TO q_m2;`;
    expect(pairs((await lint(chain("INHERIT FALSE, SET FALSE"))).failures)).toEqual([]);
    expect(pairs((await lint(chain("INHERIT TRUE, SET FALSE"))).failures)).toEqual(["runtime_role_unsafe::q_m2:BYPASSRLS"]);
    expect(pairs((await lint(chain("INHERIT FALSE, SET TRUE"))).failures)).toEqual(["runtime_role_unsafe::q_m2:BYPASSRLS"]);
    // kanten NEDERST er (FALSE, FALSE) mens kanten opp til jarvis_app er vanlig: q_m2 når ikke jarvis_app
    const lower = await lint(`CREATE ROLE q_m1 NOLOGIN; ${member("q_m1")} CREATE ROLE q_m2 LOGIN BYPASSRLS; GRANT q_m1 TO q_m2 WITH INHERIT FALSE, SET FALSE;`);
    expect(pairs(lower.failures)).toEqual([]);
    // to veier: en ignorert og en brukbar: medlemmet er et ekte medlem (og q_m1, som medlemmet også er medlem av, er en FORELDER til en ekte runtime-identitet: default deny)
    const twoPaths = await lint(`CREATE ROLE q_m1 NOLOGIN; ${member("q_m1", "INHERIT FALSE, SET FALSE")} CREATE ROLE q_m3 NOLOGIN; ${member("q_m3")} CREATE ROLE q_m2 LOGIN BYPASSRLS; GRANT q_m1 TO q_m2; GRANT q_m3 TO q_m2;`);
    expect(pairs(twoPaths.failures)).toEqual(["runtime_parent_not_allowlisted::q_m1", "runtime_role_unsafe::q_m2:BYPASSRLS"]);
  });

  it("FORELDRE er uendret: en kant OPPOVER fra runtime-rollen teller uansett valg (en ADMIN OPTION-kant kan gi seg selv SET): (FALSE, FALSE) mot en BYPASSRLS-forelder flagges fortsatt", async () => {
    const { failures } = await lint("CREATE ROLE q_bpp NOLOGIN BYPASSRLS; GRANT q_bpp TO jarvis_app WITH ADMIN OPTION, INHERIT FALSE, SET FALSE;");
    expect(pairs(failures)).toEqual(["runtime_parent_not_allowlisted::q_bpp", "runtime_role_unsafe::parent:q_bpp:BYPASSRLS"]);
    // to ledd opp: også den ØVRE kanten kan være (FALSE, FALSE) og teller
    const twoLevels = await lint("CREATE ROLE q_gp NOLOGIN BYPASSRLS; CREATE ROLE q_p NOLOGIN; GRANT q_gp TO q_p WITH ADMIN OPTION, INHERIT FALSE, SET FALSE; GRANT q_p TO jarvis_app;");
    expect(pairs(twoLevels.failures)).toEqual(["runtime_parent_not_allowlisted::q_gp", "runtime_parent_not_allowlisted::q_p", "runtime_role_unsafe::parent:q_gp:BYPASSRLS"]);
  });

  it("roller som mangler: uten runtime-rolle og/eller uten DEFINER-rolle kaster katalogutdraget ikke (parameterindeksene for definer-policyene), og det som finnes leses fortsatt", async () => {
    const both = await extractCatalog(admin);
    expect(both.runtimeRoleRecord?.name).toBe("jarvis_app");
    expect(both.definerAccess.length).toBe(8);
    const noRuntime = await extractCatalog(admin, { runtimeRole: "no_such_runtime_role" });
    expect(noRuntime.runtimeRoleRecord).toBeNull();
    expect(noRuntime.runtimeMembers).toEqual([]);
    expect(noRuntime.runtimeIgnoredMembers).toEqual([]);
    expect(noRuntime.definerAccess, "definer-policyene leses uten runtime-rolle").toEqual(both.definerAccess);
    expect(noRuntime.policies.filter((p) => p.appliesToDefiner).map((p) => p.name)).toEqual(both.policies.filter((p) => p.appliesToDefiner).map((p) => p.name));
    const noDefiner = await extractCatalog(admin, { definerRole: "no_such_definer_role" });
    expect(noDefiner.definerAccess).toEqual([]);
    expect(noDefiner.policies.some((p) => p.appliesToDefiner)).toBe(false);
    expect(noDefiner.runtimeRoleRecord?.name).toBe("jarvis_app");
    const neither = await extractCatalog(admin, { runtimeRole: "no_such_runtime_role", definerRole: "no_such_definer_role" });
    expect(neither.definerAccess).toEqual([]);
    expect(neither.policies.length).toBe(both.policies.length);
  });

  it("de ignorerte medlemmene står i oppsummeringen (aldri stille ignorert), og ikke når det ikke finnes noen", async () => {
    const lines = await inTx(async (c) => {
      await c.query(`CREATE ROLE q_adm LOGIN CREATEROLE; ${member("q_adm", "ADMIN OPTION, INHERIT FALSE, SET FALSE")}`);
      return summarize(await runSchemaClassChecks({ files: FILES, manifest: MANIFEST, db: c }));
    });
    expect(lines.filter((l) => l.includes("ignorerte"))).toEqual(["ignorerte medlemskap av jarvis_app uten arv og uten SET (ren admin-delegering, ikke runtime): q_adm"]);
    const none = await inTx(async (c) => summarize(await runSchemaClassChecks({ files: FILES, manifest: MANIFEST, db: c })));
    expect(none.some((l) => l.includes("ignorerte"))).toBe(false);
  });
});
