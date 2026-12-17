import {Component, EventEmitter, Input, OnDestroy, Output} from '@angular/core';
import {map, Subscription} from "rxjs";
import {TaskSessionService} from "../../../core/services/task-session.service";
import {FocusTaskLinkService} from "../../../core/services/focus/focus-task-link.service";

/**
 * Stopwatch for the task currently being worked on. Shown as a card under the
 * main timer, or as a compact bar pinned to the bottom of narrow screens
 * (where the side panel drops below the task board and out of sight).
 */
@Component({
  selector: 'app-task-session',
  templateUrl: './task-session.component.html',
  styleUrls: ['./task-session.component.css'],
  standalone: false
})
export class TaskSessionComponent implements OnDestroy {
  @Input() variant: 'card' | 'bar' = 'card';
  /** fired on Stop; the host saves the time and refreshes the task */
  @Output() finished = new EventEmitter<{ taskId: number, seconds: number }>();

  readonly session$ = this.sessions.session$;
  elapsed = 0;

  private tickId: any;
  private readonly activeSub: Subscription;

  constructor(public sessions: TaskSessionService, private focusLink: FocusTaskLinkService) {
    this.activeSub = this.session$.pipe(
      map(s => !!s)
    ).subscribe(active => active ? this.startTicking() : this.stopTicking());
  }

  ngOnDestroy(): void {
    this.activeSub.unsubscribe();
    this.stopTicking();
  }

  get progress(): number {
    const estimate = this.sessions.session?.estimateSeconds;
    return estimate ? this.elapsed / estimate * 100 : 0;
  }

  toggle(): void {
    if (this.sessions.isRunning) {
      this.sessions.pause();
    } else {
      this.sessions.resume();
      this.focusLink.taskStarted();
    }
  }

  stop(): void {
    const result = this.sessions.finish();
    if (result) {
      this.finished.emit({taskId: result.session.taskId, seconds: result.seconds});
    }
  }

  format(totalSeconds: number): string {
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor(totalSeconds % 3600 / 60);
    const s = totalSeconds % 60;
    const pad = (n: number) => ('0' + n).slice(-2);
    return `${pad(h)} : ${pad(m)} : ${pad(s)}`;
  }

  private startTicking(): void {
    this.elapsed = this.sessions.elapsedSeconds();
    if (!this.tickId) {
      this.tickId = setInterval(() => this.elapsed = this.sessions.elapsedSeconds(), 1000);
    }
  }

  private stopTicking(): void {
    clearInterval(this.tickId);
    this.tickId = null;
    this.elapsed = 0;
  }
}
