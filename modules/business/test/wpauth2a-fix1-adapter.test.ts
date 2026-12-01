import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IdentityContext } from "@jarvis/contracts";
import { createPool, runMigrations } from "@jarvis/core";
import { startLeasedEmbeddedPostgres } from "@jarvis/core/testing";
import { InMemoryDeviceRegistry, InMemoryNonceStore, KillSwitch, PolicyGateway } from "@jarvis/policy";
import { FallbackSecretProvider, ToolGateway, createClassCPipeline, firstWaveTools, type ClassCMode, type ToolResult } from "@jarvis/tool-gateway";
import { BusinessInternalSecretProvider, BusinessPipelineService, BusinessService, BusinessTransport, OpenLoopService, ScoringService, businessClassCAdapters, businessUpdateLeadStatusAdapter } from "../src/index.ts";

/**
 * WP-AUTH2a fiks-runde 1 (forretningsadapteren mot den EKTE domenekoden og ekte Postgres som app-rolle, RLS): B-M2 B01 (`closed`-forventningen følger terminal-regelen, begge veier), B05 (readback leser SAMME minneplass som
 * mutasjonen: pinnet via årsakskoden) og reviewer B sine tenant-/skope-/idempotens-/terminal-prober som varige tester.
 */
const A = "tenant-biz-fix1-a";
const B = "tenant-biz-fix1-b";
const OWNER = "person-biz-fix1-owner";
const identity: IdentityContext = { person_id: OWNER, tenant_id: A, memory_space_id: "business", session_id: "sess-fix1", device_id: "dev-fix1", channel: "api", auth_strength: "active" };

let stop: (() => Promise<void>) | undefined;
let admin: pg.Pool;
let app: pg.Pool;
let pipeline: BusinessPipelineService;
let transport: BusinessTransport;
let counter = 0;

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-pg-business-fix1-"));
  const leased = await startLeasedEmbeddedPostgres((port) => new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port, persistent: false }));
  stop = leased.stop;
  await leased.postgres.createDatabase("jarvis_test");
  admin = new pg.Pool({ host: "127.0.0.1", port: leased.port, database: "jarvis_test", user: "postgres", password: "pw" });
  admin.on("error", () => undefined);
  await runMigrations(admin);
  await admin.query("CREATE ROLE jarvis_biz_fix1 LOGIN PASSWORD 'pw2' NOSUPERUSER NOBYPASSRLS");
  await admin.query("GRANT jarvis_app TO jarvis_biz_fix1");
  await admin.query(`
    INSERT INTO tenants (tenant_id, name, kind) VALUES ('${A}', 'A', 'business'), ('${B}', 'B', 'business');
    INSERT INTO people (person_id, display_name) VALUES ('${OWNER}', 'Eier');
    INSERT INTO person_tenants (person_id, tenant_id) VALUES ('${OWNER}', '${A}');
    INSERT INTO memory_spaces (memory_space_id, tenant_id, space) VALUES ('ms-fix1-a', '${A}', 'business'), ('ms-fix1-b', '${B}', 'business');
  `);
  app = createPool({ host: "127.0.0.1", port: leased.port, database: "jarvis_test", user: "jarvis_biz_fix1", password: "pw2" });
  pipeline = new BusinessPipelineService(app);
  const inner = new ToolGateway(app, new PolicyGateway({ devices: new InMemoryDeviceRegistry(), nonces: new InMemoryNonceStore(), killSwitch: new KillSwitch() }), new FallbackSecretProvider({ name: "none", get: async () => null }, new BusinessInternalSecretProvider()));
  transport = new BusinessTransport(new BusinessService(app), new OpenLoopService(app), app, inner, new ScoringService(app));
}, 240_000);

afterAll(async () => {
  await app?.end();
  await admin?.end();
  await stop?.();
}, 120_000);

