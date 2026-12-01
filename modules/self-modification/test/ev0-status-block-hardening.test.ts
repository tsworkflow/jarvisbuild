import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  STATUS_BLOCK_BEGIN, STATUS_BLOCK_END, StatusBlockInputError, UsageSnapshotSchema, checkStatusBlock, extractStatusBlock, isValidUtcTimestamp, manifestDerivedLines,
  renderEvolutionStatusBlock, spliceStatusBlock, type BudgetCaps, type EvolutionStatusInput, type StatusConstitution, type UsageSnapshot
} from "../src/index.ts";

/**
 * WP-EV0 fix1 (B-M5 + B-LOW): `--check` re-renderer de manifestavledede linjene og har en `body_sha256` over resten (en håndredigering gir funn), input til renderingen og
 * splicingen valideres (ingen markør/tabellrad kan injiseres), splicing er idempotent og bevarer linjeskift, og forbruksbildet avviser umulige tall og datoer.
 */
const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const CAPS: BudgetCaps = {
  max_auto_merges_per_day: 5, max_deploys_per_day: 3, max_deploys_per_hour: 1, max_owner_proposals_per_day: 10, max_evolution_cost_ore_per_month: 10_000,
  max_radar_cost_ore_per_month: 2000, max_eval_cost_ore_per_month: 3000, max_redteam_cost_ore_per_month: 1500, max_shadow_cost_ore_per_month: 1500, max_review_cost_ore_per_month: 2000,
  owner_time_budget_minutes_per_week: 240, max_owner_minutes_per_autonomous_change: 15
};
const USAGE: UsageSnapshot = {
  month: "2026-12", days_elapsed: 10, days_in_month: 31, spend_ore: { radar: 450, eval: 1000, redteam: 0, shadow: 1500, review: 300 },
  week_start: "2026-12-07", owner_minutes_week: 90, autonomous_changes_week: 6
};
const SIGNED: StatusConstitution = { version: 2, digest: "ab".repeat(32), signed: true, verification_code: null };
const DRAFT: StatusConstitution = { version: 2, digest: "ab".repeat(32), signed: false, verification_code: "constitution_unsigned" };
const input = (over: Partial<EvolutionStatusInput> = {}): EvolutionStatusInput => ({ generated_at: "2026-12-10T12:00:00.000Z", constitution: SIGNED, caps: CAPS, usage: USAGE, ...over });
const render = (over: Partial<EvolutionStatusInput> = {}): string => renderEvolutionStatusBlock(input(over));
const wrap = (block: string): string => `# STATUS\n\nfør\n\n${block}\nresten\n`;
const check = (doc: string, over: { version?: number; caps?: BudgetCaps; constitution?: StatusConstitution | null } = {}): string[] =>
  checkStatusBlock(doc, { version: over.version ?? 2, caps: over.caps ?? CAPS, ...(over.constitution === null ? {} : { constitution: over.constitution ?? SIGNED }) });

/** Beregner kontrollinjens `body_sha256` UAVHENGIG av koden under test (alt unntatt kontrollinjen, avsluttende blanke fjernet). */
function rehash(doc: string): string {
  const lines = doc.split("\n");
  const body = lines.filter((l) => !l.startsWith("<!-- evolution-status:")).join("\n");
  const begin = body.indexOf(STATUS_BLOCK_BEGIN);
  const endMarker = body.indexOf(STATUS_BLOCK_END) + STATUS_BLOCK_END.length;
  const digest = sha256(body.slice(begin, endMarker));
  return doc.replace(/body_sha256=[0-9a-f]{64}/, `body_sha256=${digest}`);
}
const without = (doc: string, find: string): string => {
  expect(doc, find).toContain(find);
  return doc.replace(find, "");
};
const edit = (doc: string, find: string | RegExp, replacement: string): string => {
  const next = doc.replace(find, replacement);
  expect(next, String(find)).not.toBe(doc);
  return next;
};

