import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EXCEPTION_ELIGIBLE_RULES, exceptionKey, loadManifest, validateManifest, type Manifest, type SchemaClass } from "@jarvis/core/testing";

/**
 * WP-MC8a fiks-runde 1 (M4): BASELINE-RATCHET - de PINNEDE tallene står her, i TESTKODEN (samme mønster som `scope-fk-baseline`), ikke i manifest-JSON-en.
 *
 * Hvorfor: manifestet (`schema-classes.baseline.json`) validerer seg selv, men taket (`exception_ceiling`), `frozen_through_migration`, sjekksummene og klassene står i SAMME fil
 * som unntakene. Den som endrer manifestet kunne dermed heve taket, ført inn et unntak for et NYTT brudd på en eksisterende tabell, redigert en frossen migrasjon og oppdatert
 * sjekksummen, eller flyttet 148-grensen, og `pnpm check:schema-classes` var grønn (reviewerens Z01/Z03/Z04). Verdiene under er derfor kopiert hit: en utvidelse krever at DENNE
 * filen endres, og det er en synlig, bevisst endring i diffen som lead/arkitekten MÅ godkjenne (ingen mekanisk sperre utover at testen blir rød; en som også endrer testen,
 * endrer det som arkitekten ser i diffen). KRYMPING (et funn rettet i en ny migrasjon, unntaket fjernet) trenger ingen endring her: alt under er en ØVRE GRENSE / en delmengde.
 *
 * Endre IKKE verdiene under uten eksplisitt lead-/arkitektgodkjenning. De ble generert fra manifestet etter migrasjon 148 (se runbook §5).
 */
