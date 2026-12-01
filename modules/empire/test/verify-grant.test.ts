import { IdentityContextSchema } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import {
  EMPIRE_GRANT_DEFAULT_CLOCK_SKEW_MS,
  EMPIRE_GRANT_MAX_CLOCK_SKEW_MS,
  EMPIRE_GRANT_MAX_TTL_MS,
  EMPIRE_POSSESSION_WINDOW_MS,
  VERIFY_DENY_REASONS,
  computeEntitySetHash,
  empireGrantSigningBytes,
  isNavigationProofUnexpired,
  isVerifiedNavigationProof,
  revalidateNavigationProof,
  verifyEmpireGrant,
  type EmpireGrant,
  type EmpireGrantVerification,
  type EntityStateSource,
  type EpochEvent,
  type EpochReading,
  type EpochSource,
  type GrantVerifier,
  type NavigationProof,
  type ReplayGuard
} from "../src/index.ts";
import { instantFromMs } from "../src/instant.ts";
import {
  DEVICE,
  EMPIRE,
  ENTITY_A,
  ENTITY_B,
  ENTITY_C,
  NOW_MS,
  SESSION,
  T1_INPUTS,
  T2_INPUTS,
  T3_INPUTS,
  T4_INPUTS,
  USER,
  activeEntity,
  issueGrant,
  makeWorld,
  payloadOf,
  presenterFor,
  verifyWith,
  type World
} from "./support/grant-fixtures.ts";

function expectOk(result: EmpireGrantVerification): NavigationProof {
  if (!result.ok) throw new Error(`forventet ok, fikk ${result.reason}`);
  return result.proof;
}

function expectDenied(result: EmpireGrantVerification, reason: string): Extract<EmpireGrantVerification, { ok: false }> {
  if (result.ok) throw new Error(`forventet avvisning (${reason}), fikk ok`);
  expect(result.reason).toBe(reason);
  return result;
}

describe("K4: gyldig grant gir et NAVIGASJONSBEVIS (aldri en verktøy-/DB-autorisasjon)", () => {
  it("godtar et gyldig, signert grant med gyldig besittelsesbevis og leverer et frosset, verifisert bevis", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const proof = expectOk(await verifyWith(world, grant));
    expect(proof.kind).toBe("empire_navigation_proof");
    expect(proof.purpose).toBe("navigation_only");
    expect(proof.jti).toBe(grant.jti);
    expect(proof.user_id).toBe(USER);
    expect(proof.session_id).toBe(SESSION);
    expect(proof.device_key_id).toBe(DEVICE);
    expect(proof.empire_id).toBe(EMPIRE);
    expect(proof.tier).toBe("T2");
    expect(proof.auth_strength).toBe("signed");
    expect(proof.entities).toEqual(grant.entities);
    expect(proof.entity_set_hash).toBe(grant.entity_set_hash);
    expect(proof.expires_at_ms).toBe(Date.parse(grant.expires_at));
    expect(proof.issued_at_ms).toBe(Date.parse(grant.issued_at));
    expect(proof.verified_at_ms).toBe(NOW_MS);
    expect(proof.epochs).toEqual({ membership_epoch: 0, policy_epoch: 0, tier_epoch: 0, empire_epoch: 0 });
    expect(proof.restricted_finance_entity_ids).toEqual([]);
    expect(Object.isFrozen(proof)).toBe(true);
    expect(Object.isFrozen(proof.entities)).toBe(true);
    expect(isVerifiedNavigationProof(proof)).toBe(true);
  });

  it("beviset dekker bare navigasjon: oppgir hva det IKKE dekker, og kan ikke tolkes som identitet/verktøytoken", async () => {
    const world = makeWorld();
    const proof = expectOk(await verifyWith(world, issueGrant(world)));
    expect([...proof.does_not_cover].sort()).toEqual(["class_d_action", "cross_empire", "finance_restricted_capability", "higher_tier_entity", "tool_or_db_authorization"]);
    expect(Object.keys(proof).sort()).toEqual(
      [
        "auth_strength", "device_key_id", "does_not_cover", "empire_id", "entities", "entity_set_hash", "epochs", "expires_at_ms", "issued_at_ms", "jti", "kind",
        "purpose", "restricted_finance_entity_ids", "session_id", "tier", "user_id", "verified_at_ms"
      ].sort()
    );
    // Ingen av feltene Policy Gateway/Tool Gateway leser (tenant_id, person_id, memory_space_id, approval ...) finnes.
    for (const field of ["tenant_id", "person_id", "memory_space_id", "device_id", "channel", "approval", "identity", "parameters"]) {
      expect(field in proof, field).toBe(false);
    }
    expect(IdentityContextSchema.safeParse(proof).success).toBe(false);
  });

  it("et strukturelt likt, håndlaget (eller kopiert) bevis gjenkjennes ikke som verifisert", async () => {
    const world = makeWorld();
    const proof = expectOk(await verifyWith(world, issueGrant(world)));
    expect(isVerifiedNavigationProof({ ...proof })).toBe(false);
    expect(isVerifiedNavigationProof(JSON.parse(JSON.stringify(proof)))).toBe(false);
    expect(isVerifiedNavigationProof(structuredClone(proof))).toBe(false);
    expect(isVerifiedNavigationProof(Object.create(proof))).toBe(false);
    expect(isVerifiedNavigationProof(null)).toBe(false);
    expect(isVerifiedNavigationProof(undefined)).toBe(false);
    expect(isVerifiedNavigationProof("empire_navigation_proof")).toBe(false);
  });

  it("beviset er tidsbegrenset: ikke utløpt kun til grantets utløp (aldri langlevd bærer)", async () => {
    const world = makeWorld();
    const proof = expectOk(await verifyWith(world, issueGrant(world)));
    expect(isNavigationProofUnexpired(proof, NOW_MS)).toBe(true);
    expect(isNavigationProofUnexpired(proof, proof.expires_at_ms - 1)).toBe(true);
    expect(isNavigationProofUnexpired(proof, proof.expires_at_ms)).toBe(false);
    expect(isNavigationProofUnexpired(proof, proof.expires_at_ms + 1)).toBe(false);
    expect(isNavigationProofUnexpired({ ...proof }, NOW_MS)).toBe(false);
    expect(isNavigationProofUnexpired(proof, Number.NaN)).toBe(false);
    expect(isNavigationProofUnexpired(proof, NOW_MS + 0.5)).toBe(false);
    expect(proof.expires_at_ms - proof.issued_at_ms).toBeLessThanOrEqual(EMPIRE_GRANT_MAX_TTL_MS);
  });

  it("restricted finans: grantet består som navigasjon, men beviset peker ut entitetene som krever step-up for finans/restricted", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    world.book.apply({ type: "finance_restricted", entity_id: ENTITY_B });
    world.book.apply({ type: "finance_restricted", entity_id: ENTITY_C });
    const proof = expectOk(await verifyWith(world, grant));
    expect(proof.restricted_finance_entity_ids).toEqual([ENTITY_B]);
  });

  it("alle avvisningsgrunner er kjente, unike koder", () => {
    expect(new Set(VERIFY_DENY_REASONS).size).toBe(VERIFY_DENY_REASONS.length);
    for (const reason of VERIFY_DENY_REASONS) expect(reason).toMatch(/^[a-z0-9_]+$/);
  });
});

