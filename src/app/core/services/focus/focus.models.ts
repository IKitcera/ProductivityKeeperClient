/**
 * Focus (routine) timer: an ordered cycle of blocks like
 *   Робота 1 год → Проєкти з Claude 15 хв → Робота 1 год → Відпочинок 15 хв
 * The server stores the routine and the live run as opaque JSON (client owns the shape),
 * plus an event log used for stats and for adding time to bound tasks.
 */

export type FocusMode = 'flexible' | 'fixed';

export interface FocusBlockAction {
  /** for now only a link; Windows-only actions (switch desktop, open app) come with the desktop app */
  type: 'url';
  url: string;
}

/** something a block covers: a category, a subcategory or one task */
export interface CoverRef {
  kind: 'category' | 'subcategory' | 'task';
  id: number;
  /** the name when it was added (shown on the chip) */
  text: string;
  color?: string;
}

export interface FocusBlock {
  id: string;
  label: string;
  minutes: number;
  color: string;
  /**
   * What the block covers. A task of these runs in step with the block: it pauses when focus
   * leaves a covering block and resumes in one. Empty = plain work (any task, but not a rest).
   */
  covers?: CoverRef[];
  /** set only when the block covers exactly one task: its time is added to that task on the server */
  taskId?: number | null;
  /** old single mapping, migrated into `covers` on load */
  categoryId?: number | null;
  subcategoryId?: number | null;
  action?: FocusBlockAction | null;
}

export interface FocusRoutine {
  blocks: FocusBlock[];
  mode: FocusMode;
  /** fixed mode: when the first block starts, 'HH:mm' local time */
  dayStart: string;
  /** flexible mode: daily target per label, in hours; a label whose target is met is skipped */
  quotas: Record<string, number>;
  /** the warning (red glow + sound) starts this many seconds before a switch */
  warnSeconds: number;
  /** 0..1 */
  volume: number;
  /** a built-in sound id, 'custom' (a file on this device) or 'none' */
  warnSound?: string;
  switchSound?: string;
}

/** an ad-hoc block (meeting): the interrupted block resumes when it ends */
export interface FocusInterrupted {
  blockId: string;
  index: number;
  label: string;
  color: string;
  taskId: number | null;
  plannedSeconds: number;
  base: number;
}

/** The live run, synced between devices (last writer wins by updatedAt). */
export interface FocusRun {
  /** stable for the whole run; with `seq` it makes event ids deterministic across devices */
  runId: string;
  /** increments on every block change */
  seq: number;
  /** index of the current block in routine.blocks; -1 for an inserted block */
  index: number;
  blockId: string;
  label: string;
  color: string;
  taskId: number | null;
  /**
   * flexible: block length in worked seconds (snoozes add to it).
   * fixed: the clock decides; this is the scheduled length, for display.
   * inserted: 0 = open-ended, counts up until "Завершити".
   */
  plannedSeconds: number;
  /** seconds worked in this block before `startedAt` */
  base: number;
  /** epoch ms of the last start/resume; null while paused */
  startedAt: number | null;
  /** fixed mode: snoozes shift the rest of the day by this much */
  shiftSeconds: number;
  /** fixed mode: epoch ms this block ends (already includes shift) */
  endsAt: number | null;
  inserted: FocusInterrupted | null;
  /** fixed mode, before the day starts: epoch ms the first block begins */
  waitingUntil: number | null;
  /** local yyyy-mm-dd the run was started */
  day: string;
  /** which saved routine this run follows */
  routineId?: string;
  routineName?: string;
  /** nothing left: every quota met (flexible) or the day's schedule ended (fixed) */
  finished: boolean;
  updatedAt: number;
}

export type FocusEventType =
  'segment' | 'start' | 'pause' | 'resume' | 'snooze' | 'switch' | 'skip' | 'insert' | 'stop';

export type SnoozeReason = 'finish' | 'meeting' | 'none';

export interface FocusEvent {
  id: string;
  type: FocusEventType;
  /** ISO, UTC */
  at: string;
  blockId: string | null;
  label: string | null;
  taskId: number | null;
  seconds: number;
  reason: string | null;
  device: string;
}

export interface FocusBlob {
  json: string;
  updatedAt: string;
}

export interface FocusStateDto {
  routine: FocusBlob;
  run: FocusBlob;
}

export interface FocusLabelStat {
  label: string;
  seconds: number;
  snoozes: number;
  snoozedSeconds: number;
}

export interface FocusStats {
  byLabel: FocusLabelStat[];
  totalSeconds: number;
  snoozes: number;
  pauses: number;
  inserted: number;
  snoozeReasons: Record<string, number>;
}

export const FOCUS_COLORS = ['#4c8dff', '#35c98c', '#d98324', '#b56cff', '#e0559b', '#9a9ca3'];