describe("A: inputen til renderingen valideres - ingen tekst kan sette inn en markør, en tabellrad eller en falsk status", () => {
  const field = (over: Partial<EvolutionStatusInput> | Record<string, unknown>): string | null => {
    try {
      renderEvolutionStatusBlock({ ...input(), ...over } as EvolutionStatusInput);
      return null;
    } catch (err) {
      expect(err).toBeInstanceOf(StatusBlockInputError);
      expect((err as StatusBlockInputError).code).toBe("status_block_input_invalid");
      expect((err as Error).message).toBe(`status_block_input_invalid:${(err as StatusBlockInputError).field}`);
      return (err as StatusBlockInputError).field;
    }
  };

  it("A1: generated_at må være et ekte ISO-UTC-tidspunkt - END-markør, linjeskift, HTML, ikke-dato og umulige datoer avvises (probe P2)", () => {
    for (const bad of [
      `x --> <script>alert(1)</script>\n${STATUS_BLOCK_END}`, STATUS_BLOCK_END, "2026-12-10T12:00:00Z\n- **Konstitusjon:** versjon 9 - SIGNERT", "2026-12-10", "2026-12-10T12:00:00", "2026-12-10T12:00:00+01:00",
      "2026-12-10T12:00:00.1234Z", "2026-02-31T00:00:00Z", "2026-12-10T24:00:00Z", "2026-12-10T12:60:00Z", "2026-12-10T12:00:60Z", "", " 2026-12-10T12:00:00Z", 5, null, undefined, {}
    ]) expect(field({ generated_at: bad }), JSON.stringify(bad)).toBe("generated_at");
    for (const ok of ["2026-12-10T12:00:00Z", "2026-12-10T12:00:00.1Z", "2026-12-10T12:00:00.12Z", "2026-12-10T12:00:00.123Z", "2024-02-29T23:59:59Z"]) expect(field({ generated_at: ok }), ok).toBeNull();
  });

  it("A2: konstitusjonen: versjon (trygt heltall >= 1), digest (64 små hex), signed (true/false/null) og feilkode (enkel identifikator eller null) - alt annet avvises", () => {
    for (const version of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, "2", null, undefined]) expect(field({ constitution: { ...SIGNED, version } }), String(version)).toBe("constitution.version");
    for (const digest of ["", "ab", "ab".repeat(31), "ab".repeat(33), "AB".repeat(32), "zz".repeat(32), `${"ab".repeat(31)}a\n`, 5, null]) expect(field({ constitution: { ...SIGNED, digest } }), String(digest)).toBe("constitution.digest");
    for (const signed of ["true", 1, 0, undefined, {}]) expect(field({ constitution: { ...SIGNED, signed } }), String(signed)).toBe("constitution.signed");
    for (const code of ["", "A", "1abc", "a b", "a|b", "a\n# h1", "a<!-- b -->", "a".repeat(81), "æøå", 5, {}, undefined]) {
      expect(field({ constitution: { ...DRAFT, verification_code: code } }), String(code)).toBe("constitution.verification_code");
    }
    for (const ok of ["constitution_unsigned", "a", "constitution_key_not_pinned", "a".repeat(80)]) expect(field({ constitution: { ...DRAFT, verification_code: ok } }), ok).toBeNull();
    for (const c of [null, undefined, "x", [], 5]) expect(field({ constitution: c }), String(c)).toBe("constitution");
  });

  it("A3: takene må være det strenge 12-felts-skjemaet (heltall >= 0): manglende/ekstra felt, negative, brøk, tekst, NaN og null avvises", () => {
    const bad: unknown[] = [null, undefined, {}, "x", { ...CAPS, extra: 1 }, { ...CAPS, max_deploys_per_day: -1 }, { ...CAPS, max_deploys_per_day: 1.5 }, { ...CAPS, max_deploys_per_day: "3" }, { ...CAPS, max_deploys_per_day: Number.NaN }, { ...CAPS, max_deploys_per_day: null }];
    for (const caps of bad) expect(field({ caps }), JSON.stringify(caps)).toBe("caps");
    const missing = Object.fromEntries(Object.entries(CAPS).filter(([key]) => key !== "max_review_cost_ore_per_month"));
    expect(field({ caps: missing })).toBe("caps");
  });

  it("A4: forbruksbildet må være gyldig (null er lov = ikke målt)", () => {
    expect(field({ usage: null })).toBeNull();
    for (const usage of [{}, { ...USAGE, extra: 1 }, { ...USAGE, days_in_month: 30 }, { ...USAGE, owner_minutes_week: -1 }, "x", undefined]) expect(field({ usage }), JSON.stringify(usage)).toBe("usage");
  });

  it("A5: selve inputen må være et objekt; og en gyldig input gir ALLTID nøyaktig én BEGIN, én END og én kontrollinje (også med alle varianter av signatur og forbruk)", () => {
    for (const v of [null, undefined, 5, "x", []]) expect(() => renderEvolutionStatusBlock(v as never)).toThrow(StatusBlockInputError);
    for (const constitution of [SIGNED, DRAFT, { ...SIGNED, signed: null }]) for (const usage of [null, USAGE, { ...USAGE, spend_ore: { ...USAGE.spend_ore, eval: null } }]) {
      const md = render({ constitution, usage });
      expect(md.split(STATUS_BLOCK_BEGIN).length - 1).toBe(1);
      expect(md.split(STATUS_BLOCK_END).length - 1).toBe(1);
      expect(md.split("\n").filter((l) => l.startsWith("<!-- evolution-status:"))).toHaveLength(1);
      expect(md.split("\n")[1]).toMatch(/^<!-- evolution-status: constitution_version=2 caps_sha256=[0-9a-f]{64} body_sha256=[0-9a-f]{64} -->$/);
      expect(check(wrap(md), { constitution })).toEqual([]);
    }
  });
});

