/**
 * Outcome sweep responder preferences for life payments, X choices and discard choices.
 * The AI saves life and may discard a zero-mana-value land, which hides effects that scale with
 * those choices. Matching uses prompt kinds and oracle-text patterns only; every answer remains
 * within the prompt's legal range and offered cards.
 */

type Response = { selections: any; cancelled?: boolean } | null;

const clean = (text: unknown): string => String(text || '').replace(/\([^)]*\)/g, ' ').replace(/[\u2018\u2019]/g, "'").toLowerCase();
const idOf = (entry: any): string => String(entry && typeof entry === 'object' ? (entry.id ?? entry.cardId ?? '') : (entry ?? '')).trim();

function oracleOf(card: any): string {
  if (!card || typeof card !== 'object') return '';
  if (card.oracle_text) return String(card.oracle_text);
  if (Array.isArray(card.card_faces)) return card.card_faces.map((face: any) => String(face?.oracle_text || '')).filter(Boolean).join('\n');
  if (card.card && card.card !== card) return oracleOf(card.card);
  return '';
}

function gameCards(state: any): any[] {
  const cards: any[] = [];
  const add = (entry: any) => {
    if (!entry || typeof entry !== 'object') return;
    cards.push(entry);
    if (entry.card && typeof entry.card === 'object' && entry.card !== entry) cards.push(entry.card);
  };
  for (const zones of Object.values(state?.zones || {}) as any[]) {
    if (!zones || typeof zones !== 'object') continue;
    for (const pile of Object.values(zones)) if (Array.isArray(pile)) for (const card of pile) add(card);
  }
  for (const item of state?.stack || []) add(item);
  for (const perm of state?.battlefield || []) add(perm);
  for (const pending of Object.values(state?.pendingSpellCasts || {}) as any[]) add(pending);
  return cards;
}

function sourceOracle(state: any, step: any): string {
  const cards = gameCards(state);
  const ids = [step?.spellCardId, step?.castSpellFromHandArgs?.cardId, step?.cardId, step?.permanentId, step?.sourceId]
    .map((id) => String(id || '')).filter(Boolean);
  const name = String(step?.cardName || step?.sourceName || '');
  for (const id of ids) {
    const found = cards.find((card) => String(card.id || '') === id && oracleOf(card)
      && (!name || !card.name || String(card.name) === name || String(card.name).split(' // ').includes(name)));
    if (found) return oracleOf(found);
  }
  if (!name) return '';
  return cards.filter((card) => String(card.name || '') === name).map(oracleOf).sort((a, b) => b.length - a.length)[0] || '';
}

export type DiscardScaling = 'mana_value' | 'count' | null;

const MV = '(?:mana values?|converted mana costs?)';
const RANDOM_DISCARD = /\bdiscard(?:s|ed|ing)?\b[^.:\n]*\bat random\b|\brandomly\s+discard/;

