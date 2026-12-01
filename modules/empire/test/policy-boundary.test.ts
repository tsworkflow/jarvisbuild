import { IdentityContextSchema, type IdentityContext, type JsonValue } from "@jarvis/contracts";
import {
  InMemoryDeviceRegistry,
  InMemoryNonceStore,
  KillSwitch,
  PolicyGateway,
  type AuthorityConfig,
  type AuthorizationRequest,
  type PolicyAuditEvent
} from "@jarvis/policy";
import type { ToolExecuteRequest } from "@jarvis/tool-gateway";
import { describe, expect, it } from "vitest";
import type { EmpireGrant, NavigationProof } from "../src/index.ts";
import { Rng } from "./support/prng.ts";
import { issueGrant, makeWorld, verifyWith } from "./support/grant-fixtures.ts";
import { ROOT, readRepoFiles } from "./support/repo-scan.ts";

/**
 * K7(b) (E18, §24): en NAVIGASJONSGRANT blir aldri et rot-/selskapsverktøytoken. Negativ test mot Policy Gateway-grensen: en forespørsel som BARE bærer et EmpireGrant (eller et
 * verifisert navigasjonsbevis) nektes av den ekte `PolicyGateway` i `modules/policy` (som ikke endres), og et grant lagt ved som «godkjenning» eller blandet inn i en identitet endrer
 * aldri en avgjørelse til tillatelse. Tool Gateway tar kun `IdentityContext` (typesjekket her); begge portvokterne kjenner ikke pakken.
 */

async function grantAndProof(): Promise<{ grant: EmpireGrant; proof: NavigationProof }> {
  const world = makeWorld();
  const grant = issueGrant(world);
  const result = await verifyWith(world, grant);
  if (!result.ok) throw new Error(`forventet ok, fikk ${result.reason}`);
  return { grant, proof: result.proof };
}

const IDENTITY: IdentityContext = {
  person_id: "person-1",
  tenant_id: "tenant-1",
  memory_space_id: "home",
  session_id: "sess-1",
  device_id: "dev-1",
  channel: "web",
  auth_strength: "active"
};

function tool(capability_class: "A" | "B" | "C" | "D"): AuthorizationRequest["toolCall"] {
  return { tool_id: "files", action: "do_something", capability_class, parameters: { path: "x" } as Record<string, JsonValue> };
}

function makeGateway(): { gateway: PolicyGateway; audit: PolicyAuditEvent[] } {
  const audit: PolicyAuditEvent[] = [];
  const gateway = new PolicyGateway({
    devices: new InMemoryDeviceRegistry(),
    nonces: new InMemoryNonceStore(),
    killSwitch: new KillSwitch(),
    auditSink: (event) => {
      audit.push(event);
    }
  });
  return { gateway, audit };
}

const CLASSES = ["A", "B", "C", "D"] as const;

