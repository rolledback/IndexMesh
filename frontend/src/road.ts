import { type Model, type Pose, World, blend, ease, half, pose, random } from './world';
import { Lane } from './lane';
import { asphalt, grass, paving, sedan, tree } from './scenery';

export const ramp = 78;
const junction = -74;
const mainStart = junction - 4.75;
const straightZ = -130;
const officeX = 170;
const lotZ = -187;
const lot = 151;
const space = lot + 23;
const bayWidth = 4.5;
const bayCenter = bayWidth / 2;
const adminBay = { x: officeX - bayCenter, z: lotZ - (space - lot) };

const feeders = [-1, 1].map(
  (s) => new Lane('feeder', [s * ramp, 0], [s * 96, 0, 12], [s * 96, junction, 15], [s * 6, junction]),
);
const main = new Lane('main', [0, mainStart], [0, straightZ, 18], [officeX, straightZ, 18], [officeX, lotZ]);

export function roadPhase(p: Pose) {
  if (p.z <= lotZ) return 'parking';
  if (p.z <= junction - 13) return 'highway';
  if (Math.abs(p.x) >= ramp || p.z < -54) return 'feeder';
  return 'driving';
}

export function betweenBends(p: Pose) {
  return p.x >= 24 && p.x < 150 && Math.abs(p.z - straightZ) < 8;
}

export function roadPoint(phase: string) {
  if (phase === 'parking') return pose(adminBay.x, lotZ - 5, Math.PI, 0.145, 1.41);
  if (phase === 'feeder') return pose(96, -14, Math.PI, 0.145, 1.41);
  return pose(25, straightZ - bayCenter, half, 0.145, 1.41);
}

export function parked(p: Pose, speed: number) {
  return (
    Math.abs(p.z - adminBay.z) <= 3.15 &&
    Math.abs(p.x - adminBay.x) <= bayCenter - 0.1 &&
    Math.abs(speed) < 1.8
  );
}

export function roadAllows(x: number, z: number) {
  if (z > mainStart) {
    if (Math.abs(x) < 7.2) return z <= junction + 5.85;
    return feeders.some((path) => path.contains(x, z, 1.25));
  }
  if (z > lotZ) return main.contains(x, z, 1.2);
  const across = Math.abs(x - officeX);
  if (z < adminBay.z - 1.38 || across > 19) return false;
  return z > adminBay.z + 3 || across < 13.7;
}

function building(m: Model) {
  m.box(0, 0, 201, 46, 16.3, 22, 0xc4b7a7, 'concrete');
  m.box(0, 16.3, 201, 47, 0.6, 22.8, 0x8f8584);
  for (let floor = 0; floor < 4; floor++) {
    const y = floor * 4 + 0.92;
    m.panel(0, y, 189.93, 44, 2.32, 0x343c49);
    for (let j = -8; j <= 8; j++) {
      m.panel(2.53 * j, y + 0.08, 189.88, 2.41, 2.14, (j + floor) % 3 === 0 ? 0x556977 : 0x637989);
      m.panel(2.53 * j, y + 1.78, 189.83, 2.41, 0.44, 0x768492);
    }
    m.box(0, y - 0.19, 189.96, 45, 0.22, 0.56, 0x978d86);
  }
  m.box(0, 0.08, 190, 7.5, 3.44, 1.23, 0x2d3645);
  for (const x of [-1.05, 1.05]) {
    m.box(x, 0.08, 189.31, 2.06, 2.9, 0.2, 0xb8b2a4);
    m.panel(x, 0.24, 189.187, 1.84, 2.59, 0x4c5b69);
    m.box(x * 0.35, 1, 189.1, 0.09, 0.6, 0.16, 0xddd8d2);
  }
  m.box(0, 3.16, 187.6, 12, 0.62, 5.5, 0xddd3c5);
  m.panel(0, 3.12, 184.79, 5.5, 0.74, 0xffffff, 'company');
  for (const s of [-1, 1]) {
    m.box(s * 5.48, 0.06, 185.5, 0.5, 3.15, 0.5, 0xafa598, 'concrete');
    for (let i = 0; i < 7; i++) m.box(s * (8 + i * 2.1), 0.07, 186, 2, 0.95, 1.9, 0x526036, 'grass');
  }
}

