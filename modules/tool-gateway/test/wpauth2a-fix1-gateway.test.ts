import { z } from "zod";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { JsonValue } from "@jarvis/contracts";
import { ClassCRun, type ClassCAdapter, type ToolDefinition, type ToolResult, type ToolTransport } from "@jarvis/tool-gateway";
import { startClassCTestDb, type ClassCTestDb } from "./support/class-c-test-db.ts";
import { auditSince, classC, ledgerRow, makeRig, mark, stateAdapter, type Rig } from "./support/class-c-state-rig.ts";

/**
 * WP-AUTH2a fiks-runde 1 (gatewayen mot ekte embedded Postgres): A-F1 (re-arm-race), A-F2 (ugyldig rollback gir aldri kast/ubevoktet mutasjon), A-F3 (hemmeligheter i feiltekst til audit og reason), A-L4 (kontrolltegn når aldri databasen),
 * A-L5 (G20: DB-feil i replay-peeken) og A-L6 (pipelinens lesinger er klasse A eller preflight_action). Alle hemmeligheter er syntetiske og bygges ved kjøring.
 */
let db: ClassCTestDb;
beforeAll(async () => { db = await startClassCTestDb(); }, 240_000);
afterAll(async () => { await db?.stop(); }, 120_000);
afterEach(() => { delete process.env["JARVIS_TOOL_CALL_ABORT"]; });

const join = (...parts: string[]): string => parts.join("");
const GH_TOKEN = (): string => join("gh", "p_", "Q".repeat(36));
const SLACK_TOKEN = (): string => join("xo", "xb-", "1234567890", "-", "abcdefghij");
const AWS_KEY = (): string => join("AK", "IA", "ABCDEFGHIJKLMNOP");
const NUL = String.fromCharCode(0);
const BEL = String.fromCharCode(7);
const mutateCalls = (r: Rig): number => r.store.calls.filter((c) => c === "mutate").length;

type Peekable = { peekLedgerStatus: (tenantId: string, key: string) => Promise<string | null> };
const peekOf = (r: Rig): Peekable => r.gw as unknown as Peekable;

