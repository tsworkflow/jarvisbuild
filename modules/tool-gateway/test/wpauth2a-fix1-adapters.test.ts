import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { JsonValue } from "@jarvis/contracts";
import { KillSwitch, OwnerControls, PolicyGateway } from "@jarvis/policy";
import {
  GithubTransport,
  GoogleDriveTransport,
  ToolGateway,
  createClassCPipeline,
  defaultClassCAdapters,
  firstWaveTools,
  resetGoogleAccessTokenCache,
  type ClassCMode,
  type ToolResult
} from "@jarvis/tool-gateway";
import { HARNESS_IDENTITY } from "./support/class-c-baseline-harness.ts";
import { FAKE_DRIVE_ROOT_ID, FakeDrive, FakeGithub, installFakeVendors } from "./support/class-c-fake-vendors.ts";
import { startClassCTestDb, type ClassCTestDb } from "./support/class-c-test-db.ts";

/**
 * WP-AUTH2a fiks-runde 1 (adapterne mot de EKTE transportene og tilstandsfulle falske leverandører, ekte embedded Postgres): B-M1 (Drive-aliaset `root`), B-L1 (`parent_folder_id: ""`), B-L2 (GitHub-former transporten godtar),
 * B-L3 (idempotent PR-treff uavhengig av ordlyden i 422), B-L5 (ingen fritekst i bevis), B-L7 (ett retry for readback), B-L10 (eksplisitte forventninger) og B-M2-hullene D06/D19.
 * Leverandørsemantikken som fakene modellerer (alias `root`, GitHubs dokumenterte 422-form, kryss-fork-head) er IKKE VERIFISERT mot ekte leverandører uten nett.
 */
const SECRET = ["tok", "en-", "A1B2C3D4E5F6G7"].join("");
const fp = (text: string): { sha256_12: string; length: number } => ({ sha256_12: createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12), length: text.length });
let db: ClassCTestDb;
let github: FakeGithub;
let drive: FakeDrive;
let restore: () => void;

beforeAll(async () => {
  db = await startClassCTestDb();
  process.env["JARVIS_GOOGLE_CLIENT_ID"] = "client-id-test";
  process.env["JARVIS_GOOGLE_CLIENT_SECRET"] = "client-secret-test";
}, 240_000);
afterAll(async () => { await db?.stop(); }, 120_000);
beforeEach(() => {
  github = new FakeGithub();
  drive = new FakeDrive();
  resetGoogleAccessTokenCache();
  restore = installFakeVendors({ github, drive });
});
afterEach(() => restore());

let counter = 0;
function rig(mode: ClassCMode): { gw: ToolGateway; run(tool: string, action: string, parameters: Record<string, JsonValue>, key?: string): Promise<ToolResult> } {
  const killSwitch = new KillSwitch();
  const policy = new PolicyGateway({ devices: { approverFor: async () => undefined }, nonces: { consume: async () => true }, killSwitch, authority: { owner_person_id: "person-owner", owner_tenants: ["tenant-a"] } });
  const gw = new ToolGateway(db.appPool, policy, { name: "t", get: async () => SECRET }, new OwnerControls(killSwitch), undefined, {
    classDPipeline: { enforce: true, notifier: { ready: () => true, notify: async () => undefined } },
    credentialBinding: { owner_person_id: "person-owner", owner_tenants: ["tenant-a"], internalRefs: new Set<string>() },
    ...(mode === "off" ? {} : { classCPipeline: createClassCPipeline({ mode, adapters: defaultClassCAdapters(), readbackRetryDelayMs: 1 }) })
  });
  for (const def of firstWaveTools({ github: new GithubTransport(), drive: new GoogleDriveTransport("owner@example.invalid") })) gw.register(def);
  return {
    gw,
    run: (tool, action, parameters, key = `fix1-ad-${(counter += 1)}-${Math.random().toString(36).slice(2)}`) => gw.execute({ identity: HARNESS_IDENTITY, tool_id: tool, action, parameters, idempotency_key: key })
  };
}