describe("K4: struktur og kontekst (avvises før noen port brukes)", () => {
  const malformed: ReadonlyArray<readonly [string, unknown]> = [
    ["undefined", undefined],
    ["null", null],
    ["tall", 7],
    ["streng", "grant"],
    ["liste", []],
    ["tomt objekt", {}]
  ];

  it.each(malformed.map((m) => [m[0], m[1]] as const))("%s => malformed_grant uten at noen port kalles", async (_label, value) => {
    const world = makeWorld();
    const result = await verifyWith(world, value);
    expectDenied(result, "malformed_grant");
    expect(world.verifier.calls).toEqual({ grant: 0, possession: 0 });
    expect(world.entities.calls).toBe(0);
    expect(world.replay.size).toBe(0);
  });

  it("ukjent felt (.strict()) og manglende felt avvises", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    expectDenied(await verifyWith(world, { ...grant, tenant_id: "t1" }), "malformed_grant");
    const withoutJti: Record<string, unknown> = { ...grant };
    delete withoutJti["jti"];
    expectDenied(await verifyWith(world, withoutJti), "malformed_grant");
  });

  it("direkte kall uten kontekst eller med en kontekst som ikke er et objekt gir invalid_context (aldri et kast)", async () => {
    const grant = issueGrant(makeWorld());
    for (const ctx of [undefined, null, 7, "ctx", [], {}]) {
      const result = await verifyEmpireGrant(grant, ctx as never);
      expectDenied(result, "invalid_context");
    }
  });

  it("verifikasjonen kaster aldri: fiendtlige innganger (kastende getter/proxy) gir en avvisning", async () => {
    const world = makeWorld();
    const hostile = new Proxy({}, { get() { throw new Error("boom"); }, ownKeys() { throw new Error("boom"); }, getOwnPropertyDescriptor() { throw new Error("boom"); } });
    const result = await verifyWith(world, hostile);
    expect(result.ok).toBe(false);
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    expect((await verifyWith(world, circular)).ok).toBe(false);
  });

  it("ugyldig kontekst gir invalid_context (ikke et kast): klokke, skjev, styrke, manglende porter, presenter", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const cases: Array<[string, Parameters<typeof verifyWith>[2]]> = [
      ["now_ms NaN", { now_ms: Number.NaN }],
      ["now_ms flyttall", { now_ms: NOW_MS + 0.5 }],
      ["now_ms Infinity", { now_ms: Number.POSITIVE_INFINITY }],
      ["now_ms negativ", { now_ms: -1 }],
      ["skjev negativ", { clock_skew_ms: -1 }],
      ["skjev over taket", { clock_skew_ms: EMPIRE_GRANT_MAX_CLOCK_SKEW_MS + 1 }],
      ["skjev NaN", { clock_skew_ms: Number.NaN }],
      ["skjev flyttall", { clock_skew_ms: 1.5 }],
      ["ukjent min_auth_strength", { min_auth_strength: "root" as never }],
      ["verifier mangler", { ctx: { verifier: undefined as never } }],
      ["verifier uten metoder", { ctx: { verifier: {} as never } }],
      ["epochs mangler", { ctx: { epochs: undefined as never } }],
      ["entities mangler", { ctx: { entities: null as never } }],
      ["replay mangler", { ctx: { replay: {} as never } }],
      ["presenter mangler", { ctx: { presenter: undefined as never } }],
      ["presenter uten bevis", { ctx: { presenter: { session_id: SESSION, device_key_id: DEVICE } as never } }],
      ["presenter med tom sesjon", { ctx: { presenter: { session_id: "", device_key_id: DEVICE, proof: { signature: "x".repeat(88), presented_at: instantFromMs(NOW_MS) } } } }]
    ];
    for (const [label, options] of cases) {
      const result = await verifyWith(world, grant, options);
      expect(result.ok, label).toBe(false);
      expect(!result.ok && result.reason, label).toBe("invalid_context");
    }
    expect(world.replay.size).toBe(0);
  });

  it("skjev på akkurat taket (30 s) er gyldig konfigurasjon; 0 er gyldig (streng)", async () => {
    const world = makeWorld();
    expectOk(await verifyWith(world, issueGrant(world), { clock_skew_ms: EMPIRE_GRANT_MAX_CLOCK_SKEW_MS }));
    expectOk(await verifyWith(world, issueGrant(world), { clock_skew_ms: 0 }));
  });
});

describe("K4: kanonisk entitetssett og entity_set_hash", () => {
  it("usortert entitetsliste avvises (entities_not_canonical), selv med gyldig signatur", async () => {
    const world = makeWorld();
    const base = issueGrant(world);
    const reversed = [...base.entities].reverse();
    const payload = payloadOf(base);
    const unsorted = { ...payload, entities: reversed };
    const signed = { ...unsorted, signature: world.keys.signGrantBytes(empireGrantSigningBytes(unsorted)) };
    expectDenied(await verifyWith(world, signed), "entities_not_canonical");
  });

  it("duplikat i entitetslisten avvises", async () => {
    const world = makeWorld();
    const base = issueGrant(world);
    const payload = payloadOf(base);
    const dup = { ...payload, entities: [base.entities[0], base.entities[0]] as never };
    const signed = { ...dup, signature: world.keys.signGrantBytes(empireGrantSigningBytes(dup)) };
    expectDenied(await verifyWith(world, signed), "entities_not_canonical");
  });

  it("entity_set_hash må stemme med det oppgitte settet (stille utvidelse/forvirring avvises), selv med gyldig signatur", async () => {
    const world = makeWorld();
    const base = issueGrant(world);
    const payload = payloadOf(base);
    const widened = { ...payload, entities: [...base.entities, { entity_id: ENTITY_C, role: "owner" }] };
    // Hashen er fra det opprinnelige settet - en utsteder som «utvider» uten ny hash avvises.
    const signedWidened = { ...widened, signature: world.keys.signGrantBytes(empireGrantSigningBytes(widened)) };
    expectDenied(await verifyWith(world, signedWidened), "entity_set_hash_mismatch");
    // Rolleendring uten ny hash avvises også.
    const roleChanged = { ...payload, entities: [{ ...base.entities[0], role: "viewer" } as never, base.entities[1] as never] };
    const signedRole = { ...roleChanged, signature: world.keys.signGrantBytes(empireGrantSigningBytes(roleChanged)) };
    expectDenied(await verifyWith(world, signedRole), "entity_set_hash_mismatch");
    // En hash fra et ANNET sett avvises.
    const foreignHash = { ...payload, entity_set_hash: computeEntitySetHash([{ entity_id: ENTITY_C, role: "owner" }]) };
    const signedForeign = { ...foreignHash, signature: world.keys.signGrantBytes(empireGrantSigningBytes(foreignHash)) };
    expectDenied(await verifyWith(world, signedForeign), "entity_set_hash_mismatch");
  });
});

