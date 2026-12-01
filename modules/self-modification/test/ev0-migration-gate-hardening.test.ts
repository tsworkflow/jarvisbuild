import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GENESIS_HASH, MIGRATION_PHASES, assertLedgerRules, canonicalizeManifest, chainHash, evaluateMigrationStep, migrationStateFromLedger, validateMigrationState,
  type ChangeLedgerInput, type ChangeLedgerRow, type MigrationFacts, type MigrationGateState, type MigrationLedgerRow, type MigrationPhase, type MigrationStepRecord, type MigrationStepRequest
} from "../src/index.ts";

/**
 * WP-EV0 fix1 (B-M4): migrasjonsgatens tilstand kan ikke forfalskes av en rad som mangler E2-klasse, godkjenningsevidens eller deploy-id; «egen deploy» er ikke vakuøs; id-er
 * sammenlignes normalisert; en misdannet tilstand/forespørsel gir `state_inconsistent`/avvisning (aldri et kast); `merged`-rader teller ikke som fullførte trinn; kjeden verifiseres
 * først når hele kjeden er gitt. Gaten sier kun om et trinn FÅR gå til eier: `paths`, `data_impact` og `deploy_id` i et forslag er forslagets egne påstander.
 */
const T0 = Date.parse("2026-12-01T00:00:00.000Z");
const H = 3_600_000;
const DAY = 24 * H;
const iso = (ms: number): string => new Date(ms).toISOString();
const HEAD = "a".repeat(40);
const OTHER_HEAD = "b".repeat(40);
const DIGEST = "d".repeat(64);

const GOOD: MigrationFacts = {
  destructive: false, compatible_with_both_shapes: true, bounded: true, observability: true, pause_and_rollback_plan: "pause jobben; rull tilbake",
  data_quality_ok: true, performance_ok: true, rls_tenant_isolation_ok: true, backup_ok: true, controlled: true, old_path_retained: true, old_shape_unused: true
};
const req = (phase: MigrationPhase, over: Partial<MigrationStepRequest> = {}): MigrationStepRequest => ({
  migration_id: "mig-1", phase, change_id: `chg-new-${phase}`, deploy_id: `dep-new-${phase}`, now: iso(T0 + 60 * DAY), facts: GOOD, ...over
});
const step = (i: number, over: Partial<MigrationStepRecord> = {}): MigrationStepRecord => ({
  phase: MIGRATION_PHASES[i]!, change_id: `chg-${MIGRATION_PHASES[i]}`, deploy_id: `dep-${i}`, completed_at: iso(T0 + i * DAY), ...over
});
const stateAt = (n: number): MigrationGateState => ({ migration_id: "mig-1", steps: Array.from({ length: n }, (_, i) => step(i)) });
const evidenceOf = (phase: string, deploy: string | null | undefined, migrationId = "mig-1") => ({ migration: { migration_id: migrationId, phase, ...(deploy === undefined ? {} : { deploy_id: deploy }) } });

interface RowSpec {
  change_id?: string; change_class?: string; decision?: string; head_sha?: string | null; evidence?: Record<string, unknown>; at?: string; recorded_by?: string;
}
/** En HEL, korrekt hash-kjedet kjede (som `ChangeLedger.all()` gir). */
function chain(specs: RowSpec[]): ChangeLedgerRow[] {
  let prev = GENESIS_HASH;
  return specs.map((s, i) => {
    const base: Omit<ChangeLedgerRow, "entry_hash"> = {
      seq: String(i + 1), change_id: s.change_id ?? `c-${i}`, change_class: s.change_class ?? "E2", decision: s.decision ?? "deployed", constitution_digest: DIGEST, subject: "skjemaendring",
      paths: ["db/x.sql"], branch: "evo/x", head_sha: s.head_sha === undefined ? HEAD : s.head_sha, evidence: canonicalizeManifest(s.evidence ?? {}), recorded_by: s.recorded_by ?? "jarvis-core",
      at_text: s.at ?? `${iso(T0 + i * DAY).replace("Z", "")}123Z`, prev_hash: prev
    };
    const row: ChangeLedgerRow = { ...base, entry_hash: chainHash(base) };
    prev = row.entry_hash;
    return row;
  });
}
/** Et eier-godkjent, utført trinn i fase `i`. */
const goodSpec = (i: number, over: RowSpec = {}): RowSpec => ({
  change_id: `chg-${MIGRATION_PHASES[i]}`, evidence: { approved_by: "platform-operator", approved_head_sha: HEAD, ...evidenceOf(MIGRATION_PHASES[i]!, `dep-${i}`) }, at: iso(T0 + i * DAY), ...over
});
const goodSpecs = (n: number): RowSpec[] => Array.from({ length: n }, (_, i) => goodSpec(i));
const reasonsOf = (state: MigrationGateState, phase: MigrationPhase, over: Partial<MigrationStepRequest> = {}): string[] => evaluateMigrationStep(state, req(phase, over)).reasons;

