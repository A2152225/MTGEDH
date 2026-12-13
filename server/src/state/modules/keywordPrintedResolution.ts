/**
 * Origin parent: keywordAbilityGapRules.ts (the stamp-only copies).
 * Cluster moved: the printed-keyword resolutions the card path must perform.
 * Public entry symbols: resolveFadingOrVanishingUpkeep, addFirebendingMana,
 * collectFrenzyUnblockedTriggers, applyFrenzyDamage, queueReadAheadChapterChoice,
 * applyReadAheadChapter, queueChampionChoice, applyChampionExile,
 * returnOrphanedChampions, applyHideawayChoice, queueHideawayChoice,
 * applyCipherEncode, copyEncodedCipherSpells.
 */

import type { GameContext } from '../context.js';
import { ResolutionQueueManager } from '../resolution/index.js';
import { ResolutionStepType } from '../resolution/types.js';
import { removeFadeCounter, removeTimeCounter, sacrificePermanent } from './upkeep-triggers.js';
import { stampPermanentEntryTimestamp } from '../../../../rules-engine/src/permanentTimestamps.js';

function oracleOf(obj: any): string {
  return String(obj?.oracle_text || obj?.card?.oracle_text || '');
}

function libraryOf(state: any, playerId: string): any[] {
  const player = (state?.players || []).find((entry: any) => entry?.id === playerId);
  if (player && Array.isArray(player.library)) return player.library;
  const zone = state?.zones?.[playerId];
  if (zone && !Array.isArray(zone.library)) zone.library = [];
  return zone?.library || [];
}

function exileOf(state: any, playerId: string): any[] {
  const player = (state?.players || []).find((entry: any) => entry?.id === playerId);
  if (player) {
    if (!Array.isArray(player.exile)) player.exile = [];
    return player.exile;
  }
  state.zones = state.zones || {};
  state.zones[playerId] = state.zones[playerId] || {};
  if (!Array.isArray(state.zones[playerId].exile)) state.zones[playerId].exile = [];
  return state.zones[playerId].exile;
}

/** Fading removes one fade counter, and sacrifices only when none can be removed.
 *  Vanishing removes one time counter and sacrifices as the last one is removed. */
export function resolveFadingOrVanishingUpkeep(ctx: GameContext, item: any): boolean {
  const kind = String(item?.triggerType || '');
  if (kind !== 'fading' && kind !== 'vanishing') return false;
  const state: any = (ctx as any).state;
  const permanentId = String(item?.permanentId || item?.source || item?.sourceId || '');
  const permanent = (state?.battlefield || []).find((entry: any) => String(entry?.id || '') === permanentId);
  if (!permanent) return true;
  const counter = kind === 'fading' ? 'fade' : 'time';
  const before = Number(permanent.counters?.[counter] || 0);
  const controller = String(permanent.controller || item?.controller || '');
  if (before > 0) {
    if (kind === 'fading') removeFadeCounter(ctx, permanentId);
    else removeTimeCounter(ctx, permanentId);
    const after = Number(permanent.counters?.[counter] || 0);
    if (kind === 'vanishing' && after === 0) sacrificePermanent(ctx, permanentId, controller);
    return true;
  }
  if (kind === 'fading') sacrificePermanent(ctx, permanentId, controller);
  return true;
}

/** Firebending N adds N red mana until end of combat when the attack trigger resolves. */
export function addFirebendingMana(state: any, playerId: string, amount: number): number {
  const mana = Math.max(0, Math.floor(Number(amount) || 0));
  if (!state || !playerId || mana <= 0) return 0;
  state.manaPool = state.manaPool || {};
  const pool = state.manaPool[playerId] = state.manaPool[playerId] || { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 };
  pool.red = Number(pool.red || 0) + mana;
  return mana;
}

export function collectFrenzyUnblockedTriggers(battlefield: readonly any[], defendingPlayer: string): any[] {
  const out: any[] = [];
  for (const attacker of battlefield || []) {
    if (!attacker?.attacking) continue;
    if (Array.isArray(attacker.blockedBy) && attacker.blockedBy.length > 0) continue;
    if (attacker.blockedBy && !Array.isArray(attacker.blockedBy)) continue;
    const match = oracleOf(attacker).match(/\bfrenzy\s+(\d+)/i);
    if (!match) continue;
    const attacked = String(attacker.attackingPlayer || attacker.defendingPlayer || (typeof attacker.attacking === 'string' ? attacker.attacking : defendingPlayer) || '');
    if (defendingPlayer && attacked && attacked !== defendingPlayer) continue;
    out.push({
      permanentId: String(attacker.id || ''),
      cardName: String(attacker.card?.name || 'Creature'),
      controllerId: String(attacker.controller || ''),
      triggerType: 'frenzy',
      description: `It deals ${match[1]} damage to the player or planeswalker it's attacking.`,
      effect: `It deals ${match[1]} damage to the player or planeswalker it's attacking.`,
      mandatory: true,
      value: { amount: Number(match[1]), defendingPlayer: attacked || defendingPlayer },
    });
  }
  return out;
}

