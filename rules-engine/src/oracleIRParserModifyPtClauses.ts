import type { OracleEffectStep } from './oracleIR';
import { normalizeOracleText } from './oracleIRParserUtils';
import { parseFilteredGroupModifyPt } from './oracleIRFilteredGroupPump';

const MODIFY_PT_TARGET_PATTERN = String.raw`(?:up to (?:one|two|three|four|five|\d+) target creatures?|(?:one|two|three|four|five|\d+) target creatures|creatures target player controls|the chosen creature|each creature blocking it|the creature that attacked|up to one target creature an opponent controls|[a-z][a-z\s,/-]*?\s+you\s+control|target\s+creature\s+or\s+vehicle\s+an\s+opponent\s+controls|target\s+(?:nonattacking,\s+nonblocking\s+)?(?:(?:attacking|blocking)\s+)?(?:[a-z][a-z -]+\s+)?(?:creature|human|vampire|assembly-worker|robot|wall|zombie|shapeshifter)(?:\s+(?:you\s+control|your\s+opponents\s+control|an\s+opponent\s+controls|defending\s+player\s+controls|that\s+player\s+controls|you\s+don(?:'|’)t\s+control|with\s+flying|without\s+flying|that\s+dealt\s+damage\s+this\s+turn|other\s+than\s+the\s+creature\s+tapped\s+this\s+way))*|another\s+target\s+(?:attacking\s+)?(?:[a-z][a-z -]+\s+)?creature(?:\s+you\s+control)?|any\s+number\s+of\s+target\s+creatures|one\s+or\s+two\s+target\s+creatures|target\s+1\/1\s+creature|unblocked\s+attacking\s+creatures|attacking\s+[a-z][a-z -]+s(?:\s+you\s+control)?|(?:attacking|blocking)\s+(?:[a-z][a-z -]+\s+)?creatures(?:\s+you\s+control)?(?:\s+with\s+[a-z][a-z -]+)?|each\s+(?:non[- ]?[a-z]+\s+)?creature(?:\s+your\s+opponents\s+control)?|each\s+other\s+attacking\s+creature|each\s+attacking\s+creature|other\s+attacking\s+creatures|all\s+attacking\s+creatures(?:\s+with\s+[a-z][a-z -]+)?|all\s+non[- ]?[a-z]+\s+creatures|(?:non[- ]?[a-z]+\s+)?creatures\s+you\s+control|(?:[a-z]+\s+)?creatures\s+your\s+opponents\s+control|(?:[a-z]+\s+)?creatures|all\s+creatures\s+you\s+control|creatures\s+your\s+opponents\s+control|all\s+creatures\s+your\s+opponents\s+control|all\s+creatures(?:\s+of\s+(?:that|the\s+chosen)\s+type)?|creatures\s+that\s+aren't\s+of\s+the\s+chosen\s+type|each\s+creature|each\s+other\s+creature|equipped\s+creature|enchanted\s+creature|that\s+creature|that\s+(?:vehicle|mount|mount\s+or\s+vehicle)|the\s+creature|they|this\s+creature|this\s+permanent|it)`;

export function tryParseTemporaryModifyPtClause(params: {
  clause: string;
  rawClause: string;
  withMeta: <T extends OracleEffectStep>(step: T) => T;
}): OracleEffectStep | null {
  return tryParseKnownTemporaryModifyPtClause(params) ?? parseFilteredGroupModifyPt(params, tryParseKnownTemporaryModifyPtClause);
}

