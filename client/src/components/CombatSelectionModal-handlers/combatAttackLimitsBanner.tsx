// client/src/components/CombatSelectionModal-handlers/combatAttackLimitsBanner.tsx
// AM-37: attack-cap status lines, illegal-selection explanation and multi-attacker deterrent warnings
// for the declare-attackers picker. Reuses the modal's existing banner styling.

import React from 'react';
import {
  attackAssignmentBlockReason,
  type AttackLimitContext,
  type AttackSelectionEvaluation,
} from '../../utils/combatAttackLimits';
import type { DefenderAttackInfo } from './combatSelectionModalTypes';
import {
  defenderInfoToAttackYouTax,
  formatAttackYouTaxPerCreature,
} from '../../utils/combatAttackTax';

export function CombatAttackLimitsBanner({ evaluation }: { evaluation: AttackSelectionEvaluation | null }) {
  if (!evaluation) return null;
  const { statusLines, violations, deterrents } = evaluation;
  if (statusLines.length === 0 && violations.length === 0 && deterrents.length === 0) return null;
  return (
    <div data-testid="attack-limits-banner" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 16 }}>
      {statusLines.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {statusLines.map((line, i) => (
            <span
              key={line.kind + '-' + (line.targetId || '') + '-' + i}
              title={line.exceeded ? 'Too many attackers for this limit' : 'Attack limit'}
              style={{
                fontSize: 11,
                fontWeight: 600,
                borderRadius: 4,
                padding: '2px 8px',
                color: line.exceeded ? '#fca5a5' : line.reached ? '#fde68a' : '#cbd5e1',
                background: line.exceeded ? 'rgba(239,68,68,0.2)' : 'rgba(0,0,0,0.3)',
                border: '1px solid ' + (line.exceeded ? '#ef4444' : line.reached ? 'rgba(251,191,36,0.6)' : '#334155'),
              }}
            >
              ⛔ {line.label}
            </span>
          ))}
        </div>
      )}
      {violations.length > 0 && (
        <div style={{
          padding: '8px 12px',
          backgroundColor: 'rgba(239,68,68,0.2)',
          border: '1px solid #ef4444',
          borderRadius: 8,
          fontSize: 12,
          color: '#fca5a5',
        }}>
          ⚠️ <strong>Illegal Attack:</strong> {violations.join(' ')}
        </div>
      )}
      {deterrents.length > 0 && (
        <div style={{
          padding: '8px 12px',
          backgroundColor: 'rgba(217,119,6,0.2)',
          border: '1px solid #d97706',
          borderRadius: 8,
          fontSize: 12,
          color: '#fbbf24',
        }}>
          {deterrents.map((d, i) => (
            <div key={d.defenderId + '-' + d.sourceName + '-' + i} style={{ fontWeight: d.active ? 700 : 400 }}>
              {d.active ? '⚠️ ' : 'ℹ️ '}{d.label}
              {d.active
                ? ' — ' + d.count + ' of your attackers are aimed at that player and/or their planeswalkers.'
                : ' if ' + d.threshold + ' or more of your creatures attack that player and/or their planeswalkers (attacking is still legal).'}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Inline note under a creature that currently can't be added because of a cap or ban. */
export function AttackLimitInlineNote({ reason }: { reason: string | null | undefined }) {
  if (!reason) return null;
  return (
    <div title={reason} style={{ fontSize: 9, color: '#fca5a5', marginTop: 3, textAlign: 'center', lineHeight: 1.2 }}>
      ⛔ {reason}
    </div>
  );
}

export interface AttackTargetOptionsProps {
  defenders: ReadonlyArray<{ id: string; name?: string }>;
  defenderInfoMap?: Record<string, DefenderAttackInfo>;
  ctx?: AttackLimitContext;
  selected: ReadonlyMap<string, string | undefined>;
  /** Creature whose target is being chosen (per-creature bans apply). */
  creatureId?: string;
  /** Candidate creatures for bulk/group assignment (option disabled only if none of them may go there). */
  candidateIds?: readonly string[];
  currentTarget?: string;
}

/** Defender <option>s; blocked players/planeswalkers render greyed out and disabled with the reason. */
export function AttackTargetOptions({ defenders, defenderInfoMap, ctx, selected, creatureId, candidateIds, currentTarget }: AttackTargetOptionsProps) {
  return (
    <>
      {defenders.map((d) => {
        const perCreature = formatAttackYouTaxPerCreature(defenderInfoToAttackYouTax(defenderInfoMap?.[d.id]));
        let reason: string | null = null;
        if (ctx && String(d.id) !== String(currentTarget || '')) {
          if (creatureId) {
            reason = attackAssignmentBlockReason(ctx, selected, creatureId, String(d.id));
          } else if (candidateIds) {
            const pending = candidateIds.filter((id) => !selected.has(id));
            if (pending.length > 0 && pending.every((id) => attackAssignmentBlockReason(ctx, selected, id, String(d.id)))) {
              reason = attackAssignmentBlockReason(ctx, selected, pending[0], String(d.id));
            }
          }
        }
        return (
          <option
            key={d.id}
            value={d.id}
            disabled={Boolean(reason)}
            title={reason || undefined}
            style={reason ? { color: '#6b7280', background: '#1a1a1a' } : undefined}
          >
            → {d.name}{perCreature ? ` (${perCreature})` : ''}{reason ? ` — ⛔ ${reason}` : ''}
          </option>
        );
      })}
    </>
  );
}

/** Reason an unselected creature cannot be added to any defender, else null. */
export function creatureUnavailableReason(
  ctx: AttackLimitContext | undefined,
  selected: ReadonlyMap<string, string | undefined>,
  creatureId: string,
  defenderIds: readonly string[],
): string | null {
  if (!ctx || selected.has(creatureId) || defenderIds.length === 0) return null;
  let first: string | null = null;
  for (const target of defenderIds) {
    const reason = attackAssignmentBlockReason(ctx, selected, creatureId, String(target));
    if (!reason) return null;
    if (!first) first = reason;
  }
  return first;
}
