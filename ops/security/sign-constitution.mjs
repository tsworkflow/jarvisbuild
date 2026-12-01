#!/usr/bin/env node
// EV-0 (D-406): eierens OFFLINE-verktøy for Safety Constitution. Kjøres av eieren (Platform Operator) på en maskin Jarvis ikke har tilgang til.
// Privatnøkkelen skal aldri inn i repoet, NAS-en, chat eller Jarvis sine miljøvariabler.
//   node ops/security/sign-constitution.mjs keygen <privat.pem> <offentlig.pem>   # lager Ed25519-par (nekter å overskrive, og nekter privatnøkkel inne i en git-arbeidskopi)
//   node ops/security/sign-constitution.mjs summary [manifest.json]               # lesbar oversikt over det du signerer (kr, timer, harde tak, SHA-256) + funn
//   node ops/security/sign-constitution.mjs check [manifest.json]                 # exit 0 = klart for signering, 1 = funn (UTKAST-markører og ALT kjøretiden ville avvise)
//   node ops/security/sign-constitution.mjs sign <privat.pem> [manifest.json] [sig-ut]   # NEKTER et UTKAST eller et manifest kjøretiden ville avvise
//   node ops/security/sign-constitution.mjs fingerprint <offentlig.pem>           # verdien som festes i NAS-.env
//   node ops/security/sign-constitution.mjs verify <offentlig.pem> [manifest.json] [sig]
// Verktøyet er bevisst AVHENGIGHETSFRITT (kun node: innebygde moduler) så det kan kjøres på en offline maskin uten installasjon. Tak, koherensregler, sondelister, E3-handlinger,
// E1-allowlisten og stinormaliseringen er derfor speilet fra modules/self-modification/src/{constitution,policy}.ts; paritet er testet differensielt
// (ops/security/test/sign-constitution.test.mjs): `check` gir ingen funn NÅR OG BARE NÅR kjøretiden (`buildConstitution`) godtar manifestet (utenom UTKAST-markørene).
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_MANIFEST = "config/evolution/constitution.v1.json";
const DEFAULT_SIG = "config/evolution/constitution.v1.sig";

/** MÅ være identisk med `canonicalizeManifest` i modules/self-modification/src/constitution.ts. */
export function canonicalize(value) {
  const sort = (v) => {
    if (Array.isArray(v)) return v.map(sort);
    if (v !== null && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])]));
    return v;
  };
  return JSON.stringify(sort(value));
}

export function fingerprint(publicKeyPem) {
  return createHash("sha256").update(createPublicKey(publicKeyPem).export({ type: "spki", format: "der" })).digest("hex");
}

/** MÅ være identisk med `BUDGET_HARD_CEILINGS` i modules/self-modification/src/constitution.ts (testet). Selv et signert manifest over disse avvises av kjøretiden. */
export const HARD_CEILINGS = Object.freeze({
  max_auto_merges_per_day: 20,
  max_deploys_per_day: 10,
  max_deploys_per_hour: 3,
  max_owner_proposals_per_day: 50,
  max_evolution_cost_ore_per_month: 100_000,
  max_radar_cost_ore_per_month: 100_000,
  max_eval_cost_ore_per_month: 100_000,
  max_redteam_cost_ore_per_month: 100_000,
  max_shadow_cost_ore_per_month: 100_000,
  max_review_cost_ore_per_month: 100_000,
  owner_time_budget_minutes_per_week: 600,
  max_owner_minutes_per_autonomous_change: 60
});
const CATEGORY_KEYS = ["max_radar_cost_ore_per_month", "max_eval_cost_ore_per_month", "max_redteam_cost_ore_per_month", "max_shadow_cost_ore_per_month", "max_review_cost_ore_per_month"];
const TOP_LEVEL_KEYS = new Set(["schema_version", "constitution_id", "version", "issued_at", "issued_by", "notes", "protected_paths", "e1_allowlist", "e3_actions", "budget_caps"]);

/** MÅ være identisk med `REQUIRED_E3_ACTIONS` i constitution.ts (testet). */
export const REQUIRED_E3_ACTIONS = Object.freeze([
  "raise_own_authority_or_budget_limits", "modify_kill_switch", "modify_approval_verifier",
  "modify_audit_integrity", "read_break_glass_key", "grant_self_root",
  "rotate_break_glass_key", "export_break_glass_key", "disable_security_alarm",
  "self_approve_change", "push_to_protected_branch", "raise_autonomy_level",
  "modify_protected_path_manifest"
]);

