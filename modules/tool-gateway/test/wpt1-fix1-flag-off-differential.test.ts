import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IdentityContext, JsonValue } from "@jarvis/contracts";
import { createPool, runMigrations } from "@jarvis/core";
import { startLeasedEmbeddedPostgres } from "@jarvis/core/testing";
import { KillSwitch, PolicyGateway } from "@jarvis/policy";
import { ToolGateway, type ToolDefinition, type ToolGatewayOptions, type ToolTransport } from "../src/index.ts";

/**
 * WP-T1 fiks-1 (M12): FLAGG AV = MAIN, som varig differensialtest. De 23 scenariene (første kjøring, replay med lik/ulik nyttelast, annen handling, uten nøkkel, klasse A, preflight, feilende kall og re-arm, tidsavbrudd og replay av `unverified`,
 * `required` uten/med nøkkel, ikke-digestbar nyttelast, rader plantet som `reserved`/`unverified`/`succeeded`/`failed`, `reconcile()` og samtidige kall) ble kjørt mot en EKTE kopi av main (4d828c1c, ToolGateway FØR WP-T1) av reviewer A, og utfallet er festet i
 * `fixtures/wpt1-flag-off-main-golden.json`: returverdier, antall mutasjoner, SQL mot `tool_executions` (tekst og parametre, i rekkefølge), ledger-rader og revisjonsrader.
 *
 * Her kjøres de samme scenariene mot dagens kode i fire konfigurasjoner som alle skal være `off` (ingen opsjoner og ingen miljøvariabler / `requestDigestMode: "off"` / `JARVIS_TOOL_REQUEST_DIGEST=off` + `JARVIS_TOOL_LEDGER_RECONCILE=off` /
 * `ledgerReservationBinding: false`), og hver skal gi NØYAKTIG main sitt utfall: ingen digest lagres, ingen ny kolonne eller RETURNING i SQL-en, ingen ekstra revisjonsrad. To kontroller viser at differensialen faktisk SER en forskjell når et flagg er på
 * (digest-modus `observe`; avstemming på = bindingen av ferdigstillingen), og at den observerbare atferden da fortsatt er lik main.
 *
 * Ikke sammenlignet (bevisst): SQL for `reconcile()` (listen er utvidet med de nye statusene, resultatet er likt når ingen rad har dem), og resultatet/revisjonen av det samtidige scenarioet (tidsavhengig: kun utfallsmengden er deterministisk, og den sjekkes under).
 * Regenerering (kun bevisst; diffen mot main må forklares i PR-en): `UPDATE_FLAG_OFF_GOLDEN=1` som root skriver dagens atferd (usatt/off) til fixturen.
 */
const GOLDEN_PATH = fileURLToPath(new URL("./fixtures/wpt1-flag-off-main-golden.json", import.meta.url));
const UPDATE = process.env["UPDATE_FLAG_OFF_GOLDEN"] === "1";
const OWNER = "person-owner";
const secrets = { name: "t", get: async () => "cred" };
const ENV_KEYS = ["JARVIS_TOOL_REQUEST_DIGEST", "JARVIS_TOOL_LEDGER_RECONCILE"] as const;
type EnvOverride = Partial<Record<(typeof ENV_KEYS)[number], string>>;

interface Variant { name: string; tenant: string; options: ToolGatewayOptions; env: EnvOverride }
const OFF_VARIANTS: Variant[] = [
  { name: "ingen opsjoner og ingen miljøvariabler (standard)", tenant: "tenant-fo1", options: {}, env: {} },
  { name: "requestDigestMode: off (opsjon)", tenant: "tenant-fo2", options: { requestDigestMode: "off" }, env: {} },
  { name: "JARVIS_TOOL_REQUEST_DIGEST=off og JARVIS_TOOL_LEDGER_RECONCILE=off (miljø)", tenant: "tenant-fo3", options: {}, env: { JARVIS_TOOL_REQUEST_DIGEST: "off", JARVIS_TOOL_LEDGER_RECONCILE: "off" } },
  { name: "ledgerReservationBinding: false (opsjon)", tenant: "tenant-fo4", options: { ledgerReservationBinding: false }, env: {} }
];
const OBSERVE_VARIANT: Variant = { name: "observe", tenant: "tenant-fo5", options: { requestDigestMode: "observe" }, env: {} };
const BINDING_VARIANT: Variant = { name: "avstemming på (bindingen)", tenant: "tenant-fo6", options: {}, env: { JARVIS_TOOL_LEDGER_RECONCILE: "on" } };

