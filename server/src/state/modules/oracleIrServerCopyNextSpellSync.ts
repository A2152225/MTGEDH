// "Copy the next <spell> you cast this turn when you cast it" (Flamehold Grappler, Sea Gate Stormcaller).
// The executor defers the copy_spell step as a server_stack_copy_required gap, but there is no spell to copy
// yet: this registers next-cast copy entries (nextCastDelayedRiders, consumed by consumeDelayedSpellCopiesForCast)
// instead of letting the bridge copy a spell that is already on the stack.
// Origin parent: oracleIrServerCopySpellSync.ts (queueCopySpellStackPushFromOracleIRResult).
// Public entries: parseCopyNextSpellTarget, takeCopyNextSpellGaps.

import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../context.js';
import { registerNextCastEntries, type NextCastEntry, type NextCastSpellType } from './nextCastDelayedRiders.js';

type CopyStep = Extract<OracleEffectStep, { kind: 'copy_spell' }>;
type CopyGap = OracleIRExecutionResult['automationGaps'][number];

const WORDS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const NEXT_SPELL = /^next (instant or sorcery spell|instant spell|spell)(?: with mana value (\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten) or less)? you cast this turn$/i;

export function parseCopyNextSpellTarget(step: OracleEffectStep | undefined): { spellType: NextCastSpellType; maxManaValue?: number } | null {
  if (!step || step.kind !== 'copy_spell') return null;
  const target = (step as CopyStep).target as any;
  if (!target || target.kind !== 'raw') return null;
  const m = NEXT_SPELL.exec(String(target.text || '').trim().replace(/\s+/g, ' '));
  if (!m) return null;
  const kind = m[1].toLowerCase();
  const spellType: NextCastSpellType = kind === 'spell' ? 'any' : kind === 'instant spell' ? 'instant' : 'instant_or_sorcery';
  if (!m[2]) return { spellType };
  const mv = /^\d+$/.test(m[2]) ? Number(m[2]) : WORDS[m[2].toLowerCase()];
  return { spellType, maxManaValue: mv };
}

function sourceWasKicked(state: any, irCtx: OracleIRExecutionContext, sourceId: string): boolean {
  if ((irCtx as any)?.wasKicked === true) return true;
  if (!sourceId) return false;
  const perm = (Array.isArray(state?.battlefield) ? state.battlefield : []).find((p: any) => p && String(p.id || '') === sourceId);
  return perm?.wasKicked === true || perm?.kicked === true || perm?.card?.wasKicked === true;
}

const RETARGET_AFTER_NEXT_COPY = /copy the next [^.]*? you cast this turn when you cast it\.[^]*?\byou may choose new targets for the cop(?:y|ies)\b/i;

function retargetRiderInSourceText(state: any, params: { oracleText?: string; sourceItem?: any }, sourceId: string): boolean {
  const perm = sourceId ? (Array.isArray(state?.battlefield) ? state.battlefield : []).find((p: any) => p && String(p.id || '') === sourceId) : undefined;
  const texts = [params.oracleText, params.sourceItem?.description, params.sourceItem?.effect, perm?.card?.oracle_text];
  return texts.some((text) => RETARGET_AFTER_NEXT_COPY.test(String(text || '')));
}

/** Registers next-cast copies for "copy the next ... spell you cast this turn" gaps; returns the gaps it handled. */
export function takeCopyNextSpellGaps(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  gaps: readonly CopyGap[],
  params: { controller: string; sourceName?: string; sourceId?: string; irCtx: OracleIRExecutionContext; sourceItem?: any; oracleText?: string },
): CopyGap[] {
  const handled: CopyGap[] = [];
  for (const gap of gaps) {
    const step = (result.appliedSteps || []).find(
      (candidate) => candidate.kind === 'copy_spell' && String(candidate.raw || '') === String(gap.raw || ''),
    ) as CopyStep | undefined;
    const parsed = parseCopyNextSpellTarget(step);
    if (!step || !parsed) continue;
    const sourceId = String(params.sourceId || params.irCtx.sourceId || '').trim();
    const kickedCopies = Number((step as any).kickedCopies) || 0;
    const baseCount = (step as any).copies?.kind === 'number' ? Math.max(0, Number((step as any).copies.value) || 0) : 1;
    const count = kickedCopies > 0 && sourceWasKicked(state, params.irCtx, sourceId) ? kickedCopies : baseCount;
    const originId = String(params.sourceItem?.id || '').trim();
    const entry: NextCastEntry = {
      controllerId: String(params.controller || params.irCtx.controllerId || ''),
      spellType: parsed.spellType,
      sourceName: String(params.sourceName || params.irCtx.sourceName || 'Spell copy'),
      ...(sourceId ? { sourceId } : {}),
      ...(originId ? { originId: originId + ':' + String(gap.raw || '') } : {}),
      // A standalone "You may choose new targets for the copies." after a kicker rider is pruned as reminder text.
      allowRetargeting: (step as any).allowNewTargets === true
        || retargetRiderInSourceText(state, params, sourceId),
      ...(parsed.maxManaValue !== undefined ? { maxManaValue: parsed.maxManaValue } : {}),
    };
    registerNextCastEntries(state, Array.from({ length: count }, () => ({ ...entry })));
    if (ctx) (ctx as any).delayedSpellCopiesThisTurn = state.delayedSpellCopiesThisTurn;
    handled.push(gap);
  }
  return handled;
}
