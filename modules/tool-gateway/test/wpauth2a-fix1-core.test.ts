import { describe, expect, it } from "vitest";
import type { JsonValue } from "@jarvis/contracts";
import {
  CLASS_C_AUDIT_MAX_CHARS,
  CLASS_C_SNAPSHOT_MAX_CHARS,
  createClassCPipeline,
  evaluateExpectation,
  sanitizeEvidence,
  textFingerprint,
  type ClassCAdapter,
  type ClassCMutation,
  type ClassCReadFn,
  type ClassCRun
} from "../src/class-c-pipeline.ts";
import { runWithCallSignal } from "../src/call-signal.ts";
import { ScriptedTransport } from "./support/class-c-baseline-harness.ts";

/**
 * WP-AUTH2a fiks-runde 1 (kjernen, uten database): A-F2 (verify() kaster aldri), A-F3 (hemmeligheter i feiltekst), A-L1 (sladding og størrelsestak for ledger-snapshots og forventninger), A-L3 (sammenligningsprimitiver),
 * A-L4 (kontrolltegn), A-L5 (testhull M14/M27), A-I7 (totalbudsjett for lesinger), B-L7 (ett avgrenset retry for readback), B-L8 (dekningsfelt i audit) og tekstavtrykk for B-L5.
 * Alle hemmeligheter er SYNTETISKE og bygges ved kjøring (ingen ekte-lignende literaler i kilden).
 */

const join = (...parts: string[]): string => parts.join("");
const GH_TOKEN = (): string => join("gh", "p_", "Q".repeat(36));
const SLACK_TOKEN = (): string => join("xo", "xb-", "1234567890", "-", "abcdefghij");
const AWS_KEY = (): string => join("AK", "IA", "ABCDEFGHIJKLMNOP");
const NUL = String.fromCharCode(0);
const BEL = String.fromCharCode(7);
const DEL = String.fromCharCode(127);

interface Item { id: string; name: string; trashed: boolean; rev: string }
const item = (over: Partial<Item> = {}): { data: JsonValue } => ({ data: { id: "i1", name: "gammelt", trashed: false, rev: "r1", ...over } as unknown as JsonValue });
const view = (reads: Record<string, { ok: boolean; data?: JsonValue | null }>): Item => reads["item"]!.data as unknown as Item;

function itemAdapter(over: Partial<ClassCAdapter> = {}): ClassCAdapter {
  return {
    key: "items.rename",
    validate: (p) => (typeof p["name"] === "string" && p["name"] !== "" ? null : "name_missing"),
    before: {
      reads: (p) => [{ id: "item", action: "get_item", parameters: { id: p["id"] ?? null } }],
      judge: () => ({ block: null }),
      snapshot: (_p, reads) => ({ state: { name: view(reads as never).name, trashed: view(reads as never).trashed }, context: { rev: view(reads as never).rev } })
    },
    after: {
      reads: (p) => [{ id: "item", action: "get_item", parameters: { id: p["id"] ?? null } }],
      snapshot: (_p, _m, reads) => ({ state: { name: view(reads as never).name, trashed: view(reads as never).trashed }, context: { rev: view(reads as never).rev } })
    },
    expect: (p) => [{ path: "name", op: "equals", value: p["name"] ?? null }, { path: "trashed", op: "unchanged" }],
    rollback: (p, _m, before) => ({
      kind: "compensating_action",
      steps: [{ tool_id: "items", action: "rename", parameters: { id: p["id"] ?? null, name: before.state["name"] ?? null } }],
      note: "Gi tilbake forrige navn"
    }),
    ...over
  };
}

const MUTATION: ClassCMutation = { external_id: "i1", data: null };
const PARAMS = { id: "i1", name: "nytt" };
type Script = ConstructorParameters<typeof ScriptedTransport>[1];

function readFrom(script: Script): { read: ClassCReadFn; transport: ScriptedTransport } {
  const transport = new ScriptedTransport("items", script);
  return { read: (action, parameters) => transport.invoke(action, parameters), transport };
}

function run(mode: "observe" | "enforce", adapter: ClassCAdapter = itemAdapter(), extras: Parameters<ReturnType<typeof createClassCPipeline>["begin"]>[1] = {}, options: Partial<Parameters<typeof createClassCPipeline>[0]> = {}): ClassCRun {
  const pipeline = createClassCPipeline({ mode, adapters: [adapter], ...options });
  const r = pipeline.begin({ tool_id: "items", action: "rename", capability_class: "C" }, extras);
  if (r === null) throw new Error("forventet en kjøring");
  return r;
}

async function preflighted(mode: "observe" | "enforce", adapter: ClassCAdapter = itemAdapter(), script: Script = { get_item: [item(), item({ name: "nytt", rev: "r2" })] }, extras = {}, options: Partial<Parameters<typeof createClassCPipeline>[0]> = {}) {
  const { read, transport } = readFrom(script);
  const r = run(mode, adapter, extras, options);
  const pre = await r.preflight(PARAMS, read, { replay: false });
  return { r, read, transport, pre };
}

