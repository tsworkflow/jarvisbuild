import { z } from "zod";

/**
 * K6 (WP-MCE0, E16/E17/N06): NORMALISERTE KPI-er. Aggregat-cachen kan kun bære verdier som er (a) registrert i et metrikkregister (utviklerdefinert, ikke selskapsdata) og
 * (b) et typet SKALAR-skjema: et tall eller en etikett fra en LUKKET liste. Det finnes ingen fritekst, ingen rader/lister/objekter og ingen identifikatorfelt i en verdi,
 * så en cache-oppføring kan aldri bli en kopi av selskapets kildedata, en kunde-/dokumentliste eller en hemmelighet. En metrikk som ikke er registrert avvises.
 */

export class MetricDefinitionError extends Error {
  readonly issues: readonly string[];
  constructor(message: string, issues: readonly string[] = []) {
    super(message);
    this.name = "MetricDefinitionError";
    this.issues = issues;
  }
}

export class KpiValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KpiValueError";
  }
}

export const METRIC_ID_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
export const MetricIdSchema = z.string().regex(METRIC_ID_PATTERN);
/** Metrikkskjemaets versjon (inngår i cache-nøkkelen): en endret definisjon er en NY versjon, aldri en stille endring av en eksisterende. */
export const MetricVersionSchema = z.number().int().min(1).max(1_000_000);

const STATUS_LABEL_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
const StatusLabelSchema = z.string().regex(STATUS_LABEL_PATTERN);
/** ISO 4217-lignende valutakode (tre store bokstaver). */
const CurrencySchema = z.string().regex(/^[A-Z]{3}$/);
const NonNegativeSafeInt = z.number().int().nonnegative().safe();

export const KPI_KINDS = Object.freeze(["count", "amount_minor", "duration_ms", "ratio", "status"] as const);
export type KpiKind = (typeof KPI_KINDS)[number];

/** En normalisert KPI-verdi. Penger er alltid i minste enhet (heltall) med valuta; forhold er 0-1; status er en etikett fra definisjonens lukkede liste. */
export const KpiValueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("count"), value: NonNegativeSafeInt }).strict(),
  z.object({ kind: z.literal("amount_minor"), value: z.number().int().safe(), currency: CurrencySchema }).strict(),
  z.object({ kind: z.literal("duration_ms"), value: NonNegativeSafeInt }).strict(),
  z.object({ kind: z.literal("ratio"), value: z.number().min(0).max(1) }).strict(),
  z.object({ kind: z.literal("status"), label: StatusLabelSchema }).strict()
]);
export type KpiValue = z.infer<typeof KpiValueSchema>;

const SUMMABLE_ROLLUPS = Object.freeze(["sum", "min", "max"] as const);
const ORDERED_ROLLUPS = Object.freeze(["min", "max"] as const);
export type MetricRollup = (typeof SUMMABLE_ROLLUPS)[number];

const definitionBase = { metric_id: MetricIdSchema, version: MetricVersionSchema };

/**
 * Definisjonen av en metrikk: hva verdien er (type, valuta, tillatte statusetiketter) og hvordan bidragene fra flere entiteter slås sammen (`rollup`). `sum` finnes kun for
 * størrelser som kan summeres (antall, beløp, varighet); forhold og status kan bare få min/maks (et gjennomsnitt av forhold uten vekter er meningsløst). For status er
 * etikettenes REKKEFØLGE alvorlighetsgraden (siste = verst).
 */
export const MetricDefinitionSchema = z.discriminatedUnion("kind", [
  z.object({ ...definitionBase, kind: z.literal("count"), rollup: z.enum(SUMMABLE_ROLLUPS) }).strict(),
  z.object({ ...definitionBase, kind: z.literal("amount_minor"), currency: CurrencySchema, rollup: z.enum(SUMMABLE_ROLLUPS) }).strict(),
  z.object({ ...definitionBase, kind: z.literal("duration_ms"), rollup: z.enum(SUMMABLE_ROLLUPS) }).strict(),
  z.object({ ...definitionBase, kind: z.literal("ratio"), rollup: z.enum(ORDERED_ROLLUPS) }).strict(),
  z
    .object({
      ...definitionBase,
      kind: z.literal("status"),
      labels: z
        .array(StatusLabelSchema)
        .min(2)
        .max(8)
        .refine((labels) => new Set(labels).size === labels.length, { message: "duplicate_labels" }),
      rollup: z.enum(ORDERED_ROLLUPS)
    })
    .strict()
]);
export type MetricDefinition = z.infer<typeof MetricDefinitionSchema>;

export interface MetricRegistry {
  /** Definisjonen for (metrikk, versjon), eller `undefined`. Ukjent metrikk kan aldri caches. */
  get(metricId: string, version: number): MetricDefinition | undefined;
  list(): readonly MetricDefinition[];
}

