import { describe, expect, it } from "vitest";
import { makeReadiness } from "../src/server.ts";

/**
 * WP-SEC2 fiks-runde 1 (review B, L2): `/ready` (og `/health`) er HTTP-synlig og viste `err.message.slice(0, 60)` rått. Sonden kaster en feil med et SYNTETISK token (bygget sammensatt ved kjøring):
 * komponentstatusen skal være skannet FØR den kuttes (ikke et halvt token), og vanlige feil er uendret.
 */
const TOKEN = ["gh", "p_"].join("") + "Zx3Qk9Lm2Vb7Nc4Rt8Wy1Hd5Fs6Jg0Pa8TnX";

describe("/ready: feiltekst fra en sonde er redigert", () => {
  it("token innenfor 60 tegn og et token som krysser 60-tegnsgrensen gir ingen token-rest i checks", async () => {
    for (const message of [`connect failed ${TOKEN}`, `${"x".repeat(50)} ${TOKEN}`]) {
      const result = await makeReadiness({ database: async () => { throw new Error(message); } })();
      expect(result.ready).toBe(false);
      const text = String(result.checks["database"]);
      expect(text.startsWith("unavailable:")).toBe(true);
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain("Zx3Qk9Lm");
      expect(text.length).toBeLessThanOrEqual("unavailable:".length + 60);
    }
    const plain = await makeReadiness({ database: async () => { throw new Error("connection refused"); } })();
    expect(plain.checks["database"]).toBe("unavailable:connection refused");
  });
});