function paragraphScaling(raw: string): DiscardScaling {
  const text = clean(raw);
  if (!/\bdiscard/.test(text)) return null;
  if (RANDOM_DISCARD.test(text)) return null;
  // Keep land discards for effects that ask for or pay off lands.
  if (/\bdiscard(?:s|ed|ing)?\s+(?:(?:a|an|one|two|three|four|x|any|number|of|up|to|the|\d+)\s+)*land(?:\s+cards?)?\b/.test(text)
    || /\bdiscarded cards?\s+(?:was|is|were|are)\s+(?:a\s+)?land\b/.test(text)) return null;

  const direct = [
    // "the total mana value of the discarded cards", "greatest mana value among cards discarded this way"
    new RegExp('\\b' + MV + '\\s+(?:of|among)\\s+(?:the\\s+|that\\s+|those\\s+|all\\s+|each\\s+|a\\s+|an\\s+)?(?:[a-z]+\\s+){0,2}discarded\\b'),
    // "the discarded card's mana value"
    new RegExp("\\bdiscarded\\s+(?:[a-z]+\\s+)?card(?:'s|s'|')\\s+(?:total\\s+)?" + MV + '\\b'),
    // "discard any number of cards with total mana value ..." 
    new RegExp('\\bdiscard(?:s|ed)?\\b[^.\\n]*\\btotal\\s+' + MV + '\\b'),
  ];
  if (direct.some((pattern) => pattern.test(text))) return 'mana_value';

  const pronoun = new RegExp("\\b(?:that card's|its|their|those cards'|the card's)\\s+(?:total\\s+)?" + MV + '\\b');
  const reverse = new RegExp('\\b' + MV + '\\s+(?:as|of)\\s+(?:that card|it|those cards|them)\\b');
  const sentences = text.split(/(?<=\.)\s+|\n/);
  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    const at = sentence.search(/\bdiscard/);
    if (at < 0) continue;
    const after = sentence.slice(at);
    const discardReference = new RegExp("\\b(?:that card's|those cards'|the card's)\\s+(?:total\\s+)?" + MV + "\\b");
    if (reverse.test(after) || discardReference.test(after)) return 'mana_value';
    if (/\bdiscard(?:s|ed)?\b[^.:]*\bthis way\b/.test(after) && pronoun.test(after)) return 'mana_value';
    const next = sentences[i + 1] || '';
    if ((pronoun.test(next) || reverse.test(next))
      && /\bthis way\b|\bthat card\b|\bif you do\b|\bwhen you do\b|\bthat player\b|\bits mana value\b/.test(next)) return 'mana_value';
  }

  if (/\bdiscard(?:s|ed)?\s+x\b/.test(text) && /\bx\b/.test(text.replace(/\bdiscard(?:s|ed)?\s+x\b/, ''))) return 'count';
  if (/\bfor each\b[^.\n]{0,40}\bdiscarded\b/.test(text)) return 'count';
  if (/\bnumber of (?:[a-z]+ )?cards\b[^.\n]{0,40}\bdiscarded\b/.test(text)) return 'count';
  if (/\bdiscard(?:s|ed)?\s+(?:any number of|up to\s+\w+)\b[^.\n]*\bcards?\b/.test(text)
    && /\bthat many\b|\btwice that much\b|\bthis way\b|\bfor each\b/.test(text)) return 'count';
  if (/\bdiscard(?:s|ed)?\s+(?:your|their)\s+hand\b/.test(text) && /\bdiscarded this way\b|\bthat many\b/.test(text)) return 'count';
  return null;
}

export function discardScaling(raw: string): DiscardScaling {
  const lines = clean(raw).split(/\n+/).map((line) => line.trim()).filter(Boolean);
  let result: DiscardScaling = null;
  for (const line of lines) {
    const scaling = paragraphScaling(line);
    if (scaling === 'mana_value') return scaling;
    if (scaling) result = scaling;
  }
  // A casting additional cost is its own line; the effect that uses it follows on later lines.
  const costs = lines.filter((line) => /\b(?:additional cost|flashback|alternative cost)\b/.test(line) && /\bdiscard/.test(line));
  for (const cost of costs) {
    if (RANDOM_DISCARD.test(cost) || /\bdiscard\b[^.\n]*\bland\s+cards?\b/.test(cost)) continue;
    for (const line of lines) {
      if (line === cost) continue;
      const scaling = paragraphScaling(line);
      if (scaling) return scaling === 'mana_value' || !result ? scaling : result;
      if (/\bdiscard\s+x\b/.test(cost) && /\bx\b/.test(line)) result = result || 'count';
      const nextScaling = paragraphScaling(cost.replace(/\s*$/, '') + ' ' + line);
      if (nextScaling) result = result || nextScaling;
    }
  }
  return result;
}

function promptScaling(state: any, step: any): DiscardScaling {
  if (step?.random === true || step?.isRandom === true || step?.randomDiscard === true) return null;
  if (/^land$/i.test(String(step?.discardTypeRestriction || step?.filter || ''))) return null;
  const promptText = [step?.description, step?.activatedAbilityText, step?.discardAbilityAsCost ? step?.manaCost : '']
    .filter(Boolean).join('\n');
  if (RANDOM_DISCARD.test(clean(promptText))) return null;
  if (step?.activatedAbilityText) return discardScaling(String(step.activatedAbilityText));
  const source = sourceOracle(state, step);
  const lines = clean(source).split(/\n+/).map((line) => line.trim()).filter(Boolean);
  // When other abilities on the same card discard random cards or lands, judge only the relevant context.
  if (step?.abilityText) {
    const ability = clean(step.abilityText);
    const line = lines.find((entry) => entry.includes(ability.trim()));
    if (line) {
      const additional = lines.filter((entry) => /\badditional cost\b/.test(entry) && /\bdiscard/.test(entry) && entry !== line);
      return discardScaling([...additional, line].join('\n'));
    }
    const direct = discardScaling(String(step.abilityText));
    if (direct) return direct;
  }
  return discardScaling(source) || discardScaling(promptText);
}

