import {computed, Injectable, NgZone, OnDestroy, signal} from '@angular/core';
import {clearInterval, setInterval} from 'worker-timers';
import {FocusSoundService} from './focus-sound.service';
import {FocusSyncService, read, write} from './focus-sync.service';
import {
  defaultLibrary,
  FocusLibrary,
  NamedRoutine,
  toLibrary,
  FOCUS_KEYS,
  FocusBlock,
  FocusEvent,
  FocusEventType,
  FocusRoutine,
  FocusRun,
  FocusStats,
  formatClock,
  formatDuration,
  guidFrom,
  isRestLabel,
  localDay,
  randomGuid,
  SnoozeReason,
  uid,
} from './focus.models';

const POLL_MS = 20_000;
const STATS_MS = 5 * 60_000;
const PIPER_VOICE = 'uk_UA-ukrainian_tts-medium';
const ORT_WASM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const REST_RE = {test: isRestLabel};

/** a block as the run needs it: from the routine, or an inserted ad-hoc one */
interface BlockRef {
  index: number;
  blockId: string;
  label: string;
  color: string;
  taskId: number | null;
}

/**
 * The focus timer itself. Root singleton, created eagerly in AppComponent so it keeps
 * running on every page. Time is derived from timestamps (never from counting ticks),
 * so a throttled tab, a reload or a sleeping laptop catches up correctly on the next tick.
 */
@Injectable({providedIn: 'root'})
export class FocusEngineService implements OnDestroy {
  /** the WebView2 bridge when running inside the Windows app */
  private readonly webview = (window as any).chrome?.webview as DesktopBridge | undefined;
  readonly device = this.webview ? 'windows' : 'web';
  /** inside haven (an iframe): it shows the focus chip on its other pages */
  private readonly embedded = window.parent !== window;

  /** all saved routines and the picked one */
  readonly library = signal<FocusLibrary>(this.loadLibrary());
  /** the routine the timer follows */
  readonly routine = computed<NamedRoutine>(() => {
    const lib = this.library();
    return lib.routines.find(r => r.id === lib.activeId) ?? lib.routines[0];
  });
  /** a different routine can be picked only while no day is running */
  readonly canSwitchRoutine = computed(() => {
    const r = this.run();
    return !r || r.finished;
  });
  readonly run = signal<FocusRun | null>(loadRun());
  /** ticks every second; everything time-based derives from it */
  readonly now = signal(Date.now());
  readonly serverStats = signal<FocusStats | null>(null);
  /** bumps whenever local events are recorded */
  private readonly logVersion = signal(0);

  readonly worked = computed(() => this.workedSeconds(this.run(), this.now()));

  /** seconds left in the current block; null for an open-ended inserted block or no run */
  readonly remaining = computed<number | null>(() => {
    const r = this.run();
    const now = this.now();
    if (!r || r.finished) return null;
    if (r.waitingUntil) return (r.waitingUntil - now) / 1000;
    return this.remainingOf(r, now);
  });

  readonly isRunning = computed(() => !!this.run()?.startedAt);
  readonly isPaused = computed(() => {
    const r = this.run();
    return !!r && !r.finished && !r.waitingUntil && !r.startedAt;
  });

  /** the red glow: the switch is close */
  readonly warning = computed(() => {
    const r = this.run();
    const rem = this.remaining();
    return !!r && !r.finished && !r.waitingUntil && rem !== null && rem > 0 && rem <= this.routine().warnSeconds;
  });

  /** what comes after the current block (a preview, quotas may still change it) */
  readonly nextLabel = computed(() => {
    const r = this.run();
    if (!r || r.finished) return null;
    if (r.inserted) return r.inserted.label;
    if (r.waitingUntil) return this.routine().blocks[0]?.label ?? null;
    const next = this.routine().mode === 'fixed'
      ? this.routine().blocks[this.indexOf(r) + 1]
      : this.routine().blocks[this.nextFlexibleIndex(this.indexOf(r)) ?? -1];
    return next?.label ?? null;
  });

