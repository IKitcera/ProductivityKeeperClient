import {ForestCritter, ForestTheme} from './forest-themes';

/**
 * A small living layer for the Forest: a water feature + critters that wander,
 * drink, forage, rest and sleep on a day/night cycle. Population tracks the
 * forest's vitality (how grown its trees are). Pure 2D canvas, no deps.
 * The host owns the rAF loop and calls tick() + draw() every frame.
 */

interface Critter {
  def: ForestCritter;
  x: number;
  y: number;
  vx: number;
  vy: number;
  face: number;
  state: 'wander' | 'toWater' | 'drink' | 'toForage' | 'eat' | 'rest' | 'flee' | 'leave';
  timer: number;
  tx: number;
  ty: number;
  thirst: number;
  hunger: number;
  energy: number;
  phase: number;
  hop: number;
  /** night-time: time until this sleeper stirs and shuffles about */
  stir: number;
  arriving?: boolean;
}

interface Ripple {
  x: number;
  y: number;
  r: number;
  max: number;
  life: number;
}

interface Firefly {
  x: number;
  y: number;
  phase: number;
  r: number;
}

const MAX_CRITTERS = 16;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export class ForestEcosystem {
  private critters: Critter[] = [];
  private ripples: Ripple[] = [];
  private fireflies: Firefly[] = [];
  private cw = 600;
  private ch = 200;
  private groundY = 170;
  private vitality = 0.3;
  private want = 3;
  private last = 0;
  private startedAt = 0;
  private saveAcc = 0;
  private rippleAcc = 0;
  private boostUntil = 0;
  private storeKey?: string;

  constructor(
    private theme: ForestTheme,
    persistKey?: string,
  ) {
    this.storeKey = persistKey ? `pk.forest.${persistKey}.eco.v1` : undefined;
    this.hydrate();
  }

  setTheme(theme: ForestTheme): void {
    this.theme = theme;
    for (const c of this.critters) {
      c.def = this.pickDef(c.def.kind) ?? this.pickDef() ?? c.def;
    }
  }

  resize(cw: number, ch: number, groundY: number): void {
    this.cw = cw;
    this.ch = ch;
    this.groundY = groundY;
  }

  setVitality(v: number): void {
    this.vitality = Math.max(0, Math.min(1, v));
  }

  /** follows the viewer's real local clock — dusk in the room, dusk in the forest */
  private get nightness(): number {
    const d = new Date();
    const h = d.getHours() + d.getMinutes() / 60;
    // 1 at ~02:00, 0 between ~09:00 and ~17:00, ramps over dawn/dusk
    if (h >= 9 && h <= 17) return 0;
    let n: number;
    if (h > 17) n = smooth(17, 21, h);
    else n = 1 - smooth(5, 9, h);
    return Math.max(0, Math.min(1, n));
  }

  // ---- simulation --------------------------------------------------

  tick(now: number): void {
    if (!this.startedAt) {
      this.startedAt = now;
      this.last = now;
    }
    let dt = now - this.last;
    this.last = now;
    if (dt > 120) dt = 120; // tab was backgrounded — don't fast-forward
    const ds = dt / 16.7;

    const night = this.nightness;
    const boosted = now < this.boostUntil;
    this.want = Math.min(MAX_CRITTERS, Math.round(2 + this.vitality * 12));
    if (night > 0.6 && !boosted) this.want = Math.max(3, Math.min(this.want, 5));

    // spawn / retire — gently, and never chase off a critter that just walked in
    if (this.critters.length < this.want && Math.random() < 0.03 * ds) this.spawn();
    else if (this.critters.length > this.want + 1 && Math.random() < 0.01 * ds) {
      const c = this.critters.find(c => c.state !== 'leave' && c.state !== 'rest' && !c.arriving);
      if (c) c.state = 'leave';
    }

    for (let i = this.critters.length - 1; i >= 0; i--) {
      const c = this.critters[i];
      if (this.step(c, dt, ds, night) === 'dead') this.critters.splice(i, 1);
    }

    // pond life — a stray ring every so often, plus critters' own splashes
    this.rippleAcc += dt;
    if (this.theme.water && this.rippleAcc > 1400 + Math.random() * 1400) {
      this.rippleAcc = 0;
      this.spawnRipple(this.waterX(), this.groundY + 4, 0.5);
    }
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.life -= dt;
      rp.r += (dt / 16.7) * 0.7;
      if (rp.life <= 0 || rp.r > rp.max) this.ripples.splice(i, 1);
    }

    // fireflies drift in after dusk (autumn's particle layer has none of its own)
    const ffWant = night > 0.35 ? Math.round(3 + night * 6) : 0;
    while (this.fireflies.length < ffWant) {
      this.fireflies.push({
        x: Math.random() * this.cw,
        y: this.groundY - 10 - Math.random() * 70,
        phase: Math.random() * 6,
        r: 1 + Math.random() * 1.6,
      });
    }
    if (this.fireflies.length > ffWant) this.fireflies.length = ffWant;
    for (const f of this.fireflies) {
      f.phase += 0.02 * ds;
      f.x += Math.sin(f.phase) * 0.3 * ds;
      f.y += Math.cos(f.phase * 0.7) * 0.2 * ds;
    }

    this.saveAcc += dt;
    if (this.saveAcc > 5000) {
      this.saveAcc = 0;
      this.save();
    }
  }

  // ---- reactions the host can trigger --------------------------

  /** a habit check-in / small win — the forest stirs */
  stir(power = 1): void {
    if (this.theme.water) this.spawnRipple(this.waterX(), this.groundY + 4, 0.8 + power * 0.6);
    let woke = 0;
    for (const c of this.critters) {
      if (c.state === 'rest' && woke < 2 && Math.random() < 0.7) {
        c.energy = Math.max(c.energy, 0.5);
        this.setState(c, 'wander', c.x + (Math.random() - 0.5) * 90, this.groundLevel(), 1200);
        woke++;
      } else if (c.state === 'wander' && Math.random() < 0.4) {
        c.timer = 0; // re-pick a target -> visible little dart
      }
    }
  }

  /** a goal completed — a proper event: big splash, everyone perks up, life arrives */
  onCelebrate(): void {
    this.boostUntil = this.last + 14000; // let the extra life linger a while
    if (this.theme.water) {
      this.spawnRipple(this.waterX(), this.groundY + 4, 2.2);
      this.spawnRipple(this.waterX() + 18, this.groundY + 5, 1.4);
    }
    for (const c of this.critters) {
      if (c.state === 'rest') {
        c.energy = 0.7;
        this.setState(c, 'wander', c.x + (Math.random() - 0.5) * 120, this.groundLevel(), 1600);
      } else if (c.state === 'wander') c.timer = 0;
    }
    const extra = this.critters.length < MAX_CRITTERS ? (Math.random() < 0.6 ? 2 : 1) : 0;
    for (let i = 0; i < extra; i++) this.arrive();
  }

  /** something was un-completed — life steps back */
  onUndo(): void {
    this.boostUntil = 0;
    if (this.theme.water) this.spawnRipple(this.waterX(), this.groundY + 4, 0.6);
    // send the most active critter off; the rest freeze for a beat
    const active = this.critters
      .filter(c => c.state !== 'leave' && !c.arriving)
      .sort((a, b) => Math.hypot(b.vx, b.vy) - Math.hypot(a.vx, a.vy))[0];
    if (active) active.state = 'leave';
    for (const c of this.critters) {
      if (c.state === 'wander') {
        c.vx *= 0.2;
        c.vy *= 0.2;
        c.timer = 400 + Math.random() * 500;
      }
    }
  }

  /** a fresh critter walks in from the edge */
  arrive(kind?: string): void {
    let def = this.pickDef(kind);
    if (def?.flying && this.nightness > 0.6) def = this.theme.critters?.find(d => !d.flying) ?? def;
    if (!def) return;
    const fromLeft = Math.random() < 0.5;
    const c = this.makeCritter(def, fromLeft ? -14 : this.cw + 14, def.flying ? this.airLevel() : this.groundLevel());
    c.arriving = true;
    c.energy = 0.9;
    c.tx = 40 + Math.random() * (this.cw - 80);
    c.ty = c.y;
    this.critters.push(c);
  }

  private spawnRipple(x: number, y: number, power: number): void {
    if (this.ripples.length > 14) return;
    this.ripples.push({x, y, r: 2, max: 8 + power * 22, life: 700 + power * 500});
  }

  private step(c: Critter, dt: number, ds: number, night: number): 'ok' | 'dead' {
    // a resting critter should never be stranded off-screen (e.g. restored from storage)
    if (c.state === 'rest' && (c.x < 10 || c.x > this.cw - 10)) {
      c.x = 24 + Math.random() * (this.cw - 48);
      c.tx = c.x;
    }
    const moving = c.state !== 'rest' && c.state !== 'drink' && c.state !== 'eat';
    c.thirst = Math.min(1.4, c.thirst + dt * 0.00003);
    c.hunger = Math.min(1.4, c.hunger + dt * 0.000022);
    if (moving) c.energy = Math.max(0, c.energy - dt * 0.000016);

    // night — most ground critters bed down, but they still shuffle in their sleep;
    // one or two stay up. flyers head off.
    const onScreen = c.x > 12 && c.x < this.cw - 12;
    if (night > 0.62 && c.state !== 'leave' && !c.arriving) {
      if (c.def.flying) {
        c.state = 'leave';
      } else if (c.state === 'rest') {
        c.stir -= dt;
        if (c.stir <= 0) {
          c.stir = 5000 + Math.random() * 9000;
          this.setState(c, 'wander', c.x + (Math.random() - 0.5) * 70, this.groundLevel(), 900 + Math.random() * 1400);
        }
      } else if (onScreen && c.energy > 0.35 && this.sleepers() < Math.max(1, this.critters.length - 1)) {
        // let it settle only after it has drifted somewhere
        if (this.arrived(c) || Math.random() < 0.01) {
          c.state = 'rest';
          c.tx = c.x;
          c.ty = c.y;
        }
      }
    }

    switch (c.state) {
      case 'wander': {
        if (this.arrived(c) || c.timer <= 0) {
          if (c.thirst > 0.78 && this.theme.water) this.setState(c, 'toWater', this.waterX(), this.groundY + 2);
          else if (c.hunger > 0.78) this.setState(c, 'toForage', 20 + Math.random() * (this.cw - 40), this.groundLevel());
          else if (c.energy < 0.18) this.setState(c, 'rest', c.x, c.y);
          else {
            const tx = Math.max(16, Math.min(this.cw - 16, c.x + (Math.random() - 0.5) * this.cw * 0.5));
            this.setState(c, 'wander', tx, c.def.flying ? this.airLevel() : this.groundLevel());
            c.timer = 900 + Math.random() * 2400;
            if (!c.def.flying && Math.random() < 0.3) {
              c.tx = c.x;
              c.timer = 500 + Math.random() * 1500;
            }
          }
        }
        break;
      }
      case 'toWater':
        if (this.arrived(c)) {
          this.setState(c, 'drink', c.x, c.y, 1300);
          this.spawnRipple(c.x, this.groundY + 4, 0.7);
        }
        break;
      case 'drink':
        c.timer -= dt;
        if (Math.random() < 0.02) this.spawnRipple(c.x + (Math.random() - 0.5) * 12, this.groundY + 4, 0.3);
        if (c.timer <= 0) {
          c.thirst = 0;
          this.setState(c, 'wander', c.x, c.y, 0);
        }
        break;
      case 'toForage':
        if (this.arrived(c)) this.setState(c, 'eat', c.x, c.y, 1600);
        break;
      case 'eat':
        c.timer -= dt;
        if (c.timer <= 0) {
          c.hunger = 0;
          this.setState(c, 'wander', c.x, c.y, 0);
        }
        break;
      case 'rest':
        c.energy = Math.min(1, c.energy + dt * 0.00016);
        if (c.energy > 0.85 && night < 0.4) this.setState(c, 'wander', c.x, c.y, 0);
        break;
      case 'flee':
        c.timer -= dt;
        if (c.timer <= 0) this.setState(c, 'wander', c.x, c.y, 0);
        break;
      case 'leave':
        c.tx = c.x < this.cw / 2 ? -30 : this.cw + 30;
        c.ty = c.def.flying ? this.airLevel() : this.groundLevel();
        if (c.x < -24 || c.x > this.cw + 24) return 'dead';
        break;
    }

    // steering
    const rest = c.state === 'rest' || c.state === 'drink' || c.state === 'eat';
    let sp = c.def.speed;
    if (c.state === 'flee') sp *= 2.1;
    else if (c.state === 'leave') sp *= 1.4;
    if (rest) {
      c.vx = lerp(c.vx, 0, 0.2);
      c.vy = lerp(c.vy, 0, 0.2);
    } else {
      const dx = c.tx - c.x;
      const dy = c.ty - c.y;
      const d = Math.hypot(dx, dy) || 1;
      c.vx = lerp(c.vx, (dx / d) * sp, 0.09);
      c.vy = lerp(c.vy, (dy / d) * sp, 0.09);
    }
    c.x += c.vx * ds;
    c.y += c.vy * ds;
    if (Math.abs(c.vx) > 0.05) c.face = c.vx >= 0 ? 1 : -1;
    if (c.arriving && c.x > 6 && c.x < this.cw - 6 && this.arrived(c)) c.arriving = false;

    c.timer -= c.state === 'wander' ? dt : 0;
    c.phase += (0.14 + Math.hypot(c.vx, c.vy) * 0.12) * ds;

    const wantHop = !c.def.flying && !rest && Math.hypot(c.vx, c.vy) > 0.15;
    c.hop = lerp(c.hop, wantHop ? Math.abs(Math.sin(c.phase * 1.6)) * c.def.h * 0.32 : 0, 0.25);
    return 'ok';
  }

  /** call when the pointer moves over the forest — critters scatter */
  scare(px: number, py: number): void {
    for (const c of this.critters) {
      if (c.state === 'leave') continue;
      const d = Math.hypot(px - c.x, py - c.y);
      if (d < 66) {
        const a = Math.atan2(c.y - py, c.x - px);
        this.setState(c, 'flee', c.x + Math.cos(a) * 140, c.y + Math.sin(a) * 60, 700 + Math.random() * 500);
      }
    }
  }

  private setState(c: Critter, s: Critter['state'], tx: number, ty: number, timer = 0): void {
    c.state = s;
    c.tx = tx;
    c.ty = ty;
    if (timer) c.timer = timer;
  }
  private arrived(c: Critter): boolean {
    return Math.hypot(c.tx - c.x, c.ty - c.y) < 6;
  }
  private sleepers(): number {
    return this.critters.reduce((n, c) => n + (c.state === 'rest' ? 1 : 0), 0);
  }
  private groundLevel(): number {
    return this.groundY + 1 + Math.random() * 6;
  }
  private airLevel(): number {
    return this.groundY - 42 - Math.random() * 52;
  }
  private waterX(): number {
    return ((this.theme.water?.x ?? 400) / 800) * this.cw + (Math.random() - 0.5) * 30;
  }

  private pickDef(kind?: string): ForestCritter | undefined {
    const list = this.theme.critters ?? [];
    if (!list.length) return undefined;
    if (kind) return list.find(d => d.kind === kind) ?? list[0];
    const total = list.reduce((s, d) => s + d.weight, 0);
    let r = Math.random() * total;
    for (const d of list) if ((r -= d.weight) <= 0) return d;
    return list[0];
  }

  private makeCritter(def: ForestCritter, x: number, y: number): Critter {
    return {
      def,
      x,
      y,
      vx: 0,
      vy: 0,
      face: x < this.cw / 2 ? 1 : -1,
      state: 'wander',
      timer: 0,
      tx: x,
      ty: y,
      thirst: Math.random() * 0.4,
      hunger: Math.random() * 0.4,
      energy: 0.5 + Math.random() * 0.4,
      phase: Math.random() * 6,
      hop: 0,
      stir: 3000 + Math.random() * 6000,
    };
  }

  private spawn(): void {
    const def = this.pickDef();
    if (!def) return;
    if (this.nightness > 0.5 && !def.flying) {
      // it was already here, asleep — drop it in view rather than at the edge
      const c = this.makeCritter(def, 24 + Math.random() * (this.cw - 48), this.groundLevel());
      c.state = 'rest';
      c.energy = 0.5;
      this.critters.push(c);
      return;
    }
    const x = Math.random() < 0.5 ? -14 : this.cw + 14;
    const y = def.flying ? this.airLevel() : this.groundLevel();
    this.critters.push(this.makeCritter(def, x, y));
  }

  // ---- rendering --------------------------------------------------

  /** water + critters — draw before the host's particle layer */
  draw(ctx: CanvasRenderingContext2D): void {
    this.drawWater(ctx);
    this.drawRipples(ctx);
    const order = [...this.critters].sort((a, b) => a.y - b.y);
    for (const c of order) this.drawCritter(ctx, c);
    this.drawFireflies(ctx);
  }

  private drawRipples(ctx: CanvasRenderingContext2D): void {
    const w = this.theme.water;
    if (!w || !this.ripples.length) return;
    ctx.save();
    ctx.strokeStyle = w.shine;
    for (const rp of this.ripples) {
      const k = Math.max(0, rp.life / (700 + rp.max * 20));
      ctx.globalAlpha = Math.min(0.6, k * 0.7);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(rp.x, rp.y, rp.r, rp.r * 0.32, 0, 0, 7);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawFireflies(ctx: CanvasRenderingContext2D): void {
    if (!this.fireflies.length) return;
    ctx.save();
    const c = this.theme.glow || this.theme.seed || '#e8c07a';
    ctx.fillStyle = c;
    ctx.shadowColor = c;
    ctx.shadowBlur = 10;
    for (const f of this.fireflies) {
      ctx.globalAlpha = 0.3 + 0.45 * (0.5 + 0.5 * Math.sin(f.phase * 2));
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, 7);
      ctx.fill();
    }
    ctx.restore();
  }

  /** day/night wash — draw last, over everything */
  drawNight(ctx: CanvasRenderingContext2D): void {
    const n = this.nightness;
    if (n <= 0.02) return;
    ctx.save();
    ctx.globalAlpha = n * 0.42; // gentle dusk wash, never a blackout
    ctx.fillStyle = this.theme.night;
    ctx.fillRect(0, 0, this.cw, this.ch);
    ctx.restore();
  }

  private drawWater(ctx: CanvasRenderingContext2D): void {
    const w = this.theme.water;
    if (!w) return;
    const cx = (w.x / 800) * this.cw;
    const y = this.groundY + 4;
    const t = this.last * 0.001;
    const glow = this.theme.glow;
    ctx.save();
    if (glow) {
      ctx.shadowColor = glow;
      ctx.shadowBlur = 12;
    }
    if (w.kind === 'stream') {
      const half = Math.min(this.cw * 0.26, 150);
      ctx.beginPath();
      ctx.moveTo(cx - half, y);
      for (let i = 0; i <= 20; i++) {
        const px = cx - half + (i / 20) * half * 2;
        ctx.lineTo(px, y + Math.sin(t * 1.4 + i * 0.6) * 2.2);
      }
      ctx.lineTo(cx + half, y + 12);
      ctx.lineTo(cx - half, y + 12);
      ctx.closePath();
      ctx.fillStyle = w.fill;
      ctx.globalAlpha = 0.85;
      ctx.fill();
      ctx.globalAlpha = 0.5;
      ctx.strokeStyle = w.shine;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let i = 0; i <= 20; i++) {
        const px = cx - half + (i / 20) * half * 2;
        const yy = y + 3 + Math.sin(t * 1.8 + i * 0.7) * 1.6;
        i ? ctx.lineTo(px, yy) : ctx.moveTo(px, yy);
      }
      ctx.stroke();
    } else {
      const rx = Math.max(44, Math.min(92, this.cw * 0.13));
      const ry = rx * 0.18;
      ctx.fillStyle = w.fill;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.ellipse(cx, y, rx, ry, 0, 0, 7);
      ctx.fill();
      // drifting surface shine — three offset arcs so it always reads as moving
      ctx.strokeStyle = w.shine;
      ctx.lineWidth = 1.3;
      const shine = 0.32 + 0.22 * (1 - this.nightness); // moonlit floor at night
      for (let k = 0; k < 3; k++) {
        ctx.globalAlpha = shine * (1 - k * 0.28);
        const off = Math.sin(t * (1.1 + k * 0.4) + k) * rx * (0.22 + k * 0.06);
        ctx.beginPath();
        ctx.ellipse(cx + off, y - ry * 0.15 + k * ry * 0.35, rx * (0.5 - k * 0.12), ry * (0.5 - k * 0.1), 0, 0, 7);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawCritter(ctx: CanvasRenderingContext2D, c: Critter): void {
    const d = c.def;
    ctx.save();
    ctx.translate(c.x, c.y - c.hop);
    ctx.scale(c.face, 1);
    if (this.theme.glow) {
      ctx.shadowColor = d.color;
      ctx.shadowBlur = 7;
    }
    const rest = c.state === 'rest';

    if (d.flying) {
      const flap = Math.sin(c.phase) * 0.9;
      ctx.strokeStyle = d.accent;
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(-d.w * 0.6, -d.h - flap * d.h, -d.w, flap * 2);
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(d.w * 0.6, -d.h + flap * d.h, d.w, -flap * 2);
      ctx.stroke();
      ctx.fillStyle = d.color;
      ctx.beginPath();
      ctx.ellipse(0, 0, d.w * 0.32, d.h * 0.5, 0, 0, 7);
      ctx.fill();
      ctx.restore();
      return;
    }

    // legs
    if (!rest) {
      ctx.strokeStyle = d.accent;
      ctx.lineWidth = 1.3;
      ctx.lineCap = 'round';
      for (const s of [-1, 1]) {
        const stride = Math.sin(c.phase * 1.6 + (s > 0 ? Math.PI : 0)) * 2.4;
        ctx.beginPath();
        ctx.moveTo(s * d.w * 0.24, d.h * 0.28);
        ctx.lineTo(s * d.w * 0.24 + stride, d.h * 0.52);
        ctx.stroke();
      }
    }
    // body
    ctx.fillStyle = d.color;
    ctx.beginPath();
    ctx.ellipse(0, rest ? d.h * 0.12 : -d.h * 0.08, d.w * 0.5, d.h * (rest ? 0.34 : 0.42), 0, 0, 7);
    ctx.fill();
    // head
    const hx = d.w * 0.42;
    const hy = rest ? -d.h * 0.12 : -d.h * 0.34;
    ctx.beginPath();
    ctx.ellipse(hx, hy, d.h * 0.3, d.h * 0.3, 0, 0, 7);
    ctx.fill();

    ctx.strokeStyle = d.accent;
    ctx.lineWidth = 1.3;
    if (d.kind === 'rabbit') {
      ctx.beginPath();
      ctx.moveTo(hx - 1, hy - d.h * 0.2);
      ctx.lineTo(hx - 1.5, hy - d.h * 0.95);
      ctx.moveTo(hx + 2, hy - d.h * 0.2);
      ctx.lineTo(hx + 3, hy - d.h * 0.9);
      ctx.stroke();
    } else if (d.kind === 'deer') {
      ctx.beginPath();
      ctx.moveTo(hx, hy - d.h * 0.2);
      ctx.lineTo(hx + 1, hy - d.h * 0.9);
      ctx.moveTo(hx + 1, hy - d.h * 0.6);
      ctx.lineTo(hx + 4, hy - d.h * 0.8);
      ctx.moveTo(hx - 2, hy - d.h * 0.2);
      ctx.lineTo(hx - 3, hy - d.h * 0.8);
      ctx.stroke();
      ctx.fillStyle = d.color;
      ctx.beginPath();
      ctx.ellipse(-d.w * 0.48, -d.h * 0.1, d.h * 0.14, d.h * 0.14, 0, 0, 7);
      ctx.fill();
    } else {
      // sprite / glowbug — a bright core with a soft halo
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = d.accent;
      ctx.beginPath();
      ctx.ellipse(0, -d.h * 0.05, d.w * 0.7, d.h * 0.7, 0, 0, 7);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = d.accent;
      ctx.beginPath();
      ctx.ellipse(0, -d.h * 0.05, d.w * 0.22, d.h * 0.22, 0, 0, 7);
      ctx.fill();
    }
    ctx.restore();
  }

  // ---- persistence ----------------------------------------------

  save(): void {
    if (!this.storeKey) return;
    try {
      localStorage.setItem(
        this.storeKey,
        JSON.stringify({
          c: this.critters.slice(0, MAX_CRITTERS).map(c => ({k: c.def.kind, x: Math.round(c.x), y: Math.round(c.y)})),
        }),
      );
    } catch {
      /* ignore */
    }
  }

  private hydrate(): void {
    if (!this.storeKey) return;
    try {
      const raw = localStorage.getItem(this.storeKey);
      if (!raw) return;
      const obj = JSON.parse(raw) as {c?: Array<{k: string; x: number; y: number}>};
      for (const s of obj.c ?? []) {
        const def = this.pickDef(s.k);
        if (def) this.critters.push(this.makeCritter(def, s.x, s.y));
      }
    } catch {
      /* ignore */
    }
  }
}
