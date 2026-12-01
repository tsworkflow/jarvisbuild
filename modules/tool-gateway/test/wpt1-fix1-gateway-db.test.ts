import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { requestDigest, type IdentityContext, type JsonValue } from "@jarvis/contracts";
import { createPool, runMigrations } from "@jarvis/core";
import { startLeasedEmbeddedPostgres } from "@jarvis/core/testing";
import { KillSwitch, PolicyGateway } from "@jarvis/policy";
import {
  LEDGER_FINALIZE_LOST, ToolGateway, ledgerReconcileFlagOn, resolveLedgerEntry, shortFingerprint, sweepLedgerTenant,
  type ClassDNotification, type ClassDNotifier, type RequestDigestMode, type ToolDefinition, type ToolTransport
} from "../src/index.ts";

/**
 * WP-T1 fiks-runde 1 (gateway): A-L1 (re-arm binder digesten), A-L2 (mismatch avgjøres FØR godkjenningens nonce brennes), B-F2 (sen suksess: ærlig status + revisjonsspor) og B-F3 (ABA: et gammelt kalls ferdigstilling kan ikke skrive inn i en NY
 * reservasjon) - mot en EKTE `ToolGateway` og embedded Postgres (migrasjon 153/154 med fiks-1-trigger). Rød-først: hver test feilet mot koden før fiks-1 (se leveranserapporten).
 */
let stop: (() => Promise<void>) | undefined;
let admin: pg.Pool;
let app: pg.Pool;
let policy: PolicyGateway;
const TENANT = "tenant-t1f1";
const OWNER = "person-owner-f1";
const identity: IdentityContext = { person_id: OWNER, tenant_id: TENANT, memory_space_id: "personal", session_id: "sess-f1", device_id: "dev-f1", channel: "api", auth_strength: "active" };
const stepped: IdentityContext = { ...identity, channel: "web", auth_strength: "signed" };
const ownerGate = (who: IdentityContext): boolean => who.person_id === OWNER;
const secrets = { name: "t", get: async () => "cred" };
const CFG = { reservedTtlMinutes: 60, unverifiedTtlHours: 24 };

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-pg-t1f1-"));
  const leased = await startLeasedEmbeddedPostgres((port) => new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port, persistent: false }));
  stop = leased.stop;
  await leased.postgres.createDatabase("jarvis_test");
  const base = { host: "127.0.0.1", port: leased.port, database: "jarvis_test" };
  admin = new pg.Pool({ ...base, user: "postgres", password: "pw" });
  admin.on("error", () => undefined);
  await runMigrations(admin);
  await admin.query("CREATE ROLE jarvis_t1f1 LOGIN PASSWORD 'pw2'");
  await admin.query("GRANT jarvis_app TO jarvis_t1f1");
  await admin.query(`
    INSERT INTO tenants (tenant_id, name, kind) VALUES ('${TENANT}','T1F1','person');
    INSERT INTO people (person_id, display_name) VALUES ('${OWNER}','Owner');
    INSERT INTO person_tenants (person_id, tenant_id) VALUES ('${OWNER}','${TENANT}');
  `);
  app = createPool({ ...base, user: "jarvis_t1f1", password: "pw2" });
  policy = new PolicyGateway({ devices: { approverFor: async () => undefined }, nonces: { consume: async () => true }, killSwitch: new KillSwitch(), authority: { owner_person_id: OWNER, owner_tenants: [TENANT] } });
}, 240_000);

afterAll(async () => {
  await app?.end();
  await admin?.end();
  await stop?.();
}, 120_000);

afterEach(() => vi.unstubAllEnvs());

interface Gate { promise: Promise<void>; open: () => void }
const mkGate = (): Gate => {
  let open!: () => void;
  const promise = new Promise<void>((r) => { open = r; });
  return { promise, open };
};
/** Leverandør-etterlikning: hver mutasjon venter på sin egen port, så testen bestemmer når kallet «fullfører» (og kan sveipe/avgjøre/re-armere mens det pågår). Lesing (`preflight`) går rett gjennom. */
class Gated implements ToolTransport {
  calls = 0;
  readonly gates: Gate[] = [mkGate(), mkGate(), mkGate()];
  async invoke(action: string): Promise<{ external_id?: string; data?: JsonValue }> {
    if (action === "preflight") return { data: { ok: true } };
    const n = (this.calls += 1);
    await this.gates[n - 1]!.promise;
    return { external_id: `ext-call-${n}` };
  }
}
class Counter implements ToolTransport {
  mutations = 0;
  failNext = 0;
  preflights = 0;
  /** Kjøres ved hver `preflight` (1 = første lesing før reservasjonen, 2 = lesingen etter et re-arm uten validering). */
  preflightHook: ((n: number) => Promise<void>) | undefined;
  /** Kjøres rett etter at leverandørkallet er gjort (før gatewayen ferdigstiller ledgeren). */
  afterMutation: (() => void) | undefined;
  async invoke(action: string): Promise<{ external_id?: string; data?: JsonValue }> {
    if (action === "preflight") {
      this.preflights += 1;
      await this.preflightHook?.(this.preflights);
      return { data: { ok: true } };
    }
    this.mutations += 1;
    if (this.failNext > 0) { this.failNext -= 1; throw new Error("boom_provider"); }
    this.afterMutation?.();
    return { external_id: `ext-${this.mutations}` };
  }
}
class FakeNotifier implements ClassDNotifier {
  sent: ClassDNotification[] = [];
  ready() { return true; }
  async notify(n: ClassDNotification) { this.sent.push(n); }
}
type Overrides = { [K in keyof ToolDefinition]?: ToolDefinition[K] | undefined };
function def(overrides: Overrides, transport: ToolTransport): ToolDefinition {
  const base: ToolDefinition = {
    tool_id: "f1c", action: "mutate", description: "test", input_schema: { safeParse: (v: unknown) => ({ success: true, data: v as Record<string, JsonValue> }) } as ToolDefinition["input_schema"],
    capability_class: "C", scopes: [], reversible: true, rollback_procedure: "sjekk hos leverandøren", idempotent_external: false, timeout_ms: 120_000, rate_limit_per_minute: 100_000,
    credential_ref: "F1_TOKEN", output_trust: "internal", transport
  };
  const merged: Record<string, unknown> = { ...base, ...overrides };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return merged as unknown as ToolDefinition;
}
interface GwOptions { mode?: RequestDigestMode; binding?: boolean; notifier?: ClassDNotifier; policy?: PolicyGateway; pool?: pg.Pool }
function gateway(defs: ToolDefinition[], o: GwOptions = {}): ToolGateway {
  const g = new ToolGateway(o.pool ?? app, o.policy ?? policy, secrets, undefined, undefined, {
    ...(o.mode !== undefined ? { requestDigestMode: o.mode } : {}),
    ...(o.binding !== undefined ? { ledgerReservationBinding: o.binding } : {}),
    ...(o.notifier ? { classDPipeline: { enforce: true, notifier: o.notifier } } : {})
  });
  for (const d of defs) g.register(d);
  return g;
}
const newKey = (): string => `k-${randomUUID()}`;
const run = (g: ToolGateway, key: string | undefined, parameters: Record<string, JsonValue>, tool = "f1c", who: IdentityContext = identity) =>
  g.execute({ identity: who, tool_id: tool, action: "mutate", parameters, ...(key !== undefined ? { idempotency_key: key } : {}) });