describe("K4: TTL maks 5 min (uansett hva utsteder sier), klokkeskjev og utløp", () => {
  const issuedAt = (offsetMs: number): string => instantFromMs(NOW_MS + offsetMs);

  it("TTL akkurat 5 minutter godtas; 5 minutter + 1 ms avvises (også når utstederen har signert det)", async () => {
    const world = makeWorld();
    const issued = NOW_MS - 1_000;
    expectOk(await verifyWith(world, issueGrant(world, { issued_at: instantFromMs(issued), expires_at: instantFromMs(issued + EMPIRE_GRANT_MAX_TTL_MS) })));
    const tooLong = issueGrant(world, { issued_at: instantFromMs(issued), expires_at: instantFromMs(issued + EMPIRE_GRANT_MAX_TTL_MS + 1) });
    expectDenied(await verifyWith(world, tooLong), "ttl_exceeded");
    expect(world.replay.size).toBe(1);
  });

  it("session_grants sin 15-minuttersvarighet avvises som ttl_exceeded", async () => {
    const world = makeWorld();
    const issued = NOW_MS - 1_000;
    const grant = issueGrant(world, { issued_at: instantFromMs(issued), expires_at: instantFromMs(issued + 15 * 60_000) });
    expectDenied(await verifyWith(world, grant), "ttl_exceeded");
  });

  it("utløp lik eller før utstedelse avvises som ttl_exceeded", async () => {
    const world = makeWorld();
    const equal = issueGrant(world, { issued_at: issuedAt(-1_000), expires_at: issuedAt(-1_000) });
    expectDenied(await verifyWith(world, equal), "ttl_exceeded");
    const before = issueGrant(world, { issued_at: issuedAt(-1_000), expires_at: issuedAt(-2_000) });
    expectDenied(await verifyWith(world, before), "ttl_exceeded");
  });

  it("utløp: expires_at == nå er utløpt; expires_at == nå + 1 ms er gyldig", async () => {
    const world = makeWorld();
    expectDenied(await verifyWith(world, issueGrant(world, { issued_at: issuedAt(-60_000), expires_at: issuedAt(0) })), "expired");
    expectDenied(await verifyWith(world, issueGrant(world, { issued_at: issuedAt(-60_000), expires_at: issuedAt(-1) })), "expired");
    expectOk(await verifyWith(world, issueGrant(world, { issued_at: issuedAt(-60_000), expires_at: issuedAt(1) })));
  });

  it("klokkeskjev: utstedt i fremtiden godtas opp til toleransen (standard 5 s) og ikke 1 ms mer", async () => {
    const world = makeWorld();
    const skew = EMPIRE_GRANT_DEFAULT_CLOCK_SKEW_MS;
    expectOk(await verifyWith(world, issueGrant(world, { issued_at: issuedAt(skew), expires_at: issuedAt(skew + 60_000) })));
    expectDenied(await verifyWith(world, issueGrant(world, { issued_at: issuedAt(skew + 1), expires_at: issuedAt(skew + 60_000) })), "issued_in_future");
  });

  it("klokkeskjev er konfigurerbart: 0 gir ingen toleranse; økt toleranse åpner kun så langt som konfigurert", async () => {
    const world = makeWorld();
    expectDenied(await verifyWith(world, issueGrant(world, { issued_at: issuedAt(1), expires_at: issuedAt(60_000) }), { clock_skew_ms: 0 }), "issued_in_future");
    expectOk(await verifyWith(world, issueGrant(world, { issued_at: issuedAt(0), expires_at: issuedAt(60_000) }), { clock_skew_ms: 0 }));
    expectOk(await verifyWith(world, issueGrant(world, { issued_at: issuedAt(20_000), expires_at: issuedAt(80_000) }), { clock_skew_ms: 20_000 }));
    expectDenied(await verifyWith(world, issueGrant(world, { issued_at: issuedAt(20_001), expires_at: issuedAt(80_000) }), { clock_skew_ms: 20_000 }), "issued_in_future");
  });

  it("skjev gir aldri lengre levetid: utløpssjekken har ingen toleranse", async () => {
    const world = makeWorld();
    expectDenied(await verifyWith(world, issueGrant(world, { issued_at: issuedAt(-60_000), expires_at: issuedAt(0) }), { clock_skew_ms: EMPIRE_GRANT_MAX_CLOCK_SKEW_MS }), "expired");
  });
});

describe("K4: tier-gate og autentiseringsstyrke", () => {
  it("T4 dekkes aldri av et vanlig, sømløst grant (tier_not_grantable)", async () => {
    const world = makeWorld();
    world.entities.set(ENTITY_A, activeEntity(T4_INPUTS));
    world.entities.set(ENTITY_B, activeEntity(T4_INPUTS));
    expectDenied(await verifyWith(world, issueGrant(world, { tier: "T4" })), "tier_not_grantable");
    expect(world.replay.size).toBe(0);
  });

  it("passiv autentisering gir aldri et grant (auth_too_weak); active og signed godtas", async () => {
    const world = makeWorld();
    expectDenied(await verifyWith(world, issueGrant(world, { auth_strength: "passive" })), "auth_too_weak");
    expectOk(await verifyWith(world, issueGrant(world, { auth_strength: "active" })));
    expectOk(await verifyWith(world, issueGrant(world, { auth_strength: "signed" })));
  });

  it("min_auth_strength kan bare stramme inn: signed kreves når konteksten ber om det, og passive kan ikke svekke standarden", async () => {
    const world = makeWorld();
    expectDenied(await verifyWith(world, issueGrant(world, { auth_strength: "active" }), { min_auth_strength: "signed" }), "auth_too_weak");
    expectOk(await verifyWith(world, issueGrant(world, { auth_strength: "signed" }), { min_auth_strength: "signed" }));
    expectDenied(await verifyWith(world, issueGrant(world, { auth_strength: "passive" }), { min_auth_strength: "passive" }), "auth_too_weak");
  });
});

