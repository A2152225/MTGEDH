/**
 * Origin parent: keyword ability situation catalog (the 67 CR 702 gaps).
 * Cluster moved: printed keyword outcomes that the card path must apply.
 * Public entry symbols: applyPrintedCastKeywordCopies, applyPrintedUpkeepKeywords,
 * applyPrintedEntryKeywords, markLivingMetalForTurn, absorbDamagePrevented,
 * applyCombatKeywordSideEffects. Situations live in keywordAbilityGapSituations.ts.
 *
 * Game hooks call these same functions. A row passes only when the board changes.
 */

import { keywordActionBoard } from './runKeywordActionSituations.js';
import { detectEntersWithCounters } from '../state/modules/detectEntersWithCounters.js';
import {
  applyCompleatedCommanderEntry,
  queueForecastFromUpkeep,
  queueHiddenAgendaNameChoices,
} from '../state/modules/keywordPrintedSpecials.js';

function textOf(obj: any): string {
  return String(obj?.oracle_text || obj?.card?.oracle_text || obj?.text || '');
}

export function ctxOf(state: any): any {
  return { state, bumpSeq() {}, libraries: state.libraries instanceof Map ? state.libraries : new Map(), gameId: '' };
}

export function life(state: any, id: string): number {
  const player = (state.players || []).find((p: any) => p.id === id);
  return Number(player?.life ?? state.life?.[id] ?? 0);
}

function setLife(state: any, id: string, value: number): void {
  const player = (state.players || []).find((p: any) => p.id === id);
  if (player) player.life = value;
  state.life = state.life || {};
  state.life[id] = value;
}

export function zone(state: any, playerId: string, name: string): any[] {
  const player = (state?.players || []).find((entry: any) => entry?.id === playerId);
  if (player && Array.isArray(player[name])) return player[name];
  state.zones = state.zones || {};
  state.zones[playerId] = state.zones[playerId] || {};
  const list = state.zones[playerId][name];
  if (!Array.isArray(list)) state.zones[playerId][name] = [];
  return state.zones[playerId][name];
}

export function perm(state: any, id: string): any {
  return (state.battlefield || []).find((p: any) => p.id === id);
}

function addCopy(state: any, item: any, count: number): void {
  state.stack = state.stack || [];
  for (let i = 0; i < count; i++) {
    state.stack.push({
      ...item,
      id: `${item.id || 'spell'}-copy-${state.stack.length}`,
      // CR 707.10: a copy is not a card. Without these flags the resolved copy was moved to the graveyard
      // (a second copy of the physical card id after storm / replicate / gravestorm).
      ...(item.card && typeof item.card === 'object'
        ? {
          card: {
            ...item.card,
            zone: 'stack',
            ceaseOnResolution: true,
            ceaseOnCounter: true,
            castFromHand: false,
            castFromExile: false,
            castFromGraveyard: false,
            castFromLibrary: false,
          },
        }
        : {}),
      isCopy: true,
      copiedFrom: item.id,
    });
  }
}

function priorSpellCount(state: any, playerId: string, item: any): number {
  const entries = (state.spellsCastThisTurn || []).filter((entry: any) => String(entry?.casterId || entry?.controller || '') === playerId);
  const includesThis = entries.some((entry: any) => entry?.id && entry.id === item?.id);
  return includesThis ? Math.max(0, entries.length - 1) : entries.length;
}

function reduceGeneric(cost: string, by: number): string {
  const amount = Math.max(0, by);
  return String(cost || '').replace(/\{(\d+)\}/, (_m, n) => `{${Math.max(0, Number(n) - amount)}}`);
}

