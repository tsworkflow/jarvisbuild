import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { conditionalDefinitionsStamped, productionDefinitions } from "./support/wpt1-production-definitions.ts";

/**
 * WP-T1 fiks-1 (A-M1): VAKTEN mot kallere som kaller en `required`-handling UTEN idempotensnøkkel. Med `JARVIS_TOOL_REQUEST_DIGEST=enforce` avvises et slikt kall (`idempotency_key_required`) uten spor hos en kaller som ikke leser resultatet:
 * `sendTelegram` (kommandosvar og bakgrunnsjobb-varsler til eieren) falt slik bort i stillhet. Her skannes ALL produksjonskode (`apps/*`, `modules/*`, `packages/*`, kun `src`) med TypeScript-parseren etter hvert `<mottaker>.execute({ tool_id, action, ... })`-kall:
 *  - BOKSTAVELIG handling (både `tool_id` og `action` er tekstliteraler) uten `idempotency_key`: handlingens modus i produksjonsregisteret skal IKKE være `required`.
 *  - DYNAMISK kall (verktøy/handling fra en variabel, eller et objekt med spread uten nøkkel): må stå i den gjennomgåtte listen under med begrunnelse, og hver slik oppføring bærer enten en garanti (`keyed`/`read_only`/`caller_checked`) eller en
 *    påstand som kontrolleres mot registeret (`no_required_in_namespace`: ingen handling i navnerommet er `required`, så et kall uten nøkkel kan aldri treffe en).
 *  - HJELPERE som tar verktøy og handling som argumenter (`requireData`, `read`, `this.call`) skannes på samme måte som bokstavelige kall.
 * En NY kaller (eller en ny `required`-handling som en eksisterende dynamisk kaller kan nå) feller testen til den er gjennomgått. Manuelle vertsskript (`scripts/`) er IKKE produksjonskjøring og skannes ikke her (rapportert i leveranserapporten).
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SKIP = new Set(["node_modules", "dist", "test", "coverage", ".turbo"]);

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) out.push(path);
    }
  };
  for (const group of ["apps", "modules", "packages"]) {
    for (const pkg of readdirSync(join(ROOT, group))) {
      const src = join(ROOT, group, pkg, "src");
      try { if (statSync(src).isDirectory()) walk(src); } catch { /* pakken har ingen src */ }
    }
  }
  return out;
}

/** Hjelpere som tar (verktøy, handling) som argumenter og kaller gatewayen: navn -> argumentposisjoner. `tool: "<literal>"` = verktøyet er fast i hjelperen. */
const HELPERS: Array<{ file: string; name: string; toolArg?: number; tool?: string; actionArg: number }> = [
  { file: "modules/executive/src/service.ts", name: "requireData", toolArg: 2, actionArg: 3 },
  { file: "modules/incidents/src/cloudflare-recovery.ts", name: "read", tool: "cloudflare", actionArg: 1 },
  { file: "modules/knowledge/src/drive-source.ts", name: "call", toolArg: 0, actionArg: 1 }
];

interface Site { file: string; line: number; tool: string; action: string; dynamic: boolean; keyed: boolean; via: string }

const literal = (node: ts.Node | undefined): string | undefined => (node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined);

