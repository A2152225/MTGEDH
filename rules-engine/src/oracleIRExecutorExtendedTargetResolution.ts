import { readFilterToughness, readFilterPower } from './oracleIRFilterPowerToughness';
import type { BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import {
  parseSimpleBattlefieldSelector,
  type SimpleBattlefieldSelector,
} from './oracleIRExecutorBattlefieldParser';
import { permanentMatchesSelector, permanentMatchesType } from './oracleIRExecutorBattlefieldOps';
import { getCardManaValue } from './oracleIRExecutorPlayerUtils';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';
import { typeLineHasSubtype } from './oracleIRExecutorBattlefieldSubtypeUtils';
import { resolveTargetSubtypeUnionBattlefieldPermanents } from './oracleIRExecutorBattlefieldSubtypeCompoundResolvers';
import { permanentMatchesSelectorKeywords } from './oracleIRSelectorKeywordQualifier';

const BASIC_LAND_TYPES = ['plains', 'island', 'swamp', 'mountain', 'forest'] as const;

function countBasicLandTypesOnBattlefield(
  battlefield: readonly BattlefieldPermanent[],
  controllerId: string,
): number {
  const seen = new Set<string>();
  for (const perm of battlefield) {
    if (String((perm as any)?.controller || '').trim() !== controllerId) continue;
    if (!permanentMatchesType(perm, 'land')) continue;
    const typeLine = getExecutorTypeLineLower(perm);
    for (const basic of BASIC_LAND_TYPES) {
      if (new RegExp(`(^|[^a-z])${basic}($|[^a-z])`, 'i').test(typeLine)) seen.add(basic);
    }
  }
  return seen.size;
}

function readToughness(perm: any): number {
  const live = readFilterToughness(perm);
  if (live !== null) return live;
  for (const candidate of [perm?.effectiveToughness, perm?.baseToughness, perm?.toughness, perm?.card?.toughness]) {
    const parsed = Number(candidate);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function normalizeExtendedTargetText(value: string): string {
  return String(value || '')
    .replace(/\u2019/g, "'")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function readPower(perm: any): number {
  const live = readFilterPower(perm);
  if (live !== null) return live;
  for (const candidate of [perm?.effectivePower, perm?.basePower, perm?.power, perm?.card?.power]) {
    const parsed = Number(candidate);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function permanentHasFlying(perm: BattlefieldPermanent): boolean {
  if (/\bflying\b/i.test(getExecutorTypeLineLower(perm))) return true;
  const keywordValues: unknown[] = [
    ...(Array.isArray((perm as any)?.keywords) ? (perm as any).keywords : []),
    ...(Array.isArray((perm as any)?.card?.keywords) ? (perm as any).card.keywords : []),
    ...(Array.isArray((perm as any)?.grantedAbilities) ? (perm as any).grantedAbilities : []),
  ];
  return keywordValues.some((value) => /\bflying\b/i.test(String(value || '')));
}

function permanentHasDefender(perm: BattlefieldPermanent): boolean {
  if (/\bdefender\b/i.test(getExecutorTypeLineLower(perm))) return true;
  const keywordValues: unknown[] = [
    ...(Array.isArray((perm as any)?.keywords) ? (perm as any).keywords : []),
    ...(Array.isArray((perm as any)?.card?.keywords) ? (perm as any).card.keywords : []),
    ...(Array.isArray((perm as any)?.grantedAbilities) ? (perm as any).grantedAbilities : []),
  ];
  return keywordValues.some((value) => /\bdefender\b/i.test(String(value || '')));
}

function collectBoundIds(ctx: OracleIRExecutionContext): string[] {
  return Array.from(
    new Set(
      [
        String(ctx.selectorContext?.combatOpponentCreatureId || '').trim(),
        String(ctx.targetPermanentId || '').trim(),
        String(ctx.targetCreatureId || '').trim(),
        String(ctx.selectorContext?.targetPermanentId || '').trim(),
        String(ctx.selectorContext?.targetCreatureId || '').trim(),
        ...(Array.isArray(ctx.selectorContext?.chosenObjectIds)
          ? ctx.selectorContext.chosenObjectIds.map((id) => String(id || '').trim()).filter(Boolean)
          : []),
      ].filter(Boolean)
    )
  );
}

function resolveAttachedHost(
  battlefield: readonly BattlefieldPermanent[],
  ctx: OracleIRExecutionContext
): BattlefieldPermanent | undefined {
  const sourceId = String(ctx.sourceId || '').trim();
  const sourcePermanent = sourceId
    ? battlefield.find((perm) => String((perm as any)?.id || '').trim() === sourceId)
    : undefined;
  const attachedToId = String(
    (sourcePermanent as any)?.attachedTo || (sourcePermanent as any)?.enchanting || ''
  ).trim();
  return attachedToId
    ? battlefield.find((perm) => String((perm as any)?.id || '').trim() === attachedToId)
    : undefined;
}

function resolveContextualSingleCreature(
  battlefield: readonly BattlefieldPermanent[],
  ctx: OracleIRExecutionContext
): BattlefieldPermanent | undefined {
  const boundIds = collectBoundIds(ctx);
  for (const id of boundIds) {
    const match = battlefield.find((perm) => String((perm as any)?.id || '').trim() === id);
    if (match && permanentMatchesType(match, 'creature')) return match;
  }
  const sourceId = String(ctx.sourceId || '').trim();
  if (sourceId) {
    const source = battlefield.find((perm) => String((perm as any)?.id || '').trim() === sourceId);
    if (source && permanentMatchesType(source, 'creature')) return source;
  }
  const creatures = battlefield.filter((perm) => permanentMatchesType(perm, 'creature'));
  return creatures.length === 1 ? creatures[0] : undefined;
}

export function resolveAttachedReferenceTargets(
  battlefield: readonly BattlefieldPermanent[],
  targetText: string,
  ctx: OracleIRExecutionContext
): BattlefieldPermanent[] | null {
  const text = normalizeExtendedTargetText(targetText);
  if (!text) return null;

  if (/^enchanted (?:creature|land|permanent|artifact|enchantment)$/i.test(text)) {
    const host = resolveAttachedHost(battlefield, ctx);
    return host ? [host] : [];
  }

  if (/^equipped creature$/i.test(text)) {
    const host = resolveAttachedHost(battlefield, ctx);
    return host && permanentMatchesType(host, 'creature') ? [host] : [];
  }

  if (text === 'it' || text === 'her' || text === 'him' || text === 'that creature') {
    const contextual = resolveContextualSingleCreature(battlefield, ctx);
    if (contextual) return [contextual];
    const sourceId = String(ctx.sourceId || '').trim();
    const self = sourceId
      ? battlefield.find((perm) => String((perm as any)?.id || '').trim() === sourceId)
      : undefined;
    return self ? [self] : [];
  }

  if (
    /^(?:this|he)(?: creature| permanent| equipment| enchantment| artifact| land| saga)?$/i.test(text) ||
    text === 'this equipment' ||
    text === 'this creature' ||
    text === 'this permanent'
  ) {
    const sourceId = String(ctx.sourceId || '').trim();
    const self = sourceId
      ? battlefield.find((perm) => String((perm as any)?.id || '').trim() === sourceId)
      : undefined;
    return self ? [self] : [];
  }

  return null;
}

export function resolveMassCreatureRestrictionTargets(
  battlefield: readonly BattlefieldPermanent[],
  targetText: string,
  ctx: OracleIRExecutionContext
): BattlefieldPermanent[] | null {
  const text = normalizeExtendedTargetText(targetText);
  if (!text) return null;

  const controllerId = String(ctx.controllerId || '').trim();
  const isCreature = (perm: BattlefieldPermanent) => permanentMatchesType(perm, 'creature');
  const controlledByYou = (perm: any) => String(perm?.controller || '').trim() === controllerId;
  const controlledByOpponents = (perm: any) =>
    Boolean(controllerId) && String(perm?.controller || '').trim() !== controllerId;

  // Own the Day: "Untap all creatures that attacked this turn."
  if (/^(?:all |each )?creatures that attacked this turn$/i.test(text)) {
    return battlefield.filter((perm: any) => {
      if (!isCreature(perm)) return false;
      return Boolean(perm?.attacking || perm?.attackedThisTurn || perm?.attackingPlayerId || perm?.isAttacking);
    });
  }

  if (
    /^all non-wall creatures that player controls that (?:didn't|did not) attack(?: this turn)?$/i.test(text)
  ) {
    const targetPlayerId = String(
      ctx.selectorContext?.targetPlayerId ||
        ctx.targetPlayerId ||
        ctx.selectorContext?.targetOpponentId ||
        ctx.targetOpponentId ||
        '',
    ).trim();
    return battlefield.filter((perm: any) => {
      if (!isCreature(perm)) return false;
      if (typeLineHasSubtype(perm, 'wall')) return false;
      const controller = String(perm?.controller || '').trim();
      if (targetPlayerId) {
        if (controller !== targetPlayerId) return false;
      } else if (!controlledByOpponents(perm)) {
        return false;
      }
      const attacked = Boolean(
        perm?.attacking || perm?.attackedThisTurn || perm?.attackingPlayerId || perm?.isAttacking,
      );
      return !attacked;
    });
  }

  if (/^creatures without flying$/i.test(text)) {
    return battlefield.filter((perm) => isCreature(perm) && !permanentHasFlying(perm));
  }

  if (/^creatures with defender$/i.test(text)) {
    return battlefield.filter((perm) => isCreature(perm) && permanentHasDefender(perm));
  }

  const globalPowerAtMost = text.match(/^creatures with power (\d+) or less$/i);
  if (globalPowerAtMost) {
    const threshold = Number(globalPowerAtMost[1] || 0);
    return battlefield.filter((perm) => isCreature(perm) && readPower(perm) <= threshold);
  }

  if (/^creatures target player controls$/i.test(text)) {
    return battlefield.filter((perm) => isCreature(perm) && controlledByOpponents(perm));
  }

  if (
    /^creatures (?:that player controls )?without flying$/i.test(text) ||
    /^creatures without flying (?:that player controls|your opponents control)$/i.test(text) ||
    /^creatures without flying your opponents control$/i.test(text)
  ) {
    return battlefield.filter(
      (perm) => isCreature(perm) && controlledByOpponents(perm) && !permanentHasFlying(perm)
    );
  }

  if (/^creatures that player controls without flying$/i.test(text)) {
    return battlefield.filter(
      (perm) => isCreature(perm) && controlledByOpponents(perm) && !permanentHasFlying(perm)
    );
  }

  const opponentPowerAtMost = text.match(
    /^creatures your opponents control with power less than or equal to that number$/i
  );
  if (opponentPowerAtMost) {
    const threshold = Number(ctx.referenceAmount ?? ctx.xValue ?? 2);
    return battlefield.filter(
      (perm) => isCreature(perm) && controlledByOpponents(perm) && readPower(perm) <= threshold
    );
  }

  if (/^creatures with mana value of that quality$/i.test(text)) {
    const targetMv = Number(ctx.referenceAmount ?? ctx.xValue ?? 2);
    return battlefield.filter((perm) => {
      if (!isCreature(perm)) return false;
      const mv = getCardManaValue((perm as any)?.card || perm);
      return mv !== null && mv === targetMv;
    });
  }

  if (/^all creatures with magnet counters on them$/i.test(text)) {
    return battlefield.filter(
      (perm) =>
        isCreature(perm) && Number(((perm as any)?.counters || {}).magnet ?? 0) > 0
    );
  }

  if (/^creatures your opponents control with -1\/-1 counters on them$/i.test(text)) {
    return battlefield.filter(
      (perm) =>
        isCreature(perm) &&
        controlledByOpponents(perm) &&
        Number(((perm as any)?.counters || {})['-1/-1'] ?? 0) > 0
    );
  }

  if (/^each spider and legendary creature you control$/i.test(text)) {
    return battlefield.filter(
      (perm) =>
        isCreature(perm) &&
        controlledByYou(perm) &&
        (typeLineHasSubtype(perm, 'spider') || typeLineHasSubtype(perm, 'legendary'))
    );
  }

  if (/^each creature you control$/i.test(text)) {
    return battlefield.filter((perm) => isCreature(perm) && controlledByYou(perm));
  }

  if (/^all creatures$/i.test(text)) {
    return battlefield.filter((perm) => isCreature(perm));
  }

  // Austere Command: "all creatures with mana value 3 or less" / "4 or greater",
  // and the same shape for artifacts, enchantments, and lands.
  const massManaValue = text.match(
    /^all (artifacts|enchantments|creatures|lands|permanents) with mana value (\d+) or (less|greater)$/i,
  );
  if (massManaValue) {
    const kind = String(massManaValue[1] || '').toLowerCase().replace(/s$/, '');
    const threshold = Number(massManaValue[2] || 0);
    const greater = String(massManaValue[3] || '').toLowerCase() === 'greater';
    return battlefield.filter((perm) => {
      if (kind !== 'permanent' && !permanentMatchesType(perm, kind as 'creature')) return false;
      const manaValue = getCardManaValue((perm as any)?.card || perm);
      if (manaValue === null) return false;
      return greater ? manaValue >= threshold : manaValue <= threshold;
    });
  }

  const withKeywordAny = text.match(
    /^each (?:other )?creature you control with ((?:[a-z][a-z -]*?)(?:\s+or\s+[a-z][a-z -]*?)+)$/i,
  );
  if (withKeywordAny) {
    const excludeSource = /^each other creature you control/i.test(text);
    const sourceId = String(ctx.sourceId || '').trim();
    const keywords = String(withKeywordAny[1] || '')
      .split(/\s+or\s+/i)
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean);
    return battlefield.filter((perm) => {
      if (!isCreature(perm) || !controlledByYou(perm)) return false;
      const permanentId = String((perm as any)?.id || '').trim();
      if (excludeSource && sourceId && permanentId === sourceId) return false;
      return permanentMatchesSelectorKeywords(perm, { keywordsAny: keywords }, battlefield);
    });
  }

  if (
    /^each creature you control with toughness less than the number of basic land types among lands you control$/i.test(text)
  ) {
    const domain = countBasicLandTypesOnBattlefield(battlefield, controllerId);
    return battlefield.filter(
      (perm) => isCreature(perm) && controlledByYou(perm) && readToughness(perm) < domain,
    );
  }

  if (/^(?:all\s+|each\s+)?land creatures?(?:\s+you control)?$/i.test(text)) {
    const youOnly = /\byou control\b/i.test(text);
    return battlefield.filter((perm) => {
      if (!isCreature(perm) || !permanentMatchesType(perm, 'land')) return false;
      return youOnly ? controlledByYou(perm) : true;
    });
  }

  if (/^each creature you control that has a \+1\/\+1 counter on it$/i.test(text)) {
    return battlefield.filter((perm) => {
      if (!isCreature(perm) || !controlledByYou(perm)) return false;
      return Number(((perm as any)?.counters || {})['+1/+1'] ?? 0) > 0;
    });
  }

  if (/^each tapped creature you control$/i.test(text)) {
    return battlefield.filter((perm) => isCreature(perm) && controlledByYou(perm) && (perm as any)?.tapped === true);
  }

  if (/^each other creature you control that(?:'s| is) a token or a ([a-z]+)$/i.test(text)) {
    const subtype = String(text.match(/token or a ([a-z]+)$/i)?.[1] || '').trim();
    const sourceId = String(ctx.sourceId || '').trim();
    return battlefield.filter((perm) => {
      const permanentId = String((perm as any)?.id || '').trim();
      if (!isCreature(perm) || !controlledByYou(perm)) return false;
      if (sourceId && permanentId === sourceId) return false;
      const isToken = Boolean((perm as any)?.isToken) || /\btoken\b/i.test(getExecutorTypeLineLower(perm));
      return isToken || (subtype ? typeLineHasSubtype(perm, subtype) : false);
    });
  }

  return null;
}

export function resolveTargetPrefixedPermanents(
  battlefield: readonly BattlefieldPermanent[],
  targetText: string,
  ctx: OracleIRExecutionContext,
  boundMatches: (selector: SimpleBattlefieldSelector) => BattlefieldPermanent[]
): BattlefieldPermanent[] | null {
  const text = normalizeExtendedTargetText(targetText);
  if (!/^target\b/.test(text)) return null;

  // "target Insect, Rat, Spider, or Squirrel" (multi-subtype OR).
  const subtypeUnionMatches = resolveTargetSubtypeUnionBattlefieldPermanents(battlefield, text, ctx);
  if (subtypeUnionMatches !== null) {
    return subtypeUnionMatches.length > 0 ? subtypeUnionMatches.slice(0, 1) : [];
  }

  if (/^target attacking creatures?(?: you control| an opponent controls)?$/i.test(text)) {
    const boundIds = new Set(collectBoundIds(ctx));
    const controllerId = String(ctx.controllerId || '').trim();
    const youControlOnly = /\byou control\b/i.test(text);
    const opponentOnly = /\ban opponent controls\b/i.test(text);
    const isAttacking = (perm: any) =>
      Boolean(perm?.attacking || perm?.attackingPlayerId || perm?.isAttacking);
    const controllerOk = (perm: any) => {
      const ctrl = String((perm as any)?.controller || '').trim();
      if (youControlOnly) return ctrl === controllerId;
      if (opponentOnly) return !!ctrl && ctrl !== controllerId;
      return true;
    };
    const boundCreatures = battlefield.filter((perm) => {
      const id = String((perm as any)?.id || '').trim();
      if (boundIds.size > 0 && !boundIds.has(id)) return false;
      return permanentMatchesType(perm, 'creature') && controllerOk(perm);
    });
    if (boundCreatures.length > 0) {
      const attackingBound = boundCreatures.filter((perm) => isAttacking(perm));
      return (attackingBound.length > 0 ? attackingBound : boundCreatures).slice(0, 1);
    }
    const attacking = battlefield.filter(
      (perm) => permanentMatchesType(perm, 'creature') && isAttacking(perm) && controllerOk(perm),
    );
    if (attacking.length === 1) return attacking;
    return [];
  }

  if (/^target permanent you neither own nor control$/i.test(text)) {
    const boundIds = new Set(collectBoundIds(ctx));
    const controllerId = String(ctx.controllerId || '').trim();
    const matches = battlefield.filter((perm) => {
      const id = String((perm as any)?.id || '').trim();
      if (boundIds.size > 0 && !boundIds.has(id)) return false;
      const owner = String((perm as any)?.owner || '').trim();
      const controller = String((perm as any)?.controller || '').trim();
      return owner !== controllerId && controller !== controllerId;
    });
    return matches.length > 0 ? matches.slice(0, 1) : [];
  }

  if (/^target nonland permanent$/i.test(text)) {
    const boundIds = new Set(collectBoundIds(ctx));
    const sourceId = String(ctx.sourceId || '').trim();
    const matches = battlefield.filter((perm) => {
      const id = String((perm as any)?.id || '').trim();
      if (boundIds.size > 0 && !boundIds.has(id)) return false;
      if (sourceId && id === sourceId) return false;
      return permanentMatchesType(perm, 'nonland_permanent');
    });
    return matches.length > 0 ? matches.slice(0, 1) : [];
  }

  if (/^target creature with power less than or equal to that creature'?s power an opponent controls$/i.test(text)) {
    const boundIds = collectBoundIds(ctx);
    const controllerId = String(ctx.controllerId || '').trim();
    const readPower = (perm: any): number => {
      const live = readFilterPower(perm);
      if (live !== null) return live;
      for (const value of [perm?.effectivePower, perm?.basePower, perm?.card?.power, perm?.power]) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
      }
      return 0;
    };

    let referencePower: number | undefined;
    for (const id of boundIds) {
      const perm = battlefield.find((entry) => String((entry as any)?.id || '').trim() === id);
      if (!perm || !permanentMatchesType(perm, 'creature')) continue;
      if (String((perm as any)?.controller || '').trim() !== controllerId) continue;
      referencePower = readPower(perm);
      break;
    }
    if (referencePower === undefined) {
      const sourceId = String(ctx.sourceId || '').trim();
      const source = battlefield.find((entry) => String((entry as any)?.id || '').trim() === sourceId);
      if (source && permanentMatchesType(source, 'creature')) referencePower = readPower(source);
    }

    const boundIdSet = new Set(boundIds);
    const matches = battlefield.filter((perm) => {
      const id = String((perm as any)?.id || '').trim();
      if (boundIdSet.size > 0 && !boundIdSet.has(id)) return false;
      if (!permanentMatchesType(perm, 'creature')) return false;
      if (String((perm as any)?.controller || '').trim() === controllerId) return false;
      return referencePower === undefined ? true : readPower(perm) <= referencePower;
    });
    return matches.length > 0 ? matches.slice(0, 1) : [];
  }

  const selector = parseSimpleBattlefieldSelector({ kind: 'raw', text: targetText });
  if (selector) {
    const bound = boundMatches(selector);
    if (bound.length > 0) return bound.slice(0, 1);
    const matched = battlefield.filter((perm) => permanentMatchesSelector(perm, selector, ctx));
    if (matched.length > 1) return [];
    if (matched.length === 1) return matched;
    return [];
  }

  if (/^target creature you control$/i.test(text)) {
    const boundIds = new Set(collectBoundIds(ctx));
    const matches = battlefield.filter((perm) => {
      const id = String((perm as any)?.id || '').trim();
      if (!boundIds.has(id)) return false;
      return permanentMatchesType(perm, 'creature') && controlledByYou(perm as any, ctx);
    });
    return matches.length > 0 ? matches.slice(0, 1) : [];
  }

  if (/^target creature an opponent controls$/i.test(text)) {
    const boundIds = new Set(collectBoundIds(ctx));
    const controllerId = String(ctx.controllerId || '').trim();
    const matches = battlefield.filter((perm) => {
      const id = String((perm as any)?.id || '').trim();
      if (!boundIds.has(id)) return false;
      return (
        permanentMatchesType(perm, 'creature') &&
        String((perm as any)?.controller || '').trim() !== controllerId
      );
    });
    return matches.length > 0 ? matches.slice(0, 1) : [];
  }

  const opponentCreaturePowerLteMatch = text.match(
    /^target creature an opponent controls with power (\d+) or less$/i
  );
  if (opponentCreaturePowerLteMatch) {
    const powerLimit = Number.parseInt(String(opponentCreaturePowerLteMatch[1] || ''), 10);
    const boundIds = new Set(collectBoundIds(ctx));
    const controllerId = String(ctx.controllerId || '').trim();
    const readPower = (perm: any): number => {
      const live = readFilterPower(perm);
      if (live !== null) return live;
      for (const value of [perm?.effectivePower, perm?.basePower, perm?.card?.power, perm?.power]) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
      }
      return 0;
    };
    const matches = battlefield.filter((perm) => {
      const id = String((perm as any)?.id || '').trim();
      if (boundIds.size > 0 && !boundIds.has(id)) return false;
      if (!permanentMatchesType(perm, 'creature')) return false;
      if (String((perm as any)?.controller || '').trim() === controllerId) return false;
      return Number.isFinite(powerLimit) ? readPower(perm) <= powerLimit : true;
    });
    return matches.length > 0 ? matches.slice(0, 1) : [];
  }

  if (/^target (?:artifact or creature|creature or artifact) you control$/i.test(text)) {
    const boundIds = new Set(collectBoundIds(ctx));
    const controllerId = String(ctx.controllerId || '').trim();
    const matches = battlefield.filter((perm) => {
      const id = String((perm as any)?.id || '').trim();
      if (boundIds.size > 0 && !boundIds.has(id)) return false;
      const controller = String((perm as any)?.controller || '').trim();
      if (controller !== controllerId) return false;
      return permanentMatchesType(perm, 'artifact') || permanentMatchesType(perm, 'creature');
    });
    return matches.length > 0 ? matches.slice(0, 1) : [];
  }

  if (/^another target creature you control$/i.test(text)) {
    const sourceId = String(ctx.sourceId || '').trim();
    const boundIds = new Set(collectBoundIds(ctx));
    const matches = battlefield.filter((perm) => {
      const id = String((perm as any)?.id || '').trim();
      if (!id || id === sourceId) return false;
      if (!boundIds.has(id)) return false;
      return permanentMatchesType(perm, 'creature') && controlledByYou(perm as any, ctx);
    });
    return matches.length > 0 ? matches.slice(0, 1) : [];
  }

  if (/^any number of target permanents$/i.test(text)) {
    const boundIds = new Set(collectBoundIds(ctx));
    return battlefield.filter((perm) => boundIds.has(String((perm as any)?.id || '').trim()));
  }

  if (/^any number of target tapped nontoken creatures$/i.test(text)) {
    const boundIds = new Set(collectBoundIds(ctx));
    return battlefield.filter((perm) => {
      const id = String((perm as any)?.id || '').trim();
      if (!boundIds.has(id)) return false;
      if ((perm as any)?.isToken) return false;
      if (!permanentMatchesType(perm, 'creature')) return false;
      return Boolean((perm as any)?.tapped);
    });
  }

  return null;
}

function controlledByYou(perm: any, ctx: OracleIRExecutionContext): boolean {
  return String(perm?.controller || '').trim() === String(ctx.controllerId || '').trim();
}

function stripCompoundRestrictionPrefix(value: string): string {
  return String(value || '')
    .replace(/^for as long as this creature remains on the battlefield,\s+gain control of that permanent,\s+/i, '')
    .replace(/^for as long as this artifact remains tapped,\s+/i, '')
    .replace(/\s+loses all abilities,?\s+and\s+/i, ' ')
    .trim();
}

export function inferTargetTextFromStepRaw(step: OracleEffectStep): string {
  const raw = normalizeExtendedTargetText(String(step.raw || ''));
  if (!raw) return '';

  if (step.kind === 'set_basic_land_type') {
    const match = raw.match(/^(enchanted land)\s+is\s+an?\s+/i);
    if (match) return String(match[1] || '').trim();
  }

  if (step.kind === 'cant_block' || step.kind === 'cant_attack') {
    const effectiveRaw = raw
      .replace(/^when you do,\s*/i, '')
      .replace(/\s*\([^)]*\)\s*$/g, '')
      .replace(/[.]+$/g, '')
      .trim();
    if (/^until your next turn, it can'?t (?:attack|block)/i.test(effectiveRaw)) {
      return 'it';
    }
    if (/^flying this creature can'?t block/i.test(effectiveRaw)) {
      return 'this creature';
    }
    if (/^creatures can'?t attack(?: or block)?(?: this turn)?\.?$/i.test(effectiveRaw)) {
      return 'all creatures';
    }
    if (/^for as long as this creature remains on the battlefield, gain control of that permanent/i.test(effectiveRaw)) {
      return 'that permanent';
    }
    if (/^for as long as this artifact remains tapped, another target permanent/i.test(effectiveRaw)) {
      return 'another target permanent';
    }
    const compoundAttackOrBlock = effectiveRaw.match(/^(.+?)\s+can['\u2019]t attack or block(?:\s+this\s+turn)?\.?$/i);
    if (compoundAttackOrBlock) {
      const target = stripCompoundRestrictionPrefix(String(compoundAttackOrBlock[1] || ''))
        .replace(/\s+loses all abilities,?\s+and\s+it$/i, 'it')
        .replace(/\s+loses all abilities and$/i, '')
        .replace(/\s+loses all abilities$/i, '')
        .trim();
      return target || 'that permanent';
    }
    const match = effectiveRaw.match(/^(.+?)\s+can['\u2019]t\s+(?:block|attack)(?:\s+this\s+turn)?\.?$/i);
    if (match) {
      return stripCompoundRestrictionPrefix(String(match[1] || ''))
        .replace(/\s+loses all abilities,?\s+and\s+it$/i, 'it')
        .replace(/\s+loses all abilities and$/i, '')
        .replace(/\s+loses all abilities$/i, '')
        .replace(/^until your next turn,\s*/i, '')
        .replace(/^another\s+/i, '')
        .trim();
    }
  }

  if (step.kind === 'cant_activate_abilities') {
    const match = raw.match(/^(.+?)\s+(?:doesn['\u2019]t untap during its controller['\u2019]s untap step and )?its activated abilities can['\u2019]t be activated$/i);
    if (match) return String(match[1] || '').trim();
    const simpleMatch = raw.match(/^(.+?)\s+(?:activated )?abilities can['\u2019]t be activated$/i);
    if (simpleMatch) return String(simpleMatch[1] || '').trim();
  }

  if (step.kind === 'double_counters') {
    const eachKind = raw.match(/^double the number of each kind of counter on (.+?)(?: if .*)?$/i);
    if (eachKind) return String(eachKind[1] || '').trim();
    const specific = raw.match(/^double the number of .+? counters on (.+?)(?: if .*)?$/i);
    if (specific) return String(specific[1] || '').trim();
  }

  if (step.kind === 'remove_counter') {
    const fromMatch = raw.match(/\s+from\s+(.+?)(?:\.|$)/i);
    if (fromMatch) return String(fromMatch[1] || '').trim();
    if (/^remove .+ from this (?:equipment|creature|permanent)$/i.test(raw)) return 'this permanent';
  }

  if (step.kind === 'sacrifice') {
    const match = raw.match(/^sacrifice\s+(.+)$/i);
    if (match) return String(match[1] || '').trim();
  }

  if (step.kind === 'monstrosity' || step.kind === 'exert') {
    return 'this permanent';
  }

  if (step.kind === 'turn_face_down') {
    const faceUpMatch = raw.match(/^turn\s+(it)\s+face up\b/i);
    if (faceUpMatch) return String(faceUpMatch[1] || '').trim();
    const match = raw.match(/^turn\s+(.+?)\s+face down$/i);
    if (match) return String(match[1] || '').trim();
  }

  if (step.kind === 'tap_or_untap') {
    const match = raw.match(/^(?:tap|untap)\s+(.+?)(?:\s+and\b|\s*$)/i);
    if (match) return String(match[1] || '').trim();
  }

  if (step.kind === 'add_counter' && /\bon it\b/.test(raw)) {
    return 'it';
  }

  return '';
}

export function effectiveStepTarget(
  step: OracleEffectStep
): { readonly kind: 'raw'; readonly text: string } | undefined {
  const existing =
    (step as any).target?.kind === 'raw' ? String((step as any).target.text || '').trim() : '';
  if (existing && /\b(?:gain control|loses all abilities|for as long as this creature remains)\b/i.test(existing)) {
    const inferred = inferTargetTextFromStepRaw(step);
    if (inferred) return { kind: 'raw', text: inferred };
  }
  if (!existing && (step.kind === 'cant_attack' || step.kind === 'cant_block')) {
    const inferred = inferTargetTextFromStepRaw(step);
    if (inferred) return { kind: 'raw', text: inferred };
  }
  if (
    existing &&
    (step.kind === 'cant_attack' || step.kind === 'cant_block') &&
    /^flying\b/i.test(existing)
  ) {
    return { kind: 'raw', text: 'this creature' };
  }
  if (
    existing &&
    (step.kind === 'cant_attack' || step.kind === 'cant_block') &&
    /until your next turn,\s*it\b/i.test(existing)
  ) {
    return { kind: 'raw', text: 'it' };
  }
  if (
    existing &&
    (step.kind === 'cant_attack' || step.kind === 'cant_block') &&
    (/^for as long as this artifact remains tapped,\s*another target permanent\b/i.test(existing) ||
      /\banother target permanent loses all abilities\b/i.test(existing))
  ) {
    return { kind: 'raw', text: 'another target permanent' };
  }
  if (
    existing &&
    step.kind === 'turn_face_down' &&
    /^it face up if it'?s\b/i.test(existing)
  ) {
    return { kind: 'raw', text: 'it' };
  }
  if (existing) return { kind: 'raw', text: existing };
  const inferred = inferTargetTextFromStepRaw(step);
  return inferred ? { kind: 'raw', text: inferred } : undefined;
}
