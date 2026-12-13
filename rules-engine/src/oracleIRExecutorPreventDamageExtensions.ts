/**
 * oracleIRExecutorPreventDamageExtensions.ts
 *
 * prevent_damage shapes the base step handler rejects or reads wrongly:
 *   - shields for every member of a recipient list: "the next 1 damage that would be dealt to each creature
 *     you control this turn" (Samite Censer-Bearer), "... to each creature and each player" (Kitsune Palliator)
 *   - sources named by color: "all damage that black sources and red sources would deal this turn"
 *     (Luminesce), "... black and/or red sources would deal to creatures you control" (Surge of Salvation),
 *     "... sources of the color of your choice" (Prismatic Strands)
 *   - "the next X damage ..., where X is <count>" kept in the target text (Battlefield Medic, Acolyte's
 *     Reward): X is the count, not the announced X
 *   - "the next 1 combat damage that would be dealt to you" (Decorated Griffin): only combat damage
 *   - "a [red] source of your choice" shields (Pay No Heed, Burrenton Forge-Tender, Kithkin Armor, Shadowbane)
 *
 * Public entry: tryApplyPreventDamageExtensions. Returns null to leave the step to the base handler.
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import {
  createSourceChoiceDamagePreventionEffect,
  createSourceColorDamagePreventionEffect,
  createTargetAllDamagePreventionEffect,
  createTargetDamagePreventionEffect,
  registerDamagePreventionEffect,
} from './oracleIRDamagePrevention';
import { LAST_REGISTERED_PREVENTION_EFFECT_ID_KEY } from './damagePreventionFollowUps';
import { matchRecipientGroups } from './oracleIRExecutorDamageQualifiedMassRecipients';
import { evaluateModifyPtWhereX } from './oracleIRExecutorModifyPtWhereEvaluator';
import type { PreventDamageStepHandlerResult } from './oracleIRExecutorDamageStepHandlers-handlers/oracleIRExecutorDamagePreventionStepTypes';
import { resolvePreventionTargetSourceId } from './oracleIRExecutorDamageStepHandlers-handlers/oracleIRExecutorDamagePreventionLookups';

type PreventStep = Extract<OracleEffectStep, { kind: 'prevent_damage' }>;
type BaseHandler = (state: GameState, step: PreventStep, ctx: OracleIRExecutionContext) => PreventDamageStepHandlerResult;

const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const id = (value: unknown) => String(value || '').trim();

function rawText(value: unknown): string {
  const node = value as { kind?: string; text?: string } | undefined;
  return node?.kind === 'raw' ? String(node.text || '').replace(/\u2019/g, "'").trim() : '';
}

function fixedAmount(step: PreventStep): number | 'all' | null {
  const amount = (step as any).amount;
  if (amount === 'all') return 'all';
  if (amount?.kind === 'number' && Number.isFinite(Number(amount.value))) return Math.max(0, Number(amount.value));
  return null;
}

function massShields(state: GameState, step: PreventStep, ctx: OracleIRExecutionContext): PreventDamageStepHandlerResult | null {
  const recipientText = rawText((step as any).recipientTarget);
  if (!recipientText || !/^each\b/i.test(recipientText)) return null;
  const amount = fixedAmount(step);
  if (amount === null) return null;
  const groups = matchRecipientGroups(state, ctx, recipientText);
  if (!groups) return null;
  let next = state;
  const base = { state, sourceId: ctx.sourceId, sourceName: ctx.sourceName, controllerId: ctx.controllerId };
  const shield = (recipient: { targetPlayerId?: PlayerID; targetPermanentId?: string }, label: string) => {
    const effect = amount === 'all'
      ? createTargetAllDamagePreventionEffect({ ...base, ...recipient, description: 'Prevent all damage to ' + label + ' this turn' })
      : createTargetDamagePreventionEffect({ ...base, ...recipient, amount, description: 'Prevent the next ' + amount + ' damage to ' + label + ' this turn' });
    next = registerDamagePreventionEffect(next, effect);
  };
  for (const permanentId of groups.permanents) shield({ targetPermanentId: permanentId }, permanentId);
  for (const playerId of groups.players) shield({ targetPlayerId: playerId as PlayerID }, playerId);
  const count = groups.permanents.length + groups.players.length;
  return { applied: true, state: next, log: [count > 0 ? 'Registered ' + count + ' prevention shield(s): ' + step.raw : 'No recipients for: ' + step.raw] };
}

function colorSources(state: GameState, step: PreventStep, ctx: OracleIRExecutionContext): PreventDamageStepHandlerResult | null {
  if (fixedAmount(step) !== 'all') return null;
  const text = rawText((step as any).target) || rawText((step as any).recipientTarget);
  const match = text.match(/^damage that (.+?) would deal(?: to (you|creatures you control))?$/i);
  if (!match) return null;
  const sources = match[1].toLowerCase();
  let colors: string[] = [];
  if (/^sources of the color of your choice$/.test(sources)) {
    const chosen = String((ctx as any).chosenColor || '').trim().toLowerCase();
    const letter = COLORS[chosen] || (chosen.length === 1 ? chosen.toUpperCase() : '');
    if (!letter) {
      return { applied: false, message: 'Skipped prevent damage (color choice required): ' + step.raw, reason: 'player_choice_required', options: { classification: 'player_choice' } };
    }
    colors = [letter];
  } else {
    const words = sources.replace(/\bsources?\b/g, ' ').split(/\s*(?:,|\band\/or\b|\band\b|\bor\b)\s*/).map((w) => w.trim()).filter(Boolean);
    if (words.length === 0 || words.some((w) => !COLORS[w])) return null;
    colors = words.map((w) => COLORS[w]);
  }
  const effect: any = createSourceColorDamagePreventionEffect({
    state, sourceId: ctx.sourceId, sourceName: ctx.sourceName, controllerId: ctx.controllerId,
    targetSourceId: '*', colors, description: 'Prevent all damage from ' + colors.join('/') + ' sources this turn',
  });
  if (match[2] === 'you') effect.targetPlayerId = id(ctx.controllerId);
  if (match[2] && /creatures/.test(match[2])) effect.recipientScope = 'your-creatures';
  return { applied: true, state: registerDamagePreventionEffect(state, effect), log: ['Prevent all damage ' + colors.join('/') + ' sources would deal this turn'] };
}

