import { describe, expect, it } from "vitest";
import { SECRET_KINDS, redactForLog, redactLogText, scanForSecrets } from "../src/services/secret-scan.ts";
import { scanStructuredForSecrets } from "../src/services/secret-scan-structured.ts";
import { bestCpuMs, doubling, isSuperLinear, repeatedTo, scalingFinding } from "./support/scaling.ts";
import { pemBegin } from "./support/secret-fixtures.ts";

/**
 * WP-SEC2 fiks-runde 2 (N1/N2): SKALERINGSFUZZ for ALLE regler. Fiks-runde 1 påsto «alt lineært, ingen ReDoS» uten å måle det med dobling av størrelsen, og delta-reviewen fant to KVADRATISKE regler (`secret_blob` og `jwt`: en
 * ubegrenset tegnklasse som kan STARTE inne i en lang løper av samme klasse, så hver start baktracker O(N)) mens fiks-runden i tillegg hevet skanne-takene (policy-sink 64 KiB -> 1 MiB, `redactForLog` 64 KiB -> 8 MiB).
 *
 * Testen måler IKKE veggklokke mot en fast grense (skjørt på en delt maskin), men FORHOLDET t(2N)/t(N) i CPU-tid (`support/scaling.ts`): lineær ≈ 2, kvadratisk ≈ 4, grense `MAX_DOUBLING_RATIO` (2,5).
 * Matrisen er motiv (et prefiks/skille fra hver regel) x skille (det som står mellom gjentakelsene) x hale (en avslutning som får et treff til å feile ETTER en lang løper). `SECRET_KINDS` tvinger frem minst ett motiv per
 * regeltype: en ny regel uten motiv feller testen. Ingen hemmeligheter står i kilden (kun prefikser; PEM-overskriften bygges sammensatt).
 *
 * Grenser: forholdet er målt for matrisen og størrelsene under (V8s backtracking-motor; empiri, ikke bevis for alle innganger). Konstanten (ms/MB) måles ikke her; den står i runbook §6.
 */
const J = (...parts: string[]): string => parts.join("");
const ZWSP = String.fromCodePoint(0x200b);

