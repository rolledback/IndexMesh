import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Pedal } from './controls';
import { Cockpit } from './hands';
import { Lane } from './lane';
import { commute, ramp, roadAllows, roadPhase } from './road';
import { asphalt, foliage, grass, house, mailbox, morning, paving, sedan, tree } from './scenery';
import { World, type Model, type Point, type Pose, clamp, ease, half, inReach, pose } from './world';

const home = { x: -0.9, z: -19.5 };
const driveway = { x: home.x - 2.48, y: 1.1, z: home.z + 4 };
export const porch = () => pose(home.x + 1.61, home.z + 2.24, -0.43, 0.105);
export const driver = () => pose(driveway.x, driveway.z, 0, 0.145, 1.41);

const width = 54,
  depth = 42,
  circle = 12,
  fenceGap = 7.25,
  perimeter = 64.7;
const streets = [
  new Lane('street', [0, 0], [0, depth]),
  new Lane(
    'street',
    [0, depth],
    [width, depth, 9],
    [width, -depth, 9],
    [-width, -depth, 9],
    [-width, depth, 9],
    [0, depth],
  ),
  ...[-1, 1].map((s) => new Lane('street', [s * width, 0], [s * ramp, 0])),
];

// Keep the mailboxes on the inside verge, away from views down either exit.
const verge = 5.75;
export const boxes = [-1, 1].flatMap((s) => [
  { x: s * 17, z: depth - verge, yaw: half },
  { x: s * 32, z: depth - verge, yaw: half },
  { x: s * (width - verge), z: 18, yaw: s === 1 ? Math.PI : 0 },
  { x: s * (width - verge), z: -18, yaw: s === 1 ? Math.PI : 0 },
  { x: s * 32, z: -depth + verge, yaw: -half },
  { x: s * 11, z: -depth + verge, yaw: -half },
]);

const pickets: [number, number][] = [
  [-8.85, -5.78],
  [-0.98, -0.2],
  [1.66, 6.4],
];
const fenceZ = -13.46;
function yard(m: Model) {
  for (const [left, right] of pickets) {
    for (const y of [0.29, 0.74]) m.box((left + right) / 2, y, fenceZ, right - left, 0.095, 0.07, 0xf3eee2);
    const count = Math.ceil((right - left) / 0.245);
    for (let i = 0; i <= count; i++) {
      const x = left + ((right - left) * i) / count;
      const post = i === 0 || i === count;
      const h = post ? 1.19 : 0.98,
        w = post ? 0.19 : 0.143;
      m.box(x, 0.01, fenceZ + 0.052, w, h, 0.09, 0xfffaf0);
      m.triangle(
        [x - w / 2, h, fenceZ + 0.097],
        [x + w / 2, h, fenceZ + 0.097],
        [x, h + 0.133, fenceZ + 0.097],
        0xfffaf0,
      );
    }
  }
  for (const x of [2.46, 3.2, 4.32, 5.09]) {
    m.box(x, 0, -14.02, 0.87, 0.66, 0.83, 0x5c7338, 'grass');
    for (const offset of [-0.15, 0.22])
      m.box(x + offset, 0.64, -14.02, 0.15, 0.12, 0.16, offset < 0 ? 0xf5cb75 : 0xe9889c);
  }
}

function fence(m: Model, x: number, z: number, length: number, yaw = 0) {
  m.at(x, 0, z, yaw, () => {
    m.box(0, 0, 0, length, 1.79, 0.12, 0xb58960, 'boards');
    m.box(0, 1.79, 0, length, 0.068, 0.17, 0xb68e68, 'wood');
    const bays = Math.ceil(length / 3.5);
    for (let i = 0; i <= bays; i++) {
      m.box(length * (i / bays - 0.5), 0, 0, 0.159, 1.93, 0.196, 0x866042, 'bark');
    }
  });
}

function corner(m: Model, s: number, row: number) {
  const variant = (s === 1 ? 2 : 0) + (row === 1 ? 1 : 0);
  house(m, s * 67.5, row * 14, s * half, variant + 7, 10);
  house(m, s * 67.5, row * 27, s * half, variant + 3, 10);
  house(m, s * 67.5, row * 40, s * half, s === row ? 2 : 3, 14);
  house(m, s * 40.5, row * 14.5, -s * half, variant + 1, 10);
  house(m, s * 40.5, row * 29, -s * half, variant + 3, 10);
  house(m, s * 22, row * (depth - 13), row > 0 ? Math.PI : 0, 2 + s + row, 9.5);
  tree(m, s * 15.5, row * (depth - 9.72), 6.8);
  tree(m, s * (width - 9.48), row * 21, 7.43);
  tree(m, s * 56.5, row * 49.3, 7.43);
  tree(m, s * 63.5, row * 49.4, 8.76);
  tree(m, s * 69, row * 56, 6.8);
  fence(m, s * 70, row * fenceGap, 16);
  fence(m, s * ramp, (row * (perimeter + fenceGap)) / 2, perimeter - fenceGap, half);
  for (const x of [64.3, 70, 75.7]) tree(m, s * x, row * (fenceGap + 1.12), 6.95);
  for (const z of [20.5, 33.5]) tree(m, s * 63.43, row * z, 6.77);
}

