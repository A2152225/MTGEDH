/**
 * socket/interaction-handlers/activationSacrificeOrDiscardAlternativeCost.ts
 *
 * AM-42: activation costs of the form "<mana>, {T}, Sacrifice <permanent> or discard <card>" (Bullseye,
 * Death Dealer) and the reverse order. These used to be rejected as UNSUPPORTED_COST
 * ("discard + sacrifice costs with choices (\"or\")").
 *
 * The sacrifice-cost stage calls tryQueueSacrificeOrDiscardAlternativeCost, which offers an OPTION_CHOICE
 * between the payable alternatives (a single payable alternative is taken without a prompt). The response
 * (tryHandleSacrificeOrDiscardAlternativeCostChoice) re-runs the chosen alternative through the existing
 * sacrifice / discard cost stages with the other alternative removed from the cost text.
 *
 * Public entry symbols: parseSacrificeOrDiscardAlternativeCost, tryQueueSacrificeOrDiscardAlternativeCost,
 * tryHandleSacrificeOrDiscardAlternativeCostChoice.
 */

import { parseSacrificeCost } from "../../../../shared/src/textUtils";
import { parseWordNumber } from "../../state/utils";
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { queueCostStepAfterAbilityTargets } from "./activationCostStepAfterTargets.js";
import { broadcastGame, emitToPlayer } from "../util.js";

export type SacrificeOrDiscardAlternative = {
  prefix: string;
  sacrificeClause: string;
  discardClause: string;
  options: Array<{ kind: "sacrifice" | "discard"; label: string; cost: string }>;
};

const SAC = "sacrifice\\s+[^,]+?";
const DISC = "discard\\s+[^,]+?";

function cleanCost(text: string): string {
  return String(text || "").replace(/\s+,/g, ",").replace(/,\s*,/g, ",").replace(/^[\s,]+|[\s,]+$/g, "").replace(/\s+/g, " ");
}

function joinCost(prefix: string, clause: string): string {
  const p = cleanCost(prefix);
  return p ? p + ", " + clause.trim() : clause.trim();
}

export function parseSacrificeOrDiscardAlternativeCost(cost: string): SacrificeOrDiscardAlternative | null {
  const text = cleanCost(String(cost || ""));
  if (!/\bor\b/i.test(text)) return null;
  let prefix = "";
  let sacrificeClause = "";
  let discardClause = "";
  const sacFirst = text.match(new RegExp("^(.*?)(?:,\\s*|\\s+)(" + SAC + ")\\s+or\\s+(" + DISC + ")$", "i"))
    || text.match(new RegExp("^()(" + SAC + ")\\s+or\\s+(" + DISC + ")$", "i"));
  const discFirst = text.match(new RegExp("^(.*?)(?:,\\s*|\\s+)(" + DISC + ")\\s+or\\s+(" + SAC + ")$", "i"))
    || text.match(new RegExp("^()(" + DISC + ")\\s+or\\s+(" + SAC + ")$", "i"));
  if (sacFirst) {
    prefix = sacFirst[1]; sacrificeClause = sacFirst[2]; discardClause = sacFirst[3];
  } else if (discFirst) {
    prefix = discFirst[1]; discardClause = discFirst[2]; sacrificeClause = discFirst[3];
  } else {
    return null;
  }
  // The shared part may only hold mana symbols, {T}/{Q} and "Pay N life".
  const prefixRest = prefix.replace(/\{[^}]+\}/g, " ").replace(/\bpay\s+\w+\s+life\b/gi, " ").replace(/[\s,]+/g, " ").trim();
  if (prefixRest.length > 0) return null;
  if (/\bsacrifice\s+(?:~|this\b)/i.test(sacrificeClause)) return null;
  const sacrificeCost = joinCost(prefix, sacrificeClause);
  const discardCost = joinCost(prefix, discardClause);
  return {
    prefix,
    sacrificeClause,
    discardClause,
    options: [
      { kind: "sacrifice", label: sacrificeClause.trim(), cost: sacrificeCost },
      { kind: "discard", label: discardClause.trim(), cost: discardCost },
    ],
  };
}

function sacrificeOptionPayable(game: any, playerId: string, permanentId: string, clause: string): boolean {
  const info: any = parseSacrificeCost(clause);
  if (!info?.requiresSacrifice || !info?.sacrificeType || info.sacrificeType === "self") return false;
  const count = Number(info.sacrificeCount || 1);
  const battlefield: any[] = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  const eligible = battlefield.filter((p: any) => {
    if (!p || String(p.controller || "") !== String(playerId)) return false;
    if (info.mustBeOther && String(p.id) === String(permanentId)) return false;
    const tl = String(p.card?.type_line || "").toLowerCase();
    switch (String(info.sacrificeType)) {
      case "creature": return tl.includes("creature");
      case "artifact": return tl.includes("artifact");
      case "enchantment": return tl.includes("enchantment");
      case "land": return tl.includes("land");
      case "nonland_permanent": return !tl.includes("land");
      case "permanent": return true;
      case "artifact_or_creature": return tl.includes("artifact") || tl.includes("creature");
      default: return false;
    }
  });
  return eligible.length >= count;
}

