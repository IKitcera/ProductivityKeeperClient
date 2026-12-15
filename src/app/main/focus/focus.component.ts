import {ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, signal} from '@angular/core';
import {takeUntilDestroyed, toSignal} from '@angular/core/rxjs-interop';
import {FormsModule} from '@angular/forms';
import {CdkDragDrop, DragDropModule, moveItemInArray} from '@angular/cdk/drag-drop';
import {of} from 'rxjs';
import {catchError} from 'rxjs/operators';
import {FocusEngineService} from '../../core/services/focus/focus-engine.service';
import {FocusSoundService, SOUND_CUSTOM, SOUND_OPTIONS, SoundSlot, DEFAULT_SOUNDS} from '../../core/services/focus/focus-sound.service';
import {FocusLabelPickerComponent, PickedLabel, PickerNode} from './focus-label-picker.component';
import {
  FOCUS_COLORS,
  FOCUS_LABEL,
  FocusBlock,
  FocusMode,
  FocusRoutine,
  formatClock,
  formatDuration,
  SNOOZE_MINUTES,
  SnoozeReason,
  uid,
} from '../../core/services/focus/focus.models';
import {TaskService} from '../../core/services/taskService';
import {DialogService} from '../../core/services/dialog.service';
import {FocusTaskLinkService} from '../../core/services/focus/focus-task-link.service';
import {TaskSessionService} from '../../core/services/task-session.service';

interface Suggestion {
  kind: 'task' | 'category' | 'subcategory';
  id: number;
  text: string;
  color?: string;
}

