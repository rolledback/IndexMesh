import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { clock, landscape, plant, windowPane } from './indoors';
import type { Mood } from './sound';
import type { DesktopPreview } from './ui';
import { type Model, type Pose, World, bearing, blend, distance, ease, half, inReach, pose } from './world';

export const elevator = () => pose(0, 0, 0, 0.055);
const rows = [4, 12, 20, 28];
const columns = [3.5, 6.4, 9.3];
const deskOffset = 3.36;
const desk = { x: columns[2], z: rows[3] + deskOffset };
export const atDesk = () => pose(desk.x + 0.56, desk.z - 1.73, -0.28, 0.17);
const screen = { width: 0.962, height: 0.708, x: desk.x, y: 1.37, z: desk.z - 0.286 };
const seated = pose(screen.x, desk.z - 1.24, 0, 0, screen.y);
const departments = [
  'PAYROLL',
  'CLAIMS',
  'FILING',
  'RETURNS',
  'SUPPLIES',
  'TONER',
  'MINUTES',
  'ARCHIVE',
  'RECORDS',
  'EXPENSES',
  'POLICIES',
  'BUDGETS',
  'FORMS',
  'TRAVEL',
  'ACCOUNTS',
  'MAILROOM',
  'COPIES',
  'LABELS',
  'REPORTS',
  'AUDIT',
  'NOTICES',
  'BINDERS',
  'STAMPING',
  'ADMIN',
];
const staff = [
  { name: 'Pam', x: 0, z: 6.4, yaw: 0, skin: '#da986c', hair: 0x6b3c29, shirt: 0x57887e, tie: 0xffcb75 },
  {
    name: 'Len',
    x: 4.65,
    z: 10.12,
    yaw: half,
    skin: '#aa6951',
    hair: 0x312a2c,
    shirt: 0x8facca,
    tie: 0x673048,
  },
  { name: 'Kit', x: 0, z: 15.2, yaw: 0, skin: '#efb38b', hair: 0xb48653, shirt: 0xae767d, tie: 0x473d61 },
  {
    name: 'Dale',
    x: 12.38,
    z: 7.25,
    yaw: 0,
    skin: '#d4905c',
    hair: 0x733929,
    shirt: 0xd1b17d,
    tie: 0x524636,
  },
  {
    name: 'Bev',
    x: -12.38,
    z: 22.4,
    yaw: 0,
    skin: '#884f3b',
    hair: 0x272331,
    shirt: 0x9588b9,
    tie: 0xf4d0b9,
  },
  {
    name: 'Gus',
    x: 4.65,
    z: 26.1,
    yaw: half,
    skin: '#d9a176',
    hair: 0x958c7b,
    shirt: 0x6693aa,
    tie: 0x854d38,
  },
] as const;
type Coworker = (typeof staff)[number];

