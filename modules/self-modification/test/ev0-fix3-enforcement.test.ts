import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FORBIDDEN_PATH_PATTERNS, REQUIRED_PROTECTED_DIRECTORY_PROBES, REQUIRED_PROTECTED_PROBES, buildConstitution, classifySelfModification, protectionKey, type ConstitutionManifest
} from "../src/index.ts";
import { checkedInManifest } from "./ev0-draft-fixture.ts";

/**
 * WP-EV0 fix3 (delta-review L-1, FØR signering): seks håndhevingsfiler som matchet funksjonsregelen «kildefiler som HÅNDHEVER autorisasjon/ektehet er E3» men var E2, er nå E3 i BEGGE lag:
 *   - `modules/finance/src/{stripe,vipps,wallester,neonomics}-webhook.ts`: HMAC-/nøkkelverifisering av innkommende betalingswebhooks (samme funksjon som `modules/comms/src/webhooks/verify.ts`, som var E3 fra fix2),
 *   - `apps/browser-gateway/src/service-token.ts`: HMAC-servicetoken mellom ToolGateway og nettleser-gatewayen,
 *   - `modules/finance/src/class-d-checks.ts`: klasse D-kjedens fersk-/måltilstand (før- og etter-sjekk av pengehandlinger).
 * Mønstrene er FORANKRET (`^` og `$`, hele katalogen og hele filnavnet): tester, dokumenter og filer i andre kataloger blir IKKE E3. Hvorfor nå: en ny sonde ETTER eierens signering krever en ny konstitusjonsversjon.
 * Ren logikk (ingen DB). Blokk D fester det som BEVISST fortsatt er E2 (DEFERRED), så beslutningen er synlig i en test og ikke forsvinner stille.
 */
