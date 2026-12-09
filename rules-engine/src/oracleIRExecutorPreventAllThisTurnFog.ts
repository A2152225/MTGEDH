// Origin: oracleIRExecutorPreventDamageStep.ts
// Cluster: "Prevent all [combat] damage that would be dealt this turn [by/to ...]"
// Public entry: tryApplyPreventAllThisTurnFog.

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import {
  createGlobalCombatDamagePreventionEffect,
  registerDamagePreventionEffect,
} from './oracleIRDamagePrevention';
import type { PreventDamageStepHandlerResult } from './oracleIRExecutorDamageStepHandlers-handlers/oracleIRExecutorDamagePreventionStepTypes';
import { normalizeCreatureTypeWord } from '../../shared/src/creatureTypes';

type SourceLimit = NonNullable<import('../../shared/src').DamagePreventionEffect['sourceLimit']>;

function normalize(raw: string): string {
  return String(raw || '').replace(/\u2019/g, "'").replace(/\.+$/g, '').trim().toLowerCase();
}

function typeWord(word: string): string {
  return normalizeCreatureTypeWord(word) || word;
}

function parseSourceLimit(text: string): SourceLimit | null {
  const clause = text.trim().toLowerCase();
  if (clause === 'creatures') return { creature: true };
  if (clause === 'creatures you control') return { creature: true, controller: 'you' };
  if (/^creatures (?:your opponents|an opponent|target opponent) controls?$/.test(clause)) {
    return { creature: true, controller: 'opponent' };
  }
  if (clause === 'attacking creatures') return { creature: true, attacking: true };
  const power = clause.match(/^creatures with power (\d+) or less$/);
  if (power) return { creature: true, powerAtMost: Number(power[1]) };
  const missing = clause.match(/^creatures without ([a-z]+)$/);
  if (missing) return { creature: true, missingKeyword: missing[1] };
  if (clause === 'creatures with no +1/+1 counters on them') return { creature: true, noPlusOnePlusOneCounters: true };
  const excludedCreatures = clause.match(/^non-([a-z-]+) creatures$/);
  if (excludedCreatures) return { creature: true, excludeTypes: [typeWord(excludedCreatures[1])] };
  const excludedSources = clause.match(/^non-([a-z-]+) sources$/);
  if (excludedSources) return { excludeTypes: [typeWord(excludedSources[1])] };
  const otherThan = clause.match(/^creatures other than ([a-z]+) and ([a-z]+)$/);
  if (otherThan) return { creature: true, excludeTypes: [typeWord(otherThan[1]), typeWord(otherThan[2])] };
  return null;
}

function sourcePermanentId(state: GameState, ctx: OracleIRExecutionContext): string {
  const sourceId = String(ctx.sourceId || '').trim();
  if (!sourceId) return '';
  const permanent = (state.battlefield || []).find((entry: any) => String(entry?.id || '').trim() === sourceId) as any;
  if (!permanent) return '';
  if (/\bcreature\b/i.test(String(permanent?.type_line || permanent?.card?.type_line || ''))) return sourceId;
  const host = String(permanent?.attachedTo || permanent?.enchanting || '').trim();
  return host || sourceId;
}

export function tryApplyPreventAllThisTurnFog(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'prevent_damage' }>,
  ctx: OracleIRExecutionContext,
): PreventDamageStepHandlerResult | null {
  const raw = normalize(String(step.raw || ''));
  const byTurn = raw.match(/^prevent all (combat )?damage that would be dealt this turn(?: by (.+))?$/);
  const byNamedThisTurn = raw.match(/^prevent all (combat )?damage that would be dealt by (.+) this turn$/);
  const toTurn = raw.match(/^prevent all (combat )?damage that would be dealt (?:to (.+) this turn|this turn to (.+))$/);
  const wouldDeal = raw.match(/^prevent all (combat )?damage that (.+) would deal(?: to (.+))? this turn$/);
  if (!byTurn && !toTurn && !wouldDeal && !byNamedThisTurn) return null;

  const combatOnly = Boolean((byTurn || toTurn || wouldDeal || byNamedThisTurn)?.[1]);
  let sourceLimit: SourceLimit | undefined;
  let recipientScope: 'any-creature' | 'your-creatures' | 'players' | undefined;
  let targetPermanentId: string | undefined;

  const bySourceText = String(byTurn?.[2] || byNamedThisTurn?.[2] || '').trim();
  if (bySourceText) {
    const parsed = parseSourceLimit(bySourceText);
    if (!parsed) return null;
    sourceLimit = parsed;
  }
  const toRecipient = String(toTurn?.[2] || toTurn?.[3] || '').trim();
  if (toRecipient) {
    const recipient = toRecipient;
    if (recipient === 'this creature' || recipient === 'this permanent' || recipient === 'it' || recipient === 'enchanted creature') {
      targetPermanentId = sourcePermanentId(state, ctx);
      if (!targetPermanentId) return null;
    } else if (recipient === 'creatures') {
      recipientScope = 'any-creature';
    } else if (recipient === 'creatures you control') {
      recipientScope = 'your-creatures';
    } else {
      return null;
    }
  }
  if (wouldDeal) {
    const subject = String(wouldDeal[2] || '').trim();
    const recipient = String(wouldDeal[3] || '').trim();
    if (subject === 'creatures' && recipient === 'players') {
      sourceLimit = { creature: true };
      recipientScope = 'players';
    } else if (subject === 'black sources and red sources' || subject === 'black and/or red sources') {
      // Handled by the color shield path when the recipient is simple; leave colored choice text alone.
      return null;
    } else {
      return null;
    }
  }

  const base = createGlobalCombatDamagePreventionEffect({
    state,
    sourceId: ctx.sourceId,
    sourceName: ctx.sourceName,
    controllerId: ctx.controllerId,
    description: String(step.raw || raw),
  });
  const effect = {
    ...base,
    combatOnly: combatOnly || undefined,
    ...(sourceLimit ? { sourceLimit } : {}),
    ...(recipientScope ? { recipientScope } : {}),
    ...(targetPermanentId ? { targetPermanentId } : {}),
  };
  return {
    applied: true,
    state: registerDamagePreventionEffect(state, effect),
    log: [String(step.raw || raw)],
  };
}