function faceData(card: any): any {
  return card?.card && typeof card.card === 'object' ? card.card : card;
}

function isPositiveNonland(entry: any): boolean {
  const card = faceData(entry);
  if (!card || typeof card !== 'object') return false;
  const front = Array.isArray(card.card_faces) && card.card_faces.length ? card.card_faces[0] : undefined;
  const typeLine = String(card.type_line || card.typeLine || front?.type_line || '');
  if (!typeLine || /\bland\b/i.test(typeLine.split(' // ')[0])) return false;
  if (card.cmc != null && Number.isFinite(Number(card.cmc))) return Number(card.cmc) > 0;
  if (card.manaValue != null && Number.isFinite(Number(card.manaValue))) return Number(card.manaValue) > 0;
  const cost = String(card.mana_cost || card.manaCost || front?.mana_cost || '');
  for (const symbol of cost.matchAll(/\{([^}]+)\}/g)) {
    const value = symbol[1].toUpperCase();
    if (value === 'X' || value === 'Y' || value === 'Z') continue;
    if (/^\d+$/.test(value) ? Number(value) > 0 : true) return true;
  }
  return false;
}

function finite(value: unknown): number | undefined {
  if (value == null || value === '') return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function lifeOf(state: any, pid: string, step: any): number | undefined {
  const player = Array.isArray(state?.players) ? state.players.find((entry: any) => String(entry?.id) === pid) : undefined;
  return finite(state?.life?.[pid]) ?? finite(player?.life) ?? finite(step?.currentLife);
}

function preferLife<T extends Response>(state: any, step: any, response: T): T {
  const previous = response?.selections;
  if (!response?.cancelled && typeof previous === 'number' && previous > 0) return response;
  if (!response?.cancelled && previous != null && typeof previous !== 'number') return response;
  const pid = String(step.playerId || '');
  const min = Math.max(0, Math.ceil(finite(step.minPayment) ?? 0));
  let max = Math.floor(finite(step.maxPayment) ?? 0);
  const life = lifeOf(state, pid, step);
  if (life != null) max = Math.min(max, Math.floor(life));
  const announced = finite(step.castSpellFromHandArgs?.xValue) ?? finite(step.xValue);
  let amount = Math.max(min, 1);
  if (announced != null && announced > 0) amount = Math.max(min, Math.ceil(announced));
  if (amount > max || amount <= 0) return response;
  // Keep the sweep player in the game when paying nothing is legal and paying would be lethal.
  if (life != null && amount >= life && min <= 0) return response;
  return { ...(response || {}), selections: amount, cancelled: false } as T;
}

function preferX<T extends Response>(state: any, step: any, response: T): T {
  const previous = response?.selections;
  if (response && !response.cancelled && typeof previous === 'number' && previous > 0) return response;
  if (response && !response.cancelled && previous != null && typeof previous !== 'number') return response;
  const min = Math.max(0, Math.ceil(finite(step.minValue ?? step.min) ?? 0));
  let max = Math.floor(finite(step.maxValue ?? step.max) ?? Math.max(min, 1));
  const prompt = clean([step.description, step.title].filter(Boolean).join(' '));
  if (/\bpay\s+x\s+life\b/.test(prompt)) {
    const life = lifeOf(state, String(step.playerId || ''), step);
    if (life != null) max = Math.min(max, Math.floor(life));
  }
  const amount = Math.max(min, 1);
  if (amount > max) return response;
  return { ...(response || {}), selections: amount, cancelled: false } as T;
}

function preferDiscard<T extends Response>(state: any, step: any, response: T): T {
  if (!response || response.cancelled || !Array.isArray(response.selections)) return response;
  const additional = String(step.type) === 'additional_cost_payment';
  if (additional && String(step.costType || 'discard') !== 'discard') return response;
  if (String(step.reason || '') === 'cleanup') return response;
  const scaling = promptScaling(state, step);
  if (!scaling) return response;

  const pid = String(step.playerId || '');
  const live: any[] = Array.isArray(state?.zones?.[pid]?.hand) ? state.zones[pid].hand : [];
  const listed = additional ? step.availableCards : step.hand;
  let offered: any[] = Array.isArray(listed) && listed.length ? listed : (additional ? [] : live);
  if (!additional && Array.isArray(listed) && listed.length && !step.discardAbilityAsCost) {
    const liveIds = new Set(live.map(idOf));
    const inLive = listed.filter((card: any) => liveIds.has(idOf(card)));
    if (inLive.length) offered = inLive;
  }
  const all = gameCards(state);
  const excluded = new Set<string>();
  if (additional) {
    for (const id of [step.cardId, step.spellCardId, step.castSpellFromHandArgs?.cardId]) if (id) excluded.add(String(id));
  }
  const resolved = new Map<string, any>();
  for (const entry of offered) {
    const id = idOf(entry);
    if (!id || excluded.has(id)) continue;
    const full = live.find((card) => idOf(card) === id) || all.find((card) => idOf(card) === id);
    resolved.set(id, full || entry);
  }

  const restriction = String(step.discardTypeRestriction || '').toLowerCase().trim();
  const preferred = [...resolved.entries()].filter(([, card]) => {
    if (!isPositiveNonland(card)) return false;
    if (!restriction) return true;
    const data = faceData(card);
    return restriction === 'nonland' || String(data?.type_line || data?.typeLine || '').toLowerCase().includes(restriction);
  }).map(([id]) => id);
  if (!preferred.length) return response;

  const selected: any[] = [...response.selections];
  if (!selected.length) {
    if (additional) return response; // An announced additional-cost discard of zero stays zero.
    const rawCount = Number(step.discardCount ?? 1);
    const anyNumber = step.anyNumberDiscard === true || (rawCount === 0 && Number(step.minDiscardCount ?? 0) === 0);
    if (!anyNumber) return response;
    const max = finite(step.maxDiscardCount);
    if (max != null && max < 1) return response;
    return { ...response, selections: [preferred[0]], cancelled: false } as T;
  }

  // Preserve preferred cards already selected, then replace the others while keeping the same count.
  const used = new Set(selected.map(idOf).filter((id) => preferred.includes(id)));
  let changed = false;
  const next = selected.map((entry) => {
    const id = idOf(entry);
    if (preferred.includes(id)) return entry;
    const replacement = preferred.find((candidate) => !used.has(candidate));
    if (!replacement) return entry;
    used.add(replacement);
    changed = true;
    if (entry && typeof entry === 'object') {
      return 'id' in entry ? { ...entry, id: replacement } : { ...entry, cardId: replacement };
    }
    return replacement;
  });
  return changed ? ({ ...response, selections: next, cancelled: false } as T) : response;
}

export function preferSweepResourceChoices<T extends Response>(table: { game: any }, step: any, response: T): T {
  const state = table.game?.state;
  const type = String(step?.type || '');
  if (type === 'life_payment') return preferLife(state, step, response);
  if (type === 'x_value_selection') return preferX(state, step, response);
  if (type === 'discard_selection' || type === 'additional_cost_payment') return preferDiscard(state, step, response);
  return response;
}

/** Before the action snapshot, ensure each hand has a positive-mana-value nonland when a discard scales the effect. */
export function seedSweepDiscardChoices(state: any, oracle: string, sourceId = 'sweep_source'): void {
  if (!discardScaling(oracle)) return;
  for (const [pid, zone] of Object.entries(state?.zones || {}) as [string, any][]) {
    if (!zone || !Array.isArray(zone.hand)) continue;
    const available = zone.hand.filter((card: any) => String(card?.id || '') !== sourceId);
    if (available.some(isPositiveNonland)) continue;
    const id = pid + '_hand_discard_mana_value';
    if (zone.hand.some((card: any) => String(card?.id || '') === id)) continue;
    zone.hand.push({
      id, name: 'Sweep Discard Creature', type_line: 'Creature \u2014 Bear', oracle_text: '',
      mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', colors: ['G'], zone: 'hand',
    });
    zone.handCount = zone.hand.length;
  }
}
