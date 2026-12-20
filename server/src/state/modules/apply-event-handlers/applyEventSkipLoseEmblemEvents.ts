/**
 * Replay grants for skip-turn / skip-combat / skip-untap / lose-game / emblems written by Oracle IR.
 * Public: applySkipLoseEmblemEvents
 */

import type { GameContext } from '../../context.js';
import { setDayNightState } from '../day-night.js';

export function applySkipLoseEmblemEvents(ctx: GameContext, e: any): boolean {
  const type = String(e?.type || '');
  if (type === 'grantSkipNextTurn') {
    const effects = Array.isArray((ctx.state as any).skipNextTurnEffects) ? [...(ctx.state as any).skipNextTurnEffects] : [];
    effects.push(e.effect);
    (ctx.state as any).skipNextTurnEffects = effects;
    ctx.bumpSeq();
    return true;
  }
  if (type === 'grantExtraTurn') {
    const extraTurns = Array.isArray((ctx.state as any).extraTurns) ? [...(ctx.state as any).extraTurns] : [];
    extraTurns.unshift(e.effect);
    (ctx.state as any).extraTurns = extraTurns;
    ctx.bumpSeq();
    return true;
  }
  if (type === 'grantSkipNextUntap') {
    const flags = { ...(((ctx.state as any).skipNextUntapStepByPlayer || {}) as Record<string, boolean>) };
    for (const playerId of Array.isArray(e.playerIds) ? e.playerIds : []) {
      const pid = String(playerId || '').trim();
      if (pid) flags[pid] = true;
    }
    (ctx.state as any).skipNextUntapStepByPlayer = flags;
    ctx.bumpSeq();
    return true;
  }
  if (type === 'grantSkipNextCombat') {
    const effects = Array.isArray((ctx.state as any).skipNextCombatPhaseEffects) ? [...(ctx.state as any).skipNextCombatPhaseEffects] : [];
    effects.push(e.effect);
    (ctx.state as any).skipNextCombatPhaseEffects = effects;
    ctx.bumpSeq();
    return true;
  }
  if (type === 'setPlayerHasLost') {
    const playerId = String(e.playerId || '').trim();
    (ctx.state as any).players = ((ctx.state as any).players || []).map((player: any) =>
      String(player?.id || '') === playerId ? { ...player, hasLost: true } : player,
    );
    if (e.winner) {
      (ctx.state as any).winner = e.winner;
      (ctx.state as any).status = 'finished';
    }
    ctx.bumpSeq();
    return true;
  }
  if (type === 'setDayNight') {
    const to = String(e.to || '').trim();
    if (to === 'day' || to === 'night') setDayNightState(ctx.state, to, ctx);
    ctx.bumpSeq();
    return true;
  }
  if (type === 'createEmblem') {
    const playerId = String(e.playerId || '').trim();
    (ctx.state as any).players = ((ctx.state as any).players || []).map((player: any) => {
      if (String(player?.id || '') !== playerId) return player;
      const emblems = Array.isArray(player.emblems) ? [...player.emblems] : [];
      emblems.push(e.emblem);
      return { ...player, emblems };
    });
    ctx.bumpSeq();
    return true;
  }
  return false;
}
