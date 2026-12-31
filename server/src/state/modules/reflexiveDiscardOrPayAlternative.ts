/** "You may discard a card or pay {N}. When you do, ..." reflexive triggers. */
export function parseReflexiveDiscardOrPay(text: string): { manaCost: string; followupText: string } | null {
  const normalized = String(text || '').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
  const match = normalized.match(/^(?:you\s+may\s+)?discard\s+(?:a|one|1)\s+card\s+or\s+pay\s+((?:\{(?:\d+|[WUBRGC])\})+)\.\s*(?:when|if)\s+you\s+do,?\s*([\s\S]+)$/i);
  if (!match || !match[2].trim()) return null;
  return { manaCost: match[1].toUpperCase(), followupText: match[2].trim() };
}

export function alternativeDiscardOrPayOptions(
  alternative: { manaCost: string } | null,
  canDiscard: boolean,
  canPay: boolean,
  followupDescription: string,
): any[] {
  return [
    ...(canDiscard ? [{ id: 'discard', label: 'Discard a card', description: followupDescription }] : []),
    ...(alternative && canPay ? [{ id: 'pay', label: 'Pay ' + alternative.manaCost, description: followupDescription }] : []),
    { id: 'decline', label: 'Decline', description: 'Do not pay the optional cost.' },
  ];
}

export function reflexiveAlternativePaymentStep(step: any): any {
  return {
    ...step,
    reflexiveDiscardWhenYouDo: false,
    reflexiveFixedPaymentChoice: true,
    reflexiveFixedPaymentManaCost: step.reflexiveDiscardAlternativeManaCost,
    reflexiveFixedPaymentText: 'pay ' + step.reflexiveDiscardAlternativeManaCost,
    reflexiveFixedPaymentFollowupText: step.reflexiveDiscardWhenYouDoFollowupDescription,
    reflexiveFixedPaymentOriginalEffect: step.reflexiveDiscardWhenYouDoOriginalEffect,
    reflexiveFixedPaymentController: step.reflexiveDiscardWhenYouDoController,
    reflexiveFixedPaymentSourceName: step.reflexiveDiscardWhenYouDoSourceName,
    reflexiveFixedPaymentSourcePermanentId: step.reflexiveDiscardWhenYouDoSourcePermanentId,
  };
}