describe("K4: signatur (injisert GrantVerifier-port, Ed25519)", () => {
  it("avviser en signatur fra feil nøkkel og rapporterer en sikkerhetshendelse uten å tilskrive ubekreftede påstander", async () => {
    const world = makeWorld();
    const other = makeWorld();
    const forged = issueGrant(other, { jti: "jti-forged-0000000001" });
    const result = expectDenied(await verifyWith(world, forged), "invalid_signature");
    expect(result.security_event).toMatchObject({ kind: "grant_forged_suspected", claims_verified: false, reason: "invalid_signature" });
    expect(Object.keys(result.security_event ?? {})).not.toContain("user_id");
    expect(world.entities.calls).toBe(0);
    expect(world.replay.size).toBe(0);
  });

  it("enhver endring av et signert felt gir invalid_signature (signaturen binder alle felt)", async () => {
    const world = makeWorld();
    const base = issueGrant(world);
    const tampered: Array<[string, Partial<EmpireGrant>]> = [
      ["jti", { jti: "jti-tampered-000000001" }],
      ["user_id", { user_id: "user-evil" }],
      ["session_id", { session_id: "sess-evil" }],
      ["device_key_id", { device_key_id: "dev-evil" }],
      ["empire_id", { empire_id: "empire-evil" }],
      ["tier", { tier: "T3" }],
      ["membership_epoch", { membership_epoch: 1 }],
      ["policy_epoch", { policy_epoch: 1 }],
      ["tier_epoch", { tier_epoch: 1 }],
      ["empire_epoch", { empire_epoch: 1 }],
      ["auth_strength", { auth_strength: "active" }],
      ["issued_at", { issued_at: instantFromMs(Date.parse(base.issued_at) - 1) }],
      ["expires_at", { expires_at: instantFromMs(Date.parse(base.expires_at) - 1) }]
    ];
    for (const [field, patch] of tampered) {
      const result = await verifyWith(world, { ...base, ...patch }, { presenter: { session_id: SESSION, device_key_id: DEVICE } });
      expect(result.ok, field).toBe(false);
      expect(!result.ok && result.reason, field).toBe("invalid_signature");
    }
    expect(world.replay.size).toBe(0);
  });

  it("verifier-porten må svare nøyaktig true: truthy ikke-boolske verdier, undefined og strenger avvises", async () => {
    for (const value of [1, "true", "yes", {}, [], undefined, null, 0, ""]) {
      const world = makeWorld();
      const verifier: GrantVerifier = { verifyGrantSignature: () => value as never, verifyPossession: () => true };
      const result = await verifyWith(world, issueGrant(world), { ctx: { verifier } });
      expectDenied(result, "invalid_signature");
    }
  });

  it("verifier-porten feiler lukket: kast og avvist løfte gir verifier_unavailable (ikke ok, ikke et kast)", async () => {
    for (const make of [
      (): GrantVerifier => ({ verifyGrantSignature: () => { throw new Error("hsm down"); }, verifyPossession: () => true }),
      (): GrantVerifier => ({ verifyGrantSignature: () => Promise.reject(new Error("hsm down")), verifyPossession: () => true }),
      (): GrantVerifier => ({ verifyGrantSignature: () => true, verifyPossession: () => { throw new Error("hsm down"); } }),
      (): GrantVerifier => ({ verifyGrantSignature: () => true, verifyPossession: () => Promise.reject(new Error("hsm down")) })
    ]) {
      const world = makeWorld();
      const result = await verifyWith(world, issueGrant(world), { ctx: { verifier: make() } });
      expectDenied(result, "verifier_unavailable");
      expect(world.replay.size).toBe(0);
    }
  });

  it("støtter en asynkron verifier-port (Promise<boolean>)", async () => {
    const world = makeWorld();
    const verifier: GrantVerifier = {
      verifyGrantSignature: async (i) => world.verifier.verifyGrantSignature(i),
      verifyPossession: async (i) => world.verifier.verifyPossession(i)
    };
    expectOk(await verifyWith(world, issueGrant(world), { ctx: { verifier } }));
  });
});