function parkingLot(m: Model) {
  m.ground(0, 0.052, 171, 44, 40, asphalt, 'road');
  m.ground(0, 0.07, 184.7, 47, 12, paving, 'concrete');
  for (let i = -4; i <= 4; i++) m.ground(i * bayWidth, 0.068, space, 0.115, 8, 0xe8e2d5);
  for (let i = -4; i < 4; i++) {
    const x = (i + 0.5) * bayWidth;
    m.box(x, 0.06, space + 3.19, 2.45, 0.21, 0.31, 0xc9c4b9, 'concrete');
    if (i === -4 || i === 3) m.at(x, 0.03, space, Math.PI, () => sedan(m, i === 3 ? 0x823c32 : 0xaca493));
  }
  m.ground(bayCenter, 0.065, space - 4, bayWidth, 0.17, 0xf4c346);
  m.box(bayCenter, 0.04, space + 4.91, 0.12, 2.4, 0.12, 0x595657);
  m.box(bayCenter, 1.15, space + 4.91, 1.78, 1.64, 0.11, 0x756d61);
  m.panel(bayCenter, 1.16, space + 4.83, 1.75, 1.61, 0xffffff, 'adminParking');
  building(m);
}

function feederVerge(m: Model) {
  const rand = random(581);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 14; i++) {
      const z = 26 - i * 6.1;
      tree(m, s * (105 + rand() * 2), z, 6.5 + rand() * 3);
      if (z > 10 || z < -18) tree(m, s * 87, z, 7 + rand() * 2);
    }
  }
}

function verge(m: Model) {
  const rand = random(94);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 13; i++) {
      const x = 13 + i * 6.45;
      tree(m, s * x, junction - 9 - rand() * 2, 6 + rand() * 3);
      if (x > 57) tree(m, s * x, -60 + rand(), 7 + rand() * 4);
    }
    for (let i = 0; i < 5; i++) tree(m, s * 10, -86 - i * 6.25, 8 + rand() * 2);
    for (let i = 0; i < 6; i++) tree(m, officeX + s * 11, -149 - i * 6.15, 7 + rand() * 4);
    for (let i = 0; i < 5; i++) tree(m, officeX + s * 24, lotZ - i * 8, 7 + rand() * 4);
  }
  // The inside banks hide both the next straight and the office beyond it.
  for (let i = 0; i < 2; i++) {
    const x = i ? officeX - 18 : 18,
      z = straightZ + (i ? -18 : 18);
    m.at(x, 0, z, i * Math.PI, () => {
      const ridge = [
        [-9.5, 0],
        [-5, 3.6],
        [1, 5.1],
        [15, 6.7],
        [42, 5.5],
        [64, 6.4],
        [84, 4],
        [99, 0],
      ];
      for (let j = 1; j < ridge.length; j++) {
        const [a, h] = ridge[j - 1],
          [b, k] = ridge[j];
        m.face([a, 0, -6.25], [b, 0, -6.25], [b, k, 2], [a, h, 2], 0x728843, 'grass', 1, true);
        m.face([a, h, 2], [b, k, 2], [b, 0, 24], [a, 0, 24], 0x596f39, 'grass', 1, true);
        for (let t = a; t < b; t += 5.3) {
          m.at(t, h + ((k - h) * (t - a)) / (b - a) - 0.45, 2, 0, () => tree(m, 0, 0, 6 + rand() * 5));
        }
      }
      for (let j = 0; j <= 12; j++) {
        const t = (j * half) / 12;
        const dx = -Math.cos(t),
          dz = -Math.sin(t);
        if (j % 2 === 0) {
          tree(m, 6 * dx, 6 * dz, 7 + rand() * 4);
          tree(m, 28 * dx, 28 * dz, 7 + rand() * 4);
        }
      }
    });
  }
}