interface Row { status: string; request_digest: string | null; external_id: string | null; postcondition_reason: string | null; executed_at: Date; resolution: string | null }
const rowOf = async (key: string): Promise<Row | undefined> =>
  (await admin.query("SELECT status, request_digest, external_id, postcondition_reason, executed_at, resolution FROM tool_executions WHERE tenant_id = $1 AND idempotency_key = $2", [TENANT, key])).rows[0] as Row | undefined;
const auditOf = async (type: string, key: string) =>
  (await admin.query("SELECT decision, reason, tool_id, capability_class, payload FROM audit_events WHERE tenant_id = $1 AND type = $2 AND payload->>'key_fp' = $3 ORDER BY audit_id", [TENANT, type, shortFingerprint(key)])).rows as
    Array<{ decision: string; reason: string; tool_id: string; capability_class: string; payload: Record<string, unknown> }>;
const digestOf = (parameters: Record<string, JsonValue>, tool = "f1c"): string => requestDigest({ tool_id: tool, action: "mutate", parameters, tenant_id: TENANT, person_id: OWNER });
async function seed(key: string, status: string, digest: string | null, ageMinutes = 0, tool = "f1c"): Promise<void> {
  await admin.query(
    "INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status, request_digest, executed_at, before_state) VALUES ($1, $2, $3, 'mutate', $4, $5, now() - make_interval(mins => $6::int), '{\"seed\":true}'::jsonb)",
    [TENANT, key, tool, status, digest, ageMinutes]
  );
}
async function waitFor(fn: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("waitFor_timeout");
}
/** Simulerer at kallet har pågått lenger enn TTL (prosess-/DB-stall): reservasjonen er gammel nok til at sveipet kan avstemme den. */
const age = (key: string): Promise<unknown> => admin.query("UPDATE tool_executions SET executed_at = now() - interval '2 hours' WHERE tenant_id = $1 AND idempotency_key = $2", [TENANT, key]);
const deps = (g: ToolGateway) => ({ pool: app, gateway: g, ownerGate });
const resolution = (key: string, r: "executed" | "not_executed") => ({ idempotency_key: key, resolution: r, provider_checked: true });