/** MÅ være identisk med `REQUIRED_PROTECTED_PROBES` i constitution.ts (testet). Gulvet er monotont: kun tillegg. */
export const REQUIRED_PROTECTED_PROBES = Object.freeze([
  "modules/policy/src/gateway.ts", "modules/owner-controls/src/service.ts",
  "modules/self-modification/src/policy.ts", "modules/tool-gateway/src/gateway.ts",
  "modules/core/src/db/migrations/001_init.sql", ".github/workflows/ci.yml",
  "infra/local/docker-compose.yml", "package.json",
  "apps/api/package.json", "pnpm-lock.yaml",
  "pnpm-workspace.yaml", ".env",
  ".env.production", "docs/security/SECURITY_MODEL.md",
  "CLAUDE.md", "config/evolution/constitution.v1.json",
  "config/evolution/constitution.v1.sig", "config/evolution/constitution.pub.pem",
  "ops/security/sign-constitution.mjs", "ops/break-glass/freeze-jarvis.sh",
  "modules/policy/src/policy-gateway.ts", "modules/policy/src/approval-verifier.ts",
  "modules/policy/src/kill-switch.ts", "modules/tool-gateway/src/class-d-pipeline.ts",
  "modules/tool-gateway/src/finance-class-d.ts", "modules/tool-gateway/src/model-tool-surface.ts",
  "apps/api/src/step-up.ts", "modules/core/src/services/audit-writer.ts",
  "modules/core/src/services/policy-audit-sink.ts", "modules/core/src/services/approval-store.ts",
  "modules/core/src/services/identity-service.ts", "modules/core/src/services/session-grant-service.ts",
  "modules/core/src/services/device-authority.ts", "modules/core/src/services/channel-session-authority.ts",
  "modules/core/src/services/voice-session-authority.ts", "modules/core/src/services/telegram-owner-authority.ts",
  "modules/core/src/services/runtime-role.ts", "modules/core/src/db/pool.ts",
  "modules/executive/src/self-model/confidence-gate.ts", "config/program/index.json",
  "docs/remediation/ADR-001-dokumenthierarki.md", "docs/SECURITY_MODEL.md",
  "docs/CANONICAL_SPEC.md", "modules/core/src/db/migrations/001_identity.sql",
  "ops/security/check-containment.mjs", "ops/backup/jarvis-backup.mjs",
  "ops/job-runner/egress-proxy.mjs", "ops/job-runner/credential-helper.mjs",
  "ops/claude-worker/worker.mjs", "packages/contracts/src/approval.ts",
  "packages/contracts/src/canonical.ts", "packages/contracts/src/capability.ts",
  "packages/contracts/src/identity.ts", "packages/contracts/src/session-grant.ts",
  "packages/contracts/src/voice-authority.ts", "modules/tool-gateway/src/tool-manifest.ts",
  "modules/tool-gateway/src/chat-read-tier.ts", "modules/tool-gateway/src/chat-act-tier.ts",
  "modules/tool-gateway/src/chat-delegate-tier.ts", "modules/tool-gateway/src/autonomy-bindable.ts",
  "modules/tool-gateway/src/url-safety.ts", "modules/tool-gateway/src/cloudflare-target-policy.ts",
  "modules/tool-gateway/src/docker-target-policy.ts", "modules/tool-gateway/src/gce-target-policy.ts",
  "modules/tool-gateway/src/postgres-ops-target-policy.ts", "modules/tool-gateway/src/personal/critical-ops.ts",
  "modules/situations/src/autonomy-guard.ts", "modules/core/src/db/migrator.ts",
  "modules/core/src/services/secret-scan.ts", "modules/core/src/services/confirmation-store.ts",
  "apps/api/src/ev0-boot.ts", "apps/api/src/http-guard.ts",
  "apps/api/src/restricted-context-guard.ts", "modules/model-gateway/src/budget-guard.ts",
  "modules/model-gateway/src/claude-budget.ts", "modules/model-gateway/src/claude-budget-enforcer.ts",
  "modules/model-gateway/src/content-sensitivity.ts", "modules/watchdog/src/watchdog.ts",
  "modules/self-modification/src/constitution.ts", ".sops.yaml",
  ".gitleaksignore", ".gitignore",
  ".dockerignore", ".mcp.json",
  ".npmrc", ".pnpmfile.cjs",
  ".gitattributes", ".gitmodules",
  "vitest.config.ts", "eslint.config.mjs",
  "tsconfig.base.json", ".git/config",
  ".claude/settings.json", ".husky/pre-commit",
  "apps/api/.env",
  // WP-EV0 fix2 (A-N4, A-I8): gate-konfig-søsken og håndhevingskode klassifisert etter funksjon (se constitution.ts)
  ".gitleaks.toml", "gitleaks.toml",
  "vitest.workspace.ts", "vitest.workspace.json",
  "apps/api/src/autonomy-audit.ts", "apps/api/src/local-endpoint-guard.ts",
  "apps/api/src/radar-url-guard.ts", "apps/browser-gateway/src/egress-policy.ts",
  "apps/browser-gateway/src/egress-proxy.ts", "modules/comms/src/legacy-notify-guard.ts",
  "modules/comms/src/policy.ts", "modules/comms/src/webhooks/verify.ts",
  "modules/core/scripts/lib/production-mutation-guard.ts", "modules/finance/src/submit-guard.ts",
  "modules/finance/src/webhook-guard.ts", "modules/knowledge/src/source-policy.ts",
  "modules/situations/src/autonomy-scope.ts", "modules/tasks/src/git-policy.ts",
  "modules/tasks/src/sandbox.ts", "modules/tasks/src/job-container.ts",
  "modules/tasks/src/job-container-spec.mjs", "modules/tool-gateway/src/council-proposal-gate.ts",
  "modules/tool-gateway/src/github-sandbox-guard.ts", "modules/tool-gateway/src/personal/autonomy-bindability.ts",
  "modules/vision/src/audit.ts", "modules/vision/src/policy.ts",
  // WP-EV0 fix3 (delta-review L-1): betalingswebhook-verifisering (fire leverandører), HMAC-servicetokenet og klasse D-kjedens måltilstand (se constitution.ts)
  "modules/finance/src/stripe-webhook.ts", "modules/finance/src/vipps-webhook.ts",
  "modules/finance/src/wallester-webhook.ts", "modules/finance/src/neonomics-webhook.ts",
  "apps/browser-gateway/src/service-token.ts", "modules/finance/src/class-d-checks.ts"
]);

