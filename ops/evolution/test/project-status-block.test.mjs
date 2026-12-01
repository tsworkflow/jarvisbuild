import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isDirectRun, parseArgs, runStatusBlock } from "../project-status-block.ts";
import { renderEvolutionStatusBlock, STATUS_BLOCK_BEGIN, STATUS_BLOCK_END } from "../../../modules/self-modification/src/evolution/status-block.ts";
import { canonicalize, fingerprint } from "../../security/sign-constitution.mjs";
import { draftManifest } from "../../../modules/self-modification/test/ev0-draft-fixture.ts";

/**
 * WP-EV0 (K6): PROJECT_STATUS-generatoren som skript. Eksempelutskriften er en golden-fil (oppdateres med JARVIS_UPDATE_GOLDEN=1).
 * WP-EV0 fix2 (B-N1): `workdir()` bygger manifestet fra UTKASTET i testen (`draftManifest()`: det innsjekkede manifestets regler + pinnede utkastverdier), ikke fra tallene i `config/evolution/`,
 * så testene er grønne også når eieren har fylt ut/signert/endret det innsjekkede manifestet.
 */
const ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const SCRIPT = join(ROOT, "ops/evolution/project-status-block.ts");
const FIXTURES = join(ROOT, "ops/evolution/fixtures");

const USAGE = {
  month: "2026-12", days_elapsed: 10, days_in_month: 31, spend_ore: { radar: 450, eval: 1000, redteam: 0, shadow: 1500, review: 300 },
  week_start: "2026-12-07", owner_minutes_week: 90, autonomous_changes_week: 6
};
const NOW = "2026-12-10T12:00:00.000Z";

/** Et midlertidig «repo» med manifestet (utkastet bygget i testen) og eventuelt signatur + offentlig nøkkel fra et NYTT kastbart nøkkelpar. */
function workdir({ signed = false, mutate } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "status-block-"));
  const cfg = join(dir, "config/evolution");
  mkdirSync(cfg, { recursive: true });
  const manifest = draftManifest();
  if (mutate) mutate(manifest);
  writeFileSync(join(cfg, "constitution.v1.json"), JSON.stringify(manifest, null, 2));
  let fp = null;
  if (signed) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    writeFileSync(join(cfg, "constitution.pub.pem"), pem);
    writeFileSync(join(cfg, "constitution.v1.sig"), cryptoSign(null, Buffer.from(canonicalize(manifest), "utf8"), privateKey).toString("base64"));
    fp = fingerprint(pem);
  }
  return { dir, fp, manifest };
}
const run = (dir, args = {}, env = {}) => runStatusBlock({ cwd: dir, now: NOW, ...args }, env);

/** Golden-filen er MERKET som eksempel (fiktive tall må ikke forveksles med faktisk forbruk): advarselen står FORAN blokken, utenfor markørene. */
const EXAMPLE_BANNER = "<!-- EKSEMPEL: fiktive tall som viser formatet - IKKE faktisk forbruk. Ikke lim denne filen inn i PROJECT_STATUS (bruk generatoren). -->\n";

describe("A: eksempelutskriften (golden) og skjemaet", () => {
  it("A1: eksempel-input gir nøyaktig golden-filen (oppdater med JARVIS_UPDATE_GOLDEN=1), og begge fixturene er merket EKSEMPEL", () => {
    const input = JSON.parse(readFileSync(join(FIXTURES, "status-block.example.input.json"), "utf8"));
    expect(input._merknad).toContain("EKSEMPEL");
    const out = renderEvolutionStatusBlock(input);
    const golden = join(FIXTURES, "status-block.example.md");
    if (process.env.JARVIS_UPDATE_GOLDEN === "1") writeFileSync(golden, EXAMPLE_BANNER + out);
    const text = readFileSync(golden, "utf8");
    expect(text).toBe(EXAMPLE_BANNER + out);
    expect(text.startsWith("<!-- EKSEMPEL")).toBe(true);
    expect(out).toContain("| Uavhengig review | 20,00 | ikke målt |"); // en ikke-målt kategori vises ærlig i eksempelet
  });
});

