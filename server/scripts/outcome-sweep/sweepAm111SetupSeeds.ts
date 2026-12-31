/**
 * AM-111 setup seeds, parsed from oracle text only:
 *  - saddle N: an untapped creature you control with power >= N to tap for the saddle cost;
 *  - station thresholds: "N+ | ..." abilities need N charge counters on the source;
 *  - hand size: "you have no cards in hand" empties your hand; "an opponent ... no cards in hand" empties the
 *    opponent's hand; "an opponent has more cards in hand than you" gives the opponent extra cards;
 *  - chosen type: "of the chosen type" on a permanent that chooses a creature type records the choice and puts a
 *    matching card where the text looks for it (graveyard, hand, library top);
 *  - cast-only timing: "cast this spell only during ..." moves the game to that step / turn and seeds attackers.
 * Notes are recorded as `am111_seeded:`.
 */

type SeedTable = { game: any };

const P1 = 'p1';
const P2 = 'p2';
let seq = 0;
const nextId = (kind: string) => 'am111_' + kind.toLowerCase().replace(/[^a-z0-9]+/g, '_') + '_' + (++seq);
const clean = (text: unknown) => String(text || '').replace(/\u2019/g, "'").toLowerCase();
const lineOf = (perm: any) => String(perm?.card?.type_line || '');
const isCreature = (perm: any) => /\bCreature\b/.test(lineOf(perm));
const powerOf = (perm: any) => {
  const n = Number(perm?.basePower ?? perm?.card?.power ?? 0);
  return Number.isFinite(n) ? n : 0;
};

function board(state: any): any[] {
  if (!Array.isArray(state.battlefield)) state.battlefield = [];
  return state.battlefield;
}

function addCreature(state: any, owner: string, kind: string, typeLine: string, power: number): any {
  const id = nextId(kind);
  const perm: any = {
    id: 'perm_' + id, controller: owner, owner, tapped: false, counters: {}, summoningSickness: false,
    basePower: power, baseToughness: power,
    card: { id, name: 'Sweep ' + kind, type_line: typeLine, oracle_text: '', mana_cost: '{2}', cmc: 2, colors: [], power: String(power), toughness: String(power), zone: 'battlefield' },
  };
  board(state).push(perm);
  return perm;
}

function handOf(state: any, pid: string): any[] | null {
  const zone = state.zones?.[pid];
  if (!zone) return null;
  if (!Array.isArray(zone.hand)) zone.hand = [];
  return zone.hand;
}

function setHand(state: any, pid: string, hand: any[]): void {
  state.zones[pid].hand = hand;
  state.zones[pid].handCount = hand.length;
}

function seedSaddle(state: any, body: string, actor: string, source: any, notes: string[]): void {
  const m = body.match(/\bsaddle (\d+)\b/);
  if (!m) return;
  const need = Number(m[1]);
  const others = board(state).filter((perm) => perm !== source && isCreature(perm) && String(perm.controller) === actor && !perm.tapped);
  const total = others.reduce((sum, perm) => sum + powerOf(perm), 0);
  if (total >= need) return;
  addCreature(state, actor, 'Saddle Ox', 'Creature — Ox', need);
  notes.push('am111_seeded:saddle_power:' + need);
}

function seedStationThreshold(body: string, source: any, notes: string[]): void {
  if (!source) return;
  const m = body.match(/(?:^|\n)\s*(\d+)\+\s*\|/);
  if (!m) return;
  const need = Number(m[1]);
  const counters = { ...(source.counters || {}) };
  if (Number(counters.charge || 0) >= need) return;
  counters.charge = need;
  source.counters = counters;
  notes.push('am111_seeded:station_charge:' + need);
}

/**
 * "Discard a card" as an activation or spell cost ("{B}, Discard a card: ...", "As an additional cost ... discard a card").
 * Emptying the hand for a Hellbent clause elsewhere on the same card would make that cost unpayable
 * (Necromancer's Familiar, Nihilistic Glee), so the hand is left alone for such text. An ability whose own text
 * requires an empty hand ("Activate only if you have no cards in hand") is seeded when that ability is activated.
 */
