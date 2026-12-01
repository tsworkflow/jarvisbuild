import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IdentityContext, JsonValue } from "@jarvis/contracts";
import { createPool, runMigrations } from "@jarvis/core";
import { startLeasedEmbeddedPostgres } from "@jarvis/core/testing";
import { InMemoryDeviceRegistry, InMemoryNonceStore, KillSwitch, PolicyGateway } from "@jarvis/policy";
import { FallbackSecretProvider, ToolGateway, createClassCPipeline, firstWaveTools, type ClassCMode, type ClassCReads, type ToolResult } from "@jarvis/tool-gateway";
import { GrowthService, GrowthTransport, growthClassCAdapters, growthSetCampaignStatusAdapter } from "../src/index.ts";

/**
 * WP-AUTH2a fiks-runde 1 (vekstadapteren mot den EKTE domenekoden og ekte Postgres som app-rolle, RLS): B-L4 (`Date` fra pg blir ISO-streng i beviset), B-I3 (rollback-trinnet bærer `actor_person_id`),
 * B-M2 R06 (readback leser SAMME minneplass som mutasjonen) og R02 (ukjent nåstatus gir en egen årsakskode), samt reviewer B sine tenant-/skopeprober som varige tester.
 */
const A = "tenant-grw-fix1-a";
const B = "tenant-grw-fix1-b";
const OWNER = "person-grw-fix1-owner";
const identity: IdentityContext = { person_id: OWNER, tenant_id: A, memory_space_id: "business", session_id: "sess-fix1", device_id: "dev-fix1", channel: "api", auth_strength: "active" };

let stop: (() => Promise<void>) | undefined;
let admin: pg.Pool;
let app: pg.Pool;
let service: GrowthService;
let counter = 0;

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-pg-growth-fix1-"));
  const leased = await startLeasedEmbeddedPostgres((port) => new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port, persistent: false }));
  stop = leased.stop;
  await leased.postgres.createDatabase("jarvis_test");
  admin = new pg.Pool({ host: "127.0.0.1", port: leased.port, database: "jarvis_test", user: "postgres", password: "pw" });
  admin.on("error", () => undefined);
  await runMigrations(admin);
  await admin.query("CREATE ROLE jarvis_grw_fix1 LOGIN PASSWORD 'pw2' NOSUPERUSER NOBYPASSRLS");
  await admin.query("GRANT jarvis_app TO jarvis_grw_fix1");
  await admin.query(`INSERT INTO tenants (tenant_id, name, kind) VALUES ('${A}', 'A', 'business'), ('${B}', 'B', 'business')`);
  await admin.query(`INSERT INTO people (person_id, display_name) VALUES ('${OWNER}', 'Eier')`);
  app = createPool({ host: "127.0.0.1", port: leased.port, database: "jarvis_test", user: "jarvis_grw_fix1", password: "pw2" });
  service = new GrowthService(app);
}, 240_000);

afterAll(async () => {
  await app?.end();
  await admin?.end();
  await stop?.();
}, 120_000);

function rig(mode: ClassCMode): { run(params: Record<string, string>, key?: string): Promise<ToolResult> } {
  const policy = new PolicyGateway({ devices: new InMemoryDeviceRegistry(), nonces: new InMemoryNonceStore(), killSwitch: new KillSwitch(), authority: { owner_person_id: OWNER, owner_tenants: [A] } });
  const gw = new ToolGateway(app, policy, new FallbackSecretProvider({ name: "none", get: async () => null }, { name: "internal", get: async () => "internal" }), undefined, undefined, {
    classDPipeline: { enforce: true, notifier: { ready: () => true, notify: async () => undefined } },
    credentialBinding: { owner_person_id: OWNER, owner_tenants: [A], internalRefs: new Set(["JARVIS_BUSINESS_INTERNAL_TOKEN"]) },
    ...(mode === "off" ? {} : { classCPipeline: createClassCPipeline({ mode, adapters: growthClassCAdapters() }) })
  });
  for (const tool of firstWaveTools({ growth: new GrowthTransport(service) })) gw.register(tool);
  return { run: (params, key = `fix1-grw-${(counter += 1)}-${Math.random().toString(36).slice(2)}`) => gw.execute({ identity, tool_id: "growth", action: "set_campaign_status", parameters: params, idempotency_key: key }) };
}
const mark = async (): Promise<number> => Number((await admin.query("SELECT COALESCE(MAX(audit_id), 0) AS m FROM audit_events")).rows[0].m);
const audit = async (watermark: number): Promise<Array<{ tenant_id: string; type: string; reason: string | null; payload: Record<string, any> }>> => // eslint-disable-line @typescript-eslint/no-explicit-any
  (await admin.query("SELECT tenant_id, type, reason, payload FROM audit_events WHERE audit_id > $1 AND tool_id = 'growth' ORDER BY audit_id", [watermark])).rows as never;