function tryParseKnownTemporaryModifyPtClause(params: {
  clause: string;
  rawClause: string;
  withMeta: <T extends OracleEffectStep>(step: T) => T;
}): OracleEffectStep | null {
  const { clause, rawClause, withMeta } = params;

  const parseModifyPtTarget = (raw: string): any => {
    const targetRaw = String(raw || '').trim().toLowerCase();
    return targetRaw === 'the creature' || targetRaw === 'equipped creature'
      ? { kind: 'equipped_creature' }
      : { kind: 'raw', text: targetRaw };
  };

  const parseSignedPtComponent = (raw: string): { value: number; usesX: boolean } | null => {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return null;
    if (/^[+-]?x$/.test(s)) {
      return { value: s.startsWith('-') ? -1 : 1, usesX: true };
    }
    if (/^[+-]?\d+$/.test(s)) {
      return { value: parseInt(s, 10) || 0, usesX: false };
    }
    return null;
  };

  const workingClause = normalizeOracleText(clause)
    .replace(/^[\u2022•]\s+/, '')
    .replace(/^have\s+(?=target|that|the|this|it\b|each|all|creatures?\b|unblocked\b)/i, '')
    .trim();

  const modalPtMatch = workingClause.match(
    new RegExp(
      String.raw`^(${MODIFY_PT_TARGET_PATTERN})\s+gets?\s+([+-]\d+)\s*\/\s*([+-]\d+)\s+or\s+([+-]\d+)\s*\/\s*([+-]\d+)\s+until\s+end\s+of\s+turn\.?$`,
      'i',
    ),
  );
  if (modalPtMatch) {
    const target = parseModifyPtTarget(String(modalPtMatch[1] || ''));
    const buildMode = (powerRaw: string, toughnessRaw: string) => ({
      kind: 'modify_pt' as const,
      target,
      power: Number.parseInt(powerRaw, 10),
      toughness: Number.parseInt(toughnessRaw, 10),
      duration: 'end_of_turn' as const,
      raw: `${String(modalPtMatch[1] || '').trim()} gets ${powerRaw}/${toughnessRaw} until end of turn`,
    });
    return withMeta({
      kind: 'choose_mode',
      chooser: { kind: 'you' },
      minModes: 1,
      maxModes: 1,
      modes: [
        { label: `${modalPtMatch[2]}/${modalPtMatch[3]}`, raw: `${modalPtMatch[2]}/${modalPtMatch[3]}`, steps: [buildMode(modalPtMatch[2], modalPtMatch[3])] },
        { label: `${modalPtMatch[4]}/${modalPtMatch[5]}`, raw: `${modalPtMatch[4]}/${modalPtMatch[5]}`, steps: [buildMode(modalPtMatch[4], modalPtMatch[5])] },
      ],
      raw: rawClause,
    } as OracleEffectStep);
  }

  if (/^unblocked attacking creatures get \+1\/\+0 until end of turn$/i.test(workingClause)) {
    return withMeta({
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'unblocked attacking creatures' },
      power: 1,
      toughness: 0,
      duration: 'end_of_turn',
      raw: rawClause,
    } as OracleEffectStep);
  }

  const eachControlledTemporaryPt = workingClause.match(
    /^each creature you control gets ([+-]\d+)\/([+-]\d+) until end of turn\.?$/i,
  );
  if (eachControlledTemporaryPt) {
    return withMeta({
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'each creature you control' },
      power: Number.parseInt(String(eachControlledTemporaryPt[1] || '0'), 10),
      toughness: Number.parseInt(String(eachControlledTemporaryPt[2] || '0'), 10),
      duration: 'end_of_turn',
      raw: rawClause,
    } as OracleEffectStep);
  }

  const chosenTypeTemporaryPt = workingClause.match(
    /^creatures you control of the chosen type get ([+-]\d+)\/([+-]\d+) until end of turn\.?$/i,
  );
  if (chosenTypeTemporaryPt) {
    return withMeta({
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'creatures you control of the chosen type' },
      power: Number.parseInt(String(chosenTypeTemporaryPt[1] || '0'), 10),
      toughness: Number.parseInt(String(chosenTypeTemporaryPt[2] || '0'), 10),
      duration: 'end_of_turn',
      raw: rawClause,
    } as OracleEffectStep);
  }

  const targetPlayerTemporaryPt = workingClause.match(
    /^creatures target player controls get ([+-]\d+)\/([+-]\d+) until end of turn\.?$/i,
  );
  if (targetPlayerTemporaryPt) {
    return withMeta({
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'creatures target player controls' },
      power: Number.parseInt(String(targetPlayerTemporaryPt[1] || '0'), 10),
      toughness: Number.parseInt(String(targetPlayerTemporaryPt[2] || '0'), 10),
      duration: 'end_of_turn',
      raw: rawClause,
    } as OracleEffectStep);
  }

  const prefixTeamTemporaryPt = workingClause.match(
    /^until end of turn,\s*creatures you control get ([+-]\d+)\/([+-]\d+)\.?$/i,
  );
  if (prefixTeamTemporaryPt) {
    return withMeta({
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'creatures you control' },
      power: Number.parseInt(String(prefixTeamTemporaryPt[1] || '0'), 10),
      toughness: Number.parseInt(String(prefixTeamTemporaryPt[2] || '0'), 10),
      duration: 'end_of_turn',
      raw: rawClause,
    } as OracleEffectStep);
  }

  const prefixUntilNextTurnPt = workingClause.match(
    new RegExp(
      String.raw`^until your next turn,\s*(${MODIFY_PT_TARGET_PATTERN})\s+gets?\s+([+-]?(?:\d+|x))\s*/\s*([+-]?(?:\d+|x))\.?$`,
      'i',
    ),
  );
  if (prefixUntilNextTurnPt) {
    const powerComponent = parseSignedPtComponent(String(prefixUntilNextTurnPt[2] || ''));
    const toughnessComponent = parseSignedPtComponent(String(prefixUntilNextTurnPt[3] || ''));
    if (powerComponent && toughnessComponent) {
      return withMeta({
        kind: 'modify_pt',
        target: parseModifyPtTarget(String(prefixUntilNextTurnPt[1] || '')),
        power: powerComponent.value,
        toughness: toughnessComponent.value,
        ...(powerComponent.usesX ? { powerUsesX: true } : {}),
        ...(toughnessComponent.usesX ? { toughnessUsesX: true } : {}),
        duration: 'until_next_turn',
        raw: rawClause,
      } as OracleEffectStep);
    }
  }

  const suffixUntilNextTurnPt = workingClause.match(
    new RegExp(
      String.raw`^(${MODIFY_PT_TARGET_PATTERN})\s+gets?\s+([+-]?(?:\d+|x))\s*/\s*([+-]?(?:\d+|x))\s+until your next turn\.?$`,
      'i',
    ),
  );
  if (suffixUntilNextTurnPt) {
    const powerComponent = parseSignedPtComponent(String(suffixUntilNextTurnPt[2] || ''));
    const toughnessComponent = parseSignedPtComponent(String(suffixUntilNextTurnPt[3] || ''));
    if (powerComponent && toughnessComponent) {
      return withMeta({
        kind: 'modify_pt',
        target: parseModifyPtTarget(String(suffixUntilNextTurnPt[1] || '')),
        power: powerComponent.value,
        toughness: toughnessComponent.value,
        ...(powerComponent.usesX ? { powerUsesX: true } : {}),
        ...(toughnessComponent.usesX ? { toughnessUsesX: true } : {}),
        duration: 'until_next_turn',
        raw: rawClause,
      } as OracleEffectStep);
    }
  }

  const additionalTemporaryPtMatch = workingClause.match(
    new RegExp(
      String.raw`^(?:then\s+)?(${MODIFY_PT_TARGET_PATTERN})\s+gets?\s+an\s+additional\s+([+-]?(?:\d+|x))\s*\/\s*([+-]?(?:\d+|x))\s+(.+)$`,
      'i',
    ),
  );
  if (additionalTemporaryPtMatch) {
    const targetRaw = String(additionalTemporaryPtMatch[1] || '').trim().toLowerCase();
    const powerComponent = parseSignedPtComponent(String(additionalTemporaryPtMatch[2] || ''));
    const toughnessComponent = parseSignedPtComponent(String(additionalTemporaryPtMatch[3] || ''));
    if (!powerComponent || !toughnessComponent) return null;

    let tail = normalizeOracleText(String(additionalTemporaryPtMatch[4] || ''))
      .replace(/[,.;]\s*$/g, '')
      .trim();
    if (!/\buntil\s+end\s+of\s+turn\b/i.test(tail)) return null;
    tail = tail
      .replace(/\buntil\s+end\s+of\s+turn\b/i, '')
      .replace(/^,\s*/i, '')
      .trim();

    let condition: { kind: string; raw: string } | undefined;
    if (tail) {
      const ifMatch = tail.match(/^if\s+(.+)$/i);
      if (ifMatch) condition = { kind: 'if', raw: String(ifMatch[1] || '').trim() };
      else return null;
    }

    return withMeta({
      kind: 'modify_pt',
      target: parseModifyPtTarget(targetRaw),
      power: powerComponent.value,
      toughness: toughnessComponent.value,
      ...(powerComponent.usesX ? { powerUsesX: true } : {}),
      ...(toughnessComponent.usesX ? { toughnessUsesX: true } : {}),
      duration: 'end_of_turn',
      ...(condition ? { condition } : {}),
      raw: rawClause,
    } as OracleEffectStep);
  }

  const broadTemporaryPtMatch = workingClause.match(
    new RegExp(String.raw`^(?:then\s+)?(${MODIFY_PT_TARGET_PATTERN})\s+(?:each\s+)?get(?:s)?\s+([+-]?(?:\d+|x))\s*\/\s*([+-]?(?:\d+|x))\s+(.+)$`, 'i')
  );
  // Modal "+X/+X or -X/-X" must fall through to choiceMatch — this pattern
  // otherwise consumes the first pair and returns null on the `or` tail.
  const broadTemporaryPtTail = String(broadTemporaryPtMatch?.[4] || '').trim();
  // "... until end of combat" is handled by the general pattern further down.
  if (broadTemporaryPtMatch && !/^or\s+[+-]/i.test(broadTemporaryPtTail) && !/\buntil\s+end\s+of\s+combat\b/i.test(broadTemporaryPtTail)) {
    const targetRaw = String(broadTemporaryPtMatch[1] || '')
      .trim()
      .toLowerCase()
      .replace(/^until end of (?:turn|combat),\s*/i, '');
    const powerComponent = parseSignedPtComponent(String(broadTemporaryPtMatch[2] || ''));
    const toughnessComponent = parseSignedPtComponent(String(broadTemporaryPtMatch[3] || ''));
    if (!powerComponent || !toughnessComponent) return null;

    let tail = normalizeOracleText(String(broadTemporaryPtMatch[4] || ''))
      .replace(/[,.;]\s*$/g, '')
      .trim();

    if (!/\buntil\s+end\s+of\s+turn\b/i.test(tail)) return null;

    tail = tail
      .replace(/\buntil\s+end\s+of\s+turn\b/i, '')
      .replace(/^,\s*/i, '')
      .trim();

    let scaler: any | undefined;
    let condition: any | undefined;
    if (tail) {
      const forEachMatch = tail.match(/^for\s+each\s+(.+)$/i);
      if (forEachMatch) {
        const eachRaw = `for each ${String(forEachMatch[1] || '').trim()}`.trim();
        scaler = /^for\s+each\s+card\s+revealed\s+this\s+way$/i.test(eachRaw)
          ? { kind: 'per_revealed_this_way' }
          : /^for\s+each\s+creature\s+blocking\s+it$/i.test(eachRaw)
            ? { kind: 'per_creature_blocking_it' }
            : /^for\s+each\s+basic\s+land\s+type\s+among\s+lands\s+you\s+control$/i.test(eachRaw)
              ? { kind: 'per_basic_land_type_among_lands_you_control' }
              : /^for\s+each\s+artifact\s+you\s+control$/i.test(eachRaw)
                ? { kind: 'per_artifact_you_control' }
                : /^for\s+each\s+creature\s+tapped\s+this\s+way$/i.test(eachRaw)
                  ? { kind: 'per_creature_tapped_this_way' }
                  : /^for\s+each\s+other\s+attacking\s+aurochs$/i.test(eachRaw)
                    ? { kind: 'per_other_attacking_aurochs' }
                    : { kind: 'reference_scaler', raw: eachRaw };
      } else {
        const whereMatch = tail.match(/^where\s+(.+)$/i);
        if (whereMatch) {
          condition = { kind: 'where', raw: String(whereMatch[1] || '').trim() };
        } else {
          const asLongAsMatch = tail.match(/^as\s+long\s+as\s+(.+)$/i);
          if (asLongAsMatch) {
            condition = { kind: 'as_long_as', raw: String(asLongAsMatch[1] || '').trim() };
          } else {
            const ifMatch = tail.match(/^if\s+(.+)$/i);
            if (ifMatch) condition = { kind: 'if', raw: String(ifMatch[1] || '').trim() };
          }
        }
      }
    }

    if (tail && !scaler && !condition) return null;

    const step: any = {
      kind: 'modify_pt',
      target: parseModifyPtTarget(targetRaw),
      power: powerComponent.value,
      toughness: toughnessComponent.value,
      ...(powerComponent.usesX ? { powerUsesX: true } : {}),
      ...(toughnessComponent.usesX ? { toughnessUsesX: true } : {}),
      duration: 'end_of_turn',
      raw: rawClause,
    };
    if (scaler) step.scaler = scaler;
    if (condition) step.condition = condition;
    return withMeta(step as OracleEffectStep);
  }

  const possessiveSwitchMatch = workingClause.match(
    /^switch\s+(.+?)(?:'s|’s)\s+power\s+and\s+toughness\s+until\s+end\s+of\s+turn$/i
  );
  if (possessiveSwitchMatch) {
    return withMeta({
      kind: 'switch_power_toughness',
      target: parseSwitchTarget(String(possessiveSwitchMatch[1] || '').trim()),
      duration: 'end_of_turn',
      raw: rawClause,
    } as OracleEffectStep);
  }

  const pronounSwitchMatch = workingClause.match(
    /^switch\s+(its|his|her|their)\s+power\s+and\s+toughness\s+until\s+end\s+of\s+turn$/i
  );
  if (pronounSwitchMatch) {
    return withMeta({
      kind: 'switch_power_toughness',
      target: parseModifyPtTarget('it'),
      duration: 'end_of_turn',
      raw: rawClause,
    });
  }

  const ofSwitchMatch = workingClause.match(
    /^switch\s+the\s+power\s+and\s+toughness\s+of\s+(.+?)\s+until\s+end\s+of\s+turn$/i
  );
  if (ofSwitchMatch) {
    return withMeta({
      kind: 'switch_power_toughness',
      target: parseSwitchTarget(String(ofSwitchMatch[1] || '').trim()),
      duration: 'end_of_turn',
      raw: rawClause,
    } as OracleEffectStep);
  }

  const perpetualPt = workingClause.match(
    new RegExp(
      String.raw`^(${MODIFY_PT_TARGET_PATTERN})\s+perpetually\s+gets?\s+([+-]?(?:\d+|x))\s*/\s*([+-]?(?:\d+|x))\.?$`,
      'i',
    ),
  );
  if (perpetualPt) {
    const powerComponent = parseSignedPtComponent(String(perpetualPt[2] || ''));
    const toughnessComponent = parseSignedPtComponent(String(perpetualPt[3] || ''));
    if (powerComponent && toughnessComponent) {
      return withMeta({
        kind: 'grant_static_ability',
        target: parseModifyPtTarget(String(perpetualPt[1] || '')),
        power: powerComponent.value,
        toughness: toughnessComponent.value,
        duration: 'static',
        effectText: [`perpetually gets ${String(perpetualPt[2] || '').trim()}/${String(perpetualPt[3] || '').trim()}`],
        raw: rawClause,
      } as OracleEffectStep);
    }
  }

  const modalScaledPtMatch = workingClause.match(
    /^(.+?)\s+gets?\s+([+-]?x)\s*\/\s*([+-]?x)\s+or\s+([+-]?x)\s*\/\s*([+-]?x)\s+until\s+end\s+of\s+turn(?:,\s+where\s+(.+))?$/i,
  );
  if (modalScaledPtMatch) {
    const targetText = String(modalScaledPtMatch[1] || '').trim();
    const target = parseModifyPtTarget(targetText);
    const firstPower = parseSignedPtComponent(String(modalScaledPtMatch[2] || ''));
    const firstToughness = parseSignedPtComponent(String(modalScaledPtMatch[3] || ''));
    const secondPower = parseSignedPtComponent(String(modalScaledPtMatch[4] || ''));
    const secondToughness = parseSignedPtComponent(String(modalScaledPtMatch[5] || ''));
    if (firstPower && firstToughness && secondPower && secondToughness) {
      const whereRaw = String(modalScaledPtMatch[6] || '').replace(/[.]+$/g, '').trim();
      const whereCondition = whereRaw ? { kind: 'where' as const, raw: whereRaw } : undefined;
      const buildScaledModeStep = (
        power: { value: number; usesX: boolean },
        toughness: { value: number; usesX: boolean },
        label: string,
      ): OracleEffectStep => ({
        kind: 'modify_pt',
        target,
        power: power.value,
        toughness: toughness.value,
        ...(power.usesX ? { powerUsesX: true } : {}),
        ...(toughness.usesX ? { toughnessUsesX: true } : {}),
        duration: 'end_of_turn',
        ...(whereCondition ? { condition: whereCondition } : {}),
        raw: `${targetText} gets ${label} until end of turn`,
      } as OracleEffectStep);
      const firstLabel = `${String(modalScaledPtMatch[2] || '').trim()}/${String(modalScaledPtMatch[3] || '').trim()}`;
      const secondLabel = `${String(modalScaledPtMatch[4] || '').trim()}/${String(modalScaledPtMatch[5] || '').trim()}`;
      return withMeta({
        kind: 'choose_mode',
        minModes: 1,
        maxModes: 1,
        modes: [
          {
            label: firstLabel,
            raw: `${targetText} gets ${firstLabel} until end of turn`,
            steps: [buildScaledModeStep(firstPower, firstToughness, firstLabel)],
          },
          {
            label: secondLabel,
            raw: `${targetText} gets ${secondLabel} until end of turn`,
            steps: [buildScaledModeStep(secondPower, secondToughness, secondLabel)],
          },
        ],
        raw: rawClause,
      } as OracleEffectStep);
    }
  }

  const choiceMatch = workingClause.match(
    new RegExp(String.raw`^(?:then\s+)?(${MODIFY_PT_TARGET_PATTERN})\s+get(?:s)?\s+([+-]?(?:\d+|x))\s*\/\s*([+-]?(?:\d+|x))\s+or\s+([+-]?(?:\d+|x))\s*\/\s*([+-]?(?:\d+|x))\s+until\s+end\s+of\s+turn(?:,\s+where\s+(.+))?$`, 'i')
  );
  if (choiceMatch) {
    const targetText = String(choiceMatch[1] || '').trim();
    const target = parseModifyPtTarget(targetText);
    const firstPower = parseSignedPtComponent(String(choiceMatch[2] || ''));
    const firstToughness = parseSignedPtComponent(String(choiceMatch[3] || ''));
    const secondPower = parseSignedPtComponent(String(choiceMatch[4] || ''));
    const secondToughness = parseSignedPtComponent(String(choiceMatch[5] || ''));
    if (!firstPower || !firstToughness || !secondPower || !secondToughness) return null;
    const whereRaw = String(choiceMatch[6] || '').trim();
    const whereCondition = whereRaw ? { kind: 'where' as const, raw: whereRaw } : undefined;

    const buildModeStep = (
      power: { value: number; usesX: boolean },
      toughness: { value: number; usesX: boolean },
      label: string
    ): OracleEffectStep => ({
      kind: 'modify_pt',
      target,
      power: power.value,
      toughness: toughness.value,
      ...(power.usesX ? { powerUsesX: true } : {}),
      ...(toughness.usesX ? { toughnessUsesX: true } : {}),
      duration: 'end_of_turn',
      ...(whereCondition ? { condition: whereCondition } : {}),
      raw: `${targetText} gets ${label} until end of turn`,
    } as OracleEffectStep);

    const firstLabel = `${String(choiceMatch[2] || '').trim()}/${String(choiceMatch[3] || '').trim()}`;
    const secondLabel = `${String(choiceMatch[4] || '').trim()}/${String(choiceMatch[5] || '').trim()}`;
    return withMeta({
      kind: 'choose_mode',
      minModes: 1,
      maxModes: 1,
      modes: [
        {
          label: firstLabel,
          raw: `${targetText} gets ${firstLabel} until end of turn`,
          steps: [buildModeStep(firstPower, firstToughness, firstLabel)],
        },
        {
          label: secondLabel,
          raw: `${targetText} gets ${secondLabel} until end of turn`,
          steps: [buildModeStep(secondPower, secondToughness, secondLabel)],
        },
      ],
      raw: rawClause,
    } as OracleEffectStep);
  }

  const match = workingClause.match(
    new RegExp(String.raw`^(?:then\s+)?(${MODIFY_PT_TARGET_PATTERN})\s+get(?:s)?\s+([+-]?(?:\d+|x))\s*\/\s*([+-]?(?:\d+|x))\s+(.+)$`, 'i')
  );
  if (!match) return null;

  const targetRaw = String(match[1] || '').trim().toLowerCase();
  const powerComponent = parseSignedPtComponent(String(match[2] || ''));
  const toughnessComponent = parseSignedPtComponent(String(match[3] || ''));
  if (!powerComponent || !toughnessComponent) return null;

  let tail = normalizeOracleText(String(match[4] || ''))
    .replace(/[,.;]\s*$/g, '')
    .trim();

  const untilNextTurn = /\buntil\s+(?:the\s+end\s+of\s+)?your\s+next\s+turn\b/i.test(tail);
  const untilEot = /\buntil\s+end\s+of\s+turn\b/i.test(tail);
  const untilEndOfCombat = !untilNextTurn && !untilEot && /\buntil\s+end\s+of\s+combat\b/i.test(tail);
  if (!untilNextTurn && !untilEot && !untilEndOfCombat) return null;

  tail = tail
    .replace(/\buntil\s+(?:the\s+end\s+of\s+)?your\s+next\s+turn\b/i, '')
    .replace(/\buntil\s+end\s+of\s+turn\b/i, '')
    .replace(/\buntil\s+end\s+of\s+combat\b/i, '')
    .replace(/^,\s*/i, '')
    .trim();

  let scaler: any | undefined;
  let condition: any | undefined;
  if (tail) {
    const forEachMatch = tail.match(/^for\s+each\s+(.+)$/i);
    if (forEachMatch) {
      const eachRaw = `for each ${String(forEachMatch[1] || '').trim()}`.trim();
      scaler = /^for\s+each\s+card\s+revealed\s+this\s+way$/i.test(eachRaw)
        ? { kind: 'per_revealed_this_way' }
        : /^for\s+each\s+creature\s+blocking\s+it$/i.test(eachRaw)
          ? { kind: 'per_creature_blocking_it' }
          : /^for\s+each\s+basic\s+land\s+type\s+among\s+lands\s+you\s+control$/i.test(eachRaw)
            ? { kind: 'per_basic_land_type_among_lands_you_control' }
              : /^for\s+each\s+artifact\s+you\s+control$/i.test(eachRaw)
                ? { kind: 'per_artifact_you_control' }
                : /^for\s+each\s+creature\s+tapped\s+this\s+way$/i.test(eachRaw)
                  ? { kind: 'per_creature_tapped_this_way' }
                  : /^for\s+each\s+other\s+attacking\s+aurochs$/i.test(eachRaw)
                    ? { kind: 'per_other_attacking_aurochs' }
                    : { kind: 'reference_scaler', raw: eachRaw };
    } else {
      const ifMatch = tail.match(/^if\s+(.+)$/i);
      if (ifMatch) {
        condition = { kind: 'if', raw: String(ifMatch[1] || '').trim() };
      } else {
        const asLongAsMatch = tail.match(/^as\s+long\s+as\s+(.+)$/i);
        if (asLongAsMatch) {
          condition = { kind: 'as_long_as', raw: String(asLongAsMatch[1] || '').trim() };
        } else {
          const whereMatch = tail.match(/^where\s+(.+)$/i);
          if (whereMatch) {
            condition = { kind: 'where', raw: String(whereMatch[1] || '').trim() };
          }
        }
      }
    }
  }

  if (tail && !scaler && !condition) return null;

  const step: any = {
    kind: 'modify_pt',
    target: parseModifyPtTarget(targetRaw),
    power: powerComponent.value,
    toughness: toughnessComponent.value,
    ...(powerComponent.usesX ? { powerUsesX: true } : {}),
    ...(toughnessComponent.usesX ? { toughnessUsesX: true } : {}),
    duration: untilNextTurn ? 'until_next_turn' : untilEndOfCombat ? 'end_of_combat' : 'end_of_turn',
    raw: rawClause,
  };
  if (scaler) step.scaler = scaler;
  if (condition) step.condition = condition;
  return withMeta(step as OracleEffectStep);
}

