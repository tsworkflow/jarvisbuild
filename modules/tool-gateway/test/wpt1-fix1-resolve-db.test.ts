import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IdentityContext, JsonValue } from "@jarvis/contracts";
import { createPool, runMigrations } from "@jarvis/core";
import { startLeasedEmbeddedPostgres } from "@jarvis/core/testing";
import { KillSwitch, PolicyGateway } from "@jarvis/policy";
import {
  IDEMPOTENCY_KEY_MAX_BYTES, ToolGateway, idempotencyKeyProblem, listLedgerQueue, resolveLedgerEntry, shortFingerprint, sweepLedgerTenant,
  type RequestDigestMode, type ToolDefinition, type ToolTransport
} from "../src/index.ts";

/**
 * WP-T1 fiks-runde 1: B-F4 (en lagret nøkkel kan alltid avgjøres: samme nøkkelregel i gateway, rute og resolve), B-F6 (retensjonsklokken for en avgjort rad starter ved avgjørelsen) og nøkkelregelen i gatewayen (`enforce` avviser, `observe` loggfører,
 * `off` = main) - mot en EKTE `ToolGateway` og embedded Postgres.
 */
let stop: (() => Promise<void>) | undefined;
let admin: pg.Pool;
let app: pg.Pool;
let policy: PolicyGateway;
const TENANT = "tenant-t1f1r";
const LONG_TENANT = `t${"x".repeat(63)}`; // en lang tenant-id (verste tilfelle for indeksoppføringen)
const OWNER = "person-owner-f1r";
const identity: IdentityContext = { person_id: OWNER, tenant_id: TENANT, memory_space_id: "personal", session_id: "sess-f1r", device_id: "dev-f1r", channel: "api", auth_strength: "active" };
const stepped: IdentityContext = { ...identity, channel: "web", auth_strength: "signed" };
const ownerGate = (who: IdentityContext): boolean => who.person_id === OWNER;
const secrets = { name: "t", get: async () => "cred" };

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-pg-t1f1r-"));
  const leased = await startLeasedEmbeddedPostgres((port) => new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port, persistent: false }));
  stop = leased.stop;
  await leased.postgres.createDatabase("jarvis_test");
  const base = { host: "127.0.0.1", port: leased.port, database: "jarvis_test" };
  admin = new pg.Pool({ ...base, user: "postgres", password: "pw" });
  admin.on("error", () => undefined);
  await runMigrations(admin);
  await admin.query("CREATE ROLE jarvis_t1f1r LOGIN PASSWORD 'pw2'");
  await admin.query("GRANT jarvis_app TO jarvis_t1f1r");
  await admin.query(`
    INSERT INTO tenants (tenant_id, name, kind) VALUES ('${TENANT}','T1F1R','person'), ('${LONG_TENANT}','LONG','person');
    INSERT INTO people (person_id, display_name) VALUES ('${OWNER}','Owner');
    INSERT INTO person_tenants (person_id, tenant_id) VALUES ('${OWNER}','${TENANT}'), ('${OWNER}','${LONG_TENANT}');
  `);
  app = createPool({ ...base, user: "jarvis_t1f1r", password: "pw2" });
  policy = new PolicyGateway({ devices: { approverFor: async () => undefined }, nonces: { consume: async () => true }, killSwitch: new KillSwitch(), authority: { owner_person_id: OWNER, owner_tenants: [TENANT, LONG_TENANT] } });
}, 240_000);

afterAll(async () => {
  await app?.end();
  await admin?.end();
  await stop?.();
}, 120_000);

