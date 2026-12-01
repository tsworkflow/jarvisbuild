import type { SelfModificationRisk } from "./types.ts";

/** Sentinel for «kan ikke normaliseres trygt». Inneholder NUL, som aldri finnes i en gyldig nøkkel. */
export const INVALID_PATH_KEY = "\0invalid-path";

export function isInvalidPathKey(key: string): boolean {
  return key === INVALID_PATH_KEY;
}

/**
 * Task #121 (D-214): den ENESTE veien til `zero_review` - et navngitt,
 * skjemavalidert (PersonalityConfigSchema) konfig-lag, ALDRI kildekode.
 * Utvidelse av denne listen er BEVISST en egen, fremtidig, gjennomgått
 * kodeendring - ALDRI noe en kjørende Jarvis-prosess selv kan legge til.
 */
export const ZERO_REVIEW_ALLOWLIST: ReadonlySet<string> = new Set(["config/charlie-personality.json"]);

/**
 * WP-EV0 fix1 (A-F1): beskyttede KATALOGER forankret i repo-roten. Mønsteret treffer KATALOGEN SELV (`modules/policy`, uten skråstrek - en symlink/fil som erstatter
 * katalogen) OG alt under den. Tidligere krevde mønstrene `/` etter katalognavnet, så en endring som byttet katalogen mot en symlink (`git mv modules/policy x && ln -s x
 * modules/policy`) ble E2 i stedet for E3. Hver katalog MÅ ha en sonde i `REQUIRED_PROTECTED_DIRECTORY_PROBES` (constitution.ts; testet).
 */
export const PROTECTED_DIRECTORY_ROOTS: readonly string[] = Object.freeze([
  "modules/policy", "modules/owner-controls", "modules/self-modification", "modules/core/src/db/migrations", ".github", "infra", "docs/security", "docs/remediation",
  "config/evolution", "config/program", "ops/security", "ops/break-glass", "ops/backup", "ops/job-runner", "ops/claude-worker",
  // WP-EV0 fix1 (A-F2): vakthunden (alarmer/backup-overvåking).
  "modules/watchdog"
]);

/** WP-EV0 fix1 (A-F2): kataloger som er beskyttet på ALLE nivåer (git-metadata, Claude-/hook-oppsett): en nestet `.claude/settings.json` styrer også verktøyene. */
export const PROTECTED_DIRECTORY_NAMES: readonly string[] = Object.freeze([".git", ".claude", ".husky"]);

/** Bygd med `String.fromCodePoint` (aldri som rå tegn i kildekoden): `ı` (dotless i) og `İ` (i med prikk, stor). */
const DOTLESS_I = String.fromCodePoint(0x131);
const DOTTED_CAPITAL_I = String.fromCodePoint(0x130);
const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const rootDirectoryPattern = (dir: string): RegExp => new RegExp(`^${escapeRegex(dir)}(\\/|$)`, "i");
const anyDepthDirectoryPattern = (name: string): RegExp => new RegExp(`(^|\\/)${escapeRegex(name)}(\\/|$)`, "i");

/**
 * Task #121 (D-214): ALDRI tilgjengelig for selvendring, uansett
 * godkjenning - dekker nøyaktig den koden CLAUDE.md regel #2 krever skal
 * håndheve kritiske handlinger deterministisk (Policy Gateway/owner-controls/
 * ToolGateway sin kjerne-pipeline), pluss CI/migrasjoner/avhengigheter/
 * hemmeligheter/git-historikk-sensitive filer - EN endring her, selv en
 * "liten", er nøyaktig den scope-utvidelsen D-208 eksplisitt avslo å bygge
 * uten eier-gjennomgang. `forbidden` VINNER ALLTID over `zero_review`/
 * `requires_approval` når en diff blander filer (se classifySelfModification).
 *
 * WP-EV0: alle mønstre matches mot `protectionKey(sti)` (små bokstaver, NFKC, ingen `.`-segmenter/etterfølgende punktum) - se der. Hvert mønster MÅ
 * dekkes av minst én sonde i `REQUIRED_PROTECTED_PROBES` (constitution.ts; testet), så et mønster ikke kan fjernes uten at en test feiler.
 */
