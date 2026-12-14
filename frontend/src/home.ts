import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { grip } from './hands';
import { clock, landscape, plant, windowPane } from './indoors';
import {
  type Model,
  type Pose,
  type Vertex,
  World,
  blend,
  ease,
  half,
  inReach,
  lerp,
  pose,
  random,
} from './world';

const keySpot = { x: -0.87, y: 0.69, z: 1.52 };
const fob = { x: keySpot.x + 0.16, z: keySpot.z };
const clip = { x: keySpot.x - 1.12, z: keySpot.z - 0.11 };
export const pickup = { grab: 0.52, end: 1.46 };
const kitchenOffset = 3.7;
const coffee = { x: kitchenOffset + 2.43, y: 1.22, z: 3.62 };
export const coffeeView = (pour = 0) => pose(kitchenOffset + 2.32, 2.23, 0, 0.29 - 0.16 * pour, 1.56);
const door = { x: 0, y: 1.56, z: 5.76 };
const bedside = pose(0, -2.73, 0, 0.16);
const bedX = -2.55;
const nightstandX = bedX - 1.76;

export function wake(t: number) {
  const lying = pose(bedX - 0.03, -4.1, -0.1, -1.32, 0.88);
  lying.roll = -0.13;
  const sitting = pose(bedX + 0.1, -3.5, 0.27, 0.51, 1.37);
  const edge = pose(bedX + 1.3, -3.15, 0.78, 0.48, 1.28);
  if (t < 1.65) return blend(lying, sitting, ease((t - 0.3) / 1.35));
  if (t < 2.55) return blend(sitting, edge, ease((t - 1.65) / 0.9));
  return blend(edge, bedside, ease((t - 2.55) / 1.02));
}

function bedroom(m: Model) {
  m.ground(0, 0, -2.8, 10, 4.4, 0xa3918e, 'carpet');
  m.ground(1.2, 0.007, -2.43, 2.9, 2.15, 0x825847, 'cloth');
  m.ground(1.2, 0.01, -2.43, 2.66, 1.95, 0xd4bc9f, 'cloth');
  m.ground(1.2, 0.012, -2.43, 2.5, 1.78, 0x59727c, 'cloth');
  m.solid(bedX, 0.08, -3.46, 2, 0.38, 2.8, 0x76503c, 'wood');
  m.box(bedX, 0.17, -4.86, 2.1, 1.01, 0.14, 0x664432, 'wood');
  m.box(bedX, 0.46, -3.45, 1.97, 0.23, 2.75, 0xeee5d2, 'cloth');
  m.box(bedX, 0.69, -4.37, 1.35, 0.16, 0.57, 0xfaf6e9, 'cloth');
  m.box(bedX, 0.5, -2.95, 2.03, 0.25, 1.87, 0x59728f, 'cloth');
  m.box(bedX, 0.67, -3.78, 2.06, 0.105, 0.27, 0x99b1c5, 'cloth');
  for (let i = 0; i < 3; i++) m.box(bedX, 0.5, -2.38 + i * 0.125, 2.05, 0.26, 0.052, 0xc3bba9);
  m.box(nightstandX, 0, -4.42, 0.88, 0.67, 0.79, 0x93664b, 'wood');
  m.solid(nightstandX, 0.67, -4.42, 0.94, 0.07, 0.87, 0xb88354, 'wood');
  m.box(nightstandX, 0.74, -4.5, 0.1, 0.5, 0.1, 0x806349);
  m.box(nightstandX, 1.03, -4.5, 0.45, 0.34, 0.45, 0xf3cb87);
  m.box(4.34, 0, -2.93, 1.16, 1.1, 3.02, 0x885239, 'wood');
  for (let i = 0; i < 4; i++) {
    m.box(3.74, 0.1 + i * 0.25, -2.93, 0.05, 0.22, 2.9, 0xa37551, 'wood');
    for (const z of [-3.58, -2.28]) m.box(3.685, 0.19 + i * 0.25, z, 0.08, 0.06, 0.25, 0x493d2d);
  }
  m.solid(4.34, 1.1, -2.93, 1.31, 0.08, 3.15, 0xc08659, 'wood');
  plant(m, 4.34, -3.8, 1.18);
  windowPane(m, -4.98, -2.39, -half, 2.28);
  landscape(m, 2.74, -4.97, Math.PI);
  landscape(m, -2.97, -0.73, 0);
  m.box(0, 2.84, -3.35, 0.85, 0.09, 0.85, 0xcfc3b6);
  m.box(0, 2.78, -3.35, 0.74, 0.09, 0.74, 0xfff8cb);
}

