/**
 * oracleIRParserPostprocessOpponentChoosesTwoOfSearched.ts
 *
 * "Search your library (and graveyard) for up to four … and reveal them.
 * An/target opponent chooses two of those cards. Shuffle/put the chosen
 * cards … and put the rest …" (Gifts Ungiven, Ecological Appreciation,
 * Threats Undetected, Elemental Teachings, Realms Uncharted).
 *
 * The search was a static or a hand tutor, and the opponent's choice was a
 * residual static, so "the chosen cards" had nothing to move.
 *
 * Public entry: mergeOpponentChoosesTwoOfSearchedAbilities.
 */

import type { OracleEffectStep, OracleIRAbility } from './oracleIR';
import { normalizeOracleText } from './oracleIRParserUtils';

const COUNT_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4 };

const LEAD =
  /search your library( and(?:\/or)? graveyard)? for up to (one|two|three|four|\d+) (.+?) and reveal them\.?\s+(an opponent|target opponent) chooses two of (?:those cards|them)\.?\s+/i;

type ChosenTo = 'library' | 'graveyard' | 'hand' | 'battlefield';

type Plan = {
  zones: Array<'library' | 'graveyard'>;
  maxResults: number;
  filter: string;
  chosenTo: ChosenTo;
  restTo: ChosenTo;
  restEntersTapped: boolean;
  shuffleLibrary: boolean;
  span: string;
};

function readPlan(oracleText: string): Plan | null {
  const blob = normalizeOracleText(oracleText).replace(/\s+/g, ' ');
  const lead = LEAD.exec(blob);
  if (!lead) return null;
  const after = blob.slice(lead.index + lead[0].length);
  let disposition = after.split(/\.\s+/)[0]?.replace(/\.+$/g, '').trim().toLowerCase() || '';
  const thenShuffle = /,\s*then shuffle\b/.test(disposition)
    || /\bthen shuffle\b/i.test(after.slice(disposition.length, disposition.length + 40));
  disposition = disposition.replace(/,\s*then shuffle\b.*$/, '').trim();
  let chosenTo: ChosenTo | null = null;
  let restTo: ChosenTo | null = null;
  let restEntersTapped = false;
  if (disposition === 'shuffle the chosen cards into your library and put the rest onto the battlefield') {
    chosenTo = 'library';
    restTo = 'battlefield';
  } else if (disposition === 'shuffle the chosen cards into your library and put the rest into your hand') {
    chosenTo = 'library';
    restTo = 'hand';
  } else if (disposition === 'put the chosen cards into your graveyard and the rest into your hand') {
    chosenTo = 'graveyard';
    restTo = 'hand';
  } else if (disposition === 'put the chosen cards into your graveyard and the rest onto the battlefield tapped') {
    chosenTo = 'graveyard';
    restTo = 'battlefield';
    restEntersTapped = true;
  } else if (disposition === 'put the chosen cards into your hand and shuffle the rest into your library') {
    chosenTo = 'hand';
    restTo = 'library';
  } else {
    return null;
  }
  const countToken = String(lead[2] || '').toLowerCase();
  const maxResults = COUNT_WORDS[countToken] || Math.max(1, parseInt(countToken, 10) || 0);
  if (!maxResults) return null;
  return {
    zones: lead[1] ? ['library', 'graveyard'] : ['library'],
    maxResults,
    filter: String(lead[3] || '').replace(/\s+/g, ' ').trim(),
    chosenTo,
    restTo,
    restEntersTapped,
    shuffleLibrary: chosenTo === 'library' || restTo === 'library' || thenShuffle,
    span: blob.slice(lead.index, lead.index + lead[0].length + disposition.length),
  };
}

function exileResolvingSpell(step: OracleEffectStep): OracleEffectStep {
  const raw = String(step.raw || '').replace(/\s+/g, ' ').trim();
  const target = String((step as { target?: { text?: string } }).target?.text || '').trim();
  if (step.kind !== 'exile' || !/^exile this permanent\.?$/i.test(raw) || !/^this permanent$/i.test(target)) return step;
  return {
    ...step,
    raw: 'Exile this spell',
    target: { kind: 'raw', text: 'this spell' },
  } as OracleEffectStep;
}

function isGiftsPiece(step: OracleEffectStep, shuffle: boolean): boolean {
  const raw = String(step.raw || '').replace(/\s+/g, ' ').trim();
  if (!raw) return false;
  if (/^exile\b/i.test(raw)) return false;
  if (shuffle && step.kind === 'shuffle_library') return true;
  return (
    (/search your library\b/i.test(raw) && /reveal them/i.test(raw))
    || /opponent chooses two of (?:those cards|them)/i.test(raw)
    || /chosen cards/i.test(raw)
    || /^put the rest\b/i.test(raw)
    || /^shuffle the chosen cards\b/i.test(raw)
  );
}

export function mergeOpponentChoosesTwoOfSearchedAbilities(
  abilities: readonly OracleIRAbility[],
  oracleText: string,
): OracleIRAbility[] {
  const plan = readPlan(oracleText);
  if (!plan) return [...abilities];
  const searchStep = {
    kind: 'search_library',
    who: { kind: 'you' },
    criteria: { kind: 'raw', text: plan.filter },
    destination: plan.chosenTo === 'library' ? 'library' : plan.chosenTo,
    revealFound: true,
    shuffle: plan.shuffleLibrary,
    maxResults: plan.maxResults,
    opponentChoosesTwo: {
      zones: plan.zones,
      maxResults: plan.maxResults,
      chosenTo: plan.chosenTo,
      restTo: plan.restTo,
      restEntersTapped: plan.restEntersTapped,
      shuffleLibrary: plan.shuffleLibrary,
    },
    raw: plan.span,
  } as OracleEffectStep;

  const next: OracleIRAbility[] = [];
  let inserted = false;
  let removed = false;
  for (const ability of abilities) {
    const kept = ability.steps.filter((step) => !isGiftsPiece(step, plan.shuffleLibrary));
    if (kept.length !== ability.steps.length) removed = true;
    const rewritten = kept.map(exileResolvingSpell);
    if (kept.length === 0) {
      if (!inserted) {
        next.push({ ...ability, steps: [searchStep] });
        inserted = true;
      }
      continue;
    }
    if (!inserted && kept.length !== ability.steps.length) {
      next.push({ ...ability, steps: [searchStep, ...rewritten] });
      inserted = true;
      continue;
    }
    next.push(kept.length === ability.steps.length ? ability : { ...ability, steps: rewritten });
  }
  if (!removed) return [...abilities];
  if (!inserted) next.unshift({ ...abilities[0], steps: [searchStep] });
  return next;
}
