import { describe, expect, it } from "vitest";
import {
  ISOLATION_FIXTURE_MARKER,
  NullContextUnavailableError,
  markIsolationFixtureDatabase,
  personSettings,
  poolRunner,
  savepointRunner,
  stripForIsolation,
  summarizeIsolation,
  tenantSettings,
  type PoolLike,
  type ProofState,
  type Queryable,
  type TableIsolationReport
} from "@jarvis/core/testing";

/**
 * WP-MC8a fiks-runde 1 (L6, L7, M5): ENHETSTESTER (ingen database) av A/B-harniskens runnere, oppsummeringen og strip-vernet. En falsk tilkobling tar opp hvert kall, så rekkefølgen
 * (BEGIN, set_config, ROLLBACK, SAVEPOINT ...), hva som settes for hvilken kontekst (eier / tom streng / ingen eier) og hva som skjer når en NULL-kontekst ikke kan gis, er låst.
 * De ekte atferdsbevisene (mot Postgres) ligger i mutant- og matrisetestene.
 */
interface Call {
  readonly sql: string;
  readonly params: unknown[] | undefined;
}

class FakeClient implements Queryable {
  readonly calls: Call[] = [];
  readonly released: Array<boolean | Error | undefined> = [];
  constructor(
    /** Har tilkoblingen ALDRI satt innstillingen (NULL)? */
    private readonly pristine: boolean,
    private readonly failRollback = false
  ) {}
  async query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }> {
    this.calls.push({ sql: text, params });
    if (text.startsWith("SELECT current_setting")) return { rows: [{ unset: this.pristine }], rowCount: 1 };
    if (text === "ROLLBACK" && this.failRollback) throw new Error("rollback failed");
    return { rows: [], rowCount: 0 };
  }
  release(err?: boolean | Error): void {
    this.released.push(err);
  }
  get sqls(): string[] {
    return this.calls.map((c) => c.sql);
  }
}

function fakePool(clients: FakeClient[]): PoolLike & { readonly served: FakeClient[] } {
  const served: FakeClient[] = [];
  return {
    served,
    async connect() {
      const client = clients[Math.min(served.length, clients.length - 1)] as FakeClient;
      served.push(client);
      return client;
    }
  };
}

const SET_CONFIG = "SELECT set_config($1, $2, true), set_config($3, $4, true)";

