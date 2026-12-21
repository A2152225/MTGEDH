/**
 * socket/interaction-handlers/activationUnsupportedCostFamilies.ts
 *
 * AM-42: generic activated-ability cost families that used to be rejected as UNSUPPORTED_COST.
 *
 * - Keyword abilities written as "<Keyword> <cost> (<cost>, <real cost>: <effect>. ...)" (Transfigure) and
 *   granted graveyard keywords quoted on a permanent ("Each creature card in your graveyard has scavenge.
 *   The scavenge cost is equal to its mana cost. (Exile a creature card from your graveyard and pay its mana
 *   cost: ...)") are read as the cost inside the reminder text.
 * - "Pay N life for each <kind> counter on this <permanent>" (Tornado) becomes "Pay M life" with M computed
 *   from the source counters when the ability is activated.
 * - "Remove a <A> counter or a <B> counter from a permanent you control" (Ion Storm) is paid from whichever
 *   kind a permanent you control has.
 * - "..., Reveal the creature type you chose" (A Killer Among Us) reveals information chosen earlier; it is
 *   not a resource payment.
 * - Phyrexian mana ({B/P}) in a cost finished after a cost prompt (discard, exile from graveyard, tap-other,
 *   return-to-hand) is paid with the colored mana when the pool has it, otherwise with 2 life.
 *
 * Public entry symbols: normalizeCompoundActivationCostText, chooseAlternativeRemoveCounterType,
 * activationCostPaysExiledCardManaCost, stripPayExiledCardManaCostClause, exiledCardManaCostString,
 * planPhyrexianActivationCostPayment, payPhyrexianActivationLife, hasPhyrexianManaSymbol.
 */

import { parseManaCost } from "../util.js";
import { payLifeAmount } from "../../state/modules/batch97PayLife.js";
import { extractResidualSelfCosts, payResidualSelfCostsNow, residualSelfCostError, type ResidualSelfCosts } from "./activationResidualSelfCosts.js";

const COUNT_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const MANA_RUN = "(?:\\{[^}]+\\})+";

