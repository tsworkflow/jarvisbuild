import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SCHEMA_CLASSES, isSchemaClass, type SchemaClass } from "./directives.ts";

/**
 * WP-MC8a: den frosne BASELINE-manifestfilen (`src/db/schema-classes.baseline.json`) for ALLE tabeller som finnes etter migrasjon
 * `frozen_through_migration` (148). Eksisterende migrasjoner er append-only og sjekksum-låst, så de kan ikke annoteres: klassene deres står her.
 * Tabeller fra NYE migrasjoner (> 148) annoteres i selve migrasjonsfilen (`directives.ts`) og kan ALDRI stå i denne filen.
 *
 * Mønsteret er «baseline skal bare krympe» (som `d395-erasure-coverage` og `scope-fk-baseline`). Hva som er MEKANISK og hva som er KUN DIFF-SYNLIG:
 *  - `exceptions`: kjente brudd mot lint-reglene, hver med begrunnelse. Hvert unntak må matche et FAKTISK brudd nøyaktig (regel + tabell + detalj),
 *    og et unntak som ikke lenger brytes SKAL fjernes (mekanisk: `exception_stale`). `exception_ceiling` er et tak per regel: manifestet avviser flere unntak enn taket,
 *    men taket står i SAMME fil som unntakene, så den som hever taket og legger til et unntak for et nytt brudd passerer `validateManifest`. Utvidelse er derfor kun
 *    fanget av de PINNEDE verdiene i `mc8a-baseline-ratchet.test.ts` (testkoden): å endre dem er en synlig endring i diffen som lead/arkitekten må godkjenne.
 *  - `frozen_migrations`: sjekksum per frosne migrasjonsfil, slik at CI også ser en redigert gammel fil (migratoren ser det kun på en database
 *    som allerede har anvendt filen).
 */

export const MANIFEST_PATH = fileURLToPath(new URL("../../db/schema-classes.baseline.json", import.meta.url));

export interface BaselineException {
  readonly rule: string;
  readonly table: string;
  /** Presis detalj for regelen (f.eks. privilegiesettet); utelatt hvis regelen ikke har detalj. */
  readonly detail?: string;
  readonly reason: string;
  /** Funn-ID (K5) som rapporten foreslår migrasjon for. */
  readonly finding?: string;
}

export interface DefinerAllowEntry {
  readonly signature: string;
  readonly reason: string;
}

export interface RuntimeParentEntry {
  /** Rollen runtime-rollen (eller et medlem) har lov til å være medlem av. */
  readonly role: string;
  readonly reason: string;
}

/** Frosset tilgang for `jarvis_definer` til én tabell (se `CatalogDefinerAccess` for tekstformatet). Skal bare krympe (utvidelse krever endring av pinnede verdier i testkoden). */
export interface DefinerAccessEntry {
  readonly reason: string;
  readonly privileges: readonly string[];
  readonly policies: readonly string[];
}

/** En ORG_OWNED-tabell der A/B-harnisken IKKE kan bevise LESING (runtime-rollen har ikke SELECT). Tom i dag; skal bare krympe. Uten oppføring krever matrisen `read === "proven"`. */
export interface IsolationReadException {
  readonly table: string;
  readonly reason: string;
}

