/**
 * Whalecy — Centralized Enterprise Design Tokens & Theme Specification
 *
 * Official Whalecy Palette:
 * - Secure Forest: #0B1D17 (primary dark surfaces, topbar, primary text)
 * - Deep Emerald:  #0F3D36 (sidebar, headers, secondary dark surfaces)
 * - Rich Green:    #056958 (primary buttons, selected nav, strong actions)
 * - Emerald Mint:  #1CA88A (accents, active states, highlights)
 * - Fresh Mint:    #7FE0C7 (secondary highlights, charts, dark-surface icons)
 * - Pale Mint:     #CFF5EA (soft backgrounds, selected surfaces, subtle highlights)
 */

export const WHALECY_PALETTE = {
  secureForest: '#0B1D17',
  deepEmerald: '#0F3D36',
  richGreen: '#056958',
  richGreenHover: '#045648',
  richGreenActive: '#03453A',
  emeraldMint: '#1CA88A',
  freshMint: '#7FE0C7',
  paleMint: '#CFF5EA',
  paleMintSoft: '#E6F7F2',
  canvas: '#F4F8F6',
  surface: '#FFFFFF',
  surfaceMuted: '#EDF4F1',
  textDark: '#0B1D17',
  textSecondary: '#3E564F',
  textMuted: '#5B726B',
  border: '#CBDAD4',
  borderSubtle: '#DCEAE4',
  disabledBg: '#EEF2F0',
  disabledText: '#7D8E88',
} as const;

export const THEME = {
  // Official Brand Palette
  palette: WHALECY_PALETTE,
  primary: WHALECY_PALETTE.richGreen, // #056958 — primary CTAs & strong actions (6.7:1 with white)
  primaryHover: WHALECY_PALETTE.richGreenHover, // #045648
  primaryActive: WHALECY_PALETTE.richGreenActive, // #03453A
  primaryDark: WHALECY_PALETTE.deepEmerald, // #0F3D36 — sidebar & secondary dark surfaces
  forestDark: WHALECY_PALETTE.secureForest, // #0B1D17 — deepest dark surfaces & topbar
  secondary: WHALECY_PALETTE.emeraldMint, // #1CA88A — interactive accent
  secondaryHover: '#168F75',
  highlight: WHALECY_PALETTE.freshMint, // #7FE0C7 — dark-surface highlights & charts
  accentTint: WHALECY_PALETTE.paleMint, // #CFF5EA — soft selected surface tint
  accentTintSoft: WHALECY_PALETTE.paleMintSoft, // #E6F7F2 — subtle hover tint
  background: WHALECY_PALETTE.canvas, // #F4F8F6 — very light green-tinted white
  surface: WHALECY_PALETTE.surface, // #FFFFFF — clean card surface
  surfaceMuted: WHALECY_PALETTE.surfaceMuted, // #EDF4F1 — subtle neutral surface

  // Typography Tokens
  font: {
    family: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    weights: {
      regular: 400,
      medium: 500,
      semibold: 600,
      bold: 700,
    },
    scale: {
      xs: '11px',
      sm: '12px',
      base: '14px',
      md: '15px',
      lg: '18px',
      xl: '22px',
      kpi: '26px',
    },
  },

  // Typography & Neutrals
  textPrimary: WHALECY_PALETTE.deepEmerald, // #0F3D36 — heading text
  textDark: WHALECY_PALETTE.textDark, // #0B1D17 — primary body text
  textMedium: WHALECY_PALETTE.textSecondary, // #3E564F — secondary green-grey text
  textMuted: WHALECY_PALETTE.textMuted, // #5B726B — metadata text (WCAG AA 5.2:1 on white)
  textOnPrimary: '#FFFFFF',
  textOnDark: '#FFFFFF',
  textOnDarkMuted: '#B8DDD3', // high contrast on #0F3D36 / #0B1D17
  border: WHALECY_PALETTE.border, // #CBDAD4
  borderSubtle: 'rgba(15, 61, 54, 0.12)',

  // Spacing & Sizing Tokens
  spacing: {
    pageX: '24px',
    pageY: '20px',
    cardPadding: '20px',
    sectionGap: '20px',
    controlGap: '12px',
  },

  // Navigation States
  nav: {
    sidebarBg: WHALECY_PALETTE.deepEmerald,
    sidebarFooterBg: WHALECY_PALETTE.secureForest,
    topbarBg: WHALECY_PALETTE.secureForest,
    itemText: '#E7F3EF',
    itemTextHover: '#FFFFFF',
    itemHoverBg: 'rgba(207, 245, 234, 0.10)',
    itemActiveBg: WHALECY_PALETTE.richGreen,
    itemActiveText: '#FFFFFF',
    itemActiveIcon: WHALECY_PALETTE.freshMint,
  },

  // Restrained Enterprise Gradients (used sparingly for auth/brand surfaces only)
  gradients: {
    primaryAction: 'linear-gradient(180deg, #067360 0%, #056958 100%)',
    primaryActionHover: 'linear-gradient(180deg, #056958 0%, #045648 100%)',
    darkSurface: 'linear-gradient(160deg, #0B1D17 0%, #0F3D36 100%)',
    cardHighlight: 'linear-gradient(180deg, #FFFFFF 0%, #F4F8F6 100%)',
    successSurface: 'linear-gradient(180deg, #E6F7F2 0%, #FFFFFF 100%)',
    subtleNavSelected: 'linear-gradient(90deg, #056958 0%, #0F3D36 100%)',
    receiptThermal: 'linear-gradient(180deg, #FFFFFF 0%, #FDFDFD 100%)',
  },

  // Controlled Shadows (subtle, single-elevation depth)
  shadows: {
    card: '0 1px 2px rgba(11, 29, 23, 0.04), 0 1px 4px rgba(15, 61, 54, 0.03)',
    cardHover: '0 4px 14px rgba(11, 29, 23, 0.07)',
    popover: '0 10px 28px rgba(11, 29, 23, 0.14)',
    modal: '0 18px 42px rgba(11, 29, 23, 0.20)',
  },

  // Radii
  radius: {
    sm: '6px',
    md: '8px',
    lg: '12px',
    xl: '14px',
    full: '9999px',
  },

  // Semantic Status Tokens (distinct accessible colours — never hue-only)
  status: {
    successBg: '#E6F7F2',
    successText: '#056958',
    successBorder: '#9FDAC9',
    warningBg: '#FEF3C7',
    warningText: '#92400E',
    warningBorder: '#FCD34D',
    dangerBg: '#FEE2E2',
    dangerText: '#B91C1C',
    dangerBorder: '#FCA5A5',
    infoBg: '#E6F4F3',
    infoText: '#0E5A5E',
    infoBorder: '#9CD1CE',
  },

  // Official Whalecy Financial Chart Palette
  charts: {
    fontFamily: 'Inter, sans-serif',
    gridLine: '#DCEAE4',
    plotBg: '#F4F8F6',
    series: ['#056958', '#1CA88A', '#0F3D36', '#7FE0C7', '#0B1D17'] as const,
    netRevenueArea: '#056958',
    receiptsLine: '#1CA88A',
    expensesBar: '#B45309',
    salesBar: '#056958',
    receiptsBar: '#1CA88A',
    profitLine: '#0F3D36',
    assetsBar: '#0F3D36',
    liabilitiesBar: '#7FE0C7',
    aging: {
      current: '#056958',
      d1_15: '#1CA88A',
      d16_30: '#D97706',
      d31_45: '#DC2626',
      above45: '#991B1B',
    },
  },
} as const;
