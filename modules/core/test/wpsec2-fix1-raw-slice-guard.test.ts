import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "./support/sink-guard.ts";

/**
 * WP-SEC2 fiks-runde 1 (review B, M3): STATISK VAKT mot «kutt FØR skann» i `modules/{tool-gateway,finance}/src`. En feiltekst fra en leverandør/transport/DB som kuttes med `.slice(0, n)` før den skannes kan la et halvt token stå igjen
 * (under skannerens minstelengde), så alle slike steder skal bruke `clipRedacted(tekst, n)` (skann først, kutt etterpå) eller `redactForLog`. Reviewerens mutanter (`clipRedacted(x, 80)` -> `x.slice(0, 80)`) overlevde fordi bare vaktens
 * tekst-regex så dem; nå felles vakten dem OG atferdstestene (`wpsec2-fix1-*-sinks.test.ts`) dem. Mønstrene: `.message.slice(`, `.message?.slice(`, `raw.slice(`, `rawBody.slice(` (reviewerens) og `reason.slice(`, `String(err)).slice(` (GW8/GW9/F1-mutantene).
 * Unntak står i `ALLOWED` med begrunnelse; en ny forekomst feller testen.
 *
 * Fiks-runde 2 (delta-review N6: vakten var en smal tekst-regex): den ser nå også (1) sammensatt tekst kuttet i én operasjon, `` `outcome_unknown:${reason}`.slice(0, 200) `` (F16-skjemaet: mutanten overlevde både finance-testene og vakten),
 * (2) `(x.message ?? "").slice(`, (3) `stderr.slice(`/`stdout.slice(` (underprosess-utdata), og (4) `.substring(`/`.substr(` i stedet for `.slice(`. De 22 forekomstene (14 unntaksrader) dette avdekket i dagens kode står i `ALLOWED` med begrunnelse: enten en kontrollert
 * identifikator (ikke leverandørtekst), eller DEFERRED (kutt på transportnivå FØR gatewayens skann: et token som krysser kuttgrensen kan etterlate et fragment i feilteksten; LOW, runbook §7). Vakten fryser dermed gjelden: en NY forekomst feller testen.
 * Kommentarer fjernes strengbevisst (`support/sink-guard.ts`).
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CUT = "(?:slice|substring|substr)\\(";
const PATTERN = new RegExp(
  [
    `\\.message\\??\\.${CUT}`, // err.message.slice( / err.message?.slice(
    `\\braw\\.${CUT}`,
    `\\brawBody\\.${CUT}`,
    `\\breason\\.${CUT}`,
    `String\\(err\\)\\)\\.${CUT}`,
    `\\b(?:stderr|stdout)\\.${CUT}`, // underprosess-utdata
    `\\?\\?\\s*""\\s*\\)\\.${CUT}`, // (x.message ?? "").slice(
    `\`[^\`\\n]*\\$\\{[^}\\n]*\\}[^\`\\n]*\`\\.${CUT}` // `prefiks:${tekst}`.slice(  (F16-skjemaet: sammensatt tekst kuttet før skann)
  ].join("|"),
  "g"
);

const TRANSPORT_CUT = "DEFERRED (N6, fiks-runde 2): kutt på transportnivå FØR gatewayens skann; et token som krysser kuttgrensen kan etterlate et fragment i feilteksten (LOW, runbook §7). Vakten fryser antallet.";
/** (fil, utdrag som må inneholde forekomsten) -> begrunnelse. Kun forekomster som IKKE er tekst fra en leverandør/feil, eller bevisst DEFERRED transportkutt. */
const ALLOWED: ReadonlyArray<{ file: string; contains: string; why: string }> = [
  { file: "modules/tool-gateway/src/github-app-auth.ts", contains: "raw.slice(0, MAX_REPOSITORIES + 1)", why: "`raw` er en liste med repositorier (array-slice for å begrense antall), ikke tekst" },
  { file: "modules/tool-gateway/src/github-app-auth.ts", contains: 'String(item?.["id"] ?? "").slice(0, 20)', why: "en GitHub-objekt-id (kort identifikator) til en visningsliste, ikke feiltekst" },
  { file: "modules/tool-gateway/src/personal/apple-dav.ts", contains: "raw.slice(1)", why: "iCalendar-linjefolding: fjerner ett ledende blankt tegn fra en fortsettelseslinje, ikke en kutt av feiltekst" },
  { file: "modules/tool-gateway/src/personal/action-executor.ts", contains: 'String(input.parameters[entry.op.targetParam] ?? "").slice(0, 200)', why: "målparameteren (`target_ref`) til en personlig handling (kalender-/kontakt-id), ikke feiltekst" },
  { file: "modules/tool-gateway/src/personal/action-reconcile.ts", contains: 'String(params[entry.op.targetParam] ?? "").slice(0, 200)', why: "samme målparameter som action-executor (sammenligning med lagret `target_ref`), ikke feiltekst" },
  { file: "modules/tool-gateway/src/finance-class-d.ts", contains: "`debtor_account_${check.checks.debtor_account}`.slice(0, 60)", why: "kontrollert enum (`valid`/`invalid`/…) i en avslagsgrunn, ikke leverandørtekst" },
  { file: "modules/tool-gateway/src/finance-class-d.ts", contains: "`vendor_binding_${check.checks.vendor_binding}`.slice(0, 60)", why: "kontrollert enum i en avslagsgrunn, ikke leverandørtekst" },
  { file: "modules/finance/src/reconciliation.ts", contains: "`${r.provider}:${r.key}`.slice(0, 280)", why: "leverandørnavn + trygg id-nøkkel (`safeProviderId`/hash) til et avstemmingsavvik, ikke feiltekst" },
  { file: "modules/tool-gateway/src/docker-transport.ts", contains: "stderr.slice(0, 160)", why: TRANSPORT_CUT },
  { file: "modules/tool-gateway/src/gce-transport.ts", contains: '(parsed.error?.message ?? "").slice(0, 200)', why: TRANSPORT_CUT },
  { file: "modules/tool-gateway/src/gce-transport.ts", contains: '(firstError.message ?? "").slice(0, 160)', why: TRANSPORT_CUT },
  { file: "modules/tool-gateway/src/live-transports.ts", contains: '(parsed.message ?? "").slice(0, 200)', why: TRANSPORT_CUT },
  { file: "modules/tool-gateway/src/mcp-zapier-transport.ts", contains: '(body.error.message ?? "").slice(0, 200)', why: TRANSPORT_CUT },
  { file: "modules/tool-gateway/src/postgres-ops-transport.ts", contains: 'String(n.message ?? "").slice(0, 120)', why: "Postgres NOTICE-tekster (serverens egne meldinger, ikke leverandørsvar) til et driftsresultat; DEFERRED: kutt før skann (runbook §7)" },
  // WP-AUTH2a (kom på main etter SEC2s forrige verifisering; kryssvirkning ført av lead ved flett): klasse C-pipelinen, GitHub-adapteren og dekningsvakten. Ingen av radene kutter leverandør-/feiltekst som lagres eller logges.
  { file: "modules/tool-gateway/src/class-c-coverage.ts", contains: "error.message.slice(0, 80)", why: "dekningsvakten `assessClassCAdapterReads` er et TESTVERKTØY (ingen kaller i kjøretidskoden; kun tester og en kommentar i pipelinen): meldingen er et kast fra en adapters `reads()` på en fast fixtur-parameter og havner kun i `violations`-settet som vises i testutskriften, aldri i logg, revisjon eller DB. Kildefilen er urørt for å holde de ca. 90 linjehenvisningene i AUTH2a-runbooken (pinnet av `wpauth2a-class-c-runbook.test.ts`) stabile" },
  { file: "modules/tool-gateway/src/class-c-adapter-github.ts", contains: "raw.slice(0, colon)", why: "`raw` er head-argumentet `eier:gren` (kryss-fork-formen) som deles ved første kolon: eier-delen er en identifikator, ikke leverandørtekst eller feil" },
  { file: "modules/tool-gateway/src/class-c-adapter-github.ts", contains: "raw.slice(colon + 1)", why: "samme `eier:gren`-deling: gren-delen er en identifikator, ikke leverandørtekst eller feil" },
  { file: "modules/tool-gateway/src/class-c-pipeline.ts", contains: "`class_c_state_key_invalid:${path}${key}`.slice(0, 80)", why: "pipelinens EGEN kontrollfeil for en ugyldig tilstandsnøkkel (adapterens kodedefinerte identifikator, aldri leverandørtekst); feilen fanges i `preflight` og lagres kun via `errorCode`/`reasonCode` (tegn utenfor [A-Za-z0-9_:.-] byttes, maks 30 tegn)" },
  { file: "modules/tool-gateway/src/class-c-pipeline.ts", contains: "`class_c_path_invalid:${path}`.slice(0, 80)", why: "samme for en ugyldig forventningssti (adapterens kodedefinerte sti, aldri leverandørtekst); lagres kun via `errorCode`/`reasonCode`" },
  { file: "modules/tool-gateway/src/class-c-pipeline.ts", contains: "`class_c_${reason}`.slice(0, 120)", why: "avslagsgrunnen er bygget av faste prefiks og `reasonCode` (kun [A-Za-z0-9_:.-], avkortet), aldri fritekst fra leverandør eller feil" }
];

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts")) out.push(full);
  }
}

