/**
 * Special-case attach handlers extracted to keep oracleIRExecutorAttachStepHandlers.ts under 40KB:
 * 1. "For each Aura attached to you, attach it to an opponent of your choice" (The Unluckiest Planeswalker).
 * 2. "attach an Equipment that was attached to this permanent to that creature" (Zack Fair).
 *
 * Public: tryApplySpecialAttachStep
 */
import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { attachExistingBattlefieldPermanentToTarget } from './oracleIRExecutorZoneOps';
import { getSourceLastKnownPermanent } from './oracleIRExecutorSourceLastKnown';

export type SpecialAttachResult =
  | { readonly applied: true; readonly state: GameState; readonly log: readonly string[] }
  | {
      readonly applied: false;
      readonly message: string;
      readonly reason: 'unsupported_selector' | 'impossible_action' | 'player_choice_required';
      readonly options?: { readonly classification?: 'unsupported' | 'player_choice' | 'invalid_input' };
    };

function norm(text: unknown): string {
  return String(text || '')
    .replace(/[\u2019']/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[.]+$/g, '');
}

function isAuraPermanent(perm: any): boolean {
  const tl = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
  return /\baura\b/.test(tl);
}

function isEquipmentPermanent(perm: any): boolean {
  const tl = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
  return /\bequipment\b/.test(tl);
}

export function tryApplySpecialAttachStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'attach' }>,
  ctx: OracleIRExecutionContext,
): SpecialAttachResult | null {
  const attachmentText = norm(step.attachment?.kind === 'raw' ? step.attachment.text : '');
  const toText = norm(step.to?.kind === 'raw' ? step.to.text : '');
  const controllerId = String(ctx.controllerId || '').trim();
  const battlefield = (state.battlefield || []) as BattlefieldPermanent[];

  // 1. "For each Aura attached to you, attach it to an opponent of your choice"
  if (
    /^(?:each|all) auras? attached to you$/.test(attachmentText)
    && /^(?:an opponent of your choice|an opponent|target opponent)$/.test(toText)
  ) {
    const attachedToYou = battlefield.filter(
      (perm: any) => isAuraPermanent(perm) && String(perm?.attachedTo || '').trim() === controllerId
    );
    if (attachedToYou.length === 0) {
      return { applied: true, state, log: [`No Auras attached to ${controllerId} to move`] };
    }
    const opponents = (state.players || []).filter(
      (p: any) => String(p?.id || '').trim() !== controllerId && !p?.hasLost
    );
    if (opponents.length === 0) {
      return { applied: true, state, log: ['No opponents available to attach Auras to'] };
    }
    const oppIds = new Set(opponents.map((p: any) => String(p.id).trim()));
    const preferred = [
      String(ctx.targetPlayerId || '').trim(),
      String(ctx.selectorContext?.targetPlayerId || '').trim(),
      ...((ctx.selectorContext as any)?.chosenPlayerIds || []).map((id: any) => String(id || '').trim()),
    ].find((id) => id && oppIds.has(id));
    const chosenOpponentId = preferred || (opponents.length === 1 ? String(opponents[0].id).trim() : '');
    if (!chosenOpponentId) {
      return {
        applied: false,
        message: `Skipped attach (needs opponent choice): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    const movedIds = new Set(attachedToYou.map((p: any) => String(p.id).trim()));
    const nextBattlefield = battlefield.map((perm: any) =>
      movedIds.has(String(perm?.id || '').trim()) ? { ...perm, attachedTo: chosenOpponentId } : perm
    );
    return {
      applied: true,
      state: { ...(state as any), battlefield: nextBattlefield } as GameState,
      log: [`Attached ${movedIds.size} Aura(s) to ${chosenOpponentId}`],
    };
  }

  // 2. "attach an Equipment that was attached to this permanent to that creature"
  const eqMatch = attachmentText.match(
    /^(an|one|each|all|any number of)\s+equipments?\s+that (?:was|were) attached to (?:this (?:creature|permanent)|it)$/
  );
  if (eqMatch) {
    const quantifier = eqMatch[1];
    const sourceId = String(ctx.sourceId || '').trim();
    const lastKnown = getSourceLastKnownPermanent(state, ctx);
    const lastKnownAttachments = new Set<string>(
      Array.isArray(lastKnown?.attachments)
        ? lastKnown.attachments.map((id: any) => String(id || '').trim()).filter(Boolean)
        : []
    );
    const candidates = battlefield.filter((perm: any) => {
      if (!isEquipmentPermanent(perm)) return false;
      const pid = String(perm?.id || '').trim();
      if (sourceId && String(perm?.attachedTo || '').trim() === sourceId) return true;
      return pid ? lastKnownAttachments.has(pid) : false;
    });
    if (candidates.length === 0) {
      return { applied: true, state, log: ['No Equipment was attached to source permanent'] };
    }
    const destId = String(
      ctx.targetCreatureId || ctx.targetPermanentId || ctx.selectorContext?.targetCreatureId || ctx.selectorContext?.targetPermanentId || ''
    ).trim();
    if (!destId || !battlefield.some((p: any) => String(p?.id || '').trim() === destId)) {
      return { applied: true, state, log: ['No valid destination creature for Equipment'] };
    }
    let toAttach = candidates;
    if ((quantifier === 'an' || quantifier === 'one') && candidates.length > 1) {
      const chosen = new Set(
        ((ctx.selectorContext as any)?.chosenObjectIds || []).map((id: any) => String(id || '').trim())
      );
      const picked = candidates.find((p: any) => chosen.has(String(p.id).trim()));
      if (!picked) {
        return {
          applied: false,
          message: `Skipped attach (needs Equipment choice): ${step.raw}`,
          reason: 'player_choice_required',
          options: { classification: 'player_choice' },
        };
      }
      toAttach = [picked];
    }
    let workingState = state;
    const logs: string[] = [];
    for (const eq of toAttach) {
      const res = attachExistingBattlefieldPermanentToTarget(workingState, String((eq as any).id), destId);
      if (res.kind === 'applied') {
        workingState = res.state;
        logs.push(...res.log);
      }
    }
    return {
      applied: true,
      state: workingState,
      log: logs.length > 0 ? logs : [`Attached ${toAttach.length} Equipment to ${destId}`],
    };
  }

  // 3. 'attach that card to target creature' after search_named_card_from_zones (e.g., Arachnus Spinner)
  if (
    /^(?:that card|that aura|that equipment)$/.test(attachmentText)
    && /^target creature\b/.test(toText)
  ) {
    const moved = Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : [];
    const targetId = String(
      ctx.targetCreatureId
      || ctx.selectorContext?.targetCreatureId
      || ctx.lastReferencedPermanentId
      || ''
    ).trim();
    if (moved.length === 0) {
      return { applied: true, state, log: ['No searched card entered the battlefield to attach'] };
    }
    const movedId = String(moved[0]?.id || moved[0]?.card?.id || '').trim();
    const attachmentPerm = battlefield.find(
      (p: any) => String(p?.id || '').trim() === movedId || String(p?.card?.id || '').trim() === movedId
    );
    if (!attachmentPerm || !targetId) {
      return { applied: true, state, log: ['Searched attachment or target creature not on battlefield'] };
    }
    const attached = attachExistingBattlefieldPermanentToTarget(state, String((attachmentPerm as any).id), targetId);
    if (attached.kind !== 'applied') {
      return { applied: true, state, log: ['Could not attach searched card to target creature'] };
    }
    return { applied: true, state: attached.state, log: attached.log };
  }

  // 4. 'You may attach an Equipment you control to it' (Nahiri, Heir of the Ancients / Nahiri, the Lithomancer)
  if (
    /^(?:an? )?equipment you control$/.test(attachmentText)
    && /^(?:it|that creature|that token)$/.test(toText)
  ) {
    const createdIds = Array.isArray((ctx as any).lastCreatedTokenIds) ? (ctx as any).lastCreatedTokenIds : [];
    const createdTokens = Array.isArray((ctx as any).lastCreatedTokens) ? (ctx as any).lastCreatedTokens : [];
    const tokenFallbackId = String(
      createdIds[0]
      || createdTokens[0]?.id
      || ctx.lastReferencedPermanentId
      || ctx.targetCreatureId
      || ctx.selectorContext?.targetCreatureId
      || ''
    ).trim();
    const targetPerm = tokenFallbackId
      ? battlefield.find((p: any) => String(p?.id || '').trim() === tokenFallbackId)
      : [...battlefield].reverse().find((p: any) => String(p?.controller || '').trim() === controllerId && p?.isToken);
    const controlledEquips = battlefield.filter(
      (p: any) => String(p?.controller || '').trim() === controllerId && isEquipmentPermanent(p)
    );
    if (!targetPerm || controlledEquips.length === 0) {
      return { applied: true, state, log: ['No controlled Equipment or target creature to attach'] };
    }
    const chosenEquip = controlledEquips.find((p: any) => !p?.attachedTo) || controlledEquips[0];
    const attached = attachExistingBattlefieldPermanentToTarget(state, String((chosenEquip as any).id), String((targetPerm as any).id));
    if (attached.kind !== 'applied') {
      return { applied: true, state, log: ['Could not attach Equipment to target creature'] };
    }
    return { applied: true, state: attached.state, log: attached.log };
  }

  return null;
}
