// Permanents chosen during resolution that later instructions refer to:
//  - "Choose a <kind> at random. ... that creature ... Then destroy all other <kind>s." (The Nipton Lottery)
//  - "Choose a <kind> at random, then destroy the rest." (Last One Standing)
//  - "Choose a <kind> you don't control, then each other player chooses a <kind> they don't control
//     that hasn't been chosen this way. Destroy all other <kind>s." (Fortunate Few)
//  - "Each player chooses a <kind> they control, then destroy the rest." (and the two-sentence form for
//     kinds other than creature, which keeps its simultaneous server batch)
//  - "Choose up to one <kind>. Destroy the rest." (Duneblast)
// Players choose in turn order starting with the controller. Progress travels on the step itself.
// Public: prepareChooseThenKeepRest, keeperDestroySelection.
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { MainLoopStepFamilyCtx } from './oracleIRExecutorMainLoopStepTypes';
import { hasExecutorClass } from './oracleIRExecutorPermanentUtils';
import { bindSinglePermanent, cleanText, followingSteps, getScratch, noopStep, setScratch } from './oracleIRLinkedStepUtils';

const KIND = '(nonland permanent|creature|artifact|enchantment|land|planeswalker|permanent)';
const RANDOM = new RegExp('^choose an? ' + KIND + ' at random$');
const FIRST = new RegExp('^choose an? ' + KIND + "(?: (you control|you don't control))?$");
const OTHERS = new RegExp('^(?:then,? )?each other player chooses an? ' + KIND + "(?: (they control|they don't control))?(?: that hasn't been chosen(?: this way)?)?$");
const EACH = new RegExp('^each player chooses (?:an?|one) ' + KIND + ' they control$');
const UP_TO_ONE = new RegExp('^choose up to one ' + KIND + '$');
const ANAPHOR = /^(?:it|that (?:creature|permanent|artifact|enchantment|land|planeswalker)|the chosen (?:creature|permanent))$/;

type Control = 'any' | 'own' | 'foreign';
type Pick = { chooser: string; kind: string; control: Control; optional?: boolean };
type Plan = { picks: Pick[]; chosen: string[]; rest: OracleEffectStep[]; kind?: string };

