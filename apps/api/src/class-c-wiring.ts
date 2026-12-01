import { businessClassCAdapters } from "@jarvis/business";
import { growthClassCAdapters } from "@jarvis/growth";
import { CLASS_C_PIPELINE_FLAG, createClassCPipeline, defaultClassCAdapters, parseClassCMode, redactVendorText, type ClassCPipeline } from "@jarvis/tool-gateway";

/**
 * WP-AUTH2a (JARVIS-014): ÉN felles kobling av klasse C-pipelinen for api OG worker (API/worker-parity: begge kaller denne, ingen kopi). Modus leses fra `JARVIS_CLASS_C_PIPELINE`:
 *   - `off` (standard, tom/usatt og ENHVER ukjent verdi): INGEN option sendes til `ToolGateway` - gatewayen er identisk med main (ukjent verdi meldes høyt, aldri en stille `enforce`);
 *     verdien leses som de øvrige flerverdige modus-flaggene på main (`JARVIS_MODEL_ADVISOR` m.fl.): omsluttende blanke og store/små bokstaver spiller ingen rolle (` ENFORCE ` er `enforce`), alt annet er ukjent (A-L2);
 *   - `observe` / `enforce`: pipelinen settes sammen av adaptere fra tool-gateway (GitHub, Drive) og fra domenemodulene som eier tilstanden (vekst, forretning).
 * Et adapter-sett for en handling som ikke er registrert i denne prosessen er harmløst (`begin()` engasjerer kun for registrerte klasse C-handlinger med adapter).
 */
export interface ClassCWiring {
  /** Spres inn i `ToolGateway`-options: tom ved modus off. */
  options: { classCPipeline?: ClassCPipeline };
  /** Oppstartslogg (kun navn og modus), eller `null` når pipelinen er av. */
  log: Record<string, unknown> | null;
  /** Sann når flagget hadde en ukjent verdi (tolket som off): meldes med `console.error`. */
  invalid: boolean;
}

/** Gyldige verdier (for advarselen): en skrivefeil skal vise hva som er riktig. */
const EXPECTED_MODES = ["off", "observe", "enforce"] as const;

/**
 * A-L2: verdien som ble lest, til advarselen. Kun synlige ASCII-tegn, kuttet til 24 og gjennom den felles hemmelighetsskanneren: en modus-skrivefeil skal være lett å se i loggen, men loggen er aldri en lekkasjevei
 * (en feilplassert hemmelighet i dette flagget blir `[REDACTED:...]`, og er uansett lengre enn 24 tegn).
 */
function receivedValue(raw: string): string {
  return redactVendorText(raw.replace(/[^\x20-\x7E]/g, "?"), 24);
}

export function createClassCWiring(env: Record<string, string | undefined>): ClassCWiring {
  const raw = env[CLASS_C_PIPELINE_FLAG];
  const { mode, invalid } = parseClassCMode(raw);
  if (invalid) {
    return {
      options: {},
      log: {
        msg: "class_c_pipeline_mode_invalid", flag: CLASS_C_PIPELINE_FLAG, received: receivedValue(String(raw)), expected: [...EXPECTED_MODES], effective_mode: "off",
        hint: "Ukjent verdi: klasse C-pipelinen er AV (off). Gyldige verdier er off, observe og enforce (store/små bokstaver og omsluttende blanke er tillatt). Rett verdien og restart api og worker."
      },
      invalid: true
    };
  }
  if (mode === "off") return { options: {}, log: null, invalid: false };
  const pipeline = createClassCPipeline({ mode, adapters: [...defaultClassCAdapters(), ...growthClassCAdapters(), ...businessClassCAdapters()] });
  return { options: { classCPipeline: pipeline }, log: pipeline.describe(), invalid: false };
}
