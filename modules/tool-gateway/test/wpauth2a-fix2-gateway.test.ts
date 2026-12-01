import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JsonValue } from "@jarvis/contracts";
import type { ClassCAdapter, ToolInvocationContext, ToolResult } from "@jarvis/tool-gateway";
import { HARNESS_IDENTITY } from "./support/class-c-baseline-harness.ts";
import { startClassCTestDb, type ClassCTestDb } from "./support/class-c-test-db.ts";
import { auditSince, classC, ledgerRow, makeRig, mark, stateAdapter, type Rig } from "./support/class-c-state-rig.ts";
import { EXOTIC_SHAPES, INNER_MARKER, describeThrown, thrower, type ExoticShape } from "./support/class-c-exotic-throws.ts";

/**
 * WP-AUTH2a fiks-runde 2, N-1 (gatewayen mot ekte embedded Postgres): en adapterhook eller en lesing som kaster en EKSOTISK verdi (Error med ikke-streng message, objekt uten prototype, getter/`toString`/Proxy som kaster, symbol, BigInt, ren
 * streng/tall/null/undefined) gir aldri et kast ut av `execute()`, aldri en ledger-rad som blir stående som `reserved`, og alltid en audit-rad - i BÅDE `observe` og `enforce`, og også ETTER at mutasjonen er utført (samme skadeklasse
 * som A-F2). Teksten fra den eksotiske verdien (og fra feilen den selv kaster når den leses) når aldri resultat, ledger eller audit.
 */
let db: ClassCTestDb;
beforeAll(async () => { db = await startClassCTestDb(); }, 240_000);
afterAll(async () => { await db?.stop(); }, 120_000);

const mutateCalls = (r: Rig): number => r.store.calls.filter((c) => c === "mutate").length;
let seq = 0;
const nextKey = (prefix: string): string => `fix2-${prefix}-${(seq += 1)}-${Math.random().toString(36).slice(2)}`;
const code30 = (shape: ExoticShape): string => shape.code.slice(0, 30);

/** Lesingen nr. `n` (1 = preflight, 2 = readback) kaster en eksotisk verdi i stedet for å svare. */
function throwOnRead(r: Rig, n: number, shape: ExoticShape): void {
  const original = r.store.invoke.bind(r.store);
  let reads = 0;
  r.store.invoke = async (action, parameters) => {
    if (action === "read_state") {
      reads += 1;
      if (reads === n) throw shape.make();
    }
    return original(action, parameters);
  };
}

interface Site {
  id: string;
  /** `preflight`: kastet FØR mutasjonen (enforce avslår). `post`: kastet ETTER at mutasjonen er utført. */
  phase: "preflight" | "post";
  /** Adapter med en hook som kaster den eksotiske verdien (utelatt for lesesteder). */
  adapter?: (t: () => never) => ClassCAdapter;
  /** Lesing nr. n kaster (lesesteder). */
  readN?: number;
  enforceReason: (shape: ExoticShape) => string;
  /** «Ville blokkert»-oppføringen for selve feilen (observe). */
  wouldBlock: (shape: ExoticShape) => string;
}

const base = stateAdapter();
const SITES: Site[] = [
  { id: "validate", phase: "preflight", adapter: (t) => stateAdapter({ validate: t }), enforceReason: (s) => `class_c_preflight_failed:adapter_error:${code30(s)}`, wouldBlock: (s) => `preflight:preflight_failed:adapter_error:${code30(s)}` },
  { id: "before.snapshot", phase: "preflight", adapter: (t) => stateAdapter({ before: { ...base.before, snapshot: t } }), enforceReason: (s) => `class_c_preflight_failed:adapter_error:${code30(s)}`, wouldBlock: (s) => `preflight:preflight_failed:adapter_error:${code30(s)}` },
  { id: "lesing i preflight", phase: "preflight", readN: 1, enforceReason: () => "class_c_preflight_failed:s:read_failed", wouldBlock: () => "preflight:preflight_failed:s:read_failed" },
  { id: "after.snapshot", phase: "post", adapter: (t) => stateAdapter({ after: { ...base.after, snapshot: t } }), enforceReason: () => "postcondition_unverified:predicate_error", wouldBlock: () => "verify:postcondition_unverified:predicate_error" },
  { id: "expect", phase: "post", adapter: (t) => stateAdapter({ expect: t }), enforceReason: () => "postcondition_unverified:predicate_error", wouldBlock: () => "verify:postcondition_unverified:predicate_error" },
  { id: "rollback", phase: "post", adapter: (t) => stateAdapter({ rollback: t }), enforceReason: () => "postcondition_unverified:rollback_invalid", wouldBlock: () => "verify:postcondition_unverified:rollback_invalid" },
  { id: "lesing i etterkontrollen", phase: "post", readN: 2, enforceReason: () => "postcondition_unverified:readback_failed", wouldBlock: () => "verify:postcondition_unverified:readback_failed" }
];

