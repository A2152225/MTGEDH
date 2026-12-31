/**
 * Outcome sweep untap setup. An untap only changes state when its subject is tapped, but the base
 * board leaves creatures, artifacts and the source untapped, and readyPermanent untaps the source
 * before each activation. These helpers tap the permanents an untap effect would untap, chosen from
 * oracle-text patterns only:
 *  - "untap this creature / artifact / ..." (not as a {T} cost) taps the source before activation;
 *  - "untap enchanted creature" taps the permanent the Aura is attached to;
 *  - "untap all / each [other] <type>" taps matching permanents in the stated scope.
 * "Untap up to N lands" is left alone: those triggers choose nothing on their own (engine lane).
 */
import { SWEEP_P1 } from './sweepBoard.js';
import { seedQualifiedUntaps } from './sweepQualifiedUntapSeeds.js';

const TYPE_WORDS = 'creatures?|lands?|permanents?|artifacts?|enchantments?|planeswalkers?';

function clean(text: string): string {
  return String(text || '').replace(/\([^)]*\)/g, ' ').replace(/"[^"]*"/g, ' ').toLowerCase();
}

function typeLine(perm: any): string {
  return String(perm?.card?.type_line || '');
}

function isType(perm: any, word: string): boolean {
  const line = typeLine(perm);
  if (/^permanent/.test(word)) return true;
  if (/^creature/.test(word)) return /\bCreature\b/.test(line) || perm?.isCreature === true;
  if (/^land/.test(word)) return /\bLand\b/.test(line);
  if (/^artifact/.test(word)) return /\bArtifact\b/.test(line);
  if (/^enchantment/.test(word)) return /\bEnchantment\b/.test(line);
  if (/^planeswalker/.test(word)) return /\bPlaneswalker\b/.test(line);
  return false;
}

function tap(perm: any, tapped: string[], label: string): void {
  if (!perm || perm.tapped) return;
  perm.tapped = true;
  tapped.push(label);
}

