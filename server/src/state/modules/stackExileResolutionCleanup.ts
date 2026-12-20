/**
 * After the stack is emptied by exile-all / end-the-turn, TRIGGER_ORDER prompts
 * whose triggers are no longer on the stack are stale and would block nextStep.
 * Public entry: cancelStaleTriggerOrderStepsAfterStackExile.
 */

import type { GameContext } from '../context.js';
import { ResolutionQueueManager } from '../resolution/index.js';
import { ResolutionStepType } from '../resolution/types.js';

export function cancelStaleTriggerOrderStepsAfterStackExile(ctx: GameContext): void {
  const gameId = String((ctx as any)?.gameId || (ctx as any)?.id || '').trim();
  if (!gameId || gameId === 'unknown') return;

  const stack = Array.isArray((ctx.state as any)?.stack) ? (ctx.state as any).stack : [];
  const stackIds = new Set<string>();
  for (const item of stack) {
    const id = String(item?.id || item?.triggerId || '').trim();
    if (id) stackIds.add(id);
  }

  const queue = ResolutionQueueManager.getQueue(gameId);
  for (const step of [...(queue.steps || [])]) {
    if (String(step?.type || '') !== String(ResolutionStepType.TRIGGER_ORDER)) continue;
    const status = String(step?.status || '').toLowerCase();
    if (status === 'completed' || status === 'cancelled') continue;

    const triggerIds = Array.isArray((step as any).triggers)
      ? (step as any).triggers.map((trigger: any) => String(trigger?.id || '').trim()).filter(Boolean)
      : [];
    const stillOnStack = triggerIds.some((id: string) => stackIds.has(id));
    if (stillOnStack) continue;

    ResolutionQueueManager.cancelStep(gameId, String(step.id || ''));
  }
}