describe("B: spliceStatusBlock - validerer blokken, er idempotent og bevarer linjeskift", () => {
  const block = render();
  const doc = wrap(block);

  it("B1: en blokk som ikke er en hel enkelt blokk gir null (to END, to BEGIN, tekst foran/etter, uten kontrollinje, ikke-blokk) - dokumentet endres aldri", () => {
    const control = block.split("\n")[1]!;
    const bad: Array<[string, string]> = [
      ["to END", block.replace(STATUS_BLOCK_END, `${STATUS_BLOCK_END}\n${STATUS_BLOCK_END}`)],
      ["to BEGIN", `${STATUS_BLOCK_BEGIN}\n${block}`],
      ["tekst foran", `forord\n${block}`],
      ["tekst etter", `${block}\netterord`],
      ["uten kontrollinje", block.replace(`${control}\n`, "")],
      ["to kontrollinjer", block.replace(control, `${control}\n${control}`)],
      ["uten END", block.replace(STATUS_BLOCK_END, "")],
      ["uten BEGIN", block.replace(STATUS_BLOCK_BEGIN, "")],
      ["END før BEGIN", `${STATUS_BLOCK_END}\n${block.replace(STATUS_BLOCK_END, "")}`],
      ["tom", ""],
      ["bare markørene", `${STATUS_BLOCK_BEGIN}\n${STATUS_BLOCK_END}\n`]
    ];
    for (const [label, b] of bad) expect(spliceStatusBlock(doc, b), label).toBeNull();
    expect(spliceStatusBlock(doc, block)).not.toBeNull();
    expect(spliceStatusBlock(doc, `${block}\n\n  \n`)).not.toBeNull(); // avsluttende blanke er lov (trimmes)
  });

  it("B2: idempotent: å splice samme blokk to ganger gir nøyaktig samme dokument (ingen ekstra blanke linjer samler seg opp) (SB11)", () => {
    const once = spliceStatusBlock(doc, block)!;
    const twice = spliceStatusBlock(once, block)!;
    expect(twice).toBe(once);
    expect(once).toBe(doc); // dokumentet inneholdt allerede nøyaktig denne blokken
    const other = render({ usage: null });
    const swapped = spliceStatusBlock(once, other)!;
    expect(spliceStatusBlock(swapped, other)).toBe(swapped);
    expect(swapped.startsWith("# STATUS\n\nfør\n\n")).toBe(true);
    expect(swapped.endsWith(`${STATUS_BLOCK_END}\n\nresten\n`)).toBe(true);
    expect(extractStatusBlock(swapped)).toBe(other.trimEnd());
  });

  it("B3: et CRLF-dokument får en CRLF-blokk (ingen blandede linjeskift), og --check godtar det; et LF-dokument forblir LF", () => {
    const crlfDoc = doc.replace(/\n/g, "\r\n");
    const spliced = spliceStatusBlock(crlfDoc, render({ usage: null }))!;
    expect(spliced).not.toBeNull();
    expect(spliced.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/); // hvert linjeskift er \r\n
    expect(spliced.endsWith("\r\nresten\r\n")).toBe(true);
    expect(check(spliced, { constitution: SIGNED })).toEqual([]);
    const lfSpliced = spliceStatusBlock(doc, render({ usage: null }))!;
    expect(lfSpliced).not.toContain("\r");
  });

  it("B4: blokken kan gis med CRLF (konverteres) - og linjeskiftet velges av dokumentet (etter BEGIN-markøren), ikke av blokken", () => {
    const crlfBlock = block.replace(/\n/g, "\r\n");
    expect(spliceStatusBlock(doc, crlfBlock)).toBe(doc);
    expect(spliceStatusBlock(doc.replace(/\n/g, "\r\n"), block)).toBe(doc.replace(/\n/g, "\r\n"));
  });

  it("B5: ødelagte/manglende markører i DOKUMENTET gir fortsatt null", () => {
    expect(spliceStatusBlock("ingen markører", block)).toBeNull();
    expect(spliceStatusBlock(doc.replace(STATUS_BLOCK_END, ""), block)).toBeNull();
    expect(spliceStatusBlock(`${doc}\n${block}`, block)).toBeNull();
  });
});