const PINNED = {
  frozenThroughMigration: 148,
  frozenFileCount: 121,
  /** SHA-256 over de sorterte linjene `<fil>:<sjekksum>` for ALLE frosne migrasjoner (en redigert fil + oppdatert sjekksum gir en ny digest). */
  frozenChecksumsDigest: "e6d7e3d80e6b21a68e43eb6467a42dbdfe4d594c48ce5c06f5276f615e084e37",
  baselineTableCount: 183,
  baselineClassCounts: { GLOBAL: 2, USER_OWNED: 1, ORG_OWNED: 173, PLATFORM: 7 } as Record<SchemaClass, number>,
  /** SHA-256 over de sorterte linjene `<klasse>|<tabell>` (en tabell ført rett i baseline, eller en omklassifisering, gir en ny digest). */
  baselineClassesDigest: "ffb9b027642b4373c8a1a9b4efc93d1a544e78df30ae8ab208bca474d867eb5d",
  bootstrapTables: ["schema_migrations"],
  /** Øvre grense for manifestets EGET tak (`exception_ceiling`): å heve taket i manifestet er ikke nok. */
  exceptionCeiling: { total: 29, perRule: { platform_app_access: 7, policy_true: 1, tenant_fk_missing: 1, tenant_id_nullable: 1, tenant_index_missing: 19 } as Record<string, number> },
  /** Hvert unntak i manifestet må stå her (`regel|tabell|detalj`): et nytt unntak, eller et byttet unntak med samme antall, er rødt. */
  exceptions: [
    "platform_app_access|evolution_change_ledger|SELECT,INSERT",
    "platform_app_access|github_rate_limit_state|SELECT,INSERT,UPDATE",
    "platform_app_access|owner_control_state|SELECT,INSERT,UPDATE,DELETE",
    "platform_app_access|scheduler_state|SELECT,INSERT,UPDATE",
    "platform_app_access|self_modification_requests|SELECT,INSERT,UPDATE,DELETE",
    "platform_app_access|situation_domain_pauses|SELECT,INSERT,UPDATE,DELETE",
    "platform_app_access|telegram_poll_state|SELECT,INSERT,UPDATE",
    "policy_true|people|people_via_membership:check",
    "tenant_fk_missing|audit_events|",
    "tenant_id_nullable|wallester_webhook_events|",
    "tenant_index_missing|approvals|",
    "tenant_index_missing|artifacts|",
    "tenant_index_missing|commitments|",
    "tenant_index_missing|deadlines|",
    "tenant_index_missing|decisions|",
    "tenant_index_missing|device_enrollment_tickets|",
    "tenant_index_missing|embeddings|",
    "tenant_index_missing|family_events|",
    "tenant_index_missing|goal_key_results|",
    "tenant_index_missing|incident_diagnosis_evidence|",
    "tenant_index_missing|incident_repair_tasks|",
    "tenant_index_missing|knowledge_embeddings|",
    "tenant_index_missing|memory_item_entities|",
    "tenant_index_missing|memory_versions|",
    "tenant_index_missing|organizations|",
    "tenant_index_missing|person_tenants|",
    "tenant_index_missing|projects|",
    "tenant_index_missing|relations|",
    "tenant_index_missing|rooms|"
  ],
  definerAllowlist: [
    "claim_next_task(text,integer,text[])",
    "jarvis_list_all_tenant_ids(integer)",
    "jarvis_list_business_tenant_ids(integer)",
    "jarvis_session_grant_tenant(text)",
    "prune_operational_data(integer,integer,integer,integer,integer,integer)",
    "prune_policy_decisions(integer,integer)"
  ],
  /** `jarvis_definer` sin tilgang per tabell: hvert privilegium/hver policy i manifestet må stå her (nøyaktig tekst, så en svekket policy er rød). */
  definerAccess: {
    approvals: {
      privileges: ["DELETE", "SELECT(expires_at,nonce)"],
      policies: [
        "approvals_definer_prune_select|P|SELECT|using=(expires_at < (now() - '7 days'::interval))|check=-",
        "approvals_definer_prune|P|DELETE|using=(expires_at < (now() - '7 days'::interval))|check=-"
      ]
    },
    device_enrollment_tickets: {
      privileges: ["DELETE", "SELECT(expires_at,ticket_id)"],
      policies: [
        "device_enrollment_tickets_definer_prune_select|P|SELECT|using=(expires_at < (now() - '7 days'::interval))|check=-",
        "device_enrollment_tickets_definer_prune|P|DELETE|using=(expires_at < (now() - '7 days'::interval))|check=-"
      ]
    },
    policy_decisions: {
      privileges: ["DELETE", "SELECT(decided_at,decision_id,tenant_id)"],
      policies: [
        "policy_decisions_definer_prune_select|P|SELECT|using=(decided_at < (now() - '30 days'::interval))|check=-",
        "policy_decisions_definer_prune|P|DELETE|using=(decided_at < (now() - '30 days'::interval))|check=-"
      ]
    },
    scheduler_state: { privileges: ["DELETE", "SELECT(completed_at,job_name,run_date)"], policies: [] },
    session_grants: {
      privileges: ["DELETE", "SELECT(expires_at,grant_id,revoked_at,tenant_id)"],
      policies: [
        "session_grants_definer_lookup|P|SELECT|using=true|check=-",
        "session_grants_definer_prune|P|DELETE|using=((expires_at < (now() - '7 days'::interval)) OR (revoked_at < (now() - '7 days'::interval)))|check=-"
      ]
    },
    tasks: {
      privileges: [
        "SELECT(attempts,cancel_requested,checkpoint,contract,created_at,last_error,lease_expires_at,not_before,status,task_id,tenant_id)",
        "UPDATE(attempts,claimed_at,finished_at,last_error,lease_expires_at,not_before,status,worker_id)"
      ],
      policies: ["tasks_definer_claim_select|P|SELECT|using=true|check=-", "tasks_definer_claim_update|P|UPDATE|using=true|check=true"]
    },
    tenants: { privileges: ["SELECT(kind,tenant_id)"], policies: ["tenants_definer_catalog|P|SELECT|using=true|check=-"] },
    tool_executions: {
      privileges: ["DELETE", "SELECT(executed_at,idempotency_key,status,tenant_id)"],
      policies: [
        "tool_executions_definer_prune_select|P|SELECT|using=((status = ANY (ARRAY['succeeded'::text, 'failed'::text])) AND (executed_at < (now() - '30 days'::interval)))|check=-",
        "tool_executions_definer_prune|P|DELETE|using=((status = ANY (ARRAY['succeeded'::text, 'failed'::text])) AND (executed_at < (now() - '30 days'::interval)))|check=-"
      ]
    }
  } as Record<string, { privileges: readonly string[]; policies: readonly string[] }>,
  /** Godkjente foreldre til runtime-rollen og unntak fra lesebeviset i A/B-matrisen: TOMME, og kan bare forbli tomme. */
  runtimeParentAllowlistMax: 0,
  isolationReadExceptionsMax: 0
};

const sha = (lines: readonly string[]): string => createHash("sha256").update(lines.join("\n")).digest("hex");

