// server/src/state/modules/apply-event-handlers/applyEventEffectProgramZoneEvents.ts
// Extracted verbatim from server/src/state/modules/applyEvent.ts (applyEvent switch).
//
// Cluster: Effect-program driven zone moves and resolved instant/sorcery placement.
// Public entry: applyEffectProgramZoneEvents(ctx, e) -> true when it handled the event.
//
// Handles: setStackEntryCounters, moveResolvedInstantOrSorcery, effectProgramZoneMove, putCardFromHandOntoBattlefield
import type { GameContext } from "../../context";
import type { GameEvent } from "../../types";
import { pushCardToPlayerGraveyardWithReplacements } from "../graveyardEntryUtils.js";
import {
  repairReplayCardSourceZones,
  repairCardIdAwayFromZones,
  removeReplayStackSpell,
  isImpossibleFaceUpNonPermanentBattlefieldCard,
  isFaceDownBattlefieldPermanentFlags,
} from "../stackReplayUtils.js";
import { parsePT } from "../../utils";
import { debugWarn } from "../../../utils/debug.js";
import { pickMutablePlayerLibrary, writePlayerLibrary } from "../applyEventReplayCardMoveLibraryHelpers.js";
import { stampPermanentEntryTimestamp } from '../../../../../rules-engine/src/permanentTimestamps.js';
import { stampCardZoneRemoval } from '../../../../../rules-engine/src/oracleIRExecutorZoneOpsBattlefieldEntry.js';
import { queueParsedSubjectEvent } from '../triggerEmissionFamilyUtils.js';
import { cancelStaleTriggerOrderStepsAfterStackExile } from '../stackExileResolutionCleanup.js';

