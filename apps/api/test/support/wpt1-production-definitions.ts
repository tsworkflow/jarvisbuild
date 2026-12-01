import { ExecutiveService, ExecutiveTransport, executiveToolDefinitions } from "@jarvis/executive";
import { GovernanceTransport, governanceToolDefinitions } from "@jarvis/governance";
import { OwnerControlsTransport, ownerControlsToolDefinitions } from "@jarvis/owner-controls";
import { SituationsTransport, situationsToolDefinitions } from "@jarvis/situations";
import {
  KnowledgeSearchTransport, MemorySearchTransport, cloudControlToolDefinitions, firstWaveTools, homeAssistantSituationReadTools, homeAssistantTools, knowledgeToolDefinitions, memoryToolDefinitions, applyIdempotencyDecisions,
  type ToolDefinition, type ToolGateway
} from "@jarvis/tool-gateway";
import { TasksDelegateTransport, tasksDelegateToolDefinitions } from "../../src/chat-jobs.ts";
import { RunRateTransport, runRateToolDefinitions } from "../../src/run-rate.ts";

/**
 * WP-T1: produksjonsregisteret slik komposisjonsroten bygger det (samme sammensetning som `part3-tool-manifest.test.ts` og `wpt1-idempotency-decisions.test.ts`): `firstWaveTools` + tilleggsdefinisjonene, stemplet med nøkkelkravet.
 * Delt av vaktene som trenger «hva er `required`» (kaller-vakten og beslutningsfixturen), slik at sammensetningen ikke kopieres.
 */
export function productionDefinitions(): ToolDefinition[] {
  const fakeGw = { list: () => [], health: new Map(), hasSecret: async () => true } as unknown as ToolGateway;
  return firstWaveTools({}, {
    additionalTools: [
      ...homeAssistantTools({ invoke: async () => ({}) } as never),
      ...executiveToolDefinitions(new ExecutiveTransport(new ExecutiveService(fakeGw))),
      ...ownerControlsToolDefinitions(new OwnerControlsTransport({} as never, fakeGw)),
      ...governanceToolDefinitions(new GovernanceTransport({} as never)),
      ...situationsToolDefinitions(new SituationsTransport({} as never, {} as never)),
      ...memoryToolDefinitions(new MemorySearchTransport({} as never, {} as never)),
      ...knowledgeToolDefinitions(new KnowledgeSearchTransport({} as never)),
      ...tasksDelegateToolDefinitions(new TasksDelegateTransport({} as never, {} as never)),
      ...runRateToolDefinitions(new RunRateTransport({} as never))
    ]
  });
}

/**
 * Definisjoner som registreres KUN med egne flagg og derfor ikke står i `firstWaveTools`, stemplet likt: skykontroll-skrivingene (docker/gce/cloudflare/langfuse/infisical/postgres_ops; klasse D = `required`) og de to
 * lese-handlingene for hjem-broen (`JARVIS_SITUATION_HOME=on`; klasse A).
 */
export function conditionalDefinitionsStamped(): ToolDefinition[] {
  return applyIdempotencyDecisions([...cloudControlToolDefinitions(), ...homeAssistantSituationReadTools({ invoke: async () => ({}) } as never)]);
}
