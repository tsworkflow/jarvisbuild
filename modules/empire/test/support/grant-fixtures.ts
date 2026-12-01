import { generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import {
  EMPIRE_GRANT_MAX_TTL_MS,
  EpochBook,
  ProcessLocalReplayGuard,
  computeEntitySetHash,
  empireGrantSigningBytes,
  empirePossessionSigningBytes,
  verifyEmpireGrant,
  type EmpireGrant,
  type EmpireGrantPayload,
  type EmpireGrantVerification,
  type EntityGrantEntry,
  type EntityState,
  type EntityStateSource,
  type GrantVerifier,
  type TierInputs,
  type VerifyEmpireGrantContext
} from "../../src/index.ts";
import { instantFromMs } from "../../src/instant.ts";
import { emptyInputs, inputs } from "./tier-fixtures.ts";

/** Fast «nå» for alle tester (ingen systemklokke i koden: tid injiseres). */
export const NOW_MS = Date.UTC(2026, 10, 26, 12, 0, 0, 0);

/**
 * Testnøkler: ekte Ed25519 generert i minnet per kjøring. Pakken selv har ingen nøkkelhåndtering - kun testene signerer.
 * Utsteder-nøkkelen signerer grantet; enhetsnøklene (ett par per `device_key_id`) signerer besittelsesbeviset.
 */
export class TestKeys {
  readonly issuer = generateKeyPairSync("ed25519");
  private readonly devicePairs = new Map<string, { publicKey: KeyObject; privateKey: KeyObject }>();

  ensureDevice(deviceKeyId: string): void {
    if (!this.devicePairs.has(deviceKeyId)) this.devicePairs.set(deviceKeyId, generateKeyPairSync("ed25519"));
  }

  signGrantBytes(bytes: Uint8Array): string {
    return sign(null, bytes, this.issuer.privateKey).toString("base64");
  }

  signPossessionBytes(deviceKeyId: string, bytes: Uint8Array): string {
    this.ensureDevice(deviceKeyId);
    return sign(null, bytes, (this.devicePairs.get(deviceKeyId) as { privateKey: KeyObject }).privateKey).toString("base64");
  }

  devicePublicKey(deviceKeyId: string): KeyObject | undefined {
    return this.devicePairs.get(deviceKeyId)?.publicKey;
  }
}

/** Ed25519-implementasjon av `GrantVerifier`-porten i test (i drift kobler MCE2 til eksisterende enhets-/sesjonsnøkler). */
export class Ed25519TestVerifier implements GrantVerifier {
  readonly calls = { grant: 0, possession: 0 };
  constructor(private readonly keys: TestKeys) {}

  verifyGrantSignature(input: { signing_bytes: Uint8Array; signature: string }): boolean {
    this.calls.grant += 1;
    try {
      return verify(null, input.signing_bytes, this.keys.issuer.publicKey, Buffer.from(input.signature, "base64"));
    } catch {
      return false;
    }
  }

  verifyPossession(input: { device_key_id: string; signing_bytes: Uint8Array; signature: string }): boolean {
    this.calls.possession += 1;
    const key = this.keys.devicePublicKey(input.device_key_id);
    if (key === undefined) return false;
    try {
      return verify(null, input.signing_bytes, key, Buffer.from(input.signature, "base64"));
    } catch {
      return false;
    }
  }
}

export class TestEntitySource implements EntityStateSource {
  readonly states = new Map<string, EntityState>();
  calls = 0;

  set(entityId: string, state: EntityState): this {
    this.states.set(entityId, state);
    return this;
  }

  statesOf(entityIds: readonly string[]): ReadonlyMap<string, EntityState> {
    this.calls += 1;
    const out = new Map<string, EntityState>();
    for (const id of entityIds) {
      const state = this.states.get(id);
      if (state !== undefined) out.set(id, state);
    }
    return out;
  }
}

export const T1_INPUTS: TierInputs = inputs({ resources: ["business_app"], data_classes: ["internal"], authority_class: "B" });
export const T2_INPUTS: TierInputs = inputs({ resources: ["production_system"], data_classes: ["customer_data"], authority_class: "B" });
export const T3_INPUTS: TierInputs = inputs({ resources: ["payment_write"], data_classes: ["payroll_data"], authority_class: "D" });
export const T4_INPUTS: TierInputs = inputs({ resources: ["authority_plane"], authority_class: "D" });

export function activeEntity(tierInputs: TierInputs = T2_INPUTS, heldTier?: EntityState["held_tier"]): EntityState {
  return heldTier === undefined ? { lifecycle: "active", tier_inputs: tierInputs } : { lifecycle: "active", tier_inputs: tierInputs, held_tier: heldTier };
}

export const ENTITY_A = "ent-alpha";
export const ENTITY_B = "ent-beta";
export const ENTITY_C = "ent-gamma";
export const USER = "user-1";
export const SESSION = "sess-1";
export const DEVICE = "dev-key-1";
export const EMPIRE = "empire-1";
export const JTI_PREFIX = "jti-test-abcdefgh-";

export interface World {
  keys: TestKeys;
  book: EpochBook;
  replay: ProcessLocalReplayGuard;
  entities: TestEntitySource;
  verifier: Ed25519TestVerifier;
}

export function makeWorld(): World {
  const keys = new TestKeys();
  keys.ensureDevice(DEVICE);
  const entities = new TestEntitySource()
    .set(ENTITY_A, activeEntity())
    .set(ENTITY_B, activeEntity())
    .set(ENTITY_C, activeEntity());
  return { keys, book: new EpochBook(), replay: new ProcessLocalReplayGuard(), entities, verifier: new Ed25519TestVerifier(keys) };
}

let jtiCounter = 0;
export function nextJti(): string {
  jtiCounter += 1;
  return `${JTI_PREFIX}${String(jtiCounter).padStart(6, "0")}`;
}

export interface GrantOverrides extends Partial<Omit<EmpireGrantPayload, "entities">> {
  entities?: readonly EntityGrantEntry[];
}

/** Nyttelasten uten signaturfeltet (uten en ubrukt destrukturering, som lint avviser). */
export function payloadOf(grant: EmpireGrant): EmpireGrantPayload {
  const copy: Record<string, unknown> = { ...grant };
  delete copy["signature"];
  return copy as unknown as EmpireGrantPayload;
}

/** Bygger og SIGNERER et gyldig grant mot dagens epoker i `world.book` (overstyringer etter signering lages ved å spre over resultatet). */
export function issueGrant(world: World, overrides: GrantOverrides = {}): EmpireGrant {
  const entities = (overrides.entities ?? [
    { entity_id: ENTITY_A, role: "owner" },
    { entity_id: ENTITY_B, role: "owner" }
  ]).map((e) => ({ ...e }));
  const userId = overrides.user_id ?? USER;
  const sessionId = overrides.session_id ?? SESSION;
  const deviceKeyId = overrides.device_key_id ?? DEVICE;
  const empireId = overrides.empire_id ?? EMPIRE;
  const reading = world.book.read({
    user_id: userId,
    session_id: sessionId,
    device_key_id: deviceKeyId,
    empire_id: empireId,
    entity_ids: entities.map((e) => e.entity_id)
  });
  const issuedAt = overrides.issued_at ?? instantFromMs(NOW_MS - 1_000);
  const payload: EmpireGrantPayload = {
    schema_version: 1,
    jti: overrides.jti ?? nextJti(),
    user_id: userId,
    session_id: sessionId,
    device_key_id: deviceKeyId,
    empire_id: empireId,
    entities: [...entities].sort((a, b) => (a.entity_id < b.entity_id ? -1 : a.entity_id > b.entity_id ? 1 : 0)),
    tier: overrides.tier ?? "T2",
    membership_epoch: overrides.membership_epoch ?? reading.epochs.membership_epoch,
    policy_epoch: overrides.policy_epoch ?? reading.epochs.policy_epoch,
    tier_epoch: overrides.tier_epoch ?? reading.epochs.tier_epoch,
    empire_epoch: overrides.empire_epoch ?? reading.epochs.empire_epoch,
    auth_strength: overrides.auth_strength ?? "signed",
    issued_at: issuedAt,
    expires_at: overrides.expires_at ?? instantFromMs(Date.parse(issuedAt) + EMPIRE_GRANT_MAX_TTL_MS),
    entity_set_hash: overrides.entity_set_hash ?? computeEntitySetHash(entities)
  };
  world.keys.ensureDevice(payload.device_key_id);
  return { ...payload, signature: world.keys.signGrantBytes(empireGrantSigningBytes(payload)) };
}

export interface PresenterOverrides {
  session_id?: string;
  device_key_id?: string;
  /** Hvilken enhetsnøkkel som SIGNERER beviset (standard: grantets `device_key_id`). */
  signer_device_key_id?: string;
  presented_at_ms?: number;
  signature?: string;
}

export function presenterFor(world: World, grant: EmpireGrant, overrides: PresenterOverrides = {}): VerifyEmpireGrantContext["presenter"] {
  const presentedAt = instantFromMs(overrides.presented_at_ms ?? NOW_MS);
  const signerId = overrides.signer_device_key_id ?? grant.device_key_id;
  const claimedDevice = overrides.device_key_id ?? grant.device_key_id;
  const claimedSession = overrides.session_id ?? grant.session_id;
  const bytes = empirePossessionSigningBytes({
    jti: grant.jti,
    device_key_id: grant.device_key_id,
    session_id: grant.session_id,
    entity_set_hash: grant.entity_set_hash,
    presented_at: presentedAt
  });
  return {
    session_id: claimedSession,
    device_key_id: claimedDevice,
    proof: { signature: overrides.signature ?? world.keys.signPossessionBytes(signerId, bytes), presented_at: presentedAt }
  };
}

export interface VerifyOptions {
  now_ms?: number;
  clock_skew_ms?: number;
  min_auth_strength?: "passive" | "active" | "signed";
  presenter?: PresenterOverrides;
  ctx?: Partial<VerifyEmpireGrantContext>;
}

/**
 * `presenterFor` leser felt av grantet og signerer bytes over dem. For søppel- og fiendtlige innganger (ikke et grant: `undefined`, en proxy som kaster, en sirkulær struktur)
 * kaster det i fixturen, ikke i koden som testes: da bygges en GYLDIG presenter med et bevis som ikke binder noe, slik at det er `verifyEmpireGrant` som avviser grantet.
 */
function presenterForUnknown(world: World, grant: unknown, overrides: PresenterOverrides): VerifyEmpireGrantContext["presenter"] {
  try {
    return presenterFor(world, (grant ?? {}) as EmpireGrant, overrides);
  } catch {
    return {
      session_id: overrides.session_id ?? SESSION,
      device_key_id: overrides.device_key_id ?? DEVICE,
      proof: { signature: `${"A".repeat(85)}A==`, presented_at: instantFromMs(overrides.presented_at_ms ?? NOW_MS) }
    };
  }
}

export function verifyWith(world: World, grant: unknown, options: VerifyOptions = {}): Promise<EmpireGrantVerification> {
  const ctx: VerifyEmpireGrantContext = {
    now_ms: options.now_ms ?? NOW_MS,
    ...(options.clock_skew_ms !== undefined ? { clock_skew_ms: options.clock_skew_ms } : {}),
    ...(options.min_auth_strength !== undefined ? { min_auth_strength: options.min_auth_strength } : {}),
    presenter: presenterForUnknown(world, grant, options.presenter ?? {}),
    verifier: world.verifier,
    epochs: world.book,
    entities: world.entities,
    replay: world.replay,
    ...(options.ctx ?? {})
  };
  return verifyEmpireGrant(grant, ctx);
}

export { emptyInputs };
