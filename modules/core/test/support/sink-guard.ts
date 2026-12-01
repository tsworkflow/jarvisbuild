/**
 * WP-SEC2 fiks-runde 1 (review B, M4) + fiks-runde 2 (N6): felles hjelpere for strukturvaktene (`wpsec2-sink-guard.test.ts`, `wpsec2-fix1-raw-slice-guard.test.ts`): kommentarfjerning, funn av skrivinger (også dynamiske/siterte/
 * skjemakvalifiserte) og telling av skannebevis.
 *
 * N6 (fiks-runde 2): kommentarstripperen var en regex (`/\/\*[\s\S]*?\*\//`) og så ikke forskjellen på en kommentar og en STRENG som inneholder `"/*"`: `const a = "/*"; await c.query(`INSERT INTO messages …`); const b = "*\/";` skjulte INSERT-en, og et
 * skannebevis inne i en streng-literal talte som bevis. Nå er den en liten, strengbevisst LEXER (`lexTs`): kommentarer, strenger (`'…'`, `"…"`), malstrenger (med `${…}`-uttrykk, nestet) og regex-literaler gjenkjennes hver for seg.
 * Utdata har SAMME lengde som inndata (kommentarer blir blanke, linjeskift beholdes), så posisjoner og linjer stemmer. `lexTs` rapporterer `clean: false` når filen ender midt i en streng/kommentar/mal (vakttesten feller da alle
 * produktfiler som ikke lekses rent: en lexer-feil gir aldri en stille underrapportering).
 */

/** Skanner-bevis på filnivå. `neutralizeUntrustedText`/`sanitizeDisplayText` er BEVISST ikke med (fiks-runde 1, M4): de fjerner styretegn og redigerer ikke hemmeligheter. */
export const GENERAL_EVIDENCE = /scanForSecrets|containsSecret|redactSecrets|redactVendorText|vendorText\(|scanStructuredForSecrets|sanitizeParameterValue|clipRedacted/;
const NOT_TABLES = new Set(["the", "a", "of", "set", "table", "from", "into", "values", "select", "where"]);
const UPDATE_SET_TAIL = /^\s+(?:AS\s+\w+\s+|\w+\s+)?SET\b/i;
/** `COPY <tabell> [(kolonner)] FROM …` skriver til en tabell (`COPY … TO` leser). */
const COPY_FROM_TAIL = /^\s*(?:\([^)]*\)\s*)?FROM\b/i;

export interface Lexed {
  /** Kildeteksten med kommentarer erstattet av blanke (strenger, malstrenger og regex-literaler er uendret): her leter vi etter SQL. */
  noComments: string;
  /** Som `noComments`, men også INNHOLDET i strenger, malstrenger (utenfor `${…}`) og regex-literaler er blanket: her leter vi etter kode (skannebevis). Anførselstegn og `${`/`}` beholdes. */
  codeOnly: string;
  /** false hvis kilden endte midt i en streng, blokkommentar eller malstreng (lexeren er da ikke til å stole på). */
  clean: boolean;
}

/** Ord etter hvilke en `/` starter en regex-literal (ikke en divisjon). */
const REGEX_AFTER_WORD = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "yield", "await", "instanceof"]);
/** Tegn etter hvilke en `/` starter en regex-literal (ikke en divisjon). */
const REGEX_AFTER_CHAR = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);
const isIdentChar = (c: string): boolean => /[A-Za-z0-9_$]/.test(c);
const blank = (s: string): string => s.replace(/[^\n]/g, " ");