  /** today's worked seconds and snoozes per label, this device merged with the server */
  readonly today = computed(() => {
    this.logVersion();
    const local = new Map<string, { seconds: number, snoozes: number }>();
    let pauses = 0, inserted = 0;
    for (const e of this.sync.todayEvents()) {
      const key = e.label ?? '';
      const s = local.get(key) ?? {seconds: 0, snoozes: 0};
      if (e.type === 'segment') s.seconds += e.seconds;
      if (e.type === 'snooze') s.snoozes++;
      if (e.type === 'pause') pauses++;
      if (e.type === 'insert') inserted++;
      local.set(key, s);
    }
    const server = this.serverStats();
    for (const s of server?.byLabel ?? []) {
      const l = local.get(s.label) ?? {seconds: 0, snoozes: 0};
      // the server has every device's events, this device may have some not uploaded yet
      local.set(s.label, {seconds: Math.max(l.seconds, s.seconds), snoozes: Math.max(l.snoozes, s.snoozes)});
    }
    return {
      byLabel: local,
      pauses: Math.max(pauses, server?.pauses ?? 0),
      inserted: Math.max(inserted, server?.inserted ?? 0),
    };
  });

  readonly clock = computed(() => {
    const rem = this.remaining();
    return rem === null ? formatClock(this.worked()) : formatClock(Math.ceil(rem));
  });

  private tickId: number | undefined;
  private warnedKey = '';
  private readonly baseTitle = document.title;
  private runPushTimer: ReturnType<typeof setTimeout> | undefined;
  private routinePushTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly pollId: ReturnType<typeof setTimeout>;
  private readonly statsId: ReturnType<typeof setTimeout>;
  private readonly onVisible = () => {
    if (document.visibilityState === 'visible') this.pull();
  };

  constructor(private sync: FocusSyncService,
              private sound: FocusSoundService,
              private zone: NgZone) {
    this.sound.configure(this.routine());
    const r = this.run();
    // do not re-warn a block that was already warned before a reload
    if (r) this.warnedKey = this.remainingOf(r, Date.now()) <= this.routine().warnSeconds ? this.warnKey(r) : '';

    this.tickId = setInterval(() => this.zone.run(() => this.tick()), 1000);
    this.pollId = this.zone.runOutsideAngular(() => globalThis.setInterval(() => this.zone.run(() => this.pull()), POLL_MS));
    this.statsId = this.zone.runOutsideAngular(() => globalThis.setInterval(() => this.zone.run(() => this.loadStats()), STATS_MS));
    document.addEventListener('visibilitychange', this.onVisible);
    window.addEventListener('online', this.onVisible);

    this.webview?.addEventListener('message', this.onDesktopMessage);
    if (this.embedded) window.addEventListener('message', this.onParentMessage);

    this.pull();
    this.loadStats();
    this.tick();
    globalThis.setTimeout(() => void this.prepareVoice(), 5000);
  }

  ngOnDestroy() {
    if (this.tickId !== undefined) clearInterval(this.tickId);
    globalThis.clearInterval(this.pollId);
    globalThis.clearInterval(this.statsId);
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('online', this.onVisible);
    this.webview?.removeEventListener('message', this.onDesktopMessage);
    window.removeEventListener('message', this.onParentMessage);
  }

  // ======================= commands =======================

  start(): void {
    if (this.run() && !this.run()!.finished) return;
    this.askNotificationPermission();
    this.sound.unlock();
    const now = Date.now();
    const base: Partial<FocusRun> = {
      runId: uid(), seq: 0, day: localDay(), shiftSeconds: 0, inserted: null,
      routineId: this.routine().id, routineName: this.routine().name,
    };
    const first = this.routine().mode === 'fixed'
      ? this.fixedAt(now, 0, base as FocusRun)
      : this.enterFlexible(this.firstFlexibleIndex(), now, true, base as FocusRun);
    this.setRun(first);
    this.emit('start', first, 0, null, now);
  }

  pause(): void {
    const r = this.run();
    if (!r?.startedAt) return;
    const now = Date.now();
    const closed = this.closeSegment(r, now);
    this.setRun({...closed, startedAt: null});
    this.emit('pause', r, 0, null, now);
  }

  resume(): void {
    const r = this.run();
    if (!r || r.startedAt || r.finished) return;
    this.sound.unlock();
    const now = Date.now();
    this.setRun({...r, startedAt: now});
    this.emit('resume', r, 0, null, now);
  }