describe("C: checkStatusBlock re-renderer de manifestavledede linjene og sjekker body_sha256 (B-M5)", () => {
  const block = render();
  const doc = wrap(block);

  it("C1: en frisk blokk gir ingen funn - med og uten kjent konstitusjon, og for en UTKAST-blokk mot UTKAST-konstitusjonen", () => {
    expect(check(doc)).toEqual([]);
    expect(check(doc, { constitution: null })).toEqual([]);
    expect(check(wrap(render({ constitution: DRAFT })), { constitution: DRAFT })).toEqual([]);
  });

  it("C2: et redigert tak i tabellen (probe P1) gir funn - både body_modified og det avledede taket, uten å røre kontrollinjen", () => {
    const edited = edit(doc, /\| Radar \| [0-9,]+ \|/, "| Radar | 999,00 |");
    expect(check(edited)).toEqual(["status_block_body_modified", "status_block_derived_line_stale:cap:radar"]);
    // selv om den som redigerer regner ut body_sha256 på nytt, avslører re-renderingen det endrede taket
    expect(check(rehash(edited))).toEqual(["status_block_derived_line_stale:cap:radar"]);
  });

  it("C3: HVER manifestavledede linje fanges individuelt: endret, fjernet eller duplisert gir body_modified + nøyaktig det avledede funnet (11 linjer)", () => {
    const expected = manifestDerivedLines(CAPS, SIGNED);
    expect(expected.map((d) => d.id)).toEqual(["constitution", "digest", "cap:radar", "cap:eval", "cap:redteam", "cap:shadow", "cap:review", "cap:total", "limits", "week_budget", "change_cap"]);
    for (const d of expected) {
      const line = doc.split("\n").find((l) => (d.match === "line" ? l === d.text : l.startsWith(d.text)))!;
      expect(line, d.id).toBeDefined();
      // «endret»: en linje som skal være LIK får tekst på slutten; en kostnadsrad (kun begynnelsen er manifestavledet) får et annet tak i andre celle
      const changed = d.match === "line" ? `${line} (redigert)` : line.replace(d.text, d.text.replace(/\| [0-9,]+ \| $/, "| 999999,99 | "));
      expect(changed, d.id).not.toBe(line);
      for (const [how, mutated] of [
        ["endret", doc.replace(line, changed)], ["fjernet", doc.replace(`${line}\n`, "")], ["duplisert", doc.replace(line, `${line}\n${line}`)]
      ] as const) {
        expect(check(mutated), `${d.id} ${how}`).toEqual(["status_block_body_modified", `status_block_derived_line_stale:${d.id}`]);
        expect(check(rehash(mutated)), `${d.id} ${how} (rehash)`).toEqual([`status_block_derived_line_stale:${d.id}`]);
      }
    }
  });

  it("C4: fjernet tabell (probe P1): alle seks kostnadsrader mangler -> funn for hver, pluss body_modified", () => {
    const lines = doc.split("\n");
    const first = lines.findIndex((l) => l.startsWith("| Kategori |"));
    const last = lines.findIndex((l) => l.startsWith("| Totalt Evolution |"));
    const removed = [...lines.slice(0, first), "(tabell fjernet)", ...lines.slice(last + 1)].join("\n");
    expect(check(removed)).toEqual([
      "status_block_body_modified", ...["radar", "eval", "redteam", "shadow", "review", "total"].map((c) => `status_block_derived_line_stale:cap:${c}`)
    ]);
  });

  it("C5: feil digest og «UTKAST» byttet til «SIGNERT» (probe P1) avsløres når konstitusjonen er kjent; uten den fanges det av body_sha256", () => {
    const wrongDigest = edit(doc, /`[0-9a-f]{12}`/, "`ffffffffffff`");
    expect(check(wrongDigest)).toEqual(["status_block_body_modified", "status_block_derived_line_stale:digest"]);
    expect(check(wrongDigest, { constitution: null })).toEqual(["status_block_body_modified"]);
    const draftDoc = wrap(render({ constitution: DRAFT }));
    const flipped = edit(draftDoc, "UTKAST - IKKE signert/verifisert (constitution_unsigned): takene er IKKE autoritative ennå", "SIGNERT og verifisert (festet nøkkel)");
    expect(check(flipped, { constitution: DRAFT })).toEqual(["status_block_body_modified", "status_block_derived_line_stale:constitution"]);
    expect(check(rehash(flipped), { constitution: DRAFT })).toEqual(["status_block_derived_line_stale:constitution"]);
    expect(check(flipped, { constitution: null })).toEqual(["status_block_body_modified"]);
    // og motsatt: en SIGNERT blokk mot et manifest som nå ikke lenger verifiseres
    expect(check(doc, { constitution: DRAFT })).toEqual(["status_block_derived_line_stale:constitution"]);
  });

  it("C6: en håndredigering av noe som IKKE er manifestavledet (forbruksrad, forbehold, tidsstempel) fanges av body_sha256 alene", () => {
    for (const [find, replacement] of [
      [/\| Radar \| 20,00 \| 4,50 \|/, "| Radar | 20,00 | 0,00 |"], ["Run-rate er et enkelt snitt", "Run-rate er en garanti"], ["Generert 2026-12-10T12:00:00.000Z", "Generert 2030-01-01T00:00:00.000Z"],
      ["> GENERERT visning - rediger ikke for hånd.", "> Redigert for hånd."]
    ] as Array<[string | RegExp, string]>) {
      expect(check(edit(doc, find, replacement)), String(find)).toEqual(["status_block_body_modified"]);
    }
  });

  it("C7: foreldet blokk (versjon/tak i kontrollinjen) gir KUN de foreldet-funnene - ikke et tog av avledede funn", () => {
    expect(check(doc, { version: 3 })).toEqual(["status_block_version_stale:2!=3"]);
    expect(check(doc, { caps: { ...CAPS, max_radar_cost_ore_per_month: CAPS.max_radar_cost_ore_per_month + 1 } })).toEqual(["status_block_caps_stale"]);
    expect(check(doc, { version: 3, caps: { ...CAPS, owner_time_budget_minutes_per_week: 1 } }).sort()).toEqual(["status_block_caps_stale", "status_block_version_stale:2!=3"]);
  });

  it("C8: kontrollinjen: gammelt format (uten body_sha256), ødelagt hash og fjernet linje gir marker_missing; en ekstra kontrollinje gir malformed", () => {
    const control = block.split("\n")[1]!;
    expect(check(doc.replace(` body_sha256=${control.match(/body_sha256=([0-9a-f]{64})/)![1]}`, ""))).toEqual(["status_block_marker_missing"]);
    expect(check(doc.replace("body_sha256=", "body_sha256=0"))).toEqual(["status_block_marker_missing"]);
    expect(check(doc.replace(/body_sha256=[0-9a-f]{64}/, "body_sha256=XYZ"))).toEqual(["status_block_marker_missing"]);
    expect(check(without(doc, `${control}\n`))).toEqual(["status_block_marker_missing"]);
    expect(check(doc.replace(control, `${control}\n${control}`))).toEqual(["status_block_malformed"]);
    expect(check(doc.replace(control, `${control}\n<!-- evolution-status: bogus`))).toEqual(["status_block_malformed"]);
  });

  it("C9: markører: ingen blokk = missing; ødelagte/dupliserte markører = malformed", () => {
    expect(check("# ingenting\n")).toEqual(["status_block_missing"]);
    expect(check(doc.replace(STATUS_BLOCK_END, ""))).toEqual(["status_block_malformed"]);
    expect(check(`${doc}\n${block}\n`)).toEqual(["status_block_malformed"]);
    expect(check(`${STATUS_BLOCK_END}\n${doc}`)).toEqual(["status_block_malformed"]);
  });

  it("C10: linjeskift (CRLF) spiller ingen rolle for kontrollen, og en blokk med CRLF som redigeres får fortsatt funn", () => {
    const crlf = doc.replace(/\n/g, "\r\n");
    expect(check(crlf)).toEqual([]);
    expect(check(edit(crlf, /\| Radar \| [0-9,]+ \|/, "| Radar | 999,00 |"))).toEqual(["status_block_body_modified", "status_block_derived_line_stale:cap:radar"]);
  });

  it("C11: forbruk i en AJOURFØRT blokk endrer ikke de avledede linjene: en ny blokk med annet forbruk (men samme manifest) er fortsatt i orden", () => {
    for (const usage of [null, USAGE, { ...USAGE, owner_minutes_week: null }, { ...USAGE, spend_ore: { radar: 1, eval: 2, redteam: 3, shadow: 4, review: 5 } }]) {
      expect(check(wrap(render({ usage })))).toEqual([]);
    }
  });

  it("C12: manifestDerivedLines uten konstitusjon har ikke status- og digest-linjene (9 linjer), og rekkefølgen er fast", () => {
    expect(manifestDerivedLines(CAPS).map((d) => d.id)).toEqual(["cap:radar", "cap:eval", "cap:redteam", "cap:shadow", "cap:review", "cap:total", "limits", "week_budget", "change_cap"]);
    const lines = manifestDerivedLines(CAPS, SIGNED);
    expect(lines.filter((d) => d.match === "prefix").map((d) => d.id)).toEqual(["cap:radar", "cap:eval", "cap:redteam", "cap:shadow", "cap:review", "cap:total"]);
    expect(lines.find((d) => d.id === "cap:radar")!.text).toBe("| Radar | 20,00 | ");
    expect(lines.find((d) => d.id === "week_budget")!.text).toBe("| Ukebudsjett | 4,0 t (240 min) |");
    expect(lines.find((d) => d.id === "change_cap")!.text).toBe("| Tak pr. autonom endring | 15 min |");
    expect(lines.find((d) => d.id === "limits")!.text).toContain("auto-merger 5/døgn · deploys 3/døgn og 1/time · E2-forslag til eier 10/døgn");
  });
});

