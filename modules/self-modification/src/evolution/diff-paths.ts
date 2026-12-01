import type { Constitution, EvChangeClass } from "../constitution.ts";

/**
 * WP-EV0 fix1 (A-F1): hvordan en FREMTIDIG Evolution-motor skal hente endrede stier fra git. Standard `git diff --name-only` har rename-deteksjon på og viser da kun det NYE navnet:
 * `git mv modules/policy modules/policy-x && ln -s policy-x modules/policy` gir listen [`modules/policy`, `modules/policy-x/src/...`] og skjuler at policy-kildene forsvant. Derfor:
 *
 *   git diff --no-renames --no-ext-diff --ignore-submodules=none --no-relative --raw -z <base> <head>      (= `RAW_DIFF_GIT_ARGS` + `<base> <head>`; kjør fra repo-roten)
 *
 * `--no-renames`: en omdøping er en sletting av kilden + en ny fil, så BEGGE stier er med. `--raw`: filmodusene (gammel/ny) er med. `-z`: NUL-skilte, usitert og ukodede stier (uten `-z` siterer
 * git en sti med uvanlige tegn som `"modules/caf\303\251.ts"`, som `protectionKey` avviser). Modusene `120000` (symlink) og `160000` (gitlink/submodul) er ALDRI vanlig innhold - de kan peke
 * en beskyttet sti til et ubeskyttet tre eller trekke inn ukontrollert kode - og regnes derfor som E3 uansett sti, på begge sider av endringen.
 *
 * `--ignore-submodules=none` (WP-EV0 fix2, A-N2): uten det skjuler git gitlink-endringer når `diff.ignoreSubmodules=all` står i git-konfig, eller `ignore = all` i en `.gitmodules` som allerede står i
 * basen (verifisert i test mot ekte git); `none` overstyrer begge. `--no-relative` stenger `diff.relative` (da viser git kun endringer under arbeidskatalogen), `--no-ext-diff` en ekstern diff-driver.
 * Kjør også med et rent git-miljø (`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`) der konsumenten kan.
 *
 * Ren logikk (ingen I/O, kjører ikke git): parseren og klassifiseringen under er det en konsument bruker på utdataen. Alt som ikke kan tolkes entydig er E3 (fail-closed).
 */
export const RAW_DIFF_GIT_ARGS: readonly string[] = Object.freeze(["diff", "--no-renames", "--no-ext-diff", "--ignore-submodules=none", "--no-relative", "--raw", "-z"]);

export const SPECIAL_GIT_MODES: ReadonlySet<string> = new Set(["120000", "160000"]);

export interface RawDiffEntry {
  /** Git-statusbokstav (`A`, `M`, `D`, `T`, ...). `R`/`C` skal ikke forekomme med `--no-renames`, men håndteres med to stier. */
  status: string;
  old_mode: string;
  new_mode: string;
  paths: string[];
}

export interface RawDiffParse {
  entries: RawDiffEntry[];
  /** Alle stier som er berørt (alle sider av hver oppføring), uten duplikater, i rekkefølge. */
  paths: string[];
  /** Hver oppføring der gammel eller ny modus er symlink/gitlink: `<modus>:<sti>`. */
  special_modes: string[];
}

const HEADER = /^:([0-7]{6}) ([0-7]{6}) [0-9a-f]{4,64} [0-9a-f]{4,64} ([ACDMRTUXB])(\d{0,3})$/;

/**
 * Tolker utdata fra `git diff --no-renames --raw -z` (se `RAW_DIFF_GIT_ARGS`). `null` = kan ikke tolkes (ikke-git-utdata, avkortet, ukjent form): kalleren MÅ da regne endringen som E3. Tom utdata gir en tom liste (ingen endring).
 * Med `-z` ender HVER post med NUL, også den siste stien: utdata som ikke gjør det er avkortet (avbrutt pipe, avkortet buffer) og avvises. Ellers ville `...M\0modules/polic` blitt tolket som en ekte, ubeskyttet sti (E2)
 * i stedet for `modules/policy/src/gateway.ts` (WP-EV0 fix2, A-N1).
 */
export function parseRawDiffZ(raw: string): RawDiffParse | null {
  if (typeof raw !== "string") return null;
  if (raw !== "" && !raw.endsWith("\0")) return null;
  const tokens = raw.split("\0");
  if (tokens[tokens.length - 1] === "") tokens.pop();
  const entries: RawDiffEntry[] = [];
  const special: string[] = [];
  const seen = new Set<string>();
  const paths: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const header = HEADER.exec(tokens[i] ?? "");
    if (header === null) return null;
    const status = header[3] as string;
    const pathCount = status === "R" || status === "C" ? 2 : 1;
    const entryPaths = tokens.slice(i + 1, i + 1 + pathCount);
    if (entryPaths.length !== pathCount || entryPaths.some((p) => p === "" || p.startsWith(":"))) return null;
    const entry: RawDiffEntry = { status, old_mode: header[1] as string, new_mode: header[2] as string, paths: entryPaths };
    entries.push(entry);
    for (const p of entryPaths) {
      if (!seen.has(p)) {
        seen.add(p);
        paths.push(p);
      }
      for (const mode of [entry.old_mode, entry.new_mode]) if (SPECIAL_GIT_MODES.has(mode)) special.push(`${mode}:${p}`);
    }
    i += 1 + pathCount;
  }
  return { entries, paths, special_modes: special };
}

/**
 * Klassen for en rå git-diff: E3 når utdataen ikke kan tolkes, når ingenting er endret (tom diff er aldri «trygg»), eller når en symlink/gitlink er med (gammel eller ny modus); ellers klassen
 * konstitusjonen gir for ALLE berørte stier (kilde og mål av en omdøping inkludert).
 */
export function classifyRawDiff(constitution: Pick<Constitution, "classify">, raw: string): EvChangeClass {
  const parsed = parseRawDiffZ(raw);
  if (parsed === null || parsed.special_modes.length > 0) return "E3";
  return constitution.classify(parsed.paths);
}
