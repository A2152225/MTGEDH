/**
 * Outcome sweep stack seeding: when a card's oracle text targets a spell or an ability ("counter target
 * spell", "copy target instant or sorcery spell you control", "counter target activated or triggered
 * ability from an artifact source", "change the target of target spell or ability", ...), the sweep puts
 * matching objects on the stack first, in the state shape the engine itself pushes, so the targeting and
 * resolution paths have something legal to act on.
 *
 * - Spells: type, colors, mana value and controller come from the qualifier words ("noncreature",
 *   "multicolored", "with mana value 2 or less", "you control", "an opponent controls"). Unqualified
 *   targets mean an opponent's spell (p2 first); plural targets get two.
 * - Abilities: an activated ('ability', like interaction-handlers push it) and/or a triggered item whose
 *   source is a real permanent of the named type on the battlefield ("from an artifact source").
 * - Every seeded stack id starts with SWEEP_STACK_PREFIX. settleSweepTable stops once only seeded items
 *   are left (the swept card's own spell, trigger or copies resolved), so they are never resolved by
 *   accident; takeSweepSnapshot digests them, so counter / exile / redirect effects show as a change.
 * Seeding is deterministic: fixed ids, fixed order, no RNG.
 */
import { SWEEP_P1, SWEEP_P2, SWEEP_SOURCE_CARD_ID } from './sweepBoard.js';
import { SWEEP_STACK_PREFIX, stackTargetSpecs, type StackTargetControl, type StackTargetSpec } from './sweepStackTargetSpecs.js';

export { SWEEP_STACK_PREFIX, hasStackTarget, isSeededStackItem, seededStackDigest, stackTargetSpecs, type StackTargetSpec } from './sweepStackTargetSpecs.js';

const COLOR_SYMBOL: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const TYPE_WORDS = new Set(['colorless', 'multicolored', 'creature', 'noncreature', 'artifact', 'enchantment', 'instant', 'sorcery',
  'planeswalker', 'permanent', 'nonland', 'land', 'legendary', 'historic', 'or', 'and/or', 'aura']);

function manaCostFor(cmc: number, symbol: string): string {
  if (cmc <= 0) return '{0}';
  return cmc === 1 ? '{' + symbol + '}' : '{' + (cmc - 1) + '}{' + symbol + '}';
}

/** "mana value 4 or less" / "3 or greater" / "mana value 2": a mana value the seeded spell satisfies. */
function seededManaValue(tail: string, fallback: number): number {
  const exact = /\bmana value (?:of )?(\d+)\b(?! or (?:less|fewer|greater|more))/.exec(tail);
  if (exact) return Number(exact[1]);
  const atLeast = /\bmana value (?:of )?(\d+) or (?:greater|more)\b/.exec(tail);
  if (atLeast) return Number(atLeast[1]);
  const atMost = /\bmana value (?:of )?(\d+) or (?:less|fewer)\b/.exec(tail);
  if (atMost) return Math.min(fallback, Number(atMost[1]));
  if (/\bmana value (?:x|less than or equal to)\b/.test(tail) || /\bmana value x or less\b/.test(tail)) return Math.min(fallback, 1);
  return fallback;
}

type SeedSpell = { tag: string; name: string; type_line: string; colors: string[]; symbol: string; cmc: number; oracle_text: string; power?: string; toughness?: string };

