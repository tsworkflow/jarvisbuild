import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEVICE_KINDS, DEVICE_KIND_SOURCES, isUnreviewedStepUpDevice, type DeviceKind, type DeviceKindSource } from "@jarvis/contracts";
import { DeviceService, createPool, runMigrations } from "@jarvis/core";
import { startLeasedEmbeddedPostgres } from "@jarvis/core/testing";

/**
 * WP-S1 fiks-runde 1, A-L3: `DeviceService.countUnreviewedStepUpDevices` teller AKTIVE enheter med en step-up-type som kun er utledet av en gammel, klient-oppgitt etikett (`legacy_label`). Telleren er det eieren ser i
 * `stepup_binding.legacy_label_step_up_devices` (`/infra/status`) og skal ha 0 på FØR `enforce`. Her låses at SQL-en gir NØYAKTIG samme svar som kontraktfunksjonen `isUnreviewedStepUpDevice` over ALLE kombinasjoner av
 * type, kilde og tilbakekalling (én definisjon), med ekte RLS (app-rolle): en annen tenant sine enheter telles aldri.
 */
const TENANT_A = "tenant-s1u-a";
const TENANT_B = "tenant-s1u-b";
const TENANT_EMPTY = "tenant-s1u-empty";
const PERSON = "person-s1u";

let stop: (() => Promise<void>) | undefined;
let adminPool: pg.Pool;
let appPool: pg.Pool;
let devices: DeviceService;
let counter = 0;

async function add(tenant: string, kind: DeviceKind, source: DeviceKindSource, opts: { revoked?: boolean; keyless?: boolean } = {}): Promise<string> {
  const id = `dev-s1u-${++counter}`;
  await adminPool.query(
    `INSERT INTO devices (device_id, tenant_id, person_id, kind, public_key_pem, device_kind, device_kind_source, revoked_at, revoked_reason)
     VALUES ($1, $2, $3, 'x', $4, $5, $6, $7, $8)`,
    [id, tenant, PERSON, opts.keyless === true ? null : `pem-${id}`, kind, source, opts.revoked === true ? new Date() : null, opts.revoked === true ? "test" : null]
  );
  return id;
}

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-pg-s1u-"));
  const leased = await startLeasedEmbeddedPostgres((port) => new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port, persistent: false }));
  stop = leased.stop;
  await leased.postgres.createDatabase("jarvis_test");
  adminPool = new pg.Pool({ host: "127.0.0.1", port: leased.port, database: "jarvis_test", user: "postgres", password: "pw", max: 4 });
  adminPool.on("error", () => undefined);
  await runMigrations(adminPool);
  await adminPool.query("CREATE ROLE jarvis_s1u LOGIN PASSWORD 'pw2'");
  await adminPool.query("GRANT jarvis_app TO jarvis_s1u");
  await adminPool.query("INSERT INTO people (person_id, display_name) VALUES ($1, 'S1U Person')", [PERSON]);
  for (const tenant of [TENANT_A, TENANT_B, TENANT_EMPTY]) {
    await adminPool.query("INSERT INTO tenants (tenant_id, name, kind) VALUES ($1, $1, 'person')", [tenant]);
    await adminPool.query("INSERT INTO person_tenants (person_id, tenant_id) VALUES ($1, $2)", [PERSON, tenant]);
  }
  appPool = createPool({ host: "127.0.0.1", port: leased.port, database: "jarvis_test", user: "jarvis_s1u", password: "pw2" });
  devices = new DeviceService(appPool);
}, 240_000);

afterAll(async () => {
  await appPool?.end();
  await adminPool?.end();
  await stop?.();
}, 120_000);

