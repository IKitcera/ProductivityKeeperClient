import {computed, effect, inject, Injectable, untracked} from '@angular/core';
import {toSignal} from '@angular/core/rxjs-interop';
import {FocusEngineService} from './focus-engine.service';
import {FocusBlock, FocusRun, NamedRoutine} from './focus.models';
import {TaskSession, TaskSessionService} from '../task-session.service';
import {TaskService} from '../taskService';
import {first} from 'rxjs';

/** what the focus routine says about the running task */
export type LinkState =
  | 'off'    // no day running, or nothing in the routine covers this task: the task runs on its own
  | 'work'   // the current block covers the task
  | 'away';  // rest, another kind of work, a meeting, or focus is paused

/**
 * Ties the task stopwatch to the focus cycle:
 *  - when focus moves to rest / another kind of work / a meeting / a pause, the running task pauses;
 *  - when a block that covers the task starts again, a task that FOCUS paused resumes (one you paused by hand stays paused);
 *  - starting a task while focus is somewhere else jumps focus to the next block that covers it.
 *
 * A block covers a task only when it is EXPLICITLY mapped to that task, its subcategory or its category;
 * a block with no chips is just routine time and never claims (or pauses) anything on its own.
 * A manual resume sticks until the next focus switch.
 */
@Injectable({providedIn: 'root'})
export class FocusTaskLinkService {
  private readonly engine = inject(FocusEngineService);
  private readonly sessions = inject(TaskSessionService);
  private readonly tasks = inject(TaskService);
  private lookedUp: number | null = null;
  private readonly session = toSignal(this.sessions.session$, {initialValue: this.sessions.session});

  /** for the UI: how the running task relates to focus right now */
  readonly state = computed<LinkState>(() => this.stateOf(this.engine.run(), this.engine.routine(), this.session()));

  private lastSig = '';

  constructor() {
    // a session saved by an older version (or started elsewhere) does not know every category its task lives in:
    // look the task up once, so a block that covers any of them matches
    effect(() => {
      const s = this.session();
      if (!s || s.categoryIds?.length || this.lookedUp === s.taskId) return;
      this.lookedUp = s.taskId;
      untracked(() => this.learnPlaces(s.taskId));
    });
    effect(() => {
      const run = this.engine.run();
      const routine = this.engine.routine();
      const session = this.session();
      untracked(() => this.sync(run, routine, session));
    });
  }

  /**
   * The user started (or resumed) a task from the task list. Working on it means being back:
   * no day running -> the day starts; focus paused -> resumed; and in flexible mode focus
   * jumps to a block that covers the task.
   */
  taskStarted(): void {
    const session = this.sessions.session;
    if (!session) return;
    const routine = this.engine.routine();
    // nothing in the routine is about this task: the task runs on its own
    if (!routine.blocks.some(b => this.covers(b, session))) return;

    // no day running (or the last one is over): starting a task starts the day
    let run = this.engine.run();
    if (!run || run.finished) {
      this.engine.start();
      run = this.engine.run();
    }
    if (!run || run.finished || run.waitingUntil) return;

    if (!run.startedAt) this.engine.resume();
    const now = this.engine.run();
    if (!now || this.stateOf(now, routine, session) === 'work') return;

    const index = this.nextCovering(now, routine, session);
    if (index !== null && this.engine.jumpTo(index)) return;
    // fixed hours (or a meeting): the task waits until a covering block begins
    this.sessions.pause({byFocus: true});
  }

  // ---------------------------------------------------------------------------

  private learnPlaces(taskId: number): void {
    this.tasks.getUnit().pipe(first()).subscribe({
      next: unit => {
        for (const c of unit?.categories ?? []) {
          for (const sub of c.subcategories ?? []) {
            const task = sub.tasks?.find(t => t.id === taskId);
            if (task) {
              this.sessions.locate(task, {categoryId: c.id, subcategoryId: sub.id});
              return;
            }
          }
        }
      },
      error: () => { this.lookedUp = null; },   // offline: try again on the next change
    });
  }


  private sync(run: FocusRun | null, routine: NamedRoutine, session: TaskSession | null): void {
    if (!session) {
      this.lastSig = '';
      return;
    }
    const state = this.stateOf(run, routine, session);
    const sig = state === 'off' || !run ? 'off' : `${state}:${run.runId}:${run.seq}:${run.startedAt ? 1 : 0}`;
    if (sig === this.lastSig) return;
    const prev = this.lastSig;
    this.lastSig = sig;

    // the user pressed play on a paused focus (same block, same run): that is "I'm back to work",
    // so the task carries on even if it was paused by hand
    const focusResumed = !!run && prev === `away:${run.runId}:${run.seq}:0` && !!run.startedAt;

    if (state === 'away' && session.runningSince != null) {
      // backdate to when focus actually moved (a catch-up after sleep notices late)
      this.sessions.pause({at: run?.startedAt ?? run?.updatedAt, byFocus: true});
    } else if (state === 'work' && session.runningSince == null && (session.pausedByFocus || focusResumed)) {
      this.sessions.resume({at: focusResumed ? undefined : run?.startedAt ?? undefined});
    }
  }

  private stateOf(run: FocusRun | null, routine: NamedRoutine, session: TaskSession | null): LinkState {
    if (!session || !run || run.finished || run.waitingUntil) return 'off';
    // a routine where nothing covers this task: don't fight the user
    if (!routine.blocks.some(b => this.covers(b, session))) return 'off';
    if (!run.startedAt) return 'away';
    if (run.inserted || run.index === -1) return 'away';
    const block = routine.blocks.find(b => b.id === run.blockId);
    if (!block) return 'off';
    return this.covers(block, session) ? 'work' : 'away';
  }

  covers(block: FocusBlock, session: Pick<TaskSession, 'taskId' | 'categoryId' | 'subcategoryId' | 'categoryIds' | 'subcategoryIds'>): boolean {
    const covers = block.covers ?? [];
    // no chips: the block is just time on the clock, it claims no task
    if (!covers.length) return false;
    const cats = [session.categoryId, ...(session.categoryIds ?? [])];
    const subs = [session.subcategoryId, ...(session.subcategoryIds ?? [])];
    return covers.some(c =>
      c.kind === 'task' ? c.id === session.taskId
        : c.kind === 'subcategory' ? subs.includes(c.id)
          : cats.includes(c.id));
  }

  /** the next block (in the order of the routine, wrapping) that covers the task;  */
  private nextCovering(run: FocusRun, routine: NamedRoutine, session: TaskSession): number | null {
    const n = routine.blocks.length;
    const from = routine.blocks.findIndex(b => b.id === run.blockId);
    const candidates: number[] = [];
    for (let k = 1; k <= n; k++) {
      const i = (((from < 0 ? -1 : from) + k) % n + n) % n;
      if (this.covers(routine.blocks[i], session)) candidates.push(i);
    }
    const mapped = (i: number) => !!routine.blocks[i].covers?.length;
    return candidates.find(mapped) ?? candidates[0] ?? null;
  }
}
