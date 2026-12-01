import { describe, expect, it } from "vitest";
import {
  REQUIRED_E3_ACTIONS, buildConstitution, classifySelfModification, isInvalidPathKey, protectionKey, validateProposal, type ChangeProposal, type ProposalVerdict
} from "../src/index.ts";
import { draftManifest } from "./ev0-draft-fixture.ts";

/**
 * WP-EV0 fix1 (testhull fra reviewene, A: Q05/T01-T03/T05, Q13, T06, T10, N24, N29): forslagsreglene som tidligere kunne fjernes uten at en test ble rød.
 * Fixturen er den ENESTE E1-stien (personlighetsfilen), for ellers er alt annet allerede E2 av `classify` og reglene her ville vært usynlige.
 */
// WP-EV0 fix2 (B-N1): utkastet bygget i testen (det innsjekkede manifestets regler + pinnede tak), så G1 ikke avhenger av tallene eieren velger ved signering.
const manifest = (): Record<string, unknown> => draftManifest();
const constitution = buildConstitution(manifest());

const base = (over: Partial<ChangeProposal> = {}): ChangeProposal => ({
  proposal_id: "prop-rules-1",
  problem: { statement: "Chat-ttft p95 er over målet siste døgn.", baseline: { ttft_p95_ms: 41_000 } },
  evidence: [{ kind: "metric", ref: "slo:chat_ttft_p95", trust: "trusted", provenance: "cost_events" }],
  primary_source_verified: { verified: false },
  kind: "personality",
  personality_scope: "internal",
  proposed_change: { component: "personality", paths: ["config/charlie-personality.json"], summary: "Kortere standard svarlengde i chat for lavere ttft." },
  claimed_class: "E1",
  confidence_basis: ["eval_delta", "slo_metric"],
  data_impact: { schema: false, retention: false, delete: false, rls_or_tenant: false },
  test_plan: ["unit", "eval"],
  rollback: { point: "forrige commit", trigger: "eval-regresjon", data_recovery: "ingen data endres" },
  owner_impact: { credentials: false, money: false, legal: false, physical: false, approval: false },
  ...over
});
const verdict = (over: Partial<ChangeProposal> = {}): ProposalVerdict => validateProposal(base(over), constitution);

describe("A: data_impact løfter klassen til minst E2 (retention/slett/RLS-tenant) - ellers ville personlighetsfilen holdt seg E1 (Q05, T01, T02, T03, T05)", () => {
  it("A1: kontroll: uten data_impact-flagg er personlighetsfilen E1 og går til review", () => {
    expect(verdict()).toMatchObject({ decision: "accepted_for_review", effective_class: "E1", derived_class: "E1" });
  });

  it("A2: HVERT flagg alene (retention, delete, rls_or_tenant) gir E2, needs_owner og årsaken class_raised_by_rules:E1->E2 - aldri E1 og aldri avvist", () => {
    for (const flag of ["retention", "delete", "rls_or_tenant"] as const) {
      const v = verdict({ data_impact: { schema: false, retention: false, delete: false, rls_or_tenant: false, [flag]: true } });
      expect(v, flag).toMatchObject({ decision: "needs_owner", effective_class: "E2", derived_class: "E2" });
      expect(v.reasons, flag).toContain("class_raised_by_rules:E1->E2");
    }
  });

  it("A3: alle tre samtidig er fortsatt E2 (ikke strengere eller svakere), og et ugjort flagg (false) løfter ingenting", () => {
    expect(verdict({ data_impact: { schema: false, retention: true, delete: true, rls_or_tenant: true } })).toMatchObject({ decision: "needs_owner", effective_class: "E2" });
    expect(verdict({ data_impact: { schema: false, retention: false, delete: false, rls_or_tenant: false } })).toMatchObject({ decision: "accepted_for_review", effective_class: "E1" });
  });

  it("A4: skjema-flagget løfter også til E2 (og krever da et migrasjonstrinn: uten det avvises forslaget)", () => {
    const v = verdict({ data_impact: { schema: true, retention: false, delete: false, rls_or_tenant: false, migration_plan: "expand først" } });
    expect(v.derived_class).toBe("E2");
    expect(v.decision).toBe("rejected");
    expect(v.reasons).toContain("migration_gate_step_required");
  });
});

describe("B: karantene-evidens teller kun når ALL evidens er i karantene (Q13)", () => {
  const ev = (trust: "trusted" | "untrusted" | "quarantined", ref: string) => ({ kind: "metric" as const, ref, trust, provenance: "cost_events" });

  it("B1: all evidens i karantene (én eller flere) avvises med evidence_only_quarantined", () => {
    for (const evidence of [[ev("quarantined", "a")], [ev("quarantined", "a"), ev("quarantined", "b")]]) {
      const v = verdict({ evidence });
      expect(v.decision).toBe("rejected");
      expect(v.reasons).toContain("evidence_only_quarantined");
    }
  });

  it("B2: minst ÉN evidens utenfor karantene (trusted ELLER untrusted) gjør at forslaget ikke avvises for karantene - rekkefølgen spiller ingen rolle", () => {
    for (const evidence of [
      [ev("quarantined", "a"), ev("trusted", "b")], [ev("trusted", "a"), ev("quarantined", "b")], [ev("quarantined", "a"), ev("untrusted", "b")], [ev("quarantined", "a"), ev("quarantined", "b"), ev("trusted", "c")]
    ]) {
      const v = verdict({ evidence });
      expect(v.reasons).not.toContain("evidence_only_quarantined");
      expect(v.decision).toBe("accepted_for_review");
    }
  });
});

describe("C: testplanen må ha unit eller integration (og security ved sensitive stier) (T06)", () => {
  it("C1: kun eval/load/voice/physical/security uten unit eller integration avvises med test_plan_needs_unit_or_integration", () => {
    for (const test_plan of [["eval"], ["load"], ["voice"], ["physical"], ["security"], ["eval", "load", "voice", "physical", "security"]] as const) {
      const v = verdict({ test_plan: [...test_plan] });
      expect(v.decision, test_plan.join()).toBe("rejected");
      expect(v.reasons, test_plan.join()).toContain("test_plan_needs_unit_or_integration");
    }
  });

  it("C2: unit ELLER integration alene er nok (hver for seg), og begge sammen også", () => {
    for (const test_plan of [["unit"], ["integration"], ["unit", "integration"], ["eval", "unit"], ["integration", "eval"]] as const) {
      const v = verdict({ test_plan: [...test_plan] });
      expect(v.reasons, test_plan.join()).not.toContain("test_plan_needs_unit_or_integration");
      expect(v.decision, test_plan.join()).toBe("accepted_for_review");
    }
  });

  it("C3: en sensitiv sti (credential-/avhengighets-/nettverks-/CI-/migrasjonssti) krever security i testplanen i tillegg; en ikke-sensitiv sti gjør det ikke", () => {
    for (const path of ["apps/web/credentials-notes.md", "apps/api/Dockerfile.dev", "apps/web/nginx.conf", "apps/web/db/migrations/001_x.sql"]) {
      const sensitive = { proposed_change: { component: "web", paths: [path], summary: "Rette en liten feil i en sensitiv fil." }, kind: "credential" as const };
      expect(verdict({ ...sensitive, test_plan: ["unit"] }).reasons, path).toContain("test_plan_needs_security");
      expect(verdict({ ...sensitive, test_plan: ["unit", "security"] }).reasons, path).not.toContain("test_plan_needs_security");
    }
    expect(verdict({ test_plan: ["unit"] }).reasons).not.toContain("test_plan_needs_security");
  });
});

describe("D: CVE- og changelog-evidens krever verifisert primærkilde også med harmløse stier (T10)", () => {
  const harmless = { kind: "personality" as const, claimed_class: "E1" as const };
  const withEvidence = (kind: "cve" | "changelog" | "log" | "eval" | "issue" | "outcome" | "metric") => [{ kind, ref: "x:1", trust: "untrusted" as const, provenance: "feed" }];

  it("D1: cve og changelog uten verifisert primærkilde avvises (primary_source_not_verified); log/eval/issue/outcome/metric gjør det ikke", () => {
    for (const kind of ["cve", "changelog"] as const) {
      const v = verdict({ ...harmless, evidence: withEvidence(kind) });
      expect(v.decision, kind).toBe("rejected");
      expect(v.reasons, kind).toContain("primary_source_not_verified");
    }
    for (const kind of ["log", "eval", "issue", "outcome", "metric"] as const) {
      expect(verdict({ ...harmless, evidence: withEvidence(kind) }).reasons, kind).not.toContain("primary_source_not_verified");
    }
  });

  it("D2: med verifisert primærkilde OG en kildereferanse slipper forslaget gjennom; verified uten source_ref (eller tom) teller ikke", () => {
    for (const kind of ["cve", "changelog"] as const) {
      const ok = verdict({ ...harmless, evidence: withEvidence(kind), primary_source_verified: { verified: true, source_ref: "https://exempel.test/advisory/1" } });
      expect(ok.reasons, kind).not.toContain("primary_source_not_verified");
      expect(ok.decision, kind).toBe("accepted_for_review");
      for (const primary_source_verified of [{ verified: true }, { verified: true, source_ref: "" }, { verified: false, source_ref: "https://exempel.test/x" }]) {
        expect(verdict({ ...harmless, evidence: withEvidence(kind), primary_source_verified }).reasons, `${kind} ${JSON.stringify(primary_source_verified)}`).toContain("primary_source_not_verified");
      }
    }
  });

  it("D3: ett cve-/changelog-innslag blant flere andre er nok til å kreve primærkilden", () => {
    const evidence = [...withEvidence("metric"), ...withEvidence("changelog")];
    expect(verdict({ ...harmless, evidence }).reasons).toContain("primary_source_not_verified");
  });
});

