/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: leftover staticish residual dumps that are actually executable actions:
 *   investigate, roll, pile splits, counter moves/removals, proliferate, populate,
 *   Attractions, extra turns, opponent choice, leftover counters/mana, amass,
 *   discover, incubate, recruit, manifest, saga chapter leftovers, copies, and
 *   leftover non-commander action dumps.
 * Public: rewriteRemainingStaticActionResidualAbilities
 * Leaf must not import oracleIR.ts or oracleIRParserParseOracleTextToIRLatePasses.ts.
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

function normalizeClause(raw: unknown): string {
  return String(raw || '')
    .replace(/\u2019/g, "'")
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[.]+$/g, '')
    .trim();
}

function stepRaw(step: OracleEffectStep | undefined): string {
  return normalizeClause((step as { raw?: unknown } | undefined)?.raw);
}

function residualTargetOf(step: OracleEffectStep): string {
  if (step.kind === 'unknown') return 'unknown';
  if (step.kind !== 'grant_static_ability') return '';
  const target = String((step as { target?: { text?: unknown; raw?: unknown } }).target?.text
    || (step as { target?: { text?: unknown; raw?: unknown } }).target?.raw
    || '');
  return /residual/i.test(target) ? target : '';
}

function isResidualDump(step: OracleEffectStep): boolean {
  return Boolean(residualTargetOf(step));
}

function sequenceOf(step: OracleEffectStep): { sequence?: 'then' } {
  return (step as { sequence?: 'then' }).sequence ? { sequence: 'then' } : {};
}

function chapterBody(raw: string): string {
  return raw.replace(/^(?:I|II|III|IV|V|VI)(?:,\s*(?:I|II|III|IV|V|VI))*\s*-\s*/i, '').trim();
}

function numberWord(raw: string): number | null {
  const map: Record<string, number> = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  };
  if (/^\d+$/.test(raw)) return Number(raw);
  return map[raw.toLowerCase()] ?? null;
}

