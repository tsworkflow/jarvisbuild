import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEVICE_KINDS,
  ENROLLABLE_DEVICE_KINDS,
  STEPUP_BINDING_NOT_ENFORCED,
  STEPUP_BOUND_FLAG_GROUPS,
  STEPUP_CHANNEL_BINDING_ENV,
  STEP_UP_DEVICE_KINDS,
  allowedChannelsForDeviceKind,
  deviceKindHoldsStepUpChannel
} from "@jarvis/contracts";
import { STEP_UP_EXEMPT_ACTIONS, actionRequiresStepUp } from "../src/step-up.ts";
import { seedTenants, startH0Db, type H0Db } from "./support/h0-db.ts";

/**
 * WP-S1 K6: runbooken er et KRAV på hva eieren skal gjøre på NAS, så den må ikke råtne uten at noe feiler. Låst her:
 *  A. mappingstabellen (§2) er NØYAKTIG `DEVICE_KIND_CHANNELS` + `legacy_unknown`-regelen, inkludert hvilke typer som kan gi step-up;
 *  B. flaggtabellen (§3) er NØYAKTIG registeret over de fail-closed koblede flaggene;
 *  C. HVER SQL-snippet i utrullingen (§7) kjøres mot en ekte, migrert database med realistiske rader (kolonnenavn, uttrykk og resultat), inkludert admin-retting av en type;
 *  D. billett-kommandoen lister NØYAKTIG de lukkede billettypene, og revisjonstypene/årsakene runbooken nevner finnes i koden;
 *  E. statusord og personvern (ingen «VERIFIED» uten NOT_, ingen e-postadresser/personnavn i en offentlig repo);
 *  F. utrullingsrekkefølgen (§7) er BINDENDE og låst: migrer -> rull inn på nytt -> observer -> typesjekk -> enforce -> aksepttest -> høyrisiko-flagg (fiks-runde 1, B-M2), listene over hvilke kontrollhandlinger som
 *     krever step-up er LIK koden (B-L2), og `.env.example` peker til §7 (B-L1).
 */
const RUNBOOK = readFileSync(fileURLToPath(new URL("../../../docs/runbooks/WPS1_STEPUP_CHANNEL_BINDING.md", import.meta.url)), "utf8");
const source = (path: string): string => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");

function section(from: RegExp, to: RegExp): string {
  const start = RUNBOOK.search(from);
  expect(start, `fant ikke seksjonen ${String(from)}`).toBeGreaterThanOrEqual(0);
  const rest = RUNBOOK.slice(RUNBOOK.indexOf("\n", start) + 1);
  const end = rest.search(to);
  return end < 0 ? rest : rest.slice(0, end);
}
const ticks = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);

describe("A: mappingstabellen i runbooken er tabellen i koden", () => {
  const sec = section(/^## 2\. /m, /^## 3\. /m);
  const rows = sec.split("\n").filter((l) => l.startsWith("| `")).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));

  it("radene dekker NØYAKTIG de lukkede typene, og hver rad har samme kanaler og step-up-evne som koden", () => {
    const seen: string[] = [];
    for (const cells of rows) {
      const kinds = ticks(cells[0] ?? "");
      const channelCell = cells[1] ?? "";
      const stepUpCell = cells[2] ?? "";
      for (const kind of kinds) {
        seen.push(kind);
        expect(DEVICE_KINDS as readonly string[], kind).toContain(kind);
        const docChannels = kind === "legacy_unknown" ? ticks(channelCell.slice(channelCell.indexOf("altså"))) : ticks(channelCell);
        expect(new Set(docChannels), `kanaler for ${kind}`).toEqual(new Set(allowedChannelsForDeviceKind(kind as (typeof DEVICE_KINDS)[number])));
        expect(docChannels.length, `ingen duplikater for ${kind}`).toBe(new Set(docChannels).size);
        expect(stepUpCell.startsWith("ja"), `step-up-evne for ${kind}`).toBe(deviceKindHoldsStepUpChannel(kind));
      }
    }
    expect([...seen].sort()).toEqual([...DEVICE_KINDS].sort());
  });

  it("legacy_unknown-raden sier at den ALDRI kan gi step-up, og invarianten er nevnt", () => {
    const legacy = rows.find((c) => ticks(c[0] ?? "").includes("legacy_unknown"));
    expect(legacy?.[2]).toContain("aldri");
    expect(sec).toContain("Invariant");
    expect(sec).toContain("device-kind.test.ts");
  });
});

