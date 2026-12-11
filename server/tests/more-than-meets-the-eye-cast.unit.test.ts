import { describe, expect, it } from 'vitest';

import { buildAlternateCostPaymentExtrasForCast } from '../src/socket/game-actions-handlers/gameActionsCommandZoneAndAlternateCastCosts.js';
import {
  resolveAndApplyEnterFace,
  stampMoreThanMeetsTheEyeCast,
} from '../src/state/modules/enterBattlefieldFaceApplication.js';

const ORACLE = 'More Than Meets the Eye {R}{W} (You may cast this card converted for {R}{W}.)';

function arceeCard() {
  return {
    name: 'Arcee, Sharpshooter',
    type_line: 'Legendary Artifact Creature — Robot',
    layout: 'transform',
    oracle_text: ORACLE,
    card_faces: [
      {
        name: 'Arcee, Sharpshooter',
        type_line: 'Legendary Artifact Creature — Robot',
        oracle_text: ORACLE,
        power: '2',
        toughness: '2',
      },
      {
        name: 'Arcee, Acrobatic Coupe',
        type_line: 'Legendary Artifact — Vehicle',
        oracle_text: 'Crew 1',
      },
    ],
  };
}

describe('More Than Meets the Eye cast', () => {
  it('offers the converted cast from hand for the printed cost', () => {
    const extras = buildAlternateCostPaymentExtrasForCast(ORACLE, 'hand', {} as any);
    expect(extras.extraAlternateCosts?.find((entry) => entry.id === 'more-than-meets-the-eye')).toMatchObject({
      manaCost: '{W}{R}',
    });
  });

  it('enters as the back face once, and a normal cast stays the front face', () => {
    const converted = { card: arceeCard() };
    stampMoreThanMeetsTheEyeCast(converted, 'more-than-meets-the-eye');
    const permanent = { id: 'arcee', controller: 'p1', card: arceeCard() };
    const decision = resolveAndApplyEnterFace(permanent, { sourceZone: 'stack', extra: converted });
    expect(decision.outcome).toBe('enter_back_face');
    expect(permanent.card.name).toBe('Arcee, Acrobatic Coupe');

    const front = { id: 'arcee-front', controller: 'p1', card: arceeCard() };
    const plain = resolveAndApplyEnterFace(front, { sourceZone: 'stack', extra: { card: arceeCard() } });
    expect(plain.outcome).toBe('enter_default');
    expect(front.card.name).toBe('Arcee, Sharpshooter');
  });
});
