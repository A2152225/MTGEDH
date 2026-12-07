/**
 * socket/interaction-handlers/activationNoTargetRollback.ts
 *
 * CR 601.2c / 602.2b: targets are chosen before costs are paid (601.2h, 602.2b). Several activation families
 * (the generic non-mana path's graveyard / counter / attacking-creature targets, equip, ...) only discover that
 * there is no legal target after the mana, the {T} or the life was already taken, and they used to leave
 * those costs spent when they answered NO_VALID_TARGETS. activateBattlefieldAbility is wrapped (see
 * activationTargetsBeforeCosts.ts) with this watcher: when the handler refuses the activation for lack of a target and
 * nothing else was committed (no stack object, no queued prompt), every cost-shaped change is put back.
 *
 * Public entry symbols: takeRollbackSnapshot, watchActivationErrors, rollbackFailedActivation.
 */

/** Error codes that mean "no legal target": the activation is dropped and nothing may stay paid. */
export const NO_TARGET_ERROR_CODES: ReadonlySet<string> = new Set(['NO_VALID_TARGETS', 'INSUFFICIENT_TARGETS']);

export type RollbackSnapshot = {
  playerId: string;
  permanentId: string;
  pool: Record<string, number>;
  life: number;
  energy: number | undefined;
  tapped: Map<string, boolean>;
  counters: Record<string, number>;
  loyalty: number | undefined;
  stackLength: number;
};

function numericEntries(source: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries((source && typeof source === 'object' ? source : {}) as Record<string, unknown>)) {
    if (typeof value === 'number') out[key] = value;
  }
  return out;
}

/** Everything an activation cost can change before the ability reaches the stack. */
export function takeRollbackSnapshot(game: any, playerId: string, permanentId: string): RollbackSnapshot {
  const battlefield: any[] = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  const source = battlefield.find((perm: any) => perm && String(perm.id) === permanentId);
  const energy = game?.state?.energy?.[playerId];
  return {
    playerId,
    permanentId,
    pool: numericEntries((game?.state?.manaPool || {})[playerId]),
    life: Number(game?.state?.life?.[playerId] ?? NaN),
    energy: typeof energy === 'number' ? energy : undefined,
    tapped: new Map(battlefield.filter((perm: any) => perm && perm.id != null).map((perm: any) => [String(perm.id), Boolean(perm.tapped)] as [string, boolean])),
    counters: numericEntries(source?.counters),
    loyalty: typeof source?.loyalty === 'number' ? source.loyalty : undefined,
    stackLength: Array.isArray(game?.state?.stack) ? game.state.stack.length : 0,
  };
}

type EmitFn = (event: string, ...args: any[]) => any;

/**
 * Records the "no legal target" errors the handler emits on this socket until stop() is called. The socket's emit is wrapped
 * once per call and restored only if nothing else re-wrapped it meanwhile (handlers are async).
 */
export function watchActivationErrors(socket: any): { codes: string[]; stop: () => void } {
  const codes: string[] = [];
  if (!socket || typeof socket.emit !== 'function') return { codes, stop: () => {} };
  const original: EmitFn = socket.emit;
  const wrapped: EmitFn = function (this: unknown, event: string, ...args: any[]) {
    const code = event === 'error' ? String(args[0]?.code || '') : '';
    if (code && NO_TARGET_ERROR_CODES.has(code)) codes.push(code);
    return original.apply(this ?? socket, [event, ...args]);
  };
  socket.emit = wrapped;
  return { codes, stop: () => { if (socket.emit === wrapped) socket.emit = original; } };
}

/**
 * Puts mana, life, energy, tapped state, the source's counters and loyalty back as they were before the activation. Returns
 * true when something had to be restored. Does nothing once the activation put an object on the stack.
 */
export function rollbackFailedActivation(game: any, snap: RollbackSnapshot): boolean {
  const state = game?.state;
  if (!state) return false;
  const stackLength = Array.isArray(state.stack) ? state.stack.length : 0;
  if (stackLength !== snap.stackLength) return false;
  let restored = false;

  const pool = (state.manaPool || {})[snap.playerId];
  if (pool) {
    for (const key of new Set([...Object.keys(snap.pool), ...Object.keys(numericEntries(pool))])) {
      const had = snap.pool[key] ?? 0;
      if (Number(pool[key] || 0) !== had) { pool[key] = had; restored = true; }
    }
  }

  if (Number.isFinite(snap.life) && state.life && Number(state.life[snap.playerId]) !== snap.life) {
    state.life[snap.playerId] = snap.life;
    const player = (state.players || []).find((p: any) => p && String(p.id) === snap.playerId);
    if (player && typeof player.life === 'number') player.life = snap.life;
    restored = true;
  }

  if (snap.energy !== undefined && state.energy && Number(state.energy[snap.playerId]) !== snap.energy) {
    state.energy[snap.playerId] = snap.energy;
    if (state.energyCount && typeof state.energyCount === 'object') state.energyCount[snap.playerId] = snap.energy;
    restored = true;
  }

  const battlefield: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  for (const perm of battlefield) {
    if (!perm || perm.id == null) continue;
    const wasTapped = snap.tapped.get(String(perm.id));
    if (wasTapped !== undefined && Boolean(perm.tapped) !== wasTapped) { perm.tapped = wasTapped; restored = true; }
  }

  const source = battlefield.find((perm: any) => perm && String(perm.id) === snap.permanentId);
  if (source) {
    const now = numericEntries(source.counters);
    for (const key of new Set([...Object.keys(snap.counters), ...Object.keys(now)])) {
      const had = snap.counters[key] ?? 0;
      if ((now[key] ?? 0) === had) continue;
      source.counters = source.counters || {};
      if (had > 0) source.counters[key] = had; else delete source.counters[key];
      restored = true;
    }
    if (snap.loyalty !== undefined && source.loyalty !== snap.loyalty) { source.loyalty = snap.loyalty; restored = true; }
  }
  return restored;
}