  snooze(minutes: number, reason: SnoozeReason = 'none'): void {
    const r = this.run();
    if (!r || r.finished || r.waitingUntil || (r.index === -1 && !r.plannedSeconds)) return;
    const s = Math.round(minutes * 60);
    const next: FocusRun = this.routine().mode === 'fixed' && r.index !== -1
      ? {...r, shiftSeconds: r.shiftSeconds + s, endsAt: (r.endsAt ?? Date.now()) + s * 1000}
      : {...r, plannedSeconds: r.plannedSeconds + s};
    this.setRun(next);
    this.emit('snooze', r, s, reason, Date.now());
  }

  /** an unplanned thing (meeting): counts on its own, the interrupted block resumes after it */
  insert(label = 'Мітинг'): void {
    const r = this.run();
    if (!r || r.finished || r.inserted) return;
    const now = Date.now();
    const closed = this.closeSegment(r, now);
    const id = 'ins-' + uid();
    const next: FocusRun = {
      ...closed,
      seq: r.seq + 1,
      index: -1,
      blockId: id,
      label,
      color: '#9a9ca3',
      taskId: null,
      plannedSeconds: 0,
      base: 0,
      startedAt: now,
      endsAt: null,
      waitingUntil: null,
      inserted: {
        blockId: r.blockId, index: r.index, label: r.label, color: r.color, taskId: r.taskId,
        plannedSeconds: r.plannedSeconds, base: closed.base,
      },
    };
    this.setRun(next);
    this.emit('insert', next, 0, null, now);
  }

  /** ends the inserted block and goes back to where it was */
  finishInserted(): void {
    const r = this.run();
    if (!r?.inserted) return;
    const now = Date.now();
    const closed = this.closeSegment(r, now);
    const back = r.inserted;
    let next: FocusRun;
    if (this.routine().mode === 'fixed') {
      next = this.fixedAt(now, r.shiftSeconds, {...closed, inserted: null});
      if (next.blockId === back.blockId) next = {...next, base: back.base};
    } else {
      next = {
        ...closed, seq: r.seq + 1, index: back.index, blockId: back.blockId, label: back.label, color: back.color,
        taskId: back.taskId, plannedSeconds: back.plannedSeconds, base: back.base, startedAt: now,
        endsAt: null, waitingUntil: null, inserted: null, finished: false,
      };
    }
    this.setRun(next);
    this.emit('switch', next, 0, null, now, guidFrom(`sw:${r.runId}:${r.seq}`));
    this.sound.switch(REST_RE.test(next.label));
  }

  skip(): void {
    const r = this.run();
    if (!r || r.finished || r.inserted) return;
    const now = Date.now();
    this.emit('skip', r, 0, null, now);
    this.advance(r, now, true);
  }

  /**
   * Flexible mode: leaves the current block for `index` right now (a task was started
   * that belongs there). Returns false when it can't (no day running, a meeting, fixed hours).
   */
  jumpTo(index: number): boolean {
    const r = this.run();
    const block = this.routine().blocks[index];
    if (!r || !block || r.finished || r.inserted || this.routine().mode === 'fixed') return false;
    if (r.index === index) return true;
    const now = Date.now();
    const closed = this.closeSegment(r, now);
    const next = this.enterFlexible(index, now, !!r.startedAt, closed);
    this.emit('switch', next, 0, 'skip', now, guidFrom(`sw:${r.runId}:${r.seq}`));
    this.setRun(next);
    this.announce(next);
    return true;
  }

  stop(): void {
    const r = this.run();
    if (!r) return;
    const now = Date.now();
    this.closeSegment(r, now);
    this.emit('stop', r, 0, null, now);
    this.setRun(null);
  }

  /** saves edits to the picked routine (its id and name stay) */
  setRoutine(routine: FocusRoutine): void {
    const active = this.routine();
    this.setLibrary({
      ...this.library(),
      routines: this.library().routines.map(r => r.id === active.id ? {...routine, id: active.id, name: active.name} : r),
    });
  }

  selectRoutine(id: string): void {
    if (!this.canSwitchRoutine() || !this.library().routines.some(r => r.id === id)) return;
    this.setLibrary({...this.library(), activeId: id});
  }