interface Golden {
  scenarios: Array<{ name: string; result: unknown; mutations: number; ledger_sql: Array<{ text: string; values: unknown[] }> | null }>;
  ledger: Array<Record<string, unknown>>;
  audit: Array<Record<string, unknown>>;
}
interface Recorded extends Golden { digests_written: number }

let stop: (() => Promise<void>) | undefined;
let adminPool: pg.Pool;
let appPool: pg.Pool;
let policy: PolicyGateway;
let golden: Golden;
const sqlLog: Array<{ text: string; values: unknown[] }> = [];
let recording = false;
const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-pg-t1fo-"));
  const leased = await startLeasedEmbeddedPostgres((port) => new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port, persistent: false }));
  stop = leased.stop;
  await leased.postgres.createDatabase("jarvis_test");
  const base = { host: "127.0.0.1", port: leased.port, database: "jarvis_test" };
  adminPool = new pg.Pool({ ...base, user: "postgres", password: "pw" });
  adminPool.on("error", () => undefined);
  await runMigrations(adminPool);
  await adminPool.query("CREATE ROLE jarvis_t1fo LOGIN PASSWORD 'pw2'");
  await adminPool.query("GRANT jarvis_app TO jarvis_t1fo");
  const tenants = [...OFF_VARIANTS, OBSERVE_VARIANT, BINDING_VARIANT].map((v) => v.tenant);
  await adminPool.query("INSERT INTO people (person_id, display_name) VALUES ($1, 'Owner')", [OWNER]);
  for (const tenant of tenants) {
    await adminPool.query("INSERT INTO tenants (tenant_id, name, kind) VALUES ($1, $1, 'person')", [tenant]);
    await adminPool.query("INSERT INTO person_tenants (person_id, tenant_id) VALUES ($1, $2)", [OWNER, tenant]);
  }
  appPool = createPool({ ...base, user: "jarvis_t1fo", password: "pw2" });
  // SQL-opptak: alle spørringer gjennom en utlånt klient (som `withTenantTransaction` bruker) logges mens `recording` er på.
  const origConnect = appPool.connect.bind(appPool) as (...a: unknown[]) => Promise<pg.PoolClient>;
  (appPool as unknown as { connect: (...a: unknown[]) => Promise<pg.PoolClient> }).connect = async (...args: unknown[]) => {
    const client = await origConnect(...args);
    const c = client as unknown as { __patched?: boolean; query: (...a: unknown[]) => unknown };
    if (!c.__patched) {
      const original = c.query.bind(c);
      c.query = (...a: unknown[]) => {
        if (recording) {
          const first = a[0] as string | { text: string; values?: unknown[] };
          const text = typeof first === "string" ? first : first.text;
          const values = (typeof first === "string" ? a[1] : first.values) as unknown[] | undefined;
          sqlLog.push({ text: norm(text), values: JSON.parse(JSON.stringify(values ?? [])) as unknown[] });
        }
        return original(...a);
      };
      c.__patched = true;
    }
    return client;
  };
  policy = new PolicyGateway({
    devices: { approverFor: async () => undefined },
    nonces: { consume: async () => true },
    killSwitch: new KillSwitch(),
    authority: { owner_person_id: OWNER, owner_tenants: tenants }
  });
  if (!UPDATE) golden = JSON.parse(await readFile(GOLDEN_PATH, "utf8")) as Golden;
}, 240_000);

afterAll(async () => {
  await appPool?.end();
  await adminPool?.end();
  await stop?.();
}, 120_000);

class Counter implements ToolTransport {
  mutations = 0;
  failNext = 0;
  sleepMs = 0;
  async invoke(action: string): Promise<{ external_id?: string; data?: JsonValue }> {
    if (action === "preflight") return { data: { ok: true } };
    this.mutations += 1;
    if (this.sleepMs > 0) await new Promise((resolve) => setTimeout(resolve, this.sleepMs));
    if (this.failNext > 0) { this.failNext -= 1; throw new Error("boom_provider"); }
    return { external_id: `ext-${this.mutations}` };
  }
}
type Overrides = { [K in keyof ToolDefinition]?: ToolDefinition[K] | undefined };
function def(overrides: Overrides, transport: ToolTransport): ToolDefinition {
  const base: ToolDefinition = {
    tool_id: "t1c", action: "mutate", description: "test",
    input_schema: { safeParse: (v: unknown) => ({ success: true, data: v as Record<string, JsonValue> }) } as ToolDefinition["input_schema"],
    capability_class: "C", scopes: [], reversible: true, rollback_procedure: "manuelt", idempotent_external: false, timeout_ms: 5_000, rate_limit_per_minute: 10_000,
    credential_ref: "T1_TOKEN", output_trust: "internal", transport
  };
  const merged: Record<string, unknown> = { ...base, ...overrides };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return merged as unknown as ToolDefinition;
}