describe("A-F1: en ledger-rad som re-armes av en annen kaller hopper aldri over preflight (mutasjon uten preflight i enforce er umulig)", () => {
  it("P1: peeken så `reserved`, men raden er `failed` ved porten: enforce kjører preflight på fersk tilstand og blokkerer (no_change) FØR mutasjonen; reservasjonen frigis", async () => {
    const r = makeRig(db, "enforce");
    r.store.value = "v1"; // ønsket verdi == nåværende: adapterens vurdering sier no_change
    const key = "fix1-f1-p1";
    await db.adminPool.query("INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status) VALUES ('tenant-a', $1, 'gen-c', 'mutate', 'failed')", [key]);
    peekOf(r).peekLedgerStatus = async () => "reserved";
    const w = await mark(db);
    expect(await r.run(undefined, key)).toEqual({ ok: false, reason: "class_c_preflight_invalid:no_change" });
    expect(mutateCalls(r)).toBe(0);
    expect(await ledgerRow(db, key)).toMatchObject({ status: "failed", postcondition_reason: "rearm_class_c_preflight_invalid:no_change" });
    const denied = (await auditSince(db, w)).find((a) => a.type === "tool.denied")!;
    expect(denied.reason).toBe("class_c_preflight_invalid:no_change");
    expect(classC(denied)).toMatchObject({ mode: "enforce", verdict: "not_run", preflight: { outcome: "blocked", reason: "preflight_invalid:no_change" } });
  });

  /** Q4: ekte interleaving - A feiler hos leverandøren mens B står mellom replay-peeken (ser `reserved`) og ledger-porten (ser `failed`). `tweak` kjøres når A har feilet, før B går videre. */
  async function race(mode: "observe" | "enforce", tweak: (r: Rig) => void): Promise<{ r: Rig; key: string; a: ToolResult; b: ToolResult; w: number }> {
    const r = makeRig(db, mode);
    const key = `fix1-f1-q4-${mode}-${Math.random().toString(36).slice(2)}`;
    let releaseA!: () => void;
    const aMayFail = new Promise<void>((resolve) => { releaseA = resolve; });
    let aReachedMutate!: () => void;
    const aAtMutate = new Promise<void>((resolve) => { aReachedMutate = resolve; });
    r.store.hooks.beforeMutate = async () => { aReachedMutate(); await aMayFail; };
    r.store.hooks.mutateThrows = "vendor_500";
    const w = await mark(db);
    const aPromise = r.run(undefined, key); // A: preflight lykkes, reserverer, mutasjonen venter og feiler så
    await aAtMutate;
    const original = peekOf(r).peekLedgerStatus.bind(r.gw);
    peekOf(r).peekLedgerStatus = async (tenantId: string, k: string) => {
      const seen = await original(tenantId, k); // B ser `reserved`
      releaseA(); // A får feile ...
      await aPromise; // ... og B fortsetter først når raden er `failed`
      delete r.store.hooks.mutateThrows;
      delete r.store.hooks.beforeMutate;
      tweak(r);
      return seen;
    };
    const b = await r.run(undefined, key);
    const a = await aPromise;
    return { r, key, a, b, w };
  }

  it("Q4 (enforce): tredjepart har satt målet til ønsket verdi mens A feilet - B får ferskt preflight (no_change) i stedet for en mutasjon uten preflight; mutate kjøres kun av A", async () => {
    const { r, key, a, b, w } = await race("enforce", (rr) => { rr.store.value = "v1"; });
    expect(a).toEqual({ ok: false, reason: "tool_failed:vendor_500" });
    expect(b).toEqual({ ok: false, reason: "class_c_preflight_invalid:no_change" });
    expect(mutateCalls(r)).toBe(1); // KUN A sitt feilede forsøk (før fiksen: 2, og B endte som unverified class_c_no_baseline)
    expect(r.store.calls.filter((c) => c === "read_state")).toHaveLength(2); // A sin preflight + B sin FERSKE preflight (før fiksen: 1)
    expect(await ledgerRow(db, key)).toMatchObject({ status: "failed", postcondition_reason: "rearm_class_c_preflight_invalid:no_change" });
    const types = (await auditSince(db, w)).map((x) => x.type);
    expect(types).toEqual(["tool.failed", "tool.denied"]);
  });

  it("Q4 uten tredjepart (enforce): B re-armer, fersk preflight består, mutasjonen utføres og verifiseres MED baseline - aldri class_c_no_baseline", async () => {
    const { r, key, b, w } = await race("enforce", () => undefined);
    expect(b).toMatchObject({ ok: true, deduplicated: false });
    expect(mutateCalls(r)).toBe(2);
    expect(r.store.calls.filter((c) => c === "read_state")).toHaveLength(3); // A sin preflight, B sin ferske preflight og B sin readback
    expect(await ledgerRow(db, key)).toMatchObject({ status: "succeeded", postcondition_reason: null, before_state: { state: { value: "v0" } }, after_state: { state: { value: "v1" } } });
    const executed = (await auditSince(db, w)).filter((x) => x.type === "tool.executed");
    expect(executed).toHaveLength(1);
    expect(classC(executed[0])).toMatchObject({ verdict: "verified", preflight: { outcome: "passed" }, before: { state: { value: "v0" } } });
  });

  it("Q4 (observe): fersk preflight kjøres også her («ville blokkert» registreres), mutasjonen utføres som før, og verdiktet har en baseline", async () => {
    const { r, key, b, w } = await race("observe", (rr) => { rr.store.value = "v1"; });
    expect(b.ok).toBe(true);
    expect(mutateCalls(r)).toBe(2);
    expect((await ledgerRow(db, key))?.status).toBe("succeeded");
    const executed = (await auditSince(db, w)).find((x) => x.type === "tool.executed")!;
    expect(classC(executed)).toMatchObject({ mode: "observe", verdict: "verified", would_block: ["preflight:preflight_invalid:no_change"], preflight: { outcome: "would_block" } });
    expect(classC(executed)["verdict_detail"]).toBeNull();
  });

  it("peeken så `reserved`, men raden er BORTE ved porten (INSERT lykkes): fersk preflight kjøres likevel, og en lesefeil blokkerer uten leverandørkall og frigir reservasjonen", async () => {
    const r = makeRig(db, "enforce");
    r.store.hooks.failRead = () => "vendor_500";
    peekOf(r).peekLedgerStatus = async () => "reserved";
    const key = "fix1-f1-gone";
    expect(await r.run(undefined, key)).toEqual({ ok: false, reason: "class_c_preflight_failed:s:read_failed" });
    expect(mutateCalls(r)).toBe(0);
    expect(await ledgerRow(db, key)).toMatchObject({ status: "failed", postcondition_reason: "rearm_class_c_preflight_failed:s:read_failed" });
  });

  it("uten replay-hopp (peek null) kjøres preflight kun ÉN gang (ingen ekstra fersk lesing): normal vei er uendret", async () => {
    const r = makeRig(db, "enforce");
    expect((await r.run(undefined, "fix1-f1-normal")).ok).toBe(true);
    expect(r.store.calls).toEqual(["read_state", "mutate", "read_state"]);
  });

  it("forsvar i dybden: enforce uten baseline avslås (class_c_preflight_missing) FØR mutasjonen, og reservasjonen frigis", async () => {
    const original = Object.getOwnPropertyDescriptor(ClassCRun.prototype, "hasBaseline")!;
    Object.defineProperty(ClassCRun.prototype, "hasBaseline", { get: () => false, configurable: true });
    try {
      const r = makeRig(db, "enforce");
      const key = "fix1-f1-missing";
      expect(await r.run(undefined, key)).toEqual({ ok: false, reason: "class_c_preflight_missing" });
      expect(mutateCalls(r)).toBe(0);
      expect(await ledgerRow(db, key)).toMatchObject({ status: "failed", postcondition_reason: "class_c_preflight_missing" });
      // observe krever aldri baseline (den blokkerer aldri)
      const o = makeRig(db, "observe");
      expect((await o.run(undefined, "fix1-f1-missing-observe")).ok).toBe(true);
    } finally {
      Object.defineProperty(ClassCRun.prototype, "hasBaseline", original);
    }
  });
});