/** Taps permanents that a mass untap in `text` would untap. Returns notes. */
export function seedUntapBoardForText(state: any, text: string, actor: string, source?: any): string[] {
  const board: any[] = Array.isArray(state?.battlefield) ? state.battlefield : [];
  const body = clean(text);
  const notes: string[] = [];
  const mass = new RegExp(`\\buntaps? (all|each) (other )?((?:(?:non)?[a-z]+,? ){0,3}?)(${TYPE_WORDS})\\b([^.]*)`, 'g');
  for (const match of body.matchAll(mass)) {
    const other = Boolean(match[2]);
    const adjectives = match[3] || '';
    const noun = match[4];
    const tail = match[5] || '';
    const nonland = /\bnonland\b/.test(adjectives);
    const basic = /\bbasic\b/.test(adjectives);
    const scope = /\byou control\b|\byour\b/.test(tail) ? 'you'
      : /\bopponents? controls?\b|\btheir\b/.test(tail) ? 'opponents'
      : 'all';
    const tapped: string[] = [];
    for (const perm of board) {
      if (other && source && perm === source) continue;
      if (!isType(perm, noun)) continue;
      if (nonland && /\bLand\b/.test(typeLine(perm))) continue;
      if (basic && !/\bBasic\b/.test(typeLine(perm))) continue;
      const controller = String(perm?.controller ?? '');
      if (scope === 'you' && controller !== actor) continue;
      if (scope === 'opponents' && controller === actor) continue;
      tap(perm, tapped, String(perm?.id));
    }
    if (tapped.length) notes.push(`untap_seeded:${noun}:${tapped.length}`);
  }
  // Subtype plurals: "untap all Forests", "untap each other Myr you control".
  const subtypeMass = /\buntaps? (?:all|each) (other )?([a-z][a-z'-]+)\b([^.]*)/g;
  for (const match of body.matchAll(subtypeMass)) {
    const word = match[2];
    if (new RegExp('^(?:' + TYPE_WORDS + '|other|your|target)$').test(word)) continue;
    const singular = word.endsWith('ves') ? word.slice(0, -3) + 'f' : word.endsWith('s') ? word.slice(0, -1) : word;
    const subtype = new RegExp('\\b' + singular.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
    const tapped: string[] = [];
    for (const perm of board) {
      if (match[1] && source && perm === source) continue;
      if (!subtype.test(typeLine(perm))) continue;
      if (/\byou control\b/.test(match[3] || '') && String(perm?.controller ?? '') !== actor) continue;
      tap(perm, tapped, String(perm?.id));
    }
    if (tapped.length) notes.push(`untap_seeded:${singular}:${tapped.length}`);
  }
  notes.push(...seedQualifiedUntaps(state, String(text || ''), actor, source));
  if (/\buntap enchanted (?:creature|permanent|land|artifact)\b/.test(body) && source?.attachedTo) {
    const host = board.find((perm) => String(perm?.id) === String(source.attachedTo));
    const tapped: string[] = [];
    tap(host, tapped, String(host?.id));
    if (tapped.length) notes.push('untap_seeded:enchanted');
  }
  return notes;
}

/** True when an activated ability untaps its own source and does not tap it as a cost. */
export function abilityUntapsSource(abilityText: string, sourceName = ''): boolean {
  const body = clean(abilityText);
  const colon = body.indexOf(':');
  const cost = colon >= 0 ? body.slice(0, colon) : '';
  const effect = colon >= 0 ? body.slice(colon + 1) : body;
  if (/\{t\}/.test(cost)) return false;
  if (/\buntap (?:this (?:creature|artifact|permanent|land|enchantment|vehicle)|~)\b/.test(effect)) return true;
  // "{3}{B}: Untap Fain." names its own source.
  const name = String(sourceName || '').toLowerCase().split(',')[0].trim();
  if (!name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('\\buntap ' + escaped + '\\b').test(effect);
}

/** Called after readyPermanent: leaves a self-untap source tapped so the untap is observable. */
function ensureUntappedCostPermanents(state: any, abilityText: string, actor: string, source: any): string[] {
  const colon = String(abilityText || '').indexOf(':');
  if (colon <= 0) return [];
  const cost = String(abilityText || '').slice(0, colon).toLowerCase();
  const m = cost.match(/\btap\s+(an|a|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+untapped\s+(creatures?|artifacts?|lands?|enchantments?|permanents?)\s+you\s+control\b/i);
  if (!m) return [];
  const words: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const needed = words[m[1]] ?? Number(m[1]) ?? 0;
  if (!needed || needed < 1) return [];
  const noun = m[2].replace(/s$/, '');
  const board: any[] = Array.isArray(state?.battlefield) ? state.battlefield : (state.battlefield = []);
  const srcId = String(source?.id || '');
  const matches = (p: any) => p && String(p.controller) === String(actor) && !p.tapped && String(p.id || '') !== srcId
    && (noun === 'permanent' || String(p.card?.type_line || '').toLowerCase().includes(noun));
  let count = board.filter(matches).length;
  let added = 0;
  while (count < needed) {
    const idx = ++added;
    const typeLine = noun === 'creature' ? 'Creature \u2014 Soldier' : noun === 'artifact' ? 'Artifact' : noun === 'land' ? 'Basic Land \u2014 Plains' : noun === 'enchantment' ? 'Enchantment' : 'Artifact Creature \u2014 Construct';
    board.push({
      id: 'sweep_untap_cost_' + actor + '_' + idx + '_' + board.length,
      controller: actor,
      owner: actor,
      tapped: false,
      summoningSickness: false,
      counters: {},
      attachments: [],
      ...(typeLine.includes('Creature') ? { basePower: 1, baseToughness: 1 } : {}),
      card: { id: 'sweep_untap_cost_card_' + idx + '_' + board.length, name: 'Sweep Cost ' + noun + ' ' + idx, type_line: typeLine, mana_cost: '{1}', cmc: 1, oracle_text: '', colors: [] },
    });
    count++;
  }
  return added > 0 ? ['untap_cost_seeded:' + noun + ':' + added] : [];
}

export function prepareUntapActivation(state: any, perm: any, abilityText: string, actor = SWEEP_P1): string[] {
  const notes: string[] = [];
  if (abilityUntapsSource(abilityText, String(perm?.card?.name || '')) && perm && !perm.tapped) {
    perm.tapped = true;
    notes.push('untap_seeded:source');
    notes.push(...ensureUntappedCostPermanents(state, abilityText, actor, perm));
  }
  notes.push(...seedUntapBoardForText(state, abilityText, actor, perm));
  return notes;
}
