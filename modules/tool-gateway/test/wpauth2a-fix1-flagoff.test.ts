import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JsonValue } from "@jarvis/contracts";
import { createClassCPipeline, defaultClassCAdapters, firstWaveTools, type ClassCAdapter, type ToolDefinition, type ToolGatewayOptions } from "@jarvis/tool-gateway";
import { businessClassCAdaptersForTest } from "./support/class-c-adapter-keys.ts";
import { SCENARIOS, ScriptedTransport, runScenarios, type Observation } from "./support/class-c-baseline-harness.ts";
import { startClassCTestDb, type ClassCTestDb } from "./support/class-c-test-db.ts";

/**
 * WP-AUTH2a fiks-runde 1 (A-F1 m.fl.): FLAGG AV ER FORTSATT IDENTISK MED MAIN etter fiksene - ti ekstra scenarier som reviewer A la til (replay av en rad under utførelse, replay av `unverified`, rate limit, hengende preflight,
 * readback som feiler, tidsavbrudd + retry, klasse D-replay, `drive.move`/`drive.create_file` og GitHub 422 med produksjonsdefinisjonene). De utfyller de 23 i `wpauth2a-flag-off-differential.test.ts`.
 *
 * Fixturen (`fixtures/wpauth2a-fix1-main-extra-baseline.json`) er generert fra en REN `origin/main` (4d828c1c) av reviewer A. Regenerering (kun ved bevisst ny main): som i toppkommentaren i
 * `wpauth2a-flag-off-differential.test.ts` (ren kopi via `git archive`, harnessen kopiert uendret inn), og kjør DENNE filen der med `AUTH2A_WRITE_BASELINE=1 AUTH2A_BASE_SHA=<sha>`.
 * Generatormodusen er sikret (A-I8): den feiler HØYT i CI og i et tre som inneholder klasse C-pipelinen - den kan aldri stille hoppe over pariteten.
 * (Env-verdiene for flagget - `0`, `false`, `on`, `observer`, `enforce,observe`, ... - bevises til å gi INGEN pipeline-option av `apps/api/test/wpauth2a-class-c-wiring.test.ts`; uten option er gatewayen identisk med main, som dette beviser.)
 */
interface Baseline { baseline: string; baseline_sha: string; scenarios: Observation[] }
const FIXTURE = new URL("./fixtures/wpauth2a-fix1-main-extra-baseline.json", import.meta.url);
const WRITING = process.env["AUTH2A_WRITE_BASELINE"] === "1";
const baseline: Baseline = WRITING ? { baseline: "", baseline_sha: "", scenarios: [] } : (JSON.parse(readFileSync(fileURLToPath(FIXTURE), "utf8")) as Baseline);
const byId = new Map(baseline.scenarios.map((s) => [s.id, s]));

let db: ClassCTestDb;
beforeAll(async () => { db = await startClassCTestDb(); }, 240_000);
afterAll(async () => { await db?.stop(); }, 120_000);

const looseRecord = z.object({}).passthrough() as unknown as z.ZodType<Record<string, JsonValue>>;
const def = (over: Partial<ToolDefinition> & Pick<ToolDefinition, "capability_class" | "transport">): ToolDefinition => ({
  tool_id: "gen-c", action: "mutate", description: "syntetisk", input_schema: looseRecord, scopes: ["gen:write"], reversible: true,
  rollback_procedure: "rull tilbake manuelt", idempotent_external: false, timeout_ms: 2_000, rate_limit_per_minute: 1_000,
  credential_ref: "GEN_C_TOKEN", output_trust: "internal", ...over
}) as ToolDefinition;

const EXTRA_IDS: string[] = [];
function add(id: string, run: (env: Parameters<(typeof SCENARIOS)[number]["run"]>[0]) => Promise<void>): void {
  EXTRA_IDS.push(id);
  SCENARIOS.push({ id, run });
}