describe("A: bindingen er flaggstyrt (flagg AV = SQL som main), og telleren er alltid på", () => {
  it("`ledgerReconcileFlagOn`: kun eksakt `on` (store/små bokstaver og mellomrom ignoreres); alt annet er av, og feil verdi kaster aldri", () => {
    for (const [raw, on] of [["on", true], [" ON ", true], ["On", true], ["off", false], ["", false], ["true", false], ["1", false], ["onn", false], ["enabled", false]] as const) {
      expect(ledgerReconcileFlagOn({ JARVIS_TOOL_LEDGER_RECONCILE: raw }), raw).toBe(on);
    }
    expect(ledgerReconcileFlagOn({})).toBe(false);
  });

  it("SQL-spion: med bindingen AV (standard) er INSERT og ferdigstilling akkurat main-teksten; med bindingen PÅ gir INSERT tilbake `reserved_at` og ferdigstillingen er låst til `executed_at`; flagget leses fra miljøet når valget ikke er gitt", async () => {
    const texts: string[] = [];
    const spy = {
      connect: async () => {
        const client = await app.connect();
        const original = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
        (client as unknown as { query: unknown }).query = (...a: unknown[]) => { if (typeof a[0] === "string") texts.push(a[0].replace(/\s+/g, " ").trim()); return original(...a); };
        return client;
      }
    } as unknown as pg.Pool;
    const t = new Counter();
    const cases: Array<{ label: string; binding: boolean | undefined; env: string | undefined; bound: boolean }> = [
      { label: "valg av", binding: false, env: "on", bound: false },
      { label: "utelatt og flagget usatt", binding: undefined, env: undefined, bound: false },
      { label: "valg på", binding: true, env: undefined, bound: true },
      { label: "utelatt og flagget on", binding: undefined, env: "on", bound: true }
    ];
    for (const c of cases) {
      texts.length = 0;
      if (c.env !== undefined) vi.stubEnv("JARVIS_TOOL_LEDGER_RECONCILE", c.env);
      const g = gateway([def({}, t)], { pool: spy, mode: "off", ...(c.binding !== undefined ? { binding: c.binding } : {}) });
      await run(g, newKey(), { a: 1 });
      vi.unstubAllEnvs();
      const insert = texts.find((x) => x.startsWith("INSERT INTO tool_executions"))!;
      const finalize = texts.find((x) => x.startsWith("UPDATE tool_executions SET status = $2, external_id = $3"))!;
      expect(insert, c.label).toBe(c.bound
        ? "INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status, before_state) VALUES ($1, $2, $3, $4, 'reserved', $5) ON CONFLICT DO NOTHING RETURNING executed_at::text AS reserved_at"
        : "INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status, before_state) VALUES ($1, $2, $3, $4, 'reserved', $5) ON CONFLICT DO NOTHING");
      expect(finalize, c.label).toBe(c.bound
        ? "UPDATE tool_executions SET status = $2, external_id = $3, after_state = $4, postcondition_reason = $5, executed_at = now() WHERE idempotency_key = $1 AND status = 'reserved' AND executed_at = $6::timestamptz"
        : "UPDATE tool_executions SET status = $2, external_id = $3, after_state = $4, postcondition_reason = $5, executed_at = now() WHERE idempotency_key = $1 AND status = 'reserved'");
    }
  });

  it("re-arm-SQL: med modus `off` er den akkurat main-teksten (ingen digest, ingen RETURNING); med digest-modus settes digesten, og med bindingen på gis tidsstempelet tilbake", async () => {
    const texts: string[] = [];
    const spy = {
      connect: async () => {
        const client = await app.connect();
        const original = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
        (client as unknown as { query: unknown }).query = (...a: unknown[]) => { if (typeof a[0] === "string") texts.push(a[0].replace(/\s+/g, " ").trim()); return original(...a); };
        return client;
      }
    } as unknown as pg.Pool;
    const t = new Counter();
    const rearm = async (mode: RequestDigestMode, binding: boolean): Promise<string> => {
      const key = newKey();
      await seed(key, "failed", null, 5);
      texts.length = 0;
      await run(gateway([def({}, t)], { pool: spy, mode, binding }), key, { a: 1 });
      return texts.find((x) => x.startsWith("UPDATE tool_executions SET status = 'reserved'"))!;
    };
    expect(await rearm("off", false)).toBe("UPDATE tool_executions SET status = 'reserved', executed_at = now(), before_state = $2, postcondition_reason = NULL WHERE idempotency_key = $1 AND status = 'failed'");
    expect(await rearm("observe", false)).toBe("UPDATE tool_executions SET status = 'reserved', executed_at = now(), before_state = $2, postcondition_reason = NULL, request_digest = $3 WHERE idempotency_key = $1 AND status = 'failed'");
    expect(await rearm("enforce", true)).toBe("UPDATE tool_executions SET status = 'reserved', executed_at = now(), before_state = $2, postcondition_reason = NULL, request_digest = $3 WHERE idempotency_key = $1 AND status = 'failed' RETURNING executed_at::text AS reserved_at");
    expect(await rearm("off", true)).toBe("UPDATE tool_executions SET status = 'reserved', executed_at = now(), before_state = $2, postcondition_reason = NULL WHERE idempotency_key = $1 AND status = 'failed' RETURNING executed_at::text AS reserved_at");
  });
});

