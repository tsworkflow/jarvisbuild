import { z } from "zod";
import { verifyChain, type ChangeLedgerRow } from "../change-ledger.ts";

/**
 * WP-EV0 (Evolution Masterplan v1.2 kap. 7, H2-0.9): MIGRASJONSGATE - en deterministisk tilstandsmaskin for databaseendringer. Enhver skjemaendring er ALLTID E2
 * (eier signerer hvert trinn), og går i denne rekkefølgen, hvert trinn som sin egen endring:
 *   expand -> compatible_code -> backfill -> verify -> switch -> contract
 *   1. expand: legg til kompatible felter/tabeller/indekser uten destruktiv fjerning;
 *   2. compatible_code: kode som virker mot både gammel og ny skjemaform;
 *   3. backfill: i avgrensede jobber med observerbarhet og pause-/tilbakerullingsplan;
 *   4. verify: datakvalitet, ytelse, RLS/tenant-isolasjon og backup;
 *   5. switch: kontrollert bytte av lesing/skriving (gammel vei beholdes);
 *   6. contract: destruktiv fjerning, SEPARAT E2-endring, i en ANNEN deploy enn kodebyttet, tidligst etter observasjonsvinduet (fra switch), med ferskt backup.
 * Kode-tilbakerulling er ikke data-tilbakerulling: derfor er destruktive trinn kun lov i contract, og aldri i samme deploy som et tidligere trinn.
 * Hvert trinn er sin egen ENDRING (egen `change_id`) og har en deploy-id (påkrevd fra innføring av trinnet, fix2 B-N9); kun contract krever en EGEN deploy - de andre fasene kan gå ut i samme deploy.
 *
 * REN logikk: ingenting utføres, ingen I/O. Porten avgjør kun om et trinn FÅR gå videre til eier. Tilstanden utledes av det append-only endringsregisteret
 * (`migrationStateFromLedger`), ALDRI av forslaget. Faktaene (`MigrationFacts`) må komme fra deterministisk måling (SQL-skanning, testkjøring, metrikker) - ikke fra
 * en modells påstand; et faktum som ikke er nøyaktig `true` (null, manglende, annen type, ARVET egenskap) er IKKE oppfylt. DEFERRED: selve SQL-skanneren (krever diff-innhold, EV-6/EV-8).
 *
 * FORSLAGETS PÅSTANDER (WP-EV0 fix1): i et forslag er `paths`, `data_impact`, `deploy_id` og alle `facts` forslagets egne PÅSTANDER. Porten kan kun avgjøre om påstandene
 * er konsistente med registeret og reglene, ikke om de er sanne. Den MÅ derfor KJØRES PÅ NYTT ved utførelse, mot den faktiske diffen (SQL-/stiskanning), den faktiske deployen (deploy-id fra
 * utrullingen, ikke fra forslaget) og målte fakta, før noe utføres; eieren signerer hvert trinn uansett.
 *
 * REGISTERTILSTANDEN KAN IKKE FORFALSKES AV EN FEILFORMET RAD: et fullført trinn er en `deployed`-rad i klasse E2 med eier-godkjenning bundet til commiten og en deploy-id (samme krav som
 * `assertLedgerRules` stiller til en utført E2-rad). En rad som ikke oppfyller det blir et funn (`state_inconsistent:*`) som blokkerer ALLE trinn - den forsvinner ikke stille. Kjeden
 * (`ChangeLedger.all()`, HELE og ufiltrert) hash-verifiseres FØRST når radene er hele rader; en brutt kjede gir ingen trinn. Merk: databasen selv håndhever ikke E2-godkjenning (kun TypeScript-
 * reglene i `ChangeLedger.append`), og `at` kan i dag settes av app-rollen (migrasjon 075; egen pakke SEC3) - tilstanden er derfor rådgivende for eieren, ikke en uavhengig sikkerhetsgrense.
 */
export const MIGRATION_PHASES = ["expand", "compatible_code", "backfill", "verify", "switch", "contract"] as const;
export type MigrationPhase = (typeof MIGRATION_PHASES)[number];

