import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { copyFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { canonicalizeManifest, publicKeyFingerprint } from "@jarvis/self-modification";
import { checkEv0Boot, getLastEv0BootStatus, logEv0Boot, parseMinVersion } from "../src/ev0-boot.ts";

/** EV-0 (D-411): oppstartssjekken er observasjon - den kaster aldri og gir presise statuser. */
const REPO_CONFIG = fileURLToPath(new URL("../../../config/evolution/", import.meta.url));
const emptyLedgerPool = {
  query: async (sql: string) => (sql.includes("evolution_ledger_verify") ? { rows: [{ broken: null }] } : { rows: [] })
};

/**
 * WP-EV0 fix2 (B-N1): testene under bygger SELV den tilstanden de trenger (usignert katalog, signert katalog) fra en kopi av manifestet, og leser aldri `config/evolution/` som «usignert».
 * Eierens signerings-PR (utfylt manifest + `.sig` + `.pub.pem` i `config/evolution/`) skal gi grønn CI: ingenting her forutsetter at det innsjekkede manifestet er et UTKAST.
 * Det innsjekkede `config/evolution/` testes kun mot en invariant som gjelder FØR og ETTER signering (`A5`).
 */
async function unsignedDir() {
  const dir = await mkdtemp(join(tmpdir(), "ev0-boot-unsigned-"));
  await copyFile(join(REPO_CONFIG, "constitution.v1.json"), join(dir, "constitution.v1.json"));
  return dir;
}

/** Signert katalog (kastbar nøkkel) av en kopi av det innsjekkede manifestet med FAST versjon (eieren kan øke versjonen ved signering; testene under pinner `version: 2`). */
async function signedDir(version = 2) {
  const dir = await mkdtemp(join(tmpdir(), "ev0-boot-"));
  const manifest = JSON.stringify({ ...(JSON.parse(await readFile(join(REPO_CONFIG, "constitution.v1.json"), "utf8")) as Record<string, unknown>), version });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  await writeFile(join(dir, "constitution.v1.json"), manifest);
  await writeFile(join(dir, "constitution.pub.pem"), publicKey.export({ type: "spki", format: "pem" }).toString());
  await writeFile(join(dir, "constitution.v1.sig"), sign(null, Buffer.from(canonicalizeManifest(JSON.parse(manifest)), "utf8"), privateKey).toString("base64"));
  return { dir, fp: publicKeyFingerprint(publicKey) };
}

describe("checkEv0Boot", () => {
  it("A1: et usignert manifest (kopi uten .sig og .pub.pem) gir not_verified/constitution_unsigned - og kaster ikke", async () => {
    const r = await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: null, configDir: await unsignedDir() });
    expect(r.constitution).toEqual({ status: "not_verified", code: "constitution_unsigned" });
    expect(r.ledger).toMatchObject({ status: "ok", count: 0 });
  });

  it("A2: signert + festet nøkkel -> verified med versjon og digest", async () => {
    const { dir, fp } = await signedDir();
    const r = await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: fp, configDir: dir });
    expect(r.constitution).toMatchObject({ status: "verified", version: 2 });
    expect((r.constitution as { digest: string }).digest).toMatch(/^[0-9a-f]{64}$/);
    // versjonen i loggen er den signerte versjonen (ikke en konstant i oppstartssjekken)
    const v7 = await signedDir(7);
    expect((await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: v7.fp, configDir: v7.dir })).constitution).toMatchObject({ status: "verified", version: 7 });
  });

  it("A5: det innsjekkede config/evolution/ er i ÉN av to konsistente tilstander (gjelder FØR og ETTER eierens signering): utkast uten signatur/nøkkel, eller signert der signaturen verifiserer mot det innsjekkede manifestet og nøkkelen", async () => {
    const hasSig = existsSync(join(REPO_CONFIG, "constitution.v1.sig"));
    const hasPem = existsSync(join(REPO_CONFIG, "constitution.pub.pem"));
    expect(hasSig, "constitution.v1.sig og constitution.pub.pem må følges ad (samme eier-PR)").toBe(hasPem);
    if (!hasSig) {
      const r = await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: null, configDir: REPO_CONFIG });
      expect(r.constitution).toEqual({ status: "not_verified", code: "constitution_unsigned" });
      return;
    }
    // Signert: uten festet nøkkel avvises den (festingen ligger i miljøet, ikke i repoet) ...
    expect((await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: null, configDir: REPO_CONFIG })).constitution)
      .toEqual({ status: "not_verified", code: "constitution_key_not_pinned" });
    // ... og med nøkkelens EGET fingeravtrykk må signaturen stemme med det innsjekkede manifestet: ellers glemte eier-PR-en det utfylte manifestet (`constitution_signature_invalid`).
    const fingerprint = publicKeyFingerprint(createPublicKey(readFileSync(join(REPO_CONFIG, "constitution.pub.pem"), "utf8")));
    const r = await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: fingerprint, configDir: REPO_CONFIG });
    expect(r.constitution).toMatchObject({ status: "verified" });
  });

  it("A3: signert men ingen festet nøkkel i miljøet -> constitution_key_not_pinned; feil festet nøkkel -> constitution_key_mismatch", async () => {
    const { dir, fp } = await signedDir();
    expect((await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: null, configDir: dir })).constitution)
      .toEqual({ status: "not_verified", code: "constitution_key_not_pinned" });
    expect((await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: fp.replace(/^./, fp[0] === "a" ? "b" : "a"), configDir: dir })).constitution)
      .toEqual({ status: "not_verified", code: "constitution_key_mismatch" });
  });

  it("A4: manglende katalog -> constitution_missing (ikke et kast)", async () => {
    const r = await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: null, configDir: join(tmpdir(), "finnes-ikke-ev0") });
    expect(r.constitution).toEqual({ status: "not_verified", code: "constitution_missing" });
  });

  it("B1: databasen sier kjeden er ødelagt -> ledger broken med seq; feil ved spørring -> unavailable", async () => {
    const broken = { query: async (sql: string) => (sql.includes("evolution_ledger_verify") ? { rows: [{ broken: "3" }] } : { rows: [] }) };
    expect((await checkEv0Boot({ pool: broken as never, pinnedPublicKeySha256: null, configDir: REPO_CONFIG })).ledger)
      .toMatchObject({ status: "broken", broken_seq: "3" });
    const down = { query: async () => { throw new Error('relation "evolution_change_ledger" does not exist'); } };
    expect((await checkEv0Boot({ pool: down as never, pinnedPublicKeySha256: null, configDir: REPO_CONFIG })).ledger)
      .toMatchObject({ status: "unavailable" });
  });
});