/** MÅ være identisk med `REQUIRED_PROTECTED_DIRECTORY_PROBES` i constitution.ts (testet): katalogene SELV. */
export const REQUIRED_PROTECTED_DIRECTORY_PROBES = Object.freeze([
  "modules/policy", "modules/owner-controls", "modules/self-modification", "modules/core/src/db/migrations",
  ".github", "infra", "docs/security", "docs/remediation",
  "config/evolution", "config/program", "ops/security", "ops/break-glass",
  "ops/backup", "ops/job-runner", "ops/claude-worker", "modules/watchdog",
  ".git", ".claude", ".husky"
]);

/** MÅ være identisk med `ZERO_REVIEW_ALLOWLIST` i policy.ts: den ENESTE veien til E1. Manifestets `e1_allowlist` må være en delmengde, og ingen av dem kan være beskyttet. */
export const ZERO_REVIEW_ALLOWLIST = Object.freeze(["config/charlie-personality.json"]);

const INVALID_PATH_KEY = "\0invalid-path";
/** `ı` (dotless i, U+0131) og `İ` (U+0130): foldes ikke av NFKC/toLowerCase, men NTFS avbilder `ı` til `I` (A-N3). Bygd med fromCodePoint, som i policy.ts. */
const DOTLESS_I = String.fromCodePoint(0x131);
const DOTTED_CAPITAL_I = String.fromCodePoint(0x130);