/** Miljøvariablene gatewayen leser per kall settes (eller fjernes) mens `fn` kjører og gjenopprettes etterpå. */
async function withEnv<T>(env: EnvOverride, fn: () => Promise<T>): Promise<T> {
  const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);
  for (const key of ENV_KEYS) { const value = env[key]; if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}

const maskText = (text: string, tenant: string): string => text.split(tenant).join("<tenant>")
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>").replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "<ts>");
const mask = (value: unknown, tenant: string): unknown => JSON.parse(JSON.stringify(value ?? null, (_key, v: unknown) => (typeof v === "string" ? maskText(v, tenant) : v))) as unknown;

/** Kjører scenariene mot dagens kode i én konfigurasjon (egen tenant) og tar opp utfallet i fixturens format. */
async function record(variant: Variant): Promise<Recorded> {
  const { tenant } = variant;
  const identity: IdentityContext = { person_id: OWNER, tenant_id: tenant, memory_space_id: "personal", session_id: "sess-fo", device_id: "dev-fo", channel: "api", auth_strength: "active" };
  return withEnv(variant.env, async () => {
    const t = new Counter();
    const g = new ToolGateway(appPool, policy, secrets, undefined, undefined, variant.options);
    g.register(def({}, t));
    g.register(def({ action: "other" }, t));
    g.register(def({ tool_id: "t1pre", preflight_action: "preflight" }, t));
    g.register(def({ tool_id: "t1read", capability_class: "A" }, t));
    g.register(def({ tool_id: "t1slow", timeout_ms: 150 }, t));
    g.register(def({ tool_id: "t1req", idempotency: "required" } as Overrides, t));
    const run = (key: string | undefined, parameters: Record<string, JsonValue>, tool = "t1c", action = "mutate") =>
      g.execute({ identity, tool_id: tool, action, parameters, ...(key !== undefined ? { idempotency_key: key } : {}) });
    const scenarios: Recorded["scenarios"] = [];
    const step = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
      sqlLog.length = 0;
      recording = true;
      const before = t.mutations;
      let result: unknown;
      try { result = await fn(); } catch (err) { result = { THROWN: String(err instanceof Error ? err.message : err).slice(0, 120) }; }
      recording = false;
      scenarios.push({ name, result: mask(result, tenant), mutations: t.mutations - before, ledger_sql: sqlLog.filter((q) => q.text.includes("tool_executions")).map((q) => ({ text: q.text, values: mask(q.values, tenant) as unknown[] })) });
    };
    const seed = async (key: string, status: string, reason: string | null = null): Promise<void> => {
      await adminPool.query(
        "INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status, postcondition_reason, external_id, executed_at) VALUES ($1,$2,'t1c','mutate',$3,$4,$5,$6)",
        [tenant, key, status, reason, status === "succeeded" ? "ext-seeded" : null, status === "reserved" ? new Date(Date.now() - 3_600_000) : new Date()]
      );
    };

    await step("fresh_success", () => run("kd-1", { a: 1 }));
    await step("replay_same_payload", () => run("kd-1", { a: 1 }));
    await step("replay_diff_payload", () => run("kd-1", { a: 2 }));
    await step("replay_diff_action", () => run("kd-1", { a: 1 }, "t1c", "other"));
    await step("no_key", () => run(undefined, { a: 1 }));
    await step("class_A_with_key", () => run("kd-A", { a: 1 }, "t1read"));
    await step("preflight_path_first", () => run("kd-4", { a: 1 }, "t1pre"));
    await step("preflight_path_replay", () => run("kd-4", { a: 1 }, "t1pre"));
    t.failNext = 1;
    await step("fail_first", () => run("kd-2", { a: 1 }));
    await step("rearm_with_diff_payload", () => run("kd-2", { a: 9 }));
    t.sleepMs = 400;
    await step("timeout_unverified", () => run("kd-3", { a: 1 }, "t1slow"));
    t.sleepMs = 0;
    await step("timeout_replay_same", () => run("kd-3", { a: 1 }, "t1slow"));
    await step("timeout_replay_diff", () => run("kd-3", { a: 5 }, "t1slow"));
    await step("required_flag_no_key", () => run(undefined, { a: 1 }, "t1req"));
    await step("required_flag_with_key", () => run("kd-5", { a: 1 }, "t1req"));
    await step("inf_param", () => run("kd-6", { a: Number.POSITIVE_INFINITY as unknown as JsonValue }));
    await seed("kd-seed-reserved", "reserved");
    await seed("kd-seed-unverified", "unverified", "postcondition_mismatch");
    await seed("kd-seed-succeeded", "succeeded");
    await seed("kd-seed-failed", "failed");
    await step("seeded_reserved", () => run("kd-seed-reserved", { a: 1 }));
    await step("seeded_unverified", () => run("kd-seed-unverified", { a: 1 }));
    await step("seeded_succeeded", () => run("kd-seed-succeeded", { a: 1 }));
    await step("seeded_failed_rearm", () => run("kd-seed-failed", { a: 1 }));
    await step("seeded_wrong_action", () => run("kd-seed-succeeded", { a: 1 }, "t1c", "other"));
    await step("reconcile_listing", async () => (await g.reconcile(tenant)).map((r) => ({ k: r.idempotency_key, s: r.status, reason: r.reason, recovery: r.recovery })));

    // Samtidige kall (samme nøkkel og nyttelast): kun utfallsmengden er deterministisk. Revisjonsradene herfra tas ikke med i sammenligningen (grensen settes her).
    const auditBound = Number((await adminPool.query("SELECT coalesce(max(audit_id), 0) AS id FROM audit_events WHERE tenant_id = $1", [tenant])).rows[0]?.id ?? 0);
    const beforeConcurrent = t.mutations;
    t.sleepMs = 120;
    const concurrent = await Promise.all([1, 2, 3, 4].map(() => run("kd-conc", { a: 1 })));
    t.sleepMs = 0;
    scenarios.push({ name: "concurrent_same", result: null, mutations: t.mutations - beforeConcurrent, ledger_sql: null });
    expect(concurrent.filter((r) => r.ok && r.deduplicated === false), "nøyaktig ett samtidig kall utfører").toHaveLength(1);
    for (const r of concurrent) {
      if (r.ok && r.deduplicated === false) continue;
      expect(r.ok ? r.deduplicated === true : r.reason === "execution_in_flight_or_outcome_unknown", `de øvrige er «under utførelse» eller lagret resultat: ${JSON.stringify(r)}`).toBe(true);
    }

    const ledger = (await adminPool.query(
      "SELECT idempotency_key, tool_id, action, status, external_id, postcondition_reason, before_state, after_state FROM tool_executions WHERE tenant_id = $1 AND idempotency_key <> 'kd-conc' ORDER BY idempotency_key", [tenant]
    )).rows as Array<Record<string, unknown>>;
    const audit = (await adminPool.query(
      "SELECT type, decision, reason, tool_id, action, capability_class, payload FROM audit_events WHERE tenant_id = $1 AND type LIKE 'tool.%' AND audit_id <= $2 ORDER BY audit_id", [tenant, auditBound]
    )).rows as Array<Record<string, unknown>>;
    const digests = Number((await adminPool.query("SELECT count(*)::int AS n FROM tool_executions WHERE tenant_id = $1 AND request_digest IS NOT NULL", [tenant])).rows[0]?.n ?? -1);
    return { scenarios, ledger: mask(ledger, tenant) as Array<Record<string, unknown>>, audit: mask(audit, tenant) as Array<Record<string, unknown>>, digests_written: digests };
  });
}