/** Alle forekomster (fil -> linjer) av mønstrene i produktkode (kommentarer fjernet). */
export function rawSliceHits(text: string): string[] {
  const hits: string[] = [];
  for (const line of stripComments(text).split("\n")) if (new RegExp(PATTERN.source).test(line)) hits.push(line.trim());
  return hits;
}

describe("K7f: ingen rå `.slice(` av feiltekst i tool-gateway og finance (skann først, kutt etterpå)", () => {
  it("hver forekomst er en eksplisitt, begrunnet unntaksrad - en ny `x.message.slice(0, n)` feller testen", () => {
    const files: string[] = [];
    for (const mod of ["tool-gateway", "finance"]) walk(join(ROOT, "modules", mod, "src"), files);
    const unexpected: string[] = [];
    const used = new Set<number>();
    for (const file of files) {
      const rel = relative(ROOT, file);
      for (const hit of rawSliceHits(readFileSync(file, "utf8"))) {
        const allowed = ALLOWED.findIndex((a) => a.file === rel && hit.includes(a.contains));
        if (allowed >= 0) used.add(allowed);
        else unexpected.push(`${rel}: ${hit.slice(0, 160)}`);
      }
    }
    expect(unexpected, "kutt-før-skann: bruk clipRedacted(tekst, n) (eller redactForLog) i stedet for tekst.slice(0, n):\n" + unexpected.join("\n")).toEqual([]);
    // et unntak som ikke lenger finnes skal fjernes (listen skal ikke råtne)
    expect([...used].length, "ubrukt unntaksrad i ALLOWED - fjern den").toBe(ALLOWED.length);
  });

  it("vakten selv fanger reviewerens mutanter (GW1-GW12/F1-F9-formene) og lar lovlige former stå", () => {
    for (const mutant of [
      "const m = (err as Error).message.slice(0, 80);", "const r = failure.message.slice(0, 120);", "reason.slice(0, 200)", "const t = raw.slice(0, 60);", "const t = rawBody.slice(0, 200).trim();",
      "(err instanceof Error ? err.message : String(err)).slice(0, 80)", "parsed.error.message.slice(0, 200)", "stripePaymentIntent.last_payment_error?.message?.slice(0, 500) ?? null", "const x = String(err)).slice(0, 5)"
    ]) expect(rawSliceHits(mutant), mutant).toHaveLength(1);
    for (const fine of ["const m = clipRedacted((err as Error).message, 80);", "// (err as Error).message.slice(0, 80) står i en kommentar", "const first = items.slice(0, 10);", "const id = token.slice(0, 8);"]) expect(rawSliceHits(fine), fine).toHaveLength(0);
  });

  it("N6: vakten fanger også F16-skjemaet (sammensatt tekst kuttet i én operasjon), `?? \"\"`-fallback, `.substring(`/`.substr(` og underprosess-utdata - og lar clipRedacted-formene stå", () => {
    for (const mutant of [
      "[tenantId, id, `outcome_unknown:${reason}`.slice(0, 200)]", "const m = `prefiks:${text}`.substring(0, 80);", 'const s = (body.error.message ?? "").slice(0, 200);', "throw new Error(`docker_ps_failed:${stderr.slice(0, 160)}`);",
      "const t = err.message.substring(0, 80);", "const u = err.message?.substr(0, 20);", "const v = started.stderr.slice(0, 160);", "const w = proc.stdout.substring(0, 50);", 'const x = String(e.message ?? "").slice(0, 100);'
    ]) expect(rawSliceHits(mutant), mutant).toHaveLength(1);
    for (const fine of [
      "[tenantId, id, clipRedacted(`outcome_unknown:${reason}`, 200)]", "const key = `${a}:${b}`;", "const rep = `x`.repeat(3);", "// `outcome_unknown:${reason}`.slice(0, 200) står i en kommentar", "const label = `a:${b}`.toUpperCase();", 'const s = clipRedacted(body.error.message ?? "", 200);'
    ]) expect(rawSliceHits(fine), fine).toHaveLength(0);
  });
});

