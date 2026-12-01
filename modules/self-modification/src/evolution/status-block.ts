import { createHash } from "node:crypto";
import { z } from "zod";
import { BudgetCapsSchema, CATEGORY_CAP_KEYS, EVOLUTION_COST_CATEGORIES, canonicalizeManifest, type BudgetCaps, type EvolutionCostCategory } from "../constitution.ts";

/**
 * WP-EV0 (HF2 kap. 29/31 pkt. 18, PC2): GENERERT visning av Evolution-takene, faktisk forbruk, run-rate og eier-tid for `docs/PROJECT_STATUS.md`.
 * Det SIGNERTE manifestet er kilden (øre/minutter) - et markdown-dokument kan ikke være en autoritet - og forbruket kommer KUN fra et innsendt forbruksbilde
 * (`UsageSnapshot`, f.eks. `--usage <fil.json>`): det finnes ingen varig forbrukskilde i denne pakken (forbruksregisteret er DEFERRED til WP-EV0b). Alt som ikke er målt
 * står som «ikke målt», ALDRI som 0, og en delsum er aldri en total. Ren logikk: samme input gir byte-lik utdata (tidspunktet gis inn), og visningen skriver aldri
 * `issued_by` (kan være et navn).
 *
 * INPUT VALIDERES (`renderEvolutionStatusBlock` kaster `StatusBlockInputError`): tidspunktet må være et ekte ISO-UTC-tidspunkt, koden en enkel identifikator, digesten 64 hex, takene
 * det strenge 12-felts-skjemaet og forbruksbildet `UsageSnapshotSchema` - så ingen innsendt tekst kan sette inn en markør eller en tabellrad i blokken.
 *
 * `--check` (`checkStatusBlock`) er ikke bare en sjekk av kontrollinjen: de manifestavledede linjene (kapp pr. kategori og totalt, grensene, ukebudsjettet, taket pr. endring og -
 * når konstitusjonen er kjent - status- og digest-linjen) RE-RENDERES fra manifestet og sammenlignes med blokken, og kontrollinjen har en `body_sha256` over resten av blokken
 * (en håndredigering hvor som helst gir funn). Dette er en vakt mot uhell, ikke mot en som med vilje regner ut hashene på nytt: kilden er alltid det signerte manifestet.
 */
export const STATUS_BLOCK_BEGIN = "<!-- EVOLUTION_STATUS_BEGIN -->";
export const STATUS_BLOCK_END = "<!-- EVOLUTION_STATUS_END -->";

export class StatusBlockInputError extends Error {
  readonly code = "status_block_input_invalid";
  constructor(readonly field: string) {
    super(`status_block_input_invalid:${field}`);
    this.name = "StatusBlockInputError";
  }
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isLeapYear = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysInMonth = (year: number, month: number): number => (month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]!);

/** Et ekte ISO-8601 UTC-tidspunkt `ÅÅÅÅ-MM-DDTHH:MM:SS(.fff)Z` (1-3 desimaler): ekte kalenderdato og klokkeslett (31. februar, 24:00 og 60 sekunder er ugyldige). */
export function isValidUtcTimestamp(text: unknown): text is string {
  const m = typeof text === "string" ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?Z$/.exec(text) : null;
  if (m === null) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month) && hour <= 23 && minute <= 59 && second <= 59;
}

/** En ekte kalenderdato `ÅÅÅÅ-MM-DD` som er en MANDAG (UTC) - ISO-ukens start. */
function isRealMonday(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (m === null) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return false;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  return d.getUTCDay() === 1;
}

/** Øvre grenser som holder et forbruksbilde fornuftig (og aritmetikken i run-raten trygg): 1e12 øre (10 mrd kr), 10 080 minutter i en uke, 1 mill. endringer. */
const MAX_ORE = 1_000_000_000_000;
const MINUTES_PER_WEEK = 7 * 24 * 60;
const MAX_CHANGES = 1_000_000;
const boundedCount = (max: number) => z.number().int().min(0).max(max).nullable();

