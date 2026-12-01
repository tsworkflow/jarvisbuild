import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  HARD_CEILINGS, REQUIRED_E3_ACTIONS, REQUIRED_PROTECTED_DIRECTORY_PROBES, REQUIRED_PROTECTED_PROBES, ZERO_REVIEW_ALLOWLIST, canonicalize, enclosingGitWorktree, fingerprint, isDirectRun,
  isValidIssuedAt, protectionKey, summarize, validateForSigning
} from "../sign-constitution.mjs";
import {
  BUDGET_HARD_CEILINGS, ConstitutionManifestSchema, REQUIRED_E3_ACTIONS as RUNTIME_E3_ACTIONS, REQUIRED_PROTECTED_DIRECTORY_PROBES as RUNTIME_DIR_PROBES, REQUIRED_PROTECTED_PROBES as RUNTIME_PROBES,
  ZERO_REVIEW_ALLOWLIST as RUNTIME_ZERO_REVIEW, buildConstitution, canonicalizeManifest, protectionKey as runtimeProtectionKey
} from "../../../modules/self-modification/src/index.ts";
import { checkedInManifest, draftManifest } from "../../../modules/self-modification/test/ev0-draft-fixture.ts";

/**
 * WP-EV0 (K7): signeringsverktøyet nekter å signere et UTKAST eller et manifest kjøretiden ville avvise (tak/koherens), og kan skrive ut en lesbar oversikt
 * over det eieren signerer. Verktøyet er avhengighetsfritt (kjøres offline); koden speiles derfor, og paritet mot kjøretiden er testet differensielt.
 *
 * WP-EV0 fix2 (B-N1): `repoManifest()` er det INNSJEKKEDE manifestet (utkast før eierens signering, utfylt etterpå) og brukes kun der testen gjelder uansett tilstand. Tester som trenger «et utkast»
 * (`draftManifest()`: det innsjekkede manifestets regler + pinnede utkastverdier) og `ready()` bygger det selv, så eierens signerings-PR (utfylt manifest + `.sig` + `.pub.pem`) gir grønn CI.
 */
const ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const SCRIPT = join(ROOT, "ops/security/sign-constitution.mjs");
const CONFIG = join(ROOT, "config/evolution");
const repoManifest = () => checkedInManifest();
const DRAFT_MARKERS = ["draft_marker_in_issued_by", "draft_marker_in_notes"];
/** Et manifest klart til signering: draft-markørene er fjernet (det eieren selv gjør), bygget fra utkastet (pinnede tall) uavhengig av hva som er innsjekket. */
const ready = (mutate) => {
  const m = draftManifest();
  m.issued_by = "platform-operator";
  delete m.notes;
  if (mutate) mutate(m);
  return m;
};
const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
const tmp = (manifest) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-const-"));
  const path = join(dir, "m.json");
  writeFileSync(path, JSON.stringify(manifest, null, 2));
  return { dir, path, sig: join(dir, "m.sig") };
};

describe("A: paritet mot kjøretiden", () => {
  it("A1: de harde takene i verktøyet er identiske med BUDGET_HARD_CEILINGS i koden (nøkler og verdier)", () => {
    expect(HARD_CEILINGS).toEqual({ ...BUDGET_HARD_CEILINGS });
  });

  it("A2: kanoniseringen er identisk med modulens (det som signeres er det kjøretiden verifiserer)", () => {
    const m = repoManifest();
    expect(canonicalize(m)).toBe(canonicalizeManifest(m));
  });

  it("A3: differensial: for over 400 mutasjoner av tak/versjon/skjemaversjon er «klar til signering» (ingen funn) ekvivalent med at buildConstitution godtar manifestet", () => {
    const keys = Object.keys(repoManifest().budget_caps);
    const values = (key) => [0, 1, Math.max(0, HARD_CEILINGS[key] - 1), HARD_CEILINGS[key], HARD_CEILINGS[key] + 1, -1, 1.5, "7", null];
    let n = 0;
    let agreedOk = 0;
    let agreedBad = 0;
    for (const key of keys) {
      for (const v of values(key)) {
        for (const other of [null, "max_deploys_per_day", "max_evolution_cost_ore_per_month", "owner_time_budget_minutes_per_week"]) {
          const m = ready((x) => { x.budget_caps[key] = v; if (other !== null && other !== key) x.budget_caps[other] = Math.min(HARD_CEILINGS[other], 0); });
          let runtimeOk = true;
          try { buildConstitution(m); } catch { runtimeOk = false; }
          const toolOk = validateForSigning(m).length === 0;
          expect(toolOk, `${key}=${JSON.stringify(v)} other=${other}`).toBe(runtimeOk);
          if (runtimeOk) agreedOk++; else agreedBad++;
          n++;
        }
      }
    }
    for (const patch of [{ version: 0 }, { version: 1.5 }, { version: "2" }, { schema_version: 1 }, { schema_version: 3 }, { issued_by: "" }, { constitution_id: "" }, { extra: 1 }]) {
      const m = { ...ready(), ...patch };
      let runtimeOk = true;
      try { buildConstitution(m); } catch { runtimeOk = false; }
      expect(validateForSigning(m).length === 0, JSON.stringify(patch)).toBe(runtimeOk);
      n++;
    }
    expect(n).toBeGreaterThanOrEqual(150);
    expect(agreedOk).toBeGreaterThan(0);
    expect(agreedBad).toBeGreaterThan(0);
  });
});

