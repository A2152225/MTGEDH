/**
 * Executes double/triple/exchange life, behold, harness, and waterbend.
 * Origin parent: oracleIRExecutorMainLoopLateSteps.ts
 * Public entry: tryApplyKeywordActionLifeDesignation.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { MainLoopStepFamilyCtx } from './oracleIRExecutorMainLoopStepTypes';
import { adjustLife, resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { applyTemporarySetBasePowerToughness, getProcessedBattlefield, readPermanentPower, readPermanentToughness } from './oracleIRExecutorCreatureStepUtils';

const HANDLED = new Set(['double_life', 'triple_life', 'exchange_life', 'behold', 'harness', 'waterbend']);

function lifeOf(state: GameState, playerId: string): number {
  const player = (state.players || []).find((entry) => String(entry?.id || '') === String(playerId));
  return typeof (player as any)?.life === 'number' ? Number((player as any).life) : 0;
}

function becomeLife(
  state: GameState,
  playerId: PlayerID,
  total: number,
): { state: GameState; log: string[]; replayMutations: { kind: 'adjustLife'; playerId: PlayerID; delta: number }[] } {
  const delta = total - lifeOf(state, playerId);
  if (delta === 0) {
    return { state, log: [`${playerId}'s life total is already ${total}`], replayMutations: [] };
  }
  const adjusted = adjustLife(state, playerId, delta);
  return {
    state: adjusted.state,
    log: [...adjusted.log, `${playerId}'s life total becomes ${total}`],
    replayMutations: [{ kind: 'adjustLife', playerId, delta }],
  };
}

function qualityText(value: any): string {
  return `${String(value?.type_line || '')} ${String(value?.card?.type_line || '')}`.toLowerCase();
}

function matchesQuality(text: string, quality: string): boolean {
  const escaped = quality.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}s?\\b`, 'i').test(text);
}

function choice(message: string) {
  return {
    message,
    reason: 'player_choice_required',
    options: { classification: 'player_choice' },
  };
}

export function tryApplyKeywordActionLifeDesignation(
  loop: MainLoopStepFamilyCtx,
  step: OracleEffectStep,
): true | undefined {
  const kind = String(step.kind || '');
  if (!HANDLED.has(kind)) return undefined;
  const anyStep = step as any;
  const ctx = loop.currentCtx;
  const controllerId = loop.controllerId;

  if (kind === 'double_life' || kind === 'triple_life') {
    const players = resolvePlayers(loop.nextState, anyStep.who, ctx);
    if (players.length === 0) {
      loop.applyHandledStepResult(step, {
        message: `Skipped ${kind} (no player): ${anyStep.raw}`,
        reason: 'unsupported_player_selector',
        options: { classification: 'unsupported' },
      });
      return true;
    }
    const factor = kind === 'triple_life' ? 3 : 2;
    let state = loop.nextState;
    const log: string[] = [];
    const replayMutations: { kind: 'adjustLife'; playerId: PlayerID; delta: number }[] = [];
    for (const playerId of players) {
      const next = becomeLife(state, playerId, lifeOf(state, playerId) * factor);
      state = next.state;
      log.push(...next.log);
      replayMutations.push(...next.replayMutations);
    }
    loop.applyHandledStepResult(step, { applied: true, state, log, replayMutations });
    return true;
  }

  if (kind === 'exchange_life') {
    const rawExchange = String(anyStep.raw || '').replace(/\u2019/g, "'").trim();
    const statExchange = rawExchange.match(
      /^exchange\s+(your|target opponent's|target player's)\s+life total\s+with\s+(?:this (?:permanent|creature)|[a-z0-9 ,'-]+)'s\s+(power|toughness)\.?$/i,
    ) || rawExchange.match(
      /^exchange\s+(?:this (?:permanent|creature)|[a-z0-9 ,'-]+)'s\s+(power|toughness)\s+with\s+(your|target opponent's|target player's)\s+life total\.?$/i,
    );
    if (statExchange) {
      const firstIsPlayer = /^(?:your|target opponent's|target player's)$/i.test(String(statExchange[1] || ''));
      const playerPhrase = String(firstIsPlayer ? statExchange[1] : statExchange[2]).toLowerCase();
      const statKind = String(firstIsPlayer ? statExchange[2] : statExchange[1]).toLowerCase() as 'power' | 'toughness';
      const playerSelector = playerPhrase === 'your'
        ? { kind: 'you' as const }
        : playerPhrase === "target opponent's"
          ? { kind: 'target_opponent' as const }
          : { kind: 'target_player' as const };
      const players = resolvePlayers(loop.nextState, playerSelector, ctx);
      const sourceId = String(ctx.sourceId || '').trim();
      const processed = getProcessedBattlefield(loop.nextState as any);
      const perm = processed.find((entry: any) => String(entry?.id || '').trim() === sourceId)
        || (loop.nextState.battlefield || []).find((entry: any) => String((entry as any)?.id || '').trim() === sourceId);
      if (players.length !== 1 || !perm) {
        loop.applyHandledStepResult(step, {
          applied: true,
          state: loop.nextState,
          log: [`Skipped life/${statKind} exchange (missing player or source permanent on battlefield)`],
        });
        return true;
      }
      const targetPlayerId = players[0]!;
      const prevLife = lifeOf(loop.nextState, targetPlayerId);
      const prevStat = statKind === 'power' ? readPermanentPower(perm) : readPermanentToughness(perm);
      if (typeof prevStat !== 'number' || !Number.isFinite(prevStat)) {
        loop.applyHandledStepResult(step, {
          applied: true,
          state: loop.nextState,
          log: [`Skipped life/${statKind} exchange (could not determine ${statKind})`],
        });
        return true;
      }
      const lifeRes = becomeLife(loop.nextState, targetPlayerId, prevStat);
      const ptState = applyTemporarySetBasePowerToughness(
        lifeRes.state,
        sourceId,
        ctx,
        statKind === 'power' ? prevLife : null,
        statKind === 'toughness' ? prevLife : null,
        'static',
      ) || lifeRes.state;
      loop.applyHandledStepResult(step, {
        applied: true,
        state: ptState,
        log: [...lifeRes.log, `Exchanged ${targetPlayerId}'s life total (${prevLife}) with ${sourceId}'s ${statKind} (${prevStat})`],
        replayMutations: lifeRes.replayMutations,
      });
      return true;
    }
    if (/two target players exchange life totals/i.test(String(anyStep.raw || ''))) {
      const ids = (loop.nextState.players || [])
        .map((entry: any) => String(entry?.id || '').trim())
        .filter(Boolean);
      if (ids.length !== 2) {
        loop.applyHandledStepResult(step, choice(`Choose two players to exchange life totals: ${anyStep.raw}`));
        return true;
      }
      const left = lifeOf(loop.nextState, ids[0]);
      const right = lifeOf(loop.nextState, ids[1]);
      const first = becomeLife(loop.nextState, ids[0] as PlayerID, right);
      const second = becomeLife(first.state, ids[1] as PlayerID, left);
      loop.applyHandledStepResult(step, {
        applied: true,
        state: second.state,
        log: [...first.log, ...second.log],
        replayMutations: [...first.replayMutations, ...second.replayMutations],
      });
      return true;
    }
    const you = resolvePlayers(loop.nextState, anyStep.who, ctx);
    const them = resolvePlayers(loop.nextState, anyStep.with, ctx);
    if (you.length !== 1 || them.length !== 1 || you[0] === them[0]) {
      loop.applyHandledStepResult(step, {
        message: `Skipped exchange life (needs two players): ${anyStep.raw}`,
        reason: 'no_deterministic_target',
        options: { classification: 'ambiguous' },
      });
      return true;
    }
    const left = lifeOf(loop.nextState, you[0]);
    const right = lifeOf(loop.nextState, them[0]);
    const first = becomeLife(loop.nextState, you[0], right);
    const second = becomeLife(first.state, them[0], left);
    loop.applyHandledStepResult(step, {
      applied: true,
      state: second.state,
      log: [...first.log, ...second.log],
      replayMutations: [...first.replayMutations, ...second.replayMutations],
    });
    return true;
  }

  if (kind === 'behold') {
    const quality = String(anyStep.quality || '').trim().toLowerCase();
    const playerId = String(controllerId || '');
    const permanents = (loop.nextState.battlefield || []).filter((entry: any) => (
      String(entry?.controller || '') === playerId && matchesQuality(qualityText(entry), quality)
    ));
    const player = (loop.nextState.players || []).find((entry: any) => String(entry?.id || '') === playerId);
    const hand = (Array.isArray(player?.hand) ? player.hand : []).filter((card: any) => matchesQuality(qualityText(card), quality));
    const found = permanents.length + hand.length;
    if (!quality || found === 0) {
      loop.applyHandledStepResult(step, {
        message: `Skipped behold (no ${quality || 'quality'}): ${anyStep.raw}`,
        reason: 'failed_to_apply',
        options: { classification: 'invalid_input' },
      });
      return true;
    }
    if (found > 1) {
      loop.applyHandledStepResult(step, choice(`Behold asks which ${quality} to reveal or choose: ${anyStep.raw}`));
      return true;
    }
    const state = { ...(loop.nextState as any), beheldQuality: quality } as GameState;
    loop.applyHandledStepResult(step, {
      applied: true,
      state,
      log: [`Beheld a ${quality}`],
    }, () => {
      loop.currentCtx = {
        ...loop.currentCtx,
        beheldQuality: quality,
        selectorContext: { ...(loop.currentCtx.selectorContext || {}), beheldQuality: quality },
      };
    });
    return true;
  }

  if (kind === 'harness') {
    const targetText = String(anyStep.target?.text || '').toLowerCase();
    const self = targetText === 'this permanent' || targetText === 'this creature';
    const targetId = self
      ? String(ctx.sourceId || '')
      : String(ctx.targetPermanentId || ctx.targetCreatureId || '');
    if (!targetId) {
      loop.applyHandledStepResult(step, {
        message: `Skipped harness (no permanent): ${anyStep.raw}`,
        reason: 'no_deterministic_target',
        options: { classification: 'ambiguous' },
      });
      return true;
    }
    let found = false;
    const battlefield = (loop.nextState.battlefield || []).map((entry: any) => {
      if (String(entry?.id || '') !== targetId) return entry;
      found = true;
      return { ...entry, harnessed: true };
    });
    if (!found) {
      loop.applyHandledStepResult(step, {
        message: `Skipped harness (permanent not on the battlefield): ${anyStep.raw}`,
        reason: 'failed_to_apply',
        options: { classification: 'invalid_input' },
      });
      return true;
    }
    loop.applyHandledStepResult(step, {
      applied: true,
      state: { ...(loop.nextState as any), battlefield } as GameState,
      log: [`${targetId} became harnessed`],
    });
    return true;
  }

  const generic = Math.max(0, Number(anyStep.generic) || 0);
  const you = String(controllerId || '');
  const legal = (loop.nextState.battlefield || []).filter((entry: any) => {
    if (String(entry?.controller || '') !== you || entry?.tapped) return false;
    const typeLine = qualityText(entry);
    return /\bcreature\b/i.test(typeLine) || /\bartifact\b/i.test(typeLine);
  });
  if (generic <= 0 || legal.length === 0) {
    loop.applyHandledStepResult(step, {
      message: `Skipped waterbend (nothing to tap for {${generic}}): ${anyStep.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'invalid_input' },
    });
    return true;
  }
  if (legal.length > generic) {
    loop.applyHandledStepResult(step, choice(`Waterbend asks which permanents pay for {${generic}}: ${anyStep.raw}`));
    return true;
  }
  const tapIds = new Set(legal.map((entry: any) => String(entry?.id || '')));
  const battlefield = (loop.nextState.battlefield || []).map((entry: any) => (
    tapIds.has(String(entry?.id || '')) ? { ...entry, tapped: true } : entry
  ));
  loop.applyHandledStepResult(step, {
    applied: true,
    state: { ...(loop.nextState as any), battlefield, waterbendWasPaid: true } as GameState,
    log: [`Waterbend tapped ${legal.length} permanent(s) for {${generic}}`],
  }, () => {
    loop.currentCtx = {
      ...loop.currentCtx,
      waterbendWasPaid: true,
      selectorContext: { ...(loop.currentCtx.selectorContext || {}), waterbendWasPaid: true },
    };
  });
  return true;
}
