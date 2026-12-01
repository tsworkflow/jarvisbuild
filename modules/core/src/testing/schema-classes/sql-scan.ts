/**
 * WP-MC8a (HF3 MC-8 del a): minimal SQL-skanner for migrasjonsfilene.
 *
 * Skanneren gjør kun det klassifiseringslinten trenger: finne kommentarer (direktiver), blanke ut literal-innhold (slik at et `CREATE TABLE`
 * i en streng aldri regnes som DDL), dele i setninger og finne `CREATE/DROP TABLE`. Den er IKKE en SQL-parser. Alt den ikke kan avgjøre
 * (dynamisk DDL i `EXECUTE`, `RENAME`, visninger, ikke-public skjema) rapporteres eksplisitt som `unsupported`/`dynamic` i stedet for å
 * hoppes over stille - katalogsjekken mot en migrert database er alltid den endelige sannheten.
 */

export interface SqlComment {
  readonly line: number;
  /** Teksten etter `--` (uten ledende `--`). */
  readonly text: string;
}

export interface DollarBlock {
  readonly tag: string;
  /** Råtekst mellom åpnende og lukkende dollar-tagg. */
  readonly body: string;
  /** Indeks i kildeteksten (og i `code`) der åpnende tagg starter. */
  readonly start: number;
  readonly end: number;
  readonly line: number;
}

export interface SqlScan {
  /** Kilden med kommentarer og literal-innhold blanket ut (samme lengde og samme linjeskift som kilden). */
  readonly code: string;
  readonly comments: readonly SqlComment[];
  readonly dollarBlocks: readonly DollarBlock[];
}

export class SqlScanError extends Error {
  constructor(
    readonly kind: "unterminated_string" | "unterminated_comment" | "unterminated_dollar_quote" | "unterminated_identifier",
    readonly line: number
  ) {
    super(`sql_scan_${kind}:linje ${line}`);
    this.name = "SqlScanError";
  }
}

