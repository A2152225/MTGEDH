import type { OracleEffectStep, OraclePlayerSelector, OracleZone } from './oracleIR';
import { oracleTextInstructsEnterTransformedOrConverted } from './oracleIREnterTransformedPattern';
import {
  inferZoneFromDestination,
  inferZoneFromDestinationPrefix,
  normalizeCounterName,
  splitSacrificeObjectAndCondition,
} from './oracleIRParserSacrificeHelpers';
import { normalizeOracleText, parseObjectSelector, parsePlayerSelector, parseQuantity } from './oracleIRParserUtils';
import { tryParseAnyPlayerMayCompoundClause } from './oracleIRAnyPlayerMay';
import { tryParseCounterUnlessPaysClause } from './oracleIRParserCounterUnlessPays';
import { tryParseTargetActionIfItsStatClause } from './oracleIRParserTargetActionIfItsStat';

type WithMeta = <T extends OracleEffectStep>(step: T) => T;

function zoneOwnerForExilingSubject(subject: string): string {
  // "each opponent" contains "opponent", so the each-player tests have to win first.
  if (/^each player$/i.test(subject)) return "each player's";
  if (/^each opponent$/i.test(subject)) return "each opponent's";
  if (/opponent/i.test(subject)) return "target opponent's";
  return "target player's";
}

function splitMoveZonePutOntoBattlefieldClause(clause: string): { readonly whatRaw: string; readonly toRaw: string } | null {
  const normalized = normalizeOracleText(clause).trim();
  const match = normalized.match(/^(?:you\s+may\s+)?puts?\s+(.+?)\s+onto\s+the\s+battlefield(\s+.+)?$/i);
  if (!match) return null;
  const whatRaw = String(match[1] || '').trim();
  if (!whatRaw) return null;
  // "put all cards revealed this way that weren't put onto the battlefield into your graveyard":
  // "onto the battlefield" belongs to the relative clause, not the destination.
  if (/\b(?:weren't|were not|wasn't|was not)\s+put$/i.test(whatRaw)) return null;
  const rest = String(match[2] || '').trim();
  // Split destinations ("put two of them onto the battlefield tapped and the other/rest into your hand",
  // Viewpoint Synchronization / Verdant Mastery) stay one compound move the split handlers own.
  if (/\band\s+the\s+(?:other|rest|others)\b/i.test(rest)) return null;
  return { whatRaw, toRaw: rest ? `the battlefield ${rest}` : 'the battlefield' };
}