function hasDiscardCost(body: string): boolean {
  for (const line of body.split('\n')) {
    const colon = line.indexOf(':');
    if (colon > 0 && /\bdiscard (?:a|an|one|two|three|x|\d+) cards?\b/.test(line.slice(0, colon))) return true;
    if (/\badditional cost\b[^.]*\bdiscard (?:a|an|one|two|three|x|\d+) cards?\b/.test(line)) return true;
  }
  return false;
}

function seedHandSize(state: any, body: string, actor: string, opponent: string, notes: string[]): void {
  if (/\byou have no cards in hand\b|\bif you have no cards in hand\b|\bdraw a card if you have no cards in hand\b/.test(body) && !hasDiscardCost(body)) {
    const hand = handOf(state, actor);
    if (hand && hand.some((card) => String(card?.id) !== 'sweep_source')) {
      setHand(state, actor, hand.filter((card) => String(card?.id) === 'sweep_source'));
      notes.push('am111_seeded:hand_empty:you');
    }
  }
  if (/\beach opponent with no cards in hand\b|\beach player has no cards in hand\b|\bthat player has no cards in hand\b/.test(body)) {
    for (const pid of /\beach player\b/.test(body) ? [actor, opponent] : [opponent]) {
      const hand = handOf(state, pid);
      if (hand && hand.some((card) => String(card?.id) !== 'sweep_source')) {
        setHand(state, pid, hand.filter((card) => String(card?.id) === 'sweep_source'));
        notes.push('am111_seeded:hand_empty:' + pid);
      }
    }
  }
  if (/\bopponents? has more cards in hand than you\b|\bopponents? who ha(?:s|ve) (?:at least \w+ )?more cards in hand than you\b/.test(body)) {
    const mine = handOf(state, actor);
    const theirs = handOf(state, opponent);
    if (mine && theirs && theirs.length <= mine.length + 3) {
      const want = mine.length + 4;
      while (theirs.length < want) {
        const id = nextId('hand');
        theirs.push({ id, name: 'Sweep Spare Card', type_line: 'Sorcery', oracle_text: '', mana_cost: '{1}', cmc: 1, colors: [], zone: 'hand' });
      }
      state.zones[opponent].handCount = theirs.length;
      notes.push('am111_seeded:opponent_more_cards_in_hand:' + theirs.length);
    }
  }
}

function seedChosenType(state: any, body: string, actor: string, source: any, notes: string[]): void {
  if (!source || !/\bof the chosen type\b/.test(body)) return;
  if (!/\bchoose (?:a creature type|[A-Z][a-z]+(?:, [A-Z][a-z]+)*,? or [A-Z][a-z]+)/i.test(String(source.card?.oracle_text || ''))) return;
  const type = 'Bear';
  if (!source.chosenCreatureType) source.chosenCreatureType = type;
  const chosen = String(source.chosenCreatureType);
  const matches = (card: any) => new RegExp('\\b' + chosen + '\\b', 'i').test(String(card?.type_line || ''));
  const zones = state.zones?.[actor];
  if (!zones) return;
  if (/\bfrom your graveyard\b/.test(body) && Array.isArray(zones.graveyard) && !zones.graveyard.some(matches)) {
    const id = nextId('gy');
    zones.graveyard.push({ id, name: 'Sweep Chosen ' + chosen, type_line: 'Creature — ' + chosen, oracle_text: '', mana_cost: '{1}{G}', cmc: 2, colors: ['G'], power: '2', toughness: '2', zone: 'graveyard' });
    zones.graveyardCount = zones.graveyard.length;
  }
  if (/\bfrom your hand\b/.test(body) && Array.isArray(zones.hand) && !zones.hand.some(matches)) {
    const id = nextId('hand');
    zones.hand.push({ id, name: 'Sweep Chosen ' + chosen, type_line: 'Creature — ' + chosen, oracle_text: '', mana_cost: '{1}{G}', cmc: 2, colors: ['G'], power: '2', toughness: '2', zone: 'hand' });
    zones.handCount = zones.hand.length;
  }
  if (/\btop (?:card|three cards|four cards)\b/.test(body) && Array.isArray(zones.library)) {
    const id = nextId('lib');
    zones.library.unshift({ id, name: 'Sweep Chosen ' + chosen, type_line: 'Creature — ' + chosen, oracle_text: '', mana_cost: '{1}{G}', cmc: 2, colors: ['G'], power: '2', toughness: '2', zone: 'library' });
    zones.libraryCount = zones.library.length;
  }
  if (/\bcreatures? you control of the chosen type\b/.test(body)) {
    const mine = board(state).filter((perm) => String(perm.controller) === actor && isCreature(perm) && matches(perm.card));
    if (!mine.length) addCreature(state, actor, 'Chosen ' + chosen, 'Creature — ' + chosen, 2);
  }
  notes.push('am111_seeded:chosen_type:' + chosen.toLowerCase());
}

