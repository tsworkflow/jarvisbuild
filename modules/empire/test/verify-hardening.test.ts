import { describe, expect, it } from "vitest";
import {
  EMPIRE_GRANT_MAX_CLOCK_SKEW_MS,
  EMPIRE_GRANT_MAX_TTL_MS,
  ProcessLocalReplayGuard,
  REPLAY_GUARD_DEFAULT_MAX_ENTRIES,
  REPLAY_GUARD_DEFAULT_MAX_RETENTION_MS,
  REPLAY_GUARD_DEFAULT_SWEEP_INTERVAL_MS,
  empireGrantSigningBytes,
  empirePossessionSigningBytes,
  type EmpireGrantVerification,
  type EpochEvent,
  type EpochReading,
  type EpochSource,
  type GrantVerifier
} from "../src/index.ts";
import { instantFromMs } from "../src/instant.ts";
import { Rng } from "./support/prng.ts";
import {
  DEVICE,
  EMPIRE,
  ENTITY_A,
  ENTITY_B,
  ENTITY_C,
  NOW_MS,
  SESSION,
  USER,
  activeEntity,
  issueGrant,
  makeWorld,
  payloadOf,
  presenterFor,
  verifyWith,
  T2_INPUTS
} from "./support/grant-fixtures.ts";

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

function denied(result: EmpireGrantVerification): Extract<EmpireGrantVerification, { ok: false }> {
  if (result.ok) throw new Error("forventet avvisning, fikk ok");
  return result;
}

describe("K4: sikkerhetshendelser er presise (kun der de hører hjemme)", () => {
  it("signert, men internt inkonsistent grant (ukanonisk sett, hash som ikke stemmer) gir grant_integrity_violation med bekreftede påstander", async () => {
    const world = makeWorld();
    const base = issueGrant(world);
    const payload = payloadOf(base);
    const unsorted = { ...payload, entities: [...base.entities].reverse() };
    const unsortedResult = denied(await verifyWith(world, { ...unsorted, signature: world.keys.signGrantBytes(empireGrantSigningBytes(unsorted)) }));
    expect(unsortedResult.reason).toBe("entities_not_canonical");
    expect(unsortedResult.security_event).toMatchObject({ kind: "grant_integrity_violation", reason: "entities_not_canonical", claims_verified: true, jti: base.jti, user_id: USER });
    const foreign = { ...payload, entity_set_hash: "0".repeat(64) };
    const foreignResult = denied(await verifyWith(world, { ...foreign, signature: world.keys.signGrantBytes(empireGrantSigningBytes(foreign)) }));
    expect(foreignResult.reason).toBe("entity_set_hash_mismatch");
    expect(foreignResult.security_event).toMatchObject({ kind: "grant_integrity_violation", reason: "entity_set_hash_mismatch", claims_verified: true, jti: base.jti });
  });

  it("rene policy-/tidsavvisninger gir INGEN sikkerhetshendelse (støy skal ikke se ut som angrep)", async () => {
    const world = makeWorld();
    const issued = NOW_MS - 1_000;
    const cases: Array<[string, EmpireGrantVerification]> = [
      ["ttl", await verifyWith(world, issueGrant(world, { issued_at: instantFromMs(issued), expires_at: instantFromMs(issued + EMPIRE_GRANT_MAX_TTL_MS + 1) }))],
      ["expired", await verifyWith(world, issueGrant(world, { issued_at: instantFromMs(NOW_MS - 60_000), expires_at: instantFromMs(NOW_MS) }))],
      ["future", await verifyWith(world, issueGrant(world, { issued_at: instantFromMs(NOW_MS + 6_000), expires_at: instantFromMs(NOW_MS + 60_000) }))],
      ["weak", await verifyWith(world, issueGrant(world, { auth_strength: "passive" }))],
      ["T4", await verifyWith(world, issueGrant(world, { tier: "T4" }))],
      ["stale pop", await verifyWith(world, issueGrant(world), { presenter: { presented_at_ms: NOW_MS + 60_000 } })]
    ];
    for (const [label, result] of cases) {
      expect(result.ok, label).toBe(false);
      expect(denied(result).security_event, label).toBeUndefined();
    }
    expect(cases.map(([label, result]) => `${label}:${denied(result).reason}`)).toEqual([
      "ttl:ttl_exceeded",
      "expired:expired",
      "future:issued_in_future",
      "weak:auth_too_weak",
      "T4:tier_not_grantable",
      "stale pop:pop_not_fresh"
    ]);
  });

  it("forfalskning tilskriver ingen: hendelsen bærer verken jti, bruker, empire eller sesjon", async () => {
    const world = makeWorld();
    const forged = issueGrant(makeWorld(), { jti: "jti-forged-0000000002" });
    const result = denied(await verifyWith(world, forged));
    expect(result.security_event).toEqual({ kind: "grant_forged_suspected", reason: "invalid_signature", claims_verified: false });
  });

  it("verifiserte hendelser bærer både grantets og presenterens sesjon/enhet (for etterforskning), og jti", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    world.keys.ensureDevice("dev-other");
    const result = denied(await verifyWith(world, grant, { presenter: { session_id: "sess-other", device_key_id: "dev-other", signer_device_key_id: "dev-other" } }));
    expect(result.reason).toBe("session_mismatch");
    expect(result.security_event).toEqual({
      kind: "grant_theft_suspected",
      reason: "session_mismatch",
      claims_verified: true,
      jti: grant.jti,
      user_id: USER,
      empire_id: EMPIRE,
      grant_session_id: SESSION,
      grant_device_key_id: DEVICE,
      presenter_session_id: "sess-other",
      presenter_device_key_id: "dev-other"
    });
  });
});

