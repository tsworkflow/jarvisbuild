/**
 * WP-AUTH2a (JARVIS-014): deterministisk behandling av klasse C - «utfør autonomt, men med bevis». Klasse C har ingen godkjenningsport (CLAUDE.md regel 11: A-D styrer HVORDAN en handling utføres, aldri OM eieren har
 * kapabiliteten); i stedet håndhever gatewayen en fast kjede i kode, aldri i en prompt og aldri med en modell i beslutningene:
 *
 *   1. mål-/kapabilitetsbevis: ren validering av parametrene (`adapter.validate`, ingen I/O);
 *   2. preflight: fersk tilstandslesing via EKSISTERENDE lese-handlinger i samme connector + en deterministisk vurdering (`adapter.before.judge`);
 *   3. FØR-snapshot (normalisert, hvitelistet, sladdet);
 *   4. utførelsen (uendret - transporten og ledgeren er de samme som før);
 *   5. ETTER-readback via samme lese-handlinger, ETTER-snapshot;
 *   6. deterministisk diff mot FORVENTET diff (`adapter.expect`): uventede endringer og brudd er `mismatch`, en readback som ikke lot seg lese er `unverified`;
 *   7. rollback-plan (kompenserende handling eller manuell prosedyre) registrert med en stabil referanse (`rollback_ref`) - planen UTFØRES aldri av pipelinen;
 *   8. forsterket audit: ett `class_c`-objekt i revisjonsraden (modus, preflight, før/etter, diff, forventning, verdikt, rollback, `request_digest`-feltet).
 *
 * MODUS (`JARVIS_CLASS_C_PIPELINE`): `off` (standard) = pipelinen finnes ikke og gatewayen er byte-lik main. `observe` = alt kjøres og registreres, men pipelinen selv blokkerer ingenting og endrer ingen status («ville blokkert» står i audit).
 * UNNTAK (også i `observe`): eierens LEVENDE kontroller (global pause, frys, tilbakekalt credential) sjekkes på nytt rett før leverandørkallet og kan avslå kallet - det er eierens overstyring, ikke pipelinens (se `ToolGateway` og runbook §3/§4).
 * `enforce` = et preflight-avslag blokkerer FØR noe reserveres/utføres, og en etterkontroll som ikke bekrefter forventet diff gir `unverified` (aldri suksess; ledger-raden kan ikke retry-es med samme nøkkel).
 *
 * FAIL-LUKKET: en lesing som feiler, tidsavbrytes eller mangler, en adapter som kaster og et uleselig svar er aldri «greit». Under `enforce` blokkerer de (preflight) eller gir `unverified` (etterkontroll); under `observe` registreres de.
 * UKJENT UTFALL er `unverified`/UKJENT, aldri FAILED; ingen automatisk retry av bivirkninger (pipelinen gjør kun LESINGER, og selve mutasjonen kjøres av gatewayen akkurat én gang).
 *
 * EIER-OVERSTYRING er uendret og kommer FØRST: global pause, frys og tilbakekalt credential avgjøres av gatewayen/policyen før pipelinen starter og sjekkes på nytt rett før utførelsen (se `ToolGateway`). Pipelinen er aldri en ny barriere
 * for eierens egne kontrollhandlinger: adaptere for kill switch, selvgjenoppretting og `owner_controls`-/«pause/frys/tilbakekall»-handlinger NEKTES ved oppsett (`class_c_adapter_forbidden`), og `begin()` gir aldri en kjøring for dem.
 *
 * LEVERANDØRFAKTA: adaptere bruker KUN felt som EKSISTERENDE lese-handlinger allerede returnerer (se transportene). Det som ikke kan leses (f.eks. verdien til en hemmelig variabel) står i `unobservable` og påstås aldri.
 */
import { createHash } from "node:crypto";
import type { JsonValue } from "@jarvis/contracts";
import { isSelfRecoveryAction } from "@jarvis/policy";
import { abortableSleep } from "./call-signal.ts";
import { isClassDExempt, isNotFoundError } from "./class-d-pipeline.ts";
import type { ToolDefinition } from "./gateway.ts";
import { redactVendorText } from "./vendor-text.ts";

export type ClassCMode = "off" | "observe" | "enforce";
export const CLASS_C_PIPELINE_FLAG = "JARVIS_CLASS_C_PIPELINE";
/** Øvre frist for én lesing i pipelinen (gatewayen bruker `min(timeout_ms, dette)`); en hengende lesing skal aldri holde en mutasjon for alltid. */
export const CLASS_C_READ_TIMEOUT_MS = 10_000;
/** A-I7: totalfrist for ALLE lesinger i én fase (preflight eller etterkontroll). Er den brukt opp, startes ingen flere lesinger i fasen (de regnes som tidsavbrutt). */
export const CLASS_C_TOTAL_READ_BUDGET_MS = 30_000;
/** B-L7: ventetid før det ene readback-forsøket på nytt (lesinger rett etter en skriving kan gi «ikke funnet» ved forsinket replikering). */
export const CLASS_C_READBACK_RETRY_DELAY_MS = 500;
/** A-L1: øvre grense (tegn JSON) for ett før-/etter-snapshot i ledgeren; over den kuttes det (`truncated: true`). */
export const CLASS_C_SNAPSHOT_MAX_CHARS = 65_536;
const READ_BUDGET_EXCEEDED = "read_budget_exceeded";

/**
 * `off` ved manglende/tom verdi (flagg AV er standard). Konvensjonen for flerverdige modus-flagg på main er trim + små bokstaver (`JARVIS_MODEL_ADVISOR`, `JARVIS_KNOWLEDGE_ENTITY_LLM`, `JARVIS_POLICY_AUDIT_SINK`,
 * `JARVIS_TOOL_CALL_ABORT`); streng `===` gjelder kun boolske `on`-flagg. `invalid` er sann for en ikke-tom verdi som ikke er off/observe/enforce, og tolkes da som `off` (aldri en gjetning mot enforce):
 * oppstarten melder en slik skrivefeil høyt (`class_c_pipeline_mode_invalid`).
 */
export function parseClassCMode(raw: string | undefined | null): { mode: ClassCMode; invalid: boolean } {
  if (raw === undefined || raw === null) return { mode: "off", invalid: false };
  const value = raw.trim().toLowerCase();
  if (value === "" || value === "off") return { mode: "off", invalid: false };
  if (value === "observe" || value === "enforce") return { mode: value, invalid: false };
  return { mode: "off", invalid: true };
}

type JsonObject = Record<string, JsonValue>;

/** En lesing som pipelinen kjører via transporten (alltid en EKSISTERENDE lese-handling). `optional`: en feilet lesing blokkerer ikke og er ikke «uverifisert» (kun opplysende). */
export interface ClassCRead {
  id: string;
  action: string;
  parameters: Record<string, JsonValue>;
  optional?: boolean;
}

export type ClassCReadResult =
  | { ok: true; data: JsonValue | null; external_id: string | null }
  | { ok: false; error: string; timed_out: boolean; not_found: boolean };
export type ClassCReads = Readonly<Record<string, ClassCReadResult>>;

/** Gatewayens lesefunksjon: kaller transporten med SAMME credential/kontekst som mutasjonen og med en frist (kontrakt: kaster ved feil/tidsavbrudd, aldri henger). */
export type ClassCReadFn = (action: string, parameters: Record<string, JsonValue>) => Promise<{ external_id?: string; data?: JsonValue }>;

export interface ClassCMutation { external_id: string | null; data: JsonValue | null }