describe("K4: PoP-binding til device_key_id og sesjon (stjålet/replayet grant fra en annen enhet/sesjon)", () => {
  it("riktig enhet og sesjon med gyldig bevis godtas", async () => {
    const world = makeWorld();
    expectOk(await verifyWith(world, issueGrant(world)));
    expect(world.verifier.calls).toEqual({ grant: 1, possession: 1 });
  });

  it("stjålet grant presentert fra en annen sesjon avvises (session_mismatch) og gir sikkerhetshendelse", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const result = expectDenied(await verifyWith(world, grant, { presenter: { session_id: "sess-attacker" } }), "session_mismatch");
    expect(result.security_event).toMatchObject({ kind: "grant_theft_suspected", claims_verified: true, grant_session_id: SESSION, presenter_session_id: "sess-attacker", jti: grant.jti });
    expect(world.replay.size).toBe(0);
  });

  it("stjålet grant fra en annen enhet som oppgir sin EGEN enhetsnøkkel avvises (device_mismatch)", async () => {
    const world = makeWorld();
    world.keys.ensureDevice("dev-attacker");
    const result = expectDenied(
      await verifyWith(world, issueGrant(world), { presenter: { device_key_id: "dev-attacker", signer_device_key_id: "dev-attacker" } }),
      "device_mismatch"
    );
    expect(result.security_event).toMatchObject({ kind: "grant_theft_suspected", presenter_device_key_id: "dev-attacker", grant_device_key_id: DEVICE });
  });

  it("stjålet grant fra en annen enhet som utgir seg for eierenheten, men signerer med egen nøkkel, feiler PoP (pop_invalid)", async () => {
    const world = makeWorld();
    world.keys.ensureDevice("dev-attacker");
    const result = expectDenied(await verifyWith(world, issueGrant(world), { presenter: { signer_device_key_id: "dev-attacker" } }), "pop_invalid");
    expect(result.security_event).toMatchObject({ kind: "grant_theft_suspected", claims_verified: true, reason: "pop_invalid" });
    expect(world.replay.size).toBe(0);
  });

  it("et besittelsesbevis for et ANNET grant (annen jti) kan ikke gjenbrukes", async () => {
    const world = makeWorld();
    const stolen = issueGrant(world);
    const mine = issueGrant(world);
    const proofForMine = presenterFor(world, mine);
    const result = await verifyWith(world, stolen, { ctx: { presenter: { session_id: stolen.session_id, device_key_id: stolen.device_key_id, proof: proofForMine.proof } } });
    expectDenied(result, "pop_invalid");
  });

  it("beviset må være signert over NØYAKTIG den oppgitte presentasjonstiden", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const original = presenterFor(world, grant, { presented_at_ms: NOW_MS });
    const shifted = { ...original.proof, presented_at: instantFromMs(NOW_MS + 1) };
    expectDenied(await verifyWith(world, grant, { ctx: { presenter: { ...original, proof: shifted } } }), "pop_invalid");
  });

  it("besittelsesvinduet: ±30 s er innenfor, 1 ms utenfor avvises (pop_not_fresh) - et gammelt avlyttet bevis dør raskt", async () => {
    const world = makeWorld();
    for (const offset of [-EMPIRE_POSSESSION_WINDOW_MS, EMPIRE_POSSESSION_WINDOW_MS]) {
      const grant = issueGrant(world);
      expectOk(await verifyWith(world, grant, { presenter: { presented_at_ms: NOW_MS + offset } }));
    }
    for (const offset of [-EMPIRE_POSSESSION_WINDOW_MS - 1, EMPIRE_POSSESSION_WINDOW_MS + 1]) {
      const grant = issueGrant(world);
      expectDenied(await verifyWith(world, grant, { presenter: { presented_at_ms: NOW_MS + offset } }), "pop_not_fresh");
    }
  });

  it("ugyldig presentasjonstid er pop_invalid, og porten for besittelse må svare nøyaktig true", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const good = presenterFor(world, grant);
    expectDenied(await verifyWith(world, grant, { ctx: { presenter: { ...good, proof: { ...good.proof, presented_at: "i går" } } } }), "pop_invalid");
    for (const value of [1, "true", undefined, null]) {
      const fresh = makeWorld();
      const verifier: GrantVerifier = { verifyGrantSignature: () => true, verifyPossession: () => value as never };
      expectDenied(await verifyWith(fresh, issueGrant(fresh), { ctx: { verifier } }), "pop_invalid");
    }
  });

  it("en mislykket PoP brenner ikke jti: legitim enhet kan fortsatt bruke grantet", async () => {
    const world = makeWorld();
    world.keys.ensureDevice("dev-attacker");
    const grant = issueGrant(world);
    expectDenied(await verifyWith(world, grant, { presenter: { signer_device_key_id: "dev-attacker" } }), "pop_invalid");
    expectOk(await verifyWith(world, grant));
  });
});