@Component({
  selector: 'app-focus',
  standalone: true,
  imports: [FormsModule, DragDropModule, FocusLabelPickerComponent],
  templateUrl: './focus.component.html',
  styleUrls: ['./focus.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FocusComponent {
  readonly engine = inject(FocusEngineService);
  readonly sound = inject(FocusSoundService);
  private readonly tasks = inject(TaskService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly dialogs = inject(DialogService);
  private readonly link = inject(FocusTaskLinkService);
  private readonly sessions = inject(TaskSessionService);
  private readonly session = toSignal(this.sessions.session$, {initialValue: this.sessions.session});

  readonly title = FOCUS_LABEL;
  readonly snoozeOptions = SNOOZE_MINUTES;
  readonly colors = FOCUS_COLORS;
  readonly reasons: { value: SnoozeReason, text: string }[] = [
    {value: 'finish', text: 'доробити'},
    {value: 'meeting', text: 'мітинг'},
    {value: 'none', text: 'просто так'},
  ];
  readonly formatDuration = formatDuration;

  /** an editable copy of the routine; every change is committed to the engine */
  readonly draft = signal<FocusRoutine>(structuredClone(this.engine.routine()));
  readonly snoozeReason = signal<SnoozeReason>('none');
  readonly insertLabel = signal('Мітинг');
  readonly suggestions = signal<Suggestion[]>([]);
  /** categories > subcategories > open tasks, for the label picker */
  readonly tree = signal<PickerNode[]>([]);
  readonly soundOptions = SOUND_OPTIONS;
  readonly soundCustom = SOUND_CUSTOM;
  readonly defaultSounds = DEFAULT_SOUNDS;
  readonly soundError = signal<string | null>(null);
  readonly soundSlots: { id: SoundSlot, text: string }[] = [
    {id: 'warn', text: 'Попередження'},
    {id: 'switch', text: 'Перемикання'},
  ];
  readonly editorOpen = signal(true);

  readonly run = this.engine.run;
  readonly library = this.engine.library;
  /** «new routine» form: null = closed */
  readonly newRoutineName = signal<string | null>(null);
  readonly copyCurrent = signal(true);

  /** the running task and what focus is doing to it, for the line under the clock */
  readonly taskLine = computed(() => {
    const s = this.session();
    if (!s) return null;
    const state = this.link.state();
    if (state === 'off') return {text: `Задача «${s.taskText}» рахується окремо`, cls: ''};
    if (s.runningSince == null) {
      return s.pausedByFocus
        ? {text: `Задачу «${s.taskText}» поставив на паузу фокус — продовжиться сам, коли почнеться підходящий блок`, cls: 'is-paused'}
        : {text: `Задача «${s.taskText}» на паузі (ти сам)`, cls: 'is-paused'};
    }
    return state === 'work'
      ? {text: `Задача «${s.taskText}» рахується у цьому блоці`, cls: 'is-on'}
      : {text: `Задача «${s.taskText}» іде, хоча блок інший — ти запустив її вручну`, cls: ''};
  });

  readonly progress = computed(() => {
    const r = this.run();
    const rem = this.engine.remaining();
    if (!r || r.finished || rem === null || r.waitingUntil) return 0;
    const total = r.plannedSeconds || 1;
    return Math.min(1, Math.max(0, 1 - rem / total));
  });

  readonly statusText = computed(() => {
    const r = this.run();
    if (!r) return 'Не запущено';
    if (r.finished) return this.draft().mode === 'fixed' ? 'День за розкладом закінчився' : 'Усі квоти на сьогодні виконано';
    if (r.waitingUntil) return `Старт о ${new Date(r.waitingUntil).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})}`;
    if (r.inserted) return `Вставлений блок · потім «${r.inserted.label}»`;
    if (!r.startedAt) return 'Пауза';
    return '';
  });

  /** distinct labels, for the quota editor and today's stats */
  readonly labels = computed(() => [...new Set(this.draft().blocks.map(b => b.label.trim()).filter(Boolean))]);

  readonly cycleSeconds = computed(() => this.draft().blocks.reduce((s, b) => s + b.minutes * 60, 0));

  /** fixed mode: when each block starts */
  readonly startTimes = computed(() => {
    const {dayStart, blocks} = this.draft();
    const [h, m] = (dayStart || '09:00').split(':').map(Number);
    let t = (h || 0) * 60 + (m || 0);
    return blocks.map(b => {
      const from = t;
      t += b.minutes;
      return `${hhmm(from)}–${hhmm(t)}`;
    });
  });

  readonly todayRows = computed(() => {
    this.engine.now();
    const quotas = this.draft().quotas;
    const today = this.engine.today();
    const labels = new Set([...this.labels(), ...today.byLabel.keys()].filter(Boolean));
    return [...labels].map(label => {
      const done = this.engine.doneToday(label);
      const quota = (quotas[label] ?? 0) * 3600;
      return {
        label,
        done,
        quota,
        pct: quota ? Math.min(100, (done / quota) * 100) : 0,
        snoozes: today.byLabel.get(label)?.snoozes ?? 0,
        color: this.draft().blocks.find(b => b.label === label)?.color ?? '#9a9ca3',
      };
    }).filter(r => r.done > 0 || r.quota > 0);
  });

  readonly totalSnoozes = computed(() => [...this.engine.today().byLabel.values()].reduce((s, l) => s + l.snoozes, 0));

  constructor() {
    // routine changed elsewhere (other device): refresh the editor unless it already matches
    effect(() => {
      const r = this.engine.routine();
      if (JSON.stringify(r) !== JSON.stringify(this.draft())) this.draft.set(structuredClone(r));
    });

    this.tasks.getUnit().pipe(
      catchError(() => of(null)),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe(unit => {
      if (!unit) return;
      const list: Suggestion[] = [];
      const tree: PickerNode[] = [];
      const seen = new Set<number>();
      for (const c of unit.categories ?? []) {
        const color = (c as any).color ?? c.colorHex;
        list.push({kind: 'category', id: c.id, text: c.name, color});
        const subs: PickerNode[] = [];
        for (const s of c.subcategories ?? []) {
          const tasks: PickerNode[] = [];
          for (const t of (s as any).tasks ?? []) {
            if (!t.isChecked && !seen.has(t.id)) {
              seen.add(t.id);
              list.push({kind: 'task', id: t.id, text: t.text});
              tasks.push({kind: 'task', id: t.id, text: t.text});
            }
          }
          list.push({kind: 'subcategory', id: s.id, text: s.name});
          subs.push({kind: 'subcategory', id: s.id, text: s.name, children: tasks});
        }
        tree.push({kind: 'category', id: c.id, text: c.name, color, children: subs});
      }
      this.suggestions.set(list);
      this.tree.set(tree);
    });
  }

  // ---------- timer ----------

  snooze(minutes: number) {
    this.engine.snooze(minutes, this.snoozeReason());
    this.snoozeReason.set('none');
  }

  clock(seconds: number) {
    return formatClock(seconds);
  }

  // ---------- editor ----------

  commit(mutate: (r: FocusRoutine) => void) {
    const next = structuredClone(this.draft());
    mutate(next);
    this.draft.set(next);
    this.engine.setRoutine(next);
  }

  setSetting<K extends 'dayStart' | 'warnSeconds' | 'volume'>(key: K, value: FocusRoutine[K]) {
    this.commit(r => r[key] = value);
  }

  // ---------- routines ----------

  openNewRoutine() {
    this.newRoutineName.set('');
    this.copyCurrent.set(true);
    this.editorOpen.set(true);
  }

  createRoutine() {
    const name = this.newRoutineName();
    if (name === null) return;
    this.engine.addRoutine(name, this.copyCurrent());
    this.newRoutineName.set(null);
  }

  renameRoutine(name: string) {
    this.engine.renameRoutine(this.engine.routine().id, name);
  }

  deleteRoutine() {
    const r = this.engine.routine();
    this.dialogs.openSimpleConfirmationDialog(`Видалити розклад «${r.name}»?`).pipe(
      takeUntilDestroyed(this.destroyRef),
    ).subscribe(ok => {
      if (ok) this.engine.deleteRoutine(r.id);
    });
  }

  setMode(mode: FocusMode) {
    this.commit(r => r.mode = mode);
  }

  addBlock() {
    this.commit(r => r.blocks.push({
      id: uid(), label: '', minutes: 25, color: this.colors[r.blocks.length % this.colors.length],
    }));
  }

  /** a copy right after the block (Ctrl+D on a block does the same) */
  duplicateBlock(index: number) {
    this.commit(r => r.blocks.splice(index + 1, 0, {...structuredClone(r.blocks[index]), id: uid()}));
  }

  removeBlock(index: number) {
    this.commit(r => r.blocks.splice(index, 1));
  }

  drop(e: CdkDragDrop<FocusBlock[]>) {
    if (e.previousIndex === e.currentIndex) return;
    this.commit(r => moveItemInArray(r.blocks, e.previousIndex, e.currentIndex));
  }

  updateBlock(index: number, patch: Partial<FocusBlock>) {
    this.commit(r => Object.assign(r.blocks[index], patch));
  }

  /**
   * A pick from the tree binds the block to that task / category; typed text binds
   * it when it exactly matches a task or category name.
   */
  setLabel(index: number, picked: PickedLabel) {
    const label = picked.label;
    const text = label.trim().toLowerCase();
    const task = picked.kind === 'task'
      ? {id: picked.id!}
      : picked.kind ? undefined : this.suggestions().find(s => s.kind === 'task' && s.text.trim().toLowerCase() === text);
    const sub = picked.kind === 'subcategory'
      ? {id: picked.id!}
      : picked.kind ? undefined : this.suggestions().find(s => s.kind === 'subcategory' && s.text.trim().toLowerCase() === text);
    const cat = picked.kind === 'category'
      ? {id: picked.id!, color: picked.color}
      : picked.kind || sub ? undefined : this.suggestions().find(s => s.kind === 'category' && s.text.trim().toLowerCase() === text);
    this.commit(r => {
      const b = r.blocks[index];
      const oldLabel = b.label;
      b.label = label;
      b.taskId = task?.id ?? null;
      b.subcategoryId = task ? null : sub?.id ?? null;
      b.categoryId = task || sub ? null : cat?.id ?? null;
      if (cat?.color && !task) b.color = cat.color;
      // carry the quota over when a label is renamed and nothing else uses the old one
      if (oldLabel && oldLabel !== label && r.quotas[oldLabel] && !r.blocks.some(x => x.label === oldLabel)) {
        r.quotas[label.trim()] = r.quotas[oldLabel];
        delete r.quotas[oldLabel];
      }
    });
  }

  // ---------- sounds ----------

  setSound(slot: SoundSlot, id: string) {
    this.soundError.set(null);
    this.commit(r => r[slot === 'warn' ? 'warnSound' : 'switchSound'] = id);
    if (id !== SOUND_CUSTOM || this.sound.customNames()[slot]) this.testSound(slot);
  }

  async uploadSound(slot: SoundSlot, input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const error = await this.sound.setCustom(slot, file);
    this.soundError.set(error);
    if (error) return;
    this.setSound(slot, SOUND_CUSTOM);
  }

  testSound(slot: SoundSlot) {
    if (slot === 'warn') this.engine.testWarning();
    else this.engine.testSwitch();
  }

  setUrl(index: number, url: string) {
    const u = url.trim();
    this.updateBlock(index, {action: u ? {type: 'url', url: u} : null});
  }

  setQuota(label: string, hours: number | string) {
    const h = Math.max(0, Number(hours) || 0);
    this.commit(r => {
      if (h) r.quotas[label] = h;
      else delete r.quotas[label];
    });
  }

  mappedText(b: FocusBlock): string | null {
    if (b.taskId) return 'задача';
    if (b.subcategoryId) return 'підкатегорія';
    if (b.categoryId) return 'категорія';
    return null;
  }

  trackBlock = (_: number, b: FocusBlock) => b.id;
}

function hhmm(totalMinutes: number): string {
  const m = ((totalMinutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