describe("A-F2: en ugyldig rollback-plan gir aldri et kast, en ubevoktet mutasjon eller en rad som står som `reserved` uten audit", () => {
  const cyc: Record<string, JsonValue> = {};
  cyc["self"] = cyc as unknown as JsonValue;
  const plans: Array<[string, () => unknown]> = [
    ["uten steps", () => ({ kind: "manual", note: "x" })],
    ["null", () => null],
    ["syklisk struktur", () => ({ kind: "compensating_action", steps: [{ tool_id: "gen-c", action: "mutate", parameters: cyc }], note: "x" })],
    ["undefined", () => undefined],
    ["adapteren kaster", () => { throw new Error("rollback_bug"); }],
    ["ukjent kind", () => ({ kind: "vet_ikke", steps: [], note: "x" })]
  ];

  for (const mode of ["observe", "enforce"] as const) {
    for (const [label, plan] of plans) {
      it(`${mode}: ${label}`, async () => {
        const r = makeRig(db, mode, { adapters: [stateAdapter({ rollback: plan as never })] });
        const key = `fix1-f2-${mode}-${label.replace(/[^a-z]/gi, "_")}`;
        const w = await mark(db);
        let thrown: unknown = null;
        let res: ToolResult | null = null;
        try { res = await r.run(undefined, key); } catch (err) { thrown = err; }
        expect(thrown, "execute() skal aldri rejecte").toBeNull();
        expect(mutateCalls(r)).toBe(1);
        const audits = await auditSince(db, w);
        const row = await ledgerRow(db, key);
        if (mode === "enforce") {
          expect(res).toEqual({ ok: false, reason: "postcondition_unverified:rollback_invalid" });
          expect(row).toMatchObject({ status: "unverified", postcondition_reason: "postcondition_unverified:rollback_invalid" });
          expect(audits.map((a) => a.type)).toEqual(["tool.postcondition_unverified"]);
          // samme nøkkel på nytt: samme svar, ingen ny mutasjon (replay-bart)
          expect(await r.run(undefined, key)).toEqual({ ok: false, reason: "postcondition_unverified:rollback_invalid" });
          expect(mutateCalls(r)).toBe(1);
        } else {
          expect(res?.ok).toBe(true);
          expect(row?.status).toBe("succeeded");
          expect(audits.map((a) => a.type)).toEqual(["tool.executed"]);
          expect(classC(audits[0])["would_block"]).toEqual(["verify:postcondition_unverified:rollback_invalid"]);
        }
        expect(classC(audits[0])).toMatchObject({ verdict: "unverified", rollback: { kind: "manual", steps: [], complete: false } });
        expect(String(classC(audits[0])["verdict_detail"])).toMatch(/^rollback_invalid:[a-z_]+$/);
      });
    }
  }
});