/** `state` sammenlignes (diff + forventninger); `context` er kun bevis (aldri sammenlignet). Nøkler i `state` er `[A-Za-z0-9_-]+` (stier skilles med punktum). */
export interface ClassCSnapshot { state: JsonObject; context: JsonObject }

export type ClassCExpectation =
  | { path: string; op: "equals"; value: JsonValue }
  | { path: string; op: "unchanged" }
  | { path: string; op: "changed" }
  | { path: string; op: "present" }
  | { path: string; op: "absent" }
  /** Effekten på `path` kan ikke observeres med eksisterende lesinger (i denne tilstanden): verdiktet kan aldri bli `verified` - det blir `unverified` (aldri en stille suksess), med `reason` i audit. */
  | { path: string; op: "unobservable"; reason: string };

export interface ClassCRollbackStep { tool_id: string; action: string; parameters: Record<string, JsonValue> }
export interface ClassCRollbackDraft {
  /** `compensating_action` = trinnene kan utføres via registrerte verktøy; `manual` = prosedyre i `note`; `none` = ingenting ble endret. */
  kind: "compensating_action" | "manual" | "none";
  steps: ClassCRollbackStep[];
  note: string;
}

export interface ClassCAdapter {
  /** `tool_id.action`. */
  readonly key: string;
  /** Mål-/kapabilitetsbevis: ren validering uten I/O. `null` = gyldig, ellers en kort, stabil årsakskode. */
  validate(parameters: Record<string, JsonValue>): string | null;
  readonly before: {
    reads(parameters: Record<string, JsonValue>): ClassCRead[];
    /** Deterministisk vurdering av den ferske tilstanden. Kalles kun når alle ikke-valgfrie lesinger lyktes. `block` = årsakskode som blokkerer (enforce), `warnings` blokkerer aldri. */
    judge(parameters: Record<string, JsonValue>, reads: ClassCReads): { block: string | null; warnings?: string[] };
    snapshot(parameters: Record<string, JsonValue>, reads: ClassCReads): ClassCSnapshot;
  };
  readonly after: {
    /** `null` = handlingen kan ikke leses tilbake (gir `unverified`). Kan bruke mutasjonsresultatet (f.eks. ID-en til det opprettede). */
    reads(parameters: Record<string, JsonValue>, mutation: ClassCMutation, before: ClassCSnapshot): ClassCRead[] | null;
    snapshot(parameters: Record<string, JsonValue>, mutation: ClassCMutation, reads: ClassCReads, before: ClassCSnapshot): ClassCSnapshot;
  };
  /** FORVENTET diff: det som MÅ stemme i etter-tilstanden (og hva som ikke skal ha endret seg). */
  expect(parameters: Record<string, JsonValue>, mutation: ClassCMutation, before: ClassCSnapshot): ClassCExpectation[];
  /** `state`-stier som kan endre seg uten å være en uventet endring (flyktige leverandørfelt). */
  readonly tolerated?: readonly string[];
  /** Felt som ikke kan leses med eksisterende lese-handlinger: registreres i audit, påstås aldri. */
  readonly unobservable?: readonly string[];
  /** Kompenserende handling/prosedyre. Pipelinen utfører den ALDRI. */
  rollback(parameters: Record<string, JsonValue>, mutation: ClassCMutation, before: ClassCSnapshot, after: ClassCSnapshot | null): ClassCRollbackDraft;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rene hjelpere: kanonisk JSON, sanering, diff og forventninger
// ---------------------------------------------------------------------------------------------------------------------

/** Kanonisk JSON (sorterte nøkler) - to verdier er like hvis og bare hvis strengene er like. `undefined` regnes som `null`. */
export function canonicalJson(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return "null";
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((value as JsonObject)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const SECRET_KEY_NAME = /(token|secret|passw(?:or)?d|credential|authorization|api[_-]?key|private[_-]?key|cookie)/i;
const MAX_STRING = 200;
const MAX_DEPTH = 5;
const MAX_ENTRIES = 40;
const STATE_KEY = /^[A-Za-z0-9_-]{1,64}$/;
/** Nøkkelen som aldri kan være en datanøkkel: `obj["__proto__"] = ...` setter prototypen i stedet for å lage en egenskap (forurensning/stille tap). */
const PROTO_KEY = "__proto__";

// A-L4: kontrolltegn (utenom tab/linjeskift/CR, som kollapses som blanke) og løse surrogater fjernes FØR skanning og lagring. En NUL (U+0000) eller et løst surrogat i en JSONB-streng avvises av Postgres, og en slik avvisning
// ved reservasjons-INSERT ville gitt et unntak uten ledger- og audit-rad. `\x`-former brukes bevisst (skrivekanalen dekoder `\u`-former i kildefiler).
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x08\x0e-\x1f\x7f]/g;
const HIGH = `${String.fromCharCode(0xd800)}-${String.fromCharCode(0xdbff)}`;
const LOW = `${String.fromCharCode(0xdc00)}-${String.fromCharCode(0xdfff)}`;
const LONE_SURROGATE = new RegExp(`[${HIGH}](?![${LOW}])|(?<![${HIGH}])[${LOW}]`, "g");

/** Lagringsklar tekst: kontrolltegn og løse surrogater fjernet, hemmeligheter sladdet (felles skanner), blanke kollapset, kuttet til `max`. */
function storableText(text: string, max: number): string {
  return redactVendorText(text.replace(CONTROL_CHARS, "").replace(LONE_SURROGATE, ""), max);
}

/**
 * Sladder bevis FØR det lagres (ledger, audit): strenger går gjennom den felles hemmelighetsskanneren (`redactVendorText`: skann, kollaps blanke, kutt), nøkler som ser ut som hemmelighetsnavn får verdien
 * erstattet, og dybde/bredde/lengde er begrenset. `lossless` er sann KUN hvis ingenting ble endret (sladdet, kuttet, kollapset, kontrolltegn fjernet) - brukes til å avgjøre om en rollback-plan kan gjenskapes
 * ordrett fra den lagrede kopien. Sammenligninger (diff/forventninger) gjøres ALLTID på de rå verdiene; kun det som lagres er sladdet.
 */
export function sanitizeEvidence(value: JsonValue | undefined, depth = 0): { value: JsonValue; lossless: boolean } {
  if (value === undefined || value === null) return { value: null, lossless: true };
  if (typeof value === "string") {
    const clean = storableText(value, MAX_STRING);
    return { value: clean, lossless: clean === value };
  }
  if (typeof value !== "object") return { value, lossless: true };
  if (depth >= MAX_DEPTH) return { value: "[TRUNCATED:depth]", lossless: false };
  let lossless = true;
  if (Array.isArray(value)) {
    if (value.length > MAX_ENTRIES) lossless = false;
    const items = value.slice(0, MAX_ENTRIES).map((item) => {
      const inner = sanitizeEvidence(item, depth + 1);
      if (!inner.lossless) lossless = false;
      return inner.value;
    });
    return { value: items, lossless };
  }
  const out: JsonObject = {};
  const entries = Object.entries(value);
  if (entries.length > MAX_ENTRIES) lossless = false;
  for (const [rawKey, inner] of entries.slice(0, MAX_ENTRIES)) {
    // `__proto__` byttes ut (aldri satt som egenskap: det ville satt prototypen og latt nøkkelen forsvinne stille); beviset er da tapsmerket.
    const key = rawKey === PROTO_KEY ? "[proto_key]" : storableText(rawKey, 80);
    if (key !== rawKey) lossless = false;
    if (SECRET_KEY_NAME.test(rawKey)) {
      out[key] = "[REDACTED:secret_key_name]";
      lossless = false;
      continue;
    }
    const cleaned = sanitizeEvidence(inner, depth + 1);
    if (!cleaned.lossless) lossless = false;
    out[key] = cleaned.value;
  }
  return { value: out, lossless };
}

/**
 * Verdien på en punktum-skilt sti i et `state`-objekt (`undefined` hvis stien ikke finnes). KUN egne egenskaper følges (`Object.hasOwn`: ikke `constructor`, `toString` eller `__proto__` fra prototypen), og matriser
 * traverseres ALDRI (en sti inn i en matrise, også `length`, finnes ikke: matriser er blader som sammenlignes som helhet).
 */
function getAt(state: JsonObject, path: string): JsonValue | undefined {
  let current: JsonValue | undefined = state;
  for (const part of path.split(".")) {
    if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
    if (!Object.hasOwn(current, part)) return undefined;
    current = (current as JsonObject)[part];
  }
  return current;
}

function assertStateKeys(value: JsonValue, path = ""): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    if (!STATE_KEY.test(key) || key === PROTO_KEY) throw new Error(`class_c_state_key_invalid:${path}${key}`.slice(0, 80));
    assertStateKeys(inner, `${path}${key}.`);
  }
}