describe("A: registeret kan ikke forfalskes - hvert trinn må være E2, eier-godkjent og ha en deploy-id (ellers state_inconsistent som blokkerer ALT)", () => {
  it("A1: forfalskningen fra reviewen: fem `deployed` E2-rader UTEN godkjenningsevidens og med `at` 400 timer tilbake -> contract avvises (tidligere: allowed med én gang)", () => {
    const rows = chain(Array.from({ length: 5 }, (_, i) => ({ change_id: `forged-${i}`, evidence: evidenceOf(MIGRATION_PHASES[i]!, `deploy-${i}`), at: iso(T0 - 400 * H + i * 60_000) })));
    const state = migrationStateFromLedger(rows, "mig-1");
    expect(state.steps).toHaveLength(5);
    expect(validateMigrationState(state)).toEqual([1, 2, 3, 4, 5].map((seq) => `state_inconsistent:step_approval_missing:${seq}`));
    const v = evaluateMigrationStep(state, req("contract", { now: iso(T0 + 30 * DAY) }));
    expect(v.allowed).toBe(false);
    expect(v.reasons).toEqual(expect.arrayContaining(["state_inconsistent:step_approval_missing:1", "state_inconsistent:step_approval_missing:5"]));
  });

  it("A2: en `deployed`-rad i klasse E0/E1/E3 (eller ukjent/manglende klasse) med migrasjonsevidens er ikke et gyldig trinn: state_inconsistent:step_not_e2:<seq>", () => {
    for (const cls of ["E0", "E1", "E3", "e2", "E2 ", "", "ukjent"]) {
      const rows = chain([goodSpec(0, { change_class: cls })]);
      const state = migrationStateFromLedger(rows, "mig-1");
      expect(validateMigrationState(state), JSON.stringify(cls)).toContain("state_inconsistent:step_not_e2:1");
      expect(evaluateMigrationStep(state, req("compatible_code")).allowed, JSON.stringify(cls)).toBe(false);
    }
    // uten klasse (og uten hash-feltene, ellers ville kjeden brytes først): ukjent klasse er aldri E2
    const noClass = chain([goodSpec(0)]).map(({ seq, change_id, decision, head_sha, evidence, at_text }) => ({ seq, change_id, decision, head_sha, evidence, at_text })) as unknown as MigrationLedgerRow[];
    expect(validateMigrationState(migrationStateFromLedger(noClass, "mig-1"))).toContain("state_inconsistent:step_not_e2:1");
    // en endret klasse i en HEL kjede bryter kjeden (hashen dekker klassen) - den kan ikke endres i det stille
    const reclassed = chain([goodSpec(0)]).map((r) => ({ ...r, change_class: "E0" }));
    expect(validateMigrationState(migrationStateFromLedger(reclassed, "mig-1"))).toEqual(["state_inconsistent:ledger_chain_broken:1"]);
  });

  it("A3: eier-godkjenning er påkrevd og bundet til commiten: manglende/tom/blank/ikke-streng godkjenner, annen commit eller manglende commit gir step_approval_missing", () => {
    const base = { ...evidenceOf("expand", "dep-0") };
    const bad: Array<[string, RowSpec]> = [
      ["ingen evidens", { evidence: base }],
      ["tom godkjenner", { evidence: { ...base, approved_by: "", approved_head_sha: HEAD } }],
      ["blank godkjenner", { evidence: { ...base, approved_by: "   ", approved_head_sha: HEAD } }],
      ["tall som godkjenner", { evidence: { ...base, approved_by: 7, approved_head_sha: HEAD } }],
      ["null som godkjenner", { evidence: { ...base, approved_by: null, approved_head_sha: HEAD } }],
      ["annen commit", { evidence: { ...base, approved_by: "o", approved_head_sha: OTHER_HEAD } }],
      ["manglende godkjent commit", { evidence: { ...base, approved_by: "o" } }],
      ["rad uten commit", { evidence: { ...base, approved_by: "o", approved_head_sha: HEAD }, head_sha: null }],
      ["rad uten commit og null godkjent", { evidence: { ...base, approved_by: "o", approved_head_sha: null }, head_sha: null }]
    ];
    for (const [label, spec] of bad) {
      const state = migrationStateFromLedger(chain([{ change_id: "c-x", ...spec }]), "mig-1");
      expect(validateMigrationState(state), label).toContain("state_inconsistent:step_approval_missing:1");
    }
    const ok = migrationStateFromLedger(chain([goodSpec(0)]), "mig-1");
    expect(validateMigrationState(ok)).toEqual([]);
  });

  it("A4: paritet med endringsregisterets egen regel: portens godkjenningskrav aksepterer ALDRI noe `assertLedgerRules` avviser for en utført E2-rad (og kun blank godkjenner er strengere)", () => {
    const heads: Array<string | null> = [HEAD, OTHER_HEAD, null];
    const approvers: unknown[] = ["o", "owner-role", "", "   ", undefined, null, 5, true, ["o"]];
    const approvedShas: unknown[] = [HEAD, OTHER_HEAD, undefined, null, 5];
    let checked = 0;
    for (const head of heads) for (const by of approvers) for (const sha of approvedShas) {
      const evidence: Record<string, unknown> = { ...evidenceOf("expand", "dep-0") };
      if (by !== undefined) evidence["approved_by"] = by;
      if (sha !== undefined) evidence["approved_head_sha"] = sha;
      const entry: ChangeLedgerInput = { change_id: "c-x", change_class: "E2", decision: "deployed", constitution_digest: DIGEST, subject: "s", paths: ["x"], branch: "b", head_sha: head, evidence, recorded_by: "r" };
      let ledgerAccepts = true;
      try { assertLedgerRules(entry); } catch { ledgerAccepts = false; }
      const row: MigrationLedgerRow = { seq: "1", change_id: "c-x", change_class: "E2", decision: "deployed", head_sha: head, evidence: canonicalizeManifest(evidence), at_text: "2026-12-01T00:00:00.000000Z" };
      const gateAccepts = !validateMigrationState(migrationStateFromLedger([row], "mig-1")).some((i) => i.startsWith("state_inconsistent:step_approval_missing"));
      const label = `head=${String(head)} by=${JSON.stringify(by)} sha=${JSON.stringify(sha)}`;
      if (gateAccepts) expect(ledgerAccepts, label).toBe(true);
      else expect(ledgerAccepts && !(typeof by === "string" && by.trim() === ""), label).toBe(false);
      checked++;
    }
    expect(checked).toBe(3 * 9 * 5);
  });

  it("A5: hvert trinn MÅ ha en deploy-id: null/tom/blank gir state_inconsistent:deploy_id_missing:<i> (contract: contract_deploy_missing) - og blokkerer et ellers gyldig neste trinn", () => {
    for (let i = 0; i < 5; i++) {
      for (const bad of [null, "", "   "]) {
        const s = stateAt(5);
        const state: MigrationGateState = { ...s, steps: s.steps.map((r, j) => (j === i ? { ...r, deploy_id: bad } : r)) };
        expect(validateMigrationState(state), `${i}:${JSON.stringify(bad)}`).toContain(`state_inconsistent:deploy_id_missing:${i}`);
        expect(reasonsOf(state, "contract"), `${i}:${JSON.stringify(bad)}`).toContain(`state_inconsistent:deploy_id_missing:${i}`);
      }
    }
    for (const bad of [null, "", "  "]) {
      const s = stateAt(6);
      expect(validateMigrationState({ ...s, steps: s.steps.map((r, j) => (j === 5 ? { ...r, deploy_id: bad } : r)) })).toContain("state_inconsistent:contract_deploy_missing");
    }
  });

  it("A6: «egen deploy» er ikke vakuøs: tidligere trinn uten deploy-id (null) lar IKKE contract slippe gjennom med en vilkårlig deploy-id (probe N4)", () => {
    const rows = chain(Array.from({ length: 5 }, (_, i) => goodSpec(i, { evidence: { approved_by: "o", approved_head_sha: HEAD, ...evidenceOf(MIGRATION_PHASES[i]!, null) } })));
    const state = migrationStateFromLedger(rows, "mig-1");
    expect(state.steps.map((s) => s.deploy_id)).toEqual([null, null, null, null, null]);
    const v = evaluateMigrationStep(state, req("contract", { deploy_id: "dep-helt-ny", now: iso(T0 + 60 * DAY) }));
    expect(v.allowed).toBe(false);
    expect(v.reasons).toEqual(expect.arrayContaining([0, 1, 2, 3, 4].map((i) => `state_inconsistent:deploy_id_missing:${i}`)));
  });

  it("A7: en gyldig, eier-godkjent kjede (alle fem trinn E2 med godkjenning og deploy-id) slipper contract gjennom først etter observasjonsvinduet (168 t etter switch)", () => {
    const state = migrationStateFromLedger(chain(goodSpecs(5)), "mig-1");
    expect(validateMigrationState(state)).toEqual([]);
    expect(state.steps.map((s) => s.phase)).toEqual(["expand", "compatible_code", "backfill", "verify", "switch"]);
    const switchMs = T0 + 4 * DAY;
    expect(evaluateMigrationStep(state, req("contract", { now: iso(switchMs + 168 * H) })).allowed).toBe(true);
    expect(evaluateMigrationStep(state, req("contract", { now: iso(switchMs + 168 * H - 1) })).reasons).toEqual(["contract_observation_window_open:167/168"]);
  });

  it("A8: `merged`, `approved`, `proposed`, `rejected` og `blocked` med migrasjonsevidens er ikke fullførte trinn - kun `deployed` teller (MG13)", () => {
    for (const decision of ["merged", "approved", "proposed", "rejected", "blocked"]) {
      const state = migrationStateFromLedger(chain([goodSpec(0, { decision })]), "mig-1");
      expect(state.steps, decision).toEqual([]);
      expect(validateMigrationState(state), decision).toEqual([]);
    }
    const mixed = migrationStateFromLedger(chain([goodSpec(0, { decision: "merged", change_id: "c-m" }), goodSpec(0, { change_id: "c-d" })]), "mig-1");
    expect(mixed.steps.map((s) => `${s.phase}:${s.change_id}`)).toEqual(["expand:c-d"]);
  });

  it("A9: en tilbakerulling fjerner trinnet (også for en annen skrivemåte av samme id), og et tilbakerullet trinn kan ikke gjøre historikken konsistent igjen", () => {
    const rows = chain([goodSpec(0), goodSpec(1), { change_id: "CHG-expand ", decision: "rolled_back", evidence: {} }]);
    const state = migrationStateFromLedger(rows, "mig-1");
    expect(state.steps.map((s) => s.phase)).toEqual(["compatible_code"]);
    expect(validateMigrationState(state)[0]).toBe("state_inconsistent:phase_order:0:compatible_code");
  });

  it("A10: rader for en ANNEN migrasjon (eller uten migrasjonsevidens/ugyldig evidens) ignoreres og påvirker aldri tilstanden - også når de mangler godkjenning", () => {
    const rows = chain([
      goodSpec(0),
      { change_id: "other", evidence: { ...evidenceOf("expand", "dep-x", "mig-ANNEN") } },
      { change_id: "noise", evidence: { tests: "ok" } },
      { change_id: "forged-bad-phase", evidence: { migration: { migration_id: "mig-1", phase: "noe_annet", deploy_id: "d" } } }
    ]);
    const state = migrationStateFromLedger(rows, "mig-1");
    expect(state.steps).toHaveLength(1);
    expect(validateMigrationState(state)).toEqual([]);
  });
});

