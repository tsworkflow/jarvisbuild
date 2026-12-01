import { describe, expect, it } from "vitest";
import type { JsonValue } from "@jarvis/contracts";
import {
  createClassCPipeline,
  type ClassCAdapter,
  type ClassCMutation,
  type ClassCReadFn,
  type ClassCRun
} from "../src/class-c-pipeline.ts";
import { EXOTIC_SHAPES, INNER_MARKER, describeThrown, thrower, type ExoticShape } from "./support/class-c-exotic-throws.ts";

/**
 * WP-AUTH2a fiks-runde 2, N-1 (kjernen, uten database): `errorCode()` og alle `catch`-grener som leser en KASTET verdi er TOTALE. Før fiksen kastet `errorCode` for en Error med ikke-streng `message`, et objekt uten prototype,
 * en getter/`toString`/Proxy som kaster - og kastet dermed ut av `preflight()`/`verify()`: etter en utført mutasjon ga det en `reserved` ledger-rad, ingen audit-rad og en `execute()` som avvises (samme skadeklasse som A-F2), i både
 * `observe` og `enforce`. Nå gir hver slik verdi en fast, kodet årsak (aldri rå tekst), og pipelinen kaster aldri.
 */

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
const code30 = (shape: ExoticShape): string => shape.code.slice(0, 30);

/** Lesing som svarer fra et skript av data (første kall = før, andre = etter); en `Error` i skriptet kastes. */
function readOf(...replies: Array<{ data: JsonValue } | (() => never)>): ClassCReadFn {
  let n = 0;
  return async () => {
    const reply = replies[Math.min(n, replies.length - 1)]!;
    n += 1;
    if (typeof reply === "function") return reply();
    return reply;
  };
}

function begin(mode: "observe" | "enforce", adapter: ClassCAdapter): ClassCRun {
  const run = createClassCPipeline({ mode, adapters: [adapter], readbackRetryDelayMs: 0, sleep: async () => undefined }).begin({ tool_id: "items", action: "rename", capability_class: "C" });
  if (run === null) throw new Error("forventet en kjøring");
  return run;
}

/** Kjører `fn` og returnerer enten resultatet eller en trygg beskrivelse av det som ble kastet (testen feiler da med en lesbar melding, aldri med en ny eksotisk verdi). */
async function settle<T>(fn: () => Promise<T>): Promise<{ value: T; threw: null } | { value: null; threw: string }> {
  try { return { value: await fn(), threw: null }; } catch (err) { return { value: null, threw: describeThrown(err) }; }
}

const noMarker = (text: unknown): void => { expect(JSON.stringify(text ?? null)).not.toContain(INNER_MARKER); };
const SAFE_CODE = /^[A-Za-z0-9_:.-]*$/;

describe("N-1: katalogen dekker minst 8 eksotiske former, og hver er en FERSK verdi", () => {
  it("minst 8 distinkte former (Object.create(null), message som ikke er streng, symbol, BigInt, getter, Proxy, ren streng/tall/null/undefined)", () => {
    expect(new Set(EXOTIC_SHAPES.map((s) => s.id)).size).toBeGreaterThanOrEqual(8);
    for (const id of ["null_prototype", "error_message_number", "error_message_object", "plain_object_message_number", "symbol", "bigint", "getter_throws", "proxy_throws", "plain_string", "number", "null", "undefined"]) {
      expect(EXOTIC_SHAPES.some((s) => s.id === id), id).toBe(true);
    }
    // objekter lages FERSKE per kall (en delt verdi kunne skjule at en test endret den)
    for (const shape of EXOTIC_SHAPES) {
      const first = shape.make();
      if ((typeof first === "object" && first !== null) || typeof first === "symbol") expect(shape.make() !== first, shape.id).toBe(true); // kun et boolsk uttrykk til expect: en eksotisk verdi skal aldri inspiseres av testrammeverket
    }
  });

  it("kodene i katalogen er et trygt tegnsett, og `unreadable` gir alltid den faste koden", () => {
    for (const shape of EXOTIC_SHAPES) {
      expect(shape.code, shape.id).toMatch(SAFE_CODE);
      if (shape.unreadable) expect(shape.code, shape.id).toBe("unreadable_error");
    }
  });
});

