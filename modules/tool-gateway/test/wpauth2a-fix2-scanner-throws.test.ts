import { describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@jarvis/contracts";

/**
 * WP-AUTH2a fiks-runde 2, N-1 (dybdeforsvar): selv om den felles hemmelighetsskanneren (`redactVendorText`) skulle kaste, kaster ikke feilkodingen. `errorCode()` har en egen `try/catch` som gir den faste koden `unreadable_error`;
 * uten den ville et kast i skanneren (en regresjon i `@jarvis/core`) kastet ut av `preflight()`/`verify()` - etter en utført mutasjon en `reserved` rad uten audit. Skanneren mockes til å kaste ALLTID; pipelinen skal likevel
 * aldri kaste, og kodene skal være faste. (Egen fil fordi `vi.mock` gjelder hele filen.)
 */
vi.mock("../src/vendor-text.ts", () => ({
  redactVendorText: (): string => { throw new Error("scanner_regression_marker"); },
  vendorText: (): null => null,
  vendorTimestamp: (): null => null
}));

const { createClassCPipeline } = await import("../src/class-c-pipeline.ts");
type Adapter = Parameters<typeof createClassCPipeline>[0]["adapters"][number];

interface Item { name: string }
const view = (reads: Record<string, { ok: boolean; data?: JsonValue | null }>): Item => reads["item"]!.data as unknown as Item;
function adapter(over: Partial<Adapter> = {}): Adapter {
  return {
    key: "items.rename",
    validate: () => null,
    before: {
      reads: () => [{ id: "item", action: "get_item", parameters: {} }],
      judge: () => ({ block: null }),
      snapshot: (_p, reads) => ({ state: { name: view(reads as never).name }, context: {} })
    },
    after: {
      reads: () => [{ id: "item", action: "get_item", parameters: {} }],
      snapshot: (_p, _m, reads) => ({ state: { name: view(reads as never).name }, context: {} })
    },
    expect: () => [{ path: "name", op: "equals", value: "nytt" }],
    rollback: () => ({ kind: "none", steps: [], note: "x" }),
    ...over
  };
}

const read = (replies: Array<{ data: JsonValue }>) => {
  let n = 0;
  return async () => { const reply = replies[Math.min(n, replies.length - 1)]!; n += 1; return reply; };
};

describe("N-1: feilkodingen kaster ikke selv om skanneren kaster", () => {
  for (const mode of ["enforce", "observe"] as const) {
    it(`${mode}: en adapter som kaster i preflight gir den faste koden, og preflight() kaster aldri`, async () => {
      const run = createClassCPipeline({ mode, adapters: [adapter({ validate: () => { throw new Error("adapter_bug"); } })] }).begin({ tool_id: "items", action: "rename", capability_class: "C" })!;
      const out = await run.preflight({}, read([{ data: { name: "a" } }]), { replay: false });
      if (mode === "enforce") expect(out.block).toBe("class_c_preflight_failed:adapter_error:unreadable_error");
      else expect(out.block).toBeNull();
    });

    it(`${mode}: en lesefeil gir den faste koden i leseloggen, og verify() kaster aldri etter en utført mutasjon`, async () => {
      const run = createClassCPipeline({ mode, adapters: [adapter({ expect: () => { throw new Error("adapter_bug"); } })] }).begin({ tool_id: "items", action: "rename", capability_class: "C" })!;
      const r = read([{ data: { name: "a" } }, { data: { name: "nytt" } }]);
      await run.preflight({}, r, { replay: false });
      let threw: string | null = null;
      let out: Awaited<ReturnType<typeof run.verify>> | undefined;
      try { out = await run.verify({}, { external_id: "e", data: null }, r); } catch (e) { threw = String((e as Error).message); }
      expect(threw, "verify() skal aldri kaste").toBeNull();
      expect(out?.postconditionReason).toBe(mode === "enforce" ? "postcondition_unverified:predicate_error" : null);
      // selve audit-blokken kan ikke sladdes når skanneren kaster, så den faller tilbake til den faste, lille blokken (som alltid bærer verdiktet)
      expect(run.auditBlock()).toMatchObject({ verdict: "unverified", error: "audit_block_failed" });
    });
  }
});