/** Motiver per regeltype (enheten som gjentas). Prefiksene er bygget sammensatt der de ellers ville sett ut som ekte nøkkelformer. */
const MOTIFS: Readonly<Record<string, readonly string[]>> = {
  private_key: [pemBegin(), "-----BEGIN ", "-----", "BEGIN ", "- - - - - B E G I N "],
  jwt: ["eyJ", J("ey", "Jaaaaaaaa"), "eyJ.eyJ", "eyJ.eyJ.", "e y J", "e y J ."],
  github_token: [J("gh", "p_"), J("github", "_pat_"), "ghp", J("g h ", "p _ ")],
  anthropic_key: [J("sk", "-ant-"), J("s k ", "- a n t - ")],
  openai_key: [J("sk", "-"), J("sk", "-proj-"), "s k - "],
  stripe_key: [J("sk", "_live_"), J("wh", "sec_"), J("rk", "_test_")],
  slack_token: [J("xo", "xb-")],
  aws_access_key: [J("AK", "IA"), "A K I A"],
  google_api_key: [J("AI", "za")],
  telegram_bot_token: ["123456789:", "1234567:"],
  enrollment_ticket: [J("en", "r_")],
  bearer_token: ["Bearer ", "Authorization: Bearer "],
  sendgrid_key: [J("S", "G."), "SG"],
  npm_token: [J("np", "m_")],
  gitlab_token: [J("gl", "pat-")],
  google_oauth_token: [J("ya", "29."), J("GOC", "SPX-"), "1//0"],
  slack_app_token: [J("xa", "pp-1-")],
  huggingface_token: [J("h", "f_")],
  notion_token: [J("nt", "n_"), J("sec", "ret_")],
  linear_token: [J("lin", "_api_"), J("lin", "_oauth_")],
  sentry_token: [J("snt", "rys_"), J("snt", "ryu_")],
  tavily_key: [J("tv", "ly-")],
  groq_key: [J("gs", "k_")],
  atlassian_token: [J("ATA", "TT")],
  brave_key: [J("BS", "A")],
  twilio_sid: [J("S", "K"), J("A", "C")],
  telnyx_key: [J("KE", "Y0")],
  hubspot_token: [J("pa", "t-na1-"), "pat-"],
  dropbox_token: [J("s", "l."), "a.sl."],
  discord_bot_token: ["M", "N", "O"],
  webhook_url: [J("hooks.", "slack.com/services/T"), J("discord.com/api/", "webhooks/1"), "https://discord.com/api/webhooks/"],
  resend_key: [J("r", "e_")],
  meta_token: [J("EA", "A")],
  age_secret_key: [J("AGE-SECRET-", "KEY-1")],
  azure_key: ["AccountKey=", "SharedAccessKey=", "sv=2020-01-01&"],
  url_credentials: ["https://a:", "a://", "postgres://u:"],
  authorization_header: ["Authorization:", "Authorization: ", "Authorization: Digest ", "Proxy-Authorization: "],
  cookie_header: ["Cookie:", "Cookie: a=", "Set-Cookie: a="],
  named_secret: ['"a":"', '"password":"', '\\"password\\":\\"', "'password':'", "PASSWORD=", "API_KEY=", "FOO_KEY=", "AUTH:", "KEY_", "A_"],
  spoken_password: ["passord er ", "password: ", "kodeord "],
  spoken_code: ["pin ", "pin er ", "bankid-kode "],
  secret_blob: ["key", "token", "secret", "password", "passord", "nøkkelen", "hemmelighet", "signature", "hmac", "my key is "],
  card_number: ["4111111111111111", "4111-1111-1111-1111-", "1234 5678 9012 3456 "]
};
/** Generelle motiver som ikke hører til én regeltype (skilletegn, anførselstegn, korte rester). */
const GENERAL_MOTIFS: readonly string[] = ["a b ", "a.", "1/", "\\", '"', "'", '\\"', "x=", "x:", "x: ", "https://", "://a:", "a_", "-", "="];
const SEPARATORS: readonly string[] = ["", "-", "_", ".", "/", "=", " ", "\n", "a", ZWSP];
const TAILS: readonly string[] = ["", "==="];
/**
 * Størrelsene i matrisen (5 000 -> 10 000 tegn): lineær tid på 10 000 tegn er under 1-2 ms, mens de to kvadratiske reglene fiks-runde 1 etterlot (`secret_blob`, `jwt`) brukte 25-110 ms og klemt-visning-formen `e y J` 50-100 ms
 * (reproduserbart rødt mot `a7215ac9`, se runbook §6). Den store inngangen (`MIN_MEASURABLE_MS` = 2 ms) er over støynivået for alle kjente former; høyere nivåer måles i egne tester under.
 */
const SMALL = 5000;