/** Kortest tillatte observasjonsvindu mellom «switch» og «contract» (7 døgn: dekker en full ukentlig syklus). Kode-konstant: endres kun ved en eier-gjennomgått kodeendring. */
export const MIGRATION_CONTRACT_MIN_OBSERVATION_HOURS = 168;
const HOUR_MS = 3_600_000;

/** Målte fakta om et trinn. Alle er «ukjent» (null/manglende) som standard - ukjent er aldri «oppfylt». */
export const MigrationFactsSchema = z
  .object({
    /** Fjerner/omdøper/endrer trinnet data eller skjema destruktivt? Må være `false` før contract; contract kan være `true`. Ukjent avvises i alle faser. */
    destructive: z.boolean().nullable(),
    /** expand/compatible_code: gammel kode virker fortsatt / ny kode virker mot begge skjemaformer. */
    compatible_with_both_shapes: z.boolean().nullable(),
    /** backfill: avgrenset jobb (batcher, rate, tak). */
    bounded: z.boolean().nullable(),
    /** backfill: observerbar (fremdrift, feil, varsel). */
    observability: z.boolean().nullable(),
    /** backfill: eksakt plan for pause og tilbakerulling (ikke-tom tekst). */
    pause_and_rollback_plan: z.string().max(1000).nullable(),
    /** verify: målt datakvalitet, ytelse og RLS/tenant-isolasjon. */
    data_quality_ok: z.boolean().nullable(),
    performance_ok: z.boolean().nullable(),
    rls_tenant_isolation_ok: z.boolean().nullable(),
    /** verify og contract: ferskt, verifisert backup. */
    backup_ok: z.boolean().nullable(),
    /** switch: kontrollert bytte (ikke «alt på en gang»), og gammel vei beholdt for tilbakeføring. */
    controlled: z.boolean().nullable(),
    old_path_retained: z.boolean().nullable(),
    /** contract: målt at ingen leser/skriver den gamle formen lenger. */
    old_shape_unused: z.boolean().nullable()
  })
  .partial()
  .strict();
export type MigrationFacts = z.infer<typeof MigrationFactsSchema>;
const FACT_KEYS = Object.keys(MigrationFactsSchema.shape) as Array<keyof MigrationFacts>;

/** Et FULLFØRT trinn (fra endringsregisteret). */
export interface MigrationStepRecord {
  phase: MigrationPhase;
  /** Hvert trinn er sin egen endring: id-en kan ikke gjenbrukes av et annet trinn (sammenlignes normalisert, se `migrationIdKey`). */
  change_id: string;
  /** Deployen trinnet gikk ut i. PÅKREVD (ikke-tom) for hvert trinn: et trinn uten deploy-id gjør «egen deploy» for contract vakuøs og er derfor en inkonsistent tilstand. */
  deploy_id: string | null;
  /** ISO-8601 UTC. */
  completed_at: string;
}

export interface MigrationGateState {
  migration_id: string;
  steps: readonly MigrationStepRecord[];
  /**
   * Funn gjort da tilstanden ble bygget fra registeret (`state_inconsistent:*`): en rad som ikke er E2, mangler eier-godkjenning eller en brutt hash-kjede. Blokkerer alle trinn.
   * Tom/utelatt = ingen. Et funn forsvinner ikke ved tilbakerulling av raden (en forfalskning kan ikke vaskes bort).
   */
  integrity?: readonly string[];
  /**
   * Kun for tilstand bygget av `migrationStateFromLedger`: true = hele hash-kjeden ble verifisert først; false = radene var ikke hele rader (f.eks. en filtrert liste), så kjeden ble IKKE
   * verifisert. Utelatt = tilstanden er ikke bygget fra registeret. Den som skal STOLE på tilstanden må gi `ChangeLedger.all()`.
   * FAIL-CLOSED (fix2, B-N8): alt annet enn nøyaktig `true` (eller et fravær av feltet) gir `state_inconsistent:chain_unverified` og blokkerer ALLE trinn.
   */
  chain_verified?: boolean;
}