function person(m: Model, s: Coworker, face?: string) {
  const skin = parseInt(s.skin.slice(1), 16);
  for (const side of [-1, 1]) {
    m.box(side * 0.141, 0.08, 0, 0.243, 0.75, 0.25, 0x383847);
    m.box(side * 0.141, 0, -0.073, 0.25, 0.139, 0.39, 0x232028);
    m.box(side * 0.37, 0.86, 0, 0.156, 0.52, 0.3, s.shirt, 'cloth');
    m.box(side * 0.37, 0.69, 0, 0.15, 0.19, 0.26, skin);
  }
  m.box(0, 0.79, 0, 0.594, 0.59, 0.36, s.shirt, 'cloth');
  m.box(0, 0.78, 0, 0.596, 0.066, 0.372, 0x48382d);
  m.box(0, 1.35, 0, 0.232, 0.17, 0.23, skin);
  m.panel(0, 0.935, -0.19, 0.094, 0.415, s.tie);
  m.panel(-0.198, 1.049, -0.19, 0.167, 0.129, 0xe6e4ce);
  m.panel(-0.198, 1.109, -0.2, 0.134, 0.028, 0x383d54);
  m.box(0, 1.437, 0, 0.506, 0.495, 0.452, skin);
  m.box(0, 1.835, 0, 0.56, 0.149, 0.503, s.hair, 'cloth');
  const longHair = s.name === 'Pam';
  m.box(0, longHair ? 1.335 : 1.545, 0.163, 0.559, longHair ? 0.56 : 0.36, 0.19, s.hair);
  for (const side of [-1, 1]) {
    m.box(side * 0.266, 1.602, -0.03, 0.068, 0.16, 0.136, skin);
    m.box(side * 0.243, 1.709, -0.084, 0.058, 0.145, 0.282, s.hair);
  }
  if (longHair) m.box(0.136, 1.92, 0, 0.27, 0.142, 0.23, s.hair);
  if (s.name === 'Dale') m.box(-0.12, 1.92, -0.11, 0.35, 0.17, 0.29, s.hair, 'cloth');
  if (s.name === 'Bev') {
    m.box(0, 1.9, 0.08, 0.65, 0.2, 0.47, s.hair, 'cloth');
    for (const side of [-1, 1]) m.box(side * 0.292, 1.62, 0.056, 0.11, 0.34, 0.4, s.hair);
  }
  if (!face) {
    m.panel(0, 1.445, -0.237, 0.48, 0.38, skin);
    for (const side of [-1, 1]) m.panel(side * 0.113, 1.677, -0.246, 0.052, 0.057, 0x201e28);
    m.panel(0, 1.535, -0.249, 0.134, 0.021, 0x623b2c);
  } else m.panel(0, 1.445, -0.233, 0.5, 0.406, 0xffffff, face);
}

export class Worker {
  private readonly model: TransformNode;
  private readonly paint;
  private mouth = false;
  mood: Mood = 'neutral';
  passed = false;

  constructor(
    world: World,
    readonly spot: Coworker,
  ) {
    const texture = `face:${spot.name}`;
    this.paint = world.texture(texture, 28, 23, (c) => {
      const angry = this.mood === 'angry',
        happy = this.mood === 'happy';
      c.fillStyle = angry ? '#dc6145' : spot.skin;
      c.fillRect(0, 0, 28, 23);
      for (const side of [-1, 1]) {
        const x = 14 + side * 6;
        c.fillStyle = happy ? '#db775e' : angry ? '#af3d32' : '#b76d53';
        c.fillRect(x - 3, 13, 6, 1);
        c.fillStyle = '#f5f4e0';
        c.fillRect(x - 3, 6, 6, 5);
        c.fillStyle = '#32232a';
        c.fillRect(x - 1, 6, 3, 5);
        if (happy) {
          c.fillStyle = spot.skin;
          c.fillRect(x - 3, 6, 6, 5);
          c.fillStyle = '#32232a';
          c.fillRect(x - 2, 7, 4, 2);
          c.fillRect(x - 3, 8, 1, 2);
          c.fillRect(x + 2, 8, 1, 2);
        }
        for (let j = -3; j < 4; j++)
          c.fillRect(x + j, angry ? 4 - Math.round(j * side * 0.64) : happy ? 2 : 3, 1, 2);
        if (spot.name === 'Len' || spot.name === 'Bev') {
          c.strokeStyle = '#453a35';
          c.strokeRect(x - 4.5, 5.5, 9, 6);
          c.fillRect(12, 7, 4, 1);
        }
      }
      c.fillStyle = '#93523d';
      c.fillRect(13, 11, 2, 3);
      if (spot.name === 'Gus') {
        c.fillStyle = '#706151';
        c.fillRect(8, 13, 12, 2);
        c.fillRect(7, 14, 3, 2);
        c.fillRect(18, 14, 3, 2);
      }
      c.fillStyle = '#45252a';
      if (happy || angry) {
        const y = happy ? 18 : 16;
        c.fillRect(9, y, 10, this.mouth ? 4 : 2);
        for (let j = 0; j < 3; j++) {
          const dy = happy ? -j : j;
          c.fillRect(9 - j, y + dy, 2, 2);
          c.fillRect(17 + j, y + dy, 2, 2);
        }
        if (this.mouth) {
          c.fillStyle = '#fff0d7';
          c.fillRect(10, y + 1, 8, 1);
        }
      } else c.fillRect(10, 17, 8, this.mouth ? 4 : 1);
    });
    this.model = world.model(spot.name, (m) => person(m, spot, texture));
    this.reset();
  }

