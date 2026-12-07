/**
 * Generic "shuffle [hand and/or graveyard and] all permanents you/they own into
 * your/their library" (The Great Aurora, Sway of the Stars). Emits move_zone so
 * the owned-permanent library mover can count tokens and zone cards for "that many".
 */
import type { OracleEffectStep } from './oracleIR';
import { parseObjectSelector, parsePlayerSelector } from './oracleIRParserUtils';
import { PLAYER_SUBJECT_PREFIX } from './oracleIRParserSimpleActionHelpers';

export type HandAndOwnedPermanentsSpec = {
  readonly ownership: 'you_own' | 'they_own';
  readonly includeHand: boolean;
  readonly includeGraveyard: boolean;
};

const ZONE_CHUNK =
  '(?:(?:(?:the|all)\\s+)?cards\\s+from\\s+)?(?:your|their|his or her)\\s+hand(?:(?:\\s*,|\\s+and)\\s+(?:(?:your|their|his or her)\\s+)?graveyard,?)?';

const OWNED_CHUNK = 'all\\s+permanents\\s+(?:you|they)\\s+own';

const SHUFFLE_HAND_AND_OWNED_RE = new RegExp(
  `^${PLAYER_SUBJECT_PREFIX}shuffles?\\s+(?:(?:${ZONE_CHUNK})\\s+and\\s+(?:${OWNED_CHUNK})|(?:${OWNED_CHUNK})\\s+and\\s+(?:${ZONE_CHUNK}))\\s+into\\s+(?:your|their|his or her)\\s+library$`,
  'i',
);

export function canonicalHandAndOwnedWhatText(spec: HandAndOwnedPermanentsSpec): string {
  const they = spec.ownership === 'they_own';
  // Use "that player's" not "their": repairMoveZoneStep rewrites
  // "from their hand" into "from target opponent's hand".
  const hand = they ? "that player's hand" : 'your hand';
  const graveyard = they ? "that player's graveyard" : 'your graveyard';
  const owned = they ? 'all permanents they own' : 'all permanents you own';
  const parts: string[] = [];
  if (spec.includeHand) parts.push(`all cards from ${hand}`);
  if (spec.includeGraveyard) parts.push(graveyard);
  parts.push(owned);
  return parts.join(' and ');
}

export function parseMoveZoneHandAndOwnedPermanents(what: {
  readonly kind: string;
  readonly text?: string;
  readonly raw?: string;
}): HandAndOwnedPermanentsSpec | null {
  if (what.kind !== 'raw') return null;
  const raw = String((what as any).text || '').trim().toLowerCase().replace(/[.\s]+$/g, '');
  if (!raw) return null;
  const hasOwned = /\ball\s+permanents\s+(you|they)\s+own$/.test(raw) || /\ball\s+permanents\s+(you|they)\s+own\s+and\b/.test(raw);
  if (!hasOwned) return null;
  const includeHand = /\bhand\b/.test(raw);
  const includeGraveyard = /\bgraveyard\b/.test(raw);
  if (!includeHand && !includeGraveyard) return null;
  const they = /\bthey\s+own\b/.test(raw) || /\btheir\s+hand\b/.test(raw) || /\btheir\s+graveyard\b/.test(raw) || /\bthat player(?:'|\u2019)?s\b/.test(raw);
  return {
    ownership: they ? 'they_own' : 'you_own',
    includeHand,
    includeGraveyard,
  };
}

export function tryParseShuffleHandAndOwnedPermanentsClause(clause: string): OracleEffectStep | null {
  const raw = String(clause || '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  const match = raw.match(SHUFFLE_HAND_AND_OWNED_RE);
  if (!match) return null;
  const subject = String(match[1] || '').trim();
  const includeHand = /\bhand\b/i.test(raw);
  const includeGraveyard = /\bgraveyard\b/i.test(raw);
  const they =
    /^(?:each\s+player|each\s+other\s+player|each\s+opponent|they|that\s+player|that\s+opponent|target\s+player|target\s+opponent)\b/i.test(subject)
    || /\b(?:their)\s+hand\b/i.test(raw)
    || /\bthey\s+own\b/i.test(raw);
  const spec: HandAndOwnedPermanentsSpec = {
    ownership: they ? 'they_own' : 'you_own',
    includeHand,
    includeGraveyard,
  };
  const who = subject ? parsePlayerSelector(subject) : they ? { kind: 'each_player' as const } : { kind: 'you' as const };
  return {
    kind: 'move_zone',
    what: parseObjectSelector(canonicalHandAndOwnedWhatText(spec)),
    to: 'library',
    toRaw: they ? 'their library' : 'your library',
    who,
    raw,
  } as OracleEffectStep;
}
