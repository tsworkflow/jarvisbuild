import { describe, expect, it } from "vitest";
import { classifyKey } from "../src/services/secret-scan-keys.ts";
import { scanStructuredForSecrets } from "../src/services/secret-scan-structured.ts";
import { scanForSecrets } from "../src/services/secret-scan.ts";
import { body, insertAt, tok } from "./support/secret-fixtures.ts";

/**
 * WP-SEC2 fiks-runde 2, skanner-kjernen (delta-review: N1/N2 bevarte treff og dokumenterte grenser, N3, N4, N8, N9, N11). ALLE verdier bygges sammensatt ved kjøring (`secret-fixtures.ts`): ingen ekte-lignende nøkler i kildefilene,
 * og ingen `\u`-escapes (kodepunkter via `String.fromCodePoint`). Skaleringen (N1/N2) bevises i `wpsec2-fix2-scaling.test.ts`.
 */
const cp = (n: number): string => String.fromCodePoint(n);
const J = (...parts: string[]): string => parts.join("");
const marker = (kind: string): string => `[REDACTED:${kind}]`;
const unchanged = (text: string): void => expect(scanForSecrets(text), JSON.stringify(text)).toEqual({ text, findings: [] });
/** `n` tegn av tegnklassen foran tokenet, sist en bindestrek (så `\b` foran tokenet er oppfylt): `aaa…a-`. */
const glue = (n: number): string => `${"a".repeat(n - 1)}-`;
const hex = (n: number, seed = 1): string => {
  let s = "";
  let x = Math.imul(seed, 2654435761) >>> 0;
  while (s.length < n) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    s += (x >>> 8).toString(16).padStart(6, "0");
  }
  return s.slice(0, n);
};

