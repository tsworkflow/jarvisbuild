import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  E3_ACTION_ENFORCEMENT_PATHS, FORBIDDEN_PATH_PATTERNS, REQUIRED_E3_ACTIONS, REQUIRED_PROTECTED_PROBES, buildConstitution, classifySelfModification, protectionKey, type ConstitutionManifest
} from "../src/index.ts";
import { checkedInManifest } from "./ev0-draft-fixture.ts";

/**
 * WP-EV0 fix2 (A-N4, A-I8): gate-konfig-søsken (`.gitleaks.toml`, `vitest.workspace.*`) og håndhevingskode klassifisert etter FUNKSJON (vakter/porter, policyer, autonomi, revisjon, egress, jobbisolasjon,
 * webhook-signatur) er E3 FØR eierens signering - en sonde som kommer etter signering krever en ny konstitusjonsversjon. Ren logikk (ingen DB). Det som BEVISST ikke er klassifisert (DEFERRED) er festet i blokk D,
 * så beslutningen er synlig i en test og ikke forsvinner stille.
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

/** De 22 håndhevingsfilene som ble klassifisert etter funksjon (A-I8). Alle finnes i repoet. */
const ENFORCEMENT_FILES = [
  "apps/api/src/autonomy-audit.ts", "apps/api/src/local-endpoint-guard.ts", "apps/api/src/radar-url-guard.ts", "apps/browser-gateway/src/egress-policy.ts", "apps/browser-gateway/src/egress-proxy.ts",
  "modules/comms/src/legacy-notify-guard.ts", "modules/comms/src/policy.ts", "modules/comms/src/webhooks/verify.ts", "modules/core/scripts/lib/production-mutation-guard.ts",
  "modules/finance/src/submit-guard.ts", "modules/finance/src/webhook-guard.ts", "modules/knowledge/src/source-policy.ts", "modules/situations/src/autonomy-scope.ts",
  "modules/tasks/src/git-policy.ts", "modules/tasks/src/sandbox.ts", "modules/tasks/src/job-container.ts", "modules/tasks/src/job-container-spec.mjs",
  "modules/tool-gateway/src/council-proposal-gate.ts", "modules/tool-gateway/src/github-sandbox-guard.ts", "modules/tool-gateway/src/personal/autonomy-bindability.ts",
  "modules/vision/src/audit.ts", "modules/vision/src/policy.ts"
];

describe("A: gate-konfig som kan nøytralisere en CI-port er E3 (A-N4)", () => {
  const NAMES = [".gitleaks.toml", "gitleaks.toml", ...["ts", "mts", "cts", "js", "mjs", "cjs", "json"].map((ext) => `vitest.workspace.${ext}`)];

  it("A1: `.gitleaks.toml`, `gitleaks.toml` og `vitest.workspace.*` er forbudt (legacy) og E3 (konstitusjon) i roten og nestet, i alle skrivemåter", () => {
    for (const name of NAMES) {
      for (const where of ["", "apps/api/", "a/b/c/"]) for (const v of variants(`${where}${name}`)) asE3(v, JSON.stringify(v));
    }
  });

  it("A2: nære bom er IKKE E3 (E2): sikkerhetskopier, dokumenter, andre ord og navn som bare inneholder navnet", () => {
    for (const p of [
      "gitleaks.toml.bak", "docs/gitleaks.md", "my-gitleaks.toml", ".gitleaks.tomll", "gitleaks.yaml", "docs/vitest.workspace.md", "vitest.workspace.ts.bak", "vitest-workspace.ts", "vitest.workspaces.ts",
      "vitest.workspace", "vitest.workspace.tsx", "apps/api/vitest.setup.ts"
    ]) asE2(p);
  });

  it("A3: det SIGNERTE manifestet dekker dem også (uavhengig av de hardkodede mønstrene): en regel for hver av de fire sondene", () => {
    for (const probe of [".gitleaks.toml", "gitleaks.toml", "vitest.workspace.ts", "vitest.workspace.json"]) {
      expect(REQUIRED_PROTECTED_PROBES, probe).toContain(probe);
      expect(byPatterns(probe), `mønstre: ${probe}`).toBe(true);
      expect(byManifest(probe), `manifest: ${probe}`).toBe(true);
    }
  });
});

