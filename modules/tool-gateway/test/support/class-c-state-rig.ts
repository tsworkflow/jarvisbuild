import { z } from "zod";
import type pg from "pg";
import type { JsonValue } from "@jarvis/contracts";
import { KillSwitch, OwnerControls, PolicyGateway } from "@jarvis/policy";
import {
  ToolGateway,
  createClassCPipeline,
  type ClassCAdapter,
  type ClassCMode,
  type ToolDefinition,
  type ToolResult,
  type ToolTransport
} from "@jarvis/tool-gateway";
import { HARNESS_IDENTITY } from "./class-c-baseline-harness.ts";

/**
 * WP-AUTH2a fiks-runde 1: delt rigg for gateway-testene mot ekte (embedded) Postgres - et syntetisk klasse C-verktøy (`gen-c.mutate`) med en tilstandsfull falsk leverandør (`StateStore`) og en adapter som leser/vurderer/
 * leser tilbake. `gen-c.read_state` er registrert som KLASSE A (slik alle produksjonslesinger er; A-L6 avviser lesinger som ikke er klasse A eller handlingens egen preflight_action). Ingen nettverk.
 */
export interface Db { adminPool: pg.Pool; appPool: pg.Pool }

export class StateStore implements ToolTransport {
  value = "v0";
  rev = 1;
  readonly calls: string[] = [];
  reads = 0;
  hooks: {
    onRead?: (n: number) => void;
    failRead?: (n: number) => string | undefined;
    hangRead?: (n: number) => boolean;
    noEffect?: boolean;
    mutateThrows?: string;
    hangMutate?: boolean;
    readData?: (n: number) => JsonValue | undefined;
    mutateData?: JsonValue;
    beforeMutate?: () => Promise<void>;
  } = {};
  async invoke(action: string, parameters: Record<string, JsonValue>): Promise<{ external_id?: string; data?: JsonValue }> {
    this.calls.push(action);
    // `hidden_read` er en skjult transportlesing (ikke registrert som verktøy): lovlig for pipelinen KUN når den er handlingens preflight_action (A-L6).
    if (action === "read_state" || action === "hidden_read") {
      this.reads += 1;
      this.hooks.onRead?.(this.reads);
      if (this.hooks.hangRead?.(this.reads) === true) return new Promise<never>(() => undefined);
      const failure = this.hooks.failRead?.(this.reads);
      if (failure !== undefined) throw new Error(failure);
      const custom = this.hooks.readData?.(this.reads);
      if (custom !== undefined) return { data: custom };
      return { data: { value: this.value, rev: this.rev } };
    }
    if (action === "mutate") {
      if (this.hooks.beforeMutate) await this.hooks.beforeMutate();
      if (this.hooks.hangMutate === true) return new Promise<never>(() => undefined);
      if (this.hooks.mutateThrows !== undefined) throw new Error(this.hooks.mutateThrows);
      if (this.hooks.noEffect !== true) { this.value = String(parameters["value"]); this.rev += 1; }
      return { external_id: "ext-1", data: this.hooks.mutateData ?? { value: this.value } };
    }
    throw new Error(`unsupported_${action}`);
  }
}

const storeOf = (reads: Record<string, unknown>): { value: string; rev: number } => (reads["s"] as { data: { value: string; rev: number } }).data;

export function stateAdapter(over: Partial<ClassCAdapter> = {}): ClassCAdapter {
  return {
    key: "gen-c.mutate",
    validate: (p) => (typeof p["target"] === "string" && p["target"] !== "" && typeof p["value"] === "string" && p["value"] !== "" ? null : "bad_params"),
    before: {
      reads: (p) => [{ id: "s", action: "read_state", parameters: { target: p["target"] ?? null } }],
      judge: (p, reads) => (storeOf(reads).value === p["value"] ? { block: "no_change" } : { block: null }),
      snapshot: (_p, reads) => ({ state: { value: storeOf(reads).value }, context: { rev: storeOf(reads).rev } })
    },
    after: {
      reads: (p) => [{ id: "s", action: "read_state", parameters: { target: p["target"] ?? null } }],
      snapshot: (_p, _m, reads) => ({ state: { value: storeOf(reads).value }, context: { rev: storeOf(reads).rev } })
    },
    expect: (p) => [{ path: "value", op: "equals", value: p["value"] ?? null }],
    rollback: (p, _m, before) => ({
      kind: "compensating_action",
      steps: [{ tool_id: "gen-c", action: "mutate", parameters: { target: p["target"] ?? null, value: before.state["value"] ?? null } }],
      note: "Sett forrige verdi tilbake"
    }),
    ...over
  };
}

const strictParams = z.object({ target: z.string(), value: z.string() }).strict() as unknown as z.ZodType<Record<string, JsonValue>>;
const looseParams = z.object({}).passthrough() as unknown as z.ZodType<Record<string, JsonValue>>;

