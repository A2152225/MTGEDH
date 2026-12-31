// Resolution-time amount for "move any number of [kind] counters from target A onto [another] target B".
// The controller chooses between zero and the available counters. Each kind of counter is chosen separately.
import type { GameState, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { collectBoundIds } from './oracleIRExecutorSpecialTargetOps';

type MoveStep = Extract<OracleEffectStep, { kind: 'move_counters' }>;

const TWO_TARGETS = /\bmove\s+any\s+number\s+of\s+(?:(\S+)\s+)?counters?\s+from\s+(?:another\s+)?target\s+[^.;]+?\s+onto\s+(?:another\s+|a second\s+|other\s+)?target\s+([^.;]+)/i;

function idOf(value: unknown): string {
  return String(value && typeof value === 'object' ? (value as any).id || '' : value || '').trim();
}

function targetPair(state: GameState, ctx: OracleIRExecutionContext): [string, string] | null {
  const board = (state.battlefield || []) as BattlefieldPermanent[];
  const exists = (id: string) => board.some((perm) => String(perm?.id || '') === id);
  const candidates: unknown[] = [
    (ctx as any).targets,
    (ctx as any).targetIds,
    (ctx as any).chosenObjectIds,
    ctx.selectorContext?.chosenObjectIds,
  ];
  for (const candidate of candidates) {
    if (!Array.isArray(candidate) || candidate.length !== 2) continue;
    const ids = candidate.map(idOf);
    if (ids.every((id) => id && exists(id))) return [ids[0], ids[1]];
  }
  const bound = collectBoundIds(ctx);
  return bound.length >= 2 ? [bound[0], bound[1]] : null;
}

function requestedKind(step: MoveStep, match: RegExpMatchArray): string {
  const raw = String(step.counter || match[1] || '').trim();
  return /^(?:any|all|counters?)?$/i.test(raw) ? '' : raw;
}

export function resolveTargetedCounterMoveAmountChoice(
  state: GameState,
  step: MoveStep,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  const s = step as any;
  const answering = s.counterMoveChoice && typeof s.counterMoveChoice === 'object' ? s.counterMoveChoice : null;
  if (!answering) {
    if (ctx.interactivePlayerChoices !== true) return null;
    if ((step.amount as any)?.kind !== 'any_number' && !/\bmove\s+any\s+number\s+of\b/i.test(String(step.raw || ''))) return null;
  }
  const match = String(step.raw || '').match(TWO_TARGETS);
  if (!match) return null;

  const pair: [string, string] | null = answering
    ? [String(answering.fromId || ''), String(answering.toId || '')]
    : targetPair(state, ctx);
  if (!pair) return null;
  const battlefield = [...((state.battlefield || []) as BattlefieldPermanent[])];
  const fromIndex = battlefield.findIndex((perm) => String(perm?.id || '') === pair[0]);
  const toIndex = battlefield.findIndex((perm) => String(perm?.id || '') === pair[1]);
  if (fromIndex < 0 || toIndex < 0) return answering
    ? { applied: true, state, log: ['No valid pair for counter move'] }
    : null;
  if (fromIndex === toIndex) return { applied: true, state, log: ['Source and destination are the same permanent (CR 122.5)'] };
  const from: any = battlefield[fromIndex];
  const to: any = battlefield[toIndex];
  if (/\bwith the same controller\b/i.test(match[2]) && String(from.controller || '') !== String(to.controller || '')) {
    return { applied: true, state, log: ['Counter move targets no longer share a controller'] };
  }

  const kind = requestedKind(step, match);
  const counters: Record<string, number> = { ...((from.counters || {}) as Record<string, number>) };
  const kinds = Object.keys(counters).filter((name) => (!kind || name === kind) && Number(counters[name]) > 0);
  if (kinds.length === 0) return { applied: true, state, log: ['No counters to move'] };
  const answers: Record<string, number> = answering && answering.answers ? { ...answering.answers } : {};
  const nextKind = kinds.find((name) => !Object.prototype.hasOwnProperty.call(answers, name));
  if (nextKind) {
    const available = Math.max(0, Math.floor(Number(counters[nextKind]) || 0));
    return {
      applied: false,
      message: `Choose how many ${nextKind} counters to move: ${step.raw}`,
      reason: 'player_choice_required',
      options: {
        classification: 'player_choice',
        metadata: {
          counterMoveAmountChoice: true,
          haltForPlayerChoice: true,
          minValue: 0,
          maxValue: available,
          counter: nextKind,
          fromId: pair[0],
          toId: pair[1],
          previousAnswers: JSON.stringify(answers),
          fromName: String(from.card?.name || from.name || 'the first permanent'),
          toName: String(to.card?.name || to.name || 'the second permanent'),
        },
      },
    };
  }

  const toCounters: Record<string, number> = { ...((to.counters || {}) as Record<string, number>) };
  let moved = 0;
  for (const name of kinds) {
    const available = Math.max(0, Math.floor(Number(counters[name]) || 0));
    const chosen = Math.floor(Number(answers[name]));
    const take = Number.isFinite(chosen) ? Math.min(available, Math.max(0, chosen)) : 0;
    if (take <= 0) continue;
    if (available === take) delete counters[name];
    else counters[name] = available - take;
    toCounters[name] = (Number(toCounters[name]) || 0) + take;
    moved += take;
  }
  (ctx as any).lastReferenceAmount = moved;
  (ctx as any).referenceAmount = moved;
  if (moved === 0) return { applied: true, state, log: ['No counters moved'], count: 0 };
  battlefield[fromIndex] = { ...from, counters } as any;
  battlefield[toIndex] = { ...to, counters: toCounters } as any;
  return {
    applied: true,
    state: { ...(state as any), battlefield } as GameState,
    log: [`Moved ${moved} counter(s)`],
    count: moved,
  };
}
