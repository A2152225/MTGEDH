import React from 'react';

const ZONE_COLORS: Record<string, { bg: string; border: string; fg: string }> = {
  Exile: { bg: 'rgba(88, 28, 135, 0.92)', border: 'rgba(216, 180, 254, 0.8)', fg: '#f3e8ff' },
  Graveyard: { bg: 'rgba(55, 65, 81, 0.92)', border: 'rgba(209, 213, 219, 0.7)', fg: '#f3f4f6' },
  Hand: { bg: 'rgba(30, 64, 175, 0.92)', border: 'rgba(147, 197, 253, 0.8)', fg: '#eff6ff' },
  Library: { bg: 'rgba(120, 53, 15, 0.92)', border: 'rgba(253, 186, 116, 0.8)', fg: '#fff7ed' },
};

/** Small corner badge naming the zone a card target is in (e.g. "Exile" for Riftsweeper targets). */
export function TargetZoneBadge({ label }: { label: string }) {
  const c = ZONE_COLORS[label] || ZONE_COLORS.Graveyard;
  return (
    <div
      data-testid="target-zone-badge"
      title={`This card is in ${label.toLowerCase()}`}
      style={{
        position: 'absolute',
        top: 4,
        left: 4,
        padding: '1px 6px',
        borderRadius: 999,
        fontSize: 9,
        fontWeight: 800,
        letterSpacing: 0.3,
        textTransform: 'uppercase',
        background: c.bg,
        border: `1px solid ${c.border}`,
        color: c.fg,
        pointerEvents: 'none',
      }}
    >
      {label}
    </div>
  );
}