function outerRow(m: Model, row: number) {
  for (const [i, x] of [-45, -32, -19, -6, 7, 20, 33, 46].entries()) {
    house(m, x, row * (depth + 13.5), row > 0 ? 0 : Math.PI, i + (row > 0 ? 0 : 3), 12);
    tree(m, x - 6.2, row * (depth + 9.1), 5.84 + (i % 4));
  }
}

function gardenFences(m: Model, side: number) {
  // Connect the side walls without fencing off the stem or the driveways.
  for (const [x, z, endX, endZ] of [
    [4, -20, 9.3, -18.6],
    [16, -11.5, 19.6, -4.9],
    [19.6, 4.95, 14, 10.32],
    [14, 19.8, 14, 29.4],
    [14, 29.4, 8.75, 29.4],
    [8.75, 29.4, 8.75, 32.9],
  ]) {
    const dx = side * (endX - x),
      dz = endZ - z;
    fence(m, (side * (x + endX)) / 2, (z + endZ) / 2, Math.hypot(dx, dz), Math.atan2(-dz, dx));
  }
}

function block(m: Model, inside = false) {
  m.disc(0, 0.024, 0, circle + 1.14, circle + 1.14, paving, 'concrete');
  m.disc(0, 0.052, 0, circle, circle, asphalt, 'road');
  for (const lane of streets) lane.draw(m);
  yard(m);
  if (!inside) house(m, home.x, home.z, Math.PI, 'home', 11);
  for (const s of [-1, 1]) {
    outerRow(m, s);
    for (const row of [-1, 1]) corner(m, s, row);
    house(m, s * 40.5, 0, -s * half, s > 0 ? 5 : 2, 10);
    gardenFences(m, s);
    house(m, s * 13.48, 15, s * half, s > 0 ? 2 : 3, 10);
    for (const [i, angle] of [half, 2.43].entries()) {
      house(m, s * 19 * Math.sin(angle), 19 * Math.cos(angle), s * angle, 1 + i + (s > 0 ? 3 : 0), 10);
    }
    tree(m, s * 11.7, 8.37, 7.3);
    tree(m, s * 9.4, 25.83, 6.72);
    tree(m, s * 13.7, -7.51, 7.83);
    tree(m, s * 6.68, -31.04, 7.52);
    fence(m, s * 14.6, -27.26, 26.48);
    fence(m, 0, s * perimeter, 2 * ramp);
  }
}

export function viewFromDoor(world: World, down: Set<number>) {
  foliage(world);
  morning(world);
  world.model('front yard', (m) => {
    m.at(-porch().x, -0.21, 5.94 - home.z, 0, () => {
      m.ground(0, 0, 0, 175, 160, grass, 'grass');
      block(m, true);
      m.ground(porch().x, 0.21, home.z + 0.86, 1.75, 1.74, paving, 'concrete');
      m.ground(porch().x, 0.036, home.z + 5.5, 1.42, 11, paving, 'concrete');
      m.ground(driveway.x, 0.034, home.z + 5.5, 4.35, 11, 0xb3aaa6, 'concrete');
      m.at(driveway.x, 0, driveway.z, 0, () => sedan(m, 0x54738b));
      for (const [i, b] of boxes.entries()) if (!down.has(i)) m.at(b.x, 0.025, b.z, b.yaw, () => mailbox(m));
    });
  });
}

interface Fall {
  time: number;
  direction: number;
}

export class Street {
  private readonly props: TransformNode[][];
  private readonly repeats: TransformNode[];
  private readonly feeders: TransformNode;
  private readonly falls = new Map<number, Fall>();
  private readonly car: TransformNode;
  private outbound = false;
  cockpit?: Cockpit;

  constructor(
    readonly world: World,
    private readonly down: Set<number>,
  ) {
    foliage(world);
    morning(world);
    this.feeders = commute(world);
    const neighborhood = world.model('neighborhood', (m) => block(m));
    this.car = world.model('sedan', (m) => sedan(m, 0x54738b));
    this.car.position.set(driveway.x, 0, driveway.z);
    // Both exits share the same axis. The view across either edge is the actual
    // block, translated by exactly the distance used when the player crosses.
    this.repeats = [-1, 1].map((side) => {
      const copy = neighborhood.clone('next block', null);
      if (!copy) throw new Error('Could not repeat neighborhood');
      copy.position.x = side * 2 * ramp;
      return copy;
    });
    this.feeders.setEnabled(false);
    this.props = boxes.map((b, i) => {
      const post = world.model('mailbox', mailbox);
      post.position.set(b.x, 0.025, b.z);
      post.rotation.y = b.yaw;
      if (down.has(i)) this.falls.set(i, { time: 1, direction: 0 });
      return [
        post,
        ...this.repeats.map((block) => {
          const copy = post.clone('same mailbox', block);
          if (!copy) throw new Error('Could not repeat mailbox');
          return copy;
        }),
      ];
    });
    this.animate(0);
  }