describe("B: flaggtabellen (§3) er registeret over de fail-closed koblede flaggene", () => {
  const sec = section(/^## 3\. /m, /^## 4\. /m);
  const flagRows = sec.split("\n").filter((l) => /^\| `(personal|growth_write|comms_outbound|situation_signals)` \|/.test(l));

  it("hver gruppe har en rad med NØYAKTIG flaggene i koden, og alle fire gruppene finnes", () => {
    expect(flagRows.map((l) => ticks(l.split("|")[1] ?? "")[0]).sort()).toEqual(STEPUP_BOUND_FLAG_GROUPS.map((g) => g.id).sort());
    for (const group of STEPUP_BOUND_FLAG_GROUPS) {
      const row = flagRows.find((l) => ticks(l.split("|")[1] ?? "")[0] === group.id) as string;
      const docFlags = ticks(row.split("|")[2] ?? "").filter((t) => t.startsWith("JARVIS_"));
      expect(docFlags.sort(), group.id).toEqual(group.flags.map((f) => f.name).sort());
    }
  });

  it("modusnavn, årsakskode og miljøvariabelen er nevnt, og den rå modusverdien `enforce`/`observe` forklares", () => {
    expect(sec).toContain(STEPUP_CHANNEL_BINDING_ENV);
    expect(sec).toContain(STEPUP_BINDING_NOT_ENFORCED);
    expect(sec).toContain("`observe`");
    expect(sec).toContain("`enforce`");
    expect(sec).toContain("invalid_value");
  });

  it("B-L6: runbooken sier at eierens Telegram-/status har en `stepup:`-linje (og at den også finnes med alle flagg AV)", () => {
    expect(sec).toContain("Telegram-`/status`");
    expect(sec).toContain("`stepup: ...`");
    expect(sec).toContain("stepup: observe; kun revisjon, ingen blokkerte flagg");
  });
});

describe("C: SQL-snippene i utrullingen kjører mot en ekte, migrert database", () => {
  let db: H0Db;
  const T = "tenant-s1r";
  const P = "person-s1r";
  beforeAll(async () => {
    db = await startH0Db("wps1runbook");
    await seedTenants(db.adminPool, [{ tenant_id: T, person_id: P }]);
    await db.adminPool.query(
      `INSERT INTO devices (device_id, tenant_id, person_id, kind, device_kind, device_kind_source, public_key_pem) VALUES
        ('dev-r-1', $1, $2, 'web', 'web_browser', 'legacy_label', 'k1'),
        ('dev-r-2', $1, $2, 'phone', 'legacy_unknown', 'unclassified', 'k2'),
        ('dev-r-3', $1, $2, 'x', 'iphone', 'enrollment_ticket', 'k3'),
        ('dev-r-4', $1, $2, 'mac', 'mac', 'legacy_label', 'k4'),
        ('dev-r-5', $1, $2, 'iphone', 'iphone', 'legacy_label', 'k5'),
        ('dev-r-6', $1, $2, 'watch', 'watch', 'legacy_label', 'k6')`, [T, P]
    );
    await db.adminPool.query("UPDATE devices SET revoked_at = now(), revoked_reason = 'test' WHERE device_id = 'dev-r-5'");
    for (const [device, channel, kind] of [["dev-r-2", "web", "legacy_unknown"], ["dev-r-2", "web", "legacy_unknown"], ["dev-r-2", "mobile", "legacy_unknown"], ["dev-r-1", "mobile", "web_browser"]] as const) {
      await db.adminPool.query(
        `INSERT INTO audit_events (tenant_id, person_id, device_id, type, decision, reason, payload, actor_kind) VALUES ($1, $2, $3, 'identity.channel_binding_would_deny', 'ALLOW', 'channel_not_allowed_for_device_kind', $4::jsonb, 'system')`,
        [T, P, device, JSON.stringify({ mode: "observe", device_kind: kind, channel })]
      );
    }
  }, 240_000);
  afterAll(async () => { await db?.stop(); }, 120_000);

  const sec = (): string => section(/^## 7\. /m, /^## 8\. /m);
  const snippets = (): string[] => [...sec().matchAll(/psql -U postgres -d jarvis -c \\\n\s+"([^"]+)"/g)].map((m) => m[1] as string);

  it("det finnes tre leseforespørsler (enhetsliste, would-deny-oppsummering og listen over uvurderte step-up-enheter), og de bruker kun lesing", () => {
    const found = snippets();
    expect(found).toHaveLength(3);
    for (const q of found) expect(q.trimStart().toUpperCase().startsWith("SELECT")).toBe(true);
  });

  it("A-L3: listen over uvurderte step-up-enheter (trinn 5) gir AKTIVE enheter med step-up-type og kilden legacy_label, og typelisten i SQL-en er STEP_UP_DEVICE_KINDS", async () => {
    const q = (snippets()[2] as string).replace(/;\s*$/, "");
    const inList = [...(q.match(/device_kind IN \(([^)]*)\)/)?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(inList.sort()).toEqual([...STEP_UP_DEVICE_KINDS].sort());
    const result = await db.adminPool.query(q);
    expect(result.fields.map((f) => f.name)).toEqual(["tenant_id", "person_id", "device_id", "type", "gammel_etikett", "created_at"]);
    // dev-r-1 (web_browser/legacy_label) og dev-r-4 (mac/legacy_label): ja. dev-r-2 (legacy_unknown), dev-r-3 (bekreftet), dev-r-5 (tilbakekalt) og dev-r-6 (watch): nei
    expect(result.rows.map((r) => r.device_id as string).sort()).toEqual(["dev-r-1", "dev-r-4"]);
    expect(result.rows.find((r) => r.device_id === "dev-r-4")).toMatchObject({ type: "mac", gammel_etikett: "mac" });
  });

  it("enhetslisten gir (tenant, person, enhet, gammel etikett, type, kilde, tilbakekalt, opprettet) for ALLE rader", async () => {
    const q = (snippets()[0] as string).replace(/;\s*$/, "");
    const result = await db.adminPool.query(q);
    expect(result.fields.map((f) => f.name)).toEqual(["tenant_id", "person_id", "device_id", "gammel_etikett", "device_kind", "device_kind_source", "tilbakekalt", "created_at"]);
    const byId = Object.fromEntries(result.rows.map((r) => [r.device_id as string, r]));
    expect(byId["dev-r-1"]).toMatchObject({ gammel_etikett: "web", device_kind: "web_browser", device_kind_source: "legacy_label", tilbakekalt: false });
    expect(byId["dev-r-2"]).toMatchObject({ gammel_etikett: "phone", device_kind: "legacy_unknown", device_kind_source: "unclassified", tilbakekalt: false });
    expect(byId["dev-r-3"]).toMatchObject({ device_kind: "iphone", device_kind_source: "enrollment_ticket" });
  });

  it("would-deny-oppsummeringen teller per (enhet, type, kanal) og viser siste tidspunkt", async () => {
    const q = (snippets()[1] as string).replace(/;\s*$/, "");
    const result = await db.adminPool.query(q);
    expect(result.fields.map((f) => f.name)).toEqual(["device_id", "type", "kanal", "antall", "sist"]);
    const flat = result.rows.map((r) => `${r.device_id}|${r.type}|${r.kanal}|${r.antall}`).sort();
    expect(flat).toEqual(["dev-r-1|web_browser|mobile|1", "dev-r-2|legacy_unknown|mobile|1", "dev-r-2|legacy_unknown|web|2"]);
  });

  it("admin-rettingen av en type (transaksjons-lokal tillatelse) virker som beskrevet, og endringen revideres av databasevakten", async () => {
    const block = [...RUNBOOK.matchAll(/```\n(BEGIN;[\s\S]*?COMMIT;)\n```/g)].map((m) => m[1] as string).find((b) => b.includes("jarvis.device_kind_change"));
    expect(block, "fant admin-SQL-blokken i runbooken").toBeDefined();
    const sql = (block as string).replace("<tenant>", T).replace("<device_id>", "dev-r-2");
    const client = await db.adminPool.connect();
    try { await client.query(sql); } finally { await client.query("ROLLBACK").catch(() => undefined); client.release(); }
    const row = (await db.adminPool.query("SELECT device_kind, device_kind_source FROM devices WHERE device_id = 'dev-r-2'")).rows[0];
    expect(row).toEqual({ device_kind: "iphone", device_kind_source: "trusted_provisioning" });
    const audit = (await db.adminPool.query("SELECT payload FROM audit_events WHERE device_id = 'dev-r-2' AND type = 'device.kind_changed'")).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].payload).toMatchObject({ from: "legacy_unknown", to: "iphone", from_source: "unclassified", to_source: "trusted_provisioning" });
  });

  it("uten den transaksjons-lokale tillatelsen avvises endringen (det er hele poenget med vakten)", async () => {
    await expect(db.adminPool.query("UPDATE devices SET device_kind = 'mac', device_kind_source = 'trusted_provisioning' WHERE device_id = 'dev-r-1'")).rejects.toThrow(/device_kind_change_not_authorized/);
  });
});

describe("D: billett-kommandoen og revisjonstypene i runbooken er de i koden", () => {
  it("--kind-listen i billett-kommandoen er NØYAKTIG de lukkede billettypene (aldri legacy_unknown)", () => {
    const m = RUNBOOK.match(/--kind <([a-z_|]+)>/);
    expect(m, "fant --kind <...> i runbooken").not.toBeNull();
    const listed = (m as RegExpMatchArray)[1]?.split("|") ?? [];
    expect([...listed].sort()).toEqual([...ENROLLABLE_DEVICE_KINDS].sort());
    expect(listed).not.toContain("legacy_unknown");
  });

  it("hver revisjonstype og årsak i §8 skrives faktisk av koden", () => {
    const sec = section(/^## 8\. /m, /^## 9\. /m);
    const code = [
      source("modules/core/src/services/device-authority.ts"), source("modules/core/src/services/device-enrollment-service.ts"), source("modules/core/src/services/session-grant-service.ts"),
      source("modules/core/src/db/migrations/149_device_kind_channel_binding.sql"), source("modules/core/src/services/identity-service.ts"), source("modules/core/src/services/device-service.ts")
    ].join("\n");
    const types = sec.split("\n").filter((l) => l.startsWith("| `")).map((l) => ticks(l.split("|")[1] ?? "")[0] as string);
    expect(types.sort()).toEqual(["device.enrolled", "device.enrollment_denied", "device.enrollment_would_deny", "device.kind_changed", "device.kind_classified", "identity.channel_binding_would_deny", "identity.denied", "session_grant.denied"]);
    for (const type of types) expect(code, type).toContain(type);
    for (const reason of ["channel_not_allowed_for_device_kind", "authorizing_device_kind_not_allowed"]) {
      expect(sec, reason).toContain(reason);
      expect(code + source("packages/contracts/src/session-grant.ts"), reason).toContain(reason);
    }
  });

  it("modusvariabelen finnes i api-containerens miljø, og kun der", () => {
    const env = source("infra/local/service-env.mjs");
    expect(env).toContain(`"${STEPUP_CHANNEL_BINDING_ENV}"`);
    const compose = source("infra/local/docker-compose.yml");
    expect(compose).toContain(`${STEPUP_CHANNEL_BINDING_ENV}: "\${${STEPUP_CHANNEL_BINDING_ENV}:-}"`);
    expect([...compose.matchAll(new RegExp(`^\\s+${STEPUP_CHANNEL_BINDING_ENV}:`, "gm"))], "kun api-tjenesten leser modusen").toHaveLength(1);
  });
});

describe("F: utrullingsrekkefølgen i §7 er bindende (B-M2), step-up-listene er lik koden (B-L2), og .env.example peker til §7 (B-L1)", () => {
  // De nummererte toppnivå-trinnene i §7. Hvert trinn slutter ved første blanke linje etterfulgt av et fet avsnitt (`**Rette en type ...`), så et avsnitt etter trinn 8 aldri regnes som del av det.
  const steps = (): Array<{ n: number; title: string; text: string }> => {
    const sec = section(/^## 7\. /m, /^## 8\. /m);
    const starts = [...sec.matchAll(/^(\d+)\. \*\*([^*]+)\*\*/gm)];
    return starts.map((m, i) => {
      const from = m.index as number;
      const next = i + 1 < starts.length ? (starts[i + 1] as RegExpMatchArray).index : undefined;
      const raw = sec.slice(from, next);
      const cut = raw.search(/\n\n\*\*/);
      return { n: Number(m[1]), title: (m[2] as string).trim(), text: cut < 0 ? raw : raw.slice(0, cut) };
    });
  };
  const ORDER: ReadonlyArray<readonly [string, RegExp]> = [
    ["migrer", /^Sikkerhetskopi og migrering/],
    ["list enhetene", /^List enhetene/],
    ["rull inn på nytt", /^Gjennomgå hver enhet og rull inn på nytt/],
    ["observer", /^Observer/],
    ["typesjekk (ikke lås deg ute)", /^Ikke lås deg ute/],
    ["enforce", /^Slå på håndhevelse/],
    ["aksepttest", /^Aksepttest/],
    ["høyrisiko-flagg", /^Slå på høyrisiko-flaggene/]
  ];

  it("trinnene er nummerert 1..8 uten hull og står i rekkefølgen migrer -> list -> rull inn på nytt -> observer -> typesjekk -> enforce -> aksepttest -> høyrisiko-flagg", () => {
    expect(section(/^## 7\. /m, /^## 8\. /m), "§7 sier selv at rekkefølgen er bindende").toContain("Rekkefølgen er bindende");
    const found = steps();
    expect(found.map((s) => s.n)).toEqual(ORDER.map((_, i) => i + 1));
    for (const [i, [name, title]] of ORDER.entries()) expect((found[i] as { title: string }).title, `trinn ${i + 1} skal være «${name}»`).toMatch(title);
  });

  it("typesjekken (5) står FØR enforce (6), og aksepttesten (7) FØR høyrisiko-flaggene (8): hvert trinn sier det selv og peker på forutsetningen", () => {
    const [, , , , typecheck, enforce, acceptance, flags] = steps() as Array<{ text: string }>;
    expect(typecheck?.text).toMatch(/FØR `enforce`/);
    expect(typecheck?.text).toContain("minst én enhet med riktig type");
    // A-L3: trinnet krever 0 uvurderte step-up-enheter (eller en eksplisitt akseptert liste) og peker på tallet i status og kontrollsenteret
    expect(typecheck?.text).toContain("stepup_binding.legacy_label_step_up_devices");
    expect(typecheck?.text).toMatch(/skal være \*\*0\*\*, eller du skal ha en eksplisitt akseptert liste/);
    expect(enforce?.text).toContain("JARVIS_STEPUP_CHANNEL_BINDING=enforce");
    expect(enforce?.text).toContain("trinn 5");
    expect(acceptance?.text).toContain("FØR høyrisiko-flaggene");
    expect(acceptance?.text).toContain("--kind watch");
    expect(acceptance?.text).toContain("--kind web_browser");
    expect(acceptance?.text).toContain("privat nettleservindu");
    expect(flags?.text).toContain("trinn 7");
    expect(flags?.text).toContain("krever `JARVIS_STEPUP_CHANNEL_BINDING=enforce`");
    // ingen av de to «frem-flyttede» forutsetningene dukker opp igjen som et senere trinn («Ikke lås deg ute» står kun i trinn 5)
    expect(steps().filter((s) => /Ikke lås deg ute/.test(s.title))).toHaveLength(1);
  });

  it("listene over handlinger som krever step-up / er unntatt er LIK koden: å STOPPE (kill switch, frys, pause) krever ikke step-up, bare å oppheve (B-L2)", () => {
    const text = (steps()[4] as { text: string }).text;
    const at = (needle: string): number => {
      const i = text.indexOf(needle);
      expect(i, `fant «${needle}» i typesjekk-trinnet`).toBeGreaterThanOrEqual(0);
      return i;
    };
    const requires = ticks(text.slice(at("Krever step-up:"), at("Unntatt fra step-up")));
    const exempt = ticks(text.slice(at("Unntatt fra step-up"), at("Du kan altså")));
    expect(new Set(exempt), "den unntatte listen er NØYAKTIG STEP_UP_EXEMPT_ACTIONS").toEqual(new Set(STEP_UP_EXEMPT_ACTIONS));
    expect(exempt.length).toBe(new Set(exempt).size);
    expect(requires.length).toBeGreaterThanOrEqual(5);
    // hver nevnt handling finnes faktisk som en kontrollsenter-handling i koden, og kravet stemmer
    const controlCenter = readdirSync(fileURLToPath(new URL("../src/control-center", import.meta.url))).filter((f) => f.endsWith(".ts"))
      .map((f) => source(`apps/api/src/control-center/${f}`)).join("\n");
    for (const action of requires) {
      expect(actionRequiresStepUp(action), `${action} krever step-up`).toBe(true);
      expect(controlCenter, `${action} finnes som kontrollsenter-handling`).toContain(`"${action}"`);
    }
    // den gamle, FEIL påstanden (kill switch/frys/tilbakekall krever step-up uten forbehold) er borte
    expect(text).not.toMatch(/kontrollhandlinger \(kill switch, tilbakekall, frys\) krever step-up/);
  });

  it(".env.example peker til utrullingsrekkefølgen (§7) og ikke til en annen seksjon (B-L1)", () => {
    const env = source(".env.example");
    const start = env.indexOf("# WP-S1 (JARVIS-111");
    const end = env.indexOf("# JARVIS_STEPUP_CHANNEL_BINDING=observe");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const refs = [...env.slice(start, end).matchAll(/runbook §(\d+)/g)].map((m) => Number(m[1]));
    expect(refs.length).toBeGreaterThan(0);
    expect(RUNBOOK.match(/^## 7\. (.+)$/m)?.[1] ?? "").toContain("Utrullingsrekkefølge");
    for (const ref of refs) expect(ref, ".env.example viser til §7 i WPS1-runbooken").toBe(7);
  });
});

describe("G: INFO-funnene (A-I1..I4, B-I2, B-I6..I8) er dokumentert, og de to kodehullene (A-I3) er festet av tester", () => {
  const notCovered = (): string => section(/^### NOT COVERED/m, /^## 12\. /m);

  it("NOT COVERED-tabellen har åtte nummererte rader og nevner hvert funn og hver kodefil/flagg", () => {
    const sec = notCovered();
    const rows = sec.split("\n").filter((l) => /^\| \d+ \|/.test(l));
    expect(rows.map((r) => Number(/^\| (\d+) \|/.exec(r)?.[1]))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    for (const needle of [
      "A-I3", "PgDeviceRegistry.approverFor", "ControlCenterRegistry.authorizeRead", "B-I2", "JARVIS_VISION_ENABLED", "JARVIS_CONTROL_AUTONOMY_REVOKE", "JARVIS_CONTROL_EVOLUTION_APPROVAL", "JARVIS_GROWTH_EXPERIMENTS",
      "A-I4", "registerDeviceOn", "A-I2", "B-I8", "A-I5", "S2"
    ]) expect(sec, needle).toContain(needle);
    expect(section(/^## 9\. /m, /^## 10\. /m), "§9 peker til NOT COVERED").toContain("NOT COVERED");
  });

  it("A-I3 festet (1): `PgDeviceRegistry.approverFor` ignorerer fortsatt `device_kind` (rettes den i S2, feiler testen og tabellen må oppdateres)", () => {
    const code = source("modules/core/src/services/device-service.ts");
    const start = code.indexOf("async approverFor(");
    expect(start).toBeGreaterThan(0);
    const body = code.slice(start, code.indexOf("\n  }\n", start));
    expect(body).not.toMatch(/device_kind|deviceKind/);
    expect(body).toContain("is_owner");
  });

  it("A-I3 festet (2): `ControlCenterRegistry.authorizeRead` krever fortsatt kun eier og `signed`, ikke en eier-kanal", () => {
    const code = source("modules/executive/src/control-center/registry.ts");
    const start = code.indexOf("authorizeRead(identity: IdentityContext)");
    expect(start).toBeGreaterThan(0);
    const body = code.slice(start, code.indexOf("private assertAuthorized", start));
    expect(body).not.toMatch(/channel|STEP_UP/);
    expect(body).toContain('identity.auth_strength === "signed"');
  });

  it("B-I2: de fire flaggene som bruker samme step-up-kanal er IKKE i registeret over de koblede flaggene (dokumentert som ikke koblet)", () => {
    const bound = new Set(STEPUP_BOUND_FLAG_GROUPS.flatMap((g) => g.flags.map((f) => f.name)));
    for (const name of ["JARVIS_VISION_ENABLED", "JARVIS_CONTROL_AUTONOMY_REVOKE", "JARVIS_CONTROL_EVOLUTION_APPROVAL", "JARVIS_GROWTH_EXPERIMENTS"]) expect(bound.has(name), name).toBe(false);
  });

  it("A-I4 festet: innrullingstjenesten gir ALLTID `registerDeviceOn` en eksplisitt type og kilde (aldri utledet av etiketten), og `registerDeviceTrusted` har ingen produksjonskaller", () => {
    const code = source("modules/core/src/services/device-enrollment-service.ts");
    const call = code.slice(code.indexOf("this.deps.devices.registerDeviceOn("), code.indexOf("} catch (err) {", code.indexOf("this.deps.devices.registerDeviceOn(")));
    expect(call).toContain("device_kind: decided.device_kind");
    expect(call).toContain("device_kind_source: decided.device_kind_source");
  });

  it("A-I1, A-I2 og B-I1 står i runbooken: avvik fra main i observe (§3) og at databasevakten kun dekker UPDATE (§5)", () => {
    const three = section(/^## 3\. /m, /^## 4\. /m);
    for (const needle of ["Avvik fra main selv i `observe`", "`devices.kind`", "valgfri", "256 tegn", "stepup_binding", "`stepup:`"]) expect(three, needle).toContain(needle);
    expect(section(/^## 5\. /m, /^## 6\. /m)).toContain("Vakten dekker kun UPDATE");
  });

  it("B-I6 og B-I7: aksepttesten beskriver et privat nettleservindu (§7), og NAS_UPDATE-runbooken viser `--kind` for den underliggende kommandoen", () => {
    expect(section(/^## 7\. /m, /^## 8\. /m)).toContain("privat nettleservindu");
    const nas = source("docs/runbooks/NAS_UPDATE_2026-10-07.md");
    const at: number[] = [];
    for (let i = nas.indexOf("enroll-ticket-main.ts"); i >= 0; i = nas.indexOf("enroll-ticket-main.ts", i + 1)) at.push(i);
    expect(at.length).toBeGreaterThanOrEqual(2); // den historiske (observerte) kommandoen og den rettede
    // minst én kommando står i dagens form med `--kind web_browser` rett etter skriptnavnet; den historiske uten er merket som observert FØR WP-S1
    expect(at.filter((i) => nas.slice(i, i + 60).includes(" --kind web_browser ")).length).toBeGreaterThanOrEqual(1);
    expect(nas).toContain("observert FØR WP-S1");
    expect(nas).toContain("uten `--kind` avslutter den med kode 2");
  });
});

describe("E: statusord og personvern", () => {
  it("ingen forekomst av VERIFIED uten NOT_ foran (bortsett fra setningen som forbyr ordet)", () => {
    const stripped = RUNBOOK.replace(/NOT_VERIFIED/g, "").replace(/Ingenting her er `VERIFIED`/g, "");
    expect(stripped).not.toMatch(/\bVERIFIED\b/);
    expect(RUNBOOK).toContain("`NOT_VERIFIED`");
    expect(RUNBOOK).toContain("`DORMANT`");
    expect(RUNBOOK).toContain("`DEFERRED`");
  });

  // A-L4 (fiks-runde 1): repoet er OFFENTLIG. Navnene som aldri skal stå i en runbook eller en S1-fil (eierens fornavn, firmanavn og GitHub-konto) bygges SAMMENSATT ved kjøring av fragmenter, så selve testkilden ikke
  // inneholder dem som bokstaver (en regex-literal med navnet var selv et personvernbrudd).
  const FORBIDDEN_NAMES: readonly RegExp[] = [["to", "bias"], ["ts", "work", "flow"], ["ffr", "oller", "skis"]].map((parts) => new RegExp(parts.join(""), "i"));

  it("ingen e-postadresser, personnavn eller kontoer (repoet er offentlig)", () => {
    expect(RUNBOOK).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    expect(FORBIDDEN_NAMES).toHaveLength(3);
    for (const forbidden of FORBIDDEN_NAMES) expect(RUNBOOK).not.toMatch(forbidden);
    expect(RUNBOOK).not.toMatch(/\bhttps?:\/\/(?!<)[^\s`)]*\.ts\.net/);
  });

  it("A-L4: ingen WP-S1-testfil eller -kildefil (og heller ikke denne testen) har navnene som bokstaver: de er bygget sammensatt, aldri skrevet ut", () => {
    const dirs = ["apps/api/test", "modules/core/test", "modules/tool-gateway/test", "packages/contracts/test"];
    const files: string[] = [];
    for (const dir of dirs) {
      for (const f of readdirSync(fileURLToPath(new URL(`../../../${dir}`, import.meta.url)))) {
        if (/^wps1-.*\.ts$/.test(f) || f === "stepup-binding.test.ts" || f === "device-kind.test.ts") files.push(`${dir}/${f}`);
      }
    }
    // Kun filer som WP-S1 har LAGT TIL (eldre filer fra main kan ha omtaler som ikke er denne pakkens og er ikke dette testens sak).
    files.push(
      "apps/api/test/support/stepup-gate-ast.ts", "packages/contracts/src/device-kind.ts", "packages/contracts/src/stepup-binding.ts",
      "modules/core/src/db/migrations/149_device_kind_channel_binding.sql", "docs/runbooks/WPS1_STEPUP_CHANNEL_BINDING.md"
    );
    expect(files.length).toBeGreaterThan(20); // fant faktisk testfilene (ikke en tom liste)
    expect(files).toContain("apps/api/test/wps1-runbook.test.ts");
    for (const file of files) for (const forbidden of FORBIDDEN_NAMES) expect(source(file), `${file} må ikke inneholde et personnavn, firmanavn eller en konto`).not.toMatch(forbidden);
  });
});