describe("B: A-L1 - et re-arm binder digesten (legacy-rad uten digest, og digest satt i observe)", () => {
  it("P4: failed + NULL-digest (legacy) re-armes og utføres; raden får den NYE forespørselens digest, og en HELT annen nyttelast under samme nøkkel gir deretter `idempotency_key_reuse_mismatch` (før: `deduplicated: true`) - samme nyttelast gir fortsatt det lagrede resultatet", async () => {
    const t = new Counter();
    const g = gateway([def({}, t)], { mode: "enforce" });
    const key = newKey();
    await seed(key, "failed", null, 5);
    const first = await run(g, key, { v: "R2" });
    expect(first).toMatchObject({ ok: true, deduplicated: false });
    expect((await rowOf(key))?.request_digest).toBe(digestOf({ v: "R2" }));
    expect(await run(g, key, { v: "R3-helt-annen-nyttelast" })).toEqual({ ok: false, reason: "idempotency_key_reuse_mismatch" });
    expect(await run(g, key, { v: "R2" })).toMatchObject({ ok: true, deduplicated: true });
    expect(t.mutations).toBe(1);
    // Den lagrede observasjonen: legacy-raden ble loggført før den ble bundet.
    expect((await auditOf("tool.idempotency_legacy_row", key)).length).toBe(1);
  });

  it("P12: failed-rad med digest A re-armet i observe med nyttelast B: raden får B sin digest (den som faktisk utføres), så en senere `enforce` avviser A (aldri utført) og godtar B", async () => {
    const t = new Counter();
    const key = newKey();
    await seed(key, "failed", digestOf({ v: "A" }), 5);
    expect(await run(gateway([def({}, t)], { mode: "observe" }), key, { v: "B" })).toMatchObject({ ok: true, deduplicated: false });
    expect((await rowOf(key))?.request_digest).toBe(digestOf({ v: "B" }));
    const enforce = gateway([def({}, t)], { mode: "enforce" });
    expect(await run(enforce, key, { v: "A" })).toEqual({ ok: false, reason: "idempotency_key_reuse_mismatch" });
    expect(await run(enforce, key, { v: "B" })).toMatchObject({ ok: true, deduplicated: true });
    expect(t.mutations).toBe(1);
  });

  it("modus `off` rører ikke digesten ved et re-arm (SQL som main): en legacy-rad forblir NULL og en eksisterende digest uendret", async () => {
    const t = new Counter();
    const g = gateway([def({}, t)], { mode: "off" });
    const legacy = newKey(); const stamped = newKey();
    await seed(legacy, "failed", null, 5);
    await seed(stamped, "failed", digestOf({ v: "A" }), 5);
    await run(g, legacy, { v: "x" });
    await run(g, stamped, { v: "y" });
    expect((await rowOf(legacy))?.request_digest).toBeNull();
    expect((await rowOf(stamped))?.request_digest).toBe(digestOf({ v: "A" }));
  });

  it("re-arm etter at leverandøren avviste (tool_failed): neste forsøk med samme nyttelast binder digesten på nytt uten feil (digesten er uendret)", async () => {
    const t = new Counter();
    t.failNext = 1;
    const g = gateway([def({}, t)], { mode: "enforce" });
    const key = newKey();
    expect(await run(g, key, { v: 1 })).toMatchObject({ ok: false });
    expect((await rowOf(key))?.status).toBe("failed");
    expect(await run(g, key, { v: 1 })).toMatchObject({ ok: true, deduplicated: false });
    expect(await rowOf(key)).toMatchObject({ status: "succeeded", request_digest: digestOf({ v: 1 }) });
  });

  it("W04: et re-arm gir en FERSK `executed_at` (en gammel failed-rad flagges ikke umiddelbart av sveipet)", async () => {
    const t = new Counter();
    const g = gateway([def({}, t)], { mode: "off", binding: false });
    const key = newKey();
    await seed(key, "failed", null, 5000);
    const gate = new Gated();
    const slow = gateway([def({}, gate)], { mode: "off", binding: false });
    const pending = run(slow, key, { v: 1 });
    await waitFor(async () => gate.calls === 1);
    const row = await rowOf(key);
    expect(row?.status).toBe("reserved");
    expect(Date.now() - row!.executed_at.getTime()).toBeLessThan(60_000);
    const swept = await sweepLedgerTenant(app, TENANT, CFG);
    expect(swept.reserved_to_unknown).toBe(0);
    expect((await rowOf(key))?.status).toBe("reserved");
    gate.gates[0]!.open();
    await pending;
    expect(g).toBeDefined();
  });
});

describe("C: A-L2 - mismatch avgjøres FØR godkjenningens engangsnonce brennes", () => {
  const countingPolicy = (): { stub: PolicyGateway; commits: () => number } => {
    let commits = 0;
    const stub = { authorize: async () => ({ decision: "ALLOW", decision_id: `dec-${randomUUID()}`, reason: "ok", commit: async () => { commits += 1; return { ok: true as const }; } }) } as unknown as PolicyGateway;
    return { stub, commits: () => commits };
  };

  it("P5: en avvist `idempotency_key_reuse_mismatch` brenner IKKE noncen (commit teller uendret); et vellykket kall, og et kall som slipper gjennom, brenner den som før", async () => {
    const { stub, commits } = countingPolicy();
    const t = new Counter();
    const g = gateway([def({}, t), def({ tool_id: "f1req", idempotency: "required" } as Overrides, t)], { mode: "enforce", policy: stub });
    const key = newKey();
    expect(await run(g, key, { v: "A" })).toMatchObject({ ok: true });
    const afterFirst = commits();
    expect(afterFirst).toBe(1);
    expect(await run(g, key, { v: "B" })).toEqual({ ok: false, reason: "idempotency_key_reuse_mismatch" });
    expect(commits(), "en avvist mismatch brenner ikke noncen").toBe(afterFirst);
    // key_required og request_digest_invalid brenner heller ikke (uendret).
    expect(await run(g, undefined, { v: "A" }, "f1req")).toEqual({ ok: false, reason: "idempotency_key_required" });
    expect(await run(g, newKey(), { v: Number.POSITIVE_INFINITY as unknown as JsonValue })).toEqual({ ok: false, reason: "request_digest_invalid:non_finite_number" });
    expect(commits()).toBe(afterFirst);
    // Samme nyttelast (dedupe) går som før videre til commit; en ny nøkkel likeså.
    expect(await run(g, key, { v: "A" })).toMatchObject({ ok: true, deduplicated: true });
    expect(commits()).toBe(afterFirst + 1);
    expect(t.mutations).toBe(1);
  });

  it("mismatch mot ALLE statuser (inkl. unknown_outcome/needs_resolution) avvises uten å brenne noncen og uten å røre raden; revisjonsraden er den samme som fra den atomiske avgjørelsen (ett avtrykk, ingen nøkkel i klartekst)", async () => {
    const { stub, commits } = countingPolicy();
    const t = new Counter();
    const g = gateway([def({}, t)], { mode: "enforce", policy: stub });
    for (const status of ["reserved", "succeeded", "failed", "unverified"] as const) {
      const key = newKey();
      await seed(key, status, digestOf({ v: "A" }), 5);
      const before = await rowOf(key);
      const n = commits();
      expect(await run(g, key, { v: "B" }), status).toEqual({ ok: false, reason: "idempotency_key_reuse_mismatch" });
      expect(commits(), status).toBe(n);
      expect(await rowOf(key), status).toEqual(before);
      const rows = await auditOf("tool.idempotency_key_reuse_mismatch", key);
      expect(rows, status).toHaveLength(1);
      expect(rows[0]).toMatchObject({ decision: "DENY", reason: "idempotency_key_reuse_mismatch", payload: { mode: "enforce", stored_status: status, key_fp: shortFingerprint(key), request_digest_fp: shortFingerprint(digestOf({ v: "B" })) } });
      expect(JSON.stringify(rows[0])).not.toContain(key);
    }
    expect(t.mutations).toBe(0);
  });

  it("den atomiske avgjørelsen står: to samtidige kall med ULIK nyttelast under samme nøkkel gir nøyaktig én mutasjon og ett avvik (peeken ser ingen rad hos begge, så avvisningen skjer i reserve-transaksjonen)", async () => {
    const t = new Gated();
    const g = gateway([def({}, t)], { mode: "enforce" });
    const key = newKey();
    const a = run(g, key, { v: "A" });
    const b = run(g, key, { v: "B" });
    await waitFor(async () => t.calls >= 1);
    await new Promise((r) => setTimeout(r, 150));
    t.gates[0]!.open();
    const results = await Promise.all([a, b]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => (r as { reason: string }).reason)).toEqual(["idempotency_key_reuse_mismatch"]);
    expect(t.calls).toBe(1);
  });

  it("observe: en mismatch avvises ikke og brenner noncen som før (kun `enforce` avviser tidlig)", async () => {
    const { stub, commits } = countingPolicy();
    const t = new Counter();
    const g = gateway([def({}, t)], { mode: "observe", policy: stub });
    const key = newKey();
    await run(g, key, { v: "A" });
    const n = commits();
    expect(await run(g, key, { v: "B" })).toMatchObject({ ok: true, deduplicated: true });
    expect(commits()).toBe(n + 1);
    expect((await auditOf("tool.idempotency_key_reuse_observed", key))).toHaveLength(1);
  });
});

