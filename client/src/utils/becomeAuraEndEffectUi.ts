// client/src/utils/becomeAuraEndEffectUi.ts
// Licid special action "You may pay {U} to end this effect."
// The server lists per-viewer actions on the game view as `becomeAuraEndEffectActions`
// (see gameStateEmitNormalize) and applies the action on socket event `endBecomeAuraEffect`.

export const BECOME_AURA_END_EFFECT_EVENT = 'endBecomeAuraEffect';
export const BECOME_AURA_END_EFFECT_PREFIX = 'become-aura-end-';

export type BecomeAuraEndEffectUnpayableReason = 'no_priority' | 'insufficient_mana';

export interface BecomeAuraEndEffectAction {
  playableId: string;
  permanentId: string;
  playerId: string;
  cardName: string;
  /** Mana cost string, e.g. "{U}". */
  cost: string;
  attachedTo: string;
  label: string;
  payable: boolean;
  unpayableReason?: BecomeAuraEndEffectUnpayableReason;
}

export function readBecomeAuraEndEffectActions(view: unknown): BecomeAuraEndEffectAction[] {
  if (!view || typeof view !== 'object') return [];
  const raw = (view as { becomeAuraEndEffectActions?: unknown }).becomeAuraEndEffectActions;
  if (!Array.isArray(raw)) return [];
  const out: BecomeAuraEndEffectAction[] = [];
  for (const entry of raw) {
    const action = normalizeBecomeAuraEndEffectAction(entry);
    if (action) out.push(action);
  }
  return out;
}

export function normalizeBecomeAuraEndEffectAction(entry: unknown): BecomeAuraEndEffectAction | null {
  if (!entry || typeof entry !== 'object') return null;
  const rec = entry as Record<string, unknown>;
  const permanentId = String(rec.permanentId ?? '').trim();
  const cost = String(rec.cost ?? '').trim();
  if (!permanentId || !cost) return null;
  const unpayableReason = rec.unpayableReason === 'no_priority' || rec.unpayableReason === 'insufficient_mana'
    ? rec.unpayableReason
    : undefined;
  const payable = rec.payable === true;
  const label = String(rec.label ?? '').trim() || "Pay " + cost + ": end effect";
  return {
    playableId: String(rec.playableId ?? '').trim() || (BECOME_AURA_END_EFFECT_PREFIX + permanentId),
    permanentId,
    playerId: String(rec.playerId ?? '').trim(),
    cardName: String(rec.cardName ?? '').trim() || permanentId,
    cost,
    attachedTo: String(rec.attachedTo ?? '').trim(),
    label,
    payable,
    ...(payable ? {} : { unpayableReason: unpayableReason ?? 'insufficient_mana' }),
  };
}

export function findBecomeAuraEndEffectAction(
  actions: readonly BecomeAuraEndEffectAction[] | undefined,
  permanentId: string | undefined,
): BecomeAuraEndEffectAction | undefined {
  const id = String(permanentId ?? '').trim();
  if (!id || !actions) return undefined;
  return actions.find((action) => action.permanentId === id);
}

export function becomeAuraEndEffectDisabledReason(
  action: BecomeAuraEndEffectAction | undefined,
): string | undefined {
  if (!action || action.payable) return undefined;
  if (action.unpayableReason === 'no_priority') return "You don't have priority";
  return "Can't pay its cost right now";
}

export function emitEndBecomeAuraEffect(
  emit: (event: string, payload: { gameId: string; permanentId: string }) => void,
  gameId: string | undefined,
  permanentId: string,
): boolean {
  const gid = String(gameId ?? '').trim();
  const pid = String(permanentId ?? '').trim();
  if (!gid || !pid) return false;
  emit(BECOME_AURA_END_EFFECT_EVENT, { gameId: gid, permanentId: pid });
  return true;
}