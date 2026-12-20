/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: "each player chooses N [types] they control, then sacrifices the rest"
 *   (Planetary Annihilation / Razia's Purification / Limited Resources family).
 * Public: rewriteEachPlayerChooseThenSacrificeRestSteps
 * Leaf must not import oracleIR.ts or oracleIRParserEffectClauseToStep.ts.
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import type { OraclePlayerSelector } from './oracleIR-handlers/oracleIRSharedTypes';

const COUNT_WORD = 'a|an|one|two|three|four|five|six|seven|eight|nine|ten|\\d+';
const CHOOSER = 'each player|each opponent|that player|target player|target opponent';
const CHOOSE_HEAD = new RegExp(
  `^(${CHOOSER})\\s+chooses\\s+(up to\\s+)?(${COUNT_WORD})\\s+(.+?)\\s+they\\s+control\\.?$`,
  'i',
);
const FULL_SENTENCE = new RegExp(
  `^(${CHOOSER})\\s+chooses\\s+(up to\\s+)?(${COUNT_WORD})\\s+(.+?)\\s+they\\s+control(?:\\s*,)?\\s+(?:then|and)\\s+sacrifices?\\s+the\\s+rest\\.?$`,
  'i',
);
/** Promise of Loyalty: "Each player puts a vow counter on a creature they control and sacrifices the rest." */
const PUT_COUNTER_AND_SACRIFICE_REST = new RegExp(
  `^(${CHOOSER})\\s+puts?\\s+(?:an?\\s+)?([\\w/+-]+)\\s+counters?\\s+on\\s+(?:an?\\s+)?(creature|permanent|artifact|enchantment|land|planeswalker)s?\\s+they\\s+control(?:\\s*,)?\\s+(?:then|and)\\s+sacrifices?\\s+the\\s+rest\\.?$`,
  'i',
);
const SACRIFICE_REST = /^then\s+sacrifices?\s+the\s+rest\.?$/i;
const TYPE_LIST = String.raw`(?:an?\s+[a-z]+)(?:\s*,\s*an?\s+[a-z]+)*(?:\s*,?\s+and\s+an?\s+[a-z]+)?`;
const ONE_OF_EACH_PERMANENTS = new RegExp(
  `^(each player|each opponent) chooses from among the permanents they control (${TYPE_LIST})\\.?$`,
  'i',
);
const ONE_OF_EACH_NONLAND = new RegExp(
  `^(each player|each opponent) chooses (${TYPE_LIST}) from among the nonland permanents they control\\.?$`,
  'i',
);
const EACH_PERMANENT_TYPE = /^(each player|each opponent) chooses a permanent they control of each permanent type\.?$/i;
const BASIC_LAND_EACH = /^each player chooses from the lands they control a land of each basic land type\.?$/i;
const PARTY_CREATURES = /^each player chooses a party from among creatures they control\.?$/i;
const YOU_CHOOSE_INSTEAD = /^if \{b\}\{r\} was spent to cast this spell, you choose the permanents for each player instead\.?$/i;
const BASIC_LAND_SLOTS = ['plains', 'island', 'swamp', 'mountain', 'forest'] as const;
const PARTY_SLOTS = ['cleric', 'rogue', 'warrior', 'wizard'] as const;
const FEWEST_TYPES = 'permanents|lands|creatures|artifacts|enchantments|planeswalkers';
// Type plural is capture 2 of FEWEST_HEAD / FEWEST_FULL (capture 1 is "each player").
const FEWEST_BODY =
  `chooses\\s+a\\s+number\\s+of\\s+(${FEWEST_TYPES})\\s+they\\s+control\\s+equal\\s+to\\s+the\\s+number\\s+of\\s+\\2\\s+controlled\\s+by\\s+the\\s+player\\s+who\\s+controls\\s+the\\s+fewest`;
const FEWEST_HEAD = new RegExp(`^(each player)\\s+${FEWEST_BODY}\\.?$`, 'i');
const FEWEST_FULL = new RegExp(
  `^(each player)\\s+${FEWEST_BODY}(?:\\s*,)?\\s+(?:then|and)\\s+sacrifices?\\s+the\\s+rest\\.?$`,
  'i',
);

const COUNT_WORDS: Readonly<Record<string, number>> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

const KEEP_TYPE_WORDS = new Set([
  'creature',
  'enchantment',
  'artifact',
  'land',
  'planeswalker',
  'battle',
  'permanent',
]);

function normalizeClause(raw: unknown): string {
  return String(raw || '').replace(/\s+/g, ' ').trim();
}

function parseCount(raw: string): number | null {
  const text = String(raw || '').trim().toLowerCase();
  const word = COUNT_WORDS[text];
  if (word) return word;
  const numeric = Number(text);
  if (Number.isInteger(numeric) && numeric > 0 && numeric < 100) return numeric;
  return null;
}

function parseChoosers(raw: string): OraclePlayerSelector | null {
  switch (String(raw || '').trim().toLowerCase()) {
    case 'each player':
      return { kind: 'each_player' };
    case 'each opponent':
      return { kind: 'each_opponent' };
    case 'that player':
      return { kind: 'raw', text: 'that player' };
    case 'target player':
      return { kind: 'target_player' };
    case 'target opponent':
      return { kind: 'target_opponent' };
    default:
      return null;
  }
}

/** One type, or an "or" list ("creature or planeswalker"). Rejects "from among" / counted piles. */
function parseKeepTypes(phrase: string): readonly string[] | null {
  const cleaned = String(phrase || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!cleaned || /[,:]|\b(?:from|among|each|number|nonland|other|with|that|equal)\b/.test(cleaned)) {
    return null;
  }
  const types: string[] = [];
  for (const part of cleaned.split(/\s+or\s+/)) {
    const word = part.endsWith('s') ? part.slice(0, -1) : part;
    if (!KEEP_TYPE_WORDS.has(word)) return null;
    types.push(word);
  }
  return types.length > 0 ? types : null;
}

function singularKeepType(plural: string): string | null {
  const word = String(plural || '').trim().toLowerCase().replace(/s$/, '');
  return KEEP_TYPE_WORDS.has(word) ? word : null;
}

function parseArticleTypeList(phrase: string): readonly string[] | null {
  const parts = String(phrase || '')
    .split(/\s*,\s*|\s+and\s+/i)
    .map((part) => part.trim().replace(/^and\s+/i, ''))
    .filter(Boolean);
  const types: string[] = [];
  for (const part of parts) {
    const match = part.match(/^(?:an?|a)\s+([a-z]+)$/i);
    if (!match) return null;
    const word = String(match[1] || '').toLowerCase();
    if (!KEEP_TYPE_WORDS.has(word)) return null;
    types.push(word);
  }
  return types.length > 0 ? types : null;
}

function slotSacrificeStep(
  slots: readonly string[],
  keepSlotKind: 'type' | 'basic_land_type' | 'subtype',
  sacrificePool: 'all' | 'nonland' | 'land' | 'creature',
  raw: string,
  choosers: OraclePlayerSelector = { kind: 'each_player' },
): Extract<OracleEffectStep, { kind: 'each_player_choose_then_sacrifice_rest' }> {
  return {
    kind: 'each_player_choose_then_sacrifice_rest',
    choosers,
    keepTypes: [...slots],
    keepCount: slots.length,
    keepSlots: [...slots],
    keepSlotKind,
    sacrificePool,
    raw,
  };
}

function parseSlotSacrifice(
  clause: string,
  raw: string,
): Extract<OracleEffectStep, { kind: 'each_player_choose_then_sacrifice_rest' }> | null {
  const text = String(clause || '').trim();
  const permanents = text.match(ONE_OF_EACH_PERMANENTS);
  if (permanents) {
    const slots = parseArticleTypeList(String(permanents[2] || ''));
    const choosers = parseChoosers(String(permanents[1] || '')) || { kind: 'each_player' as const };
    return slots ? slotSacrificeStep(slots, 'type', 'all', raw, choosers) : null;
  }
  const nonland = text.match(ONE_OF_EACH_NONLAND);
  if (nonland) {
    const slots = parseArticleTypeList(String(nonland[2] || ''));
    const choosers = parseChoosers(String(nonland[1] || '')) || { kind: 'each_player' as const };
    return slots ? slotSacrificeStep(slots, 'type', 'nonland', raw, choosers) : null;
  }
  const eachType = text.match(EACH_PERMANENT_TYPE);
  if (eachType) {
    const choosers = parseChoosers(String(eachType[1] || '')) || { kind: 'each_player' as const };
    return slotSacrificeStep(
      ['artifact', 'creature', 'enchantment', 'land', 'planeswalker'],
      'type',
      'all',
      raw,
      choosers,
    );
  }
  if (BASIC_LAND_EACH.test(text)) return slotSacrificeStep(BASIC_LAND_SLOTS, 'basic_land_type', 'land', raw);
  if (PARTY_CREATURES.test(text)) return slotSacrificeStep(PARTY_SLOTS, 'subtype', 'creature', raw);
  return null;
}

function fewestStep(
  typePlural: string,
  raw: string,
): Extract<OracleEffectStep, { kind: 'each_player_choose_then_sacrifice_rest' }> | null {
  const keepType = singularKeepType(typePlural);
  if (!keepType) return null;
  return {
    kind: 'each_player_choose_then_sacrifice_rest',
    choosers: { kind: 'each_player' },
    keepTypes: [keepType],
    keepCount: 0,
    keepEqualToFewest: true,
    raw,
  };
}

const SAME_WAY_DISCARD = /^(?:each player|players) discards? cards the same way\.?$/i;
const SAME_WAY_DISCARD_THEN_CREATURES = /^players discard cards and sacrifice creatures the same way\.?$/i;
const SAME_WAY_CREATURES_THEN_DISCARD = /^players sacrifice creatures and discard cards the same way\.?$/i;

function discardDownToFewest(raw: string): OracleEffectStep {
  return {
    kind: 'discard',
    who: { kind: 'each_player' },
    amount: { kind: 'number', value: 0 },
    downToFewest: true,
    raw,
  };
}

function sacrificeCreaturesDownToFewest(raw: string): OracleEffectStep {
  return {
    kind: 'each_player_choose_then_sacrifice_rest',
    choosers: { kind: 'each_player' },
    keepTypes: ['creature'],
    keepCount: 0,
    keepEqualToFewest: true,
    raw,
  };
}

function sameWayFollowUps(raw: string): readonly OracleEffectStep[] | null {
  if (SAME_WAY_DISCARD.test(raw)) return [discardDownToFewest(raw)];
  if (SAME_WAY_DISCARD_THEN_CREATURES.test(raw)) {
    return [discardDownToFewest(raw), sacrificeCreaturesDownToFewest(raw)];
  }
  if (SAME_WAY_CREATURES_THEN_DISCARD.test(raw)) {
    return [sacrificeCreaturesDownToFewest(raw), discardDownToFewest(raw)];
  }
  return null;
}

function stepFromMatch(
  match: RegExpMatchArray,
  raw: string,
): Extract<OracleEffectStep, { kind: 'each_player_choose_then_sacrifice_rest' }> | null {
  const choosers = parseChoosers(String(match[1] || ''));
  const keepCount = parseCount(String(match[3] || ''));
  const keepTypes = parseKeepTypes(String(match[4] || ''));
  if (!choosers || !keepCount || !keepTypes) return null;
  const upTo = Boolean(String(match[2] || '').trim());
  return {
    kind: 'each_player_choose_then_sacrifice_rest',
    choosers,
    keepTypes,
    keepCount,
    ...(upTo ? { upTo: true } : {}),
    raw,
  };
}

function stepFromPutCounterMatch(
  match: RegExpMatchArray,
  raw: string,
): Extract<OracleEffectStep, { kind: 'each_player_choose_then_sacrifice_rest' }> | null {
  const choosers = parseChoosers(String(match[1] || ''));
  const counterName = String(match[2] || '').trim().toLowerCase();
  const typeWord = String(match[3] || '').trim().toLowerCase();
  if (!choosers || !counterName || !KEEP_TYPE_WORDS.has(typeWord)) return null;
  return {
    kind: 'each_player_choose_then_sacrifice_rest',
    choosers,
    keepTypes: [typeWord],
    keepCount: 1,
    putCounterOnKept: counterName,
    sacrificePool: typeWord === 'creature' ? 'creature' : 'all',
    raw,
  };
}

export function rewriteEachPlayerChooseThenSacrificeRestSteps(
  steps: readonly OracleEffectStep[],
): readonly OracleEffectStep[] {
  let changed = false;
  const next: OracleEffectStep[] = [];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const raw = normalizeClause(step.raw);
    if (
      YOU_CHOOSE_INSTEAD.test(raw)
      && next.some((earlier) => earlier.kind === 'each_player_choose_then_sacrifice_rest' && earlier.keepSlots)
    ) {
      changed = true;
      continue;
    }
    const slotClause = raw.replace(/(?:,)?\s+(?:then|and)\s+sacrifices?\s+the\s+rest\.?$/i, '').trim();
    const slotParsed = parseSlotSacrifice(slotClause, String(step.raw || raw));
    if (slotParsed && slotClause.length < raw.length) {
      next.push(slotParsed);
      changed = true;
      continue;
    }
    const followingForSlot = steps[index + 1];
    const followingSlotRaw = followingForSlot ? normalizeClause(followingForSlot.raw) : '';
    if (
      slotParsed
      && followingForSlot
      && followingForSlot.kind === 'sacrifice'
      && SACRIFICE_REST.test(followingSlotRaw)
    ) {
      next.push({ ...slotParsed, raw: `${raw}, then sacrifices the rest` });
      index += 1;
      changed = true;
      continue;
    }

    const fewestFull = raw.match(FEWEST_FULL);
    if (
      fewestFull
      && (step.kind === 'grant_static_ability' || step.kind === 'unknown' || step.kind === 'sacrifice')
    ) {
      const parsed = fewestStep(String(fewestFull[2] || ''), String(step.raw || raw));
      if (parsed) {
        next.push(parsed);
        changed = true;
        continue;
      }
    }

    const putCounterFull = raw.match(PUT_COUNTER_AND_SACRIFICE_REST);
    if (
      putCounterFull
      && (step.kind === 'grant_static_ability' || step.kind === 'unknown' || step.kind === 'sacrifice')
    ) {
      const parsed = stepFromPutCounterMatch(putCounterFull, String(step.raw || raw));
      if (parsed) {
        next.push(parsed);
        // Promise of Loyalty second sentence is enforced via vowPromisedTo on the counter.
        const following = steps[index + 1];
        const followingRaw = following ? normalizeClause(following.raw) : '';
        if (
          following
          && /can'?t attack you(?: or planeswalkers? you control)? for as long as it has a \w+ counter/i.test(followingRaw)
        ) {
          index += 1;
        }
        changed = true;
        continue;
      }
    }

    const full = raw.match(FULL_SENTENCE);
    if (
      full
      && (step.kind === 'grant_static_ability' || step.kind === 'unknown' || step.kind === 'sacrifice')
    ) {
      const parsed = stepFromMatch(full, String(step.raw || raw));
      if (parsed) {
        next.push(parsed);
        changed = true;
        continue;
      }
    }

    if (
      /^each player who controls six or more lands chooses five lands they control and sacrifices the rest\.?$/i.test(raw)
      && (step.kind === 'grant_static_ability' || step.kind === 'unknown' || step.kind === 'sacrifice')
    ) {
      next.push({
        kind: 'each_player_choose_then_sacrifice_rest',
        choosers: { kind: 'each_player' },
        keepTypes: ['land'],
        keepCount: 5,
        sacrificePool: 'land',
        raw: String(step.raw || raw),
      });
      changed = true;
      continue;
    }

    const following = steps[index + 1];
    const followingRaw = following ? normalizeClause(following.raw) : '';
    const fewestHead = raw.match(FEWEST_HEAD);
    if (
      fewestHead
      && following
      && following.kind === 'sacrifice'
      && SACRIFICE_REST.test(followingRaw)
    ) {
      const parsed = fewestStep(String(fewestHead[2] || ''), `${raw}, then sacrifices the rest`);
      if (parsed) {
        next.push(parsed);
        index += 1;
        changed = true;
        continue;
      }
    }

    const head = raw.match(CHOOSE_HEAD);
    if (
      head
      && following
      && following.kind === 'sacrifice'
      && SACRIFICE_REST.test(followingRaw)
      && (step.kind === 'grant_static_ability' || step.kind === 'unknown')
    ) {
      const parsed = stepFromMatch(head, `${raw}, then sacrifices the rest`);
      if (parsed) {
        next.push(parsed);
        index += 1;
        changed = true;
        continue;
      }
    }

    const sameWay = sameWayFollowUps(raw);
    if (sameWay) {
      next.push(...sameWay);
      changed = true;
      continue;
    }

    next.push(step);
  }
  return changed ? next : steps;
}