describe("D: UsageSnapshotSchema avviser umulige tall og datoer (31. februar, 1e300, ikke-mandager)", () => {
  const ok = (over: Record<string, unknown>): boolean => UsageSnapshotSchema.safeParse({ ...USAGE, ...over }).success;
  const issueOf = (over: Record<string, unknown>): string => {
    const r = UsageSnapshotSchema.safeParse({ ...USAGE, ...over });
    return r.success ? "ok" : (r.error.issues[0]?.message ?? "");
  };

  it("D1: days_in_month må være månedens faktiske antall dager (februar 28/29, ikke 31) - uttømmende for alle tolv måneder i et vanlig år og et skuddår", () => {
    const plain = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    for (let m = 1; m <= 12; m++) {
      for (const [year, days] of [[2026, plain[m - 1]!], [2024, m === 2 ? 29 : plain[m - 1]!]] as const) {
        const month = `${year}-${String(m).padStart(2, "0")}`;
        for (let candidate = 28; candidate <= 31; candidate++) {
          expect(ok({ month, days_in_month: candidate, days_elapsed: 1, week_start: "2026-12-07" }), `${month}:${candidate}`).toBe(candidate === days);
        }
      }
    }
    expect(issueOf({ month: "2026-02", days_in_month: 31 })).toBe("days_in_month_does_not_match_month");
    expect(ok({ month: "1900-02", days_in_month: 28, days_elapsed: 1 })).toBe(true); // 1900 er ikke skuddår
    expect(ok({ month: "1900-02", days_in_month: 29, days_elapsed: 1 })).toBe(false);
    expect(ok({ month: "2000-02", days_in_month: 29, days_elapsed: 1 })).toBe(true); // 2000 er skuddår
  });

  it("D2: dager gått kan ikke overstige dager i måneden", () => {
    expect(ok({ days_elapsed: 31 })).toBe(true);
    expect(ok({ month: "2026-11", days_in_month: 30, days_elapsed: 31 })).toBe(false);
    expect(issueOf({ month: "2026-11", days_in_month: 30, days_elapsed: 31 })).toBe("days_elapsed_above_days_in_month");
    expect(ok({ month: "2026-11", days_in_month: 30, days_elapsed: 30 })).toBe(true);
  });

  it("D3: beløp, eier-minutter og antall har øvre grenser (1e300 og alt over taket avvises), og NaN/Infinity/brøk/negativ avvises", () => {
    const spend = (radar: unknown) => ({ spend_ore: { ...USAGE.spend_ore, radar } });
    for (const bad of [1e300, 1e12 + 1, Number.POSITIVE_INFINITY, Number.NaN, 1.5, -1, "5", undefined]) expect(ok(spend(bad)), String(bad)).toBe(false);
    for (const good of [0, 1, 1e12, null]) expect(ok(spend(good)), String(good)).toBe(true);
    for (const bad of [10_081, 1e300, Number.NaN, -1, 0.5]) expect(ok({ owner_minutes_week: bad }), String(bad)).toBe(false);
    for (const good of [0, 10_080, null]) expect(ok({ owner_minutes_week: good }), String(good)).toBe(true);
    for (const bad of [1_000_001, 1e300, Number.NaN, -1]) expect(ok({ autonomous_changes_week: bad }), String(bad)).toBe(false);
    for (const good of [0, 1_000_000, null]) expect(ok({ autonomous_changes_week: good }), String(good)).toBe(true);
  });

  it("D4: week_start må være en ekte dato som er en MANDAG: ikke-datoer (2026-13-45, 2026-02-30), feil format og alle andre ukedager avvises", () => {
    for (const bad of ["2026-13-45", "2026-02-30", "2026-02-29", "2026-00-10", "2026-12-00", "2026-12-7", "26-12-07", "2026-12-07T00:00:00Z", "", "mandag", "2026-12-08", "2026-12-06"]) expect(ok({ week_start: bad }), bad).toBe(false);
    expect(issueOf({ week_start: "2026-12-08" })).toBe("week_start_must_be_a_real_monday");
    // uavhengig beregning: nøyaktig mandagene i hele 2026 og 2024 (skuddår) godtas, alle andre dager avvises
    for (const year of [2026, 2024]) {
      let monday = 0;
      for (let ms = Date.UTC(year, 0, 1); ms < Date.UTC(year + 1, 0, 1); ms += 86_400_000) {
        const d = new Date(ms);
        const text = d.toISOString().slice(0, 10);
        const isMonday = d.getUTCDay() === 1;
        expect(ok({ week_start: text }), text).toBe(isMonday);
        if (isMonday) monday++;
      }
      expect(monday).toBe(year === 2026 ? 52 : 53); // 1. januar 2024 er en mandag, så 2024 har 53 mandager
    }
  });

  it("D5: gyldige forbruksbilder godtas også ved randen (siste dag i måneden, null overalt = ikke målt), og feil på toppnivå avvises", () => {
    expect(UsageSnapshotSchema.safeParse(USAGE).success).toBe(true);
    expect(ok({ days_elapsed: 31, owner_minutes_week: null, autonomous_changes_week: null, spend_ore: { radar: null, eval: null, redteam: null, shadow: null, review: null } })).toBe(true);
    for (const bad of [null, undefined, "x", [], 5]) expect(UsageSnapshotSchema.safeParse(bad).success, String(bad)).toBe(false);
    expect(ok({ month: "2026-12 " })).toBe(false);
    expect(ok({ month: "2026-1" })).toBe(false);
  });

  it("D6: en gyldig men ekstrem input gir fortsatt en ren blokk (ingen eksponentialskrivemåte i tabellen): maksverdier vises med desimalformat", () => {
    const md = render({ usage: { ...USAGE, spend_ore: { radar: 1e12, eval: 0, redteam: 0, shadow: 0, review: 0 } } });
    expect(md).not.toMatch(/e\+\d/);
    expect(md.split("\n").find((l) => l.startsWith("| Radar |"))).toContain("10000000000,00");
  });
});

