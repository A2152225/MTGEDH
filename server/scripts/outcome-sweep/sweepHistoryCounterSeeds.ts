/**
 * Outcome sweep seeds for facts the minimal board starts without, chosen from oracle-text patterns:
 *  - life lost / gained and cards discarded this turn;
 *  - permanents that entered this turn;
 *  - graveyards that need N or more cards;
 *  - counters on the source or on other permanents for counter-removal and counter-move text;
 *  - battlefield permanents matching a "mana value X" filter (the sweep chooses X = 1).
 * Everything is seeded before the action snapshot. This module never changes how a result is classified.
 */
import { normalizeCreatureTypeWord } from '../../../shared/src/creatureTypes.js';

const P1 = 'p1';
const P2 = 'p2';
const SOURCE = 'sweep_source';

type SeedTable = { game: any };

const WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, twenty: 20,
};
const NUM = '(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty)';
const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };

const numberOf = (raw: string | undefined, fallback = 1): number => {
  const word = String(raw || '').toLowerCase();
  if (/^\d+$/.test(word)) return Number(word);
  return WORDS[word] ?? fallback;
};
const clean = (text: unknown) => String(text || '').replace(/\([^)]*\)/g, ' ').replace(/"[^"]*"/g, ' ').replace(/\u2019/g, "'").toLowerCase();
const lineOf = (perm: any) => String(perm?.card?.type_line || '');
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let seq = 0;
const nextId = (kind: string) => 'sweep_history_' + kind + '_' + (++seq);

function addPermanent(state: any, owner: string, kind: string, typeLine: string, card: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): any {
  if (!Array.isArray(state.battlefield)) state.battlefield = [];
  const id = nextId(kind);
  const creature = /\bCreature\b/.test(typeLine);
  const power = String(card.power ?? '3');
  const toughness = String(card.toughness ?? '3');
  const perm: any = {
    id: 'perm_' + id, controller: owner, owner, tapped: false, counters: {}, summoningSickness: false,
    ...(creature ? { basePower: Number(power), baseToughness: Number(toughness) } : {}),
    card: {
      id, name: 'Sweep ' + kind, type_line: typeLine, oracle_text: '', mana_cost: '{1}', cmc: 1,
      colors: owner === P1 ? ['G'] : ['R'], ...(creature ? { power, toughness } : {}), ...card, zone: 'battlefield',
    },
    ...extra,
  };
  state.battlefield.push(perm);
  return perm;
}

function selfNames(source: any): string[] {
  const name = String(source?.card?.name || '').toLowerCase().split('//')[0].trim();
  if (!name) return [];
  const names = new Set([name, name.split(',')[0].trim()]);
  if (/^the /.test(name)) names.add(name.slice(4));
  return [...names].filter(Boolean);
}

function refersToSelf(ref: string, source: any): boolean {
  const text = ref.trim();
  if (/^(?:~|it|him|her|itself)(?:\s|$)/.test(text)) return true;
  if (/^this (?:creature|artifact|enchantment|permanent|land|planeswalker|vehicle|battle|equipment|aura|saga|card)\b/.test(text)) return true;
  return selfNames(source).some((name) => new RegExp('^' + escapeRe(name) + '(?:$|\\s+(?:and|then|or)\\b|,)').test(text));
}

function setHistory(state: any, key: string, players: string[], amount: number, notes: string[]): void {
  const current = state[key] && typeof state[key] === 'object' && !Array.isArray(state[key]) ? state[key] : {};
  const next = { ...current };
  let changed = false;
  for (const pid of players) {
    if (!(Number(next[pid] || 0) >= amount)) {
      next[pid] = amount;
      changed = true;
    }
  }
  if (changed) {
    state[key] = next;
    notes.push('history_seeded:' + key + ':' + players.join(','));
  }
}

