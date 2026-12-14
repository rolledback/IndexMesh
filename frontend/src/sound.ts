import { ui } from './ui';

const ambience = {
  house: { pitch: 61, hum: 0.012, cutoff: 310, air: 0.025 },
  outside: { pitch: 61, hum: 0.005, cutoff: 440, air: 0.085 },
  car: { pitch: 52, hum: 0.17, cutoff: 820, air: 0.05 },
  office: { pitch: 119, hum: 0.055, cutoff: 1150, air: 0.11 },
};
type Place = keyof typeof ambience | 'desktop';
const volume = 0.65;
export type Mood = 'neutral' | 'happy' | 'angry';

// A single context survives the journey. Each environment owns its own fading bus.
export class Sound {
  private readonly button = ui<HTMLButtonElement>('sound');
  private context?: AudioContext;
  private master!: GainNode;
  private bus!: GainNode;
  private noise!: AudioBuffer;
  private loops: AudioScheduledSourceNode[] = [];
  private engine?: OscillatorNode;
  private tires?: GainNode;
  private voice?: GainNode;
  private place: Place = 'desktop';
  private next = 0;
  private beat = 0;
  muted = false;

  get available() {
    return !this.button.disabled;
  }

  unlock() {
    if (!this.context) {
      if (!this.available) return;
      try {
        this.context = new AudioContext();
      } catch (error) {
        console.warn('Unable to initialize browser audio:', error);
        this.button.textContent = 'Audio unavailable';
        this.button.disabled = true;
        return;
      }
      const ctx = this.context;
      this.master = ctx.createGain();
      this.master.gain.value = volume;
      this.master.connect(ctx.destination);
      this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = this.noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this.enter(this.place);
    }
    if (this.context.state !== 'running') this.pause(false);
  }

  pause(paused: boolean) {
    if (!this.context) return;
    // Freeze scheduled sounds with the animation, not just their volume.
    const change = paused ? this.context.suspend() : this.context.resume();
    change.catch((error) => console.warn('Could not change browser audio playback:', error));
  }

  toggle() {
    if (!this.context) return;
    this.muted = !this.muted;
    this.master.gain.setTargetAtTime(this.muted ? 0 : volume, this.context.currentTime, 0.018);
    this.button.textContent = this.muted ? 'Unmute' : 'Mute';
  }

