/**
 * socket/interaction-handlers/activationCompoundSacrificeGraveyardExileCost.ts
 *
 * AM-42: activation costs that both sacrifice permanents and exile cards from the graveyard, e.g.
 * Tawnos, Solemn Survivor "{1}{W}{U}{B}, {T}, Sacrifice two artifact tokens, Exile an artifact or creature
 * card from your graveyard: ...". The sacrifice-cost stage used to reject these as UNSUPPORTED_COST
 * ("sacrifice cost with additional non-mana components").
 *
 * Flow (CR 601.2b / 602.2b, targets first): the sacrifice-cost stage calls
 * tryQueueSacrificePlusGraveyardExileCost, which queues the exile-from-graveyard cost step (with the mana
 * part and {T}); once the graveyard cards are exiled, queueSacrificeFollowUpAfterGraveyardExileCost queues
 * the sacrifice cost step with the mana already paid and {T} already done, and the sacrifice stage then
 * puts the ability on the stack.
 *
 * Public entry symbols: tryQueueSacrificePlusGraveyardExileCost, queueSacrificeFollowUpAfterGraveyardExileCost,
 * parseSacrificePlusGraveyardExileCost.
 */

import { parseSacrificeCost } from "../../../../shared/src/textUtils";
import { permanentMatchesSacrificeSubtype } from "../../state/creatureTypeNow.js";
import { parseWordNumber } from "../../state/utils";
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { queueCostStepAfterAbilityTargets } from "./activationCostStepAfterTargets.js";
import { broadcastGame, emitToPlayer } from "../util.js";

const COUNT = "(one\\s+or\\s+more|a|an|one|two|three|four|five|six|seven|eight|nine|ten|\\d+)";
const TYPE_WORD = "(?:creature|artifact|enchantment|land|instant|sorcery|planeswalker|legendary|nonland|noncreature)";
const GY_EXILE_RE = new RegExp(
  "\\bexile\\s+" + COUNT + "\\s+(?:(" + TYPE_WORD + "(?:\\s+or\\s+" + TYPE_WORD + ")?)\\s+)?cards?\\s+from\\s+your\\s+graveyard\\b",
  "i",
);

export type GraveyardExileCostClause = {
  clauseText: string;
  count: number;
  oneOrMore: boolean;
  types: string[];
};

export type SacrificePlusGraveyardExileCost = {
  exile: GraveyardExileCostClause;
  costWithoutExile: string;
  sacrificeTokensOnly: boolean;
};

function cleanCost(text: string): string {
  return String(text || "").replace(/\s+,/g, ",").replace(/,\s*,/g, ",").replace(/^[\s,]+|[\s,]+$/g, "").replace(/\s+/g, " ");
}

/** Parse "Sacrifice <permanents>, Exile <cards> from your graveyard" (either order). Null for anything else. */
export function parseSacrificePlusGraveyardExileCost(cost: string): SacrificePlusGraveyardExileCost | null {
  const text = String(cost || "");
  if (!/\bsacrifice\b/i.test(text)) return null;
  const match = text.match(GY_EXILE_RE);
  if (!match) return null;
  const withoutExile = cleanCost(text.replace(match[0], " "));
  // Only non-self sacrifices are handled here; "Sacrifice this ..." rides other stages.
  if (!/\bsacrifice\b/i.test(withoutExile) || /\bsacrifice\s+(?:~|this\b)/i.test(withoutExile)) return null;
  const leftover = withoutExile
    .replace(/\{[^}]+\}/g, " ")
    .replace(/\bsacrifice\b[^,]*/gi, " ")
    .replace(/[\s,]+/g, " ")
    .trim();
  if (leftover.length > 0) return null;
  const sacrificeInfo: any = parseSacrificeCost(withoutExile);
  if (!sacrificeInfo?.requiresSacrifice || !sacrificeInfo?.sacrificeType || sacrificeInfo.sacrificeType === "self") return null;
  const raw = String(match[1] || "").toLowerCase();
  const oneOrMore = /^one\s+or\s+more$/.test(raw);
  const types = String(match[2] || "").toLowerCase().split(/\s+or\s+/).map((t) => t.trim()).filter(Boolean);
  return {
    exile: { clauseText: match[0], count: oneOrMore ? 1 : parseWordNumber(raw, 1), oneOrMore, types },
    costWithoutExile: withoutExile,
    sacrificeTokensOnly: /\bsacrifice\b[^,]*\btokens?\b/i.test(withoutExile),
  };
}

function cardMatchesExileTypes(card: any, types: string[]): boolean {
  if (types.length === 0) return true;
  const tl = String(card?.type_line || "").toLowerCase();
  return types.some((t) => {
    if (t === "nonland") return !tl.includes("land");
    if (t === "noncreature") return !tl.includes("creature");
    return tl.includes(t);
  });
}

function isTokenPermanent(p: any): boolean {
  return p?.isToken === true || p?.card?.isToken === true;
}