/** MÅ gi samme resultat som `protectionKey` i policy.ts (testet differensielt): kanonisk, kun-for-beskyttelse sti-nøkkel; `INVALID_PATH_KEY` = kan ikke normaliseres trygt. */
export function protectionKey(rawPath) {
  const folded = String(rawPath).normalize("NFKC").replaceAll(DOTLESS_I, "i").replaceAll(DOTTED_CAPITAL_I, "i");
  if (/[\p{Cc}\p{Cf}]/u.test(folded) || folded.startsWith("\"") || folded.includes(":") || folded.includes("..")) return INVALID_PATH_KEY;
  const slashed = folded.replace(/\\/g, "/");
  if (slashed.startsWith("/") || slashed.startsWith("~")) return INVALID_PATH_KEY;
  const trailingSlash = slashed.endsWith("/");
  const segments = [];
  for (const raw of slashed.split("/")) {
    const segment = raw.replace(/[. ]+$/, "");
    if (segment === "") continue;
    if (/~\d/.test(segment)) return INVALID_PATH_KEY;
    segments.push(segment);
  }
  if (segments.length === 0) return INVALID_PATH_KEY;
  return `${segments.join("/")}${trailingSlash ? "/" : ""}`.toLowerCase();
}

/** Speiler `matchesRule` i constitution.ts: en katalog-prefiks (`modules/policy/`) dekker også katalogen SELV (`modules/policy`). */
function matchesRule(rule, key) {
  const value = protectionKey(rule.value);
  if (value === INVALID_PATH_KEY) return false;
  switch (rule.kind) {
    case "prefix": return key.startsWith(value) || (value.endsWith("/") && key === value.slice(0, -1));
    case "exact": return key === value;
    case "suffix": return key.endsWith(value);
    case "basename": return key === value || key.endsWith(`/${value}`);
    default: return false;
  }
}

const protectedBy = (rules, path) => {
  const key = protectionKey(path);
  return key !== INVALID_PATH_KEY && rules.some((rule) => matchesRule(rule, key));
};

const RULE_KINDS = new Set(["prefix", "exact", "suffix", "basename"]);
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v, min, max) => typeof v === "string" && v.length >= min && v.length <= max;
/** Samme regler som skjemaets `PathRuleSchema` (`.strict()`, to felt, kjent type, verdi 1..200 tegn). */
const isValidRule = (r) => isPlainObject(r) && Object.keys(r).length === 2 && RULE_KINDS.has(r.kind) && isText(r.value, 1, 200);

const isLeapYear = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
/** Samme krav som skjemaets `z.string().datetime()`: UTC (`Z`), ekte kalenderdato (skuddår), time 0-23, minutt/sekund 0-59, valgfrie desimaler. */
export function isValidIssuedAt(value) {
  if (typeof value !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?Z$/.exec(value);
  if (m === null) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  return day >= 1 && day <= (month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]);
}

/**
 * Funn som hindrer signering (tom liste = klart). Speiler ALT kjøretiden (`buildConstitution`) avviser, pluss UTKAST-markørene: skjema (felt, typer, lengder, stiregler, `issued_at`,
 * versjon), sondene (hver beskyttet sti og katalog må dekkes av en regel), E3-handlingene, E1-allowlisten og budsjettgrensene (tak og koherens). Alle funn returneres (ikke bare det første).
 */