describe("N-1 (gateway): eksotiske kastede verdier - aldri et kast, aldri en `reserved` rad uten audit, aldri rå tekst (observe og enforce)", () => {
  for (const site of SITES) {
    for (const mode of ["enforce", "observe"] as const) {
      for (const shape of EXOTIC_SHAPES) {
        it(`${mode} / ${site.id} / ${shape.id}`, async () => {
          const r = makeRig(db, mode, { adapters: [site.adapter === undefined ? stateAdapter() : site.adapter(thrower(shape))] });
          if (site.readN !== undefined) throwOnRead(r, site.readN, shape);
          const key = nextKey(`${mode}-${site.id.replace(/[^a-z]/gi, "")}`);
          const w = await mark(db);
          let threw: string | null = null;
          let res: ToolResult | undefined;
          try { res = await r.run(undefined, key); } catch (err) { threw = describeThrown(err); }
          expect(threw, "execute() skal aldri avvises").toBeNull();

          const row = await ledgerRow(db, key);
          const audits = await auditSince(db, w);
          const everything = JSON.stringify({ res, row, audits });
          expect(everything).not.toContain(INNER_MARKER);

          if (mode === "enforce" && site.phase === "preflight") {
            // avslag FØR noe reserveres eller utføres
            expect(res).toEqual({ ok: false, reason: site.enforceReason(shape) });
            expect(mutateCalls(r)).toBe(0);
            expect(row).toBeUndefined();
            expect(audits.map((a) => a.type)).toEqual(["tool.denied"]);
            expect(classC(audits[0])).toMatchObject({ mode: "enforce", verdict: "not_run", preflight: { outcome: "blocked" } });
            return;
          }
          // observe (begge faser) og enforce etter mutasjonen: mutasjonen ER utført, og raden er ferdigstilt (aldri `reserved`)
          expect(mutateCalls(r)).toBe(1);
          expect(row?.status, "ledger-raden skal være ferdigstilt").toBeDefined();
          expect(row?.status).not.toBe("reserved");
          const final = audits.filter((a) => ["tool.executed", "tool.postcondition_unverified", "tool.failed"].includes(a.type));
          expect(final, "nøyaktig én avsluttende audit-rad").toHaveLength(1);
          const block = classC(final[0]);
          expect(block["verdict"]).toBe("unverified");
          if (mode === "enforce") {
            expect(res).toEqual({ ok: false, reason: site.enforceReason(shape) });
            expect(row).toMatchObject({ status: "unverified", postcondition_reason: site.enforceReason(shape) });
            expect(final[0]?.type).toBe("tool.postcondition_unverified");
          } else {
            expect(res?.ok).toBe(true);
            expect(row?.status).toBe("succeeded");
            expect(final[0]?.type).toBe("tool.executed");
            expect(block["would_block"]).toContain(site.wouldBlock(shape));
          }
          expect(JSON.stringify(block).length).toBeLessThanOrEqual(24_000);
        });
      }
    }
  }
});

describe("N-1 (gateway): samme nøkkel på nytt etter en uverifisert handling gir det lagrede utfallet uten ny mutasjon eller nye lesinger (enforce)", () => {
  for (const shape of [EXOTIC_SHAPES.find((s) => s.id === "error_message_number")!, EXOTIC_SHAPES.find((s) => s.id === "proxy_throws")!, EXOTIC_SHAPES.find((s) => s.id === "null_prototype")!]) {
    it(`after.snapshot kaster ${shape.id}`, async () => {
      const r = makeRig(db, "enforce", { adapters: [stateAdapter({ after: { ...base.after, snapshot: thrower(shape) } })] });
      const key = nextKey("replay");
      const first = await r.run(undefined, key);
      expect(first).toEqual({ ok: false, reason: "postcondition_unverified:predicate_error" });
      const calls = r.store.calls.length;
      expect(await r.run(undefined, key)).toEqual({ ok: false, reason: "postcondition_unverified:predicate_error" });
      expect(r.store.calls.length).toBe(calls);
      expect(mutateCalls(r)).toBe(1);
    });
  }
});

/** Fanger konteksten (4. argument) hvert transportkall fikk fra gatewayen. */
function captureContexts(r: Rig): Array<{ action: string; context: Record<string, unknown> | undefined }> {
  const seen: Array<{ action: string; context: Record<string, unknown> | undefined }> = [];
  const original = r.store.invoke.bind(r.store);
  r.store.invoke = async (action: string, parameters: Record<string, JsonValue>, _credential?: string, context?: ToolInvocationContext) => {
    seen.push({ action, context: context === undefined ? undefined : { ...context } });
    return original(action, parameters);
  };
  return seen;
}

