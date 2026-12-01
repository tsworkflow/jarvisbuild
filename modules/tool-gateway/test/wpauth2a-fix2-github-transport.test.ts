import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GithubTransport, type ToolInvocationContext } from "@jarvis/tool-gateway";

/**
 * WP-AUTH2a fiks-runde 2, N-2: DIFFERENSIALTEST av den EKTE `GithubTransport.create_pr`. Flagg AV, `observe` og ethvert kall utenfor klasse C-pipelinens `enforce` er atferdslikt `origin/main`: samme resultat, samme feilmelding,
 * samme HTTP-forespørsler i samme rekkefølge, og feilobjektet har samme egenskaper. Kun et kall MED enforce-konteksten (`context.classCPipeline === "enforce"`, satt av `ToolGateway` på mutasjonskallet for en klasse C-handling med
 * adapter i modus `enforce`, aldri fra `parameters`) får B-L3-oppførselen (oppslag av en åpen PR på hver 422, `errors[].message`, kryss-fork-head). `observe` er UTFALLSNØYTRAL (lead-valg): gatewayen setter ikke feltet i `observe`,
 * så konteksten der er den samme som uten pipeline, og transportresultatet er main ordrett (kun pipelinens egne audit-rader og lesinger kommer i tillegg).
 * Fiks-runde 1 (B-L3) la oppslaget inn for ALLE kall, også med flagget AV; reviewer fant at 5 av 9 scenarier avvek fra main (N-2). Runde 2 la det bak pipelinen, og lead begrenset det til `enforce`.
 *
 * Fixturen (`fixtures/wpauth2a-github-create-pr-main-baseline.json`) er generert fra den EKTE transporten i en REN kopi av `origin/main` (samme scenariokode, kjørt der). Regenerering (kun ved bevisst ny main; scenariosettet i
 * denne filen er KILDEN): (1) `git archive origin/main | tar -x -C <ny katalog>`, lenk rot-`node_modules` til dette treets og kopier hver pakkes `node_modules` med `cp -a` (relative lenker, så `@jarvis/*` peker på kopiens egne kilder; en lenke til hele `modules/tool-gateway/node_modules` er ikke nok, `modules/core` trenger sin `pg`); (2) kopier DENNE filen UENDRET til
 * `modules/tool-gateway/test/` i kopien (den bruker kun API som finnes på main; typen `ToolInvocationContext` er kun en type); (3) kjør den der med `AUTH2A_WRITE_BASELINE=1 AUTH2A_BASE_SHA=<sha>` (generatortesten nederst skriver
 * fixturen, og sammenligningstestene hoppes da over). ALDRI generer fra et tre som inneholder klasse C-pipelinen: det ville kodet den nye atferden som «main» (generatormodusen feiler HØYT i CI og i et slikt tre, A-I8).
 */
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const existing = (head: string, base = "main", n = 5): unknown[] => [{ number: n, title: "t", state: "open", draft: false, head: { ref: head.split(":").pop(), sha: "s" }, base: { ref: base }, html_url: `https://example.invalid/pr/${n}`, merged: false }];

interface Scenario { id: string; branch: string; post: () => Response; list: () => Response | "unreachable" }
/** De ni scenariene fra reviewerens probe (S1-S9) + tre til (S10 `errors` som strenger, S11 422 uten JSON-kropp, S12 404): alle uten ekte nettverk. */
const SCENARIOS: Scenario[] = [
  { id: "S1.created", branch: "feature/x", post: () => json(201, { number: 7, html_url: "https://example.invalid/pr/7" }), list: () => json(200, []) },
  { id: "S2.legacy422+existing", branch: "feature/x", post: () => json(422, { message: "Validation Failed: A pull request already exists for this head and base" }), list: () => json(200, existing("feature/x")) },
  { id: "S3.documented422+existing", branch: "feature/x", post: () => json(422, { message: "Validation Failed", errors: [{ resource: "PullRequest", code: "custom", message: "A pull request already exists for owner:feature/x." }] }), list: () => json(200, existing("feature/x")) },
  { id: "S4.generic422+none", branch: "feature/x", post: () => json(422, { message: "Validation Failed", errors: [{ resource: "PullRequest", field: "head", code: "invalid" }] }), list: () => json(200, []) },
  { id: "S5.generic422+existing", branch: "feature/x", post: () => json(422, { message: "Validation Failed", errors: [{ resource: "PullRequest", field: "base", code: "invalid" }] }), list: () => json(200, existing("feature/x")) },
  { id: "S6.legacy422+none", branch: "feature/x", post: () => json(422, { message: "Validation Failed: A pull request already exists" }), list: () => json(200, []) },
  { id: "S7.generic422+lookupFails", branch: "feature/x", post: () => json(422, { message: "Validation Failed", errors: [{ code: "invalid" }] }), list: () => "unreachable" },
  { id: "S8.legacy422+crossfork", branch: "forkeier:feature/x", post: () => json(422, { message: "Validation Failed: A pull request already exists" }), list: () => json(200, existing("forkeier:feature/x")) },
  { id: "S9.403", branch: "feature/x", post: () => json(403, { message: "Resource not accessible by integration" }), list: () => json(200, existing("feature/x")) },
  { id: "S10.documented422-as-strings+existing", branch: "feature/x", post: () => json(422, { message: "Validation Failed", errors: ["A pull request already exists for owner:feature/x."] }), list: () => json(200, existing("feature/x")) },
  { id: "S11.422-without-json+existing", branch: "feature/x", post: () => new Response("<html>Unprocessable</html>", { status: 422 }), list: () => json(200, existing("feature/x")) },
  { id: "S12.404", branch: "feature/x", post: () => json(404, { message: "Not Found" }), list: () => json(200, existing("feature/x")) }
];

