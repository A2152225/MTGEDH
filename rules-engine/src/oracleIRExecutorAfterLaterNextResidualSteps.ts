/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoop.ts
 * Cluster: leftover after-later-next residual executions — instead-damage/prevent
 *   riders, vote/chroma/pendant leftovers, proliferate/scry counts, incubate,
 *   discover, empower Jace, and leftover condition predicates.
 * Public: tryApplyAfterLaterNextResidualStep, evaluateAfterLaterNextCondition
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { applyDealDamageStep, applyPreventDamageStep } from './oracleIRExecutorDamageStepHandlers';
import { applyMillStep } from './oracleIRExecutorPlayerMillPutOnBottomSteps';
import { applyAddManaStep } from './oracleIRExecutorPlayerAddManaStep';
import { applyProliferateStep } from './oracleIRExecutorKeywordStepHandlers';
import { applyScryStep } from './oracleIRExecutorPlayerScryVoteClashSteps';
import { applyCreateTokenStep } from './oracleIRExecutorTokenStepHandlers';
import { applyAddCounterStep } from './oracleIRExecutorBattlefieldStepHandlers';
import { applyTapOrUntapStep } from './oracleIRExecutorBattlefieldTapUntapSteps';
import { performCoinFlip } from './coinFlip';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';

export type AfterLaterNextStepResult = {
  readonly applied: boolean;
  readonly state?: GameState;
  readonly log?: readonly string[];
  readonly message?: string;
  readonly reason?: string;
  readonly lastMovedCards?: readonly any[];
  readonly lastMilledCards?: readonly any[];
  readonly createdTokenIds?: readonly string[];
};

function rawOf(step: OracleEffectStep): string {
  return String((step as { raw?: unknown }).raw || '')
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[.]+$/g, '')
    .trim();
}

function cardId(card: any): string {
  return String(card?.id || card?.card?.id || '').trim();
}

function typeLineOf(card: any): string {
  return String(card?.type_line || card?.card?.type_line || card?.typeLine || '').toLowerCase();
}

function colorsOf(card: any): string[] {
  const colors = Array.isArray(card?.colors) ? card.colors : Array.isArray(card?.card?.colors) ? card.card.colors : [];
  if (colors.length > 0) return colors.map((color: unknown) => String(color || '').toUpperCase());
  const mana = String(card?.mana_cost || card?.card?.mana_cost || '');
  return ['W', 'U', 'B', 'R', 'G'].filter((color) => mana.includes(`{${color}}`));
}

function manaValueOf(card: any): number {
  const raw = card?.cmc ?? card?.manaValue ?? card?.card?.cmc ?? card?.card?.manaValue;
  if (Number.isFinite(Number(raw))) return Number(raw);
  const mana = String(card?.mana_cost || card?.card?.mana_cost || '');
  return [...mana.matchAll(/\{([^}]+)\}/g)].reduce((sum, match) => {
    const token = String(match[1] || '');
    if (/^\d+$/.test(token)) return sum + Number(token);
    return sum + 1;
  }, 0);
}

function applied(state: GameState, log: readonly string[], extra: Partial<AfterLaterNextStepResult> = {}): AfterLaterNextStepResult {
  return { applied: true, state, log, ...extra };
}

function failure(result: { applied?: boolean; message?: string; reason?: string }): AfterLaterNextStepResult {
  return { applied: false, message: result.message, reason: result.reason };
}

function controllerPermanents(state: GameState, controllerId: string): any[] {
  return ((state.battlefield || []) as any[]).filter((perm) => String(perm?.controller || '') === controllerId);
}

function targetPermanent(state: GameState, ctx: OracleIRExecutionContext): any {
  const targetId = String(ctx.targetPermanentId || ctx.targetCreatureId || (ctx as any).selectorContext?.targetPermanentId || '');
  return ((state.battlefield || []) as any[]).find((perm) => String(perm?.id || '') === targetId);
}

function lastMovedCards(ctx: OracleIRExecutionContext): any[] {
  return Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : [];
}

function lastDiscardedCards(ctx: OracleIRExecutionContext): any[] {
  return Array.isArray((ctx as any).lastDiscardedCards) ? (ctx as any).lastDiscardedCards : [];
}

