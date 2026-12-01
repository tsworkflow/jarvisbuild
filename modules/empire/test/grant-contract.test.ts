import { createHash } from "node:crypto";
import { SESSION_GRANT_TTL_MS, canonicalStringify } from "@jarvis/contracts";
import { describe, expect, it } from "vitest";
import {
  EMPIRE_GRANT_DEFAULT_CLOCK_SKEW_MS,
  EMPIRE_GRANT_MAX_CLOCK_SKEW_MS,
  EMPIRE_GRANT_MAX_ENTITIES,
  EMPIRE_GRANT_MAX_TTL_MS,
  EMPIRE_GRANT_MIN_AUTH_STRENGTH,
  EMPIRE_POSSESSION_WINDOW_MS,
  EmpireGrantPayloadSchema,
  EmpireGrantSchema,
  EntitySetError,
  canonicalizeEntities,
  computeEntitySetHash,
  empireGrantSigningBytes,
  empirePossessionSigningBytes,
  isCanonicalEntityList,
  type EmpireGrant,
  type EmpireGrantPayload
} from "../src/index.ts";
import { instantFromMs, parseInstantMs } from "../src/instant.ts";
import { ENTITY_A, ENTITY_B, NOW_MS, issueGrant, makeWorld, payloadOf } from "./support/grant-fixtures.ts";

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

function validGrant(): EmpireGrant {
  return issueGrant(makeWorld());
}

describe("K3: konstanter", () => {
  it("TTL-taket er 5 minutter og aldri session_grants sine 15 minutter", () => {
    expect(EMPIRE_GRANT_MAX_TTL_MS).toBe(300_000);
    expect(EMPIRE_GRANT_MAX_TTL_MS).toBeLessThan(SESSION_GRANT_TTL_MS);
    expect(SESSION_GRANT_TTL_MS).toBe(900_000);
  });

  it("klokkeskjev, besittelsesvindu, minste autentiseringsstyrke og maksimalt antall entiteter", () => {
    expect(EMPIRE_GRANT_DEFAULT_CLOCK_SKEW_MS).toBe(5_000);
    expect(EMPIRE_GRANT_MAX_CLOCK_SKEW_MS).toBe(30_000);
    expect(EMPIRE_GRANT_DEFAULT_CLOCK_SKEW_MS).toBeLessThanOrEqual(EMPIRE_GRANT_MAX_CLOCK_SKEW_MS);
    expect(EMPIRE_POSSESSION_WINDOW_MS).toBe(30_000);
    expect(EMPIRE_GRANT_MIN_AUTH_STRENGTH).toBe("active");
    expect(EMPIRE_GRANT_MAX_ENTITIES).toBe(64);
  });
});