/** "Transfigure {1}{B}{B} ({1}{B}{B}, Sacrifice this creature" -> "{1}{B}{B}, Sacrifice this creature". */
export function normalizeKeywordReminderActivationCost(cost: string): string {
  const text = String(cost || "");
  const keyword = text.match(new RegExp("^\\s*(transfigure|reinforce|bloodrush|scavenge)\\s+(" + MANA_RUN + ")\\s*\\(\\s*(" + MANA_RUN + ")\\s*,\\s*(.+)$", "i"));
  if (keyword) return keyword[2] + ", " + keyword[4].trim();
  // Granted scavenge: the reminder text holds the real cost.
  const granted = text.match(/\(\s*(exile\s+(?:a|an|one|\d+)\s+(?:[a-z]+\s+)?cards?\s+from\s+your\s+graveyard\s+and\s+pay\s+its\s+mana\s+cost)\s*$/i);
  if (granted && /\bhas\s+scavenge\b/i.test(text)) return granted[1];
  return text;
}

function countOnSource(source: any, counterType: string): number {
  const counters = source?.counters && typeof source.counters === "object" ? source.counters : {};
  const wanted = counterType.toLowerCase();
  let total = 0;
  for (const [key, value] of Object.entries(counters)) {
    if (String(key).toLowerCase() === wanted) total += Math.max(0, Number(value) || 0);
  }
  return total;
}

const SCALED_LIFE_RE = /\bpay\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+life\s+for\s+each\s+([a-z0-9+\-/]+)\s+counters?\s+on\s+(?:~|this(?:\s+(?:creature|artifact|enchantment|land|permanent|aura))?)\b/gi;

/** Compound cost clauses rewritten into costs the existing payers understand. */
export function normalizeCompoundActivationCostText(cost: string, source: any): string {
  let text = normalizeKeywordReminderActivationCost(cost);
  text = text.replace(SCALED_LIFE_RE, (_m: string, rawAmount: string, counterType: string) => {
    const word = String(rawAmount || "").toLowerCase();
    const each = /^\d+$/.test(word) ? Number(word) : (COUNT_WORDS[word] || 0);
    const total = each * countOnSource(source, String(counterType || ""));
    return total > 0 ? "pay " + total + " life" : " ";
  });
  // Revealing a choice made earlier does not spend a resource.
  text = text.replace(/,?\s*\breveal\s+the\s+(?:creature\s+type|card\s+type|color|card\s+name|name)\s+you\s+chose\b/gi, " ");
  return text.replace(/\s+,/g, ",").replace(/,\s*,/g, ",").replace(/^[\s,]+|[\s,]+$/g, "").replace(/\s+/g, " ");
}

const ALT_REMOVE_RE = /\bremove\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+((?:[+-]1\/[+-]1)|[a-z]+)\s+counters?\s+or\s+(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+((?:[+-]1\/[+-]1)|[a-z]+)\s+counters?\s+from\s+((?:another\s+|other\s+)?(?:a|an)\s+[a-z]+\s+you\s+control)\b/i;

function counterKeysFor(counterType: string): string[] {
  const ct = String(counterType || "").toLowerCase();
  if (ct === "+1/+1") return ["+1/+1", "p1p1", "plus_one", "plusone", "plus1plus1", "+1+1"];
  if (ct === "-1/-1") return ["-1/-1", "m1m1", "minus_one", "minusone", "minus1minus1", "-1-1"];
  return [ct];
}

/**
 * "Remove a +1/+1 counter or a charge counter from a permanent you control": rewrite the clause to the
 * first of the two kinds that some permanent you control has enough of (the first kind when neither).
 */
export function chooseAlternativeRemoveCounterType(cost: string, game: any, playerId: string, sourceId: string): string {
  const text = String(cost || "");
  const match = text.match(ALT_REMOVE_RE);
  if (!match) return text;
  const word = String(match[1] || "").toLowerCase();
  const count = /^\d+$/.test(word) ? Number(word) : (COUNT_WORDS[word] || 1);
  const first = String(match[2] || "").toLowerCase();
  const second = String(match[3] || "").toLowerCase();
  const from = String(match[4] || "");
  const mustBeOther = /^(?:another|other)\b/i.test(from);
  const typeWord = (from.match(/\b(creature|artifact|enchantment|land|permanent)\b/i)?.[1] || "permanent").toLowerCase();
  const battlefield: any[] = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  const hasKind = (kind: string) => battlefield.some((perm: any) => {
    if (!perm || String(perm.controller || "") !== String(playerId)) return false;
    if (mustBeOther && String(perm.id) === String(sourceId)) return false;
    if (typeWord !== "permanent" && !String(perm.card?.type_line || "").toLowerCase().includes(typeWord)) return false;
    const counters = perm.counters || {};
    return counterKeysFor(kind).some((key) => Number(counters?.[key] || 0) >= count);
  });
  const chosen = hasKind(first) || !hasKind(second) ? first : second;
  return text.replace(ALT_REMOVE_RE, () => "remove " + match[1] + " " + chosen + " counter" + (count === 1 ? "" : "s") + " from " + from);
}

const PAY_ITS_MANA_COST_RE = /\b(?:and\s+)?pay\s+its\s+mana\s+cost\b/gi;

/** "Exile a creature card from your graveyard and pay its mana cost": the exiled card own mana cost is paid too. */
export function activationCostPaysExiledCardManaCost(cost: string): boolean {
  const text = String(cost || "");
  return /\bexile\b[^,]*\bfrom\s+your\s+graveyard\b/i.test(text) && /\bpay\s+its\s+mana\s+cost\b/i.test(text);
}

export function stripPayExiledCardManaCostClause(text: string): string {
  return String(text || "").replace(PAY_ITS_MANA_COST_RE, " ");
}

/** Mana cost string of an exiled card, "{0}" when it has none (lands). */
export function exiledCardManaCostString(card: any): string {
  const direct = String(card?.mana_cost || "").trim();
  if (direct) return direct;
  const faces = Array.isArray(card?.card_faces) ? card.card_faces : [];
  const faceCost = String(faces[0]?.mana_cost || "").trim();
  return faceCost || "{0}";
}

export function hasPhyrexianManaSymbol(manaOnly: string): boolean {
  return /\{[^}]*\/P\}/i.test(String(manaOnly || ""));
}

const COLOR_POOL_KEY: Record<string, string> = { W: "white", U: "blue", B: "black", R: "red", G: "green", C: "colorless" };

export type PhyrexianActivationPlan =
  | { ok: true; manaCost: string; life: number }
  | { ok: false; code: string; message: string };

/**
 * Decide each Phyrexian symbol: pay its color from the pool when available (after reserving the cost fixed
 * colored symbols), otherwise pay 2 life. Returns the equivalent plain mana cost plus the life.
 */
export function planPhyrexianActivationCostPayment(state: any, playerId: string, manaOnly: string): PhyrexianActivationPlan {
  const text = String(manaOnly || "");
  if (!hasPhyrexianManaSymbol(text)) return { ok: true, manaCost: text, life: 0 };
  const parsed: any = parseManaCost(text);
  const pool = state?.manaPool?.[playerId] || {};
  const remaining: Record<string, number> = {};
  for (const key of Object.values(COLOR_POOL_KEY)) remaining[key] = Number(pool?.[key] || 0);
  const colors: Record<string, number> = {};
  for (const [letter, amount] of Object.entries(parsed.colors || {})) {
    const n = Number(amount) || 0;
    if (n <= 0) continue;
    colors[letter] = n;
    const key = COLOR_POOL_KEY[letter.toUpperCase()];
    if (key) remaining[key] -= n;
  }
  let life = 0;
  for (const options of (parsed.hybrids || []) as string[][]) {
    const lifeOption = options.find((o) => String(o).startsWith("LIFE:"));
    if (!lifeOption) {
      // Plain hybrid symbol mixed in: leave the cost for the hybrid-aware payer.
      return { ok: true, manaCost: text, life: 0 };
    }
    const color = options.find((o) => !String(o).startsWith("LIFE:") && !String(o).startsWith("GENERIC:"));
    const key = color ? COLOR_POOL_KEY[String(color).toUpperCase()] : undefined;
    if (color && key && remaining[key] > 0) {
      remaining[key] -= 1;
      colors[color] = Number(colors[color] || 0) + 1;
    } else {
      life += Number(String(lifeOption).split(":")[1] || 2);
    }
  }
  if (life > 0) {
    const currentLife = Number(state?.life?.[playerId] ?? 40);
    if (!Number.isFinite(currentLife) || currentLife < life) {
      return { ok: false, code: "INSUFFICIENT_LIFE", message: "Need to pay " + life + " life for Phyrexian mana, but you only have " + (Number.isFinite(currentLife) ? currentLife : 0) + "." };
    }
  }
  let manaCost = Number(parsed.generic || 0) > 0 ? "{" + Number(parsed.generic) + "}" : "";
  for (const [letter, amount] of Object.entries(colors)) manaCost += ("{" + letter + "}").repeat(Number(amount) || 0);
  return { ok: true, manaCost, life };
}

/** Pay the life part of a Phyrexian plan (life-loss tracking and triggers through payLifeAmount). */
export function payPhyrexianActivationLife(game: any, playerId: string, life: number, sourceName: string): void {
  if (!(life > 0)) return;
  payLifeAmount(game?.state ?? game, String(playerId), life);
}

/**
 * Blight activation costs with extra parts (Champion of the Weird "Pay 1 life, Blight 2"; Spiral into
 * Solitude "{1}{W}, Blight 1, Sacrifice this Aura"). The leftover text after mana symbols and the Blight
 * clause is accepted when every remaining part is "pay N life" or a source-only cost ("Sacrifice this
 * Aura"); anything else stays unsupported. Life and the source-only parts are paid when the Blight
 * prompt is answered, so cancelling the prompt pays nothing.
 */
export type BlightExtraCosts = { leftover: string; life: number; residual: ResidualSelfCosts };

const PAY_LIFE_CLAUSE_RE = /\bpay\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+life\b/gi;

export function splitBlightExtraCosts(manaCost: string): BlightExtraCosts {
  let life = 0;
  const rest = String(manaCost || "")
    .replace(/\{[^}]+\}/g, " ")
    .replace(/\bblight\s+\w+\b/gi, " ")
    .replace(PAY_LIFE_CLAUSE_RE, (_m: string, raw: string) => {
      const word = String(raw || "").toLowerCase();
      life += /^\d+$/.test(word) ? Number(word) : (COUNT_WORDS[word] || 0);
      return " ";
    })
    .replace(/[\s,]+/g, " ")
    .trim();
  const parsed = extractResidualSelfCosts(rest);
  const leftover = parsed.conflict ? rest : parsed.rest;
  return { leftover, life, residual: parsed.costs };
}

