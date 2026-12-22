// Origin: new module (replaces the read-only "attacker preview" popup).
// Cluster: DOM anchoring + geometry for attack lines drawn from attacker piles to defenders.
// Public entry symbols: resolveAttackLines, lineWidthForCount, attackLinesSignature, ResolvedAttackLine.
//
// Anchors are found through data attributes so no table layout code has to know about combat:
//   data-combat-perm-id="<permanent id>"          single permanent tile (FreeField, LandRow)
//   data-combat-token-ids="<id> <id> ..."          TokenGroups pile card (match with ~=)
//   data-combat-token-area="<player id>"           collapsed token area of a seat (fallback)
//   data-combat-seat-id="<player id>"              whole seat / player board (fallback + player targets)

import type { AttackLineUnit } from './combatAttackLines';

export type ResolvedAttackLine = {
  key: string;
  kind: 'attack' | 'block';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  count: number;
  label: string;
};

type Pt = { x: number; y: number };
type AnchorKind = 'tile' | 'area' | 'seat';
type Anchor = { el: Element; kind: AnchorKind };

/** Single creature: thin. A pile gets thicker (log scale) so 15 tokens read heavier than 2. */
export function lineWidthForCount(count: number): number {
  if (!(count > 1)) return 2;
  return Math.min(12, 3.5 + 1.8 * Math.log(count));
}

const elementUids = new WeakMap<Element, number>();
let nextElementUid = 1;
function uid(el: Element): number {
  let id = elementUids.get(el);
  if (id == null) {
    id = nextElementUid++;
    elementUids.set(el, id);
  }
  return id;
}

function attr(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function usable(el: Element | null): el is Element {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function find(root: ParentNode, selector: string): Element | null {
  const el = root.querySelector(selector);
  return usable(el) ? el : null;
}

function findSeat(root: ParentNode, playerId: string): Anchor | null {
  const el = find(root, `[data-combat-seat-id="${attr(playerId)}"]`);
  return el ? { el, kind: 'seat' } : null;
}

function resolveAnchor(unit: AttackLineUnit, root: ParentNode): Anchor | null {
  let el = find(root, `[data-combat-perm-id="${attr(unit.rowId)}"]`);
  if (!el) {
    for (const memberId of unit.memberIds) {
      el = find(root, `[data-combat-token-ids~="${attr(memberId)}"]`);
      if (el) break;
    }
  }
  if (el) return { el, kind: 'tile' };
  if (unit.isToken) {
    const area = find(root, `[data-combat-token-area="${attr(unit.controllerId)}"]`);
    if (area) return { el: area, kind: 'area' };
  }
  return findSeat(root, unit.controllerId);
}

function resolveTarget(unit: AttackLineUnit, root: ParentNode): Anchor | null {
  const { target } = unit;
  if (target.kind === 'permanent') {
    const el =
      find(root, `[data-combat-perm-id="${attr(target.id)}"]`) ??
      find(root, `[data-combat-token-ids~="${attr(target.id)}"]`);
    if (el) return { el, kind: 'tile' };
    return findSeat(root, target.controllerId);
  }
  return findSeat(root, target.id);
}

function center(r: DOMRect): Pt {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** Distance from a rect's center to its edge along unit direction (ux, uy). */
function edgeDistance(r: DOMRect, ux: number, uy: number): number {
  const tx = Math.abs(ux) > 1e-6 ? r.width / 2 / Math.abs(ux) : Infinity;
  const ty = Math.abs(uy) > 1e-6 ? r.height / 2 / Math.abs(uy) : Infinity;
  return Math.min(tx, ty);
}

type Merged = {
  kind: 'attack' | 'block';
  anchor: Anchor;
  target: Anchor;
  count: number;
  names: string[];
  key: string;
};

export function resolveAttackLines(
  units: readonly AttackLineUnit[],
  root: ParentNode = document,
): ResolvedAttackLine[] {
  // 1. Resolve DOM anchors and merge units that share an on-screen anchor and target.
  //    A real tile / token-pile card is already one pile; seat and token-area fallbacks are
  //    split by creature name so different piles do not collapse into one line.
  const merged = new Map<string, Merged>();
  for (const unit of units) {
    const anchor = resolveAnchor(unit, root);
    const target = resolveTarget(unit, root);
    if (!anchor || !target || anchor.el === target.el) continue;
    const key = `${unit.kind}|${uid(anchor.el)}|${anchor.kind === 'tile' ? '' : unit.name}|${uid(target.el)}`;
    const existing = merged.get(key);
    if (existing) {
      existing.count += unit.count;
      if (!existing.names.includes(unit.name)) existing.names.push(unit.name);
    } else {
      merged.set(key, { kind: unit.kind, anchor, target, count: unit.count, names: [unit.name], key });
    }
  }

  // 2. Lines that share both endpoints (different piles from one seat) fan out sideways.
  const byEndpoints = new Map<string, Merged[]>();
  for (const m of merged.values()) {
    const k = `${m.kind}|${uid(m.anchor.el)}|${uid(m.target.el)}`;
    const list = byEndpoints.get(k);
    if (list) list.push(m);
    else byEndpoints.set(k, [m]);
  }

  const lines: ResolvedAttackLine[] = [];
  for (const group of byEndpoints.values()) {
    const maxWidth = Math.max(...group.map((m) => lineWidthForCount(m.count)));
    group.forEach((m, index) => {
      const aRect = m.anchor.el.getBoundingClientRect();
      const tRect = m.target.el.getBoundingClientRect();
      const aC = center(aRect);
      const tC = center(tRect);
      const dx = tC.x - aC.x;
      const dy = tC.y - aC.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) return;
      const ux = dx / len;
      const uy = dy / len;

      const start: Pt =
        m.anchor.kind === 'tile'
          ? aC
          : (() => {
              const d = edgeDistance(aRect, ux, uy);
              return { x: aC.x + ux * d, y: aC.y + uy * d };
            })();
      const reach = edgeDistance(tRect, ux, uy);
      const inset = Math.min(10, reach * 0.35);
      const end: Pt = { x: tC.x - ux * (reach - inset), y: tC.y - uy * (reach - inset) };

      const shift = (index - (group.length - 1) / 2) * (maxWidth + 8);
      const px = -uy * shift;
      const py = ux * shift;
      lines.push({
        key: m.key,
        kind: m.kind,
        x1: start.x + px,
        y1: start.y + py,
        x2: end.x + px,
        y2: end.y + py,
        width: lineWidthForCount(m.count),
        count: m.count,
        label: m.names.join(', '),
      });
    });
  }
  return lines;
}

/** Cheap change detector so the overlay only re-renders when something actually moved. */
export function attackLinesSignature(lines: readonly ResolvedAttackLine[]): string {
  return lines
    .map((l) => `${l.key}:${Math.round(l.x1)},${Math.round(l.y1)},${Math.round(l.x2)},${Math.round(l.y2)}:${l.count}`)
    .join(';');
}
