import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  NgZone,
  OnDestroy,
  OnInit,
  computed,
  effect,
  signal,
  viewChild,
} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {Subject} from 'rxjs';
import {debounceTime, switchMap} from 'rxjs/operators';
import {FormsModule} from '@angular/forms';
import {ForestComponent, ForestPlant} from '../../common-components/forest/forest.component';
import {TrajectorySyncService} from '../../core/services/trajectory-sync.service';
import {
  TRAJECTORY_HABITS_KEY,
  TRAJECTORY_LABEL,
  TRAJECTORY_START,
  TRAJECTORY_STORAGE_KEY,
  TRAJECTORY_STRIP_DAYS,
} from './trajectory.config';

interface Goal {
  id: string;
  title: string;
  note: string;
  done: boolean;
  /** ISO yyyy-mm-dd, optional */
  deadline?: string;
  /** ISO yyyy-mm-dd — until this day the goal is "planned", dimmed, not counted */
  startsOn?: string;
}

interface Habit {
  id: string;
  title: string;
  /** target check-ins per week, 1..7 (7 = every day) */
  perWeek: number;
  /** ISO yyyy-mm-dd for every day it was done */
  log: string[];
  /** ISO yyyy-mm-dd — until this day the habit is "planned": no check-ins, no strip */
  startsOn?: string;
}

const uid = () => Math.random().toString(36).slice(2, 9);

/** Goals = finite outcomes with an end state. */
const GOALS_SEED: Goal[] = [
  {
    id: uid(),
    title: 'Прочитати Юнга',
    note: '«Людина та її символи» → «Спогади, сновидіння, роздуми» → Голліс. Читання — вхід, не практика',
    done: false,
  },
  {
    id: uid(),
    title: 'Записатись на секцію',
    note: 'Бокс / кікбоксинг, вечірні групи. Пробні безкоштовні — сходити в 2–3 зали, тренер важливіший за стиль',
    done: false,
    startsOn: '2026-10-05',
  },
  {
    id: uid(),
    title: 'Купувати щоденні продукти в АТБ',
    note: 'Поки що дедлайн',
    done: false,
    deadline: '2026-09-25',
  },
  {id: uid(), title: 'Зробити подарунки', note: 'Різьблення + інші, бюджет ~22к. Два ДН у вересні', done: false},
];

/** Habits = the recurring practice that feeds the goals. */
const HABITS_SEED: Habit[] = [
  {id: uid(), title: 'Вийти на двір без телефону', perWeek: 7, log: []},
  {id: uid(), title: 'Англійська', perWeek: 5, log: []},
  {id: uid(), title: 'Секція', perWeek: 3, log: [], startsOn: '2026-10-05'},
  {id: uid(), title: 'Щоденник думок', perWeek: 4, log: []},
  {id: uid(), title: 'Читати Юнга', perWeek: 3, log: []},
];

