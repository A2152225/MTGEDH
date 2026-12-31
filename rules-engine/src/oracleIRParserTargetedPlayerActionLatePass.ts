/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite residual "target opponent/player …" grant_static dumps into
 *   executable skip / lose / emblem / choose / pile / reveal-until / targeted_player_action steps.
 * Public: rewriteTargetedPlayerActionResidualSteps, rewriteTargetedPlayerActionResidualAbilities
 * Leaf must not import oracleIR.ts or oracleIRParserParseOracleTextToIRLatePasses.ts.
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import type { OraclePlayerSelector, OracleQuantity } from './oracleIR-handlers/oracleIRSharedTypes';

function normalizeClause(raw: unknown): string {
  return String(raw || '')
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[.]+$/g, '')
    .trim();
}

function stepRaw(step: OracleEffectStep | undefined): string {
  return normalizeClause((step as { raw?: unknown } | undefined)?.raw);
}

function isResidualDump(step: OracleEffectStep): boolean {
  return step.kind === 'grant_static_ability' || step.kind === 'unknown';
}

function whoFromSubject(raw: string): OraclePlayerSelector {
  const text = raw.toLowerCase();
  if (/\bits controller\b|\bthat creature's controller\b|\bits owner\b/.test(text)) {
    return { kind: 'target_player' };
  }
  if (/\btarget player\b/.test(text)) return { kind: 'target_player' };
  return { kind: 'target_opponent' };
}

function sequenceOf(step: OracleEffectStep): { sequence?: 'then' } {
  return (step as { sequence?: 'then' }).sequence ? { sequence: 'then' } : {};
}

