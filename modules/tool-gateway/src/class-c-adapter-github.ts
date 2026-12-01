/**
 * WP-AUTH2a (K3): klasse C-adapter for GitHub. Bruker KUN lese-handlinger som `GithubTransport` allerede har (`get_branch`, `list_pull_requests`, `get_pull_request`) og felt de allerede returnerer
 * (`toPullRequestSummary`: number, state, head_ref, base_ref, title, draft, merged, html_url). Ingen nye leverandør-API-antakelser.
 *
 * `github.create_pr` (klasse C, idempotent: GitHub svarer 422 «already exists» og transporten finner den eksisterende åpne PR-en for samme head/base):
 *   - mål-/kapabilitetsbevis: gyldig `eier/repo` (NORMALISERT likt som transporten: omsluttende blanke trimmes, `resolveGithubRepo`), head og base uten blanke/kontrolltegn, head ≠ base, ikke-tom tittel;
 *   - head kan ha KRYSS-FORK-formen `eier:gren` (transporten sender den uendret til GitHub): head-grenen ligger da i en annen repo som preflight ikke kan lese med eksisterende lesehandlinger, så head-lesingen hoppes over
 *     (advarsel `head_cross_fork_unchecked`) og PR-oppslaget matcher på grennavnet; samme-repo-formen (`gren`, eller `eier:gren` der eier er repoets eier) leses som før;
 *   - preflight: head- og base-branchen finnes (en manglende gir `target_not_found` fra lesingen), begge kan leses; en åpen PR for samme head/base og lik sha er kun opplysninger (advarsler), aldri blokk;
 *   - etterkontroll: `get_pull_request` på det returnerte PR-nummeret - nummer, åpen, head, base, ikke merget og EKSPLISITTE forventninger til hver felt (ingen dekkende rot): tittel (kun når PR-en faktisk ble opprettet) og draft;
 *   - rollback: lukk PR-en med `github.update_pr` (kun når den ble opprettet nå; et idempotent treff endret ingenting).
 * Tittelen lagres IKKE som fritekst i append-only bevis (B-L5): `{sha256_12, length}` i `state`; sammenligningen er mellom avtrykkene (samme tekst gir samme avtrykk).
 * `body` leses ikke tilbake av noen eksisterende lese-handling og står derfor i `unobservable`.
 */
import type { JsonValue } from "@jarvis/contracts";
import { textFingerprint, type ClassCAdapter, type ClassCExpectation, type ClassCReads, type ClassCSnapshot } from "./class-c-pipeline.ts";
import { resolveGithubRepo } from "./live-transports.ts";
import { assertGithubRepoSlug } from "./url-safety.ts";

type Obj = Record<string, JsonValue>;

function asObject(value: JsonValue | null | undefined): Obj | null {
  return value !== null && value !== undefined && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : null;
}

function dataOf(reads: ClassCReads, id: string): JsonValue | null {
  const result = reads[id];
  return result !== undefined && result.ok ? result.data : null;
}

/** En «enkel» ref/identifikator: ikke-tom, begrenset lengde, uten blanke og kontrolltegn (git-referanser kan ikke ha dem). */
function isPlainToken(value: unknown, max = 255): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 32 || code === 127) return false;
  }
  return true;
}

const normaliseTitle = (title: string): string => title.replace(/\s+/g, " ").trim();
const baseOf = (p: Record<string, JsonValue>): string => (typeof p["base"] === "string" && p["base"] !== "" ? p["base"] : "main");

/** Repoet NØYAKTIG slik transporten løser det (`resolveGithubRepo`: omsluttende blanke trimmes); `null` hvis det ikke er en gyldig `eier/repo`. Brukes også i lesingene (de får det normaliserte slugget). */
function repoOf(p: Record<string, JsonValue>): string | null {
  try {
    return assertGithubRepoSlug(resolveGithubRepo("create_pr", p["repo"]));
  } catch {
    return null;
  }
}

