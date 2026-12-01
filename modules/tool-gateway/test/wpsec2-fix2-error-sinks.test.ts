import { afterEach, describe, expect, it, vi } from "vitest";
import { AccessTokenCache } from "../src/oauth-refresh.ts";
import { TelegramCommandPoller, type TelegramOffsetStore, type TelegramPollFailure } from "../src/live-transports.ts";

/**
 * WP-SEC2 fiks-runde 2 (delta-review N7, sink-siden): ATFERDSTESTER for de tool-gateway-stedene fiks-runde 1 konverterte til `redactForLog`, men der bare den statiske K7f-vakten falt ved en mutant (D16-D19): oauth-refresh sin
 * `persist_failed`-logg og Telegram-pollerens `offset_load`/`dispatch_failed`/`offset_save` (feilens `detail` går til `onFailure`-kroken, som apps/api bruker til varsel/helse, og til loggen). Feilteksten bærer et SYNTETISK token
 * (bygget sammensatt ved kjøring), både innenfor og over kuttgrensen (en mutant uten skanning lekker i det første tilfellet, kutt-før-skann i det andre). Ingen nettverk, ingen DB.
 */
const TOKEN = ["gh", "p_"].join("") + "Zx3Qk9Lm2Vb7Nc4Rt8Wy1Hd5Fs6Jg0Pa8TnX";
const LEAK_PARTS = [TOKEN, TOKEN.slice(0, 12), "Zx3Qk9Lm2Vb7"];
const MARK = "[REDACTED:github_token]";
const clean = (value: unknown, label: string): void => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const part of LEAK_PARTS) expect(text, `${label} lekker «${part}»`).not.toContain(part);
};
const inside = (): string => `vault write failed ${TOKEN} rejected`;
/** Token som begynner 14 tegn FØR kuttet `cut` (kuttet ved `cut` ville latt 14 tokentegn stå). */
const straddle = (cut: number): string => `${"x".repeat(cut - 15)} ${TOKEN} slutt`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("D16: oauth-refresh logger en mislykket persist av roterte refresh-token redigert", () => {
  const rotating = { exchange: async () => ({ access_token: "at-1", expires_in: 3600, refresh_token: "rt-new-1" }) };
  it("persist som kaster med token i meldingen (innenfor og over 200 tegn) gir en redigert `oauth_refresh_token_persist_failed`-linje, og kallet lykkes likevel", async () => {
    for (const [label, message, cut] of [["inne", inside(), 0], ["kryss", straddle(200), 200]] as const) {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const cache = new AccessTokenCache(rotating, { persist: async () => { throw new Error(message); }, label: `test-${label}` });
      await expect(cache.get(`rt-old-${label}`)).resolves.toBe("at-1");
      const logged = errorSpy.mock.calls.map((c) => String(c[0])).join("\n");
      errorSpy.mockRestore();
      expect(logged, label).toContain("oauth_refresh_token_persist_failed");
      clean(logged, `logg ${label}`);
      if (cut === 0) expect(JSON.parse(logged).error).toBe(`vault write failed ${MARK} rejected`);
      else expect(String(JSON.parse(logged).error).length).toBeLessThanOrEqual(200);
    }
  });
});

describe("D17-D19: Telegram-pollerens feil-detail (til onFailure og loggen) er redigert", () => {
  const OWNER = "987654321";
  const update = (text: string): Response =>
    ({ ok: true, json: async () => ({ result: [{ update_id: 7, message: { chat: { id: Number(OWNER), type: "private" }, from: { id: Number(OWNER) }, text } }] }) }) as unknown as Response;
  function make(opts: { store?: TelegramOffsetStore; handlers?: { brief(): Promise<string>; status(): Promise<string> }; failures: TelegramPollFailure[] }): TelegramCommandPoller {
    return new TelegramCommandPoller(
      "test-token-not-a-secret", OWNER,
      opts.handlers ?? { brief: async () => "brief", status: async () => "status" },
      async () => undefined,
      { ...(opts.store ? { offsetStore: opts.store } : {}), onFailure: (f) => void opts.failures.push(f), fetchTimeoutMs: 50 }
    );
  }
  const messages: Array<[string, string]> = [["inne", inside()], ["kryss", straddle(120)]];

  it("D17 offset_load: lasting av offset feiler med token i meldingen", async () => {
    for (const [label, message] of messages) {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const failures: TelegramPollFailure[] = [];
      const store: TelegramOffsetStore = { load: async () => { throw new Error(message); }, save: async () => undefined };
      await make({ store, failures }).poll();
      const logged = errorSpy.mock.calls.map((c) => String(c[0])).join("\n");
      errorSpy.mockRestore();
      expect(failures.map((f) => f.kind), label).toEqual(["offset_load"]);
      clean(failures, `offset_load ${label}`);
      clean(logged, `offset_load logg ${label}`);
      if (label === "inne") expect(failures[0]?.detail).toBe(`vault write failed ${MARK} rejected`);
      else expect(String(failures[0]?.detail).length).toBeLessThanOrEqual(120);
    }
  });

  it("D18 dispatch_failed: en kommando-handler som kaster med token (detail til onFailure, og både `telegram_dispatch_failed` og `telegram_poll_failed` i loggen)", async () => {
    for (const [label, message] of messages) {
      vi.stubGlobal("fetch", async () => update("/brief"));
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const failures: TelegramPollFailure[] = [];
      const handlers = { brief: async () => { throw new Error(message); }, status: async () => "status" };
      await make({ handlers, failures }).poll();
      const logged = errorSpy.mock.calls.map((c) => String(c[0])).join("\n");
      errorSpy.mockRestore();
      expect(failures.map((f) => f.kind), label).toEqual(["dispatch_failed"]);
      clean(failures, `dispatch_failed ${label}`);
      clean(logged, `dispatch_failed logg ${label}`);
      expect(logged).toContain("telegram_dispatch_failed");
      if (label === "inne") expect(failures[0]?.detail).toBe(`vault write failed ${MARK} rejected`);
      else expect(String(failures[0]?.detail).length).toBeLessThanOrEqual(120);
    }
  });

  it("D19 offset_save: lagring av offset feiler med token i meldingen", async () => {
    for (const [label, message] of messages) {
      vi.stubGlobal("fetch", async () => update("/status"));
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const failures: TelegramPollFailure[] = [];
      const store: TelegramOffsetStore = { load: async () => 0, save: async () => { throw new Error(message); } };
      await make({ store, failures }).poll();
      const logged = errorSpy.mock.calls.map((c) => String(c[0])).join("\n");
      errorSpy.mockRestore();
      expect(failures.map((f) => f.kind), label).toEqual(["offset_save"]);
      clean(failures, `offset_save ${label}`);
      clean(logged, `offset_save logg ${label}`);
      if (label === "inne") expect(failures[0]?.detail).toBe(`vault write failed ${MARK} rejected`);
      else expect(String(failures[0]?.detail).length).toBeLessThanOrEqual(120);
    }
  });
});