const IDENT_CHAR = /[A-Za-z0-9_$\u0080-￿]/;
const DOLLAR_TAG = /^\$([A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/;

/** Erstatter `;` inni et sitert navn i den blankede koden (samme lengde): navnet er uansett ikke støttet (sitert), men setningen skal ikke deles der. */
const SEMICOLON_IN_IDENTIFIER = String.fromCharCode(31);

function blank(segment: string): string {
  return segment.replace(/[^\n]/g, " ");
}

function newlines(segment: string): number {
  let n = 0;
  for (const ch of segment) if (ch === "\n") n += 1;
  return n;
}

export function scanSql(sql: string): SqlScan {
  const out: string[] = [];
  const comments: SqlComment[] = [];
  const dollarBlocks: DollarBlock[] = [];
  const n = sql.length;
  let i = 0;
  let line = 1;
  while (i < n) {
    const ch = sql[i] as string;
    const next = sql[i + 1];
    if (ch === "-" && next === "-") {
      let j = i;
      while (j < n && sql[j] !== "\n") j += 1;
      comments.push({ line, text: sql.slice(i + 2, j) });
      out.push(" ".repeat(j - i));
      i = j;
      continue;
    }
    if (ch === "/" && next === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (sql[j] === "/" && sql[j + 1] === "*") {
          depth += 1;
          j += 2;
        } else if (sql[j] === "*" && sql[j + 1] === "/") {
          depth -= 1;
          j += 2;
        } else {
          j += 1;
        }
      }
      if (depth > 0) throw new SqlScanError("unterminated_comment", line);
      const seg = sql.slice(i, j);
      out.push(blank(seg));
      line += newlines(seg);
      i = j;
      continue;
    }
    if (ch === "'") {
      // E'...' tillater backslash-escapes; vanlige strenger bruker kun '' som escape.
      const prev = sql[i - 1];
      const beforePrev = sql[i - 2];
      const escapeString = (prev === "E" || prev === "e") && (beforePrev === undefined || !IDENT_CHAR.test(beforePrev));
      let j = i + 1;
      let closed = false;
      while (j < n) {
        const c = sql[j] as string;
        if (escapeString && c === "\\") {
          j += 2;
          continue;
        }
        if (c === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          closed = true;
          break;
        }
        j += 1;
      }
      if (!closed) throw new SqlScanError("unterminated_string", line);
      const seg = sql.slice(i + 1, j);
      out.push("'", blank(seg), "'");
      line += newlines(seg);
      i = j + 1;
      continue;
    }
    if (ch === '"') {
      // Sitert identifikator: beholdes synlig (navnet kan være en tabell), men kommentartegn inni den tolkes ikke, og `;` inni den er IKKE en setningsavslutning
      // (byttes mot et lengdebevarende tegn så `splitStatements` ikke deler `CREATE TABLE "a;b" (...)`).
      let j = i + 1;
      let closed = false;
      while (j < n) {
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') {
            j += 2;
            continue;
          }
          closed = true;
          break;
        }
        j += 1;
      }
      if (!closed) throw new SqlScanError("unterminated_identifier", line);
      out.push(sql.slice(i, j + 1).replace(/;/g, SEMICOLON_IN_IDENTIFIER));
      line += newlines(sql.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    if (ch === "$") {
      const prev = sql[i - 1];
      const m = prev !== undefined && IDENT_CHAR.test(prev) ? null : DOLLAR_TAG.exec(sql.slice(i, i + 80));
      if (m !== null) {
        const open = m[0];
        const closeAt = sql.indexOf(open, i + open.length);
        if (closeAt === -1) throw new SqlScanError("unterminated_dollar_quote", line);
        const body = sql.slice(i + open.length, closeAt);
        dollarBlocks.push({ tag: m[1] ?? "", body, start: i, end: closeAt + open.length, line });
        out.push(open, blank(body), open);
        line += newlines(body);
        i = closeAt + open.length;
        continue;
      }
    }
    if (ch === "\n") line += 1;
    out.push(ch);
    i += 1;
  }
  return { code: out.join(""), comments, dollarBlocks };
}

export interface SqlStatement {
  /** Setningen med kommentarer/literaler blanket ut (ingen avsluttende `;`). */
  readonly text: string;
  readonly start: number;
  readonly line: number;
}

/** Deler den blankede koden på `;`. Dollar-siterte kropper er blanket, så `;` inni funksjons-/DO-kropper deler ikke. */
export function splitStatements(scan: SqlScan): SqlStatement[] {
  const statements: SqlStatement[] = [];
  let startIdx = 0;
  let line = 1;
  let stmtLine = 1;
  const code = scan.code;
  const push = (end: number): void => {
    const text = code.slice(startIdx, end);
    if (text.trim() !== "") {
      const lead = text.length - text.trimStart().length;
      statements.push({ text: text.trim(), start: startIdx + lead, line: stmtLine + newlines(text.slice(0, lead)) });
    }
  };
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === "\n") line += 1;
    if (ch === ";") {
      push(i);
      startIdx = i + 1;
      stmtLine = line;
    }
  }
  push(code.length);
  return statements;
}

export interface TableName {
  /** Skjemanavn slik det står (null hvis ikke oppgitt). */
  readonly schema: string | null;
  /** Tabellnavn; ukvotert navn er foldet til små bokstaver (som Postgres). */
  readonly name: string;
  readonly quoted: boolean;
}