function whereCountAmount(state: GameState, step: PreventStep, ctx: OracleIRExecutionContext, base: BaseHandler): PreventDamageStepHandlerResult | null {
  const amount = (step as any).amount;
  if (amount?.kind !== 'x') return null;
  for (const key of ['target', 'recipientTarget'] as const) {
    const text = rawText((step as any)[key]);
    const where = text.match(/^(.*?),?\s+where x is (.+)$/i);
    if (!where) continue;
    const value = evaluateModifyPtWhereX(state, ctx.controllerId as PlayerID, 'X is ' + where[2].trim(), undefined, ctx);
    if (value === null || !Number.isFinite(value)) return null;
    const rewritten = { ...step, amount: { kind: 'number', value: Math.max(0, value) }, [key]: { kind: 'raw', text: where[1].trim() } } as PreventStep;
    return base(state, rewritten, ctx);
  }
  return null;
}

function combatOnlyAmount(state: GameState, step: PreventStep, ctx: OracleIRExecutionContext, base: BaseHandler): PreventDamageStepHandlerResult | null {
  const amount = (step as any).amount;
  const match = amount?.kind === 'unknown' ? String(amount.raw || '').trim().match(/^(\d+) combat$/i) : null;
  if (!match) return null;
  const result = base(state, { ...step, amount: { kind: 'number', value: Number(match[1]) } } as PreventStep, ctx);
  if (!result.applied) return result;
  const lastId = id((result.state as any)?.[LAST_REGISTERED_PREVENTION_EFFECT_ID_KEY]);
  const effects: any[] = Array.isArray((result.state as any)?.damagePreventionEffects) ? (result.state as any).damagePreventionEffects : [];
  if (!lastId) return result;
  const nextEffects = effects.map((effect) => (id(effect?.id) === lastId ? { ...effect, combatOnly: true } : effect));
  return { ...result, state: { ...(result.state as any), damagePreventionEffects: nextEffects } as GameState };
}

const CHOSEN_SOURCE_ALL_TURN_RE =
  /^prevent all damage an? (?:(white|blue|black|red|green) )?source of your choice would deal(?: to (you|creatures you control))? this turn\.?$/;