describe("B: manifest og signatur", () => {
  it("B1: usignert manifest vises som UTKAST med feilkode (exit 0, takene er ikke autoritative)", async () => {
    const { dir } = workdir();
    const r = await run(dir);
    expect(r.exit).toBe(0);
    expect(r.stdout).toContain("UTKAST - IKKE signert/verifisert (constitution_unsigned)");
    expect(r.stdout).toContain("| Totalt Evolution | 100,00 | ikke målt |");
    expect(r.stdout.startsWith(STATUS_BLOCK_BEGIN)).toBe(true);
  });

  it("B2: signert manifest + festet nøkkel (flagg eller miljøvariabel) gir «SIGNERT og verifisert»", async () => {
    const { dir, fp } = workdir({ signed: true });
    expect((await run(dir, { pinned: fp })).stdout).toContain("SIGNERT og verifisert");
    expect((await run(dir, {}, { JARVIS_CONSTITUTION_PUBKEY_SHA256: fp })).stdout).toContain("SIGNERT og verifisert");
  });

  it("B3: signert, men uten festet nøkkel eller med feil nøkkel => UTKAST med riktig kode (en nøkkel i repoet er ikke nok)", async () => {
    const { dir, fp } = workdir({ signed: true });
    expect((await run(dir)).stdout).toContain("(constitution_key_not_pinned)");
    expect((await run(dir, { pinned: fp.replace(/^./, fp[0] === "a" ? "b" : "a") })).stdout).toContain("(constitution_key_mismatch)");
  });

  it("B4: manifest endret etter signering => UTKAST (constitution_signature_invalid)", async () => {
    const { dir, fp } = workdir({ signed: true });
    const p = join(dir, "config/evolution/constitution.v1.json");
    const m = JSON.parse(readFileSync(p, "utf8"));
    m.budget_caps.max_radar_cost_ore_per_month += 1;
    m.budget_caps.max_evolution_cost_ore_per_month += 1;
    writeFileSync(p, JSON.stringify(m));
    expect((await run(dir, { pinned: fp })).stdout).toContain("(constitution_signature_invalid)");
  });

  it("B5: et SVEKKET manifest (signert eller ei) gir aldri tak: exit 2, tom stdout, årsak i stderr", async () => {
    const weaken = (m) => { m.budget_caps.max_evolution_cost_ore_per_month = 100_001; };
    const unsigned = workdir({ mutate: weaken });
    const a = await run(unsigned.dir);
    expect(a).toMatchObject({ exit: 2, stdout: "" });
    expect(a.stderr).toContain("constitution_weakened");
    const signed = workdir({ signed: true, mutate: weaken });
    const b = await run(signed.dir, { pinned: signed.fp });
    expect(b).toMatchObject({ exit: 2, stdout: "" });
    expect(b.stderr).toContain("avvist");
    expect(b.stderr).toContain("constitution_weakened");
  });

  it("B6: ugyldig JSON, manglende manifest og ugyldig --now gir exit 2 (aldri 0)", async () => {
    const { dir } = workdir();
    writeFileSync(join(dir, "config/evolution/constitution.v1.json"), "{ikke json");
    expect((await run(dir)).exit).toBe(2);
    expect((await run(join(dir, "finnes-ikke"))).exit).toBe(2);
    const ok = workdir();
    for (const now of ["i går", "2026-12-10", "2026-13-10T12:00:00Z", ""]) expect((await run(ok.dir, { now })).exit, now).toBe(2);
  });

  it("B7: issued_by (kan være et navn) skrives aldri til utdataene", async () => {
    const { dir } = workdir({ mutate: (m) => { m.issued_by = "Et Personnavn"; } });
    const r = await run(dir);
    expect(r.exit).toBe(0);
    expect(r.stdout + r.stderr).not.toContain("Personnavn");
  });
});

