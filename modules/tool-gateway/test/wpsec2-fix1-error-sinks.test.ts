import { afterEach, describe, expect, it, vi } from "vitest";
import type { IdentityContext } from "@jarvis/contracts";
import { DailyBrief } from "../src/daily-brief.ts";
import { CONNECTOR_REGISTRY } from "../src/connector-registry.ts";
import { runConnectorHealthSweep } from "../src/connector-health-sweep.ts";

/**
 * WP-SEC2 fiks-runde 1 (review B, L2): ATFERDSTEST av feiltekst-stedene i tool-gateway som lagrer/returnerer/logger `err.message` fra en leverandør: connector-helsesveipet (`failed[].reason` + logg) og morgenbriefen (`errors[]`,
 * som går til eieren og modellen). Leverandørfeilen bærer et SYNTETISK token (bygget sammensatt ved kjøring), både innenfor og over kuttgrensen.
 */
const TOKEN = ["gh", "p_"].join("") + "Zx3Qk9Lm2Vb7Nc4Rt8Wy1Hd5Fs6Jg0Pa8TnX";
const MARK = "[REDACTED:github_token]";
const clean = (value: unknown, label: string): void => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const part of [TOKEN, TOKEN.slice(0, 12), "Zx3Qk9Lm2Vb7"]) expect(text, `${label} lekker «${part}»`).not.toContain(part);
};
const identity: IdentityContext = { person_id: "person-owner", tenant_id: "tenant-fix1", memory_space_id: "personal", session_id: "sess-fix1", device_id: "jarvis-core", channel: "api", auth_strength: "active" };

afterEach(() => vi.restoreAllMocks());

describe("connector-helsesveipet: en kastet leverandørfeil med token lagres/logges aldri uredigert", () => {
  it("failed[].reason og console.error er redigert, både for et token innenfor og et token som krysser 200-tegnsgrensen", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const messages = [`401 Bad credentials ${TOKEN} avvist`, `${"x".repeat(185)} ${TOKEN}`];
    let call = 0;
    const gateway = { hasSecret: async () => true, execute: async () => { throw new Error(messages[call++ % 2] as string); } };
    const result = await runConnectorHealthSweep(gateway as never, identity);
    expect(result.failed.length).toBeGreaterThan(2);
    expect(result.failed.length).toBe(CONNECTOR_REGISTRY.filter((c) => c.live_test).length);
    clean(result.failed, "failed[]");
    expect(result.failed[0]?.reason).toBe(`401 Bad credentials ${MARK} avvist`);
    const logged = errorSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("connector_health_sweep_check_threw");
    clean(logged, "console.error");
  });
});

describe("morgenbriefen: en kilde som kaster (token i feilen) gir en redigert `errors[]`", () => {
  it("brief-artefaktet (til eier og modell) har ingen token, og de andre kildene leverer som før", async () => {
    const sources = [
      { name: "kalender", collect: async () => { throw new Error(`calendar 401 ${TOKEN} rejected`); } },
      { name: "epost", collect: async () => { throw new Error(`${"x".repeat(70)} ${TOKEN}`); } },
      { name: "ok", collect: async () => [] }
    ];
    const artifact = await new DailyBrief(sources as never).generate(identity);
    clean(artifact, "brief");
    const text = JSON.stringify(artifact);
    expect(text).toContain(`calendar 401 ${MARK} rejected`);
  });
});
