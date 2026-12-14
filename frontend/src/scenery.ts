import { type Model, type Vertex, type World, half, random } from './world';

export const grass = 0x879b3c;
export const asphalt = 0x6a646b;
export const paving = 0xc1b8b4;

export function morning(world: World) {
  world.scene.clearColor.set(0.35, 0.58, 0.88, 1);
  for (const east of [false, true]) {
    world.texture(east ? 'sunrise' : 'sky', 240, 132, (c) => {
      const sky = c.createLinearGradient(0, 0, 0, 96);
      sky.addColorStop(0, '#5994e0');
      sky.addColorStop(0.61, '#94bce8');
      sky.addColorStop(0.89, '#f5c2a4');
      sky.addColorStop(1, '#ffddac');
      c.fillStyle = sky;
      c.fillRect(0, 0, 240, 132);
      if (!east) return;
      const glow = c.createRadialGradient(144, 77, 5, 144, 77, 38);
      glow.addColorStop(0, '#ffeca1');
      glow.addColorStop(1, '#ffe4a700');
      c.fillStyle = glow;
      c.fillRect(0, 0, 240, 132);
      c.fillStyle = '#fffbd1';
      c.beginPath();
      c.arc(144, 77, 5, 0, Math.PI * 2);
      c.fill();
    });
  }
  world.sky = world.model('morning sky', (m) => {
    for (let i = 0; i < 4; i++)
      m.at(0, 0, 0, i * half, () => m.panel(0, -60, 200, 400, 220, 0xffffff, i === 1 ? 'sunrise' : 'sky'));
  });
}

