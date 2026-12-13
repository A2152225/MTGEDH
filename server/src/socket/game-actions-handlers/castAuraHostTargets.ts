/**
 * Cast-time Aura host targets (CR 303.4a, 601.2c, 115.1b): every object the Aura's whole enchant ability allows.
 *
 * Request-cast, cast-from-hand and the stack-push retarget check share this one builder, so adjective and
 * color restrictions ("Enchant nonblack creature", "Enchant tapped creature", "Enchant red or green creature",
 * "Enchant nonland permanent", "Enchant modified creature", "Enchant noncommander creature") are read in full
 * instead of the first word after "Enchant" being treated as a type-line word, and "Enchant <type> card in
 * a graveyard" offers matching graveyard cards for any card type.
 *
 * Public entry symbols: getCastAuraEnchantRestriction, buildCastAuraHostTargets, CastAuraHostTarget.
 */
import type { PlayerID } from "../../../../shared/src/index.js";
import { auraEnchantAllows } from "../../../../rules-engine/src/oracleIRExecutorAttachLegality.js";
import { canPermanentBeTargetedByPlayer, canPlayerBeTargetedByPlayer } from "../../rules-engine/targeting";
import { permanentRejectsAuraSpellTargets } from "../../rules-engine/auraSpellTargetRestriction.js";
import { permanentRejectsWallOnlyTargets, sourceCanTargetOnlyWalls } from "../../rules-engine/wallOnlyTargetRestriction.js";
import { findEnchantKeywordClause } from "../auraEnchantKeyword.js";

export type CastAuraHostTarget = {
  id: string;
  kind: string;
  name: string;
  controller?: string;
  isOpponent?: boolean;
  imageUrl?: string;
  typeLine?: string;
  zone?: string;
};

const CONTROLLER_SUFFIX = /\s+(?:you control|you don't control|you do not control|an opponent controls)$/;
const GRAVEYARD_ALT = /^(.*?)\s*\bcards?\s+in\s+(a|your|an opponent's)\s+graveyards?$/;

/** "nonblack creature" for "Enchant nonblack creature"; null when the card has no Enchant keyword line. */
export function getCastAuraEnchantRestriction(oracleText: string | null | undefined): string | null {
  const clause = findEnchantKeywordClause(String(oracleText || '').replace(/\u2019/g, "'"));
  if (!clause) return null;
  const body = clause.replace(/\([^)]*\)/g, ' ').replace(/^enchant\s+/i, '').replace(/[.;].*$/, '').replace(/[.\s]+$/, '').replace(/\s+/g, ' ').trim();
  return body ? body.toLowerCase() : null;
}

function alternativesOf(restriction: string): string[] {
  return restriction.replace(CONTROLLER_SUFFIX, '')
    .split(/,\s*(?:or\s+)?|\s+or\s+/).map((alt) => alt.trim()).filter(Boolean);
}

function graveyardOf(game: any, player: any): any[] {
  const own = Array.isArray(player?.graveyard) ? player.graveyard : [];
  const zone = Array.isArray(game.state?.zones?.[player?.id]?.graveyard) ? game.state.zones[player.id].graveyard : [];
  return own.length > 0 ? own : zone;
}

function graveyardCardMatches(card: any, words: string[]): boolean {
  const typeLine = String(card?.type_line || '').toLowerCase();
  return words.every((word) => {
    const negated = /^non-?/.test(word) && word.length > 3;
    const base = (negated ? word.replace(/^non-?/, '') : word).replace(/s$/, '');
    const has = new RegExp(`\\b${base.replace(/[^a-z'-]/g, '')}\\b`).test(typeLine);
    return negated ? !has : has;
  });
}

/** Legal hosts for an Aura spell being cast; null when the card has no Enchant keyword line. */
export function buildCastAuraHostTargets(
  game: any,
  playerId: string,
  auraCard: any,
  oracleText: string | null | undefined,
): CastAuraHostTarget[] | null {
  const restriction = getCastAuraEnchantRestriction(oracleText);
  if (!restriction) return null;
  const alternatives = alternativesOf(restriction);
  const players: any[] = game.state?.players || [];
  const out: CastAuraHostTarget[] = [];

  const wantsPlayer = alternatives.some((alt) => /^players?$/.test(alt));
  const wantsOpponent = alternatives.some((alt) => /^opponents?$/.test(alt));
  if (wantsPlayer || wantsOpponent) {
    for (const p of players) {
      if (!wantsPlayer && p.id === playerId) continue;
      if (!canPlayerBeTargetedByPlayer(p.id, game.state, playerId as PlayerID)) continue;
      out.push({ id: p.id, kind: 'player', name: p.name || p.id, isOpponent: p.id !== playerId });
    }
  }

  for (const alt of alternatives) {
    const gy = alt.match(GRAVEYARD_ALT);
    if (!gy) continue;
    const words = gy[1].split(/\s+/).filter((w) => w && w !== 'a' && w !== 'an');
    for (const p of players) {
      if (gy[2] === 'your' && p.id !== playerId) continue;
      if (gy[2] === "an opponent's" && p.id === playerId) continue;
      for (const card of graveyardOf(game, p)) {
        const id = String(card?.id || '');
        if (!id || !graveyardCardMatches(card, words) || out.some((t) => t.id === id)) continue;
        out.push({ id, kind: 'graveyard_card', name: card?.name || 'Card', controller: p.id, zone: 'graveyard', typeLine: card?.type_line });
      }
    }
  }

  const wantsPermanent = alternatives.some((alt) => !/^(?:players?|opponents?)$/.test(alt) && !GRAVEYARD_ALT.test(alt));
  if (wantsPermanent) {
    const aura = { id: auraCard?.id, controller: playerId, owner: playerId, card: { ...(auraCard || {}), oracle_text: String(oracleText || '') } };
    const wallOnly = sourceCanTargetOnlyWalls(auraCard);
    for (const p of (game.state?.battlefield || []) as any[]) {
      if (!p || !auraEnchantAllows(aura, p, { state: game.state })) continue;
      if (permanentRejectsAuraSpellTargets(p)) continue; // R22 Bartel Runeaxe
      if (wallOnly && permanentRejectsWallOnlyTargets(p)) continue; // B60 Wall of Shadows
      if (!canPermanentBeTargetedByPlayer(p, game.state, playerId as PlayerID)) continue;
      out.push({
        id: p.id,
        kind: 'permanent',
        name: p.card?.name || 'Unknown',
        controller: p.controller,
        isOpponent: p.controller !== playerId,
        imageUrl: p.card?.image_uris?.small || p.card?.image_uris?.normal,
        typeLine: p.card?.type_line,
      });
    }
  }
  return out;
}