class Hang implements ToolTransport {
  async invoke(): Promise<{ external_id?: string; data?: JsonValue }> { return new Promise(() => undefined); }
}
class Counter implements ToolTransport {
  mutations = 0;
  async invoke(): Promise<{ external_id?: string; data?: JsonValue }> { this.mutations += 1; return { external_id: `ext-${this.mutations}` }; }
}
type Overrides = { [K in keyof ToolDefinition]?: ToolDefinition[K] | undefined };
function def(overrides: Overrides, transport: ToolTransport): ToolDefinition {
  const base: ToolDefinition = {
    tool_id: "f1r", action: "mutate", description: "test", input_schema: { safeParse: (v: unknown) => ({ success: true, data: v as Record<string, JsonValue> }) } as ToolDefinition["input_schema"],
    capability_class: "C", scopes: [], reversible: true, rollback_procedure: "sjekk hos leverandoeren", idempotent_external: false, timeout_ms: 120_000, rate_limit_per_minute: 100_000,
    credential_ref: "F1R_TOKEN", output_trust: "internal", transport
  };
  const merged: Record<string, unknown> = { ...base, ...overrides };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return merged as unknown as ToolDefinition;
}
const gateway = (defs: ToolDefinition[], mode?: RequestDigestMode): ToolGateway => {
  const g = new ToolGateway(app, policy, secrets, undefined, undefined, mode !== undefined ? { requestDigestMode: mode } : undefined);
  for (const d of defs) g.register(d);
  return g;
};
const newKey = (): string => `k-${randomUUID()}`;
const run = (g: ToolGateway, key: string | undefined, parameters: Record<string, JsonValue>, who: IdentityContext = identity) =>
  g.execute({ identity: who, tool_id: "f1r", action: "mutate", parameters, ...(key !== undefined ? { idempotency_key: key } : {}) });
const rowOf = async (key: string, tenant = TENANT) =>
  (await admin.query("SELECT status, external_id, executed_at, resolved_at, resolution FROM tool_executions WHERE tenant_id = $1 AND idempotency_key = $2", [tenant, key])).rows[0] as
    { status: string; external_id: string | null; executed_at: Date; resolved_at: Date | null; resolution: string | null } | undefined;
const deps = (g: ToolGateway) => ({ pool: app, gateway: g, ownerGate });
const resolution = (key: string, r: "executed" | "not_executed" = "not_executed") => ({ idempotency_key: key, resolution: r, provider_checked: true });
const auditRows = async (type: string, key: string, tenant = TENANT) =>
  (await admin.query("SELECT decision, reason, payload FROM audit_events WHERE tenant_id = $1 AND type = $2 AND payload->>'key_fp' = $3 ORDER BY audit_id", [tenant, type, shortFingerprint(key)])).rows as Array<{ decision: string; reason: string; payload: Record<string, unknown> }>;
/** Tilfeldig tekst som pglz ikke kan komprimere (verste tilfelle for indeksoppføringen). */
const incompressible = (length: number): string => randomBytes(Math.ceil(length * 0.75) + 3).toString("base64url").slice(0, length);

