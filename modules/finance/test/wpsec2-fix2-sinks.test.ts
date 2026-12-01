import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { FinanceService } from "../src/service.ts";
import { runStripePaymentSyncForAllTenants } from "../src/stripe-sweep.ts";
import { runVippsPaymentSyncForAllTenants } from "../src/vipps-sweep.ts";
import { runFinanceSpendIntegritySweepForAllTenants } from "../src/spend-sweep.ts";

/**
 * WP-SEC2 fiks-runde 2 (delta-review N7, sink-siden): ATFERDSTESTER for de finans-stedene fiks-runde 1 konverterte til skann-først, men der bare den STATISKE K7f-vakten (og for F16 ikke engang den) falt ved en mutant:
 *  F16 `releaseChildReservation(unknown)` -> `failure_reason` (`outcome_unknown:<tekst>` kuttes til 200 tegn), F11-F13 stripe-/vipps-/spend-sveipenes logg, F18 `stripe_webhook_events.error_message` (kuttes til 500 tegn).
 * (F17, kortets `limits_rejected`, står i `wallester-service.test.ts` fordi den trenger den ekte embedded-databasen.) Feilteksten bærer et SYNTETISK token (bygget sammensatt ved kjøring), både innenfor og over kuttgrensen
 * (en mutant uten skanning lekker i det første tilfellet, kutt-før-skann i det andre). Ingen DB: fakes ved pool-/klientgrensen.
 */
const TOKEN = ["gh", "p_"].join("") + "Zx3Qk9Lm2Vb7Nc4Rt8Wy1Hd5Fs6Jg0Pa8TnX";
const LEAK_PARTS = [TOKEN, TOKEN.slice(0, 12), "Zx3Qk9Lm2Vb7"];
const MARK = "[REDACTED:github_token]";
const clean = (value: unknown, label: string): void => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const part of LEAK_PARTS) expect(text, `${label} lekker «${part}»`).not.toContain(part);
};
const inside = (): string => `provider said ${TOKEN} please retry`;
/** Token som begynner på tegn `start` i den ENDELIGE teksten (`prefix` = tegn som legges foran av koden under test): kuttet ved `cut` ville latt `cut - start` tokentegn stå. */
const straddle = (prefix: number, cut: number): string => `${"x".repeat(cut - 14 - prefix - 1)} ${TOKEN} slutt`;

afterEach(() => vi.restoreAllMocks());

describe("F16: releaseChildReservation(unknown) skriver `clipRedacted(outcome_unknown:<tekst>, 200)` - aldri en rå eller kuttet-før-skann tekst", () => {
  const release = async (table: string, reason: string): Promise<{ queries: Array<{ sql: string; params: unknown[] }> }> => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const client = { query: async (sql: string, params?: unknown[]) => { queries.push({ sql, params: params ?? [] }); return { rows: [], rowCount: 1 }; } } as unknown as pg.PoolClient;
    const service = new FinanceService({} as pg.Pool);
    await (service as unknown as { releaseChildReservation: (c: pg.PoolClient, t: string, tenant: string, id: string, cls: string, reason: string) => Promise<void> })
      .releaseChildReservation(client, table, "tenant-x", "id-1", "unknown", reason);
    return { queries };
  };
  for (const table of ["stripe_refunds", "vipps_captures", "vipps_refunds"]) {
    it(`${table}: token innenfor 200 tegn og et token som krysser kuttgrensen er redigert (og flagget SUBMIT_OUTCOME_UNKNOWN settes)`, async () => {
      const a = await release(table, inside());
      clean(a.queries[0]?.params, `${table} inne`);
      expect(a.queries[0]?.params[2]).toBe(`outcome_unknown:provider said ${MARK} please retry`);
      const b = await release(table, straddle("outcome_unknown:".length, 200));
      clean(b.queries[0]?.params, `${table} kryss`);
      expect(String(b.queries[0]?.params[2]).length).toBeLessThanOrEqual(200);
      expect(String(b.queries[0]?.params[2]).startsWith("outcome_unknown:")).toBe(true);
      // flagget skrives bare når raden faktisk var uferdig (rowCount 1): da kommer en andre spørring
      expect(a.queries).toHaveLength(2);
      expect(a.queries[1]?.params[1]).toBe(JSON.stringify(["SUBMIT_OUTCOME_UNKNOWN"]));
    });
  }
});