const control = (phrase?: string): Control => (!phrase ? 'any' : /don't/.test(phrase) ? 'foreign' : 'own');

function isKind(perm: any, kind: string): boolean {
  return Boolean(perm) && perm.phasedOut !== true && hasExecutorClass(perm, kind);
}

function candidates(state: GameState, pick: Pick, chosen: readonly string[]): any[] {
  return ((state.battlefield || []) as any[]).filter((perm) => {
    if (!isKind(perm, pick.kind) || chosen.includes(String(perm.id))) return false;
    const own = String(perm.controller) === pick.chooser;
    return pick.control === 'any' || (pick.control === 'own') === own;
  });
}

function turnOrderFrom(state: GameState, start: string): string[] {
  const raw: string[] = Array.isArray((state as any).turnOrder) && (state as any).turnOrder.length
    ? (state as any).turnOrder.map(String)
    : ((state.players || []) as any[]).map((player) => String(player?.id));
  const out = new Set(((state.players || []) as any[]).filter((p) => p?.hasLost || p?.eliminated).map((p) => String(p.id)));
  const ids = raw.filter((id) => !out.has(id));
  const at = Math.max(0, ids.indexOf(start));
  return [...ids.slice(at), ...ids.slice(0, at)];
}

/** Whether these steps are a choice compound resolved here, so they stay on the direct IR path. */
/** The kind a combined "each player chooses a <kind> they control. Destroy the rest." step keeps, when handled here. */
function combinedEachKind(step: any): string | null {
  if (step?.kind !== 'each_player_choose_then_destroy_rest') return null;
  const m = cleanText(step.raw).match(new RegExp('^each player chooses (?:an?|one) ' + KIND + ' they control\\.?\\s+destroy the rest'));
  return m && m[1] !== 'creature' ? m[1] : null;
}

export function isChooseThenKeepCompound(steps: readonly OracleEffectStep[]): boolean {
  const list = steps as readonly any[];
  if (list.some((step) => combinedEachKind(step))) return true;
  const at = list.findIndex((step) => step?.kind === 'player_choice');
  if (at < 0 || list[at].optional || list.some((step) => step?.kind === 'choose_mode')) return false;
  const text = cleanText(list[at].raw);
  const rest = list.slice(at + 1);
  const random = text.match(RANDOM);
  if (random) return rest.some((step) => withKeepers(step, [], random[1]) !== step || ANAPHOR.test(cleanText((step?.target || step?.what)?.text)));
  const single = text.match(EACH) ?? text.match(UP_TO_ONE);
  if (single && rest[0] && withKeepers(rest[0], [], single[1]) !== rest[0]) return true;
  const first = text.match(FIRST);
  const others = first && rest[0] ? cleanText(rest[0].raw).match(OTHERS) : null;
  return Boolean(first && others && first[1] === others[1] && rest.slice(1).some((step) => withKeepers(step, [], first[1]) !== step));
}

function withKeepers(step: any, chosen: string[], kind: string): any {
  if (step?.kind !== 'destroy') return step;
  const target = cleanText(step.target?.text);
  const other = target.match(/^all other (nonland permanent|creature|artifact|enchantment|land|planeswalker|permanent)s$/);
  if (!other && !/^(?:destroy )?the rest$/.test(target)) return step;
  return { ...step, keeperDestroy: { kind: other ? other[1] : kind, except: [...chosen] } };
}

/** The permanents a stamped "destroy all other ..." / "destroy the rest" removes. */
export function keeperDestroySelection(battlefield: readonly any[], step: any): any[] | null {
  const spec = step?.keeperDestroy;
  // "Destroy all creatures and all permanents attached to creatures." (End Hostilities)
  const withAttached = spec ? null : cleanText(step?.target?.text).match(/^all (creature|land|artifact|enchantment|planeswalker)s and all (permanent|aura|equipment)s? attached to (?:\1s|them|those \1s)$/);
  if (withAttached) {
    const hosts = new Set(battlefield.filter((perm) => isKind(perm, withAttached[1])).map((perm) => String(perm.id)));
    return battlefield.filter((perm) => {
      if (hosts.has(String(perm?.id))) return true;
      if (!perm || perm.phasedOut === true || !hosts.has(String(perm.attachedTo || ''))) return false;
      return withAttached[2] === 'permanent' || new RegExp('\\b' + withAttached[2] + '\\b', 'i').test(String(perm.card?.type_line || perm.type_line || ''));
    });
  }
  if (!spec) return null;
  const except = new Set((spec.except || []).map(String));
  return battlefield.filter((perm) => isKind(perm, spec.kind) && !except.has(String(perm.id)));
}

function finish(loop: MainLoopStepFamilyCtx, step: any, chosen: string[], kind: string): undefined {
  setScratch(loop, 'keepers', { chosen, kind });
  if (chosen.length === 1) loop.currentCtx = bindSinglePermanent(loop.currentCtx, chosen[0]);
  return noopStep(loop, step, chosen.length ? 'Chosen: ' + chosen.join(', ') : 'Nothing to choose: ' + step.raw);
}

function advance(loop: MainLoopStepFamilyCtx, step: any, plan: Plan, kind: string): undefined {
  const chosen = [...plan.chosen];
  const picks = [...plan.picks];
  while (picks.length) {
    const pick = picks.shift()!;
    const options = candidates(loop.nextState, pick, chosen);
    if (options.length === 0) continue;
    if (options.length === 1 && !pick.optional) {
      chosen.push(String(options[0].id));
      continue;
    }
    const resumeStep = { ...step, keeperPlan: { ...plan, picks, chosen, kind } };
    loop.recordSkippedStep({ ...step, keeperPending: { chooser: pick.chooser, kind, ...(pick.optional ? { optional: true } : {}), options: options.map((o) => String(o.id)), resumeStep } },
      'Waiting for a player to choose: ' + step.raw, 'player_choice_required', { classification: 'player_choice' });
    loop.pendingContinuationSteps = [];
    setScratch(loop, 'hold', true);
    return undefined;
  }
  return finish(loop, step, chosen, kind);
}

/** Answer side: record the permanent a chooser picked on a parked step. */
export function answerKeeperChoice(step: any, selection: string): OracleEffectStep | null {
  const pending = step?.keeperPending;
  if (!pending) return null;
  const next = pending.resumeStep;
  if (pending.optional && !pending.options.includes(selection)) return next;
  const id = pending.options.includes(selection) ? selection : pending.options[0];
  return { ...next, keeperPlan: { ...next.keeperPlan, chosen: [...next.keeperPlan.chosen, id] } };
}

export function prepareChooseThenKeepRest(loop: MainLoopStepFamilyCtx, original: OracleEffectStep): OracleEffectStep | undefined {
  const step: any = original;
  if (getScratch(loop, 'hold')) return undefined;
  if (step.keeperPlan) {
    const plan = step.keeperPlan as Plan;
    const { keeperPlan, ...base } = step;
    return advance(loop, base, plan, plan.kind!);
  }
  const keepers = getScratch<{ chosen: string[]; kind: string; random?: boolean }>(loop, 'keepers');
  if (keepers) {
    if (getScratch<string>(loop, 'merged') === cleanText(step.raw)) return noopStep(loop, step, 'Choices made: ' + step.raw);
    if (step.kind === 'destroy') return withKeepers(step, keepers.chosen, keepers.kind);
    if (keepers.random && ANAPHOR.test(cleanText((step.target || step.what)?.text))) {
      if (!keepers.chosen.length) return noopStep(loop, step, 'Nothing was chosen for: ' + step.raw);
      loop.currentCtx = bindSinglePermanent(loop.currentCtx, keepers.chosen[0]);
    }
    return step;
  }
  const combined = combinedEachKind(step);
  if (combined && loop.currentCtx.interactivePlayerChoices === true) {
    const picks: Pick[] = turnOrderFrom(loop.nextState, String(loop.controllerId)).map((chooser) => ({ chooser, kind: combined, control: 'own' }));
    const destroy: any = { kind: 'destroy', target: { kind: 'raw', text: 'the rest' }, raw: 'Destroy the rest' };
    const carrier = { kind: 'player_choice', choice: 'generic', who: { kind: 'each_player' }, optional: false, raw: step.raw };
    const following = followingSteps(loop);
    if (!picks.some((pick) => candidates(loop.nextState, pick, []).length > 1)) {
      const chosen = picks.flatMap((pick) => candidates(loop.nextState, pick, []).map((perm) => String(perm.id)));
      return withKeepers({ ...destroy, raw: step.raw }, chosen, combined);
    }
    return advance(loop, carrier, { picks, chosen: [], rest: [destroy, ...following], kind: combined }, combined);
  }
  if (step.kind !== 'player_choice' || step.optional) return step;
  const text = cleanText(step.raw);
  const controller = String(loop.controllerId);
  const rest = followingSteps(loop) as any[];

  const random = text.match(RANDOM);
  if (random && isChooseThenKeepCompound([step, ...rest])) {
    const pool = candidates(loop.nextState, { chooser: controller, kind: random[1], control: 'any' }, []);
    const picked = pool.length ? [String(pool[Math.floor(Math.random() * pool.length)].id)] : [];
    finish(loop, step, picked, random[1]);
    setScratch(loop, 'keepers', { chosen: picked, kind: random[1], random: true });
    return undefined;
  }

  const each = text.match(EACH);
  const upToOne = each ? null : text.match(UP_TO_ONE);
  const single = each ?? upToOne;
  if (loop.currentCtx.interactivePlayerChoices === true && single && rest[0] && withKeepers(rest[0], [], single[1]) !== rest[0]) {
    const kind = single[1];
    const picks: Pick[] = each
      ? turnOrderFrom(loop.nextState, controller).map((chooser) => ({ chooser, kind, control: 'own' as Control }))
      : [{ chooser: controller, kind, control: 'any', optional: true }];
    return advance(loop, step, { picks, chosen: [], rest, kind }, kind);
  }

  const first = text.match(FIRST);
  const others = first && rest[0] ? cleanText(rest[0].raw).match(OTHERS) : null;
  if (loop.currentCtx.interactivePlayerChoices === true && first && others && first[1] === others[1] && rest.slice(1).some((s) => withKeepers(s, [], first[1]) !== s)) {
    const [me, ...remaining] = turnOrderFrom(loop.nextState, controller);
    const picks: Pick[] = [
      { chooser: me, kind: first[1], control: control(first[2]) },
      ...remaining.map((chooser) => ({ chooser, kind: others[1], control: control(others[2]) })),
    ];
    setScratch(loop, 'merged', cleanText(rest[0].raw));
    // The second clause is covered by this plan; resumed runs continue after it.
    return advance(loop, step, { picks, chosen: [], rest: rest.slice(1), kind: first[1] }, first[1]);
  }
  return step;
}
