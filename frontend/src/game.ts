import { Engine } from '@babylonjs/core/Engines/engine';
import { Controls, type InputMode } from './controls';
import { Conversation } from './dialogue';
import { Home, coffeeView, pickup, wake } from './home';
import { Office, atDesk, elevator, type Worker } from './office';
import { betweenBends, ditch, eyelids, parked, roadPhase, roadPoint } from './road';
import type { Sound } from './sound';
import { boxes, Car, driver, porch, Street, viewFromDoor } from './street';
import { type DesktopPreview, ui } from './ui';
import { type Pose, World, clamp, ease } from './world';

const modes = {
  waking: 'script',
  home: 'walk',
  pickup: 'script',
  coffee: 'script',
  leaving: 'script',
  walking: 'walk',
  driving: 'drive',
  feeder: 'drive',
  highway: 'drive',
  parking: 'drive',
  crash: 'script',
  failed: 'script',
  arriving: 'script',
  office: 'walk',
  dialogue: 'cursor',
  sitting: 'cursor',
  desktop: 'cursor',
} as const satisfies Record<string, InputMode>;
type Phase = keyof typeof modes;
const stepLength = 1.52;
const prompts = {
  keys: 'Pick up keys and badge',
  door: 'Open front door',
  drink: 'Have a cup of coffee',
  empty: 'Inspect coffee pot',
  enter: 'Get in car',
  exit: 'Get out of car',
  sit: 'Sit at computer',
};

class Adventure {
  private readonly controls: Controls;
  private place!: Home | Street | Office;
  private phase: Phase = 'waking';
  private p = wake(0);
  private from = this.p;
  private elapsed = 0;
  private hasKeys = false;
  private drank = false;
  private drowsy = 0;
  private readonly down = new Set<number>();
  private car = new Car();
  private talk?: Conversation;
  private stride = 0;
  private bob = 0;
  private lids = 0;
  private hintTime = 0;
  private noticeTime = 0;
  private readonly action = ui('action');
  private readonly help = ui('help');
  private readonly notice = ui('notice');
  private readonly shutter = ui('shutter');

  constructor(
    private readonly engine: Engine,
    canvas: HTMLCanvasElement,
    private readonly sound: Sound,
    private readonly preview: DesktopPreview,
  ) {
    this.controls = new Controls(canvas, sound, (code) => this.press(code));
  }

  run() {
    this.resize();
    window.addEventListener('resize', this.resize);
    this.wakeUp();
    void this.controls.lock();

    if (DEVELOPMENT) {
      Object.assign(window, {
        adventure: {
          inspect: () => ({
            phase: this.phase,
            elapsed: this.elapsed,
            pose: { ...this.p },
            keys: this.hasKeys,
            coffee: this.drank,
            inCar: modes[this.phase] === 'drive' || this.phase === 'crash',
            speed: this.car.speed,
            steering: this.car.steering,
            lids: this.lids,
            boxes,
            down: [...this.down],
            unlocked: this.down.size === boxes.length,
            parked: parked(this.p, this.car.speed),
            mood: this.talk?.actor.mood,
            workers: this.place instanceof Office ? this.place.workers.map((w) => [w.passed, w.mood]) : [],
            scenes: this.engine.scenes.length,
            meshes: this.place.world.scene.meshes.length,
            textures: this.place.world.scene.textures.length,
            fps: this.engine.getFps(),
            paused: this.controls.paused,
          }),
          teleport: (p: Partial<Pose>) => {
            Object.assign(this.p, p);
            this.car.speed = 0;
          },
          flags: (flags: { coffee?: boolean; keys?: boolean }) => {
            this.drank = flags.coffee ?? this.drank;
            if (flags.keys !== undefined) this.setKeys(flags.keys);
          },
          visit: (phase: Phase) => {
            this.preview(null);
            this.down.clear();
            if (
              phase === 'waking' ||
              phase === 'home' ||
              phase === 'pickup' ||
              phase === 'coffee' ||
              phase === 'leaving'
            ) {
              this.wakeUp();
              if (phase === 'waking') return;
              this.p = phase === 'coffee' ? coffeeView() : wake(4);
              if (phase === 'coffee') this.sound.pour();
              if (phase === 'leaving') this.setKeys(true);
              return this.change(phase);
            }
            this.resetAttempt();
            this.hasKeys = true;
            if (phase !== 'walking' && phase !== 'driving') boxes.forEach((_, i) => this.down.add(i));
            if (phase === 'office' || phase === 'dialogue' || phase === 'sitting' || phase === 'desktop') {
              this.drank = true;
              const office = this.office();
              if (phase === 'office') return;
              if (phase === 'dialogue') {
                const worker = office.workers[0];
                this.p.z = worker.spot.z - 1.9;
                return this.converse(worker);
              }
              this.p = atDesk();
              return this.change(phase);
            }
            this.outside();
            if (phase === 'walking') return;
            this.enterCar();
            if (phase === 'driving') return;
            this.p = roadPoint(phase);
            this.drank = phase !== 'highway' && phase !== 'crash' && phase !== 'failed';
            if (phase === 'failed') this.sound.enter('desktop');
            this.change(phase);
          },
        },
      });
    }
    let last = performance.now();
    return new Promise<void>((resolve, reject) => {
      this.engine.runRenderLoop(() => {
        const now = performance.now();
        try {
          if (this.frame(clamp((now - last) / 1000, 0, 0.12))) resolve();
        } catch (error) {
          reject(error);
        }
        last = now;
      });
    });
  }