function numberWord(token: string): number | null {
  const words: Record<string, number> = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
    six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  };
  const lower = token.toLowerCase();
  if (words[lower] !== undefined) return words[lower]!;
  const parsed = Number.parseInt(lower, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function qtyFromToken(token: string): OracleQuantity {
  if (/^x$/i.test(token)) return { kind: 'x' };
  const value = numberWord(token);
  return value != null ? { kind: 'number', value } : { kind: 'reference_amount', raw: token };
}

function actionStep(
  step: OracleEffectStep,
  action: Extract<OracleEffectStep, { kind: 'targeted_player_action' }>['action'],
  extra: Partial<Extract<OracleEffectStep, { kind: 'targeted_player_action' }>> = {},
): OracleEffectStep {
  const raw = stepRaw(step) || String(step.raw || '');
  return {
    kind: 'targeted_player_action',
    who: extra.who || whoFromSubject(raw),
    action,
    raw,
    ...sequenceOf(step),
    ...extra,
  } as OracleEffectStep;
}

function parseSkipOrLoseOrEmblem(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  if (!raw) return null;
  const seq = sequenceOf(step);

  const skipCombat = raw.match(
    /^(target (?:opponent|player)|that player) skips (?:all combat phases of (?:their|his or her) next turn|(?:their|his or her) next combat phase(?: this turn)?)$/i,
  );
  if (skipCombat) {
    const all = /all combat phases/i.test(raw);
    const thisTurn = /this turn/i.test(raw);
    return {
      kind: 'skip_next_combat_phase',
      who: whoFromSubject(raw),
      ...(all ? { allCombatPhases: true } : {}),
      ...(thisTurn ? { thisTurn: true } : {}),
      raw,
      ...seq,
    } as OracleEffectStep;
  }

  const skipTurns = raw.match(
    /^(target (?:opponent|player)) skips (?:their|his or her) next (x|\d+|one|two|three|four|five) turns(?:, where x is .+)?$/i,
  );
  if (skipTurns) {
    const token = String(skipTurns[2] || '1');
    const amount: OracleQuantity = /^x$/i.test(token)
      ? { kind: 'reference_amount', raw: 'the number of coins that came up heads' }
      : qtyFromToken(token);
    return {
      kind: 'skip_next_turn',
      who: whoFromSubject(raw),
      amount,
      raw,
      ...seq,
    } as OracleEffectStep;
  }

  if (/^(target (?:player|opponent)) loses the game$/i.test(raw)) {
    return { kind: 'lose_game', who: whoFromSubject(raw), raw, ...seq } as OracleEffectStep;
  }

  if (/^during target player's next turn, each creature that player controls attacks if able$/i.test(raw)) {
    return {
      kind: 'grant_temporary_ability',
      target: { kind: 'raw', text: 'each creature that player controls' },
      duration: 'until_next_turn',
      effectText: ['attacks if able'],
      raw,
      ...seq,
    } as OracleEffectStep;
  }

  const emblem = raw.match(
    /^(target (?:player|opponent)) gets an emblem with "(.+)$/i,
  );
  if (emblem) {
    const ability = String(emblem[2] || '').replace(/"$/g, '').trim();
    if (!ability) return null;
    return {
      kind: 'create_emblem',
      who: whoFromSubject(raw),
      abilities: [ability],
      raw,
      ...seq,
    } as OracleEffectStep;
  }

  if (/^(target (?:opponent|player)) chooses a number$/i.test(raw)) {
    return {
      kind: 'choose_number',
      who: whoFromSubject(raw),
      min: 0,
      max: 20,
      raw,
      ...seq,
    } as OracleEffectStep;
  }

  if (/^(target (?:player|opponent)) chooses a card name$/i.test(raw)) {
    return {
      kind: 'choose_card_name',
      who: whoFromSubject(raw),
      raw,
      ...seq,
    } as OracleEffectStep;
  }

  return null;
}

function parseRevealUntil(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  const seq = sequenceOf(step);

  const fourLands = raw.match(
    /^(target (?:opponent|player)) reveals cards from the top of their library until (four|four land cards are revealed|\d+ land cards are revealed)/i,
  );
  if (/until four land cards are revealed$/i.test(raw) || /until \d+ land cards are revealed$/i.test(raw)) {
    const count = /until four /i.test(raw) ? 4 : Number((raw.match(/until (\d+) land/i) || [])[1] || 4);
    return {
      kind: 'reveal_top',
      who: whoFromSubject(raw),
      amount: { kind: 'reference_amount', raw: `until they reveal ${count} land cards` },
      raw,
      ...seq,
    } as OracleEffectStep;
  }
  void fourLands;

  if (/reveals cards from the top of their library until they reveal a card with mana value equal to 1 plus the exiled spell's mana value$/i.test(raw)) {
    return {
      kind: 'reveal_top',
      who: whoFromSubject(raw),
      amount: { kind: 'reference_amount', raw: 'until they reveal a card with mana value equal to 1 plus the exiled spell mana value' },
      raw,
      ...seq,
    } as OracleEffectStep;
  }

  if (/reveals cards from the top of their library until an artifact card or x cards are revealed/i.test(raw)) {
    return {
      kind: 'reveal_top',
      who: whoFromSubject(raw),
      amount: { kind: 'reference_amount', raw: 'until they reveal an artifact card or x cards' },
      raw,
      ...seq,
    } as OracleEffectStep;
  }

  return null;
}

function parseTargetedAction(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  if (!raw) return null;
  const who = whoFromSubject(raw);

  const chooseXHand = raw.match(/^(target (?:opponent|player)) chooses (x|\d+|one|two|three) cards from their hand$/i);
  if (chooseXHand) {
    return actionStep(step, 'choose_cards', { who, amount: qtyFromToken(String(chooseXHand[2])), zone: 'hand', filterRaw: 'card' });
  }

  if (/^(target (?:player|opponent)) chooses a card in their hand and discards the rest$/i.test(raw)) {
    return actionStep(step, 'choose_and_discard_rest', { who, amount: { kind: 'number', value: 1 }, zone: 'hand' });
  }

  if (/^(target (?:opponent|player)) chooses one of those cards$/i.test(raw)) {
    return actionStep(step, 'choose_revealed', { who, amount: { kind: 'number', value: 1 }, zone: 'revealed' });
  }

  if (/^repeat this process except that opponent can't choose a card already chosen/i.test(raw)) {
    return actionStep(step, 'choose_from_graveyard', {
      who: { kind: 'target_opponent' },
      amount: { kind: 'number', value: 1 },
      zone: 'graveyard',
      filterRaw: 'card',
    });
  }

  const gyChoose = raw.match(
    /^(target (?:opponent|player)) chooses (?:one of the top two cards of your graveyard|an artifact card in their graveyard|a card in your graveyard)$/i,
  );
  if (gyChoose) {
    return actionStep(step, 'choose_from_graveyard', {
      who,
      amount: { kind: 'number', value: 1 },
      zone: 'graveyard',
      filterRaw: /artifact/i.test(raw) ? 'artifact card' : 'card',
    });
  }

  if (/^(target (?:opponent|player)) chooses any number of creatures they control$/i.test(raw)) {
    return actionStep(step, 'choose_permanents', {
      who,
      amount: { kind: 'reference_amount', raw: 'any number' },
      zone: 'battlefield',
      filterRaw: 'creature they control',
    });
  }

  if (/^(target (?:player|opponent)) chooses a creature they control and puts two \+1\/\+1 counters on it$/i.test(raw)) {
    return actionStep(step, 'choose_creature_put_counters', {
      who,
      amount: { kind: 'number', value: 2 },
      zone: 'battlefield',
      filterRaw: 'creature they control',
    });
  }

  const maySac = raw.match(
    /^(?:iii - )?(target (?:opponent|player)) may sacrifice (two |a |an )?(.+)$/i,
  );
  if (maySac || /^(?:its|their) controller may sacrifice it$/i.test(raw) || /^its controller may sacrifice it$/i.test(raw)) {
    const two = /sacrifice two /i.test(raw);
    return actionStep(step, 'may_sacrifice', {
      who: /controller may sacrifice/i.test(raw) ? { kind: 'target_player' } : who,
      amount: { kind: 'number', value: two ? 2 : 1 },
      filterRaw: raw.replace(/^.*may sacrifice\s+/i, ''),
      optional: true,
    });
  }

  if (/^its owner may put it on top of their library$/i.test(raw)) {
    return actionStep(step, 'may_put_on_library', { who: { kind: 'target_player' }, optional: true });
  }

  if (/^if they didn't put the card on top of their library, they put it on the bottom$/i.test(raw)) {
    return {
      kind: 'conditional',
      condition: { kind: 'if', raw: "they don't" },
      steps: [{
        kind: 'move_zone',
        what: { kind: 'raw', text: 'it' },
        to: 'library',
        toRaw: 'the bottom of their library',
        libraryPlacement: 'bottom',
        raw: 'they put it on the bottom of their library',
      }],
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }

  if (/^(target (?:opponent|player)) may choose to put those cards into your hand$/i.test(raw)) {
    return actionStep(step, 'may_put_revealed_in_hand', { who, optional: true, zone: 'revealed' });
  }

  if (/^its controller may pay 1 life$/i.test(raw)) {
    return actionStep(step, 'may_pay_life', {
      who: { kind: 'target_player' },
      amount: { kind: 'number', value: 1 },
      optional: true,
    });
  }

  if (/^(target (?:opponent|player)) may put a creature card from their hand onto the battlefield$/i.test(raw)) {
    return actionStep(step, 'put_creature_from_hand', { who, optional: true, zone: 'hand', filterRaw: 'creature card' });
  }

  if (/^(target (?:opponent|player)) guesses whether a card with that name is in your hand$/i.test(raw)) {
    return actionStep(step, 'guess_in_hand', { who });
  }

  if (/^(target (?:opponent|player)) exiles a creature they control and their graveyard$/i.test(raw)) {
    return actionStep(step, 'exile_creature_and_graveyard', { who });
  }

  if (/^(target (?:opponent|player)) exiles the top half of their library, rounded up$/i.test(raw)) {
    return actionStep(step, 'exile_top_half_library', { who, zone: 'library' });
  }

  if (/^(target (?:opponent|player)) loses all counters$/i.test(raw)) {
    return actionStep(step, 'lose_all_counters', { who });
  }

  if (/^(target opponent chosen at random) gains control of this enchantment$/i.test(raw)) {
    return actionStep(step, 'gain_control_of_source', { who: { kind: 'target_opponent' } });
  }

  if (/^(target opponent whose turn it is) puts target nonlegendary creature card from your graveyard onto the battlefield under their control$/i.test(raw)) {
    return actionStep(step, 'put_graveyard_creature_onto_battlefield', {
      who: { kind: 'target_opponent' },
      zone: 'graveyard',
      filterRaw: 'nonlegendary creature card',
    });
  }

  if (/^(target (?:opponent|player)) may choose one of the exiled cards and put it onto the battlefield under their control$/i.test(raw)) {
    return actionStep(step, 'choose_exiled_put_battlefield', { who, optional: true, zone: 'exile' });
  }

  if (/^(target (?:opponent|player)) looks at the top card of your library$/i.test(raw)) {
    return actionStep(step, 'look_exile_library', {
      who,
      amount: { kind: 'number', value: 1 },
      zone: 'library',
    });
  }

  return null;
}

function rewritePileSequence(
  steps: readonly OracleEffectStep[],
  index: number,
): { readonly steps: readonly OracleEffectStep[]; readonly consumed: number } | null {
  const current = steps[index];
  if (!current || !isResidualDump(current)) return null;
  const raw = stepRaw(current);
  const pile = raw.match(
    /^(target (?:opponent|player)) looks at the top (three|four|\d+) cards of your library and separates them into a face-down pile and a face-up pile$/i,
  );
  if (!pile) return null;
  const next = steps[index + 1];
  const nextRaw = stepRaw(next);
  const consumeMove = Boolean(next && /put one pile into your hand and the other into your graveyard/i.test(nextRaw));
  return {
    consumed: consumeMove ? 2 : 1,
    steps: [{
      kind: 'choose_pile',
      chooser: whoFromSubject(raw),
      source: 'top_library',
      chosenDestination: 'hand',
      otherDestination: 'graveyard',
      raw: consumeMove ? `${raw}. ${nextRaw}` : raw,
      ...sequenceOf(current),
    } as OracleEffectStep],
  };
}

function rewriteRevealFollowup(
  steps: readonly OracleEffectStep[],
  index: number,
): { readonly steps: readonly OracleEffectStep[]; readonly consumed: number } | null {
  const current = steps[index];
  if (!current) return null;
  const reveal = parseRevealUntil(current);
  if (!reveal) return null;
  const next = steps[index + 1];
  const nextRaw = stepRaw(next);
  const gyDump = Boolean(next && isResidualDump(next) && /puts all cards revealed this way into their graveyard/i.test(nextRaw));
  const out: OracleEffectStep[] = [reveal];
  if (gyDump) {
    out.push({
      kind: 'move_zone',
      what: { kind: 'raw', text: 'all cards revealed this way' },
      to: 'graveyard',
      toRaw: "their graveyard",
      who: whoFromSubject(stepRaw(current)),
      raw: nextRaw,
    } as OracleEffectStep);
  }
  return { consumed: gyDump ? 2 : 1, steps: out };
}

function rewriteLookExileFollowup(
  steps: readonly OracleEffectStep[],
  index: number,
): { readonly steps: readonly OracleEffectStep[]; readonly consumed: number } | null {
  const current = steps[index];
  if (!current || !isResidualDump(current)) return null;
  if (!/look at the top ten cards of your library, exile up to two creature cards from among them/i.test(stepRaw(current))) {
    return null;
  }
  return {
    consumed: 1,
    steps: [{
      kind: 'look_choose_from_top',
      who: { kind: 'you' },
      amount: { kind: 'number', value: 10 },
      selectorText: 'creature card',
      destination: 'exile',
      maxChoose: 2,
      minChoose: 0,
      raw: stepRaw(current),
      ...sequenceOf(current),
    } as OracleEffectStep],
  };
}

function rewriteControllerLookTheirLibrary(
  steps: readonly OracleEffectStep[],
  index: number,
): { readonly steps: readonly OracleEffectStep[]; readonly consumed: number } | null {
  const current = steps[index];
  if (!current) return null;
  if (current.kind !== 'unknown' && !isResidualDump(current)) return null;
  const raw = stepRaw(current);
  const look = raw.match(/^(?:you look at|look at) the top (two|\d+) cards of their library$/i);
  if (!look) return null;
  const amount = qtyFromToken(String(look[1] || '2'));
  return {
    consumed: 1,
    steps: [{
      kind: 'look_top',
      who: { kind: 'target_opponent' },
      amount,
      raw,
      ...sequenceOf(current),
    } as OracleEffectStep],
  };
}

function repairTruncatedFollowups(step: OracleEffectStep, previous?: OracleEffectStep): OracleEffectStep {
  if (step.kind === 'reveal_top' && /reveals the top card of their library/i.test(stepRaw(step))) {
    // An explicit subject ("each player reveals ...", "target opponent reveals ...") names who reveals.
    // Only a subjectless or anaphoric reveal ("then reveals ...", "that player reveals ...") is rebound.
    const subject = stepRaw(step).match(/(?:^|[\s,])(each player|each opponent|target opponent|target player) reveals the top card of their library/i);
    const kind = subject ? subject[1].toLowerCase().replace(/\s+/, '_') : 'target_player';
    // "The owner of target permanent shuffles it into their library, then reveals ..." shares that owner subject.
    // Other shared subjects ("target player chooses a card name, then reveals ...") still rebind below.
    const shared = !subject && /^(?:then|and)\s+reveals\b/i.test(stepRaw(step).trim()) && previous
      ? stepRaw(previous).match(/(?:^|,\s*)the (owner|controller) of (?:target|that|up to)\b/i)
      : null;
    if (shared) return { ...(step as object), who: { kind: shared[1].toLowerCase() + '_of_referenced_object' } } as OracleEffectStep;
    return { ...(step as object), who: { kind } } as OracleEffectStep;
  }
  if (step.kind !== 'conditional') return step;
  const raw = stepRaw(step);
  const inner = [...((step as { steps?: readonly OracleEffectStep[] }).steps || [])];
  let elseSteps = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps
    ? [...((step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps || [])]
    : undefined;
  let changed = false;

  if (/put those cards into your graveyard and draw/i.test(raw) && !inner.some((entry) => entry.kind === 'move_zone')) {
    inner.unshift({
      kind: 'move_zone',
      what: { kind: 'raw', text: 'those cards' },
      to: 'graveyard',
      toRaw: 'your graveyard',
      who: { kind: 'you' },
      raw: 'put those cards into your graveyard',
    } as OracleEffectStep);
    changed = true;
  }

  const loseAndDraw = raw.match(/they lose (two|\d+) life and you draw/i);
  if (loseAndDraw && !inner.some((entry) => entry.kind === 'lose_life')) {
    inner.unshift({
      kind: 'lose_life',
      who: { kind: 'target_opponent' },
      amount: qtyFromToken(String(loseAndDraw[1] || '2')),
      raw: `they lose ${loseAndDraw[1]} life`,
    } as OracleEffectStep);
    changed = true;
  }

  if (
    /that card has the chosen name/i.test(String((step as { condition?: { raw?: string } }).condition?.raw || raw))
    && elseSteps
    && !elseSteps.some((entry) => entry.kind === 'move_zone')
    && elseSteps.some((entry) => entry.kind === 'deal_damage')
  ) {
    elseSteps = [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'that card' },
      to: 'graveyard',
      toRaw: 'their graveyard',
      who: { kind: 'target_player' },
      raw: 'they put it into their graveyard',
    } as OracleEffectStep, ...elseSteps];
    changed = true;
  }

  if (!changed) return step;
  return {
    ...(step as object),
    steps: inner,
    ...(elseSteps ? { elseSteps } : {}),
  } as unknown as OracleEffectStep;
}

function rewriteVulcanLookExile(
  steps: readonly OracleEffectStep[],
  index: number,
): { readonly steps: readonly OracleEffectStep[]; readonly consumed: number } | null {
  const current = steps[index];
  if (!current || !isResidualDump(current)) return null;
  if (!/^(target (?:opponent|player)) looks at the top card of your library$/i.test(stepRaw(current))) return null;
  const next = steps[index + 1];
  const nextRaw = stepRaw(next);
  const consumeExile = Boolean(next && /then exiles it face down/i.test(nextRaw));
  return {
    consumed: consumeExile ? 2 : 1,
    steps: [{
      kind: 'targeted_player_action',
      who: whoFromSubject(stepRaw(current)),
      action: 'look_exile_library',
      amount: { kind: 'number', value: 1 },
      zone: 'library',
      raw: consumeExile ? `${stepRaw(current)}, ${nextRaw}` : stepRaw(current),
      ...sequenceOf(current),
    } as OracleEffectStep],
  };
}

function rewriteExtractBrainLook(step: OracleEffectStep): OracleEffectStep | null {
  if (!isResidualDump(step)) return null;
  if (!/^look at those cards$/i.test(stepRaw(step))) return null;
  return {
    kind: 'reveal_hand',
    who: { kind: 'target_opponent' },
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function rewriteOneStep(step: OracleEffectStep, previous?: OracleEffectStep): OracleEffectStep {
  if (step.kind === 'choose_mode') {
    const modes = ((step as { modes?: readonly { steps?: readonly OracleEffectStep[] }[] }).modes || []).map((mode) => ({
      ...mode,
      steps: rewriteTargetedPlayerActionResidualSteps(mode.steps || []),
    }));
    return { ...(step as object), modes } as unknown as OracleEffectStep;
  }
  if (step.kind === 'conditional') {
    const inner = rewriteTargetedPlayerActionResidualSteps((step as { steps?: readonly OracleEffectStep[] }).steps || []);
    const elseSteps = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps;
    return repairTruncatedFollowups({
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps: rewriteTargetedPlayerActionResidualSteps(elseSteps) } : {}),
    } as OracleEffectStep);
  }
  return repairTruncatedFollowups(step, previous);
}

function tryRewriteDump(step: OracleEffectStep): OracleEffectStep | null {
  if (!isResidualDump(step) && step.kind !== 'conditional') return null;
  if (step.kind === 'conditional') return null;
  return parseSkipOrLoseOrEmblem(step)
    || parseRevealUntil(step)
    || parseTargetedAction(step)
    || rewriteExtractBrainLook(step);
}

export function rewriteTargetedPlayerActionResidualSteps(
  steps: readonly OracleEffectStep[],
): readonly OracleEffectStep[] {
  if (!Array.isArray(steps) || steps.length === 0) return steps;
  const out: OracleEffectStep[] = [];
  let changed = false;
  for (let i = 0; i < steps.length; i += 1) {
    const pile = rewritePileSequence(steps, i);
    if (pile) {
      out.push(...pile.steps);
      i += pile.consumed - 1;
      changed = true;
      continue;
    }
    const lookExile = rewriteLookExileFollowup(steps, i);
    if (lookExile) {
      out.push(...lookExile.steps);
      i += lookExile.consumed - 1;
      changed = true;
      continue;
    }
    const vulcan = rewriteVulcanLookExile(steps, i);
    if (vulcan) {
      out.push(...vulcan.steps);
      i += vulcan.consumed - 1;
      changed = true;
      continue;
    }
    const theirLook = rewriteControllerLookTheirLibrary(steps, i);
    if (theirLook) {
      out.push(...theirLook.steps);
      i += theirLook.consumed - 1;
      changed = true;
      continue;
    }
    const reveal = rewriteRevealFollowup(steps, i);
    if (reveal && isResidualDump(steps[i]!)) {
      out.push(...reveal.steps);
      i += reveal.consumed - 1;
      changed = true;
      continue;
    }

    const current = rewriteOneStep(steps[i]!, steps[i - 1]);
    const rewritten = tryRewriteDump(current);
    if (rewritten) {
      out.push(rewritten);
      changed = true;
      continue;
    }
    if (current !== steps[i]) changed = true;
    out.push(current);
  }
  return changed ? out : steps;
}

export function rewriteTargetedPlayerActionResidualAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  return abilities.map((ability) => {
    let steps = rewriteTargetedPlayerActionResidualSteps(ability.steps || []);
    const trigger = String((ability as { triggerCondition?: unknown }).triggerCondition || '');
    const text = String((ability as { text?: unknown }).text || '');
    // Only wrap when THIS ability is the delayed trigger. A later "sacrifice them
    // at the beginning of the next end step" rider (Chandra, Acolyte of Flame)
    // is already encoded on create_token.atNextEndStep and must resolve now.
    const abilityIsDelayedNextEndStep =
      /next end step/i.test(trigger)
      || /^(?:at\s+)?the\s+beginning\s+of\s+(?:the\s+|your\s+)?next\s+end\s+step\b/i.test(text.trim());
    const tokenCleanupAlreadyScheduled = steps.some(
      (step) => step.kind === 'create_token' && Boolean((step as { atNextEndStep?: unknown }).atNextEndStep),
    );
    if (
      steps.length > 0
      && !steps.some((step) => step.kind === 'schedule_delayed_trigger')
      && abilityIsDelayedNextEndStep
      && !tokenCleanupAlreadyScheduled
    ) {
      steps = [{
        kind: 'schedule_delayed_trigger',
        timing: 'next_end_step',
        effect: steps.map((step) => String((step as { raw?: unknown }).raw || '').trim()).filter(Boolean).join(' and ') || 'exile it',
        steps: [...steps],
        raw: text || 'At the beginning of the next end step, exile it',
      } as OracleEffectStep];
    }
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
}
