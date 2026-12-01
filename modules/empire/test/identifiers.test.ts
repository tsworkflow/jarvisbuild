import { describe, expect, it } from "vitest";
import {
  ED25519_SIGNATURE_BASE64_PATTERN,
  EpochNumberSchema,
  IDENTIFIER_MAX_LENGTH,
  IDENTIFIER_PATTERN,
  IdentifierSchema,
  JTI_MAX_LENGTH,
  JTI_MIN_LENGTH,
  JTI_PATTERN,
  JtiSchema
} from "../src/index.ts";
import { compareStrings, isIdentifier, isJti } from "../src/identifiers.ts";

/** Fiks-runde 1 (A-I7): lengdekonstantene styrer mønstrene (de var ubrukte og kunne drive); de interne hjelperne `isIdentifier`/`isJti`/`compareStrings` har egne tester. */
describe("identifikatorer: lengdekonstanter og mønstre er ÉN kilde", () => {
  it("konstantene og mønstrene er festet (en endring er en bevisst endring av kontrakten)", () => {
    expect(IDENTIFIER_MAX_LENGTH).toBe(128);
    expect(JTI_MIN_LENGTH).toBe(16);
    expect(JTI_MAX_LENGTH).toBe(128);
    expect(IDENTIFIER_PATTERN.source).toBe("^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$");
    expect(JTI_PATTERN.source).toBe("^[A-Za-z0-9_.:-]{16,128}$");
    expect(IDENTIFIER_PATTERN.flags).toBe("");
    expect(JTI_PATTERN.flags).toBe("");
  });

  it("ID: 1 og 128 tegn er gyldig; 0 og 129 er ikke; må starte med bokstav/siffer; kun bokstav/siffer og ._:- ellers", () => {
    for (const ok of ["a", "0", "A", "a".repeat(128), "ent-alpha", "user:1.2_3-4", "9z"]) expect(IdentifierSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ["", "a".repeat(129), "_a", ".a", "-a", ":a", "a b", "a\nb", "a/b", "æble", "a\u0000b", " a", "a "]) {
      expect(IdentifierSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(IdentifierSchema.safeParse(1).success).toBe(false);
  });

  it("jti: 16 og 128 tegn er gyldig; 15 og 129 er ikke; understrek først er lov (i motsetning til ID); mellomrom er ikke", () => {
    for (const ok of ["a".repeat(16), "a".repeat(128), `_${"b".repeat(15)}`, "jti-test-abcdefgh-000001", "A.b:c-d_e0123456"]) expect(JtiSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ["a".repeat(15), "a".repeat(129), "", `${"a".repeat(15)} `, `${"a".repeat(8)} ${"a".repeat(8)}`, "æ".repeat(16)]) {
      expect(JtiSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("isIdentifier og isJti er typevakter som speiler skjemaene (ikke-strenger er aldri gyldige)", () => {
    for (const value of ["a", "a".repeat(128), "ent-1", "a".repeat(129), "", "_a", 1, null, undefined, {}, ["a"]]) {
      expect(isIdentifier(value), String(value)).toBe(IdentifierSchema.safeParse(value).success);
    }
    for (const value of ["a".repeat(16), "a".repeat(15), "a".repeat(129), `_${"a".repeat(15)}`, 7, null, undefined, {}]) {
      expect(isJti(value), String(value)).toBe(JtiSchema.safeParse(value).success);
    }
  });

  it("compareStrings sammenligner kodeenheter (aldri locale): store bokstaver før små, tall som tekst, likhet gir 0, og gir en total, stabil rekkefølge", () => {
    expect(compareStrings("a", "b")).toBe(-1);
    expect(compareStrings("b", "a")).toBe(1);
    expect(compareStrings("a", "a")).toBe(0);
    expect(compareStrings("B", "a")).toBe(-1);
    expect(compareStrings("a", "B")).toBe(1);
    expect(compareStrings("ent-10", "ent-9")).toBe(-1);
    expect(compareStrings("ab", "a")).toBe(1);
    expect(["b", "B", "a", "A", "10", "9"].sort(compareStrings)).toEqual(["10", "9", "A", "B", "a", "b"]);
  });

  it("de øvrige formatene er uendret: signatur (kanonisk base64) og epoketeller (trygt, ikke-negativt heltall)", () => {
    expect(ED25519_SIGNATURE_BASE64_PATTERN.test(`${"A".repeat(85)}A==`)).toBe(true);
    expect(ED25519_SIGNATURE_BASE64_PATTERN.test(`${"A".repeat(85)}B==`)).toBe(false);
    for (const ok of [0, 1, Number.MAX_SAFE_INTEGER]) expect(EpochNumberSchema.safeParse(ok).success, String(ok)).toBe(true);
    for (const bad of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, "1", null]) expect(EpochNumberSchema.safeParse(bad).success, String(bad)).toBe(false);
  });
});
