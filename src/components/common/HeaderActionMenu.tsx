/**
 * SLATE POS — Reusable Header Actions Menu (Three-Dot / More Actions Dropdown)
 *
 * Used across module headers (e.g., Purchase & Bills, Bulk Updates) to consolidate
 * header action buttons cleanly into a single accessible dropdown menu on desktop & mobile.
 */

import React, { useEffect, useRef, useState } from 'react';
import { MoreVertical } from 'lucide-react';
import { Button } from './Button';

export interface HeaderActionMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  hidden?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  tone?: 'default' | 'primary' | 'warning';
}

export interface HeaderActionMenuProps {
  menuLabel?: string;
  headerTitle?: string;
  items: HeaderActionMenuItem[];
  variant?: 'light' | 'dark';
  buttonText?: string;
}

export const HeaderActionMenu: React.FC<HeaderActionMenuProps> = ({
  menuLabel = 'More Actions',
  headerTitle = 'Actions',
  items,
  variant = 'light',
  buttonText,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const visibleItems = items.filter((item) => !item.hidden);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutsideOrEsc = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent && e.key === 'Escape') {
        setIsOpen(false);
        return;
      }
      if (
        e instanceof MouseEvent &&
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', handleOutsideOrEsc);
    window.addEventListener('mousedown', handleOutsideOrEsc);
    return () => {
      window.removeEventListener('keydown', handleOutsideOrEsc);
      window.removeEventListener('mousedown', handleOutsideOrEsc);
    };
  }, [isOpen]);

  if (visibleItems.length === 0) return null;

  return (
    <div ref={containerRef} className="relative inline-flex items-center shrink-0">
      <Button
        type="button"
        variant={variant === 'dark' ? 'icon-dark' : 'icon'}
        size={buttonText ? 'sm' : 'icon'}
        onClick={(e) => {
          e.stopPropagation();
          setIsOpen((prev) => !prev);
        }}
        title={menuLabel}
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className={
          variant === 'dark'
            ? 'border border-[#7FE0C7]/45 bg-[#045648] text-white hover:bg-[#0F3D57]'
            : 'border border-[#CBDAD4] bg-white text-[#056958] hover:bg-[#EDF4F1]'
        }
      >
        <MoreVertical className="w-4 h-4 shrink-0" />
        {buttonText && <span className="ml-1 text-xs font-semibold">{buttonText}</span>}
      </Button>

      {isOpen && (
        <div
          role="menu"
          aria-label={menuLabel}
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-full mt-1.5 w-60 max-w-[calc(100vw-1.5rem)] bg-white border border-[#056958]/20 rounded-lg shadow-xl py-1.5 z-50 text-xs font-medium text-left animate-in fade-in zoom-in-95 duration-100"
        >
          <div className="px-3.5 py-1.5 text-[10px] font-bold text-[#3E564F] uppercase tracking-wider border-b border-[#056958]/12">
            {headerTitle}
          </div>

          {visibleItems.map((item) => (
            <React.Fragment key={item.id}>
              {item.dividerBefore && <div className="my-1 border-t border-[#056958]/12" />}
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  setIsOpen(false);
                  item.onClick();
                }}
                className={`w-full text-left px-3.5 py-2 flex items-center gap-2.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                  item.tone === 'primary'
                    ? 'text-[#056958] font-semibold hover:bg-[#7FE0C7]/15'
                    : 'text-[#0B1D17] hover:bg-[#EDF4F1]'
                }`}
              >
                {item.icon && <span className="shrink-0 flex items-center">{item.icon}</span>}
                <span className="truncate">{item.label}</span>
              </button>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
};