describe("B: kjedeverifisering kjøres FØRST når hele kjeden er gitt (ChangeLedger.all()) - en brutt kjede gir ingen trinn og blokkerer alt", () => {
  it("B1: en hel, korrekt kjede (usortert rekkefølge i inndata er ok) verifiseres og gir tilstanden", () => {
    const rows = chain(goodSpecs(5));
    const state = migrationStateFromLedger([rows[3]!, rows[0]!, rows[4]!, rows[1]!, rows[2]!], "mig-1");
    expect(state.chain_verified).toBe(true);
    expect(state.integrity ?? []).toEqual([]);
    expect(state.steps.map((s) => s.phase)).toEqual(["expand", "compatible_code", "backfill", "verify", "switch"]);
  });

  it("B2: en endret rad (emne, godkjenning eller hash) bryter kjeden: ingen trinn, state_inconsistent:ledger_chain_broken:<seq>, og ALLE trinn avvises", () => {
    const rows = chain(goodSpecs(5));
    const tampered: Array<[string, ChangeLedgerRow[], string]> = [
      ["emne endret", rows.map((r, i) => (i === 2 ? { ...r, subject: "noe annet" } : r)), "3"],
      ["evidens endret", rows.map((r, i) => (i === 0 ? { ...r, evidence: canonicalizeManifest({ ...evidenceOf("expand", "dep-0"), approved_by: "angriper", approved_head_sha: HEAD }) } : r)), "1"],
      ["entry_hash endret", rows.map((r, i) => (i === 4 ? { ...r, entry_hash: "f".repeat(64) } : r)), "5"],
      ["prev_hash endret", rows.map((r, i) => (i === 1 ? { ...r, prev_hash: "e".repeat(64) } : r)), "2"],
      ["rad fjernet (hull i seq)", [rows[0]!, rows[2]!, rows[3]!], "3"],
      ["første rad fjernet", rows.slice(1), "2"]
    ];
    for (const [label, broken, seq] of tampered) {
      const state = migrationStateFromLedger(broken, "mig-1");
      expect(state.chain_verified, label).toBe(false);
      expect(state.steps, label).toEqual([]);
      expect(validateMigrationState(state), label).toEqual([`state_inconsistent:ledger_chain_broken:${seq}`]);
      for (const phase of MIGRATION_PHASES) expect(evaluateMigrationStep(state, req(phase)).allowed, `${label}:${phase}`).toBe(false);
    }
  });

  it("B3: delvise rader (uten hash-feltene, f.eks. en filtrert liste) kan ikke kjedeverifiseres: chain_verified er false, og tilstanden er ikke til å stole på - state_inconsistent:chain_unverified blokkerer alle trinn (WP-EV0 fix2, B-N8; tidligere: allowed uten markering)", () => {
    const partial: MigrationLedgerRow[] = chain(goodSpecs(2)).map(({ seq, change_id, change_class, decision, head_sha, evidence, at_text }) => ({ seq, change_id, change_class, decision, head_sha, evidence, at_text }));
    const state = migrationStateFromLedger(partial, "mig-1");
    expect(state.chain_verified).toBe(false);
    expect(state.steps).toHaveLength(2);
    expect(validateMigrationState(state)).toEqual(["state_inconsistent:chain_unverified"]);
    for (const phase of MIGRATION_PHASES) expect(evaluateMigrationStep(state, req(phase)).allowed, phase).toBe(false);
    expect(reasonsOf(state, "backfill")).toEqual(["state_inconsistent:chain_unverified"]);
    // én rad uten hash blant hele rader gjør hele verifiseringen «ikke gjort» (aldri en delvis påstand)
    const mixed = chain(goodSpecs(2));
    const stripped = Object.fromEntries(Object.entries(mixed[1]!).filter(([key]) => key !== "prev_hash" && key !== "entry_hash")) as MigrationLedgerRow;
    expect(migrationStateFromLedger([mixed[0]!, stripped], "mig-1").chain_verified).toBe(false);
  });

  it("B4: tom registerliste gir en tom, verifisert tilstand (første trinn er expand)", () => {
    const state = migrationStateFromLedger([], "mig-1");
    expect(state).toMatchObject({ migration_id: "mig-1", steps: [], chain_verified: true });
    expect(evaluateMigrationStep(state, req("expand")).allowed).toBe(true);
  });
});