describe("C: forbruksbilde", () => {
  it("C1: --usage gir faktiske tall og run-rate; uten det står alt som «ikke målt»", async () => {
    const { dir } = workdir();
    writeFileSync(join(dir, "usage.json"), JSON.stringify(USAGE));
    const r = await run(dir, { usage: "usage.json" });
    expect(r.exit).toBe(0);
    expect(r.stdout).toContain("| Radar | 20,00 | 4,50 | 22,5 % | 13,95 | innenfor |");
    expect(r.stdout).toContain("| Totalt Evolution | 100,00 | 32,50 |");
    expect((await run(dir)).stdout).toContain("Faktisk forbruk er IKKE målt");
  });

  it("C2: ugyldig eller uleselig forbruksbilde gir exit 2 med årsak (aldri en stille «ikke målt»)", async () => {
    const { dir } = workdir();
    writeFileSync(join(dir, "bad.json"), JSON.stringify({ ...USAGE, spend_ore: { ...USAGE.spend_ore, radar: -1 } }));
    writeFileSync(join(dir, "junk.json"), "{nei");
    const bad = await run(dir, { usage: "bad.json" });
    expect(bad.exit).toBe(2);
    expect(bad.stderr).toContain("ugyldig forbruksbilde");
    expect((await run(dir, { usage: "junk.json" })).exit).toBe(2);
    expect((await run(dir, { usage: "finnes-ikke.json" })).exit).toBe(2);
  });

  it("C3: (B-N2) eksempelfilen er HELE render-inputen og kan ikke gis til --usage (exit 2, `ugyldig forbruksbilde`) - kun dens `usage`-objekt er et forbruksbilde, og det gir exit 0 med fiktive tall (EKSEMPEL)", async () => {
    const { dir } = workdir();
    const example = JSON.parse(readFileSync(join(FIXTURES, "status-block.example.input.json"), "utf8"));
    expect(example._merknad).toContain("EKSEMPEL");
    writeFileSync(join(dir, "whole-input.json"), JSON.stringify(example));
    const whole = await run(dir, { usage: "whole-input.json" });
    expect(whole.exit).toBe(2);
    expect(whole.stderr).toContain("ugyldig forbruksbilde");
    writeFileSync(join(dir, "only-usage.json"), JSON.stringify(example.usage));
    const only = await run(dir, { usage: "only-usage.json" });
    expect(only.exit).toBe(0);
    expect(only.stdout).toContain("| Totalt Evolution | 100,00 |");
    // og runbooken sier nøyaktig dette (så dokumentet ikke igjen peker på feil fil)
    const runbook = readFileSync(join(ROOT, "docs/runbooks/WPEV0_AUTHORITY_HARDENING.md"), "utf8");
    expect(runbook).toContain("kan IKKE gis til `--usage`");
  });
});

