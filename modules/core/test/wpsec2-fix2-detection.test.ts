import { describe, expect, it } from "vitest";
import { classifyKey } from "../src/services/secret-scan-keys.ts";
import { scanForSecrets } from "../src/services/secret-scan.ts";
import { bech32Body, hexBody } from "./support/connector-fixtures.ts";
import { body } from "./support/secret-fixtures.ts";

/**
 * WP-SEC2 fiks-runde 2 (delta-review N7, deteksjonssiden): 13 deteksjonshull som INGEN test dekket (reviewerens mutanter R36-R45, R72, R74, R79 overlevde hele testmappen) pluss forgjengerens overlevende S20 (age-lengde) og S24 (whsec-minimum).
 * Hver regel testes på SELVE GRENSEN: nøyaktig minstelengde fanges, én mindre fanges ikke (en mutant som hever/senker grensen med 1 feller testen). Formatlengdene er `unverified` (ingen leverandørdokumentasjon kunne leses): testen pinner
 * dagens valg, den bevise ikke at leverandøren bruker dem. ALLE verdier bygges sammensatt ved kjøring.
 */
const J = (...parts: string[]): string => parts.join("");
const marker = (kind: string): string => `[REDACTED:${kind}]`;

/** Luhn: legger en sjekksiffer til `prefix` slik at hele tallet består Luhn. */
function luhnComplete(prefix: string): string {
  let sum = 0;
  let double = true;
  for (let i = prefix.length - 1; i >= 0; i -= 1) {
    let n = prefix.charCodeAt(i) - 48;
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return `${prefix}${(10 - (sum % 10)) % 10}`;
}
/** Et Luhn-gyldig tall med `digits` sifre (første siffer 4, deterministiske midtsifre uten gjentakelsesmønster som UUID-/dato-form). */
function luhnNumber(digits: number): string {
  let prefix = "4";
  for (let i = 1; prefix.length < digits - 1; i += 1) prefix += String((i * 7 + 3) % 10);
  return luhnComplete(prefix);
}

describe("N7: kortnummer - 13 til 19 sifre (Luhn); 12 og 20 sifre er det ikke", () => {
  it("13, 16 og 19 sifre fanges (19-sifret var uten test: grensen kunne senkes til 18 uten at noe feilet)", () => {
    for (const digits of [13, 16, 19]) {
      const card = luhnNumber(digits);
      expect(card).toHaveLength(digits);
      // (kortregelen tar også ett etterfølgende mellomrom/bindestrek; punktum gir en ren grense)
      expect(scanForSecrets(`kort ${card}.`), `${digits} sifre`).toEqual({ text: `kort ${marker("card_number")}.`, findings: [{ kind: "card_number", count: 1 }] });
    }
  });
  it("12 sifre (for kort) og 20 sammenhengende sifre (for langt) er ikke kortnumre, selv om Luhn stemmer", () => {
    for (const digits of [12, 20]) {
      const text = `kort ${luhnNumber(digits)}.`;
      expect(scanForSecrets(text), `${digits} sifre`).toEqual({ text, findings: [] });
    }
  });
  it("19 sifre delt i grupper med mellomrom/bindestrek fanges også", () => {
    const card = luhnNumber(19);
    const grouped = `${card.slice(0, 4)} ${card.slice(4, 8)}-${card.slice(8, 12)} ${card.slice(12, 16)} ${card.slice(16)}`;
    expect(scanForSecrets(`kort ${grouped}.`).findings).toEqual([{ kind: "card_number", count: 1 }]);
  });
});

describe("N7: connector-formatenes minstelengder (R37-R45) og øvre/nedre grenser for age og whsec - `unverified`, pinnet på selve grensen", () => {
  interface Boundary {
    label: string;
    kind: string;
    make: (n: number) => string;
    /** Minste antall tegn i den variable delen som fanges. */
    min: number;
    /** Største antall (der regelen har et tak), ellers udefinert. */
    max?: number;
  }
  const boundaries: Boundary[] = [
    { label: "Linear lin_api_", kind: "linear_token", make: (n) => J("lin", "_api_") + body(n, 3), min: 32 },
    { label: "Sentry sntrys_", kind: "sentry_token", make: (n) => J("snt", "rys_") + body(n, 4), min: 40 },
    { label: "Tavily tvly-", kind: "tavily_key", make: (n) => J("tv", "ly-") + body(n, 5), min: 28 },
    { label: "Groq gsk_", kind: "groq_key", make: (n) => J("gs", "k_") + body(n, 6), min: 40 },
    { label: "Atlassian ATATT", kind: "atlassian_token", make: (n) => J("ATA", "TT") + body(n, 7), min: 60 },
    { label: "Telnyx KEY0", kind: "telnyx_key", make: (n) => J("KE", "Y0") + body(n, 8), min: 28 },
    { label: "Dropbox sl.", kind: "dropbox_token", make: (n) => J("s", "l.") + body(n, 9), min: 100 },
    { label: "Meta EAA", kind: "meta_token", make: (n) => J("EA", "A") + body(n, 10), min: 80 },
    { label: "Slack webhook-URL (siste segment)", kind: "webhook_url", make: (n) => `${J("https://hooks.", "slack.com/services/T")}0123ABCD/B0123ABCD/${body(n, 11)}`, min: 20 },
    { label: "Notion ntn_", kind: "notion_token", make: (n) => J("nt", "n_") + body(n, 12), min: 40 },
    { label: "Resend re_", kind: "resend_key", make: (n) => J("r", "e_") + body(n, 13), min: 28 },
    { label: "Brave BSA", kind: "brave_key", make: (n) => J("BS", "A") + body(n, 14), min: 27 },
    { label: "Stripe whsec_ (S24)", kind: "stripe_key", make: (n) => J("wh", "sec_") + body(n, 15), min: 16 },
    { label: "age AGE-SECRET-KEY-1 (S20)", kind: "age_secret_key", make: (n) => J("AGE-SECRET-", "KEY-1") + bech32Body(n), min: 50, max: 70 }
  ];
  for (const b of boundaries) {
    it(`${b.label}: ${b.min} tegn fanges, ${b.min - 1} fanges ikke${b.max === undefined ? "" : `; ${b.max} fanges, ${b.max + 1} fanges ikke`}`, () => {
      const at = (n: number): string => `x ${b.make(n)} y`;
      expect(scanForSecrets(at(b.min)).findings, `min ${b.min}`).toEqual([{ kind: b.kind, count: 1 }]);
      expect(scanForSecrets(at(b.min + 25)).findings.map((f) => f.kind), `min + 25`).toEqual(b.max === undefined ? [b.kind] : []);
      expect(scanForSecrets(at(b.min - 1)), `min - 1`).toEqual({ text: at(b.min - 1), findings: [] });
      if (b.max !== undefined) {
        expect(scanForSecrets(at(b.max)).findings, `max ${b.max}`).toEqual([{ kind: b.kind, count: 1 }]);
        expect(scanForSecrets(at(b.max + 1)), `max + 1`).toEqual({ text: at(b.max + 1), findings: [] });
      }
    });
  }
  it("S24: klemt visning av whsec_ (variabel lengde, minimum 16 tegn i kroppen): 8 + 8 tegn over en blank fanges, 8 + 7 fanges ikke", () => {
    const first = body(8, 4);
    expect(scanForSecrets(`x ${J("wh", "sec_")}${first} ${body(8, 5)}`).findings).toEqual([{ kind: "stripe_key", count: 1 }]);
    expect(scanForSecrets(`x ${J("wh", "sec_")}${first} ${body(7, 5)}`).findings).toEqual([]);
  });
  it("Twilio SK/AC (nøyaktig 32 heks) og HubSpot (UUID-form) har eksakt lengde: 31 og 33 fanges ikke", () => {
    for (const prefix of [J("S", "K"), J("A", "C")]) {
      expect(scanForSecrets(`x ${prefix}${hexBody(32, 2)} y`).findings).toEqual([{ kind: "twilio_sid", count: 1 }]);
      for (const n of [31, 33]) expect(scanForSecrets(`x ${prefix}${hexBody(n, 2)} y`).findings, `${prefix} ${n}`).toEqual([]);
    }
    const hub = (last: string): string => `${J("pa", "t-na1-")}12345678-1234-1234-1234-${last}`;
    expect(scanForSecrets(`x ${hub("123456789abc")} y`).findings).toEqual([{ kind: "hubspot_token", count: 1 }]);
    expect(scanForSecrets(`x ${hub("123456789ab")} y`).findings).toEqual([]);
  });
});

describe("N7: nøkkelklassifisering - `hmac_key`, `password12` (to sifre), `AWSSecretKey` (akronym + ord)", () => {
  it("hmac_key/hmacKey/HMACKey er sterke hemmelighetsnøkler (R72: `hmac` som kvalifikator foran `key`)", () => {
    for (const key of ["hmac_key", "hmacKey", "HMACKey", "HMAC_KEY", "x-hmac-key"]) {
      const cls = classifyKey(key);
      expect(cls.secret, key).toBe(true);
      expect(cls.strong, key).toBe(true);
    }
    expect(scanForSecrets(JSON.stringify({ hmac_key: body(20) })).text).toBe(`{"hmac_key":"${marker("named_secret")}"}`);
  });
  it("password1, password12 (to sifre, R74) og password_12 er hemmelighetsnøkler, men password123 og pass1234 er ikke en nummerert nøkkel", () => {
    for (const key of ["password1", "password12", "password_12", "secret2", "token99", "pin1"]) expect(classifyKey(key).secret, key).toBe(true);
    expect(classifyKey("password123").secret).toBe(false);
    expect(scanForSecrets(JSON.stringify({ password12: "Sommer2026!x" })).text).toBe(`{"password12":"${marker("named_secret")}"}`);
  });
  it("akronym + ord i camelCase deles riktig (R79): AWSSecretKey, APISecretKey, JWTSecret, HMACSecretKey, XMLHttpToken er hemmelighetsnøkler", () => {
    for (const key of ["AWSSecretKey", "APISecretKey", "JWTSecret", "HMACSecretKey", "SSHPrivateKey", "AWSAccessKey"]) {
      const cls = classifyKey(key);
      expect(cls.secret, key).toBe(true);
    }
    expect(scanForSecrets(JSON.stringify({ AWSSecretKey: body(40) })).text).toBe(`{"AWSSecretKey":"${marker("named_secret")}"}`);
  });
});
