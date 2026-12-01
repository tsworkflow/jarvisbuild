import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEVICE_KINDS, DEVICE_KIND_SOURCES, deviceKindHoldsStepUpChannel, isUnreviewedStepUpDevice, type DeviceKind, type DeviceKindSource, type IdentityContext } from "@jarvis/contracts";
import { ControlCenterRegistry, type ControlCenterReport, type ControlItem, type ControlSection } from "@jarvis/executive";
import { KillSwitch, OwnerControls } from "@jarvis/policy";
import { createAuthorityCenter, readDevices } from "../src/control-center/authority.ts";
import { productionToolDefinitions } from "./support/production-tools.ts";
import { seedTenants, startH0Db, type H0Db } from "./support/h0-db.ts";

/**
 * WP-S1 fiks-runde 1, B-L5: enhetstype og kilde i Autoritet-senteret mot EKTE Postgres som EKTE app-rolle (RLS gjelder). Den skriptede testen (`wps1-authority-center-device-kind`) beviser teksten for gitte rader, men ikke at
 * SQL-en faktisk leser `device_kind`/`device_kind_source` og at radene kommer riktig ut: en SQL som mistet kolonnene eller en rad-mapper som kastet dem (reviewer B: AU04, AU04b, AU05) ville ikke felt noen test.
 * Her låses hele kjeden fra tabellen til kontrollsenterets fakta (`device_kind`, `device_kind_source`, `step_up_capable`), samt A-L3-tellingen i sammendraget og tenant-isolasjonen.
 */
let db: H0Db;
const TENANT_A = "tenant-s1ac-a";
const TENANT_B = "tenant-s1ac-b";
const NOW = new Date();
const owner: IdentityContext = { person_id: "person-s1ac-a", tenant_id: TENANT_A, memory_space_id: "personal", session_id: "s", device_id: "dev-s1ac-current", channel: "web", auth_strength: "signed" };
const defs = productionToolDefinitions();
const idOf = (kind: DeviceKind, source: DeviceKindSource): string => `dev-s1ac-${kind}-${source}`.replaceAll("_", "-");

/** Gyldige (type, kilde)-par: CHECK-invarianten `legacy_unknown` <=> `unclassified`. */
const COMBOS: Array<[DeviceKind, DeviceKindSource]> = DEVICE_KINDS.flatMap((k) => DEVICE_KIND_SOURCES.filter((s) => (k === "legacy_unknown") === (s === "unclassified")).map((s) => [k, s] as [DeviceKind, DeviceKindSource]));

beforeAll(async () => {
  db = await startH0Db("s1ac");
  await seedTenants(db.adminPool, [{ tenant_id: TENANT_A, person_id: owner.person_id }, { tenant_id: TENANT_B, person_id: "person-s1ac-b" }]);
  const insert = (id: string, tenant: string, person: string, kind: DeviceKind, source: DeviceKindSource, revoked = false): Promise<unknown> =>
    db.adminPool.query(
      `INSERT INTO devices (device_id, tenant_id, person_id, kind, public_key_pem, device_kind, device_kind_source, revoked_at, revoked_reason) VALUES ($1, $2, $3, 'x', $4, $5, $6, $7, $8)`,
      [id, tenant, person, revoked ? null : "pem", kind, source, revoked ? new Date() : null, revoked ? "test" : null]
    );
  await insert("dev-s1ac-current", TENANT_A, owner.person_id, "web_browser", "enrollment_ticket");
  for (const [kind, source] of COMBOS) await insert(idOf(kind, source), TENANT_A, owner.person_id, kind, source);
  await insert("dev-s1ac-revoked-legacy", TENANT_A, owner.person_id, "mac", "legacy_label", true); // tilbakekalt: telles ikke som uvurdert
  await insert("dev-s1ac-b-legacy", TENANT_B, "person-s1ac-b", "iphone", "legacy_label"); // en annen tenant: aldri synlig eller telt hos A
}, 240_000);

afterAll(async () => { await db?.stop(); }, 120_000);