const executed = async (w: number): Promise<Record<string, any>> => (await audit(w)).find((a) => a.type === "tool.executed")!.payload["class_c"]; // eslint-disable-line @typescript-eslint/no-explicit-any
const newCampaign = async (tenant = A, space: "business" | "personal" = "business", status: "draft" | "active" = "draft"): Promise<string> => {
  const id = (await service.createCampaign(tenant, space, { channel: "google_ads", name: `Kampanje ${(counter += 1)}` })).campaign_id;
  if (status === "active") await service.setStatus(tenant, space, id, "active");
  return id;
};
const dbRow = async (id: string): Promise<{ status: string; started_at: Date | null; ended_at: Date | null; memory_space_id: string }> =>
  (await admin.query("SELECT status, started_at, ended_at, memory_space_id FROM marketing_campaigns WHERE campaign_id = $1", [id])).rows[0] as never;

describe("B-L4: started_at/ended_at fra Postgres (`Date`) blir ISO-strenger i beviset (var alltid null)", () => {
  it("draft -> active setter started_at; draft -> active -> ended setter ended_at: beviset har nøyaktig tidsstemplene i databasen, før og etter", async () => {
    const id = await newCampaign();
    const r = rig("enforce");
    const w1 = await mark();
    expect((await r.run({ tenant_id: A, campaign_id: id, status: "active" })).ok).toBe(true);
    const started = (await dbRow(id)).started_at;
    expect(started).toBeInstanceOf(Date); // pg gir Date, ikke streng (typen i Campaign sier string, men kjøretiden er Date)
    const first = await executed(w1);
    expect(first["before"]["context"]).toEqual({ started_at: null, ended_at: null, budget_amount_ore: null });
    expect(first["after"]["context"]).toEqual({ started_at: started!.toISOString(), ended_at: null, budget_amount_ore: null });
    const w2 = await mark();
    expect((await r.run({ tenant_id: A, campaign_id: id, status: "ended" })).ok).toBe(true);
    const ended = (await dbRow(id)).ended_at;
    expect(ended).toBeInstanceOf(Date);
    const second = await executed(w2);
    expect(second["before"]["context"]["started_at"]).toBe(started!.toISOString());
    expect(second["after"]["context"]).toEqual({ started_at: started!.toISOString(), ended_at: ended!.toISOString(), budget_amount_ore: null });
    // tidsstemplene er kun bevis: de er aldri en del av `state` (sammenlignes ikke) og gir aldri et falskt avvik
    expect(second["verdict"]).toBe("verified");
    expect(JSON.stringify(second["diff"])).not.toContain("started_at");
  });

  it("adapteren uten database: Date, ISO-streng, ugyldig Date, tall og manglende verdi gir riktig bevis (null for alt som ikke er en gyldig tid)", () => {
    const reads = (campaign: Record<string, unknown>): ClassCReads => ({ campaign: { ok: true, data: { status: "active", ...campaign } as never, external_id: null } });
    const snapshot = (campaign: Record<string, unknown>) => growthSetCampaignStatusAdapter.before.snapshot({ tenant_id: "t", campaign_id: "c", status: "paused" }, reads(campaign));
    expect(snapshot({ started_at: new Date("2026-01-02T03:04:05.000Z"), ended_at: new Date("2026-02-03T04:05:06.000Z"), budget_amount_ore: "125000" })).toEqual({
      state: { status: "active" }, context: { started_at: "2026-01-02T03:04:05.000Z", ended_at: "2026-02-03T04:05:06.000Z", budget_amount_ore: "125000" }
    });
    expect(snapshot({ started_at: "2026-01-02T03:04:05.000Z" }).context).toEqual({ started_at: "2026-01-02T03:04:05.000Z", ended_at: null, budget_amount_ore: null });
    expect(snapshot({ started_at: new Date("ikke en dato"), ended_at: 1767225600000 }).context).toEqual({ started_at: null, ended_at: null, budget_amount_ore: null });
    expect(snapshot({}).context).toEqual({ started_at: null, ended_at: null, budget_amount_ore: null });
  });
});

