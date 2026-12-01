import { describe, expect, it } from "vitest";
import {
  VERIFY_DENY_REASONS,
  revalidateNavigationProof,
  type EntityStateSource,
  type EpochEvent,
  type EpochSource,
  type NavigationProof,
  type NavigationProofRevalidation,
  type RevalidateNavigationProofContext
} from "../src/index.ts";
import {
  DEVICE,
  ENTITY_A,
  ENTITY_B,
  ENTITY_C,
  NOW_MS,
  SESSION,
  T2_INPUTS,
  T3_INPUTS,
  USER,
  activeEntity,
  issueGrant,
  makeWorld,
  verifyWith,
  type World
} from "./support/grant-fixtures.ts";

async function verified(world: World): Promise<NavigationProof> {
  const result = await verifyWith(world, issueGrant(world));
  if (!result.ok) throw new Error(`forventet ok, fikk ${result.reason}`);
  return result.proof;
}

function ctxOf(world: World, overrides: Partial<RevalidateNavigationProofContext> = {}): RevalidateNavigationProofContext {
  return { now_ms: NOW_MS + 1_000, epochs: world.book, entities: world.entities, ...overrides };
}

function expectDenied(result: NavigationProofRevalidation, reason: string): Extract<NavigationProofRevalidation, { ok: false }> {
  if (result.ok) throw new Error(`forventet avvisning (${reason}), fikk ok`);
  expect(result.reason).toBe(reason);
  return result;
}