function lastRevealedCards(ctx: OracleIRExecutionContext): any[] {
  return Array.isArray((ctx as any).lastRevealedCards) ? (ctx as any).lastRevealedCards : [];
}

function lastMilledCards(ctx: OracleIRExecutionContext): any[] {
  return Array.isArray((ctx as any).lastMilledCards) ? (ctx as any).lastMilledCards : [];
}

function excessDamage(ctx: OracleIRExecutionContext): number {
  return Math.max(0, Number((ctx as any).lastExcessDamageDealtThisWay ?? (ctx as any).referenceAmount ?? 0) || 0);
}

function dieResult(state: GameState, ctx: OracleIRExecutionContext): number {
  const rolls = Array.isArray((ctx as any).lastDieRolls) ? (ctx as any).lastDieRolls : [];
  if (rolls.length > 0) return Number(rolls[rolls.length - 1]) || 0;
  return Number((state as any).lastDieRoll ?? (ctx as any).lastDieRoll ?? (ctx as any).referenceAmount ?? 0) || 0;
}

function additionalCostPaid(ctx: OracleIRExecutionContext): boolean {
  return Boolean((ctx as any).additionalCostPaid || (ctx as any).kickerPaid || (ctx as any).optionalAdditionalCostPaid);
}

export function evaluateAfterLaterNextCondition(
  step: Extract<OracleEffectStep, { kind: 'conditional' }>,
  state: GameState,
  controllerId: string,
  ctx: OracleIRExecutionContext,
): boolean | null {
  const raw = String(step.condition?.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  if (raw === 'that permanent was a liliana planeswalker') {
    const target = targetPermanent(state, ctx) || lastMovedCards(ctx)[0];
    return /liliana/i.test(String(target?.card?.name || target?.name || ''))
      && /planeswalker/i.test(typeLineOf(target?.card || target));
  }
  if (raw === 'a player is dealt damage this way') {
    return Boolean((ctx as any).lastDamagedPlayerId || (ctx as any).targetPlayerId);
  }
  if (raw === 'cards with at least six different mana values are revealed this way') {
    const values = new Set(lastRevealedCards(ctx).map((card) => manaValueOf(card)));
    return values.size >= 6;
  }
  if (raw === 'you put fewer than two lands onto the battlefield this way') {
    return lastMovedCards(ctx).filter((card) => /\bland\b/.test(typeLineOf(card))).length < 2;
  }
  if (raw === 'the die result is 3 or less') return dieResult(state, ctx) > 0 && dieResult(state, ctx) <= 3;
  if (raw === 'they do') return Boolean((ctx as any).lastOptionalPaid || (ctx as any).unlessPaid);
  if (raw === 'excess damage was dealt this way' || raw === 'excess damage was dealt to that permanent this way') {
    return excessDamage(ctx) > 0;
  }
  if (raw === "it's a saga") return /saga/i.test(typeLineOf(lastMovedCards(ctx)[0] || targetPermanent(state, ctx)));
  if (raw === "it's an equipment") return /equipment/i.test(typeLineOf(targetPermanent(state, ctx)));
  if (raw === "the revealed card doesn't have the chosen name") {
    const chosen = String((ctx as any).chosenCardName || (ctx as any).lastChosenName || '').toLowerCase();
    const revealed = lastRevealedCards(ctx)[0];
    return Boolean(revealed) && String(revealed?.name || '').toLowerCase() !== chosen;
  }
  if (raw === "that spell's mana value was 2 or less") {
    return manaValueOf((ctx as any).lastCounteredSpell || (ctx as any).targetSpell || {}) <= 2;
  }
  if (raw === "you've completed a dungeon") {
    return Boolean((state as any).completedDungeon?.[controllerId] || (ctx as any).completedDungeon);
  }
  if (raw === 'x is 6 or more') return Number(ctx.xValue) >= 6;
  if (raw === "he's attacking" || raw === 'this creature is a scout' || raw === 'this permanent is a citizen') {
    const source = ((state.battlefield || []) as any[]).find((perm) => String(perm?.id || '') === String(ctx.sourceId || ''));
    if (raw === "he's attacking") return Boolean(source?.attacking);
    const types = `${typeLineOf(source?.card || source)} ${String(source?.card?.name || '')}`.toLowerCase();
    if (raw === 'this creature is a scout') return /\bscout\b/.test(types);
    return /\bcitizen\b/.test(types);
  }
  if (raw === "they don't") return !Boolean((ctx as any).lastOptionalPaid || (ctx as any).unlessPaid);
  if (raw === 'both targets are still legal as this ability resolves') return true;
  if (raw === "the difference between your life total and target player's life total is 5 or less") {
    const targetId = String(ctx.targetPlayerId || (ctx as any).selectorContext?.targetPlayerId || '');
    const yours = Number((state as any).life?.[controllerId] ?? 0);
    const theirs = Number((state as any).life?.[targetId] ?? 0);
    return Math.abs(yours - theirs) <= 5;
  }
  if (raw === 'an ability of an artifact, creature, or planeswalker is countered this way') {
    return Boolean((ctx as any).lastCounteredAbility);
  }
  if (raw === "it's blocking") {
    const target = targetPermanent(state, ctx);
    return Boolean(target?.blocking);
  }
  if (raw === 'you gain control of a creature this way') return lastMovedCards(ctx).length > 0 || Boolean(ctx.targetCreatureId);
  if (raw === "it's a creature card") {
    const exiled = Array.isArray((ctx as any).lastExiledCards) ? (ctx as any).lastExiledCards[0] : lastMovedCards(ctx)[0];
    return /creature/i.test(typeLineOf(exiled));
  }
  if (raw === 'there are no omen counters on this enchantment') {
    const source = ((state.battlefield || []) as any[]).find((perm) => String(perm?.id || '') === String(ctx.sourceId || ''));
    return Number(source?.counters?.omen || source?.omen || 0) <= 0;
  }
  if (raw === 'the coin comes up heads' || raw === 'the coin comes up tails') {
    const won = Boolean((ctx as any).lastCoinWon ?? (state as any).lastCoinWon);
    return raw.endsWith('heads') ? won : !won;
  }
  if (raw === 'you have nine or more cards in hand') {
    const player = (state.players || []).find((entry) => String(entry?.id || '') === controllerId) as any;
    return readPlayerZoneCards(state, controllerId as PlayerID, player, 'hand').length >= 9;
  }
  if (raw === 'you control ten or more creatures') {
    return controllerPermanents(state, controllerId).filter((perm) => /creature/i.test(typeLineOf(perm?.card || perm))).length >= 10;
  }
  if (raw === 'you control ten or more lands') {
    return controllerPermanents(state, controllerId).filter((perm) => /land/i.test(typeLineOf(perm?.card || perm))).length >= 10;
  }
  if (raw === 'you have seven or more land cards in your hand') {
    const player = (state.players || []).find((entry) => String(entry?.id || '') === controllerId) as any;
    return readPlayerZoneCards(state, controllerId as PlayerID, player, 'hand').filter((card) => /land/i.test(typeLineOf(card))).length >= 7;
  }
  if (raw === 'no cards are in that graveyard') {
    const targetId = String(ctx.targetPlayerId || (ctx as any).selectorContext?.targetPlayerId || '');
    const player = (state.players || []).find((entry) => String(entry?.id || '') === targetId) as any;
    return readPlayerZoneCards(state, (targetId || controllerId) as PlayerID, player, 'graveyard').length === 0;
  }
  if (raw === 'the first player does') return lastRevealedCards(ctx).some((card) => /creature/i.test(typeLineOf(card)));
  if (raw === 'the gift was promised') return Boolean((ctx as any).giftPromised);
  if (raw === 'the number of permanents is odd' || raw === 'the number of permanents is even') {
    const odd = ((state.battlefield || []) as any[]).length % 2 === 1;
    return raw.endsWith('odd') ? odd : !odd;
  }
  if (raw === 'any of them are suspected' || raw === "it's suspected") {
    if (raw === "it's suspected") return Boolean(targetPermanent(state, ctx)?.suspected);
    return ((state.battlefield || []) as any[]).some((perm) => perm?.suspected);
  }
  return null;
}

function tryApplyInsteadDamage(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'deal_damage') return undefined;
  const raw = rawOf(step);
  let shouldApply = false;
  if (/^if that land is a mountain, this creature deals 2 damage instead$/i.test(raw)) {
    const land = lastMovedCards(ctx)[0] || targetPermanent(state, ctx);
    shouldApply = /mountain/i.test(typeLineOf(land?.card || land));
  } else if (/^if you control a white permanent and a blue permanent, this enchantment deals 3 damage instead$/i.test(raw)) {
    const perms = controllerPermanents(state, String(ctx.controllerId || ''));
    shouldApply = perms.some((perm) => colorsOf(perm?.card || perm).includes('W'))
      && perms.some((perm) => colorsOf(perm?.card || perm).includes('U'));
  } else if (/^if this spell's additional cost was paid, this permanent deals 4 damage instead$/i.test(raw)) {
    shouldApply = additionalCostPaid(ctx);
  } else if (/^if that permanent is green, this permanent deals 6 damage instead$/i.test(raw)) {
    shouldApply = colorsOf(targetPermanent(state, ctx)?.card || targetPermanent(state, ctx)).includes('G');
  } else if (/^if the discarded card was multicolored, this creature deals 4 damage instead$/i.test(raw)) {
    shouldApply = colorsOf(lastDiscardedCards(ctx)[0]).length >= 2;
  } else {
    return undefined;
  }
  if (!shouldApply) return applied(state, [`Skipped instead-damage rider: ${raw}`]);
  const result = applyDealDamageStep(state, step as Extract<OracleEffectStep, { kind: 'deal_damage' }>, ctx, {});
  if (!result.applied) return failure(result as { message?: string; reason?: string });
  return applied(result.state, result.log || []);
}