interface Observation { id: string; out: unknown; err: string | null; errorOwnProperties: string[] | null; requests: string[] }

async function observe(s: Scenario, context: ToolInvocationContext | undefined, extraParameters: Record<string, string> = {}): Promise<Observation> {
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    requests.push(`${method} ${url.pathname}${url.search}`);
    if (method === "POST" && url.pathname.endsWith("/pulls")) return s.post();
    if (method === "GET" && url.pathname.endsWith("/pulls")) {
      const list = s.list();
      if (list === "unreachable") throw new Error("network_unreachable_test");
      return list;
    }
    return json(404, { message: "unhandled" });
  }));
  let out: unknown;
  let err: string | null = null;
  let errorOwnProperties: string[] | null = null;
  try {
    out = await new GithubTransport().invoke("create_pr", { repo: "owner/repo", branch: s.branch, title: "T", base: "main", ...extraParameters }, "cred", context as ToolInvocationContext);
  } catch (e) {
    err = (e as Error).message;
    errorOwnProperties = Object.getOwnPropertyNames(e as object).sort();
  }
  return { id: s.id, out: out ?? null, err, errorOwnProperties, requests };
}

interface Baseline { baseline: string; baseline_sha: string; scenarios: Observation[] }
const FIXTURE = new URL("./fixtures/wpauth2a-github-create-pr-main-baseline.json", import.meta.url);
const WRITING = process.env["AUTH2A_WRITE_BASELINE"] === "1";
const baseline: Baseline = WRITING ? { baseline: "", baseline_sha: "", scenarios: [] } : (JSON.parse(readFileSync(fileURLToPath(FIXTURE), "utf8")) as Baseline);
const mainOf = (id: string): Observation => {
  const found = baseline.scenarios.find((s) => s.id === id);
  if (found === undefined) throw new Error(`mangler baseline for ${id}`);
  return found;
};

afterEach(() => { vi.unstubAllGlobals(); });

const IDENTITY = { person_id: "person-owner", tenant_id: "tenant-a", memory_space_id: "home", session_id: "s", device_id: "d", channel: "api", auth_strength: "active" } as const;
/** Kontekster som SKAL gi main ordrett: flagg AV, `observe` (gatewayen setter ikke feltet der, så konteksten er en vanlig gatewaykontekst) og defensive former. */
const AS_MAIN: Array<[string, ToolInvocationContext | undefined]> = [
  ["ingen kontekst (eldre kallere og tester)", undefined],
  ["tom kontekst", {} as ToolInvocationContext],
  ["flagg AV og observe: en vanlig gatewaykontekst uten pipeline-felt", { identity: IDENTITY, idempotency_key: "k1" } as ToolInvocationContext],
  ["`classCPipeline: undefined`", { identity: IDENTITY, classCPipeline: undefined } as unknown as ToolInvocationContext],
  ["defensivt: en kontekst som (mot gatewayens regler) bærer `classCPipeline: \"observe\"`", { identity: IDENTITY, idempotency_key: "k1", classCPipeline: "observe" } as unknown as ToolInvocationContext]
];
/** `enforce`: gatewayen setter feltet på mutasjonskallet. */
const ENFORCE: ToolInvocationContext = { identity: IDENTITY, idempotency_key: "k1", classCPipeline: "enforce" } as ToolInvocationContext;

