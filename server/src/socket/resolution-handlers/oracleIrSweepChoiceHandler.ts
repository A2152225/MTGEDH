// server/src/socket/resolution-handlers/oracleIrSweepChoiceHandler.ts
// Resolves responses for prompts queued by oracleIrServerSweepChoicePrompts.ts:
//   total_power_keep_sacrifice, slot_keep_sacrifice, count_keep_sweep,
//   basic_land_type_bounce, hand_keep_shuffle_rest, color_keep_exile,
//   bid_life, pay_any_life_tokens, reveal_exile_by_card_type, optional_any_number_phase_out.
//
// Public: handleOracleIrSweepChoiceResponse
// Must not import resolution.ts.

import { readFilterPower } from '../../../../rules-engine/src/oracleIRFilterPowerToughness.js';
import type { Server } from 'socket.io';
import type { GameContext } from '../../state/context.js';
import type { ResolutionStep, ResolutionStepResponse } from '../../state/resolution/index.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../state/resolution/index.js';
import { maybeResumeOracleIRStepsAfterResolution } from '../../state/modules/oracleIrServerZoneSync.js';
import { assignOnePermanentPerKeepSlot } from '../../../../rules-engine/src/oracleIRExecutorEachPlayerChooseSacrificeRest.js';
import { sacrificePermanent } from '../../state/modules/upkeep-triggers.js';
import { runSBA } from '../../state/modules/counters_tokens.js';
import { uid } from '../../state/utils.js';
import { broadcastGame } from '../util.js';
import type {
  SweepChoiceBatch,
  SweepChoiceKind,
} from '../../state/modules/oracleIrServerZoneSync-handlers/oracleIrServerSweepChoicePrompts.js';

const COLOR_NAME_TO_CODE: Record<string, string> = {
  white: 'W', w: 'W',
  blue: 'U', u: 'U',
  black: 'B', b: 'B',
  red: 'R', r: 'R',
  green: 'G', g: 'G',
};

function normalizeColorCode(val: unknown): string {
  const s = String(val || '').trim().toLowerCase();
  return COLOR_NAME_TO_CODE[s] || s.toUpperCase();
}

function getPermanentColors(perm: any): string[] {
  const raw = perm?.colors ?? perm?.card?.colors ?? [];
  if (Array.isArray(raw) && raw.length > 0) {
    return Array.from(new Set(raw.map((c: any) => normalizeColorCode(c)).filter((c) => ['W', 'U', 'B', 'R', 'G'].includes(c))));
  }
  const mana = String(perm?.card?.mana_cost || perm?.mana_cost || '');
  const found = new Set<string>();
  for (const code of ['W', 'U', 'B', 'R', 'G']) {
    if (mana.includes('{' + code) || mana.includes('/' + code + '}')) found.add(code);
  }
  return Array.from(found);
}

function isPermanentInPool(perm: any, pool: 'all' | 'nonland' | 'land' | 'creature'): boolean {
  if (pool === 'all') return true;
  const tl = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
  if (pool === 'nonland') return !/\bland\b/.test(tl);
  if (pool === 'land') return /\bland\b/.test(tl);
  if (pool === 'creature') return /\bcreature\b/.test(tl);
  return true;
}