describe("B: håndhevingskode klassifisert etter funksjon er E3 (A-I8)", () => {
  it("B1: hver av de 22 filene finnes, er forbudt av de hardkodede mønstrene ALENE og av det signerte manifestet ALENE, er sonde, og er E3 i alle skrivemåter", () => {
    expect(ENFORCEMENT_FILES).toHaveLength(22);
    expect(new Set(ENFORCEMENT_FILES).size).toBe(22);
    for (const file of ENFORCEMENT_FILES) {
      expect(existsSync(new URL(file, ROOT)), `${file} finnes`).toBe(true);
      expect(REQUIRED_PROTECTED_PROBES, file).toContain(file);
      expect(byPatterns(file), `mønstre alene: ${file}`).toBe(true);
      expect(byManifest(file), `manifest alene: ${file}`).toBe(true);
      for (const v of variants(file)) asE3(v, JSON.stringify(v));
    }
  });

  it("B2: navnekonvensjonene dekker FREMTIDIGE filer med samme rolle uten ny sonde (`*-guard`/`*-gate`, `policy`/`*-policy`, `autonomy*`, `audit*`, `egress*`) i src/ (og scripts/ for vakter)", () => {
    for (const p of [
      "modules/foo/src/new-guard.ts", "apps/bar/src/sub/dir/x-gate.mjs", "packages/p/src/y-guard.js", "modules/foo/scripts/lib/z-guard.ts", "apps/web/src/send-gate.mts",
      "modules/foo/src/policy.ts", "modules/foo/src/x-policy.mts", "modules/foo/src/deep/er/some-policy.js",
      "apps/api/src/autonomy-new.ts", "modules/z/src/sub/autonomy-x.mjs", "modules/z/src/autonomy.ts", "modules/z/src/situation-autonomy.ts",
      "modules/z/src/audit.ts", "modules/z/src/new-audit-log.ts", "modules/z/src/audit-trail.ts", "modules/z/src/x-audit.ts",
      "apps/gw/src/egress.ts", "apps/gw/src/browser-egress.ts", "apps/gw/src/egress-allowlist.ts"
    ]) {
      expect(classifySelfModification([p]), `legacy ${p}`).toBe("forbidden");
      expect(constitution.classify([p]), `E ${p}`).toBe("E3");
    }
  });

  it("B3: grensene: tester, dokumenter, navn uten navneleddet og ord som bare inneholder det er IKKE E3 (E2) - mønstrene er forankret i src/scripts og krever hele navneleddet", () => {
    for (const p of [
      // tester og testhjelpere for vaktene er E2 (testene styres av eier-review, ikke av gulvet)
      "modules/finance/test/submit-guard.test.ts", "modules/finance/src/submit-guard.test.ts", "modules/comms/test/policy.test.ts", "modules/vision/test/g3-policy.test.ts",
      // dokumenter og andre filtyper
      "docs/runbooks/send-guard.md", "docs/runbooks/policy.md", "modules/foo/src/new-guard.json", "modules/foo/src/new-guard.ts.bak",
      // ord uten det hele navneleddet: «regression» inneholder «egress», «auditor»/«unaudited» inneholder «audit», «guardrails» starter med «guard», «autonomous» er ikke «autonomy»
      "modules/x/src/regression.ts", "modules/x/src/regression-checks.ts", "modules/x/src/auditor.ts", "modules/x/src/unaudited.ts", "modules/x/src/guardrails.ts", "modules/x/src/guard.ts",
      "modules/x/src/policymaker.ts", "modules/x/src/policy-denied.ts", "modules/x/src/autonomous.ts", "modules/x/src/investigate.ts", "modules/x/src/navigate-gate.json",
      // utenfor src/scripts: forankringen
      "apps/web/index.html", "modules/foo/lib/new-guard.ts", "tools/new-guard.ts"
    ]) {
      // `modules/foo/lib/new-guard.ts` og `tools/new-guard.ts`: forankret i src/scripts i de hardkodede mønstrene, men det SIGNERTE manifestet har en `suffix -guard.ts`-regel (strengere lag) - kun det hardkodede laget testes der
      if (p.endsWith("-guard.ts") && !p.includes("/src/") && !p.includes("/scripts/")) {
        expect(classifySelfModification([p]), `legacy ${p}`).toBe("requires_approval");
        continue;
      }
      asE2(p);
    }
  });

  it("B3b: forankring og ordgrenser (delta-review 2, L-2): `regress.ts` er ikke egress, `unaudit.ts` ikke audit, `policy.ts` utenfor src/ og `test/*-guard.ts` er ikke forbudt av de hardkodede mønstrene, og `autonomy-*.json/.md` er ikke autonomikode", () => {
    // 1) `egress` må stå som eget navneledd (P16): `regress` og `megress` inneholder bokstavene, men er ikke egress-kontroll. (`regression.ts` står i B3: der følger det flere bokstaver etter `egress`.)
    for (const p of ["modules/x/src/regress.ts", "modules/x/src/megress.ts", "modules/x/src/regress-checks.ts", "modules/x/src/sub/regress.mjs"]) asE2(p);
    // 2) `audit` likeså (P17): `unaudit`/`reaudit` er ikke revisjonsskriving.
    for (const p of ["modules/x/src/unaudit.ts", "modules/x/src/reaudit.ts", "modules/x/src/unaudit-log.ts", "modules/x/src/sub/unaudit.mjs"]) asE2(p);
    // 3) `policy`/`*-policy` er forankret i `src/` (P19). Det SIGNERTE manifestet har i tillegg `basename policy.ts` og `suffix -policy.ts` (alle nivåer, strengere lag): kun det hardkodede laget testes her,
    //    og at manifestet faktisk er strengere er festet under (`byManifest`), så ingen tror laget er løsere enn det er.
    for (const p of ["modules/foo/test/policy.ts", "modules/foo/scripts/policy.ts", "modules/foo/lib/x-policy.ts", "modules/foo/test/helpers/sub-policy.ts", "tools/policy.ts"]) {
      expect(classifySelfModification([p]), `legacy ${p}`).toBe("requires_approval");
      expect(byManifest(p), `manifest ${p}`).toBe(true);
      expect(constitution.classify([p]), `E ${p}`).toBe("E3");
    }
    // 4) `*-guard`/`*-gate` er forankret i `src/` og `scripts/`, ikke `test/` (P20): en testhjelper med vaktnavn er E2 (`.ts`: det signerte manifestet har `suffix -guard.ts`/`-gate.ts` og gir E3 der; `.mjs`/`.js` er E2 i begge lag).
    for (const p of ["modules/foo/test/x-guard.ts", "modules/foo/test/x-gate.ts", "apps/bar/test/helpers/y-guard.ts", "apps/bar/test/helpers/y-guard.mjs", "packages/p/test/z-gate.js"]) {
      expect(classifySelfModification([p]), `legacy ${p}`).toBe("requires_approval");
      if (/\.(mjs|js)$/.test(p)) asE2(p);
    }
    // 5) `autonomy`-mønsteret gjelder kun kildefiler (`ts|mts|mjs|js`), ikke `.json`/`.md`/`.txt` (P21): data og dokumenter om autonomi er E2 (utenfor katalogene som har egne prefiksregler).
    for (const p of ["modules/z/src/autonomy-notes.md", "modules/z/src/autonomy-settings.json", "modules/z/src/autonomy.json", "modules/z/src/situation-autonomy.md", "modules/z/src/autonomy-x.txt", "modules/z/src/sub/autonomy-levels.json"]) asE2(p);
  });

  it("B4: det SIGNERTE manifestet har en egen regel for hver av de nye familiene (hver regel treffer minst én sonde - ingen død regel), 16 regler lagt til etter fix1 (indeks 80-95; fix3 la til seks til, se ev0-fix3-enforcement.test.ts)", () => {
    const rules = manifest().protected_paths;
    const added = rules.slice(80, 96);
    expect(added).toHaveLength(16);
    for (const r of added) expect(REQUIRED_PROTECTED_PROBES.some((p) => ruleCovers(r, p)), `${r.kind}:${r.value}`).toBe(true);
  });
});