interface HeadRef {
  /** Grennavnet (`head.ref` i PR-oppsummeringen): alltid uten eier-prefiks. */
  ref: string;
  /** Eieren fra kryss-fork-formen `eier:gren`; `null` for den enkle formen. */
  owner: string | null;
}

/** `gren` eller `eier:gren` (GitHubs dokumenterte `head`-form for PR-er fra en fork). Begge delene må være ikke-tomme. */
function headOf(p: Record<string, JsonValue>): HeadRef | null {
  const raw = p["branch"];
  if (!isPlainToken(raw)) return null;
  const colon = raw.indexOf(":");
  if (colon < 0) return { ref: raw, owner: null };
  const owner = raw.slice(0, colon);
  const ref = raw.slice(colon + 1);
  return owner === "" || ref === "" ? null : { owner, ref };
}

/** Ligger head-grenen i BASE-repoet (og kan leses med `get_branch` der)? Enkel form, eller `eier:gren` der eier er repoets egen eier. */
function headInBaseRepo(head: HeadRef, repo: string): boolean {
  return head.owner === null || head.owner.toLowerCase() === (repo.split("/")[0] ?? "").toLowerCase();
}

/** Det som sammenlignes av en PR (kun felt `toPullRequestSummary` returnerer). Tittelen er et avtrykk, aldri fritekst (B-L5). */
function prState(pr: Obj): Obj {
  return {
    number: typeof pr["number"] === "number" ? pr["number"] : null,
    state: typeof pr["state"] === "string" ? pr["state"] : null,
    head_ref: typeof pr["head_ref"] === "string" ? pr["head_ref"] : null,
    base_ref: typeof pr["base_ref"] === "string" ? pr["base_ref"] : null,
    title: typeof pr["title"] === "string" ? textFingerprint(normaliseTitle(pr["title"])) : null,
    draft: pr["draft"] === true,
    merged: pr["merged"] === true
  };
}

function openPrFor(reads: ClassCReads, headRef: string, base: string): Obj | null {
  const list = asObject(dataOf(reads, "open_prs"))?.["pull_requests"];
  if (!Array.isArray(list)) return null;
  for (const entry of list) {
    const pr = asObject(entry);
    if (pr !== null && pr["head_ref"] === headRef && pr["base_ref"] === base && pr["state"] === "open") return pr;
  }
  return null;
}