describe("D: B-F2 - sen suksess: ærlig status og revisjonsspor (UPDATE traff 0 rader)", () => {
  for (const binding of [false, true]) {
    it(`PROBE-LATE (binding ${binding ? "på" : "av"}): sveipet flytter raden mens kallet pågår; ved fullføring får kalleren IKKE ok:true, ledger-raden blir stående ukjent, og revisjonen bærer leverandørens referanse (tool.ledger_finalize_lost) - ikke tool.executed`, async () => {
      const t = new Gated();
      const g = gateway([def({}, t)], { binding });
      const key = newKey();
      const task = `task-${randomUUID()}`;
      const pending = g.execute({ identity, tool_id: "f1c", action: "mutate", parameters: { a: 1 }, idempotency_key: key, task_id: task });
      await waitFor(async () => (await rowOf(key))?.status === "reserved" && t.calls === 1);
      await age(key);
      expect((await sweepLedgerTenant(app, TENANT, CFG)).reserved_to_unknown).toBeGreaterThanOrEqual(1);
      expect((await rowOf(key))?.status).toBe("unknown_outcome");
      t.gates[0]!.open();
      const result = await pending;
      expect(result).toEqual({ ok: false, reason: "postcondition_unverified:ledger_finalize_failed" });
      expect(await rowOf(key)).toMatchObject({ status: "unknown_outcome", external_id: null });
      const lost = await auditOf("tool.ledger_finalize_lost", key);
      expect(lost).toHaveLength(1);
      expect(lost[0]).toMatchObject({ decision: "ALLOW", reason: LEDGER_FINALIZE_LOST, tool_id: "f1c", capability_class: "C", payload: { external_id: "ext-call-1", final_status: "succeeded", stored_status: "unknown_outcome", outcome_unknown: false, reservation_bound: binding } });
      expect(JSON.stringify(lost[0])).not.toContain(key);
      // Aldri «tool.executed» for et utfall ledgeren ikke kunne bokføre: den ubekreftede typen bærer referansen.
      const types = ((await admin.query("SELECT type FROM audit_events WHERE tenant_id = $1 AND task_id = $2 ORDER BY audit_id", [TENANT, task])).rows as Array<{ type: string }>).map((r) => r.type);
      expect(types).toContain("tool.postcondition_unverified");
      expect(types).toContain("tool.ledger_finalize_lost");
      expect(types).not.toContain("tool.executed");
    });
  }

  it("PROBE-LATE-2: eieren avgjør `executed` for den ukjente raden etterpå, og en retry gir det lagrede resultatet (deduplicated) uten ny mutasjon - referansen finnes i revisjonen", async () => {
    const t = new Gated();
    const g = gateway([def({}, t)], { binding: false });
    const key = newKey();
    const pending = run(g, key, { a: 2 });
    await waitFor(async () => (await rowOf(key))?.status === "reserved" && t.calls === 1);
    await age(key);
    await sweepLedgerTenant(app, TENANT, CFG);
    t.gates[0]!.open();
    expect(await pending).toMatchObject({ ok: false });
    expect(await resolveLedgerEntry(deps(g), stepped, resolution(key, "executed"))).toMatchObject({ ok: true, to_status: "succeeded" });
    expect(await run(g, key, { a: 2 })).toMatchObject({ ok: true, deduplicated: true });
    expect(t.calls).toBe(1);
    expect((await auditOf("tool.ledger_finalize_lost", key))[0]?.payload["external_id"]).toBe("ext-call-1");
  });

  it("sen FEIL (leverandøren avviser etter at raden er flyttet): kalleren får tool_failed, raden røres ikke, og revisjonen har både tool.failed og tool.ledger_finalize_lost", async () => {
    class FailsLate implements ToolTransport {
      gate = mkGate();
      async invoke(): Promise<{ external_id?: string }> { await this.gate.promise; throw new Error("boom_late"); }
    }
    const t = new FailsLate();
    const g = gateway([def({}, t)], { binding: false });
    const key = newKey();
    const pending = run(g, key, { a: 3 });
    await waitFor(async () => (await rowOf(key))?.status === "reserved");
    await age(key);
    await sweepLedgerTenant(app, TENANT, CFG);
    t.gate.open();
    expect(await pending).toEqual({ ok: false, reason: "tool_failed:boom_late" });
    expect((await rowOf(key))?.status).toBe("unknown_outcome");
    expect((await auditOf("tool.ledger_finalize_lost", key))[0]?.payload).toMatchObject({ final_status: "failed", external_id: null, stored_status: "unknown_outcome" });
    expect(((await admin.query("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND type = 'tool.failed' AND tool_id = 'f1c' AND reason = 'boom_late'", [TENANT])).rows[0] as { n: number }).n).toBe(1);
  });

  it("KLASSE D: eieren varsles `unverified` med leverandørens referanse (ikke `executed`) når ferdigstillingen er tapt", async () => {
    const t = new Gated();
    const notifier = new FakeNotifier();
    const dDef = def({ tool_id: "f1d", capability_class: "D", idempotency: "required", preflight_action: "preflight", preflight_requires_target: true, postcondition_predicate: (after) => (after as { ok?: boolean }).ok === true }, t);
    const g = gateway([dDef], { notifier, binding: false });
    const key = newKey();
    const pending = run(g, key, { a: 4 }, "f1d");
    await waitFor(async () => (await rowOf(key))?.status === "reserved" && t.calls === 1);
    await age(key);
    await sweepLedgerTenant(app, TENANT, CFG);
    t.gates[0]!.open();
    expect(await pending).toEqual({ ok: false, reason: "postcondition_unverified:ledger_finalize_failed" });
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]).toMatchObject({ tool_id: "f1d", outcome: "unverified", external_id: "ext-call-1" });
  });

  it("W01: ferdigstillingen overskriver ALDRI en rad som ikke lenger er `reserved` (statusvakten): en avgjort rad forblir som eieren avgjorde den", async () => {
    const t = new Gated();
    const g = gateway([def({}, t)], { binding: false });
    const key = newKey();
    const pending = run(g, key, { a: 5 });
    await waitFor(async () => (await rowOf(key))?.status === "reserved" && t.calls === 1);
    await age(key);
    await sweepLedgerTenant(app, TENANT, CFG);
    expect(await resolveLedgerEntry(deps(g), stepped, resolution(key, "not_executed"))).toMatchObject({ ok: true, to_status: "failed" });
    t.gates[0]!.open();
    expect(await pending).toMatchObject({ ok: false });
    expect(await rowOf(key)).toMatchObject({ status: "failed", resolution: "not_executed", external_id: null });
  });

  for (const binding of [false, true]) {
    it(`TVETYDIG COMMIT (binding ${binding ? "på" : "av"}): første ferdigstilling forpliktes men svaret går tapt; ${binding ? "med bindingen er andre forsøk STRENGT (en identisk rad kan også være en annen reservasjons utfall): ærlig status og tool.ledger_finalize_lost" : "andre forsøk finner raden ferdigstilt med kallets EGET utfall: ikke et tap, akkurat som main (ok:true, ingen tool.ledger_finalize_lost)"}`, async () => {
      const t = new Counter();
      let armed = false;
      t.afterMutation = () => { armed = true; };
      // Det første COMMIT etter leverandørkallet (ferdigstillingen) forpliktes i databasen, men kalleren får en feil i stedet for svaret.
      const ambiguous = {
        connect: async () => {
          const client = await app.connect();
          const original = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
          (client as unknown as { query: unknown }).query = async (...a: unknown[]) => {
            if (armed && a[0] === "COMMIT") { armed = false; await original("COMMIT"); throw new Error("commit_response_lost"); }
            return original(...a);
          };
          return client;
        }
      } as unknown as pg.Pool;
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const g = gateway([def({}, t)], { binding, pool: ambiguous });
      const key = newKey();
      const result = await run(g, key, { a: 7 });
      errors.mockRestore();
      expect(t.mutations).toBe(1);
      expect(await rowOf(key)).toMatchObject({ status: "succeeded", external_id: "ext-1" });
      const lost = await auditOf("tool.ledger_finalize_lost", key);
      if (binding) {
        expect(result).toEqual({ ok: false, reason: "postcondition_unverified:ledger_finalize_failed" });
        expect(lost).toHaveLength(1);
        expect(lost[0]?.payload).toMatchObject({ final_status: "succeeded", stored_status: "succeeded", external_id: "ext-1", reservation_bound: true });
      } else {
        expect(result).toMatchObject({ ok: true, deduplicated: false, external_id: "ext-1" });
        expect(lost).toEqual([]);
      }
    });
  }

  it("eierens `executed` mens kallet pågår (binding av): raden har samme status men IKKE kallets ekstern id, så en identisk status alene er ikke «eget utfall»: tapet flagges og referansen havner i revisjonen", async () => {
    const t = new Gated();
    const g = gateway([def({}, t)], { binding: false });
    const key = newKey();
    const pending = run(g, key, { a: 8 });
    await waitFor(async () => (await rowOf(key))?.status === "reserved" && t.calls === 1);
    await age(key);
    await sweepLedgerTenant(app, TENANT, CFG);
    expect(await resolveLedgerEntry(deps(g), stepped, resolution(key, "executed"))).toMatchObject({ ok: true, to_status: "succeeded" });
    t.gates[0]!.open();
    expect(await pending).toEqual({ ok: false, reason: "postcondition_unverified:ledger_finalize_failed" });
    expect(await rowOf(key)).toMatchObject({ status: "succeeded", external_id: null });
    expect((await auditOf("tool.ledger_finalize_lost", key))[0]?.payload).toMatchObject({ external_id: "ext-call-1", final_status: "succeeded", stored_status: "succeeded" });
  });
});