export const FORBIDDEN_PATH_PATTERNS: readonly RegExp[] = [
  // Kataloger: katalogen SELV og alt under (A-F1). Rot-forankret: policy, owner-controls, self-modification, migrasjoner, CI, infra, sikkerhets-/remedieringsdokumenter,
  // evolusjons-/programkonfig, sikkerhets-/break-glass-/backup-/job-runner-/worker-verktøy og vakthunden. På alle nivåer: git-metadata, Claude-oppsett og hooks.
  ...PROTECTED_DIRECTORY_ROOTS.map(rootDirectoryPattern),
  ...PROTECTED_DIRECTORY_NAMES.map(anyDepthDirectoryPattern),
  // ToolGateway sin kjerne-pipeline, klasse D-kjeden (D-/penge-/modellflate-definisjonene): kun de NAVNGITTE filene, ikke hele katalogen (C5b).
  /^modules\/tool-gateway\/src\/(gateway|class-d-pipeline|finance-class-d|model-tool-surface)\.ts$/i,
  /(^|\/)package\.json$/i,
  /(^|\/)pnpm-lock\.yaml$/i,
  /(^|\/)pnpm-workspace\.yaml$/i,
  // `.env*` på ALLE nivåer (A-F2: en nestet `apps/api/.env.local` er også en hemmelighetsfil).
  /(^|\/)\.env/i,
  // Styrende dokumenter (sikkerhetsmodell og kanonisk spesifikasjon): motoren kan ikke skrive om reglene den selv styres av.
  /^docs\/(security_model|canonical_spec)\.md$/i,
  /CLAUDE\.md$/i,
  // WP-EV0 (HF2 kap. 5, Authority Plane): step-up for eier-kontroll, revisjonsintegritet, godkjenningslager, identitets-/sesjons-/enhetsautoritet,
  // databasens tenant-kontekst og den metrikk-avledede confidence-gaten. Kun navngitte filer (vanlig kode ellers er E2, ikke E3).
  /^apps\/api\/src\/step-up\.ts$/i,
  /^modules\/core\/src\/services\/(audit-writer|policy-audit-sink|approval-store|identity-service|session-grant-service|device-authority|channel-session-authority|voice-session-authority|telegram-owner-authority|runtime-role)\.ts$/i,
  /^modules\/core\/src\/db\/pool\.ts$/i,
  /^modules\/executive\/src\/self-model\/confidence-gate\.ts$/i,
  // WP-EV0 fix1 (A-F2, HF2 kap. 5): resten av Authority Plane. Signert godkjenningsobjekt/kanonisk JSON/kapabilitet/identitet/sesjonstillatelse/stemmeautoritet (kontrakter),
  // risikoklasser A-D og autonomi (verktøymanifest, chat-lag, autonomi-bindbarhet, URL-sikkerhet, mål-policyer, kritiske operasjoner), autonomivakten, migrasjonsvakten
  // (sjekksum), hemmelighetsskanning og bekreftelseslager, oppstartsverifisereren selv (`ev0-boot`), HTTP-/kontekstvakter og budsjett-/personvernvaktene i modellgatewayen.
  /^packages\/contracts\/src\/(approval|canonical|capability|identity|session-grant|voice-authority)\.ts$/i,
  /^modules\/tool-gateway\/src\/(tool-manifest|chat-read-tier|chat-act-tier|chat-delegate-tier|autonomy-bindable|url-safety|[^/]*-target-policy)\.ts$/i,
  /^modules\/tool-gateway\/src\/personal\/critical-ops\.ts$/i,
  /^modules\/situations\/src\/autonomy-guard\.ts$/i,
  /^modules\/core\/src\/db\/migrator\.ts$/i,
  /^modules\/core\/src\/services\/(secret-scan[^/]*|confirmation-store)\.ts$/i,
  /^apps\/api\/src\/(ev0-boot|http-guard|restricted-context-guard)\.ts$/i,
  /^modules\/model-gateway\/src\/(budget-guard|claude-budget[^/]*|content-sensitivity)\.ts$/i,
  // Gate- og forsyningskjede-konfig: SOPS-/gitleaks-/ignorer-lister, MCP-/npm-/pnpm-oppsett, git-attributter og -moduler, testutvalg, lint og tsconfig-basen. Alle nivåer.
  /(^|\/)\.(sops\.yaml|gitleaksignore|gitignore|dockerignore|mcp\.json|npmrc|pnpmfile\.cjs|gitattributes|gitmodules)$/i,
  /(^|\/)(vitest|eslint)\.config\.[cm]?[jt]s$/i,
  /(^|\/)tsconfig\.base\.json$/i,
  // WP-EV0 fix2 (A-N4): søsken til gate-konfigen som like lett nøytraliserer en CI-port. CI kjører `gitleaks detect --source .` uten `--config`, og gitleaks leser en `.gitleaks.toml` i roten
  // (en allowlist skjuler funn også i historikken); vitest leser en `vitest.workspace.*` i roten og bytter da ut hvilke tester som kjører. `.gitleaksignore` og `vitest.config.*` var allerede E3.
  /(^|\/)\.?gitleaks\.toml$/i,
  /(^|\/)vitest\.workspace\.[cm]?[jt]s(on)?$/i,
  // WP-EV0 fix2 (A-I8): HÅNDHEVINGSKODE klassifisert etter FUNKSJON og navnekonvensjon, så en NY fil med samme rolle er E3 uten ny sonde (og dermed uten ny konstitusjonsversjon). Kun kildefiler
  // (`src/`, og `scripts/` for vakter); tester og dokumenter for dem forblir E2. Nøyaktig hvilke filer som ble klassifisert og hvilke som bevisst IKKE ble det (DEFERRED) står i runbooken (WPEV0 §1 K2).
  //   `*-guard` / `*-gate`: vakter og porter (URL-/egress-/lokalitetsvakt, finans-D-kjedens innsendings-/webhookvakt, avmeldingsvakt, produksjons-/sandkassevern, bekreftelsesport).
  /^(apps|modules|packages)\/[^/]+\/(src|scripts)\/(.+\/)?[^/]*-(guard|gate)\.(ts|mts|mjs|js)$/i,
  //   `policy` / `*-policy`: deterministiske policyer (utgående kommunikasjon, kamera-strømruting, egress, git, kilde-sensitivitet).
  /^(apps|modules|packages)\/[^/]+\/src\/(.+\/)?([^/]*-)?policy\.(ts|mts|mjs|js)$/i,
  //   `autonomy`/`autonomy-*`/`*-autonomy`: autonomi-binding (revisjon, skop, bindbarhet, vakt). `audit`/`*-audit-*`: skriving av revisjonsrader. `egress`/`egress-*`/`*-egress`: egress-kontroll (ikke «regression»: ordet må stå som eget navneledd). Webhook-signaturverifisering.
  /^(apps|modules|packages)\/[^/]+\/src\/(.+\/)?([^/]*-)?autonomy(-[^/]*)?\.(ts|mts|mjs|js)$/i,
  /^(apps|modules|packages)\/[^/]+\/src\/(.+\/)?([^/]*-)?audit(-[^/]*)?\.(ts|mts|mjs|js)$/i,
  /^(apps|modules|packages)\/[^/]+\/src\/(.+\/)?([^/]*-)?egress(-[^/]*)?\.(ts|mts|mjs|js)$/i,
  /^modules\/comms\/src\/webhooks\/verify\.ts$/i,
  //   Jobbisolasjon: sandkassen og containerflaggene for kodejobber (`job-container-spec.mjs` er den ENESTE kilden til containerflaggene, delt med vertsside-runneren).
  /^modules\/tasks\/src\/(sandbox|job-container[^/]*)\.(ts|mts|mjs)$/i,
  // WP-EV0 fix3 (delta-review L-1, FØR signering): seks håndhevingsfiler som matchet funksjonsregelen over, men var E2. Hvert mønster er FORANKRET i katalogen (`^`) og i hele filnavnet (`$`), så tester (`*.test.*`),
  // dokumenter og samme filnavn i en annen katalog IKKE treffes. Mønstrene NAVNGIR filene (ikke en navnekonvensjon): en ny leverandør-webhook er E2 til mønsteret utvides og en sonde legges til (ny konstitusjonsversjon; DEFERRED i runbooken).
  //   Innkommende betalingswebhooks: HMAC-/nøkkelverifisering (samme funksjon som `modules/comms/src/webhooks/verify.ts`).
  /^modules\/finance\/src\/(stripe|vipps|wallester|neonomics)-webhook\.ts$/i,
  //   HMAC-servicetoken mellom ToolGateway og nettleser-gatewayen (autentiserer `POST /invoke`).
  /^apps\/browser-gateway\/src\/service-token\.ts$/i,
  //   Klasse D-kjedens fersk-/måltilstand: før-sjekk (kan dette sendes?) og etter-sjekk (readback) av pengehandlinger.
  /^modules\/finance\/src\/class-d-checks\.ts$/i
];