describe("N1: skaleringsfuzz - ingen regel er superlineær (forhold t(2N)/t(N) < 2,5 i CPU-tid)", () => {
  it("motivtabellen dekker HVER regeltype skanneren kan rapportere (en ny regel uten adversarielt motiv feller testen)", () => {
    expect([...Object.keys(MOTIFS)].sort()).toEqual([...SECRET_KINDS].sort());
    for (const [kind, motifs] of Object.entries(MOTIFS)) expect(motifs.length, kind).toBeGreaterThan(0);
  });

  it("matrisen motiv x skille x hale gjennom scanForSecrets: ingen tilfelle er superlineært", () => {
    const motifs = [...new Set([...Object.values(MOTIFS).flat(), ...GENERAL_MOTIFS])];
    const findings: string[] = [];
    let cases = 0;
    for (const motif of motifs) {
      for (const sep of SEPARATORS) {
        for (const tail of TAILS) {
          cases += 1;
          const found = scalingFinding(`${JSON.stringify(motif)} + ${JSON.stringify(sep)} + hale ${JSON.stringify(tail)}`, scanForSecrets, (n) => repeatedTo(motif + sep, n, tail), SMALL);
          if (found !== null) findings.push(found);
        }
      }
    }
    expect(cases).toBeGreaterThan(1500);
    expect(findings, `${findings.length} av ${cases} tilfeller er superlineære:\n${findings.join("\n")}`).toEqual([]);
  }, 180_000);

  it("N1-tilfellene eksplisitt: `key-`xN+`===` (secret_blob) og `eyJ-`xN (jwt) og søsknene med andre nøkkelord/skilletegn", () => {
    const cases: Array<[string, (n: number) => string]> = [
      ["key- + ===", (n) => repeatedTo("key-", n, "===")],
      ["key/ + ===", (n) => repeatedTo("key/", n, "===")],
      ["token- + ===", (n) => repeatedTo("token-", n, "===")],
      ["secret- + ===", (n) => repeatedTo("secret-", n, "===")],
      ["password- + ===", (n) => repeatedTo("password-", n, "===")],
      ["hemmelighet- + ===", (n) => repeatedTo("hemmelighet-", n, "===")],
      ["AGE-SECRET-KEY-1 + ===", (n) => repeatedTo(J("AGE-SECRET-", "KEY-1"), n, "===")],
      ["eyJ-", (n) => repeatedTo("eyJ-", n)],
      ["eyJ- + !", (n) => repeatedTo("eyJ-", n, "!")]
    ];
    for (const [label, make] of cases) {
      const d = doubling(scanForSecrets, make, 16_000, 5);
      expect(isSuperLinear(d), `${label}: ${d.small.toFixed(1)} -> ${d.large.toFixed(1)} ms CPU (forhold ${d.ratio.toFixed(1)})`).toBe(false);
    }
  }, 120_000);

  it("høyere størrelsesnivå (64 000 -> 128 000 tegn) for de adversarielle formene, også de med blanke mellom token-tegn (klemt visning)", () => {
    const shapes: Array<[string, (n: number) => string]> = [
      ["key- + ===", (n) => repeatedTo("key-", n, "===")],
      ["eyJ-", (n) => repeatedTo("eyJ-", n)],
      ["a b eyJ.", (n) => `a b ${repeatedTo("eyJ.", n)}`],
      ["e y J nylinje", (n) => repeatedTo("e y J\n", n)],
      ["e y J blank", (n) => repeatedTo("e y J ", n)],
      ["a b sk-", (n) => `a b ${repeatedTo("sk-", n)}`],
      ["s k - nylinje", (n) => repeatedTo("s k - \n", n)],
      ["a b ya29.", (n) => `a b ${repeatedTo("ya29.", n)}`],
      ["a b AKIA", (n) => `a b ${repeatedTo("AKIA", n)}`],
      ["a b ghp_", (n) => `a b ${repeatedTo("ghp_", n)}`],
      ["a b xoxb-", (n) => `a b ${repeatedTo("xoxb-", n)}`],
      ["a b SG.", (n) => `a b ${repeatedTo("SG.", n)}`],
      ["a b glpat-", (n) => `a b ${repeatedTo("glpat-", n)}`],
      ["a b sk-ant-", (n) => `a b ${repeatedTo("sk-ant-", n)}`],
      ["a b enr_", (n) => `a b ${repeatedTo("enr_", n)}`],
      ["a b -----BEGIN", (n) => `a b ${repeatedTo("-----BEGIN ", n)}`],
      ["norsk prosa", (n) => repeatedTo("Dette er en vanlig norsk setning med æøå og tall 123, som ikke inneholder noe hemmelig. ", n)],
      ["JSON-linjer", (n) => repeatedTo('{"id":7,"name":"kari","active":true,"tags":["a","b"]}\n', n)],
      ["kort 4111 1111 ...", (n) => repeatedTo("4111 1111 1111 1111 ", n)],
      ["Authorization: x N", (n) => repeatedTo("Authorization: ", n)],
      ['"a":" x N', (n) => repeatedTo('"a":"', n)]
    ];
    const findings: string[] = [];
    for (const [label, make] of shapes) {
      const found = scalingFinding(label, scanForSecrets, make, 64_000);
      if (found !== null) findings.push(found);
    }
    expect(findings, findings.join("\n")).toEqual([]);
  }, 180_000);

  it("redactLogText og redactForLog (lokale loggmønstre + sentralen) skalerer lineært på nøkkelord-løpere", () => {
    const shapes: Array<[string, (n: number) => string]> = [
      ["KEY x N + ':'", (n) => repeatedTo("KEY", n, ":")],
      ["KEY_ x N + ':'", (n) => repeatedTo("KEY_", n, ":")],
      ["a_TOKEN x N + '='", (n) => repeatedTo("a_TOKEN", n, "=")],
      ["Bearer x N", (n) => repeatedTo("Bearer ", n)],
      ["Authorization: x N", (n) => repeatedTo("Authorization: ", n)],
      ["key- + ===", (n) => repeatedTo("key-", n, "===")],
      ["norsk prosa", (n) => repeatedTo("Dette er en vanlig norsk setning med æøå og tall 123. ", n)]
    ];
    const findings: string[] = [];
    for (const [label, make] of shapes) {
      for (const [fn, run] of [["redactLogText", redactLogText], ["redactForLog", (s: string) => redactForLog(s, 300)]] as const) {
        const found = scalingFinding(`${fn}: ${label}`, run, make, 16_000);
        if (found !== null) findings.push(found);
      }
    }
    expect(findings, findings.join("\n")).toEqual([]);
  }, 120_000);

  it("scanStructuredForSecrets skalerer lineært på brede objekter, lange lister og lange strenger under en hemmelig nøkkel", () => {
    const wide = (n: number): string => JSON.stringify(Object.fromEntries(Array.from({ length: n / 20 }, (_, i) => [`k${i}`, `verdi ${i}`])));
    const list = (n: number): string => JSON.stringify(Array.from({ length: n / 12 }, (_, i) => `rad ${i}`));
    // mange DISTINKTE nøkler som alle blir `[REDACTED:github_token]` (kollisjonshåndteringen, A-M2)
    const collide = (n: number): string => JSON.stringify(Object.fromEntries(Array.from({ length: n / 50 }, (_, i) => [J("gh", "p_") + String(i).padStart(36, "x"), i])));
    const run = (json: string): unknown => scanStructuredForSecrets(JSON.parse(json));
    const findings: string[] = [];
    for (const [label, make] of [["bredt objekt", wide], ["lang liste", list], ["mange like nøkler", collide]] as const) {
      const found = scalingFinding(label, run, make, 40_000);
      if (found !== null) findings.push(found);
    }
    expect(findings, findings.join("\n")).toEqual([]);
  }, 120_000);
});