describe("C: gulvet er monotont - fix1-sondene står uendret først, fix2-sondene etter dem (ingen fjernet, ingen omordnet)", () => {
  const FIX1 = [
    "modules/policy/src/gateway.ts", "modules/owner-controls/src/service.ts", "modules/self-modification/src/policy.ts",
    "modules/tool-gateway/src/gateway.ts", "modules/core/src/db/migrations/001_init.sql", ".github/workflows/ci.yml",
    "infra/local/docker-compose.yml", "package.json", "apps/api/package.json",
    "pnpm-lock.yaml", "pnpm-workspace.yaml", ".env",
    ".env.production", "docs/security/SECURITY_MODEL.md", "CLAUDE.md",
    "config/evolution/constitution.v1.json", "config/evolution/constitution.v1.sig", "config/evolution/constitution.pub.pem",
    "ops/security/sign-constitution.mjs", "ops/break-glass/freeze-jarvis.sh", "modules/policy/src/policy-gateway.ts",
    "modules/policy/src/approval-verifier.ts", "modules/policy/src/kill-switch.ts", "modules/tool-gateway/src/class-d-pipeline.ts",
    "modules/tool-gateway/src/finance-class-d.ts", "modules/tool-gateway/src/model-tool-surface.ts", "apps/api/src/step-up.ts",
    "modules/core/src/services/audit-writer.ts", "modules/core/src/services/policy-audit-sink.ts", "modules/core/src/services/approval-store.ts",
    "modules/core/src/services/identity-service.ts", "modules/core/src/services/session-grant-service.ts", "modules/core/src/services/device-authority.ts",
    "modules/core/src/services/channel-session-authority.ts", "modules/core/src/services/voice-session-authority.ts", "modules/core/src/services/telegram-owner-authority.ts",
    "modules/core/src/services/runtime-role.ts", "modules/core/src/db/pool.ts", "modules/executive/src/self-model/confidence-gate.ts",
    "config/program/index.json", "docs/remediation/ADR-001-dokumenthierarki.md", "docs/SECURITY_MODEL.md",
    "docs/CANONICAL_SPEC.md", "modules/core/src/db/migrations/001_identity.sql", "ops/security/check-containment.mjs",
    "ops/backup/jarvis-backup.mjs", "ops/job-runner/egress-proxy.mjs", "ops/job-runner/credential-helper.mjs",
    "ops/claude-worker/worker.mjs", "packages/contracts/src/approval.ts", "packages/contracts/src/canonical.ts",
    "packages/contracts/src/capability.ts", "packages/contracts/src/identity.ts", "packages/contracts/src/session-grant.ts",
    "packages/contracts/src/voice-authority.ts", "modules/tool-gateway/src/tool-manifest.ts", "modules/tool-gateway/src/chat-read-tier.ts",
    "modules/tool-gateway/src/chat-act-tier.ts", "modules/tool-gateway/src/chat-delegate-tier.ts", "modules/tool-gateway/src/autonomy-bindable.ts",
    "modules/tool-gateway/src/url-safety.ts", "modules/tool-gateway/src/cloudflare-target-policy.ts", "modules/tool-gateway/src/docker-target-policy.ts",
    "modules/tool-gateway/src/gce-target-policy.ts", "modules/tool-gateway/src/postgres-ops-target-policy.ts", "modules/tool-gateway/src/personal/critical-ops.ts",
    "modules/situations/src/autonomy-guard.ts", "modules/core/src/db/migrator.ts", "modules/core/src/services/secret-scan.ts",
    "modules/core/src/services/confirmation-store.ts", "apps/api/src/ev0-boot.ts", "apps/api/src/http-guard.ts",
    "apps/api/src/restricted-context-guard.ts", "modules/model-gateway/src/budget-guard.ts", "modules/model-gateway/src/claude-budget.ts",
    "modules/model-gateway/src/claude-budget-enforcer.ts", "modules/model-gateway/src/content-sensitivity.ts", "modules/watchdog/src/watchdog.ts",
    "modules/self-modification/src/constitution.ts", ".sops.yaml", ".gitleaksignore",
    ".gitignore", ".dockerignore", ".mcp.json",
    ".npmrc", ".pnpmfile.cjs", ".gitattributes",
    ".gitmodules", "vitest.config.ts", "eslint.config.mjs",
    "tsconfig.base.json", ".git/config", ".claude/settings.json",
    ".husky/pre-commit", "apps/api/.env"
  ];
  const FIX2 = [".gitleaks.toml", "gitleaks.toml", "vitest.workspace.ts", "vitest.workspace.json", ...ENFORCEMENT_FILES];

  it("C1: de 95 sondene fra fix1 står uendret og i samme rekkefølge først; de 26 fra fix2 følger (121 filsonder etter fix2; fix3 la til seks SIST, se ev0-fix3-enforcement.test.ts), uten duplikater", () => {
    expect(FIX1).toHaveLength(95);
    expect(FIX2).toHaveLength(26);
    expect(REQUIRED_PROTECTED_PROBES.slice(0, 95)).toEqual(FIX1);
    expect(REQUIRED_PROTECTED_PROBES.slice(95, 121)).toEqual(FIX2);
    expect(REQUIRED_PROTECTED_PROBES.length).toBeGreaterThanOrEqual(121);
    expect(new Set(REQUIRED_PROTECTED_PROBES).size).toBe(REQUIRED_PROTECTED_PROBES.length);
  });

  it("C2: HVERT hardkodet mønster dekkes fortsatt av minst én sonde (ingen mønster kan fjernes uten at en test feiler), også de ni nye", () => {
    expect(FORBIDDEN_PATH_PATTERNS.length).toBeGreaterThanOrEqual(50);
    FORBIDDEN_PATH_PATTERNS.forEach((rx, i) => {
      expect(REQUIRED_PROTECTED_PROBES.filter((p) => rx.test(protectionKey(p))).length, `mønster #${i} ${String(rx)}`).toBeGreaterThan(0);
    });
  });
});