function rig(mode: ClassCMode): { run(params: Record<string, string>, key?: string): Promise<ToolResult> } {
  const policy = new PolicyGateway({ devices: new InMemoryDeviceRegistry(), nonces: new InMemoryNonceStore(), killSwitch: new KillSwitch(), authority: { owner_person_id: OWNER, owner_tenants: [A] } });
  const gw = new ToolGateway(app, policy, new FallbackSecretProvider({ name: "none", get: async () => null }, new BusinessInternalSecretProvider()), undefined, undefined, {
    classDPipeline: { enforce: true, notifier: { ready: () => true, notify: async () => undefined } },
    credentialBinding: { owner_person_id: OWNER, owner_tenants: [A], internalRefs: new Set(["JARVIS_BUSINESS_INTERNAL_TOKEN"]) },
    ...(mode === "off" ? {} : { classCPipeline: createClassCPipeline({ mode, adapters: businessClassCAdapters() }) })
  });
  for (const tool of firstWaveTools({ business: transport })) gw.register(tool);
  return { run: (params, key = `fix1-biz-${(counter += 1)}-${Math.random().toString(36).slice(2)}`) => gw.execute({ identity, tool_id: "business", action: "update_lead_status", parameters: params, idempotency_key: key }) };
}
const mark = async (): Promise<number> => Number((await admin.query("SELECT COALESCE(MAX(audit_id), 0) AS m FROM audit_events")).rows[0].m);
const audit = async (w: number): Promise<Array<{ tenant_id: string; type: string; reason: string | null; payload: Record<string, any> }>> => // eslint-disable-line @typescript-eslint/no-explicit-any
  (await admin.query("SELECT tenant_id, type, reason, payload FROM audit_events WHERE audit_id > $1 AND tool_id = 'business' ORDER BY audit_id", [w])).rows as never;
const executed = async (w: number): Promise<Record<string, any>> => (await audit(w)).find((a) => a.type === "tool.executed")!.payload["class_c"]; // eslint-disable-line @typescript-eslint/no-explicit-any
const newLead = async (tenant = A): Promise<string> => ((await pipeline.createLead(tenant, "business", { title: `Lead ${(counter += 1)}` }, { actor_person_id: OWNER })).entity as unknown as { lead_id: string }).lead_id;
const leadRow = async (id: string): Promise<{ status: string; closed_at: Date | null }> => (await admin.query("SELECT status, closed_at FROM business_leads WHERE lead_id = $1", [id])).rows[0] as never;

describe("B-M2 B01: `closed`-forventningen følger tjenestens terminal-regel - begge veier", () => {
  const P = { tenant_id: "t", lead_id: "l", status: "converted" };
  // en lesefunksjon som svarer med de gitte `inspect_lead`-svarene i rekkefølge (før, så etter)
  const sequence = (replies: unknown[]) => async (): Promise<{ data: never }> => ({ data: replies.shift() as never });
  const verdictFor = async (params: Record<string, string>, before: unknown, after: unknown) => {
    const run = createClassCPipeline({ mode: "enforce", adapters: [businessUpdateLeadStatusAdapter] }).begin({ tool_id: "business", action: "update_lead_status", capability_class: "C" })!;
    const read = sequence([before, after]);
    expect((await run.preflight(params, read, { replay: false })).block).toBeNull();
    const verified = await run.verify(params, { external_id: null, data: null }, read);
    return { reason: verified.postconditionReason, violations: run.auditBlock()["violations"] };
  };

  it("en terminal status uten lukketidspunkt (tjenesten satte ikke closed_at) er mismatch: closed ble ikke sann", async () => {
    const result = await verdictFor(P, { status: "new", lead_id: "l", closed_at: null }, { status: "converted", lead_id: "l", closed_at: null });
    expect(result.reason).toBe("postcondition_mismatch");
    expect(result.violations).toEqual([{ path: "closed", rule: "expected_equals", expected: true, actual: false }]);
  });

  it("en gjenåpning (ikke-terminal status) som beholder lukketidspunktet er mismatch: closed ble ikke nullstilt", async () => {
    const result = await verdictFor({ ...P, status: "contacted" }, { status: "converted", lead_id: "l", closed_at: "2026-01-01T00:00:00.000Z" }, { status: "contacted", lead_id: "l", closed_at: "2026-01-01T00:00:00.000Z" });
    expect(result.reason).toBe("postcondition_mismatch");
    expect(result.violations).toEqual([{ path: "closed", rule: "expected_equals", expected: false, actual: true }]);
  });

  it("kontroll: riktig oppførsel (terminal med closed_at, gjenåpning uten) er verifisert uten brudd", async () => {
    expect((await verdictFor(P, { status: "new", lead_id: "l", closed_at: null }, { status: "converted", lead_id: "l", closed_at: "2026-01-01T00:00:00.000Z" })).reason).toBeNull();
    expect((await verdictFor({ ...P, status: "contacted" }, { status: "converted", lead_id: "l", closed_at: "2026-01-01T00:00:00.000Z" }, { status: "contacted", lead_id: "l", closed_at: null })).reason).toBeNull();
  });

  it("terminal -> terminal (converted -> disqualified): closed forblir sann og handlingen er verifisert mot den ekte tjenesten", async () => {
    const id = await newLead();
    const r = rig("enforce");
    expect((await r.run({ tenant_id: A, lead_id: id, status: "converted" })).ok).toBe(true);
    const w = await mark();
    expect((await r.run({ tenant_id: A, lead_id: id, status: "disqualified" })).ok).toBe(true);
    expect(await executed(w)).toMatchObject({ verdict: "verified", before: { state: { status: "converted", closed: true } }, after: { state: { status: "disqualified", closed: true } }, diff: [{ path: "status", before: "converted", after: "disqualified" }] });
    expect((await leadRow(id)).closed_at).not.toBeNull();
  });
});

