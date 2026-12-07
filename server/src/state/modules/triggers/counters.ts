import { appendImpulsePlayRider } from './impulsePlayRider.js';
import type { GameContext } from '../../context.js';
import { timingTriggerEffect } from './timing-effect-extraction.js';

import { appendEvent } from '../../../db/index.js';
import { debugWarn } from '../../../utils/debug.js';
import { uid } from '../../utils.js';
import { isInterveningIfSatisfied } from './intervening-if.js';
import { orderTriggersByAPNAP } from './ordering.js';
import { hasUnsupportedTargetRequirement, inferGenericTriggeredAbilityTargetMetadata } from './target-metadata.js';
import {
  applyFirstTimeEachTurnFlags,
  resolveDetectorOracleForPermanent,
} from './detectorGrantedOracle.js';
import {
  recordFirstTimeEachTurnTriggerQueued,
  shouldSkipFirstTimeEachTurnTrigger,
} from '../triggerDoThisOnlyOnceEachTurn.js';
import { collectMatchingParsedEventLines, parsedEffectDuplicates, sameTriggerSource } from './triggerConditionFamilyMatch.js';
import { isOneOrMoreIRBatchDuplicate } from './triggerIRVerdict.js';
import { dropTriggersFromAbilitylessSources, permanentHasTriggeredAbilities } from './triggeredAbilitySuppression.js';
import { counterTargetSubjectMatches } from './counterTargetSubject.js';
import { beginScopedGrantScan } from './grantedOracleTriggerScan.js';

export interface CounterPlacedTrigger {
  permanentId: string;
  cardName: string;
  controllerId: string;
  triggerType:
    | 'counters_put_on_creature_you_control'
    | 'counters_put_on_permanent_you_control'
    | 'counters_put_on_self'
    | 'counters_put_on_creature'
    | 'counters_put_on_target'
    | 'proliferate';
  oracleClause: string;
  effect: string;
  mandatory: boolean;
  counterFilter: string;
  targetFilter: 'creature' | 'permanent' | 'enchantment';
  oncePerTurn?: boolean;
  onlyOnControllerTurn?: boolean;
}

export interface CounterRemovedTrigger {
  permanentId: string;
  cardName: string;
  controllerId: string;
  triggerType: 'counters_removed_from_self' | 'counters_removed_from_permanent_you_control' | 'time_counter_removed_from_exiled_self';
  oracleClause: string;
  effect: string;
  mandatory: boolean;
  counterFilter: 'any' | string;
  targetFilter: 'self' | 'creature' | 'permanent' | 'enchantment' | 'artifact' | 'planeswalker';
}

function normalizeCounterType(counterType: string): string {
  const normalized = String(counterType || '').trim().toLowerCase();
  if (['+1/+1', 'p1p1', 'plus_one', 'plusone', 'plus1plus1', '+1+1'].includes(normalized)) {
    return '+1/+1';
  }
  return normalized;
}

function normalizeCounterFilter(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^(?:a|an|one or more)\s+/i, '')
    .replace(/\s+counters?$/i, '')
    .trim();
  return cleaned ? normalizeCounterType(cleaned) : 'any';
}

function collectCounterRemovedTriggerEffectText(oracleText: string, match: RegExpMatchArray, effectCaptureIndex: number): string {
  const effect = String(match?.[effectCaptureIndex] || '').trim().replace(/\s+/g, ' ');
  if (!effect) return effect;

  const matchText = String(match?.[0] || '');
  const matchStart = typeof match?.index === 'number'
    ? match.index
    : String(oracleText || '').indexOf(matchText);
  if (matchStart < 0) return effect;

  const sameLineTail = String(oracleText || '')
    .slice(matchStart + matchText.length)
    .split(/\r?\n/)[0] || '';
  const continuationMatch = sameLineTail.match(
    /^\s*\.\s*((?:then\s+if\s+this\s+(?:creature|enchantment|artifact|permanent|planeswalker)\s+has\s+no\s+[a-z0-9/+\- ]+?\s+counters?\s+on\s+it,\s*exile\s+it\.\s*when\s+you\s+do,?\s+[^.]+\.))/i
  );
  const continuation = String(continuationMatch?.[1] || '').trim();
  return continuation ? `${effect}. ${continuation}` : effect;
}

