/**
 * Origin parent: server/src/state/modules/staticEffectSpecOracleParsing.ts
 * Cluster: "During your turn, creatures you control get +N/+N" and the
 *   other-creatures / other-than-your-turn counterparts.
 * Public: pushDuringYourTurnAnthemSpecs
 * Leaf must not import staticEffectSpecOracleParsing.ts.
 */

import type { StaticEffectSpec } from '../staticEffectSpec.js';
import {
  buildSpec,
  parseBuffSegment,
  type StaticEffectSpecSource,
} from './staticEffectSpecOracleParseHelpers.js';

export function pushDuringYourTurnAnthemSpecs(
  specs: StaticEffectSpec[],
  source: StaticEffectSpecSource,
  oracle: string,
): void {
  const text = String(oracle || '').toLowerCase().replace(/\u2019/g, "'");
  const yourTurn = text.match(/during your turn, creatures you control get ([+-]\d+\s*\/\s*[+-]\d+)/);
  if (yourTurn) {
    const buff = parseBuffSegment(yourTurn[1] || '');
    if (buff) {
      specs.push(buildSpec(
        source,
        'during-your-turn-creatures-anthem',
        { kind: 'creatures_you_control' },
        { power: buff.power, toughness: buff.toughness },
        { kind: 'during_source_controller_turn' },
      ));
    }
  }

  const otherTurn = text.match(/during turns other than yours, creatures you control get ([+-]\d+\s*\/\s*[+-]\d+)/);
  if (otherTurn) {
    const buff = parseBuffSegment(otherTurn[1] || '');
    if (buff) {
      specs.push(buildSpec(
        source,
        'other-turns-creatures-anthem',
        { kind: 'creatures_you_control' },
        { power: buff.power, toughness: buff.toughness },
        { kind: 'not_during_source_controller_turn' },
      ));
    }
  }

  const otherCreatures = text.match(/during your turn, other creatures you control get ([+-]\d+\s*\/\s*[+-]\d+)/);
  if (otherCreatures) {
    const buff = parseBuffSegment(otherCreatures[1] || '');
    if (buff) {
      specs.push(buildSpec(
        source,
        'during-your-turn-other-creatures-anthem',
        { kind: 'other_creatures_you_control' },
        { power: buff.power, toughness: buff.toughness },
        { kind: 'during_source_controller_turn' },
      ));
    }
  }
}