/** Permanents the player could sacrifice for the sacrifice part (type / subtype / token checks). */
export function sacrificeCandidatesForCost(game: any, playerId: string, permanentId: string, parsed: SacrificePlusGraveyardExileCost): any[] {
  const info: any = parseSacrificeCost(parsed.costWithoutExile);
  const battlefield: any[] = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  return battlefield.filter((p: any) => {
    if (!p || String(p.controller || "") !== String(playerId)) return false;
    if (info.mustBeOther && String(p.id) === String(permanentId)) return false;
    if (parsed.sacrificeTokensOnly && !isTokenPermanent(p)) return false;
    const tl = String(p.card?.type_line || "").toLowerCase();
    let matches = false;
    switch (String(info.sacrificeType || "")) {
      case "creature": matches = tl.includes("creature"); break;
      case "artifact": matches = tl.includes("artifact"); break;
      case "enchantment": matches = tl.includes("enchantment"); break;
      case "land": matches = tl.includes("land"); break;
      case "nonland_permanent": matches = !tl.includes("land"); break;
      case "permanent": matches = true; break;
      case "artifact_or_creature": matches = tl.includes("artifact") || tl.includes("creature"); break;
      default: matches = false;
    }
    if (!matches) return false;
    return permanentMatchesSacrificeSubtype(p, String(info.sacrificeType || ""), info.creatureSubtype);
  });
}

/**
 * Sacrifice-cost stage entry. Returns true when the cost is a sacrifice + exile-from-graveyard compound and
 * was handled (prompt queued or error sent).
 */
export function tryQueueSacrificePlusGraveyardExileCost(args: {
  ctx: any;
  manaCost: string | undefined;
  abilityText: string;
  requiresTap: boolean;
  sacrificeType: any;
  sacrificeSubtype: any;
}): boolean {
  const { ctx, abilityText, requiresTap } = args;
  const parsed = parseSacrificePlusGraveyardExileCost(String(args.manaCost || ""));
  if (!parsed) return false;
  const { io, socket, game, gameId, pid, permanentId, abilityId, permanent, card, cardName } = ctx;
  const info: any = parseSacrificeCost(parsed.costWithoutExile);
  const sacrificeCount = Number(info.sacrificeCount || 1);

  const candidates = sacrificeCandidatesForCost(game, String(pid), String(permanentId), parsed);
  if (candidates.length < sacrificeCount) {
    socket.emit("error", {
      code: "INSUFFICIENT_SACRIFICE_TARGETS",
      message: "You don't control enough permanents to sacrifice. (Need " + sacrificeCount + ", have " + candidates.length + ")",
    });
    return true;
  }

  const graveyard: any[] = Array.isArray(game?.state?.zones?.[pid]?.graveyard) ? game.state.zones[pid].graveyard : [];
  const eligible = graveyard.filter((c: any) => c && c.id && cardMatchesExileTypes(c, parsed.exile.types));
  const typePhrase = parsed.exile.types.length ? parsed.exile.types.join(" or ") + " " : "";
  if (eligible.length < parsed.exile.count) {
    socket.emit("error", {
      code: "INSUFFICIENT_CARDS",
      message: "Need to exile " + parsed.exile.count + " " + typePhrase + "card(s) from your graveyard, but you only have " + eligible.length + ".",
    });
    return true;
  }

  const validTargets = eligible.map((c: any) => ({
    id: String(c.id),
    name: String(c?.name || "Unknown"),
    typeLine: String(c?.type_line || ""),
    manaCost: String(c?.mana_cost || ""),
    imageUrl: c?.image_uris?.small || c?.image_uris?.normal,
  }));

  const queued = queueCostStepAfterAbilityTargets(
    { gameId, game, pid: String(pid), permanent, cardName, abilityText },
    {
      type: ResolutionStepType.GRAVEYARD_SELECTION,
      playerId: pid,
      sourceId: permanentId,
      sourceName: cardName,
      sourceImage: card?.image_uris?.small || card?.image_uris?.normal,
      description: cardName + ": Exile " + (parsed.exile.oneOrMore ? "one or more" : parsed.exile.count) + " " + typePhrase + "card(s) from your graveyard to activate: " + abilityText,
      mandatory: false,
      effectId: "gy_exile_cost_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
      cardName,
      title: cardName + " - Exile from graveyard",
      targetPlayerId: String(pid),
      minTargets: parsed.exile.count,
      maxTargets: parsed.exile.oneOrMore ? validTargets.length : parsed.exile.count,
      destination: "exile",
      validTargets,
      imageUrl: card?.image_uris?.small || card?.image_uris?.normal,

      graveyardExileAbilityAsCost: true,
      permanentId,
      abilityId,
      abilityText,
      // The sacrifice clause is paid by the follow-up sacrifice step; the mana part and {T} are paid here.
      // Store a plain "exile N card(s) from your graveyard" clause (validTargets already applies the type filter)
      // so the graveyard-cost stages, which only parse single-type clauses, accept "artifact or creature".
      manaCost: cleanCost(cleanCost(String(args.manaCost || "").replace(parsed.exile.clauseText, " exile " + (parsed.exile.oneOrMore ? "one or more" : String(parsed.exile.count)) + (parsed.exile.count === 1 && !parsed.exile.oneOrMore ? " card " : " cards ") + "from your graveyard ")).replace(/\bsacrifice\b[^,]*/i, " ")),
      requiresTap,
      activatedAbilityText: String(args.manaCost || "") + ": " + abilityText,
      exileCount: parsed.exile.count,
      followUpSacrificeCost: {
        manaCost: parsed.costWithoutExile.replace(/\{[^}]+\}/g, " ").replace(/[\s,]+/g, " ").trim(),
        fullManaCost: String(args.manaCost || ""),
        sacrificeType: info.sacrificeType || args.sacrificeType,
        sacrificeSubtype: info.creatureSubtype || args.sacrificeSubtype,
        sacrificeCount,
        mustBeOther: Boolean(info.mustBeOther),
        tokensOnly: parsed.sacrificeTokensOnly,
      },
    } as any,
  );
  if (!queued) {
    socket.emit("error", { code: "NO_VALID_TARGETS", message: cardName + "'s ability has no legal target." });
    return true;
  }
  broadcastGame(io, game, gameId);
  return true;
}