describe("N-1: en adapterhook som kaster en eksotisk verdi i PREFLIGHT - preflight() kaster aldri, årsaken er en fast kode", () => {
  const sites: Array<[string, (t: () => never) => ClassCAdapter]> = [
    ["validate", (t) => itemAdapter({ validate: t })],
    ["before.reads", (t) => itemAdapter({ before: { ...itemAdapter().before, reads: t } })],
    ["before.judge", (t) => itemAdapter({ before: { ...itemAdapter().before, judge: t } })],
    ["before.snapshot", (t) => itemAdapter({ before: { ...itemAdapter().before, snapshot: t } })]
  ];
  for (const [site, make] of sites) {
    for (const shape of EXOTIC_SHAPES) {
      it(`enforce / ${site} / ${shape.id}: avslag class_c_preflight_failed:adapter_error:${code30(shape)}, ingen før-tilstand`, async () => {
        const run = begin("enforce", make(thrower(shape)));
        const out = await settle(() => run.preflight(PARAMS, readOf(item()), { replay: false }));
        expect(out.threw, "preflight() skal aldri kaste").toBeNull();
        expect(out.value?.block).toBe(`class_c_preflight_failed:adapter_error:${code30(shape)}`);
        expect(out.value?.beforeState).toBeNull();
        expect(out.value?.block).toMatch(/^[A-Za-z0-9_:.-]+$/);
        noMarker(out.value); noMarker(run.auditBlock());
        expect(run.auditBlock()["preflight"]).toMatchObject({ outcome: "blocked", reason: `preflight_failed:adapter_error:${code30(shape)}` });
      });
      it(`observe / ${site} / ${shape.id}: blokkerer aldri, «ville blokkert» står i audit`, async () => {
        const run = begin("observe", make(thrower(shape)));
        const out = await settle(() => run.preflight(PARAMS, readOf(item()), { replay: false }));
        expect(out.threw, "preflight() skal aldri kaste").toBeNull();
        expect(out.value?.block).toBeNull();
        const audit = run.auditBlock();
        expect(audit["would_block"]).toEqual([`preflight:preflight_failed:adapter_error:${code30(shape)}`]);
        expect(audit["preflight"]).toMatchObject({ outcome: "would_block" });
        noMarker(audit);
      });
    }
  }
});

describe("N-1: en adapterhook som kaster en eksotisk verdi i ETTERKONTROLLEN (mutasjonen er allerede utført) - verify() kaster aldri", () => {
  const sites: Array<[string, (t: () => never) => ClassCAdapter]> = [
    ["after.reads", (t) => itemAdapter({ after: { ...itemAdapter().after, reads: t } })],
    ["after.snapshot", (t) => itemAdapter({ after: { ...itemAdapter().after, snapshot: t } })],
    ["expect", (t) => itemAdapter({ expect: t })],
    ["tolerated (getter)", (t) => Object.defineProperty(itemAdapter(), "tolerated", { get: t, enumerable: true })]
  ];
  for (const [site, make] of sites) {
    for (const shape of EXOTIC_SHAPES) {
      it(`enforce / ${site} / ${shape.id}: unverified:predicate_error, verdict_detail adapter_error:${code30(shape)}`, async () => {
        const run = begin("enforce", make(thrower(shape)));
        const read = readOf(item(), item({ name: "nytt", rev: "r2" }));
        await run.preflight(PARAMS, read, { replay: false });
        const out = await settle(() => run.verify(PARAMS, MUTATION, read));
        expect(out.threw, "verify() skal aldri kaste").toBeNull();
        expect(out.value?.postconditionReason).toBe("postcondition_unverified:predicate_error");
        const audit = run.auditBlock();
        expect(audit["verdict"]).toBe("unverified");
        expect(audit["verdict_detail"]).toBe(`adapter_error:${code30(shape)}`);
        expect(audit["rollback"]).toMatchObject({ kind: "compensating_action" }); // planen beregnes likevel (før-tilstanden finnes)
        noMarker(audit); noMarker(out.value);
      });
      it(`observe / ${site} / ${shape.id}: reason null (utfallet er uendret), «ville gjort uverifisert» i audit`, async () => {
        const run = begin("observe", make(thrower(shape)));
        const read = readOf(item(), item({ name: "nytt", rev: "r2" }));
        await run.preflight(PARAMS, read, { replay: false });
        const out = await settle(() => run.verify(PARAMS, MUTATION, read));
        expect(out.threw, "verify() skal aldri kaste").toBeNull();
        expect(out.value?.postconditionReason).toBeNull();
        const audit = run.auditBlock();
        expect(audit["would_block"]).toEqual(["verify:postcondition_unverified:predicate_error"]);
        expect(audit["verdict_detail"]).toBe(`adapter_error:${code30(shape)}`);
        noMarker(audit);
      });
    }
  }
});

