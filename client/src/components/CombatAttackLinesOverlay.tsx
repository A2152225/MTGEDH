import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { BattlefieldPermanent } from '../../../shared/src';
import { buildAttackLineUnits, buildBlockLineUnits } from '../utils/combatAttackLines';
import {
  attackLinesSignature,
  resolveAttackLines,
  type ResolvedAttackLine,
} from '../utils/combatAttackLineLayout';

const PALETTE = {
  attack: { main: '#ef4444', dark: 'rgba(69, 10, 10, 0.75)', badge: '#7f1d1d', badgeRing: '#fecaca' },
  // Blue matches the blocking border / glow on battlefield tiles.
  block: { main: '#3b82f6', dark: 'rgba(15, 23, 62, 0.75)', badge: '#1e3a8a', badgeRing: '#bfdbfe' },
} as const;

/** Re-measure at most this often; tiles move with scroll, zoom, pan and animation. */
const MEASURE_INTERVAL_MS = 60;

/**
 * Red attack lines from each attacking creature / pile to the player (or planeswalker / battle)
 * it is attacking, and blue block lines from each blocker / pile to the attacker it blocks.
 * Replaces the read-only attacker and blocker popups so nobody's priority buttons get covered.
 *
 * - Thin line: one creature. Thicker line + "xN" badge: a pile (e.g. 15 tokens).
 * - A pile split across several defenders draws one line per defender, each with its own count.
 * - Live: follows the active player's selection (`previewTargets`), then the declared attackers.
 */
export function CombatAttackLinesOverlay(props: {
  battlefield: readonly BattlefieldPermanent[];
  players: ReadonlyArray<{ id: string }>;
  previewTargets?: Record<string, string> | null;
}) {
  const { battlefield, players, previewTargets } = props;
  const units = useMemo(
    () => [
      ...buildAttackLineUnits({ battlefield, players, previewTargets }),
      ...buildBlockLineUnits({ battlefield }),
    ],
    [battlefield, players, previewTargets],
  );
  const [lines, setLines] = useState<ResolvedAttackLine[]>([]);
  const signatureRef = useRef('');

  useEffect(() => {
    if (units.length === 0) {
      signatureRef.current = '';
      setLines([]);
      return;
    }
    let raf = 0;
    let stopped = false;
    let lastMeasure = -Infinity;
    const tick = (now: number) => {
      if (stopped) return;
      if (now - lastMeasure >= MEASURE_INTERVAL_MS) {
        lastMeasure = now;
        const next = resolveAttackLines(units);
        const signature = attackLinesSignature(next);
        if (signature !== signatureRef.current) {
          signatureRef.current = signature;
          setLines(next);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
    };
  }, [units]);

  if (units.length === 0 || lines.length === 0) return null;

  return (
    <svg
      data-testid="combat-attack-lines"
      aria-hidden="true"
      style={{
        position: 'fixed',
        left: 0,
        top: 0,
        width: '100vw',
        height: '100vh',
        pointerEvents: 'none',
        zIndex: 9500,
      }}
    >
      {lines.map((line) => (
        <AttackLine key={line.key} line={line} />
      ))}
    </svg>
  );
}

function AttackLine({ line }: { line: ResolvedAttackLine }) {
  const { x1, y1, x2, y2, width, count, label, kind } = line;
  const colors = PALETTE[kind];
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;

  const headLen = 10 + width * 1.6;
  const headHalf = 5 + width * 0.9;
  // Shaft stops at the arrowhead base so a thick line does not poke past the tip.
  const bx = x2 - ux * headLen;
  const by = y2 - uy * headLen;
  const head = [
    `${x2},${y2}`,
    `${bx - uy * headHalf},${by + ux * headHalf}`,
    `${bx + uy * headHalf},${by - ux * headHalf}`,
  ].join(' ');

  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const badge = `\u00d7${count}`;
  const badgeW = 14 + badge.length * 8;

  return (
    <g>
      <title>{`${kind === 'block' ? 'Blocks: ' : ''}${label} \u00d7${count}`}</title>
      <line x1={x1} y1={y1} x2={bx} y2={by} stroke={colors.dark} strokeWidth={width + 3} strokeLinecap="round" />
      <line x1={x1} y1={y1} x2={bx} y2={by} stroke={colors.main} strokeWidth={width} strokeLinecap="round" opacity={0.92} />
      <polygon points={head} fill={colors.main} stroke={colors.dark} strokeWidth={1.5} strokeLinejoin="round" />
      <circle cx={x1} cy={y1} r={Math.max(4, width * 0.9)} fill={colors.main} stroke={colors.dark} strokeWidth={1.5} />
      {count > 1 && (
        <g>
          <rect
            x={mx - badgeW / 2}
            y={my - 11}
            width={badgeW}
            height={22}
            rx={11}
            fill={colors.badge}
            stroke={colors.badgeRing}
            strokeWidth={1.5}
          />
          <text
            x={mx}
            y={my + 5}
            textAnchor="middle"
            fontSize={14}
            fontWeight={700}
            fill="#fff"
            style={{ fontFamily: 'system-ui, sans-serif' }}
          >
            {badge}
          </text>
        </g>
      )}
    </g>
  );
}