add("x.inflight", async (env) => {
  const t = new ScriptedTransport("x.inflight", { mutate: [{ external_id: "never" }] }); env.transports.push(t);
  const gw = env.make();
  gw.register(def({ capability_class: "C", transport: t }));
  await db.adminPool.query("INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status) VALUES ('tenant-a', 'x.inflight#k1', 'gen-c', 'mutate', 'reserved')");
  await env.run(gw, { tool_id: "gen-c", action: "mutate", parameters: { target: "a" }, idempotency_key: "x.inflight#k1" });
});
add("x.unverified_replay", async (env) => {
  const t = new ScriptedTransport("x.unverified_replay", { mutate: [{ external_id: "never" }] }); env.transports.push(t);
  const gw = env.make();
  gw.register(def({ capability_class: "C", transport: t }));
  await db.adminPool.query("INSERT INTO tool_executions (tenant_id, idempotency_key, tool_id, action, status, postcondition_reason, external_id) VALUES ('tenant-a', 'x.unverified_replay#k1', 'gen-c', 'mutate', 'unverified', 'postcondition_mismatch', 'e1')");
  await env.run(gw, { tool_id: "gen-c", action: "mutate", parameters: { target: "a" }, idempotency_key: "x.unverified_replay#k1" });
});
add("x.rate_limited", async (env) => {
  const t = new ScriptedTransport("x.rate_limited", { mutate: [{ external_id: "e" }] }); env.transports.push(t);
  const gw = env.make();
  gw.register(def({ capability_class: "C", transport: t, rate_limit_per_minute: 1 }));
  await env.run(gw, { tool_id: "gen-c", action: "mutate", parameters: { target: "a" }, idempotency_key: "x.rate_limited#k1" });
  await env.run(gw, { tool_id: "gen-c", action: "mutate", parameters: { target: "b" }, idempotency_key: "x.rate_limited#k2" });
});
add("x.c.preflight_hang", async (env) => {
  const t = new ScriptedTransport("x.c.preflight_hang", { read_state: ["hang"], mutate: [{ external_id: "e" }] }); env.transports.push(t);
  const gw = env.make();
  gw.register(def({ capability_class: "C", transport: t, timeout_ms: 60, preflight_action: "read_state" }));
  await env.run(gw, { tool_id: "gen-c", action: "mutate", parameters: { target: "a" }, idempotency_key: "x.c.preflight_hang#k1" });
});
add("x.c.readback_fails", async (env) => {
  const t = new ScriptedTransport("x.c.readback_fails", { read_state: [{ data: { v: 1 } }, { throw: "boom_500" }], mutate: [{ external_id: "e", data: { ok: true } }] }); env.transports.push(t);
  const gw = env.make();
  gw.register(def({ capability_class: "C", transport: t, preflight_action: "read_state" }));
  await env.run(gw, { tool_id: "gen-c", action: "mutate", parameters: { target: "a" }, idempotency_key: "x.c.readback_fails#k1" });
});
add("x.c.timeout_retry", async (env) => {
  const t = new ScriptedTransport("x.c.timeout_retry", { mutate: ["hang", { external_id: "e" }] }); env.transports.push(t);
  const gw = env.make();
  gw.register(def({ capability_class: "C", transport: t, timeout_ms: 40, idempotent_external: true }));
  await env.run(gw, { tool_id: "gen-c", action: "mutate", parameters: { target: "a" }, idempotency_key: "x.c.timeout_retry#k1" });
  await env.run(gw, { tool_id: "gen-c", action: "mutate", parameters: { target: "a" }, idempotency_key: "x.c.timeout_retry#k1" });
});
add("x.d.replay_succeeded", async (env) => {
  const t = new ScriptedTransport("x.d.replay_succeeded", { read_state: [{ data: { v: 1 } }, { data: { v: 2 } }], mutate: [{ external_id: "e" }] }); env.transports.push(t);
  const gw = env.make();
  gw.register(def({ tool_id: "gen-d", capability_class: "D", transport: t, preflight_action: "read_state", preflight_requires_target: true, postcondition_predicate: (a) => (a as { v?: number } | null)?.v === 2 }));
  await env.run(gw, { tool_id: "gen-d", action: "mutate", parameters: { target: "a" }, idempotency_key: "x.d.replay_succeeded#k1" });
  await env.run(gw, { tool_id: "gen-d", action: "mutate", parameters: { target: "a" }, idempotency_key: "x.d.replay_succeeded#k1" });
});
const driveMeta = (name: string, over: Record<string, JsonValue> = {}): JsonValue => ({ id: "f1", name, mimeType: "text/plain", trashed: false, parents: ["p1"], headRevisionId: "r1", modifiedTime: "2026-01-01T00:00:00.000Z", ...over });
add("x.prod.drive.move", async (env) => {
  const t = new ScriptedTransport("x.prod.drive.move", {
    get_metadata: [{ data: driveMeta("a") }, { data: driveMeta("b", { mimeType: "application/vnd.google-apps.folder", id: "p2" }) }, { data: driveMeta("a", { parents: ["p2"] }) }],
    move: [{ external_id: "f1", data: { id: "f1" } }]
  }); env.transports.push(t);
  const gw = env.make();
  gw.register(firstWaveTools({ drive: t }).find((d) => d.tool_id === "drive" && d.action === "move")!);
  await env.run(gw, { tool_id: "drive", action: "move", parameters: { file_id: "f1", new_parent_folder_id: "p2" }, idempotency_key: "x.prod.drive.move#k1" });
});
add("x.prod.drive.create_file", async (env) => {
  const t = new ScriptedTransport("x.prod.drive.create_file", {
    get_metadata: [{ data: driveMeta("nytt", { id: "nf1" }) }],
    create_file: [{ external_id: "nf1", data: { id: "nf1", name: "nytt" } }]
  }); env.transports.push(t);
  const gw = env.make();
  gw.register(firstWaveTools({ drive: t }).find((d) => d.tool_id === "drive" && d.action === "create_file")!);
  await env.run(gw, { tool_id: "drive", action: "create_file", parameters: { name: "nytt", content: "x" }, idempotency_key: "x.prod.drive.create_file#k1" });
});
add("x.prod.github.create_pr_conflict", async (env) => {
  const t = new ScriptedTransport("x.prod.github.create_pr_conflict", { create_pr: [{ throw: "github_api_error_422:Validation Failed" }] }); env.transports.push(t);
  const gw = env.make();
  gw.register(firstWaveTools({ github: t }).find((d) => d.tool_id === "github" && d.action === "create_pr")!);
  await env.run(gw, { tool_id: "github", action: "create_pr", parameters: { repo: "owner/repo", branch: "feature/x", title: "T" }, idempotency_key: "x.prod.github.create_pr_conflict#k1" });
});