describe("E: isValidUtcTimestamp - kalender og klokkeslett er ekte", () => {
  it("E1: godtar `...Z` med 0-3 desimaler og ekte datoer; avviser alt annet (tidssone, mellomrom, 24:00, 60 s, 29. februar i vanlig år, 31. april)", () => {
    for (const good of ["2026-12-10T12:00:00Z", "2026-12-10T12:00:00.5Z", "2026-12-10T12:00:00.12Z", "2026-12-10T12:00:00.123Z", "2024-02-29T00:00:00Z", "2026-12-31T23:59:59Z", "2026-01-01T00:00:00Z", "2000-02-29T00:00:00Z"]) {
      expect(isValidUtcTimestamp(good), good).toBe(true);
    }
    for (const bad of ["2026-12-10T12:00:00+00:00", "2026-12-10 12:00:00Z", "2026-12-10T24:00:00Z", "2026-12-10T12:60:00Z", "2026-12-10T12:00:60Z", "2026-02-29T00:00:00Z", "2100-02-29T00:00:00Z", "2026-04-31T00:00:00Z",
      "2026-00-10T00:00:00Z", "2026-13-10T00:00:00Z", "2026-12-00T00:00:00Z", "2026-12-32T00:00:00Z", "2026-12-10T12:00:00.1234Z", "2026-12-10T12:00Z", "", "x", 5, null, undefined]) {
      expect(isValidUtcTimestamp(bad), String(bad)).toBe(false);
    }
  });
});

describe("F: eksempelfixturen er merket EKSEMPEL (fiktive tall må ikke forveksles med faktisk forbruk)", () => {
  it("F1: input- og golden-filen sier EKSEMPEL, og golden-filen har advarselen UTENFOR markørene (blokken kan ikke limes inn uten å fjerne den)", () => {
    const dir = new URL("../../../ops/evolution/fixtures/", import.meta.url);
    const json = readFileSync(new URL("status-block.example.input.json", dir), "utf8");
    const md = readFileSync(new URL("status-block.example.md", dir), "utf8");
    expect(json).toContain("EKSEMPEL");
    expect(md.startsWith("<!-- EKSEMPEL")).toBe(true);
    expect(md.indexOf("EKSEMPEL")).toBeLessThan(md.indexOf(STATUS_BLOCK_BEGIN));
    expect(JSON.parse(json)).toMatchObject({ _merknad: expect.stringContaining("EKSEMPEL") });
  });
});