function movePermanentToZone(game: any, perm: any, destination: 'hand' | 'graveyard' | 'exile'): void {
  const state = game.state;
  const bf: any[] = Array.isArray(state?.battlefield) ? state.battlefield : [];
  const idx = bf.findIndex((p) => String(p?.id || '') === String(perm?.id || ''));
  if (idx < 0) return;
  const [removed] = bf.splice(idx, 1);
  if (removed?.isToken) return;
  const ownerId = String(removed?.owner || removed?.controller || '').trim();
  if (!ownerId) return;
  state.zones = state.zones || {};
  const z = state.zones[ownerId] || { hand: [], graveyard: [], exile: [], library: [] };
  const cardObj = { ...(removed.card || removed), id: removed.card?.id || removed.id, zone: destination };
  const targetArr = Array.isArray(z[destination]) ? z[destination] : [];
  targetArr.push(cardObj);
  z[destination] = targetArr;
  z[destination + 'Count'] = targetArr.length;
  state.zones[ownerId] = z;
  const player = Array.isArray(state.players)
    ? state.players.find((p: any) => String(p?.id || '') === ownerId)
    : undefined;
  if (player && destination === 'hand') {
    player.hand = [...targetArr];
  } else if (player && destination === 'graveyard') {
    player.graveyard = [...targetArr];
  } else if (player && destination === 'exile') {
    player.exile = [...targetArr];
  }
}

function adjustLife(state: any, playerId: string, delta: number): void {
  if (!delta) return;
  state.life = state.life || {};
  const player = Array.isArray(state.players)
    ? state.players.find((p: any) => String(p?.id || '') === playerId)
    : undefined;
  const cur = Number(state.life[playerId] ?? player?.life ?? state.startingLife ?? 40);
  const next = cur + delta;
  state.life[playerId] = next;
  if (player) player.life = next;
  if (delta < 0) {
    state.lifeLostThisTurn = state.lifeLostThisTurn || {};
    state.lifeLostThisTurn[playerId] = Number(state.lifeLostThisTurn[playerId] || 0) + Math.abs(delta);
  }
}

function drawCards(game: any, playerId: string, count: number): void {
  if (count <= 0) return;
  if (typeof game.drawCards === 'function') {
    game.drawCards(playerId, count);
    return;
  }
  const state = game.state;
  const lib: any[] = game.libraries?.get(playerId) || state?.zones?.[playerId]?.library || [];
  const z = (state.zones = state.zones || {})[playerId] || { hand: [], library: [] };
  const hand: any[] = Array.isArray(z.hand) ? z.hand : [];
  for (let i = 0; i < count && lib.length > 0; i++) {
    const c = lib.shift();
    if (c) hand.push({ ...c, zone: 'hand' });
  }
  z.hand = hand;
  z.handCount = hand.length;
  z.library = lib;
  z.libraryCount = lib.length;
  state.zones[playerId] = z;
  if (game.libraries?.set) game.libraries.set(playerId, lib);
  const player = Array.isArray(state.players) ? state.players.find((p: any) => String(p?.id || '') === playerId) : undefined;
  if (player) {
    player.hand = [...hand];
    player.library = [...lib];
  }
}

function createCreatureTokens(
  state: any,
  playerId: string,
  count: number,
  spec: { name: string; power: number; toughness: number; colors: string[]; types: string[] },
): void {
  if (count <= 0) return;
  state.battlefield = Array.isArray(state.battlefield) ? state.battlefield : [];
  const typeLine = 'Token ' + spec.types.join(' — ');
  for (let i = 0; i < count; i++) {
    const id = uid('token_' + spec.name.toLowerCase());
    state.battlefield.push({
      id,
      controller: playerId,
      owner: playerId,
      tapped: false,
      summoningSickness: true,
      isToken: true,
      power: spec.power,
      toughness: spec.toughness,
      basePower: spec.power,
      baseToughness: spec.toughness,
      colors: [...spec.colors],
      counters: {},
      card: {
        id,
        name: spec.name,
        type_line: typeLine,
        power: String(spec.power),
        toughness: String(spec.toughness),
        colors: [...spec.colors],
        oracle_text: '',
      },
    });
  }
}

function clampKeepByTotalPower(creatures: any[], selectedIds: string[], maxTotalPower: number, state?: any): Set<string> {
  const byId = new Map<string, any>(creatures.map((c) => [String(c.id), c]));
  const kept = new Set<string>();
  let total = 0;
  for (const id of selectedIds) {
    const c = byId.get(id);
    if (!c) continue;
    const pow = Math.max(0, readFilterPower(c, state) ?? (Number(c?.power ?? c?.card?.power ?? 0) || 0));
    if (total + pow <= maxTotalPower) {
      kept.add(id);
      total += pow;
    }
  }
  return kept;
}

