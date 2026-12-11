export const CityscapeIllustration: React.FC<{ className?: string }> = ({ className = '' }) => (
  <svg
    viewBox="0 0 1440 280"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={`w-full h-auto object-bottom pointer-events-none select-none ${className}`}
    aria-hidden="true"
  >
    {/* Sky soft clouds & atmospheric backdrop */}
    <path
      d="M120 180C120 174.477 124.477 170 130 170H170C175.523 170 180 174.477 180 180C180 185.523 175.523 190 170 190H130C124.477 190 120 185.523 120 180Z"
      fill="#84B3CE"
      fillOpacity="0.18"
    />
    <path
      d="M1060 140C1060 134.477 1064.48 130 1070 130H1130C1135.52 130 1140 134.477 1140 140C1140 145.523 1135.52 150 1130 150H1070C1064.48 150 1060 145.523 1060 140Z"
      fill="#84B3CE"
      fillOpacity="0.15"
    />

    {/* Background low-opacity building silhouettes for depth */}
    <rect x="150" y="90" width="80" height="190" fill="#84B3CE" fillOpacity="0.12" rx="2" />
    <rect x="250" y="110" width="110" height="170" fill="#84B3CE" fillOpacity="0.1" rx="2" />
    <rect x="950" y="100" width="90" height="180" fill="#84B3CE" fillOpacity="0.12" rx="2" />
    <polygon points="680,120 740,160 740,280 680,280" fill="#84B3CE" fillOpacity="0.1" />

    {/* Foreground Architectural Buildings (Venice Blue outlines #16587B, Rock Blue fills #84B3CE) */}
    {/* Building 1: Left High-rise */}
    <g stroke="#16587B" strokeWidth="2" strokeLinejoin="round" fill="#F8FAFC">
      <rect x="40" y="80" width="90" height="200" rx="3" />
      <path d="M40 80L85 55L130 80" fill="#84B3CE" fillOpacity="0.25" />
      <line x1="85" y1="55" x2="85" y2="35" strokeWidth="2" />
      <circle cx="85" cy="32" r="3" fill="#16587B" />
      {/* Windows grid */}
      <rect x="55" y="95" width="20" height="30" rx="1" fill="#84B3CE" fillOpacity="0.35" />
      <rect x="85" y="95" width="20" height="30" rx="1" fill="#84B3CE" fillOpacity="0.35" />
      <rect x="55" y="145" width="20" height="30" rx="1" fill="#84B3CE" fillOpacity="0.35" />
      <rect x="85" y="145" width="20" height="30" rx="1" fill="#84B3CE" fillOpacity="0.35" />
      <rect x="55" y="195" width="20" height="30" rx="1" fill="#84B3CE" fillOpacity="0.35" />
      <rect x="85" y="195" width="20" height="30" rx="1" fill="#84B3CE" fillOpacity="0.35" />
      <rect x="70" y="245" width="20" height="35" rx="1" fill="#16587B" />
    </g>

    {/* Building 2: Slanted Modern Atrium */}
    <g stroke="#16587B" strokeWidth="2" strokeLinejoin="round" fill="#F8FAFC">
      <path d="M150 160V280H330V160L240 100L150 160Z" fill="#84B3CE" fillOpacity="0.18" />
      <polygon points="150,160 240,100 330,160" fill="#16587B" fillOpacity="0.25" />
      <line x1="190" y1="135" x2="190" y2="280" />
      <line x1="240" y1="100" x2="240" y2="280" />
      <line x1="290" y1="135" x2="290" y2="280" />
      <rect x="225" y="250" width="30" height="30" fill="#16587B" />
    </g>

    {/* Building 3: Corporate Tower */}
    <g stroke="#16587B" strokeWidth="2" strokeLinejoin="round" fill="#F8FAFC">
      <rect x="350" y="130" width="85" height="150" rx="2" />
      <rect x="365" y="145" width="55" height="110" rx="1" fill="#84B3CE" fillOpacity="0.3" />
      <line x1="365" y1="180" x2="420" y2="180" />
      <line x1="365" y1="215" x2="420" y2="215" />
      <rect x="375" y="255" width="35" height="25" fill="#16587B" />
    </g>

    {/* Building 4: Retail Pavilion & Trees */}
    <g stroke="#16587B" strokeWidth="2" strokeLinejoin="round" fill="#F8FAFC">
      <path d="M630 180H750V280H630V180Z" />
      <path d="M620 180H760V195H620V180Z" fill="#84B3CE" fillOpacity="0.4" />
      <circle cx="690" cy="155" r="18" fill="#84B3CE" fillOpacity="0.3" />
      {/* Trees */}
      <polygon points="590,280 600,240 610,280" fill="#16587B" fillOpacity="0.7" />
      <polygon points="780,280 790,240 800,280" fill="#16587B" fillOpacity="0.7" />
    </g>

    {/* Building 5: Steep Roof House */}
    <g stroke="#16587B" strokeWidth="2" strokeLinejoin="round" fill="#F8FAFC">
      <rect x="820" y="160" width="70" height="120" />
      <polygon points="810,160 855,110 900,160" fill="#84B3CE" fillOpacity="0.3" />
      <circle cx="855" cy="135" r="10" fill="#16587B" fillOpacity="0.2" />
      <rect x="835" y="180" width="15" height="20" fill="#84B3CE" fillOpacity="0.4" />
      <rect x="860" y="180" width="15" height="20" fill="#84B3CE" fillOpacity="0.4" />
      <rect x="845" y="240" width="20" height="40" fill="#16587B" />
    </g>

    {/* Building 6: Right High-rise */}
    <g stroke="#16587B" strokeWidth="2" strokeLinejoin="round" fill="#F8FAFC">
      <rect x="920" y="90" width="95" height="190" rx="3" />
      <rect x="935" y="110" width="65" height="155" fill="#84B3CE" fillOpacity="0.2" />
      <line x1="935" y1="150" x2="1000" y2="150" />
      <line x1="935" y1="190" x2="1000" y2="190" />
      <line x1="935" y1="230" x2="1000" y2="230" />
      <rect x="950" y="255" width="35" height="25" fill="#16587B" />
    </g>

    {/* Street lamps & base ground line */}
    <line x1="0" y1="280" x2="1440" y2="280" stroke="#16587B" strokeWidth="3" />
    <line x1="510" y1="280" x2="510" y2="245" stroke="#16587B" strokeWidth="2" />
    <circle cx="510" cy="243" r="4" fill="#84B3CE" />
    <line x1="560" y1="280" x2="560" y2="245" stroke="#16587B" strokeWidth="2" />
    <circle cx="560" cy="243" r="4" fill="#84B3CE" />
  </svg>
);
