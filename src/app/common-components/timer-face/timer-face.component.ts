import {Component, EventEmitter, Input, Output} from '@angular/core';

/**
 * Presentational timer card: title, readout, goal row, progress track and
 * start/pause/stop controls. Holds no timing logic of its own — the main timer
 * and the task stopwatch each drive it independently.
 * Header controls (edit, delete, …) are projected via `[faceActions]`.
 */
@Component({
  selector: 'app-timer-face',
  templateUrl: './timer-face.component.html',
  styleUrls: ['./timer-face.component.css'],
  standalone: false
})
export class TimerFaceComponent {
  @Input() icon = 'flag';
  @Input() title = '';
  @Input() formatLabel = '';
  @Input() current = '';
  @Input() goal = '';
  @Input() goalLabel = 'Goal';
  /** percent of the goal reached; may exceed 100 */
  @Input() progress = 0;
  @Input() isTicking = false;
  /** switch readout and track to the warning colour once past 100% */
  @Input() highlightOverrun = false;

  @Output() start = new EventEmitter<void>();
  @Output() pause = new EventEmitter<void>();
  @Output() stop = new EventEmitter<void>();

  get overrun(): boolean {
    return this.highlightOverrun && this.progress > 100;
  }
}