describe("K4: porter får nøyaktig de bytene som er bundet", () => {
  it("signaturporten får grantets kanoniske signeringsbytes og signaturen; besittelsesporten får GRANTETS enhetsnøkkel og besittelsesbytes over jti/enhet/sesjon/hash/presentasjonstid", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const seen: Array<{ port: string; device?: string; bytes: string; signature: string }> = [];
    const verifier: GrantVerifier = {
      verifyGrantSignature: (input) => {
        seen.push({ port: "grant", bytes: text(input.signing_bytes), signature: input.signature });
        return world.verifier.verifyGrantSignature(input);
      },
      verifyPossession: (input) => {
        seen.push({ port: "pop", device: input.device_key_id, bytes: text(input.signing_bytes), signature: input.signature });
        return world.verifier.verifyPossession(input);
      }
    };
    const presenter = presenterFor(world, grant);
    expect((await verifyWith(world, grant, { ctx: { verifier, presenter } })).ok).toBe(true);
    expect(seen).toEqual([
      { port: "grant", bytes: text(empireGrantSigningBytes(payloadOf(grant))), signature: grant.signature },
      {
        port: "pop",
        device: grant.device_key_id,
        bytes: text(
          empirePossessionSigningBytes({
            jti: grant.jti,
            device_key_id: grant.device_key_id,
            session_id: grant.session_id,
            entity_set_hash: grant.entity_set_hash,
            presented_at: presenter.proof.presented_at
          })
        ),
        signature: presenter.proof.signature
      }
    ]);
  });

  it("et besittelsesbevis med ugyldig signaturformat avvises som pop_invalid UTEN å kalle besittelsesporten", async () => {
    for (const signature of ["not base64!", "x".repeat(88), `${"A".repeat(85)}B==`, "A".repeat(86), "A".repeat(500)]) {
      const world = makeWorld();
      const grant = issueGrant(world);
      const good = presenterFor(world, grant);
      const result = denied(await verifyWith(world, grant, { ctx: { presenter: { ...good, proof: { ...good.proof, signature } } } }));
      expect(result.reason, signature).toBe("pop_invalid");
      expect(world.verifier.calls.possession, signature).toBe(0);
    }
  });
});

