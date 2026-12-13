/**
 * Adjective-qualified single trigger targets (CR 115.1, 603.3d): "destroy target nonbasic land an opponent controls"
 * (Magmatic Hellkite), "exile target historic permanent you control" (Sentinel of the Pearl Trident), "destroy target
 * Aura" (Setessan Starbreaker), "destroy target Vampire, Werewolf, or Zombie" (Slayer of the Wicked). The phrase is read
 * by the shared target-phrase reader, and the trigger's target prompt keeps only permanents that match it.
 */
import { filterTargetsByQualifiers, parseQualifiedTargetPhrase } from '../../rules-engine/targeting-handlers/targetingQualifiedTargetPhrase.js';

export type QualifiedTriggerTargetReqs = ReturnType<typeof parseQualifiedTargetPhrase>;

export function readQualifiedTriggerTarget(effectText: string): QualifiedTriggerTargetReqs {
  try {
    return parseQualifiedTargetPhrase(String(effectText || '').toLowerCase());
  } catch {
    return null;
  }
}

/** The target type the prompt should match by when the trigger metadata named none. */
export function qualifiedTriggerTargetType(reqs: QualifiedTriggerTargetReqs): string {
  if (!reqs) return '';
  return reqs.targetTypes.length === 1 ? String(reqs.targetTypes[0] || '') : 'permanent';
}

export function filterTriggerTargetsByQualifiedPhrase<T extends { id: string }>(
  targets: T[],
  battlefield: readonly any[],
  reqs: QualifiedTriggerTargetReqs,
  controller: string,
  metadataTyped = false,
): T[] {
  if (!reqs || !Array.isArray(targets)) return targets;
  // Typed by the trigger metadata already: keep its type match and apply only the adjective qualifiers, since the
  // phrase reader takes trailing words of a longer effect ("target creature equal to ...", "target creature blocks")
  // as subtype words.
  if (metadataTyped) {
    const q: Record<string, unknown> = { ...((reqs as any).targetQualifiers || {}) };
    for (const key of Object.keys(q)) if (/^typeWords/.test(key)) delete q[key];
    reqs = { ...reqs, targetTypes: ['permanent'], targetQualifiers: q as any };
  }
  const types = reqs.targetTypes.map((t) => String(t).toLowerCase()).filter((t) => t && t !== 'permanent');
  const excluded = (reqs.targetFilterExcludeTypes || []).map((t) => String(t).toLowerCase());
  return filterTargetsByQualifiers(targets, battlefield, reqs).filter((target) => {
    const perm: any = (battlefield || []).find((p: any) => String(p?.id || '') === String(target?.id));
    if (!perm) return true;
    const typeLine = String(perm.card?.type_line || perm.type_line || '').toLowerCase();
    if (types.length > 1 && !types.some((t) => typeLine.includes(t))) return false;
    if (excluded.some((t) => typeLine.includes(t))) return false;
    if (reqs.targetControllerConstraint === 'you') return String(perm.controller || '') === controller;
    if (reqs.targetControllerConstraint === 'opponent') return String(perm.controller || '') !== controller;
    return true;
  });
}