const allAdapters = (): ClassCAdapter[] => [...defaultClassCAdapters(), ...businessClassCAdaptersForTest()];

function firstDifference(got: Observation, want: Observation): string {
  for (const key of ["results", "calls", "ledger", "audit"] as const) {
    if (JSON.stringify(got[key]) !== JSON.stringify(want[key])) return `${key}: fikk ${JSON.stringify(got[key]).slice(0, 400)} - main ${JSON.stringify(want[key]).slice(0, 400)}`;
  }
  return "ukjent forskjell";
}

async function diffsFor(extra: (() => Partial<ToolGatewayOptions>) | undefined): Promise<{ compared: number; diffs: string[] }> {
  const got = await runScenarios(db, extra, EXTRA_IDS);
  const diffs: string[] = [];
  for (const observation of got) {
    const want = byId.get(observation.id);
    if (want === undefined) diffs.push(`${observation.id}: finnes ikke i baseline`);
    else if (JSON.stringify(observation) !== JSON.stringify(want)) diffs.push(`${observation.id}: ${firstDifference(observation, want)}`);
  }
  return { compared: got.length, diffs };
}

describe("A-I8: generatormodusen kan aldri stille hoppe over pariteten", () => {
  it("AUTH2A_WRITE_BASELINE feiler HØYT i CI og i et tre som inneholder klasse C-pipelinen (generering er kun lov fra en ren origin/main)", () => {
    if (!WRITING) return;
    expect(process.env["CI"], "generatormodus er ikke tillatt i CI").toBeUndefined();
    expect(existsSync(fileURLToPath(new URL("../src/class-c-pipeline.ts", import.meta.url))), "generatormodus i et tre med klasse C-pipelinen ville kodet den nye atferden som «main»").toBe(false);
  });
});

