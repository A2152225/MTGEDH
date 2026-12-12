/**
 * Keyword actions the residual unknown pass used to leave as static text or unknown:
 * double/triple/exchange a life total, behold, harness, and waterbend.
 * Origin parent: oracleIRParserPostprocessKeywordActionUnknownSteps.ts
 * Public entry: lowerKeywordActionLifeDesignation.
 */
import type { OracleEffectStep } from './oracleIR';
import { parsePlayerSelector } from './oracleIRParserUtils';

function clean(raw: string): string {
  return String(raw || '').replace(/[.]+$/g, '').trim();
}

export function lowerKeywordActionLifeDesignation(raw: string): OracleEffectStep | null {
  const normalized = clean(raw);

  const scaledLife = normalized.match(/^(double|triple) (target player's|target opponent's|your) life total$/i);
  if (scaledLife) {
    const whoWord = String(scaledLife[2] || '').toLowerCase();
    const whoText = whoWord.startsWith('your')
      ? 'you'
      : whoWord.startsWith('target opponent')
        ? 'target opponent'
        : 'target player';
    return {
      kind: String(scaledLife[1] || '').toLowerCase() === 'triple' ? 'triple_life' : 'double_life',
      who: parsePlayerSelector(whoText),
      raw: normalized,
    } as unknown as OracleEffectStep;
  }

  const exchange = normalized.match(/^exchange life totals with (target opponent|target player)$/i);
  if (exchange) {
    return {
      kind: 'exchange_life',
      who: parsePlayerSelector('you'),
      with: parsePlayerSelector(String(exchange[1] || '')),
      raw: normalized,
    } as unknown as OracleEffectStep;
  }

  const behold = normalized.match(/^behold (?:a|an) ([a-z][a-z' -]*)$/i);
  if (behold) {
    return {
      kind: 'behold',
      who: parsePlayerSelector('you'),
      quality: String(behold[1] || '').trim().toLowerCase(),
      raw: normalized,
    } as unknown as OracleEffectStep;
  }

  const harnessText = normalized.replace(/\s*\([^)]*\)/g, '').trim();
  const harnessKnown = harnessText.match(/^harness (this permanent|this creature|target creature|target permanent)$/i);
  // "Harness The Mind Stone" names the source. That is this permanent.
  const harnessNamed = !harnessKnown && /^harness ([a-z0-9][a-z0-9' ,:-]*)$/i.test(harnessText)
    && !/\b(?:target|each|another)\b/i.test(harnessText);
  if (harnessKnown || harnessNamed) {
    return {
      kind: 'harness',
      target: { kind: 'raw', text: harnessKnown ? String(harnessKnown[1] || '').toLowerCase() : 'this permanent' },
      raw: normalized,
    } as unknown as OracleEffectStep;
  }

  const waterbend = normalized.match(/^waterbend (?:\{(\d+)\}|(\d+))$/i);
  if (waterbend) {
    const generic = Number(waterbend[1] || waterbend[2] || '0');
    if (Number.isFinite(generic) && generic > 0) {
      return {
        kind: 'waterbend',
        who: parsePlayerSelector('you'),
        generic,
        raw: normalized,
      } as unknown as OracleEffectStep;
    }
  }

  return null;
}
