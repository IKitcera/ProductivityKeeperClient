import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import {
  ForestParticleKind,
  ForestStructure,
  ForestStructureKind,
  ForestTheme,
  ForestThemeName,
  resolveForestTheme,
} from './forest-themes';
import {ForestEcosystem} from './forest-ecosystem';

export type ForestSpecies = 'pine' | 'round' | 'birch' | 'bush';

export interface ForestPlant {
  id: string;
  /** 0..1 — 0 = bare seed, 1 = fully grown */
  growth: number;
  /** visual variety; auto-picked from the id when omitted */
  species?: ForestSpecies;
  /** shown as title / read by screen readers */
  label?: string;
  /** render a dormant seed regardless of growth (e.g. "starts later") */
  dormant?: boolean;
}

interface TreeVm {
  id: string;
  label: string;
  species: ForestSpecies;
  growth: number;
  dormant: boolean;
  x: number;
  scale: number;
  back: boolean;
  sizeMul: number;
  swayDur: number;
  swayDelay: number;
  enterDelay: number;
}

interface StructureVm {
  kind: ForestStructureKind;
  label: string;
  x: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  rot: number;
  vr: number;
  color: string;
  kind: ForestParticleKind;
  life: number;
  maxLife: number;
  phase: number;
  transient: boolean;
  /** persistent celebration mote (one per completed one-time thing) */
  mote?: boolean;
}

const VIEW_W = 800;
const GROUND_Y = 188;
const SPECIES: ForestSpecies[] = ['pine', 'round', 'birch', 'bush'];
/** camp anchor — inside the band that never crops under `slice`, clear of the tree PAD start */
const INFRA_X = 210;
const INFRA_OFFSETS = [-46, -26, -7, 13, 32, 50];

