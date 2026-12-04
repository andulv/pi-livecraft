import { createTheme } from '@openuidev/react-ui'

/**
 * Livecraft's OpenUI theme: the single mapping from Livecraft tokens to OpenUI tokens.
 * `ThemeProvider` injects these as `--openui-*` variables scoped to the card (and the portaled
 * popovers), so `messages.css` no longer needs a token block. Every value is a `var()` so the
 * generated UI follows light, dark and custom palettes without further work.
 *
 * Chart series colours are not CSS variables in OpenUI; charts read `defaultChartPalette` from the
 * theme object through `useTheme()`. SVG fills accept `var()`, so the palette tracks the theme too.
 */
export const livecraftLightTheme = createTheme({
  background: 'var(--surface)',
  foreground: 'var(--surface)',
  popoverBackground: 'var(--surface)',
  sunkLight: 'var(--canvas)',
  sunk: 'var(--accent-soft)',
  sunkDeep: 'var(--accent-soft)',
  elevatedLight: 'var(--surface-raised)',
  elevated: 'var(--surface-raised)',
  elevatedStrong: 'var(--line)',
  highlightSubtle: 'var(--canvas)',
  highlight: 'var(--accent-soft)',
  highlightStrong: 'var(--accent)',
  infoBackground: 'var(--accent-soft)',
  successBackground: 'var(--success-soft)',
  alertBackground: 'color-mix(in srgb, var(--warning) 12%, var(--surface))',
  dangerBackground: 'var(--danger-soft)',
  textNeutralPrimary: 'var(--ink)',
  textNeutralSecondary: 'var(--muted)',
  textNeutralTertiary: 'var(--subtle)',
  textWhite: 'var(--on-accent)',
  textAccentPrimary: 'var(--on-accent)',
  textSuccessPrimary: 'var(--success)',
  textAlertPrimary: 'color-mix(in srgb, var(--warning) 45%, var(--ink))',
  textDangerPrimary: 'var(--danger)',
  textDangerInvertedPrimary: 'var(--on-danger)',
  borderDefault: 'var(--line)',
  borderInteractive: 'var(--line-strong)',
  borderInteractiveEmphasis: 'var(--accent)',
  borderInteractiveSelected: 'var(--accent)',
  borderAccent: 'var(--accent)',
  borderInfoEmphasis: 'var(--accent)',
  borderSuccessEmphasis: 'var(--success)',
  borderAlertEmphasis: 'var(--warning)',
  borderDangerEmphasis: 'var(--danger)',
  interactiveAccentDefault: 'var(--accent)',
  interactiveAccentHover: 'var(--accent-hover)',
  interactiveAccentPressed: 'color-mix(in srgb, var(--accent) 80%, var(--ink))',
  interactiveAccentDisabled: 'color-mix(in srgb, var(--accent) 40%, var(--surface))',
  radius3xs: '4px',
  radius2xs: '5px',
  radiusXs: '6px',
  radiusS: '6px',
  radiusM: '8px',
  radiusL: '9px',
  radiusXl: '10px',
  radius2xl: '12px',
  shadowS: 'none',
  shadowM: 'none',
  textBodyDefault: '13px/1.45 ui-sans-serif, system-ui, sans-serif',
  textBodySm: '12px/1.4 ui-sans-serif, system-ui, sans-serif',
  textLabelDefault: '600 12px/1.2 ui-sans-serif, system-ui, sans-serif',
  textLabelSm: '500 11px/1.3 ui-sans-serif, system-ui, sans-serif',
  // Ordered as a ramp, lightest → darkest: charts pick from the centre outwards, so the accent
  // sits in the middle and the extremes (pale tint, danger) only appear with many series.
  defaultChartPalette: [
    'color-mix(in srgb, var(--accent) 35%, var(--surface))',
    'color-mix(in srgb, var(--secondary) 55%, var(--surface))',
    'var(--secondary)',
    'var(--accent)',
    'var(--success)',
    'var(--warning)',
    'var(--danger)',
    'color-mix(in srgb, var(--ink) 70%, var(--accent))',
  ],
})

/** Dark mode uses the same `var()` references; Livecraft rebinds the tokens on `[data-theme="dark"]`. */
export const livecraftDarkTheme = livecraftLightTheme