/** Målt forbruk for en kalendermåned og en ISO-uke. `null` = IKKE MÅLT (aldri 0). */
export const UsageSnapshotSchema = z
  .object({
    /** UTC-kalendermåned `ÅÅÅÅ-MM` forbruket gjelder. */
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    /** Dager gått av måneden inkludert i dag (dag-i-måneden); grunnlaget for run-rate-prognosen. */
    days_elapsed: z.number().int().min(1).max(31),
    /** Må være det faktiske antallet dager i `month` (februar har 28 eller 29, ikke 31). */
    days_in_month: z.number().int().min(28).max(31),
    spend_ore: z.object({ radar: boundedCount(MAX_ORE), eval: boundedCount(MAX_ORE), redteam: boundedCount(MAX_ORE), shadow: boundedCount(MAX_ORE), review: boundedCount(MAX_ORE) }).strict(),
    /** Mandag (UTC) i uken eier-tiden gjelder, `ÅÅÅÅ-MM-DD` (en ekte dato som er en mandag). */
    week_start: z.string().refine(isRealMonday, { message: "week_start_must_be_a_real_monday" }),
    owner_minutes_week: boundedCount(MINUTES_PER_WEEK),
    /** Autonome (E0/E1) merger denne uken. */
    autonomous_changes_week: boundedCount(MAX_CHANGES)
  })
  .strict()
  .superRefine((s, ctx) => {
    if (s.days_elapsed > s.days_in_month) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "days_elapsed_above_days_in_month", path: ["days_elapsed"] });
    const [year, month] = [Number(s.month.slice(0, 4)), Number(s.month.slice(5, 7))] as [number, number];
    if (s.days_in_month !== daysInMonth(year, month)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "days_in_month_does_not_match_month", path: ["days_in_month"] });
  });
export type UsageSnapshot = z.infer<typeof UsageSnapshotSchema>;

export interface StatusConstitution {
  version: number;
  digest: string;
  /** true = signatur og festet nøkkel verifisert; false = IKKE verifisert (utkast); null = ukjent. Kun `true` gjør takene autoritative. */
  signed: boolean | null;
  /** Feilkoden når `signed` ikke er true (f.eks. `constitution_unsigned`). */
  verification_code: string | null;
}

export interface EvolutionStatusInput {
  /** ISO-tidspunkt for genereringen (gis inn: deterministisk utdata). */
  generated_at: string;
  constitution: StatusConstitution;
  caps: BudgetCaps;
  /** null = ingen forbruksdata levert (alt vises som «ikke målt»). */
  usage: UsageSnapshot | null;
}

const NOT_MEASURED = "ikke målt";
const CATEGORY_LABEL: Record<EvolutionCostCategory, string> = {
  radar: "Radar", eval: "Evaluering", redteam: "Red team", shadow: "Shadow/canary", review: "Uavhengig review"
};

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const kr = (ore: number): string => `${Math.trunc(ore / 100)},${String(ore % 100).padStart(2, "0")}`;
const percent = (part: number, whole: number): string => `${((part / whole) * 100).toFixed(1).replace(".", ",")} %`;
const hours = (minutes: number): string => `${(minutes / 60).toFixed(1).replace(".", ",")} t`;
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Validerer inputen til `renderEvolutionStatusBlock`. Kaster `StatusBlockInputError` med feltet som er ugyldig. */
function assertInput(input: unknown): asserts input is EvolutionStatusInput {
  const bad = (field: string): never => {
    throw new StatusBlockInputError(field);
  };
  if (!isRecord(input)) return bad("input");
  if (!isValidUtcTimestamp(input["generated_at"])) bad("generated_at");
  const c = input["constitution"];
  if (!isRecord(c)) return bad("constitution");
  if (typeof c["version"] !== "number" || !Number.isSafeInteger(c["version"]) || c["version"] < 1) bad("constitution.version");
  if (typeof c["digest"] !== "string" || !/^[0-9a-f]{64}$/.test(c["digest"])) bad("constitution.digest");
  if (c["signed"] !== true && c["signed"] !== false && c["signed"] !== null) bad("constitution.signed");
  if (c["verification_code"] !== null && !(typeof c["verification_code"] === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(c["verification_code"]))) bad("constitution.verification_code");
  if (!BudgetCapsSchema.safeParse(input["caps"]).success) bad("caps");
  if (input["usage"] !== null && !UsageSnapshotSchema.safeParse(input["usage"]).success) bad("usage");
}