describe("K4/K5: avvisningsrekkefølgen er fastlagt (deterministisk grunn når flere gjelder)", () => {
  it("tilbakekall går foran epoker: enhet, deretter sesjon, deretter risiko - også når epoker er stale", async () => {
    const run = async (events: EpochEvent[]): Promise<string> => {
      const world = makeWorld();
      const grant = issueGrant(world);
      world.book.apply({ type: "tier_changed", entity_id: ENTITY_A });
      for (const event of events) world.book.apply(event);
      return denied(await verifyWith(world, grant)).reason;
    };
    const device: EpochEvent = { type: "device_revoked", device_key_id: DEVICE };
    const session: EpochEvent = { type: "session_revoked", session_id: SESSION };
    const risk: EpochEvent = { type: "risk_escalated", user_id: USER, at_ms: NOW_MS };
    expect(await run([risk, session, device])).toBe("device_revoked");
    expect(await run([risk, session])).toBe("session_revoked");
    expect(await run([risk])).toBe("risk_revoked");
    expect(await run([])).toBe("stale_tier_epoch");
  });

  it("epoke FORAN går foran stale (integritetsbrudd veier tyngre), og stale-rekkefølgen er medlemskap, policy, tier, empire", async () => {
    const ahead = makeWorld();
    const aheadGrant = issueGrant(ahead, { membership_epoch: 5 });
    ahead.book.apply({ type: "tier_changed", entity_id: ENTITY_A });
    expect(denied(await verifyWith(ahead, aheadGrant)).reason).toBe("epoch_ahead");

    const staleOrder: Array<[string, EpochEvent[]]> = [
      ["stale_membership_epoch", [{ type: "membership_changed", user_id: USER, entity_id: ENTITY_A }, { type: "security_policy_changed" }, { type: "tier_changed", entity_id: ENTITY_A }, { type: "empire_composition_changed", empire_id: EMPIRE }]],
      ["stale_policy_epoch", [{ type: "security_policy_changed" }, { type: "tier_changed", entity_id: ENTITY_A }, { type: "empire_composition_changed", empire_id: EMPIRE }]],
      ["stale_tier_epoch", [{ type: "tier_changed", entity_id: ENTITY_A }, { type: "empire_composition_changed", empire_id: EMPIRE }]],
      ["stale_empire_epoch", [{ type: "empire_composition_changed", empire_id: EMPIRE }]]
    ];
    for (const [reason, events] of staleOrder) {
      const world = makeWorld();
      const grant = issueGrant(world);
      for (const event of events) world.book.apply(event);
      expect(denied(await verifyWith(world, grant)).reason).toBe(reason);
    }
  });
});

describe("K4: kildesvar valideres strengt", () => {
  const baseReading = (): EpochReading => ({
    epochs: { membership_epoch: 0, policy_epoch: 0, tier_epoch: 0, empire_epoch: 0 },
    device_key_revoked: false,
    session_revoked: false,
    risk_void_before_ms: null,
    restricted_finance_entity_ids: []
  });

  it("finansmerking for en entitet UTENFOR settet, eller duplikater, er en ugyldig avlesning (epoch_source_invalid)", async () => {
    for (const ids of [[ENTITY_C], [ENTITY_A, ENTITY_A], [ENTITY_A, ENTITY_C]]) {
      const world = makeWorld();
      const source: EpochSource = { read: () => ({ ...baseReading(), restricted_finance_entity_ids: ids }) };
      expect(denied(await verifyWith(world, issueGrant(world), { ctx: { epochs: source } })).reason, ids.join(",")).toBe("epoch_source_invalid");
      expect(world.replay.size).toBe(0);
    }
  });

  it("gyldig finansmerking i settet går gjennom til beviset, SORTERT uansett kildens rekkefølge (uten å bumpe noe)", async () => {
    for (const ids of [[ENTITY_A, ENTITY_B], [ENTITY_B, ENTITY_A]]) {
      const world = makeWorld();
      const source: EpochSource = { read: () => ({ ...baseReading(), restricted_finance_entity_ids: ids }) };
      const result = await verifyWith(world, issueGrant(world), { ctx: { epochs: source } });
      expect(result.ok && result.proof.restricted_finance_entity_ids, ids.join(",")).toEqual([ENTITY_A, ENTITY_B]);
    }
  });

  it("entitetstilstand med ukjente felt, manglende inventar eller feil typer er entity_unresolved; ekstra oppføringer i svaret ignoreres", async () => {
    const bad: unknown[] = [
      { ...activeEntity(), extra: true },
      { lifecycle: "active" },
      { tier_inputs: T2_INPUTS },
      { lifecycle: "active", tier_inputs: T2_INPUTS, held_tier: "T9" },
      null,
      "active"
    ];
    for (const state of bad) {
      const world = makeWorld();
      world.entities.states.set(ENTITY_A, state as never);
      expect(denied(await verifyWith(world, issueGrant(world))).reason, JSON.stringify(state)).toBe("entity_unresolved");
    }
    const world = makeWorld();
    const entities = { statesOf: (ids: readonly string[]) => new Map([...world.entities.statesOf(ids), ["ent-not-asked", activeEntity()] as const]) };
    expect((await verifyWith(world, issueGrant(world), { ctx: { entities } })).ok).toBe(true);
  });
});