  private resize = () => {
    this.controls.resetMouse();
    const scale = Math.max(1, innerWidth / 960, innerHeight / 540);
    this.engine.setSize(Math.round(innerWidth / scale), Math.round(innerHeight / scale));
  };

  private change(phase: Phase) {
    const mode = modes[phase];
    const continuous = mode === 'drive' && modes[this.phase] === 'drive';
    this.phase = phase;
    this.elapsed = 0;
    this.from = { ...this.p };
    if (continuous) return;
    if (phase === 'leaving') viewFromDoor(this.place.world, this.down);
    this.hintTime = 7;
    this.noticeTime = this.stride = this.bob = 0;
    this.help.textContent = this.notice.textContent = this.action.textContent = '';
    ui('crosshair').hidden = mode !== 'walk';
    ui('failure').hidden = phase !== 'failed';
    this.controls.setMode(mode);
  }

  private newWorld() {
    this.place?.world.scene.dispose();
    return new World(this.engine);
  }

  private resetAttempt() {
    this.talk?.close();
    this.talk = undefined;
    this.car = new Car();
    this.hasKeys = this.drank = false;
    this.drowsy = this.lids = 0;
  }

  private wakeUp() {
    this.resetAttempt();
    this.place = new Home(this.newWorld());
    this.p = wake(0);
    this.sound.enter('house');
    this.change('waking');
  }

  private outside() {
    this.place = new Street(this.newWorld(), this.down);
    this.p = porch();
    this.sound.enter('outside');
    this.change('walking');
  }

  private enterCar() {
    if (!(this.place instanceof Street)) throw new Error('The car is not in this scene.');
    this.place.enterCar();
    this.p = driver();
    this.sound.enter('car');
    this.sound.door();
    this.change('driving');
  }

  private office() {
    if (this.place instanceof Office) this.place.reset();
    else this.place = new Office(this.newWorld());
    this.p = elevator();
    this.lids = 1;
    this.sound.enter('office');
    this.change('office');
    return this.place;
  }

  private converse(worker: Worker) {
    this.change('dialogue');
    this.talk = new Conversation(worker, this.sound, this.from);
  }

  private tell(text: string) {
    this.notice.textContent = text;
    this.noticeTime = 2;
  }

  private target(): keyof typeof prompts | undefined {
    if (this.place instanceof Home) return this.place.action(this.p, this.hasKeys, this.drank);
    if (this.place instanceof Office) return this.place.canSit(this.p) ? 'sit' : undefined;
    if (this.phase === 'walking' && this.place.byCar(this.p)) return 'enter';
    return this.phase === 'parking' && parked(this.p, this.car.speed) ? 'exit' : undefined;
  }