const CHOSEN_SOURCE_NEXT_TIME_RE =
  /^the next time an? (?:(white|blue|black|red|green) )?source of your choice would deal damage to (.+?) this turn, prevent that damage\.?$/;

/** The permanent an Aura/Equipment source is (or, once sacrificed as a cost, was) attached to. */
function hostPermanentId(state: GameState, ctx: OracleIRExecutionContext): string {
  const source = ((state.battlefield || []) as any[]).find((p) => id(p?.id) === id(ctx.sourceId));
  const snapshots: any[] = Array.isArray((ctx as any).lastSacrificedPermanents) ? (ctx as any).lastSacrificedPermanents : [];
  const snapshot = snapshots.find((s) => id(s?.id) === id(ctx.sourceId)) || (snapshots.length === 1 ? snapshots[0] : undefined);
  return id(source?.attachedTo || source?.enchanting || (ctx as any).enchantedPermanentId || (ctx.selectorContext as any)?.enchantedPermanentId
    || snapshot?.attachedTo || snapshot?.enchanting);
}

/**
 * "Prevent all damage a [red] source of your choice would deal this turn" (Pay No Heed, Prahv, Burrenton
 * Forge-Tender) and "The next time a source of your choice would deal damage to enchanted creature / you
 * and/or creatures you control this turn, prevent that damage" (Kithkin Armor, Shadowbane). The source is
 * chosen on resolution through the server's source picker; until then the step asks for that choice.
 */
function chosenSourceShield(state: GameState, step: PreventStep, ctx: OracleIRExecutionContext): PreventDamageStepHandlerResult | null {
  if (fixedAmount(step) !== 'all') return null;
  const raw = String(step.raw || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  const allTurn = raw.match(CHOSEN_SOURCE_ALL_TURN_RE);
  const nextTime = allTurn ? null : raw.match(CHOSEN_SOURCE_NEXT_TIME_RE);
  if (!allTurn && !nextTime) return null;
  const recipient = String((allTurn ? allTurn[2] : nextTime?.[2]) || '').trim();
  // "to you" / "to any target" next-time shields stay with the base handler.
  if (nextTime && /^(?:you|any target)$/.test(recipient)) return null;
  const color = String((allTurn || nextTime)?.[1] || '');
  const controllerId = id(ctx.controllerId);
  const scope: Record<string, unknown> = {};
  if (recipient === 'you') scope.targetPlayerId = controllerId;
  else if (recipient === 'creatures you control') scope.recipientScope = 'your-creatures';
  else if (/^you and\/or (?:creatures|permanents) you control$/.test(recipient)) scope.protectedControllerId = controllerId;
  else if (/^(?:enchanted|equipped) creature$/.test(recipient)) {
    const host = hostPermanentId(state, ctx);
    if (!host) return null;
    scope.targetPermanentId = host;
  } else if (recipient) return null;
  const chosen = resolvePreventionTargetSourceId(state, ctx);
  if (!chosen) {
    return {
      applied: false,
      message: 'Skipped prevent damage (source choice required): ' + step.raw,
      reason: 'player_choice_required',
      options: { classification: 'player_choice', metadata: { sourceChoice: true, sourceColor: color || null } },
    } as PreventDamageStepHandlerResult;
  }
  const description = (allTurn ? 'Prevent all damage ' : 'Prevent the next damage ') + chosen + ' would deal' + (recipient ? ' to ' + recipient : '') + ' this turn';
  const effect: any = {
    ...createSourceChoiceDamagePreventionEffect({
      state, sourceId: ctx.sourceId, sourceName: ctx.sourceName, controllerId: ctx.controllerId,
      targetSourceId: chosen, description,
    }),
    ...scope,
    consumeOnUse: !allTurn,
  };
  if (color) effect.colors = [COLORS[color]];
  return { applied: true, state: registerDamagePreventionEffect(state, effect), log: [description] };
}

export function tryApplyPreventDamageExtensions(
  state: GameState,
  step: PreventStep,
  ctx: OracleIRExecutionContext,
  base: BaseHandler,
): PreventDamageStepHandlerResult | null {
  return chosenSourceShield(state, step, ctx)
    ?? massShields(state, step, ctx)
    ?? colorSources(state, step, ctx)
    ?? whereCountAmount(state, step, ctx, base)
    ?? combatOnlyAmount(state, step, ctx, base);
}
