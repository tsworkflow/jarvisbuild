import { readFileSync } from "node:fs";
import type { BudgetCaps } from "../src/index.ts";

/**
 * WP-EV0 fix2 (B-N1): testgrunnlag som gjør at CI er grønn BÅDE før og etter eierens signering.
 *
 * `config/evolution/constitution.v1.json` er et UTKAST i dag (`issued_by: UNSIGNED-DRAFT-...`, UTKAST-merknad, konservative startverdier). Eieren fyller ut `issued_by`, fjerner/omskriver merknaden, kan endre
 * tallene og kan øke versjonen, og legger `.sig` + `.pub.pem` i `config/evolution/` i samme PR. Tester som leste det innsjekkede manifestet og forutsatte at det var et utkast ble røde i den PR-en (B-N1).
 *
 * Derfor: tester som trenger «et utkast» (eller bestemte startverdier) BYGGER det selv her: reglene (`protected_paths`, `e3_actions`, `e1_allowlist`) leses fra det innsjekkede manifestet (så testene
 * fortsatt prøver de ekte reglene), men de feltene eieren redigerer (`issued_by`, `notes`, `version`, `issued_at`, `budget_caps`) pinnes her. Det innsjekkede manifestet i seg selv testes kun mot invarianter
 * som gjelder i begge tilstander (`checkedInManifest`).
 */
export const CHECKED_IN_MANIFEST_URL = new URL("../../../config/evolution/constitution.v1.json", import.meta.url);

/** Det som står i repoet NÅ: utkastet før eierens signering, det utfylte manifestet etterpå. Aldri bruk dette som «utkast». */
export const checkedInManifest = (): Record<string, unknown> => JSON.parse(readFileSync(CHECKED_IN_MANIFEST_URL, "utf8")) as Record<string, unknown>;

/** Utkastets draft-markører (det verktøyet nekter å signere). */
export const DRAFT_ISSUED_BY = "UNSIGNED-DRAFT-fixture";
export const DRAFT_NOTES = "UTKAST - eier MÅ vurdere før signering (testfixtur: ikke eierens tekst).";

/** Utkastets startverdier slik pakken leverte dem (WP-EV0): 100 kr/mnd totalt, 4 t/uke eier-tid, 15 min pr. endring, 1 deploy/time, 3/døgn. Kategoriene summerer nøyaktig til totalen. */
export const DRAFT_CAPS: Readonly<BudgetCaps> = Object.freeze({
  max_auto_merges_per_day: 5,
  max_deploys_per_day: 3,
  max_deploys_per_hour: 1,
  max_owner_proposals_per_day: 10,
  max_evolution_cost_ore_per_month: 10_000,
  max_radar_cost_ore_per_month: 2_000,
  max_eval_cost_ore_per_month: 3_000,
  max_redteam_cost_ore_per_month: 1_500,
  max_shadow_cost_ore_per_month: 1_500,
  max_review_cost_ore_per_month: 2_000,
  owner_time_budget_minutes_per_week: 240,
  max_owner_minutes_per_autonomous_change: 15
});

/** Et UTKAST bygget i testen: det innsjekkede manifestets regler + pinnede eier-felt. Gir de samme funnene (`draft_marker_in_issued_by`, `draft_marker_in_notes`) uansett hva som er signert i repoet. */
export function draftManifest(): Record<string, unknown> {
  return {
    ...checkedInManifest(),
    schema_version: 2,
    version: 2,
    issued_at: "2026-11-26T00:00:00.000Z",
    issued_by: DRAFT_ISSUED_BY,
    notes: DRAFT_NOTES,
    budget_caps: { ...DRAFT_CAPS }
  };
}