async function mark(): Promise<number> { return Number((await db.adminPool.query("SELECT COALESCE(MAX(audit_id), 0) AS m FROM audit_events")).rows[0].m); }
async function auditSince(watermark: number): Promise<Array<{ type: string; reason: string | null; payload: Record<string, unknown> }>> {
  return (await db.adminPool.query("SELECT type, reason, payload FROM audit_events WHERE audit_id > $1 AND tenant_id = 'tenant-a' ORDER BY audit_id", [watermark])).rows as never;
}
async function ledger(key: string): Promise<{ status: string; postcondition_reason: string | null } | undefined> {
  return (await db.adminPool.query("SELECT status, postcondition_reason FROM tool_executions WHERE idempotency_key = $1", [key])).rows[0] as never;
}
const classC = (row: { payload: Record<string, unknown> } | undefined): Record<string, any> => (row?.payload["class_c"] ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const lastClassC = async (w: number): Promise<Record<string, any>> => // eslint-disable-line @typescript-eslint/no-explicit-any
  classC((await auditSince(w)).filter((a) => ["tool.executed", "tool.postcondition_unverified", "tool.denied", "tool.failed"].includes(a.type)).at(-1));

const PR = { repo: "owner/repo", branch: "feature/x", title: "Endring av rapport", base: "main" };

describe("B-M1: Drive-aliaset `root` gir ikke falsk unverified (fakeen modellerer at leverandøren alltid svarer med den KANONISKE rot-id-en)", () => {
  it("fakeen oppløser `root` til den kanoniske id-en og har ingen mappe med den bokstavelige id-en `root`", async () => {
    expect(drive.files.has("root")).toBe(false);
    const res = await fetch("https://www.googleapis.com/drive/v3/files/root?fields=id");
    expect(((await res.json()) as { id: string }).id).toBe(FAKE_DRIVE_ROOT_ID);
  });

  it("move til `root`: filen flyttes, enforce er VERIFISERT mot den kanoniske id-en (før-lesingen av målmappen), ledger `succeeded`; rollback flytter tilbake til forrige mappe", async () => {
    const r = rig("enforce");
    const w = await mark();
    const key = "fix1-m1-move";
    expect(await r.run("drive", "move", { file_id: "file-1", new_parent_folder_id: "root" }, key)).toMatchObject({ ok: true, external_id: "file-1" });
    expect(drive.files.get("file-1")?.parents).toEqual([FAKE_DRIVE_ROOT_ID]);
    expect((await ledger(key))?.status).toBe("succeeded");
    const block = await lastClassC(w);
    expect(block).toMatchObject({
      verdict: "verified", violations: [], before: { context: { destination_id: FAKE_DRIVE_ROOT_ID } },
      diff: [{ path: "parents", before: ["folder-a"], after: [FAKE_DRIVE_ROOT_ID] }],
      rollback: { kind: "compensating_action", steps: [{ tool_id: "drive", action: "move", parameters: { file_id: "file-1", new_parent_folder_id: "folder-a" } }] }
    });
    expect(block["expected"][0]).toEqual({ path: "parents", op: "equals", value: [FAKE_DRIVE_ROOT_ID] });
  });

  it("move til `root` når filen allerede ligger i rotmappen: rollback er `none` (sammenlignes mot den kanoniske id-en, ikke strengen `root`)", async () => {
    drive.put({ id: "rotfil", name: "r.txt", mimeType: "text/plain", parents: [FAKE_DRIVE_ROOT_ID] });
    const w = await mark();
    expect((await rig("enforce").run("drive", "move", { file_id: "rotfil", new_parent_folder_id: "root" })).ok).toBe(true);
    expect((await lastClassC(w))["rollback"]).toMatchObject({ kind: "none", steps: [] });
  });

  it("move med den kanoniske id-en direkte er fortsatt verifisert (uendret oppførsel)", async () => {
    expect((await rig("enforce").run("drive", "move", { file_id: "file-1", new_parent_folder_id: FAKE_DRIVE_ROOT_ID })).ok).toBe(true);
    expect((await rig("enforce").run("drive", "move", { file_id: "note-1", new_parent_folder_id: "folder-b" })).ok).toBe(true);
  });

  it("create_file med parent_folder_id=`root`: filen opprettes, enforce er verifisert, og filen finnes NØYAKTIG én gang (samme nøkkel gir deduplicated; ingen duplikat)", async () => {
    const r = rig("enforce");
    const key = "fix1-m1-create";
    const first = await r.run("drive", "create_file", { name: "rot.txt", content: "x", parent_folder_id: "root" }, key);
    expect(first).toMatchObject({ ok: true });
    expect([...drive.files.values()].filter((f) => f.name === "rot.txt")).toHaveLength(1);
    expect([...drive.files.values()].find((f) => f.name === "rot.txt")?.parents).toEqual([FAKE_DRIVE_ROOT_ID]);
    expect(await r.run("drive", "create_file", { name: "rot.txt", content: "x", parent_folder_id: "root" }, key)).toMatchObject({ ok: true, deduplicated: true });
    expect([...drive.files.values()].filter((f) => f.name === "rot.txt")).toHaveLength(1);
  });

  it("observe og flagg AV gir samme sluttilstand (flyttet) uten falskt avvik registrert", async () => {
    const w = await mark();
    expect((await rig("observe").run("drive", "move", { file_id: "file-1", new_parent_folder_id: "root" })).ok).toBe(true);
    expect((await lastClassC(w))["would_block"]).toEqual([]);
    expect((await rig("off").run("drive", "move", { file_id: "note-1", new_parent_folder_id: "root" })).ok).toBe(true);
  });
});

describe("B-L1: parent_folder_id: \"\" oppfører seg som i main (opprettes i standardmappen) også i enforce", () => {
  it("create_file med tom forelder: ok i AV, observe og enforce; ingen forelder-lesing; filen havner i rotmappen", async () => {
    for (const mode of ["off", "observe", "enforce"] as const) {
      drive.requests.length = 0;
      const res = await rig(mode).run("drive", "create_file", { name: `tom-${mode}.txt`, parent_folder_id: "" });
      expect(res.ok, mode).toBe(true);
      expect([...drive.files.values()].find((f) => f.name === `tom-${mode}.txt`)?.parents, mode).toEqual([FAKE_DRIVE_ROOT_ID]);
      if (mode !== "off") expect(drive.requests.filter((q) => q.startsWith("GET")), mode).toHaveLength(1); // kun readback: ingen lesing av en forelder
    }
  });
});

describe("B-L2: GitHub-former transporten godtar blokkeres ikke av adapteren", () => {
  it("repo med omsluttende blanke (transporten trimmer): enforce lykkes, og rollback-planen bærer det normaliserte repoet", async () => {
    const w = await mark();
    expect((await rig("enforce").run("github", "create_pr", { ...PR, repo: " owner/repo " })).ok).toBe(true);
    expect(github.prs).toHaveLength(1);
    expect((await lastClassC(w))["rollback"]["steps"][0]["parameters"]["repo"]).toBe("owner/repo");
    expect(await rig("enforce").run("github", "create_pr", { ...PR, branch: "feature/y", repo: "owner/ repo" })).toEqual({ ok: false, reason: "class_c_target_invalid:repo_invalid" });
  });

  it("kryss-fork-head `eier:gren`: head-lesingen hoppes over (advarsel), PR-en opprettes med head uendret, readback sammenligner grennavnet, og enforce er verifisert", async () => {
    const w = await mark();
    const res = await rig("enforce").run("github", "create_pr", { ...PR, branch: "forkeier:feature/x" });
    expect(res).toMatchObject({ ok: true });
    expect(github.requests.filter((q) => q.startsWith("GET /branches"))).toEqual(["GET /branches/main"]); // kun base; head ligger i forken
    expect(github.prs[0]).toMatchObject({ head: "feature/x", headOwner: "forkeier" });
    const block = await lastClassC(w);
    expect(block).toMatchObject({ verdict: "verified", preflight: { warnings: ["head_cross_fork_unchecked"] }, before: { state: { pr: null }, context: { head_sha: null } }, after: { state: { pr: { head_ref: "feature/x", number: 1 } } } });
  });

  it("`eier:gren` der eier er repoets egen eier er samme-repo-formen: head leses som vanlig (og en manglende gren blokkerer)", async () => {
    expect((await rig("enforce").run("github", "create_pr", { ...PR, branch: "owner:feature/x" })).ok).toBe(true);
    expect(github.requests).toContain("GET /branches/feature%2Fx");
    expect(await rig("enforce").run("github", "create_pr", { ...PR, branch: "owner:finnes-ikke" })).toEqual({ ok: false, reason: "class_c_target_not_found:head" });
  });

  it("ugyldige head-former (tom eier, tom gren, blanke) avvises uten nettverkskall; head = base gjelder kun samme-repo-formen", async () => {
    const r = rig("enforce");
    for (const branch of [":feature/x", "forkeier:", "a b:c", "x:y z"]) expect(await r.run("github", "create_pr", { ...PR, branch }), branch).toEqual({ ok: false, reason: "class_c_target_invalid:branch_invalid" });
    expect(github.requests).toEqual([]);
    expect(await r.run("github", "create_pr", { ...PR, branch: "owner:main" })).toEqual({ ok: false, reason: "class_c_target_invalid:head_equals_base" });
    github.forkBranches.add("forkeier:main");
    expect((await r.run("github", "create_pr", { ...PR, branch: "forkeier:main" })).ok).toBe(true); // en fork sin `main` mot upstream `main` er en vanlig PR
  });

  it("kryss-fork-head: samme kall to ganger (ny nøkkel) er et idempotent treff via riktig head-form i oppslaget (`forkeier:gren`, ikke `owner:forkeier:gren`)", async () => {
    const r = rig("enforce");
    expect((await r.run("github", "create_pr", { ...PR, branch: "forkeier:feature/x" })).ok).toBe(true);
    const again = await r.run("github", "create_pr", { ...PR, branch: "forkeier:feature/x" });
    expect(again).toMatchObject({ ok: true, external_id: "1" });
    expect(github.prs).toHaveLength(1);
    expect(github.requests.some((q) => q.includes("head=forkeier%3Afeature%2Fx"))).toBe(true);
    expect(github.requests.some((q) => q.includes("owner%3Aforkeier"))).toBe(false);
  });
});

/** Transportens eget 422-oppslag (liste-API-et med `head=`); pipelinens egen lesing (`list_pull_requests`: `per_page=50`) har ikke `head=` og telles ikke. */
const lookupsOf = (): number => github.requests.filter((q) => q.startsWith("GET /pulls?state=open&head=")).length;

describe("B-L3: idempotent PR-treff avhenger IKKE av ordlyden i 422-meldingen (dokumentert form, gammel form og ugjenkjennelig form) - KUN i enforce; flagg AV og observe er main (N-2)", () => {
  for (const style of ["documented", "legacy", "opaque"] as const) {
    for (const mode of ["off", "observe", "enforce"] as const) {
      const asMain = mode !== "enforce" && style !== "legacy";
      it(`${style} / ${mode}: ${asMain ? "flagg AV og observe er main: kun den gamle formen gjenkjennes, ellers en uendret 422 uten oppslag" : "en åpen PR for samme head/base gir et idempotent treff (created:false), ingen duplikat-PR"}`, async () => {
        github.duplicateStyle = style;
        github.prs.push({ number: 5, title: "Annen tittel", state: "open", draft: false, head: "feature/x", base: "main", merged: false, body: null });
        const w = await mark();
        const res = await rig(mode).run("github", "create_pr", PR);
        if (asMain) {
          // N-2: uten enforce kjører main sin kode ordrett (regex mot `message`, ingen oppslag): den dokumenterte og den ugjenkjennelige formen er en vanlig 422 (også i observe: utfallsnøytral)
          expect(res).toEqual({ ok: false, reason: "tool_failed:github_api_error_422:Validation Failed" });
          expect(lookupsOf()).toBe(0);
          expect(github.prs).toHaveLength(1);
          return;
        }
        expect(res).toMatchObject({ ok: true, external_id: "5" });
        expect(github.prs).toHaveLength(1);
        if (mode === "enforce") expect(await lastClassC(w)).toMatchObject({ verdict: "verified", rollback: { kind: "none" } });
      });
    }

    it(`${style}: observe er UTFALLSNØYTRAL - samme resultat, samme antall PR-er og samme oppslag i transporten som med flagg AV; kun enforce slår opp ved en 422`, async () => {
      github.duplicateStyle = style;
      const seen: Record<string, { res: ToolResult; lookups: number; prs: number }> = {};
      for (const mode of ["off", "observe", "enforce"] as const) {
        github.requests.length = 0;
        github.prs.length = 0;
        github.prs.push({ number: 5, title: "Annen tittel", state: "open", draft: false, head: "feature/x", base: "main", merged: false, body: null });
        const res = await rig(mode).run("github", "create_pr", PR);
        seen[mode] = { res, lookups: lookupsOf(), prs: github.prs.length };
      }
      expect(seen["observe"]).toEqual(seen["off"]);
      // enforce gjør det den skal: for en ikke-gjenkjent form (dokumentert/ugjenkjennelig) slås en åpen PR opp og treffet er idempotent
      if (style === "legacy") expect(seen["enforce"]?.lookups).toBe(seen["off"]?.lookups); // gammel form: main slår også opp
      else { expect(seen["off"]?.lookups).toBe(0); expect(seen["enforce"]?.lookups).toBe(1); expect(seen["enforce"]?.res).toMatchObject({ ok: true, external_id: "5" }); }
    });
  }

  it("en 422 som IKKE er et duplikat (head finnes ikke): den opprinnelige feilen rekastes uendret, også når oppslaget selv feiler - og ingenting opprettes (flagg AV og observe: ingen oppslag; enforce: oppslag)", async () => {
    github.forkBranches.clear();
    const off = await rig("off").run("github", "create_pr", { ...PR, branch: "forkeier:finnes-ikke" });
    expect(off).toEqual({ ok: false, reason: "tool_failed:github_api_error_422:Validation Failed" });
    expect(lookupsOf()).toBe(0); // flagg AV: main slår ikke opp
    const observing = await rig("observe").run("github", "create_pr", { ...PR, branch: "forkeier:finnes-ikke" });
    expect(observing).toEqual(off); // observe er utfallsnøytral
    expect(lookupsOf()).toBe(0); // ... også i oppslag
    github.failures.set("GET /pulls?state=open&head=", 403); // oppslaget feiler også: den opprinnelige 422 er fortsatt svaret
    const failingLookup = await rig("enforce").run("github", "create_pr", { ...PR, branch: "forkeier:finnes-ikke" });
    expect(failingLookup).toEqual({ ok: false, reason: "tool_failed:github_api_error_422:Validation Failed" });
    expect(lookupsOf()).toBe(1); // enforce slo opp (og oppslaget feilet)
    expect(github.prs).toHaveLength(0);
  });

  it("duplikat der oppslaget feiler: feilen fra oppslaget (ikke en stille suksess) - samme oppførsel som før for gjenkjente duplikater (enforce; flagg AV og observe gir main sin 422 uten oppslag)", async () => {
    github.prs.push({ number: 5, title: "x", state: "open", draft: false, head: "feature/x", base: "main", merged: false, body: null });
    github.failures.set("GET /pulls?state=open&head=", 403);
    const res = await rig("enforce").run("github", "create_pr", PR);
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toContain("github_api_error_403");
    for (const mode of ["off", "observe"] as const) {
      expect(await rig(mode).run("github", "create_pr", PR), mode).toEqual({ ok: false, reason: "tool_failed:github_api_error_422:Validation Failed" });
    }
  });

  it("en LUKKET PR for samme head/base er ikke et duplikat og ikke et idempotent treff: en ny PR opprettes", async () => {
    github.prs.push({ number: 9, title: "x", state: "closed", draft: false, head: "feature/x", base: "main", merged: false, body: null });
    expect(await rig("enforce").run("github", "create_pr", PR)).toMatchObject({ ok: true, external_id: "1" });
    expect(github.prs.map((p) => [p.number, p.state])).toEqual([[9, "closed"], [1, "open"]]);
  });
});

describe("B-L5: PR-tittel og Drive-filnavn står aldri som fritekst i audit eller ledger (avtrykk + lengde)", () => {
  it("create_pr, create_file, rename, move og trash: verken tittel eller navn finnes i noen audit-rad eller ledger-kolonne; avtrykkene er de forventede", async () => {
    const r = rig("enforce");
    const w = await mark();
    const title = "Kundenavn AS kontrakt 2026";
    const name = "Personlig fil Kari.txt";
    expect((await r.run("github", "create_pr", { ...PR, title })).ok).toBe(true);
    const created = (await r.run("drive", "create_file", { name, content: "x", parent_folder_id: "folder-b" })) as { ok: boolean; external_id: string };
    expect(created.ok).toBe(true);
    expect((await r.run("drive", "rename", { file_id: created.external_id, new_name: "Nytt navn Ola.txt" })).ok).toBe(true);
    expect((await r.run("drive", "move", { file_id: created.external_id, new_parent_folder_id: "folder-a" })).ok).toBe(true);
    expect((await r.run("drive", "trash", { file_id: created.external_id })).ok).toBe(true);
    const text = JSON.stringify(await auditSince(w)) + JSON.stringify((await db.adminPool.query("SELECT before_state, after_state, postcondition_reason FROM tool_executions")).rows);
    for (const secretText of [title, name, "Nytt navn Ola.txt", "Kundenavn", "Kari", "Ola"]) expect(text, secretText).not.toContain(secretText);
    expect(text).toContain(fp(title).sha256_12);
    expect(text).toContain(fp(name).sha256_12);
    expect(text).toContain(fp("Nytt navn Ola.txt").sha256_12);
  });

  it("en tittel som ser likt ut men er ulik gir et annet avtrykk: en leverandør som endrer tittelen er mismatch (sammenligning på avtrykk)", async () => {
    const r = rig("enforce");
    const original = github.handle.bind(github);
    github.handle = (url, init) => {
      const res = original(url, init);
      if (res !== null && init.method === "POST") for (const pr of github.prs) pr.title = `${pr.title}!`;
      return res;
    };
    expect(await r.run("github", "create_pr", PR)).toEqual({ ok: false, reason: "postcondition_mismatch" });
  });
});

describe("B-M2 (D06/D19): leverandører som svarer OK uten å oppfylle kallet, eller med en uventet bivirkning, gir mismatch", () => {
  it("D06: trash som svarer OK men IKKE legger filen i papirkurven er mismatch (trashed må være sann, ikke bare finnes)", async () => {
    drive.ignoreTrash = true;
    const key = "fix1-d06";
    const w = await mark();
    expect(await rig("enforce").run("drive", "trash", { file_id: "file-1" }, key)).toEqual({ ok: false, reason: "postcondition_mismatch" });
    expect((await ledger(key))?.status).toBe("unverified");
    expect((await lastClassC(w))["violations"]).toEqual([{ path: "trashed", rule: "expected_equals", expected: true, actual: false }]);
  });

  it("D19: move der leverandøren OGSÅ legger filen i papirkurven er mismatch (trashed skal være uendret)", async () => {
    drive.trashOnMove = true;
    const w = await mark();
    expect(await rig("enforce").run("drive", "move", { file_id: "file-1", new_parent_folder_id: "folder-b" })).toEqual({ ok: false, reason: "postcondition_mismatch" });
    expect((await lastClassC(w))["violations"]).toEqual([{ path: "trashed", rule: "expected_unchanged", expected: false, actual: true }]);
  });

  it("rename/trash/update_content: uventet bivirkning på foreldre eller navn er også mismatch (unexpected_change fanger felt uten forventning)", async () => {
    // update_content der leverandøren i tillegg endrer navnet bak ryggen vår: navnet har en `unchanged`-forventning
    const original = drive.handle.bind(drive);
    drive.handle = (url, init) => {
      const res = original(url, init);
      if (url.pathname.startsWith("/upload/drive/v3/files/") && init.method === "PATCH") drive.files.get("note-1")!.name = "omdøpt.txt";
      return res;
    };
    expect(await rig("enforce").run("drive", "update_content", { file_id: "note-1", content: "ny" })).toEqual({ ok: false, reason: "postcondition_mismatch" });
  });
});

describe("B-L7: ett avgrenset retry for readback ved forsinket replikering (ikke funnet), aldri for mutasjonen", () => {
  it("GitHub: readback av PR-en gir 404 første gang og lykkes ved retry: verified, retry markert i audit, PR opprettet EN gang", async () => {
    github.failOnce.set("GET /pulls/1", 404);
    const w = await mark();
    expect(await rig("enforce").run("github", "create_pr", PR)).toMatchObject({ ok: true, external_id: "1" });
    expect(github.prs).toHaveLength(1);
    expect(github.requests.filter((q) => q === "GET /pulls/1")).toHaveLength(2);
    expect(github.requests.filter((q) => q.startsWith("POST"))).toHaveLength(1);
    expect(await lastClassC(w)).toMatchObject({ verdict: "verified", readback: [{ id: "pr", ok: true, retried: true }] });
  });

  it("Drive: readback gir 404 første gang og lykkes ved retry: verified; filen opprettes EN gang", async () => {
    drive.failOnce.set("GET /drive/v3/files/new-", 404);
    const w = await mark();
    expect((await rig("enforce").run("drive", "create_file", { name: "forsinket.txt", content: "x" })).ok).toBe(true);
    expect([...drive.files.values()].filter((f) => f.name === "forsinket.txt")).toHaveLength(1);
    expect(await lastClassC(w)).toMatchObject({ verdict: "verified", readback: [{ ok: true, retried: true }] });
  });

  it("vedvarende 404 (også ved retry): target_missing/unverified etter nøyaktig ÉN retry (to lesinger), og mutasjonen gjentas ikke", async () => {
    github.failures.set("GET /pulls/1", 404);
    const callId = "fix1-l7-vedvarende";
    expect(await rig("enforce").run("github", "create_pr", PR, callId)).toEqual({ ok: false, reason: "postcondition_unverified:target_missing" });
    expect(github.requests.filter((q) => q === "GET /pulls/1")).toHaveLength(2);
    expect(github.requests.filter((q) => q.startsWith("POST"))).toHaveLength(1);
    expect((await ledger(callId))?.status).toBe("unverified");
  });

  it("403 i readback gir INGEN retry (ikke en replikeringsfeil)", async () => {
    github.failures.set("GET /pulls/1", 403);
    expect(await rig("enforce").run("github", "create_pr", PR)).toEqual({ ok: false, reason: "postcondition_unverified:readback_failed" });
    expect(github.requests.filter((q) => q === "GET /pulls/1")).toHaveLength(1);
  });
});

describe("B-L10: eksplisitte forventninger i stedet for en dekkende rot - en uventet endring på pr.* eller file.* fanges", () => {
  it("en leverandør som oppretter PR-en som utkast (draft) er mismatch (pr.draft forventes false for en opprettet PR)", async () => {
    github.forceDraft = true;
    const w = await mark();
    expect(await rig("enforce").run("github", "create_pr", PR)).toEqual({ ok: false, reason: "postcondition_mismatch" });
    expect((await lastClassC(w))["violations"]).toEqual([{ path: "pr.draft", rule: "expected_equals", expected: false, actual: true }]);
  });

  it("et idempotent treff på en eksisterende utkast-PR er IKKE et brudd (draft og tittel kreves kun å finnes)", async () => {
    github.prs.push({ number: 5, title: "Annen tittel", state: "open", draft: true, head: "feature/x", base: "main", merged: false, body: null });
    const w = await mark();
    expect((await rig("enforce").run("github", "create_pr", PR)).ok).toBe(true);
    expect(await lastClassC(w)).toMatchObject({ verdict: "verified", violations: [] });
  });

  it("en PR som endres mellom preflight og readback (tittel/draft på et idempotent treff) er ikke lenger skjult bak en dekkende rot: `diff` viser endringen, forventningene tåler den (present)", async () => {
    github.prs.push({ number: 5, title: "Før", state: "open", draft: false, head: "feature/x", base: "main", merged: false, body: null });
    const original = github.handle.bind(github);
    github.handle = (url, init) => {
      if ((init.method ?? "GET") === "POST") github.prs[0]!.title = "Etter"; // endres av noen andre like før readback
      return original(url, init);
    };
    const w = await mark();
    expect((await rig("enforce").run("github", "create_pr", PR)).ok).toBe(true);
    expect((await lastClassC(w))["diff"].map((d: { path: string }) => d.path)).toEqual(expect.arrayContaining(["pr.title.length"]));
  });

  it("create_file uten forelder: foreldrelisten finnes (present) og filen i standardmappen er verifisert; coverage viser at innholdet er utenfor", async () => {
    const w = await mark();
    expect((await rig("enforce").run("drive", "create_file", { name: "uten-mappe.txt", content: "x" })).ok).toBe(true);
    const block = await lastClassC(w);
    expect(block).toMatchObject({ verdict: "verified", coverage: { complete: false, unobservable: ["content"] } });
    expect(block["coverage"]["checked"]).toEqual(["file.id", "file.name", "file.trashed", "file.parents"]);
  });
});

describe("B-L8: coverage i auditen viser hva `verified` dekker", () => {
  it("github.create_pr: body er utenfor (complete=false); drive.rename: alt er observert (complete=true)", async () => {
    const r = rig("enforce");
    const w = await mark();
    await r.run("github", "create_pr", PR);
    expect((await lastClassC(w))["coverage"]).toEqual({ checked: ["pr.number", "pr.state", "pr.head_ref", "pr.base_ref", "pr.merged", "pr.draft", "pr.title"], unobservable: ["body"], complete: false });
    const w2 = await mark();
    await r.run("drive", "rename", { file_id: "file-1", new_name: "ny.txt" });
    expect((await lastClassC(w2))["coverage"]).toEqual({ checked: ["name", "trashed", "parents"], unobservable: [], complete: true });
  });
});
