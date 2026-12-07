/**
 * giftPromised for a triggered ability's Oracle IR context.
 *
 * Gift (CR 702.174): "if the gift was promised" on a permanent's ETB trigger
 * refers to the choice made while casting it. The cast ledger stamps
 * giftPromised on the stack item and its card, which the permanent keeps.
 * A Gift permanent with no promise recorded (not cast, or cast without
 * promising) definitely had no gift promised, so that reads as false.
 */

function readPromised(obj: any): boolean | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const candidate of [obj, obj.card, obj.stackItem, obj.sourceItem]) {
    if (!candidate || typeof candidate !== 'object') continue;
    if (typeof candidate.giftPromised === 'boolean') return candidate.giftPromised;
    if (typeof candidate.wasGiftPromised === 'boolean') return candidate.wasGiftPromised;
  }
  return undefined;
}

function hasGiftKeyword(obj: any): boolean {
  const text = String(obj?.card?.oracle_text || obj?.oracle_text || '');
  return /^\s*gift\s+(?:a|an|two|three|\w+)\b/im.test(text);
}

export function giftPromisedTriggerContext(
  triggerItem: unknown,
  sourcePermanent: unknown,
  sourceLastKnownPermanent: unknown,
): { giftPromised?: boolean } {
  for (const obj of [sourcePermanent, sourceLastKnownPermanent, triggerItem]) {
    const value = readPromised(obj);
    if (typeof value === 'boolean') return { giftPromised: value };
  }
  if (hasGiftKeyword(sourcePermanent) || hasGiftKeyword(sourceLastKnownPermanent)) {
    return { giftPromised: false };
  }
  return {};
}
