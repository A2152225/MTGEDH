// Origin parent: oracleIRExecutorMainLoopCoinDieDrawSteps.ts
// Venture into dungeon, planeswalk, and chaos ensues main-loop steps and their follow-up abilities.

import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { parseOracleTextToIR } from './oracleIRParser';
import {
  applyChaosEnsuesStep,
  applyPlaneswalkStep,
  applyVentureIntoDungeonStep,
} from './oracleIRExecutorPlayerStepHandlers';
import type { MainLoopStepFamilyCtx } from './oracleIRExecutorMainLoopStepTypes';

type MainLoopDungeonPlanechaseState = {
  readonly step: OracleEffectStep;
  nextState: MainLoopStepFamilyCtx['nextState'];
  currentCtx: MainLoopStepFamilyCtx['currentCtx'];
  readonly applyHandledStepResult: MainLoopStepFamilyCtx['applyHandledStepResult'];
  readonly recurse: MainLoopStepFamilyCtx['recurse'];
  readonly options: MainLoopStepFamilyCtx['options'];
  readonly log: MainLoopStepFamilyCtx['log'];
  readonly appliedSteps: MainLoopStepFamilyCtx['appliedSteps'];
  readonly skippedSteps: MainLoopStepFamilyCtx['skippedSteps'];
  readonly automationGaps: MainLoopStepFamilyCtx['automationGaps'];
  readonly pendingOptionalSteps: MainLoopStepFamilyCtx['pendingOptionalSteps'];
  readonly absorbExecutionReplayMutations: MainLoopStepFamilyCtx['absorbExecutionReplayMutations'];
};

