/**
 * Outcome sweep target choices for "move ... counters from A onto B".
 * The default answer may pick the same permanent for both ends, or an origin without the counters.
 * Only legal targets offered by the prompt are chosen.
 */
import { counterTransfers, type CounterTransfer } from './sweepHistoryCounterSeeds.js';

type Response = { selections: any; cancelled?: boolean } | null;

const idOf = (entry: any): string => entry && typeof entry === 'object'
  ? String(entry.id ?? entry.permanentId ?? entry.targetId ?? '')
  : String(entry ?? '');

const previous = new WeakMap<object, { source: string; origin: string }>();

function selected(selections: any): string[] {
  if (Array.isArray(selections)) return selections.map(idOf);
  if (selections && typeof selections === 'object') {
    for (const key of ['targetIds', 'targets', 'selectedTargets', 'ids']) if (Array.isArray(selections[key])) return selections[key].map(idOf);
  }
  if (typeof selections === 'string') return [selections];
  return [];
}

function replace(selections: any, from: string, to: string): any {
  const swap = (entry: any) => {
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

function hasCounters(perm: any, move: CounterTransfer): boolean {
  const counters = perm?.counters || {};
  if (move.generic) return Object.entries(counters).some(([key, n]) => key !== 'loyalty' && Number(n) > 0);
  return Number(counters[move.kind] || 0) > 0;
}

function isSelf(ref: string, source: any): boolean {
  const text = String(ref || '').trim().toLowerCase();
  if (/^(?:this (?:creature|artifact|enchantment|permanent|land|planeswalker)|~|it|itself)$/.test(text)) return true;
  const name = String(source?.card?.name || '').toLowerCase();
  return Boolean(name) && (text === name || text === name.split(',')[0].trim());
}

export function preferCounterMoveTargets<T extends Response>(table: { game: any }, step: any, response: T): T {
  if (!response || response.cancelled || String(step?.type || '') !== 'target_selection') return response;
  const state = table.game?.state;
  if (!state) return response;
  const board: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  const valid: string[] = (Array.isArray(step.validTargets) ? step.validTargets : []).map(idOf).filter(Boolean);
  const chosen = selected(response.selections);
  if (chosen.length !== 1) return response;
  const current = chosen[0];
  const ids = [step.permanentId, step.sourceId].map((id) => String(id || '')).filter(Boolean);
  const source = board.find((perm) => ids.includes(String(perm?.id)) || ids.includes(String(perm?.card?.id)));
  const direct = String(step.abilityText || step.activatedAbilityText || step.spellCastContext?.oracleText || '');
  const text = direct || String(source?.card?.oracle_text || '');
  const moves = counterTransfers(text).filter((entry) => entry.verb === 'move');
  if (moves.length !== 1) return response;
  const move = moves[0];
  const fromTarget = /\btarget\b/.test(move.from);
  const ontoTarget = /\btarget\b/.test(move.onto);
  if (!fromTarget && !ontoTarget) return response;

  const sourceKey = String(step.permanentId || step.sourceId || step.sourceName || '');
  const prior: string[] = Array.isArray(step.priorAbilityTargets) ? step.priorAbilityTargets.map(idOf).filter(Boolean) : [];
  const remembered = previous.get(table);
  let destination = false;
  if (!fromTarget) destination = true;
  else if (ontoTarget) {
    if (prior.length || step.mixedChooserSameChooser) destination = true;
    else if (step.mixedChooserFollowup) destination = false;
    else {
      const description = String(step.targetDescription || step.description || '').toLowerCase().replace(/^target\s+/, '');
      const normalize = (ref: string) => ref.replace(/^(?:another|a second|second|other)\s+/, '').replace(/^target\s+/, '').replace(/^(?:another|other)\s+/, '').trim();
      const from = normalize(move.from);
      const onto = normalize(move.onto);
      if (from !== onto && description && description === onto) destination = true;
      else if (from !== onto && description && description === from) destination = false;
      else destination = Boolean(remembered && remembered.source === sourceKey && step.secondTarget === true);
    }
  }

  const candidates = valid.map((id) => board.find((perm) => String(perm?.id) === id)).filter(Boolean);
  const choose = (perm: any): T => ({ ...response, selections: replace(response.selections, current, String(perm.id)) });

  if (!destination) {
    const fixedDestination = isSelf(move.onto, source) && source ? String(source.id) : '';
    const good = (perm: any) => Boolean(perm) && hasCounters(perm, move) && String(perm.id) !== fixedDestination;
    const currentPerm = board.find((perm) => String(perm.id) === current);
    let pick = currentPerm;
    if (!good(currentPerm)) pick = candidates.find(good) || currentPerm;
    if (pick) previous.set(table, { source: sourceKey, origin: String(pick.id) });
    return pick && String(pick.id) !== current ? choose(pick) : response;
  }

  let origin = '';
  if (isSelf(move.from, source) && source) origin = String(source.id);
  else if (prior.length) origin = prior[0];
  else if (remembered && remembered.source === sourceKey) origin = remembered.origin;
  previous.delete(table);
  if (!origin || current !== origin) return response;
  const originPerm = board.find((perm) => String(perm.id) === origin);
  const others = candidates.filter((perm) => String(perm.id) !== origin);
  const sameController = /\bsame controller\b/.test(move.onto);
  const eligible = sameController && originPerm ? others.filter((perm) => String(perm.controller) === String(originPerm.controller)) : others;
  const best = eligible.find((perm) => String(perm.controller) === String(step.playerId || '')) || eligible[0];
  return best ? choose(best) : response;
}