describe("N-1: rollback()-hooken kaster en eksotisk verdi - buildRollback() er total (også når `instanceof` selv kaster)", () => {
  for (const shape of EXOTIC_SHAPES) {
    it(`enforce / ${shape.id}: rollback.invalid=threw, unverified:rollback_invalid, ellers bekreftet handling`, async () => {
      const run = begin("enforce", itemAdapter({ rollback: thrower(shape) }));
      const read = readOf(item(), item({ name: "nytt", rev: "r2" }));
      await run.preflight(PARAMS, read, { replay: false });
      const out = await settle(() => run.verify(PARAMS, MUTATION, read));
      expect(out.threw, "verify() skal aldri kaste").toBeNull();
      expect(out.value?.postconditionReason).toBe("postcondition_unverified:rollback_invalid");
      const audit = run.auditBlock();
      expect(audit["verdict"]).toBe("unverified");
      expect(audit["verdict_detail"]).toBe("rollback_invalid:threw");
      expect(audit["rollback"]).toMatchObject({ kind: "manual", steps: [], complete: false, invalid: "threw" });
      noMarker(audit);
    });
    it(`observe / ${shape.id}: reason null, «ville gjort uverifisert» i audit`, async () => {
      const run = begin("observe", itemAdapter({ rollback: thrower(shape) }));
      const read = readOf(item(), item({ name: "nytt", rev: "r2" }));
      await run.preflight(PARAMS, read, { replay: false });
      const out = await settle(() => run.verify(PARAMS, MUTATION, read));
      expect(out.threw).toBeNull();
      expect(out.value?.postconditionReason).toBeNull();
      expect(run.auditBlock()["would_block"]).toEqual(["verify:postcondition_unverified:rollback_invalid"]);
    });
  }
});

describe("N-1: selve LESEFUNKSJONEN kaster en eksotisk verdi - lesingen er en vanlig lesefeil (read_failed), ikke en adapterfeil og ikke et kast", () => {
  for (const shape of EXOTIC_SHAPES) {
    it(`preflight enforce / ${shape.id}: avslag class_c_preflight_failed:item:read_failed, lesefeilen er kodet (${shape.code})`, async () => {
      const run = begin("enforce", itemAdapter());
      const out = await settle(() => run.preflight(PARAMS, readOf(thrower(shape)), { replay: false }));
      expect(out.threw, "preflight() skal aldri kaste").toBeNull();
      expect(out.value?.block).toBe("class_c_preflight_failed:item:read_failed");
      const reads = (run.auditBlock()["preflight"] as { reads: Array<{ id: string; ok: boolean; error: string }> }).reads;
      expect(reads).toEqual([{ id: "item", action: "get_item", ok: false, error: shape.code.slice(0, 60) }]);
      expect(reads[0]?.error).toMatch(SAFE_CODE);
      noMarker(run.auditBlock());
    });
    it(`preflight observe / ${shape.id}: blokkerer aldri, «ville blokkert» er read_failed`, async () => {
      const run = begin("observe", itemAdapter());
      const out = await settle(() => run.preflight(PARAMS, readOf(thrower(shape)), { replay: false }));
      expect(out.threw).toBeNull();
      expect(out.value?.block).toBeNull();
      expect(run.auditBlock()["would_block"]).toEqual(["preflight:preflight_failed:item:read_failed"]);
    });
    it(`readback enforce / ${shape.id}: unverified:readback_failed uten retry (en eksotisk feil er aldri «ikke funnet»/tidsavbrudd), lesefeilen er kodet`, async () => {
      const sleeps: number[] = [];
      const run = createClassCPipeline({ mode: "enforce", adapters: [itemAdapter()], readbackRetryDelayMs: 5, sleep: async (ms) => { sleeps.push(ms); } }).begin({ tool_id: "items", action: "rename", capability_class: "C" })!;
      const read = readOf(item(), thrower(shape));
      await run.preflight(PARAMS, read, { replay: false });
      const out = await settle(() => run.verify(PARAMS, MUTATION, read));
      expect(out.threw, "verify() skal aldri kaste").toBeNull();
      expect(out.value?.postconditionReason).toBe("postcondition_unverified:readback_failed");
      expect(sleeps).toEqual([]);
      const audit = run.auditBlock();
      expect(audit["verdict_detail"]).toBe("readback_read_failed:item");
      expect(audit["readback"]).toEqual([{ id: "item", action: "get_item", ok: false, error: shape.code.slice(0, 60) }]);
      noMarker(audit);
    });
    it(`readback observe / ${shape.id}: reason null, «ville gjort uverifisert»`, async () => {
      const run = begin("observe", itemAdapter());
      const read = readOf(item(), thrower(shape));
      await run.preflight(PARAMS, read, { replay: false });
      const out = await settle(() => run.verify(PARAMS, MUTATION, read));
      expect(out.threw).toBeNull();
      expect(out.value?.postconditionReason).toBeNull();
      expect(run.auditBlock()["would_block"]).toEqual(["verify:postcondition_unverified:readback_failed"]);
    });
  }
});

