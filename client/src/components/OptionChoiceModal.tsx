/**
 * OptionChoiceModal.tsx
 * 
 * Generic modal for option choice resolution steps.
 * Used by Agitator Ant and similar effects that let players choose from a list of options.
 */

import React, { useEffect, useState } from 'react';
import { ResolutionPromptMinimizeButton } from './ResolutionMinimizedChip';
import { getCardPreviewHandlers } from './CardPreviewLayer';
import { ResolutionPromptCause } from './ResolutionPromptCause';

export interface OptionChoiceOption {
  id: string;
  label: string;
  description?: string;
  imageUrl?: string;
  cardName?: string;
  /** Full card identity for the shared hover preview (image, faces, type line). */
  previewCard?: {
    name?: string;
    type_line?: string;
    layout?: string;
    image_uris?: { small?: string; normal?: string; large?: string; png?: string; art_crop?: string };
    card_faces?: Array<{ name?: string; type_line?: string; image_uris?: { small?: string; normal?: string; large?: string; png?: string; art_crop?: string } }>;
  };
  disabled?: boolean;
  isToken?: boolean;
}

export interface OptionChoiceRequest {
  gameId: string;
  stepId: string;
  sourceId?: string;
  sourceName?: string;
  sourceImage?: string;
  causeName?: string;
  causeImage?: string;
  causeLabel?: string;
  description: string;
  options: OptionChoiceOption[];
  minSelections?: number;
  maxSelections?: number;
  mandatory: boolean;
  /** Step type ('option_choice' | 'modal_choice' | ...), used for decline button labels. */
  stepType?: string;
  /** Resolution-time choice: cannot be cancelled; decline only via canDecline. */
  resolutionTimeChoice?: boolean;
  canDecline?: boolean;
  /** Existing option that declines; no extra decline button is added. */
  declineChoiceId?: string;
}

export interface OptionChoiceModalProps {
  open: boolean;
  request: OptionChoiceRequest | null;
  onMinimize?: () => void;
  onRespond: (selections: string[], declined?: boolean) => void;
}

