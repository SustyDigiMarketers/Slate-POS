import React from 'react';

export const LoginCityscapeBackground: React.FC = () => (
  <div
    className="fixed inset-0 pointer-events-none select-none overflow-hidden z-0 bg-[#E6F7F2]"
    aria-hidden="true"
  >
    {/* Top atmospheric soft mint wash */}
    <div className="absolute inset-0 bg-gradient-to-b from-[#F4F8F6] via-[#E6F7F2] to-[#E6F7F2]" />

    {/* Desktop & tablet cityscape background (/assets/Loginall.jpeg) */}
    <div
      className="hidden md:block absolute inset-x-0 bottom-0 h-[56dvh] lg:h-full bg-cover bg-bottom bg-no-repeat"
      style={{ backgroundImage: "url('/assets/Loginall.jpeg')" }}
    >
      {/* Seamless sky blend into #E6F7F2 backdrop */}
      <div className="absolute inset-x-0 top-0 h-[54%] bg-gradient-to-b from-[#E6F7F2] from-45% via-[#E6F7F2]/96 via-80% to-transparent" />
      {/* Soft localized sky mist over the center-sky graphic artifact without touching outer cityscape towers */}
      <div className="absolute left-1/2 -translate-x-1/2 top-[38%] w-[360px] h-[110px] rounded-full bg-[#E6F7F2] blur-md opacity-95" />
    </div>

    {/* Mobile cityscape background (/assets/Loginmobile.jpeg) */}
    <div
      className="block md:hidden absolute inset-x-0 bottom-0 h-[44dvh] bg-cover bg-bottom bg-no-repeat"
      style={{ backgroundImage: "url('/assets/Loginmobile.jpeg')" }}
    >
      {/* Seamless sky blend into #E6F7F2 backdrop */}
      <div className="absolute inset-x-0 top-0 h-[54%] bg-gradient-to-b from-[#E6F7F2] from-45% via-[#E6F7F2]/96 via-80% to-transparent" />
      {/* Soft localized sky mist over the center-sky graphic artifact */}
      <div className="absolute left-1/2 -translate-x-1/2 top-[38%] w-[240px] h-[72px] rounded-full bg-[#E6F7F2] blur-md opacity-95" />
    </div>
  </div>
);
