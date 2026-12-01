import { describe, expect, it } from "vitest";
import {
  EMPIRE_GRANT_MAX_TTL_MS,
  EpochBook,
  ProcessLocalReplayGuard,
  isNavigationProofUnexpired,
  isVerifiedNavigationProof,
  revalidateNavigationProof,
  type EmpireGrantVerification,
  type NavigationProof
} from "../src/index.ts";
import { instantFromMs } from "../src/instant.ts";
import { ENTITY_A, ENTITY_B, NOW_MS, issueGrant, makeWorld, presenterFor, verifyWith, type World } from "./support/grant-fixtures.ts";

/**
 * Fiks-runde 1, review A: (L1) KJENTE BEGRENSNINGER i de prosess-lokale referanseimplementasjonene, beskrevet som tester (IKKE krav: de pinner dagens oppførsel så ingen tror noe annet, og
 * byttes ut av tester mot de varige implementasjonene i MCE2); (L2) klokkeregresjon ende-til-ende; (L3) «upåvirket av tid» er ikke «gyldig».
 */

function ok(result: EmpireGrantVerification): NavigationProof {
  if (!result.ok) throw new Error(`forventet ok, fikk ${result.reason}`);
  return result.proof;
}

describe("A-L1 KJENT BEGRENSNING (ikke et krav): prosess-lokale kilder gjenoppliver ugyldiggjorte grants og brukte jti etter omstart", () => {
  it("A-O8: etter tier_changed dør grantet; en NY EpochBook (omstart uten persistens, epoker 0) godtar det igjen - derfor MÅ en bump persisteres FØR den kvitteres (write-ahead, MCE2)", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    world.book.apply({ type: "tier_changed", entity_id: ENTITY_A });
    expect(await verifyWith(world, grant)).toMatchObject({ ok: false, reason: "stale_tier_epoch" });
    const restarted: World = { ...world, book: new EpochBook() };
    expect((await verifyWith(restarted, grant)).ok, "dagens prosess-lokale oppførsel: grantet lever igjen").toBe(true);
  });

  it("gjenopprettelse fra en ELDRE exportState() gir samme følge (snapshot tatt før bumpen gjenoppliver grantet)", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const snapshot = JSON.parse(JSON.stringify(world.book.exportState()));
    world.book.apply({ type: "tier_changed", entity_id: ENTITY_B });
    expect((await verifyWith(world, grant)).ok).toBe(false);
    const restored: World = { ...world, book: new EpochBook({ initial: snapshot }) };
    expect((await verifyWith(restored, grant)).ok, "dagens oppførsel: en eldre snapshot angrer bumpen").toBe(true);
  });

  it("A-O8: en brukt jti glemmes ved omstart av ReplayGuard (replay godtas innenfor PoP-vinduet) - derfor MÅ ReplayGuard være delt og varig i drift (MCE2)", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const captured = presenterFor(world, grant);
    expect((await verifyWith(world, grant, { ctx: { presenter: captured } })).ok).toBe(true);
    expect(await verifyWith(world, grant, { ctx: { presenter: captured } })).toMatchObject({ ok: false, reason: "grant_replayed" });
    const restarted: World = { ...world, replay: new ProcessLocalReplayGuard() };
    expect((await verifyWith(restarted, grant, { ctx: { presenter: captured } })).ok, "dagens prosess-lokale oppførsel: ny guard har glemt jti").toBe(true);
  });
});

describe("A-L2: klokken hopper forbi utløpet og tilbake: samme (grant, fanget bevis) godtas IKKE to ganger", () => {
  it("A-O1 ende-til-ende: replay etter at klokken har vært forbi utløpet gir replay_guard_unavailable (fail-closed), aldri ok", async () => {
    const world = makeWorld();
    const grant = issueGrant(world);
    const captured = presenterFor(world, grant);
    expect((await verifyWith(world, grant, { ctx: { presenter: captured } })).ok).toBe(true);
    expect(await verifyWith(world, grant, { ctx: { presenter: captured } })).toMatchObject({ ok: false, reason: "grant_replayed" });
    // Et annet, ubrukt grant verifiseres 6 minutter senere (guarden rydder den utløpte oppføringen).
    const later = NOW_MS + 6 * 60_000;
    const other = issueGrant(world, { issued_at: instantFromMs(later - 1_000) });
    expect((await verifyWith(world, other, { now_ms: later, presenter: { presented_at_ms: later } })).ok).toBe(true);
    // Klokken hopper tilbake: samme grant og SAMME fangede bevis (innenfor +-30 s av tilbakehoppet).
    const again = await verifyWith(world, grant, { now_ms: NOW_MS + 500, ctx: { presenter: captured } });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.reason).toBe("replay_guard_unavailable");
    expect(world.replay.size).toBe(1);
    expect(EMPIRE_GRANT_MAX_TTL_MS).toBe(300_000);
  });
});

describe("A-L3: isNavigationProofUnexpired sier kun noe om TID - beviset må revalideres før sensitiv navigasjon", () => {
  it("etter at revalideringen avviser er beviset fortsatt verifisert og ikke utløpt (gammelt navn isNavigationProofLive finnes ikke lenger)", async () => {
    const world = makeWorld();
    const proof = ok(await verifyWith(world, issueGrant(world)));
    world.book.apply({ type: "tier_changed", entity_id: ENTITY_B });
    const revalidation = await revalidateNavigationProof(proof, { now_ms: NOW_MS + 1_000, epochs: world.book, entities: world.entities });
    expect(revalidation).toMatchObject({ ok: false, reason: "stale_tier_epoch" });
    expect(isVerifiedNavigationProof(proof)).toBe(true);
    expect(isNavigationProofUnexpired(proof, NOW_MS + 1_000)).toBe(true);
    expect(isNavigationProofUnexpired(proof, proof.expires_at_ms)).toBe(false);
  });

  it("revalidering forbruker ikke jti, forlenger ikke utløpet og er idempotent (A-O6)", async () => {
    const world = makeWorld();
    const proof = ok(await verifyWith(world, issueGrant(world)));
    const sizeBefore = world.replay.size;
    for (let i = 0; i < 5; i += 1) {
      expect((await revalidateNavigationProof(proof, { now_ms: NOW_MS + i * 1_000, epochs: world.book, entities: world.entities })).ok).toBe(true);
    }
    expect(world.replay.size).toBe(sizeBefore);
    expect(proof.expires_at_ms - proof.issued_at_ms).toBeLessThanOrEqual(EMPIRE_GRANT_MAX_TTL_MS);
  });
});
