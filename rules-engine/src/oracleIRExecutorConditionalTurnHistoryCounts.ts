// Extracted from oracleIRExecutorConditionalStepExtendedClauseHelpers.ts (file-size split, no behavior change).
// Turn-history counts: permanents of a type that entered under your control this turn, and
// whether you cast both a creature spell and a noncreature spell this turn.

import type { GameState, PlayerID } from '../../shared/src';
import { getProcessedBattlefield } from './oracleIRExecutorCreatureStepUtils';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';

export function getControlledTypeEnteredThisTurnCount(
  nextState: GameState,
  controllerId: PlayerID,
  typeLower: string,
  excludeId?: string
): number | null {
  const key = String(controllerId || '').trim();
  const countMapByType: Record<string, string> = {
    artifact: 'artifactsEnteredBattlefieldThisTurnByController',
    creature: 'creaturesEnteredBattlefieldThisTurnByController',
    enchantment: 'enchantmentsEnteredBattlefieldThisTurnByController',
    planeswalker: 'planeswalkersEnteredBattlefieldThisTurnByController',
    land: 'landsEnteredBattlefieldThisTurn',
    battle: 'battlesEnteredBattlefieldThisTurnByController',
  };
  const booleanMapByType: Record<string, string> = {
    artifact: 'artifactEnteredThisTurn',
    creature: 'creatureEnteredThisTurn',
    enchantment: 'enchantmentEnteredThisTurn',
    planeswalker: 'planeswalkerEnteredThisTurn',
    land: 'landEnteredThisTurn',
    battle: 'battleEnteredThisTurn',
    food: 'foodEnteredThisTurn',
  };
  const idsMapByType: Record<string, string> = {
    artifact: 'artifactsEnteredBattlefieldThisTurnIdsByController',
    creature: 'creaturesEnteredBattlefieldThisTurnIdsByController',
    enchantment: 'enchantmentsEnteredBattlefieldThisTurnIdsByController',
    planeswalker: 'planeswalkersEnteredBattlefieldThisTurnIdsByController',
    battle: 'battlesEnteredBattlefieldThisTurnIdsByController',
  };

  let count: number | null = null;
  const countMapKey = countMapByType[typeLower];
  if (countMapKey) {
    const map = (nextState as any)?.[countMapKey];
    if (map && typeof map === 'object') {
      const raw = Number(map[key]);
      count = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    }
  }
  if (count === null) {
    const legacyKey = typeLower === 'creature' ? 'creaturesEnteredThisTurn' : null;
    if (legacyKey) {
      const raw = Number((nextState as any)?.[legacyKey]?.[key]);
      if (Number.isFinite(raw)) count = Math.max(0, raw);
    }
  }
  if (count === null) {
    const boolKey = booleanMapByType[typeLower];
    if (boolKey) {
      const flag = (nextState as any)?.[boolKey]?.[key];
      if (typeof flag === 'boolean') count = flag ? 1 : 0;
    }
  }
  if (count === null) return null;

  if (!excludeId) return count;
  const normalizedExcludeId = String(excludeId || '').trim();
  if (!normalizedExcludeId) return count;

  const idsMapKey = idsMapByType[typeLower];
  if (idsMapKey) {
    const idsForController = (nextState as any)?.[idsMapKey]?.[key];
    if (idsForController && typeof idsForController === 'object') {
      return (idsForController as any)[normalizedExcludeId] === true ? Math.max(0, count - 1) : count;
    }
  }

  const source = (getProcessedBattlefield(nextState) as any[]).find(
    (perm: any) => String(perm?.id || '').trim() === normalizedExcludeId
  );
  if (source && String(source?.controller || '').trim() === key && source?.enteredThisTurn === true) {
    const typeLine = getExecutorTypeLineLower(source);
    if (typeLine.includes(typeLower)) return Math.max(0, count - 1);
  }
  return count >= 2 ? 1 : count === 1 ? null : 0;
}

export function controllerCastBothCreatureAndNoncreatureThisTurn(
  nextState: GameState,
  controllerId: PlayerID
): boolean | null {
  const key = String(controllerId || '').trim();
  const explicit = (nextState as any)?.castBothCreatureAndNoncreatureSpellThisTurn?.[key];
  if (typeof explicit === 'boolean') return explicit;

  const spells = (nextState as any)?.spellsCastThisTurn;
  if (Array.isArray(spells)) {
    const playerSpells = spells.filter(
      (entry: any) => String(entry?.casterId || entry?.controller || '').trim() === key
    );
    let hasCreature = false;
    let hasNoncreature = false;
    let unknown = false;
    for (const spell of playerSpells) {
      const typeLine = String(spell?.card?.type_line ?? spell?.type_line ?? '').toLowerCase();
      if (!typeLine) {
        unknown = true;
        continue;
      }
      if (typeLine.includes('creature')) hasCreature = true;
      else hasNoncreature = true;
    }
    if (hasCreature && hasNoncreature) return true;
    if (!unknown) return false;
  }

  const noncreatureCount = Number((nextState as any)?.noncreatureSpellsCastThisTurn?.[key] ?? NaN);
  const creatureCount = Number((nextState as any)?.creatureSpellsCastThisTurn?.[key] ?? NaN);
  if (Number.isFinite(creatureCount) && Number.isFinite(noncreatureCount)) {
    return creatureCount >= 1 && noncreatureCount >= 1;
  }

  if (Number.isFinite(noncreatureCount) && spells && typeof spells === 'object' && !Array.isArray(spells)) {
    const totalCount = Number((spells as Record<string, number>)[key] ?? NaN);
    if (Number.isFinite(totalCount)) {
      const derivedCreatureCount = Math.max(0, totalCount - noncreatureCount);
      return derivedCreatureCount >= 1 && noncreatureCount >= 1;
    }
  }

  return false;
}