describe("N1: lookbehind/tak i de to reglene som var kvadratiske - bevarte treff og dokumenterte grenser", () => {
  it("jwt: et JWT rett etter 1-100 tegn av tegnklassen (`<n tegn>-eyJ…`) fanges fortsatt (ingen omgåelse via et langt prefiks)", () => {
    const jwt = tok.jwt();
    for (const n of [1, 10, 22, 23, 24, 25, 40, 100]) expect(scanForSecrets(`x ${glue(n)}${jwt} y`).findings, `prefiks på ${n} tegn`).toEqual([{ kind: "jwt", count: 1 }]);
  });

  it("jwt: header-segmentet er begrenset til 1024 tegn (kjent grense): 1024 fanges, 1025 (x5c-lignende hode) fanges ikke av regexen", () => {
    const rest = `.${J("ey", "J")}${body(20, 2)}.${body(43, 3)}`;
    const at = (header: number): string => `${J("ey", "J")}${body(header, 1)}${rest}`;
    expect(scanForSecrets(`x ${at(1024)} y`).findings).toEqual([{ kind: "jwt", count: 1 }]);
    unchanged(`x ${at(1025)} y`);
  });

  it("jwt: minste gyldige struktur (8+8+8 tegn) fanges i kontinuerlig form og i alle klemte former (blank/linjeskift mellom hvert tegn, delt i tre); 7 tegn i hvert segment fanges ikke", () => {
    const min = `${J("ey", "J")}a1B2c3D4.${J("ey", "J")}e5F6g7H8.i9J0k1L2`;
    const short = `${J("ey", "J")}a1B2c3D.${J("ey", "J")}e5F6g7H.i9J0k1L`;
    const shapes: Array<[string, (s: string) => string]> = [
      ["kontinuerlig", (s) => s], ["blank mellom hvert tegn", (s) => [...s].join(" ")], ["linjeskift mellom hvert tegn", (s) => [...s].join("\n")], ["delt i tre", (s) => `${s.slice(0, 10)} ${s.slice(10, 22)}\n${s.slice(22)}`],
      ["delt rett etter hver punktum", (s) => s.replaceAll(".", ". ")], ["delt rett før hver punktum", (s) => s.replaceAll(".", " .")]
    ];
    // (teksten ender rett etter tokenet: et etterfølgende « z» ville i klemt visning henge seg på signaturen og skjult grensen på nøyaktig 8 signaturtegn)
    for (const [label, shape] of shapes) {
      expect(scanForSecrets(`a ${shape(min)}`).findings, `min ${label}`).toEqual([{ kind: "jwt", count: 1 }]);
      expect(scanForSecrets(`a ${shape(short)}`).findings, `7 tegn ${label}`).toEqual([]);
    }
  });

  it("klemt jwt (N2-forhåndssjekkene): en lang flom av `e y J` foran et ekte, delt JWT skjuler ikke det ekte, og flommen alene gir ingen funn", () => {
    const flood = "e y J\n".repeat(400);
    unchanged(flood);
    const real = tok.jwt();
    const spaced = `${real.slice(0, 12)} ${real.slice(12, 40)}\n${real.slice(40)}`;
    const out = scanForSecrets(`${flood}${spaced}\nslutt`).text;
    expect(out).not.toContain(real.slice(60, 90));
    expect(out.endsWith("\nslutt")).toBe(true);
  });

  it("klemt visning (forhåndssjekk a): en blank-rekke NÆR `max`-grensen (`sk-` + 380 tegn + blank + 6 tegn, max er 400) gir et token redigert HELT, hale inkludert; en blank utenfor rekkevidde gir ingen utvidelse", () => {
    const head = body(380, 3);
    const tail = body(6, 5);
    expect(scanForSecrets(`x ${J("sk", "-")}${head} ${tail} y`).text).toBe(`x ${marker("openai_key")} y`);
    // blanken ligger utenfor rekkevidden (kropp 380, så en lang løper uten blanke igjen til neste blank): det ordinære mønsteret redigerer den sammenhengende delen, og hva som står etter blanken røres ikke
    const far = `${J("sk", "-")}${body(420, 3)} ${tail}`;
    expect(scanForSecrets(`x ${far} y`).text).toBe(`x ${marker("openai_key")} ${tail} y`);
  });

  it("secret_blob: et nøkkelord etter 0-23 tegn av klassen fanges (`webhook_signing_hmac_secret <blob>`); 24 eller flere limte tegn foran er en KJENT GRENSE (regelen gir ikke treff)", () => {
    const blob = body(44, 5);
    for (const n of [0, 1, 10, 21, 23]) expect(scanForSecrets(`x ${"a".repeat(n)}token er ${blob} y`).findings, `${n} tegn foran`).toEqual([{ kind: "secret_blob", count: 1 }]);
    expect(scanForSecrets(`x webhook_signing_hmac_secret ${blob} y`).findings).toEqual([{ kind: "secret_blob", count: 1 }]);
    for (const n of [24, 25, 60]) expect(scanForSecrets(`x ${"a".repeat(n)}token er ${blob} y`).findings, `${n} tegn foran (kjent grense)`).toEqual([]);
    // `NAVN: verdi`-reglene dekker en lang navnekjede fortsatt (kolon/likhetstegn): grensen gjelder bare den kontekstfrie «nøkkelord + blob»-formen
    expect(scanForSecrets(`${"a".repeat(30)}_secret: ${blob}`).text).toContain(marker("named_secret"));
  });
});

describe("N3: `{\"token\":\"Basic <b64>\"}` er en hemmelighet (en credential med skjema), ikke prosa", () => {
  const credential = body(24, 2);
  it("i JSON-tekst: Basic/Bearer/Token/ApiKey under token, access_token, auth_token, refresh_token redigeres", () => {
    for (const key of ["token", "access_token", "auth_token", "refresh_token", "accessToken"]) {
      for (const scheme of ["Basic", "Bearer", "Token", "ApiKey", "Digest"]) {
        const text = JSON.stringify({ [key]: `${scheme} ${credential}` });
        const out = scanForSecrets(text);
        expect(out.text, text).not.toContain(credential);
        expect(out.findings.length, text).toBeGreaterThan(0);
      }
    }
  });
  it("strukturert (objekt): samme regel", () => {
    for (const key of ["token", "access_token", "auth_token"]) {
      const r = scanStructuredForSecrets({ [key]: `Basic ${credential}`, melding: "ok" });
      expect(JSON.stringify(r.value), key).not.toContain(credential);
      expect((r.value as Record<string, string>)["melding"]).toBe("ok");
    }
  });
  it("men LLM-strømbiter og prosa under `token` (uten skjema) røres fortsatt ikke, og plassholdere under skjema heller ikke", () => {
    for (const text of ['{"token":" world"}', '{"token":"Hello world"}', '{"token":" the"}', '{"token":"Basic <token>"}', '{"access_token":"Bearer ${TOKEN}"}', '{"token":"Bearer ..."}']) unchanged(text);
  });
});