  express(mood: Mood, mouth: boolean) {
    if (mood === this.mood && mouth === this.mouth) return;
    this.mood = mood;
    this.mouth = mouth;
    this.paint();
  }

  reset() {
    this.passed = false;
    this.model.position.set(this.spot.x, 0, this.spot.z);
    this.model.rotation.y = this.spot.yaw;
    this.express('neutral', false);
  }

  face(p: Pose) {
    const yaw = bearing(p, this.spot);
    this.model.rotation.y = yaw;
    const r = Math.min(1.21, distance(p, this.spot));
    return pose(this.spot.x - r * Math.sin(yaw), this.spot.z - r * Math.cos(yaw), yaw, 0.151, 1.61);
  }
}

function workstation(m: Model, admin: boolean, i: number) {
  const plastic = 0xdad5bd;
  m.box(0, 0.035, 0.08, 2.22, 0.666, 0.89, 0xb6a488, 'wood');
  m.box(0, 0.7, 0, 2.38, 0.1, 1.25, 0xd4b485, 'wood');
  m.box(0, 0.8, 0, 0.7, 0.155, 0.45, 0xb0ac9e);
  m.box(0, 0.933, 0, 1.147, 0.91, 0.54, plastic, 'plaster');
  m.panel(0, 0.982, -0.275, 1.023, 0.774, 0x393638);
  if (admin)
    m.panel(0, screen.y - screen.height / 2, -0.286, screen.width, screen.height, 0xffffff, 'desktop');
  else {
    m.panel(0, 1.015, -0.286, 0.96, 0.71, 0x374754);
    for (let j = 0; j < 6; j++)
      m.panel(-0.115, 1.62 - j * 0.067, -0.293, 0.55 + 0.061 * ((i + j) % 3), 0.021, 0x9cbaac);
  }
  m.panel(0.46, 0.951, -0.283, 0.053, 0.028, 0x65c983);
  m.box(0, 0.8, -0.456, 0.94, 0.049, 0.277, plastic);
  for (let row = 0; row < 4; row++) {
    for (let k = 0; k < 14; k++)
      m.box((k - 6.5) * 0.062, 0.849, -0.548 + row * 0.06, 0.052, 0.016, 0.048, 0x9e9a91);
  }
  m.box(0.651, 0.8, -0.441, 0.237, 0.017, 0.256, 0x325578);
  m.box(0.651, 0.82, -0.441, 0.108, 0.058, 0.164, 0xe5dfca);
  m.box(0.905, 0.8, 0.028, 0.358, 0.703, 0.722, plastic);
  m.panel(0.905, 1.282, -0.34, 0.29, 0.065, 0x6f6e6b);
  m.panel(0.905, 1.154, -0.34, 0.29, 0.063, 0xa29f96);
  m.box(-0.897, 0.8, -0.31, 0.339, 0.11, 0.411, 0xe6e1d7);
  m.box(-0.859, 0.913, -0.29, 0.28, 0.02, 0.411, i % 2 ? 0xbca153 : 0x718db4);
  m.box(0, 0.07, -1.14, 0.13, 0.459, 0.12, 0x413c46);
  m.box(0, 0.482, -1.14, 0.64, 0.147, 0.59, 0x364468, 'cloth');
  m.box(0, 0.53, -1.416, 0.629, 0.53, 0.103, 0x435174, 'cloth');
  m.box(0, 0.051, -1.14, 0.72, 0.069, 0.13, 0x2f2f35);
}

