/**
 * Whalecy — Reusable Accessible Confirmation Dialog
 *
 * Used for:
 * - WhatsApp-style single active section switch confirmations
 * - Soft-delete confirmations with optional/required audit reason
 * - Protected invoice dependency warnings with alternative workflow redirection
 */

import React, { useEffect, useRef } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { Button } from './Button';

export interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmVariant?: 'primary' | 'destructive';
  isLoading?: boolean;
  hideConfirm?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  secondaryAction?: {
    label: string;
    onClick: () => void;
  };
  icon?: React.ReactNode;
  children?: React.ReactNode;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  confirmVariant = 'primary',
  isLoading = false,
  hideConfirm = false,
  onConfirm,
  onCancel,
  secondaryAction,
  icon,
  children,
}) => {
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    cancelBtnRef.current?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isLoading, onCancel]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-[#0B1D17]/60 backdrop-blur-xs p-4 animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="whalecy-confirm-title"
      onClick={() => {
        if (!isLoading) onCancel();
      }}
    >
      <div
        className="w-full max-w-md bg-white rounded-xl border border-[#CBDAD4] shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#DCEAE4] bg-[#F4F8F6] flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                confirmVariant === 'destructive'
                  ? 'bg-rose-100 text-rose-700'
                  : 'bg-[#CFF5EA] text-[#056958]'
              }`}
            >
              {icon || <AlertTriangle className="w-4 h-4" />}
            </div>
            <h3
              id="whalecy-confirm-title"
              className="text-sm font-bold text-[#0B1D17] leading-snug pt-1"
            >
              {title}
            </h3>
          </div>
          <Button
            type="button"
            variant="icon"
            size="icon-sm"
            disabled={isLoading}
            onClick={onCancel}
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </Button>
        </div>

        <div className="px-5 py-4 space-y-3 text-xs text-[#3E564F] leading-relaxed">
          <div>{description}</div>
          {children}
        </div>

        <div className="px-5 py-3.5 border-t border-[#DCEAE4] bg-[#F4F8F6] flex flex-wrap items-center justify-end gap-2">
          <Button
            ref={cancelBtnRef}
            type="button"
            variant="secondary"
            size="sm"
            disabled={isLoading}
            onClick={onCancel}
          >
            {cancelLabel}
          </Button>
          {secondaryAction && (
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={isLoading}
              onClick={secondaryAction.onClick}
            >
              {secondaryAction.label}
            </Button>
          )}
          {!hideConfirm && (
            <Button
              type="button"
              variant={confirmVariant}
              size="sm"
              isLoading={isLoading}
              onClick={onConfirm}
            >
              {confirmLabel}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};