export interface Rig {
  gw: ToolGateway;
  store: StateStore;
  controls: OwnerControls;
  killSwitch: KillSwitch;
  run(params?: Record<string, JsonValue>, key?: string | null, extra?: Record<string, unknown>): Promise<ToolResult>;
}

export interface RigOptions {
  def?: Partial<ToolDefinition>;
  adapters?: ClassCAdapter[];
  defClass?: "B" | "C" | "D";
  readTimeoutMs?: number;
  /** Forsinkelse (ms) før readback-retryen; liten i tester som ikke trenger den. */
  readbackRetryDelayMs?: number;
  /** Ekstra tool-definisjoner som skal registreres (f.eks. en klasse B/D-lesing for A-L6-testene). */
  extraTools?: ToolDefinition[];
}

let keyCounter = 0;
export function makeRig(db: Db, mode: ClassCMode | "absent", options: RigOptions = {}): Rig {
  const store = new StateStore();
  const killSwitch = new KillSwitch();
  const controls = new OwnerControls(killSwitch);
  const policy = new PolicyGateway({
    devices: { approverFor: async () => undefined }, nonces: { consume: async () => true }, killSwitch, authority: { owner_person_id: "person-owner", owner_tenants: ["tenant-a"] }
  });
  const pipeline = mode === "absent"
    ? {}
    : { classCPipeline: createClassCPipeline({ mode, adapters: options.adapters ?? [stateAdapter()], readbackRetryDelayMs: options.readbackRetryDelayMs ?? 1, ...(options.readTimeoutMs !== undefined ? { readTimeoutMs: options.readTimeoutMs } : {}) }) };
  const gw = new ToolGateway(db.appPool, policy, { name: "t", get: async () => "cred" }, controls, undefined, {
    classDPipeline: { enforce: true, notifier: { ready: () => true, notify: async () => undefined } },
    credentialBinding: { owner_person_id: "person-owner", owner_tenants: ["tenant-a"], internalRefs: new Set<string>() },
    ...pipeline
  } as never);
  gw.register({
    tool_id: "gen-c", action: "read_state", description: "syntetisk lesing (klasse A)", input_schema: looseParams, capability_class: "A", scopes: ["gen:read"], reversible: true,
    rollback_procedure: "ingen (lesing)", idempotent_external: true, timeout_ms: 2_000, rate_limit_per_minute: 1_000, credential_ref: "GEN_C_TOKEN", output_trust: "internal", transport: store
  } as ToolDefinition);
  gw.register({
    tool_id: "gen-c", action: "mutate", description: "syntetisk", input_schema: strictParams, capability_class: options.defClass ?? "C", scopes: ["gen:write"], reversible: true,
    rollback_procedure: "sett forrige verdi tilbake", idempotent_external: true, timeout_ms: 2_000, rate_limit_per_minute: 1_000, credential_ref: "GEN_C_TOKEN", output_trust: "internal",
    transport: store, ...(options.defClass === "D" ? { preflight_action: "read_state", preflight_requires_target: true, postcondition_predicate: () => true } : {}), ...options.def
  } as ToolDefinition);
  for (const extra of options.extraTools ?? []) gw.register(extra);
  return {
    gw, store, controls, killSwitch,
    run: (params = { target: "t1", value: "v1" }, key, extra = {}) => {
      const idempotency_key = key === null ? undefined : (key ?? `fix1-gw-${(keyCounter += 1)}-${Date.now()}`);
      return gw.execute({ identity: HARNESS_IDENTITY, tool_id: "gen-c", action: "mutate", parameters: params, ...(idempotency_key !== undefined ? { idempotency_key } : {}), ...extra } as never);
    }
  };
}

export type LedgerRow = { status: string; external_id: string | null; before_state: unknown; after_state: unknown; postcondition_reason: string | null };
export async function ledgerRow(db: Db, key: string): Promise<LedgerRow | undefined> {
  const res = await db.adminPool.query("SELECT status, external_id, before_state, after_state, postcondition_reason FROM tool_executions WHERE idempotency_key = $1", [key]);
  return res.rows[0] as never;
}
export async function mark(db: Db): Promise<number> {
  return Number((await db.adminPool.query("SELECT COALESCE(MAX(audit_id), 0) AS m FROM audit_events")).rows[0].m);
}
export async function auditSince(db: Db, watermark: number): Promise<Array<{ type: string; reason: string | null; payload: Record<string, unknown> }>> {
  return (await db.adminPool.query("SELECT type, reason, payload FROM audit_events WHERE audit_id > $1 AND tenant_id = 'tenant-a' ORDER BY audit_id", [watermark])).rows as never;
}
export const classC = (row: { payload: Record<string, unknown> } | undefined): Record<string, any> => (row?.payload["class_c"] ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