export function detectCounterPlacedTriggers(card: any, permanent: any, gameState?: any): CounterPlacedTrigger[] {
  if (!permanentHasTriggeredAbilities(permanent, gameState, { event: 'counters' })) return []; // Humility / Torpor Orb gate
  const triggers: CounterPlacedTrigger[] = [];
  const printedOracle = String(card?.oracle_text || '');
  const annotated = resolveDetectorOracleForPermanent(permanent, printedOracle, gameState);
  const oracleText = annotated.oracleText;
  const permanentId = String(permanent?.id || '');
  const controllerId = String(permanent?.controller || '');
  const cardName = String(card?.name || 'Unknown');
  // Every pattern below needs "counter" or "proliferate"; skip the regex battery for
  // vanilla tokens (this runs per permanent per counter placement).
  if (!/counter|proliferate/i.test(oracleText)) return triggers;

  const proliferateMatch = oracleText.match(/when(?:ever)? you proliferate,?\s*([^.]+)/i);
  if (proliferateMatch) {
    const effect = String(proliferateMatch[1] || '').trim().replace(/\s+/g, ' ');
    if (effect && !triggers.some((trigger) => trigger.effect === effect)) {
      triggers.push({
        permanentId,
        cardName,
        controllerId,
        triggerType: 'proliferate',
        oracleClause: String(proliferateMatch[0] || '').trim(),
        effect,
        mandatory: !/^you may\b/i.test(effect),
        counterFilter: 'any',
        targetFilter: 'permanent',
      });
    }
  }

  const nthPlanCounterMatch = oracleText.match(
    /when the (first|second|third|fourth|fifth) plan counter is put on this enchantment,?\s*([^.]+)/i,
  );
  if (nthPlanCounterMatch) {
    const effect = String(nthPlanCounterMatch[2] || '').trim().replace(/\s+/g, ' ');
    if (effect && !triggers.some((trigger) => trigger.effect === effect)) {
      triggers.push({
        permanentId,
        cardName,
        controllerId,
        triggerType: 'counters_put_on_self',
        oracleClause: String(nthPlanCounterMatch[0] || '').trim(),
        effect,
        mandatory: !/^you may\b/i.test(effect),
        counterFilter: 'plan',
        targetFilter: 'enchantment',
      });
    }
  }

  const minusCounterMatch = oracleText.match(
    /whenever you put one or more -1\/-1 counters on a creature,?\s*([^.]+)/i,
  );
  if (minusCounterMatch) {
    const effect = String(minusCounterMatch[1] || '').trim().replace(/\s+/g, ' ');
    if (effect && !triggers.some((trigger) => trigger.effect === effect)) {
      triggers.push({
        permanentId,
        cardName,
        controllerId,
        triggerType: 'counters_put_on_creature',
        oracleClause: String(minusCounterMatch[0] || '').trim(),
        effect,
        mandatory: !/^you may\b/i.test(effect),
        counterFilter: '-1/-1',
        targetFilter: 'creature',
      });
    }
  }

  const putCountersOnTargetMatch = oracleText.matchAll(
    /whenever you put one or more (\+1\/\+1 )?counters on (?:~|this (?:creature|permanent)|[A-Za-z][A-Za-z0-9', -]*),?\s*([^.]+)/gi,
  );
  for (const match of putCountersOnTargetMatch) {
    const counterFilter: CounterPlacedTrigger['counterFilter'] = match[1] ? (normalizeCounterType(String(match[1]).trim()) as any) : 'any';
    const effect = collectCounterRemovedTriggerEffectText(oracleText, match, 2);
    if (!effect || triggers.some((trigger) => trigger.effect === effect)) continue;
    triggers.push({
      permanentId,
      cardName,
      controllerId,
      triggerType: 'counters_put_on_target',
      oracleClause: String(match[0] || '').trim(),
      effect,
      mandatory: !/^you may\b/i.test(effect),
      counterFilter,
      targetFilter: 'permanent',
    });
  }

  const singularCounterMatch = oracleText.match(
    /whenever a (\+1\/\+1 )?counter is put on a (creature|permanent) you control,?\s*([^.]+)/i,
  );
  if (singularCounterMatch) {
    const counterFilter: CounterPlacedTrigger['counterFilter'] = singularCounterMatch[1] ? '+1/+1' : 'any';
    const targetFilter = String(singularCounterMatch[2] || '').trim().toLowerCase() === 'creature' ? 'creature' : 'permanent';
    const effect = String(singularCounterMatch[3] || '').trim().replace(/\s+/g, ' ');
    if (effect && !triggers.some((trigger) => trigger.effect === effect)) {
      triggers.push({
        permanentId,
        cardName,
        controllerId,
        triggerType: targetFilter === 'creature'
          ? 'counters_put_on_creature_you_control'
          : 'counters_put_on_permanent_you_control',
        oracleClause: String(singularCounterMatch[0] || '').trim(),
        effect,
        mandatory: !/^you may\b/i.test(effect),
        counterFilter,
        targetFilter,
      });
    }
  }

  // Self references by printed name ("put on U.S.S. Enterprise-D"): match the full name or the pre-comma short name.
  const escapeName = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, (ch) => '\\' + ch);
  const selfNames = [cardName, cardName.split(',')[0]].map((n) => n.trim()).filter((n) => n && n !== 'Unknown');
  const selfNameOracle = selfNames.length
    ? oracleText.replace(new RegExp(`counters are put on (?:${selfNames.map(escapeName).join('|')})\\b`, 'gi'), 'counters are put on ~')
    : oracleText;
  const selfMatches = selfNameOracle.matchAll(
    /whenever one or more (\+1\/\+1 |[a-z]+ )?counters are put on (?:~|this (?:creature|permanent|artifact|enchantment|land|spacecraft|vehicle))(?: for the first time each turn)?,?\s*([^.]+)/gi,
  );
  for (const match of selfMatches) {
    const counterFilter: CounterPlacedTrigger['counterFilter'] = match[1] ? normalizeCounterType(String(match[1])) : 'any';
    const effect = appendImpulsePlayRider(collectCounterRemovedTriggerEffectText(selfNameOracle, match, 2), selfNameOracle, (match.index || 0) + String(match[0] || '').length);
    if (!effect || triggers.some((trigger) => trigger.effect === effect)) continue;
    triggers.push({
      permanentId,
      cardName,
      controllerId,
      triggerType: 'counters_put_on_self',
      oracleClause: String(match[0] || '').trim(),
      effect,
      mandatory: !/^you may\b/i.test(effect),
      counterFilter,
      targetFilter: 'permanent',
    });
  }

  const matches = oracleText.matchAll(/whenever one or more (\+1\/\+1 )?counters are put on a (creature|permanent) you control,\s*([^.]+)/gi);
  for (const match of matches) {
    const counterFilter: CounterPlacedTrigger['counterFilter'] = match[1] ? '+1/+1' : 'any';
    const targetFilter = String(match[2] || '').trim().toLowerCase() === 'creature' ? 'creature' : 'permanent';
    const effect = collectCounterRemovedTriggerEffectText(oracleText, match, 3);
    if (!effect) continue;

    triggers.push({
      permanentId,
      cardName,
      controllerId,
      triggerType: targetFilter === 'creature'
        ? 'counters_put_on_creature_you_control'
        : 'counters_put_on_permanent_you_control',
      oracleClause: String(match[0] || '').trim(),
      effect,
      mandatory: !/^you may\b/i.test(effect),
      counterFilter,
      targetFilter,
    });
  }

  return applyFirstTimeEachTurnFlags(triggers, annotated);
}

// Scoped memo: inside runWithCounterPlacedDetectionScope (one resolution's per-permanent
// counter sync) each permanent's counter-placed triggers are detected once instead of once
// per counter-receiving permanent (O(board^2) for "each creature you control").
let counterPlacedDetectionScope: WeakMap<object, CounterPlacedTrigger[]> | null = null;
/** Inside a scope: permanents (per battlefield array + controller) that have any counter-placed trigger. */
let counterPlacedWatcherScope: Map<string, { battlefield: unknown; length: number; perms: any[] }> | null = null;

/** Inside a scope: permanents whose printed oracle text mentions "counter" (per battlefield array). */
let counterTextWatcherScope: { battlefield: unknown; length: number; perms: any[] } | null = null;

export function runWithCounterPlacedDetectionScope<R>(fn: () => R): R {
  if (counterPlacedDetectionScope) return fn();
  counterPlacedDetectionScope = new WeakMap();
  counterPlacedWatcherScope = new Map();
  try {
    return fn();
  } finally {
    counterPlacedDetectionScope = null;
    counterPlacedWatcherScope = null;
    counterTextWatcherScope = null;
  }
}

function counterTextWatchers(battlefield: any[]): any[] {
  const cached = counterTextWatcherScope;
  if (counterPlacedDetectionScope && cached && cached.battlefield === battlefield && cached.length === battlefield.length) {
    return cached.perms;
  }
  // A counter_placed event line needs the word "counter" in the watcher's oracle text.
  const perms = battlefield.filter((permanent: any) => permanent?.card && /counter/i.test(String(permanent.card.oracle_text || '')));
  if (counterPlacedDetectionScope) counterTextWatcherScope = { battlefield, length: battlefield.length, perms };
  return perms;
}

function detectCounterPlacedTriggersScoped(permanent: any, state: any): CounterPlacedTrigger[] {
  const scope = counterPlacedDetectionScope;
  if (!scope || !permanent || typeof permanent !== 'object') {
    return detectCounterPlacedTriggers(permanent.card, permanent, state);
  }
  let cached = scope.get(permanent);
  if (!cached) {
    cached = detectCounterPlacedTriggers(permanent.card, permanent, state);
    scope.set(permanent, cached);
  }
  return cached;
}

export function getCounterPlacedTriggers(
  ctx: GameContext,
  targetPermanent: any,
  placedDeltas: Record<string, number>,
): Array<CounterPlacedTrigger & { countersPlaced: number; placedCounterType: string }> {
  const triggers: Array<CounterPlacedTrigger & { countersPlaced: number; placedCounterType: string }> = [];
  const battlefield = Array.isArray(ctx.state?.battlefield) ? ctx.state.battlefield : [];
  const targetController = String(targetPermanent?.controller || '');
  const targetTypeLine = String(targetPermanent?.card?.type_line || '').toLowerCase();
  const positiveEntries = Object.entries(placedDeltas || {})
    .map(([counterType, amount]) => ({ counterType: normalizeCounterType(counterType), amount: Math.max(0, Number(amount) || 0) }))
    .filter((entry) => entry.amount > 0);
  if (!targetController || positiveEntries.length === 0) {
    return triggers;
  }

  let candidates: any[] = battlefield;
  const watcherScope = counterPlacedWatcherScope;
  if (watcherScope) {
    const cached = watcherScope.get(targetController);
    if (cached && cached.battlefield === battlefield && cached.length === battlefield.length) {
      candidates = cached.perms;
    } else {
      candidates = battlefield.filter((p: any) => p?.card
        && String(p.controller || '') === targetController
        && detectCounterPlacedTriggersScoped(p, ctx.state).length > 0);
      watcherScope.set(targetController, { battlefield, length: battlefield.length, perms: candidates });
    }
  }

  for (const permanent of candidates) {
    if (!permanent || !permanent.card) continue;
    if (String(permanent.controller || '') !== targetController) continue;

    const permanentTriggers = detectCounterPlacedTriggersScoped(permanent, ctx.state);
    for (const trigger of permanentTriggers) {
      if (shouldSkipFirstTimeEachTurnTrigger(ctx.state, trigger)) continue;
      if (trigger.triggerType === 'counters_put_on_self') {
        if (String(permanent.id || '') !== String(targetPermanent?.id || '')) continue;
      } else if (trigger.triggerType === 'counters_put_on_target') {
        if (!counterTargetSubjectMatches(String(trigger.oracleClause || ''), permanent, targetPermanent)) continue;
      } else if (trigger.targetFilter === 'creature' && !targetTypeLine.includes('creature')) {
        continue;
      }

      const matchingEntries = positiveEntries.filter((entry) =>
        trigger.counterFilter === 'any' || entry.counterType === trigger.counterFilter
      );
      const countersPlaced = matchingEntries.reduce((sum, entry) => sum + entry.amount, 0);
      if (countersPlaced <= 0) {
        continue;
      }

      const ok = isInterveningIfSatisfied(
        ctx,
        trigger.controllerId,
        String(trigger.oracleClause || trigger.effect || ''),
        permanent,
        {
          thatPermanent: targetPermanent,
          referencedPermanent: targetPermanent,
          countersPlaced,
        } as any,
      );
      if (ok === false) continue;

      triggers.push({
        ...trigger,
        countersPlaced,
        placedCounterType: trigger.counterFilter === '+1/+1' ? '+1/+1' : matchingEntries[0]?.counterType || 'counter',
      });
    }
  }

  // Read-only scan of every watcher: one quoted-grant source pass for this battlefield.
  const endGrantScan = beginScopedGrantScan(ctx.state);
  try {
  for (const permanent of counterTextWatchers(battlefield)) {
    for (const line of collectMatchingParsedEventLines({
      ctx,
      oracleText: String(permanent.card.oracle_text || ''),
      event: 'counter_placed',
      subjectPermanent: targetPermanent,
      subjectControllerId: targetController,
      sourcePermanent: permanent,
    })) {
      const wanted = line.condition?.placedCounter;
      if (wanted && wanted !== 'any' && !positiveEntries.some((entry) => (
        entry.counterType === wanted || (normalizeCounterType(String(wanted)) === '+1/+1' && (entry.counterType === 'plus1plus1' || entry.counterType === '+1/+1'))
      ))) continue;
      const normalized = line.effect.toLowerCase();
      if (triggers.some((existing) => (
        sameTriggerSource(existing, permanent)
        && parsedEffectDuplicates([existing.effect, (existing as any).description], line)
      ))) continue;
      triggers.push({
        permanentId: String(permanent.id || ''),
        cardName: String(permanent.card?.name || 'Unknown'),
        controllerId: String(permanent.controller || ''),
        triggerType: 'counters_put_on_permanent_you_control',
        effect: line.effect,
        description: line.effect,
        mandatory: !/\byou may\b/i.test(line.effect),
        counterFilter: wanted && wanted !== 'any' ? wanted : 'any',
        countersPlaced: positiveEntries.reduce((sum, entry) => sum + entry.amount, 0),
        placedCounterType: wanted && wanted !== 'any' ? wanted : positiveEntries[0]?.counterType || 'counter',
      } as any);
    }
  }
  } finally {
    endGrantScan();
  }

  return dropTriggersFromAbilitylessSources(triggers, ctx.state, (t: any) => String(t?.permanentId || ''), { event: 'counters' });
}

function findBattlefieldPermanentById(ctx: GameContext, permanentId: string): any | undefined {
  const battlefield = Array.isArray(ctx.state?.battlefield) ? ctx.state.battlefield : [];
  const normalizedPermanentId = String(permanentId || '').trim();
  if (!normalizedPermanentId) return undefined;
  return battlefield.find((permanent: any) => String(permanent?.id || '') === normalizedPermanentId);
}

function snapshotPermanentForCounterTrigger(permanent: any): any | undefined {
  if (!permanent || typeof permanent !== 'object') return undefined;

  return {
    id: String(permanent?.id || ''),
    controller: String(permanent?.controller || ''),
    owner: String(permanent?.owner || permanent?.controller || ''),
    tapped: permanent?.tapped === true,
    counters: permanent?.counters && typeof permanent.counters === 'object' ? { ...permanent.counters } : undefined,
    card: permanent?.card && typeof permanent.card === 'object' ? { ...(permanent.card as any) } : undefined,
  };
}

export function queueCounterPlacedTriggers(
  ctx: GameContext,
  targetPermanent: any,
  targetPermanentId: string,
  placedDeltas: Record<string, number>,
): any[] {
  if (!targetPermanent || !targetPermanentId) {
    return [];
  }
  if ((ctx as any)?.isReplaying) return [];

  const triggers = orderTriggersByAPNAP(ctx, getCounterPlacedTriggers(ctx, targetPermanent, placedDeltas));
  if (triggers.length === 0) {
    return [];
  }

  const stateAny = ctx.state as any;
  stateAny.stack = Array.isArray(stateAny.stack) ? stateAny.stack : [];
  const gameId = String((ctx as any).gameId || '').trim();
  const queued: any[] = [];

  for (const trigger of triggers) {
    const effect = String(trigger.effect || '').trim();
    const targetMetadata = inferGenericTriggeredAbilityTargetMetadata(effect);
    if (!effect || hasUnsupportedTargetRequirement(targetMetadata)) {
      continue;
    }
    // "one or more <objects>" fires once per simultaneous event, not per object.
    if (isOneOrMoreIRBatchDuplicate('counter_placed', findBattlefieldPermanentById(ctx, String(trigger.permanentId || '')), [trigger.effect, (trigger as any).description, (trigger as any).oracleClause], ['counter_placed'])) {
      continue;
    }

    const triggerId = uid('trigger');
    const sourcePermanentSnapshot = snapshotPermanentForCounterTrigger(findBattlefieldPermanentById(ctx, trigger.permanentId));
    const stackItem = {
      id: triggerId,
      type: 'triggered_ability',
      controller: trigger.controllerId,
      source: trigger.permanentId,
      permanentId: trigger.permanentId,
      sourceName: trigger.cardName,
      description: effect,
      effect,
      ...targetMetadata,
      ...(sourcePermanentSnapshot?.card ? { card: sourcePermanentSnapshot.card } : null),
      ...(sourcePermanentSnapshot ? { sourcePermanentSnapshot } : null),
      triggerType: trigger.triggerType,
      mandatory: trigger.mandatory !== false,
      triggeringPermanent: targetPermanentId,
      effectData: {
        targetPermanentId,
        targetPermanentName: String(targetPermanent?.card?.name || 'Permanent'),
        countersPlaced: trigger.countersPlaced,
        counterType: trigger.placedCounterType,
      },
    } as any;

    stateAny.stack.push(stackItem);
    queued.push(stackItem);
    recordFirstTimeEachTurnTriggerQueued(stateAny, trigger);

    if (gameId && gameId !== 'unknown') {
      try {
        appendEvent(gameId, Number((ctx as any).seq?.value ?? (ctx as any).seq ?? 0), 'pushTriggeredAbility', {
          triggerId,
          sourceId: trigger.permanentId,
          permanentId: trigger.permanentId,
          sourceName: trigger.cardName,
          controllerId: trigger.controllerId,
          description: effect,
          triggerType: trigger.triggerType,
          effect,
          ...targetMetadata,
          mandatory: trigger.mandatory !== false,
          triggeringPermanent: targetPermanentId,
          ...(sourcePermanentSnapshot?.card ? { card: sourcePermanentSnapshot.card } : null),
          ...(sourcePermanentSnapshot ? { sourcePermanentSnapshot } : null),
          effectData: stackItem.effectData,
        });
      } catch (err) {
        debugWarn(1, '[counterTrigger] Failed to persist generic counter trigger:', err);
      }
    }
  }

  return queued;
}

export function detectCounterRemovedTriggers(card: any, permanent: any, gameState?: any): CounterRemovedTrigger[] {
  if (!permanentHasTriggeredAbilities(permanent, gameState, { event: 'counters' })) return []; // Humility / Torpor Orb gate
  const triggers: CounterRemovedTrigger[] = [];
  const oracleText = String(card?.oracle_text || '');
  const permanentId = String(permanent?.id || '');
  const controllerId = String(permanent?.controller || '');
  const cardName = String(card?.name || 'Unknown');

  const removedThisWayMatch = oracleText.match(
    /when(?:ever)? one or more counters are removed from this (creature|enchantment|artifact|permanent|planeswalker) this way,?\s*([^.]+)/i,
  );
  if (removedThisWayMatch) {
    const effect = String(removedThisWayMatch[2] || '').trim().replace(/\s+/g, ' ');
    if (effect) {
      triggers.push({
        permanentId,
        cardName,
        controllerId,
        triggerType: 'counters_removed_from_self',
        oracleClause: String(removedThisWayMatch[0] || '').trim(),
        effect,
        mandatory: !/^you may\b/i.test(effect),
        counterFilter: 'any',
        targetFilter: 'self',
      });
    }
  }

  const namedLoyaltyRemovedMatch = oracleText.match(
    /whenever one or more loyalty counters are removed from [^,]+,?\s*([^.]+)/i,
  );
  if (namedLoyaltyRemovedMatch) {
    const effect = String(namedLoyaltyRemovedMatch[1] || '').trim().replace(/\s+/g, ' ');
    if (effect) {
      triggers.push({
        permanentId,
        cardName,
        controllerId,
        triggerType: 'counters_removed_from_self',
        oracleClause: String(namedLoyaltyRemovedMatch[0] || '').trim(),
        effect,
        mandatory: !/^you may\b/i.test(effect),
        counterFilter: 'loyalty',
        targetFilter: 'planeswalker',
      });
    }
  }

  const selfMatches = oracleText.matchAll(/whenever (?:one or more\s+)?(.+?\s+)?counters? (?:are|is) removed from this (creature|enchantment|artifact|permanent|planeswalker),\s*([^.]+)/gi);
  for (const match of selfMatches) {
    const counterFilter = normalizeCounterFilter(String(match[1] || ''));
    const targetFilter = String(match[2] || 'permanent').trim().toLowerCase() as CounterRemovedTrigger['targetFilter'];
    const effect = collectCounterRemovedTriggerEffectText(oracleText, match, 3);
    if (!effect) continue;

    triggers.push({
      permanentId,
      cardName,
      controllerId,
      triggerType: 'counters_removed_from_self',
      oracleClause: String(match[0] || '').trim(),
      effect,
      mandatory: !/^you may\b/i.test(effect),
      counterFilter,
      targetFilter: 'self',
    });
  }

  const exiledTimeCounterMatches = oracleText.matchAll(
    /whenever a time counter is removed from this card while it's exiled,?\s*([^.]+)/gi,
  );
  for (const match of exiledTimeCounterMatches) {
    const effect = String(match[1] || '').trim().replace(/\s+/g, ' ');
    if (!effect) continue;
    triggers.push({
      permanentId,
      cardName,
      controllerId,
      triggerType: 'time_counter_removed_from_exiled_self',
      oracleClause: String(match[0] || '').trim(),
      effect,
      mandatory: !/^you may\b/i.test(effect),
      counterFilter: 'time',
      targetFilter: 'self',
    });
  }

  const controlledMatches = oracleText.matchAll(/whenever one or more\s+(.+?\s+)?counters? are removed from a (creature|enchantment|artifact|permanent|planeswalker) you control,\s*([^.]+)/gi);
  for (const match of controlledMatches) {
    const counterFilter = normalizeCounterFilter(String(match[1] || ''));
    const targetFilter = String(match[2] || 'permanent').trim().toLowerCase() as CounterRemovedTrigger['targetFilter'];
    const effect = timingTriggerEffect(oracleText, match, 3).replace(/\s+/g, ' ');
    if (!effect) continue;

    triggers.push({
      permanentId,
      cardName,
      controllerId,
      triggerType: 'counters_removed_from_permanent_you_control',
      oracleClause: String(match[0] || '').trim(),
      effect,
      mandatory: !/^you may\b/i.test(effect),
      counterFilter,
      targetFilter,
    });
  }

  return triggers;
}

export function getCounterRemovedTriggers(
  ctx: GameContext,
  targetPermanent: any,
  removedDeltas: Record<string, number>,
): Array<CounterRemovedTrigger & { countersRemoved: number; removedCounterType: string }> {
  const triggers: Array<CounterRemovedTrigger & { countersRemoved: number; removedCounterType: string }> = [];
  const battlefield = Array.isArray(ctx.state?.battlefield) ? ctx.state.battlefield : [];
  const targetController = String(targetPermanent?.controller || '');
  const targetTypeLine = String(targetPermanent?.card?.type_line || '').toLowerCase();
  const positiveEntries = Object.entries(removedDeltas || {})
    .map(([counterType, amount]) => ({ counterType: normalizeCounterType(counterType), amount: Math.max(0, Number(amount) || 0) }))
    .filter((entry) => entry.amount > 0);
  if (!targetController || positiveEntries.length === 0) {
    return triggers;
  }

  for (const permanent of battlefield) {
    if (!permanent || !permanent.card) continue;

    const permanentTriggers = detectCounterRemovedTriggers(permanent.card, permanent, (ctx as any)?.state);
    for (const trigger of permanentTriggers) {
      if (trigger.targetFilter === 'self' && String(permanent.id || '') !== String(targetPermanent?.id || '')) {
        continue;
      }
      if (trigger.targetFilter !== 'self') {
        if (String(permanent.controller || '') !== targetController) continue;
        if (trigger.targetFilter !== 'permanent' && !targetTypeLine.includes(trigger.targetFilter)) continue;
      }

      const matchingEntries = positiveEntries.filter((entry) =>
        trigger.counterFilter === 'any' || entry.counterType === normalizeCounterType(trigger.counterFilter)
      );
      const countersRemoved = matchingEntries.reduce((sum, entry) => sum + entry.amount, 0);
      if (countersRemoved <= 0) {
        continue;
      }

      const ok = isInterveningIfSatisfied(
        ctx,
        trigger.controllerId,
        String(trigger.oracleClause || trigger.effect || ''),
        permanent,
        {
          thatPermanent: targetPermanent,
          referencedPermanent: targetPermanent,
          countersRemoved,
        } as any,
      );
      if (ok === false) continue;

      triggers.push({
        ...trigger,
        countersRemoved,
        removedCounterType: trigger.counterFilter === 'any' ? matchingEntries[0]?.counterType || 'counter' : trigger.counterFilter,
      });
    }
  }

  for (const permanent of battlefield) {
    if (!permanent?.card) continue;
    // A counter_placed event line needs the word "counter" in this oracle text.
    if (!/counter/i.test(String(permanent.card.oracle_text || ''))) continue;
    for (const line of collectMatchingParsedEventLines({
      ctx,
      oracleText: String(permanent.card.oracle_text || ''),
      event: 'counter_removed',
      subjectPermanent: targetPermanent,
      subjectControllerId: targetController,
      sourcePermanent: permanent,
    })) {
      const wanted = line.condition?.placedCounter;
      if (wanted && wanted !== 'any' && !positiveEntries.some((entry) => (
        entry.counterType === wanted || (normalizeCounterType(String(wanted)) === '+1/+1' && (entry.counterType === 'plus1plus1' || entry.counterType === '+1/+1'))
      ))) continue;
      const normalized = line.effect.toLowerCase();
      if (triggers.some((existing) => (
        sameTriggerSource(existing, permanent)
        && parsedEffectDuplicates(existing.effect || '', line)
      ))) continue;
      const sourceRelation = line.condition?.alternatives[0]?.source;
      const subject = line.condition?.alternatives[0]?.subject;
      const creature = Boolean(subject && !subject.anyObject && subject.typeGroups.some((group) => group.includes('creature')));
      triggers.push({
        permanentId: String(permanent.id || ''),
        cardName: String(permanent.card?.name || 'Unknown'),
        controllerId: String(permanent.controller || ''),
        triggerType: sourceRelation === 'self' ? 'counters_removed_from_self' : 'counters_removed_from_permanent_you_control',
        oracleClause: line.effect,
        effect: line.effect,
        mandatory: !/\byou may\b/i.test(line.effect),
        counterFilter: wanted && wanted !== 'any' ? wanted : 'any',
        targetFilter: sourceRelation === 'self' ? 'self' : creature ? 'creature' : 'permanent',
        countersRemoved: positiveEntries.reduce((sum, entry) => sum + entry.amount, 0),
        removedCounterType: wanted && wanted !== 'any' ? wanted : positiveEntries[0]?.counterType || 'counter',
      });
    }
  }

  return dropTriggersFromAbilitylessSources(triggers, ctx.state, (t: any) => String(t?.permanentId || ''), { event: 'counters' });
}

export function queueCounterRemovedTriggers(
  ctx: GameContext,
  targetPermanent: any,
  targetPermanentId: string,
  removedDeltas: Record<string, number>,
): any[] {
  if (!targetPermanent || !targetPermanentId) {
    return [];
  }
  if ((ctx as any)?.isReplaying) return [];

  const triggers = orderTriggersByAPNAP(ctx, getCounterRemovedTriggers(ctx, targetPermanent, removedDeltas));
  if (triggers.length === 0) {
    return [];
  }

  const stateAny = ctx.state as any;
  stateAny.stack = Array.isArray(stateAny.stack) ? stateAny.stack : [];
  const gameId = String((ctx as any).gameId || '').trim();
  const queued: any[] = [];

  for (const trigger of triggers) {
    const effect = String(trigger.effect || '').trim();
    const targetMetadata = inferGenericTriggeredAbilityTargetMetadata(effect);
    if (!effect || hasUnsupportedTargetRequirement(targetMetadata)) {
      continue;
    }
    // "one or more <objects>" fires once per simultaneous event, not per object.
    if (isOneOrMoreIRBatchDuplicate('counter_removed', findBattlefieldPermanentById(ctx, String(trigger.permanentId || '')), [trigger.effect, (trigger as any).description, (trigger as any).oracleClause], ['counter_removed'])) {
      continue;
    }

    const triggerId = uid('trigger');
    const sourcePermanentSnapshot = snapshotPermanentForCounterTrigger(findBattlefieldPermanentById(ctx, trigger.permanentId));
    const stackItem = {
      id: triggerId,
      type: 'triggered_ability',
      controller: trigger.controllerId,
      source: trigger.permanentId,
      permanentId: trigger.permanentId,
      sourceName: trigger.cardName,
      description: effect,
      effect,
      ...targetMetadata,
      ...(sourcePermanentSnapshot?.card ? { card: sourcePermanentSnapshot.card } : null),
      ...(sourcePermanentSnapshot ? { sourcePermanentSnapshot } : null),
      triggerType: trigger.triggerType,
      mandatory: trigger.mandatory !== false,
      triggeringPermanent: targetPermanentId,
      effectData: {
        targetPermanentId,
        targetPermanentName: String(targetPermanent?.card?.name || 'Permanent'),
        targetPermanentController: String(targetPermanent?.controller || ''),
        targetPermanentTypeLine: String(targetPermanent?.card?.type_line || ''),
        countersRemoved: trigger.countersRemoved,
        counterType: trigger.removedCounterType,
      },
    } as any;

    stateAny.stack.push(stackItem);
    queued.push(stackItem);

    if (gameId && gameId !== 'unknown') {
      try {
        appendEvent(gameId, Number((ctx as any).seq?.value ?? (ctx as any).seq ?? 0), 'pushTriggeredAbility', {
          triggerId,
          sourceId: trigger.permanentId,
          permanentId: trigger.permanentId,
          sourceName: trigger.cardName,
          controllerId: trigger.controllerId,
          description: effect,
          triggerType: trigger.triggerType,
          effect,
          ...targetMetadata,
          mandatory: trigger.mandatory !== false,
          triggeringPermanent: targetPermanentId,
          ...(sourcePermanentSnapshot?.card ? { card: sourcePermanentSnapshot.card } : null),
          ...(sourcePermanentSnapshot ? { sourcePermanentSnapshot } : null),
          effectData: stackItem.effectData,
        });
      } catch (err) {
        debugWarn(1, '[counterTrigger] Failed to persist generic counter-removed trigger:', err);
      }
    }
  }

  return queued;
}