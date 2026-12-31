/**
 * socket/interaction-handlers/activationAttachTargetClauses.ts
 *
 * "Attach target <A> to target <B>" activated abilities (Codsworth, Handy Helper: "Attach target
 * Aura or Equipment you control to target creature you control"). The ability has two targets
 * (CR 115.1, 602.2b): the attachment and the object it moves to. The parsed requirements only
 * describe one, so the activation asked for the creature alone and the attach did nothing.
 *
 * The controller picks the attachment first, then the destination, in printed order. The second
 * pick rides on the generic follow-up step (`mixedChooserFollowup` with `mixedChooserSameChooser`)
 * so the ability goes on the stack once with both targets and any deferred {T} cost is paid
 * after the last target is chosen.
 *
 * Public entry symbols: parseAttachTargetClauses, buildAttachTargetClauses, withAttachTargetFollowup.
 */
import { buildActivatedAbilityValidTargets } from '../resolutionActivatedAbilityTargetingUtils.js';
import { permanentMatchesTargetTypeEntry } from "../permanentTargetTypeFilter.js";
import { canPermanentBeTargetedByPlayer } from "../../rules-engine/targeting.js";
import { filterCounterMoveOrigins, parseCounterMoveTargetText } from '../counterMoveTargetClauses.js';

export interface AttachTargetClause {
  phrase: string;
  entries: string[];
  controller: 'you' | 'opponent' | 'any';
  counterMoveDestination?: { distinct: boolean; sameController: boolean; label: string };
}

export interface AttachTargetClauseTargets {
  clause: AttachTargetClause;
  validTargets: any[];
  /** Set for "deals damage equal to ... to target A and that much damage to (up to one) target B". */
  damage?: { optional: boolean };
}