function discardOptionPayable(game: any, playerId: string, clause: string): boolean {
  const hand: any[] = Array.isArray(game?.state?.zones?.[playerId]?.hand) ? game.state.zones[playerId].hand : [];
  const m = clause.match(/\bdiscard\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:(creature|artifact|enchantment|land|instant|sorcery|planeswalker|nonland|noncreature)\s+)?cards?\b/i);
  if (!m) return false;
  const count = parseWordNumber(String(m[1] || "").toLowerCase(), 1);
  const type = String(m[2] || "").toLowerCase();
  const eligible = hand.filter((c: any) => {
    const tl = String(c?.type_line || "").toLowerCase();
    if (!type) return true;
    if (type === "nonland") return !tl.includes("land");
    if (type === "noncreature") return !tl.includes("creature");
    return tl.includes(type);
  });
  return eligible.length >= count;
}

type StageArgs = {
  manaCost: string | undefined;
  abilityText: string;
  requiresTap: boolean;
  abilityConditionText: string;
  selectedAbilityFullText: string;
  selectedAbilityOracleLine: string;
  buildActivatedAbilityOracleTextForStack: (params: any) => string;
  sacrificeType: any;
  sacrificeSubtype: any;
};

async function runChosenAlternative(kind: "sacrifice" | "discard", ctx: any, chosenCost: string, stage: StageArgs): Promise<void> {
  if (kind === "sacrifice") {
    const info: any = parseSacrificeCost(chosenCost);
    const { tryHandleActivateSacrificeCostPrompt } = await import("./interactionActivateSacrificeCostPrompt.js");
    await tryHandleActivateSacrificeCostPrompt(
      ctx, chosenCost, stage.abilityText, stage.requiresTap, stage.abilityConditionText,
      stage.selectedAbilityFullText, stage.selectedAbilityOracleLine,
      info?.sacrificeType || stage.sacrificeType, info?.creatureSubtype || stage.sacrificeSubtype,
      stage.buildActivatedAbilityOracleTextForStack,
    );
    return;
  }
  const { tryHandleActivateCostPromptDiscard } = await import("./interactionActivateCostPromptDiscard.js");
  const handled = await tryHandleActivateCostPromptDiscard(
    ctx, chosenCost, stage.abilityText, stage.requiresTap, stage.abilityConditionText, "",
    stage.buildActivatedAbilityOracleTextForStack, stage.selectedAbilityFullText, stage.selectedAbilityOracleLine,
  );
  if (!handled) ctx.socket.emit("error", { code: "UNSUPPORTED_COST", message: "Cannot pay that cost (" + chosenCost + ")." });
}

