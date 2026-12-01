import { describe, expect, it } from "vitest";
import type { JobContract, JsonValue } from "@jarvis/contracts";
import { InProcessWorker, type ClaimedTask, type TaskView, type WorkflowAdapter } from "@jarvis/tasks";

/**
 * WP-SEC2 fiks-runde 1 (review B, L2): `InProcessWorker` redigerer en handlers feiltekst FØR den sendes til `WorkflowAdapter.fail`, slik at ALLE adaptere (ikke bare `PgTaskQueue`, som redigerer i skriveren også) får en ren
 * tekst. Denne testen bruker en adapter som IKKE selv redigerer (en fremtidig annen kø-teknologi bak `WorkflowAdapter`), så den dreper mutanten som fjerner skanningen i workeren (TQ1). Ingen DB, ingen nett.
 */
const TOKEN = ["gh", "p_"].join("") + "Zx3Qk9Lm2Vb7Nc4Rt8Wy1Hd5Fs6Jg0Pa8TnX";
const MARK = "[REDACTED:github_token]";

const contract = (): JobContract => ({
  task_id: "task-fix1-worker", owner_person_id: "person-owner", tenant_id: "tenant-fix1w", goal: "feiler med token",
  acceptance_criteria: ["feiler"], input: { data: {}, trust_level: "internal", provenance: "test" },
  allowed_tools: [], allowed_memory_spaces: ["personal"], allowed_network_targets: [], agent_profile: "executive",
  model_budget_ore: 1000, retry_policy: { max_attempts: 1, backoff_seconds: 0 }, max_steps: 3
});

/** Rå adapter uten egen redaksjon: lagrer akkurat det workeren sender. */
class RecordingAdapter implements WorkflowAdapter {
  failed: string[] = [];
  private claimed = false;
  async enqueue(): Promise<void> { /* ikke brukt */ }
  async claimNext(): Promise<ClaimedTask | null> {
    if (this.claimed) return null;
    this.claimed = true;
    return { task_id: "task-fix1-worker", tenant_id: "tenant-fix1w", contract: contract(), attempts: 1, checkpoint: null };
  }
  async saveCheckpoint(_t: string, _i: string, _w: string, _c: Record<string, JsonValue>): Promise<boolean> { return true; }
  async complete(): Promise<boolean> { return true; }
  async fail(_t: string, _i: string, _w: string, error: string): Promise<"created" | "failed" | "stale"> { this.failed.push(error); return "failed"; }
  async markCancelled(): Promise<boolean> { return true; }
  async renewLease(): Promise<boolean> { return true; }
  async get(): Promise<TaskView | null> { return null; }
  async requestCancel(): Promise<"cancelled" | "requested" | "not_cancellable"> { return "not_cancellable"; }
  async isCancelRequested(): Promise<boolean> { return false; }
}

describe("InProcessWorker: feiltekst til WorkflowAdapter.fail er redigert (også for en adapter som ikke redigerer selv)", () => {
  for (const [label, message] of [["token inni teksten", `upstream 401 ${TOKEN} avvist`], ["token etter en lang prefikstekst", `${"x".repeat(400)} ${TOKEN} slutt`]] as const) {
    it(label, async () => {
      const adapter = new RecordingAdapter();
      const worker = new InProcessWorker(adapter, 60);
      worker.register("executive", async () => { throw new Error(message); });
      expect(await worker.tick()).toBe("task-fix1-worker");
      expect(adapter.failed).toHaveLength(1);
      const sent = adapter.failed[0] as string;
      expect(sent).not.toContain(TOKEN);
      expect(sent).not.toContain("Zx3Qk9Lm2Vb7");
      expect(sent).toContain(MARK);
    });
  }
  it("en vanlig feil er uendret (ingen falsk redaksjon)", async () => {
    const adapter = new RecordingAdapter();
    const worker = new InProcessWorker(adapter, 60);
    worker.register("executive", async () => { throw new Error("ingen handler for agentprofil verifier"); });
    await worker.tick();
    expect(adapter.failed).toEqual(["ingen handler for agentprofil verifier"]);
  });
});