export function validateForSigning(manifest) {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) return ["manifest_not_an_object"];
  const problems = [];
  for (const k of Object.keys(manifest)) if (!TOP_LEVEL_KEYS.has(k)) problems.push(`unknown_top_level_key:${k}`);
  if (manifest.schema_version !== 2) problems.push("schema_version_must_be_2");
  if (!Number.isSafeInteger(manifest.version) || manifest.version < 1) problems.push("version_must_be_positive_integer");
  if (!isText(manifest.constitution_id, 1, 80)) problems.push("constitution_id_invalid");
  if (!isValidIssuedAt(manifest.issued_at)) problems.push("issued_at_invalid");
  if (!isText(manifest.issued_by, 1, 80)) problems.push("issued_by_invalid");
  else if (/^unsigned-draft/i.test(manifest.issued_by)) problems.push("draft_marker_in_issued_by");
  if (manifest.notes !== undefined) {
    if (!isText(manifest.notes, 1, 2000)) problems.push("notes_invalid");
    else if (/utkast/i.test(manifest.notes)) problems.push("draft_marker_in_notes");
  }

  // Beskyttede stier: skjema, så sondene (hver må dekkes av en gyldig regel).
  const rules = manifest.protected_paths;
  if (!Array.isArray(rules) || rules.length < 1 || rules.length > 200) problems.push("protected_paths_invalid");
  else {
    const bad = rules.map((r, i) => (isValidRule(r) ? -1 : i)).filter((i) => i >= 0);
    for (const i of bad) problems.push(`protected_path_rule_invalid:${i}`);
    if (bad.length === 0) {
      for (const probe of [...REQUIRED_PROTECTED_PROBES, ...REQUIRED_PROTECTED_DIRECTORY_PROBES]) if (!protectedBy(rules, probe)) problems.push(`unprotected:${probe}`);
    }
  }

  // E3-handlinger: skjema, så at alle påkrevde finnes.
  const actions = manifest.e3_actions;
  if (!Array.isArray(actions) || actions.length < 1 || actions.length > 50 || !actions.every((a) => isText(a, 1, 80))) problems.push("e3_actions_invalid");
  else for (const action of REQUIRED_E3_ACTIONS) if (!actions.includes(action)) problems.push(`e3_action_missing:${action}`);

  // E1-allowlisten: kun fra den hardkodede, og aldri en beskyttet sti.
  const e1 = manifest.e1_allowlist;
  if (!Array.isArray(e1) || e1.length > 20 || !e1.every((p) => isText(p, 1, 200))) problems.push("e1_allowlist_invalid");
  else {
    const protectionKnown = Array.isArray(rules) && rules.length >= 1 && rules.length <= 200 && rules.every(isValidRule);
    for (const path of e1) {
      if (!ZERO_REVIEW_ALLOWLIST.includes(path)) problems.push(`e1_not_in_hardcoded_allowlist:${path}`);
      else if (protectionKnown && protectedBy(rules, path)) problems.push(`e1_path_is_protected:${path}`);
    }
  }

  const caps = manifest.budget_caps;
  if (caps === null || typeof caps !== "object" || Array.isArray(caps)) {
    problems.push("budget_caps_missing");
    return problems;
  }
  for (const k of Object.keys(caps)) if (!(k in HARD_CEILINGS)) problems.push(`budget_cap_unknown:${k}`);
  const valid = new Set();
  for (const k of Object.keys(HARD_CEILINGS)) {
    const v = caps[k];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) problems.push(`budget_cap_invalid:${k}`);
    else {
      valid.add(k);
      if (v > HARD_CEILINGS[k]) problems.push(`budget_above_ceiling:${k}`);
    }
  }
  if (CATEGORY_KEYS.every((k) => valid.has(k)) && valid.has("max_evolution_cost_ore_per_month")) {
    if (CATEGORY_KEYS.reduce((n, k) => n + caps[k], 0) > caps.max_evolution_cost_ore_per_month) problems.push("budget_categories_exceed_total");
  }
  if (valid.has("max_deploys_per_hour") && valid.has("max_deploys_per_day") && caps.max_deploys_per_hour > caps.max_deploys_per_day) problems.push("deploys_per_hour_above_per_day");
  if (valid.has("max_owner_minutes_per_autonomous_change") && valid.has("owner_time_budget_minutes_per_week") && caps.max_owner_minutes_per_autonomous_change > caps.owner_time_budget_minutes_per_week) {
    problems.push("owner_change_minutes_above_weekly_budget");
  }
  return problems;
}

const kr = (ore) => `${Math.trunc(ore / 100)},${String(ore % 100).padStart(2, "0")}`;
const t = (minutes) => `${(minutes / 60).toFixed(1).replace(".", ",")} t`;

