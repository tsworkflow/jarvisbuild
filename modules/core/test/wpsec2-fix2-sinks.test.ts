import { afterEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { writeAudit } from "../src/services/audit-writer.ts";
import { tok } from "./support/secret-fixtures.ts";

/**
 * WP-SEC2 fiks-runde 2, lagring/integrasjon i kjernen (delta-review: N5). Alle verdier bygges sammensatt ved kjøring.
 */
const M = (kind: string): string => `[REDACTED:${kind}]`;
const identity = { person_id: "p1", tenant_id: "t1", session_id: "s1", device_id: "d1" };

function fakeClient(): { client: pg.PoolClient; calls: Array<{ sql: string; params: unknown[] }> } {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client = { query: async (sql: string, params?: unknown[]) => { calls.push({ sql: String(sql), params: params ?? [] }); return { rows: [], rowCount: 0 }; }, release: () => undefined } as unknown as pg.PoolClient;
  return { client, calls };
}
async function audit(entry: Record<string, unknown>): Promise<{ reason: unknown; payload: Record<string, unknown>; params: unknown[] }> {
  const { client, calls } = fakeClient();
  await writeAudit(client, identity, entry as never);
  const params = (calls[0] as { params: unknown[] }).params;
  return { reason: params[6], payload: JSON.parse(params[10] as string) as Record<string, unknown>, params };
}
/** Et kast som tvinger fail-closed-stien (`reason` som ikke kan gjøres om til tekst). */
const unscannable = (): { toString(): string } => ({ toString() { throw new Error("boom"); } });
/** Lekker noen 10-tegns sekvens av `secret` (fra tegn 0) inn i `text`? */
const leaks = (text: string, secret: string): boolean => {
  for (let i = 0; i + 10 <= secret.length; i += 1) if (text.includes(secret.slice(i, i + 10))) return true;
  return false;
};

afterEach(() => vi.restoreAllMocks());

describe("N5: audit-writerens fail-closed-sti skanner nøkkelnavn FØR de kuttes til 120 tegn", () => {
  it("et token som starter ved tegn 110 i et nøkkelnavn (10 tegn ville stått igjen etter kutt-før-skann) lekker ikke - og nøkkelen er høyst 120 tegn", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const secret = tok.github();
    const key = `${"k".repeat(109)}-${secret}${"z".repeat(30)}`;
    expect(key.indexOf(secret)).toBe(110);
    const r = await audit({ type: "x", reason: unscannable(), payload: { [key]: 1, annen: "tekst" } });
    const names = Object.keys(r.payload);
    expect(names).toContain("redaction_failed");
    const secretName = names.find((n) => n.startsWith("kkkk")) as string;
    expect(secretName.length).toBeLessThanOrEqual(120);
    expect(leaks(JSON.stringify(r.params), secret), "ingen del av tokenet (10 tegn eller mer) står igjen i noe lagret felt").toBe(false);
    expect(secretName.startsWith(`${"k".repeat(109)}-[REDACTED`)).toBe(true);
    expect(r.payload["annen"]).toBe(M("redaction_failed"));
  });

  it("et token HELT innenfor de første 120 tegnene redigeres fortsatt (uendret atferd), og kuttet skjer etter redigeringen", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const secret = tok.github();
    const r = await audit({ type: "x", reason: unscannable(), payload: { [`nøkkel ${secret} ${"x".repeat(200)}`]: 7 } });
    const name = Object.keys(r.payload).find((n) => n !== "redaction_failed") as string;
    expect(name.startsWith(`nøkkel ${M("github_token")} xxxx`)).toBe(true);
    expect(name.length).toBe(120);
    expect(r.payload[name]).toBe(7);
  });

  it("et nøkkelnavn på over 64 KiB er ingen legitim nøkkel: det erstattes av markøren (ingen skanning av 8 MiB nøkler i fail-closed-stien), og tokenet i det lekker ikke", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const secret = tok.github();
    const huge = `${"h".repeat(70_000)} ${secret}`;
    const started = process.cpuUsage();
    const r = await audit({ type: "x", reason: unscannable(), payload: { [huge]: 1 } });
    const used = process.cpuUsage(started);
    expect(Object.keys(r.payload).sort()).toEqual([M("redaction_failed"), "redaction_failed"].sort());
    expect(leaks(JSON.stringify(r.params), secret)).toBe(false);
    expect((used.user + used.system) / 1000).toBeLessThan(2000);
  });
});