describe("A: `idempotencyKeyProblem` (ren regel)", () => {
  it("tom, NUL, ensomt surrogat og over byte-grensen er ugyldig; alt annet (kontrolltegn, linjeskift, blanke, ikke-ASCII, 301 tegn) er lagrbart", () => {
    expect(idempotencyKeyProblem("")).toBe("empty");
    expect(idempotencyKeyProblem(`a${String.fromCharCode(0)}b`)).toBe("nul");
    expect(idempotencyKeyProblem(`a${String.fromCharCode(0xd800)}b`)).toBe("lone_surrogate");
    expect(idempotencyKeyProblem(`a${String.fromCharCode(0xdc00)}`)).toBe("lone_surrogate");
    expect(idempotencyKeyProblem("x".repeat(IDEMPOTENCY_KEY_MAX_BYTES))).toBeNull();
    expect(idempotencyKeyProblem("x".repeat(IDEMPOTENCY_KEY_MAX_BYTES + 1))).toBe("too_long");
    // Grensen er i UTF-8-BYTE: 1250 tegn à to byte er akkurat på grensen, 1251 er over.
    expect(idempotencyKeyProblem("ø".repeat(IDEMPOTENCY_KEY_MAX_BYTES / 2))).toBeNull();
    expect(idempotencyKeyProblem("ø".repeat(IDEMPOTENCY_KEY_MAX_BYTES / 2 + 1))).toBe("too_long");
    expect(idempotencyKeyProblem(`${String.fromCodePoint(0x1f600)}`.repeat(IDEMPOTENCY_KEY_MAX_BYTES / 4))).toBeNull();
    expect(idempotencyKeyProblem(`${String.fromCodePoint(0x1f600)}`.repeat(IDEMPOTENCY_KEY_MAX_BYTES / 4 + 1))).toBe("too_long");
    for (const ok of ["line\nbreak", "tab\tkey", "x".repeat(301), "nøkkel med mellomrom", String.fromCodePoint(0x2028), String.fromCodePoint(0x7f), "  ", `${String.fromCodePoint(0x1f600)}ok`]) {
      expect(idempotencyKeyProblem(ok), JSON.stringify(ok).slice(0, 30)).toBeNull();
    }
  });

  it("OPPSLAG (`maxBytes: null`, brukt av eierens avgjørelse): samme tegnregler, men ingen lengdegrense - en lagret rad skal alltid kunne avgjøres", () => {
    expect(idempotencyKeyProblem("x".repeat(IDEMPOTENCY_KEY_MAX_BYTES + 1), null)).toBeNull();
    expect(idempotencyKeyProblem("ø".repeat(IDEMPOTENCY_KEY_MAX_BYTES), null)).toBeNull();
    expect(idempotencyKeyProblem("x".repeat(1_000_000), null)).toBeNull();
    expect(idempotencyKeyProblem("", null)).toBe("empty");
    expect(idempotencyKeyProblem(`a${String.fromCharCode(0)}b`, null)).toBe("nul");
    expect(idempotencyKeyProblem(`a${String.fromCharCode(0xd800)}b`, null)).toBe("lone_surrogate");
    // Standard (gatewayens innlesing) er fortsatt byte-grensen.
    expect(idempotencyKeyProblem("x".repeat(IDEMPOTENCY_KEY_MAX_BYTES + 1))).toBe("too_long");
  });

  it("grensen er målt mot primærnøkkelindeksen: en nøkkel på grensen lagres også med en 64 tegns tenant-id og uten komprimering; langt over den feiler selve INSERT-en (det er derfor grensen finnes)", async () => {
    await admin.query(`INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status) VALUES ($1, $2, 'f1r', 'mutate', 'failed')`, [LONG_TENANT, incompressible(IDEMPOTENCY_KEY_MAX_BYTES)]);
    await admin.query(`INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status) VALUES ($1, $2, 'f1r', 'mutate', 'failed')`, [LONG_TENANT, "ø".repeat(IDEMPOTENCY_KEY_MAX_BYTES / 2)]);
    await expect(admin.query(`INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status) VALUES ($1, $2, 'f1r', 'mutate', 'failed')`, [LONG_TENANT, incompressible(IDEMPOTENCY_KEY_MAX_BYTES + 400)])).rejects.toThrow(/index row size|exceeds/i);
  });
});

describe("B: B-F4 - en lagret nøkkel kan ALLTID avgjøres (PROBE-KEY-1/2 snudd)", () => {
  async function unverifiedViaGateway(key: string): Promise<ToolGateway> {
    const g = gateway([def({ timeout_ms: 60 }, new Hang())]);
    expect(await run(g, key, { a: 1 })).toMatchObject({ ok: false });
    expect((await rowOf(key))?.status).toBe("unverified");
    return g;
  }
  for (const [label, makeKey] of [
    ["400 tegn", () => `owner-key-${"x".repeat(400)}`],
    ["linjeskift", () => `line\nbreak-${randomUUID()}`],
    ["tab og kontrolltegn", () => `tab\tkey${String.fromCharCode(0x1f)}-${randomUUID()}`],
    ["på byte-grensen (ASCII)", () => `${incompressible(IDEMPOTENCY_KEY_MAX_BYTES - 40)}${randomUUID()}`.slice(0, IDEMPOTENCY_KEY_MAX_BYTES)],
    // `off` (standard) har ingen sjekk (som main): en komprimerbar nøkkel over byte-grensen lagres (pglz), og raden skal likevel kunne avgjøres.
    ["komprimerbar nøkkel OVER byte-grensen (lagret fordi `off` har ingen sjekk)", () => `${"y".repeat(IDEMPOTENCY_KEY_MAX_BYTES + 500)}-${randomUUID()}`],
    ["ikke-ASCII med mellomrom", () => `nøkkel med mellomrom ${randomUUID()}`]
  ] as const) {
    it(`${label}: gatewayen lagrer nøkkelen (unverified), den står i køen, og eieren kan avgjøre den (200) - før fiks-1: invalid_idempotency_key`, async () => {
      const key = makeKey();
      const g = await unverifiedViaGateway(key);
      const queue = await listLedgerQueue(app, TENANT, g, { limit: 200 });
      expect(queue.entries.some((e) => e.idempotency_key === key)).toBe(true);
      expect(await resolveLedgerEntry(deps(g), stepped, resolution(key))).toMatchObject({ ok: true, to_status: "failed", idempotency_key: key });
      expect((await rowOf(key))?.status).toBe("failed");
      expect(JSON.stringify(await auditRows("tool.ledger_resolved", key))).not.toContain(key);
    });
  }
});