describe("C: id-er sammenlignes normalisert (store/små bokstaver, blanke, Unicode-former) og må være kanoniske (N1)", () => {
  const VARIANTS = ["chg-expand ", " chg-expand", "CHG-EXPAND", "Chg-Expand", "chg-expand ", "ｃｈｇ-expand"];

  it("C1: en forespørsel med samme change_id i en annen skrivemåte regnes som GJENBRUK (ikke et nytt trinn)", () => {
    for (const v of VARIANTS) expect(reasonsOf(stateAt(1), "compatible_code", { change_id: v }), JSON.stringify(v)).toContain("change_id_reused");
    expect(reasonsOf(stateAt(1), "compatible_code", { change_id: "chg-helt-ny" })).toEqual([]);
  });

  it("C2: contract i samme deploy som et tidligere trinn i en annen skrivemåte (D4, `d4 `) avvises", () => {
    for (let i = 0; i < 5; i++) {
      for (const v of [`DEP-${i}`, `dep-${i} `, ` dep-${i}`, `Dep-${i}`]) {
        expect(reasonsOf(stateAt(5), "contract", { deploy_id: v }), `${i}:${JSON.stringify(v)}`).toContain("contract_same_deploy_as_earlier_step");
      }
    }
  });

  it("C3: ikke-kanoniske id-er i forespørselen avvises med egen årsak: blanke i ytterkant, kontroll-/formattegn (usynlige tegn)", () => {
    for (const bad of ["chg-x ", " chg-x", "chg​-x", "chg-x\n", "chg\u0000-x", "chg-x‮", "﻿chg-x"]) {
      expect(reasonsOf(stateAt(0), "expand", { change_id: bad }), JSON.stringify(bad)).toContain("change_id_not_canonical");
    }
    for (const bad of ["dep-x ", "dep​-x", "dep-x\n"]) {
      expect(reasonsOf(stateAt(5), "contract", { deploy_id: bad }), JSON.stringify(bad)).toContain("deploy_id_not_canonical");
    }
    expect(reasonsOf(stateAt(0), "expand", { change_id: "chg-ok_1.2" })).toEqual([]);
    expect(reasonsOf(stateAt(5), "contract", { deploy_id: "dep-ok-1" })).toEqual([]);
  });

  it("C4: tilstanden selv: id-er som kun skiller seg på store/små bokstaver eller blanke er gjenbruk (change_id_reused / contract_shares_deploy), og ikke-kanoniske id-er er state_inconsistent", () => {
    const s = stateAt(6).steps;
    const later = ` ${s[0]!.change_id.toUpperCase()}`; // samme id i en annen skrivemåte, slik det står i det SENERE trinnet
    expect(validateMigrationState({ migration_id: "mig-1", steps: [s[0]!, { ...s[1]!, change_id: later }] })).toContain(`state_inconsistent:change_id_reused:${later}`);
    expect(validateMigrationState({ migration_id: "mig-1", steps: [...s.slice(0, 5), { ...s[5]!, deploy_id: `${s[2]!.deploy_id!.toUpperCase()} ` }] })).toContain("state_inconsistent:contract_shares_deploy");
    expect(validateMigrationState({ migration_id: "mig-1", steps: [{ ...s[0]!, change_id: "chg-expand " }] })).toContain("state_inconsistent:change_id_not_canonical:0");
    expect(validateMigrationState({ migration_id: "mig-1", steps: [{ ...s[0]!, deploy_id: "dep-0​" }] })).toContain("state_inconsistent:deploy_id_not_canonical:0");
  });

  it("C5: tid med tidssone-notasjon (`+00:00`), uten `Z`, med >9 desimaler eller i feil format er ugyldig (time_invalid / state_inconsistent:time_invalid) - kun `...Z` aksepteres (MG18)", () => {
    for (const bad of [
      "2026-12-20T12:00:00+00:00", "2026-12-20T12:00:00+01:00", "2026-12-20T12:00:00", "2026-12-20 12:00:00Z", "2026-12-20T12:00:00.1234567890Z", "2026-12-20", "20261220T120000Z",
      // ekte kalender og klokke: V8 godtar `Date.parse` av disse, porten gjør det ikke
      "2026-02-31T00:00:00Z", "2026-02-29T00:00:00Z", "2026-04-31T00:00:00Z", "2026-11-31T00:00:00Z", "2026-00-10T00:00:00Z", "2026-13-10T00:00:00Z", "2026-12-00T00:00:00Z", "2026-12-20T24:00:00Z",
      "2026-12-20T12:60:00Z", "2026-12-20T12:00:60Z"
    ]) {
      expect(reasonsOf(stateAt(0), "expand", { now: bad }), bad).toContain("time_invalid");
      const s = stateAt(2);
      expect(validateMigrationState({ ...s, steps: s.steps.map((r, i) => (i === 1 ? { ...r, completed_at: bad } : r)) }), bad).toContain("state_inconsistent:time_invalid:1");
    }
    expect(reasonsOf(stateAt(0), "expand", { now: "2026-12-20T12:00:00Z" })).toEqual([]);
    expect(reasonsOf(stateAt(0), "expand", { now: "2026-12-20T12:00:00.123456789Z" })).toEqual([]);
    expect(reasonsOf(stateAt(0), "expand", { now: "2024-02-29T23:59:59Z" })).toEqual([]); // skuddår
    expect(reasonsOf(stateAt(0), "expand", { now: "2026-12-31T23:59:59.999Z" })).toEqual([]);
  });

  it("C6: rader som ikke kan tolkes (ikke-numerisk seq, evidens som ikke er tekst, ikke-objekt, ikke-liste) gir state_inconsistent:ledger_row_invalid - aldri et kast og aldri en stille hopping", () => {
    const good = chain(goodSpecs(1))[0]!;
    const bad: Array<[string, unknown]> = [
      ["seq tekst", [{ ...good, seq: "abc" }]], ["seq tom", [{ ...good, seq: "" }]], ["seq negativ", [{ ...good, seq: "-1" }]], ["seq tall", [{ ...good, seq: 1 }]],
      ["evidens objekt", [{ ...good, evidence: { migration: {} } }]], ["rad null", [null]], ["rad tall", [5]], ["ikke en liste", { length: 0 }], ["undefined", undefined]
    ];
    for (const [label, rows] of bad) {
      let state: MigrationGateState | undefined;
      expect(() => { state = migrationStateFromLedger(rows as MigrationLedgerRow[], "mig-1"); }, label).not.toThrow();
      expect(state, label).toMatchObject({ migration_id: "mig-1", steps: [], chain_verified: false });
      expect(validateMigrationState(state!), label).toEqual(["state_inconsistent:ledger_row_invalid"]);
    }
  });
});