/** Alt manifestet gjør som er LENGRE enn de pinnede verdiene. Tom liste = manifestet er innenfor taket (krymping er alltid lov). */
function ratchetProblems(m: Manifest): string[] {
  const out: string[] = [];
  if (m.frozen_through_migration !== PINNED.frozenThroughMigration) out.push(`frozen_through_migration:${m.frozen_through_migration}`);
  const frozen = Object.entries(m.frozen_migrations).map(([file, sum]) => `${file}:${sum}`).sort();
  if (frozen.length !== PINNED.frozenFileCount) out.push(`frozen_file_count:${frozen.length}`);
  if (sha(frozen) !== PINNED.frozenChecksumsDigest) out.push("frozen_checksums_digest");
  const classLines = Object.entries(m.classes).flatMap(([klass, list]) => list.map((table) => `${klass}|${table}`)).sort();
  if (classLines.length !== PINNED.baselineTableCount) out.push(`baseline_table_count:${classLines.length}`);
  for (const [klass, n] of Object.entries(PINNED.baselineClassCounts)) if ((m.classes[klass as SchemaClass]?.length ?? 0) !== n) out.push(`baseline_class_count:${klass}`);
  if (sha(classLines) !== PINNED.baselineClassesDigest) out.push("baseline_classes_digest");
  if (JSON.stringify(m.bootstrap_tables) !== JSON.stringify(PINNED.bootstrapTables)) out.push("bootstrap_tables");

  if (m.exception_ceiling.total > PINNED.exceptionCeiling.total) out.push(`exception_ceiling_total:${m.exception_ceiling.total}`);
  for (const [rule, n] of Object.entries(m.exception_ceiling.per_rule)) if (n > (PINNED.exceptionCeiling.perRule[rule] ?? 0)) out.push(`exception_ceiling_rule:${rule}:${n}`);
  if (m.exceptions.length > PINNED.exceptionCeiling.total) out.push(`exceptions_count:${m.exceptions.length}`);
  const pinnedKeys = new Set(PINNED.exceptions);
  const perRule = new Map<string, number>();
  for (const e of m.exceptions) {
    const key = exceptionKey(e.rule, e.table, e.detail);
    if (!pinnedKeys.has(key)) out.push(`exception_not_pinned:${key}`);
    perRule.set(e.rule, (perRule.get(e.rule) ?? 0) + 1);
  }
  for (const [rule, n] of perRule) if (n > (PINNED.exceptionCeiling.perRule[rule] ?? 0)) out.push(`exception_rule_count:${rule}:${n}`);

  const pinnedDefiners = new Set(PINNED.definerAllowlist);
  for (const e of m.definer_allowlist) if (!pinnedDefiners.has(e.signature)) out.push(`definer_allowlist_not_pinned:${e.signature}`);
  for (const [table, entry] of Object.entries(m.definer_access)) {
    const pinned = PINNED.definerAccess[table];
    if (pinned === undefined) {
      out.push(`definer_access_table_not_pinned:${table}`);
      continue;
    }
    for (const p of entry.privileges) if (!pinned.privileges.includes(p)) out.push(`definer_access_privilege_not_pinned:${table}:${p}`);
    for (const p of entry.policies) if (!pinned.policies.includes(p)) out.push(`definer_access_policy_not_pinned:${table}:${p}`);
  }
  if (m.runtime_parent_allowlist.length > PINNED.runtimeParentAllowlistMax) out.push(`runtime_parent_allowlist:${m.runtime_parent_allowlist.length}`);
  if (m.isolation_read_exceptions.length > PINNED.isolationReadExceptionsMax) out.push(`isolation_read_exceptions:${m.isolation_read_exceptions.length}`);
  return out;
}

const MANIFEST = loadManifest();

interface Draft {
  frozen_through_migration: number;
  frozen_migrations: Record<string, string>;
  bootstrap_tables: string[];
  classes: Record<string, string[]>;
  definer_allowlist: Array<{ signature: string; reason: string }>;
  runtime_parent_allowlist: Array<{ role: string; reason: string }>;
  isolation_read_exceptions: Array<{ table: string; reason: string }>;
  definer_access: Record<string, { reason: string; privileges: string[]; policies: string[] }>;
  exceptions: Array<{ rule: string; table: string; detail?: string; reason: string; finding?: string }>;
  exception_ceiling: { total: number; per_rule: Record<string, number> };
}
function mutated(change: (m: Draft) => void): Manifest {
  const copy = JSON.parse(JSON.stringify(MANIFEST)) as Draft;
  change(copy);
  return copy as unknown as Manifest;
}
const REASON = "En lang nok begrunnelse for testen";
/** Mutanten er et GYLDIG manifest for `validateManifest` (så `pnpm check:schema-classes` ville vært grønn), men rødt for ratchet. */
const passesManifestValidation = (m: Manifest): boolean => validateManifest(m, EXCEPTION_ELIGIBLE_RULES).length === 0;

