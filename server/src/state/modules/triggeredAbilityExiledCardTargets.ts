/**
 * Triggered abilities that target a card in exile (CR 115.1, 406): "choose target face-up exiled card" (Riftsweeper),
 * "target card in exile", "target creature card an opponent owns in exile". The prompt lists the matching cards from
 * every player's exile; face-down exiled cards are only listed when the phrase doesn't say face-up.
 */
const EXILE_TARGET = /\btarget\s+((?:[a-z-]+\s+)*?)(?:exiled\s+)?cards?(?:\s+(you own|an opponent owns))?\s*(?:in exile|exiled|from exile)?\b/i;

export type ExiledCardTriggerTarget = { id: string; label: string; description: string; imageUrl?: string; zoneOwnerId: string; zone: 'exile' };

export function readExiledCardTriggerTargetPhrase(effectText: string): { typeWords: string[]; faceUp: boolean; scope: 'you' | 'opponent' | 'any' } | null {
  const text = String(effectText || '').toLowerCase().replace(/\u2019/g, "'");
  if ((text.match(/\btarget\b/g) || []).length !== 1) return null;
  if (!/\btarget\s+(?:[a-z-]+\s+)*?(?:exiled cards?|cards? (?:you own |an opponent owns )?(?:in|from) exile|cards? exiled)\b/.test(text)) return null;
  const match = text.match(EXILE_TARGET);
  if (!match) return null;
  const words = String(match[1] || '').split(/\s+/).filter(Boolean);
  const faceUp = words.includes('face-up');
  const typeWords = words.filter((w) => w !== 'face-up' && w !== 'exiled');
  const scope = match[2] === 'you own' ? 'you' : match[2] === 'an opponent owns' ? 'opponent' : 'any';
  return { typeWords, faceUp, scope };
}

export function buildExiledCardTriggerTargets(state: any, effectText: string, controllerId: string): ExiledCardTriggerTarget[] | null {
  const phrase = readExiledCardTriggerTargetPhrase(effectText);
  if (!phrase) return null;
  const owners = new Set<string>();
  for (const player of (state?.players || []) as any[]) if (player?.id) owners.add(String(player.id));
  for (const key of Object.keys(state?.zones || {})) owners.add(key);
  const targets: ExiledCardTriggerTarget[] = [];
  for (const ownerId of owners) {
    if (phrase.scope === 'you' && ownerId !== controllerId) continue;
    if (phrase.scope === 'opponent' && ownerId === controllerId) continue;
    const exile = [
      ...(Array.isArray(state?.zones?.[ownerId]?.exile) ? state.zones[ownerId].exile : []),
      ...(((state?.players || []) as any[]).find((p) => String(p?.id) === ownerId)?.exile || []),
    ];
    const seen = new Set<string>();
    for (const card of exile as any[]) {
      const id = String(card?.id || '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (card?.faceDown === true || card?.isFaceDown === true) continue;
      const typeLine = String(card?.type_line || '').toLowerCase();
      if (phrase.typeWords.some((w) => !typeLine.includes(w.replace(/^non-?/, '')) !== /^non-?/.test(w))) continue;
      targets.push({ id, label: String(card?.name || id), description: String(card?.type_line || 'Card'), imageUrl: card?.image_uris?.small || card?.image_uris?.normal, zoneOwnerId: ownerId, zone: 'exile' });
    }
  }
  return targets;
}