export interface MigrationStepRequest {
  migration_id: string;
  phase: MigrationPhase;
  /** Den NYE endringen som skal utføre trinnet (ikke en tidligere trinns id). */
  change_id: string;
  /**
   * Deployen trinnet går inn i. PÅKREVD (kanonisk, ikke-tom) for ALLE faser (`deploy_id_missing`; fix2, B-N9): `null` avvises (typen tillater det kun så avvisningen kan skje med en årsak). contract krever i tillegg
   * en egen, ny deploy (de andre fasene kan dele deploy). En PÅSTAND fra forslaget: verifiser mot den faktiske utrullingen ved utførelse.
   */
  deploy_id: string | null;
  /** Nå, ISO-8601 UTC. */
  now: string;
  facts: MigrationFacts;
}

export interface MigrationStepVerdict {
  /** Trinnet kan gå videre til eier. ALDRI «utfør»: porten utfører ingenting. */
  allowed: boolean;
  /** Alltid E2: ingen fase er E0/E1, og eier signerer hvert trinn (også et avvist forslag er en E2-sak). */
  change_class: "E2";
  needs_owner: true;
  phase: MigrationPhase | null;
  /** Fasen etter dette trinnet hvis det gjennomføres (null etter contract og når trinnet er avvist). */
  next_phase: MigrationPhase | null;
  reasons: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
/** Kort, trygg tekst til feilkoder (aldri `String()` på et vilkårlig objekt: den kan kaste). */
const safeText = (v: unknown): string => (typeof v === "string" ? v : typeof v === "object" && v !== null ? "object" : String(v));

/** Usynlige tegn og kontrolltegn (kontroll-, format-, linje- og avsnittsskilletegn) hører aldri hjemme i en id. */
const ID_INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const ID_INVISIBLE_ALL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** En kanonisk id: ikke-tom tekst, ingen blanke i ytterkant og ingen usynlige tegn. Alt annet avvises (`*_not_canonical`). */
export function isCanonicalMigrationId(id: unknown): id is string {
  return typeof id === "string" && id !== "" && id === id.trim() && !ID_INVISIBLE.test(id);
}

/** Sammenligningsnøkkel for change_id/deploy_id: NFKC, uten usynlige tegn, uten blanke i ytterkant, små bokstaver. To id-er er «samme» hvis nøklene er like (`c0 `, `C0` og `ｃ0` er alle `c0`). */
export function migrationIdKey(id: string): string {
  return id.normalize("NFKC").replace(ID_INVISIBLE_ALL, "").trim().toLowerCase();
}

const ISO_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?Z$/;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isLeapYear = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
/** Streng ISO-parser: kun `YYYY-MM-DDTHH:MM:SS(.fff)Z` med ekte kalenderdato og klokkeslett (24:00, 60 s og 31. februar er ugyldige). Alt annet er NaN (ugyldig). */
function parseIso(text: unknown): number {
  const m = typeof text === "string" ? ISO_UTC.exec(text) : null;
  if (m === null) return Number.NaN;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return Number.NaN;
  if (day < 1 || day > (month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]!)) return Number.NaN;
  return Date.parse((text as string).replace(/(\.\d{3})\d+Z$/, "$1Z"));
}

/** Trinnene som ER objekter (andre er allerede meldt av `validateMigrationState`). Kaster aldri. */
function safeSteps(state: unknown): MigrationStepRecord[] {
  if (!isRecord(state) || !Array.isArray(state["steps"])) return [];
  return (state["steps"] as unknown[]).filter(isRecord) as unknown as MigrationStepRecord[];
}

/**
 * Funn i selve tilstanden (tom liste = konsistent). Kaster ALDRI: en misdannet tilstand gir `state_inconsistent:*`. Rekkefølge: id, registerfunn, antall, så pr. trinn (fase, id, deploy, tid),
 * så contract.
 */
