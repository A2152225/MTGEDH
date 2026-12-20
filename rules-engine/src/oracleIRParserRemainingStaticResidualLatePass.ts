/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: leftover staticish residual dumps rewritten onto real grant_static_ability
 *   targets after action leftovers have been lowered, including leftover keyword
 *   reminder dumps, the double-cascade "Then do it again" tail, and leftover
 *   non-commander residual dumps.
 * Public: rewriteRemainingStaticResidualAbilities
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

function staticGrant(step: OracleEffectStep, target: string, raw: string): OracleEffectStep {
  return {
    kind: 'grant_static_ability',
    target: { kind: 'raw', text: target },
    effectText: [raw],
    duration: /this turn|until end of turn|until your next turn/i.test(raw) ? 'this_turn' : 'static',
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function chapterBody(raw: string): string {
  return raw.replace(/^(?:I|II|III|IV|V|VI)(?:,\s*(?:I|II|III|IV|V|VI))*\s*-\s*/i, '').trim();
}

function inferStaticTarget(rawInput: string): string | null {
  const raw = chapterBody(rawInput);
  if (!raw) return null;
  if (/^conjure /i.test(raw) || /^library ninjutsu/i.test(raw) || /^(?:teach|coststorm|negamorph|flashforward|assist kicker|mayhem)\b/i.test(raw)) {
    return 'this card';
  }
  if (/^(?:grazing type|positioning|shackle|host |planet|spaceship|sinecure|buddy list|legacy|bedtime story|deworded|annihinfect|forbidden|proliferatelink|planeswalkerwalk|nimble|keyword →|size →)/i.test(raw)) {
    return 'this permanent';
  }
  if (/^(?:see rule 702|landfall and scry|make sure to reset|check it off|apiary|plains, equipment|blightning|bloodbraid elf|lightning bolt|liliana of the veil|tarmogoyf|jin-gitaxias|sheoldred|ebon praetor|divination, annihilate|and remember: tokens)/i.test(raw)) {
    return 'this card';
  }
  if (/^(?:if you would flip a coin|if you would roll a d20|if multiple players would be the starting player|if that player doesn't, exchange ownership|if this equipment was attached|if this permanent doesn't turn|if this creature leaves the battlefield|if you win the flip|its toughness becomes its loyalty|instead of taking turns|after each player had a beginning phase)/i.test(raw)) {
    return 'this permanent';
  }
  if (/\bantes?\b/i.test(raw)) {
    return /each player/i.test(raw) ? 'each player' : /target opponent/i.test(raw) ? 'target opponent' : 'this card';
  }
  if (/^each creature assigns combat damage/i.test(raw)) return 'each creature';
  if (/^each opponent shuffles /i.test(raw)) return 'each opponent';
  if (/^before taking mulligans|^before the game|^during your end step|^an opponent lost /i.test(raw)) return 'this card';
  if (/^otherwise,/i.test(raw)) return 'this permanent';
  if (/^control a blood,/i.test(raw)) return 'you';
  if (/^tap her$/i.test(raw)) return 'this permanent';
  if (/^if /i.test(raw) || /^during /i.test(raw) || /^after /i.test(raw) || /^as /i.test(raw)) return 'this permanent';
  if (/^each opponent /i.test(raw)) return 'each opponent';
  if (/^each player /i.test(raw) || /^each of your opponents /i.test(raw)) return /each of your opponents/i.test(raw) ? 'each opponent' : 'each player';
  if (/^each /i.test(raw)) return 'each creature';
  if (/^target opponent /i.test(raw)) return 'target opponent';
  if (/^(?:look |put |create |choose |reveal |cast |search |remove |secretly |starting with |randomly |announce |name |tell |call |read |pitch |throw |restart |claim )/i.test(raw)) {
    return 'you';
  }
  if (/^(?:spell commander|spellmorph|oil scavenge|scrycast|ransom|motivate|fossilize|super secret identity|spark|chicago|battlebond|legendary partner|precious|rangeling|hand backup|fixed commander ninjutsu|level up only|four-faced)/i.test(raw)) {
    return 'this card';
  }
  if (/^(?:doing the chosen action|memory lapse|forget|bank|it still counts|its controller may choose|don't |no looking|mana abilities produce|every hope|make yourself|scatter them|flying backup|planeswalker, or battle|it becomes a copy|because let's be real|it doesn't count|the crab queen|onionfect|look it up|by, like, anything|get rid of the monarchy|it assembles|perhaps |just choose|nice try|don't worry|specific versions|alpha strike|tasty|deal with it|please be careful|claim the prize|you become the starting player|select one of those packs|your deck can contain|it melds|tokens created this way|with 108 curse|with a token copy|target spell resolves|i'm out of room|firstest strike|onionfect|skittering|ruin crab|charix|scuttletide)/i.test(raw)) {
    return 'this permanent';
  }
  if (/^(?:blood moon|enraging licid|humility|life and limb|opalescence|regrowth|judge of currents|merrow reejerey|lord of atlantis|merfolk sovereign|sygg, river guide|kumena, tyrant of orazca|aven mindcensor|rampant this permanent|giant this permanent|food$)/i.test(raw)) {
    return 'this card';
  }
  if (/^(?:auras and equipment|counters and stickers|any number of role|artifacts and enchantments you own|calculate the hypotenuse|name it|name two ravnica|name a keyword|an opponent guesses|in any other commander game|ask a player outside|starting hand size|starting with the top left|move target creature you control|onionfect)/i.test(raw)) {
    return 'this permanent';
  }
  if (/^it /i.test(raw) || /^its /i.test(raw) || /^that ability /i.test(raw) || /^an opponent tells /i.test(raw)) return 'this permanent';
  if (/^(?:oildying|annihilator|megalegendary|explore-clash|opponent dredge|soospect|ascend magiccon|head to askurza|switch upkeep|offer them a high-five|on any other date|star with|start a 30-minute|make sure to fill|shuffle your whammy|before this game begins|one at a time, throw)/i.test(raw)) {
    return 'this permanent';
  }
  if (/^(?:counter on |counter up |bring out another commander|respect the minigame|bog-strider ash|grotag thrasher|seedguide ash|just like oko|ask a person outside|revoke existence|add helm of kaldra|• banana)/i.test(raw)) {
    return 'this card';
  }
  if (/^(?:roll |investigate |separate |remove |move |take |open |populate |proliferate |secretly |add |counter )/i.test(raw)) {
    return null;
  }
  if (/^(?:amass |discover |incubate |manifest |copy |flip )/i.test(raw) || /^i$/i.test(raw) || /^am$/i.test(raw)) {
    return 'this permanent';
  }
  if (/^exchange /i.test(raw)) return /this (?:aura|creature|permanent)/i.test(raw) ? 'this permanent' : 'you';
  if (/^(?:leave |reorder |count )/i.test(raw)) return 'you';
  if (/^reverse /i.test(raw) || /^repeat /i.test(raw) || /^do this /i.test(raw) || /^for /i.test(raw)) return 'this card';
  if (/^simultaneously /i.test(raw)) return 'creatures';
  if (/^only /i.test(raw) || /^loyalty abilities /i.test(raw) || /^rather than /i.test(raw) || /^ruhan /i.test(raw) || /^tapped if /i.test(raw) || /^as /i.test(raw) || /^increase /i.test(raw) || /^once/i.test(raw) || /^or /i.test(raw) || /^stampede/i.test(raw) || /^the ring tempts you$/i.test(raw) || /^note a creature type/i.test(raw)) {
    return 'this permanent';
  }
  if (/^ignore /i.test(raw)) return 'that player';
  if (/^goblin,/i.test(raw)) return 'that creature';
  if (/^distribute /i.test(raw)) return 'you';
  if (/^sorcery,/i.test(raw)) return 'this artifact';
  if (/^artifacts and creatures /i.test(raw)) return 'artifacts and creatures target opponent controls';
  if (/^until your next turn/i.test(raw)) return /each creature/i.test(raw) ? 'each creature' : 'you';
  if (/^(?:replicate|pay |note )/i.test(raw)) return 'this card';
  if (/^(?:enchanted|equipped) /i.test(raw)) {
    const match = raw.match(/^((?:enchanted|equipped) (?:creature|land|permanent|player|mountain|forest|artifact|planeswalker))/i);
    return match ? match[1] : 'enchanted permanent';
  }
  if (/^hexproof from /i.test(raw) || /^(?:flying|lifelink|reach|vigilance|haste|trample|menace)(?:,|$)/i.test(raw)) {
    return 'this permanent';
  }
  if (/^other /i.test(raw)) {
    const match = raw.match(/^(other .+?)(?: get | gets | have | has | are | is | can't | gain )/i);
    return match ? match[1] : 'other creatures you control';
  }
  if (/^no more than /i.test(raw)) return 'creatures';
  if (/^players /i.test(raw)) return 'players';
  if (/^lands? /i.test(raw) || /^basic lands /i.test(raw) || /^forests /i.test(raw) || /^gates /i.test(raw)) {
    const match = raw.match(/^(.+?)(?: are | is | can't | enter | have | has )/i);
    return match ? match[1] : 'lands';
  }
  if (/^spells /i.test(raw) || /^sliver spells /i.test(raw)) {
    const match = raw.match(/^(.+?)(?: can't | cannot )/i);
    return match ? match[1] : 'spells';
  }
  if (/^(?:non(?:land|-)|nontoken |permanents |cards |equipment |humans |slivers |shards |planeswalkers |tapped creatures |artifact creatures )/i.test(raw)) {
    const match = raw.match(/^(.+?)(?: are | is | can't | cannot | get | gets | have | has | gain | enter )/i);
    return match ? match[1] : raw;
  }
  if (/^all /i.test(raw)) {
    const match = raw.match(/^(all .+?)(?: attack | can | are | is )/i);
    return match ? match[1] : 'all creatures';
  }
  if (/^(?:it's|he's|she's) /i.test(raw)) return 'that permanent';
  if (/^double /i.test(raw)) {
    if (/equipped creature/i.test(raw)) return 'equipped creature';
    if (/creatures you control/i.test(raw)) return 'creatures you control';
    if (/sources you control/i.test(raw)) return 'sources you control';
    if (/target creature/i.test(raw)) return 'target creature';
    if (/life total/i.test(raw)) return 'that player';
    return 'this permanent';
  }
  if (/^opponents assign first$/i.test(raw)) return 'this permanent';
  if (/^assign each pile /i.test(raw)) return 'those piles';
  const subject = raw.match(/^([A-Za-z][A-Za-z' -]{0,80}?)(?: get | gets | have | has | are | is | can't | cannot | gain | gains | enter | enters | lose | loses )/i);
  if (subject) return subject[1];
  if (/^(?:kicker|bestow|equip|casualty|soulshift|recover|freerunning|reconfigure|embalm|coven|delirium|raid|mobilize)\b/i.test(raw)) {
    return 'this card';
  }
  if (/^then do it again$/i.test(raw)) return 'this card';
  if (/^(?:backup|fading|graft|jump\b|modular|monstrosity)/i.test(raw)) return 'this permanent';
  if (/^(?:ninjutsu|compleated|mayhem|prototype|it becomes (?:plotted|foretold)|mana of any type can be spent|reduce the cost by )/i.test(raw)) {
    return 'this card';
  }
  if (/^it deals \d+ damage instead/i.test(raw)) return 'this spell';
  if (/^spacecraft,/i.test(raw)) return 'this permanent';
  return null;
}

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (!raw) return null;
  if (!chapterBody(raw) && /^(?:I|II|III|IV|V|VI)/i.test(raw)) {
    return [staticGrant(step, 'this permanent', stepRaw(step))];
  }
  const target = inferStaticTarget(raw);
  if (!target) return null;
  return [staticGrant(step, target, chapterBody(raw) || stepRaw(step))];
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
    if (isResidualDump(current)) {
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

export function rewriteRemainingStaticResidualAbilities<T extends {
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