describe("K4/K5: epoker - enhver eldre epoke gir avvisning (stale), umiddelbart", () => {
  const STALE: ReadonlyArray<readonly [string, EpochEvent, string]> = [
    ["medlemskap/rolle endret", { type: "membership_changed", user_id: USER, entity_id: ENTITY_A }, "stale_membership_epoch"],
    ["entitet suspendert", { type: "entity_suspended", entity_id: ENTITY_B }, "stale_empire_epoch"],
    ["entitet fjernet", { type: "entity_removed", entity_id: ENTITY_A }, "stale_empire_epoch"],
    ["entitet fjernet fra empire", { type: "entity_removed_from_empire", empire_id: EMPIRE, entity_id: ENTITY_B }, "stale_empire_epoch"],
    ["empire-sammensetning endret", { type: "empire_composition_changed", empire_id: EMPIRE }, "stale_empire_epoch"],
    ["tier endret", { type: "tier_changed", entity_id: ENTITY_B }, "stale_tier_epoch"],
    ["Company Lock endret", { type: "company_lock_changed", entity_id: ENTITY_A }, "stale_policy_epoch"],
    ["sikkerhetspolicy endret (global)", { type: "security_policy_changed" }, "stale_policy_epoch"]
  ];

  it.each(STALE.map((s) => [s[0], s[1], s[2]] as const))("%s => %s (grantet dør før neste bruk, ikke først ved TTL)", async (_label, event, reason) => {
    const world = makeWorld();
    const grant = issueGrant(world);
    world.book.apply(event);
    const result = expectDenied(await verifyWith(world, grant), reason);
    expect(world.replay.size).toBe(0);
    expect(result.security_event).toBeUndefined();
  });

  const REVOKED: ReadonlyArray<readonly [string, EpochEvent, string]> = [
    ["enhet tilbakekalt", { type: "device_revoked", device_key_id: DEVICE }, "device_revoked"],
    ["sesjon tilbakekalt", { type: "session_revoked", session_id: SESSION }, "session_revoked"],
    ["risiko eskalert (samme øyeblikk)", { type: "risk_escalated", user_id: USER, at_ms: NOW_MS - 1_000 }, "risk_revoked"],
    ["risiko eskalert (etter utstedelse)", { type: "risk_escalated", user_id: USER, at_ms: NOW_MS }, "risk_revoked"]
  ];

  it.each(REVOKED.map((s) => [s[0], s[1], s[2]] as const))("%s => %s med sikkerhetshendelse", async (_label, event, reason) => {
    const world = makeWorld();
    const grant = issueGrant(world);
    world.book.apply(event);
    const result = expectDenied(await verifyWith(world, grant), reason);
    expect(result.security_event).toMatchObject({ kind: "revoked_credential_used", claims_verified: true, reason });
    expect(world.replay.size).toBe(0);
  });

  it("risiko eskalert FØR utstedelsen påvirker ikke et senere utstedt grant", async () => {
    const world = makeWorld();
    world.book.apply({ type: "risk_escalated", user_id: USER, at_ms: NOW_MS - 5_000 });
    expectOk(await verifyWith(world, issueGrant(world)));
  });

  it("hendelser som IKKE berører grantet lar det stå (annen bruker/entitet/empire/enhet/sesjon, restricted finans)", async () => {
    const unaffected: EpochEvent[] = [
      { type: "membership_changed", user_id: "user-2", entity_id: ENTITY_A },
      { type: "membership_changed", user_id: USER, entity_id: ENTITY_C },
      { type: "tier_changed", entity_id: ENTITY_C },
      { type: "company_lock_changed", entity_id: ENTITY_C },
      { type: "entity_suspended", entity_id: ENTITY_C },
      { type: "entity_removed", entity_id: ENTITY_C },
      { type: "entity_removed_from_empire", empire_id: "empire-2", entity_id: ENTITY_C },
      { type: "empire_composition_changed", empire_id: "empire-2" },
      { type: "device_revoked", device_key_id: "dev-other" },
      { type: "session_revoked", session_id: "sess-other" },
      { type: "risk_escalated", user_id: "user-2", at_ms: NOW_MS + 1_000 },
      { type: "finance_restricted", entity_id: ENTITY_A }
    ];
    for (const event of unaffected) {
      const world = makeWorld();
      const grant = issueGrant(world);
      world.book.apply(event);
      expect((await verifyWith(world, grant)).ok, JSON.stringify(event)).toBe(true);
    }
  });

  it("grant med epoke FORAN gjeldende (epoch_ahead) avvises som integritetsbrudd med sikkerhetshendelse", async () => {
    for (const field of ["membership_epoch", "policy_epoch", "tier_epoch", "empire_epoch"] as const) {
      const world = makeWorld();
      const result = expectDenied(await verifyWith(world, issueGrant(world, { [field]: 5 })), "epoch_ahead");
      expect(result.security_event).toMatchObject({ kind: "grant_epoch_inconsistent", claims_verified: true });
      expect(world.replay.size).toBe(0);
    }
  });

  it("grantet gjelder først når ALLE fire epoker stemmer; hver epoke sjekkes (en stale blant fire gir avvisning)", async () => {
    for (const [field, event, reason] of [
      ["membership_epoch", { type: "membership_changed", user_id: USER, entity_id: ENTITY_B }, "stale_membership_epoch"],
      ["policy_epoch", { type: "security_policy_changed" }, "stale_policy_epoch"],
      ["tier_epoch", { type: "tier_changed", entity_id: ENTITY_A }, "stale_tier_epoch"],
      ["empire_epoch", { type: "empire_composition_changed", empire_id: EMPIRE }, "stale_empire_epoch"]
    ] as const) {
      const world = makeWorld();
      const grant = issueGrant(world);
      world.book.apply(event);
      expect(world.book.read({ user_id: USER, session_id: SESSION, device_key_id: DEVICE, empire_id: EMPIRE, entity_ids: [ENTITY_A, ENTITY_B] }).epochs[field]).toBe(1);
      expectDenied(await verifyWith(world, grant), reason);
    }
  });

  it("et nytt grant utstedt ETTER hendelsen (nye epoker) godtas igjen", async () => {
    const world = makeWorld();
    const stale = issueGrant(world);
    world.book.apply({ type: "tier_changed", entity_id: ENTITY_A });
    expectDenied(await verifyWith(world, stale), "stale_tier_epoch");
    expectOk(await verifyWith(world, issueGrant(world)));
  });

  it("epokekilden feiler lukket: kast, avvist løfte og ugyldig avlesning gir avvisning, aldri ok", async () => {
    const reading = {
      epochs: { membership_epoch: 0, policy_epoch: 0, tier_epoch: 0, empire_epoch: 0 },
      device_key_revoked: false,
      session_revoked: false,
      risk_void_before_ms: null,
      restricted_finance_entity_ids: []
    };
    const unavailable: EpochSource[] = [{ read: () => { throw new Error("db down"); } }, { read: () => Promise.reject(new Error("db down")) }];
    for (const source of unavailable) {
      const world = makeWorld();
      expectDenied(await verifyWith(world, issueGrant(world), { ctx: { epochs: source } }), "epoch_source_unavailable");
      expect(world.replay.size).toBe(0);
    }
    const invalid: unknown[] = [
      undefined,
      null,
      {},
      { ...reading, epochs: { ...reading.epochs, tier_epoch: -1 } },
      { ...reading, epochs: { ...reading.epochs, tier_epoch: Number.NaN } },
      { ...reading, epochs: { ...reading.epochs, tier_epoch: 0.5 } },
      { ...reading, epochs: { membership_epoch: 0, policy_epoch: 0, tier_epoch: 0 } },
      { ...reading, device_key_revoked: "no" },
      { ...reading, risk_void_before_ms: "never" },
      { ...reading, extra: true }
    ];
    for (const value of invalid) {
      const world = makeWorld();
      const source: EpochSource = { read: () => value as never };
      expectDenied(await verifyWith(world, issueGrant(world), { ctx: { epochs: source } }), "epoch_source_invalid");
      expect(world.replay.size).toBe(0);
    }
  });

  /** En gyldig avlesning for grantets scope, som testene så forvrenger felt for felt. */
  function readingFor(world: World, grant: EmpireGrant): EpochReading {
    return world.book.read({
      user_id: grant.user_id,
      session_id: grant.session_id,
      device_key_id: grant.device_key_id,
      empire_id: grant.empire_id,
      entity_ids: grant.entities.map((entity) => entity.entity_id)
    });
  }

  it("risikovannmerket i avlesningen valideres strengt (NaN, negativt, ikke-heltall, tekst, uendelig, utenfor trygt heltall): aldri en stille ok (A-M1/S03)", async () => {
    for (const bad of [Number.NaN, -1, 1.5, "5", Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 2]) {
      const world = makeWorld();
      const grant = issueGrant(world);
      const reading = readingFor(world, grant);
      const source: EpochSource = { read: () => ({ ...reading, risk_void_before_ms: bad }) as never };
      const result = await verifyWith(world, grant, { ctx: { epochs: source } });
      expectDenied(result, "epoch_source_invalid");
      expect(world.replay.size, String(bad)).toBe(0);
    }
  });

  it("avlesningen er .strict() også for epokene: en ekstra epokenavn avvises (A-M1/S04)", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const reading = readingFor(world, grant);
    const withExtraEpoch: EpochSource = { read: () => ({ ...reading, epochs: { ...reading.epochs, extra_epoch: 1 } }) as never };
    expectDenied(await verifyWith(world, grant, { ctx: { epochs: withExtraEpoch } }), "epoch_source_invalid");
    const withMissingEpoch: EpochSource = { read: () => ({ ...reading, epochs: { membership_epoch: 0, policy_epoch: 0, tier_epoch: 0 } }) as never };
    expectDenied(await verifyWith(world, grant, { ctx: { epochs: withMissingEpoch } }), "epoch_source_invalid");
    expect(world.replay.size).toBe(0);
  });
});

