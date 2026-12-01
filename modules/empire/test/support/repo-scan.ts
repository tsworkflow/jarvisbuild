import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Repo-roten (modules/empire/test/support -> fire nivåer opp). */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

export interface SourceFile {
  /** Sti relativ til repo-roten, med `/` som skilletegn. */
  readonly path: string;
  readonly text: string;
}

export const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", ".git", "var", "coverage"]);
/**
 * Hvilke filer som leses: kildekode i alle JS/TS-varianter (også .jsx og .d.mts), pakkemanifest og tsconfig, samt compose/konfig (.yml/.yaml) og SQL (.sql) så DORMANT-vaktene ser flagg og
 * tabeller overalt de kan stå (fiks-runde 1, B-L5). Positive kontroller i tripwires.test.ts beviser at hver filtype faktisk er med.
 */
export const SCANNED_FILE = /(\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|yml|yaml|sql)|(^|\/)package\.json|(^|\/)tsconfig[^/]*\.json)$/;

function walk(directory: string, out: string[]): void {
  for (const name of readdirSync(directory)) {
    if (SKIPPED_DIRECTORIES.has(name)) continue;
    const full = join(directory, name);
    const info = statSync(full);
    if (info.isDirectory()) walk(full, out);
    else if (info.isFile()) out.push(full);
  }
}