function splitMoveZoneReturnClause(clause: string): { readonly whatRaw: string; readonly toRaw: string } | null {
  const normalized = normalizeOracleText(clause);
  const lowered = normalized.toLowerCase();
  if (!lowered.startsWith('return ') && !lowered.startsWith('you may return ')) return null;

  const body = normalized.replace(/^you\s+may\s+return\s+/i, 'return ').slice('return '.length);
  const boundary = /\s+to\s+/gi;
  let match: RegExpExecArray | null;
  while ((match = boundary.exec(body)) !== null) {
    const whatRaw = body.slice(0, match.index).trim();
    const toRaw = body.slice(match.index + match[0].length).trim();
    if (!whatRaw || !toRaw) continue;
    if (inferZoneFromDestinationPrefix(toRaw) === 'unknown') continue;
    return { whatRaw, toRaw };
  }

  // Abbreviated battlefield returns omit "to the battlefield":
  // "return that card under your control with a finality counter on it"
  const underControl = body.match(
    /^(.+?)\s+(under\s+(?:your|its\s+owner'?s|their|his\s+or\s+her)\s+control(?:\s+with\s+.+)?)$/i,
  );
  if (underControl) {
    const whatRaw = String(underControl[1] || '').trim();
    const controlTail = String(underControl[2] || '').trim();
    if (whatRaw && controlTail) {
      return {
        whatRaw,
        toRaw: `the battlefield ${controlTail}`,
      };
    }
  }

  return null;
}

function parseBattlefieldController(to: OracleZone, toRaw: string): OraclePlayerSelector | undefined {
  if (to !== 'battlefield') return undefined;

  const normalized = normalizeOracleText(toRaw).toLowerCase();
  if (/\bunder\s+your\s+control\b/i.test(normalized)) {
    return { kind: 'you' };
  }

  if (
    /\bunder\s+its\s+owner'?s\s+control\b/i.test(normalized) ||
    /\bunder\s+their\s+owners'?[\s]+\s*control\b/i.test(normalized)
  ) {
    return { kind: 'owner_of_moved_cards' };
  }

  if (/\bunder\s+(?:their|his\s+or\s+her)\s+control\b/i.test(normalized)) {
    return { kind: 'owner_of_moved_cards' };
  }

  return undefined;
}

function parseMoveZoneBattlefieldCounters(to: OracleZone, toRaw: string): Record<string, number> | undefined {
  if (to !== 'battlefield') return undefined;

  const normalized = normalizeOracleText(toRaw).trim();
  if (!/\bwith\b/i.test(normalized) || !/\bcounters?\b/i.test(normalized)) return undefined;

  const match = normalized.match(/\bwith\s+((?:a\s+number\s+of|number\s+of|a|an|\d+|x|[a-z]+))\s+([^,.]+?)\s+counters?(?:\s+on\s+(?:it|them))?\b/i);
  if (!match) return undefined;
  if (/\bof your choice\b/i.test(match[0])) return undefined;

  const qty = parseQuantity(String(match[1] || '').trim());
  if (qty.kind !== 'number') return undefined;

  const amount = Math.max(0, qty.value | 0);
  if (amount <= 0) return undefined;

  const counterName = normalizeCounterName(String(match[2] || '').replace(/^\s*additional\s+/i, '').trim());
  if (!counterName) return undefined;

  return { [counterName]: amount };
}

function parseMoveZoneEntersFaceDown(to: OracleZone, toRaw: string): boolean | undefined {
  if (to !== 'battlefield') return undefined;
  const normalized = normalizeOracleText(toRaw).toLowerCase();
  return /\bface down\b/i.test(normalized) ? true : undefined;
}

function parseMoveZoneBattlefieldAttachment(to: OracleZone, toRaw: string) {
  if (to !== 'battlefield') return undefined;

  const normalized = normalizeOracleText(toRaw).trim();
  const match = normalized.match(
    /\battached to (this creature|this permanent|a creature you control|that token|the token|that creature|that land|that permanent|.+?)\s*$/i
  );
  if (!match) return undefined;

  return parseObjectSelector(String(match[1] || '').replace(/[.)]+$/g, '').trim());
}

function parseMoveZoneStep(args: {
  whatRaw: string;
  toRaw: string;
  rawClause: string;
  withMeta: WithMeta;
}): OracleEffectStep {
  const { whatRaw, toRaw, rawClause, withMeta } = args;
  const unlessPaysLifeMatch = toRaw.match(/^(.+?)\s+unless\s+(.+?)\s+pays\s+(\d+)\s+life$/i);
  const baseToRaw = unlessPaysLifeMatch ? String(unlessPaysLifeMatch[1] || '').trim() : toRaw;
  const trailingConditionMatch = baseToRaw.match(/^(.+?)\s+if\s+(.+)$/i);
  const effectiveToRaw =
    trailingConditionMatch && inferZoneFromDestinationPrefix(String(trailingConditionMatch[1] || '').trim()) !== 'unknown'
      ? String(trailingConditionMatch[1] || '').trim()
      : baseToRaw;
  const trailingConditionRaw =
    trailingConditionMatch && effectiveToRaw !== baseToRaw ? String(trailingConditionMatch[2] || '').trim() : '';
  const normalizedWhatRaw = (() => {
    const normalized = normalizeOracleText(whatRaw).trim();
    if (/^this card from your graveyard$/i.test(normalized)) return 'this card';
    if (/^it from your graveyard$/i.test(normalized)) return 'it';
    return whatRaw;
  })();
  const what = parseObjectSelector(normalizedWhatRaw);
  const to = inferZoneFromDestination(effectiveToRaw);
  const battlefieldController = parseBattlefieldController(to, effectiveToRaw);
  const battlefieldAttachedTo = parseMoveZoneBattlefieldAttachment(to, effectiveToRaw);
  const entersTapped =
    to === 'battlefield' && !/\buntapped\b/i.test(effectiveToRaw) && /\btapped\b/i.test(effectiveToRaw) ? true : undefined;
  const entersTransformed =
    to === 'battlefield' && oracleTextInstructsEnterTransformedOrConverted(`${rawClause} ${effectiveToRaw}`) ? true : undefined;
  const entersFaceDown = parseMoveZoneEntersFaceDown(to, effectiveToRaw);
  const withCounters = parseMoveZoneBattlefieldCounters(to, effectiveToRaw)
    ?? parseMoveZoneBattlefieldCounters(to, rawClause);
  let moveStep: OracleEffectStep = withMeta({
    kind: 'move_zone',
    what,
    to,
    toRaw: effectiveToRaw,
    battlefieldController,
    battlefieldAttachedTo,
    entersTapped,
    entersTransformed,
    entersFaceDown,
    withCounters,
    raw: rawClause,
  });
  if (trailingConditionRaw) {
    moveStep = withMeta({
      kind: 'conditional',
      condition: { kind: 'if', raw: trailingConditionRaw },
      steps: [moveStep],
      raw: rawClause,
    });
  }

  if (!unlessPaysLifeMatch) return moveStep;

  return withMeta({
    kind: 'unless_pays_life',
    who: parsePlayerSelector(String(unlessPaysLifeMatch[2] || '').trim()),
    amount: parseInt(String(unlessPaysLifeMatch[3] || '0'), 10) || 0,
    steps: [moveStep],
    raw: rawClause,
  });
}

export function tryParseZoneAndRemovalClause(args: {
  clause: string;
  rawClause: string;
  withMeta: WithMeta;
}): OracleEffectStep | null {
  const { clause, rawClause, withMeta } = args;

  const controllerExilesWithDelay = clause.match(
    /^(?:target|that) spell(?:'|’)s controller exiles it with (x|\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten) delay counters? on it$/i,
  );
  if (controllerExilesWithDelay) {
    const qty = parseQuantity(String(controllerExilesWithDelay[1] || '').trim());
    const withCounters = qty.kind === 'number' && qty.value > 0 ? { delay: qty.value } : undefined;
    return withMeta({
      kind: 'move_zone',
      what: parseObjectSelector('it'),
      to: 'exile',
      toRaw: 'exile',
      ...(withCounters ? { withCounters } : {}),
      raw: rawClause,
    });
  }

  const forEachOpponentReturnMatch = clause.match(/^for\s+each\s+opponent,\s+return\s+(.+?)\s+to\s+(.+)$/i);
  if (forEachOpponentReturnMatch) {
    return parseMoveZoneStep({
      whatRaw: String(forEachOpponentReturnMatch[1] || '').trim(),
      toRaw: String(forEachOpponentReturnMatch[2] || '').trim(),
      rawClause,
      withMeta,
    });
  }

  const forEachOpponentPutMatch = clause.match(/^for\s+each\s+opponent,\s+put\s+(.+?)\s+onto\s+(.+)$/i);
  if (forEachOpponentPutMatch) {
    const whatRaw = String(forEachOpponentPutMatch[1] || '')
      .trim()
      .replace(/\bfrom that player's graveyard\b/i, "from each opponent's graveyard");
    return parseMoveZoneStep({
      whatRaw,
      toRaw: String(forEachOpponentPutMatch[2] || '').trim(),
      rawClause,
      withMeta,
    });
  }

  const forEachOpponentExileMatch = clause.match(/^for\s+each\s+opponent,\s+exile\s+(.+)$/i);
  if (forEachOpponentExileMatch) {
    return withMeta({
      kind: 'exile',
      target: parseObjectSelector(String(forEachOpponentExileMatch[1] || '').trim()),
      raw: rawClause,
    });
  }

  const counterUnlessPays = tryParseCounterUnlessPaysClause({ clause, rawClause, withMeta });
  if (counterUnlessPays) {
    return counterUnlessPays;
  }

  const destroyIfItsStat = tryParseTargetActionIfItsStatClause({ clause, rawClause, withMeta });
  if (destroyIfItsStat) {
    return destroyIfItsStat;
  }

  const destroyMatch = clause.match(/^destroy\s+(.+)$/i);
  if (destroyMatch) {
    return withMeta({ kind: 'destroy', target: parseObjectSelector(destroyMatch[1]), raw: rawClause });
  }

  const anyPlayerMayCompound = tryParseAnyPlayerMayCompoundClause(clause);
  if (anyPlayerMayCompound) {
    return withMeta(anyPlayerMayCompound as any);
  }

  const counterSelfUnlessSacrificeMatch = clause.match(
    /^counter\s+(it|this spell)\s+unless\s+(you|its controller)\s+sacrifices?\s+(.+)$/i
  );
  if (counterSelfUnlessSacrificeMatch) {
    const whoText = String(counterSelfUnlessSacrificeMatch[2] || 'you').trim();
    const whatText = String(counterSelfUnlessSacrificeMatch[3] || '').trim().replace(/\.$/, '');
    return withMeta({
      kind: 'unless_sacrifices',
      who: parsePlayerSelector(whoText),
      what: { kind: 'raw', text: whatText },
      steps: [
        withMeta({
          kind: 'counter_spell',
          target: parseObjectSelector(String(counterSelfUnlessSacrificeMatch[1] || 'this spell').trim()),
          raw: rawClause,
        }),
      ],
      raw: rawClause,
    });
  }

  const counterUnlessDiscardMatch = clause.match(/^counter\s+(.+?)\s+unless\s+its\s+controller\s+discards?\s+(?:a|an|one|\d+|[a-z]+)\s+cards?$/i);
  if (counterUnlessDiscardMatch && /\b(?:spell|ability|abilities)\b/i.test(String(counterUnlessDiscardMatch[1] || ''))) {
    return withMeta({
      kind: 'counter_spell',
      target: parseObjectSelector(String(counterUnlessDiscardMatch[1] || '').trim()),
      raw: rawClause,
    });
  }

  const counterUpToStackObjectsMatch = clause.match(
    /^counter\s+(up to\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+target\s+.+)$/i
  );
  if (counterUpToStackObjectsMatch && /\b(?:spell|spells|ability|abilities)\b/i.test(String(counterUpToStackObjectsMatch[1] || ''))) {
    return withMeta({
      kind: 'counter_spell',
      target: parseObjectSelector(String(counterUpToStackObjectsMatch[1] || '').trim()),
      raw: rawClause,
    });
  }

  const counterEachSpellYouDontControlMatch = clause.match(
    /^counter\s+each\s+spell\s+you\s+(?:don't|do\s+not)\s+control$/i,
  );
  if (counterEachSpellYouDontControlMatch) {
    return withMeta({
      kind: 'counter_spell',
      target: parseObjectSelector("each spell you don't control"),
      raw: rawClause,
    });
  }

  const counterTargetedStackObjectMatch = clause.match(/^counter\s+(target\s+.+)$/i);
  if (counterTargetedStackObjectMatch && /\b(?:spell|spells|ability|abilities)\b/i.test(String(counterTargetedStackObjectMatch[1] || ''))) {
    return withMeta({
      kind: 'counter_spell',
      target: parseObjectSelector(String(counterTargetedStackObjectMatch[1] || '').trim()),
      raw: rawClause,
    });
  }

  const counterContextualStackObjectMatch = clause.match(/^counter\s+(that\s+(?:spell\s+or\s+ability|spell|ability)|the\s+spell|it)$/i);
  if (counterContextualStackObjectMatch) {
    return withMeta({
      kind: 'counter_spell',
      target: parseObjectSelector(String(counterContextualStackObjectMatch[1] || '').trim()),
      raw: rawClause,
    });
  }

  const exileOtherSpellsAndCounterAbilitiesMatch = clause.match(
    /^exile\s+all\s+other\s+spells\s+and\s+counter\s+all\s+abilities$/i,
  );
  if (exileOtherSpellsAndCounterAbilitiesMatch) {
    return withMeta({
      kind: 'counter_spell',
      target: parseObjectSelector('all other spells and all abilities'),
      raw: rawClause,
    });
  }

  const counterAllOtherSpellsMatch = clause.match(/^counter\s+all\s+other\s+spells$/i);
  if (counterAllOtherSpellsMatch) {
    return withMeta({
      kind: 'counter_spell',
      target: parseObjectSelector('all other spells'),
      raw: rawClause,
    });
  }

  const exileAllOtherSpellsMatch = clause.match(/^exile\s+all\s+other\s+spells$/i);
  if (exileAllOtherSpellsMatch) {
    return withMeta({
      kind: 'counter_spell',
      target: parseObjectSelector('all other spells'),
      raw: rawClause,
    });
  }

  const counterAllAbilitiesMatch = clause.match(/^counter\s+all\s+abilities$/i);
  if (counterAllAbilitiesMatch) {
    return withMeta({
      kind: 'counter_spell',
      target: parseObjectSelector('all abilities'),
      raw: rawClause,
    });
  }

  const exileFromMatch = clause.match(/^exile\s+(.+?)\s+from\s+(.+)$/i);
  if (exileFromMatch) {
    const whatRaw = `${String(exileFromMatch[1] || '').trim()} from ${String(exileFromMatch[2] || '').trim()}`.trim();
    return withMeta({ kind: 'move_zone', what: parseObjectSelector(whatRaw), to: 'exile', toRaw: 'exile', raw: rawClause });
  }

  const subjectExilesFromHandMatch = clause.match(
    /^(target player|target opponent|that player|that opponent|an opponent|each player|each opponent)\s+exiles?\s+(.+?)\s+from\s+(?:their|his or her|your)\s+hand$/i
  );
  if (subjectExilesFromHandMatch) {
    const subject = String(subjectExilesFromHandMatch[1] || '').trim().toLowerCase();
    const ownerText = zoneOwnerForExilingSubject(subject);
    return withMeta({
      kind: 'move_zone',
      what: parseObjectSelector(`${String(subjectExilesFromHandMatch[2] || '').trim()} from ${ownerText} hand`),
      to: 'exile',
      toRaw: 'exile',
      raw: rawClause,
    });
  }

  const subjectExilesFromGraveyardMatch = clause.match(
    /^(target player|target opponent|that player|that opponent|an opponent|each player|each opponent)\s+exiles?\s+(.+?)\s+from\s+(?:their|his or her|your)\s+graveyard$/i
  );
  if (subjectExilesFromGraveyardMatch) {
    const subject = String(subjectExilesFromGraveyardMatch[1] || '').trim().toLowerCase();
    const ownerText = zoneOwnerForExilingSubject(subject);
    return withMeta({
      kind: 'move_zone',
      what: parseObjectSelector(`${String(subjectExilesFromGraveyardMatch[2] || '').trim()} from ${ownerText} graveyard`),
      to: 'exile',
      toRaw: 'exile',
      raw: rawClause,
    });
  }

  const chooseFromGraveyardOrHandAndExileMatch = clause.match(
    /^you\s+choose\s+(.+?)\s+from\s+that\s+player(?:'|’)?s\s+graveyard\s+or\s+hand\s+and\s+exile\s+it$/i
  );
  if (chooseFromGraveyardOrHandAndExileMatch) {
    return withMeta({
      kind: 'move_zone',
      what: parseObjectSelector(`${String(chooseFromGraveyardOrHandAndExileMatch[1] || '').trim()} from that player's graveyard or hand`),
      to: 'exile',
      toRaw: 'exile',
      raw: rawClause,
    });
  }

  const insteadExileMatch = clause.match(/^instead\s+exile\s+(.+)$/i);
  if (insteadExileMatch) {
    return withMeta({ kind: 'exile', target: parseObjectSelector(insteadExileMatch[1]), raw: rawClause });
  }

  const possessiveLibraryTopExileMatch = clause.match(
    /^exile\s+the\s+top\s+card\s+of\s+((?:your|target\s+player(?:'|')?s|target\s+opponent(?:'|')?s|its\s+(?:controller|owner)(?:'|')?s))\s+library$/i,
  );
  if (possessiveLibraryTopExileMatch) {
    const libraryRef = String(possessiveLibraryTopExileMatch[1] || '').trim();
    return withMeta({
      kind: 'move_zone',
      what: parseObjectSelector(`the top card of ${libraryRef} library`),
      to: 'exile',
      toRaw: 'exile',
      raw: rawClause,
    });
  }

  // Current-template shortening of "exile all cards from target player's graveyard"
  // (Bojuka Bog). Generic `exile <object>` would emit kind:exile and skip at runtime.
  const exilePossessiveGraveyardMatch = clause.match(
    /^(?:otherwise,\s*)?exile\s+((?:target\s+player's|target\s+opponent's|that\s+player's|that\s+opponent's|each\s+player's|each\s+opponent's|all)\s+graveyards?)$/i,
  );
  if (exilePossessiveGraveyardMatch) {
    const ownerGraveyard = String(exilePossessiveGraveyardMatch[1] || '').trim();
    const whatRaw = /^all\s+graveyards?$/i.test(ownerGraveyard)
      ? 'all cards from all graveyards'
      : `all cards from ${ownerGraveyard}`;
    return withMeta({
      kind: 'move_zone',
      what: parseObjectSelector(whatRaw),
      to: 'exile',
      toRaw: 'exile',
      raw: rawClause,
    });
  }

  // "exile it instead of putting it into its owner's graveyard" is that card, not a battlefield target.
  if (/^exile\s+it\s+instead\s+of\s+putting\s+it\s+into\b/i.test(clause)) {
    return withMeta({ kind: 'exile', target: parseObjectSelector('it'), raw: rawClause });
  }

  const exileMatch = clause.match(/^(?:otherwise,\s*)?exile\s+(.+)$/i);
  if (exileMatch) {
    return withMeta({ kind: 'exile', target: parseObjectSelector(exileMatch[1]), raw: rawClause });
  }

  const enchantedControllerSacrificeMatch = clause.match(/^enchanted\s+[a-z0-9 -]+(?:'s)?\s+controller\s+sacrifices?\s+(.+)$/i);
  if (enchantedControllerSacrificeMatch) {
    const parsedObject = splitSacrificeObjectAndCondition(String(enchantedControllerSacrificeMatch[1] || '').trim());
    return withMeta({
      kind: 'sacrifice',
      who: { kind: 'target_player' },
      what: parseObjectSelector(parsedObject.objectText),
      ...(parsedObject.condition ? { condition: parsedObject.condition } : {}),
      raw: rawClause,
    });
  }

  const sacrificeMatch = clause.match(
    /^(?:(you|each player|each opponent|each of those opponents|target player|target opponent|that player|that opponent|defending player|the defending player|he or she|they|its controller|its owner|that [a-z0-9][a-z0-9 -]*['’]s (?:controller|owner))\s+)?sacrifices?\s+(.+)$/i
  );
  if (sacrificeMatch) {
    const parsedObject = splitSacrificeObjectAndCondition(String(sacrificeMatch[2] || '').trim());
    return withMeta({
      kind: 'sacrifice',
      who: parsePlayerSelector(sacrificeMatch[1]),
      what: parseObjectSelector(parsedObject.objectText),
      ...(parsedObject.condition ? { condition: parsedObject.condition } : {}),
      raw: rawClause,
    });
  }

  const sacrificeDefaultMatch = clause.match(/^sacrifice\s+(.+)$/i);
  if (sacrificeDefaultMatch) {
    const parsedObject = splitSacrificeObjectAndCondition(String(sacrificeDefaultMatch[1] || '').trim());
    return withMeta({
      kind: 'sacrifice',
      who: { kind: 'you' },
      what: parseObjectSelector(parsedObject.objectText),
      ...(parsedObject.condition ? { condition: parsedObject.condition } : {}),
      raw: rawClause,
    });
  }

  const returnParts = splitMoveZoneReturnClause(clause);
  if (returnParts) {
    return parseMoveZoneStep({
      whatRaw: returnParts.whatRaw,
      toRaw: returnParts.toRaw,
      rawClause,
      withMeta,
    });
  }

  const putOntoParts = splitMoveZonePutOntoBattlefieldClause(clause);
  if (putOntoParts) {
    return parseMoveZoneStep({
      whatRaw: putOntoParts.whatRaw,
      toRaw: putOntoParts.toRaw,
      rawClause,
      withMeta,
    });
  }

  {
    const addToHandMatch = clause.match(/^add\s+(it|that card|the exiled card|them|those cards)\s+to\s+your\s+hand$/i);
    if (addToHandMatch) {
      return parseMoveZoneStep({
        whatRaw: String(addToHandMatch[1] || '').trim(),
        toRaw: 'your hand',
        rawClause,
        withMeta,
      });
    }
  }

  {
    const subjectReturnMatch = clause.match(
      /^(that player|that opponent|he or she|they)\s+returns?\s+(.+?)\s+from\s+(their|his or her)\s+graveyard\s+to\s+(.+)$/i
    );
    if (subjectReturnMatch) {
      const subjectSelector = parsePlayerSelector(String(subjectReturnMatch[1] || '').trim());
      if (subjectSelector.kind === 'target_player' || subjectSelector.kind === 'target_opponent') {
        const ownerPrefix = subjectSelector.kind === 'target_opponent' ? "target opponent's" : "target player's";
        return parseMoveZoneStep({
          whatRaw: `${String(subjectReturnMatch[2] || '').trim()} from ${ownerPrefix} graveyard`,
          toRaw: String(subjectReturnMatch[4] || '').trim(),
          rawClause,
          withMeta,
        });
      }
    }
  }

  {
    const subjectPutsIntoHandMatch = clause.match(
      /^(that player|that opponent|target player|target opponent|they|its owner|its controller)\s+puts?\s+(it|that card|the exiled card|them|those cards)\s+into\s+(?:their|his or her|your)\s+hand$/i
    );
    if (subjectPutsIntoHandMatch) {
      const subject = String(subjectPutsIntoHandMatch[1] || '').trim();
      const destination = /opponent/i.test(subject) ? "target opponent's hand" : "target player's hand";
      return parseMoveZoneStep({
        whatRaw: String(subjectPutsIntoHandMatch[2] || '').trim(),
        toRaw: destination,
        rawClause,
        withMeta,
      });
    }
  }

  {
    const forEachAttackingCreatureOwnerLibraryChoice = clause.match(
      /^for each attacking creature, its owner puts it on their choice of the top or bottom of their library$/i
    );
    if (forEachAttackingCreatureOwnerLibraryChoice) {
      return parseMoveZoneStep({
        whatRaw: 'each attacking creature',
        toRaw: "top or bottom of its owner's library",
        rawClause,
        withMeta,
      });
    }

    const targetOwnerPutsOnLibraryMatch = clause.match(
      /^(.+?)(?:'s|'s)\s+owner\s+puts?\s+it\s+on\s+their\s+choice\s+of\s+the\s+top\s+or\s+bottom\s+of\s+their\s+library$/i
    );
    if (targetOwnerPutsOnLibraryMatch) {
      return parseMoveZoneStep({
        whatRaw: String(targetOwnerPutsOnLibraryMatch[1] || 'it').trim(),
        toRaw: "top or bottom of its owner's library",
        rawClause,
        withMeta,
      });
    }

    const ownerPutsOnLibraryMatch = clause.match(
      /^(?:(?:the\s+)?owner\s+of\s+)?(target\s+spell,\s+nonland\s+permanent,\s+or\s+card\s+in\s+a\s+graveyard|that card|it|its owner)\s+puts?\s+(it|that card|the exiled card)?\s*(?:on|onto)\s+(?:their\s+choice\s+of\s+)?the\s+(top|bottom)(?:\s+or\s+(bottom|top))?\s+of\s+(?:their|his or her|its owner's|that player's|your)\s+library$/i
    );
    if (ownerPutsOnLibraryMatch) {
      const subjectWhat = String(ownerPutsOnLibraryMatch[1] || '').trim();
      const objWhat = String(ownerPutsOnLibraryMatch[2] || '').trim();
      const placement = ownerPutsOnLibraryMatch[4]
        ? `${String(ownerPutsOnLibraryMatch[3] || '').trim()} or ${String(ownerPutsOnLibraryMatch[4] || '').trim()}`
        : String(ownerPutsOnLibraryMatch[3] || '').trim();
      return parseMoveZoneStep({
        whatRaw: /^target\s+/i.test(subjectWhat) ? subjectWhat : (objWhat || 'it'),
        toRaw: `${placement} of its owner's library`,
        rawClause,
        withMeta,
      });
    }
  }

  if (/^put that card onto the battlefield or into your hand$/i.test(clause)) {
    return parseMoveZoneStep({
      whatRaw: 'that card',
      toRaw: 'your hand',
      rawClause,
      withMeta,
    });
  }

  if (/^(?:you\s+)?puts?\s+a\s+card\s+from\s+among\s+them\s+that\s+wasn'?t\s+cast\s+this\s+way\s+into\s+your\s+hand$/i.test(clause)) {
    return parseMoveZoneStep({
      whatRaw: "a card from among them that wasn't cast this way",
      toRaw: 'your hand',
      rawClause,
      withMeta,
    });
  }

  const putIntoMatch = clause.match(/^(?:otherwise,\s*)?put\s+(.+?)\s+into\s+(.+)$/i);
  if (putIntoMatch) {
    return parseMoveZoneStep({
      whatRaw: String(putIntoMatch[1] || '').trim(),
      toRaw: String(putIntoMatch[2] || '').trim(),
      rawClause,
      withMeta,
    });
  }

  const putOnLibraryMatch = clause.match(/^put\s+(.+?)\s+on\s+(.+?library)$/i);
  if (putOnLibraryMatch) {
    return parseMoveZoneStep({
      whatRaw: String(putOnLibraryMatch[1] || '').trim(),
      toRaw: String(putOnLibraryMatch[2] || '').trim(),
      rawClause,
      withMeta,
    });
  }

  const putCardsFromHandOnLibraryMatch = clause.match(/^put\s+(.+?\s+cards?\s+from\s+your\s+hand)\s+on\s+(top\s+of\s+your\s+library)\s+in\s+any\s+order$/i);
  if (putCardsFromHandOnLibraryMatch) {
    return parseMoveZoneStep({
      whatRaw: String(putCardsFromHandOnLibraryMatch[1] || '').trim(),
      toRaw: String(putCardsFromHandOnLibraryMatch[2] || '').trim(),
      rawClause,
      withMeta,
    });
  }

  const shuffleTargetCardsFromGraveyardMatch = clause.match(
    /^(target\s+player)\s+shuffles?\s+(up\s+to\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+target\s+cards?)\s+from\s+their\s+graveyard\s+into\s+their\s+library$/i
  );
  if (shuffleTargetCardsFromGraveyardMatch) {
    return parseMoveZoneStep({
      whatRaw: `${String(shuffleTargetCardsFromGraveyardMatch[2] || '').trim()} from target player's graveyard`,
      toRaw: "target player's library",
      rawClause,
      withMeta,
    });
  }

  const ownerShufflesIntoLibraryMatch = clause.match(/^(?:its|their|his or her)\s+owner\s+shuffles?\s+(it|them|that card|those cards)\s+into\s+(?:their|his or her)\s+library$/i);
  if (ownerShufflesIntoLibraryMatch) {
    return parseMoveZoneStep({
      whatRaw: String(ownerShufflesIntoLibraryMatch[1] || 'it').trim(),
      toRaw: "its owner's library",
      rawClause,
      withMeta,
    });
  }

  const subjectOwnerShufflesIntoLibraryMatch = clause.match(/^(this\s+creature|this\s+permanent|that\s+creature|it)(?:'|’)?s\s+owner\s+shuffles?\s+(?:it|him|her|them|this\s+permanent|this\s+creature)\s+into\s+their\s+library$/i);
  if (subjectOwnerShufflesIntoLibraryMatch) {
    return parseMoveZoneStep({
      whatRaw: String(subjectOwnerShufflesIntoLibraryMatch[1] || 'it').trim(),
      toRaw: "its owner's library",
      rawClause,
      withMeta,
    });
  }

  const targetOwnerShufflesIntoLibraryMatch = clause.match(/^(target\s+.+?)(?:'|’)?s\s+owner\s+shuffles?\s+it\s+into\s+their\s+library$/i);
  if (targetOwnerShufflesIntoLibraryMatch) {
    return parseMoveZoneStep({
      whatRaw: String(targetOwnerShufflesIntoLibraryMatch[1] || 'it').trim(),
      toRaw: "its owner's library",
      rawClause,
      withMeta,
    });
  }

  const ownerOfTargetShufflesIntoLibraryMatch = clause.match(
    /^the\s+owner\s+of\s+(target\s+.+?)\s+shuffles?\s+it\s+into\s+their\s+library$/i,
  );
  if (ownerOfTargetShufflesIntoLibraryMatch) {
    return parseMoveZoneStep({
      whatRaw: String(ownerOfTargetShufflesIntoLibraryMatch[1] || 'target permanent').trim(),
      toRaw: 'their library',
      rawClause,
      withMeta,
    });
  }

  const revealAndShuffleIntoOwnerLibraryMatch = clause.match(/^reveal\s+(.+?)\s+and\s+shuffle\s+(it|them|that card|this permanent)\s+into\s+its\s+owner(?:'|’)?s\s+library$/i);
  if (revealAndShuffleIntoOwnerLibraryMatch) {
    return parseMoveZoneStep({
      whatRaw: String(revealAndShuffleIntoOwnerLibraryMatch[2] || revealAndShuffleIntoOwnerLibraryMatch[1] || 'it').trim(),
      toRaw: "its owner's library",
      rawClause,
      withMeta,
    });
  }

  const putThoseIntoGraveyardMatch = clause.match(/^(?:then\s+)?puts?\s+(those\s+cards|them)\s+into\s+(?:their|your)\s+graveyard$/i);
  if (putThoseIntoGraveyardMatch) {
    return parseMoveZoneStep({
      whatRaw: String(putThoseIntoGraveyardMatch[1] || 'those cards').trim(),
      toRaw: 'graveyard',
      rawClause,
      withMeta,
    });
  }

  const revealedThisWayRestMatch = normalizeOracleText(clause).trim().match(
    /^(?:then\s+)?put all cards revealed this way that (?:weren't|were not) put onto the battlefield (on the bottom of your library in a random order|into your graveyard)$/i
  );
  if (revealedThisWayRestMatch) {
    // Knickknack Ouphe (library bottom) / Saheeli's Directive (graveyard).
    return parseMoveZoneStep({
      whatRaw: "all cards revealed this way that weren't put onto the battlefield",
      toRaw: /graveyard$/i.test(revealedThisWayRestMatch[1]) ? 'your graveyard' : 'the bottom of your library in a random order',
      rawClause,
      withMeta,
    });
  }

  const putOntoMatch = clause.match(/^put\s+(.+?)\s+onto\s+(.+)$/i);
  if (putOntoMatch) {
    return parseMoveZoneStep({
      whatRaw: String(putOntoMatch[1] || '').trim(),
      toRaw: String(putOntoMatch[2] || '').trim(),
      rawClause,
      withMeta,
    });
  }

  const theyPutOntoBattlefieldMatch = clause.match(/^they\s+put\s+it\s+onto\s+the\s+battlefield$/i);
  if (theyPutOntoBattlefieldMatch) {
    return parseMoveZoneStep({
      whatRaw: 'it',
      toRaw: 'the battlefield',
      rawClause,
      withMeta,
    });
  }

  const shuffleIntoMatch = clause.match(/^shuffle\s+(.+?)\s+into\s+(.+)$/i);
  if (shuffleIntoMatch) {
    // "shuffle it into your library from your graveyard" names the origin after the destination.
    const originLast = String(shuffleIntoMatch[2] || '').trim().match(/^(.+?\blibrar(?:y|ies))\s+(from\s+(?:your|their|a|that player's|its owner's)\s+graveyard)\b(.*)$/i);
    return parseMoveZoneStep({
      whatRaw: String(shuffleIntoMatch[1] || '').trim() + (originLast ? ` ${originLast[2]}` : ''),
      toRaw: originLast ? `${originLast[1]}${originLast[3]}` : String(shuffleIntoMatch[2] || '').trim(),
      rawClause,
      withMeta,
    });
  }

  return null;
}

export function splitConservativeExileFromLeadClause(args: {
  rawClause: string;
  parseEffectClauseToStep: (rawClause: string) => OracleEffectStep;
}): string[] | null {
  const normalized = normalizeOracleText(args.rawClause).trim();
  if (!normalized) return null;

  const match = normalized.match(
    /^(exile\s+.+?\s+from\s+(?:a|your|their|target player's|target opponent's)\s+graveyard)(?:\s+and|,\s*then)\s+(.+)$/i
  );
  if (match) {
    const left = String(match[1] || '').trim();
    const right = String(match[2] || '').trim();
    if (!left || !right) return null;

    const parsedLeft = args.parseEffectClauseToStep(left);
    if (
      !parsedLeft ||
      parsedLeft.kind !== 'move_zone' ||
      parsedLeft.to !== 'exile'
    ) {
      return null;
    }

    const parsedRight = args.parseEffectClauseToStep(right);
    if (!parsedRight || parsedRight.kind === 'unknown') return null;

    return [left, right];
  }

  const mixedTargetMatch = normalized.match(
    /^(exile\s+.+?)\s+and\s+((?:up to one\s+)?target\s+.+?\s+from\s+a\s+graveyard)$/i
  );
  if (!mixedTargetMatch) return null;

  const left = String(mixedTargetMatch[1] || '').trim();
  const right = `exile ${String(mixedTargetMatch[2] || '').trim()}`.trim();
  if (!left || !right) return null;

  const parsedLeft = args.parseEffectClauseToStep(left);
  const parsedRight = args.parseEffectClauseToStep(right);
  if (!parsedLeft || !parsedRight || parsedLeft.kind === 'unknown' || parsedRight.kind === 'unknown') {
    return null;
  }

  return [left, right];
}
