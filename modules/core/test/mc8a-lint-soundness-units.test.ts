import { describe, expect, it } from "vitest";
import { extractCatalog, type Queryable } from "@jarvis/core/testing";

/**
 * WP-MC8a fiks-runde 2, N1: enhetstester av katalogutdraget MOT EN FALSK DATABASE (ingen Postgres): hvilke spørringer som sendes (PG 16 har `inherit_option`/`set_option` på
 * medlemskap, eldre versjoner har dem ikke: uendret oppførsel der) og hvilke roller som blir evalueringsidentiteter (runtime-rollen og brukbare, ikke-superuser medlemmer).
 * Selve atferden mot en ekte Postgres er låst i `mc8a-lint-soundness.test.ts`.
 */
interface Sent {
  readonly text: string;
  readonly params: readonly unknown[] | undefined;
}

const roleRow = (name: string, over: Partial<Record<"super" | "bypass" | "create_db" | "create_role" | "repl" | "can_login", boolean>> = {}): Record<string, unknown> => ({
  name,
  can_login: over.can_login ?? false,
  super: over.super ?? false,
  bypass: over.bypass ?? false,
  create_db: over.create_db ?? false,
  create_role: over.create_role ?? false,
  repl: over.repl ?? false
});

function fakeDb(options: { readonly memberOptionColumns: number; readonly members?: ReadonlyArray<Record<string, unknown>> }): { db: Queryable; sent: Sent[] } {
  const sent: Sent[] = [];
  const db: Queryable = {
    query: async (text, params) => {
      sent.push({ text, params });
      const rows = (r: Array<Record<string, unknown>>): { rows: Array<Record<string, unknown>>; rowCount: number } => ({ rows: r, rowCount: r.length });
      if (text.startsWith("SELECT 1 FROM pg_roles WHERE rolname = $1")) return rows([{ "?column?": 1 }]);
      if (text.includes("attname IN ('inherit_option', 'set_option')")) return rows([{ n: options.memberOptionColumns }]);
      if (text.startsWith("WITH RECURSIVE m(member")) return rows([...(options.members ?? [])]);
      if (text.includes("FROM pg_roles r WHERE r.rolname = $1")) return rows([roleRow("jarvis_app")]);
      if (text.includes("AS can_create")) return rows([{ can_create: false }]);
      return rows([]);
    }
  };
  return { db, sent };
}

describe("N1: medlemmer med arv/SET (PG 16+) mot eldre versjoner uten `inherit_option`/`set_option`", () => {
  it("PG 16+: medlems- og forelder-spørringen filtrerer på `inherit_option OR set_option` (kun brukbare kanter nedover; kanter oppover filtreres ikke)", async () => {
    const { db, sent } = fakeDb({ memberOptionColumns: 2 });
    await extractCatalog(db);
    const members = sent.find((s) => s.text.startsWith("WITH RECURSIVE m(member"));
    const parents = sent.find((s) => s.text.startsWith("WITH RECURSIVE down(oid)"));
    expect(members?.text).toContain("(am.inherit_option OR am.set_option)");
    expect(parents?.text).toContain("(am.inherit_option OR am.set_option)");
    // oppover (up) leses uten filter: en kant med kun ADMIN OPTION kan gi seg selv SET
    const up = parents?.text.slice(parents.text.indexOf("up(oid)")) ?? "";
    expect(up).not.toContain("inherit_option");
    expect(up).not.toContain("set_option");
  });

  it("eldre Postgres (kolonnene finnes ikke): ingen spørring nevner `inherit_option`/`set_option`, og ingen medlemmer ignoreres (uendret oppførsel)", async () => {
    const members = [{ ...roleRow("q_member"), usable: true }];
    const { db, sent } = fakeDb({ memberOptionColumns: 0, members });
    const catalog = await extractCatalog(db);
    // (selve funksjonsdeteksjonen nevner kolonnene som strenger; alle ANDRE spørringer skal være uten dem)
    for (const s of sent.filter((x) => !x.text.includes("attname IN ('inherit_option', 'set_option')"))) {
      expect(s.text, s.text.slice(0, 80)).not.toContain("inherit_option");
      expect(s.text, s.text.slice(0, 80)).not.toContain("set_option");
    }
    expect(catalog.runtimeMembers.map((m) => m.name)).toEqual(["q_member"]);
    expect(catalog.runtimeIgnoredMembers).toEqual([]);
  });

  it("kun én av de to kolonnene (ufullstendig skjema) behandles som eldre Postgres: aldri en SQL-feil mot en manglende kolonne", async () => {
    const { db, sent } = fakeDb({ memberOptionColumns: 1 });
    await extractCatalog(db);
    for (const s of sent.filter((x) => !x.text.includes("attname IN ('inherit_option', 'set_option')"))) expect(s.text, s.text.slice(0, 80)).not.toContain("inherit_option");
  });

  it("evalueringsidentitetene er runtime-rollen og de BRUKBARE, ikke-superuser medlemmene: et ignorert medlem og en SUPERUSER-medlem er med i oversikten, men ikke i privilegie-/eierskapsspørringene", async () => {
    const members = [
      { ...roleRow("q_ok", { can_login: true }), usable: true },
      { ...roleRow("q_adm", { create_role: true, can_login: true }), usable: false },
      { ...roleRow("q_su", { super: true, can_login: true }), usable: true }
    ];
    const { db, sent } = fakeDb({ memberOptionColumns: 2, members });
    const catalog = await extractCatalog(db);
    expect(catalog.runtimeMembers.map((m) => m.name)).toEqual(["q_ok", "q_su"]);
    expect(catalog.runtimeIgnoredMembers.map((m) => m.name)).toEqual(["q_adm"]);
    const privilegeQuery = sent.find((s) => s.text.includes("has_table_privilege(rt.role"));
    expect(privilegeQuery?.params).toEqual([["jarvis_app", "q_ok"]]);
    const evaluated = sent.filter((x) => x.text.includes("unnest($1::name[]) AS rt(role)"));
    expect(evaluated.length).toBeGreaterThanOrEqual(6);
    for (const s of evaluated) expect(s.params?.[0], s.text.slice(0, 80)).toEqual(["jarvis_app", "q_ok"]);
  });
});