  /** a new routine, empty or a copy of the picked one; becomes the picked one */
  addRoutine(name: string, copyCurrent: boolean): void {
    if (!this.canSwitchRoutine()) return;
    const base: FocusRoutine = copyCurrent
      ? structuredClone(this.routine())
      : {...structuredClone(this.routine()), blocks: [], quotas: {}};
    const created: NamedRoutine = {
      ...base,
      // fresh block ids, so a run of one routine never matches blocks of another
      blocks: base.blocks.map(b => ({...b, id: uid()})),
      id: uid(),
      name: name.trim() || 'Новий розклад',
    };
    this.setLibrary({routines: [...this.library().routines, created], activeId: created.id});
  }

  renameRoutine(id: string, name: string): void {
    const clean = name.trim();
    if (!clean) return;
    this.setLibrary({...this.library(), routines: this.library().routines.map(r => r.id === id ? {...r, name: clean} : r)});
  }

  /** the last routine can't be deleted; neither can the one a running day follows */
  deleteRoutine(id: string): void {
    const lib = this.library();
    const run = this.run();
    if (lib.routines.length < 2 || (run && !run.finished && this.routine().id === id)) return;
    const routines = lib.routines.filter(r => r.id !== id);
    this.setLibrary({routines, activeId: lib.activeId === id ? routines[0].id : lib.activeId});
  }

  private setLibrary(library: FocusLibrary): void {
    this.library.set(library);
    this.sound.configure(this.routine());
    const updatedAt = Date.now();
    write(FOCUS_KEYS.routine, library);
    write(FOCUS_KEYS.routineUpdatedAt, updatedAt);
    clearTimeout(this.routinePushTimer);
    this.routinePushTimer = setTimeout(() => {
      this.sync.saveRoutine(JSON.stringify(library), updatedAt).subscribe(s => this.adoptRemote(s));
    }, 800);
  }

  testWarning() {
    this.sound.unlock();
    this.sound.warning();
  }

  testSwitch() {
    this.sound.unlock();
    this.sound.switch(false);
  }

  loadStats(): void {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    const to = new Date(from.getTime() + 24 * 3600_000);
    this.sync.stats(from, to).subscribe(s => {
      if (s) this.serverStats.set(s);
    });
  }

  /** worked today on a label, including the block running right now */
  doneToday(label: string): number {
    const done = this.today().byLabel.get(label)?.seconds ?? 0;
    const r = this.run();
    return r && r.label === label && r.startedAt ? done + (this.now() - r.startedAt) / 1000 : done;
  }

  // ======================= the clock =======================

  private tick(): void {
    const now = Date.now();
    this.now.set(now);
    let r = this.run();
    this.updateTitle();
    this.postDesktopState();
    if (!r || r.finished) return;

    if (r.waitingUntil) {
      if (now >= r.waitingUntil) {
        const next = this.fixedAt(now, r.shiftSeconds, r);
        this.setRun(next);
        this.announce(next);
      }
      return;
    }

    const rem = this.remainingOf(r, now);
    const key = this.warnKey(r);
    if (rem > 0 && rem <= this.routine().warnSeconds && this.warnedKey !== key) {
      this.warnedKey = key;
      if (r.plannedSeconds >= 60) this.speakWarning();
    }

    // catch up: after sleep several blocks may have ended; walk them at the moments they ended
    let guard = 0;
    let changed = false;
    while (r && !r.finished && !r.waitingUntil && this.remainingOf(r, now) <= 0 && guard++ < 100) {
      if (r.index === -1 && !r.plannedSeconds) break;
      const endedAt = this.endMoment(r, now);
      r = this.advance(r, endedAt, false, false);
      changed = true;
    }
    if (changed && r) this.announce(r);
  }