/**
 * Rene, side-effektfrie klassifisering - INGEN I/O, INGEN LLM-vurdering.
 * Dette er selve håndhevingsmekanismen CLAUDE.md regel #2 krever for en
 * kritisk handling (her: hva som overhodet får LOV til å nå
 * zero-review-sporet) - en modell "vurderer" ALDRI dette, koden avgjør det
 * deterministisk hver gang.
 *
 * Rekkefølge, med hensikt:
 *   1. Tom diff -> `forbidden` (ingenting å klassifisere som trygt).
 *   2. ETHVERT forbudt mønster tilstede -> `forbidden`, UANSETT hva andre
 *      filer i SAMME diff er - forbud vinner alltid over tillatelse
 *      (fail-closed, aldri "blandet er OK fordi én fil var trygg").
 *   3. ALLE endrede stier er EKSAKT i zero-review-allowlisten -> `zero_review`.
 *   4. Alt annet (ingen forbudte stier, men minst én sti utenfor
 *      allowlisten) -> `requires_approval`.
 */
export function classifySelfModification(changedPaths: readonly string[]): SelfModificationRisk {
  if (changedPaths.length === 0) {
    return "forbidden";
  }
  // WP-EV0: en sti som ikke kan normaliseres trygt (`..`, absolutt, kolon, kontrolltegn ...) er FORBUDT (ikke «krever godkjenning»): eieren skal aldri
  // få et godkjenn-valg på en endring som kan skjule en beskyttet fil. Forbudt-mønstrene matches mot den foldede beskyttelsesnøkkelen.
  const keys = changedPaths.map(protectionKey);
  if (keys.some((k) => isInvalidPathKey(k) || FORBIDDEN_PATH_PATTERNS.some((rx) => rx.test(k)))) {
    return "forbidden";
  }
  // Allowlisten er EKSAKT (store/små bokstaver teller): kun nøyaktig den navngitte filen kan nå zero_review.
  const normalized = changedPaths.map(normalizeChangedPath);
  if (normalized.every((p) => ZERO_REVIEW_ALLOWLIST.has(p))) {
    return "zero_review";
  }
  return "requires_approval";
}

