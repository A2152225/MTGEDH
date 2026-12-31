/**
 * oracleIRExecutorDamageChosenTargetSplits.ts
 *
 * deal_damage shapes that hand different amounts to the targets chosen on cast/activation:
 *   - per-target amounts: "1 damage to any target, 2 damage to another target, and 3 damage to a third
 *     target" (Cone of Flame), "2 damage to target creature, 3 damage to another target creature, and 4
 *     damage to a third target creature" (Serpentine Spike). Targets are taken in the order chosen.
 *   - division among qualified targets the loose filter cannot read: "X damage divided as you choose among
 *     any number of target attacking or blocking creatures without flying" (Rock Slide). The split is the
 *     recorded one (ctx.resolutionInputs shares / ctx.damageDivisionByTargetId, CR 601.2d); without one
 *     (AI, sweep) it is as even as possible, earlier targets taking the remainder.
 *
 * Public entry: tryApplyChosenTargetSplitDamage. The caller injects apply (applyDealDamageStep).
 */

import { resolveOracleQuantity } from './oracleIRExecutorResolveQuantity';
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { collectExplicitBoundTargetIds } from './oracleIRExecutorBoundTargetLooseFilter';
import { permanentGroupPredicate } from './oracleIRExecutorDamageQualifiedMassRecipients';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';

type DealDamageStep = Extract<OracleEffectStep, { kind: 'deal_damage' }>;
type SplitResult = {
  readonly applied: boolean;
  readonly state?: GameState;
  readonly log?: readonly string[];
  readonly count?: number;
  readonly excessDamageDealtThisWay?: number;
  readonly lastDamagedBattlefieldPermanentIds?: readonly string[];
};
type Apply<R> = (state: GameState, step: DealDamageStep, ctx: OracleIRExecutionContext) => R;
type Recipient = { readonly id: string; readonly isPlayer: boolean };

const id = (value: unknown) => String((value as any)?.id ?? value ?? '').trim();

/** Chosen target ids in the order they were chosen. */
function orderedChosenIds(state: GameState, ctx: OracleIRExecutionContext): Recipient[] {
  const players = ((state.players || []) as any[]).map((p) => id(p?.id)).filter(Boolean);
  const battlefield = new Set(((state.battlefield || []) as any[]).map((p) => id(p?.id)));
  const announced = (ctx as any).resolutionInputs?.targets as readonly { id: string }[] | undefined;
  const sel: any = ctx.selectorContext || {};
  const ordered = [
    ...(Array.isArray(announced) ? announced.map((t) => id(t?.id)) : []),
    ...(Array.isArray(sel.chosenObjectIds) ? sel.chosenObjectIds.map(id) : []),
    ...collectExplicitBoundTargetIds(ctx),
  ].filter(Boolean);
  const out: Recipient[] = [];
  for (const target of ordered) {
    if (out.some((r) => r.id === target)) continue;
    if (players.includes(target)) out.push({ id: target, isPlayer: true });
    else if (battlefield.has(target)) out.push({ id: target, isPlayer: false });
  }
  return out;
}

function permanentById(state: GameState, permanentId: string): any {
  return ((state.battlefield || []) as any[]).find((p) => id(p?.id) === permanentId);
}

/** "any target" / "target creature" / "target creature or planeswalker" legality for one recipient. */
function recipientMatchesSimpleTarget(state: GameState, recipient: Recipient, descriptor: string): boolean {
  const text = descriptor.trim().toLowerCase();
  if (!text || text === 'any') {
    if (recipient.isPlayer) return true;
    const typeLine = getExecutorTypeLineLower(permanentById(state, recipient.id));
    return /\b(?:creature|planeswalker|battle)\b/.test(typeLine);
  }
  const options = text.split(/\s+(?:or|and\/or)\s+/).map((o) => o.replace(/s$/, ''));
  if (recipient.isPlayer) return options.some((o) => /^(?:player|opponent)$/.test(o));
  const typeLine = getExecutorTypeLineLower(permanentById(state, recipient.id));
  return options.some((o) => /^(?:creature|planeswalker|battle|artifact|enchantment|land|permanent)$/.test(o) && (o === 'permanent' || typeLine.includes(o)));
}