describe("K3: EmpireGrant-kontrakten er egen og .strict()", () => {
  it("et gyldig signert grant parses uendret", () => {
    const grant = validGrant();
    const parsed = EmpireGrantSchema.safeParse(grant);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data).toEqual(grant);
  });

  it("alle feltene fra planen finnes: jti, bruker/sesjon/enhetsnøkkel, empire, entiteter+roller, tier, fire epoker, auth_strength, tider, hash", () => {
    const keys = Object.keys(validGrant()).sort();
    expect(keys).toEqual(
      [
        "auth_strength", "device_key_id", "empire_epoch", "empire_id", "entities", "entity_set_hash", "expires_at", "issued_at", "jti", "membership_epoch",
        "policy_epoch", "schema_version", "session_id", "signature", "tier", "tier_epoch", "user_id"
      ].sort()
    );
  });

  it("ukjente nøkler avvises (.strict()) på toppnivå, i entitetsoppføringer og i nyttelasten", () => {
    const grant = validGrant();
    expect(EmpireGrantSchema.safeParse({ ...grant, tenant_id: "t" }).success).toBe(false);
    expect(EmpireGrantSchema.safeParse({ ...grant, entities: [{ ...grant.entities[0], extra: 1 }] }).success).toBe(false);
    const payload = payloadOf(grant);
    expect(EmpireGrantPayloadSchema.safeParse(payload).success).toBe(true);
    expect(EmpireGrantPayloadSchema.safeParse({ ...payload, signature: grant.signature }).success).toBe(false);
  });

  it.each(Object.keys(validGrant()).map((k) => [k] as const))("manglende felt %s avvises", (field) => {
    const copy: Record<string, unknown> = { ...validGrant() };
    delete copy[field];
    expect(EmpireGrantSchema.safeParse(copy).success).toBe(false);
  });

  it("verdier utenfor kontrakten avvises", () => {
    const g = validGrant();
    const bad: Array<[string, Record<string, unknown>]> = [
      ["schema_version 2", { schema_version: 2 }],
      ["tom jti", { jti: "" }],
      ["for kort jti", { jti: "short" }],
      ["jti med mellomrom", { jti: "jti-with space-0000000" }],
      ["for lang jti", { jti: "j".repeat(129) }],
      ["user_id tom", { user_id: "" }],
      ["user_id starter med symbol", { user_id: "-user" }],
      ["session_id med linjeskift", { session_id: "a\nb" }],
      ["device_key_id for lang", { device_key_id: "d".repeat(129) }],
      ["empire_id unicode", { empire_id: "empíre" }],
      ["tier T5", { tier: "T5" }],
      ["tier liten bokstav", { tier: "t2" }],
      ["negativ epoke", { membership_epoch: -1 }],
      ["flyttallsepoke", { policy_epoch: 1.5 }],
      ["epoke over trygt heltall", { tier_epoch: Number.MAX_SAFE_INTEGER + 1 }],
      ["NaN-epoke", { empire_epoch: Number.NaN }],
      ["streng som epoke", { empire_epoch: "1" }],
      ["ukjent auth_strength", { auth_strength: "root" }],
      ["issued_at uten millisekunder", { issued_at: "2026-11-26T11:59:59Z" }],
      ["issued_at med offset", { issued_at: "2026-11-26T12:59:59.000+01:00" }],
      ["issued_at 31. februar", { issued_at: "2026-02-31T00:00:00.000Z" }],
      ["expires_at 24:00", { expires_at: "2026-11-26T24:00:00.000Z" }],
      ["expires_at tall", { expires_at: NOW_MS }],
      ["hash med store bokstaver", { entity_set_hash: "A".repeat(64) }],
      ["hash for kort", { entity_set_hash: "a".repeat(63) }],
      ["signatur tom", { signature: "" }],
      ["signatur med mellomrom", { signature: `${"A".repeat(64)} ${"A".repeat(30)}` }]
    ];
    for (const [label, patch] of bad) expect(EmpireGrantSchema.safeParse({ ...g, ...patch }).success, label).toBe(false);
  });

  it("entitetsliste: tom avvises, 64 er maks, 65 avvises, ugyldig rolle/id avvises", () => {
    const g = validGrant();
    const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ entity_id: `ent-${String(i).padStart(3, "0")}`, role: "owner" }));
    expect(EmpireGrantSchema.safeParse({ ...g, entities: [] }).success).toBe(false);
    expect(EmpireGrantSchema.safeParse({ ...g, entities: mk(64) }).success).toBe(true);
    expect(EmpireGrantSchema.safeParse({ ...g, entities: mk(65) }).success).toBe(false);
    expect(EmpireGrantSchema.safeParse({ ...g, entities: [{ entity_id: "ent-a", role: "Owner" }] }).success).toBe(false);
    expect(EmpireGrantSchema.safeParse({ ...g, entities: [{ entity_id: "", role: "owner" }] }).success).toBe(false);
    expect(EmpireGrantSchema.safeParse({ ...g, entities: [{ entity_id: "ent-a" }] }).success).toBe(false);
    expect(EmpireGrantSchema.safeParse({ ...g, entities: "ent-a" }).success).toBe(false);
  });

  it("tidspunkter har kanonisk form og kan kun konverteres tur-retur", () => {
    expect(parseInstantMs("2026-11-26T12:00:00.000Z")).toBe(NOW_MS);
    expect(instantFromMs(NOW_MS)).toBe("2026-11-26T12:00:00.000Z");
    for (const bad of [
      "2026-11-26T12:00:00Z",
      "2026-11-26 12:00:00.000Z",
      "2026-11-26T12:00:00.000+00:00",
      "2026-02-30T00:00:00.000Z",
      "2026-12-31T24:00:00.000Z",
      "",
      "not-a-date",
      "2026-11-26T12:00:00.0000Z",
      // Mønsteret er riktig, men datoen finnes ikke: parseren skal returnere undefined, aldri kaste.
      "2026-13-01T00:00:00.000Z",
      "2026-00-10T00:00:00.000Z",
      "2026-01-32T00:00:00.000Z",
      "2026-01-01T25:00:00.000Z",
      "2026-01-01T00:60:00.000Z",
      "2026-01-01T00:00:60.000Z"
    ]) {
      expect(() => parseInstantMs(bad), bad).not.toThrow();
      expect(parseInstantMs(bad), bad).toBeUndefined();
    }
    expect(parseInstantMs(5)).toBeUndefined();
    expect(parseInstantMs(null)).toBeUndefined();
    expect(parseInstantMs("2024-02-29T23:59:59.999Z")).toBe(Date.UTC(2024, 1, 29, 23, 59, 59, 999));
  });

  it("lengdegrenser: ID 128 tegn er gyldig og 129 ikke; jti 16-128 tegn; rolle 1-32 tegn", () => {
    const g = validGrant();
    const ok = (patch: Record<string, unknown>): boolean => EmpireGrantSchema.safeParse({ ...g, ...patch }).success;
    expect(ok({ user_id: "u".repeat(128) })).toBe(true);
    expect(ok({ user_id: "u".repeat(129) })).toBe(false);
    expect(ok({ jti: "j".repeat(16) })).toBe(true);
    expect(ok({ jti: "j".repeat(15) })).toBe(false);
    expect(ok({ jti: "j".repeat(128) })).toBe(true);
    expect(ok({ jti: "j".repeat(129) })).toBe(false);
    const withRole = (role: string): boolean => ok({ entities: [{ entity_id: "ent-a", role }] });
    expect(withRole("r".repeat(32))).toBe(true);
    expect(withRole("r".repeat(33))).toBe(false);
    expect(withRole("r")).toBe(true);
    expect(withRole("")).toBe(false);
  });
});

