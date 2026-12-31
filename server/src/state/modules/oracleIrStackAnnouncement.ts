/**
 * Stack cast/copy and spell/ability IR context bridge. Entry points:
 * announceStackTargets, restoreCastAnnouncement, forkStackCopy, retargetStackItem, stackInputContext.
 * Stack metadata contains public target positions only. Paid object slots refer
 * to existing event-backed LKI; never copy those snapshots onto the public card.
 */
import { randomUUID } from 'node:crypto';
import { readPermanentTimestamp, stampMissingPermanentTimestamps } from '../../../../rules-engine/src/permanentTimestamps.js';
import {
  bindResolutionObjects, createResolutionInputs, type AnnouncedTarget, type PaidAmounts, type ResolutionInputs,
} from '../../../../rules-engine/src/oracleIRResolutionSlots.js';
import { getAmountOfManaSpent, getManaColorsSpentList } from '../../../../rules-engine/src/oracleIRExecutorManaUtils.js';
import { normalizeDamageDivisionMap, stampDamageDivisionOnHost } from './dividedDamageDivision.js';
import { readActivationCostDiscardedCards } from './activationCostDiscardedCardEvidence.js';
import { sacrificedCostLastKnownContext } from './sacrificedCostLastKnown.js';
import { readTriggeringStackItemSnapshot } from './triggerCastSpellStackBinding.js';

export function getStackTargetId(target: any): string {
  if (typeof target === 'string') return target.trim();
  return String(target?.id || target?.targetId || target?.permanentId || target?.cardId || '').trim();
}

function identity(state: any, id: string): Pick<AnnouncedTarget, 'zone' | 'timestamp'> {
  const match = (entry: any) => String(entry?.id || '') === id;
  const permanent = state.battlefield?.find(match);
  if (permanent) return { zone: 'battlefield', timestamp: readPermanentTimestamp(permanent) };
  if (state.players?.some(match)) return { zone: 'player' };
  if (state.stack?.some(match)) return { zone: 'stack' };
  for (const zones of Object.values<any>(state.zones || {})) {
    for (const zone of ['graveyard', 'exile', 'hand'] as const) {
      if (Array.isArray(zones?.[zone]) && zones[zone].some(match)) return { zone };
    }
  }
  return {};
}

/** Bind selected objects only, not every legal candidate in the casting UI. */
export function announceStackTargets(state: any, item: any, previous?: ResolutionInputs): ResolutionInputs {
  let inputs = createResolutionInputs(String(item.id || randomUUID()));
  const grouping = item.targetGrouping ?? item.targets?.targetGrouping;
  const candidates = new Map<string, string>();
  const groups = new Map<string, string[]>();
  if (grouping?.groupBy === 'controller' && Array.isArray(grouping.groups)) {
    for (const group of grouping.groups) {
      const player = String(group.playerId);
      groups.set(`controller:${player}`, []);
      for (const candidate of group.targets ?? []) candidates.set(getStackTargetId(candidate), player);
    }
  }
  const division = normalizeDamageDivisionMap(item.damageDivisionByTargetId ?? item.card?.damageDivisionByTargetId);
  const targets: AnnouncedTarget[] = [];
  const selected = Array.isArray(item.targets) ? item.targets : [];
  for (const [index, raw] of selected.entries()) {
    const id = getStackTargetId(raw);
    if (!id) continue;
    const old = previous?.targets?.[index];
    const controllerId = old?.controllerId ?? candidates.get(id);
    let group = old?.group ?? (controllerId ? `controller:${controllerId}` : 'targets');
    // A repeated ID can occupy separate target occurrences (CR 115.3).
    if (groups.get(group)?.includes(id)) group = `occurrence:${index}`;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(id);
    targets.push(old?.id === id ? old : {
      id, group, controllerId, ...identity(state, id), share: old ? old.share : division?.[id],
    });
  }
  for (const [group, ids] of groups) {
    inputs = bindResolutionObjects(inputs, { kind: 'target', stepIndex: 0, group }, ids);
  }
  return { ...inputs, targets };
}