describe("D: aldri et kast - en misdannet tilstand eller forespørsel gir avvisning (state_inconsistent / request_invalid), og arvede egenskaper teller ikke (N2)", () => {
  const thrower = new Proxy({}, { get() { throw new Error("boom"); }, has() { throw new Error("boom"); }, ownKeys() { throw new Error("boom"); } });
  const WEIRD_STATES: Array<[string, unknown]> = [
    ["undefined", undefined], ["null", null], ["tall", 5], ["tekst", "x"], ["liste", []], ["true", true], ["tomt objekt", {}],
    ["migration_id undefined", { migration_id: undefined, steps: [] }], ["migration_id tall", { migration_id: 5, steps: [] }], ["uten steps", { migration_id: "mig-1" }],
    ["steps null", { migration_id: "mig-1", steps: null }], ["steps tekst", { migration_id: "mig-1", steps: "abc" }], ["steps pseudo-liste", { migration_id: "mig-1", steps: { length: 1, 0: step(0) } }],
    ["steps [null]", { migration_id: "mig-1", steps: [null] }], ["steps [5]", { migration_id: "mig-1", steps: [5] }], ["steps [{}]", { migration_id: "mig-1", steps: [{}] }],
    ["steps [kun fase]", { migration_id: "mig-1", steps: [{ phase: "expand" }] }],
    ["steps med feil typer", { migration_id: "mig-1", steps: [{ phase: "expand", change_id: 5, deploy_id: {}, completed_at: 7 }] }],
    ["integrity ikke liste", { migration_id: "mig-1", steps: [], integrity: "x" }]
  ];

  it("D1: evaluateMigrationStep kaster ALDRI for en misdannet tilstand: allowed false, klasse E2, eier kreves, og årsakene er state_inconsistent:*", () => {
    for (const [label, state] of WEIRD_STATES) {
      let v: ReturnType<typeof evaluateMigrationStep> | undefined;
      expect(() => { v = evaluateMigrationStep(state as MigrationGateState, req("expand")); }, label).not.toThrow();
      expect(v, label).toMatchObject({ allowed: false, change_class: "E2", needs_owner: true, next_phase: null });
      expect(v!.reasons.some((r) => r.startsWith("state_inconsistent:")), `${label}: ${v!.reasons.join(",")}`).toBe(true);
    }
  });

  it("D2: validateMigrationState kaster aldri og gir funn for alle misdannede former (aldri en tom liste = «konsistent»)", () => {
    for (const [label, state] of WEIRD_STATES) {
      let issues: string[] = [];
      expect(() => { issues = validateMigrationState(state as MigrationGateState); }, label).not.toThrow();
      expect(issues.length, label).toBeGreaterThan(0);
      expect(issues.every((i) => i.startsWith("state_inconsistent:")), label).toBe(true);
    }
  });

  it("D3: en misdannet FORESPØRSEL gir avvisning uten kast (request_invalid eller de vanlige årsakene), også med ikke-strenger i alle felt", () => {
    const ok = req("expand");
    const weird: Array<[string, unknown]> = [
      ["undefined", undefined], ["null", null], ["tall", 5], ["tekst", "x"], ["liste", []], ["tomt objekt", {}],
      ["fase tall", { ...ok, phase: 5 }], ["fase __proto__", { ...ok, phase: "__proto__" }], ["fase constructor", { ...ok, phase: "constructor" }], ["fase toString", { ...ok, phase: "toString" }],
      ["change_id tall", { ...ok, change_id: 5 }], ["change_id objekt", { ...ok, change_id: {} }], ["now tall", { ...ok, now: 5 }], ["now objekt", { ...ok, now: {} }],
      ["deploy_id tall", { ...ok, deploy_id: 5 }], ["migration_id tall", { ...ok, migration_id: 5 }],
      ["facts null", { ...ok, facts: null }], ["facts tekst", { ...ok, facts: "alt ok" }], ["facts liste", { ...ok, facts: [true] }], ["facts tall", { ...ok, facts: 1 }]
    ];
    for (const [label, request] of weird) {
      let v: ReturnType<typeof evaluateMigrationStep> | undefined;
      expect(() => { v = evaluateMigrationStep(stateAt(0), request as MigrationStepRequest); }, label).not.toThrow();
      expect(v, label).toMatchObject({ allowed: false, change_class: "E2", needs_owner: true });
      expect(v!.reasons.length, label).toBeGreaterThan(0);
    }
  });

  it("D4: som siste skanse gir en tilstand/forespørsel som kaster under lesing (Proxy) avvisning med state_inconsistent:evaluation_error i stedet for et kast ut til kalleren", () => {
    for (const [label, args] of [["tilstand", [thrower, req("expand")]], ["forespørsel", [stateAt(0), thrower]], ["begge", [thrower, thrower]]] as Array<[string, unknown[]]>) {
      let v: ReturnType<typeof evaluateMigrationStep> | undefined;
      expect(() => { v = evaluateMigrationStep(args[0] as MigrationGateState, args[1] as MigrationStepRequest); }, label).not.toThrow();
      expect(v, label).toMatchObject({ allowed: false, change_class: "E2", needs_owner: true, phase: null, next_phase: null });
      expect(v!.reasons, label).toEqual(["state_inconsistent:evaluation_error"]);
    }
  });

  it("D5: fakta leses KUN fra egne egenskaper: arvede (prototype-)fakta oppfyller ingen krav (probe N1.facts_prototype), og et faktum som er et objekt/liste/streng er aldri `true`", () => {
    const inherited = Object.create({ ...GOOD, destructive: false });
    expect(evaluateMigrationStep(stateAt(5), req("contract", { facts: inherited })).allowed).toBe(false);
    expect(reasonsOf(stateAt(5), "contract", { facts: inherited })).toEqual(expect.arrayContaining(["destructive_unknown", "contract_backup_not_fresh", "contract_old_shape_still_in_use"]));
    // egne egenskaper gjelder som før
    expect(evaluateMigrationStep(stateAt(5), req("contract", { facts: { ...GOOD } })).allowed).toBe(true);
    for (const wrong of [{}, [true], "true", 1]) expect(reasonsOf(stateAt(5), "contract", { facts: { ...GOOD, backup_ok: wrong as never } })).toContain("contract_backup_not_fresh");
  });

  it("D6: uttømmende fuzz av forespørselens felt over en gyldig tilstand: ingen kombinasjon kaster, og `allowed` er true NÅR OG BARE NÅR alle felt er gyldige (ingen falske avvisninger, ingen falske godkjenninger)", () => {
    const values: unknown[] = [undefined, null, 0, 1, "", " ", "x", "mig-1", [], {}, true, Number.NaN];
    const NOW_OK = iso(T0 + 60 * DAY);
    const canonical = (x: unknown): boolean => typeof x === "string" && x !== "" && x === x.trim();
    let allowedCount = 0;
    let rejectedCount = 0;
    for (const migration_id of ["mig-1", ...values]) for (const change_id of ["chg-new", ...values]) for (const now of [NOW_OK, ...values]) for (const deploy_id of ["dep-new", ...values]) {
      const request = { migration_id, phase: "expand", change_id, deploy_id, now, facts: GOOD } as unknown as MigrationStepRequest;
      let v: ReturnType<typeof evaluateMigrationStep> | undefined;
      expect(() => { v = evaluateMigrationStep(stateAt(0), request); }).not.toThrow();
      // WP-EV0 fix2 (B-N9): ALLE faser krever en kanonisk deploy-id (null/undefined avvises også ved innføring av expand: et ført trinn uten deploy-id er en permanent `state_inconsistent`)
      const valid = migration_id === "mig-1" && canonical(change_id) && now === NOW_OK && canonical(deploy_id);
      expect(v!.allowed, JSON.stringify({ migration_id, change_id, now, deploy_id })).toBe(valid);
      if (v!.allowed) allowedCount++;
      else rejectedCount++;
    }
    // gyldige: migration_id «mig-1» (2 forekomster) × change_id (chg-new, x, mig-1) × nå (1) × deploy_id (dep-new, x, mig-1) = 18
    expect(allowedCount).toBe(18);
    expect(rejectedCount).toBe(13 ** 4 - 18);
  });
});

