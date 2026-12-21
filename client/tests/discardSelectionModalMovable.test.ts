import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { DiscardSelectionModal } from '../src/components/DiscardSelectionModal';

const hand = Array.from({ length: 12 }, (_, i) => ({
  id: 'c' + i,
  name: 'Card ' + i,
  image_uris: { small: 'http://img/' + i + '.jpg', normal: 'http://img/' + i + '.jpg' },
})) as any[];

function render(open = true): string {
  return renderToStaticMarkup(
    React.createElement(DiscardSelectionModal, {
      open,
      hand,
      discardCount: 5,
      maxHandSize: 7,
      currentHandSize: 12,
      reason: 'cleanup',
      onConfirm: () => {},
    }),
  );
}

function tagWith(html: string, testId: string): string {
  const idx = html.indexOf('data-testid="' + testId + '"');
  if (idx < 0) return '';
  const start = html.lastIndexOf('<', idx);
  const end = html.indexOf('>', idx);
  return html.slice(start, end + 1);
}

function styleOf(tag: string): string {
  const m = tag.match(/style="([^"]*)"/);
  return m ? m[1] : '';
}

describe('cleanup discard modal: movable window + board pass-through', () => {
  it('renders nothing when closed', () => {
    expect(render(false)).toBe('');
  });

  it('backdrop is visual only so pointer / wheel / pan events reach the battlefield and hand', () => {
    const backdrop = tagWith(render(), 'discard-selection-backdrop');
    expect(backdrop).not.toBe('');
    expect(styleOf(backdrop)).toMatch(/pointer-events:\s*none/);
  });

  it('renders the discard window as a non-modal floating panel with a drag handle title bar', () => {
    const html = render();
    const panel = tagWith(html, 'discard-selection-panel');
    expect(panel).not.toBe('');
    expect(panel).toContain('aria-modal="false"');
    expect(styleOf(panel)).toMatch(/position:\s*fixed/);
    const bar = tagWith(html, 'discard-selection-title-bar');
    expect(bar).not.toBe('');
    expect(styleOf(bar)).toMatch(/cursor:\s*grab/);
    expect(html).toContain('Cleanup Step - Discard to Hand Size');
  });

  it('panel stays inside the viewport and keeps its card list scrollable', () => {
    const html = render();
    const panel = styleOf(tagWith(html, 'discard-selection-panel'));
    expect(panel).toMatch(/max-height:\s*calc\(100vh/);
    expect(panel).toMatch(/flex-direction:\s*column/);
    const grid = styleOf(tagWith(html, 'discard-selection-card-grid'));
    expect(grid).toMatch(/overflow-y:\s*auto/);
    expect(grid).toMatch(/min-height:\s*0/);
  });

  it('sits above the chat panel (9200) and mobile hand strip / dock (9499 / 9500), below card previews (12000)', () => {
    const z = Number((styleOf(tagWith(render(), 'discard-selection-panel')).match(/z-index:\s*(\d+)/) || [])[1]);
    expect(z).toBeGreaterThan(9500);
    expect(z).toBeLessThan(12000);
  });

  it('offers a minimize toggle so the whole board can be inspected', () => {
    const btn = tagWith(render(), 'discard-selection-minimize');
    expect(btn).not.toBe('');
    expect(btn).toContain('Minimize');
  });

  it('shows every card name and the confirm button', () => {
    const html = render();
    for (let i = 0; i < hand.length; i++) {
      expect(html).toContain('data-testid="discard-selection-card-name-c' + i + '"');
    }
    expect(html).toContain('Discard Selected');
    expect(html).toContain('Selected: 0 / 5');
  });
});