describe("K3: entity_set_hash (kanonisk hash over sortert entitetssett + roller)", () => {
  const set = [
    { entity_id: ENTITY_B, role: "admin" },
    { entity_id: ENTITY_A, role: "owner" }
  ];

  it("er uavhengig av rekkefølge, men følsom for entitet og rolle", () => {
    const base = computeEntitySetHash(set);
    expect(computeEntitySetHash([...set].reverse())).toBe(base);
    expect(computeEntitySetHash([{ entity_id: ENTITY_B, role: "owner" }, { entity_id: ENTITY_A, role: "owner" }])).not.toBe(base);
    expect(computeEntitySetHash([...set, { entity_id: "ent-gamma", role: "owner" }])).not.toBe(base);
    expect(computeEntitySetHash([set[1] as { entity_id: string; role: string }])).not.toBe(base);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
  });

  it("er injektiv over feltgrenser (id og rolle kan ikke flyttes mellom feltene)", () => {
    const a = computeEntitySetHash([{ entity_id: "ent-a", role: "b" }]);
    const b = computeEntitySetHash([{ entity_id: "ent-a-b", role: "b" }]);
    const c = computeEntitySetHash([{ entity_id: "ent-a", role: "b_b" }]);
    const d = computeEntitySetHash([{ entity_id: "ent-a" , role: "b" }, { entity_id: "ent-b", role: "b" }]);
    expect(new Set([a, b, c, d]).size).toBe(4);
  });

  it("stemmer med en uavhengig gjenberegning (domeneseparert SHA-256 over kanonisk JSON av det sorterte settet)", () => {
    const independent = createHash("sha256")
      .update(`jarvis.empire.entity-set.v1\n${canonicalStringify([{ entity_id: ENTITY_A, role: "owner" }, { entity_id: ENTITY_B, role: "admin" }])}`, "utf8")
      .digest("hex");
    expect(computeEntitySetHash(set)).toBe(independent);
  });

  it("duplikater, tomt sett og ugyldige oppføringer avvises", () => {
    expect(() => computeEntitySetHash([])).toThrow(EntitySetError);
    expect(() => computeEntitySetHash([{ entity_id: ENTITY_A, role: "owner" }, { entity_id: ENTITY_A, role: "admin" }])).toThrow(EntitySetError);
    expect(() => computeEntitySetHash([{ entity_id: "", role: "owner" }])).toThrow(EntitySetError);
    expect(() => computeEntitySetHash([{ entity_id: ENTITY_A, role: "OWNER" }])).toThrow(EntitySetError);
    expect(() => computeEntitySetHash(Array.from({ length: 65 }, (_, i) => ({ entity_id: `e${i}`, role: "owner" })))).toThrow(EntitySetError);
  });

  it("kanonisering sorterer stigende på entity_id, endrer ikke inngangen og er idempotent", () => {
    const input = Object.freeze([...set]);
    const once = canonicalizeEntities(input);
    expect(once.map((e) => e.entity_id)).toEqual([ENTITY_A, ENTITY_B]);
    expect(canonicalizeEntities(once)).toEqual(once);
    expect(input[0]?.entity_id).toBe(ENTITY_B);
    expect(isCanonicalEntityList(once)).toBe(true);
    expect(isCanonicalEntityList(set)).toBe(false);
    expect(isCanonicalEntityList([once[0], once[0]] as never)).toBe(false);
    expect(isCanonicalEntityList([])).toBe(false);
  });
});

