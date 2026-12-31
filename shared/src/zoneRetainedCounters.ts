import { cardWithoutEntryGrant } from './entryCharacteristicGrant';

function getOracleText(obj: any): string {
  return String((obj as any)?.oracle_text || (obj as any)?.card?.oracle_text || '').trim();
}

function getCardName(obj: any): string {
  return String((obj as any)?.name || (obj as any)?.card?.name || '').trim();
}

function normalizeCounters(raw: any): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;

  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (String(key).trim().toLowerCase() === 'damage') continue;
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    out[String(key)] = amount;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeIdList(raw: any): string[] | undefined {
  const values = Array.isArray(raw) ? raw : [raw];
  const out: string[] = [];
  const seen = new Set<string>();

  for (const value of values) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const normalized = String(value).trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }

  return out.length > 0 ? out : undefined;
}

const COUNTERS_REMAIN_RE =
  /counters remain on (?:it|this permanent|me|~|[a-z][a-z0-9 ,'.-]*) as it moves to any zone other than a player's hand or library/i;

export function hasZoneRetainedCountersAbility(obj: any): boolean {
  const oracleText = getOracleText(obj);
  if (COUNTERS_REMAIN_RE.test(oracleText)) return true;
  return getCardName(obj).toLowerCase() === 'skullbriar, the walking grave';
}

const RETAINED_CHOSEN_CHARACTERISTIC_KEYS = [
  'chosenColor',
  'chosenColorWord',
  'chosenCreatureType',
  'chosenBasicLandType',
  'chosenCardName',
  'chosenPlayer',
  'chosenPlayerName',
  'chosenOption',
] as const;

/** Keep as-enters choices on the card when a permanent changes zones. */
export function copyRetainedChosenCharacteristics(from: any, onto: any): void {
  if (!from || !onto || typeof onto !== 'object') return;
  for (const key of RETAINED_CHOSEN_CHARACTERISTIC_KEYS) {
    const value = from[key];
    if (value == null || value === '') continue;
    if (onto[key] == null || onto[key] === '') onto[key] = value;
  }
  if (
    (!Array.isArray(onto.chosenOptions) || onto.chosenOptions.length === 0)
    && Array.isArray(from.chosenOptions)
    && from.chosenOptions.length > 0
  ) {
    onto.chosenOptions = [...from.chosenOptions];
  }
}

export function buildZoneObjectWithRetainedCounters(card: any, source: any, destinationZone: string): any {
  const nextCard = { ...(cardWithoutEntryGrant(card) || {}), zone: destinationZone };
  copyRetainedChosenCharacteristics(source, nextCard);
  const ownerId = String(source?.owner || source?.ownerId || '').trim();
  if (ownerId && !nextCard.ownerId) nextCard.ownerId = ownerId;
  // The battlefield object id is what dies triggers use as sourceId. The card in the
  // new zone keeps its own id, so remember the permanent id for "shuffle it" lookups.
  const battlefieldId = String(source?.id || '').trim();
  const cardId = String(card?.id || nextCard.id || '').trim();
  if (battlefieldId && battlefieldId !== cardId) {
    if (!nextCard.permanentId) nextCard.permanentId = battlefieldId;
    if (!nextCard.sourcePermanentId) nextCard.sourcePermanentId = battlefieldId;
  }
  const damageSourceIds = normalizeIdList((source as any)?.damageSourceIds ?? (card as any)?.damageSourceIds);
  if (damageSourceIds) {
    nextCard.damageSourceIds = damageSourceIds;
  } else if ('damageSourceIds' in nextCard) {
    delete nextCard.damageSourceIds;
  }

  if (!hasZoneRetainedCountersAbility(source)) {
    return nextCard;
  }

  if (destinationZone === 'hand' || destinationZone === 'library') {
    if ('counters' in nextCard) delete nextCard.counters;
    return nextCard;
  }

  const counters = normalizeCounters((source as any)?.counters ?? (card as any)?.counters);
  if (counters) nextCard.counters = counters;
  else if ('counters' in nextCard) delete nextCard.counters;
  return nextCard;
}

export function mergeRetainedCountersForBattlefieldEntry(
  card: any,
  sourceZone: string,
  addedCounters?: Record<string, number>
): Record<string, number> | undefined {
  const retained =
    sourceZone !== 'hand' && sourceZone !== 'library' && hasZoneRetainedCountersAbility(card)
      ? normalizeCounters((card as any)?.counters)
      : undefined;

  if (!retained && !addedCounters) return undefined;

  return {
    ...(retained || {}),
    ...(addedCounters || {}),
  };
}