export function applyFrenzyDamage(state: any, trigger: any): number {
  const amount = Math.max(0, Number(trigger?.value?.amount || 0));
  const playerId = String(trigger?.value?.defendingPlayer || '');
  if (!state || !playerId || amount <= 0) return 0;
  const player = (state.players || []).find((entry: any) => entry.id === playerId);
  const current = Number(player?.life ?? state.life?.[playerId] ?? 0);
  const next = current - amount;
  if (player) player.life = next;
  state.life = state.life || {};
  state.life[playerId] = next;
  return amount;
}

function sagaChapterCount(oracle: string): number {
  const nums = [...String(oracle || '').matchAll(/(?:^|\n)\s*(IV|III|II|V|I)\b/g)].map((match) => match[1]);
  return Math.max(1, nums.length);
}

export function applyReadAheadChapter(permanent: any, chapter: number): number {
  const max = sagaChapterCount(oracleOf(permanent));
  const chosen = Math.min(max, Math.max(1, Math.floor(chapter)));
  permanent.counters = permanent.counters || {};
  permanent.counters.lore = chosen;
  permanent.readAheadChapter = chosen;
  return chosen;
}

export function queueReadAheadChapterChoice(ctx: GameContext, permanent: any): boolean {
  if (!permanent || !/\bread ahead\b/i.test(oracleOf(permanent))) return false;
  if (permanent.counters?.lore > 0 || permanent.readAheadQueued === true) return false;
  const max = sagaChapterCount(oracleOf(permanent));
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown') return false;
  permanent.readAheadQueued = true;
  const options = Array.from({ length: max }, (_unused, index) => ({
    id: `chapter:${index + 1}`,
    label: `Chapter ${index + 1}`,
  }));
  ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.OPTION_CHOICE,
    playerId: String(permanent.controller || ''),
    sourceId: String(permanent.id || ''),
    sourceName: String(permanent.card?.name || 'Saga'),
    description: `Read ahead: choose the chapter ${String(permanent.card?.name || 'this Saga')} enters on.`,
    mandatory: true,
    options,
    readAheadChoice: true,
    permanentId: String(permanent.id || ''),
  } as any);
  return true;
}

export function applyChampionExile(state: any, champion: any, exiledId: string): boolean {
  if (!state || !champion || !exiledId || champion.id === exiledId) return false;
  const battlefield: any[] = state.battlefield || [];
  const other = battlefield.find((entry) => entry?.id === exiledId && entry.controller === champion.controller);
  if (!other) return false;
  state.battlefield = battlefield.filter((entry) => entry?.id !== exiledId);
  const card = { ...(other.card || {}), championedBy: champion.id, zone: 'exile' };
  exileOf(state, String(champion.controller || other.owner || '')).push(card);
  champion.championedId = other.id;
  champion.championedCard = card;
  return true;
}

export function queueChampionChoice(ctx: GameContext, permanent: any): boolean {
  if (!permanent || !/\bchampion a /i.test(oracleOf(permanent)) || permanent.championedId) return false;
  const state: any = (ctx as any).state;
  const others = (state?.battlefield || []).filter((entry: any) => (
    entry
    && entry.id !== permanent.id
    && entry.controller === permanent.controller
    && /creature/i.test(String(entry.card?.type_line || ''))
  ));
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || others.length === 0) return false;
  ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.TARGET_SELECTION,
    playerId: String(permanent.controller || ''),
    sourceId: String(permanent.id || ''),
    sourceName: String(permanent.card?.name || 'Creature'),
    description: `Champion: exile another creature you control, or sacrifice ${String(permanent.card?.name || 'this creature')}.`,
    mandatory: true,
    validTargets: others.map((entry: any) => ({ id: entry.id, label: entry.card?.name || entry.id })),
    action: 'champion_exile',
    championChoice: true,
    permanentId: String(permanent.id || ''),
  } as any);
  return true;
}