function room(world: World) {
  for (const name of departments) {
    if (name === 'ADMIN') world.label(name, [name], 224, 58, '#233455', '#ffedae');
    else world.label(name, [name], 160, 42, '#495966', '#edeada');
  }
  world.label('company', ['INDEXMESH'], 264, 56, '#272f4c', '#e6eee8');
  world.label('floor', ['04'], 64, 64);
  world.texture('desktop', 256, 192, (c) => {
    c.fillStyle = '#008080';
    c.fillRect(0, 0, 256, 192);
    c.fillStyle = 'silver';
    c.fillRect(0, 178, 256, 14);
    c.fillRect(12, 9, 20, 16);
    c.fillRect(17, 25, 10, 3);
    c.fillStyle = 'navy';
    c.fillRect(14, 11, 16, 11);
    c.fillStyle = 'white';
    for (const y of [13, 16, 19]) c.fillRect(16, y, 12, 1);
    c.fillStyle = '#ffe15f';
    c.fillRect(18, 12, 2, 3);
    c.fillRect(24, 15, 2, 3);
    c.fillRect(20, 18, 2, 3);
    c.fillStyle = 'white';
    c.font = 'bold 9px Arial, sans-serif';
    c.fillText('Settings', 4, 39);
    c.fillStyle = 'black';
    c.fillText('IndexMesh', 5, 189);
  });
  const floor = world.floor;
  world.model('fourth floor', (m) => {
    m.ground(0, 0, 17.25, 28, 37.5, 0x79777d, 'carpet');
    m.ground(0, 3.12, 17.25, 28, 37.5, 0xdad7c8, 'ceiling');
    for (const x of [-12, -8, -4, 0, 4, 8, 12])
      for (let i = 0; i < 9; i++) {
        const z = 1.7 + i * 4;
        m.box(x, 3.04, z, 0.73, 0.081, 1.86, 0xb4b4af);
        m.ground(x, 3.031, z, 0.64, 1.78, 0xfffff0);
        m.ground(x, 3.022, z, 0.024, 1.77, 0xd3cec3);
      }
    for (const s of [-1, 1]) {
      m.solid(s * 14.11, 0, 17.25, 0.22, 3.2, 38, 0xddd6c7, 'plaster');
      m.solid(0, 0, 17.25 + s * 18.85, 28.4, 3.2, 0.2, 0xd6d2bf, 'plaster');
      for (const z of [2, 8, 14, 20, 26, 32]) windowPane(m, 13.99 * s, z, s * half, 3.81);
      m.box(s * 1.22, 0, -1.37, 0.144, 2.66, 0.31, 0x494954);
      m.box(s * 0.584, 0.01, -1.39, 1.147, 2.537, 0.19, 0xa7a8a4, 'plaster');
      m.box(s * 0.937, 0.013, -1.283, 0.044, 2.52, 0.012, 0xb8b9b6);
      plant(m, s * 13.17, 35.11);
      plant(m, s * 4.89, -0.76);
      floor.block(s * 13.17, 35.11, 0.55, 0.55);
      floor.block(s * 4.89, -0.76, 0.55, 0.55);
      for (let i = 0; i < 4; i++) {
        const x = s * (5.2 + i * 1.06);
        m.box(x, 0, 35.46, 1.03, 1.7, 1.03, 0x716f66);
        for (let j = 0; j < 4; j++) {
          m.box(x, 0.085 + j * 0.4, 34.93, 0.95, 0.365, 0.07, 0xa49e8c);
          m.box(x, 0.24 + j * 0.4, 34.87, 0.29, 0.06, 0.08, 0x4e4b46);
        }
        floor.block(x, 35.46, 1.03, 1.19);
      }
    }
    m.box(0, 2.54, -1.37, 2.58, 0.16, 0.3, 0x494954);
    m.box(0, 2.69, -1.36, 0.82, 0.24, 0.17, 0x272932);
    m.panel(0, 2.745, -1.25, 0.32, 0.122, 0xf5ae53);
    m.box(-1.66, 0.94, -1.39, 0.28, 0.74, 0.15, 0x44434a);
    m.panel(-1.66, 1.19, -1.296, 0.131, 0.131, 0xce8544);
    m.at(1.86, 1.53, -1.368, Math.PI, () => m.panel(0, 0, 0, 0.58, 0.58, 0xffffff, 'floor'));
    m.panel(0, 1.48, 35.95, 2.52, 0.59, 0xffffff, 'company');
    clock(m, 0, 35.96);
    landscape(m, -6.98, -1.44, Math.PI);
    landscape(m, 6.98, -1.44, Math.PI);
    function partition(x: number, z: number, w: number, d: number) {
      m.solid(x, 0, z, w, 1.58, d, 0xaeaaa3, 'cloth');
      m.box(x, 0.045, z, w + 0.016, 0.125, d + 0.016, 0x525560);
      m.box(x, 1.52, z, w + 0.035, 0.094, d + 0.035, 0x465663);
      m.box(x, 1.34, z, w + 0.023, 0.056, d + 0.023, 0x818284);
    }
    for (const s of [-1, 1])
      for (const [row, z] of rows.entries()) {
        partition(s * 6.4, z + 4.32, 8.82, 0.13);
        for (const x of [2.05, 4.95, 7.85, 10.75]) partition(s * x, z + 2.16, 0.13, 4.32);
        for (const [col, center] of columns.entries()) {
          const x = s * center;
          const i = ((s === 1 ? rows.length : 0) + row) * columns.length + col;
          const name = departments[i];
          const admin = name === 'ADMIN';
          const sign = x - s * 0.66;
          partition(sign, z, 1.37, 0.13);
          m.box(sign, 1.086, z - 0.1, 1.28, 0.36, 0.1, 0x544d42);
          m.panel(sign, 1.106, z - 0.162, 1.24, 0.32, 0xffffff, name);
          m.at(x, 0, z + deskOffset, 0, () => workstation(m, admin, i));
          floor.block(x, z + deskOffset, 2.4, 1.29);
          if (!admin && i % 4 !== 1) {
            m.at(x, -0.46, z + 2.23, Math.PI, () => person(m, staff[i % staff.length]));
            floor.block(x, z + 2.23, 0.67, 0.8);
          }
        }
      }
  });
}