function livingRoom(m: Model) {
  m.ground(0, 0, 2.7, 10, 6.6, 0xbd8a60, 'wood');
  for (let i = 0; i < 13; i++) m.ground(0, 0.002, -0.45 + i * 0.5, 10, 0.013, 0x916242);
  m.ground(-1.43, 0.006, 1.87, 4.47, 3.28, 0x825147, 'cloth');
  m.ground(-1.43, 0.009, 1.87, 4.2, 3.04, 0xe0c59e, 'cloth');
  m.ground(-1.43, 0.012, 1.87, 4, 2.83, 0x987364, 'cloth');
  m.box(-3.98, 0.1, 1.88, 1.59, 0.39, 3.58, 0x465955, 'cloth');
  m.box(-4.62, 0.25, 1.88, 0.47, 1.02, 3.58, 0x668279, 'cloth');
  for (let i = 0; i < 3; i++) m.box(-3.91, 0.44, 0.91 + i * 0.98, 1.32, 0.21, 0.95, 0x728c81, 'cloth');
  for (const z of [0.26, 3.5]) m.box(-3.98, 0.29, z, 1.68, 0.57, 0.37, 0x637d75, 'cloth');
  for (const x of [-2.17, -0.61]) for (const z of [1.18, 1.98]) m.box(x, 0.01, z, 0.11, 0.6, 0.11, 0x69432e);
  m.solid(-1.39, 0.57, 1.58, 1.86, 0.115, 1.16, 0xa86c43, 'wood');
  m.box(-1.37, 0.04, 1.58, 1.54, 0.045, 0.78, 0x65432e, 'wood');
  windowPane(m, -4.98, 1.88, -half, 3.1);
  landscape(m, -2.9, 5.97, 0);
  plant(m, -4.3, 5.26);
  m.ground(0, 0.017, 5.24, 1.76, 1.04, 0x544037, 'cloth');
  m.ground(0, 0.021, 5.24, 1.62, 0.94, 0x997253, 'carpet');
  for (const x of [-0.84, 0.84]) m.box(x, 0, 5.94, 0.12, 2.56, 0.32, 0xefe0c3);
  m.box(0, 2.43, 5.94, 1.8, 0.13, 0.32, 0xefe0c3);
  m.box(0.99, 1.16, 5.79, 0.13, 0.18, 0.04, 0xf1e6d8);
  m.box(0.99, 1.22, 5.76, 0.05, 0.07, 0.04, 0xc2bcab);
  clock(m, -1.55, 5.85);
  m.box(0, 2.79, 1.9, 1.36, 0.14, 0.65, 0xffffdf);
  landscape(m, 2.55, 3.7, half);
  m.box(2.12, 0, 3.7, 0.66, 0.87, 1.91, 0x71462e, 'wood');
  m.solid(2.12, 0.87, 3.7, 0.75, 0.085, 2.02, 0xb67c52, 'wood');
  m.box(2.13, 0.96, 3.45, 0.35, 0.26, 0.67, 0x393a43);
  m.box(2.13, 1.18, 3.45, 0.42, 0.1, 0.76, 0x25232b);
}