describe("D: --write og --check mot et dokument med markørblokk", () => {
  const doc = (inner = "gammelt innhold") => `# STATUS\n\nfør\n\n${STATUS_BLOCK_BEGIN}\n${inner}\n${STATUS_BLOCK_END}\n\netter\n`;

  it("D1: --write erstatter KUN blokken, og --check er deretter grønn; endres taket i manifestet er --check rød (exit 1)", async () => {
    const { dir } = workdir();
    writeFileSync(join(dir, "STATUS.md"), doc());
    const w = await run(dir, { write: "STATUS.md" });
    expect(w.exit).toBe(0);
    const after = readFileSync(join(dir, "STATUS.md"), "utf8");
    expect(after.startsWith("# STATUS\n\nfør\n\n")).toBe(true);
    expect(after.endsWith("\n\netter\n")).toBe(true);
    expect(after).not.toContain("gammelt innhold");
    expect(after).toContain("| Totalt Evolution |");
    expect((await run(dir, { check: "STATUS.md" })).exit).toBe(0);
    const p = join(dir, "config/evolution/constitution.v1.json");
    const m = JSON.parse(readFileSync(p, "utf8"));
    m.budget_caps.max_review_cost_ore_per_month -= 1;
    writeFileSync(p, JSON.stringify(m));
    const stale = await run(dir, { check: "STATUS.md" });
    expect(stale.exit).toBe(1);
    expect(stale.stdout).toContain("status_block_caps_stale");
  });

  it("D2: --write uten markører endrer ingenting og gir exit 2; --check uten blokk gir exit 1 (status_block_missing)", async () => {
    const { dir } = workdir();
    const plain = "# STATUS\n\ningen markører\n";
    writeFileSync(join(dir, "PLAIN.md"), plain);
    const w = await run(dir, { write: "PLAIN.md" });
    expect(w.exit).toBe(2);
    expect(readFileSync(join(dir, "PLAIN.md"), "utf8")).toBe(plain);
    const c = await run(dir, { check: "PLAIN.md" });
    expect(c.exit).toBe(1);
    expect(c.stdout).toContain("status_block_missing");
    expect((await run(dir, { check: "finnes-ikke.md" })).exit).toBe(2);
    expect((await run(dir, { write: "finnes-ikke.md" })).exit).toBe(2);
  });

  it("D3: --check og --write samtidig er en bruksfeil (exit 2)", async () => {
    const { dir } = workdir();
    writeFileSync(join(dir, "S.md"), doc());
    expect((await run(dir, { check: "S.md", write: "S.md" })).exit).toBe(2);
  });

  it("D4: repoets egen docs/PROJECT_STATUS.md: har den en markørblokk, MÅ den stemme med manifestet (ellers er visningen foreldet)", async () => {
    const md = readFileSync(join(ROOT, "docs/PROJECT_STATUS.md"), "utf8");
    if (!md.includes(STATUS_BLOCK_BEGIN)) return; // blokken settes inn av docs-agenten; vakten blir levende når den finnes
    const r = await runStatusBlock({ check: "docs/PROJECT_STATUS.md", now: NOW }, {});
    expect(r.stdout, r.stdout).toContain("stemmer med manifestet");
    expect(r.exit).toBe(0);
  });
});

describe("E: argumenter og prosess", () => {
  it("E1: parseArgs avviser ukjente flagg og flagg uten verdi", () => {
    expect(parseArgs(["--ukjent", "x"])).toContain("ukjent flagg");
    expect(parseArgs(["--now"])).toContain("mangler verdi");
    expect(parseArgs(["--now", "--check", "x"])).toContain("mangler verdi");
    expect(parseArgs(["--now", NOW, "--check", "a.md"])).toEqual({ now: NOW, check: "a.md" });
    expect(parseArgs([])).toEqual({});
  });

  const node = (...args) => spawnSync(process.execPath, ["--experimental-transform-types", "--no-warnings", SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, JARVIS_CONSTITUTION_PUBKEY_SHA256: "" } });

  it("E2: som prosess mot repoets manifest: exit 0 og blokken på stdout (UTKAST: manifestet er usignert, eller signert uten festet nøkkel - begge tilstander før/etter eierens signering)", () => {
    const r = node("--now", NOW);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("### Evolution: planlagt forbruk");
    expect(r.stdout).toContain("UTKAST");
    expect(r.stderr).toBe("");
  });

  it("E3: som prosess: ukjent flagg og ugyldig manifest gir exit 2 og ingenting på stdout", () => {
    const bad = node("--ukjent", "x");
    expect(bad.status).toBe(2);
    expect(bad.stdout).toBe("");
    const { dir } = workdir({ mutate: (m) => { m.budget_caps.max_evolution_cost_ore_per_month = 999_999; } });
    const weak = node("--cwd", dir, "--now", NOW);
    expect(weak.status).toBe(2);
    expect(weak.stdout).toBe("");
  });

  it("E4: kjøring via symlink gjør fortsatt jobben (isDirectRun følger symlinker)", () => {
    const dir = mkdtempSync(join(tmpdir(), "status-link-"));
    const link = join(dir, "psb.ts");
    symlinkSync(SCRIPT, link);
    const r = spawnSync(process.execPath, ["--experimental-transform-types", "--no-warnings", link, "--now", NOW], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("### Evolution");
    expect(isDirectRun(undefined, import.meta.url)).toBe(false);
    expect(isDirectRun(join(dir, "finnes-ikke"), import.meta.url)).toBe(false);
  });

  it("E5: skriptet kan bare VERIFISERE: ingen nøkkelgenerering, signering, privatnøkkel-import eller nøkkelfiler (.key)", () => {
    const src = readFileSync(SCRIPT, "utf8");
    expect(src).not.toMatch(/createPrivateKey|generateKeyPair|createSign\b|PRIVATE KEY|\.key["'`]/);
    expect(src).not.toMatch(/import\s*\{[^}]*\bsign\b[^}]*\}\s*from\s*"node:crypto"/);
  });
});

