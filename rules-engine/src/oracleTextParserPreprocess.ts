import { isCreatureTypeWord } from '../../shared/src/creatureTypes.js';
import { shouldSkipSentencePeriodSplit } from './oracleIRAbbreviationPeriodGuard';

function escapeRegex(value: string): string {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Leading words that are types, not a legendary short name ("Goblin Grenade"). */
const SHORT_SELF_NAME_STOP = new Set([
  'the', 'and', 'for', 'from', 'with', 'goblin', 'elf', 'elves', 'elvish', 'merfolk',
  'soldier', 'wizard', 'dragon', 'drake', 'bear', 'bears', 'bird', 'zombie', 'vampire',
  'knight', 'warrior', 'human', 'elemental', 'spirit', 'angel', 'demon', 'beast', 'cat',
  'wolf', 'spider', 'wurm', 'giant', 'ogre', 'orc', 'dwarf', 'treefolk', 'dryad', 'shaman',
  'cleric', 'rogue', 'wall', 'horror', 'skeleton', 'sliver', 'myr', 'golem', 'artifact',
  'creature', 'enchantment', 'instant', 'sorcery', 'land', 'planeswalker',
  // Rules words that also lead a card name ("Spell Blast", "Life Burst").
  'spell', 'life', 'mana', 'damage', 'counter', 'token', 'card', 'player',
  'power', 'toughness', 'graveyard', 'library', 'exile', 'hand', 'battlefield',
  'turn', 'combat', 'ability', 'permanent', 'target',
  // Positional / step words that rules text uses lowercase ("on top of its owner's library", "at the beginning
  // of the end step"): "Top Archivist" must not turn "top" into this permanent.
  'top', 'bottom', 'first', 'second', 'next', 'last', 'end', 'beginning', 'upkeep', 'draw', 'step', 'phase',
  // Quantity words that lead a card name ("Three Tragedies", "Seven Dwarves").
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty',
  'thirty', 'forty', 'fifty', 'hundred', 'thousand',
  // Keyword actions that open an effect clause ("Fateseal 2", "Scry 1", "Amass 2").
  'fateseal', 'scry', 'surveil', 'proliferate', 'investigate', 'amass', 'bolster', 'populate', 'explore',
  'connive', 'manifest', 'incubate', 'discover', 'support', 'adapt', 'goad', 'fight', 'mill',
  'clash', 'vote', 'learn', 'venture', 'detain', 'monstrosity', 'transmute',
  // Other leading verbs / keyword actions that open a sentence ("Time travel", "Reveal the top card").
  'time', 'reveal', 'look', 'return', 'destroy', 'sacrifice', 'search', 'shuffle', 'tap', 'untap', 'discard',
  'create', 'put', 'gain', 'lose', 'add', 'cast', 'play', 'attach', 'choose', 'exchange', 'regenerate', 'transform',
  // Keyword abilities that lead a rules line ("Replicate {1}{U}", "Aggressive (During your turn ...)").
  'replicate', 'aggressive', 'flashback', 'buyback', 'kicker', 'multikicker', 'cycling', 'equip', 'fortify', 'crew',
  'annihilator', 'storm', 'cascade', 'convoke', 'delve', 'dredge', 'echo', 'evoke', 'exalted', 'flanking', 'haste',
  'hexproof', 'infect', 'madness', 'miracle', 'morph', 'megamorph', 'myriad', 'persist', 'undying', 'prowess',
  'rebound', 'retrace', 'ripple', 'shroud', 'skulk', 'suspend', 'trample', 'vigilance', 'wither', 'ward', 'unearth',
]);

/**
 * Printed short names for this object (CR 201.4): "Ashling the Pilgrim" -> Ashling,
 * "Loki Laufeyson" -> Loki, "King Darien XLVIII" -> King Darien.
 */
export function printedShortNameAliases(face: string): readonly string[] {
  const base = String(face || '').split(',')[0]?.trim() || '';
  if (!base) return [];
  const aliases: string[] = [];
  const push = (value: string): void => {
    const normalized = String(value || '').trim();
    if (normalized.length < 3) return;
    if (normalized.toLowerCase() === base.toLowerCase()) return;
    if (SHORT_SELF_NAME_STOP.has(normalized.toLowerCase())) return;
    if (isCreatureTypeWord(normalized)) return;
    if (!aliases.some((entry) => entry.toLowerCase() === normalized.toLowerCase())) aliases.push(normalized);
  };

  const theHead = base.match(/^(\S+)\s+the\s+\S/i);
  if (theHead) push(theHead[1]);

  const withoutTitle = base.replace(/\s+(?:[IVXLC]{2,}|Jr\.?|Sr\.?)$/i, '').trim();
  if (withoutTitle !== base) push(withoutTitle);

  const parts = base.split(/\s+/);
  if (parts.length === 2) push(parts[0]);

  return aliases;
}

export function buildSelfReferenceAliases(cardName?: string): string[] {
  const raw = String(cardName || '').trim();
  if (!raw) return [];

  const aliases = new Set<string>();
  const pushAlias = (value: string): void => {
    const normalized = String(value || '').trim();
    if (!normalized) return;
    aliases.add(normalized);
  };

  pushAlias(raw);

  for (const face of raw.split(/\s*\/\/\s*/).map(part => part.trim()).filter(Boolean)) {
    pushAlias(face);

    const commaHead = face.split(',')[0]?.trim();
    // 3 letters covers planeswalker shorthand (Ral, Oko); 2-letter heads stay excluded.
    if (commaHead && commaHead.length >= 3) {
      pushAlias(commaHead);
    }
    for (const short of printedShortNameAliases(face)) pushAlias(short);
  }

  return [...aliases].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

const CONTINUATION_SENTENCE_PATTERNS = [
  /^then\b/i,
  /^\(/,
  /^you\b/i,
  /^target\b/i,
  /^if\b/i,
  /^spell mastery\b/i,
  /^choose\b/i,
  /^when\s+you\s+do\b/i,
  /^whenever\s+you\s+do\b/i,
  /^unless\b/i,
  /^where\b/i,
  /^when\b/i,
  /^whenever\b/i,
  /^at\s+the\s+beginning\s+of\s+(?:the\s+)?next\s+end\s+step\b/i,
  /^at\s+end\s+of\s+combat\b/i,
  /^at\s+(?:the\s+)?end\s+of\s+turn\b/i,
  /^create\b/i,
  /^its owner\b/i,
  /^its controller\b/i,
  /^those\b/i,
  /^that\b/i,
  /^return\b/i,
  /^it\b/i,
  /^untap\b/i,
  /^add\b/i,
  /^until\b/i,
  /^through\b/i,
  /^as\s+long\s+as\b/i,
  /^during\b/i,
  /^put\b/i,
  /^activate\b/i,
  /^this\b/i,
  /^for\b/i,
  /^spend\b/i,
  /^they\b/i,
  /^each\b/i,
  /^otherwise\b/i,
  /^instead\b/i,
  /^draw\b/i,
  /^exile\b/i,
  /^search\b/i,
  /^shuffle\b/i,
  /^flip (?:a coin|that many coins|coins)\b/i,
  /^(?:sacrifice|exile)\s+(?:it|them|that token|those tokens|the token|the tokens)\b/i,
];

export function isContinuationSentence(sentence: string): boolean {
  const trimmed = sentence.trim();
  return CONTINUATION_SENTENCE_PATTERNS.some(pattern => pattern.test(trimmed));
}

export function mergeContinuationSentences(sentences: string[]): string[] {
  const merged: string[] = [];

  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;

    const previous = merged.length > 0 ? merged[merged.length - 1] : '';
    const continuesTemptingOffer = /^tempting offer\b/i.test(previous)
      && /^(?:each opponent may|you copy|for each opponent who|you may choose new targets for the cop)/i.test(trimmed);
    // The answer to a "Choose <thing>." setup sentence is read by the rest of the effect ("of the chosen type").
    const followsChoiceSetup = /^choose\b(?!\s+(?:one|two|three|four|any number|up to|target)\b)[^.]*\.$/i.test(previous)
      && !/[\u2014\u2022]/.test(previous);
    if (merged.length > 0 && (isContinuationSentence(trimmed) || continuesTemptingOffer || followsChoiceSetup)) {
      merged[merged.length - 1] = merged[merged.length - 1] + ' ' + trimmed;
    } else {
      merged.push(trimmed);
    }
  }

  return merged;
}

function splitAbilityLineIntoSentences(line: string): string[] {
  const sentences: string[] = [];
  let buffer = '';
  let parenthesisDepth = 0;

  const flush = (): void => {
    const trimmed = buffer.trim();
    if (trimmed) sentences.push(trimmed);
    buffer = '';
  };

  for (let index = 0; index < line.length; index += 1) {
    const current = line[index];
    buffer += current;

    if (current === '(') {
      parenthesisDepth += 1;
      continue;
    }

    if (current === ')') {
      parenthesisDepth = Math.max(0, parenthesisDepth - 1);
      continue;
    }

    if ((current === '.' || current === '!') && parenthesisDepth === 0) {
      const next = line[index + 1] ?? '';
      if (
        (!next || /\s/.test(next))
        && !(current === '.' && shouldSkipSentencePeriodSplit(buffer.slice(0, -1), line.slice(index + 1)))
      ) {
        flush();
        while (index + 1 < line.length && /\s/.test(line[index + 1])) {
          index += 1;
        }
      }
    }
  }

  flush();
  return sentences;
}

const CREATE_TOKEN_DESCRIPTOR_MASK = '\uE000CTT';

function maskCreateTokenDescriptors(text: string): { readonly masked: string; readonly parts: readonly string[] } {
  const parts: string[] = [];
  const masked = text.replace(
    /\bcreate(?:s)?\s+[\s\S]*?\bcreature\s+tokens?\b(?=[\s,;]|where\b|\.|$)/gi,
    (match) => {
      const index = parts.length;
      parts.push(match);
      return `${CREATE_TOKEN_DESCRIPTOR_MASK}${index}${CREATE_TOKEN_DESCRIPTOR_MASK}`;
    },
  );
  return { masked, parts };
}

function unmaskCreateTokenDescriptors(masked: string, parts: readonly string[]): string {
  if (parts.length === 0) return masked;
  return masked.replace(
    new RegExp(`${CREATE_TOKEN_DESCRIPTOR_MASK}(\\d+)${CREATE_TOKEN_DESCRIPTOR_MASK}`, 'g'),
    (_full, indexText) => parts[Number(indexText)] ?? _full,
  );
}

const VOTE_BALLOT_MASK = '\uE000VBL';

function maskVoteBallotLists(text: string): { readonly masked: string; readonly parts: readonly string[] } {
  const parts: string[] = [];
  const masked = text.replace(
    /\bvotes?\s+for\s+(.+?)(?=,?\s+then those votes|\.|$)/gi,
    (match) => {
      const index = parts.length;
      parts.push(match);
      return `${VOTE_BALLOT_MASK}${index}${VOTE_BALLOT_MASK}`;
    },
  );
  return { masked, parts };
}

function unmaskVoteBallotLists(masked: string, parts: readonly string[]): string {
  if (parts.length === 0) return masked;
  return masked.replace(
    new RegExp(`${VOTE_BALLOT_MASK}(\\d+)${VOTE_BALLOT_MASK}`, 'g'),
    (_full, indexText) => parts[Number(indexText)] ?? _full,
  );
}

export function normalizeOracleTextSelfReferences(oracleText: string, cardName?: string): string {
  const { masked, parts } = maskCreateTokenDescriptors(oracleText);
  const ballots = maskVoteBallotLists(masked);
  // Heads of comma names ("Grakmaw, Skyclave Ravager") are real short names even when the engine lowercases rules text.
  const commaHeads = new Set(
    String(cardName || '')
      .split(/\s*\/\/\s*/)
      .filter((face) => face.includes(','))
      .map((face) => face.split(',')[0]?.trim().toLowerCase() || '')
      .filter((head) => head.length >= 3),
  );
  const normalized = buildSelfReferenceAliases(cardName).reduce((text, alias) => {
    if (/^ascend\s+magiccon\b/i.test(alias)) return text;
    const pattern = new RegExp(`(^|[^a-z0-9])(${escapeRegex(alias)})(?=[^a-z0-9]|$)`, 'gi');
    const singleWord = !/\s/.test(alias.trim());
    return text.replace(pattern, (whole: string, lead: string, _name: string, offset: number, full: string) => {
      const after = full.slice(offset + whole.length);
      const before = full.slice(0, offset + String(lead || '').length);
      // "a card named Life Burst" is a name to search for, not this object.
      if (/\bnamed\s+$/i.test(before)) return whole;
      // A printed short name keeps its capital letter in rules text. A lowercase "tapped" / "top" is the ordinary word
      // (Tapped Gravecaller: "onto the battlefield tapped"), not this object.
      if (singleWord && _name === _name.toLowerCase() && alias !== alias.toLowerCase() && alias.toLowerCase() !== String(cardName || '').trim().toLowerCase() && !commaHeads.has(alias.toLowerCase())) return whole;
      if (singleWord && /^\s+(?:target|up to|all|each|another|any|two|three|x)\b/i.test(after)) return whole;
      // "sacrifice a Food" / "this Equipment": a short name after a determiner is a type or subtype word, never this object.
      if (singleWord && /\b(?:a|an|this|that|each|another|other|any|one|your)\s+$/i.test(before)) return whole;
      // "the number of Gates you control" / "number of time counters" uses the short name as a type or counter word.
      if (singleWord && /\b(?:number|kind|type)s?\s+of\s+$/i.test(before)) return whole;
      if (singleWord && /^\s+you\b/i.test(after)) return whole;
      // "create a Junk token" names a token type, not this object (Junk Jet).
      if (singleWord && /^\s+tokens?\b/i.test(after)) return whole;
      // "target nontoken Rebel" names the creature type, even when that word is also this card's short name.
      if (singleWord && isCreatureTypeWord(_name)) {
        if (/(?:\btarget|\bnontoken|\btoken|\beach|\ball|\banother|\bother|\bevery|\bany|\bchoose)\s+(?:[a-z'-]+\s+){0,4}$/i.test(before)) {
          return whole;
        }
      }
      return `${lead}this permanent`;
    });
  }, ballots.masked);
  return unmaskCreateTokenDescriptors(unmaskVoteBallotLists(normalized, ballots.parts), parts);
}

function isStationThresholdActivatedLine(line: string): boolean {
  const normalized = String(line || '').trim();
  if (!normalized) return false;
  return /^\d+(?:\s*[\u2013\u2014-]\s*\d+|\+)?\s*\|\s*\{[^}]+\}/i.test(normalized);
}

function isDieRollResultsTableLine(line: string): boolean {
  const normalized = line.trim();
  if (!normalized) return false;
  if (!/^\d+(?:\s*[\u2013\u2014-]\s*\d+|\+)?\s*\|/i.test(normalized)) return false;
  if (isStationThresholdActivatedLine(normalized)) return false;
  return true;
}

export function splitOracleTextIntoParseLines(oracleText: string): string[] {
  const rawLines = oracleText.split(/\n+/).map(line => line.trim()).filter(Boolean);
  const abilityLines: string[] = [];

  for (let index = 0; index < rawLines.length; index += 1) {
    let raw = rawLines[index];
    if (/^Tiered\s*\(/i.test(raw) && index + 1 < rawLines.length && !/^[\u2022]\s+/.test(rawLines[index + 1])) {
      raw = `${raw}\n${rawLines[index + 1]}`;
      index += 1;
    }
    if (isDieRollResultsTableLine(raw) && abilityLines.length > 0) {
      abilityLines[abilityLines.length - 1] = `${abilityLines[abilityLines.length - 1]}\n${raw}`;
    } else if (/^[\u2022]\s+/.test(raw) && abilityLines.length > 0) {
      abilityLines[abilityLines.length - 1] = `${abilityLines[abilityLines.length - 1]}\n${raw}`;
    } else if (
      abilityLines.length > 0
      && /^tempting offer\b/i.test(abilityLines[abilityLines.length - 1])
      && /^(?:each opponent may|you copy|for each opponent who|you may choose new targets for the cop)/i.test(raw)
    ) {
      abilityLines[abilityLines.length - 1] = `${abilityLines[abilityLines.length - 1]} ${raw}`;
    } else {
      abilityLines.push(raw);
    }
  }

  const lines: string[] = [];
  for (const abilityLine of abilityLines) {
    const isModalBulletBlock = /\n\s*[\u2022]\s+/.test(abilityLine);
    const continuationLines = abilityLine.split('\n').slice(1).map((line) => line.trim()).filter(Boolean);
    const hasDieRollResultsTable = continuationLines.some((line) => isDieRollResultsTableLine(line));
    if (isModalBulletBlock || hasDieRollResultsTable) {
      lines.push(abilityLine);
      continue;
    }

    const sentences = splitAbilityLineIntoSentences(abilityLine);
    lines.push(...mergeContinuationSentences(sentences));
  }

  return lines;
}