function badge(world: World) {
  world.texture('badge', 128, 80, (c) => {
    c.fillStyle = '#f5f1dd';
    c.fillRect(0, 0, 128, 80);
    c.fillStyle = '#245579';
    c.fillRect(0, 0, 128, 12);
    c.fillRect(0, 72, 128, 8);
    c.fillStyle = '#c6d9df';
    c.fillRect(6, 18, 41, 48);
    c.fillStyle = '#25435c';
    c.beginPath();
    c.arc(26, 33, 10, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.ellipse(26, 61, 17, 16, 0, Math.PI, 2 * Math.PI);
    c.fill();
    c.font = 'bold 26px Arial';
    c.fillText('Admin', 51, 51, 72);
  });
}

function tenders(world: World) {
  const rand = random(895);
  world.texture('carton', 128, 128, (c) => {
    c.fillStyle = '#c91932';
    c.fillRect(0, 0, 128, 128);
    c.fillStyle = '#93162a';
    c.fillRect(0, 0, 5, 128);
    c.fillRect(123, 0, 5, 128);
    const oval = (x: number, y: number, w: number, h: number, color: string, angle = 0) => {
      c.fillStyle = color;
      c.beginPath();
      c.ellipse(x, y, w, h, angle, 0, 2 * Math.PI);
      c.fill();
    };
    oval(64, 22, 36, 18, '#ffe083');
    oval(64, 22, 32, 15, '#b51229');
    c.fillStyle = 'white';
    c.font = 'bold 20px Georgia,serif';
    c.textAlign = 'center';
    c.fillText('Fryday', 64, 28, 59);
    oval(64, 76, 57, 13, '#313039');
    for (let i = 0; i < 5; i++) {
      c.save();
      c.translate(34 + i * 15, 62 + (i % 3) * 5);
      c.rotate((i - 2) * 0.26);
      oval(0, 0, 23, 9, '#ad521d');
      oval(0, -2, 22, 8, '#ec9a28');
      for (let j = 0; j < 42; j++) {
        c.fillStyle = j % 2 ? '#ffd672' : '#c87723';
        c.fillRect(rand() * 37 - 18, rand() * 12 - 8, 2, 2);
      }
      c.restore();
    }
    c.fillStyle = '#0a4390';
    c.fillRect(5, 87, 118, 34);
    c.fillStyle = '#fff9e1';
    c.font = 'bold 9px Arial';
    c.fillText('SOUTHERN STYLE', 64, 98);
    c.font = 'bold 16px Arial';
    c.fillText('CHICKEN TENDERS', 64, 114, 108);
    c.font = 'bold 8px Arial';
    c.fillText('FROZEN', 64, 49);
  });
  world.texture('breading', 32, 16, (c) => {
    const colors = ['#bb631c', '#ea952f', '#fec554', '#f0a534', '#d28022'];
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 32; x++) {
        c.fillStyle = colors[Math.floor(rand() * colors.length)];
        c.fillRect(x, y, 1, 1);
      }
  });
}

function tender(m: Model, seed: number) {
  const rand = random(seed);
  const slices = [0.32, 0.85, 1, 0.89, 0.72, 0.23].map((scale, i) => {
    const x = (i - 2.5) * 0.1;
    const z = Math.sin(i * 0.85 + seed) * 0.028;
    return Array.from({ length: 8 }, (_, j): Vertex => {
      const angle = (j * Math.PI) / 4;
      const r = scale * (0.87 + rand() * 0.23);
      return [x, 0.06 + 0.06 * r * Math.sin(angle), z + 0.078 * r * Math.cos(angle)];
    });
  });
  for (let i = 1; i < slices.length; i++) {
    const a = slices[i - 1],
      b = slices[i];
    for (let j = 0; j < 8; j++) {
      const next = (j + 1) % 8;
      m.face(a[j], b[j], b[next], a[next], 0xffefda, 'breading', j < 4 ? 1 : 0.76);
    }
  }
  for (const end of [slices[0], slices[5]])
    for (let i = 1; i < 7; i++) {
      m.triangle(end[0], end[i], end[i + 1], 0xe9c99b, 'breading');
    }
}