function terrain(m: Model) {
  const start = 18,
    end = officeX - 18,
    mid = (start + end) / 2;
  m.ground(start - 310, 0, 0, 620, 1100, grass, 'grass');
  m.ground(end + 310, 0, 0, 620, 1100, grass, 'grass');
  m.ground(mid, 0, straightZ, end - start, 13.6, grass, 'grass');
  for (const s of [-1, 1]) {
    m.ground(mid, 0, straightZ + s * 311.7, end - start, 600, grass, 'grass');
    const lip = straightZ + s * 6.8,
      bottom = straightZ + s * 9.1,
      bank = straightZ + s * 11.7;
    m.face(
      [start, 0, lip],
      [end, 0, lip],
      [end, -1.29, bottom],
      [start, -1.29, bottom],
      0x69812e,
      'grass',
      1,
      true,
    );
    m.face(
      [start, -1.29, bottom],
      [end, -1.29, bottom],
      [end, 0, bank],
      [start, 0, bank],
      0x637838,
      'grass',
      1,
      true,
    );
    for (const x of [start, end])
      m.triangle([x, 0, lip], [x, 0, bank], [x, -1.29, bottom], 0x637838, 'grass');
  }
}

export function commute(world: World) {
  world.label('adminParking', ['ADMIN', 'PARKING', 'ONLY'], 192, 172, '#fff9e9', '#a82118');
  world.label('company', ['INDEXMESH'], 256, 40, '#253444', '#f1ebdd');
  for (const side of ['stop', 'signBack'])
    world.texture(side, 64, 64, (c) => {
      const back = side === 'signBack';
      c.fillStyle = back ? '#838889' : '#bc3027';
      c.strokeStyle = back ? '#63696e' : '#fff8eb';
      c.lineWidth = 3;
      c.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = ((i + 0.5) * Math.PI) / 4;
        c.lineTo(32 + 32 * Math.cos(a), 32 + 32 * Math.sin(a));
      }
      c.closePath();
      c.fill();
      c.stroke();
      if (back) return;
      c.fillStyle = '#fff8eb';
      c.font = 'bold 18px Arial';
      c.textAlign = 'center';
      c.fillText('STOP', 32, 39, 50);
    });
  world.model('terrain', (m) => {
    terrain(m);
    main.draw(m);
    verge(m);
    const rand = random(10);
    for (const s of [-1, 1]) {
      for (let x = 22; x < 150; x += 7.55) {
        tree(m, x, straightZ + s * (12.8 + rand() * 1.5), 6.5 + rand() * 3.8);
        tree(m, x + 2.8, straightZ + s * (16 + rand() * 5.7), 7.1 + rand() * 5);
        m.box(x, 0, straightZ + s * 6.35, 0.11, 0.69, 0.1, 0xe5dfcd);
        m.box(x, 0.55, straightZ + s * 6.35, 0.127, 0.12, 0.113, 0xb8542e);
      }
    }
    m.at(officeX, 0, lotZ + lot, Math.PI, () => parkingLot(m));
  });
  return world.model('feeder roads', (m) => {
    for (const path of feeders) path.draw(m);
    m.ground(0, 0.052, junction, 12, 9.5, asphalt, 'road');
    for (const side of [-1, 1]) {
      m.ground(7 * side, 0.067, junction + side * 2.34, 0.32, 4.58, 0xf6ecce);
      m.at(8.35 * side, 0, junction + side * 6.62, -side * half, () => {
        m.box(0, 0, 0, 0.103, 2.25, 0.103, 0x85837d);
        m.panel(0, 1.54, -0.069, 1.1, 1.1, 0xffffff, 'stop');
        m.panel(0, 1.54, -0.055, 1.1, 1.1, 0xffffff, 'signBack');
      });
    }
    feederVerge(m);
  });
}

export function eyelids(t: number) {
  const blink = (start: number, length: number) => Math.sin(Math.PI * ease((t - start) / length));
  return 0.3 * blink(0.65, 1.1) + 0.54 * blink(2, 1.4) + 0.83 * blink(3.72, 1.7) + ease((t - 5.6) / 1.5);
}

export function ditch(from: Pose, t: number) {
  const edge = from.z > straightZ ? -1 : 1;
  const end = pose(from.x + 10, straightZ - edge * 9.18, half + edge * 0.98, 0.46, 0.36);
  end.roll = edge * 0.59;
  const p = blend(from, end, ease(t / 1.32));
  if (t > 1.05) {
    const shake = Math.exp(-5 * (t - 1.05));
    p.pitch += Math.sin(65 * t) * 0.18 * shake;
    p.roll += Math.sin(41 * t) * 0.24 * shake;
  }
  return p;
}
