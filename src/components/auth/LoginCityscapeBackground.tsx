import React from 'react';

export const LoginCityscapeBackground: React.FC = () => (
  <div className="fixed inset-0 pointer-events-none select-none overflow-hidden z-0">
    {/* Atmospheric background gradient fallback / tint */}
    <div className="absolute inset-0 bg-[#E2EDF4] z-0" />

    {/* Desktop & Tablet Background Image (Loginall.jpeg) */}
    <div
      className="hidden sm:block absolute inset-0 w-full h-full z-0 bg-no-repeat bg-cover bg-bottom opacity-95"
      style={{ backgroundImage: 'url("/assets/Loginall.jpeg")' }}
      aria-hidden="true"
    />

    {/* Mobile Background Image (Loginmobile.jpeg) */}
    <div
      className="block sm:hidden absolute inset-0 w-full h-full z-0 bg-no-repeat bg-cover bg-bottom opacity-95"
      style={{ backgroundImage: 'url("/assets/Loginmobile.jpeg")' }}
      aria-hidden="true"
    />
  </div>
);
