// "That creature is a black Zombie in addition to its other colors and types." (Rise from the Grave)
// The grant belongs to the permanent (entryCharacteristicGrant, kept for replay). Many type, color,
// protection and UI readers look at the battlefield card, so the grant is mirrored onto that copy
// together with its printed values, which come back when the card leaves (CR 400.7).
// Public: grantEntryCharacteristics, mirrorEntryCharacteristicGrant, cardWithoutEntryGrant,
// restoreEntryGrantsOutsideBattlefield.
const MARK = 'entryGrantPrinted';
const CARD_TYPES = new Set(['artifact', 'creature', 'enchantment', 'land', 'planeswalker', 'battle', 'kindred', 'tribal', 'legendary', 'snow']);

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean) : []);
const union = (a: readonly string[], b: readonly string[]) => {
  const out = [...a];
  for (const x of b) if (!out.some((y) => y.toLowerCase() === x.toLowerCase())) out.push(x);
  return out;
};

function addType(line: string, type: string): string {
  if (line.toLowerCase().split(/[\s\u2014\u2013]+/).includes(type.toLowerCase())) return line;
  const split = line.match(/^(.*?)(\s+(?:\u2014|\u2013|-)\s+.*)$/);
  if (CARD_TYPES.has(type.toLowerCase())) return split ? split[1] + ' ' + type + split[2] : (line + ' ' + type).trim();
  return split ? line + ' ' + type : line + ' \u2014 ' + type;
}

function printedColors(card: any): string[] {
  if (Array.isArray(card.colors)) return list(card.colors);
  const cost = String(card.mana_cost || card.manaCost || '').toUpperCase();
  return ['W', 'U', 'B', 'R', 'G'].filter((c) => new RegExp('\\{[^}]*' + c + '[^}]*\\}').test(cost));
}

/** Mirrors permanent.entryCharacteristicGrant onto the permanent's card copy. Idempotent. */
export function mirrorEntryCharacteristicGrant(permanent: any): void {
  const grant = permanent?.entryCharacteristicGrant;
  if (!grant || !permanent.card || typeof permanent.card !== 'object') return;
  const card = { ...permanent.card };
  const printed = card[MARK] || { type_line: card.type_line ?? null, colors: Array.isArray(card.colors) ? [...card.colors] : null };
  const types = list(grant.types);
  const colors = list(grant.colors);
  if (types.length) card.type_line = types.reduce(addType, String(card.type_line || ''));
  if (colors.length) card.colors = union(printedColors(card), colors);
  card[MARK] = printed;
  permanent.card = card;
}

/** Records the grant on the permanent in place. */
export function grantEntryCharacteristics(permanent: any, types: readonly string[], colors: readonly string[]): void {
  if (!permanent || (!types.length && !colors.length)) return;
  const prior = permanent.entryCharacteristicGrant || {};
  permanent.entryCharacteristicGrant = { types: union(list(prior.types), types), colors: union(list(prior.colors), colors) };
  if (types.length) permanent.grantedTypes = union(list(permanent.grantedTypes), types);
  if (colors.length) {
    const base = Array.isArray(permanent.colors) ? list(permanent.colors) : printedColors(permanent.card || {});
    permanent.colors = union(base, colors);
  }
  mirrorEntryCharacteristicGrant(permanent);
}

function restoreInPlace(card: any): boolean {
  const printed = card && typeof card === 'object' ? card[MARK] : undefined;
  if (!printed || typeof printed !== 'object') return false;
  for (const key of ['type_line', 'colors']) {
    if (printed[key] == null) delete card[key];
    else card[key] = Array.isArray(printed[key]) ? [...printed[key]] : printed[key];
  }
  delete card[MARK];
  return true;
}

/** The card as it exists off the battlefield; the permanent keeps its last-known copy. */
export function cardWithoutEntryGrant<T>(card: T): T {
  if (!card || typeof card !== 'object' || !(card as any)[MARK]) return card;
  const next = { ...(card as any) };
  restoreInPlace(next);
  return next;
}

/** Backstop for movers that copy the battlefield card directly. */
export function restoreEntryGrantsOutsideBattlefield(state: any): number {
  let n = 0;
  const scan = (items: unknown) => { if (Array.isArray(items)) for (const c of items) if (restoreInPlace(c?.card && c[MARK] === undefined ? c.card : c)) n += 1; };
  for (const pz of Object.values(state?.zones || {}) as any[]) if (pz && typeof pz === 'object') Object.values(pz).forEach(scan);
  for (const p of Array.isArray(state?.players) ? state.players : []) for (const k of ['graveyard', 'exile', 'library', 'hand']) scan(p?.[k]);
  scan(state?.exile);
  return n;
}