/** Called after castSpell has restored the saved stack ID and grouping. */
export function restoreCastAnnouncement(state: any, item: any, event: any): void {
  // castSpellContinuation already paid these; this is evidence only.
  if (Array.isArray(event.removedCountersForCost) && event.removedCountersForCost.length) {
    item.removedCountersForCost = structuredClone(event.removedCountersForCost);
  }
  const division = normalizeDamageDivisionMap(event.damageDivisionByTargetId ?? event.card?.damageDivisionByTargetId);
  if (division) stampDamageDivisionOnHost(item, division);
  if (item.targets?.length) {
    // Live static-effect sync lazily stamps the board before target selection.
    // Replay skips those UI passes. Allocate in the same battlefield order and
    // never overwrite an existing stamp (including a returned permanent's).
    if (event.oracleIrAnnouncement?.targets?.some((t: AnnouncedTarget) => t.timestamp != null)) {
      stampMissingPermanentTimestamps(state);
    }
    item.oracleIrAnnouncement = event.oracleIrAnnouncement ?? announceStackTargets(state, item);
  }
}

/** Fork immutable announcement data only. Never copy a pending choice frame. */
export function forkStackCopy(copy: any): void {
  const inputs: ResolutionInputs | undefined = copy.oracleIrAnnouncement;
  if (inputs) copy.oracleIrAnnouncement = { ...inputs, frameId: copy.id };
  if (copy.type === 'spell' && copy.card) {
    copy.card = { ...copy.card, ceaseOnResolution: true, ceaseOnCounter: true };
  }
}

/** A changed position gets a fresh identity but keeps its original assignment.
 * An unchanged target must not silently follow a blinked permanent. */
function stackTargetDetailsFromIds(state: any, targets: readonly unknown[]): Array<{
  id: string;
  type: 'permanent' | 'player' | 'spell' | 'ability';
  name?: string;
  controllerId?: string;
  controllerName?: string;
}> {
  const details: Array<{
    id: string;
    type: 'permanent' | 'player' | 'spell' | 'ability';
    name?: string;
    controllerId?: string;
    controllerName?: string;
  }> = [];
  for (const target of targets) {
    const targetId = getStackTargetId(target);
    if (!targetId) continue;
    const player = (state?.players || []).find((entry: any) => String(entry?.id || '') === targetId);
    if (player) {
      details.push({ id: targetId, type: 'player', name: player?.name || targetId });
      continue;
    }
    const stackItem = (state?.stack || []).find((entry: any) => String(entry?.id || '') === targetId);
    if (stackItem) {
      const isAbility = stackItem.type === 'ability' || stackItem.type === 'triggered_ability';
      const controllerId = stackItem?.controller;
      const controllerPlayer = controllerId
        ? (state?.players || []).find((entry: any) => String(entry?.id || '') === String(controllerId))
        : undefined;
      details.push({
        id: targetId,
        type: isAbility ? 'ability' : 'spell',
        name: stackItem?.card?.name || stackItem?.sourceName || stackItem?.description,
        controllerId,
        controllerName: controllerPlayer?.name,
      });
      continue;
    }
    const permanent = (state?.battlefield || []).find((entry: any) => String(entry?.id || '') === targetId);
    const controllerId = permanent?.controller;
    const controllerPlayer = controllerId
      ? (state?.players || []).find((entry: any) => String(entry?.id || '') === String(controllerId))
      : undefined;
    details.push({
      id: targetId,
      type: 'permanent',
      name: permanent?.card?.name || (permanent?.card as any)?.card_faces?.[0]?.name,
      controllerId,
      controllerName: controllerPlayer?.name,
    });
  }
  return details;
}

export function retargetStackItem(state: any, item: any, targets: readonly unknown[], saved?: ResolutionInputs): void {
  const original: ResolutionInputs = item.oracleIrAnnouncement ?? announceStackTargets(state, item);
  item.targets = [...targets];
  const next = saved ?? announceStackTargets(state, item, original);
  item.oracleIrAnnouncement = next;
  const details = stackTargetDetailsFromIds(state, item.targets);
  item.targetDetails = details.length > 0 ? details : undefined;
  const shares = next.targets?.flatMap(t => t.share == null ? [] : [[t.id, t.share] as const]) ?? [];
  if (item.card) item.card = { ...item.card };
  if (shares.length) stampDamageDivisionOnHost(item, Object.fromEntries(shares));
  else {
    delete item.damageDivisionByTargetId;
    if (item.card) delete item.card.damageDivisionByTargetId;
  }
}

/** Materialize paid slots once from castSpell / activateBattlefieldAbility evidence.
 * Zero is a payment value; absent evidence is not. */
