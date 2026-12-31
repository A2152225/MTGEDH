/**
 * Outcome sweep kicker choice. castSpellFromHand honours alternateCostId 'kicker', timesKicked and xValue together.
 * requestCastSpell now forwards kicker too, but does not forward an announced xValue, so kicked cards keep using
 * castSpellFromHand for every card type. A card whose oracle text has Kicker or Multikicker is cast kicked once
 * (the sweep pool is large enough to pay it), with X = 1 when its kicker cost contains X.
 */
import { getCurrentPowerToughness } from '../../src/state/modules/currentPowerToughness.js';
import { permanentHasKeywordAbility } from '../../../rules-engine/src/permanentKeywordAbilities.js';
import { primaryFace, type SweepCard } from './sweepBoard.js';
import { normalizeSelfName } from './sweepFamilies.js';

function ownText(text: string): string {
  return String(text || '').replace(/\([^)]*\)/g, ' ').replace(/"[^"]*"/g, ' ');
}

export function kickerCastOption(text: string): { timesKicked?: number; alternateCostId?: 'kicker'; xValue?: number } {
  const body = ownText(text);
  if (!/\b(?:multi)?kicker\b/i.test(body)) return {};
  const variable = body.split(/\r?\n/).some((line) => /^\s*(?:multi)?kicker\b/i.test(line) && /\{x\}/i.test(line));
  return { timesKicked: 1, alternateCostId: 'kicker', ...(variable ? { xValue: 1 } : {}) };
}

const KEYWORDS = ['flying', 'hexproof', 'shroud', 'haste', 'trample', 'vigilance', 'first strike', 'double strike',
  'deathtouch', 'lifelink', 'reach', 'indestructible', 'menace', 'defender'];
const SELF = '(?:~|this (?:creature|artifact|enchantment|permanent|vehicle|land)|it)';

/**
 * The entrance of the swept permanent itself is ignored by the diff. Compare a kicked permanent with its printed
 * characteristics to observe a kicked entry effect that changes that same permanent (power, toughness, keywords).
 * Only characteristics named by such an effect, and only on a permanent the engine recorded as kicked, count.
 */
export function kickedSelfEntryChanges(game: any, card: SweepCard, text: string, sourceId: string): string[] {
  if (!Object.keys(kickerCastOption(text)).length) return [];
  const state = game?.state;
  const battlefield: any[] = state?.battlefield || [];
  const perm = battlefield.find((entry) => String(entry?.card?.id ?? '') === sourceId);
  if (!perm) return [];
  const kicked = [perm, perm.card].some((entry: any) => entry && (entry.wasKicked === true || Number(entry.timesKicked || 0) > 0));
  if (!kicked) return [];

  const face = primaryFace(card);
  const body = normalizeSelfName(ownText(text), String(card.name || face.name || '')).toLowerCase();
  const printedKeywords = new Set<string>((card.keywords || []).map((keyword) => String(keyword).toLowerCase()));
  for (const line of ownText(text).toLowerCase().split(/\r?\n/)) {
    for (const part of line.split(/[,;]/)) {
      const word = part.trim().replace(/\.$/, '');
      if (KEYWORDS.includes(word)) printedKeywords.add(word);
    }
  }

  const wantedKeywords = new Set<string>();
  let wantsPower = 0;
  let wantsToughness = 0;
  let wantsVariable = false;
  const effectRe = new RegExp('^' + SELF + '\\s+((?:gets?|gains?)\\b.*)$', 'i');
  const entersRe = new RegExp('^when(?:ever)? ' + SELF + '\\b.*\\benters\\b');
  for (const line of body.split(/\r?\n/)) {
    const sentence = line.split('.')[0].trim();
    if (!entersRe.test(sentence)) continue;
    const condition = /\bif\b[^,]*\b(?:was|were) kicked\b[^,]*,\s*(.+)$/.exec(sentence);
    if (!condition) continue;
    const effect = effectRe.exec(condition[1].trim());
    if (!effect) continue;
    const clause = effect[1];
    const pump = /\bgets?\s+([+-]?(?:\d+|x))\/([+-]?(?:\d+|x))/.exec(clause);
    if (pump) {
      const sign = (value: string) => value.includes('x') ? 0 : Math.sign(Number(value));
      wantsPower = sign(pump[1]);
      wantsToughness = sign(pump[2]);
      wantsVariable = pump[1].includes('x') || pump[2].includes('x');
    }
    const gain = /\bgains?\s+(.+)$/.exec(clause);
    if (gain) {
      const granted = gain[1].split(/\b(?:and|then)\s+(?:target|each|another|other|all)\b/)[0];
      for (const keyword of KEYWORDS) {
        if (new RegExp('\\b' + keyword + '\\b').test(granted)) wantedKeywords.add(keyword);
      }
    }
  }

  const changes: string[] = [];
  for (const keyword of wantedKeywords) {
    if (printedKeywords.has(keyword)) continue;
    let has = false;
    try { has = Boolean(permanentHasKeywordAbility(perm, keyword, battlefield)); } catch { has = false; }
    if (has) changes.push('gains ' + keyword);
  }
  let pt: { power: number; toughness: number } | undefined;
  try { pt = getCurrentPowerToughness(perm, state); } catch { pt = undefined; }
  if (pt) {
    const stats: Array<[string, string | undefined, number, number]> = [
      ['power', face.power, pt.power, wantsPower],
      ['toughness', face.toughness, pt.toughness, wantsToughness],
    ];
    for (const [label, printed, current, want] of stats) {
      if (printed === undefined || !/^-?\d+$/.test(String(printed).trim())) continue;
      const delta = Number(current) - Number(printed);
      if (!Number.isFinite(delta) || delta === 0) continue;
      if ((want !== 0 && Math.sign(delta) === want) || wantsVariable) changes.push(label + ' ' + printed + '->' + current);
    }
  }
  return changes.length ? ['perm:kicked ~' + String(card.name || face.name || '') + ' ' + changes.join(', ')] : [];
}