function parseSwitchTarget(raw: string): any {
  const targetRaw = String(raw || '').trim().toLowerCase();
  return targetRaw === 'the creature'
    ? { kind: 'equipped_creature' }
    : { kind: 'raw', text: targetRaw };
}

export function tryParseTemporarySetBasePtClause(params: {
  clause: string;
  rawClause: string;
  withMeta: <T extends OracleEffectStep>(step: T) => T;
}): OracleEffectStep | null {
  const { clause, rawClause, withMeta } = params;

  const parseBasePtComponent = (raw: string): { value: number; usesX: boolean } | null => {
    const normalized = String(raw || '').trim().toLowerCase();
    if (!normalized) return null;
    if (normalized === 'x') return { value: 1, usesX: true };
    if (/^\d+$/.test(normalized)) return { value: Number.parseInt(normalized, 10), usesX: false };
    return null;
  };

  const parseBasePtTarget = (raw: string): any => {
    const targetRaw = String(raw || '').trim().toLowerCase();
    return targetRaw === 'the creature'
      ? { kind: 'equipped_creature' }
      : { kind: 'raw', text: targetRaw };
  };

  const becomeMatch = clause.match(
    /^(?:until end of turn,\s+)?(.+?)\s+(?:has\s+base\s+power\s+and\s+toughness|have\s+base\s+power\s+and\s+toughness|base\s+power\s+and\s+toughness\s+becomes?|becomes?\s+base\s+power\s+and\s+toughness)\s+(\d+|x)\s*\/\s*(\d+|x)(?:\s+until end of turn)?$/i
  );
  if (becomeMatch && (/^until end of turn,/i.test(clause) || /\buntil end of turn\b/i.test(clause))) {
    const power = parseBasePtComponent(String(becomeMatch[2] || ''));
    const toughness = parseBasePtComponent(String(becomeMatch[3] || ''));
    if (!power || !toughness) return null;

    return withMeta({
      kind: 'set_base_pt',
      target: parseBasePtTarget(String(becomeMatch[1] || '').trim()),
      power: power.value,
      toughness: toughness.value,
      ...(power.usesX ? { powerUsesX: true } : {}),
      ...(toughness.usesX ? { toughnessUsesX: true } : {}),
      duration: 'end_of_turn',
      raw: rawClause,
    } as OracleEffectStep);
  }

  const match = clause.match(
    /^(?:until end of turn,\s+)?(target\s+creature(?:\s+you\s+control|\s+your\s+opponents\s+control|\s+an\s+opponent\s+controls)?|enchanted\s+creature|that\s+creature|the\s+creature|this\s+creature|this\s+permanent|it|creatures\s+you\s+control|all\s+creatures\s+you\s+control|all\s+creatures|each\s+creature)\s+ha(?:s|ve)\s+(?:the\s+)?base power and toughness\s+(\d+|x)\s*\/\s*(\d+|x)(?:\s+until end of turn)?$/i
  );
  if (!match) return null;

  const targetRaw = String(match[1] || '').trim().toLowerCase();
  const power = parseBasePtComponent(String(match[2] || ''));
  const toughness = parseBasePtComponent(String(match[3] || ''));
  if (!power || !toughness) return null;

  return withMeta({
    kind: 'set_base_pt',
    target: parseBasePtTarget(targetRaw),
    power: power.value,
    toughness: toughness.value,
    ...(power.usesX ? { powerUsesX: true } : {}),
    ...(toughness.usesX ? { toughnessUsesX: true } : {}),
    duration: 'end_of_turn',
    raw: rawClause,
  } as OracleEffectStep);
}
