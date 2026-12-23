/**
 * Whalecy — Unified Document Row Action Menu
 *
 * Shared across Quotation and Invoice tables to guarantee identical structure,
 * spacing, icons, interaction, hover states, and positioning.
 */

import React, { useEffect, useRef } from 'react';
import { MoreVertical } from 'lucide-react';
import { Button } from './Button';

export interface DocumentRowMenuItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  tone?: 'default' | 'danger';
  dividerBefore?: boolean;
  disabled?: boolean;
  hidden?: boolean;
}

export interface DocumentRowMenuProps {
  documentLabel: string;
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
  items: DocumentRowMenuItem[];
}

export const DocumentRowMenu: React.FC<DocumentRowMenuProps> = ({
  documentLabel,
  isOpen,
  onToggle,
  onClose,
  items,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const visibleItems = items.filter((item) => !item.hidden);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleEsc);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      window.removeEventListener('keydown', handleEsc);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, onClose]);

  if (visibleItems.length === 0) return null;

  return (
    <div
      ref={containerRef}
      className="relative inline-block text-left"
      onClick={(e) => e.stopPropagation()}
    >
      <Button
        type="button"
        variant="icon"
        size="icon-sm"
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        title="Actions"
        aria-label={`Actions for ${documentLabel}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
      >
        <MoreVertical className="w-3.5 h-3.5" />
      </Button>

      {isOpen && (
        <div
          role="menu"
          aria-label={`Actions for ${documentLabel}`}
          className="absolute right-0 mt-1 w-48 bg-white border border-[#CBDAD4] rounded-lg shadow-xl py-1 z-50 text-xs font-medium text-left animate-in fade-in zoom-in-95 duration-100"
          onClick={(e) => e.stopPropagation()}
        >
          {visibleItems.map((item) => (
            <React.Fragment key={item.id}>
              {item.dividerBefore && <div className="border-t border-[#DCEAE4] my-1" />}
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  onClose();
                  item.onClick();
                }}
                className={`w-full text-left px-3 py-1.5 flex items-center gap-2 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                  item.tone === 'danger'
                    ? 'hover:bg-rose-50 text-rose-700'
                    : 'hover:bg-[#EDF4F1] text-[#0B1D17]'
                }`}
              >
                <span
                  className={`shrink-0 flex items-center ${
                    item.tone === 'danger' ? 'text-rose-600' : 'text-[#056958]'
                  }`}
                >
                  {item.icon}
                </span>
                <span className="truncate">{item.label}</span>
              </button>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
};
