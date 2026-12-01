import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JobContract } from "@jarvis/contracts";
import { createPool, runMigrations } from "@jarvis/core";
import { startLeasedEmbeddedPostgres } from "@jarvis/core/testing";
import { InProcessWorker, PgTaskQueue } from "@jarvis/tasks";

/**
 * WP-SEC2 fiks-runde 1 (review B, L2): `tasks.last_error` lagret rå `err.message` fra jobbhandleren (worker.ts) og tok imot rå tekst i `PgTaskQueue.fail`. Nå redigeres teksten både i workeren (felles for alle WorkflowAdapter-er)
 * og i skriveren. Handleren kaster en feil med et SYNTETISK token (bygget sammensatt ved kjøring). Ekte embedded Postgres.
 */
const TOKEN = ["gh", "p_"].join("") + "Zx3Qk9Lm2Vb7Nc4Rt8Wy1Hd5Fs6Jg0Pa8TnX";
const MARK = "[REDACTED:github_token]";
let stop: (() => Promise<void>) | undefined;
let adminPool: pg.Pool;
let appPool: pg.Pool;
let queue: PgTaskQueue;

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-pg-fix1-tasks-"));
  const leased = await startLeasedEmbeddedPostgres((port) => new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port, persistent: false }));
  stop = leased.stop;
  await leased.postgres.createDatabase("jarvis_test");
  const base = { host: "127.0.0.1", port: leased.port, database: "jarvis_test" };
  adminPool = new pg.Pool({ ...base, user: "postgres", password: "pw" });
  adminPool.on("error", () => undefined);
  await runMigrations(adminPool);
  await adminPool.query("CREATE ROLE jarvis_fix1t LOGIN PASSWORD 'pw2'");
  await adminPool.query("GRANT jarvis_app TO jarvis_fix1t");
  await adminPool.query(`
    INSERT INTO tenants (tenant_id, name, kind) VALUES ('tenant-fix1t','Fix1','person');
    INSERT INTO people (person_id, display_name) VALUES ('person-owner','Eier');
    INSERT INTO person_tenants (person_id, tenant_id) VALUES ('person-owner','tenant-fix1t');
  `);
  appPool = createPool({ ...base, user: "jarvis_fix1t", password: "pw2" });
  queue = new PgTaskQueue(appPool);
}, 240_000);

afterAll(async () => {
  await appPool?.end();
  await adminPool?.end();
  await stop?.();
}, 120_000);

const contract = (): JobContract => ({
  task_id: `task-${randomUUID()}`, owner_person_id: "person-owner", tenant_id: "tenant-fix1t", goal: "feiler med token",
  acceptance_criteria: ["feiler"], input: { data: {}, trust_level: "internal", provenance: "test" },
  allowed_tools: [], allowed_memory_spaces: ["personal"], allowed_network_targets: [], agent_profile: "executive",
  model_budget_ore: 1000, retry_policy: { max_attempts: 1, backoff_seconds: 0 }, max_steps: 3
});
const lastError = async (taskId: string): Promise<string | null> => ((await adminPool.query("SELECT last_error FROM tasks WHERE task_id = $1", [taskId])).rows[0] as { last_error: string | null }).last_error;

describe("tasks.last_error er redigert", () => {
  it("worker: en handler som kaster en feil med token lagrer en redigert last_error (token innenfor og over en lang melding)", async () => {
    for (const message of [`upstream 401 ${TOKEN} avvist`, `${"x".repeat(400)} ${TOKEN} slutt`]) {
      const worker = new InProcessWorker(queue, 60);
      const job = contract();
      await queue.enqueue("tenant-fix1t", job);
      worker.register("executive", async () => { throw new Error(message); });
      expect(await worker.tick()).toBe(job.task_id);
      const stored = await lastError(job.task_id);
      expect(stored, "last_error").not.toContain(TOKEN);
      expect(stored, "last_error").not.toContain("Zx3Qk9Lm2Vb7");
      expect(stored).toContain(MARK);
      expect((await queue.get("tenant-fix1t", job.task_id))?.status).toBe("failed");
    }
  }, 30_000);

  it("skriveren: PgTaskQueue.fail redigerer selv en rå feiltekst fra en annen WorkflowAdapter-kaller", async () => {
    const job = contract();
    await queue.enqueue("tenant-fix1t", job);
    const claimed = await queue.claimNext("worker-fix1", 60, ["executive"]);
    expect(claimed?.task_id).toBe(job.task_id);
    expect(await queue.fail("tenant-fix1t", job.task_id, "worker-fix1", `rå feiltekst ${TOKEN}`)).toBe("failed");
    const stored = await lastError(job.task_id);
    expect(stored).toBe(`rå feiltekst ${MARK}`);
  }, 30_000);
});