describe("K3: signeringsbytes (hva signaturen binder)", () => {
  it("er deterministiske, domeneseparerte og uavhengige av nøkkelrekkefølge og av signaturfeltet", () => {
    const grant = validGrant();
    const payload = payloadOf(grant);
    const bytes = text(empireGrantSigningBytes(payload));
    expect(bytes.startsWith("jarvis.empire.grant.v1\n")).toBe(true);
    expect(text(empireGrantSigningBytes(payload))).toBe(bytes);
    const reordered = Object.fromEntries(Object.entries(payload).reverse()) as EmpireGrantPayload;
    expect(text(empireGrantSigningBytes(reordered))).toBe(bytes);
    expect(bytes).not.toContain(grant.signature);
  });

  it("hvert felt i nyttelasten er bundet: endring av ett enkelt felt endrer bytene", () => {
    const payload = payloadOf(validGrant());
    const base = text(empireGrantSigningBytes(payload));
    const changes: Array<[string, Partial<EmpireGrantPayload>]> = [
      ["jti", { jti: "jti-changed-00000001" }],
      ["user_id", { user_id: "user-2" }],
      ["session_id", { session_id: "sess-2" }],
      ["device_key_id", { device_key_id: "dev-key-2" }],
      ["empire_id", { empire_id: "empire-2" }],
      ["entities (rolle)", { entities: [{ ...payload.entities[0], role: "viewer" } as never, payload.entities[1] as never] }],
      ["entities (id)", { entities: [{ ...payload.entities[0], entity_id: "ent-zzz" } as never, payload.entities[1] as never] }],
      ["tier", { tier: "T3" }],
      ["membership_epoch", { membership_epoch: payload.membership_epoch + 1 }],
      ["policy_epoch", { policy_epoch: payload.policy_epoch + 1 }],
      ["tier_epoch", { tier_epoch: payload.tier_epoch + 1 }],
      ["empire_epoch", { empire_epoch: payload.empire_epoch + 1 }],
      ["auth_strength", { auth_strength: "active" }],
      ["issued_at", { issued_at: "2026-11-26T11:59:58.000Z" }],
      ["expires_at", { expires_at: "2026-11-26T12:03:00.000Z" }],
      ["entity_set_hash", { entity_set_hash: "0".repeat(64) }]
    ];
    // Dekningsvakt: tillegg av et nytt nyttelastfelt i kontrakten uten en rad her feiler (schema_version er en literal og kan ikke endres).
    const covered = new Set(changes.map(([label]) => label.split(" ")[0]));
    expect([...covered].sort()).toEqual(Object.keys(payload).filter((k) => k !== "schema_version").sort());
    for (const [label, patch] of changes) expect(text(empireGrantSigningBytes({ ...payload, ...patch })), label).not.toBe(base);
  });

  /**
   * KNOWN-ANSWER-test (A-M1/G13): wire-formatet er kontrakten mot utstederen (MCE2). Vektorene er FASTE (heksverdier av de eksakte bytene) og er regnet ut en gang, uavhengig av
   * koden som testes: håndskrevet tekst med alfabetisk sorterte nøkler, aldri `JSON.stringify`/`canonicalStringify` av et objekt. En endring av nøkkelrekkefølge, domenestreng,
   * feltsett eller kodingen gjør denne testen rød (og krever da en bevisst versjonsendring av formatet, `...v2`).
   */
  const KAT_ENTITIES = [
    { entity_id: "ent-a", role: "owner" },
    { entity_id: "ent-b", role: "viewer" }
  ];
  const KAT_SET_HASH = "f14b99577227eec35d90762059c8ff6fbcf82585a9e7babce2f667ee16740054";
  const KAT_GRANT_BYTES_HEX = [
    "6a61727669732e656d706972652e6772616e742e76310a7b22617574685f737472656e677468223a227369676e656422",
    "2c226465766963655f6b65795f6964223a226465762d6b6174222c22656d706972655f65706f6368223a342c22656d70",
    "6972655f6964223a22656d706972652d6b6174222c22656e746974696573223a5b7b22656e746974795f6964223a2265",
    "6e742d61222c22726f6c65223a226f776e6572227d2c7b22656e746974795f6964223a22656e742d62222c22726f6c65",
    "223a22766965776572227d5d2c22656e746974795f7365745f68617368223a2266313462393935373732323765656333",
    "356439303736323035396338666636666263663832353835613965376261626365326636363765653136373430303534",
    "222c22657870697265735f6174223a22323032362d31312d32365431323a30353a30302e3030305a222c226973737565",
    "645f6174223a22323032362d31312d32365431323a30303a30302e3030305a222c226a7469223a226a74692d6b61742d",
    "30313233343536373839222c226d656d626572736869705f65706f6368223a312c22706f6c6963795f65706f6368223a",
    "322c22736368656d615f76657273696f6e223a312c2273657373696f6e5f6964223a22736573732d6b6174222c227469",
    "6572223a225432222c22746965725f65706f6368223a332c22757365725f6964223a22757365722d6b6174227d"
  ].join("");
  const KAT_POP_BYTES_HEX = [
    "6a61727669732e656d706972652e706f702e76310a7b226465766963655f6b65795f6964223a226465762d6b6174222c",
    "22656e746974795f7365745f68617368223a226631346239393537373232376565633335643930373632303539633866",
    "6636666263663832353835613965376261626365326636363765653136373430303534222c226a7469223a226a74692d",
    "6b61742d30313233343536373839222c2270726573656e7465645f6174223a22323032362d31312d32365431323a3030",
    "3a30312e3030305a222c2273657373696f6e5f6964223a22736573732d6b6174227d"
  ].join("");
  const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

  it("known-answer: entity_set_hash, grantets signeringsbytes og besittelsesbytes er NØYAKTIG de faste vektorene (kanonisk nøkkelrekkefølge, domenestreng, koding) (A-M1/G13)", () => {
    expect(computeEntitySetHash(KAT_ENTITIES)).toBe(KAT_SET_HASH);
    const grantBytes = empireGrantSigningBytes({
      schema_version: 1,
      jti: "jti-kat-0123456789",
      user_id: "user-kat",
      session_id: "sess-kat",
      device_key_id: "dev-kat",
      empire_id: "empire-kat",
      entities: KAT_ENTITIES,
      tier: "T2",
      membership_epoch: 1,
      policy_epoch: 2,
      tier_epoch: 3,
      empire_epoch: 4,
      auth_strength: "signed",
      issued_at: "2026-11-26T12:00:00.000Z",
      expires_at: "2026-11-26T12:05:00.000Z",
      entity_set_hash: KAT_SET_HASH
    });
    expect(hexOf(grantBytes)).toBe(KAT_GRANT_BYTES_HEX);
    const possessionBytes = empirePossessionSigningBytes({
      jti: "jti-kat-0123456789",
      device_key_id: "dev-kat",
      session_id: "sess-kat",
      entity_set_hash: KAT_SET_HASH,
      presented_at: "2026-11-26T12:00:01.000Z"
    });
    expect(hexOf(possessionBytes)).toBe(KAT_POP_BYTES_HEX);
    // Lesbar form av samme vektor (alfabetisk sorterte nøkler, ingen mellomrom, domenestreng + linjeskift først).
    expect(text(grantBytes)).toBe(
      `jarvis.empire.grant.v1\n{"auth_strength":"signed","device_key_id":"dev-kat","empire_epoch":4,"empire_id":"empire-kat","entities":[{"entity_id":"ent-a","role":"owner"},{"entity_id":"ent-b","role":"viewer"}],"entity_set_hash":"${KAT_SET_HASH}","expires_at":"2026-11-26T12:05:00.000Z","issued_at":"2026-11-26T12:00:00.000Z","jti":"jti-kat-0123456789","membership_epoch":1,"policy_epoch":2,"schema_version":1,"session_id":"sess-kat","tier":"T2","tier_epoch":3,"user_id":"user-kat"}`
    );
  });

  it("ugyldig nyttelast kan ikke signeres (avvises før bytes lages)", () => {
    const payload = payloadOf(validGrant());
    expect(() => empireGrantSigningBytes({ ...payload, tier: "T9" } as never)).toThrow();
    expect(() => empireGrantSigningBytes({ ...payload, schema_version: 2 } as never)).toThrow();
    expect(() => empireGrantSigningBytes({ ...payload, extra: 1 } as never)).toThrow();
  });

  it("besittelsesbeviset har eget domene og binder jti, enhetsnøkkel, sesjon, entitetssett-hash og presentasjonstid", () => {
    const grant = validGrant();
    const base = {
      jti: grant.jti,
      device_key_id: grant.device_key_id,
      session_id: grant.session_id,
      entity_set_hash: grant.entity_set_hash,
      presented_at: "2026-11-26T12:00:00.000Z"
    };
    const bytes = text(empirePossessionSigningBytes(base));
    expect(bytes.startsWith("jarvis.empire.pop.v1\n")).toBe(true);
    expect(bytes).not.toBe(text(empireGrantSigningBytes(payloadOf(grant))));
    for (const [field, value] of [
      ["jti", "jti-changed-00000001"],
      ["device_key_id", "dev-key-2"],
      ["session_id", "sess-2"],
      ["entity_set_hash", "1".repeat(64)],
      ["presented_at", "2026-11-26T12:00:00.001Z"]
    ] as const) {
      expect(text(empirePossessionSigningBytes({ ...base, [field]: value })), field).not.toBe(bytes);
    }
    expect(() => empirePossessionSigningBytes({ ...base, presented_at: "nå" })).toThrow();
    expect(() => empirePossessionSigningBytes({ ...base, extra: 1 } as never)).toThrow();
  });
});