function tryApplyInsteadPrevent(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'prevent_damage') return undefined;
  const raw = rawOf(step);
  let shouldApply = false;
  if (/^if it's a green creature, prevent the next 2 damage instead$/i.test(raw)) {
    shouldApply = colorsOf(targetPermanent(state, ctx)?.card || targetPermanent(state, ctx)).includes('G');
  } else if (/^if this spell was kicked, prevent the next 4 damage/i.test(raw)
    || /^if this spell was kicked, prevent the next 6 damage this way instead$/i.test(raw)) {
    shouldApply = Boolean((ctx as any).kickerPaid || (ctx as any).wasKicked);
  } else {
    return undefined;
  }
  if (!shouldApply) return applied(state, [`Skipped instead-prevent rider: ${raw}`]);
  const result = applyPreventDamageStep(state, step as Extract<OracleEffectStep, { kind: 'prevent_damage' }>, ctx);
  if (!result.applied) return failure(result as { message?: string; reason?: string });
  return applied(result.state, result.log || []);
}

function tryApplySanityMill(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'mill') return undefined;
  if (!/^for each blue mana symbol in the mana costs of the revealed cards, target opponent mills a card$/i.test(rawOf(step))) {
    return undefined;
  }
  const count = lastRevealedCards(ctx).reduce((sum, card) => {
    const mana = String(card?.mana_cost || card?.card?.mana_cost || '');
    return sum + [...mana.matchAll(/\{U\}/gi)].length;
  }, 0);
  const result = applyMillStep(state, { ...(step as object), amount: { kind: 'number', value: count } } as Extract<OracleEffectStep, { kind: 'mill' }>, ctx);
  if (!result.applied) return failure(result as { message?: string; reason?: string });
  return applied(result.state, result.log || [], { lastMilledCards: (result as any).lastMilledCards });
}