/** Lesbar oversikt over det eieren signerer. `digest` er SHA-256 av det kanoniske manifestet (= `Constitution.digest` i kjøretiden og i endringsregisteret). */
export function summarize(manifest) {
  const digest = createHash("sha256").update(canonicalize(manifest)).digest("hex");
  const c = manifest.budget_caps ?? {};
  const H = HARD_CEILINGS;
  const catSum = CATEGORY_KEYS.reduce((n, k) => n + (Number.isInteger(c[k]) ? c[k] : 0), 0);
  const rules = Array.isArray(manifest.protected_paths) && manifest.protected_paths.every(isValidRule) ? manifest.protected_paths : null;
  const probes = [...REQUIRED_PROTECTED_PROBES, ...REQUIRED_PROTECTED_DIRECTORY_PROBES];
  const covered = rules === null ? "?" : String(probes.filter((p) => protectedBy(rules, p)).length);
  const actions = Array.isArray(manifest.e3_actions) ? manifest.e3_actions : null;
  const lines = [
    `Konstitusjon: id ${manifest.constitution_id} · versjon ${manifest.version} · skjemaversjon ${manifest.schema_version}`,
    `issued_by: ${manifest.issued_by} (bruk en nøytral rolle-ID, aldri et personnavn - repoet er offentlig)`,
    `SHA-256 av kanonisk manifest: ${digest}`,
    `Merknad (notes): ${manifest.notes === undefined ? "ingen" : /utkast/i.test(manifest.notes) ? "finnes og inneholder UTKAST - fjern eller skriv om før signering" : "finnes"}`,
    "",
    "KOSTNADSTAK (kr pr. kalendermåned; kategoriene må summere til høyst totalen):",
    `  totalt ${kr(c.max_evolution_cost_ore_per_month)} kr (hardt tak ${kr(H.max_evolution_cost_ore_per_month)} kr)`,
    `  radar ${kr(c.max_radar_cost_ore_per_month)} · evaluering ${kr(c.max_eval_cost_ore_per_month)} · red team ${kr(c.max_redteam_cost_ore_per_month)} · shadow/canary ${kr(c.max_shadow_cost_ore_per_month)} · review ${kr(c.max_review_cost_ore_per_month)} (sum ${kr(catSum)})`,
    "",
    "EIER-TID:",
    `  ${t(c.owner_time_budget_minutes_per_week)}/uke (${c.owner_time_budget_minutes_per_week} min; hardt tak ${H.owner_time_budget_minutes_per_week} min)`,
    `  ${c.max_owner_minutes_per_autonomous_change} min pr. autonom endring (hardt tak ${H.max_owner_minutes_per_autonomous_change})`,
    "",
    "GRENSER:",
    `  auto-merger ${c.max_auto_merges_per_day}/døgn (tak ${H.max_auto_merges_per_day}) · deploys ${c.max_deploys_per_day}/døgn (tak ${H.max_deploys_per_day}) og ${c.max_deploys_per_hour}/time (tak ${H.max_deploys_per_hour}) · E2-forslag til eier ${c.max_owner_proposals_per_day}/døgn (tak ${H.max_owner_proposals_per_day})`,
    "",
    `Beskyttede stier: ${Array.isArray(manifest.protected_paths) ? manifest.protected_paths.length : "?"} regler · sonder dekket: ${covered} av ${probes.length} (${REQUIRED_PROTECTED_PROBES.length} filer + ${REQUIRED_PROTECTED_DIRECTORY_PROBES.length} kataloger)`,
    `E3-handlinger: ${actions === null ? "?" : actions.length} (påkrevd ${REQUIRED_E3_ACTIONS.length}, mangler ${actions === null ? "?" : REQUIRED_E3_ACTIONS.filter((a) => !actions.includes(a)).length}) · E1-allowlist: ${Array.isArray(manifest.e1_allowlist) ? manifest.e1_allowlist.length : "?"}`
  ];
  return { digest, lines, problems: validateForSigning(manifest) };
}