/** Hva klasse C-pipelinen i `enforce` gjør PÅ NYTT i forhold til main (B-L3): kun disse scenariene avviker, alle andre er identiske i alle varianter. */
const PIPELINE_DEVIATIONS = ["S3.documented422+existing", "S4.generic422+none", "S5.generic422+existing", "S7.generic422+lookupFails", "S8.legacy422+crossfork", "S10.documented422-as-strings+existing", "S11.422-without-json+existing"];

describe("A-I8: generatormodusen kan aldri stille hoppe over pariteten", () => {
  it("AUTH2A_WRITE_BASELINE feiler HØYT i CI og i et tre som inneholder klasse C-pipelinen (generering er kun lov fra en ren origin/main)", () => {
    if (!WRITING) return;
    expect(process.env["CI"], "generatormodus er ikke tillatt i CI").toBeUndefined();
    expect(existsSync(fileURLToPath(new URL("../src/class-c-pipeline.ts", import.meta.url))), "generatormodus i et tre med klasse C-pipelinen ville kodet den nye atferden som «main»").toBe(false);
  });
});

describe.skipIf(WRITING)("fixturen (generert fra den EKTE transporten i en ren origin/main)", () => {
  it("peker på en eksakt main-commit og dekker alle scenariene i riktig rekkefølge", () => {
    expect(baseline.baseline).toBe("origin/main");
    expect(baseline.baseline_sha).toMatch(/^[0-9a-f]{40}$/);
    expect(baseline.scenarios.map((s) => s.id)).toEqual(SCENARIOS.map((s) => s.id));
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(SCENARIOS.length);
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(9);
  });

  it("er ikke triviell: main gjenkjenner KUN den gamle formen (`already exists` i message), slår opp med `eier:gren`, og kaster alt annet uendret uten oppslag", () => {
    expect(mainOf("S1.created").out).toMatchObject({ external_id: "7" });
    // idempotent treff kun for den gamle formen
    expect(mainOf("S2.legacy422+existing").out).toMatchObject({ external_id: "5", data: { created: false } });
    expect(mainOf("S2.legacy422+existing").requests).toEqual(["POST /repos/owner/repo/pulls", "GET /repos/owner/repo/pulls?state=open&head=owner%3Afeature%2Fx&base=main"]);
    for (const id of ["S3.documented422+existing", "S4.generic422+none", "S5.generic422+existing", "S7.generic422+lookupFails", "S10.documented422-as-strings+existing", "S11.422-without-json+existing"]) {
      expect(mainOf(id).err, id).toMatch(/^github_api_error_422:/);
      expect(mainOf(id).requests, id).toEqual(["POST /repos/owner/repo/pulls"]); // main slår IKKE opp
    }
    // main bruker `eier:gren` også for kryss-fork-head (en kjent svakhet som kun enforce retter)
    expect(mainOf("S8.legacy422+crossfork").requests[1]).toContain("head=owner%3Aforkeier%3Afeature%2Fx");
    expect(mainOf("S9.403").err).toBe("github_api_error_403:Resource not accessible by integration");
    expect(mainOf("S12.404").requests).toEqual(["POST /repos/owner/repo/pulls"]);
    // feilobjektet på main har KUN disse egenskapene (ingen `errorMessages`)
    expect(mainOf("S3.documented422+existing").errorOwnProperties).toEqual(["httpStatus", "message", "name", "rateLimitClassification", "retryable", "stack"]);
  });
});

describe.skipIf(WRITING)("N-2: uten enforce-konteksten (flagg AV og observe) er `GithubTransport.create_pr` atferdslik main (resultat, feil, forespørsler og feilobjektets egenskaper)", () => {
  for (const [name, context] of AS_MAIN) {
    for (const scenario of SCENARIOS) {
      it(`${name} / ${scenario.id}`, async () => {
        expect(await observe(scenario, context)).toEqual(mainOf(scenario.id));
      });
    }
  }

  it("et `classCPipeline`-navn i PARAMETRENE (modellen kan skrive hva som helst der) slår aldri på pipeline-oppførselen: kun den betrodde konteksten gjør det", async () => {
    for (const scenario of SCENARIOS) {
      const got = await observe(scenario, undefined, { classCPipeline: "enforce", class_c_pipeline: "enforce" });
      expect(got.out, scenario.id).toEqual(mainOf(scenario.id).out);
      expect(got.err, scenario.id).toEqual(mainOf(scenario.id).err);
      expect(got.requests, scenario.id).toEqual(mainOf(scenario.id).requests);
    }
  });
});