export function OptionChoiceModal({
  open,
  request,
  onMinimize,
  onRespond,
}: OptionChoiceModalProps) {
  const [selectedOptions, setSelectedOptions] = useState<Set<string>>(new Set());

  useEffect(() => {
    setSelectedOptions(new Set());
  }, [request?.stepId]);

  if (!open || !request) return null;

  const { sourceName, sourceImage, causeName, causeImage, causeLabel, description, options, minSelections = 0, maxSelections = 1, mandatory } = request;
  const hasExplicitDeclineOption = options.some((option) => option.id === 'decline');
  const isResolutionTimeChoice = request.resolutionTimeChoice === true;
  // Resolution-time choice: Decline / Choose none only when the server allows declining and no
  // existing option already declines.
  const showResolutionDecline = isResolutionTimeChoice && request.canDecline === true && !request.declineChoiceId;
  const showLegacyDecline = !isResolutionTimeChoice && !mandatory && !hasExplicitDeclineOption;
  const resolutionDeclineLabel = request.stepType === 'modal_choice' ? 'Choose none' : 'Decline';
  const effectiveMinSelections = options.length > 0 ? Math.max(1, minSelections) : minSelections;

  const canSubmit = selectedOptions.size >= effectiveMinSelections && selectedOptions.size <= maxSelections;

  const handleToggleOption = (optionId: string) => {
    const newSelected = new Set(selectedOptions);
    if (newSelected.has(optionId)) {
      newSelected.delete(optionId);
    } else {
      // If we've hit the max, replace the first selection (for single-select)
      if (maxSelections === 1) {
        newSelected.clear();
      } else if (newSelected.size >= maxSelections) {
        return; // Don't allow more than max
      }
      newSelected.add(optionId);
    }
    setSelectedOptions(newSelected);
  };

  const handleSubmit = () => {
    if (canSubmit) {
      onRespond(Array.from(selectedOptions));
      setSelectedOptions(new Set()); // Reset for next time
    }
  };

  const handleDecline = () => {
    if (showResolutionDecline) {
      onRespond([], true);
      setSelectedOptions(new Set());
      return;
    }
    onRespond(['decline']);
    setSelectedOptions(new Set());
  };

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      backgroundColor: 'rgba(0,0,0,0.7)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 1000,
    }}>
      <div style={{
        backgroundColor: '#1a1a2e',
        borderRadius: 12,
        padding: 24,
        maxWidth: 600,
        maxHeight: '80vh',
        width: '90%',
        border: '2px solid #3b82f6',
        boxShadow: '0 8px 32px rgba(59,130,246,0.3)',
        overflow: 'auto',
      }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          {sourceImage && (
            <img 
              src={sourceImage} 
              alt={sourceName || 'Card'} 
              style={{ width: 48, height: 48, borderRadius: 8, objectFit: 'cover' }}
            />
          )}
          <div style={{ flex: 1 }}>
            <h2 style={{ margin: 0, color: '#fff', fontSize: 20 }}>{sourceName || 'Make a Choice'}</h2>
            <div style={{ color: '#60a5fa', fontSize: 14, marginTop: 4 }}>
              {description}
            </div>
            <ResolutionPromptCause causeName={causeName} causeImage={causeImage} causeLabel={causeLabel} />
          </div>
          {onMinimize ? <ResolutionPromptMinimizeButton onMinimize={onMinimize} /> : null}
        </div>

        {/* Options List */}
        <div style={{ marginBottom: 16 }}>
          {options.map((option) => {
            const isSelected = selectedOptions.has(option.id);
            const isDisabled = option.disabled || false;
            const previewCard = option.previewCard;
            const thumbUrl = previewCard?.image_uris?.small
              || previewCard?.image_uris?.normal
              || option.imageUrl
              || previewCard?.card_faces?.find((face) => face.image_uris?.small || face.image_uris?.normal)?.image_uris?.small
              || previewCard?.card_faces?.find((face) => face.image_uris?.normal)?.image_uris?.normal;
            const previewSource = previewCard && (previewCard.image_uris || previewCard.card_faces?.length)
              ? previewCard
              : { imageUrl: option.imageUrl || thumbUrl, name: option.cardName || option.label, type_line: option.description };
            const previewHandlers = !isDisabled
              ? getCardPreviewHandlers(previewSource)
              : {};
            
            return (
              <button
                key={option.id}
                onClick={() => !isDisabled && handleToggleOption(option.id)}
                disabled={isDisabled}
                style={{
                  width: '100%',
                  padding: 12,
                  marginBottom: 8,
                  backgroundColor: isSelected ? 'rgba(59,130,246,0.2)' : 'rgba(255,255,255,0.05)',
                  border: `2px solid ${isSelected ? '#3b82f6' : isDisabled ? '#444' : '#666'}`,
                  borderRadius: 8,
                  color: isDisabled ? '#666' : '#fff',
                  fontSize: 16,
                  cursor: isDisabled ? 'not-allowed' : 'pointer',
                  transition: 'all 0.2s',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  textAlign: 'left',
                }}
                onMouseEnter={(e) => {
                  previewHandlers.onMouseEnter?.(e);
                  if (!isDisabled && !isSelected) {
                    e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.1)';
                    e.currentTarget.style.borderColor = '#888';
                  }
                }}
                onMouseLeave={(e) => {
                  previewHandlers.onMouseLeave?.(e);
                  if (!isDisabled && !isSelected) {
                    e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.05)';
                    e.currentTarget.style.borderColor = '#666';
                  }
                }}
              >
                {thumbUrl && (
                  <img
                    src={thumbUrl}
                    alt={option.cardName || option.label}
                    style={{ width: 72, height: 100, borderRadius: 4, objectFit: 'cover', flexShrink: 0 }}
                  />
                )}
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: isSelected ? 600 : 400 }}>
                    <span>{option.label}</span>
                    {option.isToken && (
                      <span style={{
                        padding: '2px 6px',
                        borderRadius: 999,
                        background: 'rgba(168, 85, 247, 0.22)',
                        border: '1px solid rgba(192, 132, 252, 0.7)',
                        color: '#d8b4fe',
                        fontSize: 11,
                        fontWeight: 700,
                        textTransform: 'uppercase',
                      }}>
                        Token
                      </span>
                    )}
                  </div>
                  {option.description && (
                    <div style={{ fontSize: 13, color: '#aaa', marginTop: 4 }}>
                      {option.description}
                    </div>
                  )}
                </div>
                {isSelected && (
                  <div style={{ color: '#3b82f6', fontSize: 20 }}>✓</div>
                )}
              </button>
            );
          })}
        </div>

        {/* Help Text */}
        {minSelections > 0 || maxSelections > 1 ? (
          <div style={{ fontSize: 13, color: '#aaa', marginBottom: 12 }}>
            {minSelections === maxSelections
              ? `Select exactly ${minSelections} option${minSelections !== 1 ? 's' : ''}`
              : `Select ${minSelections} to ${maxSelections} option${maxSelections !== 1 ? 's' : ''}`}
          </div>
        ) : null}

        {/* Action Buttons */}
        <div style={{ display: 'flex', gap: 12 }}>
          {(showLegacyDecline || showResolutionDecline) && (
            <button
              onClick={handleDecline}
              style={{
                flex: 1,
                padding: 12,
                backgroundColor: 'rgba(255,255,255,0.1)',
                border: '1px solid #666',
                borderRadius: 8,
                color: '#fff',
                fontSize: 16,
                cursor: 'pointer',
                transition: 'all 0.2s',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.15)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.1)';
              }}
            >
              {showResolutionDecline ? resolutionDeclineLabel : 'Decline'}
            </button>
          )}
          <button
            onClick={handleSubmit}
            disabled={!canSubmit}
            style={{
              flex: 2,
              padding: 12,
              backgroundColor: canSubmit ? '#3b82f6' : 'rgba(59,130,246,0.3)',
              border: 'none',
              borderRadius: 8,
              color: canSubmit ? '#fff' : '#aaa',
              fontSize: 16,
              fontWeight: 600,
              cursor: canSubmit ? 'pointer' : 'not-allowed',
              transition: 'all 0.2s',
            }}
            onMouseEnter={(e) => {
              if (canSubmit) {
                e.currentTarget.style.backgroundColor = '#2563eb';
              }
            }}
            onMouseLeave={(e) => {
              if (canSubmit) {
                e.currentTarget.style.backgroundColor = '#3b82f6';
              }
            }}
          >
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}
