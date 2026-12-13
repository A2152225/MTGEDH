/**
 * Sacrifice costs that name several requirements or alternatives:
 *   "Sacrifice a green creature, a white creature, and a blue creature" (the Herald cycle)
 *   "Sacrifice an artifact, creature, or land" (Greater Gargadon)
 *   "Sacrifice another creature or an enchantment", "Sacrifice a red or white creature"
 *   "Sacrifice a Swamp and a Forest", "Sacrifice two artifact tokens"
 * Each requirement is a list of slots; a selection pays the cost when every slot gets its own
 * permanent (bipartite matching), so overlapping requirements are handled exactly.
 */

export interface SacrificeAlternative {
  types: string[];
  subtype?: string;
  colors: string[];
  token?: boolean;
  nontoken?: boolean;
  snow?: boolean;
  other?: boolean;
  label: string;
}
export interface SacrificeRequirement { count: number; alternatives: SacrificeAlternative[]; }
export interface SacrificeRequirementList { clauseText: string; requirements: SacrificeRequirement[]; }

const COUNT_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, another: 1, two: 2, three: 3, four: 4, five: 5 };
const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const CARD_TYPES = ['creature', 'artifact', 'enchantment', 'land', 'planeswalker', 'battle', 'permanent'];
const COST_VERB = /^(?:exile|discard|pay|tap|untap|remove|put|return|mill|reveal|collect|forage|sacrifice|\{)/i;

function singular(word: string): string {
  const w = word.toLowerCase();
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (/(?:ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
  return w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
}

/** Parses one alternative such as "another creature", "an enchantment", "white", "artifact tokens". */
function parseAlternative(raw: string): { alt: SacrificeAlternative; count?: number; hasNoun: boolean } | null {
  const words = raw.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const alt: SacrificeAlternative = { types: [], colors: [], label: raw.trim().replace(/^(?:a|an|another|one|two|three|four|five)\s+/i, '') };
  let count: number | undefined;
  let i = 0;
  const first = words[0].toLowerCase();
  if (COUNT_WORDS[first] !== undefined) {
    count = COUNT_WORDS[first];
    if (first === 'another') alt.other = true;
    i = 1;
  }
  let hasNoun = false;
  for (; i < words.length; i++) {
    const original = words[i];
    const w = original.toLowerCase();
    if (w === 'other') { alt.other = true; continue; }
    if (COLORS[w]) { alt.colors.push(COLORS[w]); continue; }
    if (w === 'snow') { alt.snow = true; continue; }
    if (w === 'nontoken') { alt.nontoken = true; continue; }
    if (w === 'this' || w === '~' || w === 'named' || w === 'it') return null;
    const s = singular(w);
    if (s === 'token') { alt.token = true; hasNoun = true; continue; }
    if (s === 'nonland') { alt.types.push('nonland'); continue; }
    if (CARD_TYPES.includes(s)) { alt.types.push(s); hasNoun = true; continue; }
    if (/^[A-Z][a-z'-]+$/.test(original) && !alt.subtype) { alt.subtype = singular(original); hasNoun = true; continue; }
    return null;
  }
  return { alt, count, hasNoun };
}

/** Splits "an artifact, creature, or land" into its top-level parts and the joining word. */
function splitList(text: string): { parts: string[]; joiner: 'and' | 'or' | null } | null {
  if (/\band\/or\b/i.test(text)) return null;
  const hasAnd = /(?:,\s*|\s+)and\s+/i.test(text);
  const hasComma = text.includes(',');
  if (hasAnd) {
    return { parts: text.split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).filter(Boolean), joiner: 'and' };
  }
  if (hasComma && /,\s*or\s+/i.test(text)) {
    return { parts: text.split(/\s*,\s*(?:or\s+)?/i).filter(Boolean), joiner: 'or' };
  }
  if (hasComma) return null;
  return { parts: [text], joiner: null };
}

function parseRequirement(text: string, inherited?: { count?: number; other?: boolean }): SacrificeRequirement | null {
  const parsed = text.split(/\s+or\s+/i).map((part) => parseAlternative(part));
  if (parsed.some((entry) => !entry)) return null;
  const entries = parsed as Array<{ alt: SacrificeAlternative; count?: number; hasNoun: boolean }>;
  const last = entries[entries.length - 1];
  if (!last.hasNoun) return null;
  for (const entry of entries) {
    if (entry.hasNoun) continue;
    // "a red or white creature" / "a black or artifact creature": share the final noun.
    const noun = last.alt.types[last.alt.types.length - 1];
    entry.alt.types = [...new Set([...entry.alt.types, ...(noun ? [noun] : [])])];
    if (!entry.alt.subtype && last.alt.subtype) entry.alt.subtype = last.alt.subtype;
    if (last.alt.token) entry.alt.token = true;
    entry.alt.label = entry.alt.label + ' ' + last.alt.label.replace(/^(?:white|blue|black|red|green|artifact)\s+/i, '');
  }
  const count = entries[0].count ?? inherited?.count ?? 1;
  if (entries[0].alt.other === true || inherited?.other === true) for (const entry of entries) entry.alt.other = true;
  return { count, alternatives: entries.map((entry) => entry.alt) };
}

/**
 * Returns the requirement list for a sacrifice clause with several requirements or alternatives
 * (or a token qualifier), or null for a single plain requirement the legacy parser handles.
 */
export function parseSacrificeRequirementList(costText: string): SacrificeRequirementList | null {
  const text = String(costText || '');
  const start = text.search(/\bsacrifice\s+/i);
  if (start < 0) return null;
  const head = text.slice(start).match(/^sacrifice\s+/i)![0];
  const segments = text.slice(start + head.length).split(',');
  const kept: string[] = [];
  for (const segment of segments) {
    const body = segment.replace(/^\s*(?:and|or)\s+/i, '').trim();
    if (kept.length > 0 && (!body || COST_VERB.test(body))) break;
    kept.push(segment);
  }
  const listText = kept.join(',').trim();
  if (!listText || /[:.]/.test(listText)) return null;
  const split = splitList(listText);
  if (!split) return null;
  let requirements: SacrificeRequirement[];
  if (split.joiner === 'or') {
    const first = parseAlternative(split.parts[0]);
    if (!first) return null;
    const requirement = parseRequirement(split.parts.join(' or '), { count: first.count, other: first.alt.other });
    if (!requirement) return null;
    requirements = [requirement];
  } else {
    const parsed = split.parts.map((part) => parseRequirement(part));
    if (parsed.some((entry) => !entry)) return null;
    requirements = parsed as SacrificeRequirement[];
  }
  const alternatives = requirements.reduce((n, r) => n + r.alternatives.length, 0);
  const qualified = requirements.some((r) => r.alternatives.some((a) => a.token || a.nontoken));
  if (requirements.length < 2 && alternatives < 2 && !qualified) return null;
  return { clauseText: text.slice(start, start + head.length + listText.length), requirements };
}

function permanentColors(permanent: any): string[] {
  const colors = permanent?.card?.colors ?? permanent?.colors;
  if (Array.isArray(colors)) return colors.map((c: any) => String(c).toUpperCase());
  const cost = String(permanent?.card?.mana_cost || '').toUpperCase();
  return Object.values(COLORS).filter((c) => cost.includes('{' + c) || cost.includes(c + '}') || cost.includes('/' + c));
}

export function permanentMatchesSacrificeAlternative(permanent: any, alt: SacrificeAlternative, sourceId?: string): boolean {
  if (!permanent) return false;
  if (alt.other && sourceId && String(permanent.id) === String(sourceId)) return false;
  const lower = String(permanent?.card?.type_line || permanent?.type_line || '').toLowerCase();
  const isToken = permanent?.isToken === true || permanent?.card?.isToken === true;
  for (const type of alt.types) {
    if (type === 'permanent') continue;
    if (type === 'nonland') { if (/\bland\b/.test(lower)) return false; continue; }
    if (!new RegExp('\\b' + type + '\\b').test(lower)) return false;
  }
  if (alt.subtype) {
    const subtypes = (lower.split(/\s[—-]\s/)[1] || '').split(/\s+/).filter(Boolean);
    if (!subtypes.includes(alt.subtype)) {
      const changeling = /\bchangeling\b/i.test(String(permanent?.card?.oracle_text || ''));
      if (!(changeling && /\bcreature\b/.test(lower))) return false;
    }
  }
  if (alt.colors.length && !alt.colors.every((c) => permanentColors(permanent).includes(c))) return false;
  if (alt.token && !isToken) return false;
  if (alt.nontoken && isToken) return false;
  if (alt.snow && !/\bsnow\b/.test(lower)) return false;
  return true;
}

export function permanentMatchesSacrificeRequirementList(permanent: any, list: { requirements: SacrificeRequirement[] }, sourceId?: string): boolean {
  return list.requirements.some((r) => r.alternatives.some((alt) => permanentMatchesSacrificeAlternative(permanent, alt, sourceId)));
}

export function sacrificeRequirementSlotCount(list: { requirements: SacrificeRequirement[] }): number {
  return list.requirements.reduce((n, r) => n + r.count, 0);
}

/** Maximum matching of permanents to requirement slots (Kuhn's algorithm). Returns slot -> permanent id ('' when unfilled). */
export function matchSacrificeRequirementSlots(permanents: readonly any[], list: { requirements: SacrificeRequirement[] }, sourceId?: string): string[] {
  const slots: SacrificeRequirement[] = [];
  for (const r of list.requirements) for (let i = 0; i < r.count; i++) slots.push(r);
  const owner: Record<string, number> = {};
  const assigned: string[] = new Array(slots.length).fill('');
  const fits = (p: any, slot: SacrificeRequirement) => slot.alternatives.some((alt) => permanentMatchesSacrificeAlternative(p, alt, sourceId));
  const tryAssign = (slot: number, seen: Set<string>): boolean => {
    for (const p of permanents) {
      const id = String(p?.id || '');
      if (!id || seen.has(id) || !fits(p, slots[slot])) continue;
      seen.add(id);
      if (owner[id] === undefined || tryAssign(owner[id], seen)) {
        owner[id] = slot;
        assigned[slot] = id;
        return true;
      }
    }
    return false;
  };
  for (let slot = 0; slot < slots.length; slot++) tryAssign(slot, new Set());
  return assigned;
}

/** True when the chosen permanents pay every slot exactly once. */
export function sacrificeSelectionPaysRequirementList(chosen: readonly any[], list: { requirements: SacrificeRequirement[] }, sourceId?: string): boolean {
  const slots = sacrificeRequirementSlotCount(list);
  if (chosen.length !== slots || new Set(chosen.map((p) => String(p?.id))).size !== slots) return false;
  return matchSacrificeRequirementSlots(chosen, list, sourceId).every(Boolean);
}

export function describeSacrificeRequirementList(list: { requirements: SacrificeRequirement[] }): string {
  return list.requirements
    .map((r) => (r.count > 1 ? r.count + ' ' : '') + r.alternatives.map((alt) => alt.label).join(' or '))
    .join(', ');
}