describe("K4: grenser mot ressursbruk og søppel", () => {
  it("en for stor entitetsliste avvises FØR skjemaet leser elementene (ingen kostnad for angriperens størrelse)", async () => {
    const world = makeWorld();
    let reads = 0;
    const huge = new Proxy(new Array<unknown>(100_000).fill({ entity_id: "ent-x", role: "owner" }), {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) reads += 1;
        return Reflect.get(target, prop, receiver);
      }
    });
    const result = denied(await verifyWith(world, { ...issueGrant(world), entities: huge }));
    expect(result.reason).toBe("malformed_grant");
    expect(reads).toBe(0);
  });

  it("egenskap (fast seed): ingen mutasjon av et gyldig grant (feil type, manglende, ekstra, fiendtlig verdi) gir ok eller kast", async () => {
    const rng = new Rng(20261201);
    const hostile: unknown[] = [null, undefined, "", -1, Number.NaN, Number.POSITIVE_INFINITY, "x", "x".repeat(10_000), [], {}, true, [1, 2, 3], { a: 1 }, () => 1, Symbol("s")];
    let rejected = 0;
    for (let i = 0; i < 400; i += 1) {
      const world = makeWorld();
      const grant = issueGrant(world);
      const mutated: Record<string, unknown> = { ...grant };
      const keys = Object.keys(grant);
      const key = rng.pick(keys);
      const mode = rng.int(4);
      if (mode === 0) delete mutated[key];
      else if (mode === 1) mutated[key] = rng.pick(hostile);
      else if (mode === 2) mutated[`extra_${i}`] = rng.pick(hostile);
      else mutated[key] = { ...(typeof mutated[key] === "object" && mutated[key] !== null ? (mutated[key] as object) : {}), nested: rng.pick(hostile) };
      const result = await verifyWith(world, mutated);
      expect(result.ok, `${mode}:${key}`).toBe(false);
      rejected += 1;
    }
    expect(rejected).toBe(400);
  });

  it("instantFromMs avviser alt som ikke kan skrives i kanonisk form (aldri en stille feil dato)", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, 8.64e15 + 1, -8.64e15 - 1, Date.UTC(10_000, 0, 1), -62_167_219_200_001]) {
      expect(() => instantFromMs(bad), String(bad)).toThrow(RangeError);
    }
    expect(instantFromMs(0)).toBe("1970-01-01T00:00:00.000Z");
    expect(instantFromMs(Date.UTC(9999, 11, 31, 23, 59, 59, 999))).toBe("9999-12-31T23:59:59.999Z");
  });
});

describe("K4: klokken i konteksten", () => {
  it("now_ms = 0 er en gyldig klokke (ikke invalid_context): et grant utstedt senere avvises som issued_in_future", async () => {
    const world = makeWorld();
    const result = denied(await verifyWith(world, issueGrant(world), { now_ms: 0 }));
    expect(result.reason).toBe("issued_in_future");
    expect(world.replay.size).toBe(0);
  });
});

describe("K4: replay-vernets standardgrenser er festet", () => {
  it("standardkonstantene og at standardvernet holder et grant like lenge som det kan leve (TTL + maks skjev) men ikke lenger", () => {
    expect(REPLAY_GUARD_DEFAULT_MAX_ENTRIES).toBe(100_000);
    expect(REPLAY_GUARD_DEFAULT_SWEEP_INTERVAL_MS).toBe(1_000);
    expect(REPLAY_GUARD_DEFAULT_MAX_RETENTION_MS).toBe(EMPIRE_GRANT_MAX_TTL_MS + EMPIRE_GRANT_MAX_CLOCK_SKEW_MS);
    const guard = new ProcessLocalReplayGuard();
    const jti = "jti-default-bounds-00000001";
    expect(guard.consume({ jti, expires_at_ms: NOW_MS + REPLAY_GUARD_DEFAULT_MAX_RETENTION_MS }, NOW_MS)).toBe("fresh");
    expect(() => guard.consume({ jti: `${jti}x`, expires_at_ms: NOW_MS + REPLAY_GUARD_DEFAULT_MAX_RETENTION_MS + 1 }, NOW_MS)).toThrow();
  });

  it("et grant med maks skjev og maks TTL får en oppføring som standardvernet godtar (ingen falsk replay_guard_unavailable)", async () => {
    const world = makeWorld();
    const issued = NOW_MS + EMPIRE_GRANT_MAX_CLOCK_SKEW_MS;
    const grant = issueGrant(world, { issued_at: instantFromMs(issued), expires_at: instantFromMs(issued + EMPIRE_GRANT_MAX_TTL_MS) });
    const result = await verifyWith(world, grant, { clock_skew_ms: EMPIRE_GRANT_MAX_CLOCK_SKEW_MS });
    expect(result.ok).toBe(true);
  });
});