describe("A-F2: verify() kaster aldri - en ugyldig rollback-plan gir unverified:rollback_invalid (aldri et kast, aldri en ubevoktet mutasjon)", () => {
  const cyc: Record<string, JsonValue> = {};
  cyc["self"] = cyc as unknown as JsonValue;
  // [beskrivelse, plan, stabil kode i `rollback.invalid`]: koden er en del av kontrakten (en leser av audit skiller en adapter-bug fra en annen), så hver gren er pinnet
  const invalidPlans: Array<[string, () => unknown, string]> = [
    ["uten steps", () => ({ kind: "manual", note: "x" }), "steps_invalid"],
    ["null", () => null, "not_object"],
    ["undefined", () => undefined, "not_object"],
    ["syklisk struktur", () => ({ kind: "compensating_action", steps: [{ tool_id: "items", action: "rename", parameters: cyc }], note: "x" }), "not_json"],
    ["steps er ikke en matrise", () => ({ kind: "manual", steps: "ingen", note: "x" }), "steps_invalid"],
    ["ukjent kind", () => ({ kind: "vet_ikke", steps: [], note: "x" }), "kind_invalid"],
    ["trinn uten tool_id", () => ({ kind: "compensating_action", steps: [{ action: "rename", parameters: {} }], note: "x" }), "step_invalid"],
    ["note er ikke en streng", () => ({ kind: "manual", steps: [], note: 5 }), "note_invalid"],
    ["parametre som ikke er JSON (funksjon)", () => ({ kind: "compensating_action", steps: [{ tool_id: "items", action: "rename", parameters: { f: () => 1 } }], note: "x" }), "not_json"],
    ["adapteren kaster", () => { throw new Error("rollback_bug"); }, "threw"]
  ];

  for (const [label, plan, code] of invalidPlans) {
    it(`enforce: ${label}`, async () => {
      const { r, read } = await preflighted("enforce", itemAdapter({ rollback: plan as never }));
      let thrown: unknown = null;
      let out: Awaited<ReturnType<ClassCRun["verify"]>> | null = null;
      try { out = await r.verify(PARAMS, MUTATION, read); } catch (err) { thrown = err; }
      expect(thrown, "verify() skal aldri kaste").toBeNull();
      expect(out?.postconditionReason).toBe("postcondition_unverified:rollback_invalid");
      expect(out?.afterState).not.toBeNull(); // etter-tilstanden ble lest og er bevis
      const block = r.auditBlock();
      expect(block["verdict"]).toBe("unverified");
      expect(block["verdict_detail"]).toBe(`rollback_invalid:${code}`);
      expect(block["rollback"]).toMatchObject({ kind: "manual", steps: [], complete: false, registered: [], invalid: code });
      expect((block["rollback"] as { ref: string }).ref).toMatch(/^crb-[0-9a-f]{16}$/);
    });
    it(`observe: ${label} - utfallet er uendret (reason null), men «ville gjort uverifisert» står i audit`, async () => {
      const { r, read } = await preflighted("observe", itemAdapter({ rollback: plan as never }));
      const out = await r.verify(PARAMS, MUTATION, read);
      expect(out.postconditionReason).toBeNull();
      expect(r.auditBlock()["would_block"]).toEqual(["verify:postcondition_unverified:rollback_invalid"]);
      expect(r.auditBlock()["verdict"]).toBe("unverified");
    });
  }

  it("en GYLDIG plan er uendret: verified, ingen invalid-kode", async () => {
    const { r, read } = await preflighted("enforce");
    expect((await r.verify(PARAMS, MUTATION, read)).postconditionReason).toBeNull();
    expect(r.auditBlock()["verdict"]).toBe("verified");
    expect((r.auditBlock()["rollback"] as { invalid: unknown }).invalid).toBeNull();
  });

  it("et reelt avvik går foran: mismatch beholder postcondition_mismatch selv om planen også er ugyldig (planen er likevel registrert som ugyldig)", async () => {
    const { r, read } = await preflighted("enforce", itemAdapter({ rollback: (() => null) as never }), { get_item: [item(), item({ name: "feil" })] });
    expect((await r.verify(PARAMS, MUTATION, read)).postconditionReason).toBe("postcondition_mismatch");
    expect(r.auditBlock()["verdict"]).toBe("mismatch");
    expect((r.auditBlock()["rollback"] as { invalid: unknown }).invalid).not.toBeNull();
  });

  it("uten før-tilstand er planen en bevisst manuell plan (ikke ugyldig): kun no_baseline-årsaken", async () => {
    const { read } = readFrom({ get_item: [item()] });
    const r = run("enforce");
    expect((await r.verify(PARAMS, MUTATION, read)).postconditionReason).toBe("postcondition_unverified:class_c_no_baseline");
    expect((r.auditBlock()["rollback"] as { invalid: unknown }).invalid).toBeNull();
  });
});