/** Storm, replicate, gravestorm, offspring, squad, ripple, and paid cast stamps. */
export function applyPrintedCastKeywordCopies(state: any, playerId: string, item: any): void {
  if (!state || !item) return;
  const printed = textOf(item);
  if (/\bstorm\b/i.test(printed)) addCopy(state, item, priorSpellCount(state, playerId, item));
  const replicate = Number(item.replicateCount || 0);
  if (/\breplicate\b/i.test(printed) && replicate > 0) addCopy(state, item, replicate);
  if (/\bgravestorm\b/i.test(printed)) {
    const gy = Array.isArray(state.permanentsPutIntoGraveyardThisTurn) ? state.permanentsPutIntoGraveyardThisTurn.length : 0;
    addCopy(state, item, gy);
  }
  if (/\boffspring\b/i.test(printed) && item.offspringPaid === true && item.card) item.card.offspringPaid = true;
  const squad = Math.max(0, Number(item.timesSquadPaid || item.squadTimesPaid || 0));
  if (/\bsquad\b/i.test(printed) && squad > 0 && item.card) item.card.squadTimesPaid = squad;
  const ripple = printed.match(/\bripple\s+(\d+)/i);
  if (ripple) {
    const n = Number(ripple[1]);
    const lib = zone(state, playerId, 'library');
    const revealed = lib.splice(0, Math.min(n, lib.length));
    state.rippleRevealed = revealed;
    for (const card of revealed) {
      if (String(card?.name || '') === String(item.card?.name || item.sourceName || '')) {
        state.stack = state.stack || [];
        state.stack.push({ ...item, id: `ripple-${card.id}`, isCopy: true, card });
      } else {
        zone(state, playerId, 'library').push(card);
      }
    }
  }
  if (/\bkicker\b/i.test(printed) && item.kickerPaid === true) {
    item.wasKicked = true;
    item.card = item.card || {};
    item.card.wasKicked = true;
  }
  if (/\bgift\b/i.test(printed) && item.giftPromised === true) {
    const opp = (state.players || []).find((p: any) => p.id !== playerId);
    if (opp && /\bgift a card\b/i.test(printed)) {
      const drawn = zone(state, opp.id, 'library').shift();
      if (drawn) zone(state, opp.id, 'hand').push(drawn);
    }
  }
  if (/\bbargain\b/i.test(printed) && item.bargained === true) {
    const sacrificeId = String(item.bargainedPermanentId || '');
    const sacrificed = perm(state, sacrificeId);
    if (sacrificed) {
      state.battlefield = (state.battlefield || []).filter((p: any) => p.id !== sacrificeId);
      zone(state, String(sacrificed.owner || playerId), 'graveyard').push({ ...(sacrificed.card || {}), zone: 'graveyard', sacrificed: true });
    }
  }
  if (/\bawaken\b/i.test(printed) && item.awakenPaid === true) {
    const land = (state.battlefield || []).find((p: any) => p.id === (item.awakenLandId || 'land'));
    if (land) {
      land.animated = true;
      land.isCreature = true;
      land.counters = land.counters || {};
      const n = Number(printed.match(/\bawaken\s+(\d+)/i)?.[1] || 0);
      land.counters['+1/+1'] = (land.counters['+1/+1'] || 0) + n;
    }
  }
  if (/\baffinity for artifacts\b/i.test(printed)) {
    const count = (state.battlefield || []).filter((p: any) => /artifact/i.test(String(p.card?.type_line || ''))).length;
    item.offeredCost = reduceGeneric(String(item.printedCost || '{7}'), count);
  }
  if (/\bescalate\b/i.test(printed) && Number(item.modesChosen) > 1) {
    item.escalateGeneric = Number(item.modesChosen) - 1;
  }
  if (/\bforetell\b/i.test(printed) && item.foretellFromHand) {
    const hand = zone(state, playerId, 'hand');
    const idx = hand.findIndex((card: any) => card.id === item.foretellFromHand);
    if (idx >= 0) {
      const [card] = hand.splice(idx, 1);
      zone(state, playerId, 'exile').push({ ...card, foretold: true, faceDown: true, foretellCost: printed.match(/\{[^}]+\}/g)?.join('') || '' });
    }
  }
  if (/\bplot\b/i.test(printed) && item.plotFromHand) {
    const hand = zone(state, playerId, 'hand');
    const idx = hand.findIndex((card: any) => card.id === item.plotFromHand);
    if (idx >= 0) {
      const [card] = hand.splice(idx, 1);
      zone(state, playerId, 'exile').push({ ...card, plotted: true, plotTurn: Number(state.turnNumber || 1) });
    }
  }
  if (/\bteamwork\b/i.test(printed) && Array.isArray(item.teamworkCreatureIds)) {
    for (const id of item.teamworkCreatureIds) {
      const creature = perm(state, String(id));
      if (creature) creature.tapped = true;
    }
    item.teamworkPaid = true;
  }
}

