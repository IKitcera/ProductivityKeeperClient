import {Injectable, signal} from '@angular/core';

type Note = [freq: number, startSec: number, lengthSec: number];

export type SoundSlot = 'warn' | 'switch';

/** a built-in sound; `rest` (optional) is played instead when switching into rest */
interface Preset {
  name: string;
  type: OscillatorType;
  notes: Note[];
  rest?: Note[];
}

const PRESETS: Record<string, Preset> = {
  beep: {name: 'Подвійний біп', type: 'sine', notes: [[880, 0, 0.18], [880, 0.32, 0.18]]},
  triple: {name: 'Три біпи', type: 'square', notes: [[1046, 0, 0.1], [1046, 0.18, 0.1], [1046, 0.36, 0.1]]},
  chime: {
    name: 'Мелодія', type: 'triangle',
    notes: [[523, 0, 0.35], [659, 0.22, 0.35], [784, 0.44, 0.6]],
    rest: [[784, 0, 0.35], [659, 0.22, 0.35], [523, 0.44, 0.6]],
  },
  bell: {name: 'Дзвіночок', type: 'sine', notes: [[1318, 0, 1.4], [2637, 0, 0.6], [1975, 0.02, 0.9]]},
  gong: {name: 'Гонг', type: 'sine', notes: [[196, 0, 2.2], [392, 0, 1.6], [293, 0.01, 1.8]]},
  alarm: {
    name: 'Будильник', type: 'square',
    notes: [[2000, 0, 0.07], [2000, 0.12, 0.07], [2000, 0.24, 0.07], [2000, 0.36, 0.07],
      [2000, 0.7, 0.07], [2000, 0.82, 0.07], [2000, 0.94, 0.07], [2000, 1.06, 0.07]],
  },
  soft: {name: 'Тихий тон', type: 'sine', notes: [[660, 0, 0.7]]},
  marimba: {
    name: 'Маримба', type: 'sine',
    notes: [[587, 0, 0.25], [880, 0.15, 0.25], [1174, 0.3, 0.5]],
    rest: [[1174, 0, 0.25], [880, 0.15, 0.25], [587, 0.3, 0.5]],
  },
};

export const SOUND_CUSTOM = 'custom';
export const SOUND_NONE = 'none';
export const SOUND_OPTIONS: { id: string, name: string }[] = [
  ...Object.entries(PRESETS).map(([id, p]) => ({id, name: p.name})),
  {id: SOUND_CUSTOM, name: 'Свій файл…'},
  {id: SOUND_NONE, name: 'Без звуку'},
];
export const DEFAULT_SOUNDS: Record<SoundSlot, string> = {warn: 'beep', switch: 'chime'};

/** custom files stay on this device (they are too big to sync with the routine) */
const CUSTOM_KEY = (slot: SoundSlot) => `pk.focus.sound.${slot}.v1`;
const MAX_FILE_BYTES = 1_500_000;

/**
 * Sounds for the warning and the switch: built-in generated tones or a file the
 * user picked (kept in localStorage as a data URL).
 *
 * Browsers keep audio locked until the page gets a click; `locked` tells the UI
 * to ask for one after a reload.
 */
@Injectable({providedIn: 'root'})
export class FocusSoundService {
  readonly locked = signal(true);
  /** file names of the custom sounds on this device */
  readonly customNames = signal<Record<SoundSlot, string | null>>({
    warn: readName('warn'),
    switch: readName('switch'),
  });
  volume = 0.6;
  sounds: Record<SoundSlot, string> = {...DEFAULT_SOUNDS};

  private ctx: AudioContext | null = null;
  private buffers: Partial<Record<SoundSlot, AudioBuffer>> = {};

  constructor() {
    // any click on the page unlocks audio
    const unlock = () => this.unlock();
    window.addEventListener('pointerdown', unlock, {capture: true});
    window.addEventListener('keydown', unlock, {capture: true});
  }

  configure(r: { volume: number, warnSound?: string, switchSound?: string }): void {
    this.volume = r.volume;
    this.sounds = {warn: r.warnSound || DEFAULT_SOUNDS.warn, switch: r.switchSound || DEFAULT_SOUNDS.switch};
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

  warning(id = this.sounds.warn): void {
    this.playSound('warn', id, false);
  }

  switch(intoRest: boolean, id = this.sounds.switch): void {
    this.playSound('switch', id, intoRest);
  }

  /** stores a picked audio file for a slot; resolves to an error text or null */
  async setCustom(slot: SoundSlot, file: File): Promise<string | null> {
    if (!file.type.startsWith('audio/')) return 'Це не аудіофайл';
    if (file.size > MAX_FILE_BYTES) return 'Файл завеликий (до 1,5 МБ)';
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    try {
      localStorage.setItem(CUSTOM_KEY(slot), JSON.stringify({name: file.name, dataUrl}));
    } catch {
      return 'Не вдалося зберегти файл — забагато даних у браузері';
    }
    delete this.buffers[slot];
    this.customNames.update(n => ({...n, [slot]: file.name}));
    return null;
  }

  private playSound(slot: SoundSlot, id: string, intoRest: boolean): void {
    if (id === SOUND_NONE) return;
    if (id === SOUND_CUSTOM) {
      void this.playCustom(slot);
      return;
    }
    const preset = PRESETS[id] ?? PRESETS[DEFAULT_SOUNDS[slot]];
    this.play(intoRest && preset.rest ? preset.rest : preset.notes, preset.type);
  }

  private async playCustom(slot: SoundSlot): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || this.volume <= 0) return;
    let buffer = this.buffers[slot];
    if (!buffer) {
      const stored = readCustom(slot);
      if (!stored) {
        // no file on this device (e.g. picked on the other one): fall back to the default
        const preset = PRESETS[DEFAULT_SOUNDS[slot]];
        this.play(preset.notes, preset.type);
        return;
      }
      try {
        const bytes = await (await fetch(stored.dataUrl)).arrayBuffer();
        buffer = await ctx.decodeAudioData(bytes);
        this.buffers[slot] = buffer;
      } catch {
        return;
      }
    }
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    src.buffer = buffer;
    gain.gain.value = this.volume;
    src.connect(gain).connect(ctx.destination);
    src.start();
    // a long file is cut off, so a song can't play for minutes
    src.stop(ctx.currentTime + 8);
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
      // square waves are much louder than sines at the same gain
      const peak = this.volume * (type === 'square' ? 0.18 : 0.5);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + len);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + len + 0.05);
    }
  }
}

function readCustom(slot: SoundSlot): { name: string, dataUrl: string } | null {
  try {
    return JSON.parse(localStorage.getItem(CUSTOM_KEY(slot)) ?? 'null');
  } catch {
    return null;
  }
}

function readName(slot: SoundSlot): string | null {
  return readCustom(slot)?.name ?? null;
}