export function validateMigrationState(state: MigrationGateState): string[] {
  const st: unknown = state;
  if (!isRecord(st)) return ["state_inconsistent:state_malformed"];
  const issues: string[] = [];
  if (typeof st["migration_id"] !== "string" || st["migration_id"].trim() === "") issues.push("state_inconsistent:migration_id_empty");
  const integrity = st["integrity"];
  if (integrity !== undefined) {
    if (!Array.isArray(integrity)) issues.push("state_inconsistent:integrity_malformed");
    else for (const entry of integrity as unknown[]) issues.push(typeof entry === "string" && entry.startsWith("state_inconsistent:") ? entry : "state_inconsistent:integrity_entry_invalid");
  }
  // WP-EV0 fix2 (B-N8): en tilstand bygget av registeret der hash-kjeden IKKE ble verifisert (delvise/filtrerte rader: `chain_verified !== true`) er ikke til å stole på - kun et fravær av feltet
  // (en håndbygd tilstand som ikke kommer fra registeret) og nøyaktig `true` er verifisert. En brutt kjede og ugyldige rader har allerede en mer presis årsak (`ledger_chain_broken`/`ledger_row_invalid`).
  const chainVerified = st["chain_verified"];
  if (chainVerified !== undefined && chainVerified !== true && !issues.some((i) => i.startsWith("state_inconsistent:ledger_chain_broken:") || i === "state_inconsistent:ledger_row_invalid")) {
    issues.push("state_inconsistent:chain_unverified");
  }
  const steps = st["steps"];
  if (!Array.isArray(steps)) {
    issues.push("state_inconsistent:steps_malformed");
    return issues;
  }
  if (steps.length > MIGRATION_PHASES.length) issues.push("state_inconsistent:too_many_steps");
  const seenChange = new Set<string>();
  let prevMs = Number.NEGATIVE_INFINITY;
  (steps as unknown[]).forEach((s, i) => {
    if (!isRecord(s)) {
      issues.push(`state_inconsistent:step_malformed:${i}`);
      return;
    }
    if (s["phase"] !== MIGRATION_PHASES[i]) issues.push(`state_inconsistent:phase_order:${i}:${safeText(s["phase"])}`);
    const changeId = s["change_id"];
    if (typeof changeId !== "string" || changeId.trim() === "") issues.push(`state_inconsistent:change_id_empty:${i}`);
    else {
      if (!isCanonicalMigrationId(changeId)) issues.push(`state_inconsistent:change_id_not_canonical:${i}`);
      const key = migrationIdKey(changeId);
      if (seenChange.has(key)) issues.push(`state_inconsistent:change_id_reused:${changeId}`);
      else seenChange.add(key);
    }
    // Hvert trinn før contract MÅ ha en deploy-id (contract har sin egen kontroll under): uten den er «egen deploy» for contract vakuøs.
    if (i < 5) {
      const deployId = s["deploy_id"];
      if (typeof deployId !== "string" || deployId.trim() === "") issues.push(`state_inconsistent:deploy_id_missing:${i}`);
      else if (!isCanonicalMigrationId(deployId)) issues.push(`state_inconsistent:deploy_id_not_canonical:${i}`);
    }
    const ms = parseIso(s["completed_at"]);
    if (Number.isNaN(ms)) issues.push(`state_inconsistent:time_invalid:${i}`);
    else {
      if (ms < prevMs) issues.push(`state_inconsistent:time_order:${i}`);
      prevMs = ms;
    }
  });
  const contract = (steps as unknown[])[5];
  if (isRecord(contract)) {
    const deployId = contract["deploy_id"];
    if (typeof deployId !== "string" || deployId.trim() === "") issues.push("state_inconsistent:contract_deploy_missing");
    else {
      if (!isCanonicalMigrationId(deployId)) issues.push("state_inconsistent:deploy_id_not_canonical:5");
      const key = migrationIdKey(deployId);
      if ((steps as unknown[]).slice(0, 5).some((s) => isRecord(s) && typeof s["deploy_id"] === "string" && migrationIdKey(s["deploy_id"]) === key)) issues.push("state_inconsistent:contract_shares_deploy");
    }
  }
  return issues;
}

/** Neste lovlige fase for en KONSISTENT tilstand (null = migrasjonen er ferdig). */
export function nextMigrationPhase(state: MigrationGateState): MigrationPhase | null {
  return MIGRATION_PHASES[safeSteps(state).length] ?? null;
}

const isTrue = (v: unknown): boolean => v === true;

/** Fakta leses KUN fra egne egenskaper (en ARVET egenskap fra en prototype oppfyller ingenting) og kun kjente nøkler. */
function ownFacts(raw: unknown): MigrationFacts {
  const out: Record<string, unknown> = {};
  if (isRecord(raw)) for (const key of FACT_KEYS) if (Object.prototype.hasOwnProperty.call(raw, key)) out[key] = raw[key];
  return out as MigrationFacts;
}