  private note(
    from: number,
    to: number,
    duration: number,
    level: number,
    type: OscillatorType | 'noise' = 'sine',
    delay = 0,
    output = this.bus,
  ) {
    const ctx = this.context;
    if (!ctx || ctx.state !== 'running') return;
    const start = ctx.currentTime + delay;
    const gain = ctx.createGain();
    gain.connect(output);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(level, start + Math.min(0.012, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    let source: AudioScheduledSourceNode;
    let frequency: AudioParam;
    if (type === 'noise') {
      const noise = ctx.createBufferSource();
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      noise.buffer = this.noise;
      noise.connect(filter).connect(gain);
      source = noise;
      frequency = filter.frequency;
    } else {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.connect(gain);
      source = osc;
      frequency = osc.frequency;
    }
    frequency.setValueAtTime(from, start);
    frequency.exponentialRampToValueAtTime(to, start + duration);
    source.start(start);
    source.stop(start + duration);
  }

  enter(place: Place) {
    this.place = place;
    const ctx = this.context;
    if (!ctx) return;
    this.quiet();
    const now = ctx.currentTime;
    if (this.bus) this.bus.gain.setTargetAtTime(0, now, 0.025);
    for (const source of this.loops) source.stop(now + 0.12);
    this.loops = [];
    this.engine = this.tires = undefined;
    this.bus = ctx.createGain();
    this.bus.gain.value = 0;
    this.bus.gain.setTargetAtTime(1, now, 0.06);
    this.bus.connect(this.master);
    this.next = 0.45;
    this.beat = 0;
    if (place === 'desktop') return;

    const environment = ambience[place];
    const hum = ctx.createOscillator();
    const level = ctx.createGain();
    hum.type = place === 'car' ? 'triangle' : 'sine';
    hum.frequency.value = environment.pitch;
    level.gain.value = environment.hum;
    hum.connect(level).connect(this.bus);
    hum.start();
    const air = ctx.createBufferSource();
    air.buffer = this.noise;
    air.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.frequency.value = environment.cutoff;
    const wind = ctx.createGain();
    wind.gain.value = environment.air;
    air.connect(filter).connect(wind).connect(this.bus);
    air.start();
    this.loops.push(hum, air);
    if (place === 'car') {
      this.engine = hum;
      this.tires = wind;
    }
  }

  update(dt: number, speed: number, lids: number, talking: boolean) {
    const ctx = this.context;
    if (!ctx || ctx.state !== 'running' || this.place === 'desktop') return;
    if (this.engine && this.tires) {
      const rpm = Math.abs(speed);
      this.engine.frequency.setTargetAtTime(
        48 + rpm * 5.5 + Math.sin(ctx.currentTime * 13),
        ctx.currentTime,
        0.08,
      );
      this.tires.gain.setTargetAtTime(0.045 + rpm * 0.011, ctx.currentTime, 0.1);
      this.bus.gain.setTargetAtTime(1 - 0.75 * lids, ctx.currentTime, 0.07);
      return;
    }
    if (talking) return;
    this.next -= dt;
    if (this.next > 0) return;
    this.beat++;
    if (this.place === 'house') {
      this.note(this.beat % 2 ? 1230 : 890, 570, 0.045, 0.028, 'triangle');
      this.next = 1;
    } else if (this.place === 'outside') {
      if (this.beat % 4 === 0) {
        for (const t of [0, 0.36]) this.note(360, 160, 0.22, 0.014, 'sawtooth', t);
      } else {
        this.note(1900, 3130, 0.18, 0.046);
        this.note(2570, 1700, 0.24, 0.036, 'sine', 0.17);
      }
      this.next = 2.5 + Math.random() * 2;
    } else if (this.place === 'office') {
      const count = 4 + Math.floor(Math.random() * 6);
      for (let i = 0; i < count; i++) {
        const t = i * 0.105 + Math.random() * 0.06;
        this.note(4200, 650, 0.085, 0.21, 'noise', t);
        this.note(540 + Math.random() * 170, 220, 0.07, 0.09, 'triangle', t + 0.008);
        if (this.beat % 2 === 1) {
          const pitch = (this.beat % 4 === 1 ? 203 : 284) + Math.random() * 58;
          this.note(pitch, pitch * 0.82, 0.225, 0.062, 'triangle', t + 0.13);
          this.note(2 * pitch, 2.3 * pitch, 0.18, 0.026, 'sine', t + 0.13);
        }
      }
      if (this.beat % 5 === 3) {
        for (const delay of [0, 0.32])
          for (const pitch of [440, 480]) this.note(pitch, pitch, 0.36, 0.05, 'sine', delay);
      }
      this.next = 1.12 + Math.random() * 0.62;
    }
  }

  step(surface: 'wood' | 'lawn' | 'pavement' | 'carpet') {
    const pitch = { wood: 510, lawn: 2700, pavement: 1600, carpet: 930 }[surface];
    this.note(pitch, 180, 0.23, 0.29, 'noise');
    this.note(122 + Math.random() * 20, 48, 0.17, surface === 'carpet' ? 0.072 : 0.14, 'triangle');
  }

  click() {
    this.note(3300, 1600, 0.04, 0.18, 'noise');
    this.note(820, 570, 0.035, 0.06, 'triangle', 0.026);
  }

  windowOpened() {
    this.note(440, 610, 0.13, 0.084, 'triangle');
    this.note(780, 780, 0.22, 0.073, 'sine', 0.067);
  }

  keys() {
    for (let i = 0; i < 5; i++) this.note(2200 + i * 380, 1300 + i * 340, 0.21, 0.075, 'sine', 0.048 * i);
  }

  door(locked = false) {
    this.note(1200, 150, 0.21, 0.35, 'noise');
    this.note(210, 80, 0.22, 0.25, 'triangle', 0.06);
    if (locked) this.note(3800, 450, 0.16, 0.31, 'noise', 0.19);
    else this.note(275, 115, 0.61, 0.059, 'sawtooth', 0.14);
  }

  pour() {
    for (let i = 0; i < 23; i++) {
      const t = 0.46 + i * 0.035;
      this.note(1200 + i * 65, 440, 0.22, 0.12, 'noise', t);
      this.note(360 + Math.random() * 240, 820 + i * 40, 0.095, 0.042, 'sine', t);
    }
    for (const t of [1.78, 2.06]) {
      this.note(290, 95, 0.2, 0.2, 'triangle', t);
      this.note(720, 300, 0.26, 0.24, 'noise', t);
    }
    this.note(1160, 930, 0.21, 0.108, 'sine', 2.55);
  }

  success(delay = 0) {
    [660, 880, 1320].forEach((pitch, i) =>
      this.note(pitch, pitch, 0.28, 0.17, 'triangle', delay + 0.072 * i),
    );
  }

  impact(last: boolean) {
    this.note(150, 39, 0.31, 0.46, 'triangle');
    this.note(2400, 180, 0.34, 0.5, 'noise');
    this.note(703, 326, 0.34, 0.095, 'square', 0.02);
    this.success(0.062);
    if (last) {
      [523, 659, 784, 1047, 1568].forEach((hz, i) =>
        this.note(hz, hz, 0.52, 0.21, 'triangle', 0.45 + i * 0.092),
      );
      for (const hz of [784, 1047, 1319]) this.note(hz, hz, 1.1, 0.115, 'sine', 1.03);
    }
  }

  crash() {
    this.note(900, 100, 0.8, 0.16, 'sawtooth');
    this.note(3700, 80, 1.4, 0.8, 'noise', 0.14);
    this.note(165, 29, 1.15, 0.58, 'triangle', 0.12);
  }

  negative() {
    this.note(245, 171, 0.29, 0.11, 'square');
    this.note(164, 78, 0.72, 0.125, 'square', 0.2);
  }

  quiet() {
    this.voice?.disconnect();
    this.voice = undefined;
  }

  babble(pitch: number, mood: Mood, syllable: number) {
    const ctx = this.context;
    if (!ctx) return;
    if (!this.voice) {
      this.voice = ctx.createGain();
      this.voice.connect(this.bus);
    }
    const factor = [1, 1.16, 0.94, 1.08, 0.89, 1.2, 1.03][syllable % 7];
    const start = pitch * factor * (mood === 'happy' ? 1.22 : mood === 'angry' ? 0.83 : 1);
    const end = start * (mood === 'angry' ? 0.72 : syllable % 2 ? 1.13 : 0.9);
    this.note(start, end, 0.1, 0.14, mood === 'angry' ? 'sawtooth' : 'triangle', 0, this.voice);
    this.note(start * 2, end * 2, 0.084, 0.075, 'sine', 0.006, this.voice);
    this.note(start * (3 + (syllable % 3)), end * 3, 0.074, 0.038, 'sine', 0, this.voice);
  }
}