describe("N4: git-SHA-unntaket er smalt - `build key`/`git key`/`tree seed`/`digest hmac` er hemmeligheter", () => {
  const h40 = hex(40, 3);
  const h64 = hex(64, 5);
  it("hex(40/64) bak build/git/tree/rev/sha/parent + nøkkelord (key, seed, salt, hmac, signature) redigeres", () => {
    for (const [text, value] of [
      [`build key: ${h64}`, h64], [`git key: ${h40}`, h40], [`my build key is ${h64}`, h64], [`digest hmac ${h64}`, h64], [`tree seed ${h64}`, h64], [`rev salt: ${h64}`, h64], [`sha signature: ${h64}`, h64], [`parent key ${h64}`, h64],
      [`sha key = ${h40}`, h40], [`object key: ${h64}`, h64]
    ] as const) {
      const out = scanForSecrets(text);
      expect(out.text, text).not.toContain(value.slice(0, 30));
      expect(out.findings, text).toEqual([{ kind: "secret_blob", count: 1 }]);
    }
  });
  it("`commit key`, `cache key`, `etag key`, `checksum key`, `digest key` + SHA er fortsatt ikke hemmeligheter (kun ordet key)", () => {
    for (const text of [`commit key: ${h40}`, `cache key: ${h64}`, `etag key ${h40}`, `checksum key = ${h64}`, `digest key: ${h64}`, `Cache keys: ${h40}`]) unchanged(text);
    // unntaket gjelder bare `key`: `commit seed`, `cache hmac`, `digest salt` er ikke SHA-merkelapper
    for (const text of [`commit seed ${h64}`, `cache hmac ${h64}`, `digest salt: ${h64}`, `etag signature ${h40}`]) expect(scanForSecrets(text).findings, text).toEqual([{ kind: "secret_blob", count: 1 }]);
  });
  it("det godartede korpuset og en frittstående SHA er uendret (hex uten hemmelighetsord er aldri en hemmelighet)", () => {
    for (const text of [`commit ${h40}`, `Merge ${h40} into main`, `sha256:${h64}`, `trace ${h64}`, `build ${h64}`, `git rev-parse HEAD ${h40}`]) unchanged(text);
  });
});

describe("N8: ternær-unntaket gjelder bare identifikator-lignende verdier", () => {
  const pw = "Hunter2Hunter2xyz";
  it("`ok? \"password\":\"<verdi>\"` og `x ? \"api_key\": \"…\"` (også etter linjeskift) er JSON-par og redigeres", () => {
    for (const text of [`ok? "password":"${pw}"`, `x ? "password": "${pw}"`, `x ? "api_key": "${body(20)}"`, `cond\n  ? "password": "${pw}"`, `Hva er det? {"password":"${pw}"}`, `{"a":"b"} ? {"api_key":"${pw}"}`, `?{"client_secret":"${pw}"}`, `ok? "password":"correct-horse-9"`, `ok? "password":"hunter22xyz"`]) {
      const out = scanForSecrets(text);
      expect(out.text, text).not.toContain(pw);
      expect(out.text, text).not.toContain("correct-horse");
      expect(out.text, text).not.toContain("hunter22xyz");
      expect(out.findings.length, text).toBeGreaterThan(0);
    }
  });
  it("ekte ternærer med navn som begge grener (små bokstaver og understrek) er fortsatt kode, ikke hemmeligheter", () => {
    for (const text of ['const v = ok ? "api_key" : "short_lived_token";', 'x = cond\n  ? "password" : "passphrase_required";', 'const k = a ? "token" : "secret_key";']) unchanged(text);
  });
});

