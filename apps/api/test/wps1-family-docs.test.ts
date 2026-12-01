import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STEPUP_BOUND_FLAG_GROUPS, STEPUP_CHANNEL_BINDING_ENV } from "@jarvis/contracts";

/**
 * WP-S1 fiks-runde 1, B-L3 (STILLE NO-OP FOR EIEREN): de fire flaggfamiliene (`personal`, `growth_write`, `comms_outbound`, `situation_signals`) har INGEN effekt uten `JARVIS_STEPUP_CHANNEL_BINDING=enforce`. En eier som
 * følger en gammel runbook-linje («sett FLAGGET=on») ser ellers ingenting skje, og årsaken står bare i loggen og `/infra/status`. Her låses at:
 *  A. hver familie-runbook har et avsnitt som nevner familiens flagg, forutsetningen `JARVIS_STEPUP_CHANNEL_BINDING=enforce` og årsaken `stepup_binding_not_enforced`;
 *  B. trinnene som slår flagget på setter `enforce` FØRST (rekkefølgen i selve linjen);
 *  C. det gamle ÅPNE forbeholdet («step-up-kanalen er klient-påstått») står ikke igjen uten at SAMME linje sier at det er lukket av WP-S1 (i alle dokumentene pakken har rettet);
 *  D. flaggkommentarene i `.env.example` har forutsetningen i blokken over HVERT av flaggene.
 * Delte dokumenter (DECISIONS, OPEN_QUESTIONS, FINDINGS_LEDGER, CLOSURE_MATRIX, PROJECT_STATUS, OWNER_ACTIONS) føres av lederen og dekkes ikke her.
 */
const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");
const ENFORCE = `${STEPUP_CHANNEL_BINDING_ENV}=enforce`;
const paragraphs = (text: string): string[] => text.split(/\n\s*\n/);

const FAMILY_RUNBOOKS: Readonly<Record<string, { file: string; flags: RegExp[] }>> = {
  personal: { file: "docs/runbooks/WPG2_PERSONAL.md", flags: [/JARVIS_PERSONAL_/] },
  growth_write: { file: "docs/runbooks/WPD3_GROWTH_WRITES.md", flags: [/JARVIS_GROWTH_WRITE_PLATFORMS/] },
  comms_outbound: { file: "docs/runbooks/WPG1_COMMS.md", flags: ["OUTBOUND", "VENDOR_READS", "CALLS", "CONTACTS", "MEETINGS"].map((s) => new RegExp(`JARVIS_COMMS_${s}|_${s}`)) },
  situation_signals: { file: "docs/runbooks/WPG4_SITUATION_BRIDGES.md", flags: [/JARVIS_SITUATION_SIGNALS/] }
};

describe("A: hver familie-runbook sier at flaggene krever enforce, og hva eieren ser uten", () => {
  it("registeret har akkurat de fire familiene denne vakten dekker", () => {
    expect(STEPUP_BOUND_FLAG_GROUPS.map((g) => g.id).sort()).toEqual(Object.keys(FAMILY_RUNBOOKS).sort());
  });

  for (const group of STEPUP_BOUND_FLAG_GROUPS) {
    it(`${group.id}: ${FAMILY_RUNBOOKS[group.id]?.file} har et avsnitt med familiens flagg, «${ENFORCE}», «stepup_binding_not_enforced» og at forbeholdet er lukket av WP-S1`, () => {
      const spec = FAMILY_RUNBOOKS[group.id] as { file: string; flags: RegExp[] };
      const block = paragraphs(read(spec.file)).find((p) => p.includes(ENFORCE) && p.includes("stepup_binding_not_enforced") && /lukket av WP-S1/i.test(p));
      expect(block, `${spec.file}: fant ikke avsnittet med forutsetningen`).toBeDefined();
      for (const flag of spec.flags) expect(block as string, `${spec.file}: avsnittet nevner ${String(flag)}`).toMatch(flag);
      expect(block as string, "sier at det er `DORMANT`/`NOT VERIFIED` på NAS").toMatch(/NOT VERIFIED/);
      expect(block as string).toContain("WPS1_STEPUP_CHANNEL_BINDING.md");
    });
  }
});

