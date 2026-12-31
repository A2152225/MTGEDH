/**
 * Outcome sweep untap setup for qualified permanents: "untap each other <subtype> you control",
 * "untap all <subtype>s", and "untap target <color> creature / <subtype>".
 * Taps an existing matching permanent or adds a tapped one before the action snapshot.
 */
import { normalizeCreatureTypeWord } from '../../../shared/src/creatureTypes.js';

const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const LAND_SUBTYPES: Record<string, string> = {
  plains: 'Plains', island: 'Island', swamp: 'Swamp', mountain: 'Mountain', forest: 'Forest', desert: 'Desert', gate: 'Gate',
};
const ARTIFACT_SUBTYPES: Record<string, string> = {
  equipment: 'Artifact \u2014 Equipment', vehicle: 'Artifact \u2014 Vehicle', food: 'Artifact \u2014 Food',
  treasure: 'Artifact \u2014 Treasure', clue: 'Artifact \u2014 Clue',
};
const MAIN_TYPES = ['creature', 'artifact', 'enchantment', 'land', 'planeswalker', 'permanent'];

export type QualifiedUntap = {
  targeted: boolean;
  other: boolean;
  colors: string[];
  specialColor: '' | 'colorless' | 'multicolored';
  subtypes: string[];
  types: string[];
  scope: 'you' | 'opponent' | 'any';
  label: string;
};

const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const escapeRe = (word: string) => word.replace(/[.*+?^()|[\]\\]/g, '\\$&');

function mainType(word: string): string {
  const s = word.endsWith('s') ? word.slice(0, -1) : word;
  return MAIN_TYPES.includes(s) ? s : '';
}

function subtypeOf(printed: string): string {
  const word = printed.toLowerCase();
  const singular = word.endsWith('s') ? word.slice(0, -1) : word;
  for (const w of [word, singular]) {
    if (LAND_SUBTYPES[w]) return LAND_SUBTYPES[w];
    if (ARTIFACT_SUBTYPES[w]) return cap(w);
    if (w === 'aura') return 'Aura';
  }
  const creature = normalizeCreatureTypeWord(word);
  return creature ? cap(creature) : '';
}

