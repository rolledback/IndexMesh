import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import type { Engine } from '@babylonjs/core/Engines/engine';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { Scene } from '@babylonjs/core/scene';
import { canvas2d } from './ui';

export const clamp = (v: number, min = 0, max = 1) => Math.max(min, Math.min(max, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export function ease(t: number) {
  t = clamp(t);
  return t * t * (3 - 2 * t);
}
export const angle = (v: number) => Math.atan2(Math.sin(v), Math.cos(v));
export const half = Math.PI / 2;

export interface Point {
  x: number;
  z: number;
}
export interface Pose extends Point {
  y: number;
  yaw: number;
  pitch: number;
  roll: number;
}

export function pose(x: number, z: number, yaw = 0, pitch = 0, y = 1.62): Pose {
  return { x, z, yaw, pitch, y, roll: 0 };
}

export function blend(from: Pose, to: Pose, t: number): Pose {
  return {
    x: lerp(from.x, to.x, t),
    y: lerp(from.y, to.y, t),
    z: lerp(from.z, to.z, t),
    yaw: from.yaw + angle(to.yaw - from.yaw) * t,
    pitch: lerp(from.pitch, to.pitch, t),
    roll: lerp(from.roll, to.roll, t),
  };
}

export const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z);
export const bearing = (a: Point, b: Point) => Math.atan2(b.x - a.x, b.z - a.z);
export function inReach(p: Pose, target: Point & { y: number }, range: number, arc: number) {
  const horizontal = distance(p, target);
  return (
    horizontal < range &&
    Math.abs(angle(bearing(p, target) - p.yaw)) < arc &&
    Math.abs(Math.atan2(p.y - target.y, horizontal) - p.pitch) < 0.91
  );
}

export class Floor {
  private readonly blocks: { x: number; z: number; w: number; d: number }[] = [];

  block(x: number, z: number, width: number, depth: number) {
    this.blocks.push({ x, z, w: width / 2, d: depth / 2 });
  }

  clear(x: number, z: number, radius = 0.28) {
    return !this.blocks.some((b) => Math.abs(x - b.x) < b.w + radius && Math.abs(z - b.z) < b.d + radius);
  }

  visible(from: Point, to: Point) {
    for (let i = 1; i < 24; i++) {
      if (!this.clear(lerp(from.x, to.x, i / 24), lerp(from.z, to.z, i / 24), 0.025)) return false;
    }
    return true;
  }
}

type Canvas = CanvasRenderingContext2D;
export type Vertex = [x: number, y: number, z: number];
interface BufferData {
  positions: number[];
  colors: number[];
  uvs: number[];
  indices: number[];
}

// Signs, faces and foliage fit one quad; these surfaces repeat in world space.
const tiles: Record<string, { metres: number; grain: number }> = {
  grass: { metres: 3, grain: 83 },
  road: { metres: 3, grain: 53 },
  concrete: { metres: 2, grain: 38 },
  plaster: { metres: 2, grain: 15 },
  carpet: { metres: 1.8, grain: 44 },
  wood: { metres: 1.6, grain: 35 },
  shingles: { metres: 2.4, grain: 69 },
  siding: { metres: 1.8, grain: 30 },
  cloth: { metres: 1, grain: 24 },
  bark: { metres: 1, grain: 81 },
  boards: { metres: 1.8, grain: 50 },
  brick: { metres: 1.6, grain: 48 },
  tiles: { metres: 2, grain: 11 },
  ceiling: { metres: 2.4, grain: 10 },
};

export function random(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function pattern(ctx: Canvas, name: string) {
  const rand = random(69);
  const grain = tiles[name]?.grain ?? 0;
  const size = ctx.canvas.width;
  const shade = (n: number) => `rgb(${n},${n},${n})`;
  const linear = name === 'wood' || name === 'siding';
  for (const step of [4, 2, 1]) {
    ctx.globalAlpha = step === 4 ? 1 : 0.52;
    const w = linear ? step * 4 : step;
    const h = name === 'bark' || name === 'boards' ? step * 4 : step;
    for (let y = 0; y < size; y += h) {
      for (let x = 0; x < size; x += w) {
        ctx.fillStyle = shade(255 - rand() * grain);
        ctx.fillRect(x, y, w, h);
      }
    }
  }
  ctx.globalAlpha = 1;
  if (name === 'brick') {
    ctx.fillStyle = '#ded4c5';
    for (let y = 0; y < size; y += 4) {
      ctx.fillRect(0, y, size, 1);
      for (let x = y % 8; x < size; x += 8) ctx.fillRect(x, y, 1, 4);
    }
  } else if (name === 'boards') {
    for (let x = 0; x < size; x += 4) {
      ctx.fillStyle = shade(136 + rand() * 25);
      ctx.fillRect(x, 0, 1, size);
      ctx.fillStyle = shade(196 + rand() * 36);
      ctx.fillRect(x + 1, 0, 1, size);
    }
  } else if (name === 'siding' || name === 'shingles') {
    for (let y = 0; y < size; y += 4) {
      ctx.fillStyle = name === 'siding' ? '#c8c8c8' : '#969696';
      ctx.fillRect(0, y, size, 1);
      if (name === 'shingles') {
        for (let x = y % 8; x < size; x += 8) {
          ctx.fillStyle = shade(118 + rand() * 110);
          ctx.fillRect(x, y + 1, 7, 2);
        }
      }
    }
  } else if (name === 'tiles' || name === 'ceiling' || name === 'concrete') {
    const step = name === 'tiles' ? 8 : name === 'concrete' ? size : 16;
    for (let n = 0; n < size; n += step) {
      ctx.fillStyle = name === 'ceiling' ? '#a9a9a9' : '#c6c6c6';
      ctx.fillRect(n, 0, 1, size);
      ctx.fillRect(0, n, size, 1);
    }
  }
}

// Vertex tints bake the flat, directional shading. No lights or image post-processing.
const shader = {
  vertexSource: `
    attribute vec3 position;
    attribute vec4 color;
    attribute vec2 uv;
    uniform mat4 worldViewProjection;
    varying vec4 tint;
    varying vec2 texcoord;
    void main() {
      gl_Position = worldViewProjection * vec4(position, 1.);
      tint = color;
      texcoord = uv;
    }`,
  fragmentSource: `
    precision mediump float;
    varying vec4 tint;
    varying vec2 texcoord;
    uniform sampler2D surface;
    void main() {
      vec4 texel = texture2D(surface, texcoord);
      if (texel.a < .5) discard;
      gl_FragColor = tint * texel;
    }`,
};

export class World {
  readonly scene: Scene;
  readonly camera: FreeCamera;
  readonly floor = new Floor();
  sky?: TransformNode;
  private readonly materials = new Map<string, ShaderMaterial>();

  constructor(engine: Engine) {
    this.scene = new Scene(engine);
    // Our controls own mouse input. Babylon otherwise cancels the canvas's mouse-down event.
    this.scene.detachControl();
    this.scene.clearColor = new Color4(0.345, 0.526, 0.965, 1);
    this.camera = new FreeCamera('eyes', Vector3.Zero(), this.scene);
    this.camera.updateUpVectorFromRotation = true;
    this.camera.minZ = 0.08;
    this.camera.maxZ = 340;
    this.camera.fov = 1.19;
  }

  render(p: Pose) {
    this.camera.position.set(p.x, p.y, p.z);
    this.camera.rotation.set(p.pitch, p.yaw, p.roll);
    this.sky?.position.copyFrom(this.camera.position);
    this.scene.render(false);
  }

  texture(name: string, width: number, height: number, paint: (ctx: Canvas) => void) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas2d(canvas);
    const pixels = () => new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer);
    paint(ctx);
    const texture = RawTexture.CreateRGBATexture(
      pixels(),
      width,
      height,
      this.scene,
      false,
      false,
      Texture.NEAREST_SAMPLINGMODE,
    );
    texture.wrapU = texture.wrapV = Texture.WRAP_ADDRESSMODE;
    const mat = new ShaderMaterial(name, this.scene, shader, {
      attributes: ['position', 'color', 'uv'],
      uniforms: ['worldViewProjection'],
      samplers: ['surface'],
    });
    mat.backFaceCulling = false;
    mat.setTexture('surface', texture);
    this.materials.set(name, mat);
    return () => {
      paint(ctx);
      texture.update(pixels());
    };
  }

  private material(name: string) {
    if (!this.materials.has(name)) {
      if (name !== 'plain' && !tiles[name]) throw new Error(`Missing surface texture: ${name}`);
      const size = name === 'plain' ? 1 : 32;
      this.texture(name, size, size, (ctx) => pattern(ctx, name));
    }
    return this.materials.get(name)!;
  }

  label(name: string, lines: string[], width = 192, height = 48, bg = '#f0ede1', ink = '#222944') {
    this.texture(name, width, height, (ctx) => {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = ink;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 3;
      ctx.strokeRect(4, 4, width - 8, height - 8);
      const lineHeight = (height - 12) / lines.length;
      ctx.font = `bold ${Math.floor(lineHeight * 0.93)}px Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      lines.forEach((s, i) => ctx.fillText(s, width / 2, 7 + lineHeight * (i + 0.5), width - 18));
    });
  }

  model(name: string, draw: (m: Model) => void, sunlit = !!this.sky) {
    const model = new Model(sunlit, this.floor);
    draw(model);
    const root = new TransformNode(name, this.scene);
    for (const [key, data] of model.batches) {
      const mesh = new Mesh(key, this.scene);
      const vertices = new VertexData();
      Object.assign(vertices, data);
      vertices.applyToMesh(mesh);
      mesh.parent = root;
      mesh.material = this.material(key);
      mesh.isPickable = false;
    }
    return root;
  }
}

// Static scenery is batched by surface, not one draw call per plank or pane.
export class Model {
  readonly batches = new Map<string, BufferData>();
  private origin: Vertex = [0, 0, 0];
  private yaw = 0;
  private sin = 0;
  private cos = 1;

  constructor(
    private readonly outdoors: boolean,
    private readonly floor: Floor,
  ) {}

  private transform([x, y, z]: Vertex): Vertex {
    return [
      this.origin[0] + x * this.cos + z * this.sin,
      this.origin[1] + y,
      this.origin[2] + z * this.cos - x * this.sin,
    ];
  }

  at(x: number, y: number, z: number, yaw: number, draw: () => void) {
    const old = this.origin;
    const angle = this.yaw;
    this.origin = this.transform([x, y, z]);
    this.turn(angle + yaw);
    draw();
    this.origin = old;
    this.turn(angle);
  }

  private turn(yaw: number) {
    this.yaw = yaw;
    this.sin = Math.sin(yaw);
    this.cos = Math.cos(yaw);
  }

  face(
    a: Vertex,
    b: Vertex,
    c: Vertex,
    d: Vertex | null,
    color: number,
    surface = 'plain',
    light = 1,
    ground = false,
  ) {
    let data = this.batches.get(surface);
    if (!data) {
      data = { positions: [], colors: [], uvs: [], indices: [] };
      this.batches.set(surface, data);
    }
    const i = data.positions.length / 3;
    data.indices.push(i, i + 1, i + 2);
    if (d) data.indices.push(i, i + 2, i + 3);
    const tile = tiles[surface]?.metres;
    const scale = (v: Vertex) => (tile ? Math.hypot(v[0] - a[0], v[1] - a[1], v[2] - a[2]) / tile : 1);
    if (!ground) {
      const u = scale(b),
        v = scale(d ?? c);
      if (d) data.uvs.push(0, 0, u, 0, u, v, 0, v);
      else data.uvs.push(0, v, u, v, u / 2, 0);
    }
    const k = light / 255;
    const red = this.outdoors ? (light < 0.85 ? 0.94 : 1.08) : 1;
    const blue = this.outdoors ? (light < 0.85 ? 1.1 : 0.87) : 1;
    for (const p of d ? [a, b, c, d] : [a, b, c]) {
      const [x, y, z] = this.transform(p);
      data.positions.push(x, y, z);
      data.colors.push((color >> 16) * k * red, ((color >> 8) & 255) * k, (color & 255) * k * blue, 1);
      if (ground) data.uvs.push(x / (tile || 1), z / (tile || 1));
    }
  }

  triangle(a: Vertex, b: Vertex, c: Vertex, color: number, surface = 'plain', light = 1) {
    this.face(a, b, c, null, color, surface, light);
  }

  panel(x: number, y: number, z: number, w: number, h: number, color: number, surface = 'plain') {
    const l = x - w / 2,
      r = x + w / 2;
    this.face([l, y + h, z], [r, y + h, z], [r, y, z], [l, y, z], color, surface);
  }

  ground(x: number, y: number, z: number, w: number, d: number, color: number, surface = 'plain') {
    const l = x - w / 2,
      r = x + w / 2,
      f = z - d / 2,
      b = z + d / 2;
    this.face([l, y, b], [r, y, b], [r, y, f], [l, y, f], color, surface, 1, true);
  }

  disc(x: number, y: number, z: number, rx: number, rz: number, color: number, surface = 'plain') {
    const point = (i: number): Vertex => [
      x + Math.cos((i * Math.PI) / 16) * rx,
      y,
      z + Math.sin((i * Math.PI) / 16) * rz,
    ];
    for (let i = 0; i < 32; i++) {
      this.face([x, y, z], point(i), point(i + 1), null, color, surface, 1, true);
    }
  }

  // y is the base, x/z are the horizontal centre.
  box(x: number, y: number, z: number, w: number, h: number, d: number, color: number, surface = 'plain') {
    const l = x - w / 2,
      r = x + w / 2,
      f = z - d / 2,
      b = z + d / 2,
      t = y + h;
    const front = 0.2 * this.cos - this.sin,
      side = this.cos + 0.2 * this.sin;
    const wall = (x1: number, z1: number, x2: number, z2: number, direction: number, shade: number) => {
      const light = this.outdoors ? 0.89 + 0.16 * direction : shade;
      this.face([x1, t, z1], [x2, t, z2], [x2, y, z2], [x1, y, z1], color, surface, light);
    };
    wall(l, f, r, f, front, 0.96);
    wall(r, b, l, b, -front, 0.89);
    wall(r, f, r, b, side, 0.77);
    wall(l, b, l, f, -side, 0.85);
    this.face([l, t, b], [r, t, b], [r, t, f], [l, t, f], color, surface);
    this.face([l, y, f], [r, y, f], [r, y, b], [l, y, b], color, surface, 0.68);
  }

  // A static furnishing blocks its footprint, including any enclosing model transform.
  solid(x: number, y: number, z: number, w: number, h: number, d: number, color: number, surface = 'plain') {
    this.box(x, y, z, w, h, d, color, surface);
    const [cx, , cz] = this.transform([x, y, z]);
    const c = Math.abs(this.cos),
      s = Math.abs(this.sin);
    this.floor.block(cx, cz, w * c + d * s, d * c + w * s);
  }
}