function perTargetCtx(ctx: OracleIRExecutionContext, recipient: Recipient): OracleIRExecutionContext {
  return {
    ...ctx,
    __looseBoundDamageApplied: true,
    selectorContext: {
      ...(ctx.selectorContext || {}),
      chosenObjectIds: undefined,
      targetPlayerId: recipient.isPlayer ? recipient.id : undefined,
      targetPermanentId: recipient.isPlayer ? undefined : recipient.id,
      targetCreatureId: undefined,
    },
    targetPlayerId: recipient.isPlayer ? recipient.id : undefined,
    targetPermanentId: recipient.isPlayer ? undefined : recipient.id,
    targetCreatureId: undefined,
  } as OracleIRExecutionContext;
}

function applyShares<R extends SplitResult>(
  state: GameState,
  step: DealDamageStep,
  ctx: OracleIRExecutionContext,
  shares: readonly { readonly recipient: Recipient; readonly amount: number }[],
  apply: Apply<R>,
): R | null {
  const sourceText = String((step.source as any)?.text || 'this permanent');
  let working = state;
  const log: string[] = [];
  const damaged: string[] = [];
  let count = 0;
  let excess = 0;
  for (const { recipient, amount } of shares) {
    if (amount <= 0) continue;
    const result = apply(working, {
      ...step,
      division: undefined,
      whereX: undefined,
      amount: { kind: 'number', value: amount },
      target: { kind: 'raw', text: 'any target' },
      raw: sourceText + ' deals ' + amount + ' damage to any target',
    } as unknown as DealDamageStep, perTargetCtx(ctx, recipient));
    if (!result.applied || !result.state) continue;
    working = result.state;
    log.push(...(result.log || []));
    count += Number(result.count) || 0;
    excess += Number(result.excessDamageDealtThisWay) || 0;
    damaged.push(...(result.lastDamagedBattlefieldPermanentIds || []));
    if (!recipient.isPlayer) damaged.push(recipient.id);
  }
  if (working === state && log.length === 0) return null;
  return {
    applied: true,
    state: working,
    log,
    count,
    excessDamageDealtThisWay: excess,
    ...(damaged.length > 0 ? { lastDamagedBattlefieldPermanentIds: damaged } : {}),
  } as unknown as R;
}

const PER_TARGET_PART = /^(\d+) damage to (?:any|another|a (?:second|third|fourth|fifth)|an?)?\s*(?:other\s+)?(target)?\s*(.*)$/i;

function tryApplyPerTargetAmounts<R extends SplitResult>(state: GameState, step: DealDamageStep, ctx: OracleIRExecutionContext, apply: Apply<R>): R | null {
  const amountKind = String((step.amount as any)?.kind || '');
  if (amountKind !== 'unknown' && amountKind !== 'number') return null;
  const raw = String(step.raw || '').replace(/[.]$/, '').trim();
  const body = raw.match(/\bdeals? (\d+ damage to .+)$/i);
  if (!body) return null;
  const parts = body[1].split(/,\s*(?:and\s+)?|\s+and\s+(?=\d+ damage to\b)/i).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const specs: { amount: number; descriptor: string }[] = [];
  for (const part of parts) {
    const m = part.match(PER_TARGET_PART);
    if (!m) return null;
    const words = String(m[3] || '').trim();
    // Every part names its own target ("any target", "another target creature", "a third target").
    if (!m[2]) return null;
    specs.push({ amount: Number(m[1]), descriptor: words });
  }
  const chosen = orderedChosenIds(state, ctx);
  if (chosen.length === 0) return null;
  const used = new Set<string>();
  const shares: { recipient: Recipient; amount: number }[] = [];
  for (const spec of specs) {
    const recipient = chosen.find((r) => !used.has(r.id) && recipientMatchesSimpleTarget(state, r, spec.descriptor));
    if (!recipient) continue; // an illegal or missing target is not damaged (CR 608.2b)
    used.add(recipient.id);
    shares.push({ recipient, amount: spec.amount });
  }
  if (shares.length === 0) return null;
  return applyShares(state, step, ctx, shares, apply);
}

function divisionShares(total: number, recipients: readonly Recipient[], ctx: OracleIRExecutionContext): number[] {
  const announced = (ctx as any).resolutionInputs?.targets as readonly { id: string; share?: number }[] | undefined;
  if (announced?.length && announced.every((t) => t.share !== undefined)) {
    return recipients.map((r) => Math.max(0, Math.floor(Number(announced.find((t) => t.id === r.id)?.share) || 0)));
  }
  const chosen = (ctx as any).damageDivisionByTargetId as Record<string, number> | undefined;
  if (chosen && typeof chosen === 'object') return recipients.map((r) => Math.max(0, Math.floor(Number(chosen[r.id]) || 0)));
  const base = Math.floor(total / Math.max(1, recipients.length));
  let remainder = total - base * recipients.length;
  return recipients.map(() => {
    const extra = remainder > 0 ? 1 : 0;
    if (remainder > 0) remainder -= 1;
    return base + extra;
  });
}