describe("N-2 (gateway): `classCPipeline` i konteksten bæres KUN av mutasjonskallet fra klasse C-pipelinen i ENFORCE (flagg AV og observe: nøyaktig main sin kontekst)", () => {
  it("flagg AV (ingen option og modus off): mutasjonens kontekst har INGEN `classCPipeline`-nøkkel og de samme nøklene som uten pipeline-kode", async () => {
    const keysOf = async (mode: "absent" | "off"): Promise<string[]> => {
      const r = makeRig(db, mode);
      const seen = captureContexts(r);
      expect((await r.run(undefined, nextKey(`ctx-${mode}`))).ok).toBe(true);
      const mutate = seen.find((s) => s.action === "mutate")!;
      expect("classCPipeline" in (mutate.context ?? {})).toBe(false);
      return Object.keys(mutate.context ?? {}).sort();
    };
    const absent = await keysOf("absent");
    expect(absent).toEqual(["idempotency_key", "identity"]);
    expect(await keysOf("off")).toEqual(absent);
  });

  it("observe er UTFALLSNØYTRAL: kontekstene til mutasjonen og begge lesingene er nøyaktig de samme som uten pipeline (ingen `classCPipeline`, samme nøkler og verdier)", async () => {
    const contextsOf = async (mode: "absent" | "observe"): Promise<Array<{ action: string; context: Record<string, unknown> | undefined }>> => {
      const r = makeRig(db, mode);
      const seen = captureContexts(r);
      expect((await r.run(undefined, nextKey(`ctx-same-${mode}`))).ok).toBe(true);
      // `idempotency_key` er en tilfeldig nøkkel per kall: sammenlign alt UNNTATT selve verdien
      return seen.map((s) => ({ action: s.action, context: s.context === undefined ? undefined : { ...s.context, idempotency_key: "k" } }));
    };
    const withoutPipeline = (await contextsOf("absent")).filter((s) => s.action === "mutate");
    const observing = await contextsOf("observe");
    expect(observing.map((s) => s.action)).toEqual(["read_state", "mutate", "read_state"]); // pipelinen leser, men mutasjonen er den samme
    expect(observing.filter((s) => s.action === "mutate")).toEqual(withoutPipeline);
    for (const s of observing) expect("classCPipeline" in (s.context ?? {}), s.action).toBe(false);
  });

  for (const mode of ["observe", "enforce"] as const) {
    it(`${mode}: ${mode === "enforce" ? "mutasjonen bærer classCPipeline=enforce (og ellers samme nøkler)" : "mutasjonen bærer INGEN classCPipeline (utfallsnøytral: samme nøkler som uten pipeline)"}; lesingene (preflight og readback) bærer den IKKE`, async () => {
      const r = makeRig(db, mode);
      const seen = captureContexts(r);
      expect((await r.run(undefined, nextKey(`ctx-${mode}`))).ok).toBe(true);
      expect(seen.map((s) => s.action)).toEqual(["read_state", "mutate", "read_state"]);
      const [pre, mutate, post] = seen;
      if (mode === "enforce") {
        expect(mutate?.context?.["classCPipeline"]).toBe("enforce");
        expect(Object.keys(mutate?.context ?? {}).sort()).toEqual(["classCPipeline", "idempotency_key", "identity"]);
      } else {
        expect("classCPipeline" in (mutate?.context ?? {})).toBe(false);
        expect(Object.keys(mutate?.context ?? {}).sort()).toEqual(["idempotency_key", "identity"]);
      }
      expect("classCPipeline" in (pre?.context ?? {})).toBe(false);
      expect("classCPipeline" in (post?.context ?? {})).toBe(false);
    });

    it(`${mode}: en handling pipelinen ikke engasjerer (klasse B, eller ingen adapter) bærer ikke feltet`, async () => {
      for (const options of [{ defClass: "B" as const }, { adapters: [] as ClassCAdapter[] }]) {
        const r = makeRig(db, mode, options);
        const seen = captureContexts(r);
        expect((await r.run(undefined, nextKey(`ctx-none-${mode}`))).ok, JSON.stringify(Object.keys(options))).toBe(true);
        const mutate = seen.find((s) => s.action === "mutate")!;
        expect("classCPipeline" in (mutate.context ?? {})).toBe(false);
      }
    });
  }

  it("feltet kan ikke settes fra parameterne: en parameter med samme navn når transporten som PARAMETER, men aldri i konteksten (også i enforce)", async () => {
    const r = makeRig(db, "enforce");
    const seen = captureContexts(r);
    const res = await r.gw.execute({ identity: HARNESS_IDENTITY, tool_id: "gen-c", action: "read_state", parameters: { classCPipeline: "enforce" } });
    expect(res.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect("classCPipeline" in (seen[0]?.context ?? {})).toBe(false);
  });
});