export const githubCreatePrAdapter: ClassCAdapter = {
  key: "github.create_pr",
  unobservable: ["body"],

  validate(p) {
    const repo = repoOf(p);
    if (repo === null) return "repo_invalid";
    const head = headOf(p);
    if (head === null) return "branch_invalid";
    const base = baseOf(p);
    if (!isPlainToken(base)) return "base_invalid";
    if (headInBaseRepo(head, repo) && head.ref === base) return "head_equals_base";
    if (typeof p["title"] !== "string" || p["title"].trim() === "") return "title_missing";
    return null;
  },

  before: {
    reads(p) {
      const repo = repoOf(p);
      const head = headOf(p);
      return [
        // Kryss-fork-head ligger i en annen repo: kan ikke leses her (se toppkommentaren).
        ...(repo !== null && head !== null && headInBaseRepo(head, repo) ? [{ id: "head", action: "get_branch", parameters: { repo, branch: head.ref } }] : []),
        { id: "base", action: "get_branch", parameters: { repo: repo ?? null, branch: baseOf(p) } },
        { id: "open_prs", action: "list_pull_requests", parameters: { repo: repo ?? null, state: "open" }, optional: true }
      ];
    },
    judge(p, reads) {
      const repo = repoOf(p);
      const head = headOf(p);
      const base = asObject(dataOf(reads, "base"));
      if (repo === null || head === null) return { block: "head_branch_unreadable" };
      const crossFork = !headInBaseRepo(head, repo);
      const headBranch = crossFork ? null : asObject(dataOf(reads, "head"));
      if (!crossFork && (headBranch === null || typeof headBranch["sha"] !== "string")) return { block: "head_branch_unreadable" };
      if (base === null || typeof base["sha"] !== "string") return { block: "base_branch_unreadable" };
      const warnings: string[] = [];
      if (crossFork) warnings.push("head_cross_fork_unchecked");
      else if (headBranch?.["sha"] === base["sha"]) warnings.push("head_equals_base_sha");
      if (!crossFork && openPrFor(reads, head.ref, baseOf(p)) !== null) warnings.push("open_pr_exists");
      return { block: null, warnings };
    },
    snapshot(p, reads): ClassCSnapshot {
      const repo = repoOf(p);
      const head = headOf(p);
      const crossFork = repo === null || head === null ? true : !headInBaseRepo(head, repo);
      // PR-oppsummeringen har kun grennavnet (ikke head-eieren), så et oppslag på navn alene kunne gitt en annen forks PR: for kryss-fork-head matches det ikke.
      const existing = crossFork || head === null ? null : openPrFor(reads, head.ref, baseOf(p));
      const headBranch = asObject(dataOf(reads, "head"));
      const base = asObject(dataOf(reads, "base"));
      return {
        state: { pr: existing === null ? null : prState(existing) },
        context: { head_sha: typeof headBranch?.["sha"] === "string" ? headBranch["sha"] : null, base_sha: typeof base?.["sha"] === "string" ? base["sha"] : null, existing_open_pr: typeof existing?.["number"] === "number" ? existing["number"] : null }
      };
    }
  },

  after: {
    reads(p, mutation) {
      if (mutation.external_id === null || !/^[0-9]{1,10}$/.test(mutation.external_id)) return null;
      return [{ id: "pr", action: "get_pull_request", parameters: { repo: repoOf(p) ?? null, pr_number: mutation.external_id } }];
    },
    snapshot(_p, _mutation, reads): ClassCSnapshot {
      const pr = asObject(dataOf(reads, "pr"));
      if (pr === null) throw new Error("class_c_github_pr_unreadable");
      return { state: { pr: prState(pr) }, context: { html_url: typeof pr["html_url"] === "string" ? pr["html_url"] : null, head_sha: typeof pr["head_sha"] === "string" ? pr["head_sha"] : null } };
    }
  },

  expect(p, mutation) {
    const created = asObject(mutation.data)?.["created"] === true;
    const head = headOf(p);
    // B-L10: EKSPLISITTE forventninger til hvert felt i PR-en (ingen dekkende rot `pr` som lot `unexpected_change` aldri slå inn på `pr.*`). Et idempotent treff er en eksisterende PR med sin egen tittel og draft-status:
    // kun at feltene finnes kreves (`present`), ikke bestemte verdier.
    const expectations: ClassCExpectation[] = [
      { path: "pr.number", op: "equals", value: Number(mutation.external_id) },
      { path: "pr.state", op: "equals", value: "open" },
      { path: "pr.head_ref", op: "equals", value: head === null ? String(p["branch"]) : head.ref },
      { path: "pr.base_ref", op: "equals", value: baseOf(p) },
      { path: "pr.merged", op: "equals", value: false }
    ];
    if (created) {
      expectations.push({ path: "pr.draft", op: "equals", value: false }, { path: "pr.title", op: "equals", value: textFingerprint(normaliseTitle(String(p["title"]))) as unknown as JsonValue });
    } else {
      expectations.push({ path: "pr.draft", op: "present" }, { path: "pr.title", op: "present" });
    }
    return expectations;
  },

  rollback(p, mutation) {
    const created = asObject(mutation.data)?.["created"];
    if (created === false) return { kind: "none", steps: [], note: "Idempotent treff: PR-en fantes fra før, og ingenting ble endret." };
    if (created !== true || mutation.external_id === null) return { kind: "manual", steps: [], note: "Det er uklart om PR-en ble opprettet nå; undersøk i GitHub før noe lukkes." };
    return {
      kind: "compensating_action",
      steps: [{ tool_id: "github", action: "update_pr", parameters: { repo: repoOf(p) ?? null, pr_number: mutation.external_id, state: "closed" } }],
      note: "Lukk den opprettede PR-en (en lukket PR kan gjenåpnes)."
    };
  }
};