/** Sacrifice-cost stage entry. Returns true when the cost is "sacrifice ... or discard ..." and was handled. */
export async function tryQueueSacrificeOrDiscardAlternativeCost(ctx: any, stage: StageArgs): Promise<boolean> {
  const parsed = parseSacrificeOrDiscardAlternativeCost(String(stage.manaCost || ""));
  if (!parsed) return false;
  const { io, socket, game, gameId, pid, permanentId, abilityId, permanent, card, cardName } = ctx;
  const payable = parsed.options.filter((o) => o.kind === "sacrifice"
    ? sacrificeOptionPayable(game, String(pid), String(permanentId), parsed.sacrificeClause)
    : discardOptionPayable(game, String(pid), parsed.discardClause));
  if (payable.length === 0) {
    socket.emit("error", { code: "CANNOT_PAY_COST", message: "Cannot activate " + cardName + ": you can't pay either cost (" + parsed.sacrificeClause + " or " + parsed.discardClause + ")." });
    return true;
  }
  if (payable.length === 1) {
    await runChosenAlternative(payable[0].kind, ctx, payable[0].cost, stage);
    return true;
  }
  const queued = queueCostStepAfterAbilityTargets(
    { gameId, game, pid: String(pid), permanent, cardName, abilityText: stage.abilityText },
    {
      type: ResolutionStepType.OPTION_CHOICE,
      playerId: pid,
      sourceId: permanentId,
      sourceName: cardName,
      sourceImage: card?.image_uris?.small || card?.image_uris?.normal,
      description: "Choose how to pay for " + cardName + "'s ability.",
      mandatory: false,
      options: payable.map((o, i) => ({ id: "alt_" + i, label: o.label.charAt(0).toUpperCase() + o.label.slice(1) })),
      minSelections: 1,
      maxSelections: 1,
      sacrificeOrDiscardAlternativeCostChoice: true,
      alternativeCostOptions: payable,
      alternativeCostStage: {
        gameId,
        permanentId,
        abilityId,
        abilityText: stage.abilityText,
        requiresTap: stage.requiresTap,
        abilityConditionText: stage.abilityConditionText,
        selectedAbilityFullText: stage.selectedAbilityFullText,
        selectedAbilityOracleLine: stage.selectedAbilityOracleLine,
        sacrificeType: stage.sacrificeType,
        sacrificeSubtype: stage.sacrificeSubtype,
        selectedXValue: ctx.selectedXValue,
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

function selectedId(sel: any): string {
  if (Array.isArray(sel)) return selectedId(sel[0]);
  if (sel && typeof sel === "object") return String(sel.id ?? "");
  return String(sel ?? "");
}

function socketForPlayer(io: any, playerId: string, gameId: string): any {
  const sockets = io?.sockets?.sockets;
  if (sockets && typeof sockets.values === "function") {
    for (const s of sockets.values()) {
      if (String(s?.data?.playerId || "") === String(playerId)) return s;
    }
  }
  return { data: { playerId, gameId }, emit: (event: string, payload: any) => emitToPlayer(io, playerId as any, event, payload), on: () => {} };
}

/** OPTION_CHOICE response for the alternative cost prompt. */
export async function tryHandleSacrificeOrDiscardAlternativeCostChoice(io: any, game: any, gameId: string, step: any, response: any): Promise<boolean> {
  if (step?.sacrificeOrDiscardAlternativeCostChoice !== true) return false;
  const options: Array<{ kind: "sacrifice" | "discard"; cost: string }> = Array.isArray(step.alternativeCostOptions) ? step.alternativeCostOptions : [];
  const id = selectedId(response?.selections);
  const index = /^alt_\d+$/.test(id) ? Number(id.slice(4)) : options.findIndex((o: any) => o.label === id);
  const chosen = options[index];
  const saved = step.alternativeCostStage || {};
  const playerId = String(step.playerId || response?.playerId || "");
  if (!chosen) {
    if (!response?.cancelled) emitToPlayer(io, playerId as any, "error", { code: "INVALID_CHOICE", message: "Choose a cost to pay." });
    return true;
  }
  const battlefield: any[] = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  const permIndex = battlefield.findIndex((p: any) => p && String(p.id) === String(saved.permanentId || step.sourceId));
  const permanent = permIndex >= 0 ? battlefield[permIndex] : null;
  if (!permanent) {
    emitToPlayer(io, playerId as any, "error", { code: "PERMANENT_NOT_FOUND", message: "Permanent no longer on battlefield" });
    return true;
  }
  const card = permanent.card || {};
  const socket = socketForPlayer(io, playerId, gameId);
  const preselected = Array.isArray(step.preselectedAbilityTargets) ? step.preselectedAbilityTargets : undefined;
  const ctx: any = {
    io,
    socket,
    game,
    gameId,
    pid: playerId,
    permanentId: String(permanent.id),
    abilityId: String(saved.abilityId || ""),
    selectedXValue: typeof saved.selectedXValue === "number" ? saved.selectedXValue : undefined,
    splitSecondLockActive: false,
    battlefield,
    permIndex,
    permanent,
    card,
    cardName: String(card?.name || step.sourceName || "Ability"),
    oracleText: String(card?.oracle_text || ""),
    typeLine: String(card?.type_line || ""),
    scopedAbilityText: String(saved.abilityText || ""),
    scopedAbilityFullText: String(saved.selectedAbilityFullText || ""),
    isGenericActivatedAbilityId: true,
  };
  const buildText = (params: any) => {
    const cost = String(params?.manaCost || chosen.cost || "").trim();
    const effect = String(params?.abilityText || saved.abilityText || "").trim();
    return cost ? cost + ": " + effect : effect;
  };
  // Targets chosen before the cost prompt ride on the follow-up cost step.
  const before = new Set((ResolutionQueueManager.getQueue(gameId)?.steps || []).map((s: any) => String(s?.id || "")));
  await runChosenAlternative(chosen.kind, ctx, chosen.cost, {
    manaCost: chosen.cost,
    abilityText: String(saved.abilityText || ""),
    requiresTap: Boolean(saved.requiresTap),
    abilityConditionText: String(saved.abilityConditionText || ""),
    selectedAbilityFullText: String(saved.selectedAbilityFullText || ""),
    selectedAbilityOracleLine: String(saved.selectedAbilityOracleLine || ""),
    buildActivatedAbilityOracleTextForStack: buildText,
    sacrificeType: saved.sacrificeType,
    sacrificeSubtype: saved.sacrificeSubtype,
  });
  if (preselected) {
    for (const s of (ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[]) {
      if (before.has(String(s?.id || "")) || String(s?.permanentId || s?.sourceId || "") !== String(permanent.id)) continue;
      // The targets were already chosen before this prompt: skip a repeated target prompt.
      if (s.preCostAbilityTargetSelection === true && s.deferredCostStep) {
        const costStep = { ...s.deferredCostStep, preselectedAbilityTargets: preselected };
        const queue: any = ResolutionQueueManager.getQueue(gameId);
        if (queue && Array.isArray(queue.steps)) queue.steps = queue.steps.filter((q: any) => String(q?.id || "") !== String(s.id));
        ResolutionQueueManager.addStep(gameId, costStep as any);
        continue;
      }
      if (!Array.isArray(s.preselectedAbilityTargets)) s.preselectedAbilityTargets = preselected;
      if (s.deferredCostStep && !Array.isArray(s.deferredCostStep.preselectedAbilityTargets)) s.deferredCostStep.preselectedAbilityTargets = preselected;
    }
  }
  return true;
}