function assertPath(path: string): void {
  if (path.length === 0 || !path.split(".").every((part) => STATE_KEY.test(part) && part !== PROTO_KEY)) throw new Error(`class_c_path_invalid:${path}`.slice(0, 80));
}

/** Flater et `state`-objekt til blad-stier (objekter går i dybden, matriser og primitiver er blader). */
function flatten(value: JsonValue | undefined, prefix: string, out: Map<string, JsonValue>): void {
  if (value !== null && value !== undefined && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length > 0) {
      for (const [key, inner] of entries) flatten(inner, prefix === "" ? key : `${prefix}.${key}`, out);
      return;
    }
  }
  if (prefix !== "") out.set(prefix, value ?? null);
}

export interface ClassCDiffEntry { path: string; before: JsonValue; after: JsonValue }

/** Deterministisk diff mellom to `state`-objekter: alle blad-stier der verdiene er ulike (manglende = `null`). Sortert på sti. */
export function diffStates(before: JsonObject, after: JsonObject): ClassCDiffEntry[] {
  const a = new Map<string, JsonValue>();
  const b = new Map<string, JsonValue>();
  flatten(before, "", a);
  flatten(after, "", b);
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
  const out: ClassCDiffEntry[] = [];
  for (const path of paths) {
    const x = a.get(path) ?? null;
    const y = b.get(path) ?? null;
    if (canonicalJson(x) !== canonicalJson(y)) out.push({ path, before: x, after: y });
  }
  return out;
}

export interface ClassCViolation { path: string; rule: string; expected?: JsonValue; actual?: JsonValue }

/** Er forventningen oppfylt? `null` = ja, ellers bruddet. Ren funksjon av før-/etter-tilstanden. */
export function evaluateExpectation(expectation: ClassCExpectation, before: JsonObject, after: JsonObject): ClassCViolation | null {
  const was = getAt(before, expectation.path) ?? null;
  const now = getAt(after, expectation.path) ?? null;
  switch (expectation.op) {
    case "equals":
      return canonicalJson(now) === canonicalJson(expectation.value) ? null : { path: expectation.path, rule: "expected_equals", expected: expectation.value, actual: now };
    case "unchanged":
      return canonicalJson(was) === canonicalJson(now) ? null : { path: expectation.path, rule: "expected_unchanged", expected: was, actual: now };
    case "changed":
      return canonicalJson(was) !== canonicalJson(now) ? null : { path: expectation.path, rule: "expected_changed", actual: now };
    case "present":
      return now !== null ? null : { path: expectation.path, rule: "expected_present" };
    case "absent":
      return now === null ? null : { path: expectation.path, rule: "expected_absent", actual: now };
    case "unobservable":
      return { path: expectation.path, rule: "unobservable", expected: expectation.reason };
  }
}

/** En diff-sti er DEKKET hvis en forventning eller en tolerert sti er stien selv eller en forelder. */
function covered(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => path === root || path.startsWith(`${root}.`));
}

function reasonCode(raw: string, max = 60): string {
  return raw.replace(/[^A-Za-z0-9_:.-]/g, "_").slice(0, max);
}

/** N-1: den faste koden for en kastet verdi som ikke lar seg lese (kast under lesing eller koersjon). Ren kode, aldri tekst fra selve verdien. */
const UNREADABLE_ERROR = "unreadable_error";

/**
 * N-1: TEKSTEN i en kastet verdi. TOTAL: kaster aldri, uansett hva som ble kastet (`Object.create(null)`, en `Error` med ikke-streng `message`, en getter, `toString` eller Proxy-felle som kaster, symbol, BigInt, `null`, `undefined`).
 * En `Error` med streng-`message` gir meldingen (uendret fra før); alt annet går gjennom `String()`. Lar verdien seg ikke lese, er svaret den faste koden `UNREADABLE_ERROR`: teksten i feilen som selve lesingen kaster
 * brukes ALDRI (den kommer fra en verdi vi ikke kan stole på og kan inneholde hva som helst). Både `errorCode` og lesefeilene i `runReads` bruker denne, så ingen `catch`-gren kan kaste ut av `preflight()`/`verify()`.
 */
function thrownText(err: unknown): string {
  try {
    if (err instanceof Error) {
      const message: unknown = err.message;
      if (typeof message === "string") return message;
    }
    return String(err);
  } catch {
    return UNREADABLE_ERROR;
  }
}

/**
 * Feilkode fra en leverandør- eller adapterfeil. Teksten SKANNES FØR tegnsettfilteret (`redactVendorText`): `reasonCode` gjør blanke til «_», og «_» er et ordtegn som knuser `\b`-forankringen i hemmelighetsmønstrene
 * (`token ghp_...` -> `token_ghp_...` slapp gjennom usladdet). Uten dette kunne en leverandørfeil som siterer et token havne i leseloggen, i `reason` til kalleren og i audit.
 * N-1: TOTAL (se `thrownText`): en kastet verdi gir alltid en kodet streng (`[A-Za-z0-9_:.-]`), aldri et kast. Et kast her etter en utført mutasjon ville latt ledger-raden stå som `reserved` uten audit-rad (samme skadeklasse som A-F2).
 */
function errorCode(err: unknown): string {
  try {
    return reasonCode(redactVendorText(thrownText(err), 160));
  } catch {
    return UNREADABLE_ERROR;
  }
}

/**
 * B-L5: avtrykk (SHA-256, 12 hex) og lengde av en fritekst (PR-tittel, filnavn) til append-only bevis i stedet for selve teksten. Tekster sammenlignes i minnet FØR avtrykket lages (aldri på avtrykket alene
 * for noe annet enn likhet); revisjonsraden kan ikke slettes, så fritekst som kan være personopplysninger hører ikke hjemme der (prosjektprinsipp: hash/ingen fritekst i audit).
 */
export function textFingerprint(text: string): { sha256_12: string; length: number } {
  return { sha256_12: createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12), length: text.length };
}

const MAX_JSON_DEPTH = 12;
const MAX_JSON_NODES = 20_000;

/** Er `value` ren JSON med endelig dybde (sykler og for dype/brede strukturer er ikke JSON), kun endelige tall, og vanlige objekter? Uten kast; begrenser både dybde og antall noder. */
function isBoundedJson(value: unknown, depth = 0, budget: { nodes: number } = { nodes: 0 }): boolean {
  budget.nodes += 1;
  if (budget.nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isBoundedJson(item, depth + 1, budget));
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value) as unknown;
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(value as Record<string, unknown>).every((item) => isBoundedJson(item, depth + 1, budget));
  }
  return false;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