// --- Linjene som avledes av manifestet alene: brukes BÅDE av renderingen og av `checkStatusBlock` (én definisjon, ingen duplisert mal). ---
const statusText = (c: StatusConstitution): string =>
  c.signed === true ? "SIGNERT og verifisert (festet nøkkel)"
  : c.signed === false ? `UTKAST - IKKE signert/verifisert (${c.verification_code ?? "ukjent feil"}): takene er IKKE autoritative ennå`
  : "ukjent (kunne ikke verifiseres her): takene er IKKE bekreftet";
const constitutionLine = (c: StatusConstitution): string => `- **Konstitusjon:** versjon ${c.version} - ${statusText(c)}`;
const digestLine = (c: StatusConstitution): string => `- **Digest:** \`${c.digest.slice(0, 12)}\` (første 12 tegn)`;
const costRowPrefix = (label: string, capOre: number): string => `| ${label} | ${kr(capOre)} | `;
const limitsLine = (caps: BudgetCaps): string =>
  `**Grenser fra manifestet:** auto-merger ${caps.max_auto_merges_per_day}/døgn · deploys ${caps.max_deploys_per_day}/døgn og ${caps.max_deploys_per_hour}/time · ` +
  `E2-forslag til eier ${caps.max_owner_proposals_per_day}/døgn (forbruket telles av budsjettlåsen fra endringsregisteret, ikke av denne visningen)`;
const weekBudgetLine = (caps: BudgetCaps): string => `| Ukebudsjett | ${hours(caps.owner_time_budget_minutes_per_week)} (${caps.owner_time_budget_minutes_per_week} min) |`;
const changeCapLine = (caps: BudgetCaps): string => `| Tak pr. autonom endring | ${caps.max_owner_minutes_per_autonomous_change} min |`;

interface DerivedLine {
  /** Stabil id i funnet `status_block_derived_line_stale:<id>`. */
  id: string;
  text: string;
  /** `line` = hele linjen skal være lik; `prefix` = linjen skal BEGYNNE med teksten (resten av en kostnadsrad er forbruk). */
  match: "line" | "prefix";
}

/** Linjene en blokk MÅ ha for dette manifestet (og, når konstitusjonen er kjent, status- og digest-linjen), i fast rekkefølge. */
export function manifestDerivedLines(caps: BudgetCaps, constitution?: StatusConstitution): DerivedLine[] {
  const lines: DerivedLine[] = [];
  if (constitution !== undefined) {
    lines.push({ id: "constitution", text: constitutionLine(constitution), match: "line" }, { id: "digest", text: digestLine(constitution), match: "line" });
  }
  for (const c of EVOLUTION_COST_CATEGORIES) lines.push({ id: `cap:${c}`, text: costRowPrefix(CATEGORY_LABEL[c], caps[CATEGORY_CAP_KEYS[c]]), match: "prefix" });
  lines.push(
    { id: "cap:total", text: costRowPrefix("Totalt Evolution", caps.max_evolution_cost_ore_per_month), match: "prefix" },
    { id: "limits", text: limitsLine(caps), match: "line" },
    { id: "week_budget", text: weekBudgetLine(caps), match: "line" },
    { id: "change_cap", text: changeCapLine(caps), match: "line" }
  );
  return lines;
}