describe.skipIf(WRITING)("N-2: MED enforce-konteksten gjelder B-L3 (kun enforce): oppslag av åpen PR på hver 422, `errors[].message`, kryss-fork-head", () => {
  for (const [mode, context] of [["enforce", ENFORCE]] as const) {
    it(`${mode}: scenariene uten avvik er identiske med main (opprettet, gammel form, ingen treff, 403, 404)`, async () => {
      for (const scenario of SCENARIOS.filter((s) => !PIPELINE_DEVIATIONS.includes(s.id))) {
        expect(await observe(scenario, context), scenario.id).toEqual(mainOf(scenario.id));
      }
    });

    it(`${mode}: den dokumenterte formen (errors[].message) gir et idempotent treff (created:false) i stedet for en 422`, async () => {
      for (const id of ["S3.documented422+existing", "S10.documented422-as-strings+existing"]) {
        const got = await observe(SCENARIOS.find((s) => s.id === id)!, context);
        expect(got.out, id).toEqual({ external_id: "5", data: { number: "5", html_url: "https://example.invalid/pr/5", created: false } });
        expect(got.err, id).toBeNull();
        expect(got.requests, id).toEqual(["POST /repos/owner/repo/pulls", "GET /repos/owner/repo/pulls?state=open&head=owner%3Afeature%2Fx&base=main"]);
      }
    });

    it(`${mode}: en generisk 422 slår også opp; treff gir created:false, ingen treff eller et oppslag som feiler gir den OPPRINNELIGE 422 uendret`, async () => {
      const hit = await observe(SCENARIOS.find((s) => s.id === "S5.generic422+existing")!, context);
      expect(hit.out).toMatchObject({ external_id: "5", data: { created: false } });
      for (const id of ["S4.generic422+none", "S7.generic422+lookupFails"]) {
        const got = await observe(SCENARIOS.find((s) => s.id === id)!, context);
        expect(got.out, id).toBeNull();
        expect(got.err, id).toBe("github_api_error_422:Validation Failed");
        expect(got.requests, id).toEqual(["POST /repos/owner/repo/pulls", "GET /repos/owner/repo/pulls?state=open&head=owner%3Afeature%2Fx&base=main"]);
      }
    });

    it(`${mode}: en 422 uten JSON-kropp slår også opp (treff gir created:false)`, async () => {
      const got = await observe(SCENARIOS.find((s) => s.id === "S11.422-without-json+existing")!, context);
      expect(got.out).toMatchObject({ external_id: "5", data: { created: false } });
    });

    it(`${mode}: kryss-fork-head (eier:gren) slås opp med head-formen uendret (ikke eier:eier:gren)`, async () => {
      const got = await observe(SCENARIOS.find((s) => s.id === "S8.legacy422+crossfork")!, context);
      expect(got.out).toMatchObject({ external_id: "5", data: { created: false } });
      expect(got.requests[1]).toBe("GET /repos/owner/repo/pulls?state=open&head=forkeier%3Afeature%2Fx&base=main");
      expect(got.requests[1]).not.toContain("owner%3Aforkeier");
    });

    it(`${mode}: for en GJENKJENT duplikat (gammel eller dokumentert form) er et oppslag som feiler selve feilen (ikke en stille suksess); for en generisk 422 skjules aldri den opprinnelige feilen`, async () => {
      for (const id of ["S2.legacy422+existing", "S3.documented422+existing"]) {
        const base = SCENARIOS.find((s) => s.id === id)!;
        const got = await observe({ ...base, list: () => json(403, { message: "Resource not accessible" }) }, context);
        expect(got.out, id).toBeNull();
        expect(got.err, id).toContain("github_api_error_403");
      }
    });
  }
});

describe.skipIf(!WRITING)("generering av baseline (KUN fra en ren origin/main, se toppkommentaren)", () => {
  it("skriver fixturen fra den ekte transporten", async () => {
    const scenarios: Observation[] = [];
    for (const scenario of SCENARIOS) scenarios.push(await observe(scenario, undefined));
    expect(scenarios).toHaveLength(SCENARIOS.length);
    await writeFile(fileURLToPath(FIXTURE), `${JSON.stringify({ baseline: "origin/main", baseline_sha: process.env["AUTH2A_BASE_SHA"] ?? "", scenarios }, null, 1)}\n`);
  });
});