export function stackInputContext(state: any, item: any, options: {
  ability?: boolean; xValue?: number; card?: any; targets?: readonly unknown[];
} = {}) {
  const card = options.card ?? item?.card;
  const source = item ?? { card, targets: options.targets };
  const announcement: ResolutionInputs = source.oracleIrAnnouncement ?? announceStackTargets(state, {
    ...source, targets: source.targets?.length ? source.targets : options.targets,
  });
  const x = options.xValue ?? source.xValue;
  // Mana paid to cast the source permanent is not mana paid for its activation.
  const payment = options.ability ? { ...source, card: undefined } : source;
  const mana = getAmountOfManaSpent(payment);
  const colors = getManaColorsSpentList(payment);
  const raw = source.removedCountersForCost;
  const removed = Array.isArray(raw) ? raw.map(entry => ({
    permanentId: String(entry?.permanentId ?? ''), counterType: String(entry?.counterType ?? ''), count: Number(entry?.count),
  })).filter(entry => Number.isSafeInteger(entry.count) && entry.count >= 0) : [];
  const paid: PaidAmounts = {
    ...(x != null && x !== '' && Number.isFinite(Number(x)) ? { x: Math.max(0, Math.floor(Number(x))) } : {}),
    ...(mana !== null ? { mana } : {}),
    ...(colors ? { colors: [...colors] } : {}),
    ...(removed.length ? { removed } : {}),
  };
  const sacrifices = sacrificedCostLastKnownContext(source).lastSacrificedPermanents ?? [];
  const discards = options.ability ? readActivationCostDiscardedCards(source)
    : source.discardedCostCards ?? card?.discardedCostCards ?? [];
  let inputs: ResolutionInputs = { ...announcement, frameId: String(source.id || announcement.frameId), paid };
  function bindCost(group: string, ids: string[]) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length) inputs = bindResolutionObjects(inputs, { kind: 'cost', stepIndex: 0, group }, unique);
  }
  bindCost('sacrifice', sacrifices.map(getStackTargetId));
  if (Array.isArray(discards)) bindCost('discard', discards.map(getStackTargetId));
  bindCost('remove_counters', removed.map(entry => entry.permanentId));
  // Permanents tapped to pay the cost ("the creature tapped this way", Impelled Giant).
  const tappedForCost: string[] = Array.isArray(source.tappedForCostPermanentIds) ? source.tappedForCostPermanentIds.map(String) : [];
  bindCost('tap', tappedForCost);
  return {
    resolutionInputs: inputs,
    ...(paid.x !== undefined ? { xValue: paid.x } : {}),
    ...(paid.mana !== undefined ? { sourceManaSpentTotal: paid.mana } : {}),
    ...(paid.colors ? { sourceManaColorsSpent: paid.colors } : {}),
    ...(paid.removed ? { countersRemovedThisWay: paid.removed.reduce((n, entry) => n + entry.count, 0) } : {}),
    ...(sacrifices.length ? { lastSacrificedPermanents: structuredClone(sacrifices) } : {}),
    ...(Array.isArray(discards) && discards.length ? { lastDiscardedCards: structuredClone(discards) } : {}),
    ...(tappedForCost.length ? { lastTappedMatchingPermanentIds: tappedForCost } : {}),
  };
}

/** A self-cast trigger has its own targets and choices. The paid inputs belong
 * to the exact cast, even if that spell left the stack before this resolved. */
export function selfCastTriggerInputs(state: any, trigger: any) {
  if (!/\bwhen you cast this spell\b/i.test(`${trigger?.description ?? ''} ${trigger?.effect ?? ''}`)) return {};
  const snapshot = readTriggeringStackItemSnapshot(trigger);
  const castStackItemId = trigger.triggeringStackItemId ?? trigger.effectData?.triggeringStackItemId ?? snapshot?.id;
  if (!castStackItemId) return {};
  const spell = snapshot?.id === castStackItemId ? snapshot : state.stack?.find((s: any) => s.id === castStackItemId);
  if (!spell) return {};
  const announcement = announceStackTargets(state, trigger);
  const inputs = stackInputContext(state, {
    ...spell, id: announcement.frameId, oracleIrAnnouncement: announcement,
  });
  return { ...inputs, resolutionInputs: { ...inputs.resolutionInputs, castStackItemId } };
}