function breakfastNook(m: Model) {
  windowPane(m, 4.01, 5.97, 0, 1.55);
  m.ground(3.89, 0.016, 3.67, 2.27, 3.76, 0x6b8283, 'cloth');
  m.box(3.87, 0, 3.75, 0.16, 0.8, 0.16, 0x6e4533, 'wood');
  m.box(3.87, 0.78, 3.75, 1.46, 0.1, 1.52, 0xb78b60, 'wood');
  m.at(3.87, 0.884, 3.62, 0, () => {
    m.disc(0, 0, 0, 0.424, 0.424, 0xdedbd0);
    m.disc(0, 0.01, 0, 0.392, 0.392, 0x206083);
    m.disc(0, 0.016, 0, 0.374, 0.374, 0xfff7e2);
    const pieces = [
      [-0.04, -0.176, -0.18, 0],
      [0.045, 0.004, 0.08, 0],
      [-0.025, 0.165, 0.27, 0],
      [0.01, 0.01, -0.83, 0.095],
    ];
    for (const [i, [x, z, turn, y]] of pieces.entries()) {
      m.at(x, y + 0.02, z, turn, () => tender(m, i + 1));
    }
  });
  for (const s of [-1, 1]) {
    const z = 3.75 + s * 1.12;
    m.box(3.87, 0.43, z, 0.73, 0.11, 0.71, 0x996442, 'wood');
    m.box(3.87, 0.54, z + s * 0.31, 0.73, 0.57, 0.085, 0xcb986b, 'wood');
    for (const x of [3.59, 4.15])
      for (const d of [-0.27, 0.27]) m.box(x, 0, z + d, 0.075, 0.44, 0.075, 0x704435);
  }
  m.box(3.87, 2.39, 3.75, 0.046, 0.55, 0.046, 0x463f3e);
  m.box(3.87, 2.26, 3.75, 0.58, 0.22, 0.58, 0xecc471);
}

