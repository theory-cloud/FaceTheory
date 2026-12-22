export type StitchColorMode = 'light' | 'dark';

export interface StitchPalette {
  primary: string;
  primaryContainer: string;
  primaryFixed: string;
  primaryFixedDim: string;
  onPrimary: string;
  onPrimaryContainer: string;
  onPrimaryFixed: string;
  onPrimaryFixedVariant: string;
  inversePrimary: string;
  surfaceTint: string;

  secondary: string;
  secondaryContainer: string;
  secondaryFixed: string;
  secondaryFixedDim: string;
  onSecondary: string;
  onSecondaryContainer: string;
  onSecondaryFixed: string;
  onSecondaryFixedVariant: string;

  tertiary: string;
  tertiaryContainer: string;
  tertiaryFixed: string;
  tertiaryFixedDim: string;
  onTertiary: string;
  onTertiaryContainer: string;
  onTertiaryFixed: string;
  onTertiaryFixedVariant: string;

  background: string;
  surface: string;
  surfaceBright: string;
  surfaceDim: string;
  surfaceContainerLowest: string;
  surfaceContainerLow: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;
  surfaceVariant: string;
  inverseSurface: string;
  inverseOnSurface: string;
  onBackground: string;
  onSurface: string;
  onSurfaceVariant: string;

  outline: string;
  outlineVariant: string;

  error: string;
  errorContainer: string;
  onError: string;
  onErrorContainer: string;
}

export interface StitchTypography {
  displayFont: string;
  bodyFont: string;
  labelFont: string;
}

export interface StitchRoundness {
  sm: number;
  md: number;
  lg: number;
  xl: number;
}

export interface StitchSpacing {
  baseUnit: number;
}

export interface StitchTokenSet {
  mode: StitchColorMode;
  palette: StitchPalette;
  typography: StitchTypography;
  roundness: StitchRoundness;
  spacing: StitchSpacing;
  /**
   * Optional free-form surface classification (e.g. "core", "mcp", "auth",
   * or any brand-defined vocabulary). When set, `stitchToCssVars` emits the
   * value as `--stitch-surface` so downstream components can key off the
   * current surface without reading back through the token object.
   *
   * This is a classification hook only — not a color primitive. FaceTheory
   * ships no enumerated vocabulary; the consumer app's brand pack owns the
   * set of valid surface names and the visual meaning attached to them.
   */
  surface?: string;
  /**
   * Optional focus-ring tokens. FaceTheory shipped no focus treatment before
   * these existed, so every focusable primitive fell back to the browser
   * default ring, which is invisible against several Stitch surface colors.
   * Additive and optional: a `StitchTokenSet` that omits `focus` still
   * typechecks and still emits the same CSS variables as before.
   */
  focus?: StitchFocusTokens;
  /**
   * Optional motion tokens. Motion must never be the only carrier of status
   * (WCAG 1.4.1 / 2.3.3), so these carry durations/easing only; the
   * `prefers-reduced-motion: reduce` treatment disables them.
   */
  motion?: StitchMotionTokens;
}

/**
 * Focus-ring treatment tokens. `ringColor` must reach at least a 3:1
 * non-text contrast ratio against both the surface it is drawn on and the
 * control it surrounds; the accessibility harness documents which part of
 * that check is computable from tokens and which needs rendered pixels.
 */
export interface StitchFocusTokens {
  /** CSS width of the visible focus ring, e.g. `"2px"`. */
  ringWidth: string;
  /** CSS color of the visible focus ring. */
  ringColor: string;
  /** CSS offset between the element edge and the focus ring, e.g. `"2px"`. */
  ringOffset: string;
}

/** Motion tokens. Durations are CSS lengths of time, e.g. `"120ms"`. */
export interface StitchMotionTokens {
  durationFast: string;
  durationSlow: string;
  easingStandard: string;
}
