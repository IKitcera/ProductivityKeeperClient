import {ChangeDetectionStrategy, Component, inject} from '@angular/core';
import {toSignal} from '@angular/core/rxjs-interop';
import {NavigationEnd, Router, RouterLink} from '@angular/router';
import {filter, map} from 'rxjs/operators';
import {FocusEngineService} from '../../core/services/focus/focus-engine.service';
import {FOCUS_PATH} from '../../core/services/focus/focus.models';

/** Small floating focus timer on every page except the focus page itself. */
@Component({
  selector: 'app-focus-pill',
  standalone: true,
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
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
  `,
  styles: [`
    .pill {
      --block-color: #4c8dff;
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 1000;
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