function kitchen(m: Model) {
  m.ground(3.1, 0.015, 2.7, 3.8, 6.6, 0xe4e2c8, 'tiles');
  m.box(2.73, 0, 3.7, 2.06, 0.88, 0.91, 0xb88c63, 'wood');
  for (const x of [2.24, 3.23]) {
    m.box(x, 0.1, 3.23, 0.91, 0.69, 0.04, 0xd5a574, 'wood');
    m.box(x, 0.64, 3.18, 0.31, 0.05, 0.06, 0x52483a);
  }
  m.solid(2.73, 0.87, 3.7, 2.23, 0.11, 1.11, 0xe5d5b1, 'plaster');
  m.box(4.27, 0, 5.22, 1.32, 2.43, 1.38, 0xd9d8cd);
  for (const [y, h] of [
    [0.06, 1.53],
    [1.64, 0.75],
  ]) {
    m.box(4.27, y, 4.48, 1.32, h, 0.18, 0xf5f1e5);
    m.box(3.83, y + h * 0.27, 4.33, 0.065, h * 0.55, 0.09, 0x5b5b5e);
  }
  m.panel(4.44, 1.12, 4.38, 0.32, 0.29, 0xefd88c);
  m.panel(4.42, 1.36, 4.372, 0.11, 0.1, 0xae4943);
  m.box(2.41, 0, 5.43, 2.37, 0.92, 1.05, 0xba8456, 'wood');
  m.box(2.41, 0.92, 5.43, 2.41, 0.08, 1.12, 0xd9ceaf);
  m.box(2.28, 1, 5.44, 1.17, 0.04, 0.75, 0x6a7073);
  m.box(2.28, 1, 5.79, 0.085, 0.49, 0.085, 0xbcc1c5);
  m.box(2.28, 1.46, 5.64, 0.085, 0.08, 0.38, 0xc4caca);
  windowPane(m, 2.38, 5.97, 0, 1.76);
  m.box(4.47, 0, 1.41, 1.01, 0.95, 3.44, 0xc79561, 'wood');
  m.solid(4.43, 0.95, 1.41, 1.13, 0.09, 3.5, 0xe5d5b1, 'plaster');
  m.at(4.34, 1.04, 0.105, half + 0.19, () => {
    m.box(0, 0, 0, 0.685, 0.681, 0.265, 0xc61a30);
    m.panel(0, 0, -0.135, 0.685, 0.681, 0xffffff, 'carton');
    m.box(0, 0.683, 0, 0.68, 0.012, 0.263, 0xe43c38);
    m.box(0, 0.047, 0.005, 0.691, 0.174, 0.245, 0x194e94);
  });
  for (const z of [0.14, 0.95, 1.76, 2.57]) {
    m.box(4.64, 1.8, z, 0.71, 0.99, 0.79, 0xa8724c, 'wood');
    m.box(4.26, 1.83, z, 0.075, 0.93, 0.71, 0xd5a574, 'wood');
    m.box(4.16, 1.93, z + 0.19, 0.12, 0.08, 0.055, 0x584631);
  }
  m.box(4.44, 1.04, 1.23, 0.91, 0.04, 1.46, 0x38383f);
  for (const x of [4.23, 4.66]) for (const z of [0.89, 1.52]) m.disc(x, 1.09, z, 0.18, 0.18, 0x171621);
  m.box(3.37, 0.98, 3.85, 0.31, 0.39, 0.28, 0xb85139);
  m.box(3.37, 1.37, 3.85, 0.34, 0.05, 0.3, 0x483b31);
  m.panel(3.37, 1.07, 3.7, 0.24, 0.2, 0xf6e4b1);
  m.box(2.88, 2.8, 3.52, 1.81, 0.14, 0.39, 0xfffddc);
}

export class Home {
  private readonly keys: TransformNode;
  private readonly badge: TransformNode;
  private readonly door: TransformNode;
  private readonly pot: TransformNode;
  private readonly cup: TransformNode;
  private readonly stream: TransformNode;
  private readonly brew: TransformNode;
  private readonly right: TransformNode;
  private readonly left: TransformNode;
  private readonly fov: number;