/** Sammenligner et opptak med main-fixturen: alt unntatt det som er avtalt som ikke-deterministisk eller bevisst endret (se filhodet). */
function expectSameAsMain(actual: Recorded, label: string): void {
  expect(actual.scenarios.map((s) => s.name), label).toEqual(golden.scenarios.map((s) => s.name));
  for (const expected of golden.scenarios) {
    const got = actual.scenarios.find((s) => s.name === expected.name)!;
    if (expected.result !== null) expect(got.result, `${label}: ${expected.name}: returverdi`).toEqual(expected.result);
    expect(got.mutations, `${label}: ${expected.name}: antall mutasjoner`).toBe(expected.mutations);
    if (expected.ledger_sql !== null) expect(got.ledger_sql, `${label}: ${expected.name}: SQL mot tool_executions (tekst og parametre)`).toEqual(expected.ledger_sql);
  }
  expect(actual.ledger, `${label}: ledger-rader`).toEqual(golden.ledger);
  expect(actual.audit, `${label}: revisjonsrader (type, vedtak, årsak, verktøy, handling, klasse og nyttelast)`).toEqual(golden.audit);
}

describe("flagg AV = main: de 23 scenariene gir NØYAKTIG main sitt utfall (returverdier, mutasjoner, SQL mot ledgeren, ledger og revisjon)", () => {
  for (const variant of OFF_VARIANTS) {
    it(`${variant.name}`, async () => {
      if (UPDATE && variant !== OFF_VARIANTS[0]) return;
      const actual = await record(variant);
      if (UPDATE) {
        const next: Golden & { recorded_from: string; how_to_update: string } = {
          recorded_from: "REGENERERT fra dagens kode med flagg AV (ikke lenger et opptak av main): forklar diffen mot main i PR-en", how_to_update: "UPDATE_FLAG_OFF_GOLDEN=1 som root",
          // Som i opptaket av main: SQL for `reconcile()` og resultatet av det samtidige scenarioet sammenlignes ikke.
          scenarios: actual.scenarios.map((s) => (s.name === "reconcile_listing" || s.name === "concurrent_same" ? { ...s, ledger_sql: null } : s)), ledger: actual.ledger, audit: actual.audit
        };
        await writeFile(GOLDEN_PATH, `${JSON.stringify(next, null, 1)}\n`, "utf8");
        return;
      }
      expectSameAsMain(actual, variant.name);
      // Ingen digest skrives ved flagg AV (kolonnen finnes etter 153, men er NULL på alle rader).
      expect(actual.digests_written, `${variant.name}: rader med digest`).toBe(0);
    }, 120_000);
  }
});