async function section(): Promise<ControlSection> {
  const killSwitch = new KillSwitch(db.appPool);
  const center = createAuthorityCenter({
    pool: db.appPool, env: {}, authority: { owner_person_id: owner.person_id, owner_tenants: [TENANT_A] },
    toolGateway: { list: () => defs, get: (t: string, a: string) => defs.find((d) => d.tool_id === t && d.action === a), policyFlags: () => ({ class_d_pipeline_enforced: true, credential_binding_active: true }) },
    ownerControls: new OwnerControls(killSwitch, db.appPool), killSwitch
  });
  const registry = new ControlCenterRegistry({ isOwner: () => true, now: () => NOW });
  registry.register(center);
  const report = (await registry.report("authority", owner)) as ControlCenterReport;
  return report.sections.find((s) => s.id === "devices") as ControlSection;
}

describe("B-L5: readDevices (ekte SQL, app-rolle) leser type og kilde for HVER rad", () => {
  it("alle gyldige (type, kilde)-par kommer ut uendret; tilbakekalte enheter også; en annen tenant sine enheter er aldri med", async () => {
    const rows = await readDevices(db.appPool, TENANT_A, NOW.getTime());
    const by = new Map(rows.map((r) => [r.device_id, r]));
    for (const [kind, source] of COMBOS) expect(by.get(idOf(kind, source)), `${kind}/${source}`).toMatchObject({ device_kind: kind, device_kind_source: source });
    expect(by.get("dev-s1ac-current")).toMatchObject({ device_kind: "web_browser", device_kind_source: "enrollment_ticket" });
    expect(by.get("dev-s1ac-revoked-legacy")).toMatchObject({ device_kind: "mac", device_kind_source: "legacy_label" });
    expect(rows.map((r) => r.device_id)).not.toContain("dev-s1ac-b-legacy");
    const b = await readDevices(db.appPool, TENANT_B, NOW.getTime());
    expect(b.map((r) => r.device_id)).toEqual(["dev-s1ac-b-legacy"]);
    expect(b[0]).toMatchObject({ device_kind: "iphone", device_kind_source: "legacy_label" });
  });
});

describe("B-L5: Autoritet-senteret viser type, kilde og step-up-evne for HVER enhet mot ekte data", () => {
  it("fakta per enhet: device_kind, device_kind_source og step_up_capable (utledet fra tabellen), og teksten nevner typen og kilden", async () => {
    const sec = await section();
    const items = new Map<string, ControlItem>(sec.items.map((i) => [i.id, i]));
    for (const [kind, source] of COMBOS) {
      const item = items.get(idOf(kind, source)) as ControlItem;
      expect(item, `${kind}/${source} finnes som element`).toBeDefined();
      expect(item.facts, `${kind}/${source}`).toMatchObject({ device_kind: kind, device_kind_source: source, step_up_capable: deviceKindHoldsStepUpChannel(kind) });
      expect(item.detail_no, `${kind}/${source}`).toContain(`type ${kind} (${source})`);
    }
    // en legacy_unknown-enhet får oppfordringen om å rulle inn på nytt (kan ikke gi step-up i enforce)
    expect((items.get(idOf("legacy_unknown", "unclassified")) as ControlItem).detail_no).toContain("kan ikke gi step-up i enforce");
    // ingen annen tenant sine enheter
    expect([...items.keys()]).not.toContain("dev-s1ac-b-legacy");
  });

  it("A-L3 mot ekte data: sammendraget teller AKTIVE step-up-enheter med type fra en gammel etikett (legacy_label), seksjonen er WARN, og tallet er lik kontraktfunksjonen over alle rader", async () => {
    const sec = await section();
    const expected = COMBOS.filter(([kind, source]) => isUnreviewedStepUpDevice({ device_kind: kind, device_kind_source: source })).length; // tilbakekalt mac og tenant B telles ikke
    expect(expected).toBe(5); // iphone, mac, windows, web_browser, api_client med legacy_label
    expect(sec.summary_no).toContain(`Step-up-enheter med type utledet av en gammel etikett (legacy_label): ${expected}`);
    expect(sec.status).toBe("WARN");
  });
});
