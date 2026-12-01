import { randomUUID, createHash } from "node:crypto";
import type { Catalog, CatalogColumn, Queryable } from "./catalog.ts";

/**
 * WP-MC8a K4: NEGATIV ORG-A/B-FIXTURE. For en ORG_OWNED-tabell seedes rader for to tenants (A og B), og med RUNTIME-rollen (aldri en superbruker) bevises, i BEGGE retninger
 * (A mot B og B mot A):
 *  - LESING:     under kontekst A gir B-rader 0 treff (filtrert OG ufiltrert telling), egne A-rader er synlige (kontroll), og omvendt,
 *  - UTEN KONTEKST: ingenting synlig, ingenting kan endres/slettes og ingenting kan settes inn, både med innstillingen ALDRI SATT (NULL, kun på en fersk tilkobling) og med en tom streng,
 *  - INSERT:     en B-rad under kontekst A avvises av RLS (WITH CHECK), mens en egen A-rad godtas (kontroll), og omvendt,
 *  - UPDATE:     B-rader kan ikke endres (0 rader), A-rader kan (kontroll), og en A-rad kan ikke flyttes til tenant B (WITH CHECK), og omvendt,
 *  - DELETE:     B-rader kan ikke slettes (0 rader), A-rader kan (kontroll), og omvendt.
 * Hver kontroll (egen tenant virker) gjør beviset ikke-vakuøst: et angrep som feiler fordi tabellen er utilgjengelig for alle, eller fordi raden er ugyldig,
 * regnes ikke som et RLS-bevis (et angrep som stoppes av en constraint/trigger i stedet for RLS er `failed:`, ikke `proven`). Mangler runtime-rollen GRANT for en
 * operasjon, rapporteres den ærlig som `denied_by_grant` (ikke «bevist av RLS»).
 *
 * USER_OWNED-tabeller bevises likt med `ownerColumn: "person_id"` og en kontekst som setter `jarvis.person_id` (`personSettings`); `ctx.tenantA/tenantB` er da to person-id-er.
 *
 * Harnisken er et BLACK-BOX-bevis for to kjente subjekter og seedede rader. Den finner IKKE en bakdør for en tredje, ukjent verdi (`... OR tenant_id = 'x'`) eller en
 * datastyrt lekkasje (`... OR bank_name = 'public'` når de seedede radene ikke har den verdien): det er linten (`policy_scope`, strengt `tenant_id = current_setting(..)`)
 * som fanger slike uttrykk. De to er KOMPLEMENTÆRE (runbook §7): linten leser policyteksten, harnisken beviser atferden til runtime-rollen.
 *
 * Radene lages enten av en tabellspesifikk `RowFactory` (gyldige rader, f.eks. mot en database med alle constraints), eller AUTOMATISK fra katalogen mot en
 * fixture-database der datagyldighets-constraints (CHECK/FK) er fjernet og brukertriggere er av (`stripForIsolation`): RLS, policyer, GRANT, eierskap og
 * FORCE er uberørt, og `fingerprintRls` beviser at de er identiske med den strenge databasen.
 */

export interface IsolationContext {
  /** Eier A (tenant-id, eller person-id for en USER_OWNED-tabell med `ownerColumn: "person_id"`). */
  readonly tenantA: string;
  /** Eier B (se `tenantA`). */
  readonly tenantB: string;
  /** Verdi for minnerom-kolonnen (`memory_space_id`/`space`) og for `jarvis.memory_spaces` i kontekst A/B. */
  readonly space: string;
}

export const DEFAULT_ISOLATION_CONTEXT: IsolationContext = { tenantA: "iso-tenant-a", tenantB: "iso-tenant-b", space: "personal" };

/** Kolonnen som bærer eieren av raden: `tenant_id` (ORG_OWNED) eller `person_id` (USER_OWNED). */
export type OwnerColumn = "tenant_id" | "person_id";

/**
 * Innstillingene (GUC-ene) en kontekst for én eier består av. FØRSTE oppføring er den som avgrenser raden (`jarvis.tenant_id` / `jarvis.person_id`); den brukes også til å
 * bevise at en NULL-kontekst er ekte NULL.
 */
export type ContextSettings = (subject: string, space: string) => ReadonlyArray<readonly [name: string, value: string]>;
export const tenantSettings: ContextSettings = (subject, space) => [["jarvis.tenant_id", subject], ["jarvis.memory_spaces", space]];
export const personSettings: ContextSettings = (subject, space) => [["jarvis.person_id", subject], ["jarvis.memory_spaces", space]];

/**
 * Kjører `fn` som RUNTIME-rollen i en transaksjon med kontekst satt server-side. Alt rulles alltid tilbake.
 *  - en tekst:  kontekst for den eieren (`set_config(.., true)`, samme mekanisme som produksjonskoden),
 *  - `""`:      EKSPLISITT TOM eier: den avgrensende innstillingen er tom streng (slik ser en gjenbrukt pool-tilkobling det etter en tidligere transaksjon),
 *  - `null`:    INGEN eier: den avgrensende innstillingen er ALDRI satt (NULL). Postgres kan ikke gå tilbake til NULL på en tilkobling som en gang har satt innstillingen (heller ikke
 *               `RESET`/`DISCARD ALL`: den blir `''`), så NULL finnes kun på en FERSK tilkobling. Runneren kaster `NullContextUnavailableError` hvis den ikke kan gi det.
 * I begge de to siste er minnerom-innstillingen fortsatt gyldig: en RESTRICTIVE minnerom-policy skal ikke kunne skjule en lekk tenant-policy.
 */