describe("E: tilstandskontrollen fanger hver kant - delt deploy mot ALLE tidligere trinn, samme tidspunkt er lov, blank contract-deploy (MG05/06/20)", () => {
  it("E1: contract som deler deploy med et hvilket som helst av trinn 0..4 er state_inconsistent:contract_shares_deploy (ikke bare switch)", () => {
    const s = stateAt(6).steps;
    for (let i = 0; i < 5; i++) {
      const state: MigrationGateState = { migration_id: "mig-1", steps: [...s.slice(0, 5), { ...s[5]!, deploy_id: s[i]!.deploy_id }] };
      expect(validateMigrationState(state), `trinn ${i}`).toContain("state_inconsistent:contract_shares_deploy");
    }
    expect(validateMigrationState({ migration_id: "mig-1", steps: [...s.slice(0, 5), { ...s[5]!, deploy_id: "dep-helt-ny" }] })).toEqual([]);
  });

  it("E2: to trinn med NØYAKTIG samme tidspunkt er konsistent (kun bakover i tid er et funn); ett millisekund bakover er et funn", () => {
    const s = stateAt(3).steps;
    const t = iso(T0 + DAY);
    expect(validateMigrationState({ migration_id: "mig-1", steps: [{ ...s[0]!, completed_at: t }, { ...s[1]!, completed_at: t }, { ...s[2]!, completed_at: t }] })).toEqual([]);
    expect(validateMigrationState({ migration_id: "mig-1", steps: [{ ...s[0]!, completed_at: t }, { ...s[1]!, completed_at: iso(T0 + DAY - 1) }] })).toContain("state_inconsistent:time_order:1");
    // klokka: now lik siste trinn er lov, ett millisekund før er ikke
    expect(reasonsOf({ migration_id: "mig-1", steps: [{ ...s[0]!, completed_at: t }] }, "compatible_code", { now: t })).toEqual([]);
    expect(reasonsOf({ migration_id: "mig-1", steps: [{ ...s[0]!, completed_at: t }] }, "compatible_code", { now: iso(T0 + DAY - 1) })).toContain("clock_before_last_step");
  });

  it("E3: contract-trinnet med blank (kun mellomrom) deploy-id i tilstanden er contract_deploy_missing, og en blank deploy-id i forespørselen er contract_deploy_missing", () => {
    const s = stateAt(6).steps;
    expect(validateMigrationState({ migration_id: "mig-1", steps: [...s.slice(0, 5), { ...s[5]!, deploy_id: "   " }] })).toContain("state_inconsistent:contract_deploy_missing");
    for (const blank of [null, "", "   "]) expect(reasonsOf(stateAt(5), "contract", { deploy_id: blank })).toEqual(["contract_deploy_missing"]);
  });

  it("E4: `integrity` fra tilstandsbyggingen vises ordrett i validateMigrationState og blokkerer; tomt/udefinert er konsistent", () => {
    const base = stateAt(2);
    expect(validateMigrationState({ ...base, integrity: [] })).toEqual([]);
    expect(validateMigrationState({ ...base, integrity: ["state_inconsistent:step_approval_missing:7"] })).toEqual(["state_inconsistent:step_approval_missing:7"]);
    expect(reasonsOf({ ...base, integrity: ["state_inconsistent:step_not_e2:3"] }, "backfill")).toContain("state_inconsistent:step_not_e2:3");
    expect(validateMigrationState({ ...base, integrity: ["ikke-prefiksert"] as never })).toEqual(["state_inconsistent:integrity_entry_invalid"]);
  });
});

describe("F: dokumentert kontrakt - forslagets paths/data_impact/deploy_id er PÅSTANDER, og porten må kjøres på nytt mot faktisk diff og deploy ved utførelse", () => {
  const gate = readFileSync(new URL("../src/evolution/migration-gate.ts", import.meta.url), "utf8");
  const proposal = readFileSync(new URL("../src/evolution/proposal.ts", import.meta.url), "utf8");

  it("F1: migration-gate.ts sier det tydelig (påstander, kjøres på nytt ved utførelse, hele kjeden må gis), og proposal.ts peker på det", () => {
    expect(gate).toContain("forslagets egne PÅSTANDER");
    expect(gate).toContain("KJØRES PÅ NYTT");
    expect(gate).toContain("`paths`");
    expect(gate).toContain("`data_impact`");
    expect(gate).toContain("`deploy_id`");
    expect(gate).toContain("ChangeLedger.all()");
    expect(proposal).toContain("KJØRES PÅ NYTT");
  });
});