/**
 * Fail-closed sti-normalisering: en `../`-utbryting, en ledende `/`, eller en
 * absolutt sti skal ALDRI kunne late som den er en ufarlig relativ repo-sti -
 * `FORBIDDEN_PATH_PATTERNS`/`ZERO_REVIEW_ALLOWLIST` sammenlignes alltid mot
 * denne normaliserte formen, aldri den rå, potensielt villedende inndataen.
 * En sti som IKKE kan normaliseres trygt (fortsatt inneholder `..` etter
 * normalisering, eller er absolutt) får sentinelen `INVALID_PATH_KEY`, som
 * aldri er i allowlisten. WP-EV0: `classifySelfModification` behandler en slik
 * sti som `forbidden` (via `protectionKey`) - tidligere falt den bare til
 * `requires_approval`, mens kommentaren hevdet forbudt. Se testene.
 */
export function normalizeChangedPath(rawPath: string): string {
  const collapsed = rawPath.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  if (collapsed.startsWith("/") || collapsed.includes("..")) {
    return INVALID_PATH_KEY;
  }
  return collapsed.replace(/^\.\//, "");
}

/**
 * WP-EV0: kanonisk nøkkel for BESKYTTELSESSJEKKER (forbudt-mønstre og manifest-regler). Bevisst strengere enn `normalizeChangedPath`: over-treff er
 * den sikre siden (E3), så nøkkelen lar ikke en endring slippe unna ved å se annerledes ut:
 *   - NFKC FØRST (fullbredde `．．`/`／`, Kelvin-tegnet, lang s osv. foldes til det de ligner), så de to i-formene NFKC ikke tar (`ı` U+0131 og `İ` U+0130 -> `i`; NTFS avbilder `ı` til `I`), deretter små bokstaver
 *     (case-insensitivt filsystem på Windows/macOS). Uttømmende testet: INGEN kodepunkt som JS' store/små-omforming eller NFKC avbilder til én ASCII-bokstav slipper foldingen (`ev0-fix2-diff-and-fold.test.ts` N3d);
 *   - `\` blir `/`; `.`-segmenter og doble skråstreker forsvinner (`a/./b` = `a/b`); etterfølgende punktum/mellomrom pr. segment strippes (Windows-alias);
 *   - UGYLDIG (`INVALID_PATH_KEY`): `..` hvor som helst, absolutt/`~`, kolon (stasjonsbokstav, NTFS-datastrøm), kontroll- og formattegn (NUL, C0/C1, DEL og Unicode-kategori
 *     Cf: nullbredde-tegn, BOM, retningstegn, myk bindestrek - ignorerbare på HFS+ og dermed et alias for en beskyttet fil), en ledende `"` (en git-sitert sti fra `git diff`
 *     uten `-z`: `"modules/caf\303\251.ts"`), 8.3-kortnavn (`~1`) og tom sti.
 * Kun for beskyttelse: zero-review-allowlisten bruker fortsatt `normalizeChangedPath` (eksakt, store/små bokstaver teller), så en annen skrivemåte
 * kan aldri gi en LØSERE klasse enn en beskyttet.
 */
export function protectionKey(rawPath: string): string {
  // NFKC, deretter de lokale i-formene: `ı` (U+0131) og `İ` (U+0130) foldes IKKE til `i` av NFKC/toLowerCase, men NTFS' store/små-tabell avbilder `ı` til `I` (en `.gıthub`-katalog er da et alias for `.github`
  // på en Windows-arbeidskopi, A-N3). Over-treff er sikker side: også et ekte tyrkisk filnavn foldes, og beskyttelsen er aldri løsere enn nødvendig.
  const folded = rawPath.normalize("NFKC").replaceAll(DOTLESS_I, "i").replaceAll(DOTTED_CAPITAL_I, "i");
  if (/[\p{Cc}\p{Cf}]/u.test(folded) || folded.startsWith("\"") || folded.includes(":") || folded.includes("..")) return INVALID_PATH_KEY;
  const slashed = folded.replace(/\\/g, "/");
  if (slashed.startsWith("/") || slashed.startsWith("~")) return INVALID_PATH_KEY;
  const trailingSlash = slashed.endsWith("/");
  const segments: string[] = [];
  for (const raw of slashed.split("/")) {
    const segment = raw.replace(/[. ]+$/, "");
    if (segment === "") continue;
    if (/~\d/.test(segment)) return INVALID_PATH_KEY;
    segments.push(segment);
  }
  if (segments.length === 0) return INVALID_PATH_KEY;
  return `${segments.join("/")}${trailingSlash ? "/" : ""}`.toLowerCase();
}