export function applyMainLoopDungeonAndPlanechaseSteps(state: MainLoopDungeonPlanechaseState): void {
  const {
    step,
    applyHandledStepResult,
    recurse,
    options,
    log,
    appliedSteps,
    skippedSteps,
    automationGaps,
    pendingOptionalSteps,
    absorbExecutionReplayMutations,
  } = state;

  switch (step.kind) {
      case 'venture_into_dungeon': {
        const result = applyVentureIntoDungeonStep(state.nextState, step, state.currentCtx);
        const applied = applyHandledStepResult(step, result);
        if (!applied) break;

        const dungeonRoomEffectText = String((result as any).lastDungeonRoomEffectText || '').trim();
        if (!dungeonRoomEffectText) break;

        const dungeonName = String((result as any).lastDungeonName || 'Dungeon').trim() || 'Dungeon';
        const dungeonRoomName = String((result as any).lastDungeonRoomName || 'Room').trim() || 'Room';
        const roomIr = parseOracleTextToIR(dungeonRoomEffectText, `${dungeonName} - ${dungeonRoomName}`);
        const roomSteps = roomIr.abilities.flatMap(ability => ability.steps);
        if (roomSteps.length === 0) break;

        const roomResult = recurse(state.nextState, roomSteps, state.currentCtx, options);
        state.nextState = roomResult.state;
        log.push(`[oracle-ir] Resolved dungeon room ability from ${dungeonName} (${dungeonRoomName})`);
        log.push(...roomResult.log);
        appliedSteps.push(...roomResult.appliedSteps);
        skippedSteps.push(...roomResult.skippedSteps);
        automationGaps.push(...roomResult.automationGaps);
        pendingOptionalSteps.push(...roomResult.pendingOptionalSteps);
        absorbExecutionReplayMutations(roomResult);
        break;
      }
      case 'planeswalk': {
        const result = applyPlaneswalkStep(state.nextState, step, state.currentCtx);
        const applied = applyHandledStepResult(step, result);
        if (!applied) break;

        const phenomena = Array.isArray((state.nextState as any)?.lastPlaneswalkPhenomena)
          ? [...(state.nextState as any).lastPlaneswalkPhenomena]
          : [];
        delete (state.nextState as any).lastPlaneswalkPhenomena;

        for (const phenomenon of phenomena) {
          const phenomenonOracle = String(
            phenomenon?.oracle_text || phenomenon?.card?.oracle_text || '',
          ).trim();
          if (!phenomenonOracle) continue;
          const phenomenonIr = parseOracleTextToIR(
            phenomenonOracle,
            String(phenomenon?.name || phenomenon?.card?.name || 'Phenomenon'),
          );
          const encounterSteps = phenomenonIr.abilities
            .filter((ability) => {
              const condition = String((ability as any)?.triggerCondition || '').trim().toLowerCase();
              return condition.startsWith('you encounter') || condition.startsWith('you planeswalk here');
            })
            .flatMap((ability) => ability.steps);
          if (encounterSteps.length === 0) continue;
          const encounterCtx: OracleIRExecutionContext = {
            ...state.currentCtx,
            sourceId: String(phenomenon?.id || phenomenon?.card?.id || state.currentCtx.sourceId || '').trim() || state.currentCtx.sourceId,
            sourceName: String(phenomenon?.name || phenomenon?.card?.name || state.currentCtx.sourceName || '').trim() || state.currentCtx.sourceName,
          };
          const encounterResult = recurse(state.nextState, encounterSteps, encounterCtx, options);
          state.nextState = encounterResult.state;
          log.push(`[oracle-ir] Replayed encounter for ${String(phenomenon?.name || 'Phenomenon')}`);
          log.push(...encounterResult.log);
          appliedSteps.push(...encounterResult.appliedSteps);
          skippedSteps.push(...encounterResult.skippedSteps);
          automationGaps.push(...encounterResult.automationGaps);
          pendingOptionalSteps.push(...encounterResult.pendingOptionalSteps);
          absorbExecutionReplayMutations(encounterResult);
        }

        const plane = (state.nextState as any)?.currentPlane ?? (state.nextState as any)?.activePlane ?? null;
        const planeOracle = String(plane?.oracle_text || plane?.card?.oracle_text || '').trim();
        if (planeOracle) {
          const planeIr = parseOracleTextToIR(
            planeOracle,
            String(plane?.name || plane?.card?.name || 'Plane'),
          );
          const hereSteps = planeIr.abilities
            .filter((ability) => {
              const condition = String((ability as any)?.triggerCondition || '').trim().toLowerCase();
              return (
                condition === 'you planeswalk here'
                || condition.startsWith('you planeswalk to ')
                || condition.startsWith('you planeswalk here')
              );
            })
            .flatMap((ability) => ability.steps);
          if (hereSteps.length > 0) {
            const hereCtx: OracleIRExecutionContext = {
              ...state.currentCtx,
              sourceId: String(plane?.id || plane?.card?.id || state.currentCtx.sourceId || '').trim() || state.currentCtx.sourceId,
              sourceName: String(plane?.name || plane?.card?.name || state.currentCtx.sourceName || '').trim() || state.currentCtx.sourceName,
            };
            const hereResult = recurse(state.nextState, hereSteps, hereCtx, options);
            state.nextState = hereResult.state;
            log.push(`[oracle-ir] Replayed planeswalk-here for ${String(plane?.name || 'Plane')}`);
            log.push(...hereResult.log);
            appliedSteps.push(...hereResult.appliedSteps);
            skippedSteps.push(...hereResult.skippedSteps);
            automationGaps.push(...hereResult.automationGaps);
            pendingOptionalSteps.push(...hereResult.pendingOptionalSteps);
            absorbExecutionReplayMutations(hereResult);
          }
        }
        break;
      }
      case 'chaos_ensues': {
        const result = applyChaosEnsuesStep(state.nextState, step, state.currentCtx);
        const applied = applyHandledStepResult(step, result);
        if (!applied) break;

        const plane = (state.nextState as any)?.currentPlane ?? (state.nextState as any)?.activePlane ?? null;
        const planeOracle = String(plane?.oracle_text || plane?.card?.oracle_text || '').trim();
        if (!planeOracle) break;

        // Prefer modern "chaos ensues" phrasing; normalize CHAOS rolls inline.
        const normalizedOracle = planeOracle
          .replace(/whenever you roll \{CHAOS\},?/gi, 'Whenever chaos ensues,')
          .replace(/(^|\n)\s*\{CHAOS\}\s*(?=\S)/gi, '$1Whenever chaos ensues, ');
        const planeIr = parseOracleTextToIR(
          normalizedOracle,
          String(plane?.name || plane?.card?.name || state.currentCtx.sourceName || 'Plane'),
        );
        const chaosSteps = planeIr.abilities
          .filter((ability) => {
            const condition = String((ability as any)?.triggerCondition || '').trim().toLowerCase();
            return condition === 'chaos ensues' || condition === 'you roll {chaos}';
          })
          .flatMap((ability) => ability.steps);
        if (chaosSteps.length === 0) break;

        const chaosCtx: OracleIRExecutionContext = {
          ...state.currentCtx,
          sourceId: String(plane?.id || plane?.card?.id || state.currentCtx.sourceId || '').trim() || state.currentCtx.sourceId,
          sourceName: String(plane?.name || plane?.card?.name || state.currentCtx.sourceName || '').trim() || state.currentCtx.sourceName,
        };
        const chaosResult = recurse(state.nextState, chaosSteps, chaosCtx, options);
        state.nextState = chaosResult.state;
        log.push(`[oracle-ir] Replayed chaos ensues for ${String(plane?.name || plane?.card?.name || 'Plane')}`);
        log.push(...chaosResult.log);
        appliedSteps.push(...chaosResult.appliedSteps);
        skippedSteps.push(...chaosResult.skippedSteps);
        automationGaps.push(...chaosResult.automationGaps);
        pendingOptionalSteps.push(...chaosResult.pendingOptionalSteps);
        absorbExecutionReplayMutations(chaosResult);
        break;
      }
  }
}
