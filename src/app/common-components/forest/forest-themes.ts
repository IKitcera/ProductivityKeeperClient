/**
 * A Forest is theme-agnostic: the growth mechanic is identical everywhere,
 * only these tokens change. Add a preset object -> new look, no component edits.
 */
export type ForestParticleKind = 'leaf' | 'firefly' | 'spark' | 'snow';
export type ForestCritterKind = 'rabbit' | 'deer' | 'bird' | 'sprite' | 'drone' | 'glowbug';
export type ForestStructureKind =
  | 'campfire' | 'tent' | 'cabin' | 'well' | 'fence' | 'banner'
  | 'beacon' | 'pad' | 'tower' | 'dome' | 'array' | 'spire';

/** one stage of the settlement that one-time (non-repeatable) completions build up */
export interface ForestStructure {
  /** cumulative completions needed to unlock this stage */
  at: number;
  kind: ForestStructureKind;
  label: string;
}

export interface ForestWater {
  /** 'pond' = ellipse; 'stream' = wavy horizontal band */
  kind: 'pond' | 'stream';
  fill: string;
  shine: string;
  /** centre x in the 0..800 viewBox */
  x: number;
}

export interface ForestCritter {
  kind: ForestCritterKind;
  /** body px */
  w: number;
  h: number;
  /** base speed px/frame */
  speed: number;
  color: string;
  accent: string;
  flying?: boolean;
  /** relative spawn weight */
  weight: number;
}

export interface ForestTheme {
  name: string;
  /** sky gradient, top -> bottom */
  sky: [string, string];
  ridgeBack: string;
  ridgeFront: string;
  ground: string;
  groundEdge: string;
  trunk: string;
  /** canopy colour at growth 0 -> growth 1 */
  foliageYoung: string;
  foliageMature: string;
  /** sprout / dormant-seed colour */
  seed: string;
  /** glow colour for canopies; '' disables the glow */
  glow: string;
  /** mood wash over the scene (any CSS background value) */
  haze: string;
  particle: {
    kind: ForestParticleKind;
    colors: string[];
    /** multiplier on the auto particle count */
    density: number;
  };
  /** water feature for the ecosystem; omit to have none */
  water?: ForestWater;
  /** which critters can appear; omit/empty to disable the ecosystem */
  critters?: ForestCritter[];
  /** deep-night sky tint (rgba) painted over the scene on the day/night cycle */
  night: string;
  /**
   * the settlement one-time completions build, stage by stage — a tree grows
   * with a repeated practice, but a one-off task doesn't repeat, so instead it
   * adds a permanent piece to a little camp. Ordered by `at`, ascending.
   */
  structures?: ForestStructure[];
}

export const AUTUMN_FOREST: ForestTheme = {
  name: 'autumn',
  sky: ['#2a1a0e', '#17110c'],
  ridgeBack: '#3a2416',
  ridgeFront: '#2c1c11',
  ground: '#241a11',
  groundEdge: '#3a2818',
  trunk: '#5a3a24',
  foliageYoung: '#d9a441',
  foliageMature: '#b5451b',
  seed: '#c9a24a',
  glow: '',
  haze: 'radial-gradient(120% 80% at 30% 0%, rgba(217,131,36,0.16), transparent 60%)',
  particle: {kind: 'leaf', colors: ['#d98324', '#b5451b', '#c9a24a', '#e0a35a'], density: 1},
  night: 'rgba(14,18,46,0.55)',
  water: {kind: 'pond', fill: '#20303a', shine: 'rgba(210,225,235,0.5)', x: 470},
  critters: [
    {kind: 'rabbit', w: 9, h: 7, speed: 0.55, color: '#b7a184', accent: '#8a7458', weight: 5},
    {kind: 'deer', w: 17, h: 13, speed: 0.7, color: '#9c6b45', accent: '#c9b79a', weight: 2},
    {kind: 'bird', w: 8, h: 5, speed: 1.15, color: '#5e4a38', accent: '#7a6248', flying: true, weight: 4},
  ],
  structures: [
    {at: 1, kind: 'campfire', label: 'Campfire'},
    {at: 3, kind: 'tent', label: 'Tent'},
    {at: 6, kind: 'cabin', label: 'Cabin'},
    {at: 10, kind: 'well', label: 'Well'},
    {at: 15, kind: 'fence', label: 'Fence'},
    {at: 21, kind: 'banner', label: 'Camp banner'},
  ],
};

export const NEON_FOREST: ForestTheme = {
  name: 'neon',
  sky: ['#0a1020', '#04060e'],
  ridgeBack: '#0c1a2c',
  ridgeFront: '#0a1424',
  ground: '#081020',
  groundEdge: '#123a4a',
  trunk: '#20455a',
  foliageYoung: '#1fe0c8',
  foliageMature: '#39ff9e',
  seed: '#2effc7',
  glow: '#2bffcf',
  haze: 'radial-gradient(120% 80% at 50% 0%, rgba(43,255,207,0.12), transparent 55%)',
  particle: {kind: 'firefly', colors: ['#39ff9e', '#2effc7', '#7cf9ff'], density: 0.85},
  night: 'rgba(2,6,20,0.5)',
  water: {kind: 'stream', fill: '#0a2438', shine: 'rgba(124,249,255,0.55)', x: 400},
  critters: [
    {kind: 'sprite', w: 7, h: 7, speed: 0.9, color: '#39ff9e', accent: '#eafff5', weight: 5},
    {kind: 'drone', w: 11, h: 6, speed: 1.35, color: '#7cf9ff', accent: '#2effc7', flying: true, weight: 3},
    {kind: 'glowbug', w: 5, h: 5, speed: 0.6, color: '#2effc7', accent: '#eafff5', weight: 4},
  ],
  structures: [
    {at: 1, kind: 'beacon', label: 'Beacon'},
    {at: 3, kind: 'pad', label: 'Pad'},
    {at: 6, kind: 'tower', label: 'Tower'},
    {at: 10, kind: 'dome', label: 'Dome'},
    {at: 15, kind: 'array', label: 'Array'},
    {at: 21, kind: 'spire', label: 'Spire'},
  ],
};

export const FOREST_THEMES: Record<string, ForestTheme> = {
  autumn: AUTUMN_FOREST,
  neon: NEON_FOREST,
};

export type ForestThemeName = keyof typeof FOREST_THEMES;

export function resolveForestTheme(theme: ForestThemeName | Partial<ForestTheme> | undefined): ForestTheme {
  if (!theme) return AUTUMN_FOREST;
  if (typeof theme === 'string') return FOREST_THEMES[theme] ?? AUTUMN_FOREST;
  const base = (theme.name && FOREST_THEMES[theme.name]) || AUTUMN_FOREST;
  return {
    ...base,
    ...theme,
    particle: {...base.particle, ...(theme.particle ?? {})},
    water: theme.water ?? base.water,
    critters: theme.critters ?? base.critters,
    structures: theme.structures ?? base.structures,
  };
}