function primaryCardTypes(card: any): string[] {
  const tl = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
  const types = ['artifact', 'battle', 'creature', 'enchantment', 'instant', 'land', 'planeswalker', 'sorcery', 'kindred'];
  return types.filter((t) => new RegExp('\\b' + t + '\\b').test(tl));
}

function finalizeBatch(
  io: Server,
  game: any,
  gameId: string,
  batch: SweepChoiceBatch,
): void {
  const state = game.state;
  const ctx = game as GameContext;
  const bf: any[] = Array.isArray(state?.battlefield) ? state.battlefield : [];

  if (batch.kind === 'total_power_keep_sacrifice') {
    const maxPow = batch.maxTotalPower ?? 4;
    for (const pid of batch.affectedPlayerIds) {
      const creatures = bf.filter((p) => String(p?.controller || '') === pid && isPermanentInPool(p, 'creature'));
      const chosen = Array.isArray(batch.choices[pid]) ? batch.choices[pid] : [];
      const kept = clampKeepByTotalPower(creatures, chosen, maxPow, state);
      for (const c of creatures) {
        if (!kept.has(String(c.id))) {
          sacrificePermanent(ctx, pid as any, String(c.id));
        }
      }
    }
    try { runSBA(ctx); } catch { /* best-effort */ }
  } else if (batch.kind === 'slot_keep_sacrifice') {
    const poolKind = batch.sweepPool || 'nonland';
    const slots = batch.keepSlots || [];
    for (const pid of batch.affectedPlayerIds) {
      const pool = bf.filter((p) => String(p?.controller || '') === pid && isPermanentInPool(p, poolKind));
      const chosenIds: string[] = Array.isArray(batch.choices[pid]) ? batch.choices[pid] : [];
      const chosenPerms = pool.filter((p) => chosenIds.includes(String(p.id)));
      const assigned = slots.length > 0 ? assignOnePermanentPerKeepSlot(chosenPerms, slots, 'type') : chosenPerms;
      const kept = new Set(assigned.map((p: any) => String(p.id)));
      for (const perm of pool) {
        if (!kept.has(String(perm.id))) {
          sacrificePermanent(ctx, pid as any, String(perm.id));
        }
      }
    }
    try { runSBA(ctx); } catch { /* best-effort */ }
  } else if (batch.kind === 'count_keep_sweep') {
    const poolKind = batch.sweepPool || 'all';
    const action = batch.sweepAction || 'destroy';
    const kept = new Set<string>();
    for (const pid of batch.affectedPlayerIds) {
      const chosenIds: string[] = Array.isArray(batch.choices[pid]) ? batch.choices[pid] : [];
      for (const id of chosenIds.slice(0, batch.keepCount ?? 1)) kept.add(id);
    }
    const toSweep = [...bf].filter((p) => isPermanentInPool(p, poolKind) && !kept.has(String(p.id)));
    for (const perm of toSweep) {
      if (action === 'bounce') movePermanentToZone(game, perm, 'hand');
      else if (action === 'sacrifice') sacrificePermanent(ctx, String(perm.controller || '') as any, String(perm.id));
      else if (action === 'exile') movePermanentToZone(game, perm, 'exile');
      else movePermanentToZone(game, perm, 'graveyard');
    }
    try { runSBA(ctx); } catch { /* best-effort */ }
  } else if (batch.kind === 'basic_land_type_bounce') {
    const basicSlots = batch.keepSlots || ['plains', 'island', 'swamp', 'mountain', 'forest'];
    const toBounce: any[] = [];
    for (const pid of batch.affectedPlayerIds) {
      const lands = bf.filter((p) => String(p?.controller || '') === pid && isPermanentInPool(p, 'land'));
      const chosenIds: string[] = Array.isArray(batch.choices[pid]) ? batch.choices[pid] : [];
      const chosenPerms = lands.filter((p) => chosenIds.includes(String(p.id)));
      const assigned = assignOnePermanentPerKeepSlot(chosenPerms, basicSlots, 'basic_land_type');
      for (const perm of assigned) toBounce.push(perm);
    }
    for (const perm of toBounce) movePermanentToZone(game, perm, 'hand');
  } else if (batch.kind === 'hand_keep_shuffle_rest') {
    const maxKeep = batch.maxHandKeep ?? 7;
    for (const pid of batch.affectedPlayerIds) {
      const z = state?.zones?.[pid];
      if (!z || !Array.isArray(z.hand)) continue;
      const chosenIds = new Set<string>(
        (Array.isArray(batch.choices[pid]) ? batch.choices[pid] : []).slice(0, maxKeep).map(String),
      );
      const keptHand: any[] = [];
      const toShuffle: any[] = [];
      for (const card of z.hand) {
        if (chosenIds.has(String(card?.id || ''))) keptHand.push(card);
        else toShuffle.push({ ...card, zone: 'library' });
      }
      z.hand = keptHand;
      z.handCount = keptHand.length;
      const lib: any[] = Array.isArray(game.libraries?.get(pid))
        ? [...game.libraries.get(pid)]
        : Array.isArray(z.library) ? [...z.library] : [];
      lib.push(...toShuffle);
      // Fisher-Yates shuffle
      for (let i = lib.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [lib[i], lib[j]] = [lib[j], lib[i]];
      }
      z.library = lib;
      z.libraryCount = lib.length;
      if (game.libraries?.set) game.libraries.set(pid, lib);
      const player = Array.isArray(state.players) ? state.players.find((p: any) => String(p?.id || '') === pid) : undefined;
      if (player) {
        player.hand = [...keptHand];
        player.library = [...lib];
      }
    }
  } else if (batch.kind === 'color_keep_exile') {
    const toExile = [...bf].filter((perm) => {
      const colors = getPermanentColors(perm);
      if (colors.length === 0) return false; // colorless stays
      const chosen = normalizeColorCode(batch.choices[String(perm?.controller || '')]);
      if (colors.length === 1 && chosen && colors[0] === chosen) return false; // only chosen color stays
      return true;
    });
    for (const perm of toExile) movePermanentToZone(game, perm, 'exile');
    try { runSBA(ctx); } catch { /* best-effort */ }
  } else if (batch.kind === 'bid_life') {
    const winner = String(batch.highBidder || batch.controller);
    const bid = Math.max(0, Number(batch.highBid || 0));
    if (bid > 0) adjustLife(state, winner, -bid);
    if ((batch.drawCount || 0) > 0) drawCards(game, winner, batch.drawCount || 4);
  } else if (batch.kind === 'pay_any_life_tokens') {
    const spec = batch.tokenSpec || { name: 'Rat', power: 1, toughness: 1, colors: ['B'], types: ['Creature', 'Rat'] };
    for (const pid of batch.affectedPlayerIds) {
      const paid = Math.max(0, Number(batch.choices[pid] || 0));
      if (paid > 0) {
        adjustLife(state, pid, -paid);
        createCreatureTokens(state, pid, paid, spec);
      }
    }
    try { runSBA(ctx); } catch { /* best-effort */ }
    if (Array.isArray(state?.oracleAutomationGaps)) {
      const srcLower = String(batch.sourceName || '').trim().toLowerCase();
      state.oracleAutomationGaps = state.oracleAutomationGaps.filter((g: any) => !(
        String(g?.sourceName || '').trim().toLowerCase() === srcLower
        && /^repeat this process until no one pays life\.?$/i.test(String(g?.raw || '').trim())
      ));
    }
  } else if (batch.kind === 'reveal_exile_by_card_type') {
    const pid = batch.controller;
    const revealed: any[] = Array.isArray(batch.revealedCards) ? batch.revealedCards : [];
    const selectedIds = new Set<string>(
      (Array.isArray(batch.choices[pid]) ? batch.choices[pid] : []).map(String),
    );
    const usedTypes = new Set<string>();
    const exiled: any[] = [];
    const toGraveyard: any[] = [];
    for (const card of revealed) {
      const cid = String(card?.id || '');
      const ctypes = primaryCardTypes(card);
      const freshType = ctypes.find((t) => !usedTypes.has(t));
      if (selectedIds.has(cid) && freshType) {
        usedTypes.add(freshType);
        exiled.push(card);
      } else {
        toGraveyard.push(card);
      }
    }
    // Remove revealed cards from library
    const revealedIds = new Set(revealed.map((c) => String(c?.id || '')));
    const z = (state.zones = state.zones || {})[pid] || { hand: [], graveyard: [], exile: [], library: [] };
    const lib: any[] = Array.isArray(game.libraries?.get(pid))
      ? game.libraries.get(pid).filter((c: any) => !revealedIds.has(String(c?.id || '')))
      : (Array.isArray(z.library) ? z.library.filter((c: any) => !revealedIds.has(String(c?.id || ''))) : []);
    z.library = lib;
    z.libraryCount = lib.length;
    if (game.libraries?.set) game.libraries.set(pid, lib);

    const gy: any[] = Array.isArray(z.graveyard) ? z.graveyard : [];
    for (const c of toGraveyard) gy.push({ ...c, zone: 'graveyard' });
    z.graveyard = gy;
    z.graveyardCount = gy.length;

    // Portent of Calamity: put exiled cards into hand (after optional free cast if >= 4)
    const hand: any[] = Array.isArray(z.hand) ? z.hand : [];
    for (const c of exiled) hand.push({ ...c, zone: 'hand' });
    z.hand = hand;
    z.handCount = hand.length;
    state.zones[pid] = z;
    const player = Array.isArray(state.players) ? state.players.find((p: any) => String(p?.id || '') === pid) : undefined;
    if (player) {
      player.hand = [...hand];
      player.graveyard = [...gy];
      player.library = [...lib];
    }
    // Drop any duplicate legacy mayAbilityPrompt queued for the exact same clause we just resolved.
    try {
      const q = ResolutionQueueManager.getQueue(gameId);
      const answeredSet = new Set(batch.answeredGapRaws.map((r) => r.trim().toLowerCase().replace(/\.$/, '')));
      const srcLower = String(batch.sourceName || '').trim().toLowerCase();
      if (q && Array.isArray(q.steps)) {
        q.steps = q.steps.filter((s: any) => !(
          s?.mayAbilityPrompt === true
          && String(s?.sourceName || '').trim().toLowerCase() === srcLower
          && answeredSet.has(String(s?.effectText || '').trim().toLowerCase().replace(/\.$/, ''))
        ));
      }
    } catch { /* best-effort */ }
  }

  if (state?.oracleIrSweepChoiceBatches) {
    delete state.oracleIrSweepChoiceBatches[batch.id];
  }

  if (batch.continuationStepsJson) {
    try {
      maybeResumeOracleIRStepsAfterResolution(ctx, {
        oracleIrContinuationStepsJson: batch.continuationStepsJson,
        oracleIrControllerId: batch.controller,
        oracleIrSourceId: batch.sourceId,
        oracleIrSourceName: batch.sourceName,
      });
    } catch { /* best-effort */ }
  }

  broadcastGame(io, game, gameId);
}

