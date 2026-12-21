// client/src/components/GameStatusIndicator.tsx
// Visual indicator for game-wide status (turn, phase, step, priority, special designations, etc.)
// Also includes control buttons (Concede, Leave Game, Undo) and randomness (Dice, Coin Flip) in the same row.
// Also includes AI control toggle for autopilot mode.

import React, { useState, useRef, useEffect, useLayoutEffect, useCallback, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { PlayerRef, PlayerID } from '../../../shared/src';
import type { UndoBoundaryPreview } from './UndoRequestModal';
import { DelayedSpellCopyPendingPill } from './DelayedSpellCopyPendingPill';

type UndoScope = 'step' | 'phase' | 'previousPhase' | 'turn';

interface Props {
  turn?: number;
  phase?: string;
  step?: string;
  turnPlayer?: PlayerID;
  priority?: PlayerID;
  players: PlayerRef[];
  you?: PlayerID;
  combat?: {
    phase: string;
    attackers?: readonly { permanentId: string; defending?: string }[];
  };
  // Special game designations (Rules 724-730)
  monarch?: PlayerID | null;
  initiative?: PlayerID | null;
  dayNight?: 'day' | 'night' | null;
  cityBlessing?: Record<PlayerID, boolean>;
  // Control button handlers
  isYouPlayer?: boolean;
  isSpectator?: boolean;
  isPreGame?: boolean;
  onJoinAsPlayer?: () => void;
  onSpectate?: () => void;
  phaseStrip?: ReactNode;
  gameOver?: boolean;
  immediateConcede?: boolean;
  onConcede?: () => void;
  onLeaveGame?: () => void;
  onUndo?: (scope: UndoScope) => void;
  onOpenUndoMenu?: () => void;
  availableUndoCount?: number;
  smartUndoCounts?: {
    stepCount: number;
    phaseCount: number;
    previousPhaseCount: number;
    turnCount: number;
    semanticStepCount?: number;
    semanticPhaseCount?: number;
    previews?: {
      step?: UndoBoundaryPreview;
      phase?: UndoBoundaryPreview;
      previousPhase?: UndoBoundaryPreview;
      turn?: UndoBoundaryPreview;
    };
  };
  undoTurnPhaseTargets?: Array<{
    turnNumber?: number;
    phase: string;
    step?: string;
    turnPlayer?: string;
    turnPlayerName?: string;
    round?: number;
    label: string;
    eventsToUndo: number;
  }>;
  onUndoToTurnPhase?: (target: { turnNumber?: number; phase: string; step?: string }) => void;
  onRequestUndoTurnPhaseTargets?: () => void;
  // Randomness handlers
  onRollDie?: (sides: number) => void;
  onFlipCoin?: () => void;
  extraActions?: ReactNode;
  // AI control
  aiControlEnabled?: boolean;
  aiStrategy?: string;
  onToggleAIControl?: (enable: boolean, difficulty?: number) => void;
  /** Tighter single-row layout for mobile play. */
  compact?: boolean;
  onPassPriority?: () => void;
  /** AM-33: state.delayedSpellCopiesThisTurn (next-cast copy riders pending this turn). */
  delayedSpellCopies?: unknown;
}

// Maps phase values to display names and colors
const phaseConfig: Record<string, { label: string; color: string; icon: string }> = {
  'PRE_GAME': { label: 'Pre-game', color: '#9ca3af', icon: '⏳' },
  'pre_game': { label: 'Pre-game', color: '#9ca3af', icon: '⏳' },
  'beginning': { label: 'Beginning', color: '#60a5fa', icon: '🌅' },
  'precombatMain': { label: 'Main 1', color: '#34d399', icon: '✨' },
  'main1': { label: 'Main 1', color: '#34d399', icon: '✨' },
  'combat': { label: 'Combat', color: '#f87171', icon: '⚔️' },
  'postcombatMain': { label: 'Main 2', color: '#34d399', icon: '✨' },
  'main2': { label: 'Main 2', color: '#34d399', icon: '✨' },
  'ending': { label: 'Ending', color: '#a78bfa', icon: '🌙' },
};

// Maps step values to display names
const stepConfig: Record<string, { label: string; subColor: string }> = {
  'untap': { label: 'Untap', subColor: '#93c5fd' },
  'upkeep': { label: 'Upkeep', subColor: '#93c5fd' },
  'draw': { label: 'Draw', subColor: '#93c5fd' },
  'main': { label: 'Main', subColor: '#6ee7b7' },
  'beginCombat': { label: 'Begin Combat', subColor: '#fca5a5' },
  'declareAttackers': { label: 'Attackers', subColor: '#fca5a5' },
  'declareBlockers': { label: 'Blockers', subColor: '#fca5a5' },
  'combatDamage': { label: 'Damage', subColor: '#fca5a5' },
  'endCombat': { label: 'End Combat', subColor: '#fca5a5' },
  'endStep': { label: 'End Step', subColor: '#c4b5fd' },
  'end': { label: 'End Step', subColor: '#c4b5fd' },
  'cleanup': { label: 'Cleanup', subColor: '#c4b5fd' },
};

const UNDO_MENU_Z = 8500;

function computeUndoMenuBox(button: HTMLElement, menu: HTMLElement | null) {
  const rect = button.getBoundingClientRect();
  const gap = 4;
  const pad = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(Math.max(280, rect.width), vw - pad * 2);
  const menuH = menu?.offsetHeight || 200;
  const spaceBelow = vh - rect.bottom - gap;
  const spaceAbove = rect.top - gap;
  const openUp = spaceBelow < Math.min(menuH, 180) && spaceAbove > spaceBelow;
  const left = Math.min(Math.max(pad, rect.right - width), vw - width - pad);
  const maxHeight = Math.max(80, (openUp ? spaceAbove : spaceBelow) - pad);
  const top = openUp
    ? Math.max(pad, rect.top - gap - Math.min(menuH, maxHeight))
    : rect.bottom + gap;
  return { top, left, width, maxHeight };
}

export function GameStatusIndicator({ 
  turn, phase, step, turnPlayer, priority, players, you, combat,
  monarch, initiative, dayNight, cityBlessing,
  isYouPlayer, isSpectator, isPreGame, onJoinAsPlayer, onSpectate, phaseStrip, gameOver, immediateConcede, onConcede, onLeaveGame, onUndo, onOpenUndoMenu, availableUndoCount = 0,
  undoTurnPhaseTargets = [],
  onUndoToTurnPhase,
  onRequestUndoTurnPhaseTargets,
  onRollDie, onFlipCoin,
  extraActions,
  delayedSpellCopies,
  aiControlEnabled, aiStrategy, onToggleAIControl,
  compact = false,
  onPassPriority,
}: Props) {
  const [showDiceMenu, setShowDiceMenu] = useState(false);
  const [showUndoMenu, setShowUndoMenu] = useState(false);
  const [undoMenuBox, setUndoMenuBox] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const diceMenuRef = useRef<HTMLDivElement>(null);
  const undoMenuRef = useRef<HTMLDivElement>(null);
  const undoButtonRef = useRef<HTMLButtonElement>(null);
  const layoutUndoMenu = useCallback(() => {
    const btn = undoButtonRef.current;
    if (!btn) return;
    setUndoMenuBox(computeUndoMenuBox(btn, undoMenuRef.current));
  }, []);
  useLayoutEffect(() => {
    if (!showUndoMenu) {
      setUndoMenuBox(null);
      return;
    }
    layoutUndoMenu();
    const raf = requestAnimationFrame(layoutUndoMenu);
    window.addEventListener('resize', layoutUndoMenu);
    window.addEventListener('scroll', layoutUndoMenu, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', layoutUndoMenu);
      window.removeEventListener('scroll', layoutUndoMenu, true);
    };
  }, [showUndoMenu, undoTurnPhaseTargets.length, layoutUndoMenu]);
  // Close menus when clicking outside (portaled undo list is not under undoButtonRef)
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (diceMenuRef.current && !diceMenuRef.current.contains(event.target as Node)) {
        setShowDiceMenu(false);
      }
      const target = event.target as Node;
      const inUndoBtn = Boolean(undoButtonRef.current?.contains(target));
      const inUndoMenu = Boolean(undoMenuRef.current?.contains(target));
      if (showUndoMenu && !inUndoBtn && !inUndoMenu) {
        setShowUndoMenu(false);
      }
    }
    if (showDiceMenu || showUndoMenu) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [showDiceMenu, showUndoMenu]);
  
  const phaseKey = String(phase || '').toLowerCase();
  const stepKey = String(step || '').toLowerCase();
  const canOpenUndoMenu = Boolean(isYouPlayer && availableUndoCount > 0);

  const phaseInfo = phaseConfig[phase || ''] || phaseConfig[phaseKey] || { label: phase || '-', color: '#6b7280', icon: '🎮' };
  const stepInfo = stepConfig[step || ''] || stepConfig[stepKey] || { label: step || '', subColor: '#9ca3af' };

  const turnPlayerName = players.find(p => p.id === turnPlayer)?.name || turnPlayer || '-';
  const priorityPlayerName = players.find(p => p.id === priority)?.name || priority || '-';
  const turnNumber = Math.max(1, Number(turn) || 1);
  // Display-only: one round = each seated player has had a turn.
  const seatedPlayerCount = Math.max(
    1,
    (players || []).filter((p) => p?.id && !(p as any).spectator && !(p as any).isSpectator).length
      || (players || []).length
      || 1,
  );
  const roundNumber = Math.floor((turnNumber - 1) / seatedPlayerCount) + 1;
  
  const isYourTurn = turnPlayer === you;
  const youHavePriority = priority === you;

  // Combat info
  const isCombatPhase = phaseKey === 'combat';
  const attackerCount = combat?.attackers?.length || 0;

  // Special designations
  const monarchPlayer = monarch ? players.find(p => p.id === monarch) : null;
  const isYouMonarch = monarch === you;
  const initiativePlayer = initiative ? players.find(p => p.id === initiative) : null;
  const isYouInitiative = initiative === you;
  const youHaveBlessing = you ? cityBlessing?.[you] : false;
  const anyoneHasBlessing = cityBlessing ? Object.values(cityBlessing).some(v => v) : false;
  const showAiControl = Boolean(onToggleAIControl && isYouPlayer && !gameOver);
  const showBottomActionRow = !compact && Boolean(extraActions || onConcede || onLeaveGame || onUndo);

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      gap: compact ? 6 : 10,
      padding: compact ? '6px 10px' : '8px 20px 8px 16px',
      background: 'linear-gradient(90deg, rgba(15,15,25,0.95), rgba(25,25,40,0.95))',
      borderRadius: 10,
      border: '1px solid rgba(99,102,241,0.3)',
      boxShadow: compact ? '0 2px 8px rgba(0,0,0,0.25)' : '0 4px 16px rgba(0,0,0,0.3)',
      color: '#e5e7eb',
      fontSize: compact ? 12 : 13,
      width: '100%',
      minWidth: 0,
      maxWidth: '100%',
      boxSizing: 'border-box',
      overflow: 'hidden',
    }}>
      <div style={{
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 16,
        flexWrap: 'wrap',
        width: '100%',
        minWidth: 0,
        maxWidth: '100%',
      }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 16,
          flexWrap: 'wrap',
          rowGap: 8,
          flex: '1 1 auto',
          minWidth: 0,
        }}>
      {/* Turn + Round (round is display-only from cumulative turn / seated players) */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ 
            fontSize: 11, 
            color: '#9ca3af', 
            textTransform: 'uppercase', 
            letterSpacing: '0.05em' 
          }}>
            Turn
          </span>
          <span style={{ 
            fontWeight: 700, 
            fontSize: 18,
            color: '#fff',
            minWidth: 24,
            textAlign: 'center'
          }}>
            {turnNumber}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ 
            fontSize: 11, 
            color: '#9ca3af', 
            textTransform: 'uppercase', 
            letterSpacing: '0.05em' 
          }}>
            Round
          </span>
          <span
            title={`Round ${roundNumber} (turn ${turnNumber}, ${seatedPlayerCount} players)`}
            style={{ 
              fontWeight: 700, 
              fontSize: 18,
              color: '#c4b5fd',
              minWidth: 24,
              textAlign: 'center'
            }}
          >
            {roundNumber}
          </span>
        </div>
      </div>

      {/* Vertical divider */}
      <div style={{ width: 1, height: 32, background: 'rgba(255,255,255,0.15)' }} />

      {/* Turn player indicator */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div style={{
          width: 8,
          height: 8,
          borderRadius: '50%',
          background: isYourTurn ? '#10b981' : '#6b7280',
          boxShadow: isYourTurn ? '0 0 8px #10b981' : 'none',
        }} />
        <span style={{ color: '#9ca3af', fontSize: 11 }}>Active:</span>
        <span style={{ 
          fontWeight: 600, 
          color: isYourTurn ? '#34d399' : '#e5e7eb'
        }}>
          {isYourTurn ? 'You' : turnPlayerName}
        </span>
      </div>

      {/* Priority indicator */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <div style={{ 
        display: 'flex', 
        alignItems: 'center', 
        gap: 6,
        padding: '4px 10px',
        borderRadius: 6,
        background: youHavePriority ? 'rgba(16,185,129,0.2)' : 'transparent',
        border: youHavePriority ? '1px solid rgba(16,185,129,0.4)' : '1px solid transparent',
      }}>
        <span style={{ color: '#9ca3af', fontSize: 11 }}>Priority:</span>
        <span style={{ 
          fontWeight: 600, 
          color: youHavePriority ? '#34d399' : '#e5e7eb'
        }}>
          {youHavePriority ? '✓ You' : priorityPlayerName}
        </span>
      </div>
      {youHavePriority && onPassPriority && !isSpectator && !gameOver && (
        <button
          type="button"
          onClick={onPassPriority}
          style={{
            minHeight: 36,
            padding: '8px 16px',
            borderRadius: 6,
            border: 'none',
            background: '#10b981',
            color: '#fff',
            cursor: 'pointer',
            fontSize: 14,
            fontWeight: 700,
            whiteSpace: 'nowrap',
          }}
          title="Pass priority"
        >
          Pass
        </button>
      )}
      </div>

      {isSpectator && (
        <span
          style={{
            padding: '2px 8px',
            borderRadius: 4,
            background: 'rgba(147, 197, 253, 0.18)',
            border: '1px solid rgba(147, 197, 253, 0.45)',
            color: '#93c5fd',
            fontSize: 10,
            fontWeight: 700,
            letterSpacing: '0.06em',
          }}
        >
          SPECTATING
        </span>
      )}

      {isPreGame && isSpectator && onJoinAsPlayer && (
        <button
          type="button"
          onClick={onJoinAsPlayer}
          style={{
            padding: '4px 10px',
            fontSize: 11,
            fontWeight: 600,
            background: 'rgba(16, 185, 129, 0.22)',
            border: '1px solid rgba(16, 185, 129, 0.5)',
            borderRadius: 4,
            color: '#6ee7b7',
            cursor: 'pointer',
          }}
          title="Take a seat in this pre-game lobby"
        >
          Join this game
        </button>
      )}

      {isPreGame && isYouPlayer && onSpectate && (
        <button
          type="button"
          onClick={onSpectate}
          style={{
            padding: '4px 10px',
            fontSize: 11,
            fontWeight: 600,
            background: 'rgba(147, 197, 253, 0.16)',
            border: '1px solid rgba(147, 197, 253, 0.4)',
            borderRadius: 4,
            color: '#93c5fd',
            cursor: 'pointer',
          }}
          title="Watch this pre-game lobby as a spectator"
        >
          Spectate
        </button>
      )}

      {/* Vertical divider */}
      <div style={{ width: 1, height: 32, background: 'rgba(255,255,255,0.15)' }} />

      {/* Phase indicator: docked navigator replaces the static chip when provided */}
      {phaseStrip ? (
        <div style={{ flex: '0 1 auto', minWidth: 0 }}>
          {phaseStrip}
        </div>
      ) : (
      <div style={{ 
        display: 'flex', 
        alignItems: 'center', 
        gap: 8,
        padding: '4px 12px',
        borderRadius: 6,
        background: `${phaseInfo.color}22`,
        border: `1px solid ${phaseInfo.color}44`,
      }}>
        <span style={{ fontSize: 16 }}>{phaseInfo.icon}</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
          <span style={{ 
            fontWeight: 600, 
            color: phaseInfo.color,
            lineHeight: '1.2'
          }}>
            {phaseInfo.label}
          </span>
          {stepInfo.label && (
            <span style={{ 
              fontSize: 10, 
              color: stepInfo.subColor,
              lineHeight: '1.2'
            }}>
              {stepInfo.label}
            </span>
          )}
        </div>
      </div>
      )}

      {/* Combat indicator (when in combat) */}
      {isCombatPhase && attackerCount > 0 && (
        <>
          <div style={{ width: 1, height: 32, background: 'rgba(255,255,255,0.15)' }} />
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 6,
            background: 'rgba(239,68,68,0.2)',
            border: '1px solid rgba(239,68,68,0.4)',
          }}>
            <span style={{ fontSize: 14 }}>⚔️</span>
            <span style={{ color: '#fca5a5', fontWeight: 600 }}>
              {attackerCount} Attacker{attackerCount !== 1 ? 's' : ''}
            </span>
          </div>
        </>
      )}

      {/* Day/Night indicator */}
      {dayNight && (
        <>
          <div style={{ width: 1, height: 32, background: 'rgba(255,255,255,0.15)' }} />
          <div 
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 6,
              background: dayNight === 'day' 
                ? 'rgba(251,191,36,0.2)' 
                : 'rgba(99,102,241,0.2)',
              border: dayNight === 'day' 
                ? '1px solid rgba(251,191,36,0.4)' 
                : '1px solid rgba(99,102,241,0.4)',
            }}
            aria-label={`It is currently ${dayNight}`}
          >
            <span style={{ fontSize: 16 }}>
              {dayNight === 'day' ? '☀️' : '🌙'}
            </span>
            <span style={{ 
              fontWeight: 600, 
              color: dayNight === 'day' ? '#fbbf24' : '#a5b4fc',
              textTransform: 'capitalize'
            }}>
              {dayNight}
            </span>
          </div>
        </>
      )}

      {/* AM-33: pending "copy the next spell you cast this turn" riders */}
      <DelayedSpellCopyPendingPill entries={delayedSpellCopies} players={players} you={you} />

      {/* Monarch indicator */}
      {monarch && (
        <>
          <div style={{ width: 1, height: 32, background: 'rgba(255,255,255,0.15)' }} />
          <div 
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 6,
              background: isYouMonarch 
                ? 'rgba(234,179,8,0.25)' 
                : 'rgba(234,179,8,0.1)',
              border: isYouMonarch 
                ? '1px solid rgba(234,179,8,0.5)' 
                : '1px solid rgba(234,179,8,0.3)',
            }}
            aria-label={`${isYouMonarch ? 'You are' : (monarchPlayer?.name || monarch) + ' is'} the Monarch`}
          >
            <span style={{ fontSize: 16 }}>👑</span>
            <span style={{ 
              fontWeight: 600, 
              color: '#eab308'
            }}>
              {isYouMonarch ? 'You' : (monarchPlayer?.name || monarch)}
            </span>
          </div>
        </>
      )}

      {/* Initiative indicator */}
      {initiative && (
        <>
          <div style={{ width: 1, height: 32, background: 'rgba(255,255,255,0.15)' }} />
          <div 
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 6,
              background: isYouInitiative 
                ? 'rgba(168,85,247,0.25)' 
                : 'rgba(168,85,247,0.1)',
              border: isYouInitiative 
                ? '1px solid rgba(168,85,247,0.5)' 
                : '1px solid rgba(168,85,247,0.3)',
            }}
            aria-label={`${isYouInitiative ? 'You have' : (initiativePlayer?.name || initiative) + ' has'} the Initiative`}
          >
            <span style={{ fontSize: 16 }}>🗡️</span>
            <span style={{ color: '#9ca3af', fontSize: 11 }}>Initiative:</span>
            <span style={{ 
              fontWeight: 600, 
              color: '#a855f7'
            }}>
              {isYouInitiative ? 'You' : (initiativePlayer?.name || initiative)}
            </span>
          </div>
        </>
      )}

      {/* City's Blessing indicator (only show if anyone has it) */}
      {anyoneHasBlessing && (
        <>
          <div style={{ width: 1, height: 32, background: 'rgba(255,255,255,0.15)' }} />
          <div 
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 6,
              background: youHaveBlessing 
                ? 'rgba(20,184,166,0.25)' 
                : 'rgba(20,184,166,0.1)',
              border: youHaveBlessing 
                ? '1px solid rgba(20,184,166,0.5)' 
                : '1px solid rgba(20,184,166,0.3)',
            }}
            aria-label={youHaveBlessing ? "You have the City's Blessing" : "City's Blessing is active"}
          >
            <span style={{ fontSize: 16 }}>🏛️</span>
            <span style={{ 
              fontWeight: 600, 
              color: '#14b8a6'
            }}>
              {youHaveBlessing ? "City's Blessing ✓" : "City's Blessing"}
            </span>
          </div>
        </>
      )}

      {/* Randomness buttons - Dice & Coin Flip */}
      {!compact && !isSpectator && (onRollDie || onFlipCoin) && (
        <>
          <div style={{ width: 1, height: 32, background: 'rgba(255,255,255,0.15)' }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {/* Dice dropdown */}
            {onRollDie && (
              <div ref={diceMenuRef} style={{ position: 'relative' }}>
                <button
                  onClick={() => setShowDiceMenu(!showDiceMenu)}
                  style={{
                    padding: '4px 10px',
                    fontSize: 12,
                    background: showDiceMenu ? 'rgba(139, 92, 246, 0.4)' : 'rgba(139, 92, 246, 0.2)',
                    border: '1px solid rgba(139, 92, 246, 0.4)',
                    borderRadius: 4,
                    color: '#c4b5fd',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    fontWeight: 500,
                  }}
                  title="Roll dice"
                >
                  🎲 Dice ▼
                </button>
                {showDiceMenu && (
                  <div
                    style={{
                      position: 'absolute',
                      top: '100%',
                      left: 0,
                      marginTop: 4,
                      background: 'rgba(30, 30, 40, 0.98)',
                      border: '1px solid rgba(139, 92, 246, 0.5)',
                      borderRadius: 6,
                      padding: 4,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                      zIndex: 1000,
                      boxShadow: '0 4px 12px rgba(0, 0, 0, 0.4)',
                      minWidth: 80,
                    }}
                  >
                    {[
                      { sides: 6, label: 'D6' },
                      { sides: 20, label: 'D20' },
                      { sides: 100, label: 'D100' },
                    ].map(({ sides, label }) => (
                      <button
                        key={sides}
                        onClick={() => {
                          onRollDie(sides);
                          setShowDiceMenu(false);
                        }}
                        style={{
                          padding: '6px 12px',
                          fontSize: 12,
                          background: 'rgba(139, 92, 246, 0.15)',
                          border: '1px solid rgba(139, 92, 246, 0.3)',
                          borderRadius: 4,
                          color: '#c4b5fd',
                          cursor: 'pointer',
                          textAlign: 'left',
                          whiteSpace: 'nowrap',
                        }}
                        title={`Roll a ${sides}-sided die`}
                      >
                        🎲 {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {/* Coin flip button */}
            {onFlipCoin && (
              <button
                onClick={onFlipCoin}
                style={{
                  padding: '4px 10px',
                  fontSize: 12,
                  background: 'rgba(234, 179, 8, 0.2)',
                  border: '1px solid rgba(234, 179, 8, 0.4)',
                  borderRadius: 4,
                  color: '#fcd34d',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  fontWeight: 500,
                }}
                title="Flip a coin"
              >
                🪙 Flip
              </button>
            )}
          </div>
        </>
      )}

        </div>

        {!compact && showAiControl && (
          <div style={{ minWidth: 0 }}>
            <button
              onClick={() => {
                if (aiControlEnabled) {
                  onToggleAIControl?.(false);
                } else {
                  onToggleAIControl?.(true, 0.5);
                }
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 4,
                border: aiControlEnabled 
                  ? '1px solid rgba(16, 185, 129, 0.6)' 
                  : '1px solid rgba(139, 92, 246, 0.4)',
                background: aiControlEnabled 
                  ? 'rgba(16, 185, 129, 0.25)' 
                  : 'rgba(139, 92, 246, 0.2)',
                color: aiControlEnabled ? '#34d399' : '#c4b5fd',
                cursor: 'pointer',
                fontSize: 11,
                fontWeight: 500,
              }}
              title={aiControlEnabled 
                ? `AI Autopilot ON${aiStrategy ? ` (${aiStrategy}, deck-aware)` : ''} — click to disable` 
                : 'Enable deck-aware AI autopilot for your turns'}
            >
              <span style={{ fontSize: 14 }}>🤖</span>
              <span>{aiControlEnabled ? 'AI: ON' : 'AI'}</span>
            </button>
          </div>
        )}
      </div>

      {showBottomActionRow && (
        <div style={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          width: '100%',
          minWidth: 0,
          maxWidth: '100%',
          paddingTop: 8,
          borderTop: '1px solid rgba(255,255,255,0.08)',
        }}>
          {extraActions && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', flex: '1 1 auto', minWidth: 0 }}>
              {extraActions}
            </div>
          )}

          {(onConcede || onLeaveGame || onUndo) && (
            <div style={{ 
              display: 'flex', 
              alignItems: 'center', 
              gap: 6,
              flexWrap: 'wrap',
              minWidth: 0,
              marginLeft: 'auto',
            }}>
          {onConcede && !isSpectator && (
            <button
              onClick={() => {
                const message = immediateConcede
                  ? 'Are you sure you want to concede? Your permanents will be removed immediately.'
                  : 'Are you sure you want to concede? Your permanents will be removed at the start of your next turn.';
                if (confirm(message)) {
                  onConcede();
                }
              }}
              disabled={!isYouPlayer || gameOver}
              style={{
                background: isYouPlayer && !gameOver ? '#ef4444' : '#4b5563',
                color: '#fff',
                border: 'none',
                borderRadius: 4,
                padding: '4px 8px',
                cursor: isYouPlayer && !gameOver ? 'pointer' : 'not-allowed',
                fontSize: 11,
                opacity: isYouPlayer && !gameOver ? 1 : 0.6,
              }}
              title="Concede the game"
            >
              🏳️ Concede
            </button>
          )}
          {onLeaveGame && (
            <button
              onClick={() => {
                const message = immediateConcede
                  ? 'Are you sure you want to leave this game? Your permanents will be removed immediately.'
                  : 'Are you sure you want to leave this game? Your permanents will remain until your next turn.';
                if (confirm(message)) {
                  onLeaveGame();
                }
              }}
              style={{
                background: '#dc2626',
                color: '#fff',
                border: 'none',
                borderRadius: 4,
                padding: '4px 8px',
                cursor: 'pointer',
                fontSize: 11,
              }}
              title="Leave this game"
            >
              🚪 Leave
            </button>
          )}
          {onUndo && !isSpectator && availableUndoCount > 0 && (
            <div style={{ position: 'relative' }}>
              <button
                ref={undoButtonRef}
                onClick={() => {
                  if (!canOpenUndoMenu) return;
                  if (!showUndoMenu) {
                    onOpenUndoMenu?.();
                    onRequestUndoTurnPhaseTargets?.();
                  }
                  setShowUndoMenu(!showUndoMenu);
                }}
                disabled={!canOpenUndoMenu}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  background: showUndoMenu ? '#4f46e5' : '#6366f1',
                  color: '#fff',
                  border: 'none',
                  borderRadius: 4,
                  padding: '4px 8px',
                  cursor: canOpenUndoMenu ? 'pointer' : 'not-allowed',
                  fontSize: 11,
                  opacity: canOpenUndoMenu ? 1 : 0.6,
                }}
                title={`Undo (${availableUndoCount} available)`}
              >
                <span>⏪ Undo</span>
                <span>▼</span>
              </button>

              {showUndoMenu && typeof document !== 'undefined' && createPortal(
                <div
                  ref={undoMenuRef}
                  style={{
                    position: 'fixed',
                    top: undoMenuBox?.top ?? 0,
                    left: undoMenuBox?.left ?? 0,
                    width: undoMenuBox?.width ?? 280,
                    maxHeight: undoMenuBox?.maxHeight ?? 360,
                    visibility: undoMenuBox ? 'visible' : 'hidden',
                    background: 'rgba(30, 30, 40, 0.98)',
                    border: '1px solid rgba(99, 102, 241, 0.5)',
                    borderRadius: 8,
                    padding: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    zIndex: UNDO_MENU_Z,
                    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.5)',
                    minWidth: 280,
                    boxSizing: 'border-box',
                    overflow: 'hidden',
                    pointerEvents: 'auto',
                  }}
                >
                  {onUndoToTurnPhase && (
                    <>
                      <div style={{
                        fontSize: 11,
                        color: '#9ca3af',
                        marginBottom: 4,
                        padding: '2px 4px',
                        borderBottom: '1px solid rgba(255,255,255,0.1)',
                      }}>
                        Return to Turn / Phase
                      </div>
                      {undoTurnPhaseTargets.length === 0 ? (
                        <div
                          style={{
                            padding: '8px 12px',
                            fontSize: 11,
                            color: '#9ca3af',
                            background: 'rgba(75, 85, 99, 0.18)',
                            border: '1px solid rgba(255,255,255,0.08)',
                            borderRadius: 4,
                          }}
                        >
                          No earlier turn/phase targets
                        </div>
                      ) : (
                        <div
                          style={{
                            maxHeight: undoMenuBox ? Math.max(72, undoMenuBox.maxHeight - 44) : 320,
                            overflowY: 'auto',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                          }}
                        >
                          {undoTurnPhaseTargets.map((target) => (
                            <button
                              key={`${target.turnNumber ?? 'x'}|${target.phase}|${target.step ?? ''}`}
                              onClick={() => {
                                onUndoToTurnPhase({
                                  turnNumber: target.turnNumber,
                                  phase: target.phase,
                                  step: target.step,
                                });
                                setShowUndoMenu(false);
                              }}
                              style={{
                                padding: '8px 12px',
                                fontSize: 11,
                                background: 'rgba(16, 185, 129, 0.14)',
                                border: '1px solid rgba(16, 185, 129, 0.28)',
                                borderRadius: 4,
                                color: '#e5e7eb',
                                cursor: 'pointer',
                                textAlign: 'left',
                                display: 'flex',
                                alignItems: 'flex-start',
                                justifyContent: 'space-between',
                                gap: 12,
                              }}
                              title={`Undo to ${target.label} (${target.eventsToUndo} events)`}
                            >
                              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <span>{target.label}</span>
                              </span>
                              <span style={{ color: '#6ee7b7', whiteSpace: 'nowrap' }}>
                                {target.eventsToUndo} event{target.eventsToUndo === 1 ? '' : 's'}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>,
                document.body,
              )}
            </div>
          )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default GameStatusIndicator;