describe("K8: tier x grant - entitetssettets effektive tier (K1) mot grantets tier-påstand", () => {
  const ENTITY_INPUTS = { T1: T1_INPUTS, T2: T2_INPUTS, T3: T3_INPUTS, T4: T4_INPUTS } as const;

  it("matrise: grant-tier x entitets-tier: kun lik tier (T1-T3) godtas; høyere entitet = tier_exceeds_grant; lavere = tier_mismatch (samme-tier)", async () => {
    for (const grantTier of ["T1", "T2", "T3"] as const) {
      for (const entityTier of ["T1", "T2", "T3", "T4"] as const) {
        const world = makeWorld();
        world.entities.set(ENTITY_A, activeEntity(ENTITY_INPUTS[entityTier]));
        world.entities.set(ENTITY_B, activeEntity(ENTITY_INPUTS[entityTier]));
        const result = await verifyWith(world, issueGrant(world, { tier: grantTier }));
        const label = `grant ${grantTier} / entitet ${entityTier}`;
        if (entityTier === grantTier) {
          expect(result.ok, label).toBe(true);
        } else if (["T1", "T2", "T3", "T4"].indexOf(entityTier) > ["T1", "T2", "T3", "T4"].indexOf(grantTier)) {
          expect(!result.ok && result.reason, label).toBe("tier_exceeds_grant");
        } else {
          expect(!result.ok && result.reason, label).toBe("tier_mismatch");
        }
      }
    }
  });

  it("blandet sett: én entitet over grantets tier avviser hele grantet", async () => {
    const world = makeWorld();
    world.entities.set(ENTITY_B, activeEntity(T3_INPUTS));
    expectDenied(await verifyWith(world, issueGrant(world)), "tier_exceeds_grant");
  });

  it("tier bumpet => eksisterende grant dør umiddelbart (tier_epoch), selv om det aldri er brukt", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    world.entities.set(ENTITY_A, activeEntity(T3_INPUTS));
    world.book.apply({ type: "tier_changed", entity_id: ENTITY_A });
    expectDenied(await verifyWith(world, grant), "stale_tier_epoch");
    expect(world.replay.size).toBe(0);
  });

  it("kapabilitet lagt til UTEN reklassifisering fanges også: levende inventar løfter gulvet over grantets tier uten at epoken er bumpet", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    world.entities.set(ENTITY_A, activeEntity({ ...T2_INPUTS, resources: ["production_system", "payment_write"] }));
    expectDenied(await verifyWith(world, grant), "tier_exceeds_grant");
  });

  it("lagret tier (held_tier) over gulvet teller: grant under den lagrede tieren avvises", async () => {
    const world = makeWorld();
    world.entities.set(ENTITY_A, activeEntity(T1_INPUTS, "T2"));
    world.entities.set(ENTITY_B, activeEntity(T1_INPUTS, "T2"));
    expectOk(await verifyWith(world, issueGrant(world, { tier: "T2" })));
    expectDenied(await verifyWith(world, issueGrant(world, { tier: "T1" })), "tier_exceeds_grant");
  });

  it("lagret tier LAVERE enn det levende gulvet senker aldri effektiv tier (maks, ikke erstatning): held T1 + gulv T3 avviser et T1-grant, godtar et T3-grant, også ved revalidering (A-M1/V32)", async () => {
    const world = makeWorld();
    world.entities.set(ENTITY_A, activeEntity(T3_INPUTS, "T1"));
    world.entities.set(ENTITY_B, activeEntity(T3_INPUTS, "T1"));
    expectDenied(await verifyWith(world, issueGrant(world, { tier: "T1" })), "tier_exceeds_grant");
    const proof = expectOk(await verifyWith(world, issueGrant(world, { tier: "T3" })));
    expect((await revalidateNavigationProof(proof, { now_ms: NOW_MS + 1, epochs: world.book, entities: world.entities })).ok).toBe(true);
  });

  it("lagret tier HØYERE enn gulvet teller (held T3 over gulv T1): T1-grant avvises, T3-grant godtas (A-M1/V32b)", async () => {
    const world = makeWorld();
    world.entities.set(ENTITY_A, activeEntity(T1_INPUTS, "T3"));
    world.entities.set(ENTITY_B, activeEntity(T1_INPUTS, "T3"));
    expectDenied(await verifyWith(world, issueGrant(world, { tier: "T1" })), "tier_exceeds_grant");
    expectOk(await verifyWith(world, issueGrant(world, { tier: "T3" })));
  });

  it("forespurt tier i inventaret (requested_tier) kan ikke senke den effektive tieren i verifikasjonen", async () => {
    const world = makeWorld();
    world.entities.set(ENTITY_A, activeEntity({ ...T3_INPUTS, requested_tier: "T1" }));
    expectDenied(await verifyWith(world, issueGrant(world, { tier: "T2" })), "tier_exceeds_grant");
  });
});

describe("K4: entitetstilstand (defense in depth utover epoker)", () => {
  it("suspendert/fjernet entitet avvises selv om epokene tilfeldigvis stemmer (entity_not_active)", async () => {
    for (const lifecycle of ["suspended", "removed"] as const) {
      const world = makeWorld();
      world.entities.set(ENTITY_B, { ...activeEntity(), lifecycle });
      expectDenied(await verifyWith(world, issueGrant(world)), "entity_not_active");
      expect(world.replay.size).toBe(0);
    }
  });

  it("ukjent entitet eller ugyldig inventar gir entity_unresolved", async () => {
    const world = makeWorld();
    const grant = issueGrant(world, { entities: [{ entity_id: ENTITY_A, role: "owner" }, { entity_id: "ent-unknown", role: "owner" }] });
    expectDenied(await verifyWith(world, grant), "entity_unresolved");
    const bad = makeWorld();
    bad.entities.set(ENTITY_A, { lifecycle: "active", tier_inputs: { resources: ["nope"] } as never });
    expectDenied(await verifyWith(bad, issueGrant(bad)), "entity_unresolved");
    const worse = makeWorld();
    worse.entities.set(ENTITY_A, { lifecycle: "dormant" as never, tier_inputs: T2_INPUTS });
    expectDenied(await verifyWith(worse, issueGrant(worse)), "entity_unresolved");
  });

  it("entitetskilden feiler lukket: kast, avvist løfte og ugyldig svar gir entity_source_unavailable", async () => {
    const sources: EntityStateSource[] = [
      { statesOf: () => { throw new Error("db down"); } },
      { statesOf: () => Promise.reject(new Error("db down")) },
      { statesOf: () => undefined as never },
      { statesOf: () => ({}) as never },
      { statesOf: () => [] as never }
    ];
    for (const source of sources) {
      const world = makeWorld();
      expectDenied(await verifyWith(world, issueGrant(world), { ctx: { entities: source } }), "entity_source_unavailable");
      expect(world.replay.size).toBe(0);
    }
  });

  it("entitetskilden spørres kun om entitetene i grantet (ikke flere)", async () => {
    const world = makeWorld();
    const asked: string[][] = [];
    const entities: EntityStateSource = { statesOf: (ids) => { asked.push([...ids]); return world.entities.statesOf(ids); } };
    expectOk(await verifyWith(world, issueGrant(world), { ctx: { entities } }));
    expect(asked).toEqual([[ENTITY_A, ENTITY_B]]);
  });
});

