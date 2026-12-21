import { describe, expect, it } from 'vitest';
import { normalizeZoneAndPlayerTargetOption, targetZoneBadgeLabel } from './targetSelectionZonePresentation';
import { summarizeDelayedSpellCopies } from '../components/DelayedSpellCopyPendingPill';

const view = {
  players: [{ id: 'p1', name: 'A2' }, { id: 'p2', name: 'Bob' }],
  zones: {
    p2: {
      exile: [{ id: 'ex1', name: 'Sol Ring', type_line: 'Artifact', image_uris: { small: 'sol-small' } }],
      graveyard: [],
    },
  },
};
const names = { p1: 'A2', p2: 'Bob' };

describe('AM-33 TARGET_SELECTION exile and player targets', () => {
  it('Riftsweeper shape: exile target becomes a card with owner name and Exile badge', () => {
    const raw = { id: 'ex1', label: 'Sol Ring', description: 'Artifact', imageUrl: 'sol-small', zoneOwnerId: 'p2', zone: 'exile' };
    const mapped = { id: 'ex1', type: 'permanent', name: 'Sol Ring', imageUrl: 'sol-small', zone: 'exile' };
    const out: any = normalizeZoneAndPlayerTargetOption(raw, mapped, view, names);
    expect(out.type).toBe('card');
    expect(out.owner).toBe('p2');
    expect(out.ownerName).toBe('Bob');
    expect(out.imageUrl).toBe('sol-small');
    expect(targetZoneBadgeLabel(out)).toBe('Exile');
  });

  it('Koh / Dauthi shape: exile target without image gets the image and card from the viewer zones', () => {
    const raw = { id: 'ex1', name: 'Sol Ring', type: 'card', zone: 'exile' };
    const mapped = { id: 'ex1', type: 'card', name: 'Sol Ring', zone: 'exile' };
    const out: any = normalizeZoneAndPlayerTargetOption(raw, mapped, view, names);
    expect(out.imageUrl).toBe('sol-small');
    expect(out.card?.name).toBe('Sol Ring');
    expect(out.ownerName).toBe('Bob');
    expect(out.typeLine).toBe('Artifact');
  });

  it('player target named by its raw id shows the player name; named players unchanged', () => {
    const out: any = normalizeZoneAndPlayerTargetOption({ id: 'p2' }, { id: 'p2', type: 'player', name: 'p2' }, view, names);
    expect(out.name).toBe('Bob');
    const named: any = normalizeZoneAndPlayerTargetOption({ id: 'p1' }, { id: 'p1', type: 'player', name: 'A2' }, view, names);
    expect(named.name).toBe('A2');
  });

  it('battlefield permanents get no zone badge', () => {
    const mapped = { id: 'perm1', type: 'permanent', name: 'Bear' };
    const out: any = normalizeZoneAndPlayerTargetOption({ id: 'perm1' }, mapped, view, names);
    expect(out).toEqual(mapped);
    expect(targetZoneBadgeLabel(out)).toBeNull();
  });
});

describe('AM-33 next-cast copy pending pill', () => {
  it('summarizes pending copies for you and ignores effect riders', () => {
    const entries = [
      { controllerId: 'p1', spellType: 'instant_or_sorcery', sourceName: 'Doublecast', allowRetargeting: false },
      { controllerId: 'p1', spellType: 'any', sourceName: 'Ride the Avalanche', effect: 'draw a card' },
    ];
    const s = summarizeDelayedSpellCopies(entries, view.players, 'p1');
    expect(s?.text).toBe('Copy pending');
    expect(s?.count).toBe(1);
    expect(s?.title).toContain('Doublecast');
  });

  it('names the other player and counts multiple copies; null when nothing pending', () => {
    const entries = [
      { controllerId: 'p2', spellType: 'instant', sourceName: 'Chain' },
      { controllerId: 'p2', spellType: 'instant', sourceName: 'Chain' },
    ];
    expect(summarizeDelayedSpellCopies(entries, view.players, 'p1')?.text).toBe('Copy pending: Bob \u00d72');
    expect(summarizeDelayedSpellCopies([], view.players, 'p1')).toBeNull();
    expect(summarizeDelayedSpellCopies(undefined, view.players, 'p1')).toBeNull();
  });
});