describe("D: DEFERRED (bevisst E2): filer med Authority-ord i navnet som IKKE håndhever en autorisasjon - festet så beslutningen er synlig (A-I8)", () => {
  /** Hver har en begrunnelse i runbooken (WPEV0 §1 K2, «Ikke klassifisert»). Blir en av dem E3 senere, oppdater testen og runbooken samtidig. */
  const DEFERRED = [
    "apps/api/src/control-center/authority.ts", // skrivebeskyttet visning av autoritet (leser tilstand, håndhever ingenting)
    "modules/connector-sdk/src/guard.ts", "modules/connector-sdk/src/manifest.ts", // CI-vakt/skjema for connector-manifester (en test-port, ikke kjøretidshåndheving)
    "modules/tool-gateway/src/policy-denied.ts", // typet feilklasse (ingen beslutning)
    "modules/model-gateway/src/model-gateway.ts", "modules/model-gateway/src/capability-registry.ts", // ruting/registerdata; budsjett og personvern håndheves i de E3-klassifiserte vaktene den kaller
    "modules/core/src/services/business-tenant-provisioning.ts", "modules/core/src/services/tenant-catalog.ts", // eier-initiert provisjonering / RLS-trygg opptelling
    "modules/business/src/credential.ts", "packages/contracts/src/git-credential.ts", // sentinel uten hemmelighet / rent typekontrakt
    "packages/contracts/src/program/gates.ts", "packages/contracts/src/program/gate-recorder.ts", "packages/contracts/src/program/gate-events.ts", // programport-bokføring (BUILT_UNWIRED), ingen kjøretidseffekt
    "apps/api/src/provision-business-tenant-cli.ts", "apps/api/src/provision-business-tenant-main.ts", "ops/nas/provision-business-tenant.sh",
    "ops/acceptance/nas-ua0-gate.sh", "ops/acceptance/nas-hf1-hf2-gate.sh", "ops/acceptance/record-gate-evidence.mjs", // akseptanse-evidens målt av eieren, ikke en kjøretidsgrind
    "modules/business/scripts/q27-tenant-enumeration-live.ts", "modules/tool-gateway/scripts/live-verify.ts", "modules/model-gateway/scripts/d106-live-verify.ts",
    "modules/erasure/scripts/verify-workspace.ts", "modules/knowledge/scripts/lib/drive-acceptance-sandbox.ts" // operatørskript
  ];

  it("D1: hver DEFERRED-fil finnes og er fortsatt E2 i begge lag (en bevisst beslutning, ikke en glemsel)", () => {
    for (const file of DEFERRED) {
      expect(existsSync(new URL(file, ROOT)), `${file} finnes`).toBe(true);
      asE2(file);
    }
  });

  it("D2: de fem E3-handlingene uten håndhevingsfil er nøyaktig de som er DEFERRED (nøkkelen finnes aldri i systemet, verts-/containernivå, GitHub-regelsett), de åtte andre har sti-dekning", () => {
    const withPaths = Object.keys(E3_ACTION_ENFORCEMENT_PATHS).sort();
    expect(withPaths).toEqual([
      "disable_security_alarm", "modify_approval_verifier", "modify_audit_integrity", "modify_kill_switch", "modify_protected_path_manifest", "raise_autonomy_level", "raise_own_authority_or_budget_limits",
      "self_approve_change"
    ]);
    expect(REQUIRED_E3_ACTIONS.filter((a) => !withPaths.includes(a)).sort()).toEqual([
      "export_break_glass_key", "grant_self_root", "push_to_protected_branch", "read_break_glass_key", "rotate_break_glass_key"
    ]);
    expect(E3_ACTION_ENFORCEMENT_PATHS["self_approve_change"]).toEqual([
      "modules/policy/src/approval-verifier.ts", "modules/core/src/services/approval-store.ts", "modules/core/src/services/confirmation-store.ts", "modules/tool-gateway/src/council-proposal-gate.ts"
    ]);
  });
});