describe("A-F3: hemmeligheter i leverandør- og adapterfeil når aldri reason, audit eller leseloggen", () => {
  const leak = (value: unknown, token: string): boolean => JSON.stringify(value).includes(token.slice(4, 20));

  it("leverandørfeil som siterer et token (foranstilt ord, token først, i parentes, etter Bearer): preflight-leseloggen og avslaget er sladdet - skanningen skjer FØR tegnsettfilteret gjør blanke til «_»", async () => {
    for (const make of [
      (t: string) => `HTTP 401: token ${t} rejected`,
      (t: string) => `${t} is revoked`,
      (t: string) => `bad credentials (${t})`,
      (t: string) => `Authorization: Bearer ${t}`
    ]) {
      const token = GH_TOKEN();
      const { read } = readFrom({ get_item: [{ throw: make(token) }] });
      const r = run("enforce");
      const out = await r.preflight(PARAMS, read, { replay: false });
      expect(leak(out, token), make("T")).toBe(false);
      expect(leak(r.auditBlock(), token), make("T")).toBe(false);
      expect(JSON.stringify(r.auditBlock()["preflight"])).toContain("REDACTED");
    }
  });

  it("flere typer samtidig (GitHub, Slack, AWS) i én feil: ingen av dem overlever", async () => {
    const [gh, slack, aws] = [GH_TOKEN(), SLACK_TOKEN(), AWS_KEY()];
    const { read } = readFrom({ get_item: [{ throw: `feil ${gh} og ${slack} samt ${aws}` }] });
    const r = run("enforce");
    await r.preflight(PARAMS, read, { replay: false });
    const text = JSON.stringify(r.auditBlock());
    for (const secret of [gh, slack, aws]) expect(text).not.toContain(secret.slice(4, 18));
  });

  it("adapter som kaster med et token i meldingen (validate): avslagsårsaken (som går tilbake til kalleren) og audit er sladdet", async () => {
    const token = GH_TOKEN();
    const r = run("enforce", itemAdapter({ validate: () => { throw new Error(`bad ${token}`); } }));
    const { read } = readFrom({ get_item: [item()] });
    const out = await r.preflight(PARAMS, read, { replay: false });
    expect(out.block).toMatch(/^class_c_preflight_failed:adapter_error:/);
    expect(leak(out, token)).toBe(false);
    expect(leak(r.auditBlock(), token)).toBe(false);
    expect(out.block).toContain("REDACTED");
  });

  it("adapter som kaster i etterkontrollen (verdict_detail) og i readback-feil: sladdet", async () => {
    const token = GH_TOKEN();
    const { r, read } = await preflighted("enforce", itemAdapter({ expect: () => { throw new Error(`oops ${token}`); } }));
    await r.verify(PARAMS, MUTATION, read);
    expect(leak(r.auditBlock(), token)).toBe(false);
    const f = await preflighted("enforce", itemAdapter(), { get_item: [item(), { throw: `HTTP 403: ${token} lacks scope` }] });
    await f.r.verify(PARAMS, MUTATION, f.read);
    expect(leak(f.r.auditBlock(), token)).toBe(false);
  });

  it("årsakskoder er et trygt tegnsett og har en presis lengdegrense (M27): feilkoden kuttes til 60 tegn, og avslaget til 120", async () => {
    const long = "a".repeat(300);
    const r = run("enforce", itemAdapter({ validate: () => long }));
    const { read } = readFrom({ get_item: [item()] });
    const out = await r.preflight(PARAMS, read, { replay: false });
    expect(out.block).toBe(`class_c_target_invalid:${"a".repeat(60)}`);
    const reads = readFrom({ get_item: [{ throw: long }] });
    const r2 = run("enforce");
    await r2.preflight(PARAMS, reads.read, { replay: false });
    expect((r2.auditBlock()["preflight"] as { reads: Array<{ error: string }> }).reads[0]?.error).toBe("a".repeat(60));
    const wide = run("enforce", itemAdapter({ validate: () => { throw new Error(long); } }));
    expect((await wide.preflight(PARAMS, reads.read, { replay: false })).block).toBe(`class_c_preflight_failed:adapter_error:${"a".repeat(30)}`);
  });
});

