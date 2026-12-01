import { describe, expect, it } from "vitest";
import { scanForSecrets } from "@jarvis/core";
import { sanitizeLedgerNote } from "../src/index.ts";

/**
 * WP-T1 fiks-1 (B-F5): eierens merknad lagres i den append-only revisjonsraden `tool.ledger_resolved`. Hemmelighetsskanneren kjørte FØR usynlige tegn ble fjernet, så en token delt av et nullbredde-tegn, en myk bindestrek, en BOM eller et retningstegn
 * ble ikke gjenkjent og ble lagret SAMMENSATT (31 av 80 kombinasjoner i reviewer B sin probe; revisjonen kan ikke renses i ettertid). Nå normaliseres teksten FØR skanning. Fixturene settes sammen ved kjøring (ingen ekte-lignende literaler i kilden).
 */
const j = (...parts: string[]): string => parts.join("");
const TOKENS: Record<string, string> = {
  anthropic: j("sk-", "ant-", "api03-", "A".repeat(40)),
  github: j("gh", "p_", "B".repeat(36)),
  aws: j("AK", "IA", "C".repeat(16)),
  bearer: j("Bear", "er ", "D".repeat(30)),
  jwt: j("ey", "J", "a".repeat(12), ".", "ey", "J", "b".repeat(12), ".", "c".repeat(12)),
  stripe: j("sk_", "live_", "E".repeat(24)),
  slack: j("xo", "xb-", "123456789012-", "F".repeat(20)),
  telegram: j("123456789", ":", "G".repeat(35)),
  named: j("API_", "KEY=", "H".repeat(20)),
  urlpw: j("postgres://user:", "p".repeat(12), "@db/x")
};
/** Usynlige/formaterende tegn (Cf og Default_Ignorable utenfor Cf) og kontrolltegn - bygget av kodepunkter. */
const cp = (n: number): string => String.fromCodePoint(n);
const INVISIBLE: Record<string, string> = {
  zwsp: cp(0x200b), zwj: cp(0x200d), zwnj: cp(0x200c), softhyphen: cp(0x00ad), bom: cp(0xfeff), bidi_rlo: cp(0x202e), bidi_lri: cp(0x2066), word_joiner: cp(0x2060),
  hangul_filler: cp(0x3164), hangul_choseong_filler: cp(0x115f), halfwidth_hangul_filler: cp(0xffa0), variation_selector: cp(0xfe0f), mongolian_vs: cp(0x180b), tag_char: cp(0xe0041), combining_grapheme_joiner: cp(0x034f)
};
const CONTROL: Record<string, string> = { newline: "\n", tab: "\t", nul: cp(0), cr: "\r", line_sep: cp(0x2028), esc: cp(0x1b), del: cp(0x7f), c1: cp(0x85) };

/** Den sentrale, lange kjernen av tokenet (alt etter første tegn etter prefikset): overlever den i utdata, er hemmeligheten lagret. */
const core = (name: string, tok: string): string => {
  if (name === "bearer") return tok.slice(7);
  if (name === "named") return tok.slice(8);
  if (name === "urlpw") return tok.slice(15, 27);
  return tok.slice(Math.max(6, Math.floor(tok.length / 3)));
};
const splitAt = (name: string, tok: string): number => (name === "bearer" ? 7 + 10 : name === "urlpw" ? 15 + 6 : Math.floor(tok.length / 2));

