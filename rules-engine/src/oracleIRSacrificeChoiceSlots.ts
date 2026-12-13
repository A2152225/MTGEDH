/**
 * Prepare per-player input slots for a mandatory counted sacrifice. No permanents
 * move while players are choosing. The caller owns the prompt and commit boundary.
 * Entry point: planSacrificeChoices.
 */
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import {
  buildSacrificeTargetSelectionOptions,
  extractSacrificeWhatText,
  parseSacrificeWhat,
} from './oracleIRExecutorBattlefieldSacrificeWhat';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { resolveApnapPlayerIds } from './oracleIRExecutorWarpWorldInteractive';
import {
  answerObjectChoice,
  readResolutionInput,
  requestObjectChoice,
  type ObjectChoiceAddress,
  type ResolutionInputs,
} from './oracleIRResolutionSlots';

type SacrificeStep = Extract<OracleEffectStep, { kind: 'sacrifice' }>;
type SacrificePlan =
  | { status: 'pending'; inputs: ResolutionInputs; next: ObjectChoiceAddress }
  | { status: 'ready'; inputs: ResolutionInputs; selectedIds: readonly string[] }
  | { status: 'stale'; playerId: string };

/**
 * Rebuild eligibility on resume. A changed board must not silently substitute a
 * different sacrifice. Unsupported selectors return null for the existing path.
 */
export function planSacrificeChoices(
  state: GameState,
  step: SacrificeStep,
  ctx: OracleIRExecutionContext,
  inputs: ResolutionInputs,
  stepIndex: number,
): SacrificePlan | null {
  if (step.optional || step.condition || /\bdefending player sacrifices\b/i.test(step.raw)) return null;
  const text = extractSacrificeWhatText(step).replace(/[.\s]+$/, '')
    .replace(/\s+of (?:their|his or her|that player['’]s|that opponent['’]s) choice$/i, '');
  // Only accept unqualified types here. Never drop an unimplemented restriction.
  if (!/^(?:[a-z]+|\d+)\s+(?:creature|land|artifact|enchantment|planeswalker|battle|permanent)s?$/i.test(text)) {
    return null;
  }
  const what = { kind: 'raw', text } as const;
  const parsed = parseSacrificeWhat(what);
  if (parsed?.mode !== 'count') return null;
  const count = parsed.usesVariableCount ? ctx.xValue : parsed.count;
  if (count == null || !Number.isSafeInteger(count) || count < 0) return null;
  if (!parsed.usesVariableCount && count < 2) return null;

  const players = new Set(resolvePlayers(state, step.who, ctx));
  if (!players.size) return null;
  for (const slot of inputs.slots) {
    if (slot.kind === 'choice' && slot.stepIndex === stepIndex && slot.group === 'sacrifice' &&
        !players.has(slot.playerId)) return { status: 'stale', playerId: slot.playerId };
  }
  const order = resolveApnapPlayerIds(state, state.turnPlayer || ctx.controllerId);
  const orderedPlayers = [...new Set([...order, ...players])].filter(id => players.has(id));
  const built = buildSacrificeTargetSelectionOptions(state, { ...step, what }, ctx);
  if (!built) return null;
  const eligible = new Set(built.options.map(option => option.id));
  const byPlayer = new Map(orderedPlayers.map(id => [id, [] as string[]]));
  for (const permanent of state.battlefield ?? []) {
    if (eligible.has(permanent.id) && !permanent.phasedOut) {
      byPlayer.get(permanent.controller)?.push(permanent.id);
    }
  }

  let next: ObjectChoiceAddress | undefined;
  const selectedIds: string[] = [];
  for (const [playerId, ids] of byPlayer) {
    const address = { kind: 'choice', stepIndex, group: 'sacrifice', playerId } as const;
    const required = Math.min(count, ids.length);
    const prior = readResolutionInput(inputs, address);
    if (prior) {
      if (prior.min !== required || prior.max !== required ||
          prior.eligibleIds.length !== ids.length || prior.eligibleIds.some(id => !ids.includes(id))) {
        return { status: 'stale', playerId };
      }
    } else {
      inputs = requestObjectChoice(inputs, address, ids, required, required);
      // A player with no options, or exactly one legal subset, needs no prompt.
      if (required === 0 || required === ids.length) {
        inputs = answerObjectChoice(inputs, inputs.frameId, address, required === 0 ? [] : ids);
      }
    }
    const slot = readResolutionInput(inputs, address);
    if (slot?.status === 'answered') selectedIds.push(...slot.ids);
    else next ??= address;
  }
  return next ? { status: 'pending', inputs, next } : { status: 'ready', inputs, selectedIds };
}
