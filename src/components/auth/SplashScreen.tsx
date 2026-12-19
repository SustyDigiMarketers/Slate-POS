/**
 * Whalecy — Full-Screen Animated Splash Screen
 * - Entire device screen occupied by Secure Forest (#0B1D17) animation.
 * - Uses centralized 500x500 PNG company logo asset.
 * - Zero text, zero progress bars, zero version info, zero taglines.
 * - Respects prefers-reduced-motion.
 * - Smooth fade-out transition into login or authenticated session.
 */

import React, { useState, useEffect, useRef } from 'react';
import { offlineStore } from '../../lib/offlineStore';
import { getActiveBrandLogoUrl } from '../../lib/branding';
import { BrandLogo } from '../common/BrandLogo';

interface SplashScreenProps {
  onFinish: () => void;
  maxDurationMs?: number;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({
  onFinish,
  maxDurationMs = 2000,
}) => {
  const [isExiting, setIsExiting] = useState(false);
  const [logoUrl, setLogoUrl] = useState(() =>
    getActiveBrandLogoUrl(offlineStore.getOrganization())
  );
  const hasFinishedRef = useRef(false);

  const completeSplash = () => {
    if (hasFinishedRef.current) return;
    hasFinishedRef.current = true;
    setIsExiting(true);
    setTimeout(() => {
      onFinish();
    }, 400);
  };

  useEffect(() => {
    const unsub = offlineStore.subscribe(() => {
      setLogoUrl(getActiveBrandLogoUrl(offlineStore.getOrganization()));
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      if (motionQuery.matches) {
        const reducedTimer = setTimeout(() => {
          completeSplash();
        }, 300);
        return () => clearTimeout(reducedTimer);
      }
    }

    const maxTimer = setTimeout(() => {
      completeSplash();
    }, maxDurationMs);

    return () => {
      clearTimeout(maxTimer);
    };
  }, [maxDurationMs]);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Whalecy loading"
      className={`fixed inset-0 z-[9999] h-screen h-[100dvh] w-full flex items-center justify-center bg-[#0B1D17] select-none overflow-hidden transition-all duration-500 ease-in-out ${
        isExiting ? 'opacity-0 scale-105 pointer-events-none' : 'opacity-100 scale-100'
      }`}
    >
      {/* Subtle emerald ambient depth */}
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(28,168,138,0.20)_0%,rgba(15,61,54,0.45)_45%,rgba(11,29,23,0.98)_80%)] pointer-events-none" />

      {/* Centered Brand Logo Animation (3x enlarged logo with proportional outer framing rings) */}
      <div className="relative flex items-center justify-center">
        <div className="pointer-events-none absolute w-[25rem] h-[25rem] sm:w-[34rem] sm:h-[34rem] rounded-full border border-[#7FE0C7]/20 animate-[ping_2.2s_cubic-bezier(0,0,0.2,1)_infinite]" />
        <div className="pointer-events-none absolute w-[21rem] h-[21rem] sm:w-[28rem] sm:h-[28rem] rounded-full border border-[#1CA88A]/45 animate-[pulse_1.8s_ease-in-out_infinite]" />

        <div className="w-72 h-72 sm:w-96 sm:h-96 rounded-3xl flex items-center justify-center p-3 sm:p-4 animate-[pulse_2.2s_ease-in-out_infinite]">
          <BrandLogo
            src={logoUrl}
            alt="Whalecy"
            className="w-full h-full object-contain rounded-2xl"
          />
        </div>
      </div>
    </div>
  );
};
