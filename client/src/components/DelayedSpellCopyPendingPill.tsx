import React from 'react';

type DelayedEntry = {
  controllerId?: string;
  spellType?: string;
  sourceName?: string;
  maxManaValue?: number;
  effect?: string;
};

const SPELL_TYPE_TEXT: Record<string, string> = {
  instant_or_sorcery: 'instant or sorcery spell',
  instant: 'instant spell',
  any: 'spell',
};

export interface DelayedSpellCopySummary {
  text: string;
  title: string;
  count: number;
}

/**
 * AM-33: summarizes state.delayedSpellCopiesThisTurn ("when you next cast ... this turn, copy it") for the
 * status-bar pill. Returns null when nothing is pending. Entries with an "effect" are next-cast effect riders,
 * not copies, and are ignored.
 */
export function summarizeDelayedSpellCopies(
  entries: unknown,
  players: ReadonlyArray<{ id?: string; name?: string }> | undefined,
  you?: string,
): DelayedSpellCopySummary | null {
  if (!Array.isArray(entries)) return null;
  const copies = (entries as DelayedEntry[]).filter((e) => e && typeof e === 'object' && !e.effect);
  if (copies.length === 0) return null;
  const nameOf = (id: string) => {
    if (you && id === you) return 'You';
    const p = (players || []).find((pl) => String(pl?.id || '') === id);
    return String(p?.name || id || 'A player');
  };
  const lines = copies.map((e) => {
    const who = nameOf(String(e.controllerId || ''));
    const kind = SPELL_TYPE_TEXT[String(e.spellType || 'any')] || 'spell';
    const mv = typeof e.maxManaValue === 'number' ? ` with mana value ${e.maxManaValue} or less` : '';
    return `${who === 'You' ? 'Your' : who + "'s"} next ${kind}${mv} will be copied (${String(e.sourceName || 'Spell copy')})`;
  });
  const allMine = Boolean(you) && copies.every((e) => String(e.controllerId || '') === you);
  const base = allMine ? 'Copy pending' : `Copy pending: ${nameOf(String(copies[0].controllerId || ''))}`;
  return {
    text: copies.length > 1 ? `${base} \u00d7${copies.length}` : base,
    title: lines.join('\n'),
    count: copies.length,
  };
}

/** Unobtrusive status pill, styled like the monarch / initiative chips in GameStatusIndicator. */
export function DelayedSpellCopyPendingPill({
  entries,
  players,
  you,
}: {
  entries: unknown;
  players?: ReadonlyArray<{ id?: string; name?: string }>;
  you?: string;
}) {
  const summary = summarizeDelayedSpellCopies(entries, players, you);
  if (!summary) return null;
  return (
    <>
      <div style={{ width: 1, height: 32, background: 'rgba(255,255,255,0.15)' }} />
      <div
        data-testid="delayed-spell-copy-pending"
        title={summary.title}
        aria-label={`${summary.text}. ${summary.title.replace(/\n/g, '; ')}`}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '4px 10px',
          borderRadius: 999,
          background: 'rgba(59,130,246,0.15)',
          border: '1px solid rgba(96,165,250,0.45)',
          whiteSpace: 'nowrap',
        }}
      >
        <span style={{ fontSize: 14 }}>{'\u29c9'}</span>
        <span style={{ fontWeight: 600, color: '#93c5fd', fontSize: 13 }}>{summary.text}</span>
      </div>
    </>
  );
}