describe("G: prognose- og markørkanter (SB02, SB03, SB08)", () => {
  const cell = (md: string, label: string, i: number): string => (md.split("\n").find((l) => l.startsWith(`| ${label} |`)) ?? "").split("|").slice(1, -1).map((c) => c.trim())[i] ?? "";
  const radar = (caps: Partial<BudgetCaps>, usage: Partial<UsageSnapshot> & { radar?: number }): string => {
    const { radar: spend, ...rest } = usage;
    return render({ caps: { ...CAPS, ...caps }, usage: { ...USAGE, ...rest, spend_ore: { ...USAGE.spend_ore, radar: spend ?? USAGE.spend_ore.radar } } });
  };

  it("G1: prognosen NØYAKTIG på taket er «innenfor»; ett øre over er «prognose over taket»; faktisk nøyaktig på taket er «innenfor» og ett over er «OVER TAKET» (SB02)", () => {
    const at = radar({ max_radar_cost_ore_per_month: 3100 }, { radar: 1000 }); // 1000 × 31/10 = 3100
    expect(cell(at, "Radar", 4)).toBe("31,00");
    expect(cell(at, "Radar", 5)).toBe("innenfor");
    const over = radar({ max_radar_cost_ore_per_month: 3100 }, { radar: 1001 }); // 3103,1 -> 3103
    expect(cell(over, "Radar", 4)).toBe("31,03");
    expect(cell(over, "Radar", 5)).toBe("prognose over taket");
    const exact = radar({ max_radar_cost_ore_per_month: 2000 }, { radar: 2000, days_elapsed: 31 });
    expect(cell(exact, "Radar", 5)).toBe("innenfor");
    expect(cell(exact, "Radar", 3)).toBe("100,0 %");
    expect(cell(radar({ max_radar_cost_ore_per_month: 2000 }, { radar: 2001, days_elapsed: 31 }), "Radar", 5)).toBe("OVER TAKET");
  });

  it("G2: run-raten rundes til nærmeste øre (ikke ned og ikke opp): 5 øre på dag 10 av 31 er 15,5 -> 16 øre, 1 øre er 3,1 -> 3 øre, 2 øre er 6,2 -> 6 øre (SB03)", () => {
    expect(cell(radar({}, { radar: 5 }), "Radar", 4)).toBe("0,16");
    expect(cell(radar({}, { radar: 1 }), "Radar", 4)).toBe("0,03");
    expect(cell(radar({}, { radar: 2 }), "Radar", 4)).toBe("0,06");
    expect(cell(radar({}, { radar: 4 }), "Radar", 4)).toBe("0,12"); // 12,4 -> 12
  });

  it("G3: markører i feil rekkefølge (END før BEGIN, én av hver) er malformed for sjekk, null for utdrag og splice (SB08)", () => {
    const swapped = `# x\n${STATUS_BLOCK_END}\nmidt imellom\n${STATUS_BLOCK_BEGIN}\nslutt\n`;
    expect(check(swapped)).toEqual(["status_block_malformed"]);
    expect(extractStatusBlock(swapped)).toBeNull();
    expect(spliceStatusBlock(swapped, render())).toBeNull();
    // rett rekkefølge men uten kontrollinje: marker_missing (ikke malformed)
    expect(check(`${STATUS_BLOCK_BEGIN}\nx\n${STATUS_BLOCK_END}\n`)).toEqual(["status_block_marker_missing"]);
  });
});