describe("B-I3: rollback-trinnet tilskrives samme aktør som det opprinnelige kallet", () => {
  // active -> paused kan tilbakeføres (paused -> active er lovlig); draft -> active kan ikke (tilstandsmaskinen har ingen vei tilbake til draft), så den gir en manuell prosedyre uten trinn.
  it("med actor_person_id i kallet bærer rollback-trinnet den, og trinnet kan utføres: begge statusendringene er tilskrevet eieren i kampanjeloggen", async () => {
    const id = await newCampaign(A, "business", "active");
    const r = rig("enforce");
    const w = await mark();
    expect((await r.run({ tenant_id: A, campaign_id: id, status: "paused", actor_person_id: OWNER })).ok).toBe(true);
    const block = await executed(w);
    expect(block["rollback"]["steps"]).toEqual([{ tool_id: "growth", action: "set_campaign_status", parameters: { tenant_id: A, campaign_id: id, status: "active", actor_person_id: OWNER } }]);
    expect((await r.run(block["rollback"]["steps"][0]["parameters"])).ok).toBe(true);
    expect((await dbRow(id)).status).toBe("active");
    const events = (await admin.query("SELECT actor_person_id, metadata FROM marketing_campaign_events WHERE campaign_id = $1 AND event_type = 'status_changed' ORDER BY created_at, event_id", [id])).rows as Array<{ actor_person_id: string | null; metadata: { from: string; to: string } }>;
    // første endring (draft -> active) ble gjort av testoppsettet uten aktør; de to neste (selve kallet og tilbakeføringen) er tilskrevet eieren
    expect(events.map((e) => [e.metadata.from, e.metadata.to, e.actor_person_id])).toEqual([["draft", "active", null], ["active", "paused", OWNER], ["paused", "active", OWNER]]);
  });

  it("uten actor_person_id i kallet står det heller ikke i trinnet (ingen oppfunnet aktør)", async () => {
    const id = await newCampaign(A, "business", "active");
    const w = await mark();
    expect((await rig("enforce").run({ tenant_id: A, campaign_id: id, status: "paused" })).ok).toBe(true);
    const step = (await executed(w))["rollback"]["steps"][0] as { parameters: Record<string, JsonValue> };
    expect(Object.keys(step.parameters).sort()).toEqual(["campaign_id", "status", "tenant_id"]);
  });

  it("adapteren uten database: aktøren videreføres uendret og kun når den finnes i kallet", () => {
    const p = { tenant_id: "t", campaign_id: "c", status: "paused" };
    const before = { state: { status: "active" }, context: {} };
    const stepOf = (params: Record<string, JsonValue>) => (growthSetCampaignStatusAdapter.rollback(params, { external_id: "c", data: null }, before, null).steps[0] as { parameters: Record<string, JsonValue> }).parameters;
    expect(stepOf(p)).toEqual({ tenant_id: "t", campaign_id: "c", status: "active" });
    expect(stepOf({ ...p, actor_person_id: "person-x" })).toEqual({ tenant_id: "t", campaign_id: "c", status: "active", actor_person_id: "person-x" });
  });
});