/**
 * After the graveyard exile cost was paid (mana and {T} included): queue the sacrifice part.
 * Returns false when the step has no follow-up sacrifice.
 */
export function queueSacrificeFollowUpAfterGraveyardExileCost(
  io: any,
  game: any,
  gameId: string,
  stepAny: any,
  controllerId: string,
  movedCardIds: string[],
  movedCardSnapshots: any[],
): boolean {
  const follow = stepAny?.followUpSacrificeCost;
  if (!follow || typeof follow !== "object") return false;
  const permanentId = String(stepAny?.permanentId || stepAny?.sourceId || "").trim();
  const cardName = String(stepAny?.cardName || stepAny?.sourceName || "Ability");
  const abilityText = String(stepAny?.abilityText || "");
  const parsed: SacrificePlusGraveyardExileCost = {
    exile: { clauseText: "", count: 1, oneOrMore: false, types: [] },
    costWithoutExile: String(follow.manaCost || ""),
    sacrificeTokensOnly: follow.tokensOnly === true,
  };
  const candidates = sacrificeCandidatesForCost(game, controllerId, permanentId, parsed);
  const sacrificeCount = Number(follow.sacrificeCount || 1);
  if (candidates.length < sacrificeCount) {
    emitToPlayer(io, controllerId as any, "error", {
      code: "INSUFFICIENT_SACRIFICE_TARGETS",
      message: "You don't control enough permanents to sacrifice. (Need " + sacrificeCount + ", have " + candidates.length + ")",
    });
    return true;
  }
  const playerNameById = new Map<string, string>(
    (Array.isArray(game?.state?.players) ? game.state.players : []).map((p: any) => [String(p?.id || ""), String(p?.name || p?.id || "")]),
  );
  const validTargets = candidates.map((p: any) => {
    const controller = String(p?.controller || "");
    return {
      id: p.id,
      label: String(p.card?.name || "Unknown"),
      name: String(p.card?.name || "Unknown"),
      description: p.card?.type_line || "Permanent",
      imageUrl: p.card?.image_uris?.small || p.card?.image_uris?.normal,
      type: "permanent",
      typeLine: p.card?.type_line || "",
      controller: controller || undefined,
      controllerName: controller ? (playerNameById.get(controller) || controller) : undefined,
      tapped: p?.tapped === true,
      isToken: isTokenPermanent(p),
    };
  });
  const step: any = {
    type: ResolutionStepType.TARGET_SELECTION,
    playerId: controllerId,
    sourceId: permanentId,
    sourceName: cardName,
    sourceImage: stepAny?.sourceImage,
    description: cardName + ": Sacrifice " + sacrificeCount + " permanent(s) to activate: " + abilityText,
    mandatory: false,
    validTargets,
    targetTypes: ["sacrifice_cost"],
    minTargets: sacrificeCount,
    maxTargets: sacrificeCount,
    targetDescription: "permanents you control",
    sacrificeAbilityAsCost: true,
    permanentId,
    abilityId: stepAny?.abilityId,
    cardName,
    abilityText,
    manaCost: String(follow.manaCost || ""),
    requiresTap: false,
    activatedAbilityText: stepAny?.activatedAbilityText || (String(follow.fullManaCost || "") + ": " + abilityText),
    sacrificeType: follow.sacrificeType,
    sacrificeSubtype: follow.sacrificeSubtype,
    sacrificeCount,
    mustBeOther: Boolean(follow.mustBeOther),
    exiledCardIdsFromGraveyardForCost: (Array.isArray(movedCardIds) ? movedCardIds : []).map((id) => String(id)),
    exiledCardSnapshotsFromGraveyardForCost: Array.isArray(movedCardSnapshots) ? movedCardSnapshots : [],
    ...(Array.isArray(stepAny?.preselectedAbilityTargets) ? { preselectedAbilityTargets: stepAny.preselectedAbilityTargets } : null),
    ...(stepAny?.xValue !== undefined ? { xValue: stepAny.xValue } : null),
  };
  ResolutionQueueManager.addStep(gameId, step);
  broadcastGame(io, game, gameId);
  return true;
}
