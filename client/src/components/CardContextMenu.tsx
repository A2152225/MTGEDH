/**
 * CardContextMenu.tsx
 * 
 * A right-click context menu for cards on the battlefield.
 * Provides options based on the card's abilities:
 * - Tap/Untap
 * - Activate abilities (mana, fetch land, etc.)
 * - Add/remove counters
 * - View card details
 */

import React, { useEffect, useRef, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import type { BattlefieldPermanent, KnownCardRef } from '../../../shared/src';
import {
  getThresholdActivationStatus,
  parseActivatedAbilities as parseAbilitiesFull,
  getActivatedAbilityActivationStatus,
  type ParsedActivatedAbility,
  type ActivationContext,
} from '../utils/activatedAbilityParser';
import { getBattlefieldTapActionDecision } from '../utils/battlefieldTapAction';
import { canCreatureUseTapAbilityNow, hasCurrentHaste, isCurrentlyCreature } from '../utils/creatureUtils';
import { faceDownPublicLabel } from '../utils/faceDownUi';
import { ReportIssueMenuItem } from './ReportIssueMenuItem';
import { ManualModeMenuItems } from './ManualMode-handlers/ManualModeMenuItems';
import { useBecomeAuraEndEffectAction } from './BecomeAuraEndEffectContext';

export interface ActivatedAbilityOption {
  id: string;
  label: string;
  description: string;
  cost?: string;
  requiresTap?: boolean;
  requiresSacrifice?: boolean;
  isManaAbility?: boolean;
  isLoyaltyAbility?: boolean;
  isCrewAbility?: boolean;
  isStationAbility?: boolean;
  crewPower?: number;
  stationThreshold?: number;
}

export interface CardContextMenuProps {
  permanent: BattlefieldPermanent;
  battlefield?: readonly BattlefieldPermanent[];
  x: number;
  y: number;
  onClose: () => void;
  onTap?: (permanentId: string) => void;
  onUntap?: (permanentId: string) => void;
  onActivateAbility?: (
    permanentId: string,
    abilityId: string,
    ability?: ParsedActivatedAbility,
    xValue?: number,
  ) => void;
  onAddCounter?: (permanentId: string, counterType: string, amount: number) => void;
  onSacrifice?: (permanentId: string) => void;
  onRemove?: (permanentId: string) => void;
  onExchangeTextBoxes?: (permanentId: string) => void;
  onIgnoreForAutoPass?: (permanentId: string, cardName: string, imageUrl?: string) => void;
  onUnignoreForAutoPass?: (permanentId: string) => void;
  isIgnoredForAutoPass?: boolean;
  canActivate?: boolean;
  playerId?: string;
  hasPriority?: boolean;
  isOwnTurn?: boolean;
  isMainPhase?: boolean;
  stackEmpty?: boolean;
  currentStep?: string;
  hasThousandYearElixirEffect?: boolean;
}

/**
 * Convert ParsedActivatedAbility to ActivatedAbilityOption for the context menu
 */
function convertToMenuOption(ability: ParsedActivatedAbility): ActivatedAbilityOption {
  return {
    id: ability.id,
    label: ability.label,
    description: ability.description,
    cost: ability.cost,
    requiresTap: ability.requiresTap,
    requiresSacrifice: ability.requiresSacrifice,
    isManaAbility: ability.isManaAbility,
    isLoyaltyAbility: ability.isLoyaltyAbility,
    isCrewAbility: ability.isCrewAbility,
    isStationAbility: ability.isStationAbility,
    crewPower: ability.crewPower,
    stationThreshold: ability.stationThreshold,
  };
}

/**
 * Parse abilities from card oracle text using the comprehensive parser
 */
function parseActivatedAbilities(card: KnownCardRef, grantedAbilities?: readonly string[]): ActivatedAbilityOption[] {
  // Use the full ability parser for comprehensive coverage
  const parsed = parseAbilitiesFull(card, grantedAbilities);
  return parsed.map(convertToMenuOption);
}

/**
 * Get the appropriate icon for an ability based on its type
 */
function getAbilityIcon(ability: ActivatedAbilityOption): string {
  if (ability.isCrewAbility) return '🚗';
  if (ability.isStationAbility) return '🚀';
  if (ability.isManaAbility) return '💎';
  if (ability.requiresSacrifice) return '⚡';
  return '✨';
}

export function CardContextMenu({
  permanent,
  battlefield,
  x,
  y,
  onClose,
  onTap,
  onUntap,
  onActivateAbility,
  onAddCounter,
  onSacrifice,
  onRemove,
  onExchangeTextBoxes,
  onIgnoreForAutoPass,
  onUnignoreForAutoPass,
  isIgnoredForAutoPass = false,
  canActivate = true,
  playerId,
  hasPriority = false,
  isOwnTurn = false,
  isMainPhase = false,
  stackEmpty = true,
  currentStep,
  hasThousandYearElixirEffect = false,
}: CardContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ x, y });
  const { action: endEffectAction, disabledReason: endEffectReason, onEndEffect } =
    useBecomeAuraEndEffectAction(permanent.id);
  
  const card = permanent.card as KnownCardRef;
  const name = faceDownPublicLabel(permanent) || card?.name || (card as any)?.displayName || permanent.id;
  const isTapped = !!permanent.tapped;
  
  const parsedAbilities = useMemo(
    () => (card ? parseAbilitiesFull(card, permanent.grantedAbilities, { permanent, battlefield }) : []),
    [card, permanent, permanent.grantedAbilities, battlefield],
  );
  const isOwnPermanent = !playerId || String(permanent.controller || '') === String(playerId);
  const abilities = (isOwnPermanent
    ? parsedAbilities
    : parsedAbilities.filter((ability) => ability.anyPlayerMayActivate)
  ).map(convertToMenuOption);
  const tapActionDecision = useMemo(() => {
    if (isTapped) {
      return { kind: 'tap' } as const;
    }

    return getBattlefieldTapActionDecision(permanent, battlefield || [permanent], {
      hasThousandYearElixirEffect,
      controllerHasPriority: hasPriority,
      isMainPhase,
      isOwnTurn,
      stackEmpty,
      currentStep,
    });
  }, [battlefield, currentStep, hasPriority, hasThousandYearElixirEffect, isMainPhase, isOwnTurn, isTapped, permanent, stackEmpty]);
  const tapMenuDisabled = !canActivate || (!isTapped && tapActionDecision.kind === 'disabled');
  const tapMenuLabel = isTapped
    ? 'Untap'
    : tapActionDecision.kind === 'disabled'
      ? 'Tap (choose ability below)'
      : 'Tap';
  const tapMenuTitle = !isTapped && tapActionDecision.kind === 'disabled'
    ? tapActionDecision.reason
    : undefined;

  const activationContext = useMemo((): ActivationContext => ({
    isTapped,
    hasSummoningSickness: isCurrentlyCreature(permanent) && !canCreatureUseTapAbilityNow(permanent, battlefield || [permanent]),
    hasHaste: hasCurrentHaste(permanent, battlefield || [permanent]),
    hasThousandYearElixirEffect,
    controllerHasPriority: hasPriority,
    isMainPhase,
    isOwnTurn,
    stackEmpty,
    currentStep,
  }), [battlefield, currentStep, hasPriority, hasThousandYearElixirEffect, isMainPhase, isOwnTurn, isTapped, permanent, stackEmpty]);
  
  // Adjust position to keep menu on screen
  useEffect(() => {
    if (menuRef.current) {
      const rect = menuRef.current.getBoundingClientRect();
      const viewportW = window.innerWidth;
      const viewportH = window.innerHeight;
      
      let newX = x;
      let newY = y;
      
      if (x + rect.width > viewportW - 10) {
        newX = viewportW - rect.width - 10;
      }
      if (y + rect.height > viewportH - 10) {
        newY = viewportH - rect.height - 10;
      }
      
      if (newX !== x || newY !== y) {
        setPosition({ x: newX, y: newY });
      }
    }
  }, [x, y]);
  
  // Close on outside click or escape
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);
  
  const menuItemStyle: React.CSSProperties = {
    padding: '8px 12px',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontSize: 13,
    borderBottom: '1px solid rgba(255,255,255,0.1)',
    transition: 'background 0.1s',
  };
  
  const disabledStyle: React.CSSProperties = {
    ...menuItemStyle,
    opacity: 0.5,
    cursor: 'not-allowed',
  };
  
  const menuContent = (
    <div
      ref={menuRef}
      style={{
        position: 'fixed',
        left: position.x,
        top: position.y,
        backgroundColor: '#1a1a2e',
        border: '1px solid #4a4a6a',
        borderRadius: 8,
        boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
        minWidth: 200,
        maxWidth: 300,
        zIndex: 100000, // Very high to ensure it appears on top of all other elements
        color: '#fff',
        overflow: 'hidden',
      }}
    >
      {/* Header with card name */}
      <div
        style={{
          padding: '10px 12px',
          backgroundColor: '#252540',
          borderBottom: '1px solid #4a4a6a',
          fontWeight: 600,
          fontSize: 14,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {name}
        {isTapped && <span style={{ marginLeft: 8, color: '#888', fontSize: 11 }}>(tapped)</span>}
      </div>
      
      {/* Tap/Untap */}
      <div
        style={tapMenuDisabled ? disabledStyle : menuItemStyle}
        onClick={() => {
          if (tapMenuDisabled) return;
          if (isTapped) {
            onUntap?.(permanent.id);
          } else if (tapActionDecision.kind === 'activate') {
            onActivateAbility?.(permanent.id, tapActionDecision.ability.id, tapActionDecision.ability);
          } else {
            onTap?.(permanent.id);
          }
          onClose();
        }}
        onMouseEnter={(e) => {
          if (!tapMenuDisabled) {
            (e.currentTarget as HTMLElement).style.backgroundColor = 'rgba(255,255,255,0.1)';
          }
        }}
        onMouseLeave={(e) => {
          (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
        }}
        title={tapMenuTitle}
      >
        <span style={{ width: 20, textAlign: 'center' }}>{isTapped ? '🔄' : '↪️'}</span>
        <span>{tapMenuLabel}</span>
      </div>

      {onExchangeTextBoxes && (
        <div
          style={canActivate ? menuItemStyle : disabledStyle}
          onClick={() => {
            if (!canActivate) return;
            onExchangeTextBoxes(permanent.id);
            onClose();
          }}
          onMouseEnter={(e) => {
            if (canActivate) {
              (e.currentTarget as HTMLElement).style.backgroundColor = 'rgba(255,255,255,0.1)';
            }
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
          }}
        >
          <span style={{ width: 20, textAlign: 'center' }}>🔀</span>
          <span>Exchange text box…</span>
        </div>
      )}

      {/* Activated Abilities */}
      {abilities.length > 0 && (
        <>
          <div
            style={{
              padding: '6px 12px',
              backgroundColor: '#1e1e35',
              color: '#888',
              fontSize: 11,
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: 0.5,
            }}
          >
            Abilities
          </div>
          {abilities.map((ability) => {
            const activationStatus = getActivatedAbilityActivationStatus(
              parsedAbilities.find((entry) => entry.id === ability.id) || (ability as ParsedActivatedAbility),
              permanent,
              activationContext,
              battlefield || [permanent],
            );
            const canUse = (isOwnPermanent ? canActivate : hasPriority) && activationStatus.canActivate;
            const title = activationStatus.reason
              ? `${ability.description} (${activationStatus.reason})`
              : ability.description;
            
            return (
              <div
                key={ability.id}
                style={canUse ? menuItemStyle : disabledStyle}
                onClick={() => {
                  const fullAbility = parsedAbilities.find((entry) => entry.id === ability.id);
                  if (!canUse) {
                    // Never silent-return: tell the user why Add {C} / etc. did nothing.
                    const reason = activationStatus.reason || (!canActivate ? 'Cannot activate now' : 'Ability unavailable');
                    // Untapped mana abilities should still emit — client gate may be wrong for
                    // expanded TokenOptimization members; server is authoritative.
                    if (ability.isManaAbility && !isTapped && onActivateAbility && canActivate) {
                      onActivateAbility(permanent.id, ability.id, fullAbility);
                      onClose();
                      return;
                    }
                    window.alert(`${ability.label}: ${reason}`);
                    return;
                  }
                  if (!onActivateAbility) {
                    window.alert('Cannot activate: no activation handler (game not ready?).');
                    return;
                  }
                  onActivateAbility(permanent.id, ability.id, fullAbility);
                  onClose();
                }}
                onMouseEnter={(e) => {
                  if (canUse) {
                    (e.currentTarget as HTMLElement).style.backgroundColor = 'rgba(255,255,255,0.1)';
                  }
                }}
                onMouseLeave={(e) => {
                  (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
                }}
                title={title}
              >
                <span style={{ width: 20, textAlign: 'center' }}>
                  {getAbilityIcon(ability)}
                </span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 500 }}>{ability.label}</div>
                  <div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>
                    {ability.cost && <span style={{ marginRight: 8 }}>{ability.cost}</span>}
                    {ability.description}
                  </div>
                </div>
              </div>
            );
          })}
        </>
      )}
      
      {/* Counter Actions */}
      <div
        style={{
          padding: '6px 12px',
          backgroundColor: '#1e1e35',
          color: '#888',
          fontSize: 11,
          fontWeight: 600,
          textTransform: 'uppercase',
          letterSpacing: 0.5,
        }}
      >
        Counters
      </div>
      <div
        style={{ ...menuItemStyle, justifyContent: 'space-between' }}
      >
        <span>+1/+1 Counter</span>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            onClick={() => {
              onAddCounter?.(permanent.id, '+1/+1', 1);
              onClose();
            }}
            style={{
              padding: '2px 8px',
              fontSize: 12,
              borderRadius: 4,
              border: '1px solid #4a4a6a',
              backgroundColor: '#2a2a4a',
              color: '#8f8',
              cursor: 'pointer',
            }}
          >
            +1
          </button>
          <button
            onClick={() => {
              onAddCounter?.(permanent.id, '+1/+1', -1);
              onClose();
            }}
            style={{
              padding: '2px 8px',
              fontSize: 12,
              borderRadius: 4,
              border: '1px solid #4a4a6a',
              backgroundColor: '#2a2a4a',
              color: '#f88',
              cursor: 'pointer',
            }}
          >
            -1
          </button>
        </div>
      </div>
      
      {/* Sacrifice / Remove */}
      <div
        style={{
          padding: '6px 12px',
          backgroundColor: '#1e1e35',
          color: '#888',
          fontSize: 11,
          fontWeight: 600,
          textTransform: 'uppercase',
          letterSpacing: 0.5,
        }}
      >
        Actions
      </div>
      {endEffectAction && (
        <div
          style={endEffectAction.payable ? menuItemStyle : disabledStyle}
          onClick={() => {
            if (!endEffectAction.payable) return;
            onEndEffect(permanent.id);
            onClose();
          }}
          onMouseEnter={(e) => {
            if (endEffectAction.payable) {
              (e.currentTarget as HTMLElement).style.backgroundColor = 'rgba(255,255,255,0.1)';
            }
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
          }}
          title={endEffectReason ? (endEffectAction.label + ' (' + endEffectReason + ')') : endEffectAction.label}
        >
          <span style={{ width: 20, textAlign: 'center' }}>🌀</span>
          <span>{endEffectAction.label}</span>
        </div>
      )}
      {onSacrifice && (
        <div
          style={canActivate ? menuItemStyle : disabledStyle}
          onClick={() => {
            if (!canActivate) return;
            onSacrifice(permanent.id);
            onClose();
          }}
          onMouseEnter={(e) => {
            if (canActivate) {
              (e.currentTarget as HTMLElement).style.backgroundColor = 'rgba(239,68,68,0.2)';
            }
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
          }}
        >
          <span style={{ width: 20, textAlign: 'center' }}>💀</span>
          <span style={{ color: '#f88' }}>Sacrifice</span>
        </div>
      )}
      {onRemove && (
        <div
          style={menuItemStyle}
          onClick={() => {
            onRemove(permanent.id);
            onClose();
          }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLElement).style.backgroundColor = 'rgba(239,68,68,0.2)';
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
          }}
        >
          <span style={{ width: 20, textAlign: 'center' }}>❌</span>
          <span style={{ color: '#f88' }}>Remove from battlefield</span>
        </div>
      )}
      
      {/* Auto-Pass Section */}
      {(onIgnoreForAutoPass || onUnignoreForAutoPass) && (
        <>
          <div
            style={{
              padding: '6px 12px',
              backgroundColor: '#1e1e35',
              color: '#888',
              fontSize: 11,
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: 0.5,
            }}
          >
            Auto-Pass
          </div>
          {isIgnoredForAutoPass ? (
            <div
              style={menuItemStyle}
              onClick={() => {
                onUnignoreForAutoPass?.(permanent.id);
                onClose();
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLElement).style.backgroundColor = 'rgba(34,197,94,0.2)';
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
              }}
            >
              <span style={{ width: 20, textAlign: 'center' }}>✅</span>
              <span style={{ color: '#4ade80' }}>Stop Ignoring</span>
            </div>
          ) : (
            <div
              style={menuItemStyle}
              onClick={() => {
                const imageUrl = card?.image_uris?.small || card?.image_uris?.normal;
                onIgnoreForAutoPass?.(permanent.id, card?.name || 'Unknown', imageUrl);
                onClose();
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLElement).style.backgroundColor = 'rgba(250,204,21,0.2)';
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
              }}
              title="Ignore this card when checking for Smart Auto-Pass. Useful for cards like Elixir of Immortality when you have no cards in graveyard."
            >
              <span style={{ width: 20, textAlign: 'center' }}>🔇</span>
              <span style={{ color: '#facc15' }}>Ignore for Auto-Pass</span>
            </div>
          )}
        </>
      )}
      <ManualModeMenuItems
        objectId={permanent.id}
        fromZone="battlefield"
        itemStyle={menuItemStyle}
        onClose={onClose}
        extraBattlefield
      />
      <ReportIssueMenuItem
        separator
        target={{ cardId: String(card?.id || permanent.id), permanentId: permanent.id, cardName: name, zone: 'battlefield' }}
        onClose={onClose}
      />
    </div>
  );

  // Render in a portal to ensure it's on top of everything
  return createPortal(menuContent, document.body);
}

export default CardContextMenu;