/** Leser alle kildefiler (ts/js/json-konfig) under rotkatalogene og de oppgitte enkeltfilene. Mangler en katalog (f.eks. en pakke som ikke finnes ennå), hoppes den over. */
export function readRepoFiles(directories: readonly string[], singleFiles: readonly string[] = []): SourceFile[] {
  const absolute: string[] = [];
  for (const directory of directories) {
    try {
      walk(join(ROOT, directory), absolute);
    } catch {
      // Katalogen finnes ikke: ingenting å skanne.
    }
  }
  for (const file of singleFiles) absolute.push(join(ROOT, file));
  const out: SourceFile[] = [];
  for (const file of absolute) {
    const path = relative(ROOT, file).split(sep).join("/");
    if (!SCANNED_FILE.test(path)) continue;
    try {
      out.push({ path, text: readFileSync(file, "utf8") });
    } catch {
      // Uleselig fil (fjernet underveis): hoppes over.
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Fjerner linje- og blokkommentarer, men beholder strenger (en `//` i `"https://..."` er ikke en kommentar). Brukes av kildevaktene så en kommentar som
 * NEVNER et forbudt API ikke gir falsk alarm, mens kode som BRUKER det gjør det. Med `blankQuotedStrings` tømmes også innholdet i `"..."`- og `'...'`-strenger (en
 * streng som inneholder teksten `Date.now()` er ikke et kall); malstrenger (backtick) beholdes, fordi `${...}` i dem er kode.
 */
export function stripComments(source: string, options: { readonly blankQuotedStrings?: boolean } = {}): string {
  const blank = options.blankQuotedStrings === true;
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const c = source[i] as string;
    const d = source[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && source[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && d === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const drop = blank && c !== "`";
      out += c;
      i += 1;
      while (i < n && source[i] !== c) {
        if (source[i] === "\\") {
          if (!drop) out += source[i] as string;
          i += 1;
        }
        if (!drop) out += source[i] ?? "";
        i += 1;
      }
      out += c;
      i += 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** Ordene i et navn (camelCase, PascalCase og SCREAMING_SNAKE), med små bokstaver. */
export function nameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_]+/)
    .filter(Boolean)
    .map((token) => token.toLowerCase());
}

/** Mønstre som betyr at en fil BRUKER empire-pakken: pakkenavnet (også dypimport og dynamisk import) eller en relativ sti inn i `modules/empire`. */
export const EMPIRE_REFERENCE_PATTERNS: readonly RegExp[] = [
  /["'`]@jarvis\/empire(?:\/[^"'`]*)?["'`]/,
  /["'`](?:[^"'`]*\/)?modules\/empire(?:\/[^"'`]*)?["'`]/,
  /["'`](?:\.\.?\/)+(?:[^"'`]*\/)?empire\/(?:src|test)(?:\/[^"'`]*)?["'`]/
];

/** Stiene (utenfor `modules/empire/`) som refererer til empire-pakken. */
export function findEmpireReferences(files: readonly SourceFile[]): string[] {
  return files
    .filter((file) => !file.path.startsWith("modules/empire/"))
    .filter((file) => EMPIRE_REFERENCE_PATTERNS.some((pattern) => pattern.test(file.text)))
    .map((file) => file.path);
}

/**
 * Dynamisk BYGGET pakkenavn (`"@jarvis/" + navn`, `` `@jarvis/${navn}` ``, `"@jarvis" + "/..."`, et navn delt midt i): unngår tekstskanningen etter `@jarvis/empire` og er derfor selv
 * forbudt utenfor `modules/empire` (fiks-runde 1, B-L5; ingen slik bruk finnes i repoet i dag). Dette er en tekstvakt mot UVITENDE og enkle omgåelser; det som faktisk hindrer en importør er
 * at ingen pakke har `@jarvis/empire` som avhengighet (pakkemanifest-vakten) - en navnløs, dynamisk import ville ikke kunne løses i drift.
 */
export const DYNAMIC_PACKAGE_SPECIFIER_PATTERNS: readonly RegExp[] = [
  // En streng som er `@jarvis/` eller et prefiks av `@jarvis/empire`, etterfulgt av `+` (resten av navnet bygges dynamisk). Et helt, lovlig navn (`"@jarvis/memory" + x`) felles ikke.
  /["'`]@jarvis\/(?:e(?:m(?:p(?:i(?:r)?)?)?)?)?["'`]\s*\+/,
  // Malstreng der uttrykket står rett etter `@jarvis/` (eller et prefiks av `empire`): `@jarvis/${navn}`. Et lovlig delnavn før uttrykket (`@jarvis/connector-sdk/${x}`) felles ikke.
  /`@jarvis\/(?:e(?:m(?:p(?:i(?:r)?)?)?)?)?\$\{/,
  // Delt ved scopet: `"@jarvis" + "/empire"` og `"@" + "jarvis/empire"`.
  /["'`]@jarvis["'`]\s*\+/,
  /["'`]@["'`]\s*\+\s*["'`]jarvis/
];

/** Stiene (utenfor `modules/empire/`) som bygger et `@jarvis/...`-pakkenavn dynamisk. */
export function findDynamicPackageSpecifiers(files: readonly SourceFile[]): string[] {
  return files
    .filter((file) => !file.path.startsWith("modules/empire/"))
    .filter((file) => DYNAMIC_PACKAGE_SPECIFIER_PATTERNS.some((pattern) => pattern.test(file.text)))
    .map((file) => file.path);
}

/** Tabellnavn som viser at Empire har fått varig lagring (en migrasjon/SQL-fil som nevner dem): DORMANT-vakten feller dem i ALLE .sql-filer. */
export const EMPIRE_TABLE_PATTERN = /\b(empires?|empire_[a-z_]+|entity_security_tiers?)\b/i;

/** Miljøflagg for Empire (kommer med MCE1/MCE2): ingen fil utenfor `modules/empire` skal nevne dem i denne leveransen. */
export const EMPIRE_FLAG_PATTERN = /JARVIS_EMPIRE/;

/**
 * Feltnavn i NAVNPOSISJON (`navn:`, `navn?:`, `"navn":`) i kode uten kommentarer: fanger egenskaper i zod-skjema (også ikke-eksporterte, `z.intersection`/`lazy`/`record`/`tuple`/pipeline),
 * TS-interface og type-literaler, objektliteraler og funksjonsparametre. `case "x":`-etiketter og navn etter punktum er ikke feltnavn. Returnerer navnene som matcher `pattern`.
 */
export function findFieldNames(code: string, pattern: RegExp): string[] {
  const found = new Set<string>();
  const stripped = stripComments(code);
  const blanked = stripComments(code, { blankQuotedStrings: true });
  for (const m of blanked.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*[?!]?\s*:(?!:)/g)) {
    const name = m[1] as string;
    const before = blanked.slice(Math.max(0, (m.index ?? 0) - 6), m.index ?? 0);
    if (/\bcase\s*$/.test(before)) continue;
    if (pattern.test(name)) found.add(name);
  }
  for (const m of stripped.matchAll(/(?<!\bcase\s)["']([A-Za-z_$][\w$-]*)["']\s*[?!]?\s*:(?!:)/g)) {
    const name = m[1] as string;
    if (pattern.test(name)) found.add(name);
  }
  return [...found].sort();
}

/** Alle identifikatorer i kode uten kommentarer og uten innholdet i strenger (en tekst som NEVNER et navn er ikke et navn). */
export function findIdentifiers(code: string): string[] {
  const blanked = stripComments(code, { blankQuotedStrings: true });
  return [...new Set(blanked.match(/[A-Za-z_$][\w$]*/g) ?? [])].sort();
}

const KEY_MANAGEMENT_SINGLE = new Set(["material", "keystore", "keyring", "keychain", "keypair", "vault", "passphrase"]);
const KEY_MANAGEMENT_AFTER_KEY = new Set(["pool", "store", "ring", "chain", "vault", "manager", "registry", "holder", "material", "cache", "bag", "table"]);
const KEY_MANAGEMENT_BEFORE_KEY = new Set(["private", "secret", "signing", "master", "wrapping", "encryption", "decryption", "api", "symmetric"]);

/**
 * Ser et navn ut som NØKKELHÅNDTERING (en nøkkelpool/-butikk/-ring, nøkkelmateriale, privat/hemmelig nøkkel)? Pakken har kun nøkkel-ID-er (`device_key_id`), aldri nøkler. Tokens etter
 * `nameTokens` (camelCase/snake): `KeyPool`, `keyStore`, `PRIVATE_KEY`, `material` er nøkkelhåndtering; `deviceKeyId`, `device_key_revoked` og `signing_bytes` er det ikke.
 */
export function isKeyManagementName(name: string): boolean {
  const tokens = nameTokens(name);
  if (tokens.some((token) => KEY_MANAGEMENT_SINGLE.has(token))) return true;
  return tokens.some((token, index) => (token === "key" && KEY_MANAGEMENT_AFTER_KEY.has(tokens[index + 1] ?? "")) || (KEY_MANAGEMENT_BEFORE_KEY.has(token) && tokens[index + 1] === "key"));
}

/** Bare-spesifikasjonene (pakkenavn og node:-moduler) en kildefil importerer, fra importsetninger, `export ... from`, dynamisk `import()` og `require()`. */
export function importSpecifiers(code: string): string[] {
  const specs = new Set<string>();
  for (const m of code.matchAll(/(?:^|[\n;{}])\s*(?:import|export)\s[^"'`;]*?from\s+["']([^"']+)["']/g)) specs.add(m[1] as string);
  for (const m of code.matchAll(/(?:^|[\n;{}])\s*import\s+["']([^"']+)["']/g)) specs.add(m[1] as string);
  for (const m of code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) specs.add(m[1] as string);
  for (const m of code.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) specs.add(m[1] as string);
  return [...specs].sort();
}
