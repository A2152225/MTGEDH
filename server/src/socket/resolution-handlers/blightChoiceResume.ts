/**
 * socket/resolution-handlers/blightChoiceResume.ts
 *
 * Continues the Oracle IR steps that were parked behind a blight creature choice.
 * "Each player blights N" queues one prompt per player, all carrying the same continuation,
 * so the continuation runs once, after the last of those prompts is answered.
 * Public entry: resumeOracleIrAfterBlightChoice.
 */
import { ResolutionQueueManager } from "../../state/resolution/index.js";

function batchKey(step: any): string {
  return JSON.stringify([
    String(step?.oracleIrSourceId || step?.sourceId || ''),
    String(step?.oracleIrControllerId || ''),
    step?.oracleIrAnsweredGapRaws || [],
    String(step?.oracleIrResumeStepsJson || ''),
  ]);
}

export async function resumeOracleIrAfterBlightChoice(game: any, gameId: string, step: any): Promise<void> {
  if (String(step?.keywordBlightStage || '') !== 'select_target') return;
  if (!String(step?.oracleIrResumeStepsJson || '').trim()) return;
  const key = batchKey(step);
  const waiting = ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[]).some((other) =>
    other?.keywordBlight === true
    && String(other.id || '') !== String(step.id || '')
    && other.status !== 'completed' && other.status !== 'cancelled'
    && batchKey(other) === key);
  if (waiting) return;
  const { maybeResumeOracleIRStepsAfterResolution } = await import('../../state/modules/oracleIrServerZoneSync.js');
  const ctx = (game.ctx || game) as any;
  ctx.gameId = gameId;
  ctx.state = game.state;
  // The blighted creature answers only this blight. Later steps keep the targets chosen before it.
  const earlier: string[] = Array.isArray(step.oracleIrChosenObjectIds) ? step.oracleIrChosenObjectIds.map(String) : [];
  const players = new Set(((game.state?.players || []) as any[]).map((player) => String(player?.id || '')));
  const targetPlayerId = step.oracleIrTargetPlayerId || earlier.find((id) => players.has(id));
  maybeResumeOracleIRStepsAfterResolution(ctx, {
    ...step,
    response: { ...(step.response || {}), selections: earlier },
    ...(targetPlayerId ? { oracleIrTargetPlayerId: targetPlayerId } : {}),
  });
  game.state = ctx.state;
}