  constructor(readonly world: World) {
    this.fov = world.camera.fov;
    const floor = world.floor;
    badge(world);
    tenders(world);
    world.model('home', (m) => {
      m.ground(0, 2.93, 0.5, 10, 11, 0xe7dfcc, 'plaster');
      m.ground(5 + kitchenOffset / 2, 2.93, 2.7, kitchenOffset, 6.6, 0xe7dfcc, 'plaster');
      const wall = (x: number, z: number, w: number, d: number) => {
        m.solid(x, 0, z, w, 3, d, 0xe2d6bb, 'plaster');
        m.box(x, 0, z, w + 0.05, 0.14, d + 0.05, 0xf2e8d5);
        m.box(x, 2.79, z, w + 0.05, 0.15, d + 0.05, 0xece3d0);
      };
      wall(0, -5.1, 10, 0.2);
      wall(-5.1, 0.5, 0.2, 11.4);
      wall(5.1, -2.87, 0.2, 4.6);
      wall(5 + kitchenOffset, 2.75, 0.2, 6.9);
      wall(5 + kitchenOffset / 2, -0.6, kitchenOffset, 0.2);
      wall(5 + kitchenOffset / 2, 6.1, kitchenOffset, 0.2);
      wall(2.7, 3.8, 0.2, 4.4);
      m.box(2.7, 2.41, 0.55, 0.2, 0.55, 2.24, 0xe2d6bb, 'plaster');
      m.box(2.7, 2.33, 0.55, 0.3, 0.11, 2.32, 0x986948, 'wood');
      m.box(2.7, 0, 1.6, 0.29, 2.4, 0.14, 0x986948, 'wood');
      m.box(0, 2.56, 6.1, 1.8, 0.44, 0.2, 0xe2d6bb, 'plaster');
      for (const s of [-1, 1]) {
        wall(s * 2.89, 6.1, 4.22, 0.2);
        wall(s * 3.13, -0.6, 3.74, 0.2);
        m.box(s * 1.26, 0, -0.6, 0.17, 2.44, 0.31, 0x986948, 'wood');
      }
      m.box(0, 2.43, -0.6, 2.65, 0.54, 0.2, 0xe2d6bb, 'plaster');
      m.box(0, 2.36, -0.6, 2.75, 0.13, 0.31, 0x986948, 'wood');
      bedroom(m);
      livingRoom(m);
      breakfastNook(m);
      m.at(kitchenOffset, 0, 0, 0, () => kitchen(m));
    });
    floor.block(-3.98, 1.88, 1.68, 3.58);
    floor.block(door.x, door.z, 1.56, 0.18);
    floor.block(3.87, 3.75, 1.46, 2.96);
    floor.block(kitchenOffset + 3.1, 5.45, 3.84, 1.3);
    floor.block(-4.3, 5.26, 0.5, 0.5);
    // Each prop pivots at the edge that the hand grips.
    this.badge = world.model('Admin badge', (m) => {
      m.at(0.3, 0.001, 0.12, -0.42, () => {
        m.box(0, 0, 0, 0.684, 0.023, 0.447, 0x183653);
        m.face(
          [-0.33, 0.03, 0.21],
          [0.33, 0.03, 0.21],
          [0.33, 0.03, -0.21],
          [-0.33, 0.03, -0.21],
          0xffffff,
          'badge',
        );
        m.box(0, 0.022, 0.24, 0.108, 0.032, 0.112, 0x909699);
        m.box(0, 0.028, 0.277, 0.077, 0.028, 0.065, 0xe0ded0);
      });
    });
    this.keys = world.model('keys', (m) => {
      m.at(-0.16, 0, 0, -0.3, () => {
        m.box(0.095, 0, 0, 0.19, 0.067, 0.26, 0xac2a23);
        m.box(0.1, 0.065, -0.03, 0.12, 0.012, 0.09, 0x353138);
        m.box(0.1, 0.066, 0.07, 0.055, 0.012, 0.045, 0xd9dce3);
        for (let i = 0; i < 8; i++) {
          m.at(-0.06, 0.02, 0.1, (i * Math.PI) / 4, () => m.box(0, 0, 0.088, 0.082, 0.028, 0.027, 0xffde7c));
        }
        for (const a of [-0.6, 0.45])
          m.at(-0.11, 0, 0.09, a, () => {
            const metal = a < 0 ? 0xffcf47 : 0xd7e0e6;
            m.box(-0.054, 0.007, 0, 0.123, 0.026, 0.121, metal);
            m.box(-0.2, 0.008, 0, 0.2, 0.024, 0.047, metal);
            for (const x of [-0.218, -0.273]) m.box(x, 0.008, -0.037, 0.026, 0.024, 0.043, metal);
          });
      });
    });
    this.setCollected(false);
    this.door = world.model('door', (m) => {
      m.box(0.78, 0, 0, 1.56, 2.43, 0.1, 0x734333, 'wood');
      for (const x of [0.41, 1.15])
        for (const y of [0.19, 1.21]) {
          m.box(x, y, -0.06, 0.57, 0.91, 0.05, 0x99654b, 'wood');
          m.panel(x, y + 0.06, -0.089, 0.46, 0.79, 0x824b39, 'wood');
        }
      m.box(1.36, 0.91, -0.088, 0.16, 0.31, 0.055, 0xd6a548);
      m.box(1.36, 0.98, -0.16, 0.115, 0.11, 0.15, 0xf7d37c);
    });
    this.door.position.set(-0.78, 0, door.z);
    this.pot = world.model('carafe', (m) => {
      m.box(0, 0, 0, 0.51, 0.08, 0.42, 0x302a28);
      m.box(0, 0.08, 0, 0.48, 0.29, 0.41, 0x442720);
      m.box(0, 0.37, 0, 0.42, 0.09, 0.37, 0xb6aaa0);
      m.box(0, 0.46, 0, 0.51, 0.07, 0.41, 0x342e2b);
      m.box(-0.257, 0.39, 0, 0.14, 0.08, 0.23, 0x4d403c);
      m.box(0, 0.53, 0, 0.14, 0.065, 0.12, 0x352c28);
      m.box(0.35, 0.39, 0, 0.29, 0.082, 0.085, 0x272524);
      m.box(0.46, 0.11, 0, 0.08, 0.3, 0.085, 0x272524);
      m.box(0.35, 0.09, 0, 0.28, 0.08, 0.085, 0x272524);
      m.panel(-0.156, 0.11, -0.208, 0.036, 0.235, 0xc7bbb5);
      for (let i = 0; i < 4; i++) m.panel(0.1, 0.135 + i * 0.064, -0.208, 0.11, 0.015, 0xfff7e5);
    });
    this.cup = world.model('mug', (m) => {
      m.box(0, 0, 0, 0.285, 0.31, 0.285, 0xfdf7e7);
      m.box(0, 0.05, 0, 0.288, 0.049, 0.288, 0x377680);
      m.ground(0, 0.314, 0, 0.229, 0.229, 0xb4aa9a);
      for (const y of [0.065, 0.22]) m.box(-0.191, y, 0, 0.157, 0.046, 0.056, 0xfdf7e7);
      m.box(-0.254, 0.093, 0, 0.041, 0.147, 0.057, 0xfdf7e7);
    });
    this.brew = world.model('coffee', (m) => m.ground(0, 0.318, 0, 0.229, 0.229, 0x371b12));
    this.brew.parent = this.cup;
    this.stream = world.model('pour', (m) => m.box(0, 0, 0, 0.04, 0.29, 0.04, 0x643218));
    this.stream.position.set(2.12, 1.29, 3.59);
    this.right = grip(world, 1);
    this.left = grip(world, -1);
    const counter = new TransformNode('coffee corner', world.scene);
    counter.position.x = kitchenOffset;
    for (const prop of [this.pot, this.cup, this.stream]) prop.parent = counter;
    this.drink(0, bedside);
  }