describe("B: trinnene som slår flagget på setter enforce FØRST", () => {
  const ORDERED: ReadonlyArray<{ file: string; line: RegExp; flag: string }> = [
    { file: "docs/runbooks/WPG1_COMMS.md", line: /^3\. \*\*Konto-allowlist \(sandbox\):\*\*/m, flag: "JARVIS_COMMS_OUTBOUND=on" },
    { file: "docs/runbooks/WPG2_PERSONAL.md", line: /^2\. \*\*Hjem \(P1a\):\*\*/m, flag: "JARVIS_PERSONAL_HOME_CRITICAL=on" },
    { file: "docs/runbooks/WPD3_GROWTH_WRITES.md", line: /^2\. \*\*Slå på ÉN plattform:\*\*/m, flag: "JARVIS_GROWTH_WRITE_PLATFORMS=google_ads" },
    { file: "docs/runbooks/WPG4_SITUATION_BRIDGES.md", line: /^2\. Sett `JARVIS_STEPUP_CHANNEL_BINDING=enforce` FØRST/m, flag: "JARVIS_SITUATION_SIGNALS=on" }
  ];
  for (const { file, line, flag } of ORDERED) {
    it(`${file}: «${flag}» står etter «${ENFORCE}» i samme trinn`, () => {
      const text = read(file);
      const m = line.exec(text);
      expect(m, `fant trinnet ${String(line)}`).not.toBeNull();
      const start = (m as RegExpExecArray).index;
      const step = text.slice(start, text.indexOf("\n", start));
      expect(step.indexOf(ENFORCE), "enforce er nevnt i trinnet").toBeGreaterThanOrEqual(0);
      expect(step.indexOf(flag), `«${flag}» er nevnt i trinnet`).toBeGreaterThanOrEqual(0);
      expect(step.indexOf(ENFORCE)).toBeLessThan(step.indexOf(flag));
    });
  }

  it("de to «NAS-verifiserbart»-linjene i WPG1 (sandbox) nevner enforce FØR utgående", () => {
    const lines = read("docs/runbooks/WPG1_COMMS.md").split("\n").filter((l) => l.startsWith("**NAS-verifiserbart"));
    expect(lines).toHaveLength(2);
    for (const l of lines) {
      expect(l.indexOf(ENFORCE)).toBeGreaterThanOrEqual(0);
      expect(l.indexOf(ENFORCE)).toBeLessThan(l.indexOf("JARVIS_COMMS_OUTBOUND=on"));
    }
  });
});

describe("C: det gamle åpne forbeholdet står ikke igjen uten at samme linje sier at WP-S1 har lukket det", () => {
  const FILES = [
    "docs/runbooks/WPG1_COMMS.md", "docs/runbooks/WPG2_PERSONAL.md", "docs/runbooks/WPD3_GROWTH_WRITES.md", "docs/runbooks/WPG4_SITUATION_BRIDGES.md", "docs/runbooks/WPG3_VISION.md",
    "docs/runbooks/WPN1_RESTRICTED_HISTORY.md", "docs/runbooks/FINANCE_D_CHAIN.md", "docs/UA8_PERSONAL_TWIN_DPIA.md", "docs/UA7_COMMUNICATIONS_DPIA.md", ".env.example"
  ];
  const STALE = /klient-?p[åa]st[åa]tt|klientp[åa]st[åa]tt/i;

  for (const file of FILES) {
    it(`${file}: hver linje som nevner «klient-påstått» sier også at det er lukket av WP-S1`, () => {
      const lines = read(file).split("\n").filter((l) => STALE.test(l));
      for (const l of lines) {
        expect(l, `${file}: «${l.slice(0, 90)}...»`).toMatch(/WP-S1/);
        expect(l, `${file}: «${l.slice(0, 90)}...»`).toMatch(/lukk(et|er)/i);
      }
    });
  }

  it("de dokumentene som omtalte forbeholdet har nå forutsetningen `enforce` og at det er `NOT VERIFIED`/`DORMANT` på NAS", () => {
    for (const file of ["docs/runbooks/WPG3_VISION.md", "docs/runbooks/WPN1_RESTRICTED_HISTORY.md", "docs/UA8_PERSONAL_TWIN_DPIA.md", "docs/UA7_COMMUNICATIONS_DPIA.md"]) {
      const text = read(file);
      expect(text, file).toContain(ENFORCE);
      expect(text, file).toMatch(/lukket av WP-S1/);
      expect(text, file).toMatch(/NOT VERIFIED/);
    }
  });

  it("FINANCE_D_CHAIN: HVER linje om `resolve_submit_outcome` som viser til WP-S1 sier at forutsetningen er bygget, at den gjelder med `enforce`, og at den er `DORMANT`/`NOT VERIFIED` på NAS", () => {
    const lines = read("docs/runbooks/FINANCE_D_CHAIN.md").split("\n").filter((l) => /resolve_submit_outcome/.test(l) && /WP-S1/.test(l));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const l of lines) {
      expect(l).toContain(ENFORCE);
      expect(l).toMatch(/nå bygget av WP-S1/);
      expect(l).toMatch(/NOT VERIFIED/);
      expect(l).toMatch(/DEFERRED|utenfor omfang/); // selve verktøyet er fortsatt ikke bygget
    }
  });
});

describe("D: flaggkommentarene i .env.example nevner forutsetningen over HVERT flagg i de fire familiene", () => {
  const env = read(".env.example").split("\n");
  // Blokken over et flagg = fra forrige blanke linje (eller filstart) til og med flagglinjen.
  const blockAbove = (name: string): string => {
    const at = env.findIndex((l) => new RegExp(`^#?\\s*${name}=`).test(l));
    if (at < 0) return "";
    let from = at;
    while (from > 0 && (env[from - 1] as string).trim() !== "") from -= 1;
    return env.slice(from, at + 1).join("\n");
  };
  for (const group of STEPUP_BOUND_FLAG_GROUPS) {
    for (const flag of group.flags) {
      it(`${flag.name} (${group.id}): blokken over flagget har «${ENFORCE}» og at uten den har flagget ingen effekt`, () => {
        const block = blockAbove(flag.name);
        expect(block, `fant ${flag.name} i .env.example`).not.toBe("");
        expect(block).toContain(ENFORCE);
        expect(block).toMatch(/INGEN effekt/);
        expect(block, "sier hva eieren ser i status når flagget er blokkert").toContain("stepup_binding_not_enforced");
      });
    }
  }
});