describe("M4: baseline-ratchet pinnet i TESTKODE (utvidelse krever endring av denne filen, synlig i diffen)", () => {
  it("det ekte manifestet er innenfor alle pinnede grenser (ingen problemer)", () => {
    expect(ratchetProblems(MANIFEST)).toEqual([]);
  });

  it("de pinnede verdiene stemmer med faktiske tall i dag (183 tabeller [2,1,173,7], 148-grensen, 121 frosne filer, 29 unntak, 6 DEFINER-funksjoner, tomme foreldre-/lese-lister)", () => {
    expect(PINNED.frozenThroughMigration).toBe(148);
    expect(Object.keys(MANIFEST.frozen_migrations)).toHaveLength(121);
    expect(MANIFEST.exceptions.length).toBeLessThanOrEqual(29);
    expect(MANIFEST.exceptions.length).toBe(PINNED.exceptions.length);
    expect(MANIFEST.exception_ceiling).toEqual({ total: 29, per_rule: PINNED.exceptionCeiling.perRule });
    expect(PINNED.baselineTableCount).toBe(Object.values(PINNED.baselineClassCounts).reduce((a, b) => a + b, 0));
    expect(MANIFEST.definer_allowlist).toHaveLength(6);
    expect(Object.keys(MANIFEST.definer_access).sort()).toEqual(Object.keys(PINNED.definerAccess).sort());
    expect(MANIFEST.runtime_parent_allowlist).toEqual([]);
    expect(MANIFEST.isolation_read_exceptions).toEqual([]);
  });

  it("Z01 (reviewer): hevet tak + nytt unntak for et NYTT brudd på en eksisterende tabell er et GYLDIG manifest, men RØDT mot ratchet", () => {
    const z01 = mutated((m) => {
      m.exception_ceiling.total += 1;
      m.exception_ceiling.per_rule["tenant_index_missing"] = (m.exception_ceiling.per_rule["tenant_index_missing"] ?? 0) + 1;
      m.exceptions.push({ rule: "tenant_index_missing", table: "tenants", reason: REASON, finding: "MC8a-F4" });
    });
    expect(passesManifestValidation(z01), "manifestet alene fanger det IKKE (poenget med ratchet)").toBe(true);
    const problems = ratchetProblems(z01);
    expect(problems).toEqual(expect.arrayContaining(["exception_ceiling_total:30", "exception_ceiling_rule:tenant_index_missing:20", "exceptions_count:30", "exception_not_pinned:tenant_index_missing|tenants|", "exception_rule_count:tenant_index_missing:20"]));
  });

  it("Z02: et nytt unntak uten å heve taket er allerede ugyldig for manifestet, og rødt mot ratchet", () => {
    const z02 = mutated((m) => m.exceptions.push({ rule: "tenant_index_missing", table: "tenants", reason: REASON }));
    expect(passesManifestValidation(z02)).toBe(false);
    expect(ratchetProblems(z02)).toContain("exceptions_count:30");
  });

  it("Z03 (reviewer): en redigert FROSSEN migrasjon med oppdatert sjekksum er et gyldig manifest, men RØDT mot ratchet (digest av alle frosne sjekksummer)", () => {
    const z03 = mutated((m) => {
      m.frozen_migrations["005_rls.sql"] = `${"0".repeat(63)}1`;
    });
    expect(passesManifestValidation(z03)).toBe(true);
    expect(ratchetProblems(z03)).toEqual(["frozen_checksums_digest"]);
  });

  it("Z04 (reviewer): hevet frozen_through_migration og en tabell ført rett i baseline er et gyldig manifest, men RØDT mot ratchet (grense, antall, klasseantall, digest)", () => {
    const z04 = mutated((m) => {
      m.frozen_through_migration = 149;
      m.classes["ORG_OWNED"] = [...(m.classes["ORG_OWNED"] ?? []), "probe_new_table"].sort();
    });
    expect(passesManifestValidation(z04)).toBe(true);
    expect(ratchetProblems(z04)).toEqual(["frozen_through_migration:149", "baseline_table_count:184", "baseline_class_count:ORG_OWNED", "baseline_classes_digest"]);
  });

  it("omklassifisering av en frossen tabell (tenants ORG_OWNED -> GLOBAL) er rødt: klasseantall og digest", () => {
    const m = mutated((d) => {
      d.classes["ORG_OWNED"] = (d.classes["ORG_OWNED"] ?? []).filter((t) => t !== "tenants");
      d.classes["GLOBAL"] = [...(d.classes["GLOBAL"] ?? []), "tenants"].sort();
    });
    expect(ratchetProblems(m)).toEqual(expect.arrayContaining(["baseline_class_count:GLOBAL", "baseline_class_count:ORG_OWNED", "baseline_classes_digest"]));
  });

  it("byttet unntak med SAMME antall (rooms ut, tenants inn) er rødt: unntaket står ikke i den pinnede listen", () => {
    const m = mutated((d) => {
      d.exceptions = d.exceptions.filter((e) => e.table !== "rooms");
      d.exceptions.push({ rule: "tenant_index_missing", table: "tenants", reason: REASON, finding: "MC8a-F4" });
    });
    expect(m.exceptions.length).toBe(29);
    expect(ratchetProblems(m)).toEqual(["exception_not_pinned:tenant_index_missing|tenants|"]);
  });

  it("utvidet DEFINER-tilgang er rødt: nytt privilegium, ny policytekst (også en svekket eksisterende), ny tabell, ny allowlist-funksjon", () => {
    const privilege = mutated((d) => d.definer_access["tasks"]?.privileges.push("UPDATE(contract)"));
    expect(ratchetProblems(privilege)).toEqual(["definer_access_privilege_not_pinned:tasks:UPDATE(contract)"]);
    const weakened = mutated((d) => {
      const entry = d.definer_access["approvals"];
      if (entry !== undefined) entry.policies = entry.policies.map((p) => p.replace("using=(expires_at < (now() - '7 days'::interval))", "using=true"));
    });
    expect(ratchetProblems(weakened)).toHaveLength(2);
    expect(ratchetProblems(weakened)[0]).toContain("definer_access_policy_not_pinned:approvals:approvals_definer_prune");
    const table = mutated((d) => (d.definer_access["sites"] = { reason: REASON, privileges: ["SELECT"], policies: [] }));
    expect(ratchetProblems(table)).toEqual(["definer_access_table_not_pinned:sites"]);
    const fn = mutated((d) => d.definer_allowlist.push({ signature: "new_definer(text)", reason: REASON }));
    expect(ratchetProblems(fn)).toEqual(["definer_allowlist_not_pinned:new_definer(text)"]);
  });

  it("en godkjent forelder til runtime-rollen, et unntak fra lesebeviset og et nytt regeltak er rødt (listene er TOMME i dag)", () => {
    expect(ratchetProblems(mutated((d) => d.runtime_parent_allowlist.push({ role: "some_group", reason: REASON })))).toEqual(["runtime_parent_allowlist:1"]);
    expect(ratchetProblems(mutated((d) => d.isolation_read_exceptions.push({ table: "tenants", reason: REASON })))).toEqual(["isolation_read_exceptions:1"]);
    expect(ratchetProblems(mutated((d) => (d.exception_ceiling.per_rule["rls_not_forced"] = 1)))).toEqual(["exception_ceiling_rule:rls_not_forced:1"]);
  });

  it("frosne migrasjoner kan ikke fjernes eller legges til i manifestet (antall og digest)", () => {
    expect(ratchetProblems(mutated((d) => delete d.frozen_migrations["100_finance_reconciliation.sql"]))).toEqual(["frozen_file_count:120", "frozen_checksums_digest"]);
    expect(ratchetProblems(mutated((d) => (d.frozen_migrations["095_late_insert.sql"] = "a".repeat(64))))).toEqual(["frozen_file_count:122", "frozen_checksums_digest"]);
  });

  it("KRYMPING er alltid lov uten å endre noe her: et unntak fjernet (funnet rettet i en ny migrasjon) og taket senket gir ingen problemer", () => {
    const shrunk = mutated((d) => {
      d.exceptions = d.exceptions.filter((e) => e.table !== "rooms");
      d.exception_ceiling.total -= 1;
      d.exception_ceiling.per_rule["tenant_index_missing"] = (d.exception_ceiling.per_rule["tenant_index_missing"] ?? 0) - 1;
    });
    expect(shrunk.exceptions).toHaveLength(28);
    expect(passesManifestValidation(shrunk)).toBe(true);
    expect(ratchetProblems(shrunk)).toEqual([]);
  });

  it("L5: hver frosne GLOBAL-/PLATFORM-tabell (RLS-fritatt) har en EGEN, skrevet begrunnelse i class_notes - ikke samme tekst gjentatt", () => {
    const exempt = [...MANIFEST.classes.GLOBAL, ...MANIFEST.classes.PLATFORM];
    expect(exempt).toHaveLength(9);
    const notes = exempt.map((table) => MANIFEST.class_notes[table]);
    for (const [i, note] of notes.entries()) expect(note, `class_notes for ${exempt[i]}`).toBeTypeOf("string");
    expect(new Set(notes).size, "hver tabell uten RLS-plikt har sin egen begrunnelse").toBe(exempt.length);
  });
});
