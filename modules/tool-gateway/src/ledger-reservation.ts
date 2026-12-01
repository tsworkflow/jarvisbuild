/**
 * WP-T1 fiks-1 (B-F2/B-F3): ferdigstillingen av en ledger-rad er bundet til DEN reservasjonen kallet selv tok.
 *
 * Problemet: ferdigstillingen (`UPDATE tool_executions ... WHERE idempotency_key = $1 AND status = 'reserved'`) kjenner ikke igjen HVILKEN reservasjon den hører til. Med avstemmingen (K5, `JARVIS_TOOL_LEDGER_RECONCILE=on`) kan en
 * `reserved`-rad forlate `reserved` mens kallet fortsatt lever (sveip -> `unknown_outcome`, eierens `not_executed` -> `failed`, et nytt forsøk re-armerer raden til `reserved`). Det GAMLE kallet kunne da fullføre og skrive resultatet sitt inn i
 * den NYE reservasjonen (to leverandørmutasjoner, én ledger-rad), og når raden bare var flyttet til `unknown_outcome` traff UPDATE-en 0 rader uten at noen leste antallet: kalleren fikk `ok: true` mens ledgeren sto ukjent uten spor.
 *
 * Løsningen (to deler):
 *  1. TELLEREN: ferdigstillingen leser alltid `rowCount`. 0 rader = reservasjonen er ikke lenger kallets (flyttet, avgjort eller erstattet): kalleren får en ærlig status (`postcondition_unverified:ledger_finalize_failed`, klasse D-varsel `unverified`
 *     med leverandørens referanse) og revisjonsraden `tool.ledger_finalize_lost` bærer referansen. Dette er en ren lesing av et svar gatewayen allerede fikk (ingen SQL-endring).
 *  2. BINDINGEN: reservasjonen (INSERT eller re-arm) gir tilbake sitt eget tidsstempel (`executed_at`, tekstform: pg-driveren runder timestamptz til millisekund, så en `Date`-parameter ville aldri vært lik den lagrede mikrosekund-verdien),
 *     og ferdigstilling/frigivelse/før-tilstand-oppdatering krever `executed_at = <tidsstempelet>`. Et re-arm setter alltid en NY `executed_at`, så et gammelt kalls ferdigstilling treffer ikke den nye reservasjonen.
 *     Bindingen endrer SQL-en, og er derfor KUN på når avstemmingen er på (`JARVIS_TOOL_LEDGER_RECONCILE=on`, leses per kall som `JARVIS_TOOL_REQUEST_DIGEST`; api OG worker kjører gatewayen, så flagget går til begge prosesser): uten avstemming kan ingen
 *     annen enn kallet selv flytte en `reserved`-rad, og SQL-en er da byte-lik main (flagg AV = main).
 */

/** Årsakskoden i revisjonsraden `tool.ledger_finalize_lost` (kallet fullførte, men reservasjonen var ikke lenger dets). */
export const LEDGER_FINALIZE_LOST = "ledger_finalize_lost";

/** Er avstemmingen slått på i denne prosessen? Samme tolkning som `parseLedgerReconcileConfig` (kun eksakt `on`), men uten å kaste: en feil verdi stopper api ved oppstart, og worker leser kun «på/ikke på». */
export function ledgerReconcileFlagOn(env: Record<string, string | undefined> = process.env): boolean {
  return (env["JARVIS_TOOL_LEDGER_RECONCILE"] ?? "").trim().toLowerCase() === "on";
}

/** Tillegg til INSERT/re-arm som gir reservasjonens eget tidsstempel tilbake (tekstform, mikrosekund-presisjon). */
export const RESERVED_AT_RETURNING = " RETURNING executed_at::text AS reserved_at";

/** Tillegg til UPDATE ... WHERE som binder en endring til reservasjonen (`$n` = tidsstempelet fra `RESERVED_AT_RETURNING`). */
export function reservedAtGuard(paramIndex: number): string {
  return ` AND executed_at = $${paramIndex}::timestamptz`;
}

/** Tidsstempelet en INSERT/re-arm ga tilbake (`undefined` når bindingen er av eller raden ikke ble returnert). */
export function reservedAtOf(result: { rows: unknown[] }): string | undefined {
  const value = (result.rows[0] as { reserved_at?: unknown } | undefined)?.reserved_at;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
