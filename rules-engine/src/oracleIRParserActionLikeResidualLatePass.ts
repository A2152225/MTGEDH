/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite unique action-like residual dumps (`look`/`reveal`/`each`/`if`/
 *   `an opponent`/`put` prefix catch-alls) into executable look-choose, reveal-until,
 *   pile, skip-untap, per-player may-put/sacrifice, and choice steps.
 * Public: rewriteActionLikeResidualSteps, rewriteActionLikeResidualAbilities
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

function sequenceOf(step: OracleEffectStep): { sequence?: 'then' } {
  return (step as { sequence?: 'then' }).sequence ? { sequence: 'then' } : {};
}

const COUNT_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twenty: 20,
};

function qtyFromToken(token: string): OracleQuantity {
  if (/^x$/i.test(token)) return { kind: 'x' };
  const word = COUNT_WORDS[token.toLowerCase()];
  if (word != null) return { kind: 'number', value: word };
  const parsed = Number.parseInt(token, 10);
  return Number.isFinite(parsed) && parsed > 0
    ? { kind: 'number', value: parsed }
    : { kind: 'reference_amount', raw: token };
}

function whoFromLibraryOwner(owner: string): OraclePlayerSelector {
  const text = owner.toLowerCase();
  if (/\btarget opponent/.test(text)) return { kind: 'target_opponent' };
  if (/\bthat opponent's\b|\bthat opponent\b/.test(text)) return { kind: 'target_opponent' };
  if (/\bthat player's\b|\bthat player\b/.test(text)) return { kind: 'target_player' };
  if (/\beach opponent/.test(text)) return { kind: 'each_opponent' };
  if (/\beach player/.test(text)) return { kind: 'each_player' };
  if (/\bits controller\b|\btheir library\b/.test(text) && !/\byour library\b/.test(text)) {
    return { kind: 'controller_of_referenced_object' };
  }
  return { kind: 'you' };
}

function whoFromEachSubject(raw: string): OraclePlayerSelector {
  const text = raw.toLowerCase();
  if (/\beach other player\b|\beach opponent\b/.test(text)) return { kind: 'each_opponent' };
  if (/\beach player\b|\bstarting with you, each player\b/.test(text)) return { kind: 'each_player' };
  return { kind: 'each_player' };
}

function lookChooseStep(
  step: OracleEffectStep,
  args: {
    who: OraclePlayerSelector;
    amount: OracleQuantity;
    selectorText: string;
    destination: 'hand' | 'exile' | 'battlefield';
    rest?: 'library_bottom' | 'graveyard' | 'library_top';
    restOrder?: 'any';
  },
): OracleEffectStep {
  return {
    kind: 'look_choose_from_top',
    who: args.who,
    amount: args.amount,
    selectorText: args.selectorText,
    destination: args.destination,
    ...(args.rest ? { nonMatchRest: args.rest } : {}),
    ...(args.restOrder ? { restOrder: args.restOrder } : {}),
    raw: stepRaw(step) || String(step.raw || ''),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function parseLookExileFromTop(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  const match = raw.match(
    /^look at the top (a|an|one|two|three|four|five|six|seven|eight|nine|ten|twenty|\d+) cards of (your library|target opponent's library|that player's library|that opponent's library)(?:,| and)? exile (one|two|three|\d+)(?: of them)?(?: face down)?/i,
  );
  if (!match) return null;
  const choose = String(match[3] || 'one').toLowerCase();
  const restGraveyard = /put the rest into (?:their|your|that player's) graveyard/i.test(raw);
  const restAny = /bottom of .+ in (?:any|a random) order/i.test(raw);
  return lookChooseStep(step, {
    who: whoFromLibraryOwner(String(match[2] || 'your library')),
    amount: qtyFromToken(String(match[1] || '1')),
    selectorText: `${choose} of them`,
    destination: 'exile',
    rest: restGraveyard ? 'graveyard' : 'library_bottom',
    ...(restAny ? { restOrder: 'any' as const } : {}),
  });
}

function parseLookLandsOntoBattlefield(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  if (!/^look at the top (?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|twenty|\d+) cards of your library, put any number of land cards from among them onto the battlefield/i.test(raw)) {
    return null;
  }
  const amount = raw.match(/top (a|an|one|two|three|four|five|six|seven|eight|nine|ten|twenty|\d+) cards/i);
  return lookChooseStep(step, {
    who: { kind: 'you' },
    amount: qtyFromToken(String(amount?.[1] || '1')),
    selectorText: 'any number of land cards',
    destination: 'battlefield',
    rest: 'library_bottom',
  });
}

function parseLookReorder(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  const match = raw.match(
    /^look at the top (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) cards of your library, put them back in any order/i,
  );
  if (!match) return null;
  const amount = qtyFromToken(String(match[1] || '1'));
  return {
    kind: 'look_select_top',
    who: { kind: 'you' },
    amount,
    choose: amount,
    destination: 'library_top',
    restDestination: 'library',
    restToTop: true,
    raw,
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function parseRevealUntil(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  const match = raw.match(
    /^(you|its controller|that player|target player|target opponent|each opponent|each player) reveals? cards from the top of (?:your|their|his or her) library until (?:you|they|that player) reveals? (.+)$/i,
  );
  if (!match) return null;
  const subject = String(match[1] || '').toLowerCase();
  const until = String(match[2] || '').trim();
  let who: OraclePlayerSelector = { kind: 'you' };
  if (subject === 'its controller') who = { kind: 'controller_of_referenced_object' };
  else if (subject === 'each opponent') who = { kind: 'each_opponent' };
  else if (subject === 'each player') who = { kind: 'each_player' };
  else if (subject === 'target opponent') who = { kind: 'target_opponent' };
  else if (subject === 'target player' || subject === 'that player') who = { kind: 'target_player' };
  const untilRaw = /^x /i.test(until)
    ? `until they reveal X ${until.replace(/^x /i, '')}`
    : `until they reveal ${until}`;
  return {
    kind: 'reveal_top',
    who,
    amount: { kind: 'reference_amount', raw: untilRaw },
    raw,
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function parseEachMayPutFromHand(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  if (!/^(?:starting with you, )?(?:each player|each opponent|each other player) may put .+(?:\bfrom (?:their|your) hand onto the battlefield|\bonto the battlefield from (?:their|your) hand)/i.test(raw)) {
    return null;
  }
  return {
    kind: 'move_zone',
    what: { kind: 'raw', text: raw.replace(/^.*may put\s+/i, '').replace(/\s+onto the battlefield.*$/i, '') },
    to: 'battlefield',
    toRaw: 'the battlefield',
    who: whoFromEachSubject(raw),
    optional: true,
    raw,
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function parseEachMaySacrifice(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  const match = raw.match(
    /^(each (?:opponent|player|other player)) may sacrifice (?:a |an |two |three |\d+ )?(.+)$/i,
  );
  if (!match) return null;
  return {
    kind: 'sacrifice',
    who: whoFromEachSubject(raw),
    what: { kind: 'raw', text: String(match[2] || 'a permanent').replace(/\s+of their choice.*$/i, '') },
    optional: true,
    raw,
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function parseSkipUntap(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  if (/^(each opponent|each player) skips their next untap step$/i.test(raw)) {
    return {
      kind: 'skip_next_untap',
      target: { kind: 'raw', text: raw.match(/^each opponent/i) ? 'each opponent' : 'each player' },
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }
  if (/^skip the untap step of that turn$/i.test(raw)) {
    return {
      kind: 'skip_next_untap',
      target: { kind: 'raw', text: 'you' },
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }
  return null;
}

function parseEachChoosesThenActs(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  const sacOne = raw.match(
    /^(each (?:opponent|player)) chooses a (creature|permanent|nonland permanent) they control(?: that shares a card type with the sacrificed permanent)? and (sacrifices|exiles) it$/i,
  );
  if (sacOne) {
    const who = whoFromEachSubject(raw);
    const typeWord = String(sacOne[2] || 'permanent');
    if (/exile/i.test(String(sacOne[3] || ''))) {
      return {
        kind: 'exile',
        target: { kind: 'raw', text: `a ${typeWord} each opponent controls` },
        raw,
        ...sequenceOf(step),
      } as OracleEffectStep;
    }
    return {
      kind: 'sacrifice',
      who,
      what: { kind: 'raw', text: `a ${typeWord} they control` },
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }

  const gyKeep = raw.match(
    /^(each (?:opponent|player)) chooses (one|two|three|\d+) cards in their graveyard and exiles the rest$/i,
  );
  if (gyKeep) {
    return {
      kind: 'exile',
      target: { kind: 'raw', text: `all but ${gyKeep[2]} cards in each opponent's graveyard` },
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }
  return null;
}

function parseOpponentChooses(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  if (/^an opponent chooses a creature type$/i.test(raw)) {
    return {
      kind: 'choose_creature_type',
      who: { kind: 'target_opponent' },
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }
  if (/^an opponent chooses one of (?:those|the) piles$/i.test(raw)) {
    return {
      kind: 'choose_pile',
      chooser: { kind: 'target_opponent' },
      source: 'last_split_piles',
      chosenDestination: 'hand',
      otherDestination: 'graveyard',
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }
  const among = raw.match(
    /^(?:otherwise, )?an opponent chooses (one|two|three|\d+) of (?:them|those cards)$/i,
  );
  if (among) {
    return {
      kind: 'player_choice',
      choice: 'generic',
      who: { kind: 'target_opponent' },
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }
  if (/^an opponent chooses (?:a creature card from among them|one of those cards)$/i.test(raw)) {
    return {
      kind: 'player_choice',
      choice: 'generic',
      who: { kind: 'target_opponent' },
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }
  return null;
}

function parseRevealUntilFollowupPut(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  if (!/^(?:they|that player|the player) puts? that card onto the battlefield(?:,? and the rest on the bottom of their library(?: in a random order)?)?$/i.test(raw)
    && !/^they put that card onto the battlefield and the rest on the bottom of their library in a random order$/i.test(raw)) {
    return null;
  }
  return {
    kind: 'move_zone',
    what: { kind: 'raw', text: 'that card' },
    to: 'battlefield',
    toRaw: 'the battlefield',
    who: { kind: 'controller_of_referenced_object' },
    raw,
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function parseMayExileSpell(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  if (!/^that player may exile it$/i.test(raw)) return null;
  return {
    kind: 'exile',
    target: { kind: 'raw', text: 'it' },
    optional: true,
    raw,
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function parseMayCastFree(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  if (!/\bmay cast\b.+\bwithout paying (?:its|their) mana costs?\b/i.test(raw) && !/\bmay play\b.+\bwithout paying its mana cost\b/i.test(raw)) {
    return null;
  }
  if (/^if\b/i.test(raw)) return null;
  return {
    kind: 'grant_cast_permission',
    who: /\bthat opponent may cast\b/i.test(raw) ? { kind: 'target_opponent' } : { kind: 'you' },
    withoutPayingManaCost: true,
    duration: 'during_resolution',
    optional: true,
    raw,
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function parseSecretOrChosenNumber(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  if (/^secretly choose a number between 1 and 5/i.test(raw)) {
    return {
      kind: 'choose_number',
      who: { kind: 'you' },
      min: 1,
      max: 5,
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }
  if (/^(each (?:player|opponent)) secretly chooses a number(?: 0 or greater)?$/i.test(raw)) {
    return {
      kind: 'choose_number',
      who: whoFromEachSubject(raw),
      min: 0,
      max: 20,
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }
  if (/^an opponent guesses which number you chose$/i.test(raw)) {
    return {
      kind: 'choose_number',
      who: { kind: 'target_opponent' },
      min: 1,
      max: 5,
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }
  return null;
}

function parseControllerPileSplit(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  if (!/^look at the top (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) cards of your library and separate them into a face-down pile and a face-up pile$/i.test(raw)) {
    return null;
  }
  return {
    kind: 'choose_pile',
    chooser: { kind: 'you' },
    source: 'top_library',
    chosenDestination: 'hand',
    otherDestination: 'graveyard',
    raw,
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function rewriteIfDump(step: OracleEffectStep): OracleEffectStep | null {
  const raw = stepRaw(step);
  const match = raw.match(/^(if|otherwise,?)\s+(.+?),\s+(.+)$/i);
  if (!match && !/^otherwise,/i.test(raw)) return null;
  if (/^otherwise,/i.test(raw) && !match) {
    const innerRaw = raw.replace(/^otherwise,\s+/i, '');
    const inner = tryRewriteDump({ ...step, raw: innerRaw } as OracleEffectStep);
    if (!inner) return null;
    return {
      kind: 'conditional',
      condition: { kind: 'if', raw: 'otherwise' },
      steps: [inner],
      raw,
      ...sequenceOf(step),
    } as OracleEffectStep;
  }
  if (!match) return null;
  const cond = String(match[2] || '').trim();
  const body = String(match[3] || '').trim();
  const inner = tryRewriteDump({ ...step, raw: body } as OracleEffectStep)
    || parseMayCastFree({ ...step, raw: body } as OracleEffectStep);
  if (!inner) return null;
  return {
    kind: 'conditional',
    condition: { kind: 'if', raw: cond },
    steps: [inner],
    raw,
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function tryRewriteDump(step: OracleEffectStep): OracleEffectStep | null {
  if (!isResidualDump(step)) return null;
  return parseLookExileFromTop(step)
    || parseLookLandsOntoBattlefield(step)
    || parseLookReorder(step)
    || parseControllerPileSplit(step)
    || parseRevealUntil(step)
    || parseEachMayPutFromHand(step)
    || parseEachMaySacrifice(step)
    || parseSkipUntap(step)
    || parseEachChoosesThenActs(step)
    || parseOpponentChooses(step)
    || parseMayCastFree(step)
    || parseRevealUntilFollowupPut(step)
    || parseMayExileSpell(step)
    || parseSecretOrChosenNumber(step)
    || rewriteIfDump(step);
}

function isRestFollowup(step: OracleEffectStep | undefined, rest: 'library_bottom' | 'graveyard' | 'library_top'): boolean {
  if (!step) return false;
  const raw = stepRaw(step).replace(/^then\s+/i, '');
  if (rest === 'graveyard') return /put the rest into (?:their|your|that player's) graveyard/i.test(raw);
  if (rest === 'library_bottom') return /put the rest on the bottom of (?:that|their|your) library/i.test(raw);
  return false;
}

function isGyDumpFollowup(step: OracleEffectStep | undefined): boolean {
  if (!step) return false;
  return /puts all cards revealed this way into their graveyard/i.test(stepRaw(step));
}

function rewriteOneStep(step: OracleEffectStep): OracleEffectStep {
  if (step.kind === 'choose_mode') {
    const modes = ((step as { modes?: readonly { steps?: readonly OracleEffectStep[] }[] }).modes || []).map((mode) => ({
      ...mode,
      steps: rewriteActionLikeResidualSteps(mode.steps || []),
    }));
    return { ...(step as object), modes } as unknown as OracleEffectStep;
  }
  if (step.kind === 'conditional') {
    const inner = rewriteActionLikeResidualSteps((step as { steps?: readonly OracleEffectStep[] }).steps || []);
    const elseSteps = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps;
    return {
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps: rewriteActionLikeResidualSteps(elseSteps) } : {}),
    } as OracleEffectStep;
  }
  return step;
}

export function rewriteActionLikeResidualSteps(
  steps: readonly OracleEffectStep[],
): readonly OracleEffectStep[] {
  if (!Array.isArray(steps) || steps.length === 0) return steps;
  const out: OracleEffectStep[] = [];
  let changed = false;
  for (let i = 0; i < steps.length; i += 1) {
    const current = rewriteOneStep(steps[i]!);
    if (current !== steps[i]) changed = true;
    const rewritten = tryRewriteDump(current);
    if (!rewritten) {
      out.push(current);
      continue;
    }
    out.push(rewritten);
    changed = true;
    const rest = (rewritten as { nonMatchRest?: 'library_bottom' | 'graveyard' | 'library_top' }).nonMatchRest;
    if (rewritten.kind === 'look_choose_from_top' && rest && isRestFollowup(steps[i + 1], rest)) {
      i += 1;
      continue;
    }
    if (rewritten.kind === 'reveal_top' && isGyDumpFollowup(steps[i + 1])) {
      out.push({
        kind: 'move_zone',
        what: { kind: 'raw', text: 'all cards revealed this way' },
        to: 'graveyard',
        toRaw: 'their graveyard',
        who: (rewritten as { who?: OraclePlayerSelector }).who,
        raw: stepRaw(steps[i + 1]),
      } as OracleEffectStep);
      i += 1;
    }
  }
  return changed ? out : steps;
}

export function rewriteActionLikeResidualAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  return abilities.map((ability) => {
    const steps = rewriteActionLikeResidualSteps(ability.steps || []);
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
}