function rewriteDumpRaw(step: OracleEffectStep, rawInput: string): OracleEffectStep[] | null {
  const raw = chapterBody(rawInput);
  if (/^secretly choose an opponent$/i.test(raw)) {
    return [{ kind: 'choose_opponent', raw: stepRaw(step), ...sequenceOf(step) } as OracleEffectStep];
  }
  if (/^take two extra turns after this one$/i.test(raw)) {
    return [
      { kind: 'take_extra_turn', who: { kind: 'you' }, raw: 'Take an extra turn after this one', ...sequenceOf(step) } as OracleEffectStep,
      { kind: 'take_extra_turn', who: { kind: 'you' }, raw: 'Take an extra turn after this one', sequence: 'then' } as OracleEffectStep,
    ];
  }
  if (/^open two attractions$/i.test(raw)) {
    return [{ kind: 'open_attraction', who: { kind: 'you' }, raw: stepRaw(step), ...sequenceOf(step) } as OracleEffectStep];
  }
  if (/^populate x times$/i.test(raw)) {
    return [{
      kind: 'populate',
      who: { kind: 'you' },
      amount: { kind: 'x' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^proliferate (?:x|three) times/i.test(raw)) {
    return [{ kind: 'proliferate', raw: stepRaw(step), ...sequenceOf(step) } as OracleEffectStep];
  }
  if (/^investigate (?:an additional time|three times|once for each .+|for each .+)$/i.test(raw)) {
    const amount = /three times/i.test(raw)
      ? { kind: 'number' as const, value: 3 }
      : { kind: 'reference_amount' as const, raw: raw.replace(/^investigate\s+/i, '') };
    return [{ kind: 'investigate', who: { kind: 'you' }, amount, raw: stepRaw(step), ...sequenceOf(step) } as OracleEffectStep];
  }
  if (/^manifest dread x times$/i.test(raw)) {
    return [{ kind: 'manifest_dread', who: { kind: 'you' }, raw: stepRaw(step), ...sequenceOf(step) } as OracleEffectStep];
  }
  if (/^manifest the top two cards of your library$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'the top two cards of your library' },
      to: 'battlefield',
      toRaw: 'battlefield face down',
      entersFaceDown: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^separate all .+ into two piles$/i.test(raw)) {
    return [{
      kind: 'separate_into_piles',
      who: { kind: /target player|that player/i.test(raw) ? 'target_player' : 'you' },
      what: { kind: 'raw', text: raw.replace(/^separate /i, '').replace(/ into two piles$/i, '') },
      pileCount: 2,
      startingWith: { kind: 'you' },
      allowEmptyPiles: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^roll /i.test(raw)) {
    const d20 = /d20/i.test(raw);
    const d6 = /d6|six-sided/i.test(raw);
    const d4 = /four-sided/i.test(raw);
    const sides = d20 ? 20 : d6 ? 6 : d4 ? 4 : /planar/i.test(raw) ? 6 : 20;
    const countMatch = raw.match(/roll (a|an|one|two|five|x|\d+)/i);
    const count = countMatch ? ( /^x$/i.test(countMatch[1]) ? undefined : numberWord(countMatch[1]) || 1) : 1;
    return [{
      kind: 'roll_die',
      who: { kind: 'you' },
      sides,
      ...(typeof count === 'number' && count > 1 ? { count } : {}),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^remove all counters from /i.test(raw) || /^remove x counters from /i.test(raw) || /^remove a number of loyalty counters/i.test(raw) || /^remove that counter from /i.test(raw) || /^remove those counters/i.test(raw) || /^remove all of them from it$/i.test(raw)) {
    const whereMatch = raw.match(/,?\s*where\s+x\s+is\s+(.+)$/i);
    const bodyNoWhere = whereMatch ? raw.slice(0, whereMatch.index).trim() : raw;
    const fromMatch = bodyNoWhere.match(/^remove\s+(?:all|x|a number of loyalty|that|those|all of them)(?:\s+counters?)?\s+from\s+(.+)$/i);
    const targetText = fromMatch ? String(fromMatch[1] || '').trim() : bodyNoWhere.replace(/^remove\s+/i, '').trim();
    return [{
      kind: 'remove_counter',
      target: { kind: 'raw', text: targetText },
      counter: /loyalty/i.test(raw) ? 'loyalty' : 'any',
      amount: /all/i.test(bodyNoWhere) ? { kind: 'all' } : { kind: 'x' },
      ...(whereMatch ? { whereX: { kind: 'where', raw: 'X is ' + String(whereMatch[1] || '').trim() } } : {}),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^move (?:a|all|any number of) counters? /i.test(raw)) {
    return [{
      kind: 'move_counters',
      from: { kind: 'raw', text: raw },
      to: { kind: 'raw', text: 'the destination permanent' },
      amount: /all counters/i.test(raw) ? { kind: 'all' } : { kind: 'number', value: 1 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^add \{w\}\{w\}, \{u\}\{u\}, \{b\}\{b\}, \{r\}\{r\}, and \{g\}\{g\}$/i.test(raw)) {
    return [{
      kind: 'add_mana',
      who: { kind: 'you' },
      mana: '{W}{W}{U}{U}{B}{B}{R}{R}{G}{G}',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/counter that spell(?: unless .+)?$/i.test(raw)) {
    return [{
      kind: 'counter_spell',
      target: { kind: 'raw', text: 'that spell' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^copy (?:that card|those exiled cards)/i.test(raw)) {
    return [{
      kind: 'copy_spell',
      subject: /those exiled cards/i.test(raw) ? 'linked_exiled_cards' : 'last_moved_card',
      copies: /three times/i.test(raw)
        ? { kind: 'number', value: 3 }
        : /x times/i.test(raw)
          ? { kind: 'x' }
          : { kind: 'reference_amount', raw },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^exchange .+ life total/i.test(raw) || /^exchange your life total/i.test(raw)) {
    return [{
      kind: 'exchange_life',
      who: { kind: 'you' },
      with: { kind: 'raw', text: raw },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as unknown as OracleEffectStep];
  }
  if (/don't untap during that player's next untap step$/i.test(raw)) {
    return [{
      kind: 'skip_next_untap',
      target: { kind: 'raw', text: raw.replace(/ don't untap during that player's next untap step$/i, '') },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/draws two cards$/i.test(raw)) {
    return [{
      kind: 'draw',
      who: { kind: 'raw', text: "the owner of up to one target creature" },
      amount: { kind: 'number', value: 2 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/tap up to one target creature that player controls$/i.test(raw)) {
    return [{
      kind: 'tap_or_untap',
      target: { kind: 'raw', text: 'up to one target creature that player controls' },
      mode: 'tap',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^prevent all damage that would be dealt to creatures you control this turn$/i.test(raw)) {
    return [{
      kind: 'prevent_damage',
      amount: 'all',
      target: { kind: 'raw', text: 'creatures you control' },
      duration: 'this_turn',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/gains trample and gets \+x\/\+0/i.test(raw)) {
    return [{
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'target creature' },
      power: 1,
      toughness: 0,
      powerUsesX: true,
      duration: 'end_of_turn',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  const amass = raw.match(/^amass(?:\s+([a-z][a-z' -]*?))?\s+(\d+|x)(?:,\s*where\s+x\s+is\s+(.+))?$/i);
  if (amass) {
    const subtypeRaw = String(amass[1] || 'Zombies').trim();
    const subtype = /s$/i.test(subtypeRaw) ? subtypeRaw.slice(0, -1) : subtypeRaw;
    const amountText = String(amass[2] || '').toUpperCase();
    const where = String(amass[3] || '').trim();
    const amount = /^x$/i.test(amountText)
      ? (where ? { kind: 'reference_amount' as const, raw: where } : { kind: 'x' as const })
      : { kind: 'number' as const, value: Number(amountText) };
    return [
      {
        kind: 'conditional',
        condition: { kind: 'if', raw: "you don't control an Army creature" },
        steps: [{
          kind: 'create_token',
          who: { kind: 'you' },
          amount: { kind: 'number', value: 1 },
          token: `0/0 black ${subtype} Army`,
          raw: `create a 0/0 black ${subtype} Army creature token`,
        }],
        raw: `If you don't control an Army creature, create a 0/0 black ${subtype} Army creature token`,
        ...sequenceOf(step),
      } as unknown as OracleEffectStep,
      {
        kind: 'add_counter',
        amount,
        counter: '+1/+1',
        target: { kind: 'raw', text: 'Army creature you control' },
        raw: `Put ${amountText} +1/+1 counters on an Army creature you control`,
      } as OracleEffectStep,
      {
        kind: 'add_types',
        target: { kind: 'raw', text: 'Army creature you control' },
        addTypes: [subtype],
        raw: `it becomes a ${subtype} in addition to its other types`,
      } as OracleEffectStep,
    ];
  }
  if (/^discover again for the same value$/i.test(raw) || /^discover \d+$/i.test(raw)) {
    const n = raw.match(/discover (\d+)/i);
    return [
      {
        kind: 'impulse_exile_top',
        who: { kind: 'you' },
        amount: n
          ? { kind: 'until_nonland_mana_value_lte', value: Number(n[1]) }
          : { kind: 'reference_amount', raw: 'the same value' },
        duration: 'during_resolution',
        permission: 'cast',
        raw: stepRaw(step),
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'modify_exile_permissions',
        scope: 'last_exiled_cards',
        withoutPayingManaCost: true,
        raw: 'You may cast that card without paying its mana cost.',
      } as OracleEffectStep,
    ];
  }
  const incubate = raw.match(/^incubate\s+(\d+|x)(?:\s+(twice|three times|five times|x times|\d+ times))?(?:,\s*where\s+x\s+is\s+(.+))?$/i);
  if (incubate) {
    const timesRaw = String(incubate[2] || '').toLowerCase();
    const times = timesRaw === 'twice' ? 2 : timesRaw === 'five times' ? 5 : timesRaw === 'three times' ? 3 : /^\d+/.test(timesRaw) ? Number(timesRaw) : 1;
    const amount = /^x$/i.test(String(incubate[1]))
      ? { kind: 'x' as const }
      : { kind: 'number' as const, value: Number(incubate[1]) };
    const tokenAmount = /x times/i.test(timesRaw) ? { kind: 'x' as const } : { kind: 'number' as const, value: times };
    return [
      {
        kind: 'create_token',
        who: { kind: 'you' },
        amount: tokenAmount,
        token: 'Incubator',
        raw: 'create an Incubator token',
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'add_counter',
        amount,
        counter: '+1/+1',
        target: { kind: 'raw', text: 'that token' },
        raw: 'put counters on that Incubator token',
      } as OracleEffectStep,
    ];
  }
  if (/^recruit$/i.test(raw)) {
    return [
      { kind: 'draw', who: { kind: 'you' }, amount: { kind: 'number', value: 1 }, raw: 'Draw a card.', ...sequenceOf(step) } as OracleEffectStep,
      { kind: 'discard', who: { kind: 'you' }, amount: { kind: 'number', value: 1 }, sequence: 'then', raw: 'Discard a card.' } as OracleEffectStep,
      {
        kind: 'conditional',
        condition: { kind: 'if', raw: 'a nonland card was discarded this way' },
        steps: [{
          kind: 'create_token',
          who: { kind: 'you' },
          amount: { kind: 'number', value: 1 },
          token: '1/1 white Human Soldier creature token',
          raw: 'Create a 1/1 white Human Soldier creature token.',
        }],
        raw: 'If you discarded a nonland card this way, create a 1/1 white Human Soldier creature token.',
      } as unknown as OracleEffectStep,
    ];
  }
  if (/^manifest /i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: raw.replace(/^manifest /i, '') },
      to: 'battlefield',
      toRaw: 'battlefield face down',
      entersFaceDown: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^pay \{e\}\{e\}/i.test(raw)) {
    return [{
      kind: 'pay_energy',
      who: { kind: 'you' },
      amount: { kind: 'number', value: 2 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^pay any amount of mana$/i.test(raw)) {
    return [{
      kind: 'pay_mana',
      who: { kind: 'you' },
      mana: 'any amount',
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^assimilate /i.test(raw)) {
    return [{
      kind: 'gain_control',
      what: { kind: 'raw', text: raw.replace(/^assimilate /i, '') },
      newController: { kind: 'you' },
      duration: 'indefinite',
      assimilate: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^simultaneously untap all tapped creatures and tap all untapped creatures$/i.test(raw)) {
    return [
      { kind: 'tap_or_untap', target: { kind: 'raw', text: 'all tapped creatures' }, mode: 'untap', raw: 'untap all tapped creatures', simultaneousToggle: true, ...sequenceOf(step) } as OracleEffectStep,
      { kind: 'tap_or_untap', target: { kind: 'raw', text: 'all untapped creatures' }, mode: 'tap', sequence: 'then', raw: 'tap all untapped creatures' } as OracleEffectStep,
    ];
  }
  if (/^leave the chosen cards in your graveyard and put the rest into your hand$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'the rest of those cards' },
      to: 'hand',
      toRaw: 'your hand',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^as many cards as they discarded this way$/i.test(raw)) {
    return [{
      kind: 'draw',
      who: { kind: 'target_player' },
      amount: { kind: 'reference_amount', raw },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^distribute up to two art stickers/i.test(raw)) {
    return [{
      kind: 'put_sticker',
      target: { kind: 'raw', text: 'one or two nonland permanents you own' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as unknown as OracleEffectStep];
  }
  if (/^tap her$/i.test(raw)) {
    return [{
      kind: 'tap_or_untap',
      target: { kind: 'raw', text: 'this permanent' },
      mode: 'tap',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^look at the top two cards of your library/i.test(raw)) {
    return [{
      kind: 'look_top',
      who: { kind: 'you' },
      amount: { kind: 'number', value: 2 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^create a copy of /i.test(raw)) {
    const copyName = raw.replace(/^create a copy of /i, '').replace(/\.$/, '');
    return [{
      kind: 'create_token',
      who: { kind: 'you' },
      amount: { kind: 'number', value: 1 },
      token: `copy of ${copyName}`,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^move this permanent onto target creature$/i.test(raw) || /^attach the new Equipment to that creature$/i.test(raw)) {
    return [{
      kind: 'attach',
      attachment: { kind: 'raw', text: /new Equipment/i.test(raw) ? 'the new Equipment' : 'this permanent' },
      to: { kind: 'raw', text: /that creature/i.test(raw) ? 'that creature' : 'target creature' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if you win the flip, that player loses the game$/i.test(raw)) {
    return [{
      kind: 'lose_game',
      who: { kind: 'target_opponent' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if a player does, that player's life total becomes 20$/i.test(raw)) {
    return [{
      kind: 'set_life',
      who: { kind: 'any_player' },
      amount: { kind: 'number', value: 20 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^look at the top (?:card|ten cards|two cards)/i.test(raw)) {
    const amount = /ten cards/i.test(raw) ? 10 : /two cards/i.test(raw) ? 2 : 1;
    return [{
      kind: 'look_top',
      who: { kind: /opponent|each other player/i.test(raw) ? 'target_opponent' : 'you' },
      amount: { kind: 'number', value: amount },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^\(bolas\) each opponent discards their hand$/i.test(raw) || /^each opponent discards their hand$/i.test(raw)) {
    return [{
      kind: 'discard',
      who: { kind: 'each_opponent' },
      amount: { kind: 'all' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^\(ugin\) manifest your hand$/i.test(raw) || /^manifest your hand$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'your hand' },
      to: 'battlefield',
      toRaw: 'battlefield face down',
      entersFaceDown: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^\(both\) exile this permanent$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'this permanent' },
      to: 'exile',
      toRaw: 'exile',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each opponent exiles half the cards in their library/i.test(raw)) {
    return [{
      kind: 'exile_top',
      who: { kind: 'each_opponent' },
      amount: { kind: 'reference_amount', raw: 'half the cards in their library, rounded up' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^remove each creature from combat/i.test(raw)) {
    return [{
      kind: 'remove_from_combat',
      target: { kind: 'raw', text: 'each creature' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^support 4 and investigate four times$/i.test(raw)) {
    return [
      { kind: 'add_counter', amount: { kind: 'number', value: 4 }, counter: '+1/+1', target: { kind: 'raw', text: 'target creature' }, raw: 'support 4', ...sequenceOf(step) } as OracleEffectStep,
      { kind: 'investigate', who: { kind: 'you' }, amount: { kind: 'number', value: 4 }, sequence: 'then', raw: 'investigate four times' } as OracleEffectStep,
    ];
  }
  if (/^put \+1\/\+1 counters on /i.test(raw)) {
    return [{
      kind: 'add_counter',
      amount: { kind: 'reference_amount', raw },
      counter: '+1/+1',
      target: { kind: 'raw', text: raw.replace(/^put \+1\/\+1 counters on /i, '').replace(/ equal to .+$/i, '') },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function rewriteSteps(steps: readonly OracleEffectStep[]): readonly OracleEffectStep[] {
  let changed = false;
  const out: OracleEffectStep[] = [];
  for (const step of steps) {
    let current = step;
    if (current.kind === 'conditional') {
      const inner = rewriteSteps((current as { steps?: readonly OracleEffectStep[] }).steps || []);
      const elseSteps = Array.isArray((current as { elseSteps?: readonly OracleEffectStep[] }).elseSteps)
        ? rewriteSteps((current as { elseSteps?: readonly OracleEffectStep[] }).elseSteps || [])
        : undefined;
      if (inner !== (current as { steps?: readonly OracleEffectStep[] }).steps
        || (elseSteps && elseSteps !== (current as { elseSteps?: readonly OracleEffectStep[] }).elseSteps)) {
        current = {
          ...(current as object),
          steps: inner,
          ...(elseSteps ? { elseSteps } : {}),
        } as unknown as OracleEffectStep;
        changed = true;
      }
    }
    if (current.kind === 'choose_mode' && Array.isArray((current as { modes?: unknown }).modes)) {
      const modes = (((current as unknown as { modes: Array<{ steps?: readonly OracleEffectStep[] }> }).modes) || []).map((mode) => {
        const nextSteps = rewriteSteps(mode.steps || []);
        return nextSteps === mode.steps ? mode : { ...mode, steps: nextSteps };
      });
      if (modes.some((mode, index) => mode !== (((current as unknown as { modes: unknown[] }).modes) || [])[index])) {
        current = { ...(current as object), modes } as unknown as OracleEffectStep;
        changed = true;
      }
    }
    if (isResidualDump(current) || current.kind === 'unknown') {
      const rewritten = rewriteDumpRaw(current, stepRaw(current));
      if (rewritten) {
        out.push(...rewritten);
        changed = true;
        continue;
      }
    }
    out.push(current);
  }
  return changed ? out : steps;
}

export function rewriteRemainingStaticActionResidualAbilities<T extends {
  readonly steps?: readonly OracleEffectStep[];
}>(
  abilities: readonly T[],
): T[] {
  let changed = false;
  const rewritten = abilities.map((ability) => {
    const steps = rewriteSteps(ability.steps || []);
    if (steps.length === (ability.steps || []).length
      && steps.every((step, index) => step === (ability.steps || [])[index])) {
      return ability;
    }
    changed = true;
    return { ...ability, steps: [...steps] };
  });
  return changed ? rewritten : [...abilities];
}
