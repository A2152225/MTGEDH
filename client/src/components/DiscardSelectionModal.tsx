import React, { useMemo, useState } from 'react';
import type { KnownCardRef } from '../../../shared/src';
import { showCardPreview, hideCardPreview } from './CardPreviewLayer';
import { useDraggablePanel } from '../hooks/useDraggablePanel';

export const DISCARD_SELECTION_PANEL_STORAGE_KEY = 'mtgedh.discardSelectionPanel.position';
/** Above chat (9200) and the mobile hand strip / dock (9499 / 9500); below card previews (12000). */
export const DISCARD_SELECTION_PANEL_Z = 10010;

/**
 * Modal for selecting which cards to discard during the cleanup step.
 * This is shown when a player has more cards in hand than their maximum hand size.
 */
export interface DiscardSelectionModalProps {
  open: boolean;
  hand: KnownCardRef[];
  discardCount: number; // How many cards must be discarded (exact-count mode)
  minDiscardCount?: number;
  maxDiscardCount?: number;
  anyNumberDiscard?: boolean;
  maxHandSize: number;
  /** Authoritative hand size from the resolution step (cleanup); falls back to hand.length */
  currentHandSize?: number;
  reason?: 'cleanup' | 'effect';
  title?: string;
  description?: string;
  onConfirm: (cardIds: string[]) => void;
  onCancel?: () => void; // Optional - during cleanup, player must discard
}

function getDiscardCardDisplayName(card: KnownCardRef): string {
  return String((card as any).name || (card as any).label || 'Card').trim() || 'Card';
}

function getDiscardCardImageUrl(card: KnownCardRef): string | null {
  return (
    card.image_uris?.small ||
    card.image_uris?.normal ||
    (card as any).image_uris?.art_crop ||
    (card as any).imageUrl ||
    (card as any).image_url ||
    null
  );
}

const headerIconButtonStyle: React.CSSProperties = {
  background: 'transparent',
  border: '1px solid rgba(255,255,255,0.2)',
  color: '#cbd5e1',
  cursor: 'pointer',
  fontSize: 12,
  padding: '3px 10px',
  borderRadius: 6,
  whiteSpace: 'nowrap',
};

export function DiscardSelectionModal(props: DiscardSelectionModalProps) {
  // Mount the floating panel only while open so the draggable-panel hook measures
  // and places it on every open (same pattern as ReportIssueHost).
  if (!props.open) return null;
  return <DiscardSelectionPanel {...props} />;
}