  allows(x: number, z: number) {
    return this.world.floor.clear(x, z);
  }

  action(p: Pose, keys: boolean, drank: boolean) {
    if (inReach(p, door, 1.86, 1.23)) return 'door';
    if (!keys && inReach(p, keySpot, 2.05, 1.28)) return 'keys';
    if (inReach(p, coffee, 2.06, 1.32)) return drank ? 'empty' : 'drink';
    return undefined;
  }

  setCollected(collected: boolean) {
    this.keys.position.set(fob.x, keySpot.y, fob.z);
    this.badge.position.set(clip.x, keySpot.y, clip.z);
    for (const prop of [this.keys, this.badge]) {
      prop.rotation.x = 0;
      prop.setEnabled(!collected);
    }
  }

  private closeUp(from: Pose, view: Pose, progress: number, width: number) {
    // Keep the hands in frame when the browser is narrower than the shot.
    const wide = 2 * Math.atan((width * innerHeight) / innerWidth);
    this.world.camera.fov = lerp(this.fov, Math.max(this.fov, wide), progress);
    return blend(from, view, progress);
  }

  pickUp(t: number, from: Pose) {
    // Approach from either side of the table without spinning the player around.
    const forward = Math.cos(from.yaw) < 0 ? -1 : 1;
    const yaw = forward === 1 ? 0 : Math.PI;
    const view = pose(keySpot.x - 0.41, keySpot.z - forward * 1.15, yaw, 0.67, 1.58);
    const take = (prop: TransformNode, side: number, delay: number) => {
      const time = t - pickup.grab - delay;
      const extend = ease((time + 0.25) / 0.25);
      const lift = ease(time / 0.27);
      const pocket = ease((time - 0.34) / 0.27);
      const hand = side === forward ? this.right : this.left;
      hand.setEnabled(extend > 0 && pocket < 1);
      prop.setEnabled(pocket < 1);
      const { x, z } = side > 0 ? fob : clip;
      prop.position.set(
        x + side * (0.21 * pocket - 0.035 * lift),
        keySpot.y + 0.37 * lift - 0.48 * pocket,
        z - forward * (0.31 * lift + 0.95 * pocket),
      );
      prop.rotation.x = -forward * 0.53 * lift;
      hand.position.set(
        prop.position.x + side * (0.052 + 0.48 * (1 - extend)),
        prop.position.y + 0.089 + 0.09 * Math.sin(extend * Math.PI),
        prop.position.z - forward * (0.04 + 1.1 * (1 - extend)),
      );
      hand.rotation.set(0.17 - 0.44 * lift, yaw - side * forward * 0.6, 0);
    };
    take(this.keys, 1, 0);
    take(this.badge, -1, 0.05);
    const focus = ease(t / 0.28) - ease((t - 1.18) / (pickup.end - 1.18));
    return this.closeUp(from, view, focus, 0.95);
  }