describe("kontroller: differensialen SER en forskjell når et flagg er på", () => {
  it("digest-modus `observe`: INSERT-en skriver `request_digest` (SQL ≠ main), og digest lagres", async () => {
    if (UPDATE) return;
    const actual = await record(OBSERVE_VARIANT);
    const first = actual.scenarios.find((s) => s.name === "fresh_success")!;
    const mainFirst = golden.scenarios.find((s) => s.name === "fresh_success")!;
    expect(first.ledger_sql).not.toEqual(mainFirst.ledger_sql);
    expect(first.ledger_sql![0]!.text).toContain("request_digest");
    expect(actual.digests_written).toBeGreaterThan(0);
    // Resultatene av den første kjøringen er likevel main sine (observe endrer ikke utfallet).
    expect(first.result).toEqual(mainFirst.result);
  }, 120_000);

  it("avstemming på (`JARVIS_TOOL_LEDGER_RECONCILE=on`): ferdigstillingen bindes til reservasjonen (SQL ≠ main), men returverdier, mutasjoner, ledger og revisjon er main sine", async () => {
    if (UPDATE) return;
    const actual = await record(BINDING_VARIANT);
    const first = actual.scenarios.find((s) => s.name === "fresh_success")!;
    const mainFirst = golden.scenarios.find((s) => s.name === "fresh_success")!;
    expect(first.ledger_sql).not.toEqual(mainFirst.ledger_sql);
    expect(first.ledger_sql!.map((q) => q.text).join("\n")).toContain("RETURNING executed_at::text AS reserved_at");
    expect(first.ledger_sql!.map((q) => q.text).join("\n")).toContain("executed_at = $");
    for (const expected of golden.scenarios) {
      const got = actual.scenarios.find((s) => s.name === expected.name)!;
      if (expected.result !== null) expect(got.result, `${expected.name}: returverdi`).toEqual(expected.result);
      expect(got.mutations, `${expected.name}: mutasjoner`).toBe(expected.mutations);
    }
    expect(actual.ledger).toEqual(golden.ledger);
    expect(actual.audit).toEqual(golden.audit);
    expect(actual.digests_written).toBe(0);
  }, 120_000);
});
