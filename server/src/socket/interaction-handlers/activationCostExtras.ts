/**
 * socket/interaction-handlers/activationCostExtras.ts
 *
 * Activation-cost text helpers for outcome-sweep family #4 (real costs reported as UNSUPPORTED_COST):
 * - Ability words and flavor names in front of a cost ("Cohort — {T}, Tap an untapped Ally...",
 *   "Blow Up — {2}, Sacrifice this creature", "Nosh — ...") leaked into the cost string. Strip
 *   them; keep the two conditional prefixes the engine tracks (Max speed: speed 4; Solved: case
 *   solved) as activation gates.
 * - "Discard a card at random": the cards are picked at random and offered as the only choice.
 *
 * Public entry symbols: stripActivationCostPrefix, payRevealHandActivationCost, isRandomDiscardCost, pickRandomCostDiscards.
 */

export type ActivationCostPrefixResult = { cost: string; prefix?: string; blockedReason?: string };

const PREFIX_RE = /^\s*([A-Za-z][A-Za-z0-9'!,.\- ]{1,40}?)\s*[—–]\s*(\S[\s\S]*)$/;
/** Keyword costs that use an em dash themselves ("Equip—Pay 3 life", "Cycling—...") stay intact. */
const KEYWORD_COST_RE = /^(?:equip|fortify|reconfigure|cycling|\w+cycling|ninjutsu|channel|boast|exhaust|outlast|level up|transmute|unearth|embalm|eternalize|encore|scavenge|renew|craft|forecast|transfigure|reinforce|bloodrush|auto|crew|station)\b/i;

export function stripActivationCostPrefix(
  cost: string,
  state: any,
  playerId: string,
  permanent: any,
): ActivationCostPrefixResult {
  const text = String(cost || '');
  const match = text.match(PREFIX_RE);
  if (!match) return { cost: text };
  const prefix = match[1].trim();
  if (/[{}]/.test(prefix) || KEYWORD_COST_RE.test(prefix)) return { cost: text };
  const lower = prefix.toLowerCase();
  if (lower === 'max speed') {
    const speed = Number(state?.speed?.[playerId] ?? state?.playerSpeed?.[playerId] ?? 0);
    if (!(speed >= 4)) return { cost: match[2], prefix, blockedReason: 'Max speed: your speed must be 4.' };
  } else if (lower === 'solved') {
    if (permanent?.solved !== true) return { cost: match[2], prefix, blockedReason: 'This Case is not solved yet.' };
  }
  return { cost: match[2], prefix };
}

const REVEAL_HAND_COST = /\breveal\s+(x|\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+((?:white|blue|black|red|green|colorless)\s+)?cards?\s+from\s+your\s+hand\b/i;
const REVEAL_COUNT: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const COLOR_LETTER: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const BASIC_LAND: Record<string, string> = { W: 'plains', U: 'island', B: 'swamp', R: 'mountain', G: 'forest' };

function revealHand(game: any, pid: string): any[] {
  const zoned = game?.state?.zones?.[pid]?.hand;
  if (Array.isArray(zoned)) return zoned;
  const mapped = typeof game?.hands?.get === 'function' ? game.hands.get(pid) : undefined;
  return Array.isArray(mapped) ? mapped : [];
}

function cardHasRevealColor(card: any, colorWord: string): boolean {
  if (!colorWord || colorWord === 'colorless') {
    const listed = Array.isArray(card?.colors) ? card.colors : [];
    const cost = String(card?.mana_cost || '');
    return colorWord === 'colorless'
      ? listed.length === 0 && !/[WUBRG]/.test(cost)
      : true;
  }
  const letter = COLOR_LETTER[colorWord];
  if (!letter) return true;
  const listed = Array.isArray(card?.colors) ? card.colors.map((color: unknown) => String(color).toUpperCase()) : [];
  if (listed.includes(letter)) return true;
  if (String(card?.mana_cost || '').includes(`{${letter}}`)) return true;
  return String(card?.type_line || '').toLowerCase().includes(BASIC_LAND[letter]);
}

/**
 * "Reveal X blue cards from your hand" is a cost, not leftover text. X is how many matching
 * cards are revealed. Returns the cost with that clause removed, or null after emitting an error.
 */
export function payRevealHandActivationCost(
  ctx: { game: any; pid: string; cardName: string; socket: { emit: (event: string, payload: unknown) => void }; selectedXValue?: number },
  cost: string,
): string | null {
  const match = String(cost || '').match(REVEAL_HAND_COST);
  if (!match) return String(cost || '');
  const colorWord = String(match[2] || '').trim().toLowerCase();
  const eligible = revealHand(ctx.game, String(ctx.pid)).filter((card) => cardHasRevealColor(card, colorWord));
  const word = String(match[1] || '').toLowerCase();
  const announced = word === 'x'
    ? (typeof ctx.selectedXValue === 'number' ? ctx.selectedXValue : eligible.length)
    : (Number(word) || REVEAL_COUNT[word] || 0);
  if (announced > eligible.length) {
    ctx.socket.emit('error', {
      code: 'INSUFFICIENT_CARDS',
      message: `${ctx.cardName}: reveal ${announced} ${colorWord ? `${colorWord} ` : ''}card(s) from your hand, but you only have ${eligible.length}.`,
    });
    return null;
  }
  if (word === 'x') ctx.selectedXValue = announced;
  for (const card of eligible.slice(0, announced)) card.revealed = true;
  return String(cost || '').replace(REVEAL_HAND_COST, ' ');
}

export function isRandomDiscardCost(costText: string): boolean {
  return /\bdiscard\s+[^,]*?\bcards?\s+at\s+random\b/i.test(String(costText || ''));
}

/** Pick `count` cards uniformly at random (game rng when present) for an "at random" discard cost. */
export function pickRandomCostDiscards<T>(game: any, cards: readonly T[], count: number): T[] {
  const pool = [...cards];
  const rng: () => number = typeof game?.rng === 'function' ? game.rng : Math.random;
  const picked: T[] = [];
  while (picked.length < count && pool.length > 0) {
    const roll = Number(rng());
    const index = Math.min(pool.length - 1, Math.max(0, Math.floor((Number.isFinite(roll) ? roll : Math.random()) * pool.length)));
    picked.push(pool.splice(index, 1)[0]);
  }
  return picked;
}