  leave(t: number, from: Pose) {
    this.door.rotation.y = -1.51 * ease(t / 0.46);
    return blend(from, pose(door.x, door.z, -0.14, 0.105), ease(t / 0.68));
  }

  drink(t: number, from: Pose) {
    const pour = ease((t - 0.36) / 0.18) - ease((t - 1.18) / 0.32);
    this.pot.position.set(2.87 - 0.27 * pour, 0.985 + 0.41 * pour, 3.6);
    this.pot.rotation.z = 0.81 * pour;
    const reach = 1 - ease((t - 0.26) / 0.12) + ease((t - 1.5) / 0.24);
    const sin = Math.sin(this.pot.rotation.z),
      cos = Math.cos(this.pot.rotation.z);
    this.right.setEnabled(reach < 1);
    this.right.rotation.set(-0.2 - 0.41 * pour, -0.78, 0);
    this.right.position.set(
      kitchenOffset + this.pot.position.x + 0.46 * cos - 0.28 * sin + reach,
      this.pot.position.y + 0.46 * sin + 0.28 * cos - reach * 0.18,
      3.58 - reach,
    );
    this.stream.setEnabled(t > 0.46 && t < 1.25);
    this.brew.setEnabled(t > 0.55 && t < 2.08);
    const lift = ease((t - 1.38) / 0.53) - ease((t - 2.15) / 0.46);
    const sip = Math.sin(t * 22) * 0.018 * lift;
    this.cup.position.set(2.12 + 0.2 * lift, 0.985 + 0.179 * lift + sip, 3.59 - 1.035 * lift);
    this.cup.rotation.x = -0.39 * lift + sip;
    const release = 1 - ease((t - 1.13) / 0.25) + ease((t - 2.61) / 0.15);
    this.left.setEnabled(release < 1);
    this.left.rotation.set(-0.12 - 0.49 * lift, 0.78, 0);
    this.left.position.set(
      kitchenOffset + this.cup.position.x - 0.253 - release,
      this.cup.position.y + 0.17 - release * 0.18,
      this.cup.position.z - 0.055 * lift - release,
    );
    return this.closeUp(from, coffeeView(pour), ease(t / 0.26) - ease((t - 2.76) / 0.32), 0.61);
  }
}
