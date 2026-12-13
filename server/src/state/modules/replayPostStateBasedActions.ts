// server/src/state/modules/replayPostStateBasedActions.ts
// Origin parent: applyEvent.ts (replay / replayAsync). Cluster: the state-based-action check live play runs after
// every stack resolution, which replay skips (replayed resolveTopOfStack only pops the stack item).
// Public entry symbol: runStateBasedActionsAfterReplay.
//
// Without it an Aura whose host left the battlefield (bounce, exile, destroy) stays on the battlefield after a
// reload until some later resolution runs the check. runSBA is replay-aware: it saves no events and queues no
// prompts while ctx.isReplaying is true, so this changes only state that live play had already derived.

import type { GameContext } from '../context.js';
import { runSBA } from './counters_tokens.js';
import { debugWarn } from '../../utils/debug.js';

export function runStateBasedActionsAfterReplay(ctx: GameContext): void {
  try {
    runSBA(ctx);
  } catch (err) {
    debugWarn(1, '[replay] post-replay state-based actions failed:', err);
  }
}
