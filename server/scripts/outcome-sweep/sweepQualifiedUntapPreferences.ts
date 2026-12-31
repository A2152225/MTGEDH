/**
 * Outcome sweep preference for untap prompts limited to a color or subtype.
 * Chooses only a legal, tapped permanent that satisfies the untap filter.
 */
import { matchesQualifiedUntap, qualifiedUntaps } from './sweepQualifiedUntapSeeds.js';

type Response = { selections: any; cancelled?: boolean } | null;

const idOf = (entry: any): string => entry && typeof entry === 'object'
  ? String(entry.id ?? entry.permanentId ?? entry.targetId ?? '')
  : String(entry ?? '');

function selected(selections: any): string[] {
  if (Array.isArray(selections)) return selections.map(idOf);
  if (selections && typeof selections === 'object') {
    for (const key of ['targetIds', 'targets', 'selectedTargets', 'ids']) if (Array.isArray(selections[key])) return selections[key].map(idOf);
  }
  return typeof selections === 'string' ? [selections] : [];
}

function replace(selections: any, from: string, to: string): any {
  const swap = (entry: any): any => {
    if (idOf(entry) !== from) return entry;
    if (entry && typeof entry === 'object') {
      const copy = { ...entry };
      for (const key of ['id', 'permanentId', 'targetId']) if (String(copy[key] ?? '') === from) copy[key] = to;
      return copy;
    }
    return to;
  };
  if (Array.isArray(selections)) return selections.map(swap);
  if (selections && typeof selections === 'object') {
    const copy = { ...selections };
    for (const key of ['targetIds', 'targets', 'selectedTargets', 'ids']) if (Array.isArray(copy[key])) copy[key] = copy[key].map(swap);
    return copy;
  }
  return typeof selections === 'string' && selections === from ? to : selections;
}

/** Returns the adjusted response, or undefined when this is not a qualified untap prompt. */
export function preferQualifiedUntapTargets<T extends Response>(table: { game: any }, step: any, response: T): T | undefined {
  if (!response || response.cancelled) return undefined;
  const type = String(step?.type || '');
  if (type !== 'target_selection' && type !== 'tap_untap_target') return undefined;
  if (type === 'tap_untap_target' && step?.action && step.action !== 'untap') return undefined;
  const state = table.game?.state;
  if (!state) return undefined;
  const board: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  const ids = [step.permanentId, step.sourceId].map((id) => String(id || '')).filter(Boolean);
  const source = board.find((perm) => ids.includes(String(perm?.id)) || ids.includes(String(perm?.card?.id)));
  const description = [step.description, step.targetDescription, step.restrictionText].filter((v) => typeof v === 'string').join(' ');
  const direct = String(step.abilityText || step.activatedAbilityText || step.spellCastContext?.oracleText || step.effectText || '');
  let filters = qualifiedUntaps(direct);
  if (!direct) {
    const name = String(step.sourceName || step.cardName || '');
    const texts: string[] = [];
    if (source?.card?.oracle_text) texts.push(String(source.card.oracle_text));
    if (!texts.length && name) {
      for (const zones of Object.values(state.zones || {}) as any[]) {
        if (!zones || typeof zones !== 'object') continue;
        for (const pile of Object.values(zones)) if (Array.isArray(pile)) for (const card of pile) {
          if (card && typeof card === 'object' && String(card.name || '') === name && card.oracle_text) texts.push(String(card.oracle_text));
        }
      }
    }
    filters = texts.flatMap((text) => qualifiedUntaps(text));
    // Without the specific ability, leave mixed tap/untap cards to the existing preferences.
    if (type !== 'tap_untap_target' && !/\buntaps?\b/i.test(description)) {
      if (texts.some((text) => /(?:^|[^a-z])tap\s/i.test(text.replace(/\{t\}/gi, '')))) return undefined;
    }
  }
  if (/\btap\b/i.test(description) && !/\buntaps?\b/i.test(description)) return undefined;
  const targeted = filters.filter((filter) => filter.targeted);
  if (targeted.length) filters = targeted;
  if (!filters.length) return undefined;

  // If the prompt itself names another target, keep that decision for the other preferences.
  const targetDescription = String(step.targetDescription || '').toLowerCase();
  if (targetDescription && direct && !filters.some((filter) =>
    targetDescription.includes(filter.label) || filter.label.includes(targetDescription.replace(/^(?:another|other)\s+/, '').replace(/^target\s+/, '')))) {
    return undefined;
  }

  const valid: string[] = (Array.isArray(step.validTargets) ? step.validTargets : []).map(idOf).filter(Boolean);
  const actor = String(step.playerId || 'p1');
  const good = (id: string): boolean => {
    const perm = board.find((entry) => String(entry?.id) === id);
    if (!perm || !perm.tapped) return false;
    return filters.some((filter) => {
      if (filter.other && source && perm === source) return false;
      if (filter.scope === 'you' && String(perm.controller) !== actor) return false;
      if (filter.scope === 'opponent' && String(perm.controller) === actor) return false;
      return matchesQualifiedUntap(perm, filter);
    });
  };
  let selections = response.selections;
  const chosen = selected(selections);
  for (const current of chosen) {
    if (good(current)) continue;
    const used = new Set(selected(selections));
    const next = valid.find((id) => !used.has(id) && good(id));
    if (next) selections = replace(selections, current, next);
  }
  return selections === response.selections ? response : { ...response, selections };
}