export function foliage(world: World) {
  world.texture('leaves', 32, 36, (ctx) => {
    const rand = random(413);
    for (let y = 0; y < 36; y++) {
      for (let x = 0; x < 32; x++) {
        const r = Math.hypot((x - 16) / 15, (y - 19) / 17);
        if (r > 1.05 - rand() * 0.16 - Math.max(0, 14 - y) * 0.006) continue;
        const n = Math.floor(
          50 +
            rand() * 35 +
            22 * Math.sin(Math.floor(x / 3) * 5 + Math.floor(y / 4) * 7) +
            (36 - y) * 0.74 -
            x * 0.57,
        );
        ctx.fillStyle = `rgb(${n},${n + 14},${n * 0.47})`;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  });
}

export function tree(m: Model, x: number, z: number, h: number, shade = 0xffffff) {
  m.at(x, 0, z, 0, () => {
    m.disc(-h * 0.33, 0.012, h * 0.07, h * 0.43, h * 0.16, 0x536333, 'grass');
    m.box(0, 0, 0, h * 0.054, h * 0.54, h * 0.064, 0x705036, 'bark');
    for (let i = 0; i < 4; i++)
      m.at(0, 0, 0, (i * Math.PI) / 4, () => {
        m.panel(0, h * 0.41, 0, h * 0.55, h * 0.61, shade, 'leaves');
      });
  });
}

function window(m: Model, x: number, z: number, w: number, shutters: number) {
  m.box(x, 0.86, z, w + 0.14, 1.43, 0.08, 0xe2dcd1);
  m.panel(x, 0.925, z - 0.047, w, 1.3, 0x525967);
  m.panel(x, 1.61, z - 0.05, w, 0.61, 0x717584);
  m.box(x, 0.92, z - 0.066, 0.043, 1.32, 0.045, 0xe3e2dc);
  m.box(x, 1.54, z - 0.068, w, 0.044, 0.045, 0xf1ece5);
  for (const s of [-1, 1]) {
    m.box(x + s * (w / 2 + 0.207), 0.86, z, 0.268, 1.43, 0.09, shutters, 'siding');
  }
}

function gable(
  m: Model,
  x: number,
  y: number,
  z: number,
  span: number,
  rise: number,
  paint: number,
  roof: number,
) {
  m.triangle([x + span, y, z], [x - span, y, z], [x, y + rise, z], paint, 'siding');
  for (const side of [-1, 1]) {
    const edge = x + side * (span + 0.18);
    m.face(
      [x, y + rise + 0.06, z - 0.23],
      [x, y + rise + 0.06, z + 4.45],
      [edge, y, z + 4.45],
      [edge, y, z - 0.23],
      roof,
      'shingles',
      side === 1 ? 0.84 : 1,
    );
    m.face(
      [x, y + rise + 0.06, z - 0.23],
      [edge, y, z - 0.23],
      [edge, y - 0.1, z - 0.23],
      [x, y + rise - 0.04, z - 0.23],
      0xebe6db,
    );
  }
}

export function house(m: Model, x: number, z: number, yaw: number, design: number | 'home', run: number) {
  const home = design === 'home';
  const n = home ? 0 : design;
  const paint = home
    ? 0xb74939
    : [
        0xd8c79b, 0xddd8d1, 0x95b2ac, 0xbab5ad, 0xeddabf, 0xa3b0c9, 0xc18c6a, 0x879d85, 0xe5b774, 0xb18c8c,
        0x8d9bab,
      ][n % 11];
  const roof = home ? 0x383546 : [0x67524b, 0x4a4545, 0x5c5657, 0x58453b][n % 4];
  const trim = home ? 0x263d52 : [0x3b4a49, 0x55413a, 0x485462][n % 3];
  const side = n % 2 ? -1 : 1;
  const garage = side * 2.48,
    door = -side * 1.61;
  const ridge = home ? 5.65 : [4.63, 4.02, 4.34, 4.87, 3.38, 5.25][n % 6];
  const hip = n % 4 === 1 ? 3.64 : 0;
  const siding = n === 6 || n === 9 ? 'brick' : 'siding';
  const carport = n === 4 || n === 7;
  m.at(x, 0, z, yaw, () => {
    // Extend beneath the asphalt, including the far corners of radial driveways.
    m.ground(garage, 0.034, -run / 2, 4.35, run, 0xb3aaa6, 'concrete');
    m.ground(side * 0.37, 0.037, -1.56, 5.18, 1.03, paving, 'concrete');
    m.ground(door, 0.035, -0.78, 1.06, 1.8, paving, 'concrete');
    m.box(0, 0, 4.3, 10.6, 2.94, 8.6, paint, siding);
    m.box(0, 0.01, 4.3, 10.65, 0.17, 8.66, 0x9d9790, 'concrete');
    m.box(0, 2.8, 4.3, 10.92, 0.15, 8.86, home ? 0xefe6cc : 0x71635b);
    for (const s of [-1, 1]) {
      const edge = 4.3 + 4.63 * s;
      m.face(
        [-5.59 + hip, ridge, 4.3],
        [5.59 - hip, ridge, 4.3],
        [5.59, 2.87, edge],
        [-5.59, 2.87, edge],
        roof,
        'shingles',
      );
      const end = s * 5.59;
      m.triangle(
        [end, 2.87, 8.93],
        [end, 2.87, -0.33],
        [s * (5.59 - hip), ridge, 4.3],
        hip ? roof : paint,
        hip ? 'shingles' : 'siding',
        0.85,
      );
      m.at(s * 5.33, 0, 4.4, -s * half, () => window(m, 0, 0, 1.35, trim));
    }
    m.box(garage, 0, -0.31, 5.55, 2.89, 0.8, paint, siding);
    if (n % 4 === 0 || n % 4 === 3) gable(m, garage, 2.87, -0.72, 2.87, 1.35, paint, roof);
    else m.box(garage, 2.74, -0.41, 5.77, 0.22, 0.95, roof, 'shingles');
    m.panel(garage, 0.04, -0.734, 4.59, 2.46, 0xa09892);
    m.panel(garage, 0.04, -0.743, 4.38, 2.31, 0xded7cf, 'plaster');
    const doorColor = [0xd7ceca, 0xe4dfce, 0x889c99, 0x887467, 0xbdc0c2][n % 5];
    for (let i = 0; i < 5; i++)
      for (let j = 0; j < 4; j++) {
        const cx = garage + (i - 2) * 0.865,
          cy = 0.16 + j * 0.55;
        m.panel(cx, cy, -0.751, 0.736, 0.412, 0xc5bcb8);
        m.panel(cx, cy + 0.032, -0.759, 0.66, 0.317, j === 3 && n % 3 === 2 ? 0x686975 : doorColor);
      }
    if (carport) {
      m.box(garage, 2.51, -2.43, 5.04, 0.2, 4.21, roof, 'wood');
      for (const dx of [-2.35, 2.35]) m.box(garage + dx, 0, -4.38, 0.17, 2.53, 0.17, 0xe5e0cc);
    } else if (n === 1 || n === 5 || n === 9) {
      m.box(garage, 0.04, -0.79, 0.18, 2.33, 0.09, trim);
      for (const dx of [-1.08, 1.08]) m.box(garage + dx, 0.82, -0.81, 0.24, 0.08, 0.08, 0x3c3838);
    }
    m.box(door, 0, -0.075, 1.32, 2.44, 0.18, 0xede4d4);
    m.panel(door, 0.05, -0.175, 1.11, 2.26, trim, 'wood');
    m.panel(door, 1.49, -0.19, 0.78, 0.49, 0x83848e);
    m.box(door + 0.39, 1, -0.21, 0.092, 0.1, 0.065, 0xd2aa61);
    m.box(door, 0, -0.54, 1.75, 0.13, 1.11, 0xaaa29c, 'concrete');
    const bay = n === 1 || n === 3 || n === 8;
    if (bay) {
      m.box(-side * 3.8, 0.33, -0.43, 2.43, 2.21, 0.88, paint, siding);
      m.box(-side * 3.8, 2.54, -0.45, 2.66, 0.18, 1.14, roof, 'shingles');
    }
    window(m, -side * 3.8, bay ? -0.9 : -0.05, 1.65, trim);
    if (n === 5 || n === 8 || n === 10) {
      m.box(-side * 2.74, 2.83, 3.18, 5.05, 1.98, 6.25, paint, siding);
      gable(m, -side * 2.74, 4.8, 0.04, 2.52, 1.35, paint, roof);
      m.at(-side * 2.74, 2.22, 0.01, 0, () => window(m, 0, 0, 2.16, trim));
    }
    if (n === 3 || n === 7 || n === 9) {
      m.box(-side * 3.8, 0.68, -1.03, 2.17, 0.39, 0.42, 0x82503a, 'wood');
      for (let i = 0; i < 7; i++) {
        m.box(-side * 3.8 - 0.84 + i * 0.28, 1.07, -1.03, 0.24, 0.13, 0.23, 0x486732);
        m.box(-side * 3.8 - 0.84 + i * 0.28, 1.2, -1.03, 0.12, 0.086, 0.12, i % 2 ? 0xefa04c : 0xf1c4ac);
      }
    }
    if (home || n % 4 === 2) {
      m.box(-side * 2.79, 0, -0.86, 5.29, 0.21, 1.77, 0xb6987e, 'wood');
      m.box(-side * 2.79, 2.54, -0.86, 5.47, 0.18, 2.02, roof, 'shingles');
      for (const post of [0.53, 2.64, 5.1]) m.box(-side * post, 0.17, -1.56, 0.144, 2.4, 0.144, 0xfffae9);
      gable(m, -side * 2.79, 2.7, -1.84, 2.55, home ? 2.43 : 1.19, paint, roof);
    }
    if (home || n % 4 === 3) {
      m.box(-side * 4.4, 2.85, 3.91, 0.92, ridge - 2.05, 0.95, 0x8a5041, 'siding');
      m.box(-side * 4.4, ridge + 0.81, 3.91, 1.06, 0.19, 1.1, 0x63463e);
    }
    if (home) {
      m.box(-2.79, 2.76, -1.89, 1.36, 1.39, 0.2, paint, 'siding');
      m.panel(-2.79, 2.98, -2.01, 1.05, 1, 0xfff4de);
      for (const s of [-1, 1]) m.panel(-2.79 + s * 0.228, 3.05, -2.02, 0.38, 0.86, 0x465261);
      m.ground(door, 0.036, -run / 2, 1.42, run, paving, 'concrete');
    }
  });
}

function wheel(m: Model) {
  const point = (i: number, z: number, radius = 0.359): Vertex => {
    const angle = ((i + 0.5) * Math.PI) / 6;
    return [Math.sin(angle) * radius, Math.cos(angle) * radius, z];
  };
  for (let i = 0; i < 12; i++) {
    const front = point(i, -0.125);
    const next = point(i + 1, -0.125);
    m.face(front, next, point(i + 1, 0.125), point(i, 0.125), 0x24232a);
    m.triangle(front, next, [0, 0, -0.125], 0x18181e);
    m.triangle(
      point(i, -0.135, 0.21),
      point(i + 1, -0.135, 0.21),
      [0, 0, -0.135],
      i % 2 ? 0x97969a : 0xb6b5b2,
    );
  }
  m.panel(0, -0.066, -0.14, 0.132, 0.132, 0x504f54);
}

export function sedan(m: Model, color: number) {
  m.ground(0, 0.048, 0, 2.12, 4.36, 0x393736);
  m.box(0, 0.32, 0, 1.97, 0.52, 4.22, color, 'plaster');
  m.box(0, 0.79, 0.08, 1.89, 0.13, 3.67, color);
  m.box(0, 0.9, -0.16, 1.74, 0.57, 2.06, 0x323945);
  m.box(0, 1.43, -0.16, 1.78, 0.08, 2.03, color);
  for (const s of [-1, 1]) {
    const bottom = -0.16 + s * 1.55,
      top = -0.16 + s * 0.99;
    m.face([-0.86, 1.45, top], [0.86, 1.45, top], [0.91, 0.909, bottom], [-0.91, 0.909, bottom], 0x536475);
    for (const side of [-1, 1]) {
      m.triangle(
        [side * 0.86, 1.45, top],
        [side * 0.91, 0.907, bottom],
        [side * 0.869, 0.907, top],
        0x303748,
      );
      m.face(
        [side * 0.844, 1.45, top],
        [side * 0.9, 1.45, top],
        [side * 0.94, 0.909, bottom],
        [side * 0.878, 0.909, bottom],
        color,
      );
      m.box(side * 0.69, 0.57, s * 2.116, 0.51, 0.18, 0.045, s < 0 ? 0xb33526 : 0xf7e6ad);
      m.at(side * 0.96, 0.37, s * 1.34, -side * half, () => wheel(m));
    }
    m.box(0, 0.3, s * 2.12, 2.02, 0.16, 0.145, 0x383940);
    m.box(0, 0.51, s * 2.13, 0.48, 0.22, 0.054, 0xe8dfc3);
    m.box(s * 0.873, 0.91, -0.255, 0.08, 0.55, 0.105, color);
    m.box(s * 1.02, 0.98, 0.83, 0.26, 0.134, 0.13, color);
    for (const z of [-0.96, -0.054]) m.box(s * 0.991, 0.74, z, 0.036, 0.052, 0.235, 0x30303b);
  }
}

export function mailbox(m: Model) {
  m.box(0, 0, 0, 0.148, 0.98, 0.151, 0x725137, 'bark');
  m.box(0, 0.89, 0, 0.45, 0.095, 0.162, 0x64482e, 'wood');
  m.box(0, 0.98, 0, 0.64, 0.326, 0.354, 0xb9ada5, 'plaster');
  m.box(0, 1.306, 0, 0.642, 0.045, 0.301, 0xc4b9b7);
  m.box(0, 1.35, 0, 0.643, 0.032, 0.222, 0xc9bfb7);
  m.box(0.32, 1.003, 0, 0.033, 0.31, 0.329, 0x9e9594);
  for (const s of [-1, 1]) {
    m.box(0.16, 1.084, s * 0.19, 0.049, 0.173, 0.027, 0xa72822);
    m.box(0.064, 1.19, s * 0.19, 0.223, 0.074, 0.031, 0xc3241b);
  }
}