export interface Manifest {
  readonly version: 1;
  readonly frozen_through_migration: number;
  readonly frozen_migrations: Readonly<Record<string, string>>;
  /** Tabeller opprettet av migratoren selv (ikke av en `.sql`-fil). */
  readonly bootstrap_tables: readonly string[];
  readonly classes: Readonly<Record<SchemaClass, readonly string[]>>;
  readonly class_notes: Readonly<Record<string, string>>;
  readonly definer_allowlist: readonly DefinerAllowEntry[];
  /** Foreldre (roller runtime er medlem av) som er godkjent. TOM i dag; skal bare krympe (utvidelse krever endring av pinnet verdi i testkoden, synlig i diffen). */
  readonly runtime_parent_allowlist: readonly RuntimeParentEntry[];
  /** ORG_OWNED-tabeller uten lesebevis i A/B-matrisen (L4). TOM i dag; skal bare krympe (utvidelse krever endring av pinnet verdi i testkoden, synlig i diffen). */
  readonly isolation_read_exceptions: readonly IsolationReadException[];
  /** `jarvis_definer` sin tilgang per FROSSEN tabell (privilegier og policyer `TO jarvis_definer`), frosset fra skjemaet etter migrasjon 148. Skal bare krympe (utvidelse krever endring av pinnet verdi i testkoden). */
  readonly definer_access: Readonly<Record<string, DefinerAccessEntry>>;
  readonly exceptions: readonly BaselineException[];
  readonly exception_ceiling: { readonly total: number; readonly per_rule: Readonly<Record<string, number>> };
}