function spellTemplate(spec: StackTargetSpec): SeedSpell {
  const words = spec.words.flatMap((word) => word.split(/\s+/)).filter(Boolean);
  const named = words.flatMap((word) => word.split('/')).filter((word) => word !== 'or' && word !== 'and');
  const colorWord = named.find((word) => COLOR_SYMBOL[word]);
  const nonColor = named.find((word) => /^non-?(white|blue|black|red|green)$/.test(word))?.replace(/^non-?/, '');
  const multicolored = named.includes('multicolored');
  const colorless = named.includes('colorless');
  const creature = named.includes('creature') && !named.includes('noncreature');
  const artifact = named.includes('artifact') || named.includes('permanent') || named.includes('historic');
  const subtype = named.find((word) => !COLOR_SYMBOL[word] && !TYPE_WORDS.has(word) && !word.startsWith('non'));
  let typeLine = 'Instant';
  let name = 'Sweep Spark';
  let oracle = 'Draw a card.';
  let power: string | undefined;
  let toughness: string | undefined;
  if (named.includes('sorcery') && !named.includes('instant')) typeLine = 'Sorcery';
  else if (named.includes('enchantment')) { typeLine = 'Enchantment'; name = 'Sweep Ward'; oracle = ''; }
  else if (named.includes('planeswalker')) { typeLine = 'Planeswalker'; name = 'Sweep Sage'; oracle = ''; }
  else if (creature || named.includes('permanent') || named.includes('historic')) {
    typeLine = artifact ? 'Artifact Creature \u2014 Construct' : 'Creature \u2014 Bear';
    name = artifact ? 'Sweep Golem' : 'Sweep Cub';
    oracle = '';
    power = '2';
    toughness = '2';
  } else if (artifact) { typeLine = 'Artifact'; name = 'Sweep Relic'; oracle = ''; }
  if (named.includes('legendary') || named.includes('historic')) typeLine = 'Legendary ' + typeLine;
  if (subtype) {
    const title = subtype.charAt(0).toUpperCase() + subtype.slice(1);
    typeLine = typeLine.includes('\u2014') ? typeLine.replace(/\u2014 .*/, '\u2014 ' + title) : typeLine + ' \u2014 ' + title;
  }
  const colors = multicolored ? ['W', 'U'] : colorless ? [] : colorWord ? [COLOR_SYMBOL[colorWord]] : [nonColor === 'red' ? 'G' : 'R'];
  const symbol = colorless ? '1' : colors[0] || 'R';
  const baseCmc = multicolored ? 2 : colorless || creature ? 1 : 1;
  const cmc = seededManaValue(spec.tail + ' ' + words.join(' '), baseCmc);
  return { tag: 'qualified', name, type_line: typeLine, colors, symbol, cmc, oracle_text: oracle, power, toughness };
}

function costOf(template: SeedSpell, lower: string): string {
  const cost = template.symbol === '1' ? (template.cmc === 0 ? '{0}' : '{' + template.cmc + '}') : template.colors.length === 2 ? '{W}{U}' : manaCostFor(template.cmc, template.symbol);
  return /\{x\}/.test(lower) && /mana cost/.test(lower) && !/\{x\}/i.test(cost) ? '{X}' + cost : cost;
}

/** "with a single target", "that targets only a creature", "if that target is you": the target the seeded spell already has. */
function seededTargets(state: any, tail: string): any[] | undefined {
  if (/\b(?:that )?targets? (?:only )?(?:this (?:creature|permanent|artifact|enchantment)|~)|\btarget is this (?:creature|permanent)\b/.test(tail)) {
    return [{ id: 'perm_' + SWEEP_SOURCE_CARD_ID, type: 'permanent' }];
  }
  if (/\b(?:targets only|that target is) (?:a |an )?(?:single )?(?:creature|permanent|planeswalker)\b|\bonly one target and that target is a creature\b/.test(tail)) {
    const creature = (state.battlefield || []).find((perm: any) => perm?.controller === SWEEP_P2 && /\bcreature\b/i.test(String(perm?.card?.type_line || '')));
    if (creature) return [{ id: String(creature.id), type: 'permanent' }];
  }
  if (/\b(?:with a single target|targets only a single|targets only an? (?:player|opponent)|targets you|target is you)\b/.test(tail)) return [{ id: SWEEP_P1, type: 'player' }];
  return undefined;
}

function seededSpellFields(state: any, lower: string, tail: string): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  const targets = seededTargets(state, tail);
  if (targets) fields.targets = targets;
  if (/\bwasn'?t cast\b|\bwas not cast\b/.test(lower)) {
    fields.wasCast = false;
    fields.isCopy = true;
  }
  return fields;
}

type SourceCard = { name: string; type_line: string; activated: string; triggered: string; power?: string; toughness?: string };
/** Real cards (where one fits) whose abilities the seeded stack items stand in for. */
const SOURCE_CARDS: Record<string, SourceCard> = {
  artifact: { name: 'Jayemdae Tome', type_line: 'Artifact', activated: 'Draw a card.', triggered: 'Draw two cards.' },
  creature: { name: 'Merfolk Looter', type_line: 'Creature \u2014 Merfolk Rogue', activated: 'Draw a card, then discard a card.', triggered: 'Draw a card.', power: '1', toughness: '1' },
  enchantment: { name: 'Rhystic Study', type_line: 'Enchantment', activated: 'You gain 1 life.', triggered: 'You may draw a card unless that player pays {1}.' },
  land: { name: 'Mikokoro, Center of the Sea', type_line: 'Land', activated: 'Each player draws a card.', triggered: 'Each player draws a card.' },
  planeswalker: { name: 'Sweep Sage', type_line: 'Planeswalker \u2014 Sage', activated: 'Draw a card.', triggered: 'Draw a card.' },
};

