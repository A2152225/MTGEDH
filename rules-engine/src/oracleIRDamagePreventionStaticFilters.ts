/**
 * Origin parent: rules-engine/src/oracleIRDamagePrevention.ts
 * Cluster: static filtered prevention — color/artifact/creature/any-source
 *   prevent N, equipped/Cleric/planeswalker recipients, during-your-turn
 *   prevent all, spell-source prevent 1, Gisela half rounded up.
 * Public: reduceDamageFromStaticPreventionFilters
 * Leaf must not import oracleIRDamagePrevention.ts.
 */

import type { GameState } from '../../shared/src';
import { cardHasCreatureType } from '../../shared/src/creatureTypes';
import { getColorsFromObject } from './oracleIRExecutorManaUtils';

const COLOR_PREVENT_TWO: Record<string, string> = {
  black: 'B',
  blue: 'U',
  green: 'G',
  red: 'R',
  white: 'W',
};

function normalizeOracle(text: string): string {
  return String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function permanentOracle(permanent: any): string {
  return String(permanent?.card?.oracle_text || permanent?.oracle_text || '');
}

function typeLineOf(object: any): string {
  return String(object?.type_line || object?.card?.type_line || object?.card?.typeLine || '').toLowerCase();
}

function findSource(state: GameState, damageSourceId: string): any | null {
  const id = String(damageSourceId || '').trim();
  if (!id) return null;
  const permanent = (state.battlefield || []).find(
    (entry: any) => String(entry?.id || '').trim() === id
      || String(entry?.card?.id || '').trim() === id,
  );
  if (permanent) return permanent;
  const stack = Array.isArray((state as any)?.stack) ? (state as any).stack : [];
  return stack.find((entry: any) =>
    String(entry?.id || '').trim() === id
    || String(entry?.card?.id || '').trim() === id
    || String(entry?.source || '').trim() === id,
  ) || null;
}

function sourceControllerId(state: GameState, source: any, damageSourceId: string): string {
  if (source) {
    return String(source.controller || source.controllerId || source.card?.controller || '').trim();
  }
  void damageSourceId;
  return '';
}

function sourceIsSpell(source: any): boolean {
  if (!source) return false;
  if (source.card && (source.controller || source.controllerId) && !source.type_line && Array.isArray((source as any).targets)) {
    return true;
  }
  const typeLine = typeLineOf(source);
  return /\b(?:instant|sorcery)\b/.test(typeLine) && !/\b(?:creature|artifact|enchantment|planeswalker|land)\b/.test(typeLine);
}

function levelOf(permanent: any): number {
  const counters = permanent?.counters && typeof permanent.counters === 'object' ? permanent.counters : {};
  const fromCounters = Number(counters.level ?? counters.Level ?? 0);
  if (Number.isFinite(fromCounters) && fromCounters > 0) return fromCounters;
  const fromField = Number(permanent?.level ?? permanent?.levelCounters ?? 0);
  return Number.isFinite(fromField) ? fromField : 0;
}

function attachedToId(permanent: any): string {
  return String(
    permanent?.attachedTo
    || permanent?.attachedToId
    || permanent?.enchantedPermanentId
    || permanent?.equippedCreatureId
    || '',
  ).trim();
}

function playerControls(permanent: any, playerId: string): boolean {
  return String(permanent?.controller || '').trim() === playerId && permanent?.faceDown !== true;
}

function recipientControllerId(state: GameState, targetPlayerId: string, targetPermanentId: string): string {
  if (targetPlayerId) return targetPlayerId;
  const permanent = (state.battlefield || []).find(
    (entry: any) => String((entry as any)?.id || '').trim() === targetPermanentId,
  ) as any;
  return String(permanent?.controller || '').trim();
}

/** Apply leftover filtered static prevention after prevent-all-but / opponent-source prevent 1. */
export function reduceDamageFromStaticPreventionFilters(
  state: GameState,
  amount: number,
  damageSourceId: string | undefined,
  targetPlayerId: string,
  targetPermanentId: string,
): { remaining: number; log: string[] } {
  if (amount <= 0) return { remaining: amount, log: [] };
  const recipientId = recipientControllerId(state, targetPlayerId, targetPermanentId);
  if (!recipientId) return { remaining: amount, log: [] };

  const source = findSource(state, String(damageSourceId || ''));
  const sourceController = sourceControllerId(state, source, String(damageSourceId || ''));
  const sourceColors = source ? getColorsFromObject(source) : [];
  const sourceType = typeLineOf(source);
  const sourceIsCreature = /\bcreature\b/.test(sourceType);
  const sourceIsArtifact = /\bartifact\b/.test(sourceType);
  const sourceSpell = sourceIsSpell(source);
  const targetPermanent = targetPermanentId
    ? (state.battlefield || []).find((entry: any) => String(entry?.id || '').trim() === targetPermanentId) as any
    : null;
  const turnPlayer = String((state as any)?.turnPlayer || (state as any)?.activePlayer || '').trim();

  let prevented = 0;
  let preventAll = false;
  let preventHalf = false;

  for (const permanent of state.battlefield || []) {
    if (!playerControls(permanent, recipientId)) continue;
    const text = normalizeOracle(permanentOracle(permanent));
    if (!text) continue;

    const colorMatch = text.match(/if a (black|blue|green|red|white) source would deal damage to you, prevent 2 of that damage/);
    if (colorMatch && targetPlayerId && sourceColors.includes(COLOR_PREVENT_TWO[colorMatch[1]])) {
      prevented += 2;
    }
    if (/if an artifact would deal damage to you, prevent 1 of that damage/.test(text) && targetPlayerId && sourceIsArtifact) {
      prevented += 1;
    }
    if (/if a creature would deal damage to you, prevent 1 of that damage/.test(text) && targetPlayerId && sourceIsCreature) {
      prevented += 1;
    }
    if (/if a source would deal damage to you, prevent 1 of that damage/.test(text) && targetPlayerId) {
      prevented += 1;
    }
    if (/if a source an opponent controls would deal damage to you or a permanent you control, prevent 1 of that damage/.test(text)
      && sourceController
      && sourceController !== recipientId) {
      prevented += 1;
    }
    const youOrCreature = text.match(/if a source would deal damage to you or a creature you control, prevent ([12]) of that damage/);
    if (youOrCreature) {
      const level = levelOf(permanent);
      const needed = youOrCreature[1] === '2' ? 5 : 1;
      const maxLevel = youOrCreature[1] === '2' ? Number.POSITIVE_INFINITY : 4;
      const levelOk = level === 0 && youOrCreature[1] === '1' && !/level up/.test(text)
        ? true
        : level >= needed && level <= maxLevel;
      const hitsYou = Boolean(targetPlayerId);
      const hitsCreature = Boolean(targetPermanent && /\bcreature\b/.test(typeLineOf(targetPermanent)));
      if (levelOk && (hitsYou || hitsCreature)) prevented += Number(youOrCreature[1]);
    }
    if (/if a source would deal damage to a cleric creature you control, prevent 1 of that damage/.test(text)
      && targetPermanent
      && cardHasCreatureType(
        typeLineOf(targetPermanent),
        String(targetPermanent?.card?.oracle_text || targetPermanent?.oracle_text || ''),
        'Cleric',
      )) {
      prevented += 1;
    }
    if (/if a source would deal damage to a planeswalker you control, prevent 1 of that damage/.test(text)
      && targetPermanent
      && /\bplaneswalker\b/.test(typeLineOf(targetPermanent))) {
      prevented += 1;
    }
    if (/if a source would deal damage to equipped creature, prevent 2 of that damage/.test(text)
      && targetPermanentId
      && attachedToId(permanent) === targetPermanentId) {
      prevented += 2;
    }
    if (/if a spell would deal damage to a permanent or player, prevent 1 damage that spell would deal/.test(text)
      && sourceSpell) {
      prevented += 1;
    }
    if (/if a source would deal damage to you or a permanent you control, prevent half that damage, rounded up/.test(text)) {
      preventHalf = true;
    }
    if (turnPlayer === recipientId && /during your turn, prevent all damage that would be dealt to you/.test(text) && targetPlayerId) {
      preventAll = true;
    }
    if (turnPlayer === recipientId
      && targetPermanentId
      && String((permanent as any)?.id || '').trim() === targetPermanentId
      && /during your turn, prevent all damage that would be dealt to (?:this creature|this permanent)/.test(text)) {
      preventAll = true;
    }
  }

  if (preventAll) {
    return { remaining: 0, log: [`Prevented ${amount} damage (prevent all)`] };
  }
  if (preventHalf) {
    prevented += Math.ceil(amount / 2);
  }
  if (prevented <= 0) return { remaining: amount, log: [] };
  const remaining = Math.max(0, amount - prevented);
  return {
    remaining,
    log: [`Prevented ${amount - remaining} damage (static prevention)`],
  };
}
