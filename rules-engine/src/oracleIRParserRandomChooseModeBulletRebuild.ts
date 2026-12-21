/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIR.ts
 * Cluster: rebuild "choose one at random" modal abilities when a later repair
 *   dropped a bullet the limited saga parser could not read (Umaro, Raging Yeti).
 * Public: rebuildRandomChooseModeBulletAbilities
 * Leaf must not import oracleIRParser.ts or oracleIRParserParseOracleTextToIR.ts.
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import { parseBareTriggerEffectFragmentSteps } from './oracleIRParserPostprocessBareTriggerFragmentSteps';
import { parseEffectClauseToStep } from './oracleIRParserEffectClauseToStep';
import { splitIntoClauses } from './oracleIRParserUtils';

type AbilityLike = {
  readonly text?: unknown;
  readonly effectText?: unknown;
  readonly steps?: readonly OracleEffectStep[];
};

function abilityTextOf(ability: AbilityLike): string {
  return String(ability.effectText || ability.text || '');
}

function normalizeBullet(text: string): string {
  return String(text || '')
    .replace(/\u2019/g, "'")
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/^[•·\u2022]\s*/, '')
    .replace(/\s+/g, ' ')
    .replace(/[.]+$/g, '')
    .trim()
    .toLowerCase();
}

function bulletsOf(text: string): string[] {
  return String(text || '')
    .split(/\n?\s*[•·\u2022]\s*/)
    .map((part) => String(part || '').trim())
    .filter((part) => part && !/^choose one at random\b/i.test(part));
}

function knownSteps(steps: readonly OracleEffectStep[] | null | undefined): OracleEffectStep[] | null {
  if (!steps || steps.length === 0) return null;
  if (steps.some((step) => step.kind === 'unknown')) return null;
  return [...steps];
}

function parsePumpAndGain(body: string): OracleEffectStep[] | null {
  const match = body.match(
    /^(.*?)\s+gets?\s+([+-]\d+\/[+-]\d+)\s+and\s+gains?\s+(.+?)\s+until end of turn\.?$/i,
  );
  if (!match) return null;
  const subject = String(match[1] || '').trim();
  const pt = String(match[2] || '').trim();
  const keyword = String(match[3] || '').trim();
  if (!subject || !pt || !keyword) return null;
  const pump = parseEffectClauseToStep(`${subject} get ${pt} until end of turn`);
  const gain = parseEffectClauseToStep(`${subject} gain ${keyword} until end of turn`);
  return knownSteps([pump, gain]);
}

function parseBulletSteps(body: string): OracleEffectStep[] | null {
  const cleaned = String(body || '').replace(/^[•·\u2022]\s*/, '').trim();
  if (!cleaned) return null;
  const pumpAndGain = parsePumpAndGain(cleaned);
  if (pumpAndGain) return pumpAndGain;
  const bare = knownSteps(parseBareTriggerEffectFragmentSteps(cleaned));
  if (bare) return bare;
  const clauses = splitIntoClauses(cleaned);
  const steps: OracleEffectStep[] = [];
  for (const clause of clauses.length > 0 ? clauses : [cleaned]) {
    const parsed = parseEffectClauseToStep(clause);
    if (parsed.kind !== 'unknown') {
      steps.push(parsed);
      continue;
    }
    const fragment = knownSteps(parseBareTriggerEffectFragmentSteps(clause));
    if (!fragment) return null;
    steps.push(...fragment);
  }
  return knownSteps(steps);
}

function chooseModeStepOf(steps: readonly OracleEffectStep[] | undefined): Extract<OracleEffectStep, { kind: 'choose_mode' }> | null {
  const found = (steps || []).find((step) => step.kind === 'choose_mode');
  return found && found.kind === 'choose_mode' ? found : null;
}

function siblingLooksLikeBullet(ability: AbilityLike, bullets: readonly string[]): boolean {
  const text = normalizeBullet(abilityTextOf(ability));
  if (!text) return false;
  return bullets.some((bullet) => {
    const normalized = normalizeBullet(bullet);
    if (!normalized) return false;
    if (text === normalized) return true;
    return text.length >= 24 && normalized.length >= 24 && (text.includes(normalized) || normalized.includes(text));
  });
}

export function rebuildRandomChooseModeBulletAbilities<T extends AbilityLike>(abilities: readonly T[]): T[] {
  const rebuilt: T[] = [];
  const bulletSets: string[][] = [];

  for (const ability of abilities) {
    const text = abilityTextOf(ability);
    if (!/choose one at random/i.test(text) || /if you discarded a card this turn/i.test(text)) {
      rebuilt.push(ability);
      continue;
    }
    const bullets = bulletsOf(text);
    if (bullets.length < 2) {
      rebuilt.push(ability);
      continue;
    }
    const parsedModes = bullets.map((bullet, index) => {
      const steps = parseBulletSteps(bullet);
      if (!steps) return null;
      return { label: `Mode ${index + 1}`, raw: bullet.replace(/^[•·\u2022]\s*/, '').trim(), steps };
    });
    if (parsedModes.some((mode) => !mode)) {
      rebuilt.push(ability);
      continue;
    }
    const existing = chooseModeStepOf(ability.steps);
    const modes = parsedModes as Array<{ label: string; raw: string; steps: OracleEffectStep[] }>;
    const alreadyComplete = Boolean(
      existing
      && Array.isArray((existing as unknown as { modes?: unknown }).modes)
      && ((existing as unknown as { modes: unknown[] }).modes).length === modes.length
      && (existing as unknown as { atRandom?: boolean }).atRandom === true,
    );
    if (alreadyComplete) {
      rebuilt.push(ability);
      bulletSets.push(bullets);
      continue;
    }
    rebuilt.push({
      ...ability,
      steps: [
        {
          kind: 'choose_mode',
          minModes: 1,
          maxModes: 1,
          atRandom: true,
          modes,
          raw: 'Choose one at random',
        } as unknown as OracleEffectStep,
      ],
    });
    bulletSets.push(bullets);
  }

  if (bulletSets.length === 0) return rebuilt;
  const modeCountOf = (ability) => {
    const step = chooseModeStepOf(ability.steps);
    const modes = step && step.modes;
    return Array.isArray(modes) ? modes.length : 0;
  };
  const completeRandom = rebuilt.filter((ability) => {
    if (!/choose one at random/i.test(abilityTextOf(ability))) return false;
    const step = chooseModeStepOf(ability.steps) as unknown as { atRandom?: boolean } | null;
    return Boolean(step && step.atRandom === true) && modeCountOf(ability) >= 2;
  });
  const isPartialDuplicateRandomModal = (ability) => {
    if (!/choose one at random/i.test(abilityTextOf(ability))) return false;
    if (completeRandom.includes(ability)) return false;
    const own = bulletsOf(abilityTextOf(ability)).map(normalizeBullet).filter(Boolean);
    if (own.length === 0) return false;
    return completeRandom.some((complete) => {
      if (modeCountOf(ability) >= modeCountOf(complete)) return false;
      const full = bulletsOf(abilityTextOf(complete)).map(normalizeBullet).filter(Boolean);
      return own.every((bullet) => full.includes(bullet));
    });
  };
  return rebuilt.filter((ability) => {
    if (isPartialDuplicateRandomModal(ability)) return false;
    if (/choose one at random/i.test(abilityTextOf(ability))) return true;
    return !bulletSets.some((bullets) => siblingLooksLikeBullet(ability, bullets));
  });
}