  /** closes the current block and enters the next one; returns the new run */
  private advance(r: FocusRun, at: number, manual: boolean, announce = true): FocusRun {
    const closed = this.closeSegment(r, at);
    const keepRunning = !!r.startedAt;
    let next: FocusRun;

    if (this.routine().mode === 'fixed' && r.index !== -1) {
      next = this.fixedAt(manual ? at : at + 1, r.shiftSeconds, closed);
      if (manual && next.blockId === r.blockId && next.seq === closed.seq) {
        // skipping in fixed mode: jump to the next block's start
        const end = r.endsAt ?? at;
        next = this.fixedAt(end + 1, r.shiftSeconds, closed);
      }
    } else {
      const index = this.nextFlexibleIndex(this.indexOf(r));
      next = index === null
        ? {...closed, seq: r.seq + 1, startedAt: null, finished: true, waitingUntil: null}
        : this.enterFlexible(index, at, keepRunning, closed);
    }
    if (!keepRunning && !next.finished && !next.waitingUntil) next = {...next, startedAt: null};
    if (keepRunning && next.startedAt) next = {...next, startedAt: at};

    this.emit('switch', next, 0, manual ? 'skip' : null, at, guidFrom(`sw:${r.runId}:${r.seq}`));
    this.setRun(next);
    if (announce) this.announce(next);
    return next;
  }

  /** records the running stretch as a segment and folds it into `base` */
  private closeSegment(r: FocusRun, at: number): FocusRun {
    if (!r.startedAt) return r;
    const seconds = Math.max(0, Math.round((at - r.startedAt) / 1000));
    if (seconds > 0) {
      this.emit('segment', r, seconds, null, at, guidFrom(`seg:${r.runId}:${r.seq}:${r.startedAt}`));
    }
    return {...r, base: r.base + seconds, startedAt: at};
  }

  // ======================= flexible mode =======================

  private firstFlexibleIndex(): number | null {
    const n = this.routine().blocks.length;
    return n ? this.nextFlexibleIndex(n - 1) : null;
  }

  /**
   * Next block in the user's order whose daily quota is not met yet.
   * null = nothing left (every label with a quota reached it).
   */
  private nextFlexibleIndex(from: number): number | null {
    const {blocks, quotas} = this.routine();
    if (!blocks.length) return null;
    const met = (label: string) => {
      const q = quotas[label];
      return q > 0 && this.doneTodayClosed(label) >= q * 3600 - 1;
    };
    const quotaLabels = Object.keys(quotas).filter(l => quotas[l] > 0 && blocks.some(b => b.label === l));
    if (quotaLabels.length && quotaLabels.every(met)) return null;

    for (let k = 1; k <= blocks.length; k++) {
      const i = (((from + k) % blocks.length) + blocks.length) % blocks.length;
      if (!met(blocks[i].label)) return i;
    }
    return null;
  }

  private enterFlexible(index: number | null, at: number, running: boolean, prev: FocusRun): FocusRun {
    if (index === null) {
      return {...prev, seq: (prev.seq ?? 0) + 1, finished: true, startedAt: null, waitingUntil: null, updatedAt: at} as FocusRun;
    }
    const b = this.routine().blocks[index];
    const quota = this.routine().quotas[b.label];
    let planned = b.minutes * 60;
    if (quota > 0) {
      // the last block of a label is only as long as what is missing to the daily target
      planned = Math.max(60, Math.min(planned, Math.round(quota * 3600 - this.doneTodayClosed(b.label))));
    }
    return {
      ...prev,
      ...this.ref(b, index),
      seq: (prev.seq ?? -1) + 1,
      plannedSeconds: planned,
      base: 0,
      startedAt: running ? at : null,
      endsAt: null,
      waitingUntil: null,
      inserted: null,
      finished: false,
      updatedAt: at,
    } as FocusRun;
  }

  // ======================= fixed mode =======================