describe("N9: ikke-tilordnede kodepunkter, ikke-tegn, U+FFFD og spacing-merker midt i et token bryter ikke visningen", () => {
  const hidden: Array<[string, number]> = [["U+FDD0 (ikke-tegn)", 0xfdd0], ["U+FFFE (ikke-tegn)", 0xfffe], ["U+0378 (ikke tilordnet)", 0x0378], ["U+1FFFE (ikke-tegn, utenfor BMP)", 0x1fffe], ["U+FFFD (erstatningstegn)", 0xfffd], ["U+0903 (spacing-merke, Mc)", 0x0903]];
  const tokens: Array<[string, () => string, string]> = [["github", tok.github, "github_token"], ["aws", tok.aws, "aws_access_key"], ["jwt", tok.jwt, "jwt"], ["anthropic", tok.anthropic, "anthropic_key"]];
  for (const [label, code] of hidden) {
    it(`${label} midt i tokenet (og flere steder) redigerer HELE tokenet`, () => {
      for (const [name, make, kind] of tokens) {
        const t = make();
        const once = scanForSecrets(`x ${insertAt(t, 14, cp(code))} y`);
        expect(once.text, `${name} ett tegn`).toBe(`x ${marker(kind)} y`);
        const groups: string[] = [];
        for (let i = 0; i < t.length; i += 5) groups.push(t.slice(i, i + 5));
        expect(scanForSecrets(`x ${groups.join(cp(code))} y`).text, `${name} hvert 5. tegn`).toBe(`x ${marker(kind)} y`);
      }
    });
  }
  it("tekst UTEN token, men med de samme tegnene, er uendret (visningen er kun til deteksjon)", () => {
    for (const [, code] of hidden) unchanged(`Prisen er ${cp(code)}kr 12${cp(code)}00, møtet er ${cp(code)}flyttet`);
  });
});

describe("N11: `pass`, `db_pass`, `dbPass`, `serialKey` og nummererte nøkler (`password_12`, `api_key_2`) er hemmelighetsnøkler", () => {
  it("klassifisering: secret (og strong der det er et passordord), men `pass` er ikke sterk (tellere)", () => {
    for (const key of ["pass", "db_pass", "dbPass", "DB_PASS", "serialKey", "serial_key", "password_12", "password_2", "api_key_2", "secret_1", "token_3", "apiKey_12"]) expect(classifyKey(key).secret, key).toBe(true);
    for (const key of ["serialKey", "serial_key", "password_12", "api_key_2"]) expect(classifyKey(key).strong, key).toBe(true);
    for (const key of ["pass", "db_pass", "dbPass"]) expect(classifyKey(key).strong, key).toBe(false);
  });
  it("ikke hemmelige: `pass_count`, `passed`, `bypass`, `compass`, `serial_number`, `max_tokens_2`, `page_token_2`, `id_1`, `pass` som tall", () => {
    for (const key of ["pass_count", "passed", "bypass", "compass", "serial_number", "max_tokens_2", "id_1", "passes", "pass_total"]) expect(classifyKey(key).secret, key).toBe(false);
    expect(classifyKey("page_token_2").secret).toBe(false);
  });
  it("JSON-tekst: `{\"pass\":\"hunter2\"}` redigeres, mens `{\"pass\":\"ok\"}`, `{\"pass\": 3, \"fail\": 1}` og `{\"result\":\"pass\"}` ikke røres", () => {
    expect(scanForSecrets('{"pass":"hunter22"}').text).toBe(`{"pass":"${marker("named_secret")}"}`);
    expect(scanForSecrets('{"db_pass":"Sommer2026!x"}').text).toBe(`{"db_pass":"${marker("named_secret")}"}`);
    expect(scanForSecrets('{"serialKey":"ABCD-1234-EFGH-5678"}').text).toBe(`{"serialKey":"${marker("named_secret")}"}`);
    expect(scanForSecrets('{"password_12":"Sommer2026!x"}').text).toBe(`{"password_12":"${marker("named_secret")}"}`);
    for (const text of ['{"pass":"ok"}', '{"pass": 3, "fail": 1}', '{"result":"pass"}', '{"pass_count":"12345678"}', '{"passed":"yes"}']) unchanged(text);
  });
  it("strukturert: `{ db_pass: \"hunter22\" }` redigeres; `{ pass: true }` og `{ pass: 3 }` gjør ikke", () => {
    expect(JSON.stringify(scanStructuredForSecrets({ db_pass: "hunter22", note: "ok" }).value)).toBe(`{"db_pass":"${marker("named_secret")}","note":"ok"}`);
    for (const value of [{ pass: true }, { pass: 3 }, { pass: "ok" }]) expect(scanStructuredForSecrets(value).findings, JSON.stringify(value)).toEqual([]);
  });
});