describe("B-M2 B05: readback leser SAMME minneplass som mutasjonen (pinnet via årsakskoden)", () => {
  it("memory_space=personal: tjenesten skriver kun i `business`-plassen, så enforce leser `personal` og melder lead_not_found (ikke en feil fra selve tjenesten); AV gir en tjenestefeil; leaden er uendret", async () => {
    const id = await newLead();
    expect(await rig("enforce").run({ tenant_id: A, lead_id: id, memory_space: "personal", status: "qualified" })).toEqual({ ok: false, reason: "class_c_preflight_invalid:lead_not_found" });
    const off = await rig("off").run({ tenant_id: A, lead_id: id, memory_space: "personal", status: "qualified" });
    expect(off.ok).toBe(false);
    expect((off as { reason: string }).reason).not.toContain("class_c_");
    expect((await leadRow(id)).status).toBe("new");
  });

  it("memory_space=business (eksplisitt) gir samme resultat som uten feltet: verifisert, og rollback-trinnet bærer plassen", async () => {
    const id = await newLead();
    const w = await mark();
    expect((await rig("enforce").run({ tenant_id: A, lead_id: id, memory_space: "business", status: "qualified" })).ok).toBe(true);
    expect(await executed(w)).toMatchObject({ verdict: "verified", rollback: { steps: [{ parameters: { tenant_id: A, memory_space: "business", lead_id: id, status: "new" } }] } });
  });
});

describe("tenant- og skopeisolasjon, idempotensnøkkel i parametre (reviewer B sine prober som varige tester)", () => {
  it("lead i tenant B med tenant_id=A: lead_not_found (RLS) i enforce, B uendret i alle moduser; tenant_id=B avvises før pipelinen uten audit i B", async () => {
    const id = await newLead(B);
    const w = await mark();
    expect(await rig("enforce").run({ tenant_id: A, lead_id: id, status: "qualified" })).toEqual({ ok: false, reason: "class_c_preflight_invalid:lead_not_found" });
    await rig("off").run({ tenant_id: A, lead_id: id, status: "qualified" });
    await rig("observe").run({ tenant_id: A, lead_id: id, status: "qualified" });
    expect((await leadRow(id)).status).toBe("new");
    expect(await rig("enforce").run({ tenant_id: B, lead_id: id, status: "qualified" })).toEqual({ ok: false, reason: "scope_mismatch:tenant_id" });
    const rows = await audit(w);
    expect(rows.every((row) => row.tenant_id === A)).toBe(true);
    expect(rows.filter((row) => row.reason === "scope_mismatch:tenant_id").every((row) => row.payload["class_c"] === undefined)).toBe(true);
    expect((await leadRow(id)).status).toBe("new");
  });

  it("et kall med idempotency_key i parametrene (tjenestenivå) leses og verifiseres som vanlig, og rollback-trinnet kan utføres som et nytt, vanlig kall", async () => {
    const id = await newLead();
    const w = await mark();
    expect((await rig("enforce").run({ tenant_id: A, lead_id: id, status: "qualified", idempotency_key: "svc-key-fix1" })).ok).toBe(true);
    const block = await executed(w);
    expect(block["verdict"]).toBe("verified");
    const step = block["rollback"]["steps"][0] as { parameters: Record<string, string> };
    expect(step.parameters["idempotency_key"]).toBeUndefined();
    expect((await rig("enforce").run(step.parameters)).ok).toBe(true);
    expect((await leadRow(id)).status).toBe("new");
  });
});