/** A championed creature returns when the champion is no longer on the battlefield. */
export function returnOrphanedChampions(state: any): number {
  if (!state) return 0;
  const live = new Set((state.battlefield || []).map((entry: any) => String(entry?.id || '')));
  let returned = 0;
  for (const player of state.players || []) {
    const exile = Array.isArray(player.exile) ? player.exile : [];
    const staying: any[] = [];
    for (const card of exile) {
      const host = String(card?.championedBy || '');
      if (host && !live.has(host)) {
        const returnedPermanent = {
          id: `${host}-returned`,
          controller: player.id,
          owner: player.id,
          tapped: false,
          summoningSickness: true,
          counters: {},
          card: { ...card, zone: 'battlefield', championedBy: undefined },
        };
        state.battlefield.push(returnedPermanent);
        stampPermanentEntryTimestamp(state, returnedPermanent as any);
        returned += 1;
      } else {
        staying.push(card);
      }
    }
    player.exile = staying;
  }
  return returned;
}

export function applyHideawayChoice(state: any, permanent: any, chosenId: string): boolean {
  if (!state || !permanent) return false;
  const match = oracleOf(permanent).match(/\bhideaway\s+(\d+)/i);
  if (!match || permanent.hideawayExiled) return false;
  const count = Number(match[1]);
  const lib = libraryOf(state, String(permanent.controller || ''));
  const looked = lib.splice(0, Math.min(count, lib.length));
  const chosen = looked.find((card) => card?.id === chosenId) || looked[0];
  if (!chosen) return false;
  const rest = looked.filter((card) => card !== chosen);
  lib.push(...rest);
  const exiled = { ...chosen, faceDown: true, hideawayOwner: permanent.id, zone: 'exile' };
  exileOf(state, String(permanent.controller || '')).push(exiled);
  permanent.hideawayExiled = [exiled];
  return true;
}

export function queueHideawayChoice(ctx: GameContext, permanent: any): boolean {
  if (!permanent || !/\bhideaway\s+\d+/i.test(oracleOf(permanent)) || permanent.hideawayExiled) return false;
  const state: any = (ctx as any).state;
  const gameId = String((ctx as any).gameId || '').trim();
  const lib = libraryOf(state, String(permanent.controller || ''));
  const count = Number(oracleOf(permanent).match(/\bhideaway\s+(\d+)/i)?.[1] || 0);
  const looked = lib.slice(0, Math.min(count, lib.length));
  if (!gameId || gameId === 'unknown' || looked.length === 0) return false;
  ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.OPTION_CHOICE,
    playerId: String(permanent.controller || ''),
    sourceId: String(permanent.id || ''),
    sourceName: String(permanent.card?.name || 'Permanent'),
    description: `Hideaway: exile one of the top ${looked.length} cards face down.`,
    mandatory: true,
    options: looked.map((card) => ({ id: String(card.id), label: String(card.name || card.id) })),
    hideawayChoice: true,
    permanentId: String(permanent.id || ''),
  } as any);
  return true;
}

export function applyCipherEncode(state: any, spell: any, creatureId: string): boolean {
  const creature = (state?.battlefield || []).find((entry: any) => entry?.id === creatureId);
  if (!creature || !/\bcipher\b/i.test(oracleOf(spell))) return false;
  creature.encodedCards = creature.encodedCards || [];
  if (creature.encodedCards.some((card: any) => card?.id === spell?.id)) return true;
  creature.encodedCards.push({ ...(spell.card || spell), encoded: true, id: spell.id || spell.card?.id });
  return true;
}

/** Whenever an encoded creature deals combat damage, copy each cipher spell onto the stack. */
export function copyEncodedCipherSpells(state: any, sourceId: string): number {
  const source = (state?.battlefield || []).find((entry: any) => entry?.id === sourceId);
  const encoded = Array.isArray(source?.encodedCards) ? source.encodedCards : [];
  if (!source || encoded.length === 0 || source.cipherCopiedThisDamage) return 0;
  state.stack = state.stack || [];
  for (const card of encoded) {
    state.stack.push({
      id: `cipher-${sourceId}-${card.id || state.stack.length}`,
      controller: source.controller,
      isCopy: true,
      cipherCopy: true,
      card,
      sourceName: card.name,
    });
  }
  source.cipherCopiedThisDamage = true;
  return encoded.length;
}