function scan(): Site[] {
  const sites: Site[] = [];
  for (const path of sourceFiles()) {
    const file = relative(ROOT, path).split("\\").join("/");
    const text = readFileSync(path, "utf8");
    if (!text.includes(".execute(") && !HELPERS.some((h) => h.file === file)) continue;
    const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isPropertyAccessExpression(callee) && callee.name.text === "execute" && node.arguments[0] !== undefined && ts.isObjectLiteralExpression(node.arguments[0])) {
          const props = new Map<string, ts.Expression>();
          let spread = false; let spreadHasKey = false;
          for (const p of node.arguments[0].properties) {
            if (ts.isSpreadAssignment(p)) { spread = true; if (p.expression.getText(sf).includes("idempotency_key")) spreadHasKey = true; continue; }
            const name = p.name === undefined ? "?" : ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : p.name.getText(sf);
            props.set(name, ts.isPropertyAssignment(p) ? p.initializer : (p.name as ts.Identifier));
          }
          if (props.has("tool_id") || spread) {
            const tool = literal(props.get("tool_id")); const action = literal(props.get("action"));
            sites.push({
              file, line: lineOf(node), tool: tool ?? `<${props.get("tool_id")?.getText(sf) ?? "none"}>`, action: action ?? `<${props.get("action")?.getText(sf) ?? "none"}>`,
              dynamic: tool === undefined || action === undefined, keyed: props.has("idempotency_key") || spreadHasKey, via: "execute"
            });
          }
        }
        const helper = HELPERS.find((h) => h.file === file && ((ts.isIdentifier(callee) && callee.text === h.name) || (ts.isPropertyAccessExpression(callee) && callee.name.text === h.name && callee.expression.kind === ts.SyntaxKind.ThisKeyword)));
        if (helper !== undefined) {
          const tool = helper.tool ?? literal(node.arguments[helper.toolArg ?? -1]); const action = literal(node.arguments[helper.actionArg]);
          sites.push({
            file, line: lineOf(node), tool: tool ?? `<${node.arguments[helper.toolArg ?? -1]?.getText(sf) ?? "none"}>`, action: action ?? `<${node.arguments[helper.actionArg]?.getText(sf) ?? "none"}>`,
            dynamic: tool === undefined || action === undefined, keyed: false, via: helper.name
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return sites;
}

const defs = [...productionDefinitions(), ...conditionalDefinitionsStamped()];
const modeOf = new Map(defs.map((d) => [`${d.tool_id}.${d.action}`, String(d.idempotency)]));
const classOf = new Map(defs.map((d) => [`${d.tool_id}.${d.action}`, d.capability_class]));
const requiredIn = (tool: string): string[] => defs.filter((d) => d.tool_id === tool && d.idempotency === "required").map((d) => d.action);

type Guarantee = "read_only" | "caller_checked" | "no_required_in_namespace";
/**
 * DYNAMISKE kallere UTEN nøkkel (gjennomgått 2026-12-01). `count` = antall steder i filen med akkurat denne formen; `why` sier HVORFOR et kall uten nøkkel aldri kan treffe en `required`-handling.
 * Dynamiske kall som bærer `idempotency_key` (egenskap, eller en spread som nevner den) er trygge per konstruksjon og står ikke her (mesh-bridge, vekst-utføreren, skymål-utføreren, comms, situasjonsmotoren m.fl.).
 */
const REVIEWED_DYNAMIC: Array<{ file: string; tool: string; action: string; count: number; guarantee: Guarantee; why: string }> = [
  { file: "apps/api/src/finance-actions.ts", tool: "<request.spec.tool_id>", action: "<request.spec.checkAction>", count: 1, guarantee: "read_only", why: "forhåndssjekken (`check_submit_*`) er klasse A (ren lesing); selve betalingen går via en egen vei med nøkkel" },
  { file: "apps/api/src/main.ts", tool: "<none>", action: "<none>", count: 1, guarantee: "caller_checked", why: "klasse D-varslerens `execute: (req) => ...` videresender forespørselen fra `class-d-pipeline.ts`, som ALLTID setter `idempotency_key` (kallet der er skannet som bokstavelig og nøklet)" },
  { file: "apps/api/src/worker-main.ts", tool: "<none>", action: "<none>", count: 1, guarantee: "caller_checked", why: "samme klasse D-varsler som i main.ts (worker-prosessen)" },
  { file: "apps/api/src/personal-routes.ts", tool: "<target.entry.toolId>", action: "<target.entry.readAction>", count: 1, guarantee: "read_only", why: "kun `readAction` (klasse A-lesing av tilstand) i den personlige handlingsveien" },
  { file: "apps/api/src/server.ts", tool: "executive", action: "<action>", count: 4, guarantee: "no_required_in_namespace", why: "eierens kontrollruter (`/executive/*`): ingen executive-handling er `required`" },
  { file: "apps/api/src/server.ts", tool: "owner_controls", action: "<action>", count: 1, guarantee: "no_required_in_namespace", why: "eierruten for tilkoblinger: ingen owner_controls-handling er `required` (`set_connector_credential` er `optional`, se runbook 4.3)" },
  { file: "apps/api/src/server.ts", tool: "memory", action: "<action>", count: 1, guarantee: "no_required_in_namespace", why: "godkjenn/avvis minneforslag: ingen memory-handling er `required`" },
  { file: "apps/api/src/server.ts", tool: "governance", action: "<action>", count: 2, guarantee: "no_required_in_namespace", why: "styringsrutene: ingen governance-handling er `required`" },
  { file: "apps/api/src/server.ts", tool: "<provider>", action: "<action>", count: 1, guarantee: "read_only", why: "`/infra/cloud/read`: avviser alt som ikke er klasse A (`cloud_read_not_a_read_action`) før kallet" },
  { file: "apps/api/src/server.ts", tool: "<entry.spec.toolId>", action: "<entry.op.action>", count: 1, guarantee: "read_only", why: "`/growth/read`: avviser alt som ikke er klasse A (`entry.op.risk !== \"A\"`) før kallet" },
  { file: "modules/executive/src/service.ts", tool: "<toolId>", action: "<action>", count: 1, guarantee: "read_only", why: "`requireData` brukes kun til lesinger (bokstavelige kallere skannes som hjelper og skal være klasse A)" },
  { file: "modules/incidents/src/cloudflare-recovery.ts", tool: "cloudflare", action: "<action>", count: 1, guarantee: "read_only", why: "`read()` er kun lesing (bokstavelige kallere skannes som hjelper og skal være klasse A); `write()` bærer nøkkelen" },
  { file: "modules/knowledge/src/drive-source.ts", tool: "<toolId>", action: "<action>", count: 1, guarantee: "read_only", why: "kunnskapskilden leser kun (list/les); bokstavelige kallere skannes som hjelper og skal være klasse A" },
  { file: "modules/owner-controls/src/transport.ts", tool: "<definition.live_test.tool_id>", action: "<definition.live_test.action>", count: 1, guarantee: "read_only", why: "tilkoblingstesten kjører kun `live_test`-handlingen (klasse A, lesing)" },
  { file: "modules/tool-gateway/src/connector-health-sweep.ts", tool: "<def.live_test.tool_id>", action: "<def.live_test.action>", count: 1, guarantee: "read_only", why: "helsesveipet kjører kun `live_test` (klasse A)" },
  { file: "modules/tool-gateway/src/personal/action-reconcile.ts", tool: "<domain.toolId>", action: "<domain.readAction>", count: 1, guarantee: "read_only", why: "avstemmingen bruker kun `readAction` (klasse A)" }
];

const sites = scan();
const keyOf = (s: { file: string; tool: string; action: string }): string => `${s.file}|${s.tool}|${s.action}`;

describe("A-M1: kaller-vakten mot `required`-handlinger uten nøkkel", () => {
  it("skanneren finner kallene (ikke en tom skanning): flere hundre kall, og både bokstavelige og dynamiske", () => {
    expect(sites.length).toBeGreaterThan(80);
    expect(sites.some((s) => !s.dynamic)).toBe(true);
    expect(sites.some((s) => s.dynamic)).toBe(true);
    expect(sites.filter((s) => s.file === "apps/api/src/main.ts" && s.tool === "telegram" && s.action === "notify").length).toBeGreaterThanOrEqual(2);
  });

  it("INGEN bokstavelig kall av en `required`-handling uten `idempotency_key` i produksjonskoden (sendTelegram var det eneste før fiks-1)", () => {
    const offenders = sites.filter((s) => !s.dynamic && !s.keyed).filter((s) => modeOf.get(`${s.tool}.${s.action}`) === "required")
      .map((s) => `${s.file}:${s.line} ${s.tool}.${s.action} (${s.via})`);
    expect(offenders, "et kall av en `required`-handling MÅ sende `idempotency_key` (ellers avvises det stille i enforce)").toEqual([]);
  });

  it("hvert bokstavelig kall uten nøkkel peker på en handling registeret kjenner (en feilstavet eller ikke-registrert handling er ikke «trygg»)", () => {
    const unknown = sites.filter((s) => !s.dynamic && !s.keyed).filter((s) => !modeOf.has(`${s.tool}.${s.action}`)).map((s) => `${s.file}:${s.line} ${s.tool}.${s.action}`);
    // Betinget registrerte familier (flagg-styrte) står i `conditionalDefinitionsStamped`; en ny familie må legges dit (eller vurderes eksplisitt her).
    expect(unknown, "legg til i registersammensetningen eller vurder kallet").toEqual([]);
  });

  it("HVERT dynamisk kall uten nøkkel er gjennomgått: ingen ny kaller uten at den står i listen (med antall), og listen har ingen døde oppføringer", () => {
    const found = new Map<string, number>();
    for (const s of sites.filter((x) => x.dynamic && !x.keyed)) found.set(keyOf(s), (found.get(keyOf(s)) ?? 0) + 1);
    const reviewed = new Map(REVIEWED_DYNAMIC.map((r) => [keyOf(r), r.count]));
    const unreviewed = [...found].filter(([k, n]) => reviewed.get(k) !== n).map(([k, n]) => `${k} x${n}`);
    const dead = [...reviewed].filter(([k]) => !found.has(k)).map(([k]) => k);
    expect({ unreviewed, dead }, "ny dynamisk kaller: gjennomgå at den aldri kan treffe en `required`-handling uten nøkkel, og legg den i REVIEWED_DYNAMIC").toEqual({ unreviewed: [], dead: [] });
  });

  it("`no_required_in_namespace`-påstandene stemmer mot registeret, og `read_only`-hjelperne kalles bare med klasse A-handlinger", () => {
    for (const r of REVIEWED_DYNAMIC.filter((x) => x.guarantee === "no_required_in_namespace")) expect(requiredIn(r.tool), `${r.tool}: ${r.why}`).toEqual([]);
    const helperSites = sites.filter((s) => s.via !== "execute" && !s.dynamic);
    expect(helperSites.length).toBeGreaterThan(10);
    for (const s of helperSites) {
      // Alle tre hjelperne er rene lesehjelpere: hver bokstavelig handling de kalles med er klasse A (en skrivehandling gjennom `requireData`/`read`/`call` ville gått uten nøkkel).
      expect(classOf.get(`${s.tool}.${s.action}`), `${s.file}:${s.line} ${s.tool}.${s.action} via ${s.via} skal være en lesing (klasse A)`).toBe("A");
    }
  });

  it("sendTelegram (main.ts): unik nøkkel per del, resultatet leses og feil logges (kun en fast kode), og delingen kutter aldri et surrogatpar", () => {
    const main = readFileSync(join(ROOT, "apps/api/src/main.ts"), "utf8");
    const start = main.indexOf("const sendTelegram = async (text: string) => {");
    expect(start).toBeGreaterThan(0);
    const body = main.slice(start, main.indexOf("\n  };", start));
    expect(body).toContain("for (const part of splitTextForMessages(text, 3900))");
    expect(body).toContain("idempotency_key: `tg-send-${randomUUID()}`");
    expect(body).toContain("if (!result.ok) console.error(");
    expect(body).toContain("telegram_send_failed");
    expect(body).not.toContain("part.text }, idempotency_key: `tg-send-${text");
    expect(main).toContain('import { randomUUID } from "node:crypto";');
  });
});