export function applyEffectProgramZoneEvents(ctx: GameContext, e: GameEvent): boolean {
  switch (e.type) {
      case "setStackEntryCounters": {
        const { stackItemId, counters } = e as GameEvent & { stackItemId: string; counters: Record<string, number> };
        const spell = ctx.state.stack?.find(item => item.id === stackItemId && item.type === 'spell');
        if (spell) Object.assign(spell, { entersBattlefieldWithCounters: { ...counters } });
        break;
      }

      case "moveResolvedInstantOrSorcery": {
        try {
          const controller = String((e as any).controller || (e as any).playerId || '').trim();
          const cardId = String((e as any).cardId || '').trim();
          const destination = String((e as any).destination || 'graveyard').trim().toLowerCase();
          const cardSnapshot = (e as any).card && typeof (e as any).card === 'object' && !Array.isArray((e as any).card)
            ? { ...((e as any).card as any) }
            : null;

          if (!controller || !cardId) break;

          const stack = Array.isArray(ctx.state.stack) ? ctx.state.stack : [];
          // A spell copy and its parent can have the same physical card ID.
          const stackItemId = String((e as any).stackItemId || '');
          const stackIndex = stack.findIndex(
            (entry: any) => stackItemId ? entry?.id === stackItemId : String(entry?.card?.id || '') === cardId,
          );
          if (stackIndex !== -1) {
            stack.splice(stackIndex, 1);
          }

          if (destination === 'ceased') {
            ctx.bumpSeq();
            break;
          }

          const zones = (ctx.state as any).zones = (ctx.state as any).zones || {};
          const playerZones = zones[controller] = zones[controller] || {};
          const card = cardSnapshot || { id: cardId };
          // CR 400.3: owner's graveyard/exile when the controller didn't own the card.
          const zoneOwner = String((e as any).zoneOwner || '').trim();
          const ownerZones = zoneOwner && zoneOwner !== controller
            ? (zones[zoneOwner] = zones[zoneOwner] || {})
            : playerZones;

          if (destination === 'graveyard' && ownerZones !== playerZones) {
            ownerZones.graveyard = ownerZones.graveyard || [];
            if (!ownerZones.graveyard.some((entry: any) => entry && String(entry.id || '') === cardId)) {
              if (pushCardToPlayerGraveyardWithReplacements(ctx, zoneOwner as any, card, ownerZones.graveyard)) {
                ownerZones.graveyardCount = ownerZones.graveyard.length;
              }
            }
          } else if (destination === 'exile' && ownerZones !== playerZones) {
            ownerZones.exile = ownerZones.exile || [];
            if (!ownerZones.exile.some((entry: any) => entry && String(entry.id || '') === cardId)) {
              ownerZones.exile.push({ ...card, zone: 'exile' });
              ownerZones.exileCount = ownerZones.exile.length;
            }
          } else if (destination === 'graveyard') {
            playerZones.graveyard = playerZones.graveyard || [];
            if (!playerZones.graveyard.some((entry: any) => entry && String(entry.id || '') === cardId)) {
              if (pushCardToPlayerGraveyardWithReplacements(ctx, controller as any, card, playerZones.graveyard)) {
                playerZones.graveyardCount = playerZones.graveyard.length;
              }
            }
          } else if (destination === 'exile') {
            playerZones.exile = playerZones.exile || [];
            if (!playerZones.exile.some((entry: any) => entry && String(entry.id || '') === cardId)) {
              playerZones.exile.push({ ...card, zone: 'exile' });
              playerZones.exileCount = playerZones.exile.length;
            }
          } else if (destination === 'hand') {
            playerZones.hand = playerZones.hand || [];
            if (!playerZones.hand.some((entry: any) => entry && String(entry.id || '') === cardId)) {
              playerZones.hand.push({ ...card, zone: 'hand' });
              playerZones.handCount = playerZones.hand.length;
            }
          } else if (destination === 'library') {
            const lib = ctx.libraries?.get(controller) || [];
            if (!lib.some((entry: any) => entry && String(entry.id || '') === cardId)) {
              if (String((e as any).libraryPosition || '') === 'top') lib.unshift({ ...card, zone: 'library' });
              else lib.push({ ...card, zone: 'library' });
              ctx.libraries?.set(controller, lib);
              playerZones.libraryCount = lib.length;
            }
          }

          ctx.bumpSeq();
        } catch (err) {
          debugWarn(1, 'applyEvent(moveResolvedInstantOrSorcery): failed', err);
        }
        break;
      }

      case "effectProgramZoneMove": {
        try {
          const playerId = String((e as any).playerId || '').trim();
          const fromPlayerId = String((e as any).fromPlayerId || playerId || '').trim();
          const cardId = String((e as any).cardId || '').trim();
          const fromZone = String((e as any).fromZone || '').trim().toLowerCase();
          const toZone = String((e as any).toZone || '').trim().toLowerCase();
          const permanentId = String((e as any).permanentId || '').trim();
          const fromPermanentId = String((e as any).fromPermanentId || '').trim();
          const cardSnapshot = (e as any).card && typeof (e as any).card === 'object' && !Array.isArray((e as any).card)
            ? { ...((e as any).card as any) }
            : null;

          if (!playerId || !fromZone || !toZone) break;

          // Do this before the "already in destination" return. A later exile→library
          // move can land first in a partial replay and must still clear the cast spell.
          let removedStackCard: any = null;
          if (fromZone === 'stack') {
            const stackItemId = String(
              (cardSnapshot as any)?.copiedFromStackItemId
              || (e as any).stackItemId
              || '',
            ).trim();
            removedStackCard = removeReplayStackSpell(ctx, cardId, stackItemId);
          }

          if (toZone === 'battlefield' && permanentId) {
            const battlefield = Array.isArray(ctx.state.battlefield) ? ctx.state.battlefield : [];
            if (battlefield.some((perm: any) => perm && String(perm.id || '') === permanentId)) {
              break;
            }
          } else if (cardId && toZone !== 'library' && toZone !== 'battlefield') {
            const zones = (ctx.state as any).zones || {};
            const dest = zones[playerId] || {};
            const destList = Array.isArray(dest[toZone]) ? dest[toZone] as any[] : [];
            if (destList.some((entry: any) => entry && String(entry.id || '') === cardId)) {
              break;
            }
          }

          let card: any = cardSnapshot ? { ...cardSnapshot } : (removedStackCard ? { ...removedStackCard } : null);

          if (fromZone === 'battlefield' && (fromPermanentId || cardId)) {
            const battlefield = Array.isArray(ctx.state.battlefield) ? ctx.state.battlefield : [];
            // Some builders (move_zone with a library-placement choice) name no permanent id; fall back to the card id,
            // which is the permanent id or the id of the card on it.
            const permIndex = battlefield.findIndex((perm: any) => perm && (fromPermanentId
              ? String(perm.id || '') === fromPermanentId
              : String(perm.id || '') === cardId || String(perm.card?.id || '') === cardId));
            if (permIndex !== -1) {
              const [permanent] = battlefield.splice(permIndex, 1);
              if (!card && permanent?.card) {
                card = { ...permanent.card };
              } else if (card && permanent?.card?.id && String(card.id || '') === String(permanent.id || '')
                && String(permanent.card.id) !== String(card.id)) {
                // The saved snapshot carried the permanent id; the card that lands in the next zone keeps its own id.
                card = { ...card, id: permanent.card.id };
              }
            }
          } else if (fromZone === 'library') {
            const lib = pickMutablePlayerLibrary(ctx, fromPlayerId);
            const libIndex = cardId
              ? lib.findIndex((entry: any) => entry && String(entry.id || '') === cardId)
              : -1;
            if (libIndex !== -1) {
              card = stampCardZoneRemoval(lib.splice(libIndex, 1)[0], 'library', libIndex);
              writePlayerLibrary(ctx, fromPlayerId, lib);
            }
          } else if (fromZone === 'hand' || fromZone === 'graveyard' || fromZone === 'exile') {
            const zones = (ctx.state as any).zones || {};
            const z = zones[fromPlayerId] || {};
            const sourceList = Array.isArray(z[fromZone]) ? z[fromZone] as any[] : [];
            const sourceIndex = cardId
              ? sourceList.findIndex((entry: any) => entry && String(entry.id || '') === cardId)
              : -1;
            if (sourceIndex !== -1) {
              card = stampCardZoneRemoval(sourceList.splice(sourceIndex, 1)[0], fromZone, sourceIndex);
              z[`${fromZone}Count`] = sourceList.length;
            }
          }

          if (!card && cardSnapshot) {
            card = { ...cardSnapshot };
          }

          // Undo/replay can miss the source splice (id drift) and still enter from
          // cardSnapshot — strip any remaining ghost with the same card.id first.
          if (card) {
            const resolvedCardId = String(card.id || cardId || '').trim();
            if (resolvedCardId) {
              if (toZone === 'battlefield') {
                repairReplayCardSourceZones(ctx, fromPlayerId, resolvedCardId);
              } else if (toZone === 'graveyard') {
                repairCardIdAwayFromZones(ctx, fromPlayerId, resolvedCardId, [
                  'hand',
                  'exile',
                  'library',
                ]);
              } else if (toZone === 'exile') {
                repairCardIdAwayFromZones(ctx, fromPlayerId, resolvedCardId, [
                  'hand',
                  'library',
                ]);
              } else if (toZone === 'hand') {
                repairCardIdAwayFromZones(ctx, fromPlayerId, resolvedCardId, [
                  'exile',
                  'library',
                  'graveyard',
                ]);
              }
            }
          }

          if (toZone === 'battlefield' && permanentId && card) {
            if (isImpossibleFaceUpNonPermanentBattlefieldCard(card, e)) {
              // Face-up instants/sorceries cannot enter the battlefield via replay.
              // Divert to graveyard so the physical card is not lost after the source splice.
              const zones = (ctx.state as any).zones = (ctx.state as any).zones || {};
              const z = zones[playerId] = zones[playerId] || {
                hand: [],
                handCount: 0,
                graveyard: [],
                graveyardCount: 0,
                exile: [],
                exileCount: 0,
              };
              z.graveyard = Array.isArray(z.graveyard) ? z.graveyard : [];
              const gy = z.graveyard as any[];
              if (!gy.some((entry: any) => entry && String(entry.id || '') === String(card.id || ''))) {
                pushCardToPlayerGraveyardWithReplacements(ctx as any, playerId, card, gy);
                z.graveyardCount = gy.length;
              }
            } else {
              const battlefield = Array.isArray(ctx.state.battlefield)
                ? ctx.state.battlefield
                : ((ctx.state as any).battlefield = []);
              const typeLine = String(card.type_line || '').toLowerCase();
              const isCreature = typeLine.includes('creature');
              const arrival = (e as any).arrivalPermanent && typeof (e as any).arrivalPermanent === 'object'
                && !Array.isArray((e as any).arrivalPermanent)
                ? { ...((e as any).arrivalPermanent as Record<string, unknown>) }
                : null;
              const arrivalCard = arrival && arrival.card && typeof arrival.card === 'object' ? arrival.card as any : null;
              if (arrival) delete arrival.card;
              const faceDown = isFaceDownBattlefieldPermanentFlags(e, card, arrival);
              const enteredBySourceId = String((e as any).effectProgramSourceId || (e as any).oracleIrSourceId || '').trim();
              battlefield.push({
                id: permanentId,
                controller: String((e as any).controllerId || playerId).trim() || playerId,
                ...(enteredBySourceId ? { enteredBySourceId } : {}),
                owner: String((e as any).ownerId || (e as any).fromPlayerId || playerId).trim() || playerId,
                tapped: (e as any).tapped === true || (e as any).entersTapped === true,
                counters: {},
                faceDown: (arrival ? arrival.faceDown === true : faceDown) || undefined,
                basePower: isCreature ? parsePT(card.power) : undefined,
                baseToughness: isCreature ? parsePT(card.toughness) : undefined,
                summoningSickness: isCreature || Boolean(arrivalCard),
                // Entered-tapped / face-down / printed-stat state saved with the arrival (oracleIRReplayZoneDepartures.ts).
                ...(arrival || {}),
                card: { ...(arrivalCard || card), zone: 'battlefield' },
              } as any);
              stampPermanentEntryTimestamp(ctx.state, battlefield[battlefield.length - 1]);
            }
          } else if (toZone === 'library' && card) {
            const lib = pickMutablePlayerLibrary(ctx, playerId);
            if (!lib.some((entry: any) => entry && String(entry.id || '') === String(card.id || ''))) {
              const placement = String((e as any).libraryPlacement || '').trim().toLowerCase() === 'bottom'
                ? 'bottom'
                : 'top';
              if (placement === 'bottom') {
                lib.push({ ...card, zone: 'library' });
              } else {
                lib.unshift({ ...card, zone: 'library' });
              }
              writePlayerLibrary(ctx, playerId, lib);
              try {
                queueParsedSubjectEvent(ctx, {
                  event: 'put_into_library',
                  subjectPermanent: { id: String(card.id || ''), controller: fromPlayerId || playerId, card },
                  subjectControllerId: String(fromPlayerId || playerId || ''),
                  triggerType: 'put_into_library',
                  fromZone: String(fromZone || 'anywhere'),
                });
              } catch { /* best-effort */ }
            }
          } else if ((toZone === 'hand' || toZone === 'graveyard' || toZone === 'exile') && card) {
            const zones = (ctx.state as any).zones = (ctx.state as any).zones || {};
            const z = zones[playerId] = zones[playerId] || {
              hand: [],
              handCount: 0,
              graveyard: [],
              graveyardCount: 0,
              exile: [],
              exileCount: 0,
            };
            z[toZone] = Array.isArray(z[toZone]) ? z[toZone] : [];
            const destList = z[toZone] as any[];
            if (!destList.some((entry: any) => entry && String(entry.id || '') === String(card.id || ''))) {
              if (toZone === 'graveyard' && fromZone === 'battlefield' && card?.isToken === true) {
                // Tokens cease to exist off the battlefield. The splice above is the replay.
              } else if (e.committedRemoval === 'sacrifice' || e.committedRemoval === 'destroy' || e.committedRemoval === 'move') {
                // These are committed destinations, not fresh replacement or
                // trigger proposals against a partially removed battlefield.
                destList.push({ ...card, zone: toZone });
              } else if (toZone === 'graveyard') {
                pushCardToPlayerGraveyardWithReplacements(ctx as any, playerId, card, destList, {
                  deferGraveyardTriggers: (e as any).skipGraveyardEntryTriggers === true,
                });
              } else {
                destList.push({ ...card, zone: toZone });
                if (toZone === 'exile') {
                  const exileFrom = String(fromZone || 'anywhere');
                  queueParsedSubjectEvent(ctx, {
                    event: 'exiled',
                    subjectPermanent: { id: String(card.id || ''), controller: fromPlayerId, card },
                    subjectControllerId: String(fromPlayerId || playerId || ''),
                    triggerType: exileFrom === 'graveyard' ? 'exiled_from_graveyard' : 'exiled',
                    fromZone: exileFrom,
                    matchContext: {
                      fromZone: exileFrom,
                      zoneOwnerId: String(fromPlayerId || playerId || ''),
                      exileControllerId: String((e as any).controller || (e as any).playerId || playerId || ''),
                    },
                  });
                }
              }
              z[`${toZone}Count`] = destList.length;
            }
          }

          if (fromZone === 'stack') {
            cancelStaleTriggerOrderStepsAfterStackExile(ctx);
          }
          ctx.bumpSeq();
        } catch (err) {
          debugWarn(1, 'applyEvent(effectProgramZoneMove): failed', err);
        }
        break;
      }

      case "putCardFromHandOntoBattlefield": {
        try {
          const playerId = String((e as any).playerId || '').trim();
          const cardId = String((e as any).cardId || '').trim();
          const permanentId = String((e as any).permanentId || '').trim();
          const tappedAndAttacking = (e as any).tappedAndAttacking === true;
          const cardSnapshot = (e as any).card && typeof (e as any).card === 'object' && !Array.isArray((e as any).card)
            ? { ...((e as any).card as any) }
            : null;

          if (!playerId || !permanentId) break;

          const zones = (ctx.state as any).zones = (ctx.state as any).zones || {};
          const z = zones[playerId] = zones[playerId] || {
            hand: [],
            handCount: 0,
            library: [],
            libraryCount: 0,
            graveyard: [],
            graveyardCount: 0,
            exile: [],
            exileCount: 0,
          };

          let card: any = null;
          if (Array.isArray(z.hand)) {
            const handIndex = (z.hand as any[]).findIndex((entry: any) => entry && String(entry.id || '') === cardId);
            if (handIndex !== -1) {
              [card] = (z.hand as any[]).splice(handIndex, 1);
              z.handCount = (z.hand as any[]).length;
            }
          }

          if (!card && cardSnapshot) {
            card = { ...cardSnapshot };
          }

          // Same undo/replay dual-zone guard as effectProgramZoneMove.
          if (card) {
            const resolvedCardId = String(card.id || cardId || '').trim();
            if (resolvedCardId) {
              repairReplayCardSourceZones(ctx, playerId, resolvedCardId);
            }
          }

          const battlefield = Array.isArray(ctx.state.battlefield) ? ctx.state.battlefield : ((ctx.state as any).battlefield = []);
          const existingPermanent = battlefield.find((perm: any) => perm && String(perm.id || '') === permanentId);

          if (!existingPermanent && card) {
            if (isImpossibleFaceUpNonPermanentBattlefieldCard(card, e)) {
              z.graveyard = Array.isArray(z.graveyard) ? z.graveyard : [];
              const gy = z.graveyard as any[];
              if (!gy.some((entry: any) => entry && String(entry.id || '') === String(card.id || ''))) {
                pushCardToPlayerGraveyardWithReplacements(ctx as any, playerId, card, gy);
                z.graveyardCount = gy.length;
              }
            } else {
              const typeLine = String(card.type_line || '').toLowerCase();
              const isCreature = typeLine.includes('creature');
              const faceDown = isFaceDownBattlefieldPermanentFlags(e, card);
              battlefield.push({
                id: permanentId,
                controller: playerId,
                owner: playerId,
                tapped: tappedAndAttacking || (e as any).tapped === true,
                counters: {},
                faceDown: faceDown || undefined,
                basePower: isCreature ? parsePT(card.power) : undefined,
                baseToughness: isCreature ? parsePT(card.toughness) : undefined,
                summoningSickness: isCreature && !tappedAndAttacking,
                isAttacking: tappedAndAttacking,
                card: { ...card, zone: 'battlefield' },
              } as any);
              stampPermanentEntryTimestamp(ctx.state, battlefield[battlefield.length - 1]);
            }
          }

          ctx.bumpSeq();
        } catch (err) {
          debugWarn(1, 'applyEvent(putCardFromHandOntoBattlefield): failed', err);
        }
        break;
      }

      default:
        return false;
  }

  return true;
}