/* ===================== WP-EV0 fix1 (B-M5 + B-LOW): --check re-renderer, --write er atomisk og bevarer EOL/rettigheter, ekte kalender ===================== */
const docWith = (inner = "gammelt innhold", eol = "\n") => ["# STATUS", "", "før", "", STATUS_BLOCK_BEGIN, inner, STATUS_BLOCK_END, "", "etter", ""].join(eol);
const written = async (dir, name = "STATUS.md", args = {}) => {
  writeFileSync(join(dir, name), docWith());
  const w = await run(dir, { write: name, ...args });
  expect(w.exit, w.stderr).toBe(0);
  return readFileSync(join(dir, name), "utf8");
};

describe("F: --write er atomisk, bevarer rettigheter og linjeskift, følger en symlink og er idempotent", () => {
  it("F1: skriving via midlertidig fil + rename (ny inode), ingen rester i katalogen, og filrettighetene beholdes (også biter umask ville fjernet: 0664 og 0600)", async () => {
    for (const mode of [0o664, 0o640, 0o600]) {
      const { dir } = workdir();
      const file = join(dir, "STATUS.md");
      writeFileSync(file, docWith());
      chmodSync(file, mode);
      const inodeBefore = statSync(file).ino;
      const w = await run(dir, { write: "STATUS.md" });
      expect(w.exit).toBe(0);
      expect(statSync(file).ino).not.toBe(inodeBefore);
      expect(statSync(file).mode & 0o777, mode.toString(8)).toBe(mode);
      expect(readdirSync(dir).filter((n) => n.includes(".tmp"))).toEqual([]);
      expect(readFileSync(file, "utf8")).toContain("| Totalt Evolution |");
    }
  });

  it("F2: et CRLF-dokument får en CRLF-blokk (ingen blandede linjeskift), og --check godtar resultatet (probe P4)", async () => {
    const { dir } = workdir();
    writeFileSync(join(dir, "WIN.md"), docWith("gammelt innhold", "\r\n"));
    const w = await run(dir, { write: "WIN.md" });
    expect(w.exit).toBe(0);
    const after = readFileSync(join(dir, "WIN.md"), "utf8");
    expect(after.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(after.startsWith("# STATUS\r\n\r\nfør\r\n\r\n")).toBe(true);
    expect(after.endsWith("\r\n\r\netter\r\n")).toBe(true);
    expect((await run(dir, { check: "WIN.md" })).exit).toBe(0);
    // og et LF-dokument forblir LF
    const lf = await written(dir, "UNIX.md");
    expect(lf).not.toContain("\r");
  });

  it("F3: en symlink følges: den ekte filen oppdateres og lenken forblir en lenke", async () => {
    const { dir } = workdir();
    mkdirSync(join(dir, "ekte"));
    const real = join(dir, "ekte", "REAL.md");
    writeFileSync(real, docWith());
    symlinkSync(real, join(dir, "LINK.md"));
    const w = await run(dir, { write: "LINK.md" });
    expect(w.exit).toBe(0);
    expect(lstatSync(join(dir, "LINK.md")).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, "utf8")).toContain("| Totalt Evolution |");
    expect(readdirSync(join(dir, "ekte")).filter((n) => n.includes(".tmp"))).toEqual([]);
    expect((await run(dir, { check: "LINK.md" })).exit).toBe(0);
  });

  it("F4: idempotent: to skrivinger med samme manifest og tidspunkt gir nøyaktig samme bytes (ingen blanke linjer samler seg opp)", async () => {
    const { dir } = workdir();
    const first = await written(dir);
    expect((await run(dir, { write: "STATUS.md" })).exit).toBe(0);
    const second = readFileSync(join(dir, "STATUS.md"), "utf8");
    expect(second).toBe(first);
    expect((await run(dir, { write: "STATUS.md" })).exit).toBe(0);
    expect(readFileSync(join(dir, "STATUS.md"), "utf8")).toBe(first);
  });

  it("F5: en feil skriver ingenting: manglende markører og ugyldig manifest lar dokumentet stå urørt og gir ingen midlertidige filer", async () => {
    const { dir } = workdir();
    writeFileSync(join(dir, "PLAIN.md"), "# ingen markører\n");
    expect((await run(dir, { write: "PLAIN.md" })).exit).toBe(2);
    expect(readFileSync(join(dir, "PLAIN.md"), "utf8")).toBe("# ingen markører\n");
    const bad = workdir({ mutate: (m) => { m.budget_caps.max_evolution_cost_ore_per_month = 999_999; } });
    writeFileSync(join(bad.dir, "S.md"), docWith());
    expect((await run(bad.dir, { write: "S.md" })).exit).toBe(2);
    expect(readFileSync(join(bad.dir, "S.md"), "utf8")).toBe(docWith());
    expect(readdirSync(bad.dir).filter((n) => n.includes(".tmp"))).toEqual([]);
  });
});