describe("revalidateNavigationProof: et verifisert bevis er en cache - gjeldende tilstand avgjør", () => {
  it("et ferskt bevis revalideres uten å forbruke jti (kan gjentas så lenge tilstanden er uendret)", async () => {
    const world = makeWorld();
    const proof = await verified(world);
    expect(world.replay.size).toBe(1);
    for (let i = 0; i < 5; i += 1) {
      const result = await revalidateNavigationProof(proof, ctxOf(world));
      expect(result).toEqual({ ok: true, restricted_finance_entity_ids: [] });
    }
    expect(world.replay.size).toBe(1);
  });

  const STALE: ReadonlyArray<readonly [string, EpochEvent, string]> = [
    ["medlemskap endret", { type: "membership_changed", user_id: USER, entity_id: ENTITY_A }, "stale_membership_epoch"],
    ["entitet suspendert", { type: "entity_suspended", entity_id: ENTITY_B }, "stale_empire_epoch"],
    ["entitet fjernet", { type: "entity_removed", entity_id: ENTITY_A }, "stale_empire_epoch"],
    ["entitet fjernet fra empire", { type: "entity_removed_from_empire", empire_id: "empire-1", entity_id: ENTITY_B }, "stale_empire_epoch"],
    ["empire-sammensetning endret", { type: "empire_composition_changed", empire_id: "empire-1" }, "stale_empire_epoch"],
    ["tier endret", { type: "tier_changed", entity_id: ENTITY_B }, "stale_tier_epoch"],
    ["Company Lock endret", { type: "company_lock_changed", entity_id: ENTITY_A }, "stale_policy_epoch"],
    ["sikkerhetspolicy endret", { type: "security_policy_changed" }, "stale_policy_epoch"]
  ];

  it.each(STALE.map((s) => [s[0], s[1], s[2]] as const))("%s etter verifikasjon => %s: det allerede verifiserte beviset dør umiddelbart", async (_label, event, reason) => {
    const world = makeWorld();
    const proof = await verified(world);
    world.book.apply(event);
    const result = expectDenied(await revalidateNavigationProof(proof, ctxOf(world)), reason);
    expect(result.security_event).toBeUndefined();
  });

  const REVOKED: ReadonlyArray<readonly [string, EpochEvent, string]> = [
    ["enhet tilbakekalt", { type: "device_revoked", device_key_id: DEVICE }, "device_revoked"],
    ["sesjon tilbakekalt", { type: "session_revoked", session_id: SESSION }, "session_revoked"],
    ["risiko eskalert", { type: "risk_escalated", user_id: USER, at_ms: NOW_MS }, "risk_revoked"]
  ];

  it.each(REVOKED.map((s) => [s[0], s[1], s[2]] as const))("%s etter verifikasjon => %s med sikkerhetshendelse uten presenter-felt", async (_label, event, reason) => {
    const world = makeWorld();
    const proof = await verified(world);
    world.book.apply(event);
    const result = expectDenied(await revalidateNavigationProof(proof, ctxOf(world)), reason);
    expect(result.security_event).toEqual({
      kind: "revoked_credential_used",
      reason,
      claims_verified: true,
      jti: proof.jti,
      user_id: USER,
      empire_id: proof.empire_id,
      grant_session_id: SESSION,
      grant_device_key_id: DEVICE
    });
  });

  it("hendelser som ikke berører beviset lar det stå", async () => {
    const world = makeWorld();
    const proof = await verified(world);
    for (const event of [
      { type: "tier_changed", entity_id: ENTITY_C },
      { type: "membership_changed", user_id: "user-2", entity_id: ENTITY_A },
      { type: "device_revoked", device_key_id: "dev-other" }
    ] as const) {
      world.book.apply(event);
      expect((await revalidateNavigationProof(proof, ctxOf(world))).ok).toBe(true);
    }
  });

  it("restricted finans etter verifikasjon: navigasjon fortsetter, men entiteten pekes ut for step-up", async () => {
    const world = makeWorld();
    const proof = await verified(world);
    world.book.apply({ type: "finance_restricted", entity_id: ENTITY_B });
    world.book.apply({ type: "finance_restricted", entity_id: ENTITY_C });
    expect(await revalidateNavigationProof(proof, ctxOf(world))).toEqual({ ok: true, restricted_finance_entity_ids: [ENTITY_B] });
  });

  it("levende inventar sjekkes også uten epoke-bump: kapabilitet som løfter gulvet gir tier_exceeds_grant, suspendert entitet gir entity_not_active", async () => {
    const lifted = makeWorld();
    const liftedProof = await verified(lifted);
    lifted.entities.set(ENTITY_A, activeEntity(T3_INPUTS));
    expectDenied(await revalidateNavigationProof(liftedProof, ctxOf(lifted)), "tier_exceeds_grant");

    const lowered = makeWorld();
    const loweredProof = await verified(lowered);
    lowered.entities.set(ENTITY_B, activeEntity({ ...T2_INPUTS, resources: [], data_classes: [], authority_class: "A" }));
    expectDenied(await revalidateNavigationProof(loweredProof, ctxOf(lowered)), "tier_mismatch");

    const suspended = makeWorld();
    const suspendedProof = await verified(suspended);
    suspended.entities.set(ENTITY_A, { ...activeEntity(), lifecycle: "suspended" });
    expectDenied(await revalidateNavigationProof(suspendedProof, ctxOf(suspended)), "entity_not_active");
  });

  it("klokkens nedre grense (B-L8): now_ms før verifikasjonstidspunktet minus klokkeskjev (5 s) er invalid_context og rører ingen port; på grensen og senere er det ok", async () => {
    const world = makeWorld();
    const proof = await verified(world);
    let touched = 0;
    const epochs: EpochSource = { read: (scope) => { touched += 1; return world.book.read(scope); } };
    for (const now of [0, 1, proof.verified_at_ms - 60_000, proof.verified_at_ms - 5_001]) {
      expectDenied(await revalidateNavigationProof(proof, ctxOf(world, { now_ms: now, epochs })), "invalid_context");
    }
    expect(touched).toBe(0);
    expect((await revalidateNavigationProof(proof, ctxOf(world, { now_ms: proof.verified_at_ms - 5_000 }))).ok).toBe(true);
    expect((await revalidateNavigationProof(proof, ctxOf(world, { now_ms: proof.verified_at_ms }))).ok).toBe(true);
  });

  it("utløp: levende til og med expires_at_ms - 1, dødt fra expires_at_ms", async () => {
    const world = makeWorld();
    const proof = await verified(world);
    expect((await revalidateNavigationProof(proof, ctxOf(world, { now_ms: proof.expires_at_ms - 1 }))).ok).toBe(true);
    expectDenied(await revalidateNavigationProof(proof, ctxOf(world, { now_ms: proof.expires_at_ms })), "expired");
    expectDenied(await revalidateNavigationProof(proof, ctxOf(world, { now_ms: proof.expires_at_ms + 60_000 })), "expired");
  });

  it("kun bevis laget av verifikasjonen godtas: kopi, JSON-runde, klone og håndlaget bevis er invalid_proof og rører ingen port", async () => {
    const world = makeWorld();
    const proof = await verified(world);
    let touched = 0;
    const epochs: EpochSource = { read: (scope) => { touched += 1; return world.book.read(scope); } };
    const entities: EntityStateSource = { statesOf: (ids) => { touched += 1; return world.entities.statesOf(ids); } };
    const candidates: unknown[] = [{ ...proof }, JSON.parse(JSON.stringify(proof)), structuredClone(proof), Object.create(proof), null, undefined, "proof", 7];
    for (const candidate of candidates) {
      expectDenied(await revalidateNavigationProof(candidate as NavigationProof, ctxOf(world, { epochs, entities })), "invalid_proof");
    }
    expect(touched).toBe(0);
  });

  it("ugyldig kontekst er invalid_context (aldri et kast)", async () => {
    const world = makeWorld();
    const proof = await verified(world);
    const bad: unknown[] = [
      undefined,
      null,
      7,
      {},
      { ...ctxOf(world), now_ms: Number.NaN },
      { ...ctxOf(world), now_ms: -1 },
      { ...ctxOf(world), now_ms: NOW_MS + 0.5 },
      { ...ctxOf(world), epochs: undefined },
      { ...ctxOf(world), epochs: {} },
      { ...ctxOf(world), entities: null },
      { ...ctxOf(world), entities: {} }
    ];
    for (const ctx of bad) expectDenied(await revalidateNavigationProof(proof, ctx as never), "invalid_context");
  });

  it("kildene feiler lukket: kast og avvist løfte gir epoke-/entitetskilde utilgjengelig, aldri ok", async () => {
    const world = makeWorld();
    const proof = await verified(world);
    expectDenied(await revalidateNavigationProof(proof, ctxOf(world, { epochs: { read: () => { throw new Error("db down"); } } })), "epoch_source_unavailable");
    expectDenied(await revalidateNavigationProof(proof, ctxOf(world, { epochs: { read: () => Promise.reject(new Error("db down")) } })), "epoch_source_unavailable");
    expectDenied(await revalidateNavigationProof(proof, ctxOf(world, { epochs: { read: () => ({ nope: true }) as never } })), "epoch_source_invalid");
    expectDenied(await revalidateNavigationProof(proof, ctxOf(world, { entities: { statesOf: () => { throw new Error("db down"); } } })), "entity_source_unavailable");
    expectDenied(await revalidateNavigationProof(proof, ctxOf(world, { entities: { statesOf: () => ({}) as never } })), "entity_source_unavailable");
    expectDenied(await revalidateNavigationProof(proof, ctxOf(world, { entities: { statesOf: () => new Map() } })), "entity_unresolved");
  });

  it("invalid_proof er en kjent avvisningskode", () => {
    expect(VERIFY_DENY_REASONS).toContain("invalid_proof");
  });
});