export async function handleOracleIrSweepChoiceResponse(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): Promise<void> {
  const stepAny = step as any;
  const kind = String(stepAny.oracleIrSweepChoiceKind || '') as SweepChoiceKind;

  if (kind === 'optional_any_number_phase_out') {
    const selectedIds = Array.isArray(response?.selections)
      ? response.selections.map((id) => String(id || '').trim()).filter(Boolean)
      : [];
    if (selectedIds.length > 0 && Array.isArray(game?.state?.battlefield)) {
      const selSet = new Set(selectedIds);
      for (const perm of game.state.battlefield) {
        if (selSet.has(String(perm?.id || '').trim())) {
          perm.phasedOut = true;
        }
      }
    }
    broadcastGame(io, game, gameId);
    return;
  }

  const batchId = String(stepAny.oracleIrSweepBatchId || '').trim();
  const batch: SweepChoiceBatch | undefined = game?.state?.oracleIrSweepChoiceBatches?.[batchId];
  if (!batch) {
    broadcastGame(io, game, gameId);
    return;
  }

  const responderId = String(response?.playerId || step.playerId || '').trim();

  if (kind === 'bid_life') {
    const order = batch.biddingOrder || batch.affectedPlayerIds;
    const idx = Number(batch.biddingIndex || 0);
    if (idx === 0) {
      const rawBid = Array.isArray(response?.selections) ? Number(response.selections[0]) : Number(response?.selections);
      const bid = Number.isFinite(rawBid) && rawBid >= 0 ? Math.floor(rawBid) : 0;
      batch.highBidder = responderId;
      batch.highBid = bid;
    } else {
      const sel = Array.isArray(response?.selections) ? String(response.selections[0] || '') : String(response?.selections || '');
      if (sel === 'top_bid') {
        batch.highBidder = responderId;
        batch.highBid = (batch.highBid || 0) + 1;
      }
    }
    const nextIdx = idx + 1;
    if (nextIdx < order.length) {
      batch.biddingIndex = nextIdx;
      const nextPid = order[nextIdx];
      const nextBid = (batch.highBid || 0) + 1;
      const nextLife = Math.max(0, Number(game?.state?.life?.[nextPid] ?? 40));
      if (nextLife >= nextBid) {
        ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.OPTION_CHOICE,
          playerId: nextPid,
          description: `${batch.sourceName}: Current high bid is ${batch.highBid} life. Top the bid or pass?`,
          mandatory: false,
          sourceId: batch.sourceId,
          sourceName: batch.sourceName,
          options: [
            { id: 'pass', label: 'Pass' },
            { id: 'top_bid', label: `Bid ${nextBid} life` },
          ],
          minSelections: 1,
          maxSelections: 1,
          oracleIrSweepChoiceKind: 'bid_life',
          oracleIrSweepBatchId: batch.id,
          oracleIrAnsweredGapRaws: batch.answeredGapRaws,
        } as any);
        broadcastGame(io, game, gameId);
        return;
      }
    }
    finalizeBatch(io, game, gameId, batch);
    return;
  }

  const keyPid = String(stepAny.oracleIrSweepTargetPlayerId || responderId).trim();
  if (kind === 'color_keep_exile') {
    const rawColor = Array.isArray(response?.selections) ? response.selections[0] : response?.selections;
    batch.choices[keyPid] = normalizeColorCode(rawColor || 'W');
  } else if (kind === 'pay_any_life_tokens') {
    const rawNum = Array.isArray(response?.selections) ? Number(response.selections[0]) : Number(response?.selections);
    batch.choices[keyPid] = Number.isFinite(rawNum) && rawNum > 0 ? Math.floor(rawNum) : 0;
  } else {
    batch.choices[keyPid] = Array.isArray(response?.selections)
      ? response.selections.map((id) => String(id || '').trim()).filter(Boolean)
      : [];
  }

  if (!batch.respondedPlayerIds.includes(keyPid)) {
    batch.respondedPlayerIds.push(keyPid);
  }

  const allDone = batch.expectedPlayerIds.every((pid) => batch.respondedPlayerIds.includes(pid));
  if (allDone) {
    finalizeBatch(io, game, gameId, batch);
  } else {
    broadcastGame(io, game, gameId);
  }
}