export const DEFAULT_ROUTINE: FocusRoutine = {
  blocks: [
    {id: 'b1', label: 'Робота', minutes: 60, color: '#4c8dff'},
    {id: 'b2', label: 'Проєкти з Claude', minutes: 15, color: '#b56cff'},
    {id: 'b3', label: 'Робота', minutes: 60, color: '#4c8dff'},
    {id: 'b4', label: 'Відпочинок', minutes: 15, color: '#35c98c'},
  ],
  mode: 'flexible',
  dayStart: '09:00',
  quotas: {'Робота': 6, 'Проєкти з Claude': 1},
  warnSeconds: 60,
  volume: 0.6,
};

/** a saved routine the user can pick before starting the day */
export interface NamedRoutine extends FocusRoutine {
  id: string;
  name: string;
}

/**
 * Everything the routine editor stores (synced as one blob): several routines,
 * e.g. «Будній», «Вихідний», «День з мітингами», and the one picked to run.
 */
export interface FocusLibrary {
  routines: NamedRoutine[];
  activeId: string;
}

export function defaultLibrary(): FocusLibrary {
  return {routines: [{id: 'main', name: 'Основний', ...structuredClone(DEFAULT_ROUTINE)}], activeId: 'main'};
}

/**
 * Accepts what may be stored: a library, or a single routine from before routines
 * could be named (it becomes «Основний»). Anything else -> null.
 */
/** a block saved with the old single mapping (set from its label) gets it as a cover */
export function normalizeBlock(b: FocusBlock): FocusBlock {
  if (b.covers) return b;
  const covers: CoverRef[] = [];
  const text = b.label;
  if (b.taskId) covers.push({kind: 'task', id: b.taskId, text});
  else if (b.subcategoryId) covers.push({kind: 'subcategory', id: b.subcategoryId, text});
  else if (b.categoryId) covers.push({kind: 'category', id: b.categoryId, text});
  return {...b, covers, categoryId: null, subcategoryId: null};
}

export function toLibrary(raw: unknown): FocusLibrary | null {
  const v = raw as Partial<FocusLibrary & FocusRoutine> | null;
  if (v && Array.isArray(v.routines) && v.routines.length) {
    const routines = v.routines
      .filter(r => r && Array.isArray(r.blocks))
      .map((r, i) => ({
        ...DEFAULT_ROUTINE, ...r, id: r.id || uid(), name: r.name || `Розклад ${i + 1}`,
        blocks: r.blocks.map(normalizeBlock),
      }));
    if (!routines.length) return null;
    const activeId = routines.some(r => r.id === v.activeId) ? v.activeId! : routines[0].id;
    return {routines, activeId};
  }
  if (v && Array.isArray(v.blocks)) {
    const single = v as FocusRoutine;
    return {routines: [{...DEFAULT_ROUTINE, ...single, blocks: single.blocks.map(normalizeBlock), id: 'main', name: 'Основний'}], activeId: 'main'};
  }
  return null;
}

export const SNOOZE_MINUTES = [1, 5, 30, 60];

export const FOCUS_PATH = 'focus';
export const FOCUS_LABEL = 'Focus';

export const FOCUS_KEYS = {
  routine: 'pk.focus.routine.v1',
  routineUpdatedAt: 'pk.focus.routine.updatedAt.v1',
  run: 'pk.focus.run.v1',
  outbox: 'pk.focus.outbox.v1',
  log: 'pk.focus.log.v1',
};

export const uid = () => Math.random().toString(36).slice(2, 10);

/** local yyyy-mm-dd */
export function localDay(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Deterministic GUID from a string, so two devices that observe the same automatic
 * switch produce the same event id and the server keeps one of them.
 */
export function guidFrom(key: string): string {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < key.length; i++) {
    const k = key.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  const hex = [h1 ^ h2 ^ h3 ^ h4, h2 ^ h1, h3 ^ h1, h4 ^ h1]
    .map(n => (n >>> 0).toString(16).padStart(8, '0')).join('');
  // shape it as an RFC 4122 v4-looking guid
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function randomGuid(): string {
  return crypto?.randomUUID ? crypto.randomUUID() : guidFrom(uid() + Date.now() + Math.random());
}

/** m:ss or h:mm:ss */
/** a block that is a break: its label says so */
export function isRestLabel(label: string): boolean {
  return /відпоч|перерв|rest|break|пауза|обід|lunch/i.test(label);
}

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
}

/** 1 год 15 хв */
export function formatDuration(totalSeconds: number): string {
  const mins = Math.round(totalSeconds / 60);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h && m) return `${h} год ${m} хв`;
  if (h) return `${h} год`;
  return `${m} хв`;
}