class RollbackInvalid extends Error {
  constructor(readonly code: string) {
    super(`rollback_invalid:${code}`);
  }
}

/** N-1: stabil kode for en kastet verdi fra `rollback()`. TOTAL: `instanceof` på en Proxy med `getPrototypeOf`-felle kaster, og et kast i `catch`-grenen til `buildRollback` ville kastet ut av `verify()` etter en utført mutasjon. */
function rollbackInvalidCode(err: unknown): string {
  try {
    return err instanceof RollbackInvalid ? err.code : "threw";
  } catch {
    return "threw";
  }
}

/**
 * A-F2: en adapters `rollback()` er UTVIDELSESKODE og kan returnere hva som helst (uten `steps`, `null`, en syklisk struktur). Planen valideres STRUKTURELT før den brukes; en ugyldig plan kaster `RollbackInvalid` med en
 * stabil kode, og kalleren (`buildRollback`) gjør det til en manuell plan + `unverified:rollback_invalid` - aldri et kast ut av `verify()`.
 */
function validateRollbackDraft(value: unknown): ClassCRollbackDraft {
  if (!isPlainObject(value)) throw new RollbackInvalid("not_object");
  if (value["kind"] !== "compensating_action" && value["kind"] !== "manual" && value["kind"] !== "none") throw new RollbackInvalid("kind_invalid");
  const steps = value["steps"];
  if (!Array.isArray(steps)) throw new RollbackInvalid("steps_invalid");
  for (const step of steps) {
    if (!isPlainObject(step) || typeof step["tool_id"] !== "string" || step["tool_id"] === "" || typeof step["action"] !== "string" || step["action"] === "" || !isPlainObject(step["parameters"])) throw new RollbackInvalid("step_invalid");
  }
  if (typeof value["note"] !== "string") throw new RollbackInvalid("note_invalid");
  if (!isBoundedJson(steps)) throw new RollbackInvalid("not_json");
  return value as unknown as ClassCRollbackDraft;
}

/** Fast manuell plan når selve planen ikke kunne beregnes eller var ugyldig (uten verdier fra adapteren). */
const UNCOMPUTABLE_PLAN: ClassCRollbackDraft = { kind: "manual", steps: [], note: "Rollback-planen kunne ikke beregnes; undersøk leverandørens historikk." };

function jsonSize(value: unknown): number {
  return JSON.stringify(value).length;
}

/** Flate blad-stier (til kuttede snapshots): begrenset antall og lengde; stiene er alltid `[A-Za-z0-9_.-]` (state-nøklene er validert). */
function leafPaths(state: JsonObject, limit = 200): string[] {
  const map = new Map<string, JsonValue>();
  flatten(state, "", map);
  return [...map.keys()].slice(0, limit).map((path) => path.slice(0, 200));
}

/**
 * A-L1: ledger-snapshotet (`{state, context}`, sladdet) har et tak (`CLASS_C_SNAPSHOT_MAX_CHARS`). Over taket: kontekst fjernes (`truncated: true`), og er selv tilstanden for stor, beholdes kun blad-stiene.
 * Selve rollback-planen og diffen beregnes alltid fra de rå verdiene, så kuttet påvirker aldri verdiktet.
 */