describe("A-F3: hemmeligheter i leverandør- og adapterfeil når aldri audit eller reason (P3a/b/c)", () => {
  const leaks = (value: unknown, token: string): boolean => JSON.stringify(value).includes(token.slice(4, 20));

  it("P3a/P3b: leverandørfeil som siterer et token (foranstilt ord / token først) i preflight-lesingen", async () => {
    for (const make of [(t: string) => `HTTP 401: token ${t} rejected`, (t: string) => `${t} is revoked`]) {
      const token = GH_TOKEN();
      const r = makeRig(db, "enforce");
      r.store.hooks.failRead = () => make(token);
      const w = await mark(db);
      const res = await r.run(undefined, `fix1-f3-${Math.random().toString(36).slice(2)}`);
      const denied = (await auditSince(db, w)).find((a) => a.type === "tool.denied")!;
      expect(leaks([res, denied], token), make("T")).toBe(false);
      expect(JSON.stringify(classC(denied)["preflight"]["reads"])).toContain("REDACTED");
    }
  });

  it("P3c: adapter som kaster med et token i meldingen - både `reason` til kalleren og audit er sladdet", async () => {
    const token = GH_TOKEN();
    const r = makeRig(db, "enforce", { adapters: [stateAdapter({ validate: () => { throw new Error(`bad ${token}`); } })] });
    const w = await mark(db);
    const res = await r.run(undefined, "fix1-f3-p3c");
    const denied = (await auditSince(db, w)).find((a) => a.type === "tool.denied")!;
    expect(res.ok).toBe(false);
    expect(leaks([res, denied], token)).toBe(false);
    expect(denied.reason).toMatch(/^class_c_preflight_failed:adapter_error:/);
  });

  it("leverandørfeil i readback (verdict/leselogg) og flere token-typer samtidig er sladdet i audit og ledger", async () => {
    const [gh, slack, aws] = [GH_TOKEN(), SLACK_TOKEN(), AWS_KEY()];
    const r = makeRig(db, "enforce");
    r.store.hooks.failRead = (n) => (n === 2 ? `HTTP 403: ${gh} ${slack} ${aws}` : undefined);
    const key = "fix1-f3-readback";
    const w = await mark(db);
    expect(await r.run(undefined, key)).toEqual({ ok: false, reason: "postcondition_unverified:readback_failed" });
    const text = JSON.stringify(await auditSince(db, w)) + JSON.stringify(await ledgerRow(db, key));
    for (const secret of [gh, slack, aws]) expect(text.includes(secret.slice(4, 18))).toBe(false);
  });
});

describe("A-L4: kontrolltegn og løse surrogater i leverandørtekst når aldri databasen (observe og enforce)", () => {
  const dirty = `navn${NUL}med${NUL}nul${BEL}${String.fromCharCode(0xd800)}slutt`;
  const dirtyAdapter = (): ClassCAdapter => stateAdapter({
    before: { ...stateAdapter().before, snapshot: () => ({ state: { value: "v0" }, context: { name: dirty, [`k${NUL}`]: dirty } }) },
    after: { ...stateAdapter().after, snapshot: () => ({ state: { value: "v1" }, context: { name: dirty, [`k${NUL}`]: dirty } }) },
    rollback: () => ({ kind: "manual", steps: [], note: `husk ${dirty}` })
  });

  for (const mode of ["observe", "enforce"] as const) {
    it(`${mode}: NUL i snapshot-felt gir ingen DB-feil, ingen manglende ledger- eller audit-rad, og lagret JSON er fri for kontrolltegn`, async () => {
      const r = makeRig(db, mode, { adapters: [dirtyAdapter()] });
      const key = `fix1-l4-${mode}`;
      const w = await mark(db);
      let thrown: unknown = null;
      let res: ToolResult | null = null;
      try { res = await r.run(undefined, key); } catch (err) { thrown = err; }
      expect(thrown, "execute() skal aldri rejecte på grunn av DB-avvisning").toBeNull();
      expect(res?.ok).toBe(true);
      expect(mutateCalls(r)).toBe(1);
      const row = await ledgerRow(db, key);
      expect(row?.status).toBe("succeeded");
      const audits = await auditSince(db, w);
      expect(audits.map((a) => a.type)).toEqual(["tool.executed"]);
      const stored = (await db.adminPool.query("SELECT before_state::text AS b, after_state::text AS a FROM tool_executions WHERE idempotency_key = $1", [key])).rows[0] as { a: string; b: string };
      for (const text of [stored.b, stored.a, JSON.stringify(audits)]) {
        expect(text).not.toContain("\\u0000");
        expect(text).not.toContain("\\u0007");
        expect(text).toContain("navnmednul");
      }
    });
  }
});

