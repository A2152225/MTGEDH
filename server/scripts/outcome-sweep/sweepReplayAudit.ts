/**
 * Outcome sweep reload audit (OUTCOME_SWEEP_REPLAY=1).
 * Origin: sweepPhaseCore.ts runAction. Cluster: replay the events one phase saved into a fresh game seeded with the
 *   board as it was before the phase, then diff that against the live board after the phase.
 * Public entry symbols: captureReplaySeed, replayDivergence.
 *
 * A key listed here is state the live game changed that a reload would not rebuild (or the reverse). The seed is a
 * JSON copy of the live state, so function / Map values are lost; those never appear as evidence on their own.
 */
import { appendFileSync } from 'node:fs';
import { getEvents } from '../../src/db/index.js';
import { createInitialGameState } from '../../src/state/index.js';
import { diffSweepSnapshots, takeSweepSnapshot, type SweepSnapshot } from './sweepSnapshot.js';

export type ReplaySeed = { state: any; libraries: Array<[string, any[]]> };

export function replayAuditEnabled(): boolean {
  return process.env.OUTCOME_SWEEP_REPLAY === '1';
}

export function captureReplaySeed(game: any): ReplaySeed | undefined {
  try {
    const libraries: Array<[string, any[]]> = game?.libraries instanceof Map
      ? [...game.libraries.entries()].map(([pid, cards]: [string, any[]]) => [String(pid), JSON.parse(JSON.stringify(cards || []))])
      : [];
    return { state: JSON.parse(JSON.stringify(game.state)), libraries };
  } catch {
    return undefined;
  }
}

/** Strong diff keys between the live board and the replayed board; [] means reload matches. */
export function replayDivergence(gameId: string, seed: ReplaySeed, eventsMark: number, live: SweepSnapshot): string[] {
  try {
    const events = getEvents(gameId).slice(eventsMark);
    const replayGame: any = createInitialGameState(`${gameId}_replay_audit`);
    const keepId = replayGame.state?.gameId;
    Object.assign(replayGame.state, seed.state);
    if (keepId !== undefined) replayGame.state.gameId = keepId;
    if (replayGame.libraries instanceof Map) {
      replayGame.libraries.clear();
      for (const [pid, cards] of seed.libraries) replayGame.libraries.set(pid, JSON.parse(JSON.stringify(cards)));
    }
    replayGame.replay(events.map((event: any) => ({ type: event.type, ...(event.payload || {}) })));
    const replayed = takeSweepSnapshot(replayGame);
    if (process.env.OUTCOME_SWEEP_REPLAY_DETAIL === '1') {
      const diverged = Object.keys(live.zones).some((zone) => (live.zones[zone] || []).join('|') !== (replayed.zones[zone] || []).join('|'))
        || Object.keys(live.perms).some((id) => !replayed.perms[id] || live.perms[id].sig !== replayed.perms[id].sig);
      // The saved events themselves (payload trimmed), so a divergence can be traced to the event that lost or misplaced it.
      if (diverged) {
        for (const event of events as any[]) {
          appendFileSync(process.env.OUTCOME_SWEEP_REPLAY_DETAIL_FILE || 'replay-detail.log',
            `${gameId} event ${event.type} ${JSON.stringify(event.payload || {}).slice(0, 900)}\n`);
        }
      }
      for (const zone of Object.keys(live.zones)) {
        if ((live.zones[zone] || []).join('|') !== (replayed.zones[zone] || []).join('|')) {
          appendFileSync(process.env.OUTCOME_SWEEP_REPLAY_DETAIL_FILE || 'replay-detail.log',
            `${gameId} ${zone} live=${JSON.stringify(live.zones[zone])} replay=${JSON.stringify(replayed.zones[zone])}\n`);
        }
      }
    }
    if (process.env.OUTCOME_SWEEP_REPLAY_DETAIL === '1') {
      for (const [id, perm] of Object.entries(live.perms)) {
        const other = replayed.perms[id];
        if (!other) {
          appendFileSync(process.env.OUTCOME_SWEEP_REPLAY_DETAIL_FILE || 'replay-detail.log', `${gameId} perm ${perm.name} missing in replay\n`);
          continue;
        }
        const fields = new Set([...Object.keys(perm.fields), ...Object.keys(other.fields)]);
        const differing = [...fields].filter((field) => perm.fields[field] !== other.fields[field]);
        if (perm.sig !== other.sig || differing.length > 0) {
          appendFileSync(process.env.OUTCOME_SWEEP_REPLAY_DETAIL_FILE || 'replay-detail.log',
            `${gameId} perm ${perm.name} sigDiffers=${perm.sig !== other.sig} sigLive=${perm.sig !== other.sig ? perm.sigText : ""} sigReplay=${perm.sig !== other.sig ? other.sigText : ""} fields=${differing.map((field) => `${field}: live=${perm.fields[field]} replay=${other.fields[field]}`).join(' ; ')}\n`);
        }
      }
    }
    return diffSweepSnapshots(live, replayed).strong;
  } catch (error) {
    return [`replay_threw:${error instanceof Error ? error.message.slice(0, 80) : String(error).slice(0, 80)}`];
  }
}