/**
 * Avgjør om et trinn FÅR gå videre til eier. Kaster ALDRI: en misdannet tilstand eller forespørsel (også en som kaster under lesing) gir `allowed: false` med `state_inconsistent:*`/
 * `request_invalid`. Alltid klasse E2 med eier. Se kontrakten øverst: forslagets `deploy_id` og fakta er påstander - porten må kjøres på nytt ved utførelse.
 */
export function evaluateMigrationStep(state: MigrationGateState, request: MigrationStepRequest): MigrationStepVerdict {
  try {
    return evaluate(state, request);
  } catch {
    return { change_class: "E2", needs_owner: true, allowed: false, phase: null, next_phase: null, reasons: ["state_inconsistent:evaluation_error"] };
  }
}

function evaluate(state: MigrationGateState, request: MigrationStepRequest): MigrationStepVerdict {
  const base = { change_class: "E2", needs_owner: true } as const;
  if (!isRecord(request)) return { ...base, allowed: false, phase: null, next_phase: null, reasons: ["request_invalid"] };
  const phaseIndex = typeof request.phase === "string" ? (MIGRATION_PHASES as readonly string[]).indexOf(request.phase) : -1;
  if (phaseIndex === -1) return { ...base, allowed: false, phase: null, next_phase: null, reasons: ["phase_unknown"] };
  const phase = MIGRATION_PHASES[phaseIndex]!;

  const reasons: string[] = [];
  const st: unknown = state;
  const stateId = isRecord(st) && typeof st["migration_id"] === "string" ? st["migration_id"] : "";
  if (stateId.trim() === "" || stateId !== request.migration_id) reasons.push("migration_id_mismatch");

  const stateIssues = validateMigrationState(state);
  reasons.push(...stateIssues);
  const steps = safeSteps(state);
  if (stateIssues.length === 0) {
    const expected = MIGRATION_PHASES[steps.length];
    if (expected === undefined) reasons.push("migration_already_complete");
    else if (phase !== expected) reasons.push(steps.some((s) => s.phase === phase) ? `phase_already_completed:${phase}` : `phase_out_of_order:expected_${expected}`);
  }

  const changeId: unknown = request.change_id;
  if (typeof changeId !== "string" || changeId.trim() === "") reasons.push("change_id_missing");
  else {
    if (!isCanonicalMigrationId(changeId)) reasons.push("change_id_not_canonical");
    const key = migrationIdKey(changeId);
    if (steps.some((s) => typeof s.change_id === "string" && migrationIdKey(s.change_id) === key)) reasons.push("change_id_reused");
  }

  const nowMs = parseIso(request.now);
  if (Number.isNaN(nowMs)) reasons.push("time_invalid");
  else {
    const last = steps[steps.length - 1];
    if (last !== undefined && nowMs < parseIso(last.completed_at)) reasons.push("clock_before_last_step");
  }

  const facts = ownFacts(request.facts);
  if (facts.destructive === undefined || facts.destructive === null) reasons.push("destructive_unknown");
  else if (facts.destructive === true && phase !== "contract") reasons.push("destructive_before_contract");

  const deployId: unknown = request.deploy_id;
  // WP-EV0 fix2 (B-N9): ALLE faser krever en kanonisk deploy-id ved innføring (contract har sin egen kontroll under: egen deploy). Tidligere ble `null` godtatt før contract, mens et FØRT trinn uten deploy-id gir en
  // permanent `state_inconsistent:deploy_id_missing:<i>` - det porten slipper gjennom skal alltid gi en konsistent tilstand (testet som egenskap).
  if (phase !== "contract") {
    if (typeof deployId !== "string" || deployId.trim() === "") reasons.push("deploy_id_missing");
    else if (!isCanonicalMigrationId(deployId)) reasons.push("deploy_id_not_canonical");
  }

  switch (phase) {
    case "expand":
      if (!isTrue(facts.compatible_with_both_shapes)) reasons.push("expand_not_compatible_with_old_code");
      break;
    case "compatible_code":
      if (!isTrue(facts.compatible_with_both_shapes)) reasons.push("compatible_code_not_compatible_with_both_shapes");
      break;
    case "backfill":
      if (!isTrue(facts.bounded)) reasons.push("backfill_not_bounded");
      if (!isTrue(facts.observability)) reasons.push("backfill_observability_missing");
      if (typeof facts.pause_and_rollback_plan !== "string" || facts.pause_and_rollback_plan.trim() === "") reasons.push("backfill_pause_rollback_plan_missing");
      break;
    case "verify":
      if (!isTrue(facts.data_quality_ok)) reasons.push("verify_data_quality_not_ok");
      if (!isTrue(facts.performance_ok)) reasons.push("verify_performance_not_ok");
      if (!isTrue(facts.rls_tenant_isolation_ok)) reasons.push("verify_rls_tenant_isolation_not_ok");
      if (!isTrue(facts.backup_ok)) reasons.push("verify_backup_not_ok");
      break;
    case "switch":
      if (!isTrue(facts.controlled)) reasons.push("switch_not_controlled");
      if (!isTrue(facts.old_path_retained)) reasons.push("switch_old_path_not_retained");
      break;
    case "contract": {
      if (!isTrue(facts.backup_ok)) reasons.push("contract_backup_not_fresh");
      if (!isTrue(facts.old_shape_unused)) reasons.push("contract_old_shape_still_in_use");
      // Egen deploy: contract kan aldri gå ut sammen med kodebyttet (eller noe annet tidligere trinn). Ikke vakuøst: hvert tidligere trinn MÅ ha en deploy-id (tilstandskontrollen over).
      if (typeof deployId !== "string" || deployId.trim() === "") reasons.push("contract_deploy_missing");
      else {
        if (!isCanonicalMigrationId(deployId)) reasons.push("deploy_id_not_canonical");
        const key = migrationIdKey(deployId);
        if (steps.some((s) => typeof s.deploy_id === "string" && migrationIdKey(s.deploy_id) === key)) reasons.push("contract_same_deploy_as_earlier_step");
      }
      // Observasjonsvinduet måles fra SWITCH (trinn 5), ikke fra et annet trinn.
      const sw = steps[4];
      if (sw !== undefined && !Number.isNaN(nowMs)) {
        const switchMs = parseIso(sw.completed_at);
        if (!Number.isNaN(switchMs)) {
          const hours = Math.max(0, (nowMs - switchMs) / HOUR_MS);
          if (hours < MIGRATION_CONTRACT_MIN_OBSERVATION_HOURS) reasons.push(`contract_observation_window_open:${Math.floor(hours)}/${MIGRATION_CONTRACT_MIN_OBSERVATION_HOURS}`);
        }
      }
      break;
    }
  }

  const allowed = reasons.length === 0;
  return { ...base, allowed, phase, next_phase: allowed ? (MIGRATION_PHASES[phaseIndex + 1] ?? null) : null, reasons };
}