describe("G: --check re-renderer de manifestavledede linjene og sjekker resten av blokken (probe P1)", () => {
  const replaceOnce = (text, find, replacement) => {
    const next = text.replace(find, replacement);
    expect(next, String(find)).not.toBe(text);
    return next;
  };

  it("G1: et redigert tak i tabellen gir exit 1 med body_modified OG det avledede taket - kontrollinjen er urørt", async () => {
    const { dir } = workdir();
    const md = await written(dir);
    writeFileSync(join(dir, "STATUS.md"), replaceOnce(md, /\| Radar \| [0-9,]+ \|/, "| Radar | 999,00 |"));
    const r = await run(dir, { check: "STATUS.md" });
    expect(r.exit).toBe(1);
    expect(r.stdout).toContain("status_block_body_modified");
    expect(r.stdout).toContain("status_block_derived_line_stale:cap:radar");
  });

  it("G2: fjernet tabell, feil digest og UTKAST byttet til SIGNERT gir hver exit 1 (CLI-en kjenner konstitusjonens faktiske status)", async () => {
    const { dir } = workdir();
    const md = await written(dir);
    const lines = md.split("\n");
    const first = lines.findIndex((l) => l.startsWith("| Kategori |"));
    const last = lines.findIndex((l) => l.startsWith("| Totalt Evolution |"));
    writeFileSync(join(dir, "NOTABLE.md"), [...lines.slice(0, first), "(tabell fjernet)", ...lines.slice(last + 1)].join("\n"));
    const a = await run(dir, { check: "NOTABLE.md" });
    expect(a.exit).toBe(1);
    expect(a.stdout).toContain("status_block_derived_line_stale:cap:total");
    writeFileSync(join(dir, "DIGEST.md"), replaceOnce(md, /`[0-9a-f]{12}`/, "`ffffffffffff`"));
    const b = await run(dir, { check: "DIGEST.md" });
    expect(b.exit).toBe(1);
    expect(b.stdout).toContain("status_block_derived_line_stale:digest");
    writeFileSync(join(dir, "FLIP.md"), replaceOnce(md, /UTKAST - IKKE signert\/verifisert \(constitution_unsigned\): takene er IKKE autoritative ennå/, "SIGNERT og verifisert (festet nøkkel)"));
    const c = await run(dir, { check: "FLIP.md" });
    expect(c.exit).toBe(1);
    expect(c.stdout).toContain("status_block_derived_line_stale:constitution");
    expect(c.stdout).toContain("status_block_body_modified");
  });

  it("G3: en blokk skrevet mens manifestet var USIGNERT er foreldet etter signering: --check mot det nå verifiserte manifestet gir constitution-funn (generer på nytt)", async () => {
    const unsigned = workdir();
    const md = await written(unsigned.dir);
    const signed = workdir({ signed: true });
    writeFileSync(join(signed.dir, "STATUS.md"), md);
    const r = await run(signed.dir, { check: "STATUS.md", pinned: signed.fp });
    expect(r.exit).toBe(1);
    expect(r.stdout).toContain("status_block_derived_line_stale:constitution");
    expect(r.stdout).not.toContain("status_block_body_modified");
    // regenerert mot det signerte manifestet er den i orden igjen
    expect((await run(signed.dir, { write: "STATUS.md", pinned: signed.fp })).exit).toBe(0);
    expect((await run(signed.dir, { check: "STATUS.md", pinned: signed.fp })).exit).toBe(0);
    expect(readFileSync(join(signed.dir, "STATUS.md"), "utf8")).toContain("SIGNERT og verifisert");
  });

  it("G4: en hånd-redigert forbruksrad gir exit 1 (body_modified alene); uendret blokk gir exit 0; CRLF-kopi av en frisk blokk gir exit 0", async () => {
    const { dir } = workdir();
    writeFileSync(join(dir, "usage.json"), JSON.stringify(USAGE));
    const md = await written(dir, "STATUS.md", { usage: "usage.json" });
    expect((await run(dir, { check: "STATUS.md" })).exit).toBe(0);
    writeFileSync(join(dir, "EDIT.md"), replaceOnce(md, /\| Radar \| 20,00 \| 4,50 \|/, "| Radar | 20,00 | 0,00 |"));
    const r = await run(dir, { check: "EDIT.md" });
    expect(r.exit).toBe(1);
    expect(r.stdout).toContain("status_block_body_modified");
    expect(r.stdout).not.toContain("derived_line_stale");
    writeFileSync(join(dir, "CRLF.md"), md.replace(/\n/g, "\r\n"));
    expect((await run(dir, { check: "CRLF.md" })).exit).toBe(0);
  });
});