function costRow(label: string, capOre: number, actual: number | null, usage: UsageSnapshot | null): string {
  const prefix = costRowPrefix(label, capOre);
  if (actual === null) return `${prefix}${NOT_MEASURED} | ${NOT_MEASURED} | ${NOT_MEASURED} | ${NOT_MEASURED} |`;
  const projected = usage === null ? null : Math.round((actual * usage.days_in_month) / usage.days_elapsed);
  const used = capOre > 0 ? percent(actual, capOre) : "-";
  let status: string;
  if (capOre === 0) status = actual > 0 ? "OVER TAKET (tak 0)" : "stengt (tak 0)";
  else if (actual > capOre) status = "OVER TAKET";
  else if (projected !== null && projected > capOre) status = "prognose over taket";
  else status = "innenfor";
  return `${prefix}${kr(actual)} | ${used} | ${projected === null ? NOT_MEASURED : kr(projected)} | ${status} |`;
}

const CONTROL_PREFIX = "<!-- evolution-status:";
const CONTROL_LINE_ANY = /^<!-- evolution-status: .* -->$/;
const MARKER_LINE = /^<!-- evolution-status: constitution_version=(\d+) caps_sha256=([0-9a-f]{64}) body_sha256=([0-9a-f]{64}) -->$/m;

/** SHA-256 av blokken (LF-linjeskift) uten kontrollinjen og uten avsluttende blanke: det kontrollinjens `body_sha256` dekker. */
function bodyHash(blockLf: string): string {
  return sha256(blockLf.split("\n").filter((l) => !CONTROL_LINE_ANY.test(l)).join("\n").trimEnd());
}