describe("C: nøkkelregelen i gatewayen (`enforce` avviser, `observe` loggfører, `off` = main)", () => {
  const bad: Array<[string, string, string]> = [
    ["NUL", `nul${String.fromCharCode(0)}key`, "nul"],
    ["ensomt surrogat", `lone${String.fromCharCode(0xd800)}key`, "lone_surrogate"],
    ["over grensen", "x".repeat(IDEMPOTENCY_KEY_MAX_BYTES + 1), "too_long"]
  ];
  for (const [label, key, code] of bad) {
    it(`enforce: ${label} avvises som idempotency_key_invalid:${code} FØR noe leses/utføres, med en tool.denied-rad; ingen ny ledger-rad`, async () => {
      const t = new Counter();
      const g = gateway([def({}, t)], "enforce");
      const rowsBefore = (await admin.query("SELECT count(*)::int AS n FROM tool_executions WHERE tenant_id = $1", [TENANT])).rows[0] as { n: number };
      expect(await run(g, key, { a: 1 })).toEqual({ ok: false, reason: `idempotency_key_invalid:${code}` });
      expect(t.mutations).toBe(0);
      expect((await admin.query("SELECT count(*)::int AS n FROM tool_executions WHERE tenant_id = $1", [TENANT])).rows[0]).toEqual(rowsBefore);
      const denied = (await admin.query("SELECT reason FROM audit_events WHERE tenant_id = $1 AND type = 'tool.denied' AND reason = $2", [TENANT, `idempotency_key_invalid:${code}`])).rows;
      expect(denied.length).toBeGreaterThanOrEqual(1);
    });
  }

  it("observe: en nøkkel over grensen kjører som før (lagres, utføres) og gir revisjonsraden tool.idempotency_key_invalid_observed med fast kode og avtrykk (aldri nøkkelen)", async () => {
    const t = new Counter();
    const g = gateway([def({}, t)], "observe");
    // En nøkkel som er over grensen, men fortsatt får plass i indeksen fordi gjentatt tekst komprimeres (ellers ville INSERT feilet som på main: `observe` kjører som før).
    const overLimit = "z".repeat(IDEMPOTENCY_KEY_MAX_BYTES + 5);
    expect(idempotencyKeyProblem(overLimit)).toBe("too_long");
    expect(await run(g, overLimit, { a: 1 })).toMatchObject({ ok: true, deduplicated: false });
    expect(t.mutations).toBe(1);
    const rows = await auditRows("tool.idempotency_key_invalid_observed", overLimit);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ decision: "ALLOW", reason: "idempotency_key_invalid:too_long", payload: { mode: "observe", would_deny: true, key_fp: shortFingerprint(overLimit) } });
    expect(JSON.stringify(rows[0])).not.toContain("zzzzzzzz");
  });

  it("off = main: ingen sjekk og ingen revisjonsrad (en nøkkel over grensen som fortsatt får plass i indeksen lagres som før)", async () => {
    const t = new Counter();
    const g = gateway([def({}, t)], "off");
    const overLimit = `${"w".repeat(IDEMPOTENCY_KEY_MAX_BYTES + 5)}`;
    expect(await run(g, overLimit, { a: 1 })).toMatchObject({ ok: true, deduplicated: false });
    expect(await auditRows("tool.idempotency_key_invalid_observed", overLimit)).toEqual([]);
    expect(t.mutations).toBe(1);
  });

  it("enforce: en gyldig nøkkel (linjeskift, 301 tegn, ikke-ASCII) lagres og utføres som vanlig", async () => {
    const t = new Counter();
    const g = gateway([def({}, t)], "enforce");
    for (const key of [`line\nbreak-${randomUUID()}`, `${"k".repeat(301)}-${randomUUID()}`, `nøkkel ${randomUUID()}`]) {
      expect(await run(g, key, { a: 1 })).toMatchObject({ ok: true, deduplicated: false });
    }
    expect(t.mutations).toBe(3);
  });
});