describe("E: B-F3 - ABA: et gammelt kalls ferdigstilling kan ikke skrive inn i en NY reservasjon", () => {
  /** sveip -> eierens `not_executed` -> retry re-armerer, mens det GAMLE kallet fortsatt pågår. */
  async function abaSetup(binding: boolean): Promise<{ t: Gated; g: ToolGateway; key: string; first: ReturnType<typeof run>; second: ReturnType<typeof run> }> {
    const t = new Gated();
    const g = gateway([def({}, t)], { binding });
    const key = newKey();
    const first = run(g, key, { a: 6 });
    await waitFor(async () => (await rowOf(key))?.status === "reserved" && t.calls === 1);
    await age(key);
    await sweepLedgerTenant(app, TENANT, CFG);
    expect(await resolveLedgerEntry(deps(g), stepped, resolution(key, "not_executed"))).toMatchObject({ ok: true, to_status: "failed" });
    const second = run(g, key, { a: 6 });
    await waitFor(async () => t.calls === 2);
    expect((await rowOf(key))?.status).toBe("reserved");
    return { t, g, key, first, second };
  }

  it("MED binding: det gamle kallet fullfører mens det nye pågår - raden forblir `reserved` (det nye kallets), det gamle får en ærlig status og et revisjonsspor, og det nye kallet ferdigstiller raden med SITT resultat", async () => {
    const { t, key, first, second } = await abaSetup(true);
    t.gates[0]!.open();
    expect(await first).toEqual({ ok: false, reason: "postcondition_unverified:ledger_finalize_failed" });
    expect(await rowOf(key)).toMatchObject({ status: "reserved", external_id: null });
    const lost = await auditOf("tool.ledger_finalize_lost", key);
    expect(lost).toHaveLength(1);
    expect(lost[0]?.payload).toMatchObject({ external_id: "ext-call-1", stored_status: "reserved", reservation_bound: true });
    t.gates[1]!.open();
    expect(await second).toMatchObject({ ok: true, external_id: "ext-call-2", deduplicated: false });
    expect(await rowOf(key)).toMatchObject({ status: "succeeded", external_id: "ext-call-2" });
    expect(t.calls).toBe(2);
  });

  it("KONTROLL (binding AV, kun mulig fordi testen selv kjører sveip og avgjørelse): uten bindingen skriver det gamle kallet inn i den nye reservasjonen - dette er feilen bindingen lukker", async () => {
    const { t, key, first, second } = await abaSetup(false);
    t.gates[0]!.open();
    await first;
    expect(await rowOf(key)).toMatchObject({ status: "succeeded", external_id: "ext-call-1" }); // det gamle kallets resultat i det nye kallets rad
    t.gates[1]!.open();
    await second;
    expect(t.calls).toBe(2);
  });

  it("binding PÅ via miljøflagget (ingen eksplisitt valg): samme vern, og et vanlig kall uten sveip/avgjørelse er upåvirket (rad `succeeded` med egen ekstern id)", async () => {
    vi.stubEnv("JARVIS_TOOL_LEDGER_RECONCILE", "on");
    const t = new Counter();
    const g = gateway([def({}, t)]);
    const key = newKey();
    expect(await run(g, key, { a: 7 })).toMatchObject({ ok: true, deduplicated: false });
    expect(await rowOf(key)).toMatchObject({ status: "succeeded", external_id: "ext-1" });
    expect((await auditOf("tool.ledger_finalize_lost", key))).toEqual([]);
    expect(await run(g, key, { a: 7 })).toMatchObject({ ok: true, deduplicated: true });
  });

  /** Klasse D-gateway der kill switch slår inn ETTER at reservasjonen er tatt (live-kontrollen rett før leverandørkallet); `onAfterReserve` kjøres akkurat da. */
  function releaseGateway(t: ToolTransport, onAfterReserve: () => Promise<void>): ToolGateway {
    const controls = { isFrozenDurable: async () => false, isRevokedDurable: async () => false, killSwitch: { isActiveDurable: async () => { await onAfterReserve(); return true; } } } as never;
    const g = new ToolGateway(app, policy, secrets, controls, undefined, { requestDigestMode: "off", ledgerReservationBinding: true, classDPipeline: { enforce: true, notifier: new FakeNotifier() } });
    g.register(def({ tool_id: "f1dr", capability_class: "D", idempotency: "required", preflight_action: "preflight", preflight_requires_target: true, postcondition_predicate: (after) => (after as { ok?: boolean }).ok === true }, t));
    return g;
  }

  it("bundet frigivelse: slår kill switch inn etter reservasjonen, frigis KALLETS EGEN reservasjon (`failed`, `recheck_kill_switch_active`); er reservasjonen blitt en annens i mellomtiden (release + nytt re-arm), røres den ikke", async () => {
    const t = new Counter();
    const own = newKey();
    const denied = await run(releaseGateway(t, async () => undefined), own, { a: 8 }, "f1dr");
    expect(denied).toEqual({ ok: false, reason: "kill_switch_active" });
    expect(await rowOf(own)).toMatchObject({ status: "failed", postcondition_reason: "recheck_kill_switch_active" });

    const replaced = newKey();
    const replaceReservation = async (): Promise<void> => {
      // Et annet kall fikk raden frigitt og re-armet den (en NY reservasjon med nytt tidsstempel) mens det første kallet fortsatt var på vei mot frigivelsen.
      await admin.query("UPDATE tool_executions SET status = 'failed' WHERE tenant_id = $1 AND idempotency_key = $2", [TENANT, replaced]);
      await admin.query("UPDATE tool_executions SET status = 'reserved', executed_at = now() + interval '1 second', before_state = '{\"other\":true}'::jsonb WHERE tenant_id = $1 AND idempotency_key = $2", [TENANT, replaced]);
    };
    expect(await run(releaseGateway(t, replaceReservation), replaced, { a: 9 }, "f1dr")).toEqual({ ok: false, reason: "kill_switch_active" });
    expect(await rowOf(replaced), "den nye reservasjonen er urørt").toMatchObject({ status: "reserved", postcondition_reason: null });
    expect(t.mutations).toBe(0);
  });

  it("bundet før-tilstand: et re-arm uten validering (rad `reserved` ved replay-peeken, `failed` ved reserve-transaksjonen) oppdaterer før-tilstanden på SIN reservasjon med den ferske lesingen", async () => {
    const t = new Counter();
    const key = newKey();
    await seed(key, "reserved", null, 0, "f1db");
    // Policy-stubben flipper raden til `failed` mellom replay-peeken og reserve-transaksjonen (i `commit`), slik at re-armet skjer uten at validatoren har kjørt.
    const flipping = { authorize: async () => ({ decision: "ALLOW", decision_id: `dec-${randomUUID()}`, reason: "ok", commit: async () => { await admin.query("UPDATE tool_executions SET status = 'failed' WHERE tenant_id = $1 AND idempotency_key = $2", [TENANT, key]); return { ok: true as const }; } }) } as unknown as PolicyGateway;
    const g = gateway([def({ tool_id: "f1db", capability_class: "D", idempotency: "required", preflight_action: "preflight", preflight_requires_target: true, preflight_validator: () => null, postcondition_predicate: (after) => (after as { ok?: boolean }).ok === true }, t)], { policy: flipping, notifier: new FakeNotifier(), binding: true, mode: "off" });
    expect(await run(g, key, { a: 10 }, "f1db")).toMatchObject({ ok: true, deduplicated: false });
    const before = (await admin.query("SELECT before_state FROM tool_executions WHERE tenant_id = $1 AND idempotency_key = $2", [TENANT, key])).rows[0] as { before_state: unknown };
    expect(before.before_state).toEqual({ ok: true });
    expect(await rowOf(key)).toMatchObject({ status: "succeeded" });
  });

  it("bundet før-tilstand (negativ): er reservasjonen blitt en annens mellom re-armet og før-tilstand-oppdateringen, skriver det gamle kallet IKKE sin lesing inn i den nye reservasjonen (og ferdigstillingen er tapt)", async () => {
    const t = new Counter();
    const key = newKey();
    await seed(key, "reserved", null, 0, "f1db2");
    const flipping = { authorize: async () => ({ decision: "ALLOW", decision_id: `dec-${randomUUID()}`, reason: "ok", commit: async () => { await admin.query("UPDATE tool_executions SET status = 'failed' WHERE tenant_id = $1 AND idempotency_key = $2", [TENANT, key]); return { ok: true as const }; } }) } as unknown as PolicyGateway;
    // Lesing nr. 2 (etter re-armet, FØR før-tilstanden skrives): et annet kall frigir og re-armerer raden (ny reservasjon med eget tidsstempel og egen før-tilstand).
    t.preflightHook = async (n) => {
      if (n !== 2) return;
      await admin.query("UPDATE tool_executions SET status = 'failed' WHERE tenant_id = $1 AND idempotency_key = $2", [TENANT, key]);
      await admin.query("UPDATE tool_executions SET status = 'reserved', executed_at = now() + interval '1 second', before_state = '{\"other\":true}'::jsonb WHERE tenant_id = $1 AND idempotency_key = $2", [TENANT, key]);
    };
    const notifier = new FakeNotifier();
    const g = gateway([def({ tool_id: "f1db2", capability_class: "D", idempotency: "required", preflight_action: "preflight", preflight_requires_target: true, preflight_validator: () => null, postcondition_predicate: (after) => (after as { ok?: boolean }).ok === true }, t)], { policy: flipping, notifier, binding: true, mode: "off" });
    const result = await run(g, key, { a: 11 }, "f1db2");
    expect(result).toEqual({ ok: false, reason: "postcondition_unverified:ledger_finalize_failed" });
    const row = (await admin.query("SELECT status, before_state FROM tool_executions WHERE tenant_id = $1 AND idempotency_key = $2", [TENANT, key])).rows[0] as { status: string; before_state: unknown };
    expect(row.status).toBe("reserved"); // den NYE reservasjonen er urørt
    expect(row.before_state).toEqual({ other: true });
    expect(notifier.sent[0]).toMatchObject({ outcome: "unverified" });
  });
});