export function lexTs(text: string): Lexed {
  const n = text.length;
  const a: string[] = [];
  const b: string[] = [];
  let clean = true;
  let prev = ""; // forrige signifikante tegn i kode (til å skille regex fra divisjon)
  let prevWord = ""; // forrige ord (nøkkelord som `return` gjør at `/` starter en regex)
  const push = (sa: string, sb: string = sa): void => {
    a.push(sa);
    b.push(sb);
  };

  /** Leser en streng fra `i` (som peker på anførselstegnet). Returnerer indeksen etter strengen. */
  const readString = (i: number): number => {
    const quote = text[i] as string;
    let j = i + 1;
    while (j < n && text[j] !== quote && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
    if (j < n && text[j] === quote) j += 1;
    else clean = false; // ikke avsluttet på samme linje
    j = Math.min(j, n);
    const raw = text.slice(i, j);
    const closed = raw.length > 1 && raw.endsWith(quote);
    push(raw, `${quote}${blank(raw.slice(1, closed ? -1 : undefined))}${closed ? quote : ""}`);
    prev = "a";
    prevWord = "";
    return j;
  };

  /** Leser en regex-literal fra `i` (en `/`), eller returnerer -1 når det ikke er en (ikke avsluttet på linjen). */
  const readRegex = (i: number): number => {
    let j = i + 1;
    let inClass = false;
    while (j < n) {
      const ch = text[j] as string;
      if (ch === "\n") return -1;
      if (ch === "\\") j += 2;
      else {
        if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        else if (ch === "/" && !inClass) break;
        j += 1;
      }
    }
    if (j >= n) return -1;
    let end = j + 1;
    while (end < n && /[a-z]/.test(text[end] as string)) end += 1; // flagg
    const raw = text.slice(i, end);
    push(raw, `/${blank(raw.slice(1, j - i))}${raw.slice(j - i)}`);
    prev = "a";
    prevWord = "";
    return end;
  };

  /** Leser en malstreng fra `i` (et backtick). Returnerer indeksen etter avsluttende backtick. */
  const readTemplate = (i: number): number => {
    push("`");
    let j = i + 1;
    for (; j < n; ) {
      const ch = text[j] as string;
      if (ch === "\\") {
        const esc = text.slice(j, j + 2);
        push(esc, blank(esc));
        j += 2;
      } else if (ch === "`") {
        push("`");
        prev = "a";
        prevWord = "";
        return j + 1;
      } else if (ch === "$" && text[j + 1] === "{") {
        push("${");
        j = readCode(j + 2, true);
      } else {
        push(ch, ch === "\n" ? "\n" : " ");
        j += 1;
      }
    }
    clean = false; // malstrengen ble aldri avsluttet
    return n;
  };

  /** Leser kode fra `i`. Med `untilBrace` stopper den ved den avsluttende `}` til et `${…}`-uttrykk (som forbrukes). Returnerer indeksen etter. */
  function readCode(i: number, untilBrace: boolean): number {
    let depth = 0;
    prev = untilBrace ? "{" : prev;
    prevWord = untilBrace ? "" : prevWord;
    while (i < n) {
      const c = text[i] as string;
      const d = text[i + 1];
      if (c === "/" && d === "/") {
        let j = text.indexOf("\n", i);
        if (j < 0) j = n;
        push(blank(text.slice(i, j)));
        i = j;
        continue;
      }
      if (c === "/" && d === "*") {
        const close = text.indexOf("*/", i + 2);
        const end = close < 0 ? n : close + 2;
        if (close < 0) clean = false;
        push(blank(text.slice(i, end)));
        i = end;
        continue;
      }
      if (c === "'" || c === '"') {
        i = readString(i);
        continue;
      }
      if (c === "`") {
        i = readTemplate(i);
        continue;
      }
      if (c === "/" && (prev === "" || REGEX_AFTER_CHAR.has(prev) || (prev === "a" && REGEX_AFTER_WORD.has(prevWord)))) {
        const end = readRegex(i);
        if (end >= 0) {
          i = end;
          continue;
        }
      }
      if (c === "{") depth += 1;
      else if (c === "}") {
        if (untilBrace && depth === 0) {
          push("}");
          return i + 1;
        }
        depth -= 1;
      }
      if (isIdentChar(c)) {
        let j = i + 1;
        while (j < n && isIdentChar(text[j] as string)) j += 1;
        const word = text.slice(i, j);
        push(word);
        prev = "a";
        prevWord = word;
        i = j;
        continue;
      }
      push(c);
      if (!/\s/.test(c)) {
        prev = c;
        prevWord = "";
      }
      i += 1;
    }
    if (untilBrace) clean = false; // `${` uten avsluttende `}`
    return n;
  }

  readCode(0, false);
  return { noComments: a.join(""), codeOnly: b.join(""), clean };
}

/** Fjerner blokk- og linjekommentarer, STRENGBEVISST (`"/*"` i en streng er ingen kommentar; `https://` i en streng kutter ikke koden etter seg). Et skannebevis i en kommentar er ikke et bevis. */
export function stripComments(text: string): string {
  return lexTs(text).noComments;
}

/** Koden uten kommentarer OG uten innholdet i strenger/maler/regex-literaler (kun kode): et skannebevis inne i en streng er ikke et bevis. */
export function codeOnly(text: string): string {
  return lexTs(text).codeOnly;
}

/** Én skriving: `INSERT INTO x`/`UPDATE x SET`/`MERGE INTO x`/`COPY x FROM` med en vanlig tabell, eller en dynamisk/sitert/skjemakvalifisert (`${t}`, `"t"`, `s.t`) som vakten ikke kan klassifisere. */
const WRITE = /\b(INSERT\s+INTO|UPDATE|MERGE\s+INTO|COPY)\s+(\$\{[^}\n]*\}|"[^"\n]+"(?:\."[^"\n]+")?|[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*|[a-z_][a-z0-9_]*)/gi;

export function writesIn(text: string): { tables: Map<string, number>; dynamic: number } {
  const code = stripComments(text);
  const tables = new Map<string, number>();
  let dynamic = 0;
  for (const m of code.matchAll(WRITE)) {
    const kind = (m[1] as string).toUpperCase().replace(/\s+/g, " ");
    const target = m[2] as string;
    const tail = code.slice((m.index as number) + m[0].length, (m.index as number) + m[0].length + 60);
    if (kind === "UPDATE" && !UPDATE_SET_TAIL.test(tail)) continue;
    if (kind === "COPY" && !COPY_FROM_TAIL.test(tail)) continue;
    if (/^[a-z_][a-z0-9_]*$/i.test(target)) {
      const table = target.toLowerCase();
      if (NOT_TABLES.has(table)) continue;
      tables.set(table, (tables.get(table) ?? 0) + 1);
    } else dynamic += 1;
  }
  return { tables, dynamic };
}

/** Antall forekomster av `evidence` i KODEN (utenfor kommentarer og utenfor strenger/maler/regex-literaler). */
export function evidenceCount(text: string, evidence: RegExp): number {
  return [...codeOnly(text).matchAll(new RegExp(evidence.source, "g"))].length;
}
