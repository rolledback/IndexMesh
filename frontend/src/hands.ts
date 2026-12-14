import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { clamp, type Model, type Vertex, type World } from './world';

export function grip(world: World, side: number) {
  return world.model(
    'grip',
    (m) => {
      m.box(0, -0.092, 0, 0.18, 0.19, 0.21, 0xeca371);
      for (let i = 0; i < 3; i++) {
        m.box(-side * 0.044, -0.076 + i * 0.056, 0.062, 0.137, 0.051, 0.09, 0xffb57d);
      }
      m.box(-side * 0.055, 0.043, -0.028, 0.146, 0.068, 0.115, 0xfeb787);
      m.box(0, -0.111, -0.185, 0.217, 0.218, 0.205, 0x383569);
      m.box(0, -0.119, -1.094, 0.231, 0.23, 1.642, 0x302c59);
    },
    false,
  );
}

const rim = 0.45;

function wheel(m: Model) {
  const point = (i: number, radius: number, z: number): Vertex => {
    const a = (i * Math.PI) / 20;
    return [radius * Math.sin(a), radius * Math.cos(a), z];
  };
  const bands = [
    [rim - 0.04, 0.022],
    [rim - 0.033, -0.018],
    [rim - 0.019, -0.035],
    [rim + 0.02, -0.035],
    [rim + 0.039, -0.01],
    [rim + 0.04, 0.022],
  ];
  const shades = [0x18171e, 0x28262f, 0x413d46, 0x514b50, 0x1c1b22];
  for (let i = 0; i < 40; i++) {
    for (let j = 1; j < bands.length; j++) {
      const [r, z] = bands[j - 1],
        [s, t] = bands[j];
      m.face(point(i, r, z), point(i + 1, r, z), point(i + 1, s, t), point(i, s, t), shades[j - 1]);
    }
  }
  for (const side of [-1, 1]) {
    m.face([side * rim, 0.09, 0], [side * rim, 0.02, 0], [0, -0.11, 0], [0, 0.03, 0], 0x38353b);
  }
  m.box(0, -0.13, 0, 0.35, 0.22, 0.13, 0x26242b);
}

function dashboard(m: Model) {
  for (const side of [-1, 1]) {
    const x = 1.16 * side;
    m.face([0, -0.94, 2.25], [x, -0.94, 2.25], [8 * side, -1.53, 2.25], [0, -1.53, 2.25], 0x53738d);
    m.face([0, -0.94, 2.2], [x, -0.94, 2.2], [8 * side, -1.49, 2.2], [0, -1.49, 2.2], 0x7895a5);
    m.face([0, -0.97, 2.16], [x, -0.97, 2.16], [8 * side, -1.36, 2.16], [0, -1.47, 2.16], 0x353640);
  }
  m.panel(0, -2, 2.1, 16, 0.84, 0x1b1b23);
  for (let i = 0; i < 4; i++) m.panel(1.39, -1.24 + 0.043 * i, 2.07, 0.65, 0.023, 0x17161c);
  m.box(-0.18, -1.4, 1.96, 0.94, 0.49, 0.08, 0x171720);
  for (const side of [-1, 1]) {
    const cx = -0.18 + side * 0.18;
    for (let i = -5; i <= 5; i++) {
      const a = i * 0.4;
      m.panel(
        cx + Math.sin(a) * 0.135,
        -1.09 + Math.cos(a) * 0.135,
        1.91,
        0.017,
        0.018,
        i > 3 ? 0xc34a36 : 0xe4e2ce,
      );
    }
  }
}

export class Cockpit {
  private readonly panel: TransformNode;
  private readonly wheel: TransformNode;
  private readonly controls;

  constructor(world: World) {
    this.panel = world.model('dashboard', dashboard);
    this.panel.parent = world.camera;
    this.wheel = world.model('wheel', wheel);
    this.wheel.parent = this.panel;
    this.wheel.position.set(-0.14, -1.035, 1.46);
    this.controls = [-1, 1].map((side) => {
      const hand = grip(world, side);
      hand.parent = this.panel;
      hand.scaling.setAll(0.79);
      const needle = world.model('needle', (m) => m.panel(0, 0, 0, 0.015, 0.11, 0xff492c));
      needle.parent = this.panel;
      needle.position.set(-0.18 + side * 0.18, -1.08, 1.9);
      return { side, hand, needle };
    });
    // A passing mailbox must never render inside the car.
    for (const mesh of this.panel.getChildMeshes()) mesh.renderingGroupId = 1;
  }

  update(visible: boolean, steering: number, speed: number) {
    this.panel.setEnabled(visible);
    if (!visible) return;
    const turn = steering * 0.49;
    const center = this.wheel.position;
    const aspect = innerWidth / innerHeight;
    const back = center.z * Math.max(0, 0.77 / aspect - 1);
    this.panel.position.set(-center.x * clamp((1 - aspect) / 0.23), -0.61 * back, back);
    this.wheel.rotation.z = -turn;
    for (const { side, hand, needle } of this.controls) {
      // Follow the rim with the wrists; keep the sleeves aimed back at the driver.
      const a = 0.76 - side * turn;
      hand.position.set(center.x + side * rim * Math.cos(a), center.y + rim * Math.sin(a), center.z - 0.055);
      hand.rotation.set(-0.18, -side * (0.34 + a * 0.4), side * (a - 0.62));
      needle.rotation.z = 2 - Math.abs(speed) * (side === 1 ? 0.23 : 0.16);
    }
  }
}