describe("H: ekte kalender i --now og forbruksbildet", () => {
  it("H1: --now med umulig dato/klokkeslett (31. februar, 24:00, 60 sekunder) gir exit 2 (V8 godtar dem i Date.parse)", async () => {
    const { dir } = workdir();
    for (const now of ["2026-02-31T00:00:00Z", "2026-12-10T24:00:00Z", "2026-12-10T12:00:60Z", "2026-04-31T00:00:00Z", "2026-12-10T12:60:00Z"]) {
      const r = await run(dir, { now });
      expect(r.exit, now).toBe(2);
      expect(r.stdout, now).toBe("");
    }
    expect((await run(dir, { now: "2024-02-29T12:00:00Z" })).exit).toBe(0);
  });

  it("H1b: en ugyldig --now er en bruksfeil (exit 2) også sammen med --check og --write, der tidspunktet ikke brukes: vakten ligger i CLI-en, ikke bare i renderingen", async () => {
    const { dir } = workdir();
    writeFileSync(join(dir, "STATUS.md"), docWith());
    expect((await run(dir, { write: "STATUS.md", now: "2026-12-10T12:00:00Z" })).exit).toBe(0);
    for (const now of ["i går", "2026-02-31T00:00:00Z", "2026-12-10T12:00:00+01:00"]) {
      const check = await run(dir, { check: "STATUS.md", now });
      expect(check.exit, `--check ${now}`).toBe(2);
      expect(check.stderr, now).toContain("--now");
      const before = readFileSync(join(dir, "STATUS.md"), "utf8");
      expect((await run(dir, { write: "STATUS.md", now })).exit, `--write ${now}`).toBe(2);
      expect(readFileSync(join(dir, "STATUS.md"), "utf8")).toBe(before);
    }
  });

  it("H2: forbruksbilde med 31. februar, 1e300, en ikke-mandag som ukestart eller en umulig dato gir exit 2 med ugyldig forbruksbilde", async () => {
    const { dir } = workdir();
    const bad = {
      feb31: { ...USAGE, month: "2026-02" }, huge: { ...USAGE, spend_ore: { ...USAGE.spend_ore, radar: 1e300 } }, tuesday: { ...USAGE, week_start: "2026-12-08" },
      impossible: { ...USAGE, week_start: "2026-13-45" }, minutes: { ...USAGE, owner_minutes_week: 20_000 }
    };
    for (const [name, usage] of Object.entries(bad)) {
      writeFileSync(join(dir, `${name}.json`), JSON.stringify(usage));
      const r = await run(dir, { usage: `${name}.json` });
      expect(r.exit, name).toBe(2);
      expect(r.stderr, name).toContain("ugyldig forbruksbilde");
    }
    writeFileSync(join(dir, "ok.json"), JSON.stringify(USAGE));
    expect((await run(dir, { usage: "ok.json" })).exit).toBe(0);
  });
});