describe("K4: replay-vern (jti brukes én gang) og rekkefølge", () => {
  it("andre presentasjon av samme grant avvises som replay med sikkerhetshendelse", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    expectOk(await verifyWith(world, grant));
    const second = expectDenied(await verifyWith(world, grant), "grant_replayed");
    expect(second.security_event).toMatchObject({ kind: "grant_replayed", claims_verified: true, jti: grant.jti });
    expect(world.replay.size).toBe(1);
  });

  it("samtidig presentasjon av samme grant: nøyaktig én lykkes", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const results = await Promise.all(Array.from({ length: 20 }, () => verifyWith(world, grant)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === "grant_replayed")).toHaveLength(19);
  });

  it("replay-vernet feiler lukket: kast, kapasitetsfeil, avvist løfte og ukjent svar gir replay_guard_unavailable", async () => {
    const guards: ReplayGuard[] = [
      { consume: () => { throw new Error("db down"); } },
      { consume: () => Promise.reject(new Error("db down")) },
      { consume: () => "maybe" as never },
      { consume: () => undefined as never },
      { consume: () => true as never }
    ];
    for (const replay of guards) {
      const world = makeWorld();
      expectDenied(await verifyWith(world, issueGrant(world), { ctx: { replay } }), "replay_guard_unavailable");
    }
  });

  it("alle sjekker skjer FØR jti forbrukes: hver avvisning lar jti stå ubrukt (ingen brent grant)", async () => {
    const world = makeWorld();
    const cases: Array<() => Promise<EmpireGrantVerification>> = [
      () => verifyWith(world, { ...issueGrant(world), tier: "T3" }),
      () => verifyWith(world, issueGrant(world, { auth_strength: "passive" })),
      () => verifyWith(world, issueGrant(world, { expires_at: instantFromMs(NOW_MS - 10) })),
      () => verifyWith(world, issueGrant(world), { presenter: { session_id: "sess-attacker" } }),
      () => verifyWith(world, issueGrant(world, { membership_epoch: 9 })),
      () => { world.entities.set(ENTITY_B, { ...activeEntity(), lifecycle: "suspended" }); return verifyWith(world, issueGrant(world)); }
    ];
    for (const run of cases) expect((await run()).ok).toBe(false);
    expect(world.replay.size).toBe(0);
  });

  it("portenes kalleorden: signatur og besittelse FØR kildeoppslag (ingen IO for ikke-autentiserte kall), replay-forbruk sist", async () => {
    const world = makeWorld();
    const order: string[] = [];
    const verifier: GrantVerifier = {
      verifyGrantSignature: (i) => { order.push("signatur"); return world.verifier.verifyGrantSignature(i); },
      verifyPossession: (i) => { order.push("besittelse"); return world.verifier.verifyPossession(i); }
    };
    const epochs: EpochSource = { read: (s) => { order.push("epoker"); return world.book.read(s); } };
    const entities: EntityStateSource = { statesOf: (ids) => { order.push("entiteter"); return world.entities.statesOf(ids); } };
    const replay: ReplayGuard = { consume: (e, n) => { order.push("replay"); return world.replay.consume(e, n); } };
    expectOk(await verifyWith(world, issueGrant(world), { ctx: { verifier, epochs, entities, replay } }));
    expect(order).toEqual(["signatur", "besittelse", "epoker", "entiteter", "replay"]);
  });

  it("ugyldig signatur gir ingen kildeoppslag og ingen replay-forbruk", async () => {
    const world = makeWorld();
    const calls: string[] = [];
    const epochs: EpochSource = { read: (s) => { calls.push("epoker"); return world.book.read(s); } };
    const entities: EntityStateSource = { statesOf: (ids) => { calls.push("entiteter"); return world.entities.statesOf(ids); } };
    const replay: ReplayGuard = { consume: (e, n) => { calls.push("replay"); return world.replay.consume(e, n); } };
    const grant = { ...issueGrant(world), tier: "T3" as const };
    expectDenied(await verifyWith(world, grant, { ctx: { epochs, entities, replay } }), "invalid_signature");
    expect(calls).toEqual([]);
  });

  it("verifikasjonen er et punktvis navigasjonsbevis: samme grant kan aldri gi to bevis", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const first = expectOk(await verifyWith(world, grant));
    expect(first.jti).toBe(grant.jti);
    expect((await verifyWith(world, grant)).ok).toBe(false);
  });
});

describe("K4: Navigasjonsbevis er aldri verktøyautorisasjon alene (dokumentert og testet)", () => {
  it("TTL-taket er uavhengig av hva utsteder sier: alle grants som godtas har levetid <= 5 min (egenskap over tilfeldige TTL-er)", async () => {
    const world = makeWorld();
    for (const ttl of [1, 1_000, 60_000, 299_999, 300_000, 300_001, 600_000, 900_000]) {
      // Utstedt NÅ: også en TTL på 1 ms er da ikke utløpt ved verifikasjon (ellers ville `expired` maskert det som testes).
      const issued = NOW_MS;
      const grant = issueGrant(world, { issued_at: instantFromMs(issued), expires_at: instantFromMs(issued + ttl) });
      const result = await verifyWith(world, grant);
      if (ttl <= EMPIRE_GRANT_MAX_TTL_MS) {
        const proof = expectOk(result);
        expect(proof.expires_at_ms - proof.issued_at_ms).toBe(ttl);
      } else {
        expectDenied(result, "ttl_exceeded");
      }
    }
  });
});