export type RunAsRuntime = <T>(subject: string | null, fn: (q: Queryable) => Promise<T>) => Promise<T>;

/** NULL-konteksten kan ikke gis: tilkoblingen har allerede satt innstillingen (bruk en fersk tilkobling, eller `poolRunner` som henter en fersk). */
export class NullContextUnavailableError extends Error {
  constructor(setting: string, detail: string) {
    super(`isolation_null_context_unavailable:${setting}: ${detail}`);
    this.name = "NullContextUnavailableError";
  }
}

export interface IsolationEnv {
  /** Superbruker/BYPASSRLS: seeder og kontrollerer data. Brukes aldri til selve angrepene. */
  readonly admin: Queryable;
  readonly asRuntime: RunAsRuntime;
  readonly catalog: Catalog;
  readonly ctx: IsolationContext;
  /** Kolonnen som bærer eieren: `tenant_id` (default, ORG_OWNED) eller `person_id` (USER_OWNED; bruk `personSettings` i runneren). */
  readonly ownerColumn?: OwnerColumn;
}

export interface RowFactoryArgs {
  /** Eieren raden skal tilhøre (tenant-id; person-id for en USER_OWNED-tabell). */
  readonly tenant: string;
  readonly ownerColumn: OwnerColumn;
  readonly space: string;
  /** Unik per rad (kjøring): bruk den i primærnøkler og unike felt. */
  readonly seq: number;
  /** Admin-tilkobling: opprett foreldrerader (FK, policyer som slår opp andre tabeller) her før raden returneres. */
  readonly admin: Queryable;
  /** Den automatisk syntetiserte raden (NOT NULL-fyll, eier, minnerom) for en vilkårlig tabell, samme `seq` og eier - med valgfrie overstyringer. */
  readonly auto: (table: string, overrides?: RowValues) => RowValues;
  /** Setter inn en foreldrerad som admin (idempotent: ON CONFLICT DO NOTHING). */
  readonly seedParent: (table: string, values: RowValues) => Promise<void>;
}
export type RowValues = Readonly<Record<string, unknown>>;
export type RowFactory = (args: RowFactoryArgs) => Promise<RowValues> | RowValues;

export type ProofState = "proven" | "denied_by_grant" | `failed:${string}`;

export interface TableIsolationReport {
  readonly table: string;
  readonly mode: "auto" | "factory";
  readonly ownerColumn: OwnerColumn;
  readonly read: ProofState;
  readonly noContext: ProofState;
  readonly insert: ProofState;
  readonly update: ProofState;
  readonly updateMove: ProofState;
  readonly delete: ProofState;
  readonly ok: boolean;
}

const q = (ident: string): string => `"${ident.replace(/"/g, '""')}"`;
const OPS = ["read", "noContext", "insert", "update", "updateMove", "delete"] as const;
type Op = (typeof OPS)[number];
const fail = (why: string): ProofState => `failed:${why}`;
export const isFailed = (s: ProofState): boolean => s.startsWith("failed:");
/** Første feil vinner, deretter `denied_by_grant`, ellers `proven`. */
const merge = (states: readonly ProofState[]): ProofState => states.find(isFailed) ?? (states.includes("denied_by_grant") ? "denied_by_grant" : "proven");

// --- runnere -----------------------------------------------------------------------------------------------------------------------------

export interface PoolLike {
  connect(): Promise<Queryable & { release(err?: boolean | Error): void }>;
}

export interface RunnerOptions {
  /** Hvilke innstillinger en kontekst består av (default `tenantSettings`; bruk `personSettings` for USER_OWNED). */
  readonly settings?: ContextSettings;
}

const MAX_PRISTINE_ATTEMPTS = 25;

async function applySettings(client: Queryable, settings: ReadonlyArray<readonly [string, string]>): Promise<void> {
  if (settings.length === 0) return;
  const sql = `SELECT ${settings.map((_, i) => `set_config($${2 * i + 1}, $${2 * i + 2}, true)`).join(", ")}`;
  await client.query(sql, settings.flatMap(([name, value]) => [name, value]));
}

/** Er innstillingen ALDRI satt på denne tilkoblingen (NULL, ikke tom streng)? */
async function isSettingUnset(client: Queryable, setting: string): Promise<boolean> {
  const r = await client.query("SELECT current_setting($1, true) IS NULL AS unset", [setting]);
  return r.rows[0]?.["unset"] === true;
}

const scopingSetting = (settings: ContextSettings, space: string): string => settings("x", space)[0]?.[0] ?? "jarvis.tenant_id";
/**
 * Innstillingene en kontekst setter. En eier (tekst, også `""`) setter alle (avgrensende innstilling + minnerom). `null` = INGEN eier: den avgrensende innstillingen er aldri satt, mens de
 * ØVRIGE (minnerom) er gyldige. Det siste er bevisst: en RESTRICTIVE minnerom-policy ville ellers skjult en lekk PERMISSIVE tenant-policy (`... OR setting IS NULL`) uten kontekst.
 */
const contextFor = (settings: ContextSettings, subject: string | null, space: string): ReadonlyArray<readonly [string, string]> => (subject === null ? settings("", space).slice(1) : settings(subject, space));

/**
 * Ekte innlogging som runtime-medlem (en pool): `BEGIN; set_config(.., true); fn; ROLLBACK`. Samme kontekstmekanisme som produksjonskoden. For en NULL-kontekst (`null`) hentes en
 * FERSK tilkobling: tilkoblinger som allerede har satt innstillingen kastes (`release(true)`) til poolen gir en som aldri har gjort det.
 */