export class Office {
  readonly workers: Worker[];

  constructor(readonly world: World) {
    room(world);
    this.workers = staff.map((coworker) => new Worker(world, coworker));
  }

  reset() {
    for (const worker of this.workers) worker.reset();
  }

  encounter(p: Pose) {
    if (this.workers.filter((w) => w.passed).length >= 3) return;
    return this.workers.find(
      (w) => !w.passed && distance(w.spot, p) < 2.03 && this.world.floor.visible(p, w.spot),
    );
  }

  allows(x: number, z: number) {
    return this.world.floor.clear(x, z) && this.workers.every((w) => distance({ x, z }, w.spot) > 0.52);
  }

  canSit(p: Pose) {
    return p.z < screen.z && Math.abs(p.x - screen.x) < 1.38 && inReach(p, screen, 2.65, 1.17);
  }

  sit(from: Pose, t: number, preview: DesktopPreview) {
    if (t < 0.89) return blend(from, seated, ease(t / 0.89));
    // Once the camera is square to the monitor, project the real desktop onto it.
    const focalLength = innerHeight / (2 * Math.tan(this.world.camera.fov / 2));
    const depth = focalLength * Math.min(screen.width / innerWidth, screen.height / innerHeight);
    const eye = blend(seated, { ...seated, z: screen.z - depth }, ease((t - 0.89) / 1.22));
    const pixels = focalLength / (screen.z - eye.z);
    preview({ width: screen.width * pixels, height: screen.height * pixels });
    return eye;
  }
}