function tryApplyPendantMana(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'add_mana') return undefined;
  if (!/^for each colored mana symbol in the milled card's mana cost, add one mana of that color$/i.test(rawOf(step))) {
    return undefined;
  }
  const milled = lastMilledCards(ctx)[0];
  const mana = String(milled?.mana_cost || milled?.card?.mana_cost || '');
  const symbols = [...mana.matchAll(/\{([WUBRG])\}/gi)].map((match) => `{${String(match[1] || '').toUpperCase()}}`);
  const result = applyAddManaStep(state, {
    ...(step as object),
    mana: symbols.join(''),
    amount: { kind: 'number', value: 1 },
  } as Extract<OracleEffectStep, { kind: 'add_mana' }>, ctx);
  if (!result.applied) return failure(result as { message?: string; reason?: string });
  return applied(result.state, result.log || []);
}

function tryApplyProliferateDifference(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'proliferate') return undefined;
  if (!/^proliferate a number of times equal to the difference$/i.test(rawOf(step))) return undefined;
  const lands = lastMovedCards(ctx).filter((card) => /\bland\b/.test(typeLineOf(card))).length;
  const times = Math.max(0, 2 - lands);
  let nextState = state;
  const log: string[] = [];
  for (let index = 0; index < times; index += 1) {
    const result = applyProliferateStep(nextState, step as Extract<OracleEffectStep, { kind: 'proliferate' }>, ctx);
    if (!result.applied) return failure(result as { message?: string; reason?: string });
    nextState = result.state;
    log.push(...(result.log || []));
  }
  return applied(nextState, log.length > 0 ? log : [`Proliferated ${times} time(s)`]);
}

