/**
 * Second batch of full_1230d harness seeds, parsed from oracle text only:
 *  - combat: "attacking creatures you control" (mark your creatures attacking), "target blocking creature you control";
 *  - counters: "for each <kind> counter on this / it / ~" on the source;
 *  - targets: "target creature or planeswalker that's <color>", "target multicolored permanent",
 *    "target Aura attached to a land", "Enchant Wall / snow land you control", "target face-down creature you control",
 *    "N target creature cards in your graveyard", "<type> card in your graveyard" (sorcery, Aura, legendary creature, ...);
 *  - sacrifices: "sacrifice a <color> creature", "sacrifice a legendary creature", "sacrifice an artifact token";
 *  - "cast another <color> spell this turn" gives the seeded prior spell that color.
 * Notes are recorded as `am109_seeded:`.
 */

import { normalizeCreatureTypeWord } from '../../../shared/src/creatureTypes.js';

type SeedTable = { game: any };

const P1 = 'p1';
const P2 = 'p2';
const SOURCE = 'sweep_source';
let seq = 0;
const nextId = (kind: string) => 'am109b_' + kind.toLowerCase().replace(/[^a-z0-9]+/g, '_') + '_' + (++seq);
const clean = (text: unknown) => String(text || '').replace(/\([^)]*\)/g, ' ').replace(/"[^"]*"/g, ' ').replace(/\u2019/g, "'").toLowerCase();
const lineOf = (perm: any) => String(perm?.card?.type_line || '');
const isCreature = (perm: any) => /\bCreature\b/.test(lineOf(perm));
const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const WORDS: Record<string, number> = { two: 2, three: 3, four: 4 };
const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

function board(state: any): any[] {
  if (!Array.isArray(state.battlefield)) state.battlefield = [];
  return state.battlefield;
}

function addPermanent(state: any, owner: string, kind: string, card: Record<string, unknown>, extra: Record<string, unknown> = {}): any {
  const id = nextId(kind);
  const creature = /\bCreature\b/.test(String(card.type_line || ''));
  const power = String(card.power ?? '2');
  const toughness = String(card.toughness ?? '2');
  const perm: any = {
    id: 'perm_' + id, controller: owner, owner, tapped: false, counters: {}, summoningSickness: false,
    ...(creature ? { basePower: Number(power), baseToughness: Number(toughness) } : {}),
    card: { id, name: 'Sweep ' + kind, type_line: 'Creature \u2014 Bear', oracle_text: '', mana_cost: '{2}', cmc: 2, colors: [], ...(creature ? { power, toughness } : {}), ...card, zone: 'battlefield' },
    ...extra,
  };
  board(state).push(perm);
  return perm;
}

const colorsOf = (perm: any): string[] => (Array.isArray(perm?.card?.colors) ? perm.card.colors : []);

function seedCombat(state: any, body: string, actor: string, opponent: string, source: any, notes: string[]): void {
  if (/\battack(?:ing|s|ed)?\b/.test(body) && /\battacking (?:[a-z]+ ){0,2}?creatures? you control\b|\battacking [a-z]+s you control\b|\bcreature you control attacks\b|\battacking (?!creatures?\b)[a-z]+s\b/.test(body)) {
    const mine = board(state).filter((perm) => isCreature(perm) && String(perm.controller) === actor);
    const subMatch = body.match(/\battacking (?!creatures?\b)([a-z]+)s\b/);
    const subWord = subMatch ? normalizeCreatureTypeWord(subMatch[1]) : null;
    if (subWord && !/\battacking (?:[a-z]+ ){0,2}?creatures? you control\b/.test(body)) {
      const sub = subWord.charAt(0).toUpperCase() + subWord.slice(1);
      const ofSub = (perm: any) => lineOf(perm).split(/\s*[—]\s*|\s+-\s+/).slice(1).join(' ').toLowerCase().split(/\s+/).includes(subWord.toLowerCase()) || /\bChangeling\b/.test(lineOf(perm));
      let typed = mine.filter((perm) => ofSub(perm));
      if (!typed.some((perm) => perm.attacking)) {
        if (!typed.length) typed = [addPermanent(state, actor, sub + ' Attacker', { name: 'Sweep ' + sub, type_line: 'Creature — ' + sub })];
        for (const perm of typed.slice(0, 2)) { perm.attacking = opponent; perm.attackedThisTurn = true; }
        notes.push('am109_seeded:attacking_subtype:' + subWord.toLowerCase());
      }
    } else
    if (!mine.some((perm) => perm.attacking)) {
      for (const perm of mine.slice(0, 2)) {
        perm.attacking = opponent;
        perm.attackedThisTurn = true;
      }
      if (mine.length) notes.push('am109_seeded:attacking_you_control:' + Math.min(2, mine.length));
    }
  }
  if (/\bblocking creatures? you control\b/.test(body)) {
    const mine = board(state).filter((perm) => isCreature(perm) && String(perm.controller) === actor && perm !== source);
    if (!mine.some((perm) => perm.blocking)) {
      const pick = mine[0];
      if (pick) {
        pick.blocking = true;
        pick.blockedThisTurn = true;
        const attacker = board(state).find((perm) => isCreature(perm) && String(perm.controller) === opponent);
        if (attacker && !attacker.attacking) {
          attacker.attacking = actor;
          attacker.attackedThisTurn = true;
          attacker.blocked = true;
        }
        notes.push('am109_seeded:blocking_you_control');
      }
    }
  }
}