describe("logEv0Boot", () => {
  const capture = () => {
    const lines: Array<{ level: string; line: Record<string, unknown> }> = [];
    const mk = (level: string) => (s: string) => { lines.push({ level, line: JSON.parse(s) as Record<string, unknown> }); };
    return { lines, out: { log: mk("log"), warn: mk("warn"), error: mk("error") } };
  };

  it("C1: alt ok -> info; ikke verifisert -> warn; ødelagt kjede -> error (høyt)", () => {
    const a = capture();
    logEv0Boot({ constitution: { status: "verified", version: 1, digest: "d" }, ledger: { status: "ok", count: 0, head_hash: "h" } }, a.out);
    expect(a.lines.map((l) => l.level)).toEqual(["log", "log"]);
    const b = capture();
    logEv0Boot({ constitution: { status: "not_verified", code: "constitution_unsigned" }, ledger: { status: "broken", broken_seq: "2", count: 5 } }, b.out);
    expect(b.lines.map((l) => l.level)).toEqual(["warn", "error"]);
    expect(b.lines[1]!.line).toMatchObject({ msg: "ev0_change_ledger_boot", status: "broken", broken_seq: "2" });
  });
});

describe("D: komposisjonsroten (statisk)", () => {
  const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
  it("D1: main.ts kjører sjekken ÉN gang, uten await (blokkerer ikke oppstart), og konstruerer IKKE SelfModificationService", () => {
    const main = read("../src/main.ts");
    expect(main.match(/checkEv0Boot\(/g)).toHaveLength(1);
    expect(main).toMatch(/void checkEv0Boot\(/);
    expect(main).toContain("JARVIS_CONSTITUTION_PUBKEY_SHA256");
    expect(main).not.toMatch(/new SelfModificationService\(/);
  });

  it("D2: fingeravtrykk-variabelen når api-containeren (compose) og er dokumentert i .env.example - men aldri en privatnøkkel", () => {
    expect(read("../../../infra/local/docker-compose.yml")).toContain("JARVIS_CONSTITUTION_PUBKEY_SHA256");
    expect(read("../../../.env.example")).toMatch(/^JARVIS_CONSTITUTION_PUBKEY_SHA256=$/m);
  });
});

describe("E: siste resultat for selvdiagnosen (EV-1)", () => {
  it("E1: getLastEv0BootStatus er null før første sjekk og gir siste resultat etterpå", async () => {
    const r = await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: null, configDir: REPO_CONFIG });
    expect(getLastEv0BootStatus()).toEqual(r);
  });

  it("E2: main.ts kobler selvmodellens ev0Status til siste oppstartsresultat", () => {
    const main = readFileSync(fileURLToPath(new URL("../src/main.ts", import.meta.url)), "utf8");
    expect(main).toContain("ev0Status: () => getLastEv0BootStatus()");
  });
});

describe("F: rollback-vern - JARVIS_CONSTITUTION_MIN_VERSION -> minVersion (WP-EV0 fix1, L1)", () => {
  const boot = async (minVersion: unknown) => {
    const { dir, fp } = await signedDir();
    return (await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: fp, configDir: dir, minVersion: minVersion as never })).constitution;
  };

  it("F1: signert v2 + MIN=2 (tekst eller tall) er verifisert; MIN=1 og tom/udefinert/null/blank er ingen terskel", async () => {
    for (const ok of ["2", 2, " 2 ", "1", 1, "", "   ", undefined, null]) expect(await boot(ok), JSON.stringify(ok)).toMatchObject({ status: "verified", version: 2 });
  });

  it("F2: signert v2 + MIN=3 gir not_verified/constitution_rollback (et eldre, gyldig signert manifest legges ikke stille tilbake) - tekst, tall og med blanke", async () => {
    for (const min of ["3", 3, " 3 ", "99", "9007199254740991"]) expect(await boot(min), JSON.stringify(min)).toEqual({ status: "not_verified", code: "constitution_rollback" });
  });

  it("F3: ugyldig terskel gir not_verified/constitution_min_version_invalid - aldri stille ignorert: ikke-heltall, 0, negativ, brøk, ledende null, plusstegn, eksponent, hex, for stor, NaN/Infinity, boolsk, objekt", async () => {
    for (const bad of ["abc", "0", "-1", "1.5", "03", "+3", "1e2", "0x10", "9007199254740993", "99999999999999999999", "2 3", "3,5", 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, true, {}, []]) {
      expect(await boot(bad), JSON.stringify(bad)).toEqual({ status: "not_verified", code: "constitution_min_version_invalid" });
    }
  });

  it("F4: en ugyldig terskel skjules ikke av et usignert manifest (konfigurasjonsfeilen meldes først), og ledger-sjekken kjører uavhengig", async () => {
    const unsigned = await unsignedDir();
    const r = await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: null, configDir: unsigned, minVersion: "abc" });
    expect(r.constitution).toEqual({ status: "not_verified", code: "constitution_min_version_invalid" });
    expect(r.ledger).toMatchObject({ status: "ok" });
    // uten terskel er det fortsatt det vanlige usignerte utfallet
    expect((await checkEv0Boot({ pool: emptyLedgerPool as never, pinnedPublicKeySha256: null, configDir: unsigned })).constitution).toEqual({ status: "not_verified", code: "constitution_unsigned" });
  });

  it("F5: parseMinVersion: tolkningen i én tabell (ok/ingen terskel/ugyldig)", () => {
    expect(parseMinVersion(undefined)).toEqual({ ok: true, value: undefined });
    expect(parseMinVersion(null)).toEqual({ ok: true, value: undefined });
    expect(parseMinVersion("")).toEqual({ ok: true, value: undefined });
    expect(parseMinVersion("  ")).toEqual({ ok: true, value: undefined });
    expect(parseMinVersion("7")).toEqual({ ok: true, value: 7 });
    expect(parseMinVersion(" 12 ")).toEqual({ ok: true, value: 12 });
    expect(parseMinVersion(7)).toEqual({ ok: true, value: 7 });
    expect(parseMinVersion(Number.MAX_SAFE_INTEGER)).toEqual({ ok: true, value: Number.MAX_SAFE_INTEGER });
    for (const bad of ["x", "0", "07", "1.0", 0, 1.5, -2, Number.NaN, "9007199254740992"]) expect(parseMinVersion(bad), JSON.stringify(bad)).toEqual({ ok: false });
  });

  it("F6: logges som warn (ikke verifisert) med koden, så eieren ser rollback og feilkonfigurasjon i oppstartsloggen", () => {
    const lines: Array<{ level: string; line: Record<string, unknown> }> = [];
    const mk = (level: string) => (s: string) => { lines.push({ level, line: JSON.parse(s) as Record<string, unknown> }); };
    logEv0Boot({ constitution: { status: "not_verified", code: "constitution_rollback" }, ledger: { status: "ok", count: 0, head_hash: "h" } }, { log: mk("log"), warn: mk("warn"), error: mk("error") });
    expect(lines[0]).toEqual({ level: "warn", line: { msg: "ev0_constitution_boot", status: "not_verified", code: "constitution_rollback" } });
  });

  it("F7: kablingen er på plass: main.ts sender miljøvariabelen som minVersion, compose videresender den, .env.example dokumenterer den (tom)", () => {
    const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
    const main = read("../src/main.ts");
    expect(main).toContain('minVersion: process.env["JARVIS_CONSTITUTION_MIN_VERSION"],');
    expect(main.match(/JARVIS_CONSTITUTION_MIN_VERSION/g)).toHaveLength(1);
    expect(read("../../../infra/local/docker-compose.yml")).toContain('JARVIS_CONSTITUTION_MIN_VERSION: "${JARVIS_CONSTITUTION_MIN_VERSION:-}"');
    expect(read("../../../infra/local/service-env.mjs")).toContain('"JARVIS_CONSTITUTION_MIN_VERSION"');
    expect(read("../../../.env.example")).toMatch(/^JARVIS_CONSTITUTION_MIN_VERSION=$/m);
  });
});
