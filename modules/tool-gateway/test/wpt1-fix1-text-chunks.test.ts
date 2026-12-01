import { describe, expect, it } from "vitest";
import { requestDigest, type IdentityContext } from "@jarvis/contracts";
import { deliverChunkedTextViaTelegramDetailed, splitTextForMessages, type ToolGateway } from "../src/index.ts";

/**
 * WP-T1 fiks-1 (A-L6): meldingsdelingen kutter aldri midt i et surrogatpar. Før kuttet `slice(i, i + 3900)` på UTF-16-enheter: en emoji på delegrensen ble to ENSOMME surrogater, og delen ble avvist med
 * `request_digest_invalid:lone_surrogate` i `enforce` (og ville blitt et erstatningstegn hos leverandøren). Her: ren delingsfunksjon (egenskapstest over alle grenseposisjoner) og leveringen i `daily-brief.ts` med en falsk gateway.
 */
const EMOJI = String.fromCodePoint(0x1f600);
const identity: IdentityContext = { person_id: "person-1", tenant_id: "tenant-a", memory_space_id: "personal", session_id: "s", device_id: "d", channel: "api", auth_strength: "active" };
/** Velformet (ingen ensomme surrogater): det en ren UTF-8-kodek kan bære. */
const wellFormed = (text: string): boolean => !/\p{Cs}/u.test(text);

describe("splitTextForMessages", () => {
  it("tekst uten tegn utenfor BMP deles NØYAKTIG som den gamle løkken (`slice(i, i + max)`), med startposisjonen som offset", () => {
    const text = "abcdefghijklmnopqrstuvwxyz".repeat(5);
    for (const max of [2, 3, 7, 26, 50, 129, 1000]) {
      const expected: Array<{ offset: number; text: string }> = [];
      for (let i = 0; i < text.length; i += max) expected.push({ offset: i, text: text.slice(i, i + max) });
      expect(splitTextForMessages(text, max), `max ${max}`).toEqual(expected);
    }
  });

  it("tom tekst gir ingen deler (som den gamle løkken)", () => {
    expect(splitTextForMessages("", 3900)).toEqual([]);
  });

  it("et surrogatpar på delegrensen flyttes hele til neste del: ingen del har et ensomt surrogat, og delene setter sammen den opprinnelige teksten", () => {
    const text = `abc${EMOJI}def`;
    // Gammel oppførsel (bevis for feilen): kuttet på enhet 4 gir et ensomt høyt surrogat.
    expect(wellFormed(text.slice(0, 4))).toBe(false);
    const parts = splitTextForMessages(text, 4);
    expect(parts.map((p) => p.text)).toEqual(["abc", `${EMOJI}de`, "f"]);
    expect(parts.map((p) => p.offset)).toEqual([0, 3, 7]);
    expect(parts.map((p) => p.text).join("")).toBe(text);
  });

  it("egenskap: for alle delstørrelser og ALLE grenseposisjoner av en emoji er hver del velformet, og sammensetningen er uendret", () => {
    for (let pad = 0; pad < 12; pad += 1) {
      const text = `${"x".repeat(pad)}${EMOJI}${EMOJI}${"y".repeat(pad)}${EMOJI}z`;
      for (let max = 2; max <= 14; max += 1) {
        const parts = splitTextForMessages(text, max);
        for (const part of parts) {
          expect(wellFormed(part.text), `pad ${pad} max ${max} offset ${part.offset}`).toBe(true);
          expect(part.text.length, `pad ${pad} max ${max}`).toBeLessThanOrEqual(max);
          expect(part.text.length).toBeGreaterThan(0);
        }
        expect(parts.map((p) => p.text).join("")).toBe(text);
        let at = 0;
        for (const part of parts) { expect(part.offset).toBe(at); at += part.text.length; }
      }
    }
  });

  it("grensene for surrogatområdet er presise: det første (U+10000 = D800 DC00) og det siste (U+10FFFF = DBFF DFFF) kodepunktet utenfor BMP deles aldri", () => {
    for (const point of [0x10000, 0x10ffff, 0x1f600]) {
      const astral = String.fromCodePoint(point);
      const parts = splitTextForMessages(`ab${astral}cd`, 3);
      expect(parts.map((p) => p.text), `U+${point.toString(16)}`).toEqual(["ab", `${astral}c`, "d"]);
      expect(parts.map((p) => p.offset)).toEqual([0, 2, 5]);
    }
  });

  it("en for liten delstørrelse (0, 1, negativ, NaN-lignende) kan aldri gi en uendelig løkke: minimum to enheter", () => {
    for (const max of [0, 1, -5, 1.9]) {
      const parts = splitTextForMessages(`${EMOJI}${EMOJI}ab`, max);
      expect(parts.map((p) => p.text).join("")).toBe(`${EMOJI}${EMOJI}ab`);
      for (const part of parts) expect(wellFormed(part.text), `max ${max}`).toBe(true);
    }
  });

  it("et ensomt surrogat som allerede ligger i teksten er ikke delingens ansvar (røres ikke), og gir aldri en uendelig løkke", () => {
    const text = `ab${String.fromCharCode(0xd83d)}cd${String.fromCharCode(0xde00)}ef`;
    const parts = splitTextForMessages(text, 3);
    expect(parts.map((p) => p.text).join("")).toBe(text);
  });
});