const CONTROLLER_RE = /\s+(you control|you don't control|you do not control|an opponent controls)$/;

function readClause(raw: string): AttachTargetClause | null {
  const phrase = raw.trim().replace(/[\u2019]/g, "'");
  if (!phrase) return null;
  const ctl = phrase.match(CONTROLLER_RE);
  const body = ctl ? phrase.slice(0, phrase.length - ctl[0].length) : phrase;
  const entries = body.split(/,\s*(?:or\s+)?|\s+or\s+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  if (entries.length === 0 || entries.some((entry) => /\b(?:card|spell|player|opponent)s?\b/.test(entry))) return null;
  return { phrase, entries, controller: !ctl ? 'any' : ctl[1] === 'you control' ? 'you' : 'opponent' };
}

/** The two target clauses of "attach target A to target B", or null. */
export function parseAttachTargetClauses(abilityText: string): [AttachTargetClause, AttachTargetClause] | null {
  const rawText = String(abilityText || '');
  const m = rawText.match(/\battach target ([^.;:]+?) to (?:another )?target ([^.;:]+?)(?=[.;]|$)/i)
    || rawText.match(/\bmove [^.;:]*?counters? from (?:another )?target ([^.;:]+?) onto (?:another )?target ([^.;:]+?)(?=[.;]|$)/i);
  const attach = /\battach target [^.;:]+? to (?:another )?target /i.test(rawText);
  const move = attach ? null : parseCounterMoveTargetText(rawText);
  if (move && (move.distinct || move.sameController)) {
    const first = readClause(move.from);
    const second = readClause(move.to);
    if (!first || !second) return null;
    return [first, {
      ...second,
      counterMoveDestination: { distinct: move.distinct, sameController: move.sameController, label: move.toPhrase.toLowerCase() },
    }];
  }
  if (!m) return null;
  const first = readClause(m[1]);
  const second = readClause(m[2]);
  return first && second ? [first, second] : null;
}

function clauseTargets(game: any, playerId: string, clause: AttachTargetClause): any[] {
  const battlefield: any[] = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  return battlefield
    .filter((perm: any) => perm?.id && perm.card)
    .filter((perm: any) => clause.controller === 'any'
      || (clause.controller === 'you') === (String(perm.controller || '') === playerId))
    .filter((perm: any) => clause.entries.some((entry) => permanentMatchesTargetTypeEntry(perm, entry)))
    .filter((perm: any) => canPermanentBeTargetedByPlayer(perm as any, game.state as any, playerId as any))
    .map((perm: any) => ({
      id: String(perm.id),
      label: String(perm.card?.name || perm.id),
      name: String(perm.card?.name || perm.id),
      description: String(perm.card?.type_line || 'Permanent'),
      imageUrl: perm.card?.image_uris?.small || perm.card?.image_uris?.normal,
      type: 'permanent',
      controller: perm.controller,
      tapped: perm.tapped === true,
      typeLine: perm.card?.type_line,
    }));
}

/** Legal targets for each clause, or null when the ability is not "attach target A to target B". */
export function buildAttachTargetClauses(game: any, playerId: string, abilityText: string): [AttachTargetClauseTargets, AttachTargetClauseTargets] | null {
  const damage = String(abilityText || '').match(/\bdeals? damage equal to [^.]+? to target ((?:player|opponent|creature|planeswalker)(?: or (?:player|opponent|creature|planeswalker))?) and that much damage to (up to one )?target ((?:player|opponent|creature|planeswalker)(?: or (?:player|opponent|creature|planeswalker))?)\s*(?:\.|$)/i);
  if (damage) {
    const build = (phrase: string, optional: boolean): AttachTargetClauseTargets => {
      const entries = phrase.toLowerCase().split(' or ');
      const validTargets = buildActivatedAbilityValidTargets(game, playerId, { needsTargets: true, targetTypes: entries, minTargets: 1, maxTargets: 1, targetDescription: phrase } as any)
        .map((target) => ({ ...target, label: target.name }));
      return { clause: { phrase: phrase.toLowerCase(), entries, controller: 'any' }, validTargets, damage: { optional } };
    };
    return [build(damage[1], false), build(damage[3], Boolean(damage[2]))];
  }
  const clauses = parseAttachTargetClauses(abilityText);
  if (!clauses) return null;
  const origins = clauseTargets(game, playerId, clauses[0]);
  const destinations = clauseTargets(game, playerId, clauses[1]);
  const move = clauses[1].counterMoveDestination;
  const eligible = move
    ? filterCounterMoveOrigins(game, origins, destinations, {
        from: clauses[0].phrase, to: clauses[1].phrase, toPhrase: move.label,
        distinct: move.distinct, sameController: move.sameController,
      })
    : origins;
  return [
    { clause: clauses[0], validTargets: eligible },
    { clause: clauses[1], validTargets: destinations },
  ];
}

/** The first-clause target step, carrying the second clause as a same-player follow-up. */
export function withAttachTargetFollowup<T extends Record<string, any>>(
  clauses: [AttachTargetClauseTargets, AttachTargetClauseTargets] | null,
  spec: T,
): T {
  if (!clauses) return spec;
  const cardName = String(spec.cardName || spec.sourceName || 'this ability');
  const clauseSpec = (entry: AttachTargetClauseTargets) => ({
    validTargets: entry.validTargets,
    targetTypes: entry.damage ? entry.clause.entries : ['permanent'],
    minTargets: entry.damage?.optional ? 0 : 1,
    maxTargets: 1,
    mandatory: !entry.damage?.optional,
    targetDescription: entry.clause.phrase,
    description: `Choose ${entry.damage?.optional ? 'up to one ' : ''}target ${entry.clause.phrase} for ${cardName}`,
  });
  if (clauses[1].damage?.optional && clauses[1].validTargets.length === 0) return { ...spec, ...clauseSpec(clauses[0]) };
  return {
    ...spec,
    ...clauseSpec(clauses[0]),
    mixedChooserFollowup: {
      ...spec, ...clauseSpec(clauses[1]), mixedChooserSameChooser: true,
      ...(clauses[1].clause.counterMoveDestination ? {
        counterMoveDestination: clauses[1].clause.counterMoveDestination,
        targetDescription: clauses[1].clause.counterMoveDestination.label,
        description: `Choose another target ${clauses[1].clause.phrase} for ${cardName}`,
      } : {}),
    },
  };
}