describe("D: B-F6 - retensjonsklokken for en avgjort rad starter ved avgjørelsen (PROBE-RET snudd)", () => {
  const prune = async (): Promise<void> => {
    const client = await app.connect();
    try {
      await client.query("SELECT * FROM prune_operational_data()");
    } finally {
      client.release();
    }
  };

  it("en 200 dager gammel `unknown_outcome` som eieren bekrefter `executed`: raden overlever første retensjonssveip, `executed_at` = `resolved_at` (nå), og samme nøkkel gir fortsatt det lagrede resultatet uten ny mutasjon", async () => {
    const t = new Counter();
    const g = gateway([def({}, t)]);
    const key = newKey();
    await admin.query(`INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status, executed_at, before_state) VALUES ($1, $2, 'f1r', 'mutate', 'reserved', now() - interval '200 days', '{"seed":true}'::jsonb)`, [TENANT, key]);
    expect((await sweepLedgerTenant(app, TENANT, { reservedTtlMinutes: 60, unverifiedTtlHours: 24 })).reserved_to_unknown).toBeGreaterThanOrEqual(1);
    expect(await resolveLedgerEntry(deps(g), stepped, resolution(key, "executed"))).toMatchObject({ ok: true, to_status: "succeeded" });
    const row = await rowOf(key);
    expect(row?.status).toBe("succeeded");
    expect(Date.now() - row!.executed_at.getTime()).toBeLessThan(60_000);
    expect(row!.executed_at.getTime()).toBe(row!.resolved_at!.getTime());
    await prune();
    expect((await rowOf(key))?.status, "raden skal ikke ryddes av første sveip etter avgjørelsen").toBe("succeeded");
    expect(await run(g, key, { x: 1 })).toMatchObject({ ok: true, deduplicated: true });
    expect(t.mutations).toBe(0);
  });

  it("grensen følger avgjørelsen: 29 dager etter avgjørelsen er raden der, 31 dager etter er den ryddet (30-dagersgulvet i `prune_operational_data`)", async () => {
    const g = gateway([def({}, new Counter())]);
    const fresh = newKey(); const old = newKey();
    for (const k of [fresh, old]) {
      await admin.query(`INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status, executed_at, postcondition_reason) VALUES ($1, $2, 'f1r', 'mutate', 'unverified', now() - interval '300 days', 'postcondition_unverified:readback_failed')`, [TENANT, k]);
      expect(await resolveLedgerEntry(deps(g), stepped, resolution(k, "executed"))).toMatchObject({ ok: true });
    }
    // Simuler tidens gang etter avgjørelsen: retensjonsklokken ER `executed_at` (som resolve nå setter til avgjørelsestidspunktet); `resolved_at` på en avgjort rad kan ikke endres (triggeren) og røres ikke.
    await admin.query(`UPDATE tool_executions SET executed_at = now() - interval '29 days' WHERE tenant_id = $1 AND idempotency_key = $2`, [TENANT, fresh]);
    await admin.query(`UPDATE tool_executions SET executed_at = now() - interval '31 days' WHERE tenant_id = $1 AND idempotency_key = $2`, [TENANT, old]);
    const client = await app.connect();
    try {
      await client.query("SELECT * FROM prune_operational_data(30, 30, 30, 30, 30, 5000)");
    } finally {
      client.release();
    }
    expect((await rowOf(fresh))?.status).toBe("succeeded");
    expect(await rowOf(old)).toBeUndefined();
  });

  it("`not_executed` setter også klokken (raden er `failed` og frigitt, men ryddes ikke før 30 dager etter avgjørelsen)", async () => {
    const g = gateway([def({}, new Counter())]);
    const key = newKey();
    await admin.query(`INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status, executed_at, postcondition_reason) VALUES ($1, $2, 'f1r', 'mutate', 'unverified', now() - interval '250 days', 'postcondition_unverified:no_provider_id')`, [TENANT, key]);
    expect(await resolveLedgerEntry(deps(g), stepped, resolution(key, "not_executed"))).toMatchObject({ ok: true, to_status: "failed" });
    await prune();
    const row = await rowOf(key);
    expect(row?.status).toBe("failed");
    expect(row!.executed_at.getTime()).toBe(row!.resolved_at!.getTime());
  });
});