describe("N-1: kodingen er uendret for de lesbare formene (hemmeligheter sladdes, tegnsettet er trygt, kutt gjelder)", () => {
  const join = (...parts: string[]): string => parts.join("");
  const token = (): string => join("gh", "p_", "Q".repeat(36));

  it("en Error med en ikke-streng message hvis toString gir et token: sladdet i koden (ingen rå tekst)", async () => {
    const odd = Object.assign(new Error("x"), { message: { toString: () => `feil ${token()}` } as unknown as string });
    const run = begin("enforce", itemAdapter({ validate: () => { throw odd; } }));
    const out = await run.preflight(PARAMS, readOf(item()), { replay: false });
    expect(out.block).toMatch(/^class_c_preflight_failed:adapter_error:/);
    expect(out.block).not.toContain(token().slice(4, 20));
    expect(JSON.stringify(run.auditBlock())).not.toContain(token().slice(4, 20));
    expect(out.block).toContain("REDACTED");
  });

  it("en kastet ren streng med et token: sladdet (A-F3 gjelder også for kastede strenger)", async () => {
    const run = begin("enforce", itemAdapter());
    const out = await run.preflight(PARAMS, readOf(() => { throw `vendor sier ${token()}`; }), { replay: false });
    expect(out.block).toBe("class_c_preflight_failed:item:read_failed");
    const text = JSON.stringify(run.auditBlock());
    expect(text).not.toContain(token().slice(4, 20));
    expect(text).toContain("REDACTED");
  });

  it("en kastet ren streng som ser ut som «ikke funnet» er fortsatt target_not_found (klassifiseringen av lesbare former er uendret)", async () => {
    const run = begin("enforce", itemAdapter());
    const out = await run.preflight(PARAMS, readOf(() => { throw "drive_not_found_x"; }), { replay: false });
    expect(out.block).toBe("class_c_target_not_found:item");
  });

  it("en kastet tidsavbrudd-Error (`tool_timeout`) er fortsatt timeout, og en 404-Error er fortsatt not_found (retry gjelder kun disse)", async () => {
    const sleeps: number[] = [];
    const run = createClassCPipeline({ mode: "enforce", adapters: [itemAdapter()], readbackRetryDelayMs: 3, sleep: async (ms) => { sleeps.push(ms); } }).begin({ tool_id: "items", action: "rename", capability_class: "C" })!;
    const read = readOf(item(), () => { throw new Error("tool_timeout"); }, item({ name: "nytt", rev: "r2" }));
    await run.preflight(PARAMS, read, { replay: false });
    const out = await run.verify(PARAMS, MUTATION, read);
    expect(sleeps).toEqual([3]);
    expect(out.postconditionReason).toBeNull();
    expect((run.auditBlock()["readback"] as Array<{ retried?: boolean }>)[0]?.retried).toBe(true);
  });

  it("en lang melding kuttes (160 tegn, så 60 i lesefeilen og 30 i adapter_error); tegn utenfor tegnsettet blir understrek", async () => {
    const run = begin("enforce", itemAdapter({ validate: () => { throw new Error(`æøå ${"a".repeat(300)}`); } }));
    const out = await run.preflight(PARAMS, readOf(item()), { replay: false });
    expect(out.block).toMatch(/^class_c_preflight_failed:adapter_error:[A-Za-z0-9_:.-]{30}$/);
  });
});
