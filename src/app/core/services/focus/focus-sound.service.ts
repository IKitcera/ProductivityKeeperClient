import {Injectable, signal} from '@angular/core';

type Note = [freq: number, startSec: number, lengthSec: number];

/**
 * Generated sounds (no audio files): a soft double beep as the warning,
 * a three-note chime on the switch — rising into work, falling into rest.
 *
 * Browsers keep audio locked until the page gets a click; `locked` tells the UI
 * to ask for one after a reload.
 */
@Injectable({providedIn: 'root'})
export class FocusSoundService {
  readonly locked = signal(true);
  volume = 0.6;

  private ctx: AudioContext | null = null;

  constructor() {
    // any click on the page unlocks audio
    const unlock = () => this.unlock();
    window.addEventListener('pointerdown', unlock, {capture: true});
    window.addEventListener('keydown', unlock, {capture: true});
  }

  unlock(): void {
    try {
      this.ctx ??= new AudioContext();
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().then(() => this.locked.set(this.ctx?.state !== 'running'));
      } else {
        this.locked.set(this.ctx.state !== 'running');
      }
    } catch {
      this.locked.set(true);
    }
  }

  warning(): void {
    this.play([[880, 0, 0.18], [880, 0.32, 0.18]], 'sine');
  }

  switch(intoRest: boolean): void {
    const notes: Note[] = intoRest
      ? [[784, 0, 0.35], [659, 0.22, 0.35], [523, 0.44, 0.6]]
      : [[523, 0, 0.35], [659, 0.22, 0.35], [784, 0.44, 0.6]];
    this.play(notes, 'triangle');
  }

  private play(notes: Note[], type: OscillatorType): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || this.volume <= 0) return;
    const now = ctx.currentTime + 0.02;
    for (const [freq, start, len] of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      const t = now + start;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, this.volume * 0.5), t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + len);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + len + 0.05);
    }
  }
}