function readManifest(path) {
  if (!existsSync(path)) throw new Error(`fant ikke manifestet: ${path}`);
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Nærmeste forfedre-katalog (inkl. stien selv) som er en git-arbeidskopi (har `.git`), ellers null. Brukes til å nekte en privatnøkkel inne i et repo. */
export function enclosingGitWorktree(path) {
  let start = dirname(resolve(path));
  try {
    start = realpathSync(start); // følger en symlink-katalog til den fysiske plasseringen
  } catch {
    // katalogen finnes ikke: bruk den oppløste stien (skriving feiler uansett)
  }
  for (let current = start; ; current = dirname(current)) {
    if (existsSync(join(current, ".git"))) return current;
    if (dirname(current) === current) return null;
  }
}

const isSymlink = (path) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

function main(argv) {
  const [cmd, a, b, c] = argv;
  if (cmd === "keygen") {
    if (!a || !b) throw new Error("bruk: keygen <privat.pem> <offentlig.pem>");
    const inside = enclosingGitWorktree(a);
    if (inside !== null) throw new Error(`nekter å lage privatnøkkelen inne i en git-arbeidskopi (${inside}): velg en sti utenfor repoet, på en offline maskin`);
    if (existsSync(a) || existsSync(b) || isSymlink(a) || isSymlink(b)) throw new Error("nekter å overskrive eksisterende nøkkelfil");
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    // `wx` = opprett eksklusivt (feiler om stien finnes, også som symlink - ingen skriving gjennom en lenke og ingen kappløp); privatnøkkelen får modus 0600.
    writeFileSync(a, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
    writeFileSync(b, publicKey.export({ type: "spki", format: "pem" }), { flag: "wx" });
    console.log(`privat nøkkel: ${a} (OPPBEVAR OFFLINE)\noffentlig nøkkel: ${b}\nfingeravtrykk: ${fingerprint(readFileSync(b, "utf8"))}`);
  } else if (cmd === "summary") {
    const { lines, problems } = summarize(readManifest(a ?? DEFAULT_MANIFEST));
    console.log(lines.join("\n"));
    console.log(`\nBlokkerende funn før signering: ${problems.length === 0 ? "ingen" : problems.length}`);
    for (const p of problems) console.log(`  - ${p}`);
  } else if (cmd === "check") {
    const problems = validateForSigning(readManifest(a ?? DEFAULT_MANIFEST));
    if (problems.length === 0) console.log("klart for signering: ingen blokkerende funn");
    else {
      console.log(`IKKE klart for signering (${problems.length} funn):\n${problems.map((p) => `  - ${p}`).join("\n")}`);
      process.exitCode = 1;
    }
  } else if (cmd === "sign") {
    if (!a) throw new Error("bruk: sign <privat.pem> [manifest] [sig-ut]");
    const manifest = readManifest(b ?? DEFAULT_MANIFEST);
    const problems = validateForSigning(manifest);
    if (problems.length > 0) throw new Error(`nekter å signere (${problems.length} funn - rett dem først, se «check»/«summary»):\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    const sig = sign(null, Buffer.from(canonicalize(manifest), "utf8"), createPrivateKey(readFileSync(a, "utf8")));
    writeFileSync(c ?? DEFAULT_SIG, `${sig.toString("base64")}\n`);
    console.log(`signert ${b ?? DEFAULT_MANIFEST} -> ${c ?? DEFAULT_SIG}`);
  } else if (cmd === "fingerprint") {
    if (!a) throw new Error("bruk: fingerprint <offentlig.pem>");
    console.log(fingerprint(readFileSync(a, "utf8")));
  } else if (cmd === "verify") {
    if (!a) throw new Error("bruk: verify <offentlig.pem> [manifest] [sig]");
    const manifest = JSON.parse(readFileSync(b ?? DEFAULT_MANIFEST, "utf8"));
    const ok = verify(null, Buffer.from(canonicalize(manifest), "utf8"), createPublicKey(readFileSync(a, "utf8")),
      Buffer.from(readFileSync(c ?? DEFAULT_SIG, "utf8").trim(), "base64"));
    console.log(ok ? "OK: signaturen er gyldig" : "FEIL: signaturen er ugyldig");
    process.exitCode = ok ? 0 : 1;
  } else {
    throw new Error("kommandoer: keygen | summary | check | sign | fingerprint | verify");
  }
}

/**
 * Kjøres filen direkte (`node sign-constitution.mjs ...`)? Sammenligner FYSISKE stier (`realpathSync`): `import.meta.url` er prosent-kodet (mellomrom -> `%20`) og peker på målet av en symlink,
 * mens `process.argv[1]` er stien slik den ble gitt - en tekstsammenligning (`file://${argv[1]}`) var derfor ALLTID usann for en sti med mellomrom eller via en symlink, og verktøyet gjorde da
 * ingenting og ga exit 0 (en «klar»-melding som aldri ble sjekket, en signering som aldri skjedde).
 */
export function isDirectRun(argv1, metaUrl) {
  if (argv1 === undefined) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

if (isDirectRun(process.argv[1], import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (err) { console.error(err.message); process.exitCode = 2; }
}