  private setKeys(collected: boolean) {
    this.hasKeys = collected;
    if (this.place instanceof Home) this.place.setCollected(collected);
  }

  private press(code: string) {
    if (code === 'KeyM') {
      if (!this.sound.available) return this.tell('Audio unavailable');
      this.sound.toggle();
      this.tell(this.sound.muted ? 'Sound off' : 'Sound on');
      return;
    }
    if (this.talk) return this.talk.key(code);
    if (code !== 'KeyE' || !this.controls.active) return;
    switch (this.target()) {
      case 'door':
        this.sound.door(!this.hasKeys);
        if (this.hasKeys) this.change('leaving');
        else this.tell('Locked. My pockets feel suspiciously light.');
        break;
      case 'keys':
        this.change('pickup');
        break;
      case 'drink':
        this.sound.pour();
        this.change('coffee');
        break;
      case 'empty':
        this.tell('Not a drop left.');
        break;
      case 'enter':
        this.enterCar();
        break;
      case 'exit':
        this.car.speed = 0;
        this.sound.door();
        this.change('arriving');
        break;
      case 'sit':
        this.sound.click();
        this.change('sitting');
        break;
      default:
        if (modes[this.phase] === 'drive') this.tell('Not parked.');
    }
  }

  private walk(dt: number) {
    const c = this.controls,
      p = this.p,
      place = this.place;
    c.look(p, dt);
    const { forward, right } = c;
    const length = Math.hypot(forward, right);
    const sin = Math.sin(p.yaw),
      cos = Math.cos(p.yaw);
    const delta = (dt * 3.65) / Math.max(1, length);
    const { x, z } = p;
    const dx = (forward * sin + right * cos) * delta;
    const dz = (forward * cos - right * sin) * delta;
    if (dx && place.allows(x + dx, z)) p.x += dx;
    if (dz && place.allows(p.x, z + dz)) p.z += dz;
    const moved = Math.hypot(p.x - x, p.z - z);
    this.stride += moved;
    if (this.stride > stepLength) {
      this.stride -= stepLength;
      if (place instanceof Street) this.sound.step(place.onRoad(p) ? 'pavement' : 'lawn');
      else this.sound.step(place instanceof Home && p.z > -0.6 ? 'wood' : 'carpet');
    }
    this.bob = moved ? Math.sin((this.stride / stepLength) * Math.PI * 2) : this.bob * Math.exp(-dt * 14);
    if (place instanceof Street) place.wrap(p);
    if (place instanceof Office) {
      const worker = place.encounter(p);
      if (worker) this.converse(worker);
    }
  }

  private drive(dt: number, street: Street) {
    const c = this.controls,
      car = this.car;
    if (car.drive(this.p, street, dt, c.pedal(car.speed), c.right)) this.sound.impact(street.unlocked);
    const phase = roadPhase(this.p);
    if (phase !== this.phase) this.change(phase);
    if (!this.drank && betweenBends(this.p)) {
      this.drowsy += dt;
      this.lids = eyelids(this.drowsy);
      if (this.drowsy >= 7.1) this.change('crash');
    } else this.drowsy = 0;
  }

  private dialogue(dt: number, talk: Conversation) {
    this.p = talk.view(this.elapsed);
    const result = talk.update(dt);
    if (!result) return;
    talk.close();
    this.talk = undefined;
    if (result === 'angry') this.office();
    else {
      talk.actor.passed = true;
      this.p = this.from;
      this.change('office');
    }
    void this.controls.lock();
  }