function historyPlayers(subject: string, actor: string, opponent: string): string[] {
  if (/\ball players\b|\beach player\b|\bplayers\b|\ba player\b|\bany player\b|\bthat player\b|\btarget player\b|\bthey\b/.test(subject)) return [actor, opponent];
  if (/\bopponents?\b|\bopponent's\b/.test(subject)) return [opponent];
  return [actor];
}

function seedLifeAndDiscards(state: any, sentences: string[], actor: string, opponent: string, notes: string[]): void {
  const lifeA = /\blife\s+(?:((?:you|your opponents?|an opponent|target opponent|target player|a player|each player|players|they|that player)\s+)?(?:have\s+|has\s+)?(lost|gained)(?:\s+by\s+(all players|each player|you|your opponents?|an opponent|target opponent|target player|a player|that player|players))?)\s+this turn\b/;
  const lifeB = new RegExp('\\b(lost|gained)\\s+(?:(' + NUM + ')\\s+or more\\s+)?life\\s+this turn\\b');
  for (const sentence of sentences) {
    // Future or delayed triggers and negative conditions are not earlier-turn history.
    if (/\b(?:whenever|each time)\b[^,]*\bthis turn\b/.test(sentence) && !/\bif\b/.test(sentence)) continue;
    if (/\b(?:haven't|hasn't|didn't|don't|doesn't|no player|nobody|no one|never)\b/.test(sentence)) continue;
    const a = sentence.match(lifeA);
    const b = sentence.match(lifeB);
    if (a || b) {
      const match = (a || b)!;
      let verb: string;
      let subject: string;
      let amount = 3;
      if (a) {
        verb = a[2];
        subject = String(a[1] || a[3] || sentence.slice(0, a.index ?? 0)).trim();
      } else {
        verb = b![1];
        // Only the clause right before the verb names the player.
        const before = sentence.slice(0, b!.index ?? 0);
        const clause = before.split(/,|\bif\b|\bunless\b|\bwhere\b|\bas long as\b/).pop() || before;
        subject = clause.replace(/\b(?:have|has|'ve|you've|youve)\b/g, (w) => (w === "you've" ? 'you' : '')).trim();
        if (b![2]) amount = Math.max(2, numberOf(b![2], 3));
      }
      if (match) setHistory(state, verb === 'lost' ? 'lifeLostThisTurn' : 'lifeGainedThisTurn', historyPlayers(subject, actor, opponent), amount, notes);
    }
    const discarded = /\b(?:cards? (?:you(?:'ve| have)?|you've) discarded this turn|you(?:'ve| have)? discarded (?:a|one or more|two or more) cards? this turn|cards? discarded this turn)\b/.test(sentence)
      || /\b(?:an opponent|a player) discarded a card this turn\b/.test(sentence);
    if (discarded) {
      const players = /\ban opponent discarded\b/.test(sentence) ? [opponent] : /\ba player discarded\b/.test(sentence) ? [actor, opponent] : [actor];
      setHistory(state, 'cardsDiscardedThisTurn', players, 1, notes);
      const flags = state.discardedCardThisTurn && typeof state.discardedCardThisTurn === 'object' ? { ...state.discardedCardThisTurn } : {};
      for (const pid of players) flags[pid] = typeof flags[pid] === 'number' ? Math.max(1, flags[pid]) : true;
      state.discardedCardThisTurn = flags;
    }
  }
}

function seedEntered(state: any, sentences: string[], actor: string, opponent: string, source: any, notes: string[]): void {
  const re = /\b(?:(that|who)\s+)?entered(?:\s+the\s+battlefield)?(?:\s+under\s+(your|an opponent's|their|target player's)\s+control)?\s+this turn\b/g;
  for (const sentence of sentences) {
    if (/\b(?:haven't|hasn't|didn't|no|never)\b[^,]*\bentered\b/.test(sentence)) continue;
    for (const match of sentence.matchAll(re)) {
      const before = sentence.slice(0, match.index ?? 0);
      const clause = before.split(/,|\bfor each\b|\bnumber of\b|\bif\b|\beach\b|\ball\b|\bdestroy\b|\bexile\b/).pop() || '';
      // Lists such as "each Frog, Rabbit, or Squirrel you control" lose earlier entries; the last noun is enough.
      const subject = clause.trim();
      if (/^(?:this|it|~)\b/.test(subject)) continue;
      let owner = actor;
      if (match[2]) owner = match[2].startsWith('an opponent') ? opponent : actor;
      else if (/\bopponents?\b|\byou don't control\b/.test(subject)) owner = opponent;
      else if (/\byou control\b|\byour\b/.test(subject)) owner = actor;
      else if (!match[2] && /\b(?:target|each|all|destroy|exile)\b/.test(before)) owner = opponent;

      const words = subject.replace(/-/g, ' ').split(/\s+/).filter(Boolean);
      const token = words.some((w) => w === 'token' || w === 'tokens') && !/\bnon ?token\b/.test(subject);
      let typeLine = 'Creature \u2014 Soldier';
      if (/\blands?\b/.test(subject)) typeLine = 'Land';
      else if (/\bartifacts?\b/.test(subject) && !/\bcreatures?\b/.test(subject)) typeLine = 'Artifact';
      else if (/\benchantments?\b/.test(subject) && !/\bcreatures?\b/.test(subject)) typeLine = 'Enchantment';
      else {
        const sub = words.map((w) => normalizeCreatureTypeWord(w)).filter(Boolean).pop();
        if (sub) typeLine = 'Creature \u2014 ' + String(sub)[0].toUpperCase() + String(sub).slice(1);
      }
      if (token) typeLine = 'Token ' + typeLine;
      const color = words.map((w) => COLORS[w]).find(Boolean);
      const mainTypes = typeLine.split('\u2014')[0].replace('Token', '').trim();
      const sub = typeLine.includes('\u2014') ? typeLine.split('\u2014')[1].trim() : '';
      const genericPermanent = /\bpermanents?\b/.test(subject);
      const board: any[] = state.battlefield || [];
      const existing = board.find((perm) => {
        if (!perm || perm === source || String(perm.card?.id || '') === SOURCE || perm.enteredThisTurn !== true) return false;
        if (String(perm.controller) !== owner) return false;
        const isToken = perm.isToken === true || perm.card?.isToken === true;
        if (isToken !== token && (token || /\bnon-?token\b/.test(subject))) return false;
        if (color && !(Array.isArray(perm.card?.colors) && perm.card.colors.includes(color))) return false;
        if (genericPermanent) return true;
        return lineOf(perm).includes(mainTypes) && (!sub || sub === 'Soldier' || lineOf(perm).includes(sub));
      });
      if (existing) continue;
      addPermanent(state, owner, 'Newcomer', typeLine, color ? { colors: [color] } : {}, { enteredThisTurn: true, isToken: token });
      notes.push('history_seeded:entered_this_turn:' + owner);
      return;
    }
  }
}

function seedGraveyards(state: any, body: string, actor: string, opponent: string, notes: string[]): void {
  type Fill = { n: number; kind: string; owners: string[] };
  const fills: Fill[] = [];
  const kinds = '(?:(?:creature|artifact|enchantment|instant|sorcery|instant and\\/or sorcery|instant or sorcery|land|planeswalker|permanent|nonland|noncreature)\\s+)?';
  const countGraveyards = new RegExp('\\b(?:each|a|any|every|the number of|\\d+)?\\s*graveyards?\\s+with\\s+(?:at least\\s+(' + NUM + ')|(' + NUM + ')\\s+or more)\\s+(' + kinds + ')cards?\\b', 'g');
  for (const m of body.matchAll(countGraveyards)) fills.push({ n: numberOf(m[1] || m[2]), kind: (m[3] || '').trim(), owners: [actor, opponent] });
  const inGraveyard = new RegExp('\\b(?:(' + NUM + ')\\s+or more|at least\\s+(' + NUM + '))\\s+(' + kinds + ')cards?\\s+in\\s+(your|an opponent\u0027s|each opponent\u0027s|target opponent\u0027s|a|that player\u0027s|their|target player\u0027s|each player\u0027s)\\s+graveyards?\\b', 'g');
  for (const m of body.matchAll(inGraveyard)) {
    const where = m[4];
    const owners = where === 'your' ? [actor] : where.includes('opponent') ? [opponent] : [actor, opponent];
    fills.push({ n: numberOf(m[1] || m[2]), kind: (m[3] || '').trim(), owners });
  }
  for (const fill of fills) {
    if (fill.n <= 0 || fill.n > 30) continue;
    const kind = fill.kind;
    const typeLine = kind === 'land' ? 'Basic Land \u2014 Plains'
      : kind === 'artifact' ? 'Artifact'
      : kind === 'enchantment' ? 'Enchantment'
      : /instant|sorcery/.test(kind) ? 'Instant'
      : kind === 'planeswalker' ? 'Planeswalker'
      : kind ? 'Creature \u2014 Bear' : 'Basic Land \u2014 Plains';
    const matches = (card: any) => {
      if (!kind) return true;
      const line = String(card?.type_line || '').toLowerCase();
      if (kind === 'permanent') return /creature|artifact|enchantment|land|planeswalker/.test(line);
      if (kind === 'nonland') return !/\bland\b/.test(line);
      if (kind === 'noncreature') return !/\bcreature\b/.test(line);
      if (/instant|sorcery/.test(kind)) return /instant|sorcery/.test(line);
      return line.includes(kind);
    };
    for (const owner of fill.owners) {
      const zones = state.zones?.[owner];
      if (!zones) continue;
      if (!Array.isArray(zones.graveyard)) zones.graveyard = [];
      const pile: any[] = zones.graveyard;
      let have = pile.filter(matches).length;
      let added = 0;
      while (have < fill.n) {
        pile.push({
          id: nextId('gy'), name: kind ? 'Sweep Graveyard ' + kind : 'Plains', type_line: typeLine, oracle_text: '',
          mana_cost: typeLine.includes('Land') ? '' : '{2}', cmc: typeLine.includes('Land') ? 0 : 2, colors: [],
          ...(typeLine.includes('Creature') ? { power: '2', toughness: '2' } : {}),
          ...(typeLine === 'Planeswalker' ? { loyalty: '3' } : {}), zone: 'graveyard',
        });
        have += 1;
        added += 1;
      }
      if (added) {
        zones.graveyardCount = pile.length;
        notes.push('history_seeded:graveyard:' + owner + ':' + pile.length);
      }
    }
  }
}

export type CounterTransfer = { verb: 'move' | 'remove'; kind: string; from: string; onto: string; amount: number; generic: boolean };

const AMOUNT = '(?:all|any number of|one or more|up to (?:\\d+|one|two|three|four|five)|x|a|an|one|two|three|four|five|six|seven|eight|nine|ten|\\d+)';

export function counterTransfers(text: unknown): CounterTransfer[] {
  const out: CounterTransfer[] = [];
  const re = new RegExp('\\b(remove|move)\\s+(' + AMOUNT + ')\\s+(?:(\\+1\\/\\+1|-1\\/-1|[a-z][a-z-]*)\\s+)?counters?\\s+from\\s+([^.;:]+)', 'g');
  for (const m of clean(text).matchAll(re)) {
    const verb = m[1] as 'move' | 'remove';
    const parts = m[4].split(/\s+onto\s+/);
    if (verb === 'move' && parts.length < 2) continue;
    const from = parts[0].split(/\s*,\s*|\s+and\s+(?:sacrifice|pay|tap)\b|\s+if\b/).shift()!.trim();
    const onto = (parts[1] || '').split(/,|\s+then\b|\s+if\b/).shift()!.trim();
    const rawKind = m[3] || '';
    if (rawKind === 'energy') continue;
    const quantity = m[2];
    const numeric = quantity.replace(/^up to\s+/, '');
    const amount = /^\d+$/.test(numeric) || WORDS[numeric] ? Math.max(2, numberOf(numeric, 2)) : 2;
    if (amount > 20) continue;
    out.push({ verb, kind: rawKind || '+1/+1', from, onto, amount, generic: !rawKind });
  }
  return out;
}

function refType(ref: string): string | null {
  if (/\bcards?\b|\bgraveyards?\b|\bexile\b/.test(ref)) return null;
  if (/\blands?\b/.test(ref)) return 'Land';
  if (/\bplaneswalkers?\b/.test(ref)) return 'Planeswalker';
  if (/\bartifacts?\b/.test(ref)) return /\bcreatures?\b/.test(ref) ? 'Artifact Creature \u2014 Construct' : 'Artifact';
  if (/\benchantments?\b/.test(ref)) return 'Enchantment';
  if (/\bcreatures?\b/.test(ref)) return 'Creature';
  if (/\b(?:nonland\s+)?permanents?\b/.test(ref)) return /\bnonland\b/.test(ref) ? 'nonland' : 'Permanent';
  for (const word of ref.split(/\s+/)) {
    const sub = normalizeCreatureTypeWord(word);
    if (sub) return 'Creature \u2014 ' + sub[0].toUpperCase() + sub.slice(1);
  }
  return null;
}

function hasType(perm: any, type: string): boolean {
  const line = lineOf(perm);
  if (type === 'Permanent') return true;
  if (type === 'nonland') return !/\bLand\b/.test(line);
  if (/\bPlaneswalker\b/.test(type) && !/\bPlaneswalker\b/.test(line)) return false;
  if (type.includes('\u2014')) {
    const sub = type.split('\u2014')[1].trim().toLowerCase();
    return line.toLowerCase().includes('creature') && (sub === 'construct' ? line.toLowerCase().includes('artifact') : line.toLowerCase().includes(sub));
  }
  return line.includes(type);
}

function ensureCounters(perm: any, transfer: CounterTransfer, notes: string[]): void {
  if (!perm) return;
  const counters = { ...(perm.counters || {}) };
  if (transfer.generic && Object.entries(counters).some(([key, value]) => key !== 'loyalty' && Number(value) >= transfer.amount)) return;
  if (Number(counters[transfer.kind] || 0) >= transfer.amount) return;
  counters[transfer.kind] = transfer.amount;
  perm.counters = counters;
  notes.push('counter_seeded:' + transfer.verb + ':' + transfer.kind + ':' + String(perm.id));
}

function seedCounters(state: any, text: string, actor: string, opponent: string, source: any, notes: string[]): void {
  const board: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  for (const transfer of counterTransfers(text)) {
    const ref = transfer.from;
    if (refersToSelf(ref, source)) {
      if (source) {
        // -1/-1 counters on the source could kill it before the action; keep it alive only if it already survives.
        if (transfer.kind === '-1/-1' && /\bCreature\b/.test(lineOf(source))) {
          const toughness = Number(source.baseToughness ?? source.card?.toughness ?? 0);
          if (toughness - transfer.amount <= 0) continue;
        }
        ensureCounters(source, transfer, notes);
      }
      continue;
    }
    if (/^enchanted\b|^equipped\b/.test(ref)) {
      const host = source?.attachedTo ? board.find((perm) => String(perm.id) === String(source.attachedTo)) : undefined;
      if (host) ensureCounters(host, transfer, notes);
      continue;
    }
    const type = refType(ref);
    if (!type) continue;
    if (!/^(?:a|an|any|all|each|another|other|target|one|your|among|every|the)\b/.test(ref)) continue;
    let owners = [actor, opponent];
    if (/\byou control\b|\byour\b/.test(ref)) owners = [actor];
    else if (/\bopponents?\b|\byou don't control\b|\bdefending player\b/.test(ref)) owners = [opponent];

    const toSelf = Boolean(transfer.onto) && refersToSelf(transfer.onto, source);
    const candidates = board.filter((perm) => {
      if (!perm || !owners.includes(String(perm.controller)) || !hasType(perm, type)) return false;
      if (perm === source && (toSelf || /\b(?:another|other)\b/.test(ref))) return false;
      // Leave planeswalkers' loyalty alone unless the text names planeswalkers.
      if (/\bPlaneswalker\b/.test(lineOf(perm)) && type !== 'Planeswalker') return false;
      return true;
    });
    if (transfer.kind === 'loyalty') {
      const walker = candidates.find((perm) => /\bPlaneswalker\b/.test(lineOf(perm)));
      if (walker) ensureCounters(walker, transfer, notes);
      continue;
    }
    // Prefer a permanent that is not the destination and not the sweeping source.
    const preferredOwner = owners.length === 1 ? owners[0]
      : /\b(?:you control)\b/.test(transfer.onto) ? actor : actor;
    const ranked = [...candidates].sort((a, b) => {
      const rank = (p: any) => (p === source ? 10 : 0) + (String(p.controller) === preferredOwner ? 0 : 2)
        - (Number(p.counters?.[transfer.kind] || 0) >= transfer.amount ? 1 : 0);
      return rank(a) - rank(b);
    });
    let chosen = ranked.find((perm) => {
      if (transfer.kind !== '-1/-1') return true;
      return !/\bCreature\b/.test(lineOf(perm)) || Number(perm.baseToughness ?? perm.card?.toughness ?? 0) > transfer.amount;
    });
    if (!chosen) {
      const typeLine = type === 'Permanent' || type === 'nonland' ? 'Creature \u2014 Soldier' : type;
      chosen = addPermanent(state, preferredOwner, 'Counter Bearer', typeLine,
        transfer.kind === '-1/-1' ? { power: '8', toughness: '8' } : {});
    }
    ensureCounters(chosen, transfer, notes);
    // Mass moves: also put counters on one matching permanent of the other owner.
    if (/^(?:all|each|every)\b/.test(ref) && owners.length > 1) {
      const other = ranked.find((perm) => perm !== chosen && String(perm.controller) !== String(chosen.controller) && perm !== source);
      if (other && transfer.kind !== '-1/-1') ensureCounters(other, transfer, notes);
    }
  }
}

function seedManaValues(state: any, body: string, actor: string, opponent: string, source: any, notes: string[]): void {
  // Only when X is the announced {X}; a "where X is" definition needs that definition's own setup.
  if (!body.includes('{x}')) return;
  const re = /\b(creatures?|artifacts?|enchantments?|permanents?|lands?|cards?)\s+with\s+(?:mana value|converted mana cost)\s+(?:equal to\s+)?x\b(\s+or\s+(?:less|greater|more))?/g;
  const x = 1;
  for (const m of body.matchAll(re)) {
    const noun = m[1];
    const before = body.slice(0, m.index ?? 0).split(/[.,;:\n]/).pop() || '';
    const after = body.slice((m.index ?? 0) + m[0].length).split(/[.,;:\n]/)[0] || '';
    if (/\b(?:spells?|where)\b/.test(before.slice(-12))) continue;
    if (noun.startsWith('card')) {
      // Zone cards are handled below; a generic "cards with mana value X" on the top of a library is left alone.
      const zone = /\bgraveyards?\b/.test(after) ? 'graveyard' : /\byour hand\b|\bfrom your hand\b/.test(after) ? 'hand' : '';
      if (!zone) continue;
      const owner = /\bopponent/.test(after) ? opponent : actor;
      const pile: any[] | undefined = state.zones?.[owner]?.[zone];
      if (!Array.isArray(pile)) continue;
      const kind = /\bartifact\b/.test(before.slice(-30)) && !/\bcreature\b/.test(before.slice(-30)) ? 'Artifact' : 'Creature \u2014 Soldier';
      if (pile.some((card) => Number(card?.cmc ?? 0) === x && String(card?.type_line || '').includes(kind === 'Artifact' ? 'Artifact' : 'Creature'))) continue;
      pile.push({ id: nextId('mvcard'), name: 'Sweep Mana Value Card', type_line: kind, oracle_text: '', mana_cost: '{1}', cmc: x, colors: [],
        ...(kind !== 'Artifact' ? { power: '1', toughness: '1' } : {}), zone });
      state.zones[owner][zone + 'Count'] = pile.length;
      notes.push('history_seeded:mana_value_x:' + zone);
      continue;
    }
    const type = noun.startsWith('creature') ? 'Creature' : noun.startsWith('artifact') ? 'Artifact'
      : noun.startsWith('enchantment') ? 'Enchantment' : noun.startsWith('land') ? 'Land' : 'Permanent';
    if (type === 'Land') continue;
    const you = /^\s*(?:you control)\b/.test(after) || /\byour\s*$/.test(before) || (/\bfor each\b/.test(before) && /you control/.test(after));
    const opp = /^\s*(?:an opponent controls|your opponents control|you don't control)\b/.test(after);
    const owner = you ? actor : opp ? opponent : opponent;
    const board: any[] = state.battlefield || [];
    const prefix = before.trim().split(/\s+/).pop() || '';
    const color = COLORS[prefix];
    const exists = board.some((perm) => {
      if (!perm || perm === source || String(perm.card?.id || '') === SOURCE) return false;
      if ((you || opp) && String(perm.controller) !== owner) return false;
      if (!hasType(perm, type === 'Permanent' ? 'nonland' : type)) return false;
      if (color && !(perm.card?.colors || []).includes(color)) return false;
      const card = perm.card || {};
      return Number(card.manaValue ?? card.mana_value ?? card.cmc ?? 0) === x;
    });
    if (exists) continue;
    const typeLine = type === 'Creature' || type === 'Permanent' ? 'Creature \u2014 Soldier' : type;
    addPermanent(state, owner, 'Mana Value', typeLine, { mana_cost: '{1}', cmc: x, ...(color ? { colors: [color] } : {}) });
    notes.push('history_seeded:mana_value_x:' + type.toLowerCase() + ':' + owner);
  }
}

export function seedHistoryAndCounters(table: SeedTable, text: string, actor: string = P1, source?: any): string[] {
  const state = table.game?.state;
  if (!state || !text) return [];
  const opponent = actor === P2 ? P1 : P2;
  const body = clean(text);
  const sentences = body.split(/[.\n]+/).map((s) => s.trim()).filter(Boolean);
  const notes: string[] = [];
  seedLifeAndDiscards(state, sentences, actor, opponent, notes);
  seedEntered(state, sentences, actor, opponent, source, notes);
  seedGraveyards(state, body, actor, opponent, notes);
  seedCounters(state, text, actor, opponent, source, notes);
  seedManaValues(state, body, actor, opponent, source, notes);
  return notes;
}