describe("K7(b): en forespørsel som BARE bærer et EmpireGrant eller navigasjonsbevis nektes av Policy Gateway", () => {
  it.each(CLASSES.map((c) => [c] as const))("klasse %s: grantet som identitet gir DENY invalid_identity_context", async (capabilityClass) => {
    const { gateway, audit } = makeGateway();
    const { grant } = await grantAndProof();
    const result = await gateway.authorize({ identity: grant as never, toolCall: tool(capabilityClass) });
    expect(result.decision).toBe("DENY");
    expect(result.reason).toBe("invalid_identity_context");
    expect(audit.at(-1)).toMatchObject({ decision: "DENY", reason: "invalid_identity_context", tenant_id: "unknown", person_id: "unknown" });
  });

  it.each(CLASSES.map((c) => [c] as const))("klasse %s: det verifiserte navigasjonsbeviset som identitet gir DENY invalid_identity_context", async (capabilityClass) => {
    const { gateway } = makeGateway();
    const { proof } = await grantAndProof();
    const result = await gateway.authorize({ identity: proof as never, toolCall: tool(capabilityClass) });
    expect(result).toMatchObject({ decision: "DENY", reason: "invalid_identity_context" });
  });

  it("verken grantet eller beviset (eller noe som ligner) er en IdentityContext, og ingen av dem har feltene Policy Gateway leser", async () => {
    const { grant, proof } = await grantAndProof();
    expect(IdentityContextSchema.safeParse(grant).success).toBe(false);
    expect(IdentityContextSchema.safeParse(proof).success).toBe(false);
    for (const value of [grant, proof] as ReadonlyArray<object>) {
      for (const field of ["tenant_id", "person_id", "memory_space_id", "device_id", "channel", "approval", "parameters", "identity"]) {
        expect(field in value, field).toBe(false);
      }
    }
  });

  it("blandet inn i en ellers gyldig identitet avvises det (identiteten er .strict()): ingen ekstra bærer av autoritet", async () => {
    const { gateway } = makeGateway();
    const { grant, proof } = await grantAndProof();
    for (const carrier of [{ ...IDENTITY, ...grant }, { ...IDENTITY, ...proof }, { ...IDENTITY, empire_grant: grant }, { ...IDENTITY, navigation_proof: proof }, { ...IDENTITY, jti: grant.jti }]) {
      for (const capabilityClass of CLASSES) {
        const result = await gateway.authorize({ identity: carrier as never, toolCall: tool(capabilityClass) });
        expect(result, capabilityClass).toMatchObject({ decision: "DENY", reason: "invalid_identity_context" });
      }
    }
  });

  it("grantet lagt ved som godkjenning (approval) er ikke en signert godkjenning: klasse D nektes, også for en gyldig identitet", async () => {
    const { gateway } = makeGateway();
    const { grant, proof } = await grantAndProof();
    for (const approval of [grant, proof, { ...grant, signature: "x" }]) {
      const result = await gateway.authorize({ identity: IDENTITY, toolCall: tool("D"), approval });
      expect(result.decision).toBe("DENY");
      expect(result.reason).toMatch(/^class_d_/);
      expect(result.reason).not.toMatch(/^class_d_valid/);
    }
  });

  it("selv for en suveren eier (kontroll: uten approval er klasse D tillatt) gjør et medsendt grant at kallet MÅ verifisere som godkjenning og dermed nektes - et grant kan aldri gjøre noe lettere", async () => {
    const { grant, proof } = await grantAndProof();
    const authority: AuthorityConfig = { owner_person_id: IDENTITY.person_id, owner_tenants: [IDENTITY.tenant_id] };
    const sovereign = new PolicyGateway({ devices: new InMemoryDeviceRegistry(), nonces: new InMemoryNonceStore(), killSwitch: new KillSwitch(), authority });
    const control = await sovereign.authorize({ identity: IDENTITY, toolCall: tool("D") });
    expect(control).toMatchObject({ decision: "ALLOW", reason: "class_d_sovereign_authority" });
    for (const approval of [grant, proof]) {
      const result = await sovereign.authorize({ identity: IDENTITY, toolCall: tool("D"), approval });
      expect(result.decision).toBe("DENY");
      expect(result.reason).toMatch(/^class_d_/);
    }
  });

  it("utsatt forbruk av nonce: et grant som approval gir verken ALLOW eller en commit-funksjon", async () => {
    const { grant } = await grantAndProof();
    const deferred = await makeGateway().gateway.authorize({ identity: IDENTITY, toolCall: tool("D"), approval: grant, deferNonceConsumption: true });
    expect(deferred.decision).toBe("DENY");
    expect(deferred.commit).toBeUndefined();
  });

  it("differensial: et grant som approval/ekstra felt endrer aldri en avgjørelse til tillatelse (klasse A-C er uendret, D er fortsatt DENY)", async () => {
    const { grant, proof } = await grantAndProof();
    for (const capabilityClass of CLASSES) {
      const without = await makeGateway().gateway.authorize({ identity: IDENTITY, toolCall: tool(capabilityClass) });
      for (const approval of [grant, proof]) {
        const withGrant = await makeGateway().gateway.authorize({ identity: IDENTITY, toolCall: tool(capabilityClass), approval });
        if (capabilityClass === "D") {
          expect(without.decision).toBe("DENY");
          expect(withGrant.decision).toBe("DENY");
        } else {
          expect(withGrant.decision).toBe(without.decision);
          expect(withGrant.reason).toBe(without.reason);
        }
      }
    }
  });

  it("egenskap (fast seed): ingen kombinasjon av grant-/bevisfelt som identitetsfelt gir ALLOW for klasse B-D (kun klasse A, som er ren lesing uten identitetskrav utover gyldig form)", async () => {
    const rng = new Rng(18);
    const { grant, proof } = await grantAndProof();
    const donors: Array<Record<string, unknown>> = [{ ...grant }, { ...proof }];
    const identityKeys = Object.keys(IDENTITY);
    const { gateway } = makeGateway();
    for (let i = 0; i < 300; i += 1) {
      const mutated: Record<string, unknown> = { ...IDENTITY };
      for (const key of identityKeys) {
        if (rng.float() < 0.35) {
          const donor = rng.pick(donors);
          const donorKeys = Object.keys(donor);
          mutated[key] = donor[rng.pick(donorKeys)];
        }
      }
      if (rng.float() < 0.4) mutated["jti"] = grant.jti;
      const capabilityClass = rng.pick(["B", "C", "D"] as const);
      const result = await gateway.authorize({ identity: mutated as never, toolCall: tool(capabilityClass) });
      const valid = IdentityContextSchema.safeParse(mutated).success;
      if (!valid) expect(result.reason).toBe("invalid_identity_context");
      // Selv en tilfeldig gyldig identitet gir ikke klasse C/D uten mandat/godkjenning: grantet bærer ingen slik autoritet.
      if (capabilityClass === "C") expect(result.decision).toBe("DENY");
      if (capabilityClass === "D") expect(result.decision).toBe("DENY");
    }
  });
});