/** Linjer med `err instanceof Error ? err.message : String(err)` som IKKE selv skanner teksten: hver mater en sink som skanner (navngitt), eller er ren klassifisering som aldri lagres/logges. */
const PLAIN_MESSAGE = /instanceof Error \? [A-Za-z]+\.message : String\(/;
const REDACTOR = /redactForLog|clipRedacted|redactLogText|scanForSecrets|redactVendorText/;
const ALLOWED_PLAIN: ReadonlyArray<{ file: string; contains: string; why: string }> = [
  { file: "modules/finance/src/service.ts", contains: 'releaseChildReservation(client, "stripe_refunds"', why: "sinken `releaseChildReservation` skriver `clipRedacted(reason, 200)` (atferdstest F1)" },
  { file: "modules/finance/src/service.ts", contains: 'releaseChildReservation(client, "vipps_captures"', why: "samme sink" },
  { file: "modules/finance/src/service.ts", contains: 'releaseChildReservation(client, "vipps_refunds"', why: "samme sink" },
  { file: "modules/finance/src/submit-guard.ts", contains: "const message = err instanceof Error", why: "ren klassifisering (`PRE_SEND_ERROR.test`), teksten lagres/logges ikke" },
  { file: "modules/tool-gateway/src/scheduler.ts", contains: "this.markFailed(err instanceof Error", why: "sinken `markFailed` skriver `clipRedacted(error, 300)` (atferdstest SCH1)" }
];

describe("K7f (del 2): feiltekst fra `err.message` går via en skanner før den lagres eller logges", () => {
  it("hver linje med `err instanceof Error ? err.message : String(err)` i tool-gateway/finance skanner selv, eller står i en begrunnet unntaksliste (mater en skannende sink)", () => {
    const files: string[] = [];
    for (const mod of ["tool-gateway", "finance"]) walk(join(ROOT, "modules", mod, "src"), files);
    const unexpected: string[] = [];
    const used = new Set<number>();
    for (const file of files) {
      const rel = relative(ROOT, file);
      for (const line of stripComments(readFileSync(file, "utf8")).split("\n")) {
        if (!PLAIN_MESSAGE.test(line) || REDACTOR.test(line)) continue;
        const allowed = ALLOWED_PLAIN.findIndex((a) => a.file === rel && line.includes(a.contains));
        if (allowed >= 0) used.add(allowed);
        else unexpected.push(`${rel}: ${line.trim().slice(0, 150)}`);
      }
    }
    expect(unexpected, "rå feiltekst: bruk redactForLog/clipRedacted:\n" + unexpected.join("\n")).toEqual([]);
    expect(used.size, "ubrukt unntaksrad i ALLOWED_PLAIN - fjern den").toBe(ALLOWED_PLAIN.length);
  });
});
