import { z } from "zod";

/**
 * Tidspunkt i KANONISK form `YYYY-MM-DDTHH:mm:ss.sssZ` (UTC, alltid millisekunder, alltid `Z`). Den ene formen gjør at signaturbytes, sammenligning og tur-retur-konvertering er
 * entydige: `2026-11-26T12:00:00Z`, `+01:00`-forskyvning, `24:00:00` og kalenderdatoer som ikke finnes (31. februar) avvises.
 */
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Millisekunder siden epoken for en kanonisk instant-streng, ellers `undefined` (aldri NaN). */
export function parseInstantMs(value: unknown): number | undefined {
  if (typeof value !== "string" || !INSTANT_PATTERN.test(value)) return undefined;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return undefined;
  // Tur-retur: rullet dato (31. februar -> mars) og 24:00 gir en annen streng og avvises.
  return new Date(ms).toISOString() === value ? ms : undefined;
}

/** Kanonisk instant-streng for et heltall av millisekunder. Kaster `RangeError` for verdier som ikke kan skrives i kanonisk form (årstall utenfor 0000-9999 osv.). */
export function instantFromMs(ms: number): string {
  // Date-området er +-8,64e15 ms; utenfor kaster `toISOString()` selv, men med en uspesifikk melding.
  if (!Number.isSafeInteger(ms) || Math.abs(ms) > 8.64e15) throw new RangeError("invalid_instant_ms");
  const text = new Date(ms).toISOString();
  if (!INSTANT_PATTERN.test(text)) throw new RangeError("invalid_instant_ms");
  return text;
}

export const InstantSchema = z.string().refine((value) => parseInstantMs(value) !== undefined, { message: "invalid_instant" });