function seedSourceCounters(body: string, source: any, notes: string[]): void {
  if (!source) return;
  for (const m of body.matchAll(/\bnumber of ([+0-9\/-]+|[a-z][a-z-]*) counters? on (this [a-z]+|it|~)\b/g)) {
    const kind = m[1];
    if (kind === 'loyalty' || kind === 'time') continue;
    const counters = { ...(source.counters || {}) };
    if (Number(counters[kind] || 0) >= 2) continue;
    counters[kind] = 2;
    source.counters = counters;
    notes.push('am109_seeded:counters:number_of_source:' + kind);
  }
  for (const m of body.matchAll(/\bfor each ([a-z0-9+\/-]+) counters? on (this [a-z]+|it|~)\b/g)) {
    const kind = m[1];
    if (kind === 'loyalty' || kind === 'time') continue;
    const counters = { ...(source.counters || {}) };
    if (Number(counters[kind] || 0) >= 2) continue;
    counters[kind] = 2;
    source.counters = counters;
    notes.push('am109_seeded:counters:for_each_source:' + kind);
  }
}

function seedMoreTargets(state: any, body: string, actor: string, opponent: string, notes: string[]): void {
  const colored = body.match(/\btarget (creature or planeswalker|creature|permanent) that's (white|blue|black|red|green)(?: or (white|blue|black|red|green))?\b/);
  if (colored) {
    const codes = [colored[2], colored[3]].filter(Boolean).map((c) => COLORS[c as string]);
    const ok = board(state).some((perm) => (/\b(Creature|Planeswalker)\b/.test(lineOf(perm))) && colorsOf(perm).some((c) => codes.includes(c)));
    if (!ok) {
      addPermanent(state, opponent, 'Colored', { name: 'Sweep ' + title(colored[2]) + ' Target', type_line: 'Creature \u2014 Knight', colors: [codes[0]] });
      notes.push('am109_seeded:target_thats_color:' + colored[2]);
    }
  }
  if (/\btarget multicolou?red (permanent|creature)\b/.test(body)) {
    const ok = board(state).some((perm) => colorsOf(perm).length >= 2 && (colored0(body) ? isCreature(perm) : !/\bLand\b/.test(lineOf(perm))));
    if (!ok) {
      addPermanent(state, opponent, 'Multicolored', { name: 'Sweep Gold Knight', type_line: 'Creature \u2014 Knight', colors: ['W', 'U'] });
      notes.push('am109_seeded:target_multicolored');
    }
  }
  if (/\baura attached to a land\b/.test(body)) {
    const land = board(state).find((perm) => /\bLand\b/.test(lineOf(perm)) && String(perm.controller) === actor);
    const has = board(state).some((perm) => /\bAura\b/.test(lineOf(perm)) && board(state).some((l) => String(l.id) === String(perm.attachedTo) && /\bLand\b/.test(lineOf(l))));
    if (land && !has) {
      const aura = addPermanent(state, actor, 'Land Aura', { name: 'Sweep Land Aura', type_line: 'Enchantment \u2014 Aura', oracle_text: 'Enchant land', colors: ['G'] }, { attachedTo: land.id });
      land.attachments = [...(Array.isArray(land.attachments) ? land.attachments : []), aura.id];
      notes.push('am109_seeded:aura_on_land');
    }
  }
  if (/\benchant wall\b|\btarget wall\b/.test(body) && !board(state).some((perm) => /\bWall\b/.test(lineOf(perm)))) {
    addPermanent(state, actor, 'Wall', { name: 'Sweep Wall', type_line: 'Creature \u2014 Wall', power: '0', toughness: '4' });
    notes.push('am109_seeded:wall');
  }
  if (/\benchant snow land you control\b/.test(body) && !board(state).some((perm) => /\bSnow\b/.test(lineOf(perm)) && String(perm.controller) === actor)) {
    addPermanent(state, actor, 'Snow', { name: 'Snow-Covered Forest', type_line: 'Basic Snow Land \u2014 Forest' });
    notes.push('am109_seeded:snow_land_you_control');
  }
  if (/\bface-down creatures? you control\b/.test(body) && !board(state).some((perm) => String(perm.controller) === actor && (perm.faceDown || perm.isFaceDown || perm.card?.faceDown))) {
    addPermanent(state, actor, 'Facedown', { name: 'Sweep Morph', type_line: 'Creature', faceDown: true }, { faceDown: true, isFaceDown: true });
    notes.push('am109_seeded:face_down_you_control');
  }
  seedGraveyard(state, body, actor, notes);
}

function colored0(body: string): boolean {
  return /\btarget multicolou?red creature\b/.test(body);
}

function graveyardOf(state: any, pid: string): any[] | undefined {
  const zone = state.zones?.[pid];
  if (!zone) return undefined;
  if (!Array.isArray(zone.graveyard)) zone.graveyard = [];
  return zone.graveyard;
}

function pushGrave(pile: any[], state: any, pid: string, card: Record<string, unknown>): void {
  const id = nextId('gy');
  pile.push({ id, oracle_text: '', mana_cost: '{2}', cmc: 2, colors: [], ...card, zone: 'graveyard' });
  state.zones[pid].graveyardCount = pile.length;
}

function seedGraveyard(state: any, body: string, actor: string, notes: string[]): void {
  const pile = graveyardOf(state, actor);
  if (!pile) return;
  const many = body.match(/\b(two|three|four) target creature cards in your graveyard\b/);
  if (many) {
    const need = WORDS[many[1]];
    let have = pile.filter((card) => /\bCreature\b/.test(String(card?.type_line || ''))).length;
    let added = 0;
    while (have < need) {
      pushGrave(pile, state, actor, { name: 'Sweep Graveyard Bear', type_line: 'Creature \u2014 Bear', power: '2', toughness: '2', colors: ['G'] });
      have++;
      added++;
    }
    if (added) notes.push('am109_seeded:graveyard_creatures:' + need);
  }
  const typed = body.match(/\btarget (sorcery|instant|aura|legendary creature|enchantment creature|outlaw creature) cards? (?:in|from) (?:your|a) graveyard\b/);
  if (typed) {
    const word = typed[1];
    const matches = (card: any) => {
      const line = String(card?.type_line || '');
      if (word === 'sorcery') return /\bSorcery\b/.test(line);
      if (word === 'instant') return /\bInstant\b/.test(line);
      if (word === 'aura') return /\bAura\b/.test(line);
      if (word === 'legendary creature') return /\bLegendary\b/.test(line) && /\bCreature\b/.test(line);
      if (word === 'enchantment creature') return /\bEnchantment\b/.test(line) && /\bCreature\b/.test(line);
      return /\b(Assassin|Mercenary|Pirate|Rogue|Warlock)\b/.test(line);
    };
    if (!pile.some(matches)) {
      const typeLine = word === 'sorcery' ? 'Sorcery' : word === 'instant' ? 'Instant' : word === 'aura' ? 'Enchantment \u2014 Aura'
        : word === 'legendary creature' ? 'Legendary Creature \u2014 Human' : word === 'enchantment creature' ? 'Enchantment Creature \u2014 Spirit' : 'Creature \u2014 Rogue';
      pushGrave(pile, state, actor, { name: 'Sweep Graveyard ' + title(word), type_line: typeLine, ...(typeLine.includes('Creature') ? { power: '2', toughness: '2' } : {}) });
      notes.push('am109_seeded:graveyard_typed:' + word.replace(/\s+/g, '_'));
    }
  }
}

function seedSacrifices(state: any, body: string, actor: string, notes: string[]): void {
  const mine = () => board(state).filter((perm) => String(perm.controller) === actor);
  const sacColors = new Set<string>();
  for (const m of body.matchAll(/\bsacrifice ([^:.;]*)/g)) {
    for (const c of m[0].match(/white|blue|black|red|green/g) || []) sacColors.add(c);
  }
  for (const color of sacColors) {
    const m = [color, color];
    const code = COLORS[m[1]];
    if (!mine().some((perm) => isCreature(perm) && colorsOf(perm).includes(code) && String(perm.card?.id) !== SOURCE)) {
      addPermanent(state, actor, title(m[1]) + ' Sacrifice', { name: 'Sweep ' + title(m[1]) + ' Creature', type_line: 'Creature \u2014 Knight', colors: [code] });
      notes.push('am109_seeded:sacrifice_color:' + m[1]);
    }
  }
  if (/\bsacrifice a legendary creature\b/.test(body) && !mine().some((perm) => isCreature(perm) && /^Legendary\b/.test(lineOf(perm)) && String(perm.card?.id) !== SOURCE)) {
    addPermanent(state, actor, 'Legendary', { name: 'Sweep Legend', type_line: 'Legendary Creature \u2014 Human' });
    notes.push('am109_seeded:sacrifice_legendary');
  }
  if (/\bsacrifice an artifact token\b/.test(body) && !mine().some((perm) => /\bArtifact\b/.test(lineOf(perm)) && (perm.isToken || perm.card?.isToken))) {
    addPermanent(state, actor, 'Artifact Token', { name: 'Treasure', type_line: 'Token Artifact \u2014 Treasure', isToken: true }, { isToken: true });
    notes.push('am109_seeded:sacrifice_artifact_token');
  }
  for (const m of body.matchAll(/\bsacrifice (?:a|an|another|two|three|x) (?:other )?([a-z]+) creatures?\b/g)) {
    const word = m[1];
    if (['white','blue','black','red','green','legendary','nonlegendary','artifact','enchantment','token','creature','land','tapped','untapped','attacking','blocking'].includes(word)) continue;
    const subtype = normalizeCreatureTypeWord(word);
    if (!subtype) continue;
    const sub = subtype.charAt(0).toUpperCase() + subtype.slice(1);
    const mentions = body.split('sacrifice ').slice(1).filter((part) => ['a ', 'an ', 'another ', 'two ', 'three ', 'x '].some((q) => part.startsWith(q + word + ' creature') || part.startsWith(q + 'other ' + word + ' creature'))).length;
    const have = mine().filter((perm) => isCreature(perm) && String(perm.card?.id) !== SOURCE
      && lineOf(perm).split(/\s*[—]\s*|\s+-\s+/).slice(1).join(' ').toLowerCase().split(/\s+/).includes(subtype.toLowerCase())).length;
    for (let n = have; n < Math.max(1, mentions) + (mentions > 1 ? 1 : 0); n++) {
    addPermanent(state, actor, sub + ' Sacrifice', { name: 'Sweep ' + sub, type_line: 'Creature — ' + sub });
    notes.push('am109_seeded:sacrifice_subtype:' + subtype.toLowerCase());
    }
  }
}

function seedPriorSpellColor(state: any, body: string, notes: string[]): void {
  const m = body.match(/\bif you've cast another (white|blue|black|red|green) spell this turn\b/);
  if (!m || !Array.isArray(state.spellsCastThisTurn)) return;
  const code = COLORS[m[1]];
  const prior = state.spellsCastThisTurn.find((entry: any) => String(entry?.cardId || '') === 'sweep_req_prior_spell');
  if (!prior) return;
  const colors = Array.isArray(prior.colors) ? prior.colors : [];
  if (colors.includes(code)) return;
  prior.colors = [...colors, code];
  prior.colorIdentity = prior.colors;
  notes.push('am109_seeded:prior_spell_color:' + m[1]);
}

export function seedAm109bForText(table: SeedTable, text: string, actor: string = P1, source?: any): string[] {
  const state = table.game?.state;
  if (!state || !text) return [];
  const opponent = actor === P2 ? P1 : P2;
  const body = clean(text);
  const notes: string[] = [];
  seedCombat(state, body, actor, opponent, source, notes);
  seedSourceCounters(body, source, notes);
  seedMoreTargets(state, body, actor, opponent, notes);
  seedSacrifices(state, body, actor, notes);
  seedPriorSpellColor(state, body, notes);
  return [...new Set(notes)];
}

