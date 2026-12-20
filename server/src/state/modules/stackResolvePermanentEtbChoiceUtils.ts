import type { PlayerID } from '../../../../shared/src/index.js';
import type { GameContext } from '../context.js';
import { debug, debugWarn, debugError } from '../../utils/debug.js';
import { ResolutionStepType } from '../resolution/index.js';
import { queueResolveTopOfStackPrompt } from './resolutionPromptEvents.js';
import { queueAmplifyRevealChoice } from './amplifyEntry.js';
import { listLocalCardNamesForChoiceSyncIfReady, parseCardNameChoiceCriteriaFromOracleText } from '../../services/localCardLookup.js';
import {
  detectControlChangeEffects,
  mustAttackEachCombat,
  cantAttackOwner,
} from './triggered-abilities.js';
import { getAsEntersChoiceRequirements } from './asEntersChoiceRequirements.js';
import { checkAsEntersCopyChoiceForNewPermanents } from './asEntersCopyChoice.js';
import { hasCommanderPregameColorChoice, isPlayersCommander, applyRememberedCommanderPregameColor } from './commanderPregameColorChoice.js';
import { hasAsEntersPayAnyLife, getAsEntersPayAnyLifeMax } from './asEntersPayAnyLife.js';
import { applyAsEntersRandomNumberChoice } from './batch99AsEntersRandom.js';
import { applyPrintedEntryKeywords } from '../../keywordSituation/keywordAbilityGapRules.js';
import { queueChampionChoice, queueHideawayChoice, queueReadAheadChapterChoice } from './keywordPrintedResolution.js';
import { queueHiddenAgendaNameChoices } from './keywordPrintedSpecials.js';