export function qualifiedUntaps(text: unknown): QualifiedUntap[] {
  const body = String(text || '').replace(/\([^)]*\)/g, ' ').replace(/"[^"]*"/g, ' ').replace(/\u2019/g, "'");
  const out: QualifiedUntap[] = [];
  const re = /\buntaps?\s+(?:(?:all|each)\s+(other\s+)?|(?:(?:up to)\s+(?:\d+|x|one|two|three|four|five|six|seven|eight|nine|ten)\s+|any number of\s+|(?:\d+|one|two|three|four|five|x)\s+)?((?:another|other)\s+)?(target)\s+(other\s+)?)/gi;
  for (const sentence of body.split(/[.\n;:]/)) {
    if (/\buntap step\b/i.test(sentence)) continue;
    for (const m of sentence.matchAll(re)) {
      const before = sentence.slice(0, m.index ?? 0).toLowerCase();
      const mass = /^untaps?\s+(?:all|each)\s/i.test(m[0]);
      const targeted = /^untaps?\s/i.test(m[0]) && !mass && /\btarget\s+(?:other\s+)?$/i.test(m[0]);
      if (!mass && !targeted) continue;
      if (/(?:don't|doesn't|do not|does not|can't|cannot|won't|would not|whenever you|tap or)\s*$/.test(before)) continue;
      const raw = sentence.slice((m.index ?? 0) + m[0].length);
      const phrase = raw.split(/\s+(?:and then|then|and gain|and it|if|unless|until|during|that|which|with|who)\b/i)[0];
      const tokens = phrase.match(/[A-Za-z][\w'/-]*|,/g) || [];
      const colors: string[] = [];
      const subtypes: string[] = [];
      const types: string[] = [];
      let specialColor: QualifiedUntap['specialColor'] = '';
      let other = Boolean(m[1] || m[2] || m[4]);
      let consumed = 0;
      const isQualifier = (token: string | undefined) => {
        if (!token) return false;
        const w = token.toLowerCase();
        return Boolean(COLORS[w] || w === 'colorless' || w === 'multicolored' || mainType(w) || subtypeOf(token));
      };
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        const w = token.toLowerCase();
        if (w === ',' || w === 'or' || w === 'and' || w === 'and/or') {
          if (isQualifier(tokens[i + 1])) { consumed = i + 1; continue; }
          break;
        }
        if (w === 'other') { other = true; consumed = i + 1; continue; }
        if (!isQualifier(token)) break;
        if (COLORS[w]) colors.push(COLORS[w]);
        else if (w === 'colorless' || w === 'multicolored') specialColor = w;
        else if (mainType(w)) types.push(mainType(w));
        else subtypes.push(subtypeOf(token));
        consumed = i + 1;
      }
      if (!colors.length && !specialColor && !subtypes.length) continue;
      const tail = tokens.slice(consumed).join(' ').toLowerCase();
      if (tail && !/^(?:you control|you own|an opponent controls|your opponents control|you don't control|target player controls|target opponent controls|they control|on the battlefield)$/.test(tail)) continue;
      const scope: QualifiedUntap['scope'] = /you control|you own/.test(tail) ? 'you'
        : /opponents? controls?|you don't control/.test(tail) ? 'opponent' : 'any';
      out.push({
        targeted, other, colors: [...new Set(colors)], specialColor,
        subtypes: [...new Set(subtypes)], types: [...new Set(types)], scope,
        label: tokens.slice(0, consumed).join(' ').toLowerCase().replace(/\s+,/g, ','),
      });
    }
  }
  return out;
}

export function matchesQualifiedUntap(perm: any, filter: QualifiedUntap): boolean {
  if (!perm) return false;
  const line = String(perm.card?.type_line || perm.type_line || '');
  const parts = line.split(/\u2014|\u2013|\s-\s/);
  const subLine = parts.slice(1).join(' ').toLowerCase();
  const colors: string[] = Array.isArray(perm.colors) ? perm.colors : Array.isArray(perm.card?.colors) ? perm.card.colors : [];
  if (filter.colors.length && !filter.colors.some((c) => colors.includes(c))) return false;
  if (filter.specialColor === 'colorless' && colors.length !== 0) return false;
  if (filter.specialColor === 'multicolored' && new Set(colors).size < 2) return false;
  if (filter.subtypes.length) {
    const changeling = perm.changeling === true || perm.card?.changeling === true
      || (Array.isArray(perm.card?.keywords) && perm.card.keywords.includes('Changeling'));
    const ok = filter.subtypes.some((sub) => {
      if (new RegExp('(?:^|\\s)' + escapeRe(sub.toLowerCase()) + '(?:$|\\s)').test(subLine)) return true;
      return changeling && /\bCreature\b/.test(line) && Boolean(normalizeCreatureTypeWord(sub.toLowerCase()));
    });
    if (!ok) return false;
  }
  if (filter.types.length && !filter.types.includes('permanent')) {
    const alternatives = /\b(?:or|and|and\/or)\b|,/.test(filter.label) && filter.subtypes.length > 0;
    if (!alternatives || !filter.subtypes.length) {
      const ok = filter.types.some((type) => {
        if (type === 'creature') return /\bCreature\b/i.test(parts[0]) || perm.isCreature === true;
        return new RegExp('\\b' + type + '\\b', 'i').test(parts[0]);
      });
      if (!ok) return false;
    }
  }
  return true;
}

function makePermanent(state: any, owner: string, filter: QualifiedUntap, source: any): any {
  const sub = filter.subtypes[0] || '';
  const lowerSub = sub.toLowerCase();
  let line = 'Creature \u2014 Soldier';
  if (lowerSub && LAND_SUBTYPES[lowerSub]) line = 'Land \u2014 ' + sub;
  else if (lowerSub && ARTIFACT_SUBTYPES[lowerSub]) line = ARTIFACT_SUBTYPES[lowerSub];
  else if (lowerSub === 'aura') line = 'Enchantment \u2014 Aura';
  else if (filter.types.length && !filter.types.includes('creature') && !filter.types.includes('permanent')) {
    line = filter.types.map(cap).join(' ') + (sub ? ' \u2014 ' + sub : '');
  } else if (sub) {
    const sourceLine = String(source?.card?.type_line || '');
    const artifact = filter.types.includes('artifact') || (/\bArtifact\b/.test(sourceLine) && sourceLine.toLowerCase().split(/\s+/).includes(lowerSub));
    line = (artifact ? 'Artifact Creature' : 'Creature') + ' \u2014 ' + sub;
  }
  const colors = filter.specialColor === 'colorless' ? []
    : filter.specialColor === 'multicolored' ? ['W', 'U']
    : filter.colors.length ? [filter.colors[0]] : [];
  let n = 1;
  while (state.battlefield.some((p: any) => p?.id === 'perm_sweep_untap_qualified_' + n)) n++;
  const id = 'sweep_untap_qualified_' + n;
  const creature = /\bCreature\b/.test(line);
  return {
    id: 'perm_' + id, controller: owner, owner, tapped: true, counters: {}, summoningSickness: false,
    ...(creature ? { basePower: 2, baseToughness: 2 } : {}),
    card: {
      id, name: 'Sweep ' + (sub || filter.label || 'Untap') + ' Permanent', type_line: line, oracle_text: '',
      mana_cost: line.startsWith('Land') ? '' : '{2}', cmc: line.startsWith('Land') ? 0 : 2, colors,
      ...(creature ? { power: '2', toughness: '2' } : {}), zone: 'battlefield',
    },
  };
}

export function seedQualifiedUntaps(state: any, text: string, actor: string, source?: any): string[] {
  if (!state || !Array.isArray(state.battlefield)) return [];
  const notes: string[] = [];
  const opponent = actor === 'p2' ? 'p1' : 'p2';
  for (const filter of qualifiedUntaps(text)) {
    const matches = (state.battlefield as any[]).filter((perm) => {
      if (!perm || !matchesQualifiedUntap(perm, filter)) return false;
      if (filter.scope === 'you' && String(perm.controller) !== actor) return false;
      if (filter.scope === 'opponent' && String(perm.controller) === actor) return false;
      if (source && perm === source && (filter.other || filter.targeted)) return false;
      return true;
    });
    if (filter.targeted) {
      if (matches.some((perm) => perm.tapped)) continue;
      const existing = matches.find((perm) => String(perm.controller) === actor) || matches[0];
      if (existing) {
        existing.tapped = true;
        notes.push('untap_seeded:qualified:' + filter.label + ':' + String(existing.id));
        continue;
      }
    } else if (matches.length) {
      let count = 0;
      for (const perm of matches) if (!perm.tapped) { perm.tapped = true; count++; }
      if (count) notes.push('untap_seeded:qualified:' + filter.label + ':' + count);
      continue;
    }
    const owner = filter.scope === 'opponent' ? opponent : actor;
    const added = makePermanent(state, owner, filter, source);
    state.battlefield.push(added);
    notes.push('untap_seeded:qualified:' + filter.label + ':' + added.id);
  }
  return notes;
}