/** Returns timing to apply around the cast, or null. */
export function castOnlyTiming(text: string): { phase: string; step: string; opponentTurn: boolean; attackers: 'you' | 'opponent' | null } | null {
  const m = clean(text).match(/\bcast this spell only (during|before|after) ([^.\n]+)/);
  if (!m) return null;
  const when = m[1] + ' ' + m[2];
  if (/\bdeclare blockers step\b/.test(when)) return { phase: 'combat', step: 'DECLARE_BLOCKERS', opponentTurn: false, attackers: 'opponent' };
  if (/\bdeclare attackers step\b/.test(when)) return { phase: 'combat', step: 'DECLARE_ATTACKERS', opponentTurn: false, attackers: 'you' };
  if (/\bcombat on an opponent's turn\b/.test(when)) return { phase: 'combat', step: 'DECLARE_ATTACKERS', opponentTurn: true, attackers: 'opponent' };
  if (/\bcombat on your turn\b/.test(when)) return { phase: 'combat', step: 'DECLARE_ATTACKERS', opponentTurn: false, attackers: 'you' };
  if (/^before attackers are declared/.test(when)) return { phase: 'precombatMain', step: 'MAIN1', opponentTurn: false, attackers: null };
  if (/^after combat/.test(when)) return { phase: 'postcombatMain', step: 'MAIN2', opponentTurn: false, attackers: null };
  return null;
}

export function seedCastOnlyAttackers(table: SeedTable, text: string, actor: string = P1): string[] {
  const timing = castOnlyTiming(text);
  if (!timing || !timing.attackers) return [];
  const state = table.game?.state;
  if (!state) return [];
  const opponent = actor === P2 ? P1 : P2;
  const owner = timing.attackers === 'you' ? actor : opponent;
  const defender = owner === actor ? opponent : actor;
  const mine = board(state).filter((perm) => isCreature(perm) && String(perm.controller) === owner);
  if (mine.some((perm) => perm.attacking)) return ['am111_seeded:cast_only:' + timing.step.toLowerCase()];
  for (const perm of mine.slice(0, 2)) {
    perm.attacking = defender;
    perm.attackedThisTurn = true;
  }
  return mine.length ? ['am111_seeded:cast_only:' + timing.step.toLowerCase()] : [];
}

export function seedAm111ForText(table: SeedTable, text: string, actor: string = P1, source?: any): string[] {
  const state = table.game?.state;
  if (!state || !text) return [];
  const opponent = actor === P2 ? P1 : P2;
  const body = clean(text);
  const notes: string[] = [];
  seedSaddle(state, body, actor, source, notes);
  seedStationThreshold(body, source, notes);
  seedHandSize(state, body, actor, opponent, notes);
  seedChosenType(state, body, actor, source, notes);
  return [...new Set(notes)];
}