export function queuePermanentAsEntersBattlefieldChoiceSteps(
  ctx: GameContext,
  options: {
    controller: PlayerID;
    effectiveCard: any;
    newPermanent: any;
    newPermId: string;
    isCreature: boolean;
  },
): void {
  const state = (ctx as any).state;
  const controller = options.controller;
  applyPrintedEntryKeywords(state, options.newPermanent);
  const effectiveCard = options.effectiveCard;
  const newPermanent = options.newPermanent;
  const newPermId = options.newPermId;
  const isCreature = options.isCreature;
  const oracleText = (effectiveCard.oracle_text || '').toLowerCase();
  const isReplaying = !!(ctx as any).isReplaying;

  applyAsEntersRandomNumberChoice(newPermanent);

  if (!isReplaying) {
    // Pregame commander colour (Clara Oswald): reuse the remembered choice, else ask once now.
    if (hasCommanderPregameColorChoice(effectiveCard) && !newPermanent.chosenColor && isPlayersCommander(state, String(controller), newPermanent)
      && !applyRememberedCommanderPregameColor(state, String(controller), newPermanent)) {
      queueResolveTopOfStackPrompt(ctx, {
        type: ResolutionStepType.COLOR_CHOICE,
        playerId: controller,
        description: `Choose a color for your commander ${effectiveCard.name} (the choice made before the game begins)`,
        mandatory: true,
        sourceId: newPermId,
        sourceName: effectiveCard.name || 'Commander',
        sourceImage: effectiveCard.image_uris?.small || effectiveCard.image_uris?.normal,
        colors: ['white', 'blue', 'black', 'red', 'green'],
        reason: 'Commander color chosen before the game begins',
        permanentId: newPermId,
      } as any);
    }
    // R29: Minion of the Wastes / Nameless Race - "As this creature enters, pay any amount of life."
    if (hasAsEntersPayAnyLife(effectiveCard) && typeof newPermanent.lifePaidOnEntry !== 'number') {
      const maxLife = getAsEntersPayAnyLifeMax(state, String(controller), effectiveCard);
      newPermanent.asEntersLifePaymentPending = true;
      queueResolveTopOfStackPrompt(ctx, {
        type: ResolutionStepType.NUMBER_CHOICE,
        playerId: controller,
        description: `Pay any amount of life as ${effectiveCard.name} enters (0-${maxLife})`,
        mandatory: true,
        sourceId: newPermId,
        sourceName: effectiveCard.name || 'Permanent',
        sourceImage: effectiveCard.image_uris?.small || effectiveCard.image_uris?.normal,
        minValue: 0,
        maxValue: maxLife,
        asEntersPayAnyLife: true,
        permanentId: newPermId,
      } as any);
    }
    const asEntersChoices = getAsEntersChoiceRequirements(effectiveCard);
    for (const requirement of asEntersChoices) {
      if (requirement.kind === 'color') {
        if (newPermanent.chosenColor) continue;
        queueResolveTopOfStackPrompt(ctx, {
          type: ResolutionStepType.COLOR_CHOICE,
          playerId: controller,
          description: requirement.reason || `Choose a color for ${effectiveCard.name}`,
          mandatory: requirement.mandatory,
          sourceId: newPermId,
          sourceName: effectiveCard.name || 'Permanent',
          sourceImage: effectiveCard.image_uris?.small || effectiveCard.image_uris?.normal,
          colors: requirement.colors || ['white', 'blue', 'black', 'red', 'green'],
          reason: requirement.reason,
          permanentId: newPermId,
        } as any);
        debug(2, `[resolveTopOfStack] ${effectiveCard.name} requires color choice, added resolution step`);
        continue;
      }

      if (requirement.kind === 'creature_type') {
        if (newPermanent.chosenCreatureType) continue;
        const opponentChooser = requirement.chosenByOpponent === true
          ? ((Array.isArray(state.players) ? state.players : []) as any[])
            .map((player) => String(player?.id || '').trim())
            .find((playerId) => playerId && playerId !== String(controller) && !(state.players || []).find((p: any) => String(p?.id || '') === playerId)?.hasLost)
          : undefined;
        queueResolveTopOfStackPrompt(ctx, {
          type: ResolutionStepType.CREATURE_TYPE_CHOICE,
          playerId: opponentChooser || controller,
          description: requirement.reason || `Choose a creature type for ${effectiveCard.name}`,
          mandatory: requirement.mandatory,
          sourceId: newPermId,
          sourceName: effectiveCard.name || 'Permanent',
          sourceImage: effectiveCard.image_uris?.small || effectiveCard.image_uris?.normal,
          reason: requirement.reason,
          ...(requirement.excludedCreatureTypes
            ? { excludedCreatureTypes: requirement.excludedCreatureTypes }
            : {}),
          permanentId: newPermId,
        } as any);
        debug(2, `[resolveTopOfStack] ${effectiveCard.name} requires creature type choice, added resolution step`);
        continue;
      }

      if (requirement.kind === 'basic_land_type') {
        if (newPermanent.chosenBasicLandType) continue;
        const basicLandOptions = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
        queueResolveTopOfStackPrompt(ctx, {
          type: ResolutionStepType.BASIC_LAND_TYPE_CHOICE,
          playerId: controller,
          description: requirement.reason || `Choose a basic land type for ${effectiveCard.name}`,
          mandatory: requirement.mandatory,
          sourceId: newPermId,
          sourceName: effectiveCard.name || 'Permanent',
          sourceImage: effectiveCard.image_uris?.small || effectiveCard.image_uris?.normal,
          permanentId: newPermId,
          reason: requirement.reason,
          choiceKind: 'basic_land_type',
          options: basicLandOptions.map((landType, idx) => ({
            id: `basic_land_${idx}`,
            label: landType,
            value: landType,
          })),
          minSelections: 1,
          maxSelections: 1,
        } as any);
        debug(2, `[resolveTopOfStack] ${effectiveCard.name} requires basic land type choice, added resolution step`);
        continue;
      }

      if (requirement.kind === 'opponent' || requirement.kind === 'player') {
        // Tribute N is an opponent pay/decline choice, not a controller as-enters player pick.
        if (/\btribute\s+\d+\b/i.test(String(effectiveCard?.oracle_text || effectiveCard?.oracleText || ''))) {
          continue;
        }
        if (newPermanent.chosenPlayer) continue;
        const opponentOnly = requirement.kind === 'opponent';
        const allPlayers = state.players || [];
        const validPlayers = (Array.isArray(allPlayers) ? allPlayers : []).filter((p: any) => {
          if (!p || p.hasLost) return false;
          if (opponentOnly && String(p.id) === String(controller)) return false;
          return true;
        });
        const appliesControlChange = requirement.appliesControlChange === true;
        if (appliesControlChange) {
          (newPermanent as any).asEntersControlChangeQueued = true;
        }
        queueResolveTopOfStackPrompt(ctx, {
          type: ResolutionStepType.PLAYER_CHOICE,
          playerId: controller,
          description: requirement.reason || (opponentOnly
            ? `Choose an opponent for ${effectiveCard.name}`
            : `Choose a player for ${effectiveCard.name}`),
          mandatory: requirement.mandatory,
          sourceId: newPermId,
          sourceName: effectiveCard.name || 'Permanent',
          sourceImage: effectiveCard.image_uris?.small || effectiveCard.image_uris?.normal,
          permanentId: newPermId,
          // The client player modal hides anyone who is not isOpponent when opponentOnly is set.
          // Omitting the flag made Xantcha's "choose an opponent" prompt list no legal players.
          players: validPlayers.map((p: any) => {
            const id = String(p.id || '');
            const isSelf = id === String(controller);
            return {
              id,
              name: p.name || `Player ${p.seat}`,
              life: Number(state?.life?.[id] ?? p.life ?? 40),
              libraryCount: Number((state?.zones?.[id] as any)?.libraryCount ?? 0),
              isOpponent: !isSelf,
              isSelf,
            };
          }),
          opponentOnly,
          ...(appliesControlChange
            ? {
                controlChangeData: {
                  permanentId: newPermId,
                  isOptional: requirement.mandatory !== true,
                  goadsOnChange: false,
                  mustAttackEachCombat: mustAttackEachCombat(effectiveCard),
                  cantAttackOwner: cantAttackOwner(effectiveCard),
                },
              }
            : {}),
        } as any);
        debug(2, `[resolveTopOfStack] ${effectiveCard.name} requires ${opponentOnly ? 'opponent' : 'player'} choice, added resolution step`);
      }
    }
  }

  const cardNamePattern = /as .+? enters(?: the battlefield)?,?\s+(?:you may\s+)?(?:name|choose) a[n]? (?:[^.;,\n]+? )?card(?: name)?/i;
  if (cardNamePattern.test(oracleText) && !isReplaying) {
    if (!newPermanent.chosenCardName) {
      const cardNameChoiceCriteria = parseCardNameChoiceCriteriaFromOracleText(oracleText);
      const cardNameChoiceReason = cardNameChoiceCriteria.restrictionText === 'card'
        ? `Choose a card name for ${effectiveCard.name}`
        : `Choose a ${cardNameChoiceCriteria.restrictionText} name for ${effectiveCard.name}`;
      let candidateNames: string[] | undefined;
      try {
        candidateNames = listLocalCardNamesForChoiceSyncIfReady(cardNameChoiceCriteria);
      } catch (error) {
        debugWarn(1, `[resolveTopOfStack] Failed to build card-name candidates for ${effectiveCard.name}:`, error);
      }

      queueResolveTopOfStackPrompt(ctx, {
        type: ResolutionStepType.CARD_NAME_CHOICE,
        playerId: controller,
        description: `Choose a card name for ${effectiveCard.name}`,
        mandatory: !oracleText.includes('you may'),
        sourceId: newPermId,
        sourceName: effectiveCard.name || 'Permanent',
        sourceImage: effectiveCard.image_uris?.small || effectiveCard.image_uris?.normal,
        permanentId: newPermId,
        reason: cardNameChoiceReason,
        restrictionText: cardNameChoiceCriteria.restrictionText,
        ...(candidateNames && candidateNames.length > 0 ? { candidateNames } : {}),
      } as any);
      debug(2, `[resolveTopOfStack] ${effectiveCard.name} requires card name choice, added resolution step`);
    }
  }

  // Opponent/player as-enters choices are queued via getAsEntersChoiceRequirements above.

  const optionPattern = /as .+? enters(?: the battlefield)?,?\s+choose (.+?)(?:\.|$)/i;
  const optionMatch = oracleText.match(optionPattern);
  if (optionMatch && !isReplaying) {
    const choiceText = optionMatch[1];
    const isSpecificPattern =
      /a colou?r/.test(choiceText) ||
      /a creature type/.test(choiceText) ||
      /a basic land type/.test(choiceText) ||
      /a (?:card|nonland card)(?: name)?/.test(choiceText) ||
      /(?:an opponent|a player)/.test(choiceText);

    // After the real PLAYER_CHOICE resolves, chosenPlayer is set. Do not also
    // offer the leftover string "a player" as a modal option.
    if (!isSpecificPattern && !newPermanent.chosenOption && !newPermanent.chosenOptions && !newPermanent.chosenPlayer) {
      let options: string[] = [];
      let minSelections = 1;
      let maxSelections = 1;

      const fromAmongMatch = choiceText.match(/^(?:(\w+)\s+)?(?:abilities?|options?|cards?)\s+from\s+among\s+(.+)$/i);
      if (fromAmongMatch) {
        const numWord = fromAmongMatch[1]?.toLowerCase();
        const numMap: Record<string, number> = {
          one: 1, two: 2, three: 3, four: 4, five: 5,
          a: 1, an: 1,
        };
        const choiceCount = numWord ? (numMap[numWord] || parseInt(numWord, 10) || 1) : 1;
        minSelections = choiceCount;
        maxSelections = choiceCount;

        const itemList = fromAmongMatch[2];
        const parts = itemList.split(/,\s+(?:and\s+)?|(?:,\s+)?and\s+/);
        options = parts.map((p) => p.trim().replace(/^(a|an|the)\s+/i, '')).filter((p) => p.length > 0);

        debug(2, `[resolveTopOfStack] Parsed "from among" pattern: choose ${choiceCount} from ${options.join(', ')}`);
      } else {
        if (choiceText.includes(' or ')) {
          const parts = choiceText.split(/,?\s+or\s+/);
          options = parts.map((p) => p.trim().replace(/^(a|an|the)\s+/i, ''));
        } else if (choiceText.includes(',')) {
          options = choiceText.split(',').map((p) => p.trim().replace(/^(a|an|the)\s+/i, ''));
        }

        const chooseNMatch = choiceText.match(/^(\w+)\s+/);
        if (chooseNMatch) {
          const numWord = chooseNMatch[1].toLowerCase();
          const numMap: Record<string, number> = {
            one: 1, two: 2, three: 3, four: 4, five: 5,
          };
          if (numMap[numWord]) {
            minSelections = numMap[numWord];
            maxSelections = numMap[numWord];
          }
        }
      }

      if (options.length >= 2) {
        queueResolveTopOfStackPrompt(ctx, {
          type: ResolutionStepType.OPTION_CHOICE,
          playerId: controller,
          description: `Choose ${minSelections === maxSelections ? minSelections : `${minSelections}-${maxSelections}`} for ${effectiveCard.name}: ${options.join(', ')}`,
          mandatory: true,
          sourceId: newPermId,
          sourceName: effectiveCard.name || 'Permanent',
          sourceImage: effectiveCard.image_uris?.small || effectiveCard.image_uris?.normal,
          permanentId: newPermId,
          options: options.map((opt, idx) => ({
            id: `option_${idx}`,
            label: opt.charAt(0).toUpperCase() + opt.slice(1),
            value: opt,
          })),
          minSelections,
          maxSelections,
        } as any);
        debug(2, `[resolveTopOfStack] ${effectiveCard.name} requires option choice (${options.join('/')}, choose ${minSelections}), added resolution step`);
      }
    }
  }

  // Batch 24: amplify reveal is a player choice (OPTION_CHOICE multi-select, flag amplifyRevealChoice).
  if (isCreature) queueAmplifyRevealChoice(ctx, { controller: String(controller), newPermanent: options.newPermanent, newPermId: options.newPermId, isReplaying });
  queueReadAheadChapterChoice(ctx, options.newPermanent);
  queueChampionChoice(ctx, options.newPermanent);
  queueHideawayChoice(ctx, options.newPermanent);
  queueHiddenAgendaNameChoices(ctx, String(controller));

  const devourMatch = oracleText.match(/devour\s+(\d+)/);
  if (devourMatch && isCreature) {
    const devourValue = parseInt(devourMatch[1], 10);
    const availableCreatures = (state.battlefield || [])
      .filter((p: any) =>
        p.controller === controller &&
        p.id !== newPermId &&
        p.card?.type_line?.toLowerCase().includes('creature'))
      .map((p: any) => ({
        permanentId: p.id,
        cardName: p.card?.name || 'Creature',
        imageUrl: p.card?.image_uris?.small || p.card?.image_uris?.normal,
      }));

    if (availableCreatures.length > 0) {
      if (!isReplaying) {
        queueResolveTopOfStackPrompt(ctx, {
          type: ResolutionStepType.DEVOUR_SELECTION,
          playerId: controller,
          description: `Devour ${devourValue}: Choose any number of creatures to sacrifice`,
          mandatory: false,
          sourceId: newPermId,
          sourceName: effectiveCard.name || 'Creature',
          sourceImage: effectiveCard.image_uris?.small || effectiveCard.image_uris?.normal,
          devourValue,
          creatureId: newPermId,
          creatureName: effectiveCard.name || 'Creature',
          availableCreatures,
        } as any);

        debug(2, `[resolveTopOfStack] ${effectiveCard.name} has Devour ${devourValue}, created selection step with ${availableCreatures.length} available creatures`);
      } else {
        debug(2, '[resolveTopOfStack] Devour: skipping resolution step during replay');
      }
    } else {
      debug(2, `[resolveTopOfStack] ${effectiveCard.name} has Devour ${devourValue}, but no creatures to sacrifice`);
    }
  }

  try {
    const controlChangeEffects = detectControlChangeEffects(effectiveCard, newPermanent);
    const etbControlChangeEffects = controlChangeEffects.filter((e) => e.isETB);

    if (etbControlChangeEffects.length > 0 && !(newPermanent as any).asEntersControlChangeQueued && !newPermanent.chosenPlayer) {
      for (const effect of etbControlChangeEffects) {
        if (effect.type === 'enters_under_opponent_control') {
          (newPermanent as any).pendingControlChange = {
            type: 'enters_under_opponent_control',
            originalOwner: controller,
            goadsOnChange: effect.goadsOnChange || false,
            mustAttackEachCombat: mustAttackEachCombat(effectiveCard),
            cantAttackOwner: cantAttackOwner(effectiveCard),
          };
          debug(2, `[resolveTopOfStack] ${effectiveCard.name} has ETB control change - requires opponent selection`);
        } else if (effect.type === 'may_give_control_to_opponent') {
          (newPermanent as any).pendingControlChange = {
            type: 'may_give_opponent',
            originalOwner: controller,
            isOptional: true,
            goadsOnChange: effect.goadsOnChange || false,
          };
          debug(2, `[resolveTopOfStack] ${effectiveCard.name} has optional ETB control change`);
        } else if (effect.type === 'opponent_gains_control') {
          (newPermanent as any).pendingControlChange = {
            type: 'opponent_gains',
            originalOwner: controller,
          };
          debug(2, `[resolveTopOfStack] ${effectiveCard.name} has ETB opponent gains control`);
        }
      }
    }
  } catch (err) {
    debugError(1, '[resolveTopOfStack] Error checking control change effects:', err);
  }

  const gameId = String((ctx as any).gameId || '').trim();
  if (gameId && gameId !== 'unknown' && !(ctx as any).isReplaying) {
    checkAsEntersCopyChoiceForNewPermanents({ state: (ctx as any).state }, gameId);
  }
}