describe.skipIf(WRITING)("fixturen (generert fra en ren origin/main av reviewer A)", () => {
  it("peker på en eksakt main-commit og dekker alle ti scenariene i riktig rekkefølge", () => {
    expect(baseline.baseline).toBe("origin/main");
    expect(baseline.baseline_sha).toMatch(/^[0-9a-f]{40}$/);
    expect(baseline.scenarios.map((s) => s.id)).toEqual(EXTRA_IDS);
    expect(EXTRA_IDS).toHaveLength(10);
  });

  it("er ikke triviell: replay, rate limit, hengende preflight, readback-feil og tidsavbrudd gir ekte ledger- og audit-rader", () => {
    const text = JSON.stringify(baseline.scenarios);
    for (const reason of ["execution_in_flight_or_outcome_unknown", "postcondition_mismatch", "tool_failed:tool_timeout"]) expect(text, reason).toContain(reason);
    for (const status of ["reserved", "unverified", "succeeded"]) expect(text, status).toContain(`"status":"${status}"`);
    expect(text).not.toContain("class_c"); // main har aldri et class_c-objekt
  });
});

describe.skipIf(WRITING)("flagg AV er identisk med main også for de ti ekstra scenariene (tre varianter)", () => {
  for (const [name, extra] of [
    ["ingen option (slik api/worker kobler det med flagget AV)", undefined],
    ["classCPipeline: undefined", () => ({ classCPipeline: undefined }) as never],
    ["pipeline konstruert i modus off MED alle adapterne", () => ({ classCPipeline: createClassCPipeline({ mode: "off", adapters: allAdapters() }) })]
  ] as const) {
    it(`${name}: NØYAKTIG samme resultat, transportkall, ledger og audit som main`, async () => {
      const { compared, diffs } = await diffsFor(extra);
      expect(compared).toBe(EXTRA_IDS.length);
      expect(diffs).toEqual([]);
    });
  }
});

describe.skipIf(WRITING)("kontrolltest: sammenligningen oppdager en forskjell når pipelinen er på", () => {
  it.each(["observe", "enforce"] as const)("med modus %s avviker NØYAKTIG de tre produksjonsdefinerte adapter-scenariene (class_c i audit, ekstra lesinger); resten er fortsatt identisk med main", async (mode) => {
    const { diffs } = await diffsFor(() => ({ classCPipeline: createClassCPipeline({ mode, adapters: allAdapters() }) }));
    const ids = diffs.map((d) => d.split(":")[0]).sort();
    expect(ids).toEqual(["x.prod.drive.create_file", "x.prod.drive.move", "x.prod.github.create_pr_conflict"]);
  });
});

describe.skipIf(!WRITING)("generering av baseline (KUN fra en ren origin/main, se toppkommentaren)", () => {
  it("skriver fixturen", async () => {
    const scenarios = await runScenarios(db, undefined, EXTRA_IDS);
    expect(scenarios.length).toBe(EXTRA_IDS.length);
    await writeFile(fileURLToPath(FIXTURE), `${JSON.stringify({ baseline: "origin/main", baseline_sha: process.env["AUTH2A_BASE_SHA"] ?? "", scenarios }, null, 1)}\n`);
  });
});
