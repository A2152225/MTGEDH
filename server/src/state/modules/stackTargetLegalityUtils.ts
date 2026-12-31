import type { PlayerID } from '../../../../shared/src/index.js';
import { isCreatureTypeWord, normalizeCreatureTypeWord } from '../../../../shared/src/creatureTypes.js';
import type { GameContext } from '../context.js';
import { canPermanentBeTargetedByPlayer, requiresTargeting } from '../../rules-engine/targeting.js';
import { debug } from '../../utils/debug.js';
import { TYPED_SPELL_QUALIFIER_PATTERN } from '../../rules-engine/targeting-handlers/targetingTypedCounterSpell.js';
import { shouldExileStackCardInsteadOfGraveyard } from './stack-zone-replacements.js';
import { pushCardToPlayerGraveyardWithReplacements } from './graveyardEntryUtils.js';
import { readPermanentTimestamp } from '../../../../rules-engine/src/permanentTimestamps.js';
import type { AnnouncedTarget } from '../../../../rules-engine/src/oracleIRResolutionSlots.js';
import { getStackTargetId } from './oracleIrStackAnnouncement.js';
import { persistMoveResolvedInstantOrSorceryEvent } from './stackResolveSpellZoneUtils.js';

export type StackTargetLocation = 'battlefield' | 'player' | 'stack' | 'graveyard' | 'exile' | 'hand';

export { getStackTargetId };

export function getStackTargetKind(target: any): string {
  if (!target || typeof target === 'string') return '';
  return String(target.kind || target.type || target.zone || '').trim().toLowerCase();
}

const TYPED_SPELL_TARGET_RE = new RegExp(
  '\\btarget\\s+(?:(?:non-?[a-z]+|' + TYPED_SPELL_QUALIFIER_PATTERN + '|or|and\\/or),?\\s+){0,6}spells?\\b',
);

export function inferStackTargetLocations(oracleText: string): Set<StackTargetLocation> {
  const normalized = String(oracleText || '').toLowerCase();
  const locations = new Set<StackTargetLocation>();

  if (/\bany target\b|\bdivided as you choose among [^.\n]*\btargets\b/.test(normalized)) {
    locations.add('battlefield');
    locations.add('player');
  }

  // Plural "target players" / "target opponents" (Singularity Rupture, Call the Coppercoats).
  // A trailing \b after "player" misses the s, and the leftover "target" was then treated as a
  // battlefield permanent, so every chosen player looked illegal and the spell fizzled.
  if (/\btarget\s+(?:opponents?|players?)\b/.test(normalized)) {
    locations.add('player');
  }

  if (
    TYPED_SPELL_TARGET_RE.test(normalized) ||
    /\btarget\s+(?:(?:activated|triggered|loyalty|mana|or|and\/or),?\s+){0,4}abilit(?:y|ies)\b/.test(normalized)
  ) {
    locations.add('stack');
  }

  // "Copy target instant or sorcery spell you control" — instant/sorcery are two words before spell.
  if (/\btarget\s+instant\s+or\s+sorcery\s+spell\b/.test(normalized)) {
    locations.add('stack');
  }

  // Battlefield bounce: "return target creature to its owner's hand" targets a permanent, not a hand card.
  if (
    /\breturn\s+(?:up to \w+\s+)?target\b/.test(normalized) &&
    /\bto\s+(?:its owner's|their owner's|that permanent's owner's|the)\s+(?:hand|library)\b/.test(normalized) &&
    !/\btarget\b[^.]*\b(?:from|in)\b[^.]*\b(?:graveyard|hand|exile)\b/.test(normalized)
  ) {
    locations.add('battlefield');
    return locations;
  }

  if (/\btarget\b[^.]*\b(?:from|in)\b[^.]*\bgraveyards?\b/.test(normalized)) {
    locations.add('graveyard');
  }

  // "Return those cards from your graveyard to your hand. • Target artifact card."
  // The word "target" is only on the bullet, so the same-sentence graveyard check misses it.
  if (
    /\bthose (?:cards|permanents|creatures) from [^.\n]*\bgraveyards?\b/.test(normalized)
    && /\btarget\s+[^\n.]*\bcards?\b/.test(normalized)
  ) {
    locations.add('graveyard');
  }

  if (/\btarget\b[^.]*\b(?:from|in)\b[^.]*\bexiles?\b/.test(normalized)) {
    locations.add('exile');
  }

  if (/\btarget\b[^.]*\b(?:from|in)\b[^.]*\bhands?\b/.test(normalized)) {
    locations.add('hand');
  }

  if (locations.size === 0 && /\btarget\b/.test(normalized)) {
    locations.add('battlefield');
  }

  // Modal / multi-clause spells mix recipients (Kill! Maim! Burn!: "target artifact" and
  // "target player"; Archenemy's Charm: "target creature" and "target ... cards from your
  // graveyard"). Any clause that targets a permanent keeps battlefield targets legal.
  if (!locations.has('battlefield') && hasBattlefieldPermanentTargetClause(normalized)) {
    locations.add('battlefield');
  }

  return locations;
}