@Component({
  selector: 'app-forest',
  standalone: true,
  templateUrl: './forest.component.html',
  styleUrl: './forest.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ForestComponent implements OnChanges, AfterViewInit, OnDestroy {
  @Input() plants: ForestPlant[] = [];
  @Input() theme: ForestThemeName | Partial<ForestTheme> = 'autumn';
  @Input() caption = '';
  /** rendered height in px */
  @Input() height = 220;
  /** number of glowing celebration motes — e.g. one-time things that are done */
  @Input() glowCount = 0;
  /**
   * one-time completions don't grow a tree (nothing repeats), so instead they
   * build a little camp, piece by piece — cumulative count of one-time things done.
   */
  @Input() infraCount = 0;
  /** run the living ecosystem (pond + critters + day/night) */
  @Input() ecosystem = true;
  /** localStorage namespace so the ecosystem picks up where it left off */
  @Input() persistKey?: string;

  @Output() plantClick = new EventEmitter<string>();

  @ViewChild('fx') private canvasRef?: ElementRef<HTMLCanvasElement>;

  protected readonly VIEW_W = VIEW_W;
  protected readonly GROUND_Y = GROUND_Y;
  protected themeObj: ForestTheme = resolveForestTheme('autumn');
  protected trees: TreeVm[] = [];
  protected hostVars: Record<string, string> = {};
  /** ids of trees that just gained growth — drives the one-shot "pop" */
  protected grew = new Set<string>();
  /** ids of trees that just lost growth — drives the one-shot "droop" */
  protected shrank = new Set<string>();
  /** brief dim/wilt when something is un-completed */
  protected receding = false;
  /** the camp's unlocked stages, in build order */
  protected structuresVm: StructureVm[] = [];
  /** kinds that were *just* built — drives the one-shot construction pop */
  protected justBuilt = new Set<ForestStructureKind>();

  private prevGrowth = new Map<string, number>();
  private pendingBursts: Array<{x: number; y: number; power: number}> = [];
  private glowTarget = 0;
  private clearGrewTimer = 0;
  private prevInfraCount = 0;
  private clearBuiltTimer = 0;
  private infraHighWater = 0;
  private infraHydrated = false;
  private eco?: ForestEcosystem;

  private readonly reducedMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(
    private readonly zone: NgZone,
    private readonly hostRef: ElementRef<HTMLElement>,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  // ---- inputs ---------------------------------------------------------

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['theme']) {
      this.themeObj = resolveForestTheme(this.theme);
      this.hostVars = this.buildVars(this.themeObj);
      this.retint();
      this.eco?.setTheme(this.themeObj);
      if (changes['infraCount'] === undefined) this.rebuildStructures(true);
    }
    if (changes['plants']) this.rebuild();
    if (changes['glowCount']) {
      const c = changes['glowCount'];
      this.glowTarget = Math.max(0, Math.min(16, this.glowCount || 0));
      // on first bind the motes just fill in silently (history, not a fresh win) —
      // only a live increase after that earns the celebration burst
      if (!c.firstChange && (this.glowCount || 0) > (c.previousValue ?? 0)) {
        this.pendingBursts.push({x: VIEW_W / 2 + (Math.random() - 0.5) * 240, y: 66, power: 1.1});
      }
    }
    if (changes['infraCount']) this.rebuildStructures(changes['infraCount'].firstChange);
  }

  /**
   * rebuild the camp for the current infraCount; animates newly-unlocked stages
   * unless `first`. The camp is a permanent record, not a live tally — undoing a
   * completion (unchecking a task) must not demolish what was already built, so
   * this tracks a persisted high-water mark rather than the raw input.
   */
  private rebuildStructures(first: boolean): void {
    if (!this.infraHydrated) {
      this.infraHydrated = true;
      this.infraHighWater = this.readInfraHighWater();
    }
    const defs = this.themeObj.structures ?? [];
    const raw = this.infraCount || 0;
    if (raw > this.infraHighWater) {
      this.infraHighWater = raw;
      this.writeInfraHighWater(raw);
    }
    const count = this.infraHighWater;
    const unlocked = defs.filter(d => d.at <= count).sort((a, b) => a.at - b.at);

    this.structuresVm = unlocked.map((d, i) => ({
      kind: d.kind,
      label: d.label,
      x: INFRA_X + (INFRA_OFFSETS[i] ?? (i - unlocked.length / 2) * 20),
    }));

    if (!first) {
      const justUnlocked = defs.filter(d => d.at <= count && d.at > this.prevInfraCount);
      if (justUnlocked.length) {
        this.justBuilt = new Set(justUnlocked.map(d => d.kind));
        for (const d of justUnlocked) {
          const vm = this.structuresVm.find(s => s.kind === d.kind);
          if (vm) this.pendingBursts.push({x: vm.x, y: GROUND_Y - 16, power: 0.6});
        }
        clearTimeout(this.clearBuiltTimer);
        this.clearBuiltTimer = window.setTimeout(() => {
          this.justBuilt = new Set();
          this.cdr.markForCheck();
        }, 620);
      }
    }
    this.prevInfraCount = count;
  }

  private get infraStoreKey(): string | null {
    return this.persistKey ? `pk.forest.${this.persistKey}.infra.v1` : null;
  }
  private readInfraHighWater(): number {
    const key = this.infraStoreKey;
    if (!key) return 0;
    try {
      const n = Number(localStorage.getItem(key));
      return Number.isFinite(n) && n > 0 ? n : 0;
    } catch {
      return 0;
    }
  }
  private writeInfraHighWater(n: number): void {
    const key = this.infraStoreKey;
    if (!key) return;
    try {
      localStorage.setItem(key, String(n));
    } catch {
      /* private mode / quota — ignore */
    }
  }

  private buildVars(t: ForestTheme): Record<string, string> {
    return {
      '--fr-sky-a': t.sky[0],
      '--fr-sky-b': t.sky[1],
      '--fr-ridge-back': t.ridgeBack,
      '--fr-ridge-front': t.ridgeFront,
      '--fr-ground': t.ground,
      '--fr-ground-edge': t.groundEdge,
      '--fr-trunk': t.trunk,
      '--fr-young': t.foliageYoung,
      '--fr-mature': t.foliageMature,
      '--fr-seed': t.seed,
      '--fr-glow': t.glow || 'transparent',
      '--fr-glow-blur': t.glow ? '1' : '0',
      '--fr-haze': t.haze,
    };
  }

  private rebuild(): void {
    const list = this.plants ?? [];
    const n = Math.max(list.length, 1);
    // keep trees inside the horizontal band that never gets cropped by `slice`
    const PAD = 130;
    const span = VIEW_W - PAD * 2;
    const slot = span / (n + 1);
    const sizeMul = n > 15 ? 0.82 : n > 9 ? 1 : 1.25;

    this.trees = list.map((p, i): TreeVm => {
      const back = i % 2 === 1 && n > 3;
      const hash = this.hash(p.id);
      const jitter = ((hash % 100) / 100 - 0.5) * slot * 0.45;
      const growth = this.clamp01(p.growth);
      return {
        id: p.id,
        label: p.label ?? '',
        species: p.species ?? SPECIES[hash % SPECIES.length],
        growth,
        dormant: !!p.dormant || growth < 0.06,
        x: PAD + slot * (i + 1) + jitter,
        scale: back ? 0.78 : 1,
        back,
        sizeMul,
        swayDur: 2.8 + (hash % 17) / 10,
        swayDelay: -((hash % 40) / 10),
        enterDelay: i * 60,
      };
    });

    // paint the back row first so the front row overlaps it
    this.trees.sort((a, b) => Number(b.back) - Number(a.back));

    // forest vitality (avg growth of living trees) drives the ecosystem's population
    const live = this.trees.filter(t => !t.dormant);
    this.eco?.setVitality(live.length ? live.reduce((s, t) => s + t.growth, 0) / live.length : 0);

    // react to any tree whose growth just changed — pop up on a gain, droop on a loss
    this.grew.clear();
    this.shrank.clear();
    for (const p of list) {
      const before = this.prevGrowth.get(p.id);
      const now = this.clamp01(p.growth);
      const t = this.trees.find(tr => tr.id === p.id);
      if (before !== undefined && now > before + 0.012) {
        this.grew.add(p.id);
        if (t) {
          const power = now >= 0.999 ? 1.3 : 0.5 + (now - before) * 1.7;
          this.pendingBursts.push({x: t.x, y: GROUND_Y - 64 * t.scale * t.sizeMul * (0.4 + now), power});
        }
      } else if (before !== undefined && now < before - 0.012) {
        this.shrank.add(p.id);
      }
      this.prevGrowth.set(p.id, now);
    }
    for (const id of [...this.prevGrowth.keys()]) {
      if (!list.some(p => p.id === id)) this.prevGrowth.delete(id);
    }

    if (this.grew.size || this.shrank.size) {
      clearTimeout(this.clearGrewTimer);
      this.clearGrewTimer = window.setTimeout(() => {
        this.grew = new Set();
        this.shrank = new Set();
        this.cdr.markForCheck();
      }, 560);
    }
  }

  // ---- geometry helpers used by the template -----------------------

  /** big one-off reaction — fired by the host when something is completed */
  protected celebrating = false;
  celebrate(): void {
    // a wave of bursts across the whole tree line
    for (let i = 0; i < 5; i++) {
      this.pendingBursts.push({
        x: 120 + (i / 4) * (VIEW_W - 240) + (Math.random() - 0.5) * 60,
        y: GROUND_Y - 40 - Math.random() * 70,
        power: 0.8 + Math.random() * 0.7,
      });
    }
    // a rising sweep of embers
    const cols = this.themeObj.particle.colors;
    for (let i = 0; i < 14; i++) {
      this.particles.push({
        x: (this.cw || 600) * (0.08 + (i / 13) * 0.84),
        y: (this.ch || this.height) - 6,
        vx: (Math.random() - 0.5) * 0.5,
        vy: -(1 + Math.random() * 1.8),
        r: 1.8 + Math.random() * 2.4,
        rot: 0,
        vr: 0,
        color: cols[(Math.random() * cols.length) | 0],
        kind: 'spark',
        life: -i * 2,
        maxLife: 90 + Math.random() * 50,
        phase: 0,
        transient: true,
      });
    }
    this.eco?.onCelebrate();
    this.celebrating = true;
    this.cdr.markForCheck();
    clearTimeout(this.celebrateTimer);
    this.celebrateTimer = window.setTimeout(() => {
      this.celebrating = false;
      this.cdr.markForCheck();
    }, 800);
  }
  private celebrateTimer = 0;

  /** lighter reaction — a habit check-in, a small win */
  stir(power = 1): void {
    this.eco?.stir(power);
  }

  /** something was un-completed — the forest recedes: a dim/wilt, life steps back */
  private recedeTimer = 0;
  recede(): void {
    this.eco?.onUndo();
    this.receding = true;
    this.cdr.markForCheck();
    clearTimeout(this.recedeTimer);
    this.recedeTimer = window.setTimeout(() => {
      this.receding = false;
      this.cdr.markForCheck();
    }, 520);
  }

  protected growVar(t: TreeVm): Record<string, string> {
    return {
      '--g': String(t.growth),
      '--i': t.enterDelay + 'ms',
      '--sway': t.swayDur + 's',
      '--swd': t.swayDelay + 's',
    };
  }

  protected onTree(id: string): void {
    this.plantClick.emit(id);
  }

  private clamp01(n: number): number {
    return Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));
  }
  private hash(s: string): number {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  // ---- particle layer -------------------------------------------

  private raf = 0;
  private ctx: CanvasRenderingContext2D | null = null;
  private cw = 0;
  private ch = 0;
  private ro?: ResizeObserver;
  private particles: Particle[] = [];
  private pointer = {x: 0, y: 0, tx: 0, ty: 0};

  private onVis = () => {
    if (document.hidden) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.eco?.save();
    } else if (!this.raf && this.ctx) {
      this.zone.runOutsideAngular(() => (this.raf = requestAnimationFrame(this.frame)));
    }
  };
  private onMove = (e: PointerEvent) => {
    const r = this.hostRef.nativeElement.getBoundingClientRect();
    this.pointer.tx = ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * 2;
    this.pointer.ty = ((e.clientY - r.top) / Math.max(1, r.height) - 0.5) * 2;
    this.hostRef.nativeElement.style.setProperty('--fr-px', this.pointer.tx.toFixed(3));
    this.hostRef.nativeElement.style.setProperty('--fr-py', this.pointer.ty.toFixed(3));
    this.eco?.scare(e.clientX - r.left, e.clientY - r.top);
  };
  private onResize = () => this.size();

  ngAfterViewInit(): void {
    if (this.reducedMotion) return;
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas) return;
    this.ctx = canvas.getContext('2d');
    if (!this.ctx) return;

    if (this.ecosystem && this.themeObj.critters?.length) {
      this.eco = new ForestEcosystem(this.themeObj, this.persistKey);
    }
    this.size();
    this.seedParticles();
    const live = this.trees.filter(t => !t.dormant);
    this.eco?.setVitality(live.length ? live.reduce((s, t) => s + t.growth, 0) / live.length : 0.3);

    addEventListener('resize', this.onResize, {passive: true});
    document.addEventListener('visibilitychange', this.onVis);
    this.hostRef.nativeElement.addEventListener('pointermove', this.onMove, {passive: true});
    this.ro = new ResizeObserver(() => this.size());
    this.ro.observe(this.hostRef.nativeElement);
    this.zone.runOutsideAngular(() => (this.raf = requestAnimationFrame(this.frame)));
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.clearGrewTimer);
    removeEventListener('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVis);
    this.hostRef.nativeElement.removeEventListener('pointermove', this.onMove);
    this.ro?.disconnect();
    clearTimeout(this.recedeTimer);
    clearTimeout(this.celebrateTimer);
    clearTimeout(this.clearBuiltTimer);
    this.eco?.save();
  }

  private size(): void {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas || !this.ctx) return;
    const el = this.hostRef.nativeElement;
    this.cw = el.clientWidth || 600;
    this.ch = el.clientHeight || this.height;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = this.cw * dpr;
    canvas.height = this.ch * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // ground line in css px, matching the SVG's `xMidYMax slice` mapping
    const s = Math.max(this.cw / VIEW_W, this.ch / 220);
    this.eco?.resize(this.cw, this.ch, this.ch - (220 - GROUND_Y) * s);
  }

  private retint(): void {
    // recolour live ambient particles when the theme changes
    const cols = this.themeObj.particle.colors;
    for (const p of this.particles) if (!p.transient) p.color = cols[(Math.random() * cols.length) | 0];
  }

  private seedParticles(): void {
    const {kind, colors, density} = this.themeObj.particle;
    const count = Math.round(Math.min(70, Math.max(12, (this.cw / 26) * density)));
    this.particles = Array.from({length: count}, () => this.spawn(kind, colors, true));
  }

  private spawn(kind: ForestParticleKind, colors: string[], seeded = false): Particle {
    const color = colors[(Math.random() * colors.length) | 0];
    if (kind === 'firefly') {
      return {
        x: Math.random() * this.cw,
        y: Math.random() * this.ch,
        vx: (Math.random() - 0.5) * 0.25,
        vy: (Math.random() - 0.5) * 0.2,
        r: 1.1 + Math.random() * 1.8,
        rot: 0,
        vr: 0,
        color,
        kind,
        life: 0,
        maxLife: 0,
        phase: Math.random() * Math.PI * 2,
        transient: false,
      };
    }
    // leaf / snow / spark share a falling model
    return {
      x: Math.random() * this.cw,
      y: seeded ? Math.random() * this.ch : -20,
      vx: (Math.random() - 0.5) * 0.4,
      vy: (kind === 'spark' ? -1 : 1) * (0.3 + Math.random() * 0.7),
      r: (kind === 'snow' ? 1.5 : 4) + Math.random() * 5,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.05,
      color,
      kind,
      life: 0,
      maxLife: 0,
      phase: Math.random() * Math.PI * 2,
      transient: false,
    };
  }

  private burstAt(cssX: number, cssY: number, power = 1): void {
    const cols = this.themeObj.particle.colors;
    const count = Math.round(9 + 9 * power);
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + Math.random() * 0.5;
      const sp = (1.2 + Math.random() * 2.2) * (0.7 + power * 0.5);
      this.particles.push({
        x: cssX,
        y: cssY,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 0.6,
        r: (1.8 + Math.random() * 2.4) * (0.8 + power * 0.3),
        rot: Math.random() * 6,
        vr: (Math.random() - 0.5) * 0.3,
        color: cols[(Math.random() * cols.length) | 0],
        kind: 'spark',
        life: 0,
        maxLife: 40 + Math.random() * 26,
        phase: 0,
        transient: true,
      });
    }
  }

  private spawnMote(): Particle {
    const c = this.themeObj.seed || this.themeObj.particle.colors[0];
    return {
      x: 40 + Math.random() * (this.cw - 80),
      y: this.ch * 0.35 + Math.random() * this.ch * 0.4,
      vx: (Math.random() - 0.5) * 0.18,
      vy: -0.05 - Math.random() * 0.12,
      r: 1.8 + Math.random() * 1.6,
      rot: 0,
      vr: 0,
      color: c,
      kind: 'firefly',
      life: 0,
      maxLife: 0,
      phase: Math.random() * Math.PI * 2,
      transient: false,
      mote: true,
    };
  }

  private reconcileMotes(): void {
    const have = this.particles.reduce((n, p) => n + (p.mote ? 1 : 0), 0);
    if (have < this.glowTarget) {
      this.particles.push(this.spawnMote());
    } else if (have > this.glowTarget) {
      const i = this.particles.findIndex(p => p.mote);
      if (i >= 0) this.particles.splice(i, 1);
    }
  }

  private frame = () => {
    const ctx = this.ctx;
    if (!ctx) return;

    if (this.pendingBursts.length) {
      for (const b of this.pendingBursts) {
        this.burstAt((b.x / VIEW_W) * this.cw, (b.y / GROUND_Y) * this.ch, b.power);
      }
      this.pendingBursts = [];
    }
    this.reconcileMotes();

    this.pointer.x += (this.pointer.tx - this.pointer.x) * 0.05;
    this.pointer.y += (this.pointer.ty - this.pointer.y) * 0.05;

    ctx.clearRect(0, 0, this.cw, this.ch);
    const now = performance.now();
    const t = now / 1000;
    const glow = this.themeObj.glow;

    if (this.eco) {
      this.eco.tick(now);
      this.eco.draw(ctx);
    }


    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];

      if (p.transient) {
        p.life++;
        p.vy += 0.05;
        p.x += p.vx;
        p.y += p.vy;
        const k = 1 - p.life / p.maxLife;
        if (k <= 0) {
          this.particles.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = k;
        if (glow) {
          ctx.shadowColor = glow;
          ctx.shadowBlur = 8;
        }
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, 7);
        ctx.fill();
        ctx.restore();
        continue;
      }

      if (p.kind === 'firefly') {
        p.phase += p.mote ? 0.012 : 0.02;
        p.x += p.vx + Math.sin(t * 0.5 + p.phase) * 0.3 - this.pointer.x * 0.6;
        p.y += p.vy + Math.cos(t * 0.4 + p.phase) * 0.2 - this.pointer.y * 0.4;
        if (p.mote && p.y < this.ch * 0.18) {
          p.y = this.ch * 0.78;
          p.x = 40 + Math.random() * (this.cw - 80);
        }
        if (p.x < -10) p.x = this.cw + 10;
        if (p.x > this.cw + 10) p.x = -10;
        if (p.y < -10) p.y = this.ch + 10;
        if (p.y > this.ch + 10) p.y = -10;
        const pulse = 0.5 + 0.5 * Math.sin(t * (p.mote ? 1.4 : 2) + p.phase);
        ctx.save();
        ctx.globalAlpha = p.mote ? 0.5 + 0.45 * pulse : 0.35 + 0.5 * pulse;
        ctx.shadowColor = p.color;
        ctx.shadowBlur = p.mote ? 16 : 10;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, 7);
        ctx.fill();
        ctx.restore();
        continue;
      }

      // falling leaf / snow / rising spark
      p.rot += p.vr;
      p.x += p.vx + Math.sin(t * 0.6 + p.phase) * 0.6 - this.pointer.x * 1.4;
      p.y += p.vy;
      if (p.y - p.r > this.ch || p.y + p.r < -30) {
        Object.assign(p, this.spawn(p.kind, this.themeObj.particle.colors, false));
        continue;
      }
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = p.color;
      if (p.kind === 'snow') {
        ctx.beginPath();
        ctx.arc(0, 0, p.r * 0.5, 0, 7);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(0, -p.r);
        ctx.quadraticCurveTo(p.r, 0, 0, p.r);
        ctx.quadraticCurveTo(-p.r, 0, 0, -p.r);
        ctx.fill();
      }
      ctx.restore();
    }

    this.eco?.drawNight(ctx);
    this.raf = requestAnimationFrame(this.frame);
  };
}