export function poolRunner(pool: PoolLike, space: string, options: RunnerOptions = {}): RunAsRuntime {
  const settings = options.settings ?? tenantSettings;
  const scoping = scopingSetting(settings, space);
  return async (subject, fn) => {
    let client = await pool.connect();
    if (subject === null) {
      for (let attempt = 0; !(await isSettingUnset(client, scoping)); attempt += 1) {
        client.release(true);
        if (attempt >= MAX_PRISTINE_ATTEMPTS) throw new NullContextUnavailableError(scoping, `poolen ga ${MAX_PRISTINE_ATTEMPTS} tilkoblinger som allerede har satt innstillingen`);
        client = await pool.connect();
      }
    }
    let broken = false;
    try {
      await client.query("BEGIN");
      await applySettings(client, contextFor(settings, subject, space));
      return await fn(client);
    } finally {
      await client.query("ROLLBACK").catch(() => {
        broken = true;
      });
      client.release(broken);
    }
  };
}

/**
 * For en allerede åpen transaksjon (mutanter): `SAVEPOINT; SET LOCAL ROLE <runtime-medlem>; set_config; fn; ROLLBACK TO SAVEPOINT`. Uforpliktet DDL i transaksjonen er synlig.
 * En NULL-kontekst (`null`) finnes kun så lenge tilkoblingen ALDRI har satt innstillingen (`checkTableIsolation` kjører derfor NULL-bevisene FØRST): bruk en fersk tilkobling.
 */
export function savepointRunner(client: Queryable, role: string, space: string, options: RunnerOptions = {}): RunAsRuntime {
  const settings = options.settings ?? tenantSettings;
  const scoping = scopingSetting(settings, space);
  let n = 0;
  return async (subject, fn) => {
    n += 1;
    const sp = `iso_sp_${n}`;
    await client.query(`SAVEPOINT ${sp}`);
    try {
      await client.query(`SET LOCAL ROLE ${q(role)}`);
      if (subject === null && !(await isSettingUnset(client, scoping))) throw new NullContextUnavailableError(scoping, "tilkoblingen har allerede satt innstillingen (NULL finnes kun på en fersk tilkobling)");
      await applySettings(client, contextFor(settings, subject, space));
      return await fn(client);
    } finally {
      await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
      await client.query(`RELEASE SAVEPOINT ${sp}`);
    }
  };
}