describe("B-F5: tokens delt av usynlige tegn lagres aldri sammensatt", () => {
  it("baseline: uforvrengte tokens redigeres (ingen kjerne i utdata)", () => {
    for (const [name, tok] of Object.entries(TOKENS)) {
      const out = sanitizeLedgerNote(`sjekket hos leverandør: ${tok} var med`) ?? "";
      expect(out.includes(core(name, tok)), `${name}: ${out}`).toBe(false);
      expect(out).toContain("[REDACTED:");
    }
  });

  it("ALLE kombinasjoner av token x usynlig tegn x posisjon (midt i, rett etter første tegn, rett før siste) gir ingen lekkasje - før fiks: 31 av 80 (midt i) lekket", () => {
    const leaks: string[] = [];
    for (const [iname, ch] of Object.entries(INVISIBLE)) {
      for (const [tname, tok] of Object.entries(TOKENS)) {
        const mid = splitAt(tname, tok);
        for (const pos of [mid, mid + 3, tok.length - 4]) {
          const split = tok.slice(0, pos) + ch + tok.slice(pos);
          const out = sanitizeLedgerNote(`sjekket: ${split} ferdig`) ?? "";
          if (out.includes(core(tname, tok))) leaks.push(`${tname}+${iname}@${pos}`);
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  it("tegnet kan gjentas (flere usynlige tegn på rad og spredt over hele tokenet): fortsatt ingen lekkasje", () => {
    for (const [tname, tok] of Object.entries(TOKENS)) {
      const spread = [...tok].map((c, i) => (i % 3 === 0 ? c + INVISIBLE["zwsp"] + INVISIBLE["softhyphen"] : c)).join("");
      const out = sanitizeLedgerNote(`x ${spread} y`) ?? "";
      expect(out.includes(core(tname, tok)), tname).toBe(false);
    }
  });

  it("kontrolltegn og linjeskift MIDT i tokenet gir aldri en sammensatt token i utdata (de blir mellomrom, som før)", () => {
    for (const [cname, ch] of Object.entries(CONTROL)) {
      for (const [tname, tok] of Object.entries(TOKENS)) {
        const split = tok.slice(0, splitAt(tname, tok)) + ch + tok.slice(splitAt(tname, tok));
        const out = sanitizeLedgerNote(`sjekket: ${split} ferdig`) ?? "";
        expect(out.includes(core(tname, tok)), `${tname}+${cname}`).toBe(false);
        // Ingen kontrolltegn overlever i utdata.
        // eslint-disable-next-line no-control-regex
        expect(/[\u0000-\u001f\u007f-\u009f]/.test(out), `${tname}+${cname} kontrolltegn`).toBe(false);
      }
    }
  });

  it("utdata er et FIKSPUNKT av skanneren og uten usynlige tegn: en ny skanning/normalisering endrer ingenting", () => {
    for (const [iname, ch] of Object.entries(INVISIBLE)) {
      for (const [tname, tok] of Object.entries(TOKENS)) {
        const out = sanitizeLedgerNote(`a ${tok.slice(0, 8)}${ch}${tok.slice(8)} b ${ch}`) ?? "";
        expect(sanitizeLedgerNote(out), `${tname}+${iname}`).toBe(out === "" ? null : out);
        expect([...out].some((c) => Object.values(INVISIBLE).includes(c)), `${tname}+${iname} usynlig tegn i utdata`).toBe(false);
      }
    }
  });

  it("FIKSPUNKT også der ÉN skanning ikke er nok: en kortnummer-verdi blir først ETTER redigeringen lang nok til å være en `NAVN=verdi`-hemmelighet, så teksten skannes en gang til", () => {
    for (const label of [j("API_", "KEY="), j("SECR", "ET: "), j("TOK", "EN=")]) {
      const text = `${label}-${j("4111 1111 ", "1111 1111")}`;
      const once = scanForSecrets(text).text;
      // Bevis for at én skanning IKKE er et fikspunkt her (`-[REDACTED:card_number]` er lang nok til å matche `NAVN=verdi` i neste omgang).
      expect(scanForSecrets(once).text, `${label}: én skanning er ikke nok`).not.toBe(once);
      const stored = sanitizeLedgerNote(text) ?? "";
      expect(stored, label).not.toContain("4111");
      expect(scanForSecrets(stored).text, `${label}: det som lagres er et fikspunkt`).toBe(stored);
      expect(scanForSecrets(stored).findings, label).toEqual([]);
    }
  });

  it("vanlig tekst er uendret i innhold: mellomrom kollapses, kuttes på kodepunkt-grense (200) med ellipse, tom/blank gir null, ensomme surrogater blir «?»", () => {
    expect(sanitizeLedgerNote("Sjekket i leverandørportalen, ingenting sendt")).toBe("Sjekket i leverandørportalen, ingenting sendt");
    expect(sanitizeLedgerNote("  a   b \n\n c  ")).toBe("a b c");
    expect(sanitizeLedgerNote(undefined)).toBeNull();
    expect(sanitizeLedgerNote(`${INVISIBLE["zwsp"]}${INVISIBLE["bom"]} \n `)).toBeNull();
    expect(sanitizeLedgerNote(`ab${String.fromCharCode(0xd800)}cd`)).toBe("ab?cd");
    const long = sanitizeLedgerNote(`${"\u{1f600}".repeat(300)}`) ?? "";
    expect([...long]).toHaveLength(200);
    expect(long.endsWith("…")).toBe(true);
    expect(/\p{Cs}/u.test(long)).toBe(false);
  });

  it("ingen katastrofal backtracking på 4096-tegns patologiske merknader (hver under 2 s)", () => {
    const cases: Array<[string, string]> = [
      ["a.a.a", "a.".repeat(2048)], ["a-a-a", "a-".repeat(2048)], ["KEY-run", `${"A_".repeat(2000)}KEY`], ["colon-run", "x:".repeat(2048)],
      ["bearer-run", `Bearer ${"a".repeat(4000)}`], ["digits", "1 ".repeat(2048)], ["slash-scheme", `${"a".repeat(30)}://${":".repeat(4000)}`], ["spoken", `passord ${"er ".repeat(1300)}`],
      ["zwsp-run", `${INVISIBLE["zwsp"]}`.repeat(4096)], ["zwsp-between", [...("a".repeat(2000))].join(INVISIBLE["zwsp"]!)]
    ];
    for (const [name, text] of cases) {
      const t0 = Date.now();
      sanitizeLedgerNote(text);
      expect(Date.now() - t0, name).toBeLessThan(2_000);
    }
  });
});
