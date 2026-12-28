/**
 * Origin parent: oracleIRExecutorDamageExtendedTargetFallback.ts (deal_damage tail fallback).
 * Cluster: mass / compound deal_damage recipients that the simple battlefield selector parser misses:
 * - "each creature blocking it", "each creature it blocked this combat", "each of those creatures"
 * - generic mass creature selectors via resolveMassBattlefieldSelector (colors, "other", subtype teams)
 * - compound lists: "each attacking creature and each blocking creature",
 *   "each opponent and each battle they protect", "each opponent and 1 damage to each creature your opponents control"
 * - "each opponent who didn't ... this way" / "each player who sacrificed a Plains this way"
 *   (bound by selectorContext.playersWhoDidThisWay)
 * - trailing "and you gain N life"
 * - Chandra's Fury: chosen player or planeswalker, then 1 to each creature that controller controls
 * - Firespout: nonflyers if red was spent, flyers if green was spent
 * Public entry: tryApplyMassDamageRecipients. Damage per recipient is delegated to the caller's
 * applyBoundTarget so prevention, replacement, and lifelink stay in one place.
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type {
  ApplyBoundDamageTarget,
  DamageTargetFallbackResult,
} from './oracleIRExecutorDamageExtendedTargetFallback';
import { resolveCreatureTargetIds } from './oracleIRExecutorCreatureStepUtils';
import { resolveMassBattlefieldSelector } from './oracleIRExecutorMassBattlefieldSelectorResolver';
import { adjustLife, countControlledLands, resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { permanentDealtDamageThisTurn } from './oracleIRExecutorMoveZonePermanentSelectors';
import { isExecutorCreature } from './oracleIRExecutorPermanentUtils';
import { getContextSourceObject } from './oracleIRExecutorContextRefUtils';
import { getAmountOfSpecificManaSymbolSpent } from './oracleIRExecutorManaUtils';

type DealDamageStep = Extract<OracleEffectStep, { kind: 'deal_damage' }>;

type Recipients = { readonly playerIds: string[]; readonly permanentIds: string[] };

const BLOCK_OR_ANTECEDENT_RE =
  /^(?:each creature (?:it|this creature|~) blocked this combat|each creature blocking (?:it|this creature)|(?:each of )?those creatures)$/;

/**
 * Permanents sacrificed by the preceding sacrifice step: the runtime list when present, otherwise the
 * sacrifice snapshots in the step ledger (live trigger execution keeps them only there).
 */
function sacrificedPermanentsThisWay(ctx: OracleIRExecutionContext): any[] {
  const runtime = Array.isArray((ctx as any).lastSacrificedPermanents) ? ((ctx as any).lastSacrificedPermanents as any[]) : [];
  if (runtime.length > 0) return runtime;
  const ledger = (ctx as any).stepLedger;
  const kinds = (ctx as any).appliedStepKinds;
  if (!(ledger instanceof Map) || !(kinds instanceof Map)) return [];
  const before = Number((ctx as any).currentStepIndex);
  const limit = Number.isFinite(before) ? before : Number.MAX_SAFE_INTEGER;
  for (let index = limit - 1; index >= 0; index -= 1) {
    if (String(kinds.get(index) || '') !== 'sacrifice') continue;
    const snaps = ledger.get(index);
    return Array.isArray(snaps) ? snaps : [];
  }
  return [];
}

function playerIdSet(state: GameState): Set<string> {
  return new Set(((state.players || []) as any[]).map((player) => String(player?.id || '').trim()).filter(Boolean));
}