describe("F11-F13: sveipenes per-tenant-feillogg er redigert (redactForLog) - stripe, vipps og spend", () => {
  const pool = { query: async () => ({ rows: [{ tenant_id: "tenant-sweep" }] }) } as unknown as pg.Pool;
  const run = async (runner: () => Promise<unknown>, msg: string): Promise<string> => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await runner();
    const line = errorSpy.mock.calls.map((c) => String(c[0])).find((l) => l.includes(msg));
    errorSpy.mockRestore();
    return line ?? "";
  };
  const cases: Array<[string, string, (message: string) => Promise<unknown>]> = [
    ["F11 stripe", "stripe_sweep_tenant_failed", (message) => runStripePaymentSyncForAllTenants(pool, { syncPendingStripePayments: async () => { throw new Error(message); } } as unknown as FinanceService)],
    ["F12 vipps", "vipps_sweep_tenant_failed", (message) => runVippsPaymentSyncForAllTenants(pool, { syncPendingVippsPayments: async () => { throw new Error(message); } } as unknown as FinanceService)],
    ["F13 spend", "spend_sweep_tenant_failed", (message) => runFinanceSpendIntegritySweepForAllTenants(pool, { runFullSweep: async () => { throw new Error(message); } } as never)]
  ];
  for (const [label, msg, call] of cases) {
    it(`${label}: en kastet leverandørfeil med token (innenfor og over 300 tegn) havner redigert i loggen`, async () => {
      const a = await run(() => call(inside()), msg);
      expect(a, `${label}: logglinjen finnes`).toContain(msg);
      clean(a, `${label} inne`);
      expect(JSON.parse(a).error).toBe(`provider said ${MARK} please retry`);
      const b = await run(() => call(straddle(0, 300)), msg);
      expect(b).toContain(msg);
      clean(b, `${label} kryss`);
    });
  }
});

describe("F18: stripe_webhook_events.error_message lagres redigert (clipRedacted 500) når anvendelsen av hendelsen kaster", () => {
  const SECRET = "not-a-real-stripe-webhook-secret-fixture";
  const NOW = 1_700_000_000;
  const TENANT = "tenant-webhook";
  const sign = (payload: string): string => `t=${NOW},v1=${createHmac("sha256", SECRET).update(`${NOW}.${payload}`, "utf8").digest("hex")}`;
  const body = JSON.stringify({
    id: "evt_1", type: "payment_intent.payment_failed", created: NOW,
    data: { object: { id: "pi_1", object: "payment_intent", amount: 5000, currency: "nok", status: "requires_payment_method" } }
  });
  async function failWith(message: string): Promise<{ status: string; stored: unknown }> {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const intent = { payment_intent_id: "pi-int-1", tenant_id: TENANT, memory_space_id: "business", provider_ref: "pi_1", provider: "stripe", provider_status: "requires_payment_method" };
    const client = {
      query: async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params: params ?? [] });
        if (/INSERT INTO stripe_webhook_events/.test(sql)) return { rows: [{ stripe_event_id: "evt_1" }], rowCount: 1 };
        if (/FROM payment_intents WHERE provider_ref/.test(sql)) return { rows: [intent], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
      release: () => undefined
    };
    const pool = { connect: async () => client } as unknown as pg.Pool;
    const service = new FinanceService(pool, undefined, undefined, undefined, () => SECRET, () => TENANT);
    vi.spyOn(service as unknown as { applyStripePaymentOutcome: () => Promise<void> }, "applyStripePaymentOutcome").mockRejectedValue(new Error(message));
    const result = await service.ingestStripeWebhookEvent(Buffer.from(body), sign(body), NOW);
    const failed = queries.find((q) => /status = 'failed_retryable', error_message = \$2/.test(q.sql));
    return { status: result.status, stored: failed?.params[1] };
  }
  it("feilteksten med token innenfor og over 500 tegn er redigert, og hendelsen står som failed_retryable", async () => {
    const a = await failWith(`stripe apply failed ${TOKEN} retry later`);
    expect(a.status).toBe("failed_retryable");
    clean(a.stored, "error_message inne");
    expect(a.stored).toBe(`stripe apply failed ${MARK} retry later`);
    const b = await failWith(`${"x".repeat(485)} ${TOKEN} slutt`);
    expect(b.status).toBe("failed_retryable");
    clean(b.stored, "error_message kryss");
    expect(String(b.stored).length).toBeLessThanOrEqual(500);
  });
});