function tryApplyQualifiedDivision<R extends SplitResult>(state: GameState, step: DealDamageStep, ctx: OracleIRExecutionContext, apply: Apply<R>): R | null {
  const divided = String((step as any).division || '') === 'as_you_choose' || /\bdivided as you choose\b/i.test(String(step.raw || ''));
  if (!divided) return null;
  const spec: any = step.amount;
  const announcedX = Number(ctx.xValue);
  const total = spec?.kind === 'number' ? Number(spec.value) : spec?.kind === 'x' && Number.isFinite(announcedX) ? announcedX : NaN;
  if (!Number.isFinite(total) || total <= 0) return null;
  const targetText = String((step.target as any)?.text || '').toLowerCase().replace(/[.]$/, '').trim();
  const counted = targetText.match(/^(?:each of\s+)?(?:one or two|one, two, or three|one or more|any number of|up to \w+|x|two|three|four|five|\d+) (?:other )?target (.+)$/);
  if (!counted) return null;
  const descriptor = counted[1].replace(/\band\/or\b/g, 'or').trim();
  const playerWords = /\b(?:players?|opponents?)\b/;
  const permanentPart = descriptor.replace(/\s*(?:,|\bor\b)\s*(?:players?|opponents?)\b/g, '').replace(/^(?:players?|opponents?)\s+or\s+/, '').trim();
  const singularPart = permanentPart.replace(/\b(creature|planeswalker|permanent|battle)s\b/g, '$1');
  const predicate = singularPart ? permanentGroupPredicate(singularPart, ctx, () => false) : null;
  if (singularPart && !predicate) return null;
  const allowsPlayers = playerWords.test(descriptor);
  const recipients = orderedChosenIds(state, ctx).filter((r) => (r.isPlayer ? allowsPlayers : Boolean(predicate?.(permanentById(state, r.id)))));
  if (recipients.length === 0) return null;
  const amounts = divisionShares(total, recipients, ctx);
  return applyShares(state, step, ctx, recipients.map((recipient, i) => ({ recipient, amount: amounts[i] })), apply);
}

/** "<source> deals damage equal to <amount> to target A and that much damage to (up to one) target B." */
function tryApplyThatMuchToSecondTarget<R extends SplitResult>(state: GameState, step: DealDamageStep, ctx: OracleIRExecutionContext, apply: Apply<R>): R | null {
  const m = String(step.raw || '').replace(/[.]$/, '').trim()
    .match(/\bdeals? damage equal to (.+?) to target ((?:player|opponent|creature|planeswalker)(?: or (?:player|opponent|creature|planeswalker))?) and that much damage to (?:up to one )?(?:another )?target ((?:player|opponent|creature|planeswalker)(?: or (?:player|opponent|creature|planeswalker))?)$/i);
  if (!m) return null;
  const amount = resolveOracleQuantity(state, ctx.controllerId, { kind: 'reference_amount', raw: m[1] } as any, ctx);
  if (amount === null || !Number.isFinite(amount)) return null;
  if (amount <= 0) return { applied: true, state, log: ['No damage: ' + step.raw], count: 0 } as unknown as R;
  const chosen = orderedChosenIds(state, ctx);
  const shares: { recipient: Recipient; amount: number }[] = [];
  for (const descriptor of [m[2], m[3]]) {
    const recipient = chosen.find((r) => !shares.some((s) => s.recipient.id === r.id) && recipientMatchesSimpleTarget(state, r, descriptor));
    if (recipient) shares.push({ recipient, amount });
  }
  return shares.length ? applyShares(state, step, ctx, shares, apply) : null;
}

export function tryApplyChosenTargetSplitDamage<R extends SplitResult>(
  state: GameState,
  step: DealDamageStep,
  ctx: OracleIRExecutionContext,
  apply: Apply<R>,
): R | null {
  if ((ctx as any).__looseBoundDamageApplied) return null;
  return tryApplyThatMuchToSecondTarget(state, step, ctx, apply) ?? tryApplyPerTargetAmounts(state, step, ctx, apply) ?? tryApplyQualifiedDivision(state, step, ctx, apply);
}