describe("A-L1: ledger-snapshots og forventninger er sladdet (M70/M71/M74) og har et størrelsestak", () => {
  const secretAdapter = (token: string): ClassCAdapter => itemAdapter({
    before: {
      ...itemAdapter().before,
      snapshot: () => ({ state: { name: `kopi av ${token}`, api_key: "hunter2hunter2", note: `x ${token}` }, context: { memo: `m ${token}`, cookie: "sess=abc" } })
    },
    after: {
      ...itemAdapter().after,
      snapshot: () => ({ state: { name: `kopi av ${token} 2`, api_key: "hunter2hunter2", note: `x ${token}` }, context: { memo: `m ${token}`, cookie: "sess=abc" } })
    },
    expect: () => [{ path: "name", op: "equals", value: `kopi av ${token}` }, { path: "note", op: "unchanged" }]
  });

  it("beforeState (preflight) og afterState (verify) til ledgeren er sladdet: verdier, hemmelighetsnavn og kontekst", async () => {
    const token = GH_TOKEN();
    const { r, read, pre } = await preflighted("enforce", secretAdapter(token), { get_item: [item(), item()] });
    const before = JSON.stringify(pre.beforeState);
    const after = JSON.stringify((await r.verify(PARAMS, MUTATION, read)).afterState);
    for (const text of [before, after]) {
      expect(text).not.toContain(token.slice(4, 20));
      expect(text).not.toContain("hunter2");
      expect(text).not.toContain("sess=abc");
      expect(text).toContain("[REDACTED:github_token]");
      expect(text).toContain("[REDACTED:secret_key_name]");
    }
  });

  it("forventningene i audit (`expected`) er sladdet: også verdien i en equals-forventning", async () => {
    const token = GH_TOKEN();
    const { r, read } = await preflighted("enforce", secretAdapter(token), { get_item: [item(), item()] });
    await r.verify(PARAMS, MUTATION, read);
    const expected = JSON.stringify(r.auditBlock()["expected"]);
    expect(expected).not.toContain(token.slice(4, 20));
    expect(expected).toContain("[REDACTED:github_token]");
  });

  const wide = (n: number, len: number): Record<string, JsonValue> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, "x".repeat(len)]));
  const nested = (): Record<string, JsonValue> => { const o: Record<string, JsonValue> = {}; for (let i = 0; i < 40; i += 1) o[`g${i}`] = wide(40, 200); return o; };
  const hugeAdapter = (): ClassCAdapter => itemAdapter({
    before: { ...itemAdapter().before, snapshot: () => ({ state: { items: nested() }, context: wide(40, 200) }) },
    after: { ...itemAdapter().after, snapshot: () => ({ state: { items: Object.fromEntries(Object.entries(nested()).map(([k, v]) => [k, { ...(v as object), changed: "y".repeat(200) }])) as JsonValue }, context: wide(40, 200) }) },
    expect: () => [{ path: "items", op: "present" }]
  });

  it("ledger-snapshots har et tak (64 KiB), med `truncated: true`", async () => {
    const { r, read, pre } = await preflighted("enforce", hugeAdapter(), { get_item: [item(), item()] });
    const ver = await r.verify(PARAMS, MUTATION, read);
    for (const snapshot of [pre.beforeState, ver.afterState]) {
      expect(JSON.stringify(snapshot).length).toBeLessThanOrEqual(CLASS_C_SNAPSHOT_MAX_CHARS);
      expect(snapshot).toMatchObject({ truncated: true });
    }
    expect(CLASS_C_SNAPSHOT_MAX_CHARS).toBe(65_536);
  });

  it("et snapshot under taket er uendret og uten truncated-markør", async () => {
    const { pre } = await preflighted("enforce");
    expect(pre.beforeState).toEqual({ state: { name: "gammelt", trashed: false }, context: { rev: "r1" } });
  });

  it("auditens tak (24 000) holder OGSÅ i siste kuttrinn: stor rollback-plan, mange lesinger, mange advarsler og store forventninger (U2b)", async () => {
    const big = (n: number): Record<string, JsonValue> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, "z".repeat(200)]));
    const adapter = itemAdapter({
      before: {
        reads: () => Array.from({ length: 60 }, (_, i) => ({ id: `r${i}`, action: "read_state", parameters: {} })),
        judge: () => ({ block: null, warnings: Array.from({ length: 30 }, (_, i) => `warn_${i}_${"w".repeat(80)}`) }),
        snapshot: () => ({ state: big(40), context: big(40) })
      },
      after: {
        reads: () => Array.from({ length: 60 }, (_, i) => ({ id: `r${i}`, action: "read_state", parameters: {} })),
        snapshot: () => ({ state: Object.fromEntries(Object.keys(big(40)).map((k) => [k, "q".repeat(200)])), context: big(40) })
      },
      expect: () => Object.keys(big(40)).map((k) => ({ path: k, op: "equals" as const, value: "z".repeat(200) })),
      rollback: () => ({ kind: "compensating_action", steps: Array.from({ length: 40 }, (_, i) => ({ tool_id: "items", action: "rename", parameters: { ...big(40), i } })), note: "n".repeat(500) })
    });
    const { read } = readFrom({ read_state: [{ data: { ok: true } }] });
    const r = run("enforce", adapter);
    await r.preflight(PARAMS, read, { replay: false });
    await r.verify(PARAMS, MUTATION, read);
    const block = r.auditBlock();
    expect(JSON.stringify(block).length).toBeLessThanOrEqual(CLASS_C_AUDIT_MAX_CHARS);
    expect(block["truncated"]).toBe(true);
    expect(block["verdict"]).toBe("mismatch"); // verdikt og rollback-referanse overlever alle kuttrinn
    expect((block["rollback"] as { ref: string }).ref).toMatch(/^crb-[0-9a-f]{16}$/);
  });

  it("selv den KOMPAKTE blokken kan være for stor (lange stier, mange forventninger og brudd): da kuttes til en fast, liten blokk med verdikt, årsak og rollback-referanse (U2c: siste kuttrinn)", async () => {
    const longKey = (i: number): string => `${"a".repeat(58)}${String(i).padStart(2, "0")}`; // 60 tegn: gyldig state-nøkkel
    const nested = (i: number, leaf: string): Record<string, JsonValue> => ({ [longKey(i)]: { [longKey(i)]: { [longKey(i)]: leaf } } });
    const stateWith = (leaf: string): Record<string, JsonValue> => Object.assign({}, ...Array.from({ length: 40 }, (_, i) => nested(i, leaf))) as Record<string, JsonValue>;
    const paths = Array.from({ length: 40 }, (_, i) => `${longKey(i)}.${longKey(i)}.${longKey(i)}`); // ca. 182 tegn hver
    const adapter = itemAdapter({
      unobservable: Array.from({ length: 40 }, (_, i) => `u${i}_${"x".repeat(190)}`),
      before: { ...itemAdapter().before, snapshot: () => ({ state: stateWith("z"), context: {} }) },
      after: { ...itemAdapter().after, snapshot: () => ({ state: stateWith("q"), context: {} }) },
      expect: () => paths.map((path) => ({ path, op: "equals" as const, value: "z" }))
    });
    const { r, read } = await preflighted("enforce", adapter);
    await r.verify(PARAMS, MUTATION, read);
    const block = r.auditBlock();
    expect(JSON.stringify(block).length).toBeLessThanOrEqual(CLASS_C_AUDIT_MAX_CHARS);
    expect(block["error"]).toBe("audit_block_truncated"); // det SISTE kuttrinnet (de tre første var ikke nok)
    expect(block).toMatchObject({ schema: 1, mode: "enforce", adapter: "items.rename", verdict: "mismatch", truncated: true });
    expect(block["rollback"]).toMatchObject({ kind: "compensating_action", complete: true, step_count: 1 });
    expect((block["rollback"] as { ref: string }).ref).toMatch(/^crb-[0-9a-f]{16}$/);
  });
});