describe("B-M2 R06: readback og preflight leser SAMME minneplass som mutasjonen", () => {
  it("kampanje i minneplassen `personal` med memory_space=personal: enforce lykkes og er verifisert, og kampanjen i `personal` er endret", async () => {
    const id = await newCampaign(A, "personal", "active");
    const w = await mark();
    const res = await rig("enforce").run({ tenant_id: A, campaign_id: id, status: "paused", memory_space: "personal" });
    expect(res).toMatchObject({ ok: true, external_id: id });
    expect((await dbRow(id))).toMatchObject({ status: "paused", memory_space_id: "personal" });
    expect(await executed(w)).toMatchObject({ verdict: "verified", violations: [], rollback: { steps: [{ parameters: { tenant_id: A, campaign_id: id, memory_space: "personal", status: "active" } }] } });
  });

  it("kampanjen finnes kun i `business`, men kallet ber om `personal`: preflight leser `personal` og finner den ikke (ingen lekkasje mellom minneplasser), og ingenting endres", async () => {
    const id = await newCampaign(A, "business");
    expect(await rig("enforce").run({ tenant_id: A, campaign_id: id, status: "active", memory_space: "personal" })).toEqual({ ok: false, reason: "class_c_preflight_invalid:campaign_not_found" });
    expect((await dbRow(id)).status).toBe("draft");
  });
});

describe("B-M2 R02: en ukjent nåstatus har sin egen årsakskode (ikke en tilfeldig adapterfeil)", () => {
  const reads = (status: unknown): ClassCReads => ({ campaign: { ok: true, data: { status } as never, external_id: null } });
  it("judge gir `unknown_current_status` for en status utenfor tilstandsmaskinen, og kaster aldri", () => {
    for (const status of ["archived", "", "ACTIVE", null, 7]) {
      expect(growthSetCampaignStatusAdapter.before.judge({ tenant_id: "t", campaign_id: "c", status: "active" }, reads(status)), String(status)).toEqual({ block: "unknown_current_status" });
    }
    expect(growthSetCampaignStatusAdapter.before.judge({ tenant_id: "t", campaign_id: "c", status: "active" }, reads("draft"))).toEqual({ block: null, warnings: [] });
  });
});

describe("tenant- og skopeisolasjon (reviewer B sine prober som varige tester)", () => {
  it("kampanje i tenant B med tenant_id=A: campaign_not_found (RLS) i enforce, og B er uendret i ALLE moduser; tenant_id=B avvises av gatewayen før pipelinen uten audit i B", async () => {
    const id = await newCampaign(B);
    const w = await mark();
    expect(await rig("enforce").run({ tenant_id: A, campaign_id: id, status: "active" })).toEqual({ ok: false, reason: "class_c_preflight_invalid:campaign_not_found" });
    await rig("off").run({ tenant_id: A, campaign_id: id, status: "active" });
    await rig("observe").run({ tenant_id: A, campaign_id: id, status: "active" });
    expect((await dbRow(id)).status).toBe("draft");
    expect(await rig("enforce").run({ tenant_id: B, campaign_id: id, status: "active" })).toEqual({ ok: false, reason: "scope_mismatch:tenant_id" });
    const rows = await audit(w);
    expect(rows.every((row) => row.tenant_id === A)).toBe(true);
    expect(rows.filter((row) => row.reason === "scope_mismatch:tenant_id").every((row) => row.payload["class_c"] === undefined)).toBe(true);
    expect((await dbRow(id)).status).toBe("draft");
  });

  it("manglende tenant_id avvises av skjemaet FØR pipelinen (adapterens tenant_id_missing er forsvar i dybden)", async () => {
    expect(await rig("enforce").run({ campaign_id: "x", status: "active" })).toEqual({ ok: false, reason: "invalid_parameters" });
    expect(await rig("off").run({ campaign_id: "x", status: "active" })).toEqual({ ok: false, reason: "invalid_parameters" });
  });
});