describe("B: validateForSigning - funn som hindrer signering", () => {
  it("B1: UTKASTET (bygget i testen) har KUN draft-funnene (issued_by UNSIGNED-DRAFT og UTKAST-merknaden) - ellers er det teknisk klart", () => {
    expect(validateForSigning(draftManifest()).sort()).toEqual(DRAFT_MARKERS);
  });

  it("B1b: det INNSJEKKEDE manifestet er teknisk klart FØR og ETTER signering: før signering høyst draft-markørene, etter signering (`.sig` finnes) ingen funn i det hele tatt", () => {
    const findings = validateForSigning(repoManifest());
    for (const f of findings) expect(DRAFT_MARKERS, `uventet funn i det innsjekkede manifestet: ${f}`).toContain(f);
    if (existsSync(join(CONFIG, "constitution.v1.sig"))) expect(findings).toEqual([]);
  });

  it("B4: finnes en signatur i repoet, verifiserer den mot det innsjekkede manifestet og den innsjekkede nøkkelen (eier-PR-en må ha med det UTFYLTE manifestet, ellers er signaturen ugyldig); signatur og nøkkel følges ad", () => {
    const sig = join(CONFIG, "constitution.v1.sig");
    const pub = join(CONFIG, "constitution.pub.pem");
    expect(existsSync(sig), "constitution.v1.sig og constitution.pub.pem må følges ad (samme eier-PR)").toBe(existsSync(pub));
    if (existsSync(sig)) {
      const r = cli("verify", pub, join(CONFIG, "constitution.v1.json"), sig);
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      expect(r.stdout).toContain("OK: signaturen er gyldig");
    }
  });

  it("B2: fjernes draft-markørene er det ingen funn; en egen merknad uten UTKAST er tillatt", () => {
    expect(validateForSigning(ready())).toEqual([]);
    expect(validateForSigning(ready((m) => { m.notes = "Eierens egne vurderinger."; }))).toEqual([]);
    expect(validateForSigning(ready((m) => { m.notes = "utkast - ikke endelig"; }))).toEqual(["draft_marker_in_notes"]);
    expect(validateForSigning(ready((m) => { m.issued_by = "unsigned-draft-x"; }))).toEqual(["draft_marker_in_issued_by"]);
  });

  it("B3: tak over det harde taket, koherensbrudd og ugyldige verdier gir navngitte funn", () => {
    expect(validateForSigning(ready((m) => { m.budget_caps.max_evolution_cost_ore_per_month = 100_001; }))).toContain("budget_above_ceiling:max_evolution_cost_ore_per_month");
    expect(validateForSigning(ready((m) => { m.budget_caps.max_radar_cost_ore_per_month = 9_000; }))).toContain("budget_categories_exceed_total");
    expect(validateForSigning(ready((m) => { m.budget_caps.max_deploys_per_hour = 4; m.budget_caps.max_deploys_per_day = 3; }))).toContain("deploys_per_hour_above_per_day");
    expect(validateForSigning(ready((m) => { m.budget_caps.max_owner_minutes_per_autonomous_change = 241; }))).toContain("owner_change_minutes_above_weekly_budget");
    expect(validateForSigning(ready((m) => { delete m.budget_caps.max_review_cost_ore_per_month; }))).toContain("budget_cap_invalid:max_review_cost_ore_per_month");
    expect(validateForSigning(ready((m) => { m.budget_caps.max_review_cost_ore_per_month = -1; }))).toContain("budget_cap_invalid:max_review_cost_ore_per_month");
    expect(validateForSigning(ready((m) => { m.budget_caps.ukjent = 1; }))).toContain("budget_cap_unknown:ukjent");
    expect(validateForSigning(ready((m) => { m.schema_version = 1; }))).toContain("schema_version_must_be_2");
    expect(validateForSigning(ready((m) => { m.version = 0; }))).toContain("version_must_be_positive_integer");
    expect(validateForSigning(null)).toEqual(["manifest_not_an_object"]);
    expect(validateForSigning({ ...ready(), budget_caps: null })).toContain("budget_caps_missing");
  });
});