// Ikke-ASCII-bokstaver er lovlige i et ukvotert navn i Postgres (`CREATE TABLE tåble`): uten dem kuttes navnet ved første ikke-ASCII-tegn og feil tabell føres opp.
/** Tegn over ASCII (U+0080 til U+FFFF) som innhold i en regex-klasse; bygd i kode (en bokstavelig u-escape i kildefilen er skjør å skrive/lese). */
const HIGH_CHARS = String.raw`\x80-` + String.fromCharCode(0xffff);
const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_${HIGH_CHARS}][A-Za-z0-9_$${HIGH_CHARS}]*)`;
const QUALIFIED = String.raw`${IDENT}(?:\s*\.\s*${IDENT})?`;
const NON_ASCII = new RegExp(`[${HIGH_CHARS}]`);

/** Et ukvotert navn med ikke-ASCII-tegn regnes som `quoted`: Postgres' foldingregler for slike tegn avhenger av kodingen, og klassifiseringen støtter kun snake_case i ASCII. */
export function parseTableName(raw: string): TableName {
  const parts: Array<{ text: string; quoted: boolean }> = [];
  const re = new RegExp(IDENT, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const token = m[0];
    if (token.startsWith('"')) parts.push({ text: token.slice(1, -1).replace(/""/g, '"'), quoted: true });
    else parts.push({ text: NON_ASCII.test(token) ? token : token.toLowerCase(), quoted: NON_ASCII.test(token) });
  }
  const last = parts[parts.length - 1];
  const first = parts.length > 1 ? parts[0] : undefined;
  if (last === undefined) return { schema: null, name: raw.trim(), quoted: false };
  return { schema: first?.text ?? null, name: last.text, quoted: parts.some((p) => p.quoted) };
}

export type TableEvent =
  | { readonly op: "create"; readonly table: TableName; readonly line: number; readonly temporary: boolean; readonly viaDo: boolean }
  | { readonly op: "drop"; readonly table: TableName; readonly line: number; readonly viaDo: boolean };

export interface UnsupportedDdl {
  readonly line: number;
  readonly what: string;
}

export interface DefinerFunction {
  /** Rutinenavn uten argumenter (små bokstaver). */
  readonly name: string;
  readonly line: number;
  /**
   * Kanonisk signatur (`navn(type,type)`, små bokstaver, uten argumentnavn/modus/default, vanlige aliaser normalisert: `int` -> `integer`), eller null hvis setningen ikke har en
   * argumentliste (`ALTER FUNCTION f SECURITY DEFINER`): da sammenlignes kun navnet.
   */
  readonly signature: string | null;
  /** Rutinen er gjort DEFINER av en `ALTER FUNCTION/PROCEDURE/ROUTINE ... SECURITY DEFINER` (ikke opprettet i denne setningen). */
  readonly viaAlter: boolean;
}

export interface SqlAnalysis {
  readonly events: TableEvent[];
  readonly unsupported: UnsupportedDdl[];
  /** `CREATE TABLE` skjult i en streng i en DO-blokk (EXECUTE): kan ikke klassifiseres statisk. */
  readonly dynamicCreates: number[];
  readonly definerFunctions: DefinerFunction[];
  readonly comments: readonly SqlComment[];
}

const CREATE_TABLE = new RegExp(String.raw`^create\s+(?:(?:global\s+|local\s+)?(temp|temporary)\s+|unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(${QUALIFIED})`, "i");
const DROP_TABLE = /^drop\s+table\s+(?:if\s+exists\s+)?([\s\S]+?)(?:\s+(?:cascade|restrict))?$/i;
const CREATE_FUNCTION = new RegExp(String.raw`^create\s+(?:or\s+replace\s+)?(?:function|procedure)\s+(${QUALIFIED})\s*\(`, "i");
const ALTER_ROUTINE = new RegExp(String.raw`^alter\s+(?:function|procedure|routine)\s+(${QUALIFIED})\s*(\()?`, "i");
const SECURITY_DEFINER = /\bsecurity\s+definer\b/i;
const RENAME_TABLE = new RegExp(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${QUALIFIED}\s*\*?\s+rename\s+to\s+`, "i");
const SET_SCHEMA = new RegExp(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${QUALIFIED}\s*\*?\s+set\s+schema\s+`, "i");
const DYNAMIC_CREATE = /create\s+(?:(?:unlogged|temp|temporary|global|local)\s+)*table/gi;

/**
 * Gjør en DO-kropp lesbar for den dynamiske CREATE TABLE-sjekken: escape-sekvenser i en E-streng (`\n`, `\t`, `\x20`, `\040`, ` `) blir tegnet de står for, og bokstaver som
 * limes med `||` (`'CREATE ' || 'TABLE x'`) blir én tekst. Dette fanger de vanlige formene; bygd/obfuskert SQL (`chr()`, format-argumenter) kan bare katalogsjekken finne.
 */
export function decodeDynamicSql(raw: string): string {
  return raw
    .replace(/\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|([0-7]{1,3})|([nrtfbv]))/g, (_m, hex?: string, u4?: string, u8?: string, oct?: string, named?: string) => {
      if (named !== undefined) return " ";
      const code = hex !== undefined ? parseInt(hex, 16) : u4 !== undefined ? parseInt(u4, 16) : u8 !== undefined ? parseInt(u8, 16) : parseInt(oct ?? "0", 8);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    })
    .replace(/'\s*\|\|\s*[Ee]?'/g, "");
}

const TYPE_ALIASES: Readonly<Record<string, string>> = {
  int: "integer",
  int4: "integer",
  serial: "integer",
  serial4: "integer",
  int2: "smallint",
  smallserial: "smallint",
  serial2: "smallint",
  int8: "bigint",
  bigserial: "bigint",
  serial8: "bigint",
  bool: "boolean",
  float8: "double precision",
  float4: "real",
  float: "double precision",
  decimal: "numeric",
  varchar: "character varying",
  char: "character",
  bpchar: "character",
  timestamp: "timestamp without time zone",
  timestamptz: "timestamp with time zone",
  time: "time without time zone",
  timetz: "time with time zone"
};
/** Typer som består av flere ord (et argument som starter slik har INGEN argumentnavn foran typen). */
const MULTI_WORD_TYPE = /^(?:double precision|character varying|character|timestamp|time|bit varying|interval|national character)\b/;

/** `a text DEFAULT 'x'` -> `text`; `IN b int4` -> `integer`; `c varchar(10)[]` -> `character varying[]`; `OUT`-argumenter er ikke en del av identiteten. */
function argumentType(arg: string): string | null {
  let a = arg.trim();
  let depth = 0;
  for (let i = 0; i < a.length; i += 1) {
    const ch = a[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth -= 1;
    else if (depth === 0 && (ch === "=" || /^\s+default\s/i.test(a.slice(i)))) {
      a = a.slice(0, i).trim();
      break;
    }
  }
  const mode = /^(in|out|inout|variadic)\s+/i.exec(a);
  if (mode !== null) a = a.slice(mode[0].length);
  if ((mode?.[1] ?? "").toLowerCase() === "out") return null;
  a = a.replace(/\([^()]*\)/g, "").replace(/\s+/g, " ").trim();
  const tokens = a.split(" ");
  let type = tokens.length === 1 || MULTI_WORD_TYPE.test(a.toLowerCase()) ? a : tokens.slice(1).join(" ");
  type = type.toLowerCase().replace(/^(?:public|pg_catalog)\./, "").replace(/\s*\[\s*\d*\s*\]/g, "[]");
  const dims = /(?:\[\])*$/.exec(type)?.[0] ?? "";
  let base = type.slice(0, type.length - dims.length).trim();
  base = TYPE_ALIASES[base] ?? base;
  if ((mode?.[1] ?? "").toLowerCase() === "variadic" && dims === "") return `${base}[]`;
  return `${base}${dims}`;
}

/** Skiller en argumentliste (teksten etter åpnende parentes, opp til den matchende lukkende) i toppnivå-argumenter, og normaliserer hver til en type. */
function parseRoutineArguments(afterOpenParen: string): string[] | null {
  let depth = 1;
  let end = -1;
  for (let i = 0; i < afterOpenParen.length; i += 1) {
    const ch = afterOpenParen[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;
  const list = afterOpenParen.slice(0, end);
  const parts: string[] = [];
  let level = 0;
  let last = 0;
  for (let i = 0; i < list.length; i += 1) {
    const ch = list[i];
    if (ch === "(" || ch === "[") level += 1;
    else if (ch === ")" || ch === "]") level -= 1;
    else if (ch === "," && level === 0) {
      parts.push(list.slice(last, i));
      last = i + 1;
    }
  }
  parts.push(list.slice(last));
  return parts.filter((p) => p.trim() !== "").map(argumentType).filter((t): t is string => t !== null);
}

const signatureOf = (name: string, types: readonly string[] | null): string | null => (types === null ? null : `${name}(${types.join(",")})`);

function analyseStatement(stmt: SqlStatement, viaDo: boolean, into: SqlAnalysis, lineOffset: number): void {
  const text = stmt.text;
  const line = stmt.line + lineOffset;
  const create = CREATE_TABLE.exec(text);
  if (create !== null) {
    const table = parseTableName(create[2] as string);
    const rest = text.slice(create[0].length);
    if (/^\s*(?:\([^)]*\)\s*)?partition\s+of\b/i.test(rest) || /^\s*partition\s+of\b/i.test(rest)) {
      into.unsupported.push({ line, what: `CREATE TABLE ${table.name} ... PARTITION OF (partisjoner støttes ikke av klassifiseringen)` });
    }
    into.events.push({ op: "create", table, line, temporary: create[1] !== undefined, viaDo });
    return;
  }
  const drop = DROP_TABLE.exec(text);
  if (drop !== null) {
    for (const part of (drop[1] as string).split(",")) {
      if (part.trim() !== "") into.events.push({ op: "drop", table: parseTableName(part.trim()), line, viaDo });
    }
    return;
  }
  if (RENAME_TABLE.test(text)) {
    into.unsupported.push({ line, what: "ALTER TABLE ... RENAME TO (gi ny tabell + kopi + DROP i stedet; klassifiseringen sporer ikke omdøping)" });
    return;
  }
  if (SET_SCHEMA.test(text)) {
    into.unsupported.push({ line, what: "ALTER TABLE ... SET SCHEMA (kun skjemaet `public` støttes)" });
    return;
  }
  if (/^create\s+(?:or\s+replace\s+)?(?:(?:global\s+|local\s+)?(?:temp|temporary)\s+)?(?:recursive\s+)?(?:materialized\s+)?view\b/i.test(text)) {
    into.unsupported.push({ line, what: "CREATE VIEW/MATERIALIZED VIEW (en visning eid av en superbruker omgår RLS; ingen klasse finnes for visninger)" });
    return;
  }
  if (/^create\s+foreign\s+table\b/i.test(text)) {
    into.unsupported.push({ line, what: "CREATE FOREIGN TABLE (støttes ikke av klassifiseringen)" });
    return;
  }
  if (/^create\s+schema\b/i.test(text)) {
    into.unsupported.push({ line, what: "CREATE SCHEMA (kun skjemaet `public` støttes av klassifiseringen)" });
    return;
  }
  // SECURITY DEFINER-rutiner: `CREATE [OR REPLACE] FUNCTION|PROCEDURE ... SECURITY DEFINER` og `ALTER FUNCTION|PROCEDURE|ROUTINE ... SECURITY DEFINER` (gjør en eksisterende rutine DEFINER).
  const fn = CREATE_FUNCTION.exec(text);
  if (fn !== null && SECURITY_DEFINER.test(text)) {
    const name = parseTableName(fn[1] as string).name;
    into.definerFunctions.push({ name, line, signature: signatureOf(name, parseRoutineArguments(text.slice(fn[0].length))), viaAlter: false });
    return;
  }
  const alter = ALTER_ROUTINE.exec(text);
  if (alter !== null && SECURITY_DEFINER.test(text)) {
    const name = parseTableName(alter[1] as string).name;
    into.definerFunctions.push({ name, line, signature: alter[2] === undefined ? null : signatureOf(name, parseRoutineArguments(text.slice(alter[0].length))), viaAlter: true });
  }
}

/** Analyserer én migrasjonsfil: tabellhendelser (også i DO-blokker), ustøttet DDL, dynamisk `CREATE TABLE` og DEFINER-funksjoner. */
export function analyseSql(sql: string): SqlAnalysis {
  const scan = scanSql(sql);
  const result: SqlAnalysis = { events: [], unsupported: [], dynamicCreates: [], definerFunctions: [], comments: scan.comments };
  for (const stmt of splitStatements(scan)) {
    analyseStatement(stmt, false, result, 0);
    if (/^do\b/i.test(stmt.text)) {
      for (const block of scan.dollarBlocks) {
        if (block.start < stmt.start || block.end > stmt.start + stmt.text.length + 1) continue;
        const inner = scanSql(block.body);
        const innerStatements = splitStatements(inner);
        let staticCreates = 0;
        for (const innerStmt of innerStatements) {
          // PL/pgSQL-setninger kan stå etter `BEGIN`/`THEN`/`LOOP`: fjern et ledende blokkstartord før DDL-gjenkjenning.
          const cleaned: SqlStatement = { ...innerStmt, text: innerStmt.text.replace(/^(?:declare\b[\s\S]*?)?begin\s+/i, "").replace(/^(?:then|loop|else)\s+/i, "") };
          const before = result.events.length;
          analyseStatement(cleaned, true, result, block.line - 1);
          if (result.events.length > before && result.events[result.events.length - 1]?.op === "create") staticCreates += 1;
        }
        const rawWithoutComments = block.body.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
        const rawCount = (decodeDynamicSql(rawWithoutComments).match(DYNAMIC_CREATE) ?? []).length;
        if (rawCount > staticCreates) result.dynamicCreates.push(block.line);
      }
    }
  }
  return result;
}
