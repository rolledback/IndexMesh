import type { Sound } from './sound';
import { clamp, type Pose } from './world';

export type InputMode = 'walk' | 'drive' | 'script' | 'cursor';
export type Pedal = 'accelerate' | 'brake' | 'reverse' | 'coast';

function gameKey(event: KeyboardEvent) {
  return /^[wasdem]$/i.test(event.key) ? `Key${event.key.toUpperCase()}` : event.code;
}

function edgeTurn(position: number, size: number) {
  const margin = Math.max(1, size * 0.05);
  return clamp(1 - (size - position) / margin) - clamp(1 - position / margin);
}

export class Controls {
  private readonly listeners = new AbortController();
  private readonly pressed = new Set<string>();
  private mode: InputMode = 'script';
  private braking = false;
  private locking = false;
  private released = false;
  private lastMouse?: { x: number; y: number };
  private dx = 0;
  private dy = 0;
  paused = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly sound: Sound,
    private readonly press: (key: string) => void,
  ) {
    const { signal } = this.listeners;
    const capture = { signal, capture: true };
    window.addEventListener('keydown', this.keyDown, capture);
    window.addEventListener('keyup', (e) => this.pressed.delete(gameKey(e)), capture);
    window.addEventListener('blur', () => this.pause(true), { signal });
    window.addEventListener('focus', () => this.pause(document.hidden), { signal });
    document.addEventListener('visibilitychange', () => this.pause(document.hidden), { signal });
    document.addEventListener('pointerlockchange', this.lockChanged, { signal });
    canvas.addEventListener('mousedown', this.mouseDown, { signal });
    canvas.addEventListener('mousemove', this.mouseMove, { signal });
    canvas.addEventListener(
      'mouseleave',
      () => {
        if (!this.locked) this.resetMouse();
      },
      { signal },
    );
  }

  get active() {
    return this.mode === 'walk' || this.mode === 'drive';
  }

  private get locked() {
    return document.pointerLockElement === this.canvas;
  }

  private pause(paused: boolean) {
    if (this.paused === paused) return;
    this.paused = paused;
    this.clear();
    this.sound.pause(paused);
  }

  private keyDown = (event: KeyboardEvent) => {
    // A system shortcut can swallow keyup. Only fresh presses own movement
    // after a shortcut, loss of focus, or a change of control mode.
    if (event.metaKey || event.ctrlKey || event.altKey) {
      this.pressed.clear();
      return;
    }
    if (this.paused || document.hidden || event.repeat) return;
    this.sound.unlock();
    const code = gameKey(event);
    if (this.active && ['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(code)) {
      event.preventDefault();
      if (code === 'KeyS') this.braking = false;
      this.pressed.add(code);
    } else {
      this.press(code);
    }
  };

  private mouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || !this.active) return;
    this.pause(false);
    this.sound.unlock();
    if (this.locked) this.press('KeyE');
    else {
      this.lastMouse = { x: event.clientX, y: event.clientY };
      void this.lock();
    }
  };

  private lockChanged = () => {
    this.resetMouse();
    this.released = !this.locked && this.active;
    if (this.mode === 'cursor' && this.locked) document.exitPointerLock();
  };

  private mouseMove = (event: MouseEvent) => {
    if (this.paused || this.mode !== 'walk' || this.released) return;
    if (this.locked) {
      this.dx += event.movementX;
      this.dy += event.movementY;
      return;
    }
    // Embedded browsers can decline pointer lock and report zero relative movement.
    const { clientX: x, clientY: y } = event;
    if (this.lastMouse) {
      this.dx += x - this.lastMouse.x;
      this.dy += y - this.lastMouse.y;
    }
    this.lastMouse = { x, y };
  };

  look(eyes: Pose, dt: number) {
    const sensitivity = 0.0026;
    if (this.lastMouse) {
      eyes.yaw += edgeTurn(this.lastMouse.x, innerWidth) * 2.5 * dt;
      eyes.pitch += edgeTurn(this.lastMouse.y, innerHeight) * 1.6 * dt;
    }
    eyes.yaw += this.dx * sensitivity;
    eyes.pitch = clamp(eyes.pitch + this.dy * sensitivity, -1.35, 1.35);
    this.dx = this.dy = 0;
  }

  get forward() {
    return Number(this.pressed.has('KeyW')) - Number(this.pressed.has('KeyS'));
  }

  get right() {
    return Number(this.pressed.has('KeyD')) - Number(this.pressed.has('KeyA'));
  }

  pedal(speed: number): Pedal {
    const gas = this.pressed.has('KeyW');
    if (!this.pressed.has('KeyS')) return gas ? 'accelerate' : 'coast';
    // A press that starts as braking stays braking until S is released.
    this.braking ||= gas || speed > 0;
    return this.braking ? 'brake' : 'reverse';
  }

  hint(showKeys: boolean) {
    if (this.mode === 'walk' && this.released) return 'Click to resume mouse look';
    if (!showKeys || !this.active) return '';
    const move =
      this.mode === 'drive'
        ? 'W Accelerate   S Brake / press again to reverse   A/D Steer'
        : this.locked
          ? 'WASD Move   Mouse look'
          : 'WASD Move   Mouse look (edges keep turning)';
    return `${move}   E Use   M ${this.sound.muted ? 'Unmute' : 'Mute'}`;
  }

  private clear() {
    this.pressed.clear();
    this.resetMouse();
  }

  resetMouse() {
    this.lastMouse = undefined;
    this.dx = this.dy = 0;
  }

  async lock() {
    this.released = false;
    this.canvas.focus({ preventScroll: true });
    if (this.locked || this.locking || !this.canvas.requestPointerLock) return;
    this.locking = true;
    try {
      await this.canvas.requestPointerLock();
    } catch (error) {
      console.info('Using mouse position for look instead of pointer lock.', error);
    } finally {
      this.locking = false;
    }
  }

  setMode(mode: InputMode) {
    this.mode = mode;
    this.clear();
    if (mode === 'cursor' && this.locked) document.exitPointerLock();
    this.canvas.style.cursor = mode === 'cursor' ? 'default' : 'crosshair';
  }

  dispose() {
    this.setMode('cursor');
    this.listeners.abort();
    this.pause(false);
  }
}