function deepFreezeDefinition(definition: MetricDefinition): MetricDefinition {
  if (definition.kind === "status") Object.freeze(definition.labels);
  return Object.freeze(definition);
}

/**
 * Regner cachen en metrikk som FINANS (pengebeløp)? I dag: kun `amount_minor`, den ene KPI-typen som entydig er penger. Avgrensningen er bevisst smal og ærlig: andre KPI-typer kan
 * være finansavledet (en margin som `ratio`, en forfalt-faktura-teller som `count`, en likviditetsstatus), men det kan ikke avgjøres av typen alene. Full løsning er en eksplisitt
 * dataklasse `finance` på `MetricDefinition` (DEFERRED til MCE3, sammen med utelatelse uten step-up); inntil da rydder `finance_restricted` kun pengebeløp-metrikker, og alle visninger
 * oppgir de restricted entitetene (`AggregateView.restricted_finance_entity_ids`) så den som viser dem kan håndheve step-up også for metrikker cachen ikke klassifiserer som finans.
 */
export function isFinanceMetric(definition: MetricDefinition): boolean {
  return definition.kind === "amount_minor";
}

/** Bygger et uforanderlig register. Ugyldig definisjon eller duplikat (metrikk, versjon) kaster `MetricDefinitionError`. */
export function createMetricRegistry(definitions: readonly MetricDefinition[]): MetricRegistry {
  const byKey = new Map<string, MetricDefinition>();
  for (const candidate of definitions) {
    const parsed = MetricDefinitionSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new MetricDefinitionError("invalid_metric_definition", parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}:${issue.code}`));
    }
    const definition = parsed.data;
    const key = `${definition.metric_id}@${definition.version}`;
    if (byKey.has(key)) throw new MetricDefinitionError("duplicate_metric_definition", [key]);
    byKey.set(key, deepFreezeDefinition(definition));
  }
  const frozen = Object.freeze([...byKey.values()]);
  return Object.freeze({
    get: (metricId: string, version: number): MetricDefinition | undefined => byKey.get(`${metricId}@${version}`),
    list: (): readonly MetricDefinition[] => frozen
  });
}

/** Parser en verdi og sjekker den mot definisjonen (type, valuta, etikett i den lukkede listen). Kaster `KpiValueError`. */
export function validateKpiValue(definition: MetricDefinition, value: unknown): KpiValue {
  let parsed: ReturnType<typeof KpiValueSchema.safeParse>;
  try {
    parsed = KpiValueSchema.safeParse(value);
  } catch {
    throw new KpiValueError("invalid_kpi_value");
  }
  if (!parsed.success) throw new KpiValueError("invalid_kpi_value");
  const kpi = parsed.data;
  if (kpi.kind !== definition.kind) throw new KpiValueError("kpi_kind_mismatch");
  if (kpi.kind === "amount_minor" && definition.kind === "amount_minor" && kpi.currency !== definition.currency) throw new KpiValueError("kpi_currency_mismatch");
  if (kpi.kind === "status" && definition.kind === "status" && !definition.labels.includes(kpi.label)) throw new KpiValueError("kpi_label_not_allowed");
  return Object.freeze(kpi);
}

function numericOf(value: KpiValue): number {
  if (value.kind === "status") throw new KpiValueError("status_is_not_numeric");
  return value.value;
}

/**
 * Slår sammen verdiene (kun de AUTORISERTE bidragene: kalleren filtrerer FØR) etter definisjonens `rollup`. `null` når det ikke finnes verdier, eller når en sum ikke kan
 * representeres eksakt (aldri en avrundet sum). Alle verdier må være gyldige mot definisjonen.
 */
export function rollupKpi(definition: MetricDefinition, values: readonly KpiValue[]): KpiValue | null {
  if (values.length === 0) return null;
  const checked = values.map((value) => validateKpiValue(definition, value));
  if (definition.kind === "status") {
    const rank = (value: KpiValue): number => (value.kind === "status" ? definition.labels.indexOf(value.label) : -1);
    const chosen = checked.reduce((best, value) => (definition.rollup === "max" ? (rank(value) > rank(best) ? value : best) : rank(value) < rank(best) ? value : best));
    return chosen;
  }
  const numbers = checked.map(numericOf);
  let total: number;
  if (definition.rollup === "sum") {
    total = 0;
    for (const n of numbers) {
      total += n;
      if (!Number.isSafeInteger(total)) return null;
    }
  } else {
    total = definition.rollup === "max" ? Math.max(...numbers) : Math.min(...numbers);
  }
  if (definition.kind === "amount_minor") return Object.freeze({ kind: "amount_minor", value: total, currency: definition.currency });
  return Object.freeze({ kind: definition.kind, value: total }) as KpiValue;
}