  /** the block the clock says should run at `at` (blocks run once, from dayStart) */
  private fixedAt(at: number, shiftSeconds: number, prev: FocusRun): FocusRun {
    const {blocks, dayStart} = this.routine();
    const [h, m] = (dayStart || '09:00').split(':').map(Number);
    const day = new Date(at);
    day.setHours(h || 0, m || 0, 0, 0);
    let start = day.getTime() + shiftSeconds * 1000;
    const seq = (prev.seq ?? -1) + 1;
    const common = {
      ...prev, seq, shiftSeconds, inserted: null, base: 0, updatedAt: at,
      startedAt: at,
    };

    if (!blocks.length || at < start) {
      const b = blocks[0];
      return {
        ...common, ...(b ? this.ref(b, 0) : {index: 0, blockId: '', label: '', color: '#9a9ca3', taskId: null}),
        plannedSeconds: (b?.minutes ?? 0) * 60, endsAt: null, waitingUntil: blocks.length ? start : null,
        finished: !blocks.length, startedAt: null,
      } as FocusRun;
    }
    for (let i = 0; i < blocks.length; i++) {
      const end = start + blocks[i].minutes * 60_000;
      if (at < end) {
        const same = prev.blockId === blocks[i].id && prev.index === i;
        return {
          ...common, ...this.ref(blocks[i], i),
          seq: same ? prev.seq : seq,
          base: same ? prev.base : 0,
          plannedSeconds: blocks[i].minutes * 60, endsAt: end, waitingUntil: null, finished: false,
        } as FocusRun;
      }
      start = end;
    }
    return {...common, seq, startedAt: null, endsAt: null, waitingUntil: null, finished: true} as FocusRun;
  }

  // ======================= helpers =======================

  private ref(b: FocusBlock, index: number): BlockRef {
    return {index, blockId: b.id, label: b.label, color: b.color, taskId: b.taskId ?? null};
  }

  /** current position in the routine; follows the block if the routine was reordered */
  private indexOf(r: FocusRun): number {
    const blocks = this.routine().blocks;
    const byId = blocks.findIndex(b => b.id === r.blockId);
    if (byId >= 0) return byId;
    return Math.min(Math.max(r.index, 0), Math.max(blocks.length - 1, 0));
  }

  private workedSeconds(r: FocusRun | null, now: number): number {
    if (!r) return 0;
    return r.base + (r.startedAt ? Math.max(0, (now - r.startedAt) / 1000) : 0);
  }

  private remainingOf(r: FocusRun, now: number): number {
    if (r.finished) return Infinity;
    if (r.index === -1 && !r.plannedSeconds) return Infinity;
    if (this.routine().mode === 'fixed' && r.index !== -1 && r.endsAt) return (r.endsAt - now) / 1000;
    return r.plannedSeconds - this.workedSeconds(r, now);
  }

  /** when the current block ran out (for catching up after sleep) */
  private endMoment(r: FocusRun, now: number): number {
    if (this.routine().mode === 'fixed' && r.index !== -1 && r.endsAt) return Math.min(r.endsAt, now);
    if (r.startedAt) return Math.min(now, r.startedAt + (r.plannedSeconds - r.base) * 1000);
    return now;
  }

  /** spoken one-minute warning; localStorage `keeper.voiceWarn` = 'off' disables it */
  private speakWarning(): void {
    if (localStorage.getItem('keeper.voiceWarn') === 'off') return;
    const next = this.nextLabel();
    const text = next ? `Залишилась хвилина до ${genitive(next)}` : 'Залишилась хвилина';
    const voice = this.ukVoice();
    if (!voice) {
      void this.speakWithPiper(text);
      return;
    }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'uk-UA';
    u.voice = voice;
    speechSynthesis.speak(u);
  }

  private ukVoice(): SpeechSynthesisVoice | undefined {
    return 'speechSynthesis' in window
      ? speechSynthesis.getVoices().find(v => v.lang.toLowerCase().startsWith('uk')) : undefined;
  }

