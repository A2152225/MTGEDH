// Resolution-time destination prompt for Aura/Equipment re-attachment steps
// ("Attach target Aura attached to a creature to another creature", etc.).
// Resolution-time choices have mandatory: true (no Cancel).

import type { BattlefieldPermanent, PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type { OracleIRExecutionContext } from '../../../../../rules-engine/src/oracleIRExecutionTypes.js';
import { splitAttachClauseBody } from '../../../../../rules-engine/src/oracleIRParserUtils.js';
import { hasExecutorClass } from '../../../../../rules-engine/src/oracleIRExecutorPermanentUtils.js';
import { canPermanentLegallyAttachTo } from '../../../../../rules-engine/src/oracleIRExecutorAttachLegality.js';
import { ResolutionStepType } from '../../resolution/index.js';

function norm(value: string): string {
  return String(value || '')
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function parseAttachParts(step: Extract<OracleEffectStep, { kind: 'attach' }>): { attachmentText: string; targetText: string } | null {
  const attachmentText = String((step.attachment as any)?.text || '').trim();
  const targetText = String((step.to as any)?.text || '').trim();
  if (attachmentText && targetText && !/^(?:up|one)$/i.test(attachmentText)) {
    return { attachmentText, targetText };
  }
  const raw = String(step.raw || '').trim();
  const body = raw.replace(/^you\s+may\s+/i, '').replace(/^attach\s+/i, '').trim();
  const split = splitAttachClauseBody(body);
  if (!split) return null;
  return { attachmentText: split.attachmentRaw, targetText: split.toRaw };
}

function resolveAttachmentAura(
  battlefield: BattlefieldPermanent[],
  attachmentText: string,
  irCtx?: OracleIRExecutionContext,
): BattlefieldPermanent | null {
  const chosenIds = Array.isArray(irCtx?.selectorContext?.chosenObjectIds)
    ? irCtx!.selectorContext!.chosenObjectIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const candidateIds = [
    ...chosenIds,
    String(irCtx?.targetPermanentId || '').trim(),
    String(irCtx?.targetCreatureId || '').trim(),
  ].filter(Boolean);

  for (const id of candidateIds) {
    const perm = battlefield.find((p) => String((p as any)?.id || '').trim() === id);
    if (perm && (hasExecutorClass(perm as any, 'aura') || hasExecutorClass(perm as any, 'equipment'))) {
      return perm;
    }
  }

  const normalized = norm(attachmentText);
  if (/^target aura attached to a /.test(normalized)) {
    const attachedAuras = battlefield.filter(
      (p) => hasExecutorClass(p as any, 'aura') && Boolean(String((p as any)?.attachedTo || '').trim()),
    );
    if (attachedAuras.length === 1) return attachedAuras[0]!;
  }
  return null;
}

export function buildAttachDestinationPrompt(
  state: any,
  step: OracleEffectStep,
  params: {
    controller: PlayerID;
    sourceName: string;
    sourceId?: string;
    irCtx?: OracleIRExecutionContext;
  },
): Record<string, unknown> | null {
  if (step.kind !== 'attach') return null;
  const parsed = parseAttachParts(step);
  if (!parsed) return null;

  const targetNorm = norm(parsed.targetText);
  const isAnotherCreature = /^another creature$/.test(targetNorm);
  const isSameController = /^another permanent with the same controller$/.test(targetNorm);
  const isSameType = /^another permanent of that type$/.test(targetNorm);
  const isAnotherPermanent = /^another permanent$/.test(targetNorm);
  if (!isAnotherCreature && !isSameController && !isSameType && !isAnotherPermanent) {
    return null;
  }

  const battlefield = (Array.isArray(state?.battlefield) ? state.battlefield : []) as BattlefieldPermanent[];
  const attachmentPerm = resolveAttachmentAura(battlefield, parsed.attachmentText, params.irCtx);
  if (!attachmentPerm) return null;

  const attachmentId = String((attachmentPerm as any)?.id || '').trim();
  const hostId = String((attachmentPerm as any)?.attachedTo || '').trim();
  const hostPerm = hostId
    ? battlefield.find((p) => String((p as any)?.id || '').trim() === hostId)
    : undefined;
  const hostController = String((hostPerm as any)?.controller || params.controller || '').trim();
  const hostIsCreature = Boolean(hostPerm && hasExecutorClass(hostPerm as any, 'creature'));
  const hostIsLand = Boolean(hostPerm && hasExecutorClass(hostPerm as any, 'land'));

  const validTargets = battlefield
    .filter((perm) => {
      const id = String((perm as any)?.id || '').trim();
      if (!id || id === attachmentId || (hostId && id === hostId)) return false;
      if (isAnotherCreature && !hasExecutorClass(perm as any, 'creature')) return false;
      if (isSameController && String((perm as any)?.controller || '').trim() !== hostController) return false;
      if (isSameType) {
        if (hostIsCreature && !hasExecutorClass(perm as any, 'creature')) return false;
        if (hostIsLand && !hasExecutorClass(perm as any, 'land')) return false;
        if (!hostIsCreature && !hostIsLand) return false;
      }
      if (!canPermanentLegallyAttachTo(attachmentPerm, perm)) return false;
      return true;
    })
    .map((perm) => {
      const id = String((perm as any)?.id || '').trim();
      const label = String((perm as any)?.card?.name || (perm as any)?.name || id).trim() || id;
      return {
        id,
        label,
        type: isAnotherCreature ? 'creature' : 'permanent',
        controller: String((perm as any)?.controller || '').trim(),
      };
    });

  if (validTargets.length === 0) return null;

  const auraName = String((attachmentPerm as any)?.card?.name || (attachmentPerm as any)?.name || 'Aura').trim();
  return {
    type: ResolutionStepType.TARGET_SELECTION,
    playerId: params.controller,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    description: `${params.sourceName}: Choose ${parsed.targetText} to attach ${auraName} to`,
    mandatory: true,
    validTargets,
    targetTypes: [isAnotherCreature ? 'creature' : 'permanent'],
    minTargets: 1,
    maxTargets: 1,
    targetDescription: parsed.targetText,
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrPreserveChosenObjectIds: [attachmentId],
  };
}
