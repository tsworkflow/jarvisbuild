import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ENROLLABLE_DEVICE_KINDS, channelAllowedForDeviceKind } from "@jarvis/contracts";

/**
 * WP-S1 fiks-runde 1, B-L4: KLIENTTEKSTENE er en del av løsningen. Enhetstypen settes av billetten eieren utstedte med `--kind`, så en hint-tekst med feil (eller manglende) `--kind` sender eieren rett inn i
 * `channel_not_allowed_for_device_kind` i `enforce`. Låst her: hver klient viser riktig `--kind` for SIN type, kanalen klienten ber om hører til den typen (samme tabell som serveren håndhever), og en nektet kanal
 * vises med årsakskoden (dashbord/chat/kontrollsenter) eller en egen forklaring (taleflaten).
 */
const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");

interface Client { file: string; kinds: readonly string[]; channels: readonly string[]; minHints: number }
const WEB = ["web_browser"] as const;
const CLIENTS: readonly Client[] = [
  { file: "apps/web/dashboard.html", kinds: WEB, channels: ["web"], minHints: 1 },
  { file: "apps/web/index.html", kinds: WEB, channels: ["web"], minHints: 2 }, // kodeblokken i siden og kommentaren over innrullingsfunksjonen
  { file: "apps/web/control.html", kinds: WEB, channels: ["web"], minHints: 1 },
  { file: "apps/web/voice.html", kinds: WEB, channels: ["voice"], minHints: 1 },
  { file: "apps/mobile/Sources/JarvisiOS/JarvisApp.swift", kinds: ["iphone"], channels: ["mobile"], minHints: 2 }, // doc-kommentaren og feilteksten brukeren ser
  { file: "apps/mobile/Sources/JarvisWatch/WatchApp.swift", kinds: ["watch"], channels: ["watch"], minHints: 1 },
  { file: "apps/mobile/Sources/JarvisKit/JarvisClient.swift", kinds: ["iphone", "watch"], channels: ["mobile"], minHints: 1 } // delt av begge appene
];

/** Alle `enroll-ticket`-kommandoer i en tekst: `pnpm --filter @jarvis/api enroll-ticket` eller `<code>enroll-ticket` (ikke `enroll-ticket-main.ts`, ikke et HTML-id som `id="enroll-ticket"`). */
const COMMAND = /(?:@jarvis\/api |<code>)enroll-ticket(?![\w-])/g;
const hints = (text: string): Array<{ rest: string; kind: string | null }> =>
  [...text.matchAll(COMMAND)].map((m) => {
    const rest = text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 40);
    return { rest, kind: /^ --kind ([a-z_]+)/.exec(rest)?.[1] ?? null };
  });

describe("B-L4: hver klient viser riktig `--kind` for sin enhetstype", () => {
  for (const c of CLIENTS) {
    it(`${c.file}: hver enroll-ticket-kommando har --kind ${c.kinds.join(" eller ")} (en gyldig, lukket billettype), og det er minst ${c.minHints}`, () => {
      const found = hints(read(c.file));
      expect(found.length, `${c.file} har hint-tekster`).toBeGreaterThanOrEqual(c.minHints);
      for (const h of found) {
        expect(h.kind, `${c.file}: «${h.rest.trim()}» mangler --kind`).not.toBeNull();
        expect(c.kinds, `${c.file}: --kind ${h.kind}`).toContain(h.kind as string);
        expect(ENROLLABLE_DEVICE_KINDS as readonly string[], `${h.kind} er en lukket billettype`).toContain(h.kind as string);
      }
    });
  }

  it("ingen annen fil i klientene (apps/web, apps/mobile) viser en enroll-ticket-kommando uten --kind", () => {
    for (const file of ["apps/web/command.html", ...CLIENTS.map((c) => c.file)]) {
      for (const h of hints(read(file))) expect(h.kind, `${file}: «${h.rest.trim()}»`).not.toBeNull();
    }
  });
});

describe("B-L4: kanalen klienten ber om hører til typen hintet utsteder (samme tabell som serveren)", () => {
  const requested = (c: Client): string[] => {
    const text = read(c.file);
    if (c.file.endsWith("voice.html")) {
      // nettleseren sender enhetsbeviset over WebSocket til talegatewayen, som autoriserer mot kjernen: `/voice/session/authorize` har ingen kanalparameter (serveren autoriserer kanalen `voice`)
      expect(text, "voice.html signerer en utfordring med enhetsnøkkelen").toContain("/devices/challenge");
      expect(text, "voice.html sender enhetsbeviset til talegatewayen").toContain("device_proof: { challenge, signature }");
      expect(text).toContain("new WebSocket(");
      expect(read("apps/voice-gateway/src/server.ts"), "talegatewayen autoriserer mot kjernens /voice/session/authorize").toContain("/voice/session/authorize");
      return ["voice"];
    }
    if (c.file.endsWith("JarvisClient.swift")) return [...text.matchAll(/channel: String = "([a-z]+)"/g)].map((m) => m[1] as string);
    return [...text.matchAll(/channel: "([a-z]+)"/g)].map((m) => m[1] as string);
  };

  for (const c of CLIENTS) {
    it(`${c.file}: ber om kanalen ${c.channels.join(", ")} og den er tillatt for ${c.kinds.join(" og ")}`, () => {
      const channels = requested(c);
      expect([...new Set(channels)].sort(), `${c.file}: kanalene filen ber om`).toEqual([...c.channels].sort());
      for (const channel of channels) for (const kind of c.kinds) {
        // JarvisClient.swift er delt: standardkanalen `mobile` hører til iphone; klokken overstyrer med `watch` (se WatchApp.swift)
        if (c.file.endsWith("JarvisClient.swift") && kind === "watch") continue;
        expect(channelAllowedForDeviceKind(kind, channel), `${kind} -> ${channel}`).toBe(true);
      }
    });
  }
});

describe("B-L4: en nektet kanal vises for brukeren", () => {
  it("dashbord, chat og kontrollsenter viser årsakskoden fra serveren (`session/authorize: <reason>`), så `channel_not_allowed_for_device_kind` ikke forsvinner stille", () => {
    for (const file of ["apps/web/dashboard.html", "apps/web/index.html", "apps/web/control.html"]) {
      expect(read(file), file).toContain('throw new Error("session/authorize: " + (body.reason || res.status));');
    }
  });

  it("taleflaten (voice.html) har en egen forklaring på `channel_not_allowed_for_device_kind` som sier hva eieren gjør (ny billett med type web_browser)", () => {
    const text = read("apps/web/voice.html");
    const entry = /^\s*channel_not_allowed_for_device_kind: "([^"]+)"/m.exec(text)?.[1];
    expect(entry, "voice.html har en tekst for årsakskoden").toBeDefined();
    expect(entry).toContain("web_browser");
    expect(entry).toContain("billett");
    expect(entry).toContain("WPS1_STEPUP_CHANNEL_BINDING.md");
  });
});