export function applyPrintedUpkeepKeywords(ctx: any, playerId: string): void {
  const state = ctx?.state;
  if (!state || !playerId) return;
  const turn = Number(state.turnNumber || 1);
  queueForecastFromUpkeep(ctx, playerId);
  queueHiddenAgendaNameChoices(ctx, playerId);
  for (const epic of state.epicSpells || []) {
    if (String(epic.controller) !== String(playerId) || epic.copiedOnTurn === turn) continue;
    epic.copiedOnTurn = turn;
    state.stack = state.stack || [];
    state.stack.push({ id: `epic-copy-${turn}`, controller: playerId, isCopy: true, card: epic.card, sourceName: epic.name });
  }
}

export function applyPrintedEntryKeywords(state: any, permanent: any): void {
  if (!state || !permanent) return;
  const printed = textOf(permanent);
  if (permanent.card && permanent.xValue != null) permanent.card.xValue = permanent.xValue;
  const entered = detectEntersWithCounters(permanent.card || permanent);
  permanent.counters = permanent.counters || {};
  for (const [counter, count] of Object.entries(entered)) {
    if (permanent.counters[counter] == null) permanent.counters[counter] = count;
  }
  if (/\bravenous\b/i.test(printed) && Number(permanent.card?.xValue || 0) >= 5 && !permanent.ravenousDrew) {
    const drawn = zone(state, permanent.controller, 'library').shift();
    if (drawn) zone(state, permanent.controller, 'hand').push(drawn);
    permanent.ravenousDrew = true;
  }
  applyCompleatedCommanderEntry(state, permanent);
  const enchant = printed.match(/\benchant\s+([a-z]+)/i);
  if (enchant && permanent.enchantTarget) {
    const target = perm(state, String(permanent.enchantTarget));
    if (target && String(target.card?.type_line || '').toLowerCase().includes(enchant[1].toLowerCase())) {
      permanent.attachedTo = target.id;
    }
  }
}

export function markLivingMetalForTurn(state: any, playerId: string): void {
  for (const permanent of state?.battlefield || []) {
    const metal = /\bliving metal\b/i.test(textOf(permanent));
    permanent.livingMetalCreature = Boolean(metal && String(permanent.controller) === String(playerId));
  }
}

export function absorbDamagePrevented(state: any, targetPermanentId: string | undefined, amount: number): number {
  if (!targetPermanentId) return 0;
  const target = perm(state, targetPermanentId);
  const match = textOf(target).match(/\babsorb\s+(\d+)/i);
  if (!match) return 0;
  return Math.min(Math.max(0, amount), Number(match[1]));
}

export function applyCombatKeywordSideEffects(ctx: any, sourceId: string, targetPlayerId?: string): void {
  const state = ctx?.state;
  const source = perm(state, sourceId);
  if (!source || source.combatKeywordSideEffectsApplied) return;
  const printed = textOf(source);
  if (/\bprovoke\b/i.test(printed) && source.provokeTarget) {
    const target = perm(state, String(source.provokeTarget));
    if (target) target.mustBlock = source.id;
    source.combatKeywordSideEffectsApplied = true;
  }
  if (/\bbanding\b/i.test(printed) && source.attacking && Array.isArray(source.bandMembers)) {
    source.bandWith = [...source.bandMembers];
    source.bandedWith = [...source.bandMembers];
    source.combatKeywordSideEffectsApplied = true;
  }
}

export function board(oracle: string, patch?: (state: any) => void): any {
  const state = keywordActionBoard();
  const source = perm(state, 'src');
  source.card.oracle_text = oracle;
  source.oracle_text = oracle;
  if (patch) patch(state);
  return state;
}

export function upkeep(state: any, playerId = 'p1'): void {
  applyPrintedUpkeepKeywords(ctxOf(state), playerId);
}

export function entry(state: any, id = 'src'): void {
  applyPrintedEntryKeywords(state, perm(state, id));
}

