/**
 * Outcome sweep seeds for situations the minimal board never sets up, parsed from oracle text only:
 *  - turn history: "if you attacked this turn" (Raid), "if a creature died this turn" (Morbid),
 *    "if a permanent left the battlefield under your control this turn" (Revolt / Disappear);
 *  - board: "if you control another <Subtype>", "each other <Subtype> you control",
 *    "if you control two or more <basic land type>s / Gates";
 *  - counters the effect reads: "the number of <kind> counters on this / it / ~",
 *    "double the number of ... counters on target ...";
 *  - top of library checks: "look at / reveal the top card of your library. If it's a <type> card";
 *  - tap-other costs: "tap N untapped <type> you control";
 *  - targets the base board lacks: snow lands, Vehicles, subtype cards in your graveyard,
 *    "<color> permanent", "<color> or <color> creature with flying".
 * Everything is seeded before the action snapshot and recorded as `am109_seeded:` notes.
 * Negative conditions ("if you didn't attack", "if it had no time counters") are never seeded.
 */
import { normalizeCreatureTypeWord } from '../../../shared/src/creatureTypes.js';
import { counterKey } from './sweepBoardKeywordSeeds.js';

const P1 = 'p1';
const P2 = 'p2';
const SOURCE = 'sweep_source';

type SeedTable = { game: any };

const WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const clean = (text: unknown) => String(text || '').replace(/\([^)]*\)/g, ' ').replace(/"[^"]*"/g, ' ').replace(/\u2019/g, "'").toLowerCase();
const lineOf = (perm: any) => String(perm?.card?.type_line || '');
const isCreature = (perm: any) => /\bCreature\b/.test(lineOf(perm));
const num = (raw: string) => (/^\d+$/.test(raw) ? Number(raw) : WORDS[raw] ?? 1);
const COLORS = ['white', 'blue', 'black', 'red', 'green'];
const COLOR_CODE: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };

let seq = 0;
const nextId = (kind: string) => 'sweep_am109_' + kind + '_' + (++seq);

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

const isSource = (perm: any, source: any) => perm === source || String(perm?.card?.id || '') === SOURCE;

function subtypeOf(word: string): string | undefined {
  const normalized = normalizeCreatureTypeWord(word.toLowerCase());
  return normalized ? title(normalized) : undefined;
}

function hasSubtype(perm: any, subtype: string): boolean {
  const parts = lineOf(perm).split(/\s*[\u2014]\s*|\s+-\s+/);
  return (parts[1] || '').toLowerCase().split(/\s+/).includes(subtype.toLowerCase());
}

function selfNames(source: any): string[] {
  const name = String(source?.card?.name || '').toLowerCase().split('//')[0].trim();
  return name ? [name, name.split(',')[0].trim()] : [];
}

function refersToSelf(ref: string, source: any): boolean {
  const text = ref.trim();
  if (/^(?:~|it|itself)(?:\b|$)/.test(text)) return true;
  if (/^this (?:creature|artifact|enchantment|permanent|land|planeswalker|vehicle|saga|card)\b/.test(text)) return true;
  return selfNames(source).some((name) => text.startsWith(name));
}

function library(table: SeedTable, pid: string): any[] | undefined {
  const map = table.game?.libraries;
  if (map instanceof Map && Array.isArray(map.get(pid))) return map.get(pid);
  const zone = table.game?.state?.zones?.[pid]?.library;
  return Array.isArray(zone) ? zone : undefined;
}

