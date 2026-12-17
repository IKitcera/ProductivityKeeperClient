import {Injectable, NgZone, OnDestroy} from '@angular/core';
import {Subject} from 'rxjs';
import {ToastrService} from 'ngx-toastr';
import {clearInterval, setInterval} from 'worker-timers';
import {TimerService} from './timerService';
import {FocusTaskLinkService} from './focus/focus-task-link.service';
import {TaskSessionService} from './task-session.service';
import {Timer} from '../models/timer.model';

/** A running (or paused-after-running) main timer. `startedAt` is null while paused. */
export interface TimerRun {
  id: number;
  label: string;
  goal: number;
  /** seconds already counted before `startedAt` */
  base: number;
  startedAt: number | null;
}

const KEY = '_timerRun';

/**
 * Keeps the main timer ticking independently of the timer component.
 *
 * Elapsed time is computed from `startedAt`, not by counting interval ticks, so it stays right when the
 * browser throttles the tab (Keeper is a hidden iframe inside haven most of the time) and survives
 * navigation and full reloads (state is in localStorage).
 *
 * When embedded in haven it reports both the main timer and the task session to the parent window,
 * which shows a floating mini timer on its other pages, and accepts `{ keeperTimer: 'toggle' | 'session-toggle' }`.
 */
@Injectable({providedIn: 'root'})
export class TimerRunService implements OnDestroy {
  /** fires every second while running and on every state change */
  readonly changed$ = new Subject<void>();

  private run: TimerRun | null = this.load();
  private tickId: number | undefined;
  private saveId: number | undefined;
  private goalToastShown = false;
  private readonly embedded = window.parent !== window;
  private readonly sessionSub = this.sessions.session$.subscribe(() => this.post());

  constructor(private timerService: TimerService,
              private sessions: TaskSessionService,
              private toastr: ToastrService,
              private zone: NgZone,
              private focusLink: FocusTaskLinkService) {
    window.addEventListener('message', this.onMessage);
    if (this.run?.startedAt) {
      this.goalToastShown = this.seconds() >= this.run.goal;
      this.startLoops();
    }
    this.post();
  }

  ngOnDestroy() {
    window.removeEventListener('message', this.onMessage);
    this.sessionSub.unsubscribe();
    this.stopLoops();
  }

  get state(): TimerRun | null {
    return this.run;
  }

  isRunning(id?: number): boolean {
    return !!this.run?.startedAt && (id === undefined || this.run.id === id);
  }

  /** current seconds of the active run */
  seconds(): number {
    const r = this.run;
    if (!r) return 0;
    return r.base + (r.startedAt ? Math.floor((Date.now() - r.startedAt) / 1000) : 0);
  }

  start(timer: Timer, fromSeconds: number) {
    this.run = {id: timer.id, label: timer.label ?? '', goal: timer.goal, base: fromSeconds, startedAt: Date.now()};
    this.goalToastShown = fromSeconds >= timer.goal;
    this.save();
    this.startLoops();
    this.emit();
  }

  /** freezes the run and saves the counted seconds to the server; returns them */
  pause(): number {
    const r = this.run;
    if (!r) return 0;
    const s = this.seconds();
    this.run = {...r, base: s, startedAt: null};
    this.stopLoops();
    this.save();
    this.timerService.updateTicked(s).subscribe();
    this.emit();
    return s;
  }

  toggle() {
    const r = this.run;
    if (!r) return;
    if (r.startedAt) this.pause();
    else this.start({id: r.id, label: r.label, goal: r.goal} as Timer, r.base);
  }

  /** the timer was edited: keep label/goal in sync */
  sync(timer: Timer) {
    if (!this.run || this.run.id !== timer.id) return;
    this.run = {...this.run, label: timer.label ?? '', goal: timer.goal};
    this.save();
    this.emit();
  }

  /** the timer was stopped or deleted */
  clear() {
    this.stopLoops();
    this.run = null;
    this.save();
    this.emit();
  }

  private startLoops() {
    this.stopLoops();
    this.tickId = setInterval(() => this.zone.run(() => this.tick()), 1000);
    this.saveId = setInterval(() => this.timerService.updateTicked(this.seconds()).subscribe(), 60000);
  }

  private stopLoops() {
    if (this.tickId !== undefined) clearInterval(this.tickId);
    if (this.saveId !== undefined) clearInterval(this.saveId);
    this.tickId = this.saveId = undefined;
  }

  private tick() {
    const r = this.run;
    if (r && !this.goalToastShown && r.goal > 0 && this.seconds() >= r.goal) {
      this.goalToastShown = true;
      this.toastr.success('Your timer goal is completed', 'Congratulation! 🎉🎉🎉');
    }
    this.changed$.next();
  }

  private emit() {
    this.post();
    this.changed$.next();
  }

  /** tells haven what to show; haven ticks the display itself from the timestamps */
  private post() {
    if (!this.embedded) return;
    const r = this.run;
    const s = this.sessions.session;
    window.parent.postMessage({
      src: 'keeper-timer',
      timer: r ? {label: r.label, goal: r.goal, base: r.base, startedAt: r.startedAt} : null,
      session: s ? {
        label: s.pausedByFocus ? `${s.taskText} · ⏸ фокус` : s.taskText,
        goal: s.estimateSeconds,
        base: Math.floor(s.accumulatedMs / 1000),
        startedAt: s.runningSince,
      } : null,
    }, '*');
  }

  private onMessage = (e: MessageEvent) => {
    if (e.source !== window.parent) return;
    const c = e.data?.keeperTimer;
    if (c === 'toggle') this.zone.run(() => this.toggle());
    else if (c === 'session-toggle') this.zone.run(() => this.sessionToggle());
  };

  /** play/pause of the task from outside (haven chip): playing it also moves focus to a block that covers it */
  private sessionToggle(): void {
    if (this.sessions.isRunning) {
      this.sessions.pause();
      return;
    }
    this.sessions.resume();
    this.focusLink.taskStarted();
  }

  private load(): TimerRun | null {
    try {
      const r = JSON.parse(localStorage.getItem(KEY) ?? 'null');
      return r && typeof r.id === 'number' ? r : null;
    } catch {
      return null;
    }
  }

  private save() {
    try {
      if (this.run) localStorage.setItem(KEY, JSON.stringify(this.run));
      else localStorage.removeItem(KEY);
    } catch { /* storage unavailable: run lives in memory only */ }
  }
}