function tryApplyScryDie(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'scry') return undefined;
  if (!/^scry a number of cards equal to the result$/i.test(rawOf(step))) return undefined;
  const amount = dieResult(state, ctx);
  const result = applyScryStep(state, { ...(step as object), amount: { kind: 'number', value: amount } } as Extract<OracleEffectStep, { kind: 'scry' }>, ctx);
  if (!result.applied) return failure(result as { message?: string; reason?: string });
  return applied(result.state, result.log || []);
}

function tryApplyIncubateTwo(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'create_token') return undefined;
  if (!/^you incubate 2$/i.test(rawOf(step))) return undefined;
  const result = applyCreateTokenStep(state, step as Extract<OracleEffectStep, { kind: 'create_token' }>, ctx, {});
  if (!result.applied) return failure(result as { message?: string; reason?: string });
  return applied(result.state, result.log || [], { createdTokenIds: (result as any).createdTokenIds });
}

function tryApplyDiscoverExcess(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'exile_top') return undefined;
  if (!/^discover x, where x is that excess damage$/i.test(rawOf(step))) return undefined;
  const threshold = excessDamage(ctx);
  const playerId = String(ctx.controllerId || '') as PlayerID;
  const player = (state.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
  const library = [...readPlayerZoneCards(state, playerId, player, 'library')];
  const exiled: any[] = [];
  while (library.length > 0) {
    const card = library.shift();
    exiled.push(card);
    if (!/\bland\b/.test(typeLineOf(card)) && manaValueOf(card) <= threshold) break;
  }
  writePlayerZoneCards(state, playerId, player, 'library', library);
  writePlayerZoneCards(state, playerId, player, 'exile', [...readPlayerZoneCards(state, playerId, player, 'exile'), ...exiled]);
  return applied(state, [`Discovered through ${exiled.length} card(s)`], { lastMovedCards: exiled });
}

function tryApplyEmpowerJace(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'create_token') return undefined;
  if (!/^if you don't control a jace token, create a blue jace planeswalker token$/i.test(rawOf(step))) return undefined;
  const hasJace = controllerPermanents(state, String(ctx.controllerId || '')).some((perm) =>
    /jace/i.test(String(perm?.card?.name || perm?.name || '')) && /planeswalker/i.test(typeLineOf(perm?.card || perm)),
  );
  if (hasJace) return applied(state, ['Already control a Jace token']);
  const result = applyCreateTokenStep(state, step as Extract<OracleEffectStep, { kind: 'create_token' }>, ctx, {});
  if (!result.applied) return failure(result as { message?: string; reason?: string });
  return applied(result.state, result.log || [], { createdTokenIds: (result as any).createdTokenIds });
}