/** Manifestfilen kan ikke leses, er ikke JSON eller har feil struktur (klar melding i stedet for en vilkårlig `TypeError`). */
export class ManifestLoadError extends Error {
  constructor(readonly path: string, readonly problems: readonly string[]) {
    super(`manifestet ${path} kan ikke brukes:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ManifestLoadError";
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isStringMap = (v: unknown): v is Record<string, string> => isRecord(v) && Object.values(v).every((x) => typeof x === "string");

/**
 * Strukturell sjekk av en RÅ manifest-verdi (før noe i biblioteket leser feltene): hvert felt som koden bruker må finnes med riktig type. Tom liste = strukturen er
 * brukbar (innholdet valideres av `validateManifest`). Uten denne ga en manglende nøkkel «Cannot convert undefined or null to object» langt inne i analysen.
 */
export function manifestShapeProblems(raw: unknown): string[] {
  if (!isRecord(raw)) return ["manifest_shape:rot: forventet et JSON-objekt"];
  const problems: string[] = [];
  const need = (ok: boolean, field: string, expected: string): void => {
    if (!ok) problems.push(`manifest_shape:${field}: forventet ${expected}`);
  };
  need(typeof raw["version"] === "number", "version", "et tall");
  need(typeof raw["frozen_through_migration"] === "number", "frozen_through_migration", "et tall");
  need(isStringMap(raw["frozen_migrations"]), "frozen_migrations", "et objekt filnavn -> sjekksum (tekst)");
  need(isStringArray(raw["bootstrap_tables"]), "bootstrap_tables", "en liste med tekst");
  need(isRecord(raw["classes"]) && Object.values(raw["classes"]).every(isStringArray), "classes", "et objekt klasse -> liste med tabellnavn");
  need(isStringMap(raw["class_notes"]), "class_notes", "et objekt tabell -> notat (tekst)");
  need(
    Array.isArray(raw["definer_allowlist"]) && raw["definer_allowlist"].every((e) => isRecord(e) && typeof e["signature"] === "string" && typeof e["reason"] === "string"),
    "definer_allowlist",
    "en liste av {signature, reason}"
  );
  need(
    Array.isArray(raw["runtime_parent_allowlist"]) && raw["runtime_parent_allowlist"].every((e) => isRecord(e) && typeof e["role"] === "string" && typeof e["reason"] === "string"),
    "runtime_parent_allowlist",
    "en liste av {role, reason}"
  );
  need(
    Array.isArray(raw["isolation_read_exceptions"]) && raw["isolation_read_exceptions"].every((e) => isRecord(e) && typeof e["table"] === "string" && typeof e["reason"] === "string"),
    "isolation_read_exceptions",
    "en liste av {table, reason}"
  );
  need(
    isRecord(raw["definer_access"]) &&
      Object.values(raw["definer_access"]).every((e) => isRecord(e) && typeof e["reason"] === "string" && isStringArray(e["privileges"]) && isStringArray(e["policies"])),
    "definer_access",
    "et objekt tabell -> {reason, privileges[], policies[]}"
  );
  need(
    Array.isArray(raw["exceptions"]) &&
      raw["exceptions"].every((e) => isRecord(e) && typeof e["rule"] === "string" && typeof e["table"] === "string" && typeof e["reason"] === "string" && (e["detail"] === undefined || typeof e["detail"] === "string")),
    "exceptions",
    "en liste av {rule, table, reason, detail?}"
  );
  const ceiling = raw["exception_ceiling"];
  need(isRecord(ceiling) && typeof ceiling["total"] === "number" && isRecord(ceiling["per_rule"]) && Object.values(ceiling["per_rule"]).every((n) => typeof n === "number"), "exception_ceiling", "{total: tall, per_rule: {regel: tall}}");
  return problems;
}

export function loadManifest(path: string = MANIFEST_PATH): Manifest {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new ManifestLoadError(path, [`manifest_unreadable: ${err instanceof Error ? err.message : String(err)}`]);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ManifestLoadError(path, [`manifest_not_json: ${err instanceof Error ? err.message : String(err)}`]);
  }
  const problems = manifestShapeProblems(raw);
  if (problems.length > 0) throw new ManifestLoadError(path, problems);
  return raw as Manifest;
}

export function exceptionKey(rule: string, table: string, detail: string | undefined): string {
  return `${rule}|${table}|${detail ?? ""}`;
}

/** Tabell → klasse for baseline-tabellene (første treff vinner; duplikater rapporteres av `validateManifest`). */
export function baselineClassMap(manifest: Manifest): Map<string, SchemaClass> {
  const map = new Map<string, SchemaClass>();
  for (const klass of SCHEMA_CLASSES) {
    for (const table of manifest.classes[klass] ?? []) if (!map.has(table)) map.set(table, klass);
  }
  return map;
}

export function baselineTables(manifest: Manifest): Set<string> {
  return new Set(baselineClassMap(manifest).keys());
}

/** Strukturell validering av selve manifestfilen (uavhengig av databasen). Tom liste = gyldig. */
export function validateManifest(manifest: Manifest, knownRules: ReadonlySet<string>): string[] {
  const shape = manifestShapeProblems(manifest);
  if (shape.length > 0) return shape;
  const problems: string[] = [];
  if (manifest.version !== 1) problems.push(`manifest_version_unsupported:${String(manifest.version)}`);
  if (!Number.isInteger(manifest.frozen_through_migration) || manifest.frozen_through_migration < 1) problems.push("manifest_frozen_through_invalid");
  const seen = new Map<string, string>();
  for (const key of Object.keys(manifest.classes)) {
    if (!isSchemaClass(key)) problems.push(`manifest_unknown_class:${key}`);
  }
  for (const klass of SCHEMA_CLASSES) {
    const list = manifest.classes[klass];
    if (!Array.isArray(list)) {
      problems.push(`manifest_class_list_missing:${klass}`);
      continue;
    }
    const sorted = [...list].sort();
    if (JSON.stringify(sorted) !== JSON.stringify(list)) problems.push(`manifest_class_list_not_sorted:${klass}`);
    for (const table of list) {
      const prior = seen.get(table);
      if (prior !== undefined) problems.push(`manifest_table_in_two_classes:${table} (${prior}, ${klass})`);
      seen.set(table, klass);
    }
  }
  for (const [file, sum] of Object.entries(manifest.frozen_migrations)) {
    if (!/^\d{3}_.*\.sql$/.test(file)) problems.push(`manifest_frozen_file_name_invalid:${file}`);
    if (!/^[0-9a-f]{64}$/.test(sum)) problems.push(`manifest_frozen_checksum_invalid:${file}`);
    else if (Number(file.slice(0, 3)) > manifest.frozen_through_migration) problems.push(`manifest_frozen_file_above_cut:${file}`);
  }
  for (const table of manifest.bootstrap_tables) if (!seen.has(table)) problems.push(`manifest_bootstrap_table_not_classified:${table}`);
  for (const [table, note] of Object.entries(manifest.class_notes)) {
    if (!seen.has(table)) problems.push(`manifest_class_note_for_unknown_table:${table}`);
    if (note.trim().length < 10) problems.push(`manifest_class_note_too_short:${table}`);
  }
  const keys = new Set<string>();
  const perRule = new Map<string, number>();
  for (const ex of manifest.exceptions) {
    if (!knownRules.has(ex.rule)) problems.push(`manifest_exception_unknown_rule:${ex.rule}`);
    if (!seen.has(ex.table)) problems.push(`manifest_exception_unknown_table:${ex.table}`);
    if (ex.reason.trim().length < 10) problems.push(`manifest_exception_reason_missing:${ex.rule}:${ex.table}`);
    const key = exceptionKey(ex.rule, ex.table, ex.detail);
    if (keys.has(key)) problems.push(`manifest_exception_duplicate:${key}`);
    keys.add(key);
    perRule.set(ex.rule, (perRule.get(ex.rule) ?? 0) + 1);
  }
  if (manifest.exceptions.length > manifest.exception_ceiling.total) {
    problems.push(`manifest_exceptions_above_ceiling:${manifest.exceptions.length}>${manifest.exception_ceiling.total} (baseline kan bare krympe - fiks bruddet i en NY migrasjon i stedet for å legge til et unntak)`);
  }
  for (const [rule, count] of perRule) {
    const ceiling = manifest.exception_ceiling.per_rule[rule] ?? 0;
    if (count > ceiling) problems.push(`manifest_exceptions_above_rule_ceiling:${rule} ${count}>${ceiling}`);
  }
  for (const entry of manifest.definer_allowlist) {
    if (!/^[a-z_][a-z0-9_]*\([^()]*\)$/.test(entry.signature)) problems.push(`manifest_definer_signature_invalid:${entry.signature}`);
    if (entry.reason.trim().length < 10) problems.push(`manifest_definer_reason_missing:${entry.signature}`);
  }
  for (const [table, entry] of Object.entries(manifest.definer_access)) {
    if (!seen.has(table)) problems.push(`manifest_definer_access_unknown_table:${table}`);
    if (entry.reason.trim().length < 10) problems.push(`manifest_definer_access_reason_missing:${table}`);
    if (entry.privileges.length + entry.policies.length === 0) problems.push(`manifest_definer_access_empty:${table}`);
    for (const [label, list] of [["privileges", entry.privileges], ["policies", entry.policies]] as const) {
      if (JSON.stringify([...new Set(list)].sort()) !== JSON.stringify(list)) problems.push(`manifest_definer_access_not_sorted_unique:${table}.${label}`);
    }
  }
  const parents = new Set<string>();
  for (const entry of manifest.runtime_parent_allowlist) {
    if (!/^[a-z_][a-z0-9_]*$/.test(entry.role)) problems.push(`manifest_runtime_parent_role_invalid:${entry.role}`);
    if (entry.reason.trim().length < 10) problems.push(`manifest_runtime_parent_reason_missing:${entry.role}`);
    if (parents.has(entry.role)) problems.push(`manifest_runtime_parent_duplicate:${entry.role}`);
    parents.add(entry.role);
  }
  const readExceptions = new Set<string>();
  for (const entry of manifest.isolation_read_exceptions) {
    if (!manifest.classes.ORG_OWNED?.includes(entry.table)) problems.push(`manifest_read_exception_not_org_owned:${entry.table}`);
    if (entry.reason.trim().length < 10) problems.push(`manifest_read_exception_reason_missing:${entry.table}`);
    if (readExceptions.has(entry.table)) problems.push(`manifest_read_exception_duplicate:${entry.table}`);
    readExceptions.add(entry.table);
  }
  return problems;
}
