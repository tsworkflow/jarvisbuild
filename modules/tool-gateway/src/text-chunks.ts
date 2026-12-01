/**
 * WP-T1 fiks-1 (A-L6): deling av en lang tekst i meldingsdeler (Telegram tar maks ca. 4096 tegn; vi bruker 3900).
 *
 * Før kuttet `slice(i, i + 3900)` på UTF-16-enheter: et surrogatpar (emoji og andre tegn utenfor BMP) som lå på delegrensen ble delt i to ENSOMME surrogater. Med `JARVIS_TOOL_REQUEST_DIGEST=enforce` avvises en slik del
 * (`request_digest_invalid:lone_surrogate`: et ensomt surrogat kan ikke representeres i UTF-8), og hos leverandøren ville det blitt et erstatningstegn. Her flyttes kuttet ett steg tilbake når det ville delt et par,
 * slik at hver del er velformet tekst. Delene settes sammen til nøyaktig den opprinnelige teksten (ingen tegn mistes eller dupliseres).
 *
 * `offset` er delens startposisjon i den opprinnelige teksten (UTF-16-enheter) og brukes av kallerne som del av idempotensnøkkelen (`<prefiks>-<offset>`): samme tekst gir alltid samme deling og dermed samme nøkler.
 * Er teksten tom, finnes ingen deler (som den gamle løkken).
 */
export interface TextChunk {
  offset: number;
  text: string;
}

const isHighSurrogate = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff;
const isLowSurrogate = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff;

export function splitTextForMessages(text: string, maxUnits: number): TextChunk[] {
  // Et par er to enheter: under 2 kunne en del aldri få plass til ett tegn utenfor BMP, og løkken ville stått stille.
  const max = Math.max(2, Math.trunc(maxUnits));
  const chunks: TextChunk[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + max, text.length);
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) end -= 1;
    chunks.push({ offset: start, text: text.slice(start, end) });
    start = end;
  }
  return chunks;
}
