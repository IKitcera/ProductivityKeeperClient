import {ChangeDetectionStrategy, Component, computed, inject} from '@angular/core';
import {toSignal} from '@angular/core/rxjs-interop';
import {merge} from 'rxjs';
import {NavigationEnd, Router, RouterLink} from '@angular/router';
import {filter, map} from 'rxjs/operators';
import {FocusEngineService} from '../../core/services/focus/focus-engine.service';
import {FocusTaskLinkService} from '../../core/services/focus/focus-task-link.service';
import {FOCUS_PATH, formatClock} from '../../core/services/focus/focus.models';
import {TimerRunService} from '../../core/services/timer-run.service';
import {TaskSessionService} from '../../core/services/task-session.service';

interface StopwatchPill {
  kind: 'timer' | 'session';
  label: string;
  running: boolean;
  clock: string;
  /** paused by the focus routine, not by hand */
  byFocus?: boolean;
}

/**
 * Floating mini timers: the focus block on every page but Focus, and the main
 * timer / task session on every page but Tasks (where their big widgets are).
 */
@Component({
  selector: 'app-focus-pill',
  standalone: true,
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="stack">
    @for (t of stopwatches(); track t.kind) {
      <div class="pill pill--stopwatch" [class.is-session]="t.kind === 'session'">
        <a class="pill__body" routerLink="/" [title]="t.kind === 'timer' ? 'Таймер — відкрити задачі' : 'Сесія по задачі — відкрити задачі'">
          <span class="pill__dot" [class.is-off]="!t.running"></span>
          <span class="pill__label">{{ t.label }}</span>
          @if (t.byFocus) {
            <span class="pill__badge" title="Поставлено на паузу фокусом — продовжиться само">⏸ фокус</span>
          }
          <span class="pill__clock" [class.is-paused]="!t.running">{{ t.clock }}</span>
        </a>
        <button type="button" class="pill__btn" (click)="toggle(t.kind)"
                [attr.aria-label]="t.running ? 'Пауза' : 'Продовжити'">{{ t.running ? '⏸' : '▶' }}</button>
      </div>
    }
    @if (engine.run(); as r) {
      @if (!onFocusPage() && !r.finished) {
        <div class="pill" [class.is-warning]="engine.warning()" [style.--block-color]="r.color">
          <a class="pill__body" [routerLink]="'/' + path" title="Відкрити Focus">
            <span class="pill__dot"></span>
            <span class="pill__label">{{ r.label }}</span>
            <span class="pill__clock" [class.is-paused]="!r.startedAt">{{ engine.clock() }}</span>
          </a>
          @if (!r.waitingUntil) {
            @if (r.startedAt) {
              <button type="button" class="pill__btn" (click)="engine.pause()" aria-label="Пауза">⏸</button>
            } @else {
              <button type="button" class="pill__btn" (click)="engine.resume()" aria-label="Продовжити">▶</button>
            }
            @if (engine.warning() && !r.inserted) {
              <button type="button" class="pill__btn" (click)="engine.snooze(5)" title="Відкласти на 5 хв">+5</button>
            }
          }
        </div>
      }
    }
    </div>
  `,
  styles: [`
    .stack {
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 1000;
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 8px;
      pointer-events: none;
    }
    .pill {
      --block-color: #4c8dff;
      pointer-events: auto;
      display: flex;
      align-items: center;
      gap: 2px;
      padding: 4px 4px 4px 12px;
      border-radius: 999px;
      background: var(--mat-card-color, #232529);
      color: var(--text-general-color, #eaeaec);
      border: 1px solid color-mix(in srgb, var(--block-color) 45%, transparent);
      box-shadow: 0 6px 24px rgba(0, 0, 0, 0.3);
      font-family: var(--font-sans, system-ui, sans-serif);
      transition: border-color 0.3s;
    }
    .pill.is-warning {
      border-color: #ff4d4f;
      animation: pill-glow 1.2s ease-in-out infinite;
    }
    .pill.is-warning .pill__clock { color: #ff4d4f; }
    .pill__body {
      display: flex;
      align-items: center;
      gap: 8px;
      color: inherit;
      text-decoration: none;
      padding-right: 6px;
    }
    .pill__dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--block-color);
    }
    .pill__label {
      max-width: 140px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 0.85rem;
    }
    .pill--stopwatch { --block-color: #a78bfa; }
    .pill--stopwatch.is-session { --block-color: #35c98c; }
    .pill__dot.is-off { opacity: 0.35; }
    .pill__badge {
      font-size: 0.7rem;
      padding: 1px 7px;
      border-radius: 999px;
      color: #f5a524;
      background: color-mix(in srgb, #f5a524 16%, transparent);
      white-space: nowrap;
    }
    .pill__clock {
      font-family: var(--font-mono, ui-monospace, monospace);
      font-variant-numeric: tabular-nums;
      font-weight: 600;
    }
    .pill__clock.is-paused { opacity: 0.55; }
    .pill__btn {
      border: none;
      background: color-mix(in srgb, currentColor 8%, transparent);
      color: inherit;
      border-radius: 999px;
      min-width: 32px;
      height: 32px;
      cursor: pointer;
      font: inherit;
      font-size: 0.8rem;
    }
    .pill__btn:hover { background: color-mix(in srgb, currentColor 16%, transparent); }
    @keyframes pill-glow {
      0%, 100% { box-shadow: 0 6px 24px rgba(0,0,0,.3), 0 0 10px 1px rgba(255, 77, 79, 0.3); }
      50% { box-shadow: 0 6px 24px rgba(0,0,0,.3), 0 0 28px 6px rgba(255, 77, 79, 0.55); }
    }
    @media (prefers-reduced-motion: reduce) {
      .pill.is-warning { animation: none; box-shadow: 0 0 20px 4px rgba(255, 77, 79, 0.45); }
    }
  `],
})
export class FocusPillComponent {
  readonly engine = inject(FocusEngineService);
  readonly path = FOCUS_PATH;
  private readonly router = inject(Router);
  private readonly timerRun = inject(TimerRunService);
  private readonly sessions = inject(TaskSessionService);
  private readonly focusLink = inject(FocusTaskLinkService);
  /** bumps on every timer / session change; the focus engine's clock ticks the rest */
  private readonly changes = toSignal(merge(this.timerRun.changed$, this.sessions.session$));

  readonly onTasksPage = toSignal(
    this.router.events.pipe(
      filter(e => e instanceof NavigationEnd),
      map(() => this.router.url.split(/[?#]/)[0] === '/'),
    ),
    {initialValue: this.router.url.split(/[?#]/)[0] === '/'},
  );

  readonly stopwatches = computed<StopwatchPill[]>(() => {
    this.changes();
    this.engine.now();
    if (this.onTasksPage()) return [];
    const pills: StopwatchPill[] = [];
    const run = this.timerRun.state;
    if (run) {
      pills.push({kind: 'timer', label: run.label || 'Таймер', running: !!run.startedAt, clock: formatClock(this.timerRun.seconds())});
    }
    const s = this.sessions.session;
    if (s) {
      pills.push({
        kind: 'session', label: s.taskText || 'Задача', running: this.sessions.isRunning,
        clock: formatClock(this.sessions.elapsedSeconds()), byFocus: !!s.pausedByFocus && !this.sessions.isRunning,
      });
    }
    return pills;
  });

  toggle(kind: 'timer' | 'session') {
    if (kind === 'timer') this.timerRun.toggle();
    else if (this.sessions.isRunning) this.sessions.pause();
    else {
      this.sessions.resume();
      this.focusLink.taskStarted();
    }
  }

  readonly onFocusPage = toSignal(
    this.router.events.pipe(
      filter(e => e instanceof NavigationEnd),
      map(() => this.isFocusUrl(this.router.url)),
    ),
    {initialValue: this.isFocusUrl(this.router.url)},
  );

  private isFocusUrl(url: string): boolean {
    return url.split(/[?#]/)[0] === '/' + FOCUS_PATH;
  }
}