/** Error when the Blight extras cannot be paid right now (life short, source gone). */
export function blightExtraCostsError(game: any, playerId: string, permanentId: string, extras: BlightExtraCosts, cardName: string): { code: string; message: string } | null {
  if (extras.life > 0) {
    const currentLife = Number(game?.state?.life?.[playerId] ?? 40);
    if (!Number.isFinite(currentLife) || currentLife < extras.life) {
      return { code: "INSUFFICIENT_LIFE", message: `Cannot activate ${cardName}: need to pay ${extras.life} life, but you only have ${Number.isFinite(currentLife) ? currentLife : 0}.` };
    }
  }
  return residualSelfCostError(game, permanentId, extras.residual, cardName);
}

/** Pay the Blight extras after the Blight counters are placed. */
export function payBlightExtraCosts(game: any, gameId: string, playerId: string, permanentId: string, manaCost: string, cardName: string): { error: { code: string; message: string } | null; paid: Record<string, any>; life: number } {
  const extras = splitBlightExtraCosts(manaCost);
  if (extras.life > 0) payLifeAmount(game?.state ?? game, String(playerId), extras.life);
  const residual = payResidualSelfCostsNow(game, gameId, playerId, permanentId, extras.residual, cardName);
  return { error: residual.error, paid: residual.paid, life: extras.life };
}