describe("poolRunner: kontekst i en transaksjon som alltid rulles tilbake", () => {
  it("en eier: BEGIN, set_config(eier-innstilling + minnerom, lokal), fn, ROLLBACK; returnerer fn-verdien og gir tilkoblingen tilbake uten feil", async () => {
    const client = new FakeClient(false);
    const run = poolRunner(fakePool([client]), "personal");
    const value = await run("iso-tenant-a", async () => 42);
    expect(value).toBe(42);
    expect(client.sqls).toEqual(["BEGIN", SET_CONFIG, "ROLLBACK"]);
    expect(client.calls[1]?.params).toEqual(["jarvis.tenant_id", "iso-tenant-a", "jarvis.memory_spaces", "personal"]);
    expect(client.released).toEqual([false]);
  });

  it("tom streng: eier-innstillingen er '' (eksplisitt tom), minnerommet er fortsatt gyldig", async () => {
    const client = new FakeClient(false);
    await poolRunner(fakePool([client]), "personal")("", async () => undefined);
    expect(client.calls[1]?.params).toEqual(["jarvis.tenant_id", "", "jarvis.memory_spaces", "personal"]);
  });

  it("null (ingen eier) på en FERSK tilkobling: eier-innstillingen settes ALDRI, bare minnerommet; ingen set_config for jarvis.tenant_id", async () => {
    const client = new FakeClient(true);
    await poolRunner(fakePool([client]), "personal")(null, async () => undefined);
    expect(client.calls[0]).toEqual({ sql: "SELECT current_setting($1, true) IS NULL AS unset", params: ["jarvis.tenant_id"] });
    expect(client.sqls.slice(1)).toEqual(["BEGIN", "SELECT set_config($1, $2, true)", "ROLLBACK"]);
    expect(client.calls[2]?.params).toEqual(["jarvis.memory_spaces", "personal"]);
    expect(client.released).toEqual([false]);
  });

  it("null: brukte tilkoblinger (har allerede satt innstillingen) KASTES (release(true)) til poolen gir en fersk, og fn kjører på den ferske", async () => {
    const used1 = new FakeClient(false);
    const used2 = new FakeClient(false);
    const fresh = new FakeClient(true);
    const pool = fakePool([used1, used2, fresh]);
    let ranOn: unknown = null;
    await poolRunner(pool, "personal")(null, async (c) => {
      ranOn = c;
    });
    expect(used1.released).toEqual([true]);
    expect(used2.released).toEqual([true]);
    expect(used1.sqls).toEqual(["SELECT current_setting($1, true) IS NULL AS unset"]);
    expect(ranOn).toBe(fresh);
    expect(fresh.released).toEqual([false]);
    expect(pool.served).toHaveLength(3);
  });

  it("null: gir poolen kun brukte tilkoblinger kastes NullContextUnavailableError etter 26 forsøk (og alle ble kastet)", async () => {
    const pool = fakePool([new FakeClient(false)]);
    const clients: FakeClient[] = [];
    const used = Array.from({ length: 40 }, () => {
      const c = new FakeClient(false);
      clients.push(c);
      return c;
    });
    const many = fakePool(used);
    await expect(poolRunner(many, "personal")(null, async () => 1)).rejects.toBeInstanceOf(NullContextUnavailableError);
    expect(many.served).toHaveLength(26);
    for (const c of many.served) expect(c.released).toEqual([true]);
    await expect(poolRunner(pool, "personal")(null, async () => 1)).rejects.toThrow(/isolation_null_context_unavailable:jarvis\.tenant_id/);
  });

  it("personSettings: eier-innstillingen er jarvis.person_id, også for bevisstheten om en fersk tilkobling", async () => {
    const client = new FakeClient(true);
    const run = poolRunner(fakePool([client]), "personal", { settings: personSettings });
    await run(null, async () => undefined);
    expect(client.calls[0]?.params).toEqual(["jarvis.person_id"]);
    const second = new FakeClient(false);
    await poolRunner(fakePool([second]), "personal", { settings: personSettings })("iso-person-a", async () => undefined);
    expect(second.calls[1]?.params).toEqual(["jarvis.person_id", "iso-person-a", "jarvis.memory_spaces", "personal"]);
  });

  it("feiler ROLLBACK, kastes tilkoblingen (release(true)); en feil i fn forplanter seg etter ROLLBACK", async () => {
    const broken = new FakeClient(false, true);
    await poolRunner(fakePool([broken]), "personal")("a", async () => 1);
    expect(broken.released).toEqual([true]);
    const ok = new FakeClient(false);
    await expect(
      poolRunner(fakePool([ok]), "personal")("a", async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    expect(ok.sqls.at(-1)).toBe("ROLLBACK");
    expect(ok.released).toEqual([false]);
  });
});

describe("savepointRunner: SAVEPOINT + SET LOCAL ROLE i en åpen transaksjon", () => {
  it("rekkefølgen: SAVEPOINT, SET LOCAL ROLE, set_config, fn, ROLLBACK TO SAVEPOINT, RELEASE; savepoint-navnet telles opp", async () => {
    const client = new FakeClient(false);
    const run = savepointRunner(client, "jarvis_login", "personal");
    await run("iso-tenant-a", async () => undefined);
    await run("", async () => undefined);
    expect(client.sqls).toEqual([
      "SAVEPOINT iso_sp_1",
      'SET LOCAL ROLE "jarvis_login"',
      SET_CONFIG,
      "ROLLBACK TO SAVEPOINT iso_sp_1",
      "RELEASE SAVEPOINT iso_sp_1",
      "SAVEPOINT iso_sp_2",
      'SET LOCAL ROLE "jarvis_login"',
      SET_CONFIG,
      "ROLLBACK TO SAVEPOINT iso_sp_2",
      "RELEASE SAVEPOINT iso_sp_2"
    ]);
    expect(client.calls[2]?.params).toEqual(["jarvis.tenant_id", "iso-tenant-a", "jarvis.memory_spaces", "personal"]);
    expect(client.calls[7]?.params).toEqual(["jarvis.tenant_id", "", "jarvis.memory_spaces", "personal"]);
  });

  it("null på en FERSK tilkobling: kun minnerom settes; på en tilkobling som allerede har satt innstillingen kastes NullContextUnavailableError og savepointet rulles likevel tilbake", async () => {
    const fresh = new FakeClient(true);
    await savepointRunner(fresh, "r", "personal")(null, async () => undefined);
    expect(fresh.calls.some((c) => c.sql.startsWith("SELECT set_config") && (c.params as unknown[])[0] === "jarvis.tenant_id")).toBe(false);
    expect(fresh.calls.find((c) => c.sql === "SELECT set_config($1, $2, true)")?.params).toEqual(["jarvis.memory_spaces", "personal"]);
    const used = new FakeClient(false);
    let ran = false;
    await expect(
      savepointRunner(used, "r", "personal")(null, async () => {
        ran = true;
      })
    ).rejects.toBeInstanceOf(NullContextUnavailableError);
    expect(ran).toBe(false);
    expect(used.sqls.slice(-2)).toEqual(["ROLLBACK TO SAVEPOINT iso_sp_1", "RELEASE SAVEPOINT iso_sp_1"]);
  });
});

describe("kontekstinnstillinger", () => {
  it("første oppføring er den som avgrenser raden: tenant -> jarvis.tenant_id, person -> jarvis.person_id; begge setter jarvis.memory_spaces", () => {
    expect(tenantSettings("a", "personal")).toEqual([["jarvis.tenant_id", "a"], ["jarvis.memory_spaces", "personal"]]);
    expect(personSettings("p", "personal")).toEqual([["jarvis.person_id", "p"], ["jarvis.memory_spaces", "personal"]]);
  });
});

describe("summarizeIsolation (L4): fullt og delvis bevist holdes fra hverandre, og lesing som ikke er bevist listes", () => {
  const report = (table: string, over: Partial<Record<"read" | "noContext" | "insert" | "update" | "updateMove" | "delete", ProofState>> = {}): TableIsolationReport => {
    const base = { read: "proven", noContext: "proven", insert: "proven", update: "proven", updateMove: "proven", delete: "proven", ...over } as const;
    const ok = !Object.values(base).some((s) => s.startsWith("failed:"));
    return { table, mode: "auto", ownerColumn: "tenant_id", ...base, ok };
  };

  it("tellinger: fullt, delvis (GRANT-avvist), feilet, og lesing ikke bevist (også når ALLE seks er avvist av GRANT)", () => {
    const all: TableIsolationReport[] = [
      report("full"),
      report("partial", { update: "denied_by_grant", updateMove: "denied_by_grant", delete: "denied_by_grant" }),
      report("nothing", { read: "denied_by_grant", noContext: "denied_by_grant", insert: "denied_by_grant", update: "denied_by_grant", updateMove: "denied_by_grant", delete: "denied_by_grant" }),
      report("broken", { read: "failed:LEKKASJE: x" })
    ];
    const s = summarizeIsolation(all);
    expect(s.tables).toBe(4);
    expect(s.behavioral).toBe(3);
    expect(s.fullyProven).toBe(1);
    expect(s.partiallyProven).toBe(2);
    expect(s.withGrantDenials).toBe(2);
    expect(s.failed).toEqual(["broken"]);
    expect(s.readNotProven).toEqual(["nothing", "broken"]);
    expect(s.grantDenials).toEqual([
      { table: "partial", ops: ["update", "updateMove", "delete"] },
      { table: "nothing", ops: ["read", "noContext", "insert", "update", "updateMove", "delete"] }
    ]);
  });
});

describe("L6: stripForIsolation nekter uten fixture-markør (enhet)", () => {
  const db = (marker: unknown): { queryable: Queryable; sqls: string[] } => {
    const sqls: string[] = [];
    return {
      sqls,
      queryable: {
        async query(text: string) {
          sqls.push(text);
          if (text.includes("shobj_description")) return { rows: [{ db: "real_db", marker }], rowCount: 1 };
          return { rows: [{ n: 0 }], rowCount: 0 };
        }
      }
    };
  };

  it("uten markør (null, tom, feil tekst): kaster isolation_strip_refused og kjører INGEN endrende setning", async () => {
    for (const marker of [null, "", "noe helt annet", `x ${ISOLATION_FIXTURE_MARKER}`]) {
      const { queryable, sqls } = db(marker);
      await expect(stripForIsolation(queryable)).rejects.toThrow(/isolation_strip_refused:real_db/);
      expect(sqls, String(marker)).toHaveLength(1);
    }
  });

  it("med markør (databasekommentaren starter med markøren) går den videre til constraint-spørringen", async () => {
    const { queryable, sqls } = db(`${ISOLATION_FIXTURE_MARKER}: kortlivet fixture`);
    await stripForIsolation(queryable);
    expect(sqls.length).toBeGreaterThan(1);
    expect(sqls.some((s) => s.includes("pg_constraint"))).toBe(true);
  });

  it("markIsolationFixtureDatabase setter databasekommentaren med markøren (COMMENT ON DATABASE via format %I/%L)", async () => {
    const sqls: string[] = [];
    await markIsolationFixtureDatabase({
      async query(text: string) {
        sqls.push(text);
        return { rows: [], rowCount: 0 };
      }
    });
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toContain("COMMENT ON DATABASE %I IS %L");
    expect(sqls[0]).toContain("current_database()");
    expect(sqls[0]).toContain(ISOLATION_FIXTURE_MARKER);
  });
});
