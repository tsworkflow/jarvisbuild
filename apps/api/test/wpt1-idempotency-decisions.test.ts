import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isSelfRecoveryAction } from "@jarvis/policy";
import {
  CLASS_D_EXEMPT_ACTIONS, DIGEST_EXCLUDED_PARAMETERS, SECRET_LIKE_PARAMETER_NAME, SECRET_NAME_NOT_A_SECRET,
  buildToolManifest, decideIdempotency, inferEffect, isClassDExempt, isJarvisCoreNamespace, type ToolDefinition
} from "@jarvis/tool-gateway";
import { productionDefinitions } from "./support/wpt1-production-definitions.ts";

/**
 * WP-T1 K4 (JARVIS-102): vakten som tvinger hver skrivehandling til å ta stilling til nøkkelkravet. Produksjonsregisteret (samme sammensetning som `part3-tool-manifest.test.ts`) får `idempotency` fra den deterministiske
 * listen (`idempotency-requirements.ts`); den utledede listen er festet i `fixtures/wpt1-idempotency-decisions.json`. En NY skrivehandling, en endret regel eller en endret definisjon endrer listen og feller testen
 * til fixturen er regenerert BEVISST (`UPDATE_IDEMPOTENCY_FIXTURE=1 pnpm exec vitest run apps/api/test/wpt1-idempotency-decisions.test.ts`) og diffen er forklart i PR-en (hver endring = en beslutning om at en handling skal/ikke skal kreve nøkkel).
 */
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "wpt1-idempotency-decisions.json");

interface Row { key: string; class: string; effect: string; external: boolean; mode: string; rule: string }
const defs = productionDefinitions();
const rowOf = (d: ToolDefinition): Row => ({
  key: `${d.tool_id}.${d.action}`, class: d.capability_class, effect: inferEffect(d.tool_id, d.action), external: !isJarvisCoreNamespace(d.tool_id), mode: String(d.idempotency), rule: decideIdempotency(d).rule
});
const rows = defs.map(rowOf).sort((a, b) => (a.key < b.key ? -1 : 1));
const isRead = (r: Row): boolean => r.class === "A" || r.effect === "read";
const writes = rows.filter((r) => !isRead(r));
/**
 * Fiks-1 (A-L3): fixturen pinner ALLE handlinger som ikke er klasse A (ikke bare de med skriveeffekt). Fem klasse B-handlinger hadde effekt `read` (navneinferensen: `resolve`/`get_` er lese-verb) og falt dermed utenfor festet -
 * en feilklassifisering kunne aldri felle testen. Tre er nå rettet (effekt `write`, se `tool-manifest.ts`); de to Neonomics-URL-hentingene beholder effekt `read` (se `NON_A_READ_EFFECT`).
 */
const pinnedRows = rows.filter((r) => r.class !== "A");
/** Klasse B/C/D-handlinger med effekt `read` (bevisst, én gang gjennomgått): å hente SCA-autorisasjons-URL-en genererer kun en ny CSRF-state i Jarvis (en retry gir en ny lenke, ingen ekstern effekt å duplisere) - `none`. */
const NON_A_READ_EFFECT = ["finance_neonomics.get_consent_authorization_url", "finance_neonomics.get_payment_authorization_url"];

