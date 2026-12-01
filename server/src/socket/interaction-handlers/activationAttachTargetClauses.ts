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
import { permanentMatchesTargetTypeEntry } from "../permanentTargetTypeFilter.js";
import { canPermanentBeTargetedByPlayer } from "../../rules-engine/targeting.js";

export interface AttachTargetClause {
  phrase: string;
  entries: string[];
  controller: 'you' | 'opponent' | 'any';
}

export interface AttachTargetClauseTargets {
  clause: AttachTargetClause;
  validTargets: any[];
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
  const m = String(abilityText || '').match(/\battach target ([^.;:]+?) to (?:another )?target ([^.;:]+?)(?=[.;]|$)/i);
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
  const clauses = parseAttachTargetClauses(abilityText);
  if (!clauses) return null;
  return [
    { clause: clauses[0], validTargets: clauseTargets(game, playerId, clauses[0]) },
    { clause: clauses[1], validTargets: clauseTargets(game, playerId, clauses[1]) },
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
    targetTypes: ['permanent'],
    minTargets: 1,
    maxTargets: 1,
    mandatory: true,
    targetDescription: entry.clause.phrase,
    description: `Choose target ${entry.clause.phrase} for ${cardName}`,
  });
  return {
    ...spec,
    ...clauseSpec(clauses[0]),
    mixedChooserFollowup: { ...spec, ...clauseSpec(clauses[1]), mixedChooserSameChooser: true },
  };
}