describe("N2: KONSTANTEN - de verste klemt-visning-formene koster høyst 20x en prosa-baseline (CPU-forhold, ikke veggklokke)", () => {
  /**
   * Forholdet t(2N)/t(N) over fanger ikke en regel som er lineær men dyr: `e y J\n`xN var lineær, men 10-19 s/MB (290x prosa) fordi hvert av N/6 prefikser leste opptil 4096 tegn. Her måles CPU-tiden for formen mot CPU-tiden for engelsk
   * prosa av samme størrelse i samme prosess (forholdet er stabilt mot en travel maskin; absolutte ms er det ikke). Etter fiks-runde 2 er verste kjente klemt-visning-form ca. 8x prosa; 20x er over støynivået og under alle former uten forhåndssjekkene (`a b sk-`: ca. 40x uten dem; `e y J\n`: ca. 290x).
   */
  const SIZE = 262_144;
  const PROSE = "The quick brown fox jumps over the lazy dog while the committee reviews the quarterly report. ";
  const shapes: Array<[string, (n: number) => string]> = [
    ["e y J nylinje", (n) => repeatedTo("e y J\n", n)],
    ["e y J blank", (n) => repeatedTo("e y J ", n)],
    ["e y J . nylinje", (n) => repeatedTo("e y J .\n", n)],
    ["a b eyJ.", (n) => `a b ${repeatedTo("eyJ.", n)}`],
    ["a b sk-", (n) => `a b ${repeatedTo("sk-", n)}`],
    ["a b sk-ant-", (n) => `a b ${repeatedTo("sk-ant-", n)}`],
    ["s k - nylinje", (n) => repeatedTo("s k - \n", n)],
    ["a b ya29.", (n) => `a b ${repeatedTo("ya29.", n)}`],
    ["a b xapp-1-", (n) => `a b ${repeatedTo("xapp-1-", n)}`],
    ["a b glpat-", (n) => `a b ${repeatedTo("glpat-", n)}`],
    ["a b SG.", (n) => `a b ${repeatedTo("SG.", n)}`]
  ];
  it("hver av formene er under 20x prosa-baselinen (omåles opptil to ganger før den feller)", () => {
    const scan = (text: string): unknown => scanForSecrets(text);
    const prose = repeatedTo(PROSE, SIZE);
    const tooSlow: string[] = [];
    for (const [label, make] of shapes) {
      const input = make(SIZE);
      let ratio = Number.POSITIVE_INFINITY;
      for (let attempt = 0; attempt < 3 && ratio >= 20; attempt += 1) {
        const baseline = bestCpuMs(() => scan(prose), 3);
        ratio = bestCpuMs(() => scan(input), 3) / Math.max(baseline, 1);
      }
      if (ratio >= 20) tooSlow.push(`${label}: ${ratio.toFixed(1)}x prosa`);
    }
    expect(tooSlow, tooSlow.join("\n")).toEqual([]);
  }, 120_000);
});