const PERMANENT_TARGET_NOUN_RE =
  /\btarget\s+(?:[a-z'-]+,?\s+){0,5}?(?:creature|artifact|enchantment|land|planeswalker|permanent|battle|vehicle|equipment|aura)s?\b/;

const TARGET_NOUN_PHRASE_END_RE =
  /,|\s(?:gets?|gains?|has|have|deals?|becomes?|loses?|fights?|can't|cannot|doesn't|is|are|until|where|for each|equal to)\b/;

function targetNounPhrase(clause: string, start: number): string {
  return clause.slice(start).split(TARGET_NOUN_PHRASE_END_RE)[0];
}

/** "target spell" and "target card from a graveyard" are not battlefield permanents. */
function nounPhraseIsZoneCard(nounPhrase: string): boolean {
  return /^target\s+.*?\b(?:spells?|cards?)\b/.test(nounPhrase)
    || /\b(?:from|in)\b[^,]*\b(?:graveyard|hand|exile|library)\b/.test(nounPhrase);
}

function hasBattlefieldPermanentTargetClause(normalized: string): boolean {
  for (const clause of normalized.split(/[.\n\u2022;]+/)) {
    const match = clause.match(PERMANENT_TARGET_NOUN_RE);
    if (match && !nounPhraseIsZoneCard(targetNounPhrase(clause, match.index ?? 0))) {
      // Only the target's own noun phrase decides its zone: "target creature gets +X/+0, where X is the
      // number of creature cards in your graveyard" (Ghoul's Feast) still targets a creature on the battlefield.
      return true;
    }
    // "Destroy target Cleric" names a creature type, not the word creature. A later graveyard
    // mode must not make that battlefield target look illegal.
    const typeMatch = clause.match(/\btarget\s+((?:[a-z'-]+\s+){0,6}[a-z'-]+)/);
    if (!typeMatch || typeMatch.index == null) continue;
    const nounPhrase = targetNounPhrase(clause, typeMatch.index);
    if (nounPhraseIsZoneCard(nounPhrase)) continue;
    const words = nounPhrase.replace(/^target\s+/, '').split(/\s+/).filter(Boolean);
    if (words.some((word) => {
      const normalizedWord = normalizeCreatureTypeWord(word);
      return Boolean(normalizedWord && isCreatureTypeWord(normalizedWord));
    })) {
      return true;
    }
  }
  return false;
}

function zoneContainsCardId(state: any, zoneName: StackTargetLocation, cardId: string): boolean {
  if (!state?.zones || !cardId) return false;

  for (const playerZones of Object.values(state.zones as Record<string, any>)) {
    const zone = (playerZones as any)?.[zoneName];
    if (Array.isArray(zone) && zone.some((card: any) => String(card?.id || '') === cardId)) {
      return true;
    }
  }

  return false;
}

export function stackTargetStillLegal(
  state: any,
  controller: PlayerID,
  target: any,
  allowedLocations: Set<StackTargetLocation>,
): boolean {
  const targetId = getStackTargetId(target);
  if (!targetId) return false;

  const targetKind = getStackTargetKind(target);
  if (targetKind === 'player') {
    return Array.isArray(state?.players) && state.players.some((player: any) => String(player?.id || '') === targetId);
  }

  if (targetKind === 'stack') {
    return Array.isArray(state?.stack) && state.stack.some((stackItem: any) => String(stackItem?.id || '') === targetId);
  }

  if (targetKind === 'permanent' || targetKind === 'battlefield') {
    const permanent = Array.isArray(state?.battlefield)
      ? state.battlefield.find((entry: any) => String(entry?.id || '') === targetId)
      : undefined;
    return Boolean(permanent && canPermanentBeTargetedByPlayer(permanent, state, controller as any));
  }

  if (targetKind === 'card' || targetKind === 'graveyard' || targetKind === 'exile' || targetKind === 'hand') {
    const zoneName = (targetKind === 'card' ? String(target?.zone || '').toLowerCase() : targetKind) as StackTargetLocation;
    if (zoneName === 'graveyard' || zoneName === 'exile' || zoneName === 'hand') {
      return zoneContainsCardId(state, zoneName, targetId);
    }
  }

  if (
    allowedLocations.has('player') &&
    Array.isArray(state?.players) &&
    state.players.some((player: any) => String(player?.id || '') === targetId)
  ) {
    return true;
  }

  if (
    allowedLocations.has('stack') &&
    Array.isArray(state?.stack) &&
    state.stack.some((stackItem: any) => String(stackItem?.id || '') === targetId)
  ) {
    return true;
  }

  if (allowedLocations.has('battlefield') && Array.isArray(state?.battlefield)) {
    const permanent = state.battlefield.find((entry: any) => String(entry?.id || '') === targetId);
    if (permanent && canPermanentBeTargetedByPlayer(permanent, state, controller as any)) {
      return true;
    }
  }

  if (allowedLocations.has('graveyard') && zoneContainsCardId(state, 'graveyard', targetId)) return true;
  if (allowedLocations.has('exile') && zoneContainsCardId(state, 'exile', targetId)) return true;
  if (allowedLocations.has('hand') && zoneContainsCardId(state, 'hand', targetId)) return true;

  return false;
}

/** CR 608.2b. Undefined means this is not a targeted spell check; an empty
 * result means it had targets and none are legal. Never revalidate on resume. */
export function legalStackSpellTargets(
  state: any,
  item: any,
  effectiveCard: any,
  controller: PlayerID,
): any[] | undefined {
  if (!item?.card || item.oracleIrDeferredFinalize || item.type === 'ability' || item.type === 'triggered_ability' || item.type === 'activated_ability') {
    return undefined;
  }

  const isMutatingSpell =
    (effectiveCard as any)?.isMutating === true ||
    String(item?.alternateCostId || effectiveCard?.alternateCostId || '')
      .toLowerCase()
      .trim() === 'mutate';
  if (isMutatingSpell) return undefined;

  const targets = Array.isArray(item?.targets) ? item.targets : [];
  if (targets.length === 0) return undefined;

  const oracleText = String(effectiveCard?.oracle_text || item?.card?.oracle_text || item?.description || '');
  if (!requiresTargeting(oracleText) && !/\bdivided as you choose among [^.\n]*\btargets\b/i.test(oracleText)) return undefined;

  const allowedLocations = inferStackTargetLocations(oracleText);
  if (allowedLocations.size === 0) return undefined;

  // Only infer a shared restriction for a single, unambiguous noun phrase.
  const single = (oracleText.match(/\btargets?\b/gi) ?? []).length === 1;
  const creatureOnly = single && /\btarget creatures?(?!\s+(?:or|and\/or|cards?|spells?)\b|, (?:artifacts?|planeswalkers?))\b/i.test(oracleText);
  return targets.filter((target: any, i: number) => {
    const id = getStackTargetId(target);
    const bound: AnnouncedTarget | undefined = item.oracleIrAnnouncement?.targets?.[i];
    const announced = bound?.id === id ? bound : undefined;
    const zone = announced?.zone;
    if (zone && !allowedLocations.has(zone)) return false;
    if (zone === 'battlefield' || (!zone && allowedLocations.has('battlefield'))) {
      const perm = state.battlefield?.find((p: any) => p.id === id);
      if (zone && !perm) return false;
      if (perm) {
        if (perm.phasedOut || (announced?.timestamp != null && readPermanentTimestamp(perm) !== announced.timestamp)) return false;
        if (announced?.controllerId && perm.controller !== announced.controllerId) return false;
        if (single && /\btarget \w+ you control\b/i.test(oracleText) && perm.controller !== controller) return false;
        if (single && /\btarget \w+ an opponent controls\b/i.test(oracleText) && perm.controller === controller) return false;
        const type = perm.type_line ?? perm.card?.type_line;
        if (creatureOnly && type && !/\bcreature\b/i.test(type) && !perm.isCreature && !perm.isAnimated) return false;
      }
    }
    return stackTargetStillLegal(state, controller, zone ? { id, kind: zone } : target, allowedLocations);
  });
}

export function shouldFizzleStackSpellForMissingTargets(
  state: any, item: any, effectiveCard: any, controller: PlayerID,
): boolean {
  return legalStackSpellTargets(state, item, effectiveCard, controller)?.length === 0;
}

export function moveFizzledStackSpellCard(ctx: GameContext, item: any, controller: PlayerID): void {
  const card = item?.card;
  if (!card || !controller) return;

  if (card?.ceaseOnResolution === true || card?.ceaseOnCounter === true || item?.ceaseOnResolution === true) {
    persistMoveResolvedInstantOrSorceryEvent(ctx, { controller, card, destination: 'ceased', stackItemId: item.id });
    debug(2, `[moveFizzledStackSpellCard] Fizzled copied spell ${card.name || 'unnamed'} ceased to exist`);
    return;
  }

  const zones = ctx.state.zones = ctx.state.zones || {};
  zones[controller] = zones[controller] || {
    hand: [],
    handCount: 0,
    libraryCount: ctx.libraries?.get(controller)?.length ?? 0,
    graveyard: [],
    graveyardCount: 0,
  };

  const playerZones = zones[controller] as any;
  if (shouldExileStackCardInsteadOfGraveyard(item)) {
    playerZones.exile = playerZones.exile || [];
    playerZones.exile.push({ ...card, zone: 'exile' });
    playerZones.exileCount = playerZones.exile.length;
    persistMoveResolvedInstantOrSorceryEvent(ctx, { controller, card, destination: 'exile' });
    debug(2, `[moveFizzledStackSpellCard] Fizzled graveyard-cast spell ${card.name || 'unnamed'} exiled for ${controller}`);
  } else {
    playerZones.graveyard = playerZones.graveyard || [];
    pushCardToPlayerGraveyardWithReplacements(ctx, String(controller), card, playerZones.graveyard);
    playerZones.graveyardCount = playerZones.graveyard.length;
    persistMoveResolvedInstantOrSorceryEvent(ctx, { controller, card, destination: 'graveyard' });
    debug(2, `[moveFizzledStackSpellCard] Fizzled spell ${card.name || 'unnamed'} moved to graveyard for ${controller}`);
  }
}
