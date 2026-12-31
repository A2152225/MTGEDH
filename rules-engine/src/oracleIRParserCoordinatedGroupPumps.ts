// Two group pumps in one sentence: "<group> get +1/+0 until end of turn and <group> get -1/-0 until end
// of turn" (Stronghold Overseer) and "Until end of turn, <group> get +1/+1 and <group> get -1/-1"
// (Zealous Persecution). Each half becomes its own modify_pt step. Targeted halves are left alone.
// Public: splitCoordinatedGroupPumpAbilities.
import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

const HALF = '([^,."]+?) gets? ([+-]\\d)/([+-]\\d)';
const TRAILING = new RegExp('^' + HALF + '(?: until end of turn)?,? and ' + HALF + ' until end of turn\\.?$', 'i');
const LEADING = new RegExp('^until end of turn, ' + HALF + ',? and ' + HALF + '\\.?$', 'i');

function pump(group: string, power: string, toughness: string): OracleEffectStep {
  const subject = group.trim();
  return {
    kind: 'modify_pt',
    target: { kind: 'raw', text: subject.toLowerCase() },
    power: Number(power),
    toughness: Number(toughness),
    duration: 'end_of_turn',
    raw: subject + ' get ' + power + '/' + toughness + ' until end of turn',
  } as unknown as OracleEffectStep;
}

export function splitCoordinatedGroupPumpAbilities<T extends { readonly type?: string; readonly text?: unknown; readonly effectText?: unknown; readonly steps?: readonly OracleEffectStep[] }>(abilities: T[]): T[] {
  return abilities.map((ability) => {
    if (ability.type === 'static' || ability.steps?.length !== 1) return ability;
    const text = String(ability.effectText || ability.text || '').trim();
    if (!/ and /i.test(text) || !/until end of turn/i.test(text)) return ability;
    const m = text.match(TRAILING) ?? text.match(LEADING);
    if (!m || /\b(?:target|if|where|for each|gains?|has|have)\b/i.test(m[1] + ' ' + m[4])) return ability;
    return { ...ability, steps: [pump(m[1], m[2], m[3]), pump(m[4], m[5], m[6])] };
  });
}