describe("I: WP-EV0 fix2 (B-N11: CL16, CL17) - standard-tidspunktet er NÅ, og --write sier ærlig UTKAST eller signert", () => {
  it("I1 (CL16): uten --now er tidspunktet i blokken klokken NÅ (ikke en fast dato): mellom to avlesninger av klokken, og et ekte ISO-UTC-tidspunkt", async () => {
    const { dir } = workdir();
    const before = Date.now();
    const r = await runStatusBlock({ cwd: dir }, {});
    const after = Date.now();
    expect(r.exit).toBe(0);
    const stamp = /> Generert (\S+)\.\n/.exec(r.stdout)?.[1];
    expect(stamp, r.stdout.slice(0, 400)).toBeDefined();
    expect(stamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const ms = Date.parse(stamp);
    expect(ms).toBeGreaterThanOrEqual(before);
    expect(ms).toBeLessThanOrEqual(after);
    // og et gitt --now vinner over klokken
    expect((await run(dir)).stdout).toContain(`> Generert ${NOW}.`);
    // samme for --write: tidspunktet i den skrevne blokken er nå (ikke en fast dato)
    writeFileSync(join(dir, "STATUS.md"), docWith());
    const b2 = Date.now();
    expect((await runStatusBlock({ cwd: dir, write: "STATUS.md" }, {})).exit).toBe(0);
    const a2 = Date.now();
    const written = /> Generert (\S+)\.\n/.exec(readFileSync(join(dir, "STATUS.md"), "utf8"))?.[1];
    expect(Date.parse(written)).toBeGreaterThanOrEqual(b2);
    expect(Date.parse(written)).toBeLessThanOrEqual(a2);
  });

  it("I2 (CL17): --write sier «UTKAST» for et usignert/ikke-verifisert manifest og «signert» kun for et verifisert (festet nøkkel) - meldingen kan ikke love mer enn blokken viser", async () => {
    const draft = workdir();
    writeFileSync(join(draft.dir, "STATUS.md"), docWith());
    const d = await run(draft.dir, { write: "STATUS.md" });
    expect(d.exit).toBe(0);
    expect(d.stdout).toContain("(manifestversjon 2, UTKAST)");
    expect(d.stdout).not.toContain("signert");
    expect(readFileSync(join(draft.dir, "STATUS.md"), "utf8")).toContain("UTKAST - IKKE signert/verifisert (constitution_unsigned)");

    const signed = workdir({ signed: true });
    writeFileSync(join(signed.dir, "STATUS.md"), docWith());
    // signert men uten festet nøkkel: fortsatt UTKAST (en nøkkel i repoet er ikke nok)
    const unpinned = await run(signed.dir, { write: "STATUS.md" });
    expect(unpinned.exit).toBe(0);
    expect(unpinned.stdout).toContain("(manifestversjon 2, UTKAST)");
    expect(readFileSync(join(signed.dir, "STATUS.md"), "utf8")).toContain("(constitution_key_not_pinned)");
    // signert og festet: signert
    const pinned = await run(signed.dir, { write: "STATUS.md", pinned: signed.fp });
    expect(pinned.exit).toBe(0);
    expect(pinned.stdout).toContain("(manifestversjon 2, signert)");
    expect(pinned.stdout).not.toContain("UTKAST");
    expect(readFileSync(join(signed.dir, "STATUS.md"), "utf8")).toContain("SIGNERT og verifisert");
  });
});
