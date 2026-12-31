/**
 * Outcome sweep target preferences for prompts whose default (first / AI) choice hides the effect:
 *  - re-attaching an Equipment or Aura ("attach this Equipment to target creature you control", Equip)
 *    picks the creature it is already attached to, so attachedTo never changes;
 *  - "destroy all creatures with power greater than target creature's power" needs a low-power target,
 *    and "power less than target creature's power" needs a high-power target.
 * Only target-selection answers are adjusted, and only when another legal target satisfies the preference.
 */
import { getCurrentPowerToughness } from '../../src/state/modules/currentPowerToughness.js';
import { relativePowerTargetNeed } from './sweepFilteredBoardSeeds.js';
import { preferCounterMoveTargets } from './sweepCounterMovePreferences.js';
import { preferQualifiedUntapTargets } from './sweepQualifiedUntapPreferences.js';

type Response = { selections: any; cancelled?: boolean } | null;

function sourceOracle(state: any, step: any): string {
  const name = String(step?.sourceName || step?.cardName || '');
  const texts: string[] = [];
  const consider = (card: any) => {
    if (!card || typeof card !== 'object') return;
    if (name && String(card.name || '') !== name) return;
    const text = String(card.oracle_text || (Array.isArray(card.card_faces) ? card.card_faces.map((face: any) => face?.oracle_text || '').join('\n') : ''));
    if (text) texts.push(text);
  };
  for (const perm of state?.battlefield || []) consider(perm?.card);
  for (const item of state?.stack || []) consider(item?.card || item);
  for (const zones of Object.values(state?.zones || {}) as any[]) {
    if (!zones || typeof zones !== 'object') continue;
    for (const pile of Object.values(zones)) if (Array.isArray(pile)) for (const card of pile) consider(card);
  }
  return texts.sort((a, b) => b.length - a.length)[0] || '';
}

function findSourcePermanent(state: any, step: any): any {
  const ids = [step?.permanentId, step?.sourceId].map((id) => String(id || '')).filter(Boolean);
  const board: any[] = state?.battlefield || [];
  const byId = board.find((perm) => ids.includes(String(perm?.id)) || ids.includes(String(perm?.card?.id)));
  if (byId) return byId;
  const name = String(step?.sourceName || '');
  return name ? board.find((perm) => String(perm?.card?.name || '') === name && /\b(?:Equipment|Aura)\b/.test(String(perm?.card?.type_line || ''))) : undefined;
}

function targetId(entry: any): string {
  if (entry && typeof entry === 'object') return String(entry.id ?? entry.permanentId ?? entry.targetId ?? '');
  return String(entry ?? '');
}

function selectedIds(selections: any): string[] {
  if (Array.isArray(selections)) return selections.map(targetId);
  if (selections && typeof selections === 'object') {
    for (const key of ['targetIds', 'targets', 'selectedTargets', 'ids']) if (Array.isArray(selections[key])) return selections[key].map(targetId);
  }
  if (typeof selections === 'string') return [selections];
  return [];
}

function replaceSelection(selections: any, from: string, to: string): any {
  const swap = (entry: any) => {
    if (entry && typeof entry === 'object') {
      const copy = { ...entry };
      for (const key of ['id', 'permanentId', 'targetId']) if (String(copy[key] ?? '') === from) copy[key] = to;
      return copy;
    }
    return String(entry ?? '') === from ? to : entry;
  };
  if (Array.isArray(selections)) return selections.map(swap);
  if (selections && typeof selections === 'object') {
    const copy = { ...selections };
    for (const key of ['targetIds', 'targets', 'selectedTargets', 'ids']) if (Array.isArray(copy[key])) copy[key] = copy[key].map(swap);
    return copy;
  }
  if (typeof selections === 'string') return selections === from ? to : selections;
  return selections;
}

function power(perm: any, state: any): number {
  try {
    const pt = getCurrentPowerToughness(perm, state);
    if (pt && Number.isFinite(Number(pt.power))) return Number(pt.power);
  } catch { /* fall back to printed power */ }
  const value = Number.parseInt(String(perm?.basePower ?? perm?.card?.power ?? ''), 10);
  return Number.isFinite(value) ? value : 0;
}