/** Selve blokken (Markdown, norsk) mellom `STATUS_BLOCK_BEGIN` og `STATUS_BLOCK_END`. Kaster `StatusBlockInputError` ved ugyldig input. */
export function renderEvolutionStatusBlock(input: EvolutionStatusInput): string {
  assertInput(input);
  const { caps, constitution, usage } = input;
  const out: string[] = [STATUS_BLOCK_BEGIN];
  out.push("### Evolution: planlagt forbruk, faktisk forbruk, run-rate og eier-tid", "");
  out.push(
    "> GENERERT visning - rediger ikke for hånd. Kilden til takene er den signerte konstitusjonen (øre og minutter); faktisk forbruk kommer fra et innsendt forbruksbilde (ingen varig forbrukskilde ennå). " +
      `Det som ikke er målt står som «${NOT_MEASURED}», aldri som 0.`,
    `> Generert ${input.generated_at}.`, ""
  );
  out.push(constitutionLine(constitution), digestLine(constitution), "");

  const month = usage === null ? "" : ` for ${usage.month}, dag ${usage.days_elapsed} av ${usage.days_in_month}`;
  out.push(`**Kostnad (kr pr. kalendermåned${month})**`, "");
  out.push("| Kategori | Planlagt (tak) | Faktisk hittil | Brukt | Run-rate (prognose måned) | Status |", "|---|---:|---:|---:|---:|---|");
  const spend = usage?.spend_ore ?? null;
  for (const c of EVOLUTION_COST_CATEGORIES) out.push(costRow(CATEGORY_LABEL[c], caps[CATEGORY_CAP_KEYS[c]], spend === null ? null : spend[c], usage));
  const known = spend === null ? null : EVOLUTION_COST_CATEGORIES.map((c) => spend[c]);
  const total = known === null || known.some((v) => v === null) ? null : known.reduce<number>((n, v) => n + (v as number), 0);
  out.push(costRow("Totalt Evolution", caps.max_evolution_cost_ore_per_month, total, usage), "");

  out.push(limitsLine(caps), "");

  out.push("**Eier-tid**", "", "| Mål | Verdi |", "|---|---|");
  const weekCap = caps.owner_time_budget_minutes_per_week;
  out.push(weekBudgetLine(caps));
  const weekLabel = usage === null ? "Brukt denne uken" : `Brukt denne uken (fra ${usage.week_start})`;
  const ownerMinutes = usage?.owner_minutes_week ?? null;
  if (ownerMinutes === null) out.push(`| ${weekLabel} | ${NOT_MEASURED} |`);
  else {
    const pct = weekCap > 0 ? ` · ${percent(ownerMinutes, weekCap)}` : "";
    const flag = weekCap === 0 ? (ownerMinutes > 0 ? " · over budsjettet (tak 0)" : "") : ownerMinutes > weekCap ? " · OVER BUDSJETTET" : "";
    out.push(`| ${weekLabel} | ${hours(ownerMinutes)} (${ownerMinutes} min)${pct}${flag} |`);
  }
  out.push(changeCapLine(caps));
  const changes = usage?.autonomous_changes_week ?? null;
  out.push(`| Autonome endringer denne uken | ${changes === null ? NOT_MEASURED : changes} |`);
  const perChange = ownerMinutes === null || changes === null ? NOT_MEASURED : changes === 0 ? "ingen autonome endringer" : `${(ownerMinutes / changes).toFixed(1).replace(".", ",")} min`;
  out.push(`| Eier-minutter pr. autonom endring (snitt) | ${perChange} |`, "");

  const caveats: string[] = [];
  if (usage === null) caveats.push("Faktisk forbruk er IKKE målt: ingen forbruksdata ble levert (generatoren viser aldri 0 for noe som ikke er målt).");
  else {
    for (const c of EVOLUTION_COST_CATEGORIES) if (usage.spend_ore[c] === null) caveats.push(`Forbruk for ${CATEGORY_LABEL[c].toLowerCase()} er ikke målt.`);
    if (usage.owner_minutes_week === null) caveats.push("Eier-tid denne uken er ikke målt.");
    if (usage.autonomous_changes_week === null) caveats.push("Antall autonome endringer denne uken er ikke målt.");
  }
  caveats.push("Run-rate er et enkelt snitt (faktisk hittil ÷ dager gått × dager i måneden), ikke en garanti.");
  out.push("**Forbehold**", "", ...caveats.map((c) => `- ${c}`), "", STATUS_BLOCK_END, "");

  // Kontrollinjen kommer rett etter BEGIN: versjon, SHA-256 av de kanoniske takene og SHA-256 av resten av blokken.
  const control = `${CONTROL_PREFIX} constitution_version=${constitution.version} caps_sha256=${sha256(canonicalizeManifest(caps))} body_sha256=${sha256(out.join("\n").trimEnd())} -->`;
  return [out[0]!, control, ...out.slice(1)].join("\n");
}

/** Finner blokken (inkl. markørene) i et dokument. `null` = ingen markører; kaster aldri. Ødelagte markører (feil antall/rekkefølge) gir `"malformed"` via `locate`. */
function locate(markdown: string): { start: number; end: number } | "malformed" | null {
  const begins = [...markdown.matchAll(new RegExp(STATUS_BLOCK_BEGIN, "g"))].map((m) => m.index as number);
  const ends = [...markdown.matchAll(new RegExp(STATUS_BLOCK_END, "g"))].map((m) => m.index as number);
  if (begins.length === 0 && ends.length === 0) return null;
  if (begins.length !== 1 || ends.length !== 1 || ends[0]! < begins[0]!) return "malformed";
  return { start: begins[0]!, end: ends[0]! + STATUS_BLOCK_END.length };
}

export function extractStatusBlock(markdown: string): string | null {
  const at = locate(markdown);
  return at === null || at === "malformed" ? null : markdown.slice(at.start, at.end);
}