/**
 * True when every "sacrifice" word in a cost is the source-only "Sacrifice this ..." / "Sacrifice ~"
 * (Grove of the Guardian: "{3}{G}{W}, {T}, Tap two untapped creatures you control, Sacrifice this land").
 */
const MILL_CLAUSE_RE = /\bmill\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+cards?\b/gi;

/** "Mill a card" as part of an activation cost (Sinister Concoction). 0 when the cost has no mill clause. */
export function activationCostMillCount(cost: string): number {
  let total = 0;
  for (const match of String(cost || "").matchAll(MILL_CLAUSE_RE)) {
    const word = String(match[1] || "").toLowerCase();
    total += /^\d+$/.test(word) ? Number(word) : (COUNT_WORDS[word] || 0);
  }
  return total;
}

export function stripMillCostClause(text: string): string {
  return String(text || "").replace(MILL_CLAUSE_RE, " ");
}

/** Mill the controller's top N library cards into their graveyard (cost payment; an empty library mills nothing). */
export function millForActivationCost(game: any, playerId: string, count: number): string[] {
  const zones = game?.state?.zones?.[playerId];
  if (!zones || !Array.isArray(zones.library) || count <= 0) return [];
  zones.graveyard = Array.isArray(zones.graveyard) ? zones.graveyard : [];
  const milled: string[] = [];
  for (let i = 0; i < count && zones.library.length > 0; i++) {
    const card = zones.library.shift();
    if (!card) break;
    zones.graveyard.push(card);
    milled.push(String(card?.id || ""));
  }
  zones.libraryCount = zones.library.length;
  zones.graveyardCount = zones.graveyard.length;
  return milled;
}