  private advance(dt: number) {
    this.elapsed += dt;
    const t = this.elapsed;
    if (modes[this.phase] === 'walk') {
      this.lids = Math.max(0, this.lids - dt / 0.37);
      return this.walk(dt);
    }
    this.lids = 0;
    if (this.place instanceof Home) {
      if (this.phase === 'waking') {
        this.p = wake(t);
        this.lids = 1 - ease((t - 0.1) / 0.72) + 0.6 * Math.sin(Math.PI * ease((t - 0.84) / 0.41));
        if (t >= 3.57) this.change('home');
      } else if (this.phase === 'pickup') {
        this.p = this.place.pickUp(t, this.from);
        if (t >= pickup.grab && t - dt < pickup.grab) this.sound.keys();
        if (t >= pickup.end) {
          this.setKeys(true);
          this.change('home');
          this.tell('Keys and badge pocketed.');
        }
      } else if (this.phase === 'coffee') {
        this.p = this.place.drink(t, this.from);
        if (t >= 3.08) {
          this.drank = true;
          this.change('home');
          this.tell('That hit the spot.');
        }
      } else if (this.phase === 'leaving') {
        this.p = this.place.leave(t, this.from);
        this.lids = ease((t - 0.43) / 0.24);
        if (t >= 0.72) this.outside();
      }
    } else if (this.place instanceof Street) {
      this.place.animate(dt);
      if (modes[this.phase] === 'drive') this.drive(dt, this.place);
      else if (this.phase === 'crash') {
        this.lids = 1 - ease((t - 0.34) / 0.56);
        this.p = ditch(this.from, t);
        if (t >= 1.04 && t - dt < 1.04) {
          this.car.speed = 0;
          this.sound.crash();
        }
        if (t >= 2.2) {
          this.sound.enter('desktop');
          this.change('failed');
        }
      } else if (this.phase === 'failed' && t >= 3.1) this.wakeUp();
      else if (this.phase === 'arriving') {
        this.lids = ease(t / 0.58);
        if (t >= 0.72) this.office();
      }
    } else if (this.talk) this.dialogue(dt, this.talk);
    else if (this.phase === 'sitting') {
      this.p = this.place.sit(this.from, t, this.preview);
      if (t >= 2.12) this.change('desktop');
    }
  }

  private frame(dt: number) {
    if (this.controls.paused) return false;
    // Substep long frames so neither a partition nor a mailbox can be skipped.
    const steps = Math.max(1, Math.ceil(dt * 60));
    for (let i = 0; i < steps; i++) this.advance(dt / steps);
    const walk = modes[this.phase] === 'walk',
      drive = modes[this.phase] === 'drive';
    const eye = { ...this.p };
    if (walk) eye.y += this.bob * 0.029;
    if (drive) eye.roll = this.car.steering * this.car.speed * 0.0014;
    this.sound.update(dt, this.car.speed, this.lids, !!this.talk);
    if (this.place instanceof Street) {
      this.place.cockpit?.update(drive || this.phase === 'crash', this.car.steering, this.car.speed);
    }
    this.place.world.render(eye);
    this.shutter.hidden = this.lids < 0.005;
    if (!this.shutter.hidden) this.shutter.style.setProperty('--lid', `${this.lids * 53 - 1}%`);
    if (this.noticeTime > 0 && (this.noticeTime -= dt) <= 0) this.notice.textContent = '';
    if (walk || drive) {
      const target = this.target();
      const label = target ? `E  ${prompts[target]}` : '';
      if (this.action.textContent !== label) this.action.textContent = label;
      this.hintTime -= dt;
      const hint = this.controls.hint(this.hintTime > 0);
      if (this.help.textContent !== hint) this.help.textContent = hint;
    }
    return this.phase === 'desktop';
  }

  dispose() {
    window.removeEventListener('resize', this.resize);
    this.talk?.close();
    this.controls.dispose();
    this.sound.enter('desktop');
    if (DEVELOPMENT) Reflect.deleteProperty(window, 'adventure');
  }
}

export async function play(sound: Sound, preview: DesktopPreview) {
  const canvas = ui<HTMLCanvasElement>('view');
  const engine = new Engine(canvas, false, { audioEngine: false, stencil: false });
  let game: Adventure | undefined;
  try {
    game = new Adventure(engine, canvas, sound, preview);
    await game.run();
  } finally {
    engine.stopRenderLoop();
    game?.dispose();
    engine.dispose();
  }
}
