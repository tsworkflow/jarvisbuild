import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error - .mjs uten typer (delt med ops/security)
import { SERVICE_ENV } from "../../../infra/local/service-env.mjs";

/**
 * WP-T1 K5 (JARVIS-103): kildenivå-vakt for innkoblingen (main.ts kan ikke importeres - samme presedens som de øvrige *-wiring-testene). Låser at ledger-avstemmingen er AV som standard og KUN er koblet inn bak
 * `JARVIS_TOOL_LEDGER_RECONCILE=on`: konfigurasjonen leses strengt ved oppstart, rutene og den daglige jobben finnes kun med flagget, worker-prosessen leser/registrerer ingenting, og flaggene er i api-manifestet (ikke worker).
 */
const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const MAIN = read("../src/main.ts");
const SERVER = read("../src/server.ts");
const WORKER = read("../src/worker-main.ts");
const EXAMPLE = read("../../../.env.example");
const FLAGS = ["JARVIS_TOOL_LEDGER_RECONCILE", "JARVIS_TOOL_LEDGER_RESERVED_TTL_MINUTES", "JARVIS_TOOL_LEDGER_UNVERIFIED_TTL_HOURS", "JARVIS_TOOL_LEDGER_RECONCILE_HOUR"];

describe("main.ts: konfigurasjon, rute og jobb", () => {
  it("konfigurasjonen parses strengt ved oppstart (stopper på en ukjent verdi), rett etter runtime-rollevakten og digest-modusvakten", () => {
    const roleGuard = MAIN.indexOf("await assertRuntimeRoleSafe(pool);");
    const digestGuard = MAIN.indexOf("assertRequestDigestModeValid(process.env);");
    const parse = MAIN.indexOf("const toolLedgerConfig = parseLedgerReconcileConfig(process.env);");
    expect(roleGuard).toBeGreaterThan(0);
    expect(digestGuard).toBeGreaterThan(roleGuard);
    expect(parse).toBeGreaterThan(digestGuard);
    expect(parse - digestGuard).toBeLessThan(900);
  });

  it("rute-deps settes KUN når flagget er på (betinget spread, ellers er `toolLedger` helt fraværende), og main.ts bygger ALDRI en egen eier-port for dem (`ownerGate` finnes fortsatt kun én gang)", () => {
    expect(MAIN).toMatch(/\.\.\.\(toolLedgerConfig\.enabled \? \{ toolLedger: \{ pool, gateway: toolGateway \} \} : \{\}\),/);
    expect([...MAIN.matchAll(/toolLedger:/g)]).toHaveLength(1);
    expect(MAIN.match(/\bownerGate\s*:/g)).toHaveLength(1);
    expect(MAIN.match(/ownerPredicate\(/g)).toHaveLength(1);
  });

  it("den daglige jobben er registrert KUN inne i `if (toolLedgerConfig.enabled)`, via failOnSweepFailures med samleren sendt inn, og med eget jobbnavn", () => {
    const block = MAIN.match(/if \(toolLedgerConfig\.enabled\) \{\n\s*new DailyScheduler\(\n\s*pool, "tool-ledger-reconcile", envHour\("JARVIS_TOOL_LEDGER_RECONCILE_HOUR", 5\)\n\s*\)\.start\(\(run\) => failOnSweepFailures\("tool-ledger-reconcile", \(failures\) => runLedgerReconcileForAllTenants\(pool, toolLedgerConfig, failures, run\)\)\);\n\s*\}/);
    expect(block, "jobben skal ligge i en `if (toolLedgerConfig.enabled)`-blokk").not.toBeNull();
    expect([...MAIN.matchAll(/"tool-ledger-reconcile"/g)]).toHaveLength(2); // DailyScheduler-navnet og failOnSweepFailures-navnet er det samme
    expect([...MAIN.matchAll(/runLedgerReconcileForAllTenants\(/g)]).toHaveLength(1);
  });
});

describe("server.ts: kroken", () => {
  it("rutene finnes kun når `deps.toolLedger` er satt, og stien er avgrenset til `/tool-ledger/`", () => {
    expect(SERVER).toMatch(/if \(deps\.toolLedger && url\.pathname\.startsWith\("\/tool-ledger\/"\)\) \{\n\s*const handled = await handleToolLedgerRoute\(req, url\.pathname, \{ \.\.\.deps\.toolLedger, ownerGate: deps\.ownerGate \}, \{/);
    expect(SERVER).toContain("toolLedger?: ToolLedgerApiDeps;");
  });

  it("kroken bruker de samme hjelperne som visjons- og signalrutene (grant, eier-port, json, forespørsels-id)", () => {
    const start = SERVER.indexOf("handleToolLedgerRoute(req, url.pathname");
    const hook = SERVER.slice(start, start + 600);
    expect(hook).toContain("authed: (keys, maxBytes) => authedRequest(req, res, deps, keys, maxBytes)");
    expect(hook).toContain("requireOwner: (identity, subject) => requireOwner(res, deps, identity, subject)");
    expect(hook).toContain("json: (status, body) => json(res, status, body)");
    expect(hook).toContain("requestId: () => requestIdOf(res)");
  });
});

describe("worker og manifest", () => {
  it("worker-prosessen validerer digest-modusen ved oppstart som api (en typo stopper den): try/failStartup rett etter runtime-rollevakten og FØR gatewayen bygges (fiks-1, I02)", () => {
    const roleGuard = WORKER.indexOf("await assertRuntimeRoleSafe(pool);");
    const guard = "try {\n  assertRequestDigestModeValid(process.env);\n} catch (err) {\n  failStartup(err);\n}";
    const at = WORKER.indexOf(guard);
    expect(roleGuard).toBeGreaterThan(0);
    expect(at, "vakten skal stå i en try/catch som kaller failStartup").toBeGreaterThan(roleGuard);
    expect(at - roleGuard).toBeLessThan(600);
    expect(WORKER.indexOf("assertRequestDigestModeValid(process.env)")).toBe(at + "try {\n  ".length);
    expect([...WORKER.matchAll(/assertRequestDigestModeValid\(process\.env\)/g)]).toHaveLength(1);
    const gateway = WORKER.indexOf("new ToolGateway(");
    expect(gateway).toBeGreaterThan(0);
    expect(at).toBeLessThan(gateway);
  });

  it("worker-prosessen leser ingen av flaggene og registrerer ingen ledger-jobb eller -rute", () => {
    for (const flag of FLAGS) expect(WORKER, flag).not.toContain(flag);
    expect(WORKER).not.toContain("runLedgerReconcileForAllTenants");
    expect(WORKER).not.toContain("parseLedgerReconcileConfig");
  });

  it("alle fire flaggene er videresendt til api, og dokumentert i .env.example som AV som standard; worker får KUN avstemmingsflagget (gatewayen binder ferdigstillingen til reservasjonen når det er på, fiks-1 B-F2/B-F3), aldri TTL-ene eller klokkeslettet", () => {
    for (const flag of FLAGS) {
      expect((SERVICE_ENV.api as string[]).includes(flag), `api ${flag}`).toBe(true);
      expect((SERVICE_ENV.worker as string[]).includes(flag), `worker ${flag}`).toBe(flag === "JARVIS_TOOL_LEDGER_RECONCILE");
      expect(EXAMPLE, flag).toMatch(new RegExp(`^# ${flag}=`, "m"));
    }
    expect(EXAMPLE).toMatch(/^# JARVIS_TOOL_LEDGER_RECONCILE=off$/m);
    // Ingen duplikat i manifestet (en dobbel linje ville gitt en dobbel nøkkel i compose).
    for (const service of ["api", "worker"] as const) {
      const names = SERVICE_ENV[service] as string[];
      expect(names.filter((n) => n === "JARVIS_TOOL_LEDGER_RECONCILE"), service).toHaveLength(1);
    }
  });
});
