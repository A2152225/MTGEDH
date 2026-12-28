/**
 * socket/interaction-handlers/activationAIAnnouncedX.ts
 *
 * CR 107.3 / 601.2b / 602.2b: X is announced with the activation. A human client answers X_VALUE_REQUIRED by asking the
 * player and re-sending the activation with `xValue`; an AI player never does, so every "{X}" or "Remove X counters" ability it
 * tried was refused. The shared activation handler now announces X for an AI activator:
 *
 * - "Remove X <type> counters from this permanent" caps X at the counters on the source;
 * - each {X} in the mana cost caps X at what the pool and untapped mana lands can pay beyond the rest of the cost;
 * - "Search your library for a ... card with mana value X" needs a card of that value in the library;
 * - the largest X within every cap is chosen (X = 0 only removes nothing and does nothing, so the AI declines: NO_USEFUL_X).
 *
 * Human callers are untouched: they keep the X_VALUE_REQUIRED prompt. Costs with their own X prompt (Pay X {E}, Blight X) are left alone.
 * Public entry symbols: chooseAIAnnouncedX, announceAIActivationX.
 */

import { cardManaValue } from "../../state/utils.js";
import { chooseBestGraveyardManaValueX } from "../../state/modules/spellXCastUtils.js";
import { parseManaCost } from "../util.js";
import type { ActivateBattlefieldAbilityContext } from "./interactionActivateBattlefieldAbilityContext.js";

const MANA_SYMBOL_RE = /\{(?:[wubrgc]|\d+|[wubrgc]\/[wubrgc]|[wubrgc2]\/[wubrgcp]|x)\}/gi;
const REMOVE_X_RE = /\bremove\s+x\s+([^,:]+?)\s+counters?(?:\s+from\s+([^,:]+))?(?=[,:]|$)/i;
const POOL_KEYS = ['white', 'blue', 'black', 'red', 'green', 'colorless'];

function counterKey(typePhrase: string): string {
  const phrase = typePhrase.replace(/^\s*(?:a|an)\s+/i, '').trim();
  if (/\+\s*1\s*\/\s*\+\s*1/.test(phrase)) return '+1/+1';
  if (/-\s*1\s*\/\s*-\s*1/.test(phrase)) return '-1/-1';
  return String(phrase.split(/\s+/)[0] || '').toLowerCase();
}

function untappedManaLandCount(game: any, pid: string, sourceId: string): number {
  const battlefield: any[] = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  return battlefield.filter((perm: any) => {
    if (!perm || perm.tapped || String(perm.controller || '') !== pid || String(perm.id) === sourceId) return false;
    const typeLine = String(perm.card?.type_line || '').toLowerCase();
    return typeLine.includes('land') && (typeLine.includes('basic') || /\{t\}:\s*add\b/i.test(String(perm.card?.oracle_text || '')));
  }).length;
}

/** The most X the mana cost allows: every {X} costs one, on top of the rest of the cost. */
function manaCostXCap(game: any, pid: string, sourceId: string, costText: string): number | undefined {
  const symbols = costText.match(MANA_SYMBOL_RE) || [];
  const xCount = symbols.filter((symbol) => /^\{x\}$/i.test(symbol)).length;
  if (xCount === 0) return undefined;
  const fixed = parseManaCost(symbols.filter((symbol) => !/^\{x\}$/i.test(symbol)).join(''));
  const fixedTotal = fixed.generic + Object.values(fixed.colors).reduce((sum, n) => sum + Number(n || 0), 0) + (fixed.hybrids || []).length;
  const pool = (game?.state?.manaPool || {})[pid] || {};
  const poolTotal = POOL_KEYS.reduce((sum, key) => sum + Math.max(0, Number(pool[key] || 0)), 0);
  const available = poolTotal + untappedManaLandCount(game, pid, sourceId);
  return Math.max(0, Math.floor((available - fixedTotal) / xCount));
}

function libraryCards(game: any, pid: string): any[] {
  const fromMap = typeof game?.libraries?.get === 'function' ? game.libraries.get(pid) : undefined;
  if (Array.isArray(fromMap)) return fromMap;
  const fromZones = game?.state?.zones?.[pid]?.library;
  return Array.isArray(fromZones) ? fromZones : [];
}

/** Largest X <= cap with a library card of mana value X (tutors such as "nonland card with mana value X"). */
function largestSearchableX(game: any, pid: string, abilityText: string, cap: number): number {
  const nonland = /\bnonland card\b/i.test(abilityText);
  const values = new Set(libraryCards(game, pid)
    .filter((card: any) => card && (!nonland || !String(card.type_line || '').toLowerCase().includes('land')))
    .map((card: any) => cardManaValue(card)));
  for (let x = cap; x >= 1; x -= 1) if (values.has(x)) return x;
  return 0;
}

/** X for an AI activator, or null when the cost announces no X. */
export function chooseAIAnnouncedX(game: any, pid: string, permanent: any, costText: string, abilityText: string): number | null {
  const sourceId = String(permanent?.id || '');
  const caps: number[] = [];
  const manaCap = manaCostXCap(game, pid, sourceId, costText);
  if (manaCap !== undefined) caps.push(manaCap);
  const remove = costText.match(REMOVE_X_RE);
  if (remove) {
    const from = String(remove[2] || '').toLowerCase();
    const cardName = String(permanent?.card?.name || '').toLowerCase();
    if (!from || /\b(this|it|source)\b/.test(from) || (cardName && from.includes(cardName))) {
      caps.push(Math.max(0, Math.floor(Number(permanent?.counters?.[counterKey(String(remove[1] || ''))] || 0))));
    }
  }
  if (caps.length === 0) return null;
  let x = Math.min(...caps);
  if (x > 0 && /\bsearch your library\b[^.]*\bmana value x\b/i.test(abilityText)) x = largestSearchableX(game, pid, abilityText, x);
  if (x >= 0) {
    const gyMvX = chooseBestGraveyardManaValueX(game, pid, abilityText, 0, x);
    if (gyMvX !== null) x = gyMvX;
  }
  return x;
}

/**
 * Called by activateBattlefieldAbility before any cost handler. For an AI activator that sent no X, fills ctx.selectedXValue.
 * Returns true when the activation was refused (nothing useful to announce); the error has been emitted.
 */
export function announceAIActivationX(
  ctx: ActivateBattlefieldAbilityContext,
  manaCost: string,
  abilityText: string,
  selectedAbilityFullText: string,
): boolean {
  if (ctx.selectedXValue !== undefined) return false;
  const actor = (ctx.game?.state?.players || []).find((player: any) => String(player?.id || '') === String(ctx.pid));
  if (!actor?.isAI) return false;
  const costText = String(manaCost || String(selectedAbilityFullText || '').split(':')[0] || '');
  const x = chooseAIAnnouncedX(ctx.game, String(ctx.pid), ctx.permanent, costText, String(abilityText || ''));
  if (x === null) return false;
  if (x <= 0) {
    ctx.socket.emit('error', { code: 'NO_USEFUL_X', message: `${ctx.cardName}: no X above 0 can be announced, so nothing would happen.` });
    return true;
  }
  ctx.selectedXValue = x;
  return false;
}