@Component({
  selector: 'app-trajectory',
  standalone: true,
  imports: [FormsModule, ForestComponent],
  templateUrl: './trajectory.component.html',
  styleUrl: './trajectory.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrajectoryComponent implements AfterViewInit, OnDestroy, OnInit {
  readonly label = TRAJECTORY_LABEL;
  readonly DOW = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
  private readonly MONTHS = [
    'Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень',
    'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень',
  ];
  private readonly MONTHS_GEN = [
    'січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
    'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня',
  ];

  private readonly canvasRef = viewChild<ElementRef<HTMLCanvasElement>>('leafCanvas');
  protected readonly forestRef = viewChild(ForestComponent);

  // ---- goals -----------------------------------------------------------

  readonly goals = signal<Goal[]>(this.loadGoals());
  readonly newTitle = signal('');
  readonly editingId = signal<string | null>(null);
  readonly draftTitle = signal('');

  /** goals whose start date has arrived (or have none) — these are actionable now */
  readonly activeGoals = computed(() => this.goals().filter(g => !this.isPending(g.startsOn)));
  /** goals that start later — shown dimmed at the end, excluded from progress */
  readonly pendingGoals = computed(() =>
    this.goals()
      .filter(g => this.isPending(g.startsOn))
      .sort((a, b) => (a.startsOn || '').localeCompare(b.startsOn || '')),
  );
  readonly sortedGoals = computed(() => [...this.activeGoals(), ...this.pendingGoals()]);

  readonly total = computed(() => this.activeGoals().length);
  readonly doneCount = computed(() => this.activeGoals().filter(g => g.done).length);
  readonly percent = computed(() => {
    const t = this.total();
    return t ? Math.round((this.doneCount() / t) * 100) : 0;
  });

  // ---- habits ---------------------------------------------------------

  readonly habits = signal<Habit[]>(this.loadHabits());
  readonly newHabitTitle = signal('');
  readonly editingHabitId = signal<string | null>(null);
  readonly draftHabitTitle = signal('');

  readonly activeHabits = computed(() => this.habits().filter(h => !this.isPending(h.startsOn)));
  readonly pendingHabits = computed(() =>
    this.habits()
      .filter(h => this.isPending(h.startsOn))
      .sort((a, b) => (a.startsOn || '').localeCompare(b.startsOn || '')),
  );
  readonly sortedHabits = computed(() => [...this.activeHabits(), ...this.pendingHabits()]);

  readonly habitsDoneToday = computed(() => {
    const t = this.todayIso();
    return this.activeHabits().filter(h => h.log.includes(t)).length;
  });
  readonly habitsTotal = computed(() => this.activeHabits().length);

  // ---- forest ------------------------------------------------------

  readonly flashId = signal<string | null>(null);

  /** completed goals are done, not "grown" — they show as glow motes, not trees */
  readonly doneGoalsCount = computed(() => this.goals().filter(g => g.done).length);

  /** trees = habits only: a repeatable practice that grows as you keep at it */
  readonly forestPlants = computed<ForestPlant[]>(() =>
    this.habits().map((h, i) => {
      const pending = this.isPending(h.startsOn);
      const len = Math.max(this.habitStripLen(h), 5);
      const rate = this.habitRecentCount(h) / len;
      const streakBoost = Math.min(0.3, this.habitStreak(h) * (h.perWeek >= 7 ? 0.04 : 0.08));
      const todayBump = this.habitDoneToday(h) ? 0.12 : 0;
      return {
        id: 'h:' + h.id,
        label: h.title,
        species: (['round', 'bush', 'pine', 'birch'] as const)[i % 4],
        dormant: pending,
        growth: pending ? 0 : Math.min(1, 0.14 + rate * 0.55 + streakBoost + todayBump),
      };
    }),
  );

  onForestPlant(pid: string): void {
    const [kind, id] = pid.split(/:(.+)/);
    const el = document.getElementById((kind === 'g' ? 'tjg-' : 'tjh-') + id);
    if (!el) return;
    el.scrollIntoView({block: 'center', behavior: 'smooth'});
    this.flashId.set(id);
    setTimeout(() => this.flashId.set(null), 1400);
  }

  // ---- calendar popover --------------------------------------------

  readonly calTarget = signal<{kind: 'goal' | 'habit'; id: string} | null>(null);
  readonly calField = signal<'startsOn' | 'deadline'>('startsOn');
  readonly calMonth = signal<Date>(new Date());
  readonly calPos = signal<{left: number; top: number}>({left: 0, top: 0});

  readonly calIsGoal = computed(() => this.calTarget()?.kind === 'goal');
  readonly calFieldLabel = computed(() => (this.calField() === 'deadline' ? 'Дедлайн' : 'Старт'));
  readonly calSelected = computed(() => this.calValue(this.calField()));
  readonly calMonthLabel = computed(() => {
    const m = this.calMonth();
    return `${this.MONTHS[m.getMonth()]} ${m.getFullYear()}`;
  });
  readonly calGrid = computed(() => {
    const m = this.calMonth();
    const year = m.getFullYear();
    const month = m.getMonth();
    const startDow = (new Date(year, month, 1).getDay() + 6) % 7; // Mon = 0
    const today = this.todayIso();
    const sel = this.calSelected();
    const weeks: Array<Array<{iso: string; day: number; inMonth: boolean; isToday: boolean; isSelected: boolean}>> = [];
    for (let w = 0; w < 6; w++) {
      const row = [];
      for (let d = 0; d < 7; d++) {
        const cur = new Date(year, month, 1 - startDow + w * 7 + d);
        const iso = this.isoDate(cur);
        row.push({
          iso,
          day: cur.getDate(),
          inMonth: cur.getMonth() === month,
          isToday: iso === today,
          isSelected: iso === sel,
        });
      }
      weeks.push(row);
    }
    return weeks;
  });

  private readonly reducedMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** first day of the plan, normalised to local midnight */
  private readonly startDate = (() => {
    const d = new Date(TRAJECTORY_START + 'T00:00');
    const base = isNaN(d.getTime()) ? new Date() : d;
    return new Date(base.getFullYear(), base.getMonth(), base.getDate());
  })();


  /** true once the initial server hydration has settled — until then, signal
   *  writes are the load itself and must NOT be echoed back as a save */
  private syncReady = false;
  /** every goal/habit change pokes this; debounced into one PUT */
  private readonly save$ = new Subject<void>();

  constructor(
    private readonly zone: NgZone,
    private readonly hostRef: ElementRef<HTMLElement>,
    private readonly trajectorySync: TrajectorySyncService,
    private readonly destroyRef: DestroyRef,
  ) {
    // localStorage stays as the offline cache / instant paint
    effect(() => this.persist(TRAJECTORY_STORAGE_KEY, this.goals()));
    effect(() => this.persist(TRAJECTORY_HABITS_KEY, this.habits()));

    // cross-device: any change after hydration → debounced PUT to the server
    effect(() => {
      this.goals();
      this.habits();
      if (this.syncReady) this.save$.next();
    });

    this.save$
      .pipe(
        debounceTime(900),
        switchMap(() => this.trajectorySync.save(this.goals(), this.habits())),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  ngOnInit(): void {
    if (!this.trajectorySync.canSync) {
      this.syncReady = true;
      return;
    }
    this.trajectorySync
      .load()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(dto => {
        // server wins only when it actually has something; otherwise the local
        // cache is authoritative and gets pushed up on the reconcile below
        const remoteGoals = this.parseList<Goal>(dto?.goalsJson);
        const remoteHabits = this.parseList<Habit>(dto?.habitsJson);
        if (remoteGoals?.length) this.goals.set(remoteGoals.map(g => ({note: '', ...g})));
        if (remoteHabits?.length) {
          this.habits.set(
            remoteHabits.map(h => ({
              id: h.id ?? uid(),
              title: h.title ?? '',
              perWeek: Math.max(1, Math.min(7, h.perWeek || 3)),
              log: Array.isArray(h.log) ? h.log : [],
              startsOn: h.startsOn || undefined,
            })),
          );
        }
        this.syncReady = true;
        // reconcile: push the now-current lists so an empty server row catches up
        this.save$.next();
      });
  }

  private parseList<T>(json?: string): T[] | null {
    if (!json) return null;
    try {
      const parsed = JSON.parse(json);
      return Array.isArray(parsed) ? (parsed as T[]) : null;
    } catch {
      return null;
    }
  }

  private persist(key: string, value: unknown): void {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* private mode / quota — ignore */
    }
  }

  // ---- date helpers -------------------------------------------------

  private isoDate(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  private todayIso(): string {
    return this.isoDate(new Date());
  }
  private mondayOf(d: Date): Date {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  }
  private plural(n: number, one: string, few: string, many: string): string {
    const m10 = n % 10;
    const m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
    return many;
  }

  // ---- goal list --------------------------------------------------------

  private loadGoals(): Goal[] {
    const saved = this.read<Goal[]>(TRAJECTORY_STORAGE_KEY);
    return saved ? saved.map(g => ({note: '', ...g})) : GOALS_SEED.map(g => ({...g}));
  }

  private read<T>(key: string): T | null {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length) return parsed as T;
      }
    } catch {
      /* fall through */
    }
    return null;
  }

  toggle(id: string, host: HTMLElement): void {
    if (this.isPending(this.goals().find(g => g.id === id)?.startsOn)) return;
    let becameDone = false;
    this.goals.update(list =>
      list.map(g => {
        if (g.id !== id) return g;
        becameDone = !g.done;
        return {...g, done: !g.done};
      }),
    );
    if (becameDone) this.celebrateGoal(host);
    else this.forestRef()?.recede();
  }

  // ---- goal-completion celebration (visual only — no sound) -----------

  readonly celebrateId = signal<string | null>(null);
  private fxLayer?: HTMLElement;
  private static readonly CONFETTI = [
    '#d9a441', '#d98324', '#b5451b', '#c9a24a', '#7a2e12', '#e8c07a', '#f2d9a0', '#8f1f2e',
  ];

  private fx(): HTMLElement {
    if (!this.fxLayer) {
      const l = document.createElement('div');
      l.className = 'tj-fx-layer';
      document.body.appendChild(l);
      this.fxLayer = l;
    }
    return this.fxLayer;
  }

  private celebrateGoal(host: HTMLElement): void {
    // card punch works with or without motion
    const li = host.closest('.tj-card') as HTMLElement | null;
    const gid = li && li.id.startsWith('tjg-') ? li.id.slice(4) : null;
    this.celebrateId.set(gid);
    setTimeout(() => this.celebrateId.set(null), 950);

    if (this.reducedMotion || typeof host.animate !== 'function') return;

    this.burst(host);
    const r = host.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const vw = innerWidth;
    const vh = innerHeight;
    const layer = this.fx();

    // 1. shock ring from the checkbox
    this.ring(layer, cx, cy);
    // 2. warm screen flash
    this.flash(layer);
    // 3. confetti from three cannons: the checkbox + both bottom corners
    this.cannon(layer, cx, cy, 32, -Math.PI / 2, 1.9, 240);
    this.cannon(layer, 8, vh - 6, 30, -Math.PI / 2.6, 0.8, 560);
    this.cannon(layer, vw - 8, vh - 6, 30, -Math.PI + Math.PI / 2.6, 0.8, 560);
    // 4. big forest reaction
    this.forestRef()?.celebrate();
  }

  private ring(layer: HTMLElement, x: number, y: number): void {
    const el = document.createElement('i');
    el.className = 'tj-fx-ring';
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    layer.appendChild(el);
    el.animate(
      [
        {transform: 'translate(-50%,-50%) scale(0.2)', opacity: 0.9},
        {transform: 'translate(-50%,-50%) scale(3.6)', opacity: 0},
      ],
      {duration: 560, easing: 'cubic-bezier(.16,.8,.3,1)'},
    ).onfinish = () => el.remove();
  }

  private flash(layer: HTMLElement): void {
    const el = document.createElement('div');
    el.className = 'tj-fx-flash';
    layer.appendChild(el);
    el.animate([{opacity: 0}, {opacity: 1, offset: 0.25}, {opacity: 0}], {duration: 460, easing: 'ease-out'}).onfinish =
      () => el.remove();
  }

  private cannon(
    layer: HTMLElement,
    ox: number,
    oy: number,
    count: number,
    baseAngle: number,
    spread: number,
    power: number,
  ): void {
    for (let i = 0; i < count; i++) {
      const bit = document.createElement('i');
      bit.className = 'tj-fx-bit';
      const kind = Math.random();
      const size = 6 + Math.random() * 7;
      const ribbon = kind > 0.82;
      const round = !ribbon && kind < 0.28;
      bit.style.left = ox + 'px';
      bit.style.top = oy + 'px';
      bit.style.width = (ribbon ? 3.5 : size) + 'px';
      bit.style.height = (ribbon ? 16 + Math.random() * 10 : round ? size : size * (0.45 + Math.random() * 0.5)) + 'px';
      bit.style.background =
        TrajectoryComponent.CONFETTI[(Math.random() * TrajectoryComponent.CONFETTI.length) | 0];
      if (round) bit.style.borderRadius = '50%';
      layer.appendChild(bit);

      const ang = baseAngle + (Math.random() - 0.5) * spread;
      const p = power * (0.55 + Math.random() * 0.9);
      const dx = Math.cos(ang) * p;
      const apex = Math.sin(ang) * p;
      const fall = vhFall();
      const spin = (Math.random() - 0.5) * 1100;
      const wob = ribbon ? 0.4 : 1;
      const dur = 1500 + Math.random() * 1300;

      bit.animate(
        [
          {transform: 'translate(-50%,-50%) rotate(0) scaleX(1)', opacity: 1},
          {
            transform: `translate(calc(-50% + ${dx * 0.65}px), calc(-50% + ${apex}px)) rotate(${spin * 0.5}deg) scaleX(${wob})`,
            opacity: 1,
            offset: 0.38,
          },
          {
            transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${apex + fall}px)) rotate(${spin}deg) scaleX(${wob})`,
            opacity: 0,
          },
        ],
        {duration: dur, easing: 'cubic-bezier(.12,.62,.28,1)'},
      ).onfinish = () => bit.remove();
    }

    function vhFall(): number {
      return innerHeight * (0.5 + Math.random() * 0.6);
    }
  }

  add(): void {
    const title = this.newTitle().trim();
    if (!title) return;
    this.goals.update(list => [...list, {id: uid(), title, note: '', done: false}]);
    this.newTitle.set('');
  }

  remove(id: string): void {
    this.goals.update(list => list.filter(g => g.id !== id));
    if (this.editingId() === id) this.editingId.set(null);
    if (this.calTarget()?.id === id) this.closeCal();
  }

  startEdit(g: Goal): void {
    this.editingId.set(g.id);
    this.draftTitle.set(g.title);
  }

  commitEdit(): void {
    const id = this.editingId();
    const title = this.draftTitle().trim();
    if (id && title) {
      this.goals.update(list => list.map(g => (g.id === id ? {...g, title} : g)));
    }
    this.editingId.set(null);
  }

  cancelEdit(): void {
    this.editingId.set(null);
  }

  setNote(id: string, note: string): void {
    this.goals.update(list => list.map(g => (g.id === id ? {...g, note} : g)));
  }

  trackById = (_: number, g: Goal) => g.id;

  // ---- start / deadline helpers ---------------------------------------

  private parseISO(s?: string): Date | null {
    if (!s) return null;
    const d = new Date(s + 'T00:00');
    return isNaN(d.getTime()) ? null : new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  private today0(): Date {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), n.getDate());
  }

  /** days until an item's start; null if no start date; ≤0 once it has begun */
  startsInDays(startsOn?: string): number | null {
    const d = this.parseISO(startsOn);
    return d ? Math.round((d.getTime() - this.today0().getTime()) / 86_400_000) : null;
  }
  isPending(startsOn?: string): boolean {
    const n = this.startsInDays(startsOn);
    return n !== null && n > 0;
  }
  startsLabel(startsOn?: string): string {
    const n = this.startsInDays(startsOn);
    const d = this.parseISO(startsOn);
    if (!d || n === null || n <= 0) return '';
    const date = `${d.getDate()} ${this.MONTHS_GEN[d.getMonth()]}`;
    const when = n === 1 ? 'завтра' : `через ${n} ${this.plural(n, 'день', 'дні', 'днів')}`;
    return `стартує ${date} · ${when}`;
  }

  // ---- deadline helpers --------------------------------------------------

  daysLeft(deadline?: string): number | null {
    if (!deadline) return null;
    const end = new Date(deadline + 'T23:59:59');
    if (isNaN(end.getTime())) return null;
    return Math.ceil((end.getTime() - Date.now()) / 86_400_000);
  }

  deadlineLabel(deadline?: string): string {
    const d = this.daysLeft(deadline);
    if (d === null) return '';
    if (d < 0) return `протерміновано на ${-d} дн.`;
    if (d === 0) return 'сьогодні останній день';
    if (d === 1) return 'лишився 1 день';
    if (d < 5) return `лишилось ${d} дні`;
    return `лишилось ${d} днів`;
  }

  // ---- calendar popover ------------------------------------------------

  openCal(kind: 'goal' | 'habit', id: string, field: 'startsOn' | 'deadline', ev: Event): void {
    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const W = 264;
    const H = 356;
    let left = Math.min(rect.right - W, innerWidth - W - 8);
    left = Math.max(8, left);
    let top = rect.bottom + 8;
    if (top + H > innerHeight - 8) top = Math.max(8, rect.top - H - 8);
    this.calPos.set({left, top});
    this.calTarget.set({kind, id});
    this.calField.set(field);
    this.calFocusMonth(this.calValue(field));
    addEventListener('scroll', this.closeCalRef, {once: true, passive: true});
    addEventListener('resize', this.closeCalRef, {once: true, passive: true});
  }

  closeCal(): void {
    this.calTarget.set(null);
    removeEventListener('scroll', this.closeCalRef);
    removeEventListener('resize', this.closeCalRef);
  }
  private closeCalRef = () => this.zone.run(() => this.closeCal());

  /** value of one date field on the currently targeted item */
  private calValue(field: 'startsOn' | 'deadline'): string {
    const t = this.calTarget();
    if (!t) return '';
    const item: {startsOn?: string; deadline?: string} | undefined =
      t.kind === 'goal' ? this.goals().find(g => g.id === t.id) : this.habits().find(h => h.id === t.id);
    return item?.[field] ?? '';
  }

  private calFocusMonth(iso: string): void {
    const base = iso ? new Date(iso + 'T00:00') : new Date();
    this.calMonth.set(new Date(base.getFullYear(), base.getMonth(), 1));
  }

  setCalField(field: 'startsOn' | 'deadline'): void {
    this.calField.set(field);
    this.calFocusMonth(this.calValue(field));
  }

  calShiftMonth(delta: number): void {
    this.calMonth.update(d => new Date(d.getFullYear(), d.getMonth() + delta, 1));
  }
  calGoToToday(): void {
    const n = new Date();
    this.calMonth.set(new Date(n.getFullYear(), n.getMonth(), 1));
  }
  pickDate(iso: string): void {
    this.commitCalDate(iso);
  }
  calClear(): void {
    this.commitCalDate('');
  }

  private commitCalDate(value: string): void {
    const t = this.calTarget();
    if (t) this.setDateField(t.kind, t.id, this.calField(), value);
    this.closeCal();
  }

  private setDateField(kind: 'goal' | 'habit', id: string, field: 'startsOn' | 'deadline', value: string): void {
    const v = value || undefined;
    if (kind === 'goal') {
      this.goals.update(list => list.map(g => (g.id === id ? {...g, [field]: v} : g)));
    } else {
      this.habits.update(list => list.map(h => (h.id === id ? {...h, startsOn: v} : h)));
    }
  }

  // ---- habits --------------------------------------------------------

  private loadHabits(): Habit[] {
    const saved = this.read<Habit[]>(TRAJECTORY_HABITS_KEY);
    if (!saved) return HABITS_SEED.map(h => ({...h, log: [...h.log]}));
    return saved.map(h => ({
      id: h.id ?? uid(),
      title: h.title ?? '',
      perWeek: Math.max(1, Math.min(7, h.perWeek || 3)),
      log: Array.isArray(h.log) ? h.log : [],
      startsOn: h.startsOn || undefined,
    }));
  }

  habitDoneToday(h: Habit): boolean {
    return h.log.includes(this.todayIso());
  }

  habitWeekCount(h: Habit): number {
    const mon = this.mondayOf(new Date());
    const a = this.isoDate(mon);
    const sun = new Date(mon);
    sun.setDate(sun.getDate() + 6);
    const b = this.isoDate(sun);
    return h.log.filter(d => d >= a && d <= b).length;
  }

  habitTarget(h: Habit): number {
    return h.perWeek >= 7 ? 7 : h.perWeek;
  }

  habitStreak(h: Habit): number {
    const set = new Set(h.log);
    if (h.perWeek >= 7) {
      let n = 0;
      const d = new Date();
      if (!set.has(this.isoDate(d))) d.setDate(d.getDate() - 1);
      while (set.has(this.isoDate(d))) {
        n++;
        d.setDate(d.getDate() - 1);
      }
      return n;
    }
    let n = 0;
    const mon = this.mondayOf(new Date());
    for (;;) {
      const a = this.isoDate(mon);
      const sun = new Date(mon);
      sun.setDate(sun.getDate() + 6);
      const b = this.isoDate(sun);
      if (h.log.filter(x => x >= a && x <= b).length >= h.perWeek) {
        n++;
        mon.setDate(mon.getDate() - 7);
      } else break;
    }
    return n;
  }

  habitStreakLabel(h: Habit): string {
    const n = this.habitStreak(h);
    if (!n) return '';
    return h.perWeek >= 7
      ? `${n} ${this.plural(n, 'день', 'дні', 'днів')}`
      : `${n} ${this.plural(n, 'тиждень', 'тижні', 'тижнів')}`;
  }

  habitFreqLabel(h: Habit): string {
    return h.perWeek >= 7 ? 'щодня' : `${h.perWeek}×/тиждень`;
  }

  /** each habit's strip starts the later of the plan start and its own start date */
  private habitStripStart(h: Habit): Date {
    const s = this.parseISO(h.startsOn);
    return s && s > this.startDate ? s : this.startDate;
  }

  habitStripLen(h: Habit): number {
    const since = Math.floor((this.today0().getTime() - this.habitStripStart(h).getTime()) / 86_400_000) + 1;
    return Math.max(1, Math.min(TRAJECTORY_STRIP_DAYS, since));
  }

  habitDays(h: Habit): Array<{iso: string; done: boolean; today: boolean; weekend: boolean}> {
    const set = new Set(h.log);
    const now = new Date();
    const out = [];
    for (let i = this.habitStripLen(h) - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const dow = d.getDay();
      out.push({iso: this.isoDate(d), done: set.has(this.isoDate(d)), today: i === 0, weekend: dow === 0 || dow === 6});
    }
    return out;
  }

  habitRecentCount(h: Habit): number {
    return this.habitDays(h).filter(d => d.done).length;
  }

  habitStripLabel(h: Habit): string {
    const n = this.habitStripLen(h);
    return `${this.habitRecentCount(h)} відміток за ${n} ${this.plural(n, 'день', 'дні', 'днів')}`;
  }

  toggleHabitToday(h: Habit, host: HTMLElement): void {
    if (this.isPending(h.startsOn)) return;
    const added = !h.log.includes(this.todayIso());
    this.setHabitDay(h.id, this.todayIso(), added);
    if (added) {
      this.burst(host);
      this.forestRef()?.stir(1);
    } else {
      this.forestRef()?.stir(0.3);
    }
  }

  toggleHabitDay(h: Habit, iso: string): void {
    if (iso > this.todayIso()) return;
    this.setHabitDay(h.id, iso, !h.log.includes(iso));
  }

  private setHabitDay(id: string, iso: string, on: boolean): void {
    this.habits.update(list =>
      list.map(h => {
        if (h.id !== id) return h;
        const has = h.log.includes(iso);
        if (on === has) return h;
        return {...h, log: on ? [...h.log, iso].sort() : h.log.filter(d => d !== iso)};
      }),
    );
  }

  cycleHabitFreq(h: Habit): void {
    const next = h.perWeek >= 7 ? 1 : h.perWeek + 1;
    this.habits.update(list => list.map(x => (x.id === h.id ? {...x, perWeek: next} : x)));
  }

  addHabit(): void {
    const title = this.newHabitTitle().trim();
    if (!title) return;
    this.habits.update(list => [...list, {id: uid(), title, perWeek: 3, log: []}]);
    this.newHabitTitle.set('');
  }

  removeHabit(id: string): void {
    this.habits.update(list => list.filter(h => h.id !== id));
    if (this.editingHabitId() === id) this.editingHabitId.set(null);
    if (this.calTarget()?.id === id) this.closeCal();
  }

  startEditHabit(h: Habit): void {
    this.editingHabitId.set(h.id);
    this.draftHabitTitle.set(h.title);
  }

  commitEditHabit(): void {
    const id = this.editingHabitId();
    const title = this.draftHabitTitle().trim();
    if (id && title) {
      this.habits.update(list => list.map(h => (h.id === id ? {...h, title} : h)));
    }
    this.editingHabitId.set(null);
  }

  cancelEditHabit(): void {
    this.editingHabitId.set(null);
  }

  trackByHabit = (_: number, h: Habit) => h.id;

  // ---- check burst (transform / opacity only) --------------------------

  private burst(host: HTMLElement): void {
    if (this.reducedMotion || typeof host.animate !== 'function') return;
    for (let i = 0; i < 7; i++) {
      const p = document.createElement('span');
      p.className = 'burst-bit';
      host.appendChild(p);
      const angle = (Math.PI * 2 * i) / 7 + Math.random() * 0.6;
      const dist = 16 + Math.random() * 18;
      p.animate(
        [
          {transform: 'translate(-50%, -50%) scale(1)', opacity: 1},
          {
            transform: `translate(calc(-50% + ${Math.cos(angle) * dist}px), calc(-50% + ${
              Math.sin(angle) * dist
            }px)) scale(0)`,
            opacity: 0,
          },
        ],
        {duration: 460 + Math.random() * 160, easing: 'cubic-bezier(.22,1,.36,1)'},
      ).onfinish = () => p.remove();
    }
  }

  // ---- pointer tilt on cards -----------------------------------------

  tilt(e: PointerEvent, card: HTMLElement): void {
    if (this.reducedMotion) return;
    const r = card.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    card.style.setProperty('--ry', `${px * 6}deg`);
    card.style.setProperty('--rx', `${-py * 6}deg`);
  }

  resetTilt(card: HTMLElement): void {
    card.style.setProperty('--ry', '0deg');
    card.style.setProperty('--rx', '0deg');
  }

  // ---- falling-leaf canvas background ---------------------------------

  private raf = 0;
  private ctx: CanvasRenderingContext2D | null = null;
  /** canvas size in CSS px — spans the whole component, not just the viewport */
  private cw = 0;
  private ch = 0;
  private ro?: ResizeObserver;
  private leaves: Array<{
    x: number;
    y: number;
    r: number;
    rot: number;
    vr: number;
    vy: number;
    sway: number;
    phase: number;
    hue: number;
    alpha: number;
    depth: number;
  }> = [];
  private pointer = {x: 0, y: 0, tx: 0, ty: 0};
  private onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    } else if (!this.raf && this.ctx) {
      this.zone.runOutsideAngular(() => (this.raf = requestAnimationFrame(this.frame)));
    }
  };
  private onPointer = (e: PointerEvent) => {
    this.pointer.tx = (e.clientX / innerWidth - 0.5) * 2;
    this.pointer.ty = (e.clientY / innerHeight - 0.5) * 2;
  };
  private onResize = () => this.size();

  ngAfterViewInit(): void {
    if (this.reducedMotion) return;
    const canvas = this.canvasRef()?.nativeElement;
    if (!canvas) return;
    this.ctx = canvas.getContext('2d');
    if (!this.ctx) return;

    this.size();
    const area = this.cw * this.ch;
    const count = Math.max(10, Math.min(56, Math.round(area / 42_000)));
    this.leaves = Array.from({length: count}, () => this.spawnLeaf(true));

    addEventListener('resize', this.onResize, {passive: true});
    addEventListener('pointermove', this.onPointer, {passive: true});
    document.addEventListener('visibilitychange', this.onVisibility);
    this.ro = new ResizeObserver(() => this.size());
    this.ro.observe(this.hostRef.nativeElement);
    this.zone.runOutsideAngular(() => (this.raf = requestAnimationFrame(this.frame)));
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.raf);
    removeEventListener('resize', this.onResize);
    removeEventListener('pointermove', this.onPointer);
    removeEventListener('scroll', this.closeCalRef);
    removeEventListener('resize', this.closeCalRef);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.ro?.disconnect();
    this.fxLayer?.remove();
  }

  private size(): void {
    const canvas = this.canvasRef()?.nativeElement;
    if (!canvas || !this.ctx) return;
    const el = this.hostRef.nativeElement;
    this.cw = el.clientWidth || innerWidth;
    this.ch = el.scrollHeight || innerHeight;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = this.cw * dpr;
    canvas.height = this.ch * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private spawnLeaf(seed = false) {
    const depth = 0.4 + Math.random() * 0.9;
    return {
      x: Math.random() * this.cw,
      y: seed ? Math.random() * this.ch : -30,
      r: (6 + Math.random() * 9) * depth,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.03,
      vy: (0.25 + Math.random() * 0.5) * depth,
      sway: 14 + Math.random() * 26,
      phase: Math.random() * Math.PI * 2,
      hue: 18 + Math.random() * 30, // rust -> amber
      alpha: 0.28 + Math.random() * 0.4,
      depth,
    };
  }

  private frame = () => {
    const ctx = this.ctx;
    if (!ctx) return;
    this.pointer.x += (this.pointer.tx - this.pointer.x) * 0.04;
    this.pointer.y += (this.pointer.ty - this.pointer.y) * 0.04;

    ctx.clearRect(0, 0, this.cw, this.ch);
    const t = performance.now() / 1000;

    for (const l of this.leaves) {
      l.y += l.vy;
      l.phase += 0.01;
      l.rot += l.vr;
      const drift = Math.sin(t * 0.6 + l.phase) * l.sway;
      const px = l.x + drift - this.pointer.x * 26 * l.depth;
      const py = l.y - this.pointer.y * 14 * l.depth;

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(l.rot);
      ctx.beginPath();
      ctx.moveTo(0, -l.r);
      ctx.quadraticCurveTo(l.r, 0, 0, l.r);
      ctx.quadraticCurveTo(-l.r, 0, 0, -l.r);
      ctx.fillStyle = `hsla(${l.hue}, 70%, 52%, ${l.alpha})`;
      ctx.fill();
      ctx.restore();

      if (l.y - l.r > this.ch) Object.assign(l, this.spawnLeaf(false));
    }
    this.raf = requestAnimationFrame(this.frame);
  };
}
