// client/src/components/BecomeAuraEndEffectButton.tsx
// On-card button for the Licid special action. Reuses the ActivatedAbilityButtons
// AbilityButton chrome (colors, scale, hover, click gating).

import React, { useState } from 'react';
import type { BecomeAuraEndEffectAction } from '../utils/becomeAuraEndEffectUi';

const COLORS = {
  default: {
    bg: 'rgba(30, 41, 59, 0.95)',
    border: 'rgba(100, 116, 139, 0.6)',
    accent: '#64748b',
  },
  disabled: {
    bg: 'rgba(55, 65, 81, 0.8)',
    border: 'rgba(75, 85, 99, 0.6)',
    accent: '#6b7280',
  },
  activeText: '#fff',
  inactiveText: '#9ca3af',
};

export function BecomeAuraEndEffectButton({
  action,
  disabledReason,
  scale,
  onEndEffect,
}: {
  action: BecomeAuraEndEffectAction;
  disabledReason?: string;
  scale: number;
  onEndEffect: (permanentId: string) => void;
}) {
  const [isHovered, setIsHovered] = useState(false);
  const [showTooltip, setShowTooltip] = useState(false);
  const canActivate = action.payable;
  const colorScheme = canActivate ? COLORS.default : COLORS.disabled;
  const title = disabledReason ? (action.label + ' (' + disabledReason + ')') : action.label;

  return (
    <div
      style={{ position: 'relative', display: 'inline-block' }}
      onMouseEnter={() => {
        setIsHovered(true);
        setTimeout(() => setShowTooltip(true), 200);
      }}
      onMouseLeave={() => {
        setIsHovered(false);
        setShowTooltip(false);
      }}
    >
      <button
        type="button"
        onPointerDown={(e) => { e.stopPropagation(); }}
        onMouseDown={(e) => { e.stopPropagation(); }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (canActivate) onEndEffect(action.permanentId);
        }}
        disabled={!canActivate}
        title={title}
        data-testid={'become-aura-end-effect-' + action.permanentId}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: Math.round(4 * scale),
          padding: (Math.round(4 * scale) + 'px ' + Math.round(8 * scale) + 'px'),
          background: colorScheme.bg,
          border: '1px solid ' + colorScheme.border,
          borderRadius: Math.round(6 * scale),
          color: canActivate ? COLORS.activeText : COLORS.inactiveText,
          fontSize: Math.round(10 * scale),
          fontWeight: 500,
          cursor: canActivate ? 'pointer' : 'not-allowed',
          whiteSpace: 'nowrap',
          boxShadow: canActivate && isHovered
            ? '0 4px 12px rgba(0,0,0,0.4)'
            : canActivate
              ? '0 2px 8px rgba(0,0,0,0.3)'
              : 'none',
          transform: canActivate && isHovered ? 'scale(1.05)' : 'scale(1)',
          transition: 'transform 0.1s ease, box-shadow 0.1s ease',
          opacity: canActivate ? 1 : 0.6,
          pointerEvents: 'auto',
        }}
      >
        <span style={{ fontSize: Math.round(12 * scale) }}>🌀</span>
        <span style={{
          maxWidth: Math.round(110 * scale),
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}>
          {action.label}
        </span>
      </button>
      {isHovered && showTooltip && (
        <div
          style={{
            position: 'absolute',
            bottom: '100%',
            left: '50%',
            transform: 'translateX(-50%)',
            marginBottom: 8,
            padding: '10px 14px',
            background: 'rgba(15, 23, 42, 0.98)',
            border: '1px solid ' + colorScheme.accent,
            borderRadius: 8,
            boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
            zIndex: 1000,
            whiteSpace: 'normal',
            width: 'max-content',
            maxWidth: 280,
            textAlign: 'left',
            pointerEvents: 'none',
            color: '#fff',
            fontSize: Math.round(11 * scale),
          }}
        >
          <div style={{ fontWeight: 700, color: colorScheme.accent, marginBottom: 4 }}>
            {action.label}
          </div>
          <div style={{ color: '#cbd5e1' }}>
            {disabledReason || 'Special action: pay the cost to end this effect. It does not use the stack.'}
          </div>
        </div>
      )}
    </div>
  );
}

export default BecomeAuraEndEffectButton;