/** Trinnet slik det er skrevet i endringsregisterets evidens (`evidence.migration`). */
const LedgerMigrationEvidenceSchema = z
  .object({
    migration: z.object({ migration_id: z.string().min(1), phase: z.enum(MIGRATION_PHASES), deploy_id: z.string().min(1).nullable().optional() })
  })
  .passthrough();

/**
 * Radene `migrationStateFromLedger` trenger. Gi HELE rader (`ChangeLedger.all()`, hele og ufiltrert kjede) så hash-kjeden kan verifiseres; en rad uten hash-feltene (en filtrert/forkortet
 * liste) gir en tilstand med `chain_verified: false`.
 */
export type MigrationLedgerRow = Pick<ChangeLedgerRow, "seq" | "change_id" | "change_class" | "decision" | "head_sha" | "evidence" | "at_text"> & Partial<ChangeLedgerRow>;

const isFullLedgerRow = (row: MigrationLedgerRow): row is ChangeLedgerRow =>
  typeof row.prev_hash === "string" && typeof row.entry_hash === "string" && typeof row.constitution_digest === "string" && typeof row.subject === "string" &&
  Array.isArray(row.paths) && typeof row.branch === "string" && typeof row.recorded_by === "string";

/** Eier-godkjenning bundet til commiten (speiler `assertLedgerRules` for en utført E2-rad; kun en blank godkjenner er strengere): `approved_by` ikke-tom og `approved_head_sha === head_sha`. */
function hasOwnerApproval(evidence: Record<string, unknown>, headSha: string | null): boolean {
  const by = evidence["approved_by"];
  return typeof headSha === "string" && headSha !== "" && typeof by === "string" && by.trim() !== "" && evidence["approved_head_sha"] === headSha;
}

