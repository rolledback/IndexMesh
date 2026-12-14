import { type Model, half } from './world';

export function plant(m: Model, x: number, z: number, y = 0) {
  m.box(x, y, z, 0.38, 0.47, 0.38, 0x9a5141, 'cloth');
  m.box(x, y + 0.4, z, 0.46, 0.12, 0.46, 0xba7459);
  m.box(x, y + 0.51, z, 0.4, 0.02, 0.4, 0x3d3228);
  for (let i = 0; i < 9; i++) {
    m.at(x, y + 0.5, z, i * 2.4, () => {
      const h = 0.52 + (i % 4) * 0.17;
      m.triangle([0, h, 0.47], [0.13, h - 0.07, 0.24], [-0.13, h - 0.07, 0.24], 0x748842);
      m.face(
        [-0.13, h - 0.07, 0.24],
        [0.13, h - 0.07, 0.24],
        [0.04, 0, 0],
        [-0.04, 0, 0],
        i % 2 ? 0x426443 : 0x576c39,
      );
    });
  }
}

export function windowPane(m: Model, x: number, z: number, yaw: number, w: number, tint = 0x91b5de) {
  m.at(x, 0, z, yaw, () => {
    m.box(0, 0.89, 0, w + 0.16, 1.62, 0.09, 0xe1ded1);
    m.panel(0, 0.97, -0.05, w, 1.45, tint);
    m.panel(0, 0.97, -0.055, w, 0.32, 0x80a070);
    for (let i = 0; i < 6; i++) m.box(0, 2.05 + i * 0.07, -0.12, w + 0.04, 0.052, 0.09, 0xf0edd8);
    m.box(0, 0.94, -0.08, 0.055, 1.53, 0.07, 0xf5f0e8);
    m.box(0, 0.87, -0.1, w + 0.22, 0.09, 0.25, 0xf1eadb);
  });
}

export function clock(m: Model, x: number, z: number, yaw = 0) {
  m.at(x, 2.1, z, yaw, () => {
    m.box(0, 0, 0, 0.51, 0.51, 0.08, 0x483d39);
    m.panel(0, 0.037, -0.045, 0.44, 0.44, 0xfff9db);
    for (let i = 0; i < 12; i++) {
      m.panel(
        0.186 * Math.sin((i * half) / 3),
        0.244 + 0.186 * Math.cos((i * half) / 3),
        -0.05,
        0.018,
        0.024,
        0x392e2b,
      );
    }
    m.panel(0, 0.25, -0.054, 0.019, 0.154, 0x252233);
    m.face(
      [-0.012, 0.27, -0.055],
      [0.012, 0.25, -0.055],
      [-0.084, 0.154, -0.055],
      [-0.108, 0.17, -0.055],
      0x252233,
    );
  });
}

export function landscape(m: Model, x: number, z: number, yaw: number) {
  m.at(x, 1.37, z, yaw, () => {
    m.box(0, 0, 0, 1.63, 0.95, 0.08, 0x6b4736, 'wood');
    m.panel(0, 0.055, -0.048, 1.52, 0.84, 0xe9e2cd);
    m.panel(0, 0.14, -0.055, 1.35, 0.68, 0x879eb5);
    m.panel(0.4, 0.53, -0.056, 0.17, 0.17, 0xffdf98);
    m.triangle([-0.67, 0.26, -0.06], [-0.27, 0.73, -0.06], [0.22, 0.26, -0.06], 0x526770);
    m.triangle([-0.26, 0.24, -0.065], [0.29, 0.56, -0.065], [0.67, 0.24, -0.065], 0x475b58);
    m.panel(0, 0.14, -0.07, 1.35, 0.15, 0x768355);
  });
}