function resolveRecipientPart(
  state: GameState,
  partText: string,
  ctx: OracleIRExecutionContext
): Recipients | null {
  const text = partText.replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  if (!text) return null;
  const opponentIds = resolvePlayers(state, { kind: 'each_opponent' }, ctx).map((id) => String(id));

  if (text === 'each opponent' || text === 'each of your opponents') {
    return { playerIds: opponentIds, permanentIds: [] };
  }
  if (text === 'each other player') {
    const controllerId = String(ctx.controllerId || '').trim();
    return { playerIds: [...playerIdSet(state)].filter((id) => id !== controllerId), permanentIds: [] };
  }
  if (text === 'each player whose coin comes up tails') {
    const flips = (ctx as any).lastCoinFlipsByPlayer || (state as any).lastCoinFlipsByPlayer || {};
    return {
      playerIds: resolvePlayers(state, { kind: 'each_player' }, ctx)
        .map((id) => String(id))
        .filter((playerId) => String(flips[playerId] || '').toLowerCase() === 'tails'),
      permanentIds: [],
    };
  }
  // Disorder: "each player who controls a white creature"
  const whoControls = text.match(/^each player who controls (?:an?|one or more) (.+)$/);
  if (whoControls) {
    const matching = resolveMassBattlefieldSelector(state, `each ${whoControls[1]}`, ctx);
    if (!matching) return null;
    const controllers = new Set(matching.map((perm: any) => String(perm?.controller || '').trim()).filter(Boolean));
    return { playerIds: [...playerIdSet(state)].filter((id) => controllers.has(id)), permanentIds: [] };
  }

  const whoDid = Array.isArray((ctx.selectorContext as any)?.playersWhoDidThisWay)
    ? ((ctx.selectorContext as any).playersWhoDidThisWay as PlayerID[]).map((id) => String(id))
    : [];
  if (/^each opponent who (?:didn't|did not) .+ this way$/.test(text)) {
    return { playerIds: opponentIds.filter((id) => !whoDid.includes(id)), permanentIds: [] };
  }
  if (/^each (?:opponent|player) who (?!didn't|did not).+ this way$/.test(text)) {
    const pool = text.startsWith('each opponent') ? opponentIds : [...playerIdSet(state)];
    // "each player who sacrificed a Plains this way" (Desolation): when no explicit playersWhoDidThisWay binding
    // exists, the players are the controllers of the permanents of that subtype the preceding sacrifice removed.
    const sacrificedSubtype = text.match(/^each (?:opponent|player) who sacrificed an? ([a-z'-]+) this way$/);
    const sacrificed = sacrificedPermanentsThisWay(ctx);
    if (whoDid.length === 0 && sacrificedSubtype && sacrificed.length > 0) {
      const subtype = String(sacrificedSubtype[1] || '').toLowerCase();
      const controllers = sacrificed
        .filter((perm) => new RegExp('\\b' + subtype + '\\b').test(String(perm?.typeLine || perm?.type_line || perm?.card?.type_line || '').toLowerCase()))
        .map((perm) => String(perm?.controller || perm?.controllerId || perm?.owner || '').trim())
        .filter(Boolean);
      return { playerIds: pool.filter((id) => controllers.includes(id)), permanentIds: [] };
    }
    return { playerIds: pool.filter((id) => whoDid.includes(id)), permanentIds: [] };
  }

  if (/^each battle (?:they|that player|each opponent) protects?$/.test(text)) {
    const opponentSet = new Set(opponentIds);
    const permanentIds = ((state.battlefield || []) as any[])
      .filter((perm) => /\bbattle\b/.test(String(perm?.type_line || perm?.card?.type_line || '').toLowerCase()))
      .filter((perm) => opponentSet.has(String(perm?.protectorId || perm?.protector || perm?.defendingPlayerId || '').trim()))
      .map((perm) => String(perm?.id || '').trim())
      .filter(Boolean);
    return { playerIds: [], permanentIds };
  }

  if (text === 'each creature dealt damage this turn' || text === 'each creature that was dealt damage this turn') {
    const permanentIds = ((state.battlefield || []) as any[])
      .filter((perm) => isExecutorCreature(perm) && permanentDealtDamageThisTurn(perm))
      .map((perm) => String(perm?.id || '').trim())
      .filter(Boolean);
    return { playerIds: [], permanentIds };
  }

  const creatureIds = resolveCreatureTargetIds(state, { kind: 'raw', text: partText } as any, ctx);
  if (creatureIds.length > 0) return { playerIds: [], permanentIds: creatureIds };
  const thoseMatch = text.match(/^each of (?:those|the chosen) (creatures?|permanents?)$/);
  if (thoseMatch) {
    const wantsCreature = /^creatures?$/.test(String(thoseMatch[1] || ''));
    const candidateIds = [
      ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
      ...(Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds) ? ctx.lastAntecedentBattlefieldPermanentIds : []),
      ...(Array.isArray(ctx.lastMovedBattlefieldPermanentIds) ? ctx.lastMovedBattlefieldPermanentIds : []),
      ctx.targetCreatureId,
      ctx.targetPermanentId,
      ctx.selectorContext?.targetCreatureId,
      ctx.selectorContext?.targetPermanentId,
    ]
      .map((id) => String(id || '').trim())
      .filter(Boolean);
    const wantedSet = new Set(candidateIds);
    const permanentIds = ((state.battlefield || []) as any[])
      .filter((perm) => wantedSet.has(String(perm?.id || '').trim()))
      .filter((perm) => !wantsCreature || isExecutorCreature(perm))
      .map((perm) => String(perm?.id || '').trim())
      .filter(Boolean);
    return { playerIds: [], permanentIds };
  }
  if (BLOCK_OR_ANTECEDENT_RE.test(text)) return { playerIds: [], permanentIds: [] };
  const mass = resolveMassBattlefieldSelector(state, partText, ctx);
  if (mass) {
    return { playerIds: [], permanentIds: mass.map((perm: any) => String(perm?.id || '').trim()).filter(Boolean) };
  }
  return null;
}

/**
 * "target player and each creature that player controls" / "target player and each creature and planeswalker they
 * control" (Chandra, Flame's Fury; Chandra, Bold Pyromancer): the chosen player plus their permanents of the listed
 * card types.
 */
function resolveTargetPlayerAndTheirPermanents(
  state: GameState,
  targetText: string,
  ctx: OracleIRExecutionContext
): Recipients | null {
  const match = targetText
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .match(/^target (?:player|opponent) and each ([a-z]+(?:(?:,| and| or)+ (?:each )?[a-z]+)*) (?:that player|they) controls?$/);
  if (!match) return null;
  const typeWords = String(match[1]).split(/,|\band\b|\bor\b|\beach\b/).map((w) => w.trim()).filter(Boolean);
  const known = new Set(['creature', 'planeswalker', 'artifact', 'enchantment', 'land', 'battle', 'permanent']);
  if (typeWords.length === 0 || typeWords.some((w) => !known.has(w))) return null;
  const playerId = String(ctx.targetPlayerId || (ctx.selectorContext as any)?.targetPlayerId || '').trim();
  if (!playerId || !playerIdSet(state).has(playerId)) return null;
  const permanentIds = ((state.battlefield || []) as any[])
    .filter((perm) => String(perm?.controller || '').trim() === playerId)
    .filter((perm) => {
      const typeLine = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
      return typeWords.some((w) => w === 'permanent' || new RegExp('\\b' + w + '\\b').test(typeLine));
    })
    .map((perm) => String(perm?.id || '').trim())
    .filter(Boolean);
  return { playerIds: [playerId], permanentIds };
}

export function tryApplyForEachPlayerAndTheirCreaturesDamage(args: {
  readonly state: GameState;
  readonly step: DealDamageStep;
  readonly ctx: OracleIRExecutionContext;
  readonly applyBoundTarget: ApplyBoundDamageTarget;
}): DamageTargetFallbackResult | null {
  if ((args.step.target as { kind?: string })?.kind !== 'raw') return null;
  const targetText = String((args.step.target as { text?: string }).text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (targetText !== 'that player and each creature that player controls') return null;
  if (!/^for each player,/i.test(String(args.step.raw || ''))) return null;

  const players = ((args.state.players || []) as any[])
    .map((player) => String(player?.id || '').trim())
    .filter(Boolean);
  let workingState = args.state;
  const log: string[] = [];
  const damagedIds: string[] = [];
  let total = 0;
  let excess = 0;
  const damageOne = (id: string, isPlayer: boolean, amount: number): boolean => {
    const result = args.applyBoundTarget(
      workingState,
      { ...args.step, target: { kind: 'raw', text: 'any target' }, amount: { kind: 'number', value: amount } } as DealDamageStep,
      {
        ...args.ctx,
        selectorContext: {
          ...(args.ctx.selectorContext || {}),
          targetPlayerId: isPlayer ? id : undefined,
          targetPermanentId: isPlayer ? undefined : id,
        },
        targetPlayerId: isPlayer ? (id as PlayerID) : undefined,
        targetPermanentId: isPlayer ? undefined : id,
      },
    );
    if (!result.applied || !result.state) return false;
    workingState = result.state;
    log.push(...(result.log || []));
    total += Number(result.count) || 0;
    excess += Number(result.excessDamageDealtThisWay) || 0;
    damagedIds.push(...(result.lastDamagedBattlefieldPermanentIds || []));
    return true;
  };

  for (const playerId of players) {
    const creatures = ((workingState.battlefield || []) as any[]).filter((perm) => {
      if (String(perm?.controller || '') !== playerId) return false;
      return String(perm?.card?.type_line || perm?.type_line || '').toLowerCase().includes('creature');
    });
    if (!damageOne(playerId, true, creatures.length)) return null;
    for (const creature of creatures) {
      const id = String(creature?.id || '').trim();
      if (id && !damageOne(id, false, creatures.length)) return null;
    }
  }

  return {
    applied: true,
    state: workingState,
    log,
    count: total,
    excessDamageDealtThisWay: excess,
    ...(damagedIds.length > 0 ? { lastDamagedBattlefieldPermanentIds: damagedIds } : {}),
  };
}

function boundDamageCtx(ctx: OracleIRExecutionContext, id: string, isPlayer: boolean): OracleIRExecutionContext {
  return {
    ...ctx,
    selectorContext: {
      ...(ctx.selectorContext || {}),
      chosenObjectIds: undefined,
      targetPlayerId: isPlayer ? id : undefined,
      targetPermanentId: isPlayer ? undefined : id,
    },
    targetPlayerId: isPlayer ? id : undefined,
    targetPermanentId: isPlayer ? undefined : id,
  } as OracleIRExecutionContext;
}

function applySplitDamage(
  args: {
    readonly state: GameState;
    readonly step: DealDamageStep;
    readonly ctx: OracleIRExecutionContext;
    readonly applyBoundTarget: ApplyBoundDamageTarget;
  },
  hits: readonly { readonly id: string; readonly isPlayer: boolean; readonly amount: number }[],
): DamageTargetFallbackResult {
  let workingState = args.state;
  const log: string[] = [];
  const damagedIds: string[] = [];
  let total = 0;
  let excess = 0;
  for (const hit of hits) {
    if (!hit.id || hit.amount <= 0) continue;
    const result = args.applyBoundTarget(
      workingState,
      {
        ...args.step,
        target: { kind: 'raw', text: 'any target' },
        amount: { kind: 'number', value: hit.amount },
      } as DealDamageStep,
      boundDamageCtx(args.ctx, hit.id, hit.isPlayer),
    );
    if (!result.applied || !result.state) continue;
    workingState = result.state;
    log.push(...(result.log || []));
    total += Number(result.count) || 0;
    excess += Number(result.excessDamageDealtThisWay) || 0;
    damagedIds.push(...(result.lastDamagedBattlefieldPermanentIds || []));
  }
  return {
    applied: true,
    state: workingState,
    log,
    count: total,
    excessDamageDealtThisWay: excess,
    ...(damagedIds.length > 0 ? { lastDamagedBattlefieldPermanentIds: damagedIds } : {}),
  };
}

/** Chandra's Fury: 4 to the chosen player or planeswalker, then 1 to each creature that player controls. */
function tryApplyTargetThenTheirCreaturesSplitDamage(
  args: {
    readonly state: GameState;
    readonly step: DealDamageStep;
    readonly ctx: OracleIRExecutionContext;
    readonly amount: number | null;
    readonly applyBoundTarget: ApplyBoundDamageTarget;
  },
  targetText: string,
): DamageTargetFallbackResult | null {
  const match = targetText.toLowerCase().match(
    /^target player or planeswalker and (\d+) damage to each creature that player or that planeswalker's controller controls$/,
  );
  if (!match || args.amount === null) return null;
  const splash = Number(match[1]);
  const playerId = String(args.ctx.targetPlayerId || (args.ctx.selectorContext as any)?.targetPlayerId || '').trim();
  const permanentId = String(args.ctx.targetPermanentId || (args.ctx.selectorContext as any)?.targetPermanentId || '').trim();
  const walker = permanentId
    ? ((args.state.battlefield || []) as any[]).find((perm) => String(perm?.id || '') === permanentId)
    : null;
  const walkerIsPlaneswalker = walker && /\bplaneswalker\b/i.test(String(walker?.card?.type_line || walker?.type_line || ''));
  const controllerId = walkerIsPlaneswalker
    ? String(walker.controller || '').trim()
    : playerId;
  if (!controllerId) return null;
  const hits: { id: string; isPlayer: boolean; amount: number }[] = [];
  if (walkerIsPlaneswalker) hits.push({ id: permanentId, isPlayer: false, amount: args.amount });
  else if (playerIdSet(args.state).has(playerId)) hits.push({ id: playerId, isPlayer: true, amount: args.amount });
  else return null;
  for (const perm of (args.state.battlefield || []) as any[]) {
    if (!isExecutorCreature(perm)) continue;
    if (String(perm?.controller || '').trim() !== controllerId) continue;
    hits.push({ id: String(perm.id || '').trim(), isPlayer: false, amount: splash });
  }
  return applySplitDamage(args, hits);
}

function permanentHasFlying(perm: any): boolean {
  const lists = [perm?.keywords, perm?.card?.keywords, perm?.grantedKeywords];
  if (lists.some((list) => Array.isArray(list) && list.some((entry: unknown) => String(entry || '').toLowerCase() === 'flying'))) {
    return true;
  }
  return /\bflying\b/i.test(String(perm?.oracle_text || perm?.card?.oracle_text || ''));
}

function colorWasSpent(state: GameState, ctx: OracleIRExecutionContext, symbol: string): boolean {
  const colors = Array.isArray(ctx.sourceManaColorsSpent) ? ctx.sourceManaColorsSpent : [];
  const letter = symbol.toUpperCase();
  if (colors.some((entry) => String(entry || '').toUpperCase().includes(letter) || String(entry || '').toLowerCase() === ({ R: 'red', G: 'green' } as Record<string, string>)[letter])) {
    return true;
  }
  const source = getContextSourceObject(ctx, (idRaw) => {
    const stack = Array.isArray((state as any).stack) ? (state as any).stack : [];
    return stack.find((item: any) => String(item?.id || '') === idRaw || String(item?.card?.id || '') === idRaw) || null;
  });
  const spent = getAmountOfSpecificManaSymbolSpent(source, letter);
  return spent !== null && spent > 0;
}

/** Firespout: 3 to nonflyers if red was spent, and 3 to flyers if green was spent. */
function tryApplyManaSpentFlyingSplitDamage(
  args: {
    readonly state: GameState;
    readonly step: DealDamageStep;
    readonly ctx: OracleIRExecutionContext;
    readonly amount: number | null;
    readonly applyBoundTarget: ApplyBoundDamageTarget;
  },
  targetText: string,
): DamageTargetFallbackResult | null {
  const match = targetText.toLowerCase().match(
    /^each creature without flying if \{([wubrg])\} was spent to cast this spell and (\d+) damage to each creature with flying if \{([wubrg])\} was spent to cast this spell$/,
  );
  if (!match) return null;
  const groundAmount = args.amount ?? 0;
  const flyAmount = Number(match[2]);
  const hits: { id: string; isPlayer: boolean; amount: number }[] = [];
  const hitGround = colorWasSpent(args.state, args.ctx, match[1]);
  const hitFlyers = colorWasSpent(args.state, args.ctx, match[3]);
  for (const perm of (args.state.battlefield || []) as any[]) {
    if (!isExecutorCreature(perm)) continue;
    const id = String(perm?.id || '').trim();
    if (!id) continue;
    if (permanentHasFlying(perm)) {
      if (hitFlyers) hits.push({ id, isPlayer: false, amount: flyAmount });
    } else if (hitGround) {
      hits.push({ id, isPlayer: false, amount: groundAmount });
    }
  }
  return applySplitDamage(args, hits);
}

export function tryApplyMassDamageRecipients(args: {
  readonly state: GameState;
  readonly step: DealDamageStep;
  readonly ctx: OracleIRExecutionContext;
  readonly amount: number | null;
  readonly applyBoundTarget: ApplyBoundDamageTarget;
}): DamageTargetFallbackResult | null {
  const { state, step, ctx, applyBoundTarget } = args;
  if ((step.target as any)?.kind !== 'raw') return null;
  let targetText = String((step.target as any).text || '').replace(/\s+/g, ' ').trim();
  if (!targetText) return null;
  const chandra = tryApplyTargetThenTheirCreaturesSplitDamage(args, targetText);
  if (chandra) return chandra;
  const firespout = tryApplyManaSpentFlyingSplitDamage(args, targetText);
  if (firespout) return firespout;
  const targetPlayerAndTheirs = resolveTargetPlayerAndTheirPermanents(state, targetText, ctx);
  if (!targetPlayerAndTheirs && /\btarget\b/i.test(targetText)) return null;

  // Spiteful Repossession: each opponent with more lands takes damage equal to the difference.
  if (/^each opponent who controls more lands than you$/i.test(targetText)) {
    const controllerId = String(ctx.controllerId || '').trim();
    const yourLands = countControlledLands(state, controllerId);
    const opponents = resolvePlayers(state, { kind: 'each_opponent' }, ctx).map((id) => String(id));
    let workingState = state;
    const log: string[] = [];
    let total = 0;
    let excess = 0;
    for (const opponentId of opponents) {
      const difference = countControlledLands(state, opponentId) - yourLands;
      if (difference <= 0) continue;
      const boundCtx = {
        ...ctx,
        selectorContext: {
          ...(ctx.selectorContext || {}),
          chosenObjectIds: undefined,
          targetPlayerId: opponentId,
          targetPermanentId: undefined,
        },
        targetPlayerId: opponentId,
        targetPermanentId: undefined,
      } as OracleIRExecutionContext;
      const result = applyBoundTarget(
        workingState,
        {
          ...step,
          target: { kind: 'raw', text: 'any target' },
          amount: { kind: 'number', value: difference },
        } as DealDamageStep,
        boundCtx,
      );
      if (!result.applied || !result.state) continue;
      workingState = result.state;
      log.push(...(result.log || []));
      total += Number(result.count) || 0;
      excess += Number(result.excessDamageDealtThisWay) || 0;
    }
    if (opponents.length > 0 && total === 0 && log.length === 0) {
      log.push(`No opponents control more lands than you: ${step.raw}`);
    }
    return {
      applied: true,
      state: workingState,
      log,
      count: total,
      excessDamageDealtThisWay: excess,
    };
  }

  let lifeGain = 0;
  const gainMatch = targetText.match(/^(.*?)\s+and you gain (\d+) life$/i);
  if (gainMatch && !targetPlayerAndTheirs) {
    lifeGain = Number(gainMatch[2]);
    targetText = String(gainMatch[1]).trim();
  }

  // "each opponent and 1 damage to each creature your opponents control" / "... and each battle they protect"
  const parts = targetText
    .split(/\s+and\s+(?:(?:\d+|x|that much) damage to\s+)?(?=each\b)/i)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const playerIds: string[] = [...(targetPlayerAndTheirs?.playerIds || [])];
  const permanentIds: string[] = [...(targetPlayerAndTheirs?.permanentIds || [])];
  for (const part of targetPlayerAndTheirs ? [] : parts) {
    const recipients = resolveRecipientPart(state, part, ctx);
    if (!recipients) return null;
    playerIds.push(...recipients.playerIds);
    permanentIds.push(...recipients.permanentIds);
  }

  let workingState = state;
  const log: string[] = [];
  const damagedIds: string[] = [];
  let total = 0;
  let excess = 0;
  const damageOne = (id: string, isPlayer: boolean): void => {
    const boundCtx = {
      ...ctx,
      selectorContext: {
        ...(ctx.selectorContext || {}),
        chosenObjectIds: undefined,
        targetPlayerId: isPlayer ? id : undefined,
        targetPermanentId: isPlayer ? undefined : id,
      },
      targetPlayerId: isPlayer ? id : undefined,
      targetPermanentId: isPlayer ? undefined : id,
    } as OracleIRExecutionContext;
    const result = applyBoundTarget(
      workingState,
      {
        ...step,
        target: { kind: 'raw', text: 'any target' },
        ...(args.amount !== null ? { amount: { kind: 'number', value: args.amount } } : {}),
      } as DealDamageStep,
      boundCtx
    );
    if (!result.applied || !result.state) return;
    workingState = result.state;
    log.push(...(result.log || []));
    total += Number(result.count) || 0;
    excess += Number(result.excessDamageDealtThisWay) || 0;
    damagedIds.push(...(result.lastDamagedBattlefieldPermanentIds || []));
  };

  for (const id of new Set(playerIds)) damageOne(id, true);
  for (const id of new Set(permanentIds)) damageOne(id, false);

  const controllerId = String(ctx.controllerId || '').trim();
  if (lifeGain > 0 && controllerId) {
    const gained = adjustLife(workingState, controllerId as PlayerID, lifeGain);
    workingState = gained.state;
    log.push(...gained.log);
  }
  if (playerIds.length === 0 && permanentIds.length === 0 && lifeGain === 0) {
    log.push(`No recipients for mass damage: ${step.raw}`);
  }

  return {
    applied: true,
    state: workingState,
    log,
    count: total,
    excessDamageDealtThisWay: excess,
    ...(damagedIds.length > 0 ? { lastDamagedBattlefieldPermanentIds: damagedIds } : {}),
  };
}