describe("K4: produksjonsregisteret er merket fra den deterministiske nøkkelkrav-listen", () => {
  it("HVER produksjonsdefinisjon bærer en eksplisitt `idempotency` (ingen slipper forbi komposisjonsroten uten stilling)", () => {
    expect(defs.length).toBeGreaterThan(400);
    for (const d of defs) expect(["required", "optional", "none"], `${d.tool_id}.${d.action}`).toContain(d.idempotency);
  });

  it("listen over ALLE handlinger som ikke er klasse A er festet: en ny/endret handling feller testen til fixturen er regenerert og forklart", () => {
    if (process.env["UPDATE_IDEMPOTENCY_FIXTURE"] === "1") writeFileSync(FIXTURE, `${JSON.stringify(pinnedRows, null, 1)}\n`, "utf8");
    expect(existsSync(FIXTURE), "fixturen mangler: kjør med UPDATE_IDEMPOTENCY_FIXTURE=1").toBe(true);
    const pinned = JSON.parse(readFileSync(FIXTURE, "utf8")) as Row[];
    const pinnedByKey = new Map(pinned.map((r) => [r.key, r]));
    const added = pinnedRows.filter((r) => !pinnedByKey.has(r.key)).map((r) => `${r.key} (${r.mode}, ${r.rule})`);
    const removed = pinned.filter((r) => !pinnedRows.some((w) => w.key === r.key)).map((r) => r.key);
    const changed = pinnedRows.filter((r) => pinnedByKey.has(r.key) && JSON.stringify(pinnedByKey.get(r.key)) !== JSON.stringify(r)).map((r) => `${r.key}: ${JSON.stringify(pinnedByKey.get(r.key))} -> ${JSON.stringify(r)}`);
    expect({ added, removed, changed }, "ta stilling til nøkkelkravet for hver ny/endret handling (se idempotency-requirements.ts), regenerer fixturen og forklar endringen").toEqual({ added: [], removed: [], changed: [] });
  });

  it("A-L3: klasse B/C/D med effekt `read` er en kjent, kort liste (en NY feilklassifisert skrivehandling uten skriveeffekt feller testen), og de er `none`", () => {
    const nonARead = rows.filter((r) => r.class !== "A" && r.effect === "read");
    expect(nonARead.map((r) => r.key).sort()).toEqual(NON_A_READ_EFFECT);
    for (const r of nonARead) expect(r.mode, r.key).toBe("none");
    // De tre `resolve`-handlingene er skriving (klasse B), idempotente (samme kall gir samme tilstand): `optional`.
    for (const key of ["executive.resolve_situation", "situations.resolve", "growth.resolve_action_recommendation"]) {
      expect(rows.find((r) => r.key === key), key).toMatchObject({ class: "B", effect: "write", mode: "optional", rule: "R7b_internal_state" });
    }
  });

  it("A-L3: definisjonens EGEN erklæring gjelder - en skrivehandling som erklærer `idempotent_external: false` er `required` (ekstern: R6, Jarvis-eid: R6b), unntatt nødbrytere/selvgjenoppretting", () => {
    const declared = defs.filter((d) => d.capability_class !== "A" && inferEffect(d.tool_id, d.action) !== "read" && d.idempotent_external === false && !(isClassDExempt(d) || isSelfRecoveryAction(d.tool_id, d.action)));
    expect(declared.length).toBeGreaterThan(40);
    for (const d of declared) expect(d.idempotency, `${d.tool_id}.${d.action}`).toBe("required");
    const core = declared.filter((d) => isJarvisCoreNamespace(d.tool_id));
    expect(core.map((d) => `${d.tool_id}.${d.action}`)).toEqual(expect.arrayContaining(["operations.escalate_task", "operations.create_task", "support.create_ticket", "support.add_internal_note", "contract.add_version", "consent.record_decision", "tasks.delegate_background_task", "business.create_contact"]));
    for (const d of core) expect(decideIdempotency(d).rule, `${d.tool_id}.${d.action}`).toMatch(/^(R2_class_d|R3_money|R4_outbound|R5_delete|R6b_internal_not_idempotent)$/);
  });

  it("A-L4: tilstandsflippende handlinger er `required` (promote/rollback/kortets grenser), og de to bevisste unntakene er `optional` (eierruten sender ingen nøkkel; replay-risikoen står i runbook 4.3)", () => {
    for (const key of ["vercel.promote_deployment", "vercel.rollback_deployment", "finance_wallester.update_spend_policy"]) {
      expect(rows.find((r) => r.key === key), key).toMatchObject({ mode: "required", rule: "R6c_state_flip" });
    }
    for (const key of ["vercel.upsert_env", "owner_controls.set_connector_credential"]) {
      expect(rows.find((r) => r.key === key)?.mode, key).toBe("optional");
    }
  });

  it("ren lesing er `none`; ingen klasse A-handling er noen gang `required`", () => {
    for (const r of rows.filter(isRead)) expect(["none", "optional"], r.key).toContain(r.mode); // `optional` kun for nødbrytere/selvgjenoppretting som også er lesinger
    for (const r of rows.filter((x) => x.class === "A")) expect(r.mode, r.key).not.toBe("required");
  });

  it("klasse D er `required`, UNNTATT nødbryterne/selvgjenopprettingen (må virke uten nøkkel: `optional`)", () => {
    for (const d of defs.filter((x) => x.capability_class === "D")) {
      const exempt = isClassDExempt(d) || isSelfRecoveryAction(d.tool_id, d.action);
      expect(d.idempotency, `${d.tool_id}.${d.action}`).toBe(exempt ? "optional" : "required");
    }
    for (const key of CLASS_D_EXEMPT_ACTIONS) {
      const d = defs.find((x) => `${x.tool_id}:${x.action}` === key);
      if (d) expect(d.idempotency, key).toBe("optional");
    }
  });

  it("håndhevingen er aldri svakere enn manifestets utledede krav: alt manifestet kaller `required` er `required` her (unntatt nødbryterne)", () => {
    const manifest = buildToolManifest(defs);
    for (const d of defs) {
      const entry = manifest.get(`${d.tool_id}.${d.action}`)!;
      const exempt = isClassDExempt(d) || isSelfRecoveryAction(d.tool_id, d.action);
      if (entry.idempotency === "required" && !exempt) expect(d.idempotency, entry.key).toBe("required");
    }
  });

  it("pengehandlinger, utsendelse, sletting og klasse D er alltid `required` (R2-R5)", () => {
    for (const r of writes) {
      if (["pay", "send", "delete"].includes(r.effect) || r.class === "D") {
        const exempt = r.rule === "R0_safety_switch";
        expect(r.mode, r.key).toBe(exempt ? "optional" : "required");
      }
    }
    const required = writes.filter((r) => r.mode === "required").map((r) => r.key);
    for (const key of ["email.send", "slack.notify", "telegram.notify", "twilio.notify", "finance.submit_payment_intent", "finance_wallester.submit_card", "drive.trash", "business.delete_lead", "calendar.create_event", "github.comment_on_issue", "support.reply", "openai_images.generate_image"]) {
      expect(required, key).toContain(key);
    }
  });

  it("Jarvis-eid intern tilstand og idempotente leverandørhandlinger er `optional` (R7), og hver beslutning har en regel", () => {
    for (const r of writes) {
      if (r.rule === "R7a_external_idempotent" || r.rule === "R7b_internal_state") expect(r.mode, r.key).toBe("optional");
      if (r.rule === "R6_external_not_idempotent" || r.rule === "R6b_internal_not_idempotent" || r.rule === "R6c_state_flip") expect(r.mode, r.key).toBe("required");
    }
    expect(new Set(writes.map((r) => r.rule)).size).toBeGreaterThanOrEqual(6);
  });
});