/** Er `block` (LF) en hel, enkelt blokk: nøyaktig én BEGIN først, nøyaktig én END sist og nøyaktig én kontrollinje? */
function isWellFormedBlock(blockLf: string): boolean {
  const at = locate(blockLf);
  if (at === null || at === "malformed" || at.start !== 0 || blockLf.slice(at.end).trim() !== "") return false;
  return blockLf.split("\n").filter((l) => l.startsWith(CONTROL_PREFIX)).length === 1 && MARKER_LINE.test(blockLf);
}

/**
 * Erstatter blokken mellom markørene og bevarer dokumentets linjeskift (CRLF-dokument gir CRLF-blokk). `null` hvis dokumentet mangler (eller har ødelagte) markører, ELLER hvis `block`
 * ikke selv er en hel enkelt blokk (én BEGIN først, én END sist, én kontrollinje) - den som setter inn blokken første gang gjør det bevisst for hånd.
 */
export function spliceStatusBlock(markdown: string, block: string): string | null {
  const at = locate(markdown);
  if (at === null || at === "malformed") return null;
  const blockLf = block.replace(/\r\n/g, "\n");
  if (!isWellFormedBlock(blockLf)) return null;
  const crlf = markdown.startsWith("\r\n", at.start + STATUS_BLOCK_BEGIN.length);
  const body = blockLf.trimEnd();
  return `${markdown.slice(0, at.start)}${crlf ? body.replace(/\n/g, "\r\n") : body}${markdown.slice(at.end)}`;
}

export interface StatusCheckManifest {
  version: number;
  caps: BudgetCaps;
  /** Når den er kjent (CLI-en verifiserer konstitusjonen først) sjekkes også status- og digest-linjen: «UTKAST» kan ikke byttes til «SIGNERT» for hånd. */
  constitution?: StatusConstitution;
}

/**
 * Doc-vakt: blokken i PROJECT_STATUS kan ikke avvike fra det signerte manifestet. Tom liste = i orden. Funn: `status_block_missing` (ingen markører - kalleren avgjør om det er en feil),
 * `status_block_malformed`, `status_block_marker_missing` (kontrollinjen er fjernet/ødelagt), `status_block_version_stale:<i blokken>!=<i manifestet>` og `status_block_caps_stale` (blokken
 * er foreldet: generer den på nytt), og for en blokk som hevder å være ajour: `status_block_body_modified` (SHA-256 av blokken stemmer ikke med kontrollinjen) og
 * `status_block_derived_line_stale:<id>` (en manifestavledet linje er endret, fjernet eller duplisert; se `manifestDerivedLines`). Linjeskift (LF/CRLF) spiller ingen rolle.
 */
export function checkStatusBlock(markdown: string, manifest: StatusCheckManifest): string[] {
  const at = locate(markdown);
  if (at === null) return ["status_block_missing"];
  if (at === "malformed") return ["status_block_malformed"];
  const block = markdown.slice(at.start, at.end).replace(/\r\n/g, "\n");
  const lines = block.split("\n");
  if (lines.filter((l) => l.startsWith(CONTROL_PREFIX)).length > 1) return ["status_block_malformed"];
  const marker = MARKER_LINE.exec(block);
  if (marker === null) return ["status_block_marker_missing"];
  const findings: string[] = [];
  if (Number(marker[1]) !== manifest.version) findings.push(`status_block_version_stale:${marker[1]}!=${manifest.version}`);
  if (marker[2] !== sha256(canonicalizeManifest(manifest.caps))) findings.push("status_block_caps_stale");
  if (findings.length > 0) return findings; // foreldet blokk: den skal genereres på nytt, ikke etterforskes linje for linje
  if (marker[3] !== bodyHash(block)) findings.push("status_block_body_modified");
  for (const derived of manifestDerivedLines(manifest.caps, manifest.constitution)) {
    const matches = lines.filter((l) => (derived.match === "line" ? l === derived.text : l.startsWith(derived.text))).length;
    if (matches !== 1) findings.push(`status_block_derived_line_stale:${derived.id}`);
  }
  return findings;
}
