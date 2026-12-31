// "(up to one) target <creature type> you control" on loyalty abilities (Huatli, Dinosaur Knight),
// which parseTargetRequirements leaves without a usable target type.
// Public: subtypeCreatureTargetReqs.
import { isCreatureTypeWord } from '../../../../shared/src/creatureTypes.js';

const COUNTS: Record<string, number> = { one: 1, two: 2, three: 3 };

export function subtypeCreatureTargetReqs(abilityText: string, parsed?: { needsTargets?: boolean; targetTypes?: readonly string[] }) {
  // The main parser can return the whole phrase ("dinosaur you control") as the target type.
  if (parsed?.needsTargets && !(parsed.targetTypes || []).some((type) => /\b(?:you control|controls|don't control)$/i.test(String(type)))) return null;
  const raw = String(abilityText || '').replace(/\u2019/g, "'").toLowerCase();
  const effect = raw.slice(raw.indexOf(':') + 1);
  if ((effect.match(/\btargets?\b/g) || []).length !== 1) return null;
  const m = effect.match(/\b(up to (one|two|three) )?target ([a-z][a-z'-]*) (you control|an opponent controls|you don't control)\b/);
  if (!m || !isCreatureTypeWord(m[3])) return null;
  return {
    needsTargets: true,
    targetTypes: ['creature'],
    minTargets: m[1] ? 0 : 1,
    maxTargets: m[2] ? COUNTS[m[2]] : 1,
    targetDescription: m[0],
    targetControllerConstraint: (m[4] === 'you control' ? 'you' : 'opponent') as 'you' | 'opponent',
    targetFilterRequiredTypeWords: [m[3]],
  };
}
