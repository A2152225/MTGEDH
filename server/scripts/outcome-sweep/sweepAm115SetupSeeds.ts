/**
 * AM-115 setup seeds, parsed from oracle text only:
 *  - "target [exiled] card with flashback you own [from exile]": an exiled instant with flashback you own;
 *  - "target commander you own [from the battlefield]": a commander permanent you own and control;
 *  - "sacrifice this Equipment/Aura: ... equipped/enchanted creature ...": attach the source to a creature you control;
 *  - "exile the top card of your library: if the exiled card is a <kind>": put a matching card on top of your library.
 * Notes are recorded as `am115_seeded:`.
 */

type SeedTable = { game: any };

const P1 = 'p1';
const P2 = 'p2';
let seq = 0;
const nextId = (kind: string) => 'am115_' + kind.toLowerCase().replace(/[^a-z0-9]+/g, '_') + '_' + (++seq);
const clean = (text: unknown) => String(text || '').replace(/\u2019/g, "'").toLowerCase();
const lineOf = (perm: any) => String(perm?.card?.type_line || '');

function board(state: any): any[] {
  if (!Array.isArray(state.battlefield)) state.battlefield = [];
  return state.battlefield;
}

function exileOf(state: any, pid: string): any[] | null {
  const zone = state.zones?.[pid];
  if (!zone) return null;
  if (!Array.isArray(zone.exile)) zone.exile = [];
  return zone.exile;
}

function libraryOf(table: SeedTable, pid: string): any[] | undefined {
  const map = table.game?.libraries;
  if (map instanceof Map && Array.isArray(map.get(pid))) return map.get(pid);
  const zone = table.game?.state?.zones?.[pid]?.library;
  return Array.isArray(zone) ? zone : undefined;
}

const hasFlashback = (card: any) => /\bflashback\b/i.test(String(card?.oracle_text || '')) || (card?.keywords || []).map(String).some((k: string) => /^flashback$/i.test(k));

function seedExiledFlashback(state: any, body: string, actor: string, notes: string[]): void {
  if (!/\b(?:target|a) (?:exiled )?card with flashback you own\b/.test(body)) return;
  const exile = exileOf(state, actor);
  if (!exile) return;
  if (exile.some((card) => hasFlashback(card) && String(card?.owner ?? actor) === actor)) return;
  exile.push({
    id: nextId('flashback'), name: 'Sweep Flashback Spell', type_line: 'Instant', owner: actor,
    oracle_text: 'Draw a card.\nFlashback {2}{U} (You may cast this card from your graveyard for its flashback cost. Then exile it.)',
    mana_cost: '{1}{U}', cmc: 2, colors: ['U'], zone: 'exile',
  });
  state.zones[actor].exileCount = exile.length;
  notes.push('am115_seeded:exiled_flashback_card');
}

function seedCommander(state: any, body: string, actor: string, notes: string[]): void {
  if (!/\btarget commander you own\b/.test(body)) return;
  const isCommander = (perm: any) => Boolean(perm?.isCommander || perm?.card?.isCommander) && String(perm.owner ?? perm.controller) === actor;
  if (board(state).some(isCommander)) return;
  const id = nextId('commander');
  board(state).push({
    id: 'perm_' + id, controller: actor, owner: actor, tapped: false, isCommander: true, counters: {}, summoningSickness: false,
    basePower: 2, baseToughness: 2,
    card: { id, name: 'Sweep Commander', type_line: 'Legendary Creature — Dog', oracle_text: '', mana_cost: '{W}', cmc: 1, colors: ['W'], power: '2', toughness: '2', isCommander: true, zone: 'battlefield' },
  });
  notes.push('am115_seeded:commander_you_own');
}

function seedAttachedSource(state: any, body: string, actor: string, source: any, notes: string[]): void {
  if (!source || source.attachedTo) return;
  const equipment = /\bsacrifice this equipment\b/.test(body) && /\bequipped creature\b/.test(body);
  const aura = /\bsacrifice this aura\b/.test(body) && /\benchanted (?:creature|permanent|land)\b/.test(body);
  if (!equipment && !aura) return;
  const host = board(state).find((perm) => perm !== source && String(perm.controller) === actor && /\bCreature\b/.test(lineOf(perm)));
  if (!host) return;
  source.attachedTo = host.id;
  if (!Array.isArray(host.attachments)) host.attachments = [];
  if (!host.attachments.includes(source.id)) host.attachments.push(source.id);
  const key = equipment ? 'equippedBy' : 'enchantedBy';
  if (!Array.isArray(host[key])) host[key] = [];
  if (!host[key].includes(source.id)) host[key].push(source.id);
  notes.push('am115_seeded:attached_source');
}

function seedExiledTopKind(table: SeedTable, body: string, actor: string, notes: string[]): void {
  const m = body.match(/\bexile the top card of your library\b[\s\S]*?\bif (?:the|that) exiled card is an? ([a-z]+(?: [a-z]+)*?)(?: card)?(?=[.,;]|$)/);
  if (!m) return;
  const want = m[1].trim();
  const lib = libraryOf(table, actor);
  if (!lib) return;
  const matches = (card: any) => {
    const line = String(card?.type_line || '').toLowerCase();
    if (/\bsnow\b/.test(want) && !/\bsnow\b/.test(line)) return false;
    for (const word of ['land', 'creature', 'artifact', 'enchantment', 'instant', 'sorcery', 'planeswalker']) {
      if (new RegExp('\\b' + word + '\\b').test(want) && !new RegExp('\\b' + word + '\\b').test(line)) return false;
    }
    return true;
  };
  if (lib.length && matches(lib[0])) return;
  const index = lib.findIndex(matches);
  if (index > 0) lib.unshift(...lib.splice(index, 1));
  else {
    const snow = /\bsnow\b/.test(want);
    const land = /\bland\b/.test(want);
    lib.unshift({
      id: nextId('top'), name: snow && land ? 'Snow-Covered Island' : land ? 'Island' : 'Sweep Top Card',
      type_line: land ? (snow ? 'Basic Snow Land — Island' : 'Basic Land — Island') : 'Creature — Bear',
      oracle_text: '', mana_cost: '', cmc: 0, colors: [], zone: 'library',
    });
  }
  const zoneLib = table.game?.state?.zones?.[actor]?.library;
  if (Array.isArray(zoneLib) && zoneLib !== lib && zoneLib[0] !== lib[0]) {
    const zi = zoneLib.findIndex((card: any) => String(card?.id) === String(lib[0]?.id));
    if (zi > 0) zoneLib.unshift(...zoneLib.splice(zi, 1));
    else if (zi < 0) zoneLib.unshift(lib[0]);
  }
  notes.push('am115_seeded:library_top:' + want.replace(/\s+/g, '_'));
}

export function seedAm115ForText(table: SeedTable, text: string, actor: string = P1, source?: any): string[] {
  const state = table.game?.state;
  if (!state || !text) return [];
  const body = clean(text);
  const notes: string[] = [];
  seedExiledFlashback(state, body, actor, notes);
  seedCommander(state, body, actor, notes);
  seedAttachedSource(state, body, actor, source, notes);
  seedExiledTopKind(table, body, actor, notes);
  return [...new Set(notes)];
}