describe("G: WP-EV0 fix2 (B-N8) - en tilstand uten verifisert hash-kjede er ikke til å stole på: state_inconsistent:chain_unverified", () => {
  const partialRows = (n: number): MigrationLedgerRow[] => chain(goodSpecs(n)).map(({ seq, change_id, change_class, decision, head_sha, evidence, at_text }) => ({ seq, change_id, change_class, decision, head_sha, evidence, at_text }));

  it("G1: delvise rader (filtrert liste, rad uten hash-felt) gir chain_unverified for HVER fase - også for en ellers helt gyldig tilstand - og et eksplisitt `chain_verified: false` på en håndbygd tilstand likeså", () => {
    for (const n of [1, 3, 5]) {
      const state = migrationStateFromLedger(partialRows(n), "mig-1");
      expect(state.chain_verified, `n=${n}`).toBe(false);
      for (const phase of MIGRATION_PHASES) expect(reasonsOf(state, phase), `n=${n} ${phase}`).toContain("state_inconsistent:chain_unverified");
    }
    // tom, delvis liste: ingen rader å kjedeverifisere = tom hel kjede (verifisert); en liste uten hash-felt er ikke det
    expect(migrationStateFromLedger([], "mig-1").chain_verified).toBe(true);
    const mixed = chain(goodSpecs(2));
    const stripped = Object.fromEntries(Object.entries(mixed[1]!).filter(([key]) => key !== "entry_hash")) as MigrationLedgerRow;
    expect(validateMigrationState(migrationStateFromLedger([mixed[0]!, stripped], "mig-1"))).toEqual(["state_inconsistent:chain_unverified"]);
    expect(validateMigrationState({ ...stateAt(2), chain_verified: false })).toEqual(["state_inconsistent:chain_unverified"]);
  });

  it("G2: kun nøyaktig `true` (eller et fravær av feltet, for en tilstand som ikke kommer fra registeret) er verifisert: false/null/tekst/tall/objekt er alle chain_unverified", () => {
    for (const bad of [false, null, "true", "yes", 1, 0, {}, []]) {
      expect(validateMigrationState({ ...stateAt(2), chain_verified: bad as never }), JSON.stringify(bad)).toEqual(["state_inconsistent:chain_unverified"]);
      expect(evaluateMigrationStep({ ...stateAt(2), chain_verified: bad as never }, req("backfill")).allowed, JSON.stringify(bad)).toBe(false);
    }
    expect(validateMigrationState({ ...stateAt(2), chain_verified: true })).toEqual([]);
    expect(validateMigrationState(stateAt(2))).toEqual([]); // håndbygd tilstand uten feltet: uendret (ren tilstandsmaskin)
    expect(evaluateMigrationStep({ ...stateAt(2), chain_verified: true }, req("backfill")).allowed).toBe(true);
  });

  it("G3: en HEL, verifisert kjede er fortsatt `allowed`; en brutt kjede og ugyldige rader gir kun sin egen, mer presise årsak (ikke i tillegg chain_unverified)", () => {
    const full = migrationStateFromLedger(chain(goodSpecs(2)), "mig-1");
    expect(full.chain_verified).toBe(true);
    expect(validateMigrationState(full)).toEqual([]);
    expect(evaluateMigrationStep(full, req("backfill")).allowed).toBe(true);
    const broken = migrationStateFromLedger(chain(goodSpecs(3)).map((r, i) => (i === 1 ? { ...r, subject: "endret" } : r)), "mig-1");
    expect(validateMigrationState(broken)).toEqual(["state_inconsistent:ledger_chain_broken:2"]);
    expect(validateMigrationState(migrationStateFromLedger([{ seq: "x" } as unknown as MigrationLedgerRow], "mig-1"))).toEqual(["state_inconsistent:ledger_row_invalid"]);
  });
});

describe("H: WP-EV0 fix2 (B-N9) - hvert trinn MÅ ha en deploy-id ved innføring (ikke bare ved contract): det en forespørsel slipper gjennom gir alltid en konsistent tilstand", () => {
  const NON_CONTRACT = MIGRATION_PHASES.filter((p) => p !== "contract");

  it("H1: deploy_id null/undefined/tom/blank avvises for hver fase før contract med deploy_id_missing (tidligere: allowed, og tilstanden ble permanent state_inconsistent:deploy_id_missing)", () => {
    NON_CONTRACT.forEach((phase) => {
      const k = MIGRATION_PHASES.indexOf(phase);
      for (const missing of [null, undefined, "", " ", "   "]) {
        const v = evaluateMigrationStep(stateAt(k), req(phase, { deploy_id: missing as never }));
        expect(v.allowed, `${phase}:${JSON.stringify(missing)}`).toBe(false);
        expect(v.reasons, `${phase}:${JSON.stringify(missing)}`).toEqual(["deploy_id_missing"]);
      }
      expect(evaluateMigrationStep(stateAt(k), req(phase, { deploy_id: "dep-ny" })).allowed, phase).toBe(true);
    });
    // contract beholder sin egen årsak; ikke-kanoniske id-er likeså
    expect(reasonsOf(stateAt(5), "contract", { deploy_id: null })).toEqual(["contract_deploy_missing"]);
    expect(reasonsOf(stateAt(0), "expand", { deploy_id: "dep-x " })).toEqual(["deploy_id_not_canonical"]);
  });

  it("H2: konsistensegenskap: for hver fase og hver deploy-id-verdi gjelder `allowed` => tilstanden med trinnet lagt til er konsistent (validateMigrationState gir ingen funn)", () => {
    const zeroWidthSpace = String.fromCodePoint(0x200b);
    const fullwidthD = String.fromCodePoint(0xff44);
    const deploys: unknown[] = [null, undefined, "", " ", "d", "D ", " d", "dep-ny", "dep-0", `${fullwidthD}ep-ny`, `x${zeroWidthSpace}`];
    let allowed = 0;
    for (let k = 0; k <= 5; k++) {
      for (const deploy_id of deploys) {
        const request = req(MIGRATION_PHASES[k]!, { deploy_id: deploy_id as never });
        const verdict = evaluateMigrationStep(stateAt(k), request);
        if (!verdict.allowed) continue;
        allowed++;
        const next: MigrationGateState = { ...stateAt(k), steps: [...stateAt(k).steps, { phase: request.phase, change_id: request.change_id, deploy_id: request.deploy_id, completed_at: request.now }] };
        expect(validateMigrationState(next), `fase ${request.phase} deploy ${JSON.stringify(deploy_id)}`).toEqual([]);
      }
    }
    expect(allowed).toBeGreaterThan(20);
  });
});