function ensureSourcePermanent(state: any, pid: string, sourceType: string): string {
  const key = SOURCE_CARDS[sourceType] ? sourceType : 'artifact';
  const def = SOURCE_CARDS[key];
  const id = SWEEP_STACK_PREFIX + 'src_' + pid + '_' + key;
  const permId = 'perm_' + id;
  if (Array.isArray(state.battlefield) && !state.battlefield.some((perm: any) => perm?.id === permId)) {
    state.battlefield.push({
      id: permId, controller: pid, owner: pid, tapped: false, counters: {}, summoningSickness: false,
      ...(def.power ? { basePower: Number(def.power), baseToughness: Number(def.toughness) } : {}),
      card: { id, name: def.name, type_line: def.type_line, oracle_text: '', mana_cost: '{2}', cmc: 2, colors: [], zone: 'battlefield', ...(def.power ? { power: def.power, toughness: def.toughness } : {}) },
    });
  }
  return permId;
}

function abilityItem(state: any, spec: StackTargetSpec, kind: 'activated' | 'triggered', pid: string, fields: Record<string, unknown>): any {
  const sourceType = spec.sourceType && SOURCE_CARDS[spec.sourceType] ? spec.sourceType : kind === 'activated' ? 'artifact' : 'enchantment';
  const permId = ensureSourcePermanent(state, pid, sourceType);
  const def = SOURCE_CARDS[sourceType];
  const description = kind === 'activated' ? def.activated : def.triggered;
  const base = { id: SWEEP_STACK_PREFIX + 'ability_' + kind + '_' + pid, controller: pid, source: permId, sourceName: def.name, description, isManaAbility: false };
  return kind === 'activated'
    ? { ...base, type: 'ability', activatedAbilityText: description, activatedAbilityIndex: 0, ...fields }
    : { ...base, type: 'triggered_ability', permanentId: permId, triggerType: 'triggered_ability', effect: description, mandatory: true, ...fields };
}

function controllersFor(control: StackTargetControl): string[] {
  return control === 'you' ? [SWEEP_P1] : control === 'opponent' ? [SWEEP_P2] : [SWEEP_P2, SWEEP_P1];
}

/**
 * Puts the spells and abilities a card's "target spell / ability" text needs on the stack. Returns the ids it
 * added (empty when the text has no such target, or everything was already seeded).
 */
export function seedSituationStack(state: any, text: string): string[] {
  const specs = stackTargetSpecs(text);
  if (specs.length === 0) return [];
  if (!Array.isArray(state.stack)) state.stack = [];
  const lower = String(text || '').toLowerCase();
  const added: string[] = [];
  const push = (item: any) => {
    if (state.stack.some((entry: any) => entry?.id === item.id)) return;
    state.stack.push(item);
    added.push(String(item.id));
  };
  for (const spec of specs) {
    const fields = seededSpellFields(state, lower, spec.tail);
    const controllers = controllersFor(spec.control);
    if (spec.kind === 'ability') {
      for (const pid of spec.control === 'any' ? [SWEEP_P2] : controllers) {
        for (const kind of spec.abilityKinds) push(abilityItem(state, spec, kind, pid, fields));
      }
      continue;
    }
    const words = spec.words.join(' ');
    const plain = words.trim() === '';
    const template = spellTemplate(spec);
    const make = (pid: string, tag: string, t: SeedSpell) => ({
      id: SWEEP_STACK_PREFIX + tag + '_' + pid, type: 'spell', controller: pid, canBeCountered: true,
      card: {
        id: SWEEP_STACK_PREFIX + tag + '_' + pid + '_card', name: t.name, type_line: t.type_line, mana_cost: costOf(t, lower), cmc: t.cmc,
        colors: t.colors, oracle_text: t.oracle_text, ...(t.power ? { power: t.power, toughness: t.toughness } : {}),
      },
      ...fields,
    });
    if (plain) {
      // Unqualified "target spell": an instant per seat plus a creature spell, so either filter has a candidate.
      for (const pid of controllers) push(make(pid, 'instant', { ...template, tag: 'instant', name: 'Sweep Spark', type_line: 'Instant', oracle_text: 'Draw a card.' }));
      push(make(controllers[0], 'creature', { ...template, tag: 'creature', name: 'Sweep Cub', type_line: 'Creature \u2014 Bear', oracle_text: '', power: '2', toughness: '2', cmc: seededManaValue(spec.tail, 2), symbol: 'G', colors: ['G'] }));
      continue;
    }
    const seats = spec.control === 'any' ? [controllers[0]] : controllers;
    for (const pid of seats) {
      push(make(pid, 'qualified', template));
      if (spec.plural) push(make(pid, 'qualified_b', { ...template, name: template.name + ' II' }));
    }
  }
  return added;
}