describe("A-L3: antall uvurderte step-up-enheter (SQL) = kontraktfunksjonen over alle (type, kilde, tilbakekalt)", () => {
  it("tom tenant og ukjent tenant gir 0 (aldri en feil eller et tall fra en annen tenant)", async () => {
    expect(await devices.countUnreviewedStepUpDevices(TENANT_EMPTY)).toBe(0);
    expect(await devices.countUnreviewedStepUpDevices("tenant-finnes-ikke")).toBe(0);
  });

  it("SQL-tellingen er lik `isUnreviewedStepUpDevice` for alle kombinasjoner av type, kilde og tilbakekalling (også nøkkelløse rader), og en annen tenant påvirker den aldri", async () => {
    const expected: string[] = [];
    for (const kind of DEVICE_KINDS) {
      for (const source of DEVICE_KIND_SOURCES) {
        if ((kind === "legacy_unknown") !== (source === "unclassified")) continue; // CHECK-invarianten: legacy_unknown <=> unclassified
        for (const revoked of [false, true]) {
          for (const keyless of [false, true]) {
            const id = await add(TENANT_A, kind, source, { revoked, keyless });
            if (isUnreviewedStepUpDevice({ device_kind: kind, device_kind_source: source, revoked })) expected.push(id);
          }
        }
      }
    }
    // en annen tenant har sine egne uvurderte enheter (skal aldri telles i A)
    await add(TENANT_B, "iphone", "legacy_label");
    await add(TENANT_B, "web_browser", "legacy_label");
    await add(TENANT_B, "mac", "legacy_label", { revoked: true });

    // 5 step-up-typer x (aktiv, legacy_label) x (med nøkkel, nøkkelløs) = 10 rader er uvurdert
    expect(expected).toHaveLength(10);
    const fromSql = await devices.countUnreviewedStepUpDevices(TENANT_A);
    expect(fromSql).toBe(expected.length);
    // uavhengig kontroll mot rådata (admin, uten RLS): kontraktfunksjonen over de faktiske radene i tenant A
    const rows = (await adminPool.query("SELECT device_kind, device_kind_source, revoked_at IS NOT NULL AS revoked FROM devices WHERE tenant_id = $1", [TENANT_A])).rows as Array<{ device_kind: string; device_kind_source: string; revoked: boolean }>;
    expect(rows.filter((r) => isUnreviewedStepUpDevice(r)).length).toBe(fromSql);
    expect(await devices.countUnreviewedStepUpDevices(TENANT_B)).toBe(2);
  });

  it("tenant-predikatet står i selve SQL-en (ikke bare RLS): en tjeneste på en superbruker-pool (RLS gjelder ikke) teller likevel kun den ene tenanten", async () => {
    const tenant = "tenant-s1u-pred";
    await adminPool.query("INSERT INTO tenants (tenant_id, name, kind) VALUES ($1, $1, 'person')", [tenant]);
    await adminPool.query("INSERT INTO person_tenants (person_id, tenant_id) VALUES ($1, $2)", [PERSON, tenant]);
    await add(tenant, "iphone", "legacy_label");
    await add(TENANT_B, "iphone", "legacy_label"); // utenfor tenanten: skal ikke telles selv uten RLS
    const noRls = new DeviceService(adminPool);
    expect(await noRls.countUnreviewedStepUpDevices(tenant)).toBe(1);
  });

  it("et uleselig svar (ikke et ikke-negativt heltall) kaster i stedet for å gi et tall som ser ut som 0 - `/infra/status` viser da `null`", async () => {
    const fakePool = (rows: Array<Record<string, unknown>>): pg.Pool => ({
      connect: async () => ({ query: async () => ({ rows, rowCount: rows.length }), release: () => undefined })
    }) as unknown as pg.Pool;
    for (const rows of [[], [{ n: "x" }], [{ n: -1 }], [{ n: 1.5 }], [{ n: null }], [{}]]) {
      await expect(new DeviceService(fakePool(rows)).countUnreviewedStepUpDevices("t"), JSON.stringify(rows)).rejects.toThrow("unreviewed_step_up_count_unreadable");
    }
    expect(await new DeviceService(fakePool([{ n: 3 }])).countUnreviewedStepUpDevices("t")).toBe(3);
    expect(await new DeviceService(fakePool([{ n: "4" }])).countUnreviewedStepUpDevices("t")).toBe(4); // pg kan levere et heltall som streng
  });

  it("en enhet som gjennomgås (typen bekreftet via billett eller admin-SQL: kilden flyttes til enrollment_ticket/trusted_provisioning) eller tilbakekalles slutter å telle", async () => {
    const tenant = "tenant-s1u-review";
    await adminPool.query("INSERT INTO tenants (tenant_id, name, kind) VALUES ($1, $1, 'person')", [tenant]);
    await adminPool.query("INSERT INTO person_tenants (person_id, tenant_id) VALUES ($1, $2)", [PERSON, tenant]);
    const a = await add(tenant, "iphone", "legacy_label");
    const b = await add(tenant, "web_browser", "legacy_label");
    const c = await add(tenant, "mac", "legacy_label");
    expect(await devices.countUnreviewedStepUpDevices(tenant)).toBe(3);
    // bekreft typen (admin-SQL med den dokumenterte transaksjons-lokale tillatelsen, som runbook §7)
    const client = await adminPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('jarvis.device_kind_change', 'on', true)");
      await client.query("UPDATE devices SET device_kind_source = 'trusted_provisioning' WHERE device_id = $1", [a]);
      await client.query("COMMIT");
    } finally { client.release(); }
    expect(await devices.countUnreviewedStepUpDevices(tenant)).toBe(2);
    await adminPool.query("UPDATE devices SET revoked_at = now(), revoked_reason = 'test' WHERE device_id = $1", [b]);
    expect(await devices.countUnreviewedStepUpDevices(tenant)).toBe(1);
    await adminPool.query("UPDATE devices SET revoked_at = now(), revoked_reason = 'test' WHERE device_id = $1", [c]);
    expect(await devices.countUnreviewedStepUpDevices(tenant)).toBe(0);
  });
});