export function preferSweepTargets<T extends Response>(table: { game: any }, step: any, response: T): T {
  if (!response || response.cancelled) return response;
  const moved = preferCounterMoveTargets(table, step, response);
  if (moved !== response) return moved;
  const qualifiedUntap = preferQualifiedUntapTargets(table, step, response);
  if (qualifiedUntap !== undefined) return qualifiedUntap;
  if (String(step?.type || '') !== 'target_selection' && String(step?.type || '') !== 'tap_untap_target') return response;
  const state = table.game?.state;
  if (!state) return response;
  const board: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  const valid = (Array.isArray(step.validTargets) ? step.validTargets : []).map(targetId).filter(Boolean);
  const chosen = selectedIds(response.selections);
  if (chosen.length !== 1 || valid.length < 2) return response;
  if (String(step?.type || '') === 'tap_untap_target' && step?.action !== 'untap') return response;
  const current = chosen[0];
  const description = String(step.description || step.targetDescription || '');

  // Re-attach: prefer a legal creature other than the one the source is attached to. Ability prompts are
  // worded "Choose target creature you control for <Aura>", so an attached Aura/Equipment source whose oracle
  // re-attaches itself also counts.
  const source = findSourcePermanent(state, step);
  const sourceText = String(source?.card?.oracle_text || '');
  const reattachSource = Boolean(source?.attachedTo) && /\b(?:Equipment|Aura)\b/.test(String(source?.card?.type_line || ''))
    && /\battach (?:this|it|~)\b|^equip\b|\nequip\b/im.test(sourceText) && /\btarget\b[^.]*\bcreature\b/i.test(description);
  if ((/\battach\b|\bequip\b/i.test(description) || reattachSource) && !/^choose enchant\b/i.test(description)) {
    const attachedTo = String(source?.attachedTo ?? '');
    if (attachedTo && current === attachedTo) {
      const other = valid.find((id) => id !== attachedTo && board.some((perm) => String(perm?.id) === id));
      if (other) return { ...response, selections: replaceSelection(response.selections, current, other) };
    }
    return response;
  }

  // Relative power wipes: choose the target that leaves something for the filter to remove.
  const need = relativePowerTargetNeed(sourceOracle(state, step));
  if (need) {
    const candidates = valid.map((id) => board.find((perm) => String(perm?.id) === id)).filter((perm) => perm && /\bCreature\b/.test(String(perm?.card?.type_line || '')));
    if (candidates.length < 2) return response;
    const sorted = [...candidates].sort((a, b) => need === 'lower' ? power(a, state) - power(b, state) : power(b, state) - power(a, state));
    const best = String(sorted[0].id);
    const currentPerm = candidates.find((perm) => String(perm.id) === current);
    if (best !== current && (!currentPerm || power(currentPerm, state) !== power(sorted[0], state))) {
      return { ...response, selections: replaceSelection(response.selections, current, best) };
    }
  }

  const isSacrificeOrCostPrompt = /\bsacrifice\b|\bdiscard\b|\bexile\b|\breturn\b/i.test(description)
    || step?.sacrificeCost === true || step?.isCost === true || step?.purpose === 'sacrifice';
  const untapOracle = sourceOracle(state, step).replace(/\([^)]*\)/g, ' ');
  if (isSacrificeOrCostPrompt && /\bsacrifice\b/i.test(description) && source && current === String(source.id) && /\buntap\b/i.test(untapOracle)) {
    const other = valid.find((id) => id !== String(source.id) && board.some((perm) => String(perm?.id) === id));
    if (other) return { ...response, selections: replaceSelection(response.selections, current, other) };
  }

  // Untap targets: a person untaps something tapped. Only when the prompt itself says untap and not tap,
  // and only a legal battlefield target that is currently tapped replaces an untapped choice.
  // Cast-time prompts are worded "Choose target permanent for <card>", so read the source's oracle text too.
  const saysUntap = !isSacrificeOrCostPrompt && (/\buntaps?\b/i.test(description) || (/\buntaps?\b/i.test(untapOracle) && !/\btaps?\b/i.test(untapOracle)));
  if (saysUntap && !/\btaps?\b|\btap or untap|\btap and\/or untap/i.test(description)) {
    const currentPerm = board.find((perm) => String(perm?.id) === current);
    if (currentPerm && !currentPerm.tapped) {
      const tapped = valid.find((id) => board.some((perm) => String(perm?.id) === id && perm.tapped));
      if (tapped) return { ...response, selections: replaceSelection(response.selections, current, tapped) };
    }
  }
  return response;
}