function tryApplyGolgothianSacrifice(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'sacrifice') return undefined;
  if (!/antiquities expansion/i.test(rawOf(step))) return undefined;
  const victims = ((state.battlefield || []) as any[]).filter((perm) => {
    const card = perm?.card || perm;
    const set = String(card?.set || card?.setCode || card?.set_code || '').toLowerCase();
    const setName = String(card?.set_name || card?.setName || '').toLowerCase();
    return !perm?.isToken && !card?.isToken && (set === 'atq' || setName.includes('antiquities'));
  });
  const victimIds = new Set(victims.map((perm) => String(perm?.id || '')));
  const nextBattlefield = ((state.battlefield || []) as any[]).filter((perm) => !victimIds.has(String(perm?.id || '')));
  let nextState = { ...(state as any), battlefield: nextBattlefield } as GameState;
  for (const victim of victims) {
    const ownerId = String(victim?.owner || victim?.controller || '') as PlayerID;
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === ownerId) as any;
    if (!player) continue;
    const gy = [...((player.graveyard || []) as any[]), victim.card || victim];
    nextState = {
      ...(nextState as any),
      players: (nextState.players || []).map((entry) => (String(entry?.id || '') === ownerId ? { ...entry, graveyard: gy } : entry)),
    } as GameState;
  }
  return applied(nextState, victims.length > 0 ? [`Sacrificed ${victims.length} Antiquities permanent(s)`] : ['No Antiquities permanents to sacrifice']);
}

function tryApplyCurseUntap(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'tap_or_untap') return undefined;
  if (!/^each opponent attacking that player untaps all nonland permanents they control$/i.test(rawOf(step))) {
    return undefined;
  }
  const result = applyTapOrUntapStep(state, {
    ...(step as object),
    target: { kind: 'raw', text: 'all nonland permanents you control' },
  } as Extract<OracleEffectStep, { kind: 'tap_or_untap' }>, ctx);
  if (!result.applied) return failure(result as { message?: string; reason?: string });
  return applied(result.state, result.log || []);
}

function tryApplyFightingChanceFlips(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'flip_coin') return undefined;
  if (!/^for each blocking creature, flip a coin$/i.test(rawOf(step))) return undefined;
  const blockers = ((state.battlefield || []) as any[]).filter((perm) => perm?.blocking).length || 1;
  const results: string[] = [];
  let lastWon = false;
  for (let index = 0; index < blockers; index += 1) {
    const flip = performCoinFlip(String(ctx.controllerId || ''), 'heads');
    lastWon = Boolean(flip.won);
    results.push(String(flip.result || (lastWon ? 'heads' : 'tails')));
  }
  (state as any).lastCoinWon = lastWon;
  (ctx as any).lastCoinWon = lastWon;
  return applied(state, [`Flipped ${results.join(', ')}`]);
}

function tryApplyVolcanoDamage(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'deal_damage') return undefined;
  if (!/^it deals an amount of damage of your choice to you and target creature$/i.test(rawOf(step))) return undefined;
  const amount = Math.max(0, Number(ctx.xValue ?? (ctx as any).chosenNumber ?? 1) || 1);
  const result = applyDealDamageStep(state, {
    ...(step as object),
    amount: { kind: 'number', value: amount },
  } as Extract<OracleEffectStep, { kind: 'deal_damage' }>, ctx, {});
  if (!result.applied) return failure(result as { message?: string; reason?: string });
  return applied(result.state, result.log || []);
}

function tryApplyLoreCounters(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  if (step.kind !== 'add_counter') return undefined;
  if (!/^put up to three lore counters on it$/i.test(rawOf(step))) return undefined;
  const result = applyAddCounterStep(state, step as Extract<OracleEffectStep, { kind: 'add_counter' }>, ctx);
  if (!result.applied) return failure(result as { message?: string; reason?: string });
  return applied(result.state, result.log || []);
}

export function tryApplyAfterLaterNextResidualStep(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): AfterLaterNextStepResult | undefined {
  return tryApplyInsteadDamage(state, step, ctx)
    ?? tryApplyInsteadPrevent(state, step, ctx)
    ?? tryApplySanityMill(state, step, ctx)
    ?? tryApplyPendantMana(state, step, ctx)
    ?? tryApplyProliferateDifference(state, step, ctx)
    ?? tryApplyScryDie(state, step, ctx)
    ?? tryApplyIncubateTwo(state, step, ctx)
    ?? tryApplyDiscoverExcess(state, step, ctx)
    ?? tryApplyEmpowerJace(state, step, ctx)
    ?? tryApplyGolgothianSacrifice(state, step, ctx)
    ?? tryApplyCurseUntap(state, step, ctx)
    ?? tryApplyFightingChanceFlips(state, step, ctx)
    ?? tryApplyVolcanoDamage(state, step, ctx)
    ?? tryApplyLoreCounters(state, step, ctx);
}
