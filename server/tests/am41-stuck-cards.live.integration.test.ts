import { beforeAll, describe, expect, it } from 'vitest';

import { sweepOneCard, calibrateSweepNoise } from '../scripts/outcome-sweep/sweepDriver.js';
import { initOutcomeSweepHarness, installSweepConsoleCapture } from '../scripts/outcome-sweep/sweepHarness.js';
import { parseSweepArgs, selectSweepCards } from '../scripts/outcome-sweep/sweepSelect.js';
import { games } from '../src/socket/socket.js';

// AM-41: the full_1212 "stuck" cards through the live outcome-sweep harness (real socket/engine paths).
process.env.MTGEDH_SKIP_HOOK_FAILURE_CHECK = '1';

const STUCK_19 = [
  'Aerial Volley', 'Deft Dismissal', 'Fire at Will',
  'Abyssal Harvester', 'Blood for Bones', 'Fire Prophecy', 'Lobelia Sackville-Baggins', 'Manhole Missile',
  'Mind into Matter', 'Resplendent Marshal', "Rush of Inspiration // Crackling Falls", "Summoner's Egg",
  'Vigean Intuition', 'Volcanic Spite',
  'The Celestus', 'Transcendence', 'Wedding Ring',
  'Skitterbeam Battalion', "The Apprentice's Folly",
];

type Row = { name: string; phases: Array<{ phase: string; cls: string; detail: string; changes: string[]; prompts: string[] }> };
const rows = new Map<string, Row>();

/** Cards whose activated ability needs a creature card put into a graveyard this turn. */
const NEEDS_DEATH_THIS_TURN = new Set(['Abyssal Harvester']);

/** The sweep board's graveyard cards predate this turn: have p2's seeded Bears die for real instead. */
async function withCreatureDiedThisTurn<T>(run: () => Promise<T>): Promise<T> {
  const registry = games as any;
  const set = registry.set;
  let died = 0;
  registry.set = function (id: string, game: any) {
    // The harness seeds the board synchronously right after registering the game.
    queueMicrotask(() => {
      const zone = game.state?.zones?.p2;
      const card = zone?.graveyard?.find((c: any) => c.id === 'p2_gy_0');
      if (!card) return;
      zone.graveyard = zone.graveyard.filter((c: any) => c !== card);
      zone.graveyardCount = zone.graveyard.length;
      game.state.battlefield.push({ id: 'perm_p2_gy_0', controller: 'p2', owner: 'p2', tapped: false, counters: {},
        basePower: 2, baseToughness: 2, card: { ...card, zone: 'battlefield' } });
      if (game.movePermanentToGraveyard('perm_p2_gy_0', true)) died += 1;
    });
    return set.call(registry, id, game);
  };
  try {
    const result = await run();
    expect(died, 'a creature died this turn').toBeGreaterThan(0);
    return result;
  } finally {
    delete registry.set;
  }
}

async function sweepNamed(names: string[]): Promise<void> {
  const cards = await selectSweepCards(parseSweepArgs(['--name', names.join('|'), '--exact']));
  let i = 41000;
  for (const card of cards) {
    i += 1;
    const index = i;
    const run = () => sweepOneCard(card as any, { index, timeoutMs: 30000 });
    const out: any = NEEDS_DEATH_THIS_TURN.has(String(card.name)) ? await withCreatureDiedThisTurn(run) : await run();
    rows.set(String(card.name), {
      name: String(card.name),
      phases: (out.phases || []).map((p: any) => ({
        phase: String(p.phase), cls: String(p.class ?? p.cls), detail: String(p.detail ?? ''), changes: Array.isArray(p.changes) ? p.changes.map(String) : [],
        prompts: Array.isArray(p.prompts) ? p.prompts.map(String) : [],
      })),
    });
  }
}

type Phase = Row['phases'][number] & { prompts: string[] };
type FullRow = { name: string; phases: Phase[] };

/** Sweep board graveyard cards carry no put-into-graveyard history; stamp them as put there from the battlefield this turn. */
async function sweepWithGraveyardCardsPutThereThisTurn(names: string[]): Promise<Map<string, FullRow>> {
  const stamp = (st: any) => {
    if (!st) return;
    const turn = Number(st.turnNumber ?? st.turn ?? 0) || 0;
    const piles: any[][] = [];
    for (const p of st.players || []) if (Array.isArray(p.graveyard)) piles.push(p.graveyard);
    for (const z of Object.values(st.zones || {}) as any[]) if (Array.isArray(z?.graveyard)) piles.push(z.graveyard);
    for (const pile of piles) for (const c of pile) {
      if (c && typeof c === 'object' && c.putIntoGraveyardTurn === undefined) {
        c.putIntoGraveyardTurn = turn;
        c.putIntoGraveyardFrom = 'battlefield';
      }
    }
  };
  const timer = setInterval(() => { for (const g of (games as any).values()) stamp((g as any).state); }, 1);
  const out = new Map<string, FullRow>();
  try {
    const cards = await selectSweepCards(parseSweepArgs(['--name', names.join('|'), '--exact']));
    let i = 41500;
    for (const card of cards) {
      i += 1;
      const result: any = await sweepOneCard(card as any, { index: i, timeoutMs: 30000 });
      out.set(String(card.name), {
        name: String(card.name),
        phases: (result.phases || []).map((p: any) => ({
          phase: String(p.phase), cls: String(p.class ?? p.cls), detail: String(p.detail ?? ''),
          changes: Array.isArray(p.changes) ? p.changes.map(String) : [],
          prompts: Array.isArray(p.prompts) ? p.prompts.map(String) : [],
        })),
      });
    }
  } finally {
    clearInterval(timer);
  }
  return out;
}