  /** no Ukrainian voice in the browser: synthesize it locally with Piper (the model is cached in the browser) */
  private async speakWithPiper(text: string): Promise<void> {
    try {
      const tts = await import('@mintplex-labs/piper-tts-web');
      const session = await tts.TtsSession.create({
        voiceId: PIPER_VOICE,
        wasmPaths: {...tts.TtsSession.WASM_LOCATIONS, onnxWasm: ORT_WASM}, // the default points at ort 1.18, we ship 1.31
      });
      const url = URL.createObjectURL(await session.predict(text));
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (e) {
      console.warn('voice warning failed', e);
    }
  }

  /** download the Piper voice ahead of time (~77 MB, once), so the warning is not late */
  private async prepareVoice(): Promise<void> {
    if (localStorage.getItem('keeper.voiceWarn') === 'off' || this.ukVoice()) return;
    try {
      const tts = await import('@mintplex-labs/piper-tts-web');
      if (!(await tts.stored()).includes(PIPER_VOICE)) await tts.download(PIPER_VOICE);
    } catch (e) {
      console.warn('voice download failed', e);
    }
  }

  private warnKey(r: FocusRun): string {
    return `${r.runId}:${r.seq}:${r.plannedSeconds}:${r.endsAt}`;
  }

  /** today's worked seconds without the stretch running now */
  private doneTodayClosed(label: string): number {
    return this.today().byLabel.get(label)?.seconds ?? 0;
  }

  private announce(r: FocusRun): void {
    this.webview?.postMessage({
      type: 'focus-switch', label: r.label, finished: r.finished,
      length: r.plannedSeconds ? formatDuration(r.plannedSeconds) : null,
    });
    if (r.finished) {
      this.sound.switch(true);
      this.notify('День закрито', 'Усі квоти на сьогодні виконано');
      return;
    }
    this.sound.switch(REST_RE.test(r.label));
    const block = this.routine().blocks.find(b => b.id === r.blockId);
    this.notify(`→ ${r.label}`, r.plannedSeconds ? formatClock(r.plannedSeconds) : '', block?.action?.url);
  }

  private notify(title: string, body: string, url?: string): void {
    if (!('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
    try {
      const n = new Notification(title, {body, tag: 'pk-focus', icon: 'assets/ntf-reminder.png'});
      n.onclick = () => {
        window.focus();
        if (url) window.open(url, '_blank', 'noopener');
        n.close();
      };
    } catch { /* some browsers only allow notifications from the service worker */ }
  }

  private askNotificationPermission(): void {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => undefined);
    }
  }

  private updateTitle(): void {
    const r = this.run();
    if (!r || r.finished) {
      if (document.title !== this.baseTitle) document.title = this.baseTitle;
      return;
    }
    const mark = this.warning() ? '🔴 ' : (r.startedAt ? '' : '⏸ ');
    document.title = `${mark}${this.clock()} · ${r.label}`;
  }

  private emit(type: FocusEventType, r: FocusRun, seconds: number, reason: string | null, at: number, id?: string): void {
    const e: FocusEvent = {
      id: id ?? randomGuid(),
      type,
      at: new Date(at).toISOString(),
      blockId: r.blockId ?? null,
      label: r.label ?? null,
      taskId: r.taskId ?? null,
      seconds: Math.round(seconds),
      reason,
      device: this.device,
    };
    this.sync.record([e]);
    this.logVersion.update(v => v + 1);
  }

  // ======================= Windows app bridge =======================

  /** tells the tray / mini timer what to show; the Windows app draws it, the page stays the source of truth */
  private postDesktopState(): void {
    if (!this.webview && !this.embedded) return;
    const r = this.run();
    const rem = this.remaining();
    const state = {
      active: !!r,
      label: r?.label ?? '',
      color: r?.color ?? '#4c8dff',
      clock: r ? this.clock() : '',
      remaining: rem === null || !isFinite(rem) ? null : Math.max(0, rem),
      running: !!r?.startedAt,
      warning: this.warning(),
      finished: !!r?.finished,
      waiting: !!r?.waitingUntil,
      inserted: !!r?.inserted,
      next: this.nextLabel(),
    };
    this.webview?.postMessage({type: 'focus-state', state});
    // haven ticks the clock down itself from `remaining`, so a throttled hidden iframe still shows the right time
    if (this.embedded) window.parent.postMessage({src: 'keeper-focus', state}, '*');
  }

  /** haven's focus chip: the same commands as the Windows app */
  private onParentMessage = (e: MessageEvent) => {
    if (e.source !== window.parent || !e.data?.focusCommand) return;
    this.onDesktopMessage(e);
  };

  private onDesktopMessage = (e: MessageEvent) => {
    const command: string | undefined = e.data?.focusCommand;
    if (!command) return;
    this.zone.run(() => {
      const snooze = /^snooze(\d+)$/.exec(command);
      if (snooze) this.snooze(+snooze[1]);
      else if (command === 'pause') this.pause();
      else if (command === 'resume') this.resume();
      else if (command === 'skip') this.skip();
      else if (command === 'start') {
        if (this.run()?.finished) this.stop();
        this.start();
      }
      this.postDesktopState();
    });
  };

  // ======================= persistence & sync =======================

  private setRun(r: FocusRun | null): void {
    const updatedAt = Date.now();
    const next = r ? {...r, updatedAt} : null;
    this.run.set(next);
    write(FOCUS_KEYS.run, next ?? {cleared: true, updatedAt});
    this.updateTitle();
    this.postDesktopState();
    clearTimeout(this.runPushTimer);
    this.runPushTimer = setTimeout(() => {
      this.sync.saveRun(JSON.stringify(next), updatedAt).subscribe(s => this.adoptRemote(s));
    }, 600);
  }

  /** take the server's routine/run if they are newer than what this device has */
  private pull(): void {
    this.sync.load().subscribe(s => this.adoptRemote(s));
    this.sync.flush();
  }

  private adoptRemote(s: { routine: { json: string, updatedAt: string }, run: { json: string, updatedAt: string } } | null): void {
    if (!s) return;
    const localRoutineAt = read<number>(FOCUS_KEYS.routineUpdatedAt, 0);
    const remoteRoutineAt = Date.parse(s.routine?.updatedAt ?? '') || 0;
    if (remoteRoutineAt > localRoutineAt + 500) {
      const library = toLibrary(parse<unknown>(s.routine.json));
      if (library) {
        this.library.set(library);
        this.sound.configure(this.routine());
        write(FOCUS_KEYS.routine, library);
        write(FOCUS_KEYS.routineUpdatedAt, remoteRoutineAt);
      }
    }

    const localRunAt = this.run()?.updatedAt ?? read<{ updatedAt?: number }>(FOCUS_KEYS.run, {}).updatedAt ?? 0;
    const remoteRunAt = Date.parse(s.run?.updatedAt ?? '') || 0;
    if (remoteRunAt > localRunAt + 500) {
      const remote = parse<FocusRun>(s.run.json);
      const run = remote?.runId ? {...remote, updatedAt: remoteRunAt} : null;
      this.run.set(run);
      write(FOCUS_KEYS.run, run ?? {cleared: true, updatedAt: remoteRunAt});
      if (run) this.warnedKey = this.remainingOf(run, Date.now()) <= this.routine().warnSeconds ? this.warnKey(run) : '';
      this.updateTitle();
    }
  }

  /** the stored library; a single routine saved before routines had names is wrapped as «Основний» */
  private loadLibrary(): FocusLibrary {
    return toLibrary(read<unknown>(FOCUS_KEYS.routine, null)) ?? defaultLibrary();
  }
}

/** window.chrome.webview inside WebView2 */
interface DesktopBridge {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (e: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (e: MessageEvent) => void): void;
}

/** rough genitive of the first word ("Проекти з Клодом" → "проектів з Клодом", "Робота" → "роботи"); other words stay as is */
function genitive(label: string): string {
  const [first, ...rest] = label.trim().split(/\s+/);
  let w = first;
  if (/^[А-ЯІЇЄҐ][а-яіїєґ'’]+$/.test(w)) w = w[0].toLowerCase() + w.slice(1);
  if (/[а-яіїєґ]/.test(w)) {
    if (/ння$/.test(w)) { /* навчання, читання: same in genitive */ }
    else if (/нок$/.test(w)) w = w.slice(0, -2) + 'ку'; // відпочинок → відпочинку
    else if (/[сцз]ька$/.test(w)) w = w.slice(0, -1) + 'ої';
    else if (/ія$/.test(w)) w = w.slice(0, -2) + 'ії';
    else if (/[жчшщ]а$/.test(w)) w = w.slice(0, -1) + 'і';
    else if (/а$/.test(w)) w = w.slice(0, -1) + 'и';
    else if (/[бвгґджзклмнпрстфхцчшщ]я$/.test(w)) w = w.slice(0, -1) + 'і';
    else if (/[бвгґджзклмнпрстфхцчшщ]и$/.test(w)) w = w.slice(0, -1) + 'ів';
  }
  return [w, ...rest].join(' ');
}

function loadRun(): FocusRun | null {
  const r = read<FocusRun | null>(FOCUS_KEYS.run, null);
  return r?.runId ? r : null;
}

function parse<T>(json: string | null | undefined): T | null {
  try {
    return json ? JSON.parse(json) as T : null;
  } catch {
    return null;
  }
}