describe("C: kommandoene", () => {
  it("C1: sign nekter et UTKAST (exit 2), skriver ingen signatur og forklarer hva eieren må gjøre", () => {
    const { dir, path, sig } = tmp(draftManifest());
    const key = join(dir, "k.key");
    const pub = join(dir, "k.pub.pem");
    expect(cli("keygen", key, pub).status).toBe(0);
    const r = cli("sign", key, path, sig);
    expect(r.status).toBe(2);
    expect(existsSync(sig)).toBe(false);
    expect(r.stderr).toContain("draft_marker_in_issued_by");
    expect(r.stderr).toContain("draft_marker_in_notes");
  });

  it("C2: sign nekter et manifest over de harde takene (exit 2, ingen signatur)", () => {
    const { dir, path, sig } = tmp(ready((m) => { m.budget_caps.max_deploys_per_day = 11; }));
    const key = join(dir, "k.key");
    cli("keygen", key, join(dir, "k.pub.pem"));
    const r = cli("sign", key, path, sig);
    expect(r.status).toBe(2);
    expect(existsSync(sig)).toBe(false);
    expect(r.stderr).toContain("budget_above_ceiling:max_deploys_per_day");
  });

  it("C3: et klart manifest signeres, og signaturen verifiseres av verktøyets egen verify og av kjøretidens verifyConstitution", async () => {
    const { dir, path, sig } = tmp(ready());
    const key = join(dir, "k.key");
    const pub = join(dir, "k.pub.pem");
    cli("keygen", key, pub);
    expect(cli("sign", key, path, sig).status).toBe(0);
    expect(cli("verify", pub, path, sig).status).toBe(0);
    const { verifyConstitution } = await import("../../../modules/self-modification/src/index.ts");
    const c = verifyConstitution({
      manifestJson: readFileSync(path, "utf8"), signatureB64: readFileSync(sig, "utf8"), publicKeyPem: readFileSync(pub, "utf8"), pinnedPublicKeySha256: fingerprint(readFileSync(pub, "utf8"))
    });
    expect(c.version).toBe(2);
  });

  it("C3b (H30): signaturfilen er en tekstfil: nøyaktig én base64-linje (64 byte Ed25519) avsluttet med ÉN linjeskift-tegn; verify godtar den med og uten avsluttende linjeskift/blanke", () => {
    const { dir, path, sig } = tmp(ready());
    const key = join(dir, "k.key");
    const pub = join(dir, "k.pub.pem");
    expect(cli("keygen", key, pub).status).toBe(0);
    expect(cli("sign", key, path, sig).status).toBe(0);
    const text = readFileSync(sig, "utf8");
    expect(text).toMatch(/^[A-Za-z0-9+/]{86}==\n$/); // 64 byte = 88 tegn base64 (86 + «==»), og kun ett avsluttende linjeskift
    expect(text.endsWith("\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
    expect(Buffer.from(text.trim(), "base64")).toHaveLength(64);
    // kjøretidens verifisering og verktøyets verify tåler både med og uten avsluttende linjeskift (og blanke)
    for (const variant of [text, text.trimEnd(), `${text}\n`, `  ${text.trimEnd()}  \r\n`]) {
      const alt = join(dir, "alt.sig");
      writeFileSync(alt, variant);
      expect(cli("verify", pub, path, alt).status, JSON.stringify(variant.slice(-6))).toBe(0);
    }
  });

  it("C3c (H24): verify gir exit 1 og «FEIL» for en ugyldig signatur (endret manifest, tilfeldig signatur, annen nøkkel, avkortet signatur) og exit 0 «OK» kun for den riktige - aldri exit 0 ved feil", () => {
    const { dir, path, sig } = tmp(ready());
    const key = join(dir, "k.key");
    const pub = join(dir, "k.pub.pem");
    expect(cli("keygen", key, pub).status).toBe(0);
    expect(cli("sign", key, path, sig).status).toBe(0);
    const ok = cli("verify", pub, path, sig);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("OK: signaturen er gyldig");

    const expectInvalid = (r, label) => {
      expect(r.status, `${label}: ${r.stdout}${r.stderr}`).toBe(1);
      expect(r.stdout, label).toContain("FEIL: signaturen er ugyldig");
      expect(r.stdout, label).not.toContain("OK:");
    };
    // 1. manifestet er endret etter signering (ett tak økt med 1)
    const tampered = JSON.parse(readFileSync(path, "utf8"));
    tampered.budget_caps.max_review_cost_ore_per_month += 1;
    const tamperedPath = join(dir, "tampered.json");
    writeFileSync(tamperedPath, JSON.stringify(tampered));
    expectInvalid(cli("verify", pub, tamperedPath, sig), "endret manifest");
    // 2. gyldig base64 av riktig lengde, men ikke en signatur over dette manifestet
    const garbage = join(dir, "garbage.sig");
    writeFileSync(garbage, `${Buffer.alloc(64, 7).toString("base64")}\n`);
    expectInvalid(cli("verify", pub, path, garbage), "søppelsignatur");
    // 3. en gyldig signatur fra en ANNEN nøkkel
    const key2 = join(dir, "k2.key");
    const pub2 = join(dir, "k2.pub.pem");
    expect(cli("keygen", key2, pub2).status).toBe(0);
    expectInvalid(cli("verify", pub2, path, sig), "annen nøkkel");
    // 4. avkortet / tom signatur
    const short = join(dir, "short.sig");
    writeFileSync(short, `${readFileSync(sig, "utf8").slice(0, 40)}\n`);
    expectInvalid(cli("verify", pub, path, short), "avkortet signatur");
    const empty = join(dir, "empty.sig");
    writeFileSync(empty, "");
    expectInvalid(cli("verify", pub, path, empty), "tom signatur");
  });

  it("C4: check gir exit 1 med funn for UTKASTET og exit 0 «klart» for et ferdig manifest", () => {
    const draft = tmp(draftManifest());
    const bad = cli("check", draft.path);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain("draft_marker_in_issued_by");
    const ok = cli("check", tmp(ready()).path);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("klart for signering");
  });

  it("C5: summary skriver en lesbar oversikt i kr/timer med harde tak og SHA-256 av det kanoniske manifestet (utkastet bygget i testen)", () => {
    const draft = tmp(draftManifest());
    const r = cli("summary", draft.path);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("versjon 2");
    expect(r.stdout).toContain("totalt 100,00 kr (hardt tak 1000,00 kr)");
    expect(r.stdout).toContain("radar 20,00 · evaluering 30,00 · red team 15,00 · shadow/canary 15,00 · review 20,00 (sum 100,00)");
    expect(r.stdout).toContain("4,0 t/uke (240 min; hardt tak 600 min)");
    expect(r.stdout).toContain("15 min pr. autonom endring (hardt tak 60)");
    expect(r.stdout).toContain("deploys 3/døgn (tak 10) og 1/time (tak 3)");
    expect(r.stdout).toContain(`SHA-256 av kanonisk manifest: ${summarize(draftManifest()).digest}`);
    expect(r.stdout).toContain("Blokkerende funn før signering");
    expect(r.stdout).toContain("draft_marker_in_issued_by");
  });

  it("C5b: summary av det INNSJEKKEDE manifestet virker og viser dets egen digest, før og etter signering (exit 0)", () => {
    const r = cli("summary", join(CONFIG, "constitution.v1.json"));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`SHA-256 av kanonisk manifest: ${summarize(repoManifest()).digest}`);
    expect(r.stdout).toContain("Blokkerende funn før signering");
  });

  it("C6: summarize gir samme digest som kjøretidens Constitution.digest (det eieren ser er det som havner i endringsregisteret)", () => {
    const m = repoManifest();
    expect(summarize(m).digest).toBe(buildConstitution(m).digest);
  });

  it("C7: ukjent kommando og manglende filer gir exit 2 (aldri 0); keygen nekter fortsatt å overskrive", () => {
    expect(cli("ukjent").status).toBe(2);
    expect(cli("sign").status).toBe(2);
    expect(cli("check", "/finnes/ikke.json").status).toBe(2);
    expect(cli("summary", "/finnes/ikke.json").status).toBe(2);
    const dir = mkdtempSync(join(tmpdir(), "sign-keygen-"));
    const key = join(dir, "k.key");
    const pub = join(dir, "k.pub.pem");
    expect(cli("keygen", key, pub).status).toBe(0);
    expect(cli("keygen", key, pub).status).toBe(2);
  });

  it("C8: verktøyet inneholder ingen personnavn/kontaktinfo (repoet er offentlig) - kun rolle-/rollebetegnelser", () => {
    const src = readFileSync(SCRIPT, "utf8");
    const forbiddenName = String.fromCharCode(84, 111, 98, 105, 97, 115); // bygd ved kjøring: selve testen skal heller ikke bære navnet
    expect(src.toLowerCase()).not.toContain(forbiddenName.toLowerCase());
    expect(src).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  });
});

/* ===================== WP-EV0 fix1 (A-F3, L4, N35, S07, S08, I5) ===================== */
const runtimeOk = (m) => {
  try { buildConstitution(m); return true; } catch { return false; }
};
/** `check` gir ingen funn <=> kjøretiden godtar manifestet (draft-markørene er fjernet i `ready`). */
const parity = (m, label) => expect(validateForSigning(m).length === 0, label).toBe(runtimeOk(m));
const ruleCovers = (r, probe) => {
  const key = protectionKey(probe);
  const v = protectionKey(r.value);
  return r.kind === "prefix" ? key.startsWith(v) || (v.endsWith("/") && key === v.slice(0, -1)) : r.kind === "exact" ? key === v : r.kind === "suffix" ? key.endsWith(v) : key === v || key.endsWith(`/${v}`);
};

describe("A2: speilet i verktøyet er identisk med kjøretiden (lister, stinøkkel, regler)", () => {
  it("A4: sondelistene, E3-handlingene og E1-allowlisten er identiske med kjøretidens (rekkefølge og innhold)", () => {
    expect([...REQUIRED_E3_ACTIONS]).toEqual([...RUNTIME_E3_ACTIONS]);
    expect([...REQUIRED_PROTECTED_PROBES]).toEqual([...RUNTIME_PROBES]);
    expect([...REQUIRED_PROTECTED_DIRECTORY_PROBES]).toEqual([...RUNTIME_DIR_PROBES]);
    expect([...ZERO_REVIEW_ALLOWLIST]).toEqual([...RUNTIME_ZERO_REVIEW]);
    expect(Object.isFrozen(REQUIRED_PROTECTED_PROBES) && Object.isFrozen(REQUIRED_E3_ACTIONS) && Object.isFrozen(REQUIRED_PROTECTED_DIRECTORY_PROBES) && Object.isFrozen(ZERO_REVIEW_ALLOWLIST)).toBe(true);
  });

  it("A5: protectionKey gir samme nøkkel som kjøretidens for hele korpuset (alle sonder i alle skrivemåter, ugyldige stier, Unicode, format-/kontrolltegn, sitat)", () => {
    const cp = (...c) => String.fromCodePoint(...c);
    const corpus = [];
    for (const p of [...RUNTIME_PROBES, ...RUNTIME_DIR_PROBES]) {
      corpus.push(p, p.toUpperCase(), `./${p}`, p.replace(/\//g, "\\"), p.replace(/\//g, "//"), `${p}.`, `${p} `, p.replace("/", "/./"), `${p}/`, `${p}/zz.ts`, p.replace(/\//g, cp(0xff0f)));
    }
    corpus.push("", " ", ".", "./", "//", "../x", "a/../b", "/abs", "~x", "a:b", "C:\\x", "modules/POLIC~1/x", "a\u0000b", "a\tb", "a\nb", "\"q\"", "a\"b", cp(0xff02) + "x",
      `a${cp(0x200b)}b`, `a${cp(0x200c)}b`, `a${cp(0xfeff)}b`, `a${cp(0x202e)}b`, `a${cp(0xad)}b`, `a${cp(0x85)}b`, `a${cp(0x9f)}b`, `a${cp(0x7f)}b`, `a${cp(0x2060)}b`, `a${cp(0x180e)}b`,
      "docs/Notat-ÆØÅ.md", `docs/caf${cp(0xe9)}.md`, `docs/cafe${cp(0x301)}.md`, "docs/漢字.md", `docs/${cp(0x1f600)}.md`, `apps/api/pac${cp(0x212a)}age.json`, `ops/${cp(0x17f)}ecurity/x`,
      `a${cp(0xff0e)}${cp(0xff0e)}/b`, "a/b/..", "a/..b", "a/b...", "a/.../b", "...", "..a",
      // WP-EV0 fix2 (A-N3): `ı` (U+0131) og `İ` (U+0130) foldes til `i` i begge (kjøretid og verktøy), også dekomponert (`I` + U+0307) og i alle sondene
      `.g${cp(0x131)}thub/workflows/ci.yml`, `modules/pol${cp(0x131)}cy/src/x.ts`, `.g${cp(0x130)}thub/x`, `${cp(0x130)}nfra/x`, `I${cp(0x307)}nfra/x`, `docs/${cp(0x131)}stanbul.md`, `i${cp(0x307)}`, `${cp(0x131)}`, `${cp(0x130)}`);
    for (const p of [...RUNTIME_PROBES, ...RUNTIME_DIR_PROBES]) corpus.push(p.replace(/i/g, cp(0x131)), p.replace(/i/g, cp(0x130)));
    expect(corpus.length).toBeGreaterThan(1200);
    for (const p of corpus) expect(protectionKey(p), JSON.stringify(p)).toBe(runtimeProtectionKey(p));
  });

  it("A6: differensial - beskyttede stier: å fjerne/innsnevre regler gir funn NÅR OG BARE NÅR kjøretiden avviser (hver sonde, hver regel, katalogregler uten dekning av katalogen selv)", () => {
    const base = ready();
    let rejected = 0;
    let accepted = 0;
    const check = (m, label) => { parity(m, label); if (runtimeOk(m)) accepted++; else rejected++; };
    check(base, "ingen endring");
    for (const probe of [...RUNTIME_PROBES, ...RUNTIME_DIR_PROBES]) check(ready((m) => { m.protected_paths = m.protected_paths.filter((r) => !ruleCovers(r, probe)); }), `uten regler for ${probe}`);
    base.protected_paths.forEach((rule, i) => {
      check(ready((m) => { m.protected_paths.splice(i, 1); }), `uten regel #${i} ${rule.kind}:${rule.value}`);
      if (rule.kind === "prefix" && rule.value.endsWith("/")) {
        check(ready((m) => { m.protected_paths[i] = { kind: "prefix", value: `${rule.value}under/` }; }), `innsnevret #${i}`);
        check(ready((m) => { m.protected_paths[i] = { kind: "prefix", value: rule.value.slice(0, -1) }; }), `uten skråstrek #${i}`);
        check(ready((m) => { m.protected_paths[i] = { kind: "exact", value: rule.value }; }), `eksakt #${i}`);
      }
      check(ready((m) => { m.protected_paths[i] = { kind: rule.kind, value: rule.value.toUpperCase() }; }), `store bokstaver #${i}`);
      check(ready((m) => { m.protected_paths[i] = { kind: rule.kind, value: `./${rule.value}` }; }), `./ #${i}`);
    });
    expect(rejected).toBeGreaterThan(100);
    expect(accepted).toBeGreaterThan(20);
  });

  it("A7: differensial - regelformer: ugyldig type, ekstra/manglende felt, tom/for lang verdi, 0 og 201 regler, ikke-objekt, ikke-liste", () => {
    const longValue = "x".repeat(201);
    const cases = {
      ugyldig_type: (m) => { m.protected_paths.push({ kind: "regex", value: ".*" }); },
      ekstra_felt: (m) => { m.protected_paths.push({ kind: "exact", value: "a", extra: 1 }); },
      mangler_verdi: (m) => { m.protected_paths.push({ kind: "exact" }); },
      mangler_type: (m) => { m.protected_paths.push({ value: "a" }); },
      tom_verdi: (m) => { m.protected_paths.push({ kind: "exact", value: "" }); },
      for_lang_verdi: (m) => { m.protected_paths.push({ kind: "exact", value: longValue }); },
      verdi_200: (m) => { m.protected_paths.push({ kind: "exact", value: "y".repeat(200) }); },
      ikke_objekt: (m) => { m.protected_paths.push("modules/policy/"); },
      null_regel: (m) => { m.protected_paths.push(null); },
      liste_som_regel: (m) => { m.protected_paths.push(["exact", "a"]); },
      tom_liste: (m) => { m.protected_paths = []; },
      ikke_liste: (m) => { m.protected_paths = { kind: "prefix", value: "x/" }; },
      mangler: (m) => { delete m.protected_paths; },
      ugyldig_regelverdi_ukontrollerbar: (m) => { m.protected_paths.push({ kind: "exact", value: "../x" }); },
      tall_som_verdi: (m) => { m.protected_paths.push({ kind: "exact", value: 5 }); }
    };
    for (const [name, mutate] of Object.entries(cases)) parity(ready(mutate), name);
    parity(ready((m) => { m.protected_paths = Array.from({ length: 200 }, (_, i) => ({ kind: "exact", value: `f${i}` })); }), "200 regler uten dekning");
    parity(ready((m) => { const extra = Array.from({ length: 200 - m.protected_paths.length }, (_, i) => ({ kind: "exact", value: `g${i}` })); m.protected_paths.push(...extra); }), "nøyaktig 200 regler");
    parity(ready((m) => { const extra = Array.from({ length: 201 - m.protected_paths.length }, (_, i) => ({ kind: "exact", value: `g${i}` })); m.protected_paths.push(...extra); }), "201 regler");
    expect(validateForSigning(ready(cases.tom_liste))).toContain("protected_paths_invalid");
    expect(validateForSigning(ready(cases.ugyldig_type))).toContain(`protected_path_rule_invalid:${repoManifest().protected_paths.length}`);
  });

  it("A8: differensial - E3-handlinger: hver påkrevd fjernet, ekstra handling, tom liste, 50/51 handlinger, for lang/ikke-streng handling, ikke-liste", () => {
    for (const action of RUNTIME_E3_ACTIONS) parity(ready((m) => { m.e3_actions = m.e3_actions.filter((a) => a !== action); }), `uten ${action}`);
    parity(ready((m) => { m.e3_actions.push("en_ekstra_handling"); }), "ekstra");
    parity(ready((m) => { m.e3_actions = ["x"]; }), "kun x");
    parity(ready((m) => { m.e3_actions = []; }), "tom");
    parity(ready((m) => { m.e3_actions = [...m.e3_actions, ...Array.from({ length: 50 - m.e3_actions.length }, (_, i) => `a${i}`)]; }), "50 handlinger");
    parity(ready((m) => { m.e3_actions = [...m.e3_actions, ...Array.from({ length: 51 - m.e3_actions.length }, (_, i) => `a${i}`)]; }), "51 handlinger");
    parity(ready((m) => { m.e3_actions.push("x".repeat(80)); }), "80 tegn");
    parity(ready((m) => { m.e3_actions.push("x".repeat(81)); }), "81 tegn");
    parity(ready((m) => { m.e3_actions.push(""); }), "tom streng");
    parity(ready((m) => { m.e3_actions.push(5); }), "tall");
    parity(ready((m) => { m.e3_actions = "modify_kill_switch"; }), "streng");
    parity(ready((m) => { delete m.e3_actions; }), "mangler");
    expect(validateForSigning(ready((m) => { m.e3_actions = m.e3_actions.filter((a) => a !== "self_approve_change"); }))).toEqual(["e3_action_missing:self_approve_change"]);
  });

  it("A9: differensial - E1-allowlisten: tom, den ene tillatte, duplikat, utenfor den hardkodede, beskyttet sti, 20/21 oppføringer, ugyldige oppføringer", () => {
    const personality = "config/charlie-personality.json";
    parity(ready((m) => { m.e1_allowlist = []; }), "tom");
    parity(ready((m) => { m.e1_allowlist = [personality]; }), "tillatt");
    parity(ready((m) => { m.e1_allowlist = [personality, personality]; }), "duplikat");
    parity(ready((m) => { m.e1_allowlist = ["apps/api/src/main.ts"]; }), "utenfor hardkodet");
    parity(ready((m) => { m.e1_allowlist = [personality, "apps/api/src/main.ts"]; }), "blandet");
    parity(ready((m) => { m.e1_allowlist = [personality.toUpperCase()]; }), "store bokstaver");
    parity(ready((m) => { m.e1_allowlist = Array.from({ length: 20 }, () => personality); }), "20 oppføringer");
    parity(ready((m) => { m.e1_allowlist = Array.from({ length: 21 }, () => personality); }), "21 oppføringer");
    parity(ready((m) => { m.e1_allowlist = [""]; }), "tom oppføring");
    parity(ready((m) => { m.e1_allowlist = [5]; }), "tall");
    parity(ready((m) => { m.e1_allowlist = personality; }), "streng");
    parity(ready((m) => { delete m.e1_allowlist; }), "mangler");
    // beskyttet sti: manifestet beskytter selv allowlist-filen -> ugyldig i begge
    parity(ready((m) => { m.e1_allowlist = [personality]; m.protected_paths.push({ kind: "exact", value: personality }); }), "allowlist-filen beskyttet");
    parity(ready((m) => { m.e1_allowlist = [personality]; m.protected_paths.push({ kind: "basename", value: "charlie-personality.json" }); }), "allowlist-filen beskyttet (basename)");
    parity(ready((m) => { m.e1_allowlist = [personality]; m.protected_paths.push({ kind: "prefix", value: "config/" }); }), "allowlist-filen beskyttet (prefiks)");
    expect(validateForSigning(ready((m) => { m.e1_allowlist = ["apps/api/src/main.ts"]; }))).toEqual(["e1_not_in_hardcoded_allowlist:apps/api/src/main.ts"]);
    expect(validateForSigning(ready((m) => { m.protected_paths.push({ kind: "exact", value: "config/charlie-personality.json" }); }))).toEqual(["e1_path_is_protected:config/charlie-personality.json"]);
  });

  it("A10: differensial - issued_at: ekte kalenderdato (skuddår), time 0-23, minutt/sekund 0-59, UTC `Z`; verktøyet er identisk med skjemaets `datetime()` for ALLE år og månedsgrenser", () => {
    const schema = ConstitutionManifestSchema.shape.issued_at;
    const samples = [
      "2026-11-26T00:00:00Z", "2026-11-26T00:00:00.000Z", "2026-11-26T00:00:00.123456789Z", "2026-02-31T00:00:00Z", "2026-02-29T00:00:00Z", "2024-02-29T00:00:00Z", "2026-13-01T00:00:00Z", "2026-00-10T00:00:00Z",
      "2026-11-00T00:00:00Z", "2026-11-26", "2026-11-26T00:00:00+01:00", "2026-11-26T00:00:00", "2026-11-26T24:00:00Z", "2026-11-26T23:60:00Z", "2026-11-26T23:59:60Z", "2026-11-26 00:00:00Z", "2026-11-31T00:00:00Z",
      "2026-04-31T00:00:00Z", "0000-01-01T00:00:00Z", "2026-11-26T00:00:00.Z", "2026-11-26t00:00:00z", "", " 2026-11-26T00:00:00Z", "2026-11-26T00:00:00Z ", "2026-1-26T00:00:00Z", "99999-01-01T00:00:00Z"
    ];
    for (const year of Array.from({ length: 10000 }, (_, y) => y)) samples.push(`${String(year).padStart(4, "0")}-02-29T12:00:00Z`);
    for (const [year, month, last] of [[2023, 1, 31], [2023, 2, 28], [2023, 3, 31], [2023, 4, 30], [2023, 5, 31], [2023, 6, 30], [2023, 7, 31], [2023, 8, 31], [2023, 9, 30], [2023, 10, 31], [2023, 11, 30], [2023, 12, 31],
      [2024, 2, 29], [1900, 2, 28], [2000, 2, 29], [2100, 2, 28]]) {
      const mm = String(month).padStart(2, "0");
      for (const day of [last - 1, last, last + 1, 0, 1]) samples.push(`${year}-${mm}-${String(day).padStart(2, "0")}T00:00:00Z`);
    }
    for (const part of ["00:00:00", "23:59:59", "23:59:60", "24:00:00", "12:60:00", "12:00:61", "-1:00:00", "1:00:00"]) samples.push(`2026-06-15T${part}Z`);
    for (const s of samples) expect(isValidIssuedAt(s), JSON.stringify(s)).toBe(schema.safeParse(s).success);
    for (const nonString of [5, null, undefined, {}, [], true]) {
      expect(isValidIssuedAt(nonString)).toBe(false);
      parity(ready((m) => { m.issued_at = nonString; }), `issued_at ${String(nonString)}`);
    }
    for (const s of ["2026-02-31T00:00:00Z", "2026-11-26T24:00:00Z", "2026-11-26", "nei"]) {
      expect(validateForSigning(ready((m) => { m.issued_at = s; })), s).toContain("issued_at_invalid");
      parity(ready((m) => { m.issued_at = s; }), s);
    }
  });

  it("A11: versjon: trygt heltall 1..2^53-1 (som kjøretiden); 0, negativ, brøk, 2^53 og 1e300 gir funn", () => {
    for (const v of [1, 2, 3, 1000, Number.MAX_SAFE_INTEGER, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, 2 ** 53, 1e300, "2", null]) parity(ready((m) => { m.version = v; }), `version ${String(v)}`);
    expect(validateForSigning(ready((m) => { m.version = 2 ** 53; }))).toEqual(["version_must_be_positive_integer"]);
  });

  it("A12: andre toppnivåfelt: constitution_id/issued_by (0, 1, 80, 81 tegn), notes (1, 2000, 2001 tegn, tom, null), ukjent felt - samme utfall som kjøretiden", () => {
    for (const v of ["", "a", "x".repeat(80), "x".repeat(81), 5, null]) {
      parity(ready((m) => { m.constitution_id = v; }), `constitution_id ${String(v).length}`);
      parity(ready((m) => { m.issued_by = v; }), `issued_by ${String(v).length}`);
    }
    for (const v of ["", "a", "x".repeat(2000), "x".repeat(2001), null, 5]) parity(ready((m) => { m.notes = v; }), `notes ${String(v).length}`);
    parity(ready((m) => { m.extra = 1; }), "ukjent felt");
    parity(ready((m) => { m.schema_version = 1; }), "schema_version 1");
  });
});

describe("C2: A-F3 - verktøyet er ikke lenger en stille no-op (sti med mellomrom, symlink)", () => {
  const spaced = () => {
    const dir = join(mkdtempSync(join(tmpdir(), "sign const ")), "mappe med mellomrom");
    mkdirSync(dir, { recursive: true });
    const script = join(dir, "sign constitution.mjs");
    copyFileSync(SCRIPT, script);
    return { dir, script };
  };
  const run = (script, ...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

  it("C9: kjørt fra en katalog MED MELLOMROM: check på UTKASTET gir exit 1 og funn (tidligere: tom utskrift og exit 0), og et ferdig manifest gir «klart» med exit 0", () => {
    const { script } = spaced();
    const draft = tmp(draftManifest());
    const r = run(script, "check", draft.path);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("IKKE klart for signering");
    expect(r.stdout).toContain("draft_marker_in_issued_by");
    const ok = run(script, "check", tmp(ready()).path);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("klart for signering");
    expect(run(script, "summary", draft.path).stdout).toContain("SHA-256 av kanonisk manifest");
    expect(run(script, "ukjent").status).toBe(2);
  });

  it("C10: kjørt via en SYMLINK (også til en fil i en katalog med mellomrom): check, sign og keygen virker - sign nekter et UTKAST med exit 2 og lager ingen signatur", () => {
    const { dir, script } = spaced();
    const link = join(mkdtempSync(join(tmpdir(), "sign link ")), "sign link.mjs");
    symlinkSync(script, link);
    expect(run(link, "check", tmp(draftManifest()).path).status).toBe(1);
    const work = mkdtempSync(join(tmpdir(), "sign-via-link-"));
    const key = join(work, "k.key");
    const pub = join(work, "k.pub.pem");
    expect(run(link, "keygen", key, pub).status).toBe(0);
    expect(existsSync(key) && existsSync(pub)).toBe(true);
    const draft = tmp(draftManifest());
    const r = run(link, "sign", key, draft.path, draft.sig);
    expect(r.status).toBe(2);
    expect(existsSync(draft.sig)).toBe(false);
    const ready1 = tmp(ready());
    expect(run(link, "sign", key, ready1.path, ready1.sig).status).toBe(0);
    expect(run(link, "verify", pub, ready1.path, ready1.sig).status).toBe(0);
    expect(dir.includes(" ")).toBe(true);
  });

  it("C11: isDirectRun: samme fil (også via symlink og med mellomrom) er sann; en annen fil, ingen sti og en sti som ikke finnes er usann", () => {
    const { script } = spaced();
    const link = join(mkdtempSync(join(tmpdir(), "sign link2 ")), "l.mjs");
    symlinkSync(script, link);
    const url = pathToFileURL(script).href;
    expect(url).toContain("%20"); // import.meta.url er prosent-kodet - en tekstsammenligning med argv[1] kunne aldri stemme
    expect(isDirectRun(script, url)).toBe(true);
    expect(isDirectRun(link, url)).toBe(true);
    expect(isDirectRun(SCRIPT, url)).toBe(false);
    expect(isDirectRun(undefined, url)).toBe(false);
    expect(isDirectRun(join(tmpdir(), "finnes-ikke-sign.mjs"), url)).toBe(false);
    expect(isDirectRun(script, pathToFileURL(join(tmpdir(), "finnes-ikke-sign.mjs")).href)).toBe(false);
  });

  it("C12: modulen kan importeres uten å kjøre noe (ingen utskrift, ingen exit-kode): isDirectRun er usann når filen importeres", () => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import ${JSON.stringify(pathToFileURL(SCRIPT).href)}; console.log("importert uten bivirkning");`], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("importert uten bivirkning");
  });
});

describe("C3: check/sign speiler kjøretiden (L4) - funn for det kjøretiden avviser", () => {
  it("C13: check gir exit 1 med navngitte funn for: manglende pool.ts-regel, manglende E3-handling, E1 utenfor allowlisten, ugyldig regeltype og ugyldig issued_at; sign nekter alle (exit 2, ingen signatur)", () => {
    const cases = [
      [(m) => { m.protected_paths = m.protected_paths.filter((r) => r.value !== "modules/core/src/db/pool.ts"); }, "unprotected:modules/core/src/db/pool.ts"],
      [(m) => { m.e3_actions = m.e3_actions.filter((a) => a !== "self_approve_change"); }, "e3_action_missing:self_approve_change"],
      [(m) => { m.e1_allowlist = ["apps/api/src/main.ts"]; }, "e1_not_in_hardcoded_allowlist:apps/api/src/main.ts"],
      [(m) => { m.protected_paths.push({ kind: "regex", value: ".*" }); }, `protected_path_rule_invalid:${repoManifest().protected_paths.length}`],
      [(m) => { m.issued_at = "2026-02-31T00:00:00Z"; }, "issued_at_invalid"]
    ];
    for (const [mutate, finding] of cases) {
      const { dir, path, sig } = tmp(ready(mutate));
      const r = cli("check", path);
      expect(r.status, finding).toBe(1);
      expect(r.stdout, finding).toContain(finding);
      const key = join(dir, "k.key");
      cli("keygen", key, join(dir, "k.pub.pem"));
      const s = cli("sign", key, path, sig);
      expect(s.status, finding).toBe(2);
      expect(s.stderr, finding).toContain(finding);
      expect(existsSync(sig), finding).toBe(false);
    }
  });

  it("C14: katalogen selv må dekkes: en manifest-regel som kun dekker filer under katalogen gir `unprotected:<katalog>`", () => {
    const m = ready((x) => { x.protected_paths = x.protected_paths.map((r) => (r.kind === "prefix" && r.value === "modules/policy/" ? { kind: "prefix", value: "modules/policy/src/" } : r)); });
    expect(validateForSigning(m)).toContain("unprotected:modules/policy");
    expect(runtimeOk(m)).toBe(false);
  });

  it("C15: summary viser dekningen: alle fil- og katalogsonder dekket (og ett færre når en regel mangler), samt antall E3-handlinger", () => {
    const text = (m) => { const { lines } = summarize(m); return lines.join("\n"); };
    expect(text(repoManifest())).toContain(`sonder dekket: ${RUNTIME_PROBES.length + RUNTIME_DIR_PROBES.length} av ${RUNTIME_PROBES.length + RUNTIME_DIR_PROBES.length} (${RUNTIME_PROBES.length} filer + ${RUNTIME_DIR_PROBES.length} kataloger)`);
    expect(text(ready((m) => { m.protected_paths = m.protected_paths.filter((r) => r.value !== "modules/core/src/db/pool.ts"); }))).toContain(`sonder dekket: ${RUNTIME_PROBES.length + RUNTIME_DIR_PROBES.length - 1} av`);
    expect(text(repoManifest())).toContain("E3-handlinger: 13 (påkrevd 13, mangler 0)");
    expect(text(ready((m) => { m.e3_actions = m.e3_actions.slice(1); }))).toContain("E3-handlinger: 12 (påkrevd 13, mangler 1)");
  });
});

describe("C4: keygen - aldri overskriv, aldri inne i en git-arbeidskopi, privatnøkkel 0600 (S07/S08)", () => {
  const dirOf = () => mkdtempSync(join(tmpdir(), "sign-keygen2-"));
  const posix = process.platform !== "win32";

  it("C16: finnes KUN privatnøkkelen, eller KUN den offentlige, gir keygen exit 2 og lar filen være uendret (S07)", () => {
    for (const which of ["private", "public"]) {
      const dir = dirOf();
      const key = join(dir, "k.key");
      const pub = join(dir, "k.pub.pem");
      writeFileSync(which === "private" ? key : pub, "EKSISTERENDE-INNHOLD");
      const r = cli("keygen", key, pub);
      expect(r.status, which).toBe(2);
      expect(r.stderr, which).toContain("nekter å overskrive");
      expect(readFileSync(which === "private" ? key : pub, "utf8"), which).toBe("EKSISTERENDE-INNHOLD");
      expect(existsSync(which === "private" ? pub : key), `${which}: den andre filen opprettes ikke`).toBe(false);
    }
  });

  it("C17: finnes begge, er begge uendret; et nytt par lages kun når ingen finnes, og privatnøkkelen har modus 0600 uten rettigheter for gruppe/andre (S08)", () => {
    const dir = dirOf();
    const key = join(dir, "k.key");
    const pub = join(dir, "k.pub.pem");
    expect(cli("keygen", key, pub).status).toBe(0);
    if (posix) expect(statSync(key).mode & 0o777).toBe(0o600);
    expect(readFileSync(key, "utf8")).toContain("PRIVATE KEY");
    expect(readFileSync(pub, "utf8")).toContain("PUBLIC KEY");
    const before = [readFileSync(key, "utf8"), readFileSync(pub, "utf8")];
    expect(cli("keygen", key, pub).status).toBe(2);
    expect([readFileSync(key, "utf8"), readFileSync(pub, "utf8")]).toEqual(before);
    // fingeravtrykket som skrives ut er det `fingerprint` gir for den offentlige nøkkelen
    const dir2 = dirOf();
    const out = cli("keygen", join(dir2, "a.key"), join(dir2, "a.pub.pem"));
    expect(out.stdout).toContain(`fingeravtrykk: ${fingerprint(readFileSync(join(dir2, "a.pub.pem"), "utf8"))}`);
    if (posix) expect(statSync(join(dir2, "a.key")).mode & 0o077).toBe(0);
  });

  it("C18: en privatnøkkel inne i en git-arbeidskopi (en katalog med .git, også dypt nede) nektes og ingenting skrives; utenfor repoet går det bra", () => {
    const repo = dirOf();
    mkdirSync(join(repo, ".git"));
    mkdirSync(join(repo, "a/b"), { recursive: true });
    for (const target of [join(repo, "k.key"), join(repo, "a/b/k.key")]) {
      const r = cli("keygen", target, join(dirOf(), "k.pub.pem"));
      expect(r.status, target).toBe(2);
      expect(r.stderr, target).toContain("git-arbeidskopi");
      expect(existsSync(target), target).toBe(false);
    }
    // en `.git`-FIL (git-worktree/submodul) teller også som arbeidskopi
    const worktree = dirOf();
    writeFileSync(join(worktree, ".git"), "gitdir: /et/sted\n");
    expect(cli("keygen", join(worktree, "k.key"), join(dirOf(), "k.pub.pem")).status).toBe(2);
    expect(cli("keygen", join(dirOf(), "k.key"), join(dirOf(), "k.pub.pem")).status).toBe(0);
    // enclosingGitWorktree: nærmeste forfedre-katalog med .git (eller null)
    expect(enclosingGitWorktree(join(repo, "a/b/k.key"))).toBe(repo);
    expect(enclosingGitWorktree(join(dirOf(), "k.key"))).toBeNull();
  });

  it("C18b: en SYMLINK-katalog utenfor repoet som peker inn i en git-arbeidskopi følges til den fysiske plasseringen: privatnøkkelen nektes og ingenting skrives i repoet", () => {
    const repo = dirOf();
    mkdirSync(join(repo, ".git"));
    mkdirSync(join(repo, "inne"), { recursive: true });
    const outside = dirOf();
    const link = join(outside, "lenke");
    symlinkSync(join(repo, "inne"), link);
    const r = cli("keygen", join(link, "k.key"), join(dirOf(), "k.pub.pem"));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("git-arbeidskopi");
    expect(existsSync(join(repo, "inne", "k.key"))).toBe(false);
    expect(enclosingGitWorktree(join(link, "k.key"))).toBe(realpathSync(repo));
  });

  it("C19: en symlink (også en hengende) på nøkkelstien følges aldri: keygen nekter, og målet opprettes ikke", () => {
    const dir = dirOf();
    const target = join(dir, "mål-som-ikke-finnes");
    const key = join(dir, "k.key");
    symlinkSync(target, key);
    const r = cli("keygen", key, join(dir, "k.pub.pem"));
    expect(r.status).toBe(2);
    expect(existsSync(target)).toBe(false);
    expect(existsSync(join(dir, "k.pub.pem"))).toBe(false);
  });
});