function DiscardSelectionPanel({
  hand,
  discardCount,
  minDiscardCount,
  maxDiscardCount,
  anyNumberDiscard = false,
  maxHandSize,
  currentHandSize,
  reason = 'cleanup',
  title,
  description,
  onConfirm,
  onCancel,
}: DiscardSelectionModalProps) {
  const [selected, setSelected] = useState<string[]>([]);
  const { panelRef, minimized, toggleMinimized, panelStyle, handleProps } = useDraggablePanel({
    storageKey: DISCARD_SELECTION_PANEL_STORAGE_KEY,
  });

  const requiredMin = anyNumberDiscard ? Math.max(0, Number(minDiscardCount ?? 0)) : discardCount;
  const requiredMax = anyNumberDiscard
    ? Math.max(requiredMin, Number(maxDiscardCount ?? hand.length))
    : discardCount;

  const cardById = useMemo(() => new Map(hand.map((c) => [c.id, c])), [hand]);

  const toggleCard = (id: string) => {
    setSelected((prev) => {
      if (prev.includes(id)) {
        return prev.filter((x) => x !== id);
      }
      if (prev.length >= requiredMax) {
        return prev;
      }
      return [...prev, id];
    });
  };

  const canConfirm = selected.length >= requiredMin && selected.length <= requiredMax;

  const headerText =
    title || (reason === 'cleanup' ? 'Cleanup Step - Discard to Hand Size' : 'Discard');

  const selectionPrompt = anyNumberDiscard
    ? requiredMin === requiredMax
      ? 'Select ' + requiredMax + ' card' + (requiredMax !== 1 ? 's' : '') + ' to discard.'
      : requiredMin <= 0
        ? 'Select up to ' + requiredMax + ' card' + (requiredMax !== 1 ? 's' : '') + ' to discard.'
        : 'Select between ' + requiredMin + ' and ' + requiredMax + ' cards to discard.'
    : 'Select ' + discardCount + ' card' + (discardCount !== 1 ? 's' : '') + ' to discard.';

  const selectionCounter = anyNumberDiscard
    ? 'Selected: ' + selected.length + (requiredMax > 0 ? ' / up to ' + requiredMax : '')
    : 'Selected: ' + selected.length + ' / ' + discardCount;

  const selectedNames = selected
    .map((id) => {
      const card = cardById.get(id);
      return card ? getDiscardCardDisplayName(card) : '';
    })
    .filter(Boolean);

  return (
    <>
      {/* Visual dim only: pointer / wheel / pan events pass through to the battlefield and hand. */}
      <div
        aria-hidden="true"
        data-testid="discard-selection-backdrop"
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(0,0,0,0.45)',
          zIndex: DISCARD_SELECTION_PANEL_Z - 1,
          pointerEvents: 'none',
        }}
      />
      <div
        ref={(node: HTMLDivElement | null) => {
          (panelRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
        }}
        role="dialog"
        aria-modal="false"
        aria-label={headerText}
        data-testid="discard-selection-panel"
        style={{
          ...panelStyle,
          zIndex: DISCARD_SELECTION_PANEL_Z,
          background: '#1e1e1e',
          borderRadius: 12,
          border: '1px solid #3a3a3a',
          boxShadow: '0 12px 48px rgba(0,0,0,0.6)',
          width: minimized ? 'auto' : 700,
          maxWidth: '95vw',
          maxHeight: 'calc(100vh - 24px)',
          color: '#fff',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxSizing: 'border-box',
        }}
      >
        <div
          {...handleProps}
          data-testid="discard-selection-title-bar"
          title="Drag to move this window"
          style={{
            ...handleProps.style,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: minimized ? '8px 8px 8px 14px' : '10px 10px 10px 16px',
            background: '#161616',
            borderBottom: minimized ? 'none' : '1px solid #333',
            flexShrink: 0,
          }}
        >
          <h3
            style={{
              margin: 0,
              color: '#fc8181',
              fontSize: 17,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {headerText}
            {minimized ? ' (' + selectionCounter + ')' : ''}
          </h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }} data-no-drag>
            {!minimized && (
              <span style={{ fontSize: 11, color: '#718096', whiteSpace: 'nowrap' }}>Drag to move</span>
            )}
            <button
              type="button"
              data-testid="discard-selection-minimize"
              aria-label={minimized ? 'Restore discard window' : 'Minimize discard window'}
              title={minimized ? 'Restore' : 'Minimize to view the battlefield'}
              onClick={toggleMinimized}
              style={headerIconButtonStyle}
            >
              {minimized ? 'Restore' : 'Minimize'}
            </button>
          </div>
        </div>

        <div
          data-testid="discard-selection-body"
          style={{
            display: minimized ? 'none' : 'flex',
            flexDirection: 'column',
            padding: 16,
            minHeight: 0,
            flex: '1 1 auto',
          }}
        >
          <p style={{ fontSize: 14, color: '#a0aec0', margin: '0 0 10px 0', flexShrink: 0 }}>
            {reason === 'cleanup' ? (
              <>
                You have {Number.isFinite(Number(currentHandSize)) ? Number(currentHandSize) : hand.length} cards in hand. Maximum hand size is {maxHandSize}.
                <br />
              </>
            ) : (
              description ? (
                <>
                  {description}
                  <br />
                </>
              ) : null
            )}
            {selectionPrompt}
            <br />
            {selectionCounter}
          </p>

          <div
            data-testid="discard-selection-card-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))',
              gap: 10,
              overflowY: 'auto',
              minHeight: 0,
              flex: '1 1 auto',
              padding: 4,
            }}
          >
            {hand.map((card) => {
              const isSelected = selected.includes(card.id);
              const displayName = getDiscardCardDisplayName(card);
              const img = getDiscardCardImageUrl(card);
              return (
                <div
                  key={card.id}
                  onClick={() => toggleCard(card.id)}
                  onMouseEnter={(e) =>
                    showCardPreview(e.currentTarget as HTMLElement, card, {
                      prefer: 'above',
                      anchorPadding: 0,
                    })
                  }
                  onMouseLeave={(e) =>
                    hideCardPreview(e.currentTarget as HTMLElement)
                  }
                  style={{
                    position: 'relative',
                    aspectRatio: '0.72',
                    border: isSelected ? '3px solid #fc8181' : '2px solid #333',
                    borderRadius: 8,
                    overflow: 'hidden',
                    cursor: 'pointer',
                    opacity: isSelected ? 1 : 0.85,
                    boxShadow: isSelected ? '0 0 8px #fc8181' : 'none',
                    transition: 'all 0.15s ease',
                    background: '#0a0a0a',
                  }}
                  title={displayName}
                >
                  {img ? (
                    <img
                      src={img}
                      alt={displayName}
                      draggable={false}
                      style={{
                        position: 'absolute',
                        inset: 0,
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                        pointerEvents: 'none',
                      }}
                    />
                  ) : null}
                  <div
                    data-testid={'discard-selection-card-name-' + card.id}
                    style={{
                      position: 'absolute',
                      left: 0,
                      right: 0,
                      bottom: 0,
                      background: isSelected ? 'rgba(252,129,129,0.92)' : 'rgba(0,0,0,0.78)',
                      color: isSelected ? '#000' : '#eee',
                      fontSize: 11,
                      fontWeight: isSelected ? 700 : 500,
                      lineHeight: 1.2,
                      padding: '3px 4px',
                      textAlign: 'center',
                      overflowWrap: 'anywhere',
                      pointerEvents: 'none',
                    }}
                  >
                    {isSelected ? '✓ ' : ''}{displayName}
                  </div>
                  {isSelected && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 4,
                        right: 4,
                        background: '#fc8181',
                        color: '#000',
                        borderRadius: '50%',
                        width: 22,
                        height: 22,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: 700,
                        fontSize: 12,
                        pointerEvents: 'none',
                      }}
                    >
                      ✓
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div
            data-testid="discard-selection-selected-names"
            style={{
              marginTop: 10,
              fontSize: 12,
              color: selectedNames.length ? '#feb2b2' : '#718096',
              flexShrink: 0,
              maxHeight: 48,
              overflowY: 'auto',
            }}
          >
            {selectedNames.length ? 'Selected cards: ' + selectedNames.join(', ') : 'No cards selected yet.'}
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 10,
              marginTop: 10,
              flexShrink: 0,
            }}
          >
            {onCancel && (
              <button
                onClick={onCancel}
                style={{
                  background: '#4a5568',
                  color: '#fff',
                  border: 'none',
                  borderRadius: 6,
                  padding: '8px 16px',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            )}
            <button
              onClick={() => onConfirm(selected)}
              disabled={!canConfirm}
              style={{
                background: canConfirm ? '#e53e3e' : '#2d3748',
                color: '#fff',
                border: 'none',
                borderRadius: 6,
                padding: '8px 16px',
                cursor: canConfirm ? 'pointer' : 'not-allowed',
                opacity: canConfirm ? 1 : 0.6,
              }}
            >
              Discard Selected
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export default DiscardSelectionModal;