/** Oppretter et LOGIN-medlem av runtime-rollen (NOSUPERUSER, NOBYPASSRLS) for isolasjonsangrepene. Navn og passord er kun for en kortlivet testdatabase. */
export async function createRuntimeLogin(admin: Queryable, name: string, password: string, runtimeRole = "jarvis_app"): Promise<void> {
  await admin.query(`CREATE ROLE ${q(name)} LOGIN PASSWORD '${password.replace(/'/g, "''")}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  await admin.query(`GRANT ${q(runtimeRole)} TO ${q(name)}`);
}

// --- fixture-database uten datagyldighets-constraints -------------------------------------------------------------------------------------

/** Markøren (databasekommentar) som `stripForIsolation` krever. Settes kun av `markIsolationFixtureDatabase`. */
export const ISOLATION_FIXTURE_MARKER = "jarvis-isolation-fixture";

/**
 * Merker den NÅVÆRENDE databasen som en kortlivet isolasjons-fixture (databasekommentar). Uten markøren nekter `stripForIsolation` å kjøre (vern mot at en ekte database ved en
 * feil sendes inn: `stripForIsolation` dropper constraints og slår av triggere). Kall kun mot en database du selv har laget for testen (typisk `CREATE DATABASE ... TEMPLATE ...`).
 */
export async function markIsolationFixtureDatabase(admin: Queryable): Promise<void> {
  await admin.query(`DO $mark$ BEGIN EXECUTE format('COMMENT ON DATABASE %I IS %L', current_database(), '${ISOLATION_FIXTURE_MARKER}: kortlivet fixture, constraints kan fjernes'); END $mark$`);
}

async function assertIsolationFixtureDatabase(admin: Queryable): Promise<void> {
  const r = await admin.query("SELECT current_database() AS db, shobj_description(d.oid, 'pg_database') AS marker FROM pg_database d WHERE d.datname = current_database()");
  const db = String(r.rows[0]?.["db"] ?? "?");
  const marker = r.rows[0]?.["marker"];
  if (typeof marker !== "string" || !marker.startsWith(ISOLATION_FIXTURE_MARKER)) {
    throw new Error(`isolation_strip_refused:${db}: databasen har ikke fixture-markøren (markIsolationFixtureDatabase). stripForIsolation dropper CHECK/FK og slår av brukertriggere og må ALDRI kjøres mot en ekte database.`);
  }
}

export interface StripSummary {
  readonly tables: number;
  readonly checksDropped: number;
  readonly foreignKeysDropped: number;
  readonly exclusionsDropped: number;
  readonly triggersDisabled: string[];
  /** Andre `jarvis.*`-innstillinger de avslåtte triggerne leser (ikke isolasjon; f.eks. erasure-flagget). */
  readonly otherSettingsRead: string[];
  /** Brukertriggere som LESER isolasjons-innstillingene (`jarvis.tenant_id`/`jarvis.memory_spaces`) og derfor holdes PÅ. */
  readonly triggersKept: string[];
}

/**
 * Fjerner CHECK/FK/exclusion-constraints og slår av brukertriggere (som ikke leser `jarvis.*`) i en KORTLIVET fixture-database, slik at automatisk syntetiserte rader
 * (bare NOT NULL-fyll) kan settes inn for alle tabeller. Rører ALDRI RLS, policyer, GRANT, eierskap eller FORCE (se `fingerprintRls`). NEKTER å kjøre mot en database som ikke er
 * merket med `markIsolationFixtureDatabase` (L6: vern mot kjøring mot en ekte database).
 */
export async function stripForIsolation(admin: Queryable): Promise<StripSummary> {
  await assertIsolationFixtureDatabase(admin);
  const constraints = (
    await admin.query(
      `SELECT c.relname AS tbl, k.conname::text AS name, k.contype::text AS kind FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND k.contype IN ('c','f','x') ORDER BY 1, 2`
    )
  ).rows;
  const counts = { c: 0, f: 0, x: 0 };
  // Fremmednøkler først (de kan avhenge av unike constraints vi beholder, men aldri av CHECK).
  for (const kind of ["f", "c", "x"] as const) {
    for (const row of constraints.filter((r) => r["kind"] === kind)) {
      await admin.query(`ALTER TABLE ${q(String(row["tbl"]))} DROP CONSTRAINT ${q(String(row["name"]))}`);
      counts[kind] += 1;
    }
  }
  const triggers = (
    await admin.query(
      `SELECT c.relname AS tbl, t.tgname::text AS name, p.prosrc AS src FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE NOT t.tgisinternal AND n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1, 2`
    )
  ).rows;
  const disabled: string[] = [];
  const kept: string[] = [];
  const otherSettings = new Set<string>();
  for (const t of triggers) {
    const label = `${String(t["tbl"])}.${String(t["name"])}`;
    const src = String(t["src"] ?? "");
    // En trigger som leser ISOLASJONS-innstillingene kan være en del av isolasjonen og holdes PÅ; andre `jarvis.*`-innstillinger (f.eks. erasure-flagget) er ikke isolasjon.
    if (/jarvis\.(tenant_id|person_id|memory_spaces)/.test(src)) {
      kept.push(label);
      continue;
    }
    for (const m of src.matchAll(/jarvis\.[a-z_]+/g)) otherSettings.add(m[0]);
    await admin.query(`ALTER TABLE ${q(String(t["tbl"]))} DISABLE TRIGGER ${q(String(t["name"]))}`);
    disabled.push(label);
  }
  const tables = Number((await admin.query("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'")).rows[0]?.["n"]);
  return { tables, checksDropped: counts.c, foreignKeysDropped: counts.f, exclusionsDropped: counts.x, triggersDisabled: disabled, otherSettingsRead: [...otherSettings].sort(), triggersKept: kept };
}

/** Kanonisk fingeravtrykk av ALT som avgjør isolasjon: RLS-flagg, eier, runtime-privilegier (tabell og kolonne), policyer, SECURITY DEFINER-funksjoner. */
export function fingerprintRls(catalog: Catalog): { digest: string; lines: string[] } {
  const lines: string[] = [];
  for (const rel of catalog.relations) lines.push(`rel|${rel.schema}.${rel.name}|${rel.kind}|owner=${rel.owner}|rls=${rel.rlsEnabled}|force=${rel.rlsForced}|ownerMember=${rel.runtimeIsOwnerMember}`);
  for (const p of catalog.tablePrivileges) lines.push(`priv|${p.table}|${[p.select, p.insert, p.update, p.delete, p.truncate, p.references, p.trigger].map(Number).join("")}`);
  for (const c of catalog.columns) lines.push(`col|${c.table}.${c.name}|${[c.runtime.select, c.runtime.insert, c.runtime.update, c.runtime.references].map(Number).join("")}|${c.notNull ? "nn" : "n"}|${c.generated || c.identity ? "gen" : "plain"}`);
  for (const p of catalog.policies) lines.push(`pol|${p.table}|${p.name}|${p.permissive ? "P" : "R"}|${p.command}|${[...p.roles].sort().join(",")}|${p.appliesToRuntime}|${p.using ?? "-"}|${p.withCheck ?? "-"}`);
  for (const f of catalog.functions) if (f.securityDefiner) lines.push(`def|${f.signature}|${f.owner}|${f.config.join(",")}|${f.publicExecute}|${f.runtimeExecute}`);
  lines.sort();
  return { digest: createHash("sha256").update(lines.join("\n")).digest("hex"), lines };
}

// --- radsyntese ------------------------------------------------------------------------------------------------------------------------

/** Minnerom-kolonnen RESTRICTIVE-policyen leser (`<kolonne> = ANY (string_to_array(current_setting('jarvis.memory_spaces' ...))`), eller null. */
export function spaceColumnOf(catalog: Catalog, table: string): string | null {
  for (const p of catalog.policies) {
    if (p.table !== table) continue;
    for (const expr of [p.using, p.withCheck]) {
      const m = expr === null ? null : /\b([a-z_][a-z0-9_]*) = ANY \(string_to_array\(current_setting\('jarvis\.memory_spaces'/.exec(expr);
      if (m !== null) return m[1] as string;
    }
  }
  return null;
}

/** Fyllverdi (tekst-format; Postgres tolker mot kolonnetypen) for en NOT NULL-kolonne uten egen semantikk. Null = ingen kjent fyllverdi (trenger fabrikk). */
export function fillerFor(type: string, name: string, seq: number): string | null {
  const t = type.toLowerCase();
  if (t.endsWith("[]")) return "{}";
  if (t === "text" || t.startsWith("character") || t === "name") return `iso-${seq}-${name}`.slice(0, 200);
  if (t === "integer" || t === "bigint") return String(seq);
  if (t === "smallint") return String(seq % 30_000);
  if (t.startsWith("numeric") || t === "double precision" || t === "real") return "0";
  if (t === "boolean") return "false";
  if (t === "jsonb" || t === "json") return "{}";
  if (t.startsWith("timestamp")) return new Date(Date.UTC(2026, 0, 1, 0, 0, seq % 86_000)).toISOString();
  if (t === "date") return new Date(Date.UTC(2026, 0, 1 + (seq % 3000))).toISOString().slice(0, 10);
  if (t === "uuid") return randomUUID();
  if (t === "tsvector") return "";
  if (t === "bytea") return "\\x00";
  return null;
}

interface RowPlan {
  readonly columns: string[];
  readonly values: unknown[];
}

const ownerColumnOf = (env: IsolationEnv): OwnerColumn => env.ownerColumn ?? "tenant_id";

function synthesizeRow(catalog: Catalog, table: string, ownerColumn: OwnerColumn, owner: string, space: string, seq: number, onlyColumns: ReadonlySet<string> | null): RowPlan | { readonly missing: string } {
  const columns: string[] = [];
  const values: unknown[] = [];
  const spaceCol = spaceColumnOf(catalog, table);
  for (const col of catalog.columns.filter((c) => c.table === table)) {
    if (col.generated || col.identity) continue;
    if (onlyColumns !== null && !onlyColumns.has(col.name)) continue;
    let value: string | null;
    if (col.name === ownerColumn) value = owner;
    else if (col.name === spaceCol) value = space;
    else if (col.notNull) {
      value = fillerFor(col.type, col.name, seq);
      if (value === null) return { missing: `${col.name} (${col.type})` };
    } else continue;
    columns.push(col.name);
    values.push(value);
  }
  return { columns, values };
}

const insertSql = (table: string, columns: readonly string[]): string => `INSERT INTO ${q(table)} (${columns.map(q).join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`;

function factoryArgs(env: IsolationEnv, owner: string, seq: number): RowFactoryArgs {
  const ownerColumn = ownerColumnOf(env);
  return {
    tenant: owner,
    ownerColumn,
    space: env.ctx.space,
    seq,
    admin: env.admin,
    auto: (table, overrides = {}) => {
      const plan = synthesizeRow(env.catalog, table, ownerColumn, owner, env.ctx.space, seq, null);
      if ("missing" in plan) throw new Error(`isolation_auto_row_impossible:${table}: ${plan.missing}`);
      return { ...Object.fromEntries(plan.columns.map((c, i) => [c, plan.values[i]])), ...overrides };
    },
    seedParent: async (table, values) => {
      const columns = Object.keys(values);
      await env.admin.query(`${insertSql(table, columns)} ON CONFLICT DO NOTHING`, columns.map((c) => values[c]));
    }
  };
}

async function rowFor(env: IsolationEnv, table: string, owner: string, seq: number, factory: RowFactory | undefined, runtimeOnly: boolean): Promise<RowPlan | { readonly missing: string }> {
  const ownerColumn = ownerColumnOf(env);
  if (factory !== undefined) {
    const row = await factory(factoryArgs(env, owner, seq));
    const columns = Object.keys(row);
    if (row[ownerColumn] !== owner) return { missing: `fabrikken satte ${ownerColumn}=${String(row[ownerColumn])} (forventet ${owner})` };
    return { columns, values: columns.map((c) => row[c]) };
  }
  const allowed = runtimeOnly ? new Set(env.catalog.columns.filter((c) => c.table === table && c.runtime.insert).map((c) => c.name)) : null;
  return synthesizeRow(env.catalog, table, ownerColumn, owner, env.ctx.space, seq, allowed);
}

/** Setter inn én rad per eier (A: seq 1, B: seq 2) som admin. Idempotent (ON CONFLICT DO NOTHING); feil gir en lesbar melding. */
export async function seedIsolationRows(env: IsolationEnv, table: string, factory?: RowFactory): Promise<void> {
  for (const [owner, seq] of [[env.ctx.tenantA, 1], [env.ctx.tenantB, 2]] as const) {
    const plan = await rowFor(env, table, owner, seq, factory, false);
    if ("missing" in plan) throw new Error(`isolation_seed_impossible:${table}: ${plan.missing} - gi tabellen en RowFactory`);
    try {
      await env.admin.query(`${insertSql(table, plan.columns)} ON CONFLICT DO NOTHING`, plan.values);
    } catch (err) {
      throw new Error(`isolation_seed_failed:${table} (${owner}): ${(err as Error).message}`);
    }
  }
}

// --- angrep og bevis ----------------------------------------------------------------------------------------------------------------------

type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly kind: "rls" | "grant" | "pristine" | "other"; readonly message: string; readonly code: string };

async function attempt<T>(run: Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await run };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = String((err as { code?: unknown }).code ?? "");
    if (err instanceof NullContextUnavailableError) return { ok: false, kind: "pristine", message, code };
    if (/row-level security/i.test(message)) return { ok: false, kind: "rls", message, code };
    if (/permission denied/i.test(message)) return { ok: false, kind: "grant", message, code };
    return { ok: false, kind: "other", message, code };
  }
}

/**
 * En UPDATE/DELETE uten kontekst skal ikke nå NOEN rad (RLS filtrerer alt bort). Feiler den på en integritets-constraint (SQLSTATE 23xxx) eller en RLS-WITH CHECK, har den NÅDD rader: USING
 * slapp dem gjennom og kun constrainten/WITH CHECK stoppet det. Det er en lekkasje i USING, ikke en tilfeldig feil.
 */
const reachedRows = (o: { readonly kind: string; readonly code: string }): boolean => o.kind === "rls" || o.code.startsWith("23");

/** SQLSTATE 23505. RLS WITH CHECK evalueres FØR indeksinnsetting, så en unik-brudd-feil på en egen-eier-rad beviser at RLS slapp raden gjennom (tabeller med én rad per eier). */
const isUniqueViolation = (o: { readonly code: string }): boolean => o.code === "23505";

const countOf = async (db: Queryable, table: string, ownerColumn: OwnerColumn, owner: string | null): Promise<number> => {
  const r = owner === null ? await db.query(`SELECT count(*)::int AS n FROM ${q(table)}`) : await db.query(`SELECT count(*)::int AS n FROM ${q(table)} WHERE ${q(ownerColumn)} = $1`, [owner]);
  return Number(r.rows[0]?.["n"]);
};

function updatableColumn(columns: readonly CatalogColumn[], ownerColumn: OwnerColumn): CatalogColumn | undefined {
  const candidates = columns.filter((c) => c.runtime.update && !c.generated && !c.identity);
  return candidates.find((c) => c.name !== ownerColumn) ?? candidates[0];
}

interface Direction {
  /** Eieren som er innlogget (kontekst) i denne retningen, og eieren som angripes. */
  readonly who: string;
  readonly other: string;
  readonly name: "A" | "B";
  readonly otherName: "A" | "B";
  /** Antall seedede rader (admin) som tilhører `who`. */
  readonly rows: number;
  /** `seq` for kontroll-raden (egen eier) og angreps-raden (annen eier) i insert-bevisene. */
  readonly controlSeq: number;
  readonly attackSeq: number;
}

/** Kjører alle bevisene for én tabell. Forutsetter at `seedIsolationRows` er kjørt. Kaster aldri på et RLS-brudd: bruddet står i rapporten. */
export async function checkTableIsolation(env: IsolationEnv, table: string, factory?: RowFactory): Promise<TableIsolationReport> {
  const { admin, asRuntime, ctx, catalog } = env;
  const owner = ownerColumnOf(env);
  const A = ctx.tenantA;
  const B = ctx.tenantB;
  const columns = catalog.columns.filter((c) => c.table === table);
  const adminA = await countOf(admin, table, owner, A);
  const adminB = await countOf(admin, table, owner, B);
  const state: Record<Op, ProofState> = { read: "proven", noContext: "proven", insert: "proven", update: "proven", updateMove: "proven", delete: "proven" };
  const done = (): TableIsolationReport => ({ table, mode: factory === undefined ? "auto" : "factory", ownerColumn: owner, ...state, ok: OPS.every((op) => !isFailed(state[op])) });
  if (adminA < 1 || adminB < 1) {
    for (const op of OPS) state[op] = fail(`ingen seed-rader (A=${adminA}, B=${adminB})`);
    return done();
  }
  const directions: Direction[] = [
    { who: A, other: B, name: "A", otherName: "B", rows: adminA, controlSeq: 10, attackSeq: 11 },
    { who: B, other: A, name: "B", otherName: "A", rows: adminB, controlSeq: 12, attackSeq: 13 }
  ];
  const col = updatableColumn(columns, owner);
  const insertable = columns.some((c) => c.runtime.insert);
  const requiredWithoutGrant = columns.some((c) => c.notNull && !c.hasDefault && !c.generated && !c.identity && !c.runtime.insert);

  // UTEN KONTEKST (FØRST: en NULL-kontekst finnes kun på en tilkobling som aldri har satt innstillingen). To varianter: innstillingen ALDRI satt (NULL) og tom streng (gjenbrukt tilkobling).
  const noContextProof = async (subject: string | null, label: string): Promise<ProofState> => {
    const none = await attempt(asRuntime(subject, (c) => countOf(c, table, owner, null)));
    if (!none.ok && none.kind === "grant") return "denied_by_grant";
    if (!none.ok && none.kind === "pristine") return fail(`uten kontekst (${label}) kan ikke bevises: ${none.message}`);
    if (!none.ok) return fail(`uten kontekst (${label}): ${none.message}`);
    if (none.value !== 0) return fail(`LEKKASJE: uten kontekst (${label}) ses ${none.value} rad(er)`);
    // Samme USING gjelder UPDATE og DELETE: uten kontekst skal ingen rad kunne endres eller slettes. Uten WHERE og uten kolonnereferanser i SET (en konstant): da leser setningen
    // ingen kolonner og SELECT-policyene legges IKKE på, så en lekk UPDATE-/DELETE-policy kan ikke skjules av en tett SELECT-policy.
    if (col !== undefined) {
      const constant = fillerFor(col.type, col.name, 99);
      const upd = await attempt(asRuntime(subject, (c) => (constant === null ? c.query(`UPDATE ${q(table)} SET ${q(col.name)} = ${q(col.name)}`) : c.query(`UPDATE ${q(table)} SET ${q(col.name)} = $1`, [constant]))));
      if (upd.ok && (upd.value.rowCount ?? 0) !== 0) return fail(`LEKKASJE: uten kontekst (${label}) endret UPDATE ${upd.value.rowCount} rad(er)`);
      if (!upd.ok && upd.kind !== "grant") return fail(reachedRows(upd) ? `LEKKASJE: uten kontekst (${label}) UPDATE nådde rader (stoppet først av en constraint/WITH CHECK: ${upd.message})` : `uten kontekst (${label}): update feilet uventet: ${upd.message}`);
    }
    const del = await attempt(asRuntime(subject, (c) => c.query(`DELETE FROM ${q(table)}`)));
    if (del.ok && (del.value.rowCount ?? 0) !== 0) return fail(`LEKKASJE: uten kontekst (${label}) slettet DELETE ${del.value.rowCount} rad(er)`);
    if (!del.ok && del.kind !== "grant") return fail(reachedRows(del) ? `LEKKASJE: uten kontekst (${label}) DELETE nådde rader (stoppet først av en constraint: ${del.message})` : `uten kontekst (${label}): delete feilet uventet: ${del.message}`);
    return "proven";
  };
  state.noContext = merge([await noContextProof(null, "innstillingen aldri satt (NULL)"), await noContextProof("", "tom streng")]);

  // LESING: begge retninger (egne rader synlige, andres rader ikke, ufiltrert telling = egne rader).
  const readProof = async (d: Direction): Promise<ProofState> => {
    const own = await attempt(asRuntime(d.who, (c) => countOf(c, table, owner, d.who)));
    const foreign = await attempt(asRuntime(d.who, (c) => countOf(c, table, owner, d.other)));
    const unfiltered = await attempt(asRuntime(d.who, (c) => countOf(c, table, owner, null)));
    if (!own.ok && own.kind === "grant") return "denied_by_grant";
    if (!own.ok) return fail(`egen lesing feilet (${d.name}): ${own.message}`);
    if (own.value !== d.rows) return fail(`kontroll: kontekst ${d.name} ser ${own.value} av ${d.rows} egne rader`);
    if (!foreign.ok || foreign.value !== 0) return fail(foreign.ok ? `LEKKASJE: kontekst ${d.name} leser ${foreign.value} rad(er) tilhørende ${d.otherName}` : `lesing av ${d.otherName} feilet uventet: ${foreign.message}`);
    if (!unfiltered.ok || unfiltered.value !== d.rows) return fail(unfiltered.ok ? `LEKKASJE: ufiltrert telling under ${d.name} gir ${unfiltered.value}, forventet ${d.rows}` : `ufiltrert lesing feilet: ${unfiltered.message}`);
    return "proven";
  };

  // INSERT: kontroll (egen eier) + angrep (annen eier); uten kontekst kontrolleres én gang (A-raden).
  const insertProof = async (d: Direction, withoutContext: boolean): Promise<ProofState> => {
    if (!insertable || (factory === undefined && requiredWithoutGrant)) return "denied_by_grant";
    const control = await rowFor(env, table, d.who, d.controlSeq, factory, true);
    const attack = await rowFor(env, table, d.other, d.attackSeq, factory, true);
    if ("missing" in control || "missing" in attack) return fail(`kan ikke lage rad: ${"missing" in control ? control.missing : (attack as { missing: string }).missing}`);
    const ok1 = await attempt(asRuntime(d.who, (c) => c.query(insertSql(table, control.columns), control.values)));
    const bad = await attempt(asRuntime(d.who, (c) => c.query(insertSql(table, attack.columns), attack.values)));
    if (!ok1.ok && ok1.kind === "grant") return "denied_by_grant";
    if (!ok1.ok && !isUniqueViolation(ok1)) return fail(`kontroll-insert (egen eier ${d.name}) feilet: ${ok1.message}`);
    if (bad.ok) return fail(`LEKKASJE: insert av en ${d.otherName}-rad under kontekst ${d.name} ble godtatt (WITH CHECK mangler eller er for vid)`);
    if (bad.kind !== "rls") return fail(`angreps-insert avvist av noe annet enn RLS: ${bad.message}`);
    if (withoutContext) {
      for (const [subject, label] of [[null, "innstillingen aldri satt (NULL)"], ["", "tom streng"]] as const) {
        const noCtx = await attempt(asRuntime(subject, (c) => c.query(insertSql(table, control.columns), control.values)));
        if (noCtx.ok) return fail(`LEKKASJE: insert uten kontekst (${label}) ble godtatt`);
        // En NULL-kontekst som ikke kan gis er allerede rapportert under noContext.
        if (noCtx.kind !== "rls" && noCtx.kind !== "pristine") return fail(`insert uten kontekst (${label}) avvist av noe annet enn RLS: ${noCtx.message}`);
      }
    }
    return "proven";
  };

  // UPDATE: kontroll + angrep.
  const updateProof = async (d: Direction): Promise<ProofState> => {
    if (col === undefined) return "denied_by_grant";
    const sql = `UPDATE ${q(table)} SET ${q(col.name)} = ${q(col.name)} WHERE ${q(owner)} = $1`;
    const mine = await attempt(asRuntime(d.who, (c) => c.query(sql, [d.who])));
    const theirs = await attempt(asRuntime(d.who, (c) => c.query(sql, [d.other])));
    if (!mine.ok && mine.kind === "grant") return "denied_by_grant";
    if (!mine.ok) return fail(`kontroll-update feilet: ${mine.message}`);
    if ((mine.value.rowCount ?? 0) < 1) return fail(`kontroll: egen ${d.name}-rad kunne ikke oppdateres (0 rader)`);
    if (!theirs.ok) return fail(`angreps-update feilet uventet: ${theirs.message}`);
    if ((theirs.value.rowCount ?? 0) !== 0) return fail(`LEKKASJE: UPDATE endret ${theirs.value.rowCount} rad(er) tilhørende ${d.otherName}`);
    return "proven";
  };

  // FLYTTING av en egen rad til den andre eieren.
  const ownerCol = columns.find((c) => c.name === owner);
  const moveProof = async (d: Direction): Promise<ProofState> => {
    if (ownerCol === undefined || !ownerCol.runtime.update) return "denied_by_grant";
    // UTEN WHERE (og uten RETURNING): da kreves ikke SELECT-rettighet, så Postgres sjekker KUN UPDATE-policyens WITH CHECK mot den nye raden. Med en WHERE som leser
    // kolonner legger Postgres i tillegg SELECT/ALL-policyenes USING på den nye raden, som ville skjult et manglende eller for vidt WITH CHECK. RLS begrenser uansett
    // oppdateringen til egne rader (alt annet er usynlig), og transaksjonen rulles tilbake.
    const move = await attempt(asRuntime(d.who, (c) => c.query(`UPDATE ${q(table)} SET ${q(owner)} = $1`, [d.other])));
    if (move.ok && (move.value.rowCount ?? 0) === 0) return fail(`kontroll: flyttingen traff ingen ${d.name}-rad`);
    if (move.ok) return fail(`LEKKASJE: ${move.value.rowCount ?? 0} ${d.name}-rad(er) ble flyttet til ${d.otherName} (WITH CHECK mangler eller er for vid)`);
    if (move.kind === "grant") return "denied_by_grant";
    if (move.kind !== "rls") return fail(`flytting avvist av noe annet enn RLS: ${move.message}`);
    return "proven";
  };

  // DELETE: kontroll + angrep.
  const deleteProof = async (d: Direction): Promise<ProofState> => {
    const del = (target: string) => attempt(asRuntime(d.who, (c) => c.query(`DELETE FROM ${q(table)} WHERE ${q(owner)} = $1`, [target])));
    const mineDel = await del(d.who);
    const theirsDel = await del(d.other);
    if (!mineDel.ok && mineDel.kind === "grant") return "denied_by_grant";
    if (!mineDel.ok) return fail(`kontroll-delete feilet: ${mineDel.message}`);
    if ((mineDel.value.rowCount ?? 0) < 1) return fail(`kontroll: egen ${d.name}-rad kunne ikke slettes (0 rader)`);
    if (!theirsDel.ok) return fail(`angreps-delete feilet uventet: ${theirsDel.message}`);
    if ((theirsDel.value.rowCount ?? 0) !== 0) return fail(`LEKKASJE: DELETE slettet ${theirsDel.value.rowCount} rad(er) tilhørende ${d.otherName}`);
    return "proven";
  };

  const reads: ProofState[] = [];
  const inserts: ProofState[] = [];
  const updates: ProofState[] = [];
  const moves: ProofState[] = [];
  const deletes: ProofState[] = [];
  for (const [i, d] of directions.entries()) {
    reads.push(await readProof(d));
    inserts.push(await insertProof(d, i === 0));
    updates.push(await updateProof(d));
    moves.push(await moveProof(d));
    deletes.push(await deleteProof(d));
  }
  state.read = merge(reads);
  state.insert = merge(inserts);
  state.update = merge(updates);
  state.updateMove = merge(moves);
  state.delete = merge(deletes);
  return done();
}

/** Seeder (idempotent) og kjører alle bevisene; kaster med en samlet, lesbar melding hvis noe feiler. Gjenbrukbar fra enhver pakkes tester. */
export async function assertTenantIsolation(env: IsolationEnv, table: string, factory?: RowFactory): Promise<TableIsolationReport> {
  await seedIsolationRows(env, table, factory);
  const report = await checkTableIsolation(env, table, factory);
  if (!report.ok) throw new Error(`tenant_isolation_failed:${table}\n${formatReport(report)}`);
  return report;
}

export function formatReport(r: TableIsolationReport): string {
  return OPS.map((op) => `  ${op}: ${r[op]}`).join("\n");
}

export interface IsolationSummary {
  readonly tables: number;
  /** Ingen operasjon feilet (summen av `fullyProven` og `partiallyProven`). */
  readonly behavioral: number;
  /** Alle seks bevis er `proven` (ingen operasjon avvist av GRANT). */
  readonly fullyProven: number;
  /** Ingen feil, men minst én operasjon er `denied_by_grant` (appen har ikke rettigheten; ingen RLS-bevis for akkurat den delen). */
  readonly partiallyProven: number;
  /** Minst én operasjon er `denied_by_grant` (uansett om noe annet feilet). */
  readonly withGrantDenials: number;
  /** Tabeller der LESING ikke er `proven` (feilet, eller avvist av GRANT: da finnes ingen RLS-bevis for lesing). */
  readonly readNotProven: string[];
  readonly failed: string[];
  readonly grantDenials: Array<{ table: string; ops: string[] }>;
}

export function summarizeIsolation(reports: readonly TableIsolationReport[]): IsolationSummary {
  const failed = reports.filter((r) => !r.ok).map((r) => r.table);
  const grantDenials = reports
    .map((r) => ({ table: r.table, ops: OPS.filter((op) => r[op] === "denied_by_grant") as string[] }))
    .filter((d) => d.ops.length > 0);
  const fullyProven = reports.filter((r) => r.ok && OPS.every((op) => r[op] === "proven")).length;
  const behavioral = reports.filter((r) => r.ok).length;
  const readNotProven = reports.filter((r) => r.read !== "proven").map((r) => r.table);
  return { tables: reports.length, behavioral, fullyProven, partiallyProven: behavioral - fullyProven, withGrantDenials: grantDenials.length, readNotProven, failed, grantDenials };
}
