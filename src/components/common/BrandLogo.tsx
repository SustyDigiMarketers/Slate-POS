import React, { useEffect, useState } from 'react';
import { BRAND_NAME, DEFAULT_BRAND_LOGO_PATH } from '../../lib/branding';

export interface BrandLogoProps {
  src?: string | null;
  fallbackSrc?: string;
  alt?: string;
  className?: string;
  style?: React.CSSProperties;
  /** Optional override to test or force fallback emblem rendering cleanly */
  forceFallback?: boolean;
}

/**
 * Resilient centralized brand logo component:
 * 1. Tries `src` (org custom logo or /branding/logo.png)
 * 2. On load failure, falls back once to `fallbackSrc` (/branding/logo.png) if different
 * 3. If the asset fails completely (404 / offline / broken URL), renders an inline Whalecy Forest–Emerald–Mint SVG emblem
 *    with `data-testid="brand-logo-fallback"` — never a broken image icon or empty container.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  src,
  fallbackSrc = DEFAULT_BRAND_LOGO_PATH,
  alt = BRAND_NAME,
  className = 'w-7 h-7 object-contain',
  style,
  forceFallback = false,
}) => {
  const initialSrc = (src || fallbackSrc || '').trim();
  const [currentSrc, setCurrentSrc] = useState<string>(initialSrc);
  const [showSvgFallback, setShowSvgFallback] = useState<boolean>(forceFallback || !initialSrc);

  useEffect(() => {
    const next = (src || fallbackSrc || '').trim();
    setCurrentSrc(next);
    setShowSvgFallback(forceFallback || !next);
  }, [src, fallbackSrc, forceFallback]);

  const handleImageError = () => {
    if (fallbackSrc && currentSrc !== fallbackSrc) {
      setCurrentSrc(fallbackSrc);
      return;
    }
    setShowSvgFallback(true);
  };

  if (showSvgFallback || !currentSrc) {
    return (
      <span
        role="img"
        aria-label={alt}
        data-testid="brand-logo-fallback"
        className={className}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          ...style,
        }}
      >
        <svg
          viewBox="0 0 100 100"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          style={{ width: '100%', height: '100%', display: 'block' }}
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="whalecyFallbackBg" x1="0" y1="0" x2="100" y2="100" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#0F3D36" />
              <stop offset="55%" stopColor="#056958" />
              <stop offset="100%" stopColor="#0B1D17" />
            </linearGradient>
          </defs>
          <rect x="4" y="4" width="92" height="92" rx="22" fill="url(#whalecyFallbackBg)" stroke="#7FE0C7" strokeOpacity="0.45" strokeWidth="2.5" />
          <circle cx="50" cy="24.5" r="2.8" fill="#7FE0C7" />
          <path
            d="M45.6 65C45.6 54 34 48 20.5 36.5C27.5 25.5 44 27.5 50 38.8C56 27.5 72.5 25.5 79.5 36.5C66 48 54.4 54 54.4 65C52 66 48 66 45.6 65Z"
            fill="#FFFFFF"
          />
          <path
            d="M21 72C34 65 66 65 79 72C67 79 33 79 21 72Z"
            fill="#7FE0C7"
          />
        </svg>
      </span>
    );
  }

  return (
    <img
      src={currentSrc}
      alt={alt}
      className={className}
      style={style}
      onError={handleImageError}
    />
  );
};