function seedHistory(state: any, body: string, actor: string, opponent: string, source: any, notes: string[]): void {
  const negative = /\b(?:didn't|did not|haven't|hasn't|no creatures?|never)\b[^.]*\b(?:attack|died|left)\b/;
  for (const sentence of body.split(/[.\n]+/)) {
    if (negative.test(sentence)) continue;
    const attacked = /\byou attacked this turn\b/.test(sentence) || /\byou attacked with (\w+) or more creatures this turn\b/.test(sentence)
      || /\bactivate only if you attacked with (\w+) or more creatures this turn\b/.test(sentence);
    // "you lose 4 life unless you attacked this turn" (Bellowing Saddlebrute): the effect happens only when you
    // did NOT attack, so seeding the attack would correctly suppress it and leave nothing to observe.
    const unlessAttacked = /\bunless\b[^.]*\byou(?:'ve| have)? attacked\b/.test(sentence);
    if (attacked && !unlessAttacked) {
      const withN = sentence.match(/\battacked with (\w+) or more creatures this turn\b/);
      const need = withN ? Math.max(1, num(withN[1])) : 1;
      const mine = board(state).filter((perm) => isCreature(perm) && String(perm.controller) === actor);
      let marked = mine.filter((perm) => perm.attackedThisTurn === true).length;
      for (const perm of mine) {
        if (marked >= need) break;
        if (perm.attackedThisTurn === true) continue;
        perm.attackedThisTurn = true;
        marked += 1;
      }
      while (marked < need) {
        addPermanent(state, actor, 'Attacker', { name: 'Sweep Attacker', type_line: 'Creature \u2014 Soldier' }, { attackedThisTurn: true });
        marked += 1;
      }
      const counts = state.creaturesAttackedThisTurn && typeof state.creaturesAttackedThisTurn === 'object' ? { ...state.creaturesAttackedThisTurn } : {};
      if (!(Number(counts[actor] || 0) >= need)) counts[actor] = need;
      state.creaturesAttackedThisTurn = counts;
      const players = state.attackedPlayersThisTurnByPlayer && typeof state.attackedPlayersThisTurnByPlayer === 'object' ? { ...state.attackedPlayersThisTurnByPlayer } : {};
      if (!Array.isArray(players[actor]) || players[actor].length === 0) players[actor] = [opponent];
      state.attackedPlayersThisTurnByPlayer = players;
      notes.push('am109_seeded:attacked_this_turn:' + need);
    }
    if (/\b(?:a|another|one or more) creatures? (?:died|was put into a graveyard from the battlefield) this turn\b/.test(sentence) || /\bif a creature died this turn\b/.test(sentence)) {
      state.creatureDiedThisTurn = true;
      const map = state.creaturesDiedThisTurnByController && typeof state.creaturesDiedThisTurnByController === 'object' ? { ...state.creaturesDiedThisTurnByController } : {};
      if (!(Number(map[opponent] || 0) >= 1) && !(Number(map[actor] || 0) >= 1)) map[opponent] = 1;
      state.creaturesDiedThisTurnByController = map;
      notes.push('am109_seeded:creature_died_this_turn');
    }
    if (/\bpermanent (?:left the battlefield under your control|you controlled left the battlefield) this turn\b/.test(sentence)) {
      const map = state.permanentLeftBattlefieldThisTurn && typeof state.permanentLeftBattlefieldThisTurn === 'object' ? { ...state.permanentLeftBattlefieldThisTurn } : {};
      if (map[actor] !== true) {
        map[actor] = true;
        state.permanentLeftBattlefieldThisTurn = map;
        notes.push('am109_seeded:permanent_left_battlefield');
      }
    }
  }
}

function seedBoardConditions(state: any, body: string, actor: string, source: any, notes: string[]): void {
  const opponent = actor === P2 ? P1 : P2;
  const ensureSubtype = (subtype: string, label: string) => {
    const have = board(state).some((perm) => String(perm.controller) === actor && !isSource(perm, source) && isCreature(perm) && hasSubtype(perm, subtype));
    if (have) return;
    addPermanent(state, actor, subtype, { name: 'Sweep ' + subtype, type_line: 'Creature \u2014 ' + subtype });
    notes.push('am109_seeded:' + label + ':' + subtype.toLowerCase());
  };
  for (const m of body.matchAll(/\bif you control (?:another|an?|\d+|two|three) (?:other )?([a-z][a-z'-]*)(?: creature)?\b(?! (?:card|with|named))/g)) {
    const subtype = subtypeOf(m[1]);
    if (subtype) ensureSubtype(subtype, 'control_subtype');
  }
  for (const m of body.matchAll(/\beach other ([a-z][a-z'-]*) (?:creature )?you control\b/g)) {
    const subtype = subtypeOf(m[1]);
    if (subtype) ensureSubtype(subtype, 'each_other_subtype');
  }
  for (const m of body.matchAll(/\bif you control (\w+) or more (plains|islands|swamps|mountains|forests|gates)\b/g)) {
    const need = num(m[1]);
    const word = m[2];
    const singular = word === 'gates' ? 'gate' : word.slice(0, -1);
    const matches = (perm: any) => String(perm.controller) === actor && new RegExp('\\b' + singular + '\\b', 'i').test(lineOf(perm));
    let have = board(state).filter(matches).length;
    let added = 0;
    while (have < need && added < 10) {
      if (word === 'gates') addPermanent(state, actor, 'Gate', { name: 'Sweep Gate', type_line: 'Land \u2014 Gate' });
      else addPermanent(state, actor, title(singular), { name: title(singular), type_line: 'Basic Land \u2014 ' + title(singular) });
      have += 1;
      added += 1;
    }
    if (added) notes.push('am109_seeded:lands:' + word + ':' + need);
  }
  if (/\bif you control a tapped creature\b/.test(body)
    && !board(state).some((perm) => String(perm.controller) === actor && isCreature(perm) && perm.tapped && !isSource(perm, source))) {
    const victim = board(state).find((perm) => String(perm.controller) === actor && isCreature(perm) && !perm.tapped && !isSource(perm, source));
    if (victim) {
      victim.tapped = true;
      notes.push('am109_seeded:tapped_creature');
    }
  }
  // "if you control a <color> permanent"
  for (const m of body.matchAll(/\bif you control an? (white|blue|black|red|green) permanent\b/g)) {
    const code = COLOR_CODE[m[1]];
    if (board(state).some((perm) => String(perm.controller) === actor && (perm.card?.colors || []).includes(code))) continue;
    addPermanent(state, actor, title(m[1]), { name: 'Sweep ' + title(m[1]) + ' Permanent', type_line: 'Creature \u2014 Soldier', colors: [code] });
    notes.push('am109_seeded:control_color:' + m[1]);
  }
  // "if you control an Equipment"
  if (/\bif you control an equipment\b/.test(body) && !board(state).some((perm) => String(perm.controller) === actor && /\bEquipment\b/.test(lineOf(perm)))) {
    addPermanent(state, actor, 'Equipment', { name: 'Sweep Blade', type_line: 'Artifact \u2014 Equipment', mana_cost: '{1}', cmc: 1 });
    notes.push('am109_seeded:control_equipment');
  }
  // "if you control a Desert or there is a Desert card in your graveyard"
  if (/\bdesert\b/.test(body) && /\bif you control a desert or there is a desert card in your graveyard\b/.test(body)
    && !board(state).some((perm) => String(perm.controller) === actor && /\bDesert\b/.test(lineOf(perm)))
    && !(state.zones?.[actor]?.graveyard || []).some((card: any) => /\bDesert\b/.test(String(card?.type_line || '')))) {
    addPermanent(state, actor, 'Desert', { name: 'Sweep Desert', type_line: 'Land \u2014 Desert' });
    notes.push('am109_seeded:desert');
  }
  // Corrupted: "if an opponent has three or more poison counters"
  const poison = body.match(/\bif (?:an opponent|a player|any opponent) has (\w+) or more poison counters\b/);
  if (poison) {
    const need = Math.max(3, num(poison[1]));
    const player = (state.players || []).find((p: any) => String(p?.id) === opponent);
    if (player && !(Number(player.poisonCounters || 0) >= need)) {
      player.poisonCounters = need;
      notes.push('am109_seeded:opponent_poison:' + need);
    }
  }
}

function putCounters(perm: any, kind: string, amount: number, notes: string[], label: string): void {
  if (!perm) return;
  const counters = { ...(perm.counters || {}) };
  if (Number(counters[kind] || 0) >= amount) return;
  counters[kind] = amount;
  perm.counters = counters;
  notes.push('am109_seeded:counters:' + label + ':' + kind + ':' + String(perm.id));
}

function seedCounters(state: any, body: string, actor: string, source: any, notes: string[]): void {
  if (!source) return;
  // "if it had no time counters" style negatives must stay unseeded.
  for (const m of body.matchAll(/\bnumber of ([a-z+\/-]+) counters on ([^.,;]+)/g)) {
    const kind = counterKey(m[1]);
    if (!kind || kind === 'loyalty') continue;
    if (refersToSelf(m[2], source)) putCounters(source, kind, 2, notes, 'source');
  }
  for (const m of body.matchAll(/\bdouble the number of (?:each kind of |[a-z+\/-]+ )?counters? on ([^.,;]+)/g)) {
    const ref = m[1];
    if (refersToSelf(ref, source)) {
      putCounters(source, '+1/+1', 2, notes, 'double_source');
      continue;
    }
    if (!/\btarget\b/.test(ref)) continue;
    const wantsCreature = /\bcreatures?\b/.test(ref);
    const candidates = board(state).filter((perm) => perm !== source && !/\bPlaneswalker\b/.test(lineOf(perm))
      && (!wantsCreature || isCreature(perm)) && (/\byou control\b/.test(ref) ? String(perm.controller) === actor : true));
    const withCounters = candidates.find((perm) => Object.entries(perm.counters || {}).some(([k, v]) => k !== 'loyalty' && Number(v) > 0));
    if (withCounters) continue;
    const chosen = candidates.find((perm) => String(perm.controller) === actor) || candidates[0];
    if (chosen) putCounters(chosen, '+1/+1', 2, notes, 'double_target');
  }
}

function seedLibraryTop(table: SeedTable, body: string, actor: string, notes: string[]): void {
  const m = body.match(/\b(?:look at|reveal) the top card of your library\.\s*(?:then )?if (?:that card|it's|it is) (?:is )?(?:an? )?([^,.]+?(?:, non[a-z]+)?)(?: card)?\b/);
  if (!m) return;
  const want = m[1];
  const lib = library(table, actor);
  if (!lib || lib.length === 0) return;
  const matches = (card: any) => {
    const line = String(card?.type_line || '').toLowerCase();
    if (/\bsnow\b/.test(want)) return Boolean(card?.snow) || /\bsnow\b/.test(line) || /\bsnow\b/.test(String(card?.oracle_text || '').toLowerCase()) || (card?.keywords || []).map(String).map((k: string) => k.toLowerCase()).includes('snow');
    if (/noncreature, nonland/.test(want)) return !/creature|land/.test(line);
    if (/\bcreature\b/.test(want)) return /creature/.test(line);
    if (/\bartifact\b/.test(want)) return /artifact/.test(line);
    if (/\bland\b/.test(want)) return /land/.test(line);
    return true;
  };
  if (matches(lib[0])) return;
  const index = lib.findIndex(matches);
  if (index > 0) {
    lib.unshift(...lib.splice(index, 1));
    notes.push('am109_seeded:library_top:' + want.replace(/\s+/g, '_'));
    return;
  }
  const filler: Record<string, unknown> | undefined = /\bsnow\b/.test(want)
    ? { name: 'Snow-Covered Forest', type_line: 'Basic Snow Land \u2014 Forest', oracle_text: '({T}: Add {G}.)' }
    : /noncreature, nonland/.test(want) ? { name: 'Sweep Library Spark', type_line: 'Instant', mana_cost: '{R}', cmc: 1, colors: ['R'] }
    : /\bartifact\b/.test(want) ? { name: 'Sweep Library Gear', type_line: 'Artifact', mana_cost: '{1}', cmc: 1 }
    : /\bcreature\b/.test(want) && !/noncreature/.test(want) ? { name: 'Sweep Library Bear', type_line: 'Creature \u2014 Bear', mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', colors: ['G'] }
    : /\bland\b/.test(want) && !/nonland/.test(want) ? { name: 'Forest', type_line: 'Basic Land \u2014 Forest' } : undefined;
  if (!filler) return;
  lib.unshift({ id: nextId('libtop'), mana_cost: '', cmc: 0, colors: [], oracle_text: '', ...filler, zone: 'library' });
  notes.push('am109_seeded:library_top:' + want.replace(/\s+/g, '_'));
}

function tapCostMatches(perm: any, phrase: string): boolean {
  const line = lineOf(perm).toLowerCase();
  if (/\btokens?\b/.test(phrase) && !(perm.isToken || perm.card?.isToken || /\btoken\b/.test(line))) return false;
  if (/\bnontoken\b/.test(phrase) && (perm.isToken || perm.card?.isToken || /\btoken\b/.test(line))) return false;
  if (/\bsnow\b/.test(phrase) && !/\bsnow\b/.test(line)) return false;
  if (/\bartifact creatures?\b/.test(phrase)) return /artifact/.test(line) && /creature/.test(line);
  if (/\bartifacts?\b/.test(phrase) && !/artifact creatures?\b/.test(phrase)) return /artifact/.test(line);
  if (/\blands?\b/.test(phrase)) return /\bland\b/.test(line);
  if (/\bcreatures?\b/.test(phrase) && !/artifact creatures?/.test(phrase)) return /creature/.test(line);
  for (const word of phrase.split(/\s+/)) {
    const subtype = subtypeOf(word.replace(/s$/, '') === word ? word : word) || subtypeOf(word);
    if (subtype && !/^(?:untapped|nontoken|token|tokens|snow|artifact|creature|creatures|land|lands|other)$/.test(word)) {
      if (!line.includes(subtype.toLowerCase())) return false;
    }
  }
  return true;
}

function tapCostCard(phrase: string): Record<string, unknown> {
  if (/\bsnow\b/.test(phrase) && /\blands?\b/.test(phrase)) return { name: 'Snow-Covered Forest', type_line: 'Basic Snow Land \u2014 Forest' };
  if (/\bartifact creatures?\b/.test(phrase)) return { name: 'Sweep Tap Construct', type_line: 'Artifact Creature \u2014 Construct' };
  if (/\bartifacts?\b/.test(phrase)) return { name: 'Sweep Tap Gear', type_line: 'Artifact' };
  if (/\blands?\b/.test(phrase)) return { name: 'Forest', type_line: 'Basic Land \u2014 Forest' };
  for (const word of phrase.split(/\s+/)) {
    if (/^(?:untapped|nontoken|tokens?|snow|other|creatures?)$/.test(word)) continue;
    const subtype = subtypeOf(word);
    if (subtype) return { name: 'Sweep ' + subtype, type_line: 'Creature \u2014 ' + subtype };
  }
  return { name: 'Sweep Tap Soldier', type_line: 'Creature \u2014 Soldier' };
}

function seedTapCosts(state: any, body: string, actor: string, source: any, notes: string[]): void {
  for (const m of body.matchAll(/(?:^|[,:]\s*|\b)\btap (a|an|one|two|three|four|five|\d+) untapped ([a-z ,'-]+?) you control\b/g)) {
    const need = num(m[1]);
    const phrase = m[2];
    if (need > 6) continue;
    const candidates = board(state).filter((perm) => String(perm.controller) === actor && !perm.tapped && perm !== source && tapCostMatches(perm, phrase));
    let added = 0;
    for (let have = candidates.length; have < need; have++) {
      const card = tapCostCard(phrase);
      const extra: Record<string, unknown> = /\btokens?\b/.test(phrase) && !/nontoken/.test(phrase) ? { isToken: true } : {};
      if (extra.isToken) card.type_line = 'Token ' + String(card.type_line);
      addPermanent(state, actor, 'Tap Cost', card, extra);
      added += 1;
    }
    if (added) notes.push('am109_seeded:tap_cost:' + phrase.replace(/\s+/g, '_') + ':' + need);
  }
}

function seedTargets(state: any, body: string, actor: string, opponent: string, notes: string[]): void {
  if (/\btarget (?:[a-z]+ )*snow lands?\b/.test(body) && !board(state).some((perm) => /\bSnow\b/.test(lineOf(perm)))) {
    addPermanent(state, actor, 'Snow', { name: 'Snow-Covered Forest', type_line: 'Basic Snow Land \u2014 Forest' });
    notes.push('am109_seeded:target_snow_land');
  }
  if (/\btarget (?:[a-z]+ )*vehicles?\b/.test(body) && !board(state).some((perm) => /\bVehicle\b/.test(lineOf(perm)))) {
    const owner = /\bvehicles? you control\b/.test(body) ? actor : actor;
    addPermanent(state, owner, 'Vehicle', { name: 'Sweep Vehicle', type_line: 'Artifact \u2014 Vehicle', power: '3', toughness: '3' });
    notes.push('am109_seeded:target_vehicle');
  }
  // Graveyard cards with a subtype the fixture cards lack.
  for (const m of body.matchAll(/\btarget ((?:[a-z]+(?:,)? ){0,2}?(?:or [a-z]+ )?)(creature |permanent )?cards? (?:with mana value [^,.]*? )?(?:in|from) your graveyard\b/g)) {
    const words = m[1].split(/,|\bor\b|\band\b|\s+/).map((w) => w.trim()).filter(Boolean);
    const subtypes = words.map((w) => (w === 'equipment' || w === 'vehicle' || w === 'saga' ? title(w) : subtypeOf(w))).filter((w): w is string => Boolean(w));
    if (!subtypes.length || words.some((w) => ['creature', 'artifact', 'enchantment', 'instant', 'sorcery', 'land', 'permanent', 'nonland', 'noncreature', 'legendary', 'nonlegendary'].includes(w))) continue;
    const pile: any[] = Array.isArray(state.zones?.[actor]?.graveyard) ? state.zones[actor].graveyard : [];
    if (pile.some((card) => subtypes.some((s) => new RegExp('\\b' + s + '\\b', 'i').test(String(card?.type_line || ''))))) continue;
    const sub = subtypes[0];
    const typeLine = sub === 'Equipment' || sub === 'Vehicle' ? 'Artifact \u2014 ' + sub : sub === 'Saga' ? 'Enchantment \u2014 Saga' : 'Creature \u2014 ' + sub;
    pile.push({ id: nextId('gy'), name: 'Sweep Graveyard ' + sub, type_line: typeLine, oracle_text: '', mana_cost: '{2}', cmc: 2, colors: [], ...(typeLine.startsWith('Creature') || sub === 'Vehicle' ? { power: '2', toughness: '2' } : {}), zone: 'graveyard' });
    state.zones[actor].graveyardCount = pile.length;
    notes.push('am109_seeded:graveyard_subtype:' + sub.toLowerCase());
  }
  // "<color> permanent" and "<color> or <color> creature with flying" targets.
  const colorTarget = body.match(/\btarget ((?:white|blue|black|red|green)(?: or (?:white|blue|black|red|green))?) (permanent|creature)\b/);
  if (colorTarget) {
    const colors = colorTarget[1].split(' or ');
    const flying = new RegExp('\\btarget ' + colorTarget[1] + ' creature with flying\\b').test(body);
    const codes = colors.map((c) => COLOR_CODE[c]);
    const exists = board(state).some((perm) => {
      const line = lineOf(perm);
      if (colorTarget[2] === 'creature' && !/\bCreature\b/.test(line)) return false;
      if (/\bLand\b/.test(line)) return false;
      if (flying && !/flying/i.test(String(perm.card?.oracle_text || '') + ' ' + (perm.keywords || []).join(' '))) return false;
      return (perm.card?.colors || []).some((c: string) => codes.includes(c));
    });
    if (!exists) {
      addPermanent(state, opponent, 'Color', {
        name: 'Sweep ' + title(colors[0]) + ' ' + (colorTarget[2] === 'permanent' ? 'Permanent' : 'Creature'),
        type_line: 'Creature \u2014 Bird', colors: [codes[0]], ...(flying ? { oracle_text: 'Flying', keywords: ['flying'] } : {}), power: '2', toughness: '2',
      });
      notes.push('am109_seeded:target_color:' + colors.join('_'));
    }
  }
}

export function seedAm109ForText(table: SeedTable, text: string, actor: string = P1, source?: any): string[] {
  const state = table.game?.state;
  if (!state || !text) return [];
  const opponent = actor === P2 ? P1 : P2;
  const body = clean(text);
  const notes: string[] = [];
  seedHistory(state, body, actor, opponent, source, notes);
  seedBoardConditions(state, body, actor, source, notes);
  seedCounters(state, body, actor, source, notes);
  seedLibraryTop(table, body, actor, notes);
  seedTapCosts(state, body, actor, source, notes);
  seedTargets(state, body, actor, opponent, notes);
  return [...new Set(notes)];
}