/**
 * Bygger migrasjonens tilstand fra endringsregisteret (aldri fra et forslag). Et fullført trinn er en `deployed`-rad med `evidence.migration` for denne id-en, i klasse E2, med
 * eier-godkjenning bundet til commiten (ellers `state_inconsistent:step_not_e2:<seq>` / `step_approval_missing:<seq>` i `integrity`) og en deploy-id (ellers `deploy_id_missing` fra
 * `validateMigrationState`). `merged`, `approved` og alle andre beslutninger er IKKE fullførte trinn; en `rolled_back`-rad fjerner trinnet med samme `change_id` (normalisert), men
 * aldri funnene. Rader sorteres tallmessig på `seq`. Er radene hele rader, hash-verifiseres kjeden FØRST: en brutt kjede gir ingen trinn og `state_inconsistent:ledger_chain_broken:<seq>`.
 * Rader for andre migrasjoner og rader med ugyldig/manglende migrasjonsevidens ignoreres.
 */
export function migrationStateFromLedger(rows: readonly MigrationLedgerRow[], migrationId: string): MigrationGateState {
  // En rad som ikke har de feltene tilstanden bygges av (f.eks. ikke-numerisk `seq`, evidens som ikke er tekst) kan ikke tolkes: fail-closed, aldri et kast og aldri en stille hopping over.
  const usable = (row: unknown): boolean =>
    isRecord(row) && typeof row["seq"] === "string" && /^\d+$/.test(row["seq"]) && typeof row["change_id"] === "string" && typeof row["decision"] === "string" && typeof row["evidence"] === "string";
  if (!Array.isArray(rows) || !(rows as readonly unknown[]).every(usable)) {
    return { migration_id: migrationId, steps: [], integrity: ["state_inconsistent:ledger_row_invalid"], chain_verified: false };
  }
  const sorted = [...rows].sort((a, b) => {
    const x = BigInt(a.seq);
    const y = BigInt(b.seq);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const chainChecked = sorted.every(isFullLedgerRow);
  if (chainChecked) {
    const chain = verifyChain(sorted as ChangeLedgerRow[]);
    if (!chain.ok) return { migration_id: migrationId, steps: [], integrity: [`state_inconsistent:ledger_chain_broken:${chain.broken_seq ?? "ukjent"}`], chain_verified: false };
  }
  let steps: MigrationStepRecord[] = [];
  const integrity: string[] = [];
  for (const row of sorted) {
    if (row.decision === "rolled_back") {
      const key = migrationIdKey(row.change_id);
      steps = steps.filter((s) => migrationIdKey(s.change_id) !== key);
      continue;
    }
    if (row.decision !== "deployed") continue;
    let parsed: z.SafeParseReturnType<unknown, z.infer<typeof LedgerMigrationEvidenceSchema>>;
    try {
      parsed = LedgerMigrationEvidenceSchema.safeParse(JSON.parse(row.evidence));
    } catch {
      continue;
    }
    if (!parsed.success || parsed.data.migration.migration_id !== migrationId) continue;
    if (row.change_class !== "E2") integrity.push(`state_inconsistent:step_not_e2:${row.seq}`);
    if (!hasOwnerApproval(parsed.data, row.head_sha)) integrity.push(`state_inconsistent:step_approval_missing:${row.seq}`);
    const ms = parseIso(row.at_text);
    steps.push({
      phase: parsed.data.migration.phase,
      change_id: row.change_id,
      deploy_id: parsed.data.migration.deploy_id ?? null,
      completed_at: Number.isNaN(ms) ? row.at_text : new Date(ms).toISOString()
    });
  }
  return { migration_id: migrationId, steps, ...(integrity.length > 0 ? { integrity } : {}), chain_verified: chainChecked };
}
