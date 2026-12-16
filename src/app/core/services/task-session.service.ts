import {Injectable} from "@angular/core";
import {BehaviorSubject} from "rxjs";
import {TaskItem} from "../models/task.model";
import {StorageConstants} from "../constants/storage-constants";

/**
 * A stopwatch run against a single task, measured against its estimate.
 * Completely independent of the main timer.
 *
 * Elapsed time is derived from timestamps rather than a ticking counter, so a
 * reload, a closed tab or a sleeping phone doesn't lose any of it.
 */
export interface TaskSession {
  taskId: number;
  taskText: string;
  estimateSeconds: number;
  /** time banked by earlier run segments (before the last pause) */
  accumulatedMs: number;
  /** epoch ms the current run segment started; null while paused */
  runningSince: number | null;
  /** where the task lives, so the focus routine can tell whether a block covers it */
  categoryId?: number | null;
  subcategoryId?: number | null;
  /** paused by the focus routine (rest block, other work, step-away), not by hand: focus resumes it */
  pausedByFocus?: boolean;
}

@Injectable({providedIn: 'root'})
export class TaskSessionService {

  readonly session$ = new BehaviorSubject<TaskSession | null>(this.load());

  get session(): TaskSession | null {
    return this.session$.value;
  }

  get isRunning(): boolean {
    return this.session?.runningSince != null;
  }

  elapsedSeconds(session = this.session): number {
    if (!session) {
      return 0;
    }
    const runningMs = session.runningSince != null ? Date.now() - session.runningSince : 0;
    return Math.floor((session.accumulatedMs + runningMs) / 1000);
  }

  start(task: TaskItem, where?: { categoryId?: number | null, subcategoryId?: number | null }): void {
    this.save({
      taskId: task.id,
      taskText: task.text,
      estimateSeconds: Math.round((task.executionDuration || 0) * 3600),
      accumulatedMs: 0,
      runningSince: Date.now(),
      categoryId: where?.categoryId ?? null,
      subcategoryId: where?.subcategoryId ?? null,
    });
  }

  /**
   * `at` backdates the pause (the focus switch happened before we noticed, e.g. after sleep);
   * `byFocus` marks it as the focus routine's pause, which the routine may undo.
   */
  pause(opts: { at?: number, byFocus?: boolean } = {}): void {
    const s = this.session;
    if (!s || s.runningSince == null) {
      return;
    }
    const at = Math.min(Date.now(), Math.max(s.runningSince, opts.at ?? Date.now()));
    this.save({...s, accumulatedMs: s.accumulatedMs + at - s.runningSince, runningSince: null, pausedByFocus: !!opts.byFocus});
  }

  resume(opts: { at?: number, where?: { categoryId?: number | null, subcategoryId?: number | null } } = {}): void {
    const s = this.session;
    if (!s) {
      return;
    }
    // a session saved before the ids were tracked learns where its task lives, so focus can match it
    const where = opts.where && s.categoryId == null && s.subcategoryId == null
      ? {categoryId: opts.where.categoryId ?? null, subcategoryId: opts.where.subcategoryId ?? null}
      : {};
    if (s.runningSince != null) {
      if (Object.keys(where).length) this.save({...s, ...where});
      return;
    }
    this.save({...s, ...where, runningSince: Math.min(Date.now(), opts.at ?? Date.now()), pausedByFocus: false});
  }

  /** ends the session and returns it with the final elapsed time */
  finish(): { session: TaskSession, seconds: number } | null {
    const s = this.session;
    if (!s) {
      return null;
    }
    const seconds = this.elapsedSeconds(s);
    this.save(null);
    return {session: s, seconds};
  }

  /** keeps the label/estimate in sync when the task is edited mid-session */
  syncTask(task: TaskItem): void {
    const s = this.session;
    if (s?.taskId !== task.id) {
      return;
    }
    this.save({
      ...s,
      taskText: task.text,
      estimateSeconds: Math.round((task.executionDuration || 0) * 3600)
    });
  }

  private save(session: TaskSession | null): void {
    try {
      if (session) {
        localStorage.setItem(StorageConstants.taskSession, JSON.stringify(session));
      } else {
        localStorage.removeItem(StorageConstants.taskSession);
      }
    } catch {
      // storage unavailable (private mode etc.) — the session still works for this tab
    }
    this.session$.next(session);
  }

  private load(): TaskSession | null {
    try {
      const raw = localStorage.getItem(StorageConstants.taskSession);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
}