function snapshotJson(raw: ClassCSnapshot): JsonValue {
  const full = sanitizeEvidence({ state: raw.state, context: raw.context }).value;
  if (jsonSize(full) <= CLASS_C_SNAPSHOT_MAX_CHARS) return full;
  const stateOnly: JsonValue = { ...(sanitizeEvidence({ state: raw.state }).value as JsonObject), truncated: true };
  if (jsonSize(stateOnly) <= CLASS_C_SNAPSHOT_MAX_CHARS) return stateOnly;
  return { truncated: true, paths: leafPaths(raw.state) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Kjøringen (én per verktøykall)
// ---------------------------------------------------------------------------------------------------------------------

export type ClassCVerdict = "not_run" | "verified" | "mismatch" | "unverified";

export interface ClassCRollbackPlan extends ClassCRollbackDraft {
  /** Stabil referanse (`crb-` + 16 hex av SHA-256 over kanonisk plan) - samme plan gir samme referanse. */
  ref: string;
  /** Sann KUN hvis planen i audit er identisk med den rå planen (ingenting sladdet/kuttet). Ellers må verdier hentes fra leverandørens historikk. */
  complete: boolean;
  /** Per trinn: finnes verktøyet i denne gatewayens register (dvs. kan trinnet utføres her)? */
  registered: boolean[];
  /** `null` = en gyldig plan fra adapteren (eller bevisst manuell uten før-tilstand). Ellers den stabile koden for hvorfor planen var ugyldig (`rollback_invalid`): da er planen en fast manuell prosedyre og etterkontrollen `unverified`. */
  invalid: string | null;
}

export interface ClassCPreflightResult {
  /** Avslagsårsak (kun `enforce`); `null` = fortsett. Alltid `null` under `observe`. */
  block: string | null;
  /** Sladdet før-snapshot for ledgeren, eller `null`. */
  beforeState: JsonValue | null;
}

export interface ClassCVerifyResult {
  /** `postcondition_*`-årsak som gjør raden `unverified` (kun `enforce`); `null` = verifisert eller `observe`. */
  postconditionReason: string | null;
  /** Sladdet etter-snapshot for ledgeren, eller `null`. */
  afterState: JsonValue | null;
}

/** Én lesing i leseloggen (audit): `retried` er satt når dette er svaret på det ene readback-forsøket på nytt (B-L7). */
interface ReadLogEntry { id: string; action: string; ok: boolean; error?: string; retried?: true }

interface PreflightRecord {
  outcome: "passed" | "blocked" | "would_block" | "skipped";
  reason: string | null;
  warnings: string[];
  reads: ReadLogEntry[];
}

export interface ClassCRunExtras {
  /** `request_digest` fra WP-T1 når det finnes (koblet via FELT, ikke via kodeavhengighet): sendes videre uendret til audit. */
  requestDigest?: string | null;
  /** Finnes `tool_id.action` i gatewayens register? Brukes til å merke rollback-trinn som utførbare. */
  isRegistered?: (toolId: string, action: string) => boolean;
  /** A-I7: totalfrist (ms) for alle lesinger i én fase. Settes av `ClassCPipeline.begin` fra pipelinens valgmuligheter. */
  totalReadBudgetMs?: number;
  /** B-L7: ventetid (ms) før det ene readback-forsøket på nytt. Settes av `ClassCPipeline.begin`. */
  readbackRetryDelayMs?: number;
  /** Injiserbar klokke og søvn (tester). Standard: `Date.now` og `setTimeout`. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Ventetiden før readback-retryen er AVBRYTBAR (WP-K, JARVIS-018: ingen sovende retry som våkner etter at kallet er avbrutt eller utfallet meldt ukjent): `abortableSleep` avviser når det ambiente kallsignalet avbrytes. */
const defaultSleep = (ms: number): Promise<void> => abortableSleep(ms);

/** En lesefase (preflight eller etterkontroll) med et felles tidsbudsjett: er det brukt opp, startes ingen flere lesinger i fasen. */
interface ReadPhase { exhausted(): boolean }

const DIGEST = /^[0-9a-f]{64}$/;
/** Øvre grense for `class_c`-objektet i en revisjonsrad; over den fjernes kontekst og deretter verdier (stier og verdikt beholdes). */
export const CLASS_C_AUDIT_MAX_CHARS = 24_000;

export class ClassCRun {
  private pre: PreflightRecord | null = null;
  private beforeRaw: ClassCSnapshot | null = null;
  private afterRaw: ClassCSnapshot | null = null;
  private diff: ClassCDiffEntry[] = [];
  private violations: ClassCViolation[] = [];
  private expected: ClassCExpectation[] = [];
  private verdict: ClassCVerdict = "not_run";
  private verdictDetail: string | null = null;
  private verifyReads: ReadLogEntry[] = [];
  private rollbackPlan: ClassCRollbackPlan | null = null;
  private readonly wouldBlock: string[] = [];
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly totalReadBudgetMs: number;
  private readonly readbackRetryDelayMs: number;

  constructor(private readonly adapter: ClassCAdapter, readonly mode: "observe" | "enforce", private readonly extras: ClassCRunExtras = {}) {
    this.now = extras.now ?? Date.now;
    this.sleep = extras.sleep ?? defaultSleep;
    this.totalReadBudgetMs = extras.totalReadBudgetMs ?? CLASS_C_TOTAL_READ_BUDGET_MS;
    this.readbackRetryDelayMs = extras.readbackRetryDelayMs ?? CLASS_C_READBACK_RETRY_DELAY_MS;
  }

  get adapterKey(): string { return this.adapter.key; }
  get currentVerdict(): ClassCVerdict { return this.verdict; }
  /** Har en preflight lest før-tilstanden (en bestått preflight, eller en observe-kjøring der den lyktes)? `false` etter en hoppet-over (replay) eller blokkert preflight. */
  get hasBaseline(): boolean { return this.beforeRaw !== null; }

  /** Åpner en lesefase: fristen løper fra nå og gjelder ALLE lesinger i fasen (sekvensielle trege lesinger kan ikke holde en mutasjon for alltid). */
  private openPhase(): ReadPhase {
    const startedAt = this.now();
    return { exhausted: () => this.now() - startedAt >= this.totalReadBudgetMs };
  }

  private async runReads(specs: ClassCRead[], read: ClassCReadFn, phase: ReadPhase): Promise<{ reads: Record<string, ClassCReadResult>; log: ReadLogEntry[] }> {
    const reads: Record<string, ClassCReadResult> = {};
    const log: ReadLogEntry[] = [];
    for (const spec of specs) {
      if (phase.exhausted()) {
        // Totalfristen er brukt opp: lesingen startes ikke (regnes som tidsavbrutt - fail-lukket i preflight, unverified i etterkontrollen).
        reads[spec.id] = { ok: false, error: READ_BUDGET_EXCEEDED, timed_out: true, not_found: false };
        log.push({ id: spec.id, action: spec.action, ok: false, error: READ_BUDGET_EXCEEDED });
        continue;
      }
      try {
        const res = await read(spec.action, spec.parameters);
        reads[spec.id] = { ok: true, data: res.data ?? null, external_id: res.external_id ?? null };
        log.push({ id: spec.id, action: spec.action, ok: true });
      } catch (err) {
        // N-1: `thrownText`/`errorCode` er totale - en lesefunksjon som kaster en eksotisk verdi er en vanlig lesefeil (`read_failed`), aldri et kast ut av pipelinen.
        const message = thrownText(err);
        const code = errorCode(err);
        reads[spec.id] = { ok: false, error: code, timed_out: message === "tool_timeout", not_found: isNotFoundError(message) };
        log.push({ id: spec.id, action: spec.action, ok: false, error: code });
      }
    }
    return { reads, log };
  }

  /** Første ikke-valgfrie lesing som feilet som en avslagsårsak (`null` = alle nødvendige lesinger lyktes). */
  private failedRequiredRead(specs: ClassCRead[], reads: Record<string, ClassCReadResult>): { id: string; kind: "timeout" | "not_found" | "read_failed" } | null {
    for (const spec of specs) {
      const res = reads[spec.id];
      if (res !== undefined && !res.ok && spec.optional !== true) return { id: spec.id, kind: res.timed_out ? "timeout" : res.not_found ? "not_found" : "read_failed" };
    }
    return null;
  }

  /**
   * Preflight. `replay: true` (ledgeren har allerede en rad for nøkkelen som ikke er `failed`) hopper over HELE fasen: tilstanden har flyttet seg ved handlingen selv, og ledger-porten svarer med det lagrede utfallet
   * (samme prinsipp som klasse D-validatoren). Kaster aldri.
   */
  async preflight(parameters: Record<string, JsonValue>, read: ClassCReadFn, options: { replay: boolean }): Promise<ClassCPreflightResult> {
    if (options.replay) {
      this.pre = { outcome: "skipped", reason: "replay", warnings: [], reads: [] };
      return { block: null, beforeState: null };
    }
    const record: PreflightRecord = { outcome: "passed", reason: null, warnings: [], reads: [] };
    this.pre = record;
    let reason: string | null = null;
    try {
      const invalid = this.adapter.validate(parameters);
      if (invalid !== null) {
        reason = `target_invalid:${reasonCode(invalid)}`;
      } else {
        const specs = this.adapter.before.reads(parameters);
        const { reads, log } = await this.runReads(specs, read, this.openPhase());
        record.reads = log;
        const failed = this.failedRequiredRead(specs, reads);
        if (failed !== null) {
          reason = failed.kind === "not_found" ? `target_not_found:${reasonCode(failed.id, 30)}` : `preflight_failed:${reasonCode(failed.id, 30)}:${failed.kind}`;
        } else {
          const snapshot = this.adapter.before.snapshot(parameters, reads);
          assertStateKeys(snapshot.state);
          this.beforeRaw = snapshot;
          const judged = this.adapter.before.judge(parameters, reads);
          record.warnings = (judged.warnings ?? []).map((w) => reasonCode(w)).slice(0, 10);
          if (judged.block !== null) reason = `preflight_invalid:${reasonCode(judged.block)}`;
        }
      }
    } catch (err) {
      reason = `preflight_failed:adapter_error:${errorCode(err).slice(0, 30)}`;
    }
    record.reason = reason;
    if (reason === null) {
      record.outcome = "passed";
      return { block: null, beforeState: this.beforeStateJson() };
    }
    if (this.mode === "observe") {
      record.outcome = "would_block";
      this.wouldBlock.push(`preflight:${reason}`);
      return { block: null, beforeState: this.beforeStateJson() };
    }
    record.outcome = "blocked";
    return { block: `class_c_${reason}`.slice(0, 120), beforeState: null };
  }

  /** Sladdet og størrelsesbegrenset før-snapshot til ledgeren (`snapshotJson`). Kaster aldri. */
  private beforeStateJson(): JsonValue | null {
    try {
      return this.beforeRaw === null ? null : snapshotJson(this.beforeRaw);
    } catch {
      return { truncated: true };
    }
  }

  private afterStateJson(): JsonValue | null {
    try {
      return this.afterRaw === null ? null : snapshotJson(this.afterRaw);
    } catch {
      return { truncated: true };
    }
  }

  /**
   * Etterkontroll (kun etter en LYKTES mutasjon): readback, diff mot forventet diff, verdikt og rollback-plan. Under `observe` er resultatet alltid «ingen endring av status» (`postconditionReason: null`), men verdiktet
   * registreres (og «ville gjort uverifisert» havner i audit). Kaster aldri.
   */
  async verify(parameters: Record<string, JsonValue>, mutation: ClassCMutation, read: ClassCReadFn): Promise<ClassCVerifyResult> {
    let reason: string | null = null;
    try {
      reason = await this.verifyInner(parameters, mutation, read);
    } catch (err) {
      this.verdict = "unverified";
      this.verdictDetail = `adapter_error:${errorCode(err).slice(0, 30)}`;
      reason = "postcondition_unverified:predicate_error";
    }
    // A-F2: rollback-planen er KLASSE C-kontraktens bevis for at handlingen kan rettes. En ugyldig plan (adapter-bug: uten `steps`, `null`, syklisk, kast) kaster ALDRI ut av `verify()` - mutasjonen er allerede utført, og
    // et kast ville latt ledger-raden stå som `reserved` uten audit-rad. I stedet registreres en fast manuell prosedyre, og en ellers bekreftet handling blir `unverified:rollback_invalid` (et reelt avvik går foran).
    const invalidPlan = this.buildRollback(parameters, mutation);
    if (invalidPlan !== null && reason === null) {
      this.verdict = "unverified";
      this.verdictDetail = `rollback_invalid:${invalidPlan}`;
      reason = "postcondition_unverified:rollback_invalid";
    }
    if (reason !== null && this.mode === "observe") this.wouldBlock.push(`verify:${reason}`);
    return { postconditionReason: this.mode === "enforce" ? reason : null, afterState: this.afterStateJson() };
  }

  private async verifyInner(parameters: Record<string, JsonValue>, mutation: ClassCMutation, read: ClassCReadFn): Promise<string | null> {
    if (this.beforeRaw === null) {
      this.verdict = "unverified";
      this.verdictDetail = this.pre?.outcome === "skipped" ? "before_state_missing:replay" : "before_state_missing";
      return "postcondition_unverified:class_c_no_baseline";
    }
    const specs = this.adapter.after.reads(parameters, mutation, this.beforeRaw);
    if (specs === null || specs.length === 0) {
      this.verdict = "unverified";
      this.verdictDetail = "no_readback";
      return "postcondition_unverified:class_c_no_readback";
    }
    const phase = this.openPhase();
    const first = await this.runReads(specs, read, phase);
    const reads = first.reads;
    const log = first.log;
    this.verifyReads = log;
    // B-L7: ETT avgrenset retry KUN for readback og KUN for «ikke funnet»/tidsavbrudd (forsinket replikering hos leverandøren). Lesinger er idempotente; mutasjonen er aldri involvert og gjentas ALDRI. Retryen gjelder bare
    // lesingene som feilet slik (de som lyktes leses ikke på nytt), kun når ingen nødvendig lesing feilet med en ANNEN feil (da hjelper ikke et nytt forsøk), og aldri etter at fasens totalfrist er brukt opp.
    const retryable = (spec: ClassCRead): boolean => {
      const res = reads[spec.id];
      return res !== undefined && !res.ok && (res.not_found || (res.timed_out && res.error !== READ_BUDGET_EXCEEDED));
    };
    const toRetry = specs.filter(retryable);
    const hardFailure = specs.some((spec) => { const res = reads[spec.id]; return res !== undefined && !res.ok && spec.optional !== true && !retryable(spec); });
    if (toRetry.length > 0 && !hardFailure && this.failedRequiredRead(specs, reads) !== null && !phase.exhausted()) {
      // Avbrytes kallet under ventetiden (sleep avviser), gjøres INGEN retry: det første svaret gjelder (`unverified`), og ingen lesing startes for et kall som allerede er avbrutt.
      const waited = await this.sleep(this.readbackRetryDelayMs).then(() => true, () => false);
      if (waited) {
        const second = await this.runReads(toRetry, read, phase);
        for (const spec of toRetry) {
          const again = second.reads[spec.id];
          const entry = second.log.find((e) => e.id === spec.id);
          if (again === undefined || entry === undefined) continue;
          reads[spec.id] = again;
          const index = log.findIndex((e) => e.id === spec.id);
          if (index >= 0) log[index] = { ...entry, retried: true };
        }
      }
    }
    const failed = this.failedRequiredRead(specs, reads);
    if (failed !== null) {
      this.verdict = "unverified";
      this.verdictDetail = `readback_${failed.kind}:${reasonCode(failed.id, 30)}`;
      return failed.kind === "not_found" ? "postcondition_unverified:target_missing" : "postcondition_unverified:readback_failed";
    }
    const after = this.adapter.after.snapshot(parameters, mutation, reads, this.beforeRaw);
    assertStateKeys(after.state);
    this.afterRaw = after;
    this.expected = this.adapter.expect(parameters, mutation, this.beforeRaw);
    for (const expectation of this.expected) assertPath(expectation.path);
    for (const tolerated of this.adapter.tolerated ?? []) assertPath(tolerated);
    this.diff = diffStates(this.beforeRaw.state, after.state);
    const violations: ClassCViolation[] = [];
    for (const expectation of this.expected) {
      const broken = evaluateExpectation(expectation, this.beforeRaw.state, after.state);
      if (broken !== null) violations.push(broken);
    }
    const roots = [...this.expected.map((e) => e.path), ...(this.adapter.tolerated ?? [])];
    for (const entry of this.diff) {
      if (!covered(entry.path, roots)) violations.push({ path: entry.path, rule: "unexpected_change", expected: entry.before, actual: entry.after });
    }
    this.violations = violations;
    if (violations.length === 0) {
      // A-L3: «verifisert» er en PÅSTAND om at noe ble sjekket. En adapter uten en eneste forventning har ikke sjekket noe (uendret tilstand ville også gitt «ingen brudd»), så verdiktet er `unverified`, aldri `verified`.
      if (this.expected.length === 0) {
        this.verdict = "unverified";
        this.verdictDetail = "no_expectation";
        return "postcondition_unverified:class_c_no_expectation";
      }
      this.verdict = "verified";
      return null;
    }
    // Et brudd er `mismatch`; kun «kan ikke observeres» (uten brudd) er `unverified`: handlingen kan ha virket, men gatewayen kan ikke bevise det.
    const broken = violations.filter((v) => v.rule !== "unobservable");
    if (broken.length === 0) {
      this.verdict = "unverified";
      this.verdictDetail = reasonCode(`unobservable:${violations.map((v) => v.path).join(",")}`, 60);
      return "postcondition_unverified:class_c_unobservable";
    }
    this.verdict = "mismatch";
    this.verdictDetail = reasonCode(broken[0]?.rule ?? "mismatch", 40);
    return "postcondition_mismatch";
  }

  /**
   * Bygger rollback-planen og registrerer den. KASTER ALDRI: returnerer `null` for en gyldig plan, ellers den stabile koden for hvorfor planen var ugyldig (planen er da en fast manuell prosedyre, `complete: false`).
   * Uten før-tilstand er planen en bevisst manuell prosedyre (gyldig; årsaken til `unverified` er da `class_c_no_baseline`).
   */
  private buildRollback(parameters: Record<string, JsonValue>, mutation: ClassCMutation): string | null {
    let draft: ClassCRollbackDraft;
    let invalid: string | null = null;
    try {
      draft = this.beforeRaw === null
        ? { kind: "manual", steps: [], note: "Ingen før-tilstand ble lest; undersøk leverandørens historikk før noe rettes." }
        : validateRollbackDraft(this.adapter.rollback(parameters, mutation, this.beforeRaw, this.afterRaw));
    } catch (err) {
      invalid = rollbackInvalidCode(err);
      draft = UNCOMPUTABLE_PLAN;
    }
    try {
      const cleaned = sanitizeEvidence({ kind: draft.kind, steps: draft.steps as unknown as JsonValue, note: draft.note });
      const canonical = canonicalJson({ kind: draft.kind, steps: draft.steps as unknown as JsonValue, note: draft.note });
      const isRegistered = this.extras.isRegistered;
      this.rollbackPlan = {
        kind: draft.kind,
        steps: (cleaned.value as unknown as { steps: ClassCRollbackStep[] }).steps,
        note: (cleaned.value as unknown as { note: string }).note,
        ref: `crb-${createHash("sha256").update(canonical).digest("hex").slice(0, 16)}`,
        complete: invalid === null && cleaned.lossless,
        registered: invalid === null ? draft.steps.map((step) => (isRegistered === undefined ? false : isRegistered(step.tool_id, step.action))) : [],
        invalid
      };
    } catch {
      // Forsvar i dybden (validert JSON kan ikke gi kast her): planen kan i alle fall ikke serialiseres, så den er ugyldig.
      invalid = "not_json";
      this.rollbackPlan = {
        kind: UNCOMPUTABLE_PLAN.kind, steps: [], note: UNCOMPUTABLE_PLAN.note,
        ref: `crb-${createHash("sha256").update(canonicalJson({ kind: UNCOMPUTABLE_PLAN.kind, steps: [], note: UNCOMPUTABLE_PLAN.note })).digest("hex").slice(0, 16)}`,
        complete: false, registered: [], invalid
      };
    }
    return invalid;
  }

  /** Sladdet, størrelsesbegrenset `class_c`-objekt til revisjonsraden. Kaster aldri. */
  auditBlock(): Record<string, JsonValue> {
    try {
      return this.buildAuditBlock();
    } catch {
      return { schema: 1, mode: this.mode, adapter: this.adapter.key, verdict: this.verdict, error: "audit_block_failed" };
    }
  }

  /**
   * B-L8: hva `verified` faktisk dekker. `checked` = stiene det finnes en observerbar forventning for; `unobservable` = det adapteren erklærer ikke lesbart (innhold, body) og det forventningene selv markerer `unobservable`;
   * `complete` er sann KUN når etter-tilstanden ble lest og ingenting står utenfor. En audit-leser skal lese `coverage`, ikke bare `verdict`. `null` før etterkontrollen har kjørt.
   */
  private coverageBlock(): JsonValue {
    const checked = [...new Set(this.expected.filter((e) => e.op !== "unobservable").map((e) => e.path))];
    const unobservable = [...new Set([...(this.adapter.unobservable ?? []), ...this.expected.filter((e) => e.op === "unobservable").map((e) => e.path)])];
    return { checked, unobservable, complete: this.afterRaw !== null && unobservable.length === 0 };
  }

  private buildAuditBlock(): Record<string, JsonValue> {
    const digest = this.extras.requestDigest;
    const clean = (value: unknown): JsonValue => sanitizeEvidence(value as JsonValue).value;
    const requestDigest = typeof digest === "string" && DIGEST.test(digest) ? digest : null;
    const block: Record<string, JsonValue> = {
      schema: 1,
      mode: this.mode,
      adapter: this.adapter.key,
      request_digest: requestDigest,
      preflight: this.pre === null ? null : clean({ outcome: this.pre.outcome, reason: this.pre.reason, warnings: this.pre.warnings, reads: this.pre.reads }),
      before: this.beforeRaw === null ? null : clean({ state: this.beforeRaw.state, context: this.beforeRaw.context }),
      after: this.afterRaw === null ? null : clean({ state: this.afterRaw.state, context: this.afterRaw.context }),
      readback: clean(this.verifyReads),
      expected: clean(this.expected),
      diff: clean(this.diff),
      violations: clean(this.violations),
      verdict: this.verdict,
      verdict_detail: this.verdictDetail,
      unobservable: clean([...(this.adapter.unobservable ?? [])]),
      coverage: this.verdict === "not_run" ? null : clean(this.coverageBlock()),
      would_block: clean(this.wouldBlock),
      rollback: this.rollbackPlan === null ? null : clean(this.rollbackPlan)
    };
    if (jsonSize(block) <= CLASS_C_AUDIT_MAX_CHARS) return block;
    // Trinn 1: kontekst fjernes. Trinn 2: også verdiene i før/etter og diff (stier, verdikt og rollback beholdes).
    const slim: Record<string, JsonValue> = {
      ...block,
      truncated: true,
      before: this.beforeRaw === null ? null : clean({ state: this.beforeRaw.state }),
      after: this.afterRaw === null ? null : clean({ state: this.afterRaw.state })
    };
    if (jsonSize(slim) <= CLASS_C_AUDIT_MAX_CHARS) return slim;
    const pathsOnly: Record<string, JsonValue> = { ...slim, before: null, after: null, diff: clean(this.diff.map((d) => d.path)), expected: clean(this.expected.map((e) => e.path)), violations: clean(this.violations.map((v) => `${v.rule}:${v.path}`)) };
    if (jsonSize(pathsOnly) <= CLASS_C_AUDIT_MAX_CHARS) return pathsOnly;
    // Trinn 3 (A-L1): selv uten verdier kan rollback-trinn (parametre), lesinger og «ville blokkert» være for store. Trinnene beholder kun verktøy og handling; lesingene kun id og utfall; «ville blokkert» de ti første.
    const plan = this.rollbackPlan;
    const compactRollback: JsonValue = plan === null ? null : clean({ kind: plan.kind, ref: plan.ref, complete: plan.complete, invalid: plan.invalid, step_count: plan.steps.length, registered: plan.registered.slice(0, 40), steps: plan.steps.slice(0, 10).map((s) => ({ tool_id: s.tool_id, action: s.action })) });
    const compact: Record<string, JsonValue> = {
      ...pathsOnly,
      preflight: this.pre === null ? null : clean({ outcome: this.pre.outcome, reason: this.pre.reason, warnings: this.pre.warnings.slice(0, 10), reads: this.pre.reads.slice(0, 20).map((r) => ({ id: r.id, ok: r.ok })) }),
      readback: clean(this.verifyReads.slice(0, 20).map((r) => ({ id: r.id, ok: r.ok }))),
      would_block: clean(this.wouldBlock.slice(0, 10)),
      rollback: compactRollback
    };
    if (jsonSize(compact) <= CLASS_C_AUDIT_MAX_CHARS) return compact;
    // Trinn 4 (siste): en fast, liten blokk - taket holder uansett hva adapteren leverer. Verdikt, grunn og rollback-referanse er det som alltid overlever.
    return {
      schema: 1,
      mode: this.mode,
      adapter: this.adapter.key.slice(0, 120),
      request_digest: requestDigest,
      verdict: this.verdict,
      verdict_detail: this.verdictDetail === null ? null : this.verdictDetail.slice(0, 60),
      truncated: true,
      rollback: plan === null ? null : { kind: plan.kind, ref: plan.ref, complete: plan.complete, invalid: plan.invalid, step_count: plan.steps.length },
      error: "audit_block_truncated"
    };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Registeret (én per gateway)
// ---------------------------------------------------------------------------------------------------------------------

const ADAPTER_KEY = /^[a-z0-9][a-z0-9_-]*\.[a-z0-9_]+$/;

/**
 * Eierens egne stopp-/kontrollhandlinger (frys, tilbakekall, pause, kill switch, enhetstilbakekall) skal ALDRI kunne blokkeres av en preflight eller en uverifisert etterkontroll: de MÅ virke når noe er galt.
 * Settet er en HÅNDVALGT liste over eierens egne stopp-/innstrammingshandlinger (pinnet av test mot dekningstabellen), IKKE en uttømmende speiling av alle klasse C-handlinger med effekt «control» (A-I2): flere kontrolleffekt-handlinger
 * står utenfor (`finance_neonomics.revoke_consent`, `finance_wallester.unfreeze_card`, `executive.record_evolution_decision`, `situations.reset_rule_tuning`, de ni `growth_*.pause_*`); de er `deferred`/`existing_chain`
 * og har ingen adapter, så de rammes ikke nå. WP-AUTH2b MÅ ta stilling per handling (overstyringsliste eller vanlig adapter) FØR noen av dem får en adapter. I tillegg er alle `owner_controls`-handlinger, kill switch-handlingene
 * (`isClassDExempt`) og selvgjenopprettingshandlingene (`isSelfRecoveryAction`) utelukket.
 */
export const CLASS_C_OWNER_OVERRIDE_ACTIONS: ReadonlySet<string> = new Set([
  "executive.pause_domain", "executive.resume_domain", "executive.freeze_connector", "executive.unfreeze_connector", "executive.revoke_credential", "executive.restore_credential", "executive.revoke_device",
  // Innstramminger eieren gjør selv: tilbakekall av en autonomi-binding og av en kommunikasjonskonto (stopper utgående på kontoen).
  "executive.revoke_autonomy_binding", "comms.revoke_account",
  "situations.pause_domain", "situations.unpause_domain", "situations.pause_all", "situations.unpause_all"
]);

export function isClassCOwnerOverride(def: Pick<ToolDefinition, "tool_id" | "action">): boolean {
  return def.tool_id === "owner_controls" || isClassDExempt(def) || isSelfRecoveryAction(def.tool_id, def.action) || CLASS_C_OWNER_OVERRIDE_ACTIONS.has(`${def.tool_id}.${def.action}`);
}

/**
 * A-L6: pipelinens lesinger går DIREKTE til transporten (forbi registeret, policyen, step-up og klasse D-kjeden), så en lesing kan KUN være en lese-handling: en handling registrert som klasse A i SAMME verktøy, eller handlingens
 * egen `preflight_action` (en skjult leseaksjon, f.eks. `business.inspect_lead`). ÉN definisjon, brukt både av gatewayens kjøretidskontroll (en adapter som ved en feil nevner `merge_pr` avvises FØR transporten kalles) og
 * av den statiske vakten over alle adapterlesinger (`assessClassCAdapterReads`).
 */
export function isClassCReadAllowed(
  definition: Pick<ToolDefinition, "tool_id" | "preflight_action">,
  action: string,
  lookup: (toolId: string, action: string) => Pick<ToolDefinition, "capability_class"> | undefined
): boolean {
  return action === definition.preflight_action || lookup(definition.tool_id, action)?.capability_class === "A";
}

export interface ClassCPipelineOptions {
  mode: ClassCMode;
  adapters: readonly ClassCAdapter[];
  /** Øvre frist (ms) for ÉN lesing i pipelinen; gatewayen bruker `min(timeout_ms, dette)`. Heltall 1..60000, standard `CLASS_C_READ_TIMEOUT_MS`. */
  readTimeoutMs?: number;
  /** A-I7: totalfrist (ms) for ALLE lesinger i én fase (preflight / etterkontroll). Heltall 1..300000, standard `CLASS_C_TOTAL_READ_BUDGET_MS`. */
  totalReadBudgetMs?: number;
  /** B-L7: ventetid (ms) før det ene readback-forsøket på nytt. Heltall 0..10000, standard `CLASS_C_READBACK_RETRY_DELAY_MS`. */
  readbackRetryDelayMs?: number;
  /** Injiserbar klokke og søvn (tester); standard `Date.now` og `setTimeout`. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class ClassCPipeline {
  readonly mode: ClassCMode;
  readonly readTimeoutMs: number;
  readonly totalReadBudgetMs: number;
  readonly readbackRetryDelayMs: number;
  private readonly now: (() => number) | undefined;
  private readonly sleep: ((ms: number) => Promise<void>) | undefined;
  private readonly adapters = new Map<string, ClassCAdapter>();

  constructor(options: ClassCPipelineOptions) {
    this.mode = options.mode;
    const readTimeoutMs = options.readTimeoutMs ?? CLASS_C_READ_TIMEOUT_MS;
    if (!Number.isInteger(readTimeoutMs) || readTimeoutMs < 1 || readTimeoutMs > 60_000) throw new Error("class_c_read_timeout_invalid");
    this.readTimeoutMs = readTimeoutMs;
    const totalReadBudgetMs = options.totalReadBudgetMs ?? CLASS_C_TOTAL_READ_BUDGET_MS;
    if (!Number.isInteger(totalReadBudgetMs) || totalReadBudgetMs < 1 || totalReadBudgetMs > 300_000) throw new Error("class_c_read_budget_invalid");
    this.totalReadBudgetMs = totalReadBudgetMs;
    const readbackRetryDelayMs = options.readbackRetryDelayMs ?? CLASS_C_READBACK_RETRY_DELAY_MS;
    if (!Number.isInteger(readbackRetryDelayMs) || readbackRetryDelayMs < 0 || readbackRetryDelayMs > 10_000) throw new Error("class_c_retry_delay_invalid");
    this.readbackRetryDelayMs = readbackRetryDelayMs;
    this.now = options.now;
    this.sleep = options.sleep;
    for (const adapter of options.adapters) {
      if (!ADAPTER_KEY.test(adapter.key)) throw new Error(`class_c_adapter_key_invalid:${adapter.key}`);
      const [toolId, ...rest] = adapter.key.split(".");
      if (isClassCOwnerOverride({ tool_id: toolId ?? "", action: rest.join(".") })) throw new Error(`class_c_adapter_forbidden:${adapter.key}`);
      if (this.adapters.has(adapter.key)) throw new Error(`class_c_adapter_duplicate:${adapter.key}`);
      this.adapters.set(adapter.key, adapter);
    }
  }

  adapterKeys(): string[] {
    return [...this.adapters.keys()].sort();
  }

  /** Oppstartslogg (kun navn, ingen hemmeligheter). */
  describe(): { msg: "class_c_pipeline"; mode: ClassCMode; adapters: string[] } {
    return { msg: "class_c_pipeline", mode: this.mode, adapters: this.adapterKeys() };
  }

  /** `null` = pipelinen er ikke i bruk for denne handlingen (modus off, ikke klasse C, eierens kontrollhandling eller ingen adapter): gatewayen er da identisk med main. */
  begin(definition: Pick<ToolDefinition, "tool_id" | "action" | "capability_class">, extras: ClassCRunExtras = {}): ClassCRun | null {
    if (this.mode === "off") return null;
    if (definition.capability_class !== "C") return null;
    if (isClassCOwnerOverride(definition)) return null;
    const adapter = this.adapters.get(`${definition.tool_id}.${definition.action}`);
    if (adapter === undefined) return null;
    return new ClassCRun(adapter, this.mode, {
      totalReadBudgetMs: this.totalReadBudgetMs,
      readbackRetryDelayMs: this.readbackRetryDelayMs,
      ...(this.now !== undefined ? { now: this.now } : {}),
      ...(this.sleep !== undefined ? { sleep: this.sleep } : {}),
      ...extras
    });
  }
}

export function createClassCPipeline(options: ClassCPipelineOptions): ClassCPipeline {
  return new ClassCPipeline(options);
}

/** Leser `request_digest` (WP-T1) som FELT på forespørselen uten kodeavhengighet: kun en gyldig SHA-256 (64 hex) godtas, alt annet er `null`. */
export function requestDigestOf(request: object): string | null {
  const value = (request as { request_digest?: unknown }).request_digest;
  return typeof value === "string" && DIGEST.test(value) ? value : null;
}