describe("A-L5 (G20): en DB-feil i replay-peeken stopper ikke kallet - preflight kjøres (trygg retning)", () => {
  it("peekLedgerStatus som rejecter behandles som «ingen rad»: preflight kjøres og kallet fullføres", async () => {
    const r = makeRig(db, "enforce");
    peekOf(r).peekLedgerStatus = async () => { throw new Error("db_blip"); };
    expect((await r.run(undefined, "fix1-g20")).ok).toBe(true);
    expect(r.store.calls).toEqual(["read_state", "mutate", "read_state"]);
  });
});

describe("A-L6: pipelinens lesinger er KUN klasse A i samme verktøy (eller handlingens preflight_action) - en adapter kan ikke få en muterende handling utført forbi policyen", () => {
  const idle: ToolTransport = { invoke: async () => ({}) };
  const tool = (action: string, capability_class: "A" | "B" | "C"): ToolDefinition => ({
    tool_id: "gen-c", action, description: "syntetisk", input_schema: z.object({}).passthrough() as unknown as z.ZodType<Record<string, JsonValue>>,
    capability_class, scopes: ["gen:x"], reversible: true, rollback_procedure: "ingen", idempotent_external: true, timeout_ms: 2_000, rate_limit_per_minute: 1_000, credential_ref: "GEN_C_TOKEN", output_trust: "internal", transport: idle
  } as ToolDefinition);
  const readingAdapter = (action: string): ClassCAdapter => stateAdapter({
    before: { ...stateAdapter().before, reads: (p) => [{ id: "s", action, parameters: { target: p["target"] ?? null } }] }
  });

  for (const [label, action] of [["en klasse B-handling", "tune"], ["selve klasse C-mutasjonen", "mutate"], ["en uregistrert (skjult) handling som ikke er preflight_action", "ghost"]] as const) {
    it(`enforce: ${label} som «lesing» avvises FØR transporten kalles (fail-lukket), og mutasjonen kjøres aldri`, async () => {
      const r = makeRig(db, "enforce", { adapters: [readingAdapter(action)], extraTools: [tool("tune", "B")] });
      const w = await mark(db);
      expect(await r.run(undefined, `fix1-l6-${action}`)).toEqual({ ok: false, reason: "class_c_preflight_failed:s:read_failed" });
      // lesinger går via mutasjonens EGEN transport (StateStore): hadde handlingen blitt kalt, ville navnet stått her
      expect(r.store.calls).toEqual([]);
      const denied = (await auditSince(db, w)).find((a) => a.type === "tool.denied")!;
      expect(classC(denied)["preflight"]["reads"][0]).toMatchObject({ id: "s", action, ok: false, error: `class_c_read_not_class_a:${action}` });
    });
  }

  it("observe: samme avvisning registreres (ville blokkert), og mutasjonen utføres som før - men den ikke-lovlige lesingen ble aldri kalt", async () => {
    const r = makeRig(db, "observe", { adapters: [readingAdapter("mutate")] });
    const w = await mark(db);
    expect((await r.run(undefined, "fix1-l6-observe")).ok).toBe(true);
    expect(mutateCalls(r)).toBe(1); // kun den ENE ordinære mutasjonen (ikke en ekstra fra «lesingen»)
    const executed = (await auditSince(db, w)).find((a) => a.type === "tool.executed")!;
    expect(classC(executed)["would_block"][0]).toBe("preflight:preflight_failed:s:read_failed");
  });

  it("en klasse A-handling i samme verktøy er lovlig (standardadapteren leser `read_state`), og preflight_action er lovlig selv om den ikke er registrert", async () => {
    const ok = makeRig(db, "enforce");
    expect((await ok.run(undefined, "fix1-l6-ok")).ok).toBe(true);
    const hidden = makeRig(db, "enforce", { adapters: [readingAdapter("hidden_read")], def: { preflight_action: "hidden_read" } });
    expect((await hidden.run(undefined, "fix1-l6-hidden")).ok).toBe(true);
    expect(hidden.store.calls.filter((c) => c === "hidden_read").length).toBeGreaterThan(0);
    // uten preflight_action er den samme skjulte handlingen IKKE lovlig
    const bare = makeRig(db, "enforce", { adapters: [readingAdapter("hidden_read")] });
    expect(await bare.run(undefined, "fix1-l6-bare")).toEqual({ ok: false, reason: "class_c_preflight_failed:s:read_failed" });
  });
});