describe("A-L3: sammenligningsprimitivene bruker kun egne egenskaper og kan ikke gi verified uten en forventning", () => {
  it("present/absent/equals på prototypenavn: constructor, toString og __proto__ finnes ikke i en vanlig tilstand (M14-familien)", () => {
    const after = { name: "x" } as Record<string, JsonValue>;
    for (const path of ["constructor", "toString", "hasOwnProperty", "valueOf"]) {
      expect(evaluateExpectation({ path, op: "present" }, {}, after), path).toEqual({ path, rule: "expected_present" });
      expect(evaluateExpectation({ path, op: "absent" }, {}, after), path).toBeNull();
      expect(evaluateExpectation({ path, op: "equals", value: null }, {}, after), path).toBeNull();
    }
    expect(evaluateExpectation({ path: "__proto__", op: "present" }, {}, after)).toEqual({ path: "__proto__", rule: "expected_present" });
    expect(evaluateExpectation({ path: "name.constructor", op: "present" }, {}, { name: { a: 1 } })).toEqual({ path: "name.constructor", rule: "expected_present" });
  });

  it("en EGEN egenskap med samme navn er fortsatt synlig (også __proto__ fra JSON.parse)", () => {
    const own = JSON.parse('{"constructor":"c","__proto__":"p"}') as Record<string, JsonValue>;
    expect(evaluateExpectation({ path: "constructor", op: "equals", value: "c" }, {}, own)).toBeNull();
    expect(evaluateExpectation({ path: "__proto__", op: "equals", value: "p" }, {}, own)).toBeNull();
  });

  it("matriser traverseres ikke: en sti inn i en matrise (indeks, length) finnes ikke, og present/equals gir brudd (M14)", () => {
    const after = { arr: ["x", "y"], obj: { list: [1] } } as Record<string, JsonValue>;
    for (const path of ["arr.0", "arr.1", "arr.length", "obj.list.0", "obj.list.length"]) {
      expect(evaluateExpectation({ path, op: "present" }, {}, after), path).toEqual({ path, rule: "expected_present" });
    }
    expect(evaluateExpectation({ path: "arr", op: "equals", value: ["x", "y"] }, {}, after)).toBeNull();
  });

  it("verified krever minst én forventning: uten forventninger og uten endring er verdiktet unverified (class_c_no_expectation), aldri verified", async () => {
    for (const mode of ["enforce", "observe"] as const) {
      const { r, read } = await preflighted(mode, itemAdapter({ expect: () => [] }), { get_item: [item(), item()] });
      const out = await r.verify(PARAMS, MUTATION, read);
      expect(out.postconditionReason, mode).toBe(mode === "enforce" ? "postcondition_unverified:class_c_no_expectation" : null);
      expect(r.auditBlock()["verdict"], mode).toBe("unverified");
      expect(r.auditBlock()["verdict_detail"], mode).toBe("no_expectation");
      if (mode === "observe") expect(r.auditBlock()["would_block"]).toEqual(["verify:postcondition_unverified:class_c_no_expectation"]);
    }
  });

  it("uten forventninger MEN med en uventet endring er det fortsatt mismatch (brudd går foran manglende forventning)", async () => {
    const { r, read } = await preflighted("enforce", itemAdapter({ expect: () => [] }));
    expect((await r.verify(PARAMS, MUTATION, read)).postconditionReason).toBe("postcondition_mismatch");
  });

  it("__proto__ som nøkkel i bevis forsvinner ikke stille: nøkkelen byttes ut og beviset er tapsmerket", () => {
    const hostile = JSON.parse('{"__proto__":{"polluted":true},"a":"1"}') as Record<string, JsonValue>;
    const out = sanitizeEvidence(hostile);
    expect(out.lossless).toBe(false);
    expect(Object.keys(out.value as object)).toContain("a");
    expect(Object.keys(out.value as object)).not.toContain("__proto__");
    expect(Object.keys(out.value as object)).toHaveLength(2); // ingen nøkkel droppet stille
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("__proto__ i state avvises av adapterkontrakten (fail-lukket), ikke lagret", async () => {
    const hostile = JSON.parse('{"__proto__":{"polluted":true},"a":"1"}') as Record<string, JsonValue>;
    const { read } = readFrom({ get_item: [item()] });
    const r = run("enforce", itemAdapter({ before: { ...itemAdapter().before, snapshot: () => ({ state: hostile, context: {} }) } }));
    expect((await r.preflight(PARAMS, read, { replay: false })).block).toMatch(/^class_c_preflight_failed:adapter_error:/);
  });
});

describe("A-L4: kontrolltegn og løse surrogater i leverandørtekst når aldri databasen (NUL i JSONB avvises)", () => {
  it("strenger: NUL og andre kontrolltegn fjernes, tapsmerket; vanlige blanke kollapses som før", () => {
    const out = sanitizeEvidence({ a: `navn${NUL}med${NUL}nul`, b: `x${BEL}y${DEL}z`, c: "linje\nskift\tog   mellomrom" });
    const text = JSON.stringify(out.value);
    expect(text).not.toContain("\\u0000");
    expect(text).not.toContain("\\u0007");
    expect(text).not.toContain("\\u007f");
    expect(out.value).toEqual({ a: "navnmednul", b: "xyz", c: "linje skift og mellomrom" });
    expect(out.lossless).toBe(false);
  });

  it("nøkler: NUL i en nøkkel fjernes (ingen kollisjon med usladdet nøkkel er nødvendig å bevise: kun at ingen kontrolltegn gjenstår)", () => {
    const out = sanitizeEvidence({ [`k${NUL}ey`]: 1 });
    expect(Object.keys(out.value as object)).toEqual(["key"]);
    expect(out.lossless).toBe(false);
  });

  it("løse surrogater (ugyldig UTF-16) fjernes, gyldige surrogatpar beholdes", () => {
    const lone = `a${String.fromCharCode(0xd800)}b${String.fromCharCode(0xdc00)}c`;
    const pair = "ok \u{1F600} ok";
    expect(sanitizeEvidence(lone).value).toBe("abc");
    expect(sanitizeEvidence(lone).lossless).toBe(false);
    expect(sanitizeEvidence(pair)).toEqual({ value: pair, lossless: true });
  });

  it("hele audit-blokken og begge ledger-snapshots er frie for kontrolltegn selv om adapteren leverer dem overalt (state-NØKLER er allerede begrenset til [A-Za-z0-9_-]; kontekst-nøkler og alle verdier er det ikke)", async () => {
    const dirty = `a${NUL}b${BEL}`;
    const adapter = itemAdapter({
      before: { ...itemAdapter().before, snapshot: () => ({ state: { name: dirty }, context: { [`k${NUL}`]: dirty, note: dirty } }) },
      after: { ...itemAdapter().after, snapshot: () => ({ state: { name: dirty }, context: { [`k${NUL}`]: dirty, note: dirty } }) },
      expect: () => [{ path: "name", op: "equals", value: dirty }],
      rollback: () => ({ kind: "manual", steps: [], note: `husk ${dirty}` })
    });
    const { r, read, pre } = await preflighted("enforce", adapter, { get_item: [item(), item()] });
    const ver = await r.verify(PARAMS, MUTATION, read);
    expect(ver.postconditionReason).toBeNull(); // sammenligningen gjøres på de RÅ verdiene (lik), bare det lagrede er renset
    const all = JSON.stringify([pre.beforeState, ver.afterState, r.auditBlock()]);
    expect(all).not.toContain("\\u0000");
    expect(all).not.toContain("\\u0007");
  });
});

describe("A-I7: totalbudsjett for pipelinens lesinger (per fase) - sekvensielle trege lesinger kan ikke holde en mutasjon for alltid", () => {
  const threeReads = itemAdapter({
    before: {
      ...itemAdapter().before,
      reads: () => [{ id: "item", action: "get_item", parameters: {} }, { id: "second", action: "get_item", parameters: {} }, { id: "third", action: "get_item", parameters: {} }]
    }
  });

  it("er budsjettet brukt opp før en lesing starter, startes ikke flere: enforce blokkerer med timeout-årsak, og resten er ikke forsøkt", async () => {
    let clock = 0;
    const calls: string[] = [];
    const read: ClassCReadFn = async (action) => { calls.push(action); clock += 4_000; return item(); };
    const r = run("enforce", threeReads, {}, { totalReadBudgetMs: 6_000, now: () => clock });
    const out = await r.preflight(PARAMS, read, { replay: false });
    expect(calls).toHaveLength(2); // 0 ms og 4 000 ms: starter; 8 000 ms >= 6 000: tredje lesing startes ikke
    expect(out.block).toBe("class_c_preflight_failed:third:timeout");
    expect((r.auditBlock()["preflight"] as { reads: Array<{ id: string; ok: boolean; error?: string }> }).reads.at(-1)).toEqual({ id: "third", action: "get_item", ok: false, error: "read_budget_exceeded" });
  });

  it("grensen er INKLUSIV: er nøyaktig hele totalbudsjettet brukt opp når neste lesing skulle startet, startes den ikke", async () => {
    let clock = 0;
    const calls: string[] = [];
    const read: ClassCReadFn = async (action) => { calls.push(action); clock += 6_000; return item(); };
    const r = run("enforce", threeReads, {}, { totalReadBudgetMs: 6_000, now: () => clock });
    const out = await r.preflight(PARAMS, read, { replay: false });
    expect(calls).toHaveLength(1); // første lesing starter ved 0 ms; etter den er nøyaktig 6 000 ms brukt (= budsjettet)
    expect(out.block).toBe("class_c_preflight_failed:second:timeout");
  });

  it("innenfor budsjettet er alt som før", async () => {
    let clock = 0;
    const read: ClassCReadFn = async () => { clock += 10; return item(); };
    const r = run("enforce", threeReads, {}, { totalReadBudgetMs: 6_000, now: () => clock });
    expect((await r.preflight(PARAMS, read, { replay: false })).block).toBeNull();
  });

  it("budsjettet valideres ved oppsett (heltall 1..300000) og har en trygg standard", () => {
    expect(createClassCPipeline({ mode: "observe", adapters: [] }).totalReadBudgetMs).toBe(30_000);
    expect(createClassCPipeline({ mode: "observe", adapters: [], totalReadBudgetMs: 1 }).totalReadBudgetMs).toBe(1);
    expect(createClassCPipeline({ mode: "observe", adapters: [], totalReadBudgetMs: 300_000 }).totalReadBudgetMs).toBe(300_000);
    for (const bad of [0, -1, 300_001, 1.5, Number.NaN]) expect(() => createClassCPipeline({ mode: "observe", adapters: [], totalReadBudgetMs: bad }), String(bad)).toThrow("class_c_read_budget_invalid");
  });

  it("budsjettet gjelder per fase: en ny fase (etterkontrollen) starter med fullt budsjett", async () => {
    let clock = 0;
    const read: ClassCReadFn = async () => { clock += 5_000; return item({ name: "nytt" }); };
    const adapter = itemAdapter({ expect: () => [{ path: "trashed", op: "unchanged" }] });
    const r = run("enforce", adapter, {}, { totalReadBudgetMs: 6_000, now: () => clock });
    await r.preflight(PARAMS, read, { replay: false });
    expect((await r.verify(PARAMS, MUTATION, read)).postconditionReason).toBeNull();
  });
});

describe("B-L7: ETT avgrenset retry kun for readback ved ikke funnet eller tidsavbrudd - aldri for andre feil, aldri for preflight, aldri for mutasjonen", () => {
  const sleeps = (): { sleep: (ms: number) => Promise<void>; delays: number[] } => {
    const delays: number[] = [];
    return { delays, sleep: async (ms) => { delays.push(ms); } };
  };

  for (const first of ["drive_not_found_x", "github_api_error_404:Not Found", "tool_timeout"]) {
    it(`readback som feiler med «${first}» leses på nytt ÉN gang etter forsinkelsen, og lykkes (retry markert i audit)`, async () => {
      const s = sleeps();
      const { r, read, transport } = await preflighted("enforce", itemAdapter(), { get_item: [item(), { throw: first }, item({ name: "nytt", rev: "r2" })] }, {}, { sleep: s.sleep, readbackRetryDelayMs: 123 });
      const out = await r.verify(PARAMS, MUTATION, read);
      expect(out.postconditionReason).toBeNull();
      expect(r.auditBlock()["verdict"]).toBe("verified");
      expect(s.delays).toEqual([123]);
      expect(transport.calls.map((c) => c.action)).toEqual(["get_item", "get_item", "get_item"]);
      expect(r.auditBlock()["readback"]).toEqual([{ id: "item", action: "get_item", ok: true, retried: true }]);
    });
  }

  it("feiler retryen også, er svaret det SISTE (ikke funnet gir target_missing); det gjøres aldri mer enn ett ekstra forsøk", async () => {
    const s = sleeps();
    const { r, read, transport } = await preflighted("enforce", itemAdapter(), { get_item: [item(), { throw: "drive_not_found_x" }, { throw: "drive_not_found_x" }, item({ name: "nytt" })] }, {}, { sleep: s.sleep });
    expect((await r.verify(PARAMS, MUTATION, read)).postconditionReason).toBe("postcondition_unverified:target_missing");
    expect(transport.calls).toHaveLength(3); // preflight + readback + ÉN retry
    expect(s.delays).toHaveLength(1);
    expect(r.auditBlock()["readback"]).toEqual([{ id: "item", action: "get_item", ok: false, error: "drive_not_found_x", retried: true }]);
  });

  it("andre feil (403, 429, 500, ukjent) gir INGEN retry", async () => {
    for (const thrown of ["github_api_error_403:Forbidden", "github_api_error_429:rate", "vendor_500", "weird"]) {
      const s = sleeps();
      const { r, read, transport } = await preflighted("enforce", itemAdapter(), { get_item: [item(), { throw: thrown }, item({ name: "nytt" })] }, {}, { sleep: s.sleep });
      expect((await r.verify(PARAMS, MUTATION, read)).postconditionReason, thrown).toBe("postcondition_unverified:readback_failed");
      expect(transport.calls, thrown).toHaveLength(2);
      expect(s.delays, thrown).toEqual([]);
    }
  });

  it("avbrytes kallet under ventetiden (sleep avviser), gjøres INGEN retry: det første svaret gjelder, og ingen lesing startes for et avbrutt kall", async () => {
    const { r, read, transport } = await preflighted("enforce", itemAdapter(), { get_item: [item(), { throw: "drive_not_found_x" }, item({ name: "nytt" })] }, {}, { sleep: async () => { throw new Error("call_aborted"); } });
    expect((await r.verify(PARAMS, MUTATION, read)).postconditionReason).toBe("postcondition_unverified:target_missing");
    expect(transport.calls).toHaveLength(2); // preflight + den ene readbacken, ingen retry
    expect(r.auditBlock()["readback"]).toEqual([{ id: "item", action: "get_item", ok: false, error: "drive_not_found_x" }]);
  });

  it("STANDARD-ventetiden er avbrytbar via det ambiente kallsignalet (abortableSleep, WP-K): et avbrutt kall venter ikke ut forsinkelsen på 10 s og gjør ingen retry", async () => {
    const controller = new AbortController();
    const { read, transport } = readFrom({ get_item: [item(), { throw: "drive_not_found_x" }, item({ name: "nytt" })] });
    const r = run("enforce", itemAdapter(), {}, { readbackRetryDelayMs: 10_000 }); // ingen injisert sleep: den ekte, avbrytbare standarden
    await r.preflight(PARAMS, read, { replay: false });
    const timer = setTimeout(() => controller.abort(new Error("tool_timeout")), 20);
    const startedAt = Date.now();
    try {
      const out = await runWithCallSignal(controller.signal, () => r.verify(PARAMS, MUTATION, read));
      expect(out.postconditionReason).toBe("postcondition_unverified:target_missing");
    } finally {
      clearTimeout(timer);
    }
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(transport.calls).toHaveLength(2);
  });

  it("en vellykket readback gir ingen retry og ingen forsinkelse", async () => {
    const s = sleeps();
    const { r, read, transport } = await preflighted("enforce", itemAdapter(), undefined, {}, { sleep: s.sleep });
    await r.verify(PARAMS, MUTATION, read);
    expect(transport.calls).toHaveLength(2);
    expect(s.delays).toEqual([]);
  });

  it("preflight får ALDRI retry (ikke funnet blokkerer med en gang)", async () => {
    const s = sleeps();
    const { read, transport } = readFrom({ get_item: [{ throw: "drive_not_found_x" }, item()] });
    const r = run("enforce", itemAdapter(), {}, { sleep: s.sleep });
    expect((await r.preflight(PARAMS, read, { replay: false })).block).toBe("class_c_target_not_found:item");
    expect(transport.calls).toHaveLength(1);
    expect(s.delays).toEqual([]);
  });

  it("retryen gjelder KUN lesinger som feilet (en lesing som lyktes leses ikke på nytt), og observe får samme retry", async () => {
    const s = sleeps();
    const adapter = itemAdapter({
      after: {
        reads: () => [{ id: "item", action: "get_item", parameters: {} }, { id: "other", action: "get_other", parameters: {} }],
        snapshot: (_p, _m, reads) => ({ state: { name: view(reads as never).name, trashed: false }, context: {} })
      },
      expect: () => [{ path: "name", op: "equals", value: "nytt" }]
    });
    const { r, read, transport } = await preflighted("observe", adapter, { get_item: [item(), item({ name: "nytt" })], get_other: [{ throw: "tool_timeout" }, { data: { x: 1 } }] }, {}, { sleep: s.sleep });
    expect((await r.verify(PARAMS, MUTATION, read)).postconditionReason).toBeNull();
    expect(r.auditBlock()["verdict"]).toBe("verified");
    expect(transport.calls.map((c) => c.action)).toEqual(["get_item", "get_item", "get_other", "get_other"]);
    expect(r.auditBlock()["readback"]).toEqual([{ id: "item", action: "get_item", ok: true }, { id: "other", action: "get_other", ok: true, retried: true }]);
  });

  it("forsinkelsen og klokken kan injiseres og er validert: heltall 0..10000, standard 500 ms", () => {
    expect(createClassCPipeline({ mode: "observe", adapters: [] }).readbackRetryDelayMs).toBe(500);
    expect(createClassCPipeline({ mode: "observe", adapters: [], readbackRetryDelayMs: 0 }).readbackRetryDelayMs).toBe(0);
    expect(createClassCPipeline({ mode: "observe", adapters: [], readbackRetryDelayMs: 10_000 }).readbackRetryDelayMs).toBe(10_000);
    for (const bad of [-1, 10_001, 1.5, Number.NaN]) expect(() => createClassCPipeline({ mode: "observe", adapters: [], readbackRetryDelayMs: bad }), String(bad)).toThrow("class_c_retry_delay_invalid");
  });

  it("er totalbudsjettet for fasen allerede brukt opp når readback feiler, gjøres ingen retry (budsjettet er en øvre grense)", async () => {
    let clock = 0;
    let n = 0;
    const s = sleeps();
    const read: ClassCReadFn = async () => { n += 1; clock += 20_000; if (n >= 2) throw new Error("drive_not_found_x"); return item(); };
    const r = run("enforce", itemAdapter(), {}, { sleep: s.sleep, totalReadBudgetMs: 15_000, now: () => clock });
    await r.preflight(PARAMS, read, { replay: false });
    const out = await r.verify(PARAMS, MUTATION, read);
    expect(out.postconditionReason).toBe("postcondition_unverified:target_missing");
    expect(n).toBe(2); // ingen tredje lesing
    expect(s.delays).toEqual([]);
  });
});

describe("B-L8: auditen sier hva `verified` dekker (coverage) - ikke observerbare effekter står eksplisitt utenfor", () => {
  it("fullt observert: coverage.complete og alle forventede stier er oppført", async () => {
    const { r, read } = await preflighted("enforce");
    await r.verify(PARAMS, MUTATION, read);
    expect(r.auditBlock()["coverage"]).toEqual({ checked: ["name", "trashed"], unobservable: [], complete: true });
  });

  it("adapterens unobservable-liste og unobservable-forventninger gir complete=false (verified betyr da kun det som er sjekket)", async () => {
    const adapter = itemAdapter({ unobservable: ["body"], expect: (p) => [{ path: "name", op: "equals", value: p["name"] ?? null }, { path: "memo", op: "unobservable", reason: "ikke_lesbar" }] });
    const { r, read } = await preflighted("enforce", adapter);
    await r.verify(PARAMS, MUTATION, read);
    expect(r.auditBlock()["coverage"]).toEqual({ checked: ["name"], unobservable: ["body", "memo"], complete: false });
    expect(r.auditBlock()["unobservable"]).toEqual(["body"]);
  });

  it("coverage er null før etterkontrollen har kjørt", () => {
    expect(run("enforce").auditBlock()["coverage"]).toBeNull();
  });
});

describe("B-L5: tekstavtrykk (digest + lengde) i stedet for fritekst i append-only bevis", () => {
  it("textFingerprint gir 12 hex av SHA-256 og lengden, er deterministisk og skiller små forskjeller", () => {
    const a = textFingerprint("Rapport Q3");
    expect(a).toEqual({ sha256_12: expect.stringMatching(/^[0-9a-f]{12}$/), length: 10 });
    expect(textFingerprint("Rapport Q3")).toEqual(a);
    expect(textFingerprint("Rapport Q4").sha256_12).not.toBe(a.sha256_12);
    expect(textFingerprint("rapport q3").sha256_12).not.toBe(a.sha256_12);
    expect(textFingerprint("")).toEqual({ sha256_12: "e3b0c44298fc", length: 0 });
  });

  it("avtrykket inneholder aldri selve teksten (ingen delstreng overlever sladdingen)", () => {
    const text = "Kundenavn AS - kontrakt 2026";
    const out = JSON.stringify(sanitizeEvidence({ name: textFingerprint(text) }).value);
    expect(out).not.toContain("Kundenavn");
    expect(out).toContain("sha256_12");
  });
});