describe("I: WP-EV0 fix2 (B-N11: MG47, MG48, MG58) - usynlige tegn MIDT i en id, skuddårsregelen for hele Gregorianske kalender og en ugyldig `at_text` fra registeret", () => {
  const cp = (...codes: number[]): string => String.fromCodePoint(...codes);
  /** Kontroll-, format-, linje- og avsnittsskilletegn (det `ID_INVISIBLE` dekker): ingen av dem kan gjøre en id «ulik» en annen. */
  const INVISIBLE = [cp(0x0000), cp(0x0007), cp(0x001f), cp(0x007f), cp(0x0085), cp(0x00ad), cp(0x200b), cp(0x200c), cp(0x200d), cp(0x2028), cp(0x2029), cp(0x2060), cp(0x202e), cp(0xfeff)];

  it("I1 (MG47): et usynlig tegn MIDT i en id gir fortsatt samme nøkkel: change_id_reused (i tillegg til change_id_not_canonical) - ikke et «nytt» trinn", () => {
    for (const ch of INVISIBLE) {
      const sneaky = `chg-ex${ch}pand`; // «chg-expand» med et usynlig tegn midt i
      const v = evaluateMigrationStep(stateAt(1), req("compatible_code", { change_id: sneaky }));
      const label = `U+${(ch.codePointAt(0) as number).toString(16).padStart(4, "0")}`;
      expect(v.allowed, label).toBe(false);
      expect(v.reasons, label).toEqual(expect.arrayContaining(["change_id_not_canonical", "change_id_reused"]));
    }
    // ...og motsatt: uten det usynlige tegnet er et ellers likt, nytt navn et nytt trinn (ingen falsk gjenbruk)
    expect(reasonsOf(stateAt(1), "compatible_code", { change_id: "chg-expand-2" })).toEqual([]);
  });

  it("I2 (MG47): samme for deploy-id: contract i samme deploy som et tidligere trinn med et usynlig tegn midt i id-en avvises som contract_same_deploy_as_earlier_step", () => {
    for (const ch of INVISIBLE) {
      const label = `U+${(ch.codePointAt(0) as number).toString(16).padStart(4, "0")}`;
      expect(reasonsOf(stateAt(5), "contract", { deploy_id: `dep-${ch}2` }), label).toEqual(expect.arrayContaining(["deploy_id_not_canonical", "contract_same_deploy_as_earlier_step"]));
    }
  });

  it("I3 (MG47): tilstanden selv: et senere trinn med en usynlig-tegn-variant av en tidligere change_id er change_id_reused, og en contract-deploy-id med en slik variant deler deploy (contract_shares_deploy)", () => {
    const s = stateAt(6).steps;
    for (const ch of INVISIBLE) {
      const label = `U+${(ch.codePointAt(0) as number).toString(16).padStart(4, "0")}`;
      const later = `chg-ex${ch}pand`;
      expect(validateMigrationState({ migration_id: "mig-1", steps: [s[0]!, { ...s[1]!, change_id: later }] }), label).toEqual(
        expect.arrayContaining([`state_inconsistent:change_id_reused:${later}`, "state_inconsistent:change_id_not_canonical:1"])
      );
      expect(validateMigrationState({ migration_id: "mig-1", steps: [...s.slice(0, 5), { ...s[5]!, deploy_id: `dep-${ch}3` }] }), label).toEqual(
        expect.arrayContaining(["state_inconsistent:contract_shares_deploy", "state_inconsistent:deploy_id_not_canonical:5"])
      );
    }
  });

  it("I4 (MG47): en tilbakerulling (`rolled_back`) med et usynlig tegn midt i change_id-en fjerner trinnet (samme nøkkel), men ikke funnene", () => {
    const rows = chain([goodSpec(0), goodSpec(1), { change_id: `chg-ex${cp(0x200b)}pand`, decision: "rolled_back", evidence: evidenceOf("expand", "dep-0") }]);
    const state = migrationStateFromLedger(rows, "mig-1");
    expect(state.steps.map((x) => x.phase)).toEqual(["compatible_code"]); // trinn 0 (expand) er fjernet: nøklene er like
  });

  it("I5 (MG48): skuddårsregelen er den Gregorianske: delelig med 4, men ikke med 100 - med mindre delelig med 400. 29. februar i 1900/2100/2200/2300 er ugyldig, i 2000/2400/2096/2104 gyldig", () => {
    for (const year of [1900, 2100, 2200, 2300, 2026, 2027, 2025]) {
      const bad = `${year}-02-29T00:00:00Z`;
      expect(reasonsOf(stateAt(0), "expand", { now: bad }), bad).toContain("time_invalid");
      const s = stateAt(2);
      expect(validateMigrationState({ ...s, steps: s.steps.map((r, i) => (i === 1 ? { ...r, completed_at: bad } : r)) }), bad).toContain("state_inconsistent:time_invalid:1");
      expect(reasonsOf(stateAt(0), "expand", { now: `${year}-02-28T00:00:00Z` }), `${year}-02-28`).toEqual([]); // 28. februar er alltid gyldig
    }
    for (const year of [2000, 2400, 2096, 2104, 2024, 2028]) {
      const ok = `${year}-02-29T00:00:00Z`;
      expect(reasonsOf(stateAt(0), "expand", { now: ok }), ok).toEqual([]);
      expect(reasonsOf(stateAt(0), "expand", { now: `${year}-02-30T00:00:00Z` }), `${year}-02-30`).toContain("time_invalid"); // aldri 30. februar
    }
  });

  it("I6 (MG58): en rad med ugyldig `at_text` beholder den UGYLDIGE teksten som completed_at (aldri en oppdiktet epoke-dato): state_inconsistent:time_invalid og trinnet blokkerer alt", () => {
    for (const bad of ["ikke-en-dato", "", "2026-12-01 00:00:00", "2026-02-31T00:00:00.000000Z", "2026-12-01T00:00:00+00:00", "0"]) {
      const state = migrationStateFromLedger(chain([goodSpec(0, { at: bad })]), "mig-1");
      expect(state.chain_verified, JSON.stringify(bad)).toBe(true); // raden er en ekte, hash-kjedet rad: det er tidsteksten som er ugyldig
      expect(state.steps[0]!.completed_at, JSON.stringify(bad)).toBe(bad);
      expect(validateMigrationState(state), JSON.stringify(bad)).toContain("state_inconsistent:time_invalid:0");
      const v = evaluateMigrationStep(state, req("compatible_code"));
      expect(v.allowed, JSON.stringify(bad)).toBe(false);
      expect(v.reasons, JSON.stringify(bad)).toContain("state_inconsistent:time_invalid:0");
    }
    // en gyldig tekst (mikrosekunder fra Postgres) normaliseres til millisekunder og gir ingen funn
    const good = migrationStateFromLedger(chain([goodSpec(0, { at: "2026-12-01T00:00:00.123456Z" })]), "mig-1");
    expect(good.steps[0]!.completed_at).toBe("2026-12-01T00:00:00.123Z");
    expect(validateMigrationState(good)).toEqual([]);
    // og et trinn med ugyldig tid midt i kjeden kan ikke «skjules» av at neste trinn har en gyldig tid
    const mixed = migrationStateFromLedger(chain([goodSpec(0), goodSpec(1, { at: "ikke-en-dato" }), goodSpec(2)]), "mig-1");
    expect(validateMigrationState(mixed)).toEqual(["state_inconsistent:time_invalid:1"]);
  });
});
