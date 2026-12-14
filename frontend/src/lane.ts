import { type Model, type Point, type Vertex, clamp, half } from './world';
import { asphalt, paving } from './scenery';

type Corner = [x: number, z: number, radius?: number];
type Section = Point & { rightX: number; rightZ: number };

function offset(p: Section, side: number, y: number): Vertex {
  return [p.x + p.rightX * side, y, p.z + p.rightZ * side];
}

// Each right-angle corner cuts back by its radius. Use the same centreline for
// pavement, markings and the drivable shoulder, including the curved sections.
export class Lane {
  private sections: Section[] = [];
  readonly width: number;

  constructor(
    readonly kind: 'street' | 'feeder' | 'main',
    ...corners: Corner[]
  ) {
    this.width = kind === 'street' ? 4.35 : kind === 'feeder' ? 4.75 : 6;
    const add = (x: number, z: number, dx: number, dz: number) => {
      const prev = this.sections.at(-1);
      if (prev && Math.hypot(prev.x - x, prev.z - z) < 0.001) return;
      this.sections.push({ x, z, rightX: dz, rightZ: -dx });
    };
    const [x, z] = corners[0];
    let dx = Math.sign(corners[1][0] - x),
      dz = Math.sign(corners[1][1] - z);
    add(x, z, dx, dz);
    for (let i = 1; i < corners.length; i++) {
      const [x, z, r] = corners[i];
      if (!r) {
        add(x, z, dx, dz);
        continue;
      }
      const ex = Math.sign(corners[i + 1][0] - x),
        ez = Math.sign(corners[i + 1][1] - z);
      for (let step = 0; step <= 12; step++) {
        const theta = (half * step) / 12,
          sin = Math.sin(theta),
          cos = Math.cos(theta);
        add(
          x + r * ((sin - 1) * dx + (1 - cos) * ex),
          z + r * ((sin - 1) * dz + (1 - cos) * ez),
          cos * dx + sin * ex,
          cos * dz + sin * ez,
        );
      }
      dx = ex;
      dz = ez;
    }
  }

  contains(x: number, z: number, shoulder: number) {
    const limit = (this.width + shoulder) ** 2;
    for (let i = 1; i < this.sections.length; i++) {
      const a = this.sections[i - 1],
        b = this.sections[i];
      const dx = b.x - a.x,
        dz = b.z - a.z;
      const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz));
      if ((x - a.x - t * dx) ** 2 + (z - a.z - t * dz) ** 2 <= limit) return true;
    }
    return false;
  }

  draw(m: Model) {
    const w = this.width;
    let distance = 0;
    for (let i = 1; i < this.sections.length; i++) {
      const a = this.sections[i - 1],
        b = this.sections[i];
      const strip = (l: number, r: number, y: number, color: number, texture = 'plain') => {
        m.face(offset(a, l, y), offset(a, r, y), offset(b, r, y), offset(b, l, y), color, texture, 1, true);
      };
      strip(-w, w, 0.052, asphalt, 'road');
      if (this.kind === 'street') {
        strip(-w - 1.14, -w, 0.024, paving, 'concrete');
        strip(w, w + 1.14, 0.024, paving, 'concrete');
        continue;
      }
      const dx = b.x - a.x,
        dz = b.z - a.z,
        length = Math.hypot(dx, dz);
      if (this.kind === 'main') {
        for (const s of [-1, 1]) strip(s * (w - 0.55), s * (w - 0.405), 0.064, 0xeee9db);
      }
      for (let start = Math.floor(distance / 7) * 7; start < distance + length; start += 7) {
        const from = Math.max(0, start - distance),
          to = Math.min(length, start + 3.3 - distance);
        if (to <= from) continue;
        m.at(
          a.x + (dx * (from + to)) / 2 / length,
          0.064,
          a.z + (dz * (from + to)) / 2 / length,
          Math.atan2(dx, dz),
          () => m.ground(0, 0, 0, 0.155, to - from, 0xecc850),
        );
      }
      distance += length;
    }
  }
}