describe("deliverChunkedTextViaTelegramDetailed bruker den surrogat-trygge delingen", () => {
  it("en emoji på delegrensen havner hel i neste del; HVER sendt del har en digest (ikke `lone_surrogate`); nøklene er `<prefiks>-<offset>` og stabile ved ny levering av samme tekst", async () => {
    const text = `${"a".repeat(3899)}${EMOJI}${"b".repeat(10)}`; // emojiens første enhet står på posisjon 3899 (siste plass i første del)
    const sent: Array<{ message: string; key: string | undefined }> = [];
    const gateway = { execute: async (req: { parameters: { message: string }; idempotency_key?: string }) => { sent.push({ message: req.parameters.message, key: req.idempotency_key }); return { ok: true as const }; } } as unknown as ToolGateway;
    const result = await deliverChunkedTextViaTelegramDetailed(gateway, identity, text, "brief-x");
    expect(result).toEqual({ ok: true, chunks_sent: 2 });
    expect(sent.map((s) => s.message.length)).toEqual([3899, 12]);
    expect(sent.map((s) => s.key)).toEqual(["brief-x-0", "brief-x-3899"]);
    for (const s of sent) {
      expect(wellFormed(s.message)).toBe(true);
      // Den samme kontrollen `enforce` gjør: en del med ensomt surrogat har ingen digest.
      expect(() => requestDigest({ tool_id: "telegram", action: "notify", parameters: { message: s.message }, tenant_id: "tenant-a", person_id: "person-1" })).not.toThrow();
    }
    expect(sent.map((s) => s.message).join("")).toBe(text);
    const again: string[] = [];
    const gateway2 = { execute: async (req: { idempotency_key?: string }) => { again.push(String(req.idempotency_key)); return { ok: true as const }; } } as unknown as ToolGateway;
    await deliverChunkedTextViaTelegramDetailed(gateway2, identity, text, "brief-x");
    expect(again).toEqual(["brief-x-0", "brief-x-3899"]);
  });

  it("første feil stopper leveringen og rapporterer antall sendte deler (uendret oppførsel)", async () => {
    let calls = 0;
    const gateway = { execute: async () => { calls += 1; return calls === 1 ? { ok: true as const } : { ok: false as const, reason: "tool_failed:x" }; } } as unknown as ToolGateway;
    expect(await deliverChunkedTextViaTelegramDetailed(gateway, identity, "x".repeat(8000), "p")).toEqual({ ok: false, chunks_sent: 1 });
    expect(calls).toBe(2);
  });
});