describe("K7(b): Tool Gateway tar kun IdentityContext, og portvokterne kjenner ikke pakken", () => {
  it("typesjekk: verken EmpireGrant eller NavigationProof kan brukes som IdentityContext eller som identitet i en verktøyforespørsel", () => {
    // Disse linjene kompilerer BARE hvis typene er uforenlige: `@ts-expect-error` feiler typesjekken (`pnpm typecheck`) hvis noen gjør grantet/beviset tilordnelig.
    const asIdentity = (grant: EmpireGrant, proof: NavigationProof): void => {
      // @ts-expect-error et grant er ikke en IdentityContext
      const fromGrant: IdentityContext = grant;
      // @ts-expect-error et navigasjonsbevis er ikke en IdentityContext
      const fromProof: IdentityContext = proof;
      // @ts-expect-error et grant kan ikke være identiteten i en verktøyforespørsel
      const requestGrant: ToolExecuteRequest = { identity: grant, tool_id: "files", action: "do_something", parameters: {} };
      // @ts-expect-error et navigasjonsbevis kan ikke være identiteten i en verktøyforespørsel
      const requestProof: ToolExecuteRequest = { identity: proof, tool_id: "files", action: "do_something", parameters: {} };
      // @ts-expect-error et navigasjonsbevis kan ikke leveres som godkjenning av typen policy forventer (AuthorizationRequest.identity)
      const policyRequest: AuthorizationRequest = { identity: proof, toolCall: tool("A") };
      void [fromGrant, fromProof, requestGrant, requestProof, policyRequest];
    };
    expect(typeof asIdentity).toBe("function");
  });

  it("modules/policy og modules/tool-gateway (og core, minne, kunnskap) kjenner hverken EmpireGrant, navigasjonsbevis eller @jarvis/empire", () => {
    const files = readRepoFiles(["modules/policy/src", "modules/tool-gateway/src", "modules/core/src", "modules/memory/src", "modules/knowledge/src", "modules/context/src"]);
    expect(files.length).toBeGreaterThan(150);
    const pattern = /(EmpireGrant|NavigationProof|empire_navigation_proof|@jarvis\/empire|entity_set_hash|tier_epoch|membership_epoch|empire_epoch)/;
    expect(files.filter((file) => pattern.test(file.text)).map((file) => file.path)).toEqual([]);
    expect(ROOT.length).toBeGreaterThan(1);
  });
});