  enterCar() {
    this.car.setEnabled(false);
    this.cockpit = new Cockpit(this.world);
    if (this.unlocked) this.openExits();
  }

  private openExits() {
    this.outbound = true;
    for (const copy of this.repeats) copy.setEnabled(false);
    this.feeders.setEnabled(true);
  }

  get unlocked() {
    return this.down.size === boxes.length;
  }

  animate(dt: number) {
    for (const [id, fall] of this.falls) {
      fall.time += dt;
      const t = clamp(fall.time / 0.51);
      for (const prop of this.props[id]) {
        prop.rotation.y = fall.direction;
        prop.rotation.x = half * ease(t) + 0.13 * Math.sin(t * Math.PI * 2);
        prop.position.y = 0.025 + 0.45 * Math.sin(t * Math.PI) + 0.17 * t;
      }
      if (t === 1) this.falls.delete(id);
    }
  }

  allows(x: number, z: number, inCar = false) {
    const east = Math.abs(x);
    if (this.outbound && (east > ramp || z < -54)) return roadAllows(x, z);
    if (east > width + 7.2) return Math.abs(z) < (inCar ? 5.82 : 6.74);
    const radius = inCar ? 0.94 : 0.27;
    if (Math.abs(z - fenceZ) < radius + 0.12 && pickets.some(([a, b]) => x > a - radius && x < b + radius))
      return false;
    if (!inCar) {
      if (Math.abs(x - driveway.x) < 1.23 && Math.abs(z - driveway.z) < 2.4) return false;
      if (boxes.some((b, i) => !this.down.has(i) && Math.hypot(x - b.x, z - b.z) < 0.42)) return false;
    }
    if (z < 0 && x > -7.8 && x < 1.76 && z > home.z + (inCar ? 3.1 : 2.02)) return true;
    if (Math.hypot(x, z) < circle + (inCar ? 1 : 1.58)) return true;
    return streets.some((lane) => lane.contains(x, z, inCar ? 2.87 : 4.13));
  }

  wrap(p: Point) {
    if (!this.outbound && Math.abs(p.x) > ramp) p.x -= Math.sign(p.x) * 2 * ramp;
  }

  onRoad(p: Point) {
    return (
      Math.hypot(p.x, p.z) < circle + 1.14 ||
      streets.some((lane) => lane.contains(p.x, p.z, 1.14)) ||
      (p.z < 0 && Math.abs(p.x - driveway.x) < 2.18)
    );
  }

  byCar(p: Pose) {
    return Math.abs(p.x - driveway.x) < 2.82 && inReach(p, driveway, 3.64, 1.65);
  }

  hit(p: Pose, speed: number) {
    if (Math.abs(speed) < 0.25 || this.unlocked) return false;
    const sin = Math.sin(p.yaw),
      cos = Math.cos(p.yaw);
    for (const [id, box] of boxes.entries()) {
      if (this.down.has(id)) continue;
      const dx = box.x - p.x,
        dz = box.z - p.z;
      if (Math.abs(dx * cos - dz * sin) > 1.47 || Math.abs(dx * sin + dz * cos) > 2.54) continue;
      this.down.add(id);
      if (this.unlocked) this.openExits();
      this.falls.set(id, { time: 0, direction: p.yaw + (speed < 0 ? Math.PI : 0) });
      return true;
    }
    return false;
  }
}

export class Car {
  speed = 0;
  steering = 0;

  drive(p: Pose, street: Street, dt: number, pedal: Pedal, turn: number) {
    const phase = roadPhase(p);
    const max = phase === 'highway' ? 14 : phase === 'feeder' ? 11 : phase === 'driving' ? 10.5 : 8;
    const target = pedal === 'accelerate' ? max : pedal === 'reverse' ? -5.6 : 0;
    const rate = pedal === 'brake' || target * this.speed < 0 ? 16 : pedal === 'coast' ? 2.8 : 8;
    this.speed += clamp(target - this.speed, -rate * dt, rate * dt);
    this.steering += clamp(turn - this.steering, -7 * dt, 7 * dt);
    const limit = phase === 'highway' ? 0.86 : phase === 'feeder' ? 1.05 : 1.67;
    p.yaw += this.steering * clamp(this.speed / 3.8, -limit, limit) * dt;
    const straight = Math.round(p.yaw / half) * half - p.yaw;
    if (!this.steering && this.speed && Math.abs(straight) < 0.085) p.yaw += straight * Math.min(1, dt * 8);
    const dx = Math.sin(p.yaw) * this.speed * dt,
      dz = Math.cos(p.yaw) * this.speed * dt;
    if (street.allows(p.x + dx, p.z, true)) p.x += dx;
    else if (Math.abs(dx) > Math.abs(dz)) this.speed = 0;
    if (street.allows(p.x, p.z + dz, true)) p.z += dz;
    else if (Math.abs(dz) > Math.abs(dx)) this.speed = 0;
    street.wrap(p);
    return street.hit(p, this.speed);
  }
}