describe("K1/K4: felt med hemmelighetsaktige navn er enten utelatt fra digesten eller erklært ikke-hemmelige", () => {
  it("hvert skjemafelt som ligner en hemmelighet står i DIGEST_EXCLUDED_PARAMETERS (og definisjonen bærer det) eller i SECRET_NAME_NOT_A_SECRET med begrunnelse", () => {
    const offenders: string[] = [];
    for (const d of defs) {
      const shape = (d.input_schema as unknown as { shape?: Record<string, unknown> }).shape ?? {};
      for (const field of Object.keys(shape)) {
        if (!SECRET_LIKE_PARAMETER_NAME.test(field)) continue;
        const key = `${d.tool_id}.${d.action}`;
        const excluded = (DIGEST_EXCLUDED_PARAMETERS[key] ?? []).includes(field) && (d.digest_exclude_parameters ?? []).includes(field);
        const declaredHarmless = SECRET_NAME_NOT_A_SECRET[`${key}.${field}`] !== undefined;
        if (!excluded && !declaredHarmless) offenders.push(`${key}.${field}`);
      }
    }
    expect(offenders, "et felt som ligner en hemmelighet må utelates fra request_digest (DIGEST_EXCLUDED_PARAMETERS) eller erklæres ikke-hemmelig").toEqual([]);
  });

  it("hver oppføring i listene peker på en registrert handling med det feltet (ingen døde unntak)", () => {
    for (const [key, fields] of Object.entries(DIGEST_EXCLUDED_PARAMETERS)) {
      const d = defs.find((x) => `${x.tool_id}.${x.action}` === key);
      expect(d, key).toBeDefined();
      const shape = (d!.input_schema as unknown as { shape?: Record<string, unknown> }).shape ?? {};
      for (const f of fields) expect(Object.keys(shape), `${key}.${f}`).toContain(f);
    }
    for (const full of Object.keys(SECRET_NAME_NOT_A_SECRET)) {
      const [tool, action, field] = [full.split(".")[0]!, full.split(".")[1]!, full.split(".")[2]!];
      const d = defs.find((x) => x.tool_id === tool && x.action === action);
      expect(d, full).toBeDefined();
      expect(Object.keys((d!.input_schema as unknown as { shape?: Record<string, unknown> }).shape ?? {}), full).toContain(field);
    }
  });
});