function describeCard(name: string): string {
  const row = rows.get(name);
  if (!row) return 'missing';
  return row.phases.map((p) => p.phase + ':' + p.cls + (p.detail ? ':' + p.detail : '')).join(' ');
}

function expectNotStuckOrThrown(name: string): void {
  const row = rows.get(name);
  expect(row, name + ' swept').toBeTruthy();
  for (const p of row!.phases) {
    expect(['stuck', 'throw'], name + ' ' + describeCard(name)).not.toContain(p.cls);
  }
}

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('AM-41 stuck sweep cards (%s)', (_label, primary) => {
  beforeAll(async () => {
    if (primary === '1') {
      process.env.ORACLE_IR_SPELL_PRIMARY = '1';
      process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    } else {
      delete process.env.ORACLE_IR_SPELL_PRIMARY;
      delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
    }
    installSweepConsoleCapture(false);
    await initOutcomeSweepHarness();
    await calibrateSweepNoise();
    await sweepNamed(STUCK_19);
    for (const name of STUCK_19) console.log('[am41 ' + _label + '] ' + name + ' => ' + describeCard(name));
  }, 600000);

  it.each(STUCK_19)('%s no longer gets stuck or throws in any phase', (name) => {
    expectNotStuckOrThrown(name);
  });

  it('Lobelia Sackville-Baggins does not ask for opponent graveyard cards that were not put there this turn', () => {
    const cast = rows.get('Lobelia Sackville-Baggins')?.phases.find((p) => p.phase === 'cast');
    expect(cast, describeCard('Lobelia Sackville-Baggins')).toBeTruthy();
    expect(cast!.prompts, JSON.stringify(cast!.prompts)).not.toContain('graveyard_selection');
  });

  it('Lobelia Sackville-Baggins exiles an opponent creature card put into the graveyard from the battlefield this turn and makes Treasures', async () => {
    const stamped = await sweepWithGraveyardCardsPutThereThisTurn(['Lobelia Sackville-Baggins']);
    const cast = stamped.get('Lobelia Sackville-Baggins')?.phases.find((p) => p.phase === 'cast');
    expect(cast, JSON.stringify(stamped.get('Lobelia Sackville-Baggins'))).toBeTruthy();
    expect(cast!.cls, JSON.stringify(cast)).toBe('ok');
    expect(cast!.changes, JSON.stringify(cast!.changes)).toContain('zone:p2.graveyard +0 -1');
    expect(cast!.changes.filter((c) => c === 'perm:+Treasure').length, JSON.stringify(cast!.changes)).toBe(2);
  }, 120000);

  it('Abyssal Harvester exiles a creature card put into a graveyard this turn and makes a Nightmare token copy', async () => {
    const stamped = rows;
    const activate = stamped.get('Abyssal Harvester')?.phases.find((p) => p.phase === 'activate');
    expect(activate, JSON.stringify(stamped.get('Abyssal Harvester'))).toBeTruthy();
    expect(activate!.cls, JSON.stringify(activate)).toBe('ok');
    expect(activate!.changes, JSON.stringify(activate!.changes)).toContain('zone:p2.graveyard +0 -1');
    expect(activate!.changes, JSON.stringify(activate!.changes)).toContain('zone:p2.exile +1 -0');
    expect(activate!.changes.some((c) => c === 'perm:+Grizzly Bears'), JSON.stringify(activate!.changes)).toBe(true);
  }, 120000);

  it('Wedding Ring makes exactly one token copy (copies are not cast)', () => {
    const cast = rows.get('Wedding Ring')?.phases.find((p) => p.phase === 'cast');
    expect(cast, describeCard('Wedding Ring')).toBeTruthy();
    // Sweep changes list the token copy, not the cast permanent itself.
    expect(cast!.changes.filter((c) => c === 'perm:+Wedding Ring').length, JSON.stringify(cast!.changes)).toBe(1);
  });

  it('Skitterbeam Battalion makes exactly two token copies (copies are not cast)', () => {
    const cast = rows.get('Skitterbeam Battalion')?.phases.find((p) => p.phase === 'cast');
    expect(cast, describeCard('Skitterbeam Battalion')).toBeTruthy();
    expect(cast!.changes.filter((c) => c === 'perm:+Skitterbeam Battalion').length, JSON.stringify(cast!.changes)).toBe(2);
  });

  it("The Apprentice's Folly copies the chosen creature, not itself", () => {
    const cast = rows.get("The Apprentice's Folly")?.phases.find((p) => p.phase === 'cast');
    expect(cast, describeCard("The Apprentice's Folly")).toBeTruthy();
    expect(cast!.changes.filter((c) => c === "perm:+The Apprentice's Folly").length, JSON.stringify(cast!.changes)).toBe(0);
    expect(cast!.changes.some((c) => /^perm:\+/.test(c)), JSON.stringify(cast!.changes)).toBe(true);
  });
});