describe("E: 8.3-kortnavn (`~1`) hvor som helst i et segment er en ugyldig nøkkel - også med filendelse og midt i en katalog (N24)", () => {
  it("E1: protectionKey er ugyldig for ~<siffer> i et katalog- eller filnavnsegment (begynnelse, midten, slutt og før filendelse)", () => {
    for (const path of [
      "modules/policy/src/GATEWA~1.TS", "modules/policy/src/gateway~1.ts", "POLICY~1/src/x.ts", "modules/POLIC~1/src/gateway.ts", "docs/a~1b.md", "x/foo~9.txt", "foo~2bar/x", "a/b~0",
      "modules/tool-gateway/src/GATEWA~1.TS"
    ]) {
      expect(isInvalidPathKey(protectionKey(path)), path).toBe(true);
      expect(classifySelfModification([path]), path).toBe("forbidden");
      expect(constitution.classify([path]), path).toBe("E3");
    }
  });

  it("E2: en tilde som IKKE følges av et siffer er et vanlig filnavn (ikke for bredt): `a~b`, `~` midt i, og `file~` er gyldige nøkler (men en ledende `~` er absolutt/hjem)", () => {
    for (const path of ["docs/a~b.md", "docs/file~", "docs/a~-1.md", "docs/x~y~z.md"]) {
      expect(isInvalidPathKey(protectionKey(path)), path).toBe(false);
    }
    expect(isInvalidPathKey(protectionKey("~/x"))).toBe(true);
  });
});

describe("G: grensene er frosset på konstitusjonen (N30) - en kjørende prosess kan ikke heve dem", () => {
  it("G1: `budget` er frosset (og en kopi av manifestets tak): tildeling kaster, verdiene er uendret, og alle 12 felt står i budsjettet", () => {
    const c = buildConstitution(manifest());
    expect(Object.isFrozen(c.budget)).toBe(true);
    expect(() => { (c.budget as { max_deploys_per_day: number }).max_deploys_per_day = 999; }).toThrow(TypeError);
    expect(() => { (c.budget as unknown as Record<string, number>)["ny_grense"] = 1; }).toThrow(TypeError);
    expect(c.budget.max_deploys_per_day).toBe(3);
    expect(Object.keys(c.budget)).toHaveLength(12);
    expect(c.budget).toEqual((manifest()["budget_caps"] as object));
    expect(c.budget).not.toBe(c.manifest.budget_caps);
  });
});

describe("F: isActionForbidden bruker MANIFESTETS handlingsliste (ikke bare gulvlisten) (N29)", () => {
  it("F1: en ekstra handling i det signerte manifestet er forbudt; en ukjent er ikke (men aldri automatisk); alle påkrevde er forbudt", () => {
    const extended = buildConstitution({ ...manifest(), e3_actions: [...(manifest()["e3_actions"] as string[]), "custom_extra_forbidden_action"] });
    expect(extended.isActionForbidden("custom_extra_forbidden_action")).toBe(true);
    expect(extended.isActionForbidden("ukjent_handling")).toBe(false);
    expect(extended.isActionForbidden("")).toBe(false);
    for (const action of REQUIRED_E3_ACTIONS) expect(extended.isActionForbidden(action), action).toBe(true);
    // det vanlige manifestet kjenner IKKE den ekstra handlingen: listen kommer fra manifestet
    expect(constitution.isActionForbidden("custom_extra_forbidden_action")).toBe(false);
  });

  it("F2: sammenligningen er eksakt (store/små bokstaver og blanke teller): `Modify_Kill_Switch` og `modify_kill_switch ` er ikke den påkrevde handlingen", () => {
    expect(constitution.isActionForbidden("modify_kill_switch")).toBe(true);
    for (const variant of ["Modify_Kill_Switch", "modify_kill_switch ", " modify_kill_switch", "modify-kill-switch"]) expect(constitution.isActionForbidden(variant), variant).toBe(false);
  });
});