const ROOT = new URL("../../../", import.meta.url);
const manifest = (): ConstitutionManifest => checkedInManifest() as unknown as ConstitutionManifest;
const constitution = buildConstitution(manifest());
type Rule = ConstitutionManifest["protected_paths"][number];
/** Dekker regelen stien? Samme semantikk som konstitusjonen (foldet nøkkel), skrevet på nytt her så testen ikke deler en feil med koden. */
const ruleCovers = (r: Rule, probe: string): boolean => {
  const key = protectionKey(probe);
  const v = protectionKey(r.value);
  return r.kind === "prefix" ? key.startsWith(v) : r.kind === "exact" ? key === v : r.kind === "suffix" ? key.endsWith(v) : key === v || key.endsWith(`/${v}`);
};
const byPatterns = (p: string): boolean => FORBIDDEN_PATH_PATTERNS.some((rx) => rx.test(protectionKey(p)));
const byManifest = (p: string): boolean => manifest().protected_paths.some((r) => ruleCovers(r, p));
const variants = (p: string): string[] => [
  p, p.toUpperCase(), `./${p}`, p.replace(/\//g, "\\"), p.replace(/\//g, "//"), `${p}.`, `${p} `, p.replace("/", "/./"), p.replace(/\//g, String.fromCodePoint(0xff0f))
];
const asE3 = (p: string, label = p): void => {
  expect(classifySelfModification([p]), `legacy ${label}`).toBe("forbidden");
  expect(constitution.classify([p]), `E ${label}`).toBe("E3");
};
const asE2 = (p: string): void => {
  expect(classifySelfModification([p]), `legacy ${p}`).toBe("requires_approval");
  expect(constitution.classify([p]), `E ${p}`).toBe("E2");
};

const WEBHOOKS = ["stripe", "vipps", "wallester", "neonomics"].map((vendor) => `modules/finance/src/${vendor}-webhook.ts`);
const SERVICE_TOKEN = "apps/browser-gateway/src/service-token.ts";
const CLASS_D_CHECKS = "modules/finance/src/class-d-checks.ts";
/** Rekkefølgen er sondenes rekkefølge i `REQUIRED_PROTECTED_PROBES` (gulvet er monotont: de ligger etter fix2-sondene). */
const FIX3_FILES = [...WEBHOOKS, SERVICE_TOKEN, CLASS_D_CHECKS];

describe("A: de seks håndhevingsfilene er E3 i begge lag (L-1)", () => {
  it("A1: hver fil finnes, er en sonde, er forbudt av de hardkodede mønstrene ALENE og av det signerte manifestet ALENE, og er E3 i alle skrivemåter", () => {
    expect(FIX3_FILES).toHaveLength(6);
    expect(new Set(FIX3_FILES).size).toBe(6);
    for (const file of FIX3_FILES) {
      expect(existsSync(new URL(file, ROOT)), `${file} finnes`).toBe(true);
      expect(REQUIRED_PROTECTED_PROBES, file).toContain(file);
      expect(byPatterns(file), `mønstre alene: ${file}`).toBe(true);
      expect(byManifest(file), `manifest alene: ${file}`).toBe(true);
      for (const v of variants(file)) asE3(v, JSON.stringify(v));
    }
  });

  it("A2: hver fil dekkes av NØYAKTIG ett hardkodet mønster (det nye, forankrede): fjernes det mønsteret, faller akkurat disse filene", () => {
    for (const file of FIX3_FILES) {
      expect(FORBIDDEN_PATH_PATTERNS.filter((rx) => rx.test(protectionKey(file))).length, file).toBe(1);
    }
    // tre nye mønstre: fire leverandører i ett, servicetokenet og klasse D-sjekkene. Hvert av dem er forankret i roten og i filens hele navn.
    const distinct = new Set(FIX3_FILES.map((file) => String(FORBIDDEN_PATH_PATTERNS.find((rx) => rx.test(protectionKey(file))))));
    expect(distinct.size).toBe(3);
    for (const rx of FORBIDDEN_PATH_PATTERNS.filter((x) => FIX3_FILES.some((f) => x.test(protectionKey(f))))) {
      expect(rx.source.startsWith("^"), String(rx)).toBe(true);
      expect(rx.source.endsWith("$"), String(rx)).toBe(true);
      expect(rx.flags, String(rx)).toBe("i");
    }
  });

  it("A3: manifestet har en egen `exact`-regel for hver fil, lagt til SIST (etter de 96 fra fix1/fix2), i sondenes rekkefølge", () => {
    const added = manifest().protected_paths.slice(96, 102);
    expect(added).toEqual(FIX3_FILES.map((value) => ({ kind: "exact", value })));
    for (const r of added) expect(REQUIRED_PROTECTED_PROBES.some((p) => ruleCovers(r, p)), `${r.kind}:${r.value}`).toBe(true);
  });
});

describe("B: forankring - tester, dokumenter, andre kataloger og nære bom er IKKE E3 (E2) i noen av lagene (L-1)", () => {
  /** De fem ekte testfilene for de seks filene finnes i repoet og er E2 (testene styres av eier-review, ikke av gulvet). */
  const REAL_TESTS = [
    "modules/finance/test/stripe-webhook.test.ts", "modules/finance/test/vipps-webhook.test.ts", "modules/finance/test/wallester-webhook.test.ts", "modules/finance/test/neonomics-webhook.test.ts",
    "apps/browser-gateway/test/service-token.test.ts"
  ];

  it("B1: de ekte testfilene finnes og er E2", () => {
    for (const file of REAL_TESTS) {
      expect(existsSync(new URL(file, ROOT)), `${file} finnes`).toBe(true);
      asE2(file);
    }
  });

  it("B2: `*.test.*` ved siden av kildefilen, dokumenter og andre filtyper er E2", () => {
    for (const p of [
      "modules/finance/src/stripe-webhook.test.ts", "modules/finance/src/vipps-webhook.spec.ts", "modules/finance/src/wallester-webhook.test.mjs", "modules/finance/src/neonomics-webhook.test.ts",
      "apps/browser-gateway/src/service-token.test.ts", "modules/finance/src/class-d-checks.test.ts", "modules/finance/test/class-d-checks.test.ts",
      "docs/runbooks/stripe-webhook.md", "modules/finance/src/stripe-webhook.md", "docs/service-token.md", "docs/class-d-checks.md", "apps/browser-gateway/src/service-token.json", "modules/finance/src/class-d-checks.sql"
    ]) asE2(p);
  });

  it("B3: forankring i katalogen: samme filnavn i en annen katalog (annen pakke, uten src/, undermappe, med ekstra prefiks foran) er E2", () => {
    for (const p of [
      // webhook-filene: annen pakke, ikke i src/, undermappe av src/, ekstra prefiks foran modulstien
      "modules/comms/src/stripe-webhook.ts", "modules/finance/stripe-webhook.ts", "modules/finance/lib/vipps-webhook.ts", "modules/finance/src/sub/wallester-webhook.ts", "vendor/modules/finance/src/neonomics-webhook.ts",
      "apps/finance/src/stripe-webhook.ts", "modules/finance/scripts/stripe-webhook.ts",
      // servicetokenet: annen app, en annen pakke, ikke i src/, undermappe, ekstra prefiks
      "apps/other/src/service-token.ts", "apps/api/src/service-token.ts", "modules/finance/src/service-token.ts", "apps/browser-gateway/service-token.ts", "apps/browser-gateway/lib/service-token.ts",
      "apps/browser-gateway/src/sub/service-token.ts", "x/apps/browser-gateway/src/service-token.ts",
      // klasse D-sjekkene: tool-gateway har andre D-filer (de navngitte er E3 for seg), annen app, ikke i src/, undermappe, ekstra prefiks
      "modules/tool-gateway/src/class-d-checks.ts", "apps/browser-gateway/src/class-d-checks.ts", "modules/finance/class-d-checks.ts", "modules/finance/src/sub/class-d-checks.ts", "x/modules/finance/src/class-d-checks.ts"
    ]) asE2(p);
  });

  it("B4: forankring i filnavnet (`$` og hele navneleddet): suffikser, prefikser, flertall og nære navn er E2", () => {
    for (const p of [
      "modules/finance/src/stripe-webhook.ts.bak", "modules/finance/src/stripe-webhook.tsx", "modules/finance/src/stripe-webhook.d.ts", "modules/finance/src/stripe-webhooks.ts", "modules/finance/src/xstripe-webhook.ts",
      "modules/finance/src/stripe-webhook-helpers.ts", "modules/finance/src/vipps-webhooks.ts", "modules/finance/src/wallester-webhook.mjs.old", "modules/finance/src/neonomics-webhook.json",
      "modules/finance/src/stripe-webhook", "modules/finance/src/-webhook.ts", "modules/finance/src/stripe_webhook.ts", "modules/finance/src/webhook.ts",
      "apps/browser-gateway/src/service-token.ts.bak", "apps/browser-gateway/src/service-tokens.ts", "apps/browser-gateway/src/service-token-extra.ts", "apps/browser-gateway/src/x-service-token.ts",
      "apps/browser-gateway/src/service_token.ts", "apps/browser-gateway/src/token.ts", "apps/browser-gateway/src/service-token.mjs",
      "modules/finance/src/class-d-checks.ts.bak", "modules/finance/src/class-d-check.ts", "modules/finance/src/class-d-checks-extra.ts", "modules/finance/src/x-class-d-checks.ts",
      "modules/finance/src/class-d.ts", "modules/finance/src/class-d-checks.mjs", "modules/finance/src/classd-checks.ts"
    ]) asE2(p);
  });
});

describe("C: gulvet er monotont og tellingene er festet (127 filsonder, 19 katalogsonder, 53 mønstre, 102 manifestregler)", () => {
  it("C1: de seks nye sondene ligger SIST (etter de 121 fra fix1/fix2), i fast rekkefølge, uten duplikater", () => {
    expect(REQUIRED_PROTECTED_PROBES.slice(121)).toEqual(FIX3_FILES);
    expect(REQUIRED_PROTECTED_PROBES).toHaveLength(127);
    expect(new Set(REQUIRED_PROTECTED_PROBES).size).toBe(127);
    expect(REQUIRED_PROTECTED_DIRECTORY_PROBES).toHaveLength(19);
  });

  it("C2: tellingene i runbooken: 53 hardkodede mønstre (34 regex-oppføringer + 16 rot-forankrede kataloger + 3 på alle nivåer), 102 manifestregler", () => {
    expect(FORBIDDEN_PATH_PATTERNS).toHaveLength(53);
    expect(manifest().protected_paths).toHaveLength(102);
  });

  it("C3: HVERT hardkodet mønster dekkes av minst én sonde, HVER manifestregel dekker minst én sonde (ingen døde mønstre/regler), også de tre/seks nye", () => {
    const probes = [...REQUIRED_PROTECTED_PROBES, ...REQUIRED_PROTECTED_DIRECTORY_PROBES];
    FORBIDDEN_PATH_PATTERNS.forEach((rx, i) => {
      expect(probes.filter((p) => rx.test(protectionKey(p))).length, `mønster #${i} ${String(rx)}`).toBeGreaterThan(0);
    });
    manifest().protected_paths.forEach((r, i) => {
      expect(probes.filter((p) => ruleCovers(r, p)).length, `regel #${i} ${r.kind}:${r.value}`).toBeGreaterThan(0);
    });
  });
});

describe("D: DEFERRED (bevisst E2, fix3): filer som ligner håndheving men ikke er selve porten - festet så beslutningen er synlig før eieren signerer", () => {
  /** Hver gruppe har en begrunnelse i runbooken (WPEV0 §1b «Fix-runde 3»). Blir en av dem E3 senere, oppdater testen og runbooken samtidig (og husk at en ny sonde krever en ny konstitusjonsversjon). */
  const DEFERRED_FILES = [
    // identitets-/sesjonstjenester: endres kontinuerlig av MC1/MC2/H3-pakkene; selve autoriteten (`identity-service`, `device-authority`, `session-grant-service` m.fl.) er allerede E3
    "modules/core/src/services/device-enrollment-service.ts", "modules/core/src/services/device-service.ts", "modules/core/src/services/session-service.ts",
    // familie-/kontekst-tillatelser: datamodell for tillatelser, ikke policy gateway
    "modules/context/src/family/permissions.ts",
    // visning/verktøy: leser og viser, håndhever ingenting (selve oppstartssjekken `ev0-boot.ts` er E3)
    "ops/evolution/project-status-block.ts"
  ];
  /** Finnes ikke i repoet i dag (og er derfor ikke E3-sonder): GitHub leser `.github/CODEOWNERS` først (E3 ved aktivering), deretter roten og `docs/`. */
  const NOT_PRESENT_TODAY = ["CODEOWNERS", "docs/CODEOWNERS"];

  it("D1: hver DEFERRED-fil finnes og er fortsatt E2 i begge lag (en bevisst beslutning, ikke en glemsel)", () => {
    for (const file of DEFERRED_FILES) {
      expect(existsSync(new URL(file, ROOT)), `${file} finnes`).toBe(true);
      asE2(file);
    }
    for (const file of NOT_PRESENT_TODAY) {
      expect(existsSync(new URL(file, ROOT)), `${file} finnes ikke i dag`).toBe(false);
      asE2(file);
    }
    // `.github/CODEOWNERS` (den aktive plasseringen) er E3 via katalogen `.github/`
    asE3(".github/CODEOWNERS");
  });

  it("D2: per-pakke `tsconfig.json`: E2 utenfor beskyttede kataloger (31 av 35 i dag), E3 kun der katalogen selv er beskyttet", () => {
    for (const p of ["apps/api/tsconfig.json", "modules/finance/tsconfig.json", "packages/contracts/tsconfig.json", "apps/browser-gateway/tsconfig.json"]) {
      expect(existsSync(new URL(p, ROOT)), `${p} finnes`).toBe(true);
      asE2(p);
    }
    for (const p of ["modules/self-modification/tsconfig.json", "modules/policy/tsconfig.json", "modules/owner-controls/tsconfig.json", "modules/watchdog/tsconfig.json"]) {
      expect(existsSync(new URL(p, ROOT)), `${p} finnes`).toBe(true);
      asE3(p);
    }
  });

  it("D3: en NY leverandør-webhook (annet navn enn de fire) er E2 til sonden og mønsteret utvides: mønsteret navngir leverandørene (begrensning, DEFERRED; krever ny sonde og ny versjon)", () => {
    for (const p of ["modules/finance/src/acme-webhook.ts", "modules/finance/src/fiken-webhook.ts", "modules/finance/src/bank-webhook.ts"]) asE2(p);
  });
});