describe("H: WP-EV0 fix2 (B-N11: SB04, SB40, SB46) - en avledet linje må BEGYNNE linjen, eier-tid på nøyaktig ukebudsjettet er ikke «over», og kontrollinjen må være en HEL linje", () => {
  const block = render();
  const doc = wrap(block);

  it("H1 (SB04): en kostnadsrad der den avledede teksten står MIDT i linjen (ikke først) er ikke raden: derived_line_stale selv når hashen er regnet ut på nytt; en ekstra linje med teksten midt i er ikke en duplikat", () => {
    const line = doc.split("\n").find((l) => l.startsWith("| Radar | 20,00 | "))!;
    expect(line).toBeDefined();
    for (const prefixed of [`x${line}`, `> ${line}`, ` ${line}`, `- ${line}`, `\t${line}`]) {
      const mutated = doc.replace(line, prefixed);
      expect(mutated).not.toBe(doc);
      expect(mutated).toContain(prefixed);
      expect(check(rehash(mutated)), JSON.stringify(prefixed.slice(0, 3))).toEqual(["status_block_derived_line_stale:cap:radar"]);
    }
    // den ekte raden står der, og en ekstra linje har teksten KUN som delstreng: kun linjer som BEGYNNER med teksten teller (kontrakten i `DerivedLine.match`)
    const withNote = doc.replace(line, `${line}\nmerknad: ${line}`);
    expect(check(rehash(withNote))).toEqual([]);
    // de andre kostnadsradene og totalen har samme egenskap
    const ids: Array<[string, string]> = [["Evaluering", "eval"], ["Red team", "redteam"], ["Shadow/canary", "shadow"], ["Uavhengig review", "review"], ["Totalt Evolution", "total"]];
    for (const [label, id] of ids) {
      const row = doc.split("\n").find((l) => l.startsWith(`| ${label} |`))!;
      expect(row, label).toBeDefined();
      expect(check(rehash(doc.replace(row, `x${row}`))), label).toEqual([`status_block_derived_line_stale:cap:${id}`]);
    }
  });

  it("H2 (SB40): eier-tid NØYAKTIG på ukebudsjettet er ikke «OVER BUDSJETTET» (100,0 %); ett minutt over er det; tak 0: 0 min gir ingen flagg og 1 min gir «over budsjettet (tak 0)»", () => {
    const week = (caps: Partial<BudgetCaps>, minutes: number): string =>
      render({ caps: { ...CAPS, ...caps }, usage: { ...USAGE, owner_minutes_week: minutes } }).split("\n").find((l) => l.startsWith("| Brukt denne uken")) ?? "";
    expect(week({}, 239)).toBe("| Brukt denne uken (fra 2026-12-07) | 4,0 t (239 min) · 99,6 % |");
    expect(week({}, 240)).toBe("| Brukt denne uken (fra 2026-12-07) | 4,0 t (240 min) · 100,0 % |");
    expect(week({}, 241)).toBe("| Brukt denne uken (fra 2026-12-07) | 4,0 t (241 min) · 100,4 % · OVER BUDSJETTET |");
    const closed = { owner_time_budget_minutes_per_week: 0, max_owner_minutes_per_autonomous_change: 0 };
    expect(week(closed, 0)).toBe("| Brukt denne uken (fra 2026-12-07) | 0,0 t (0 min) |");
    expect(week(closed, 1)).toBe("| Brukt denne uken (fra 2026-12-07) | 0,0 t (1 min) · over budsjettet (tak 0) |");
    // en annen uke-grense gir samme kantoppførsel (ikke bare 240)
    const small = { owner_time_budget_minutes_per_week: 30, max_owner_minutes_per_autonomous_change: 10 };
    expect(week(small, 30)).not.toContain("OVER");
    expect(week(small, 31)).toContain("· OVER BUDSJETTET");
  });

  it("H3 (SB46): kontrollinjen må være en HEL linje: tekst bak eller foran den gir marker_missing (check) og null (splice) - ikke en «gyldig» kontrollinje inne i en lengre linje", () => {
    const control = block.split("\n")[1]!;
    expect(control.startsWith("<!-- evolution-status: ")).toBe(true);
    for (const bad of [`${control} x`, `${control}x`, `x${control}`, `> ${control}`, ` ${control}`]) {
      expect(check(doc.replace(control, bad)), JSON.stringify(bad.slice(0, 3))).toEqual(["status_block_marker_missing"]);
    }
    for (const bad of [`${control} x`, `${control}x`]) expect(spliceStatusBlock(doc, block.replace(control, bad)), JSON.stringify(bad.slice(-2))).toBeNull();
    // en HEL, riktig kontrollinje godtas både ved sjekk og splicing (idempotent)
    expect(check(doc)).toEqual([]);
    expect(spliceStatusBlock(doc, block)).toBe(doc);
  });

  it("H4 (MG48-tvillingen): statusblokkens egen skuddårsregel er den Gregorianske: 29. februar 1900/2100/2200/2300 er ugyldig, 2000/2400/2096/2104 gyldig - for tidspunkt, forbruksmåned og ukestart", () => {
    for (const year of [1900, 2100, 2200, 2300, 2026]) {
      expect(isValidUtcTimestamp(`${year}-02-29T00:00:00Z`), `${year}-02-29`).toBe(false);
      expect(isValidUtcTimestamp(`${year}-02-28T00:00:00Z`), `${year}-02-28`).toBe(true);
      expect(UsageSnapshotSchema.safeParse({ ...USAGE, month: `${year}-02`, days_in_month: 29, days_elapsed: 10 }).success, `${year}-02 med 29 dager`).toBe(false);
      expect(UsageSnapshotSchema.safeParse({ ...USAGE, month: `${year}-02`, days_in_month: 28, days_elapsed: 10 }).success, `${year}-02 med 28 dager`).toBe(true);
    }
    for (const year of [2000, 2400, 2096, 2104, 2024]) {
      expect(isValidUtcTimestamp(`${year}-02-29T00:00:00Z`), `${year}-02-29`).toBe(true);
      expect(isValidUtcTimestamp(`${year}-02-30T00:00:00Z`), `${year}-02-30`).toBe(false);
      expect(UsageSnapshotSchema.safeParse({ ...USAGE, month: `${year}-02`, days_in_month: 29, days_elapsed: 10 }).success, `${year}-02 med 29 dager`).toBe(true);
      expect(UsageSnapshotSchema.safeParse({ ...USAGE, month: `${year}-02`, days_in_month: 28, days_elapsed: 10 }).success, `${year}-02 med 28 dager`).toBe(false);
    }
    // ukestart (mandag) kan aldri være en umulig dato: 2100-02-29 finnes ikke (mandagen 2100-03-01 gjør det)
    expect(UsageSnapshotSchema.safeParse({ ...USAGE, week_start: "2100-02-29" }).success).toBe(false);
    expect(UsageSnapshotSchema.safeParse({ ...USAGE, week_start: "2100-03-01" }).success).toBe(true); // 2100-03-01 er en mandag
    expect(UsageSnapshotSchema.safeParse({ ...USAGE, week_start: "2000-02-28" }).success).toBe(true); // 2000-02-28 er en mandag
  });
});