/**
 * Tap-other cost restrictions beyond the type (AM-42):
 * - "Tap two untapped creatures you control that share a creature type" (Weight of Conscience):
 * - "Tap five untapped attacking creatures you control named Templar Knight" (Templar Knight).
 */
export type TapOtherRestriction = { shareCreatureType: boolean; attacking: boolean; named: string };

const SHARE_TYPE_RE = /\s+that\s+share\s+a\s+creature\s+type\b/gi;
const NAMED_RE = /\s+named\s+([^,.:]+?)\s*(?=$|[,.])/gi;

export function readTapOtherRestrictions(cost: string): TapOtherRestriction {
  const text = String(cost || "");
  const named = text.match(/\bnamed\s+([^,.:]+?)\s*(?=$|[,.])/i);
  return {
    shareCreatureType: /\bthat\s+share\s+a\s+creature\s+type\b/i.test(text),
    attacking: /\btap\s+(?:another\s+|other\s+)?(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+|x)\s+untapped\s+attacking\s+/i.test(text),
    named: named ? String(named[1] || "").trim() : "",
  };
}

/** Remove the restriction phrases so the leftover check only sees unhandled cost parts. */
export function stripTapOtherRestrictionPhrases(text: string): string {
  return String(text || "").replace(SHARE_TYPE_RE, " ").replace(NAMED_RE, " ");
}

/** Raw type phrase without a leading "attacking" qualifier. */
export function stripAttackingQualifier(rawTypePhrase: string): string {
  return String(rawTypePhrase || "").replace(/^attacking\s+/i, "").trim();
}

export function tapOtherRestrictionStepFields(r: TapOtherRestriction): Record<string, any> {
  return {
    ...(r.shareCreatureType ? { tapCostShareCreatureType: true } : null),
    ...(r.attacking || r.named ? { targetFilterExtra: { ...(r.attacking ? { attacking: true } : null), ...(r.named ? { named: r.named } : null) } } : null),
  };
}

/** Do these permanents share at least one creature type (changeling / all types count as sharing)? */
export function permanentsShareCreatureType(perms: any[], typesOf: (p: any) => Iterable<string>): boolean {
  if (perms.length <= 1) return true;
  let common: Set<string> | null = null;
  for (const perm of perms) {
    const types = new Set(Array.from(typesOf(perm)).map((t) => String(t).toLowerCase()));
    if (types.has("*")) continue;
    if (common === null) { common = types; continue; }
    common = new Set(Array.from(common).filter((t: string) => types.has(t)));
  }
  return common === null || common.size > 0;
}

/** Reason a permanent fails the attacking / named restriction, or null. */
export function tapOtherExtraFilterError(perm: any, extra: any): string | null {
  if (!extra || typeof extra !== "object") return null;
  if (extra.attacking === true && perm?.attacking !== true && !perm?.attackingTarget) return "Target must be attacking";
  if (extra.named) {
    const want = String(extra.named).toLowerCase();
    const names = [perm?.card?.name, perm?.name].map((n: any) => String(n || "").toLowerCase());
    if (!names.includes(want)) return `Target must be named ${extra.named}`;
  }
  return null;
}

export function tapOtherSelfSacrificeIsOnlySacrifice(cost: string): boolean {
  const text = String(cost || "");
  const all = (text.match(/\bsacrifice\b/gi) || []).length;
  if (all === 0) return false;
  const self = (text.match(/\bsacrifice\s+(?:~|this\b)/gi) || []).length;
  return all === self;
}


