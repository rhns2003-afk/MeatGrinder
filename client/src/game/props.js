import * as THREE from "three";
import { HULL_HALF_WIDTH, HULL_HALF_LENGTH, HULL_CENTER_OFFSET } from "./hull.js";

// Circle against the tank's oriented rectangular footprint. Returns the push
// needed to separate the hull, or null when the two shapes do not overlap.
function circleHullPush(pos, heading, x, z, radius) {
  const fx = Math.sin(heading), fz = Math.cos(heading);
  const rx = Math.cos(heading), rz = -Math.sin(heading);
  const hx = pos.x + fx * HULL_CENTER_OFFSET;
  const hz = pos.z + fz * HULL_CENTER_OFFSET;
  const dx = x - hx, dz = z - hz;
  const lx = dx * rx + dz * rz;
  const lz = dx * fx + dz * fz;
  const qx = THREE.MathUtils.clamp(lx, -HULL_HALF_WIDTH, HULL_HALF_WIDTH);
  const qz = THREE.MathUtils.clamp(lz, -HULL_HALF_LENGTH, HULL_HALF_LENGTH);
  const wx = hx + rx * qx + fx * qz;
  const wz = hz + rz * qx + fz * qz;
  let px = wx - x, pz = wz - z;
  const dist = Math.hypot(px, pz);

  if (dist > 0) {
    if (dist >= radius) return null;
    const scale = (radius - dist) / dist;
    return { x: px * scale, z: pz * scale };
  }

  // Circle center is inside the rectangle: move the tank across the nearest face.
  const toX = HULL_HALF_WIDTH - Math.abs(lx);
  const toZ = HULL_HALF_LENGTH - Math.abs(lz);
  if (toX < toZ) {
    const sign = lx < 0 ? 1 : -1;
    return { x: rx * sign * (toX + radius), z: rz * sign * (toX + radius) };
  }
  const sign = lz < 0 ? 1 : -1;
  return { x: fx * sign * (toZ + radius), z: fz * sign * (toZ + radius) };
}
import { box, gable } from "./buildings.js";

const lambert = (color) => new THREE.MeshLambertMaterial({ color });
const SNOW = 0xe4eaf0;
const pick = (rand, list) => list[Math.floor(rand() * list.length)];

const GEO = {
  bush: new THREE.IcosahedronGeometry(0.8, 0),
  rock: new THREE.DodecahedronGeometry(1, 0),
  cyl: new THREE.CylinderGeometry(0.45, 0.45, 1.1, 8),
};

// ---------- Builders: each returns an Object3D standing on y = 0 ----------
function shrub(rand) {
  const s = 0.9 + rand() * 0.5;
  const g = new THREE.Group();
  const body = new THREE.Mesh(GEO.bush, lambert(pick(rand, [0x3b4a3a, 0x4a5240, 0x5a523f])));
  body.scale.set(1.2 * s, 0.8 * s, 1.2 * s);
  body.position.y = 0.55 * s;
  const cap = new THREE.Mesh(GEO.bush, lambert(SNOW)); // snow on top
  cap.scale.set(0.7 * s, 0.28 * s, 0.7 * s);
  cap.position.y = 1.0 * s;
  g.add(body, cap);
  return g;
}

function rubble(rand) {
  const g = new THREE.Group();
  const colours = [0x6f7882, 0x7b8590, 0x5f6670];
  for (let i = 0; i < 3; i++) {
    const m = new THREE.Mesh(GEO.rock, lambert(colours[i]));
    const s = 0.3 + rand() * 0.35;
    m.scale.set(s * 1.3, s * 0.8, s);
    m.position.set((rand() - 0.5) * 1.2, s * 0.6, (rand() - 0.5) * 1.2);
    m.rotation.y = rand() * 3;
    g.add(m);
  }
  return g;
}

function boulder(rand) {
  const s = 0.9 + rand() * 0.4;
  const m = new THREE.Mesh(GEO.rock, lambert(0x7b8590));
  m.scale.set(2.0 * s, 1.3 * s, 1.7 * s);
  m.position.y = 0.9 * s;
  return m;
}

function sandbags() {
  const g = new THREE.Group();
  for (let row = 0; row < 2; row++) {
    for (let i = 0; i < 5 - row; i++) {
      g.add(box(1.1, 0.45, 0.6, 0x8a7f5f, (i - (4 - row) / 2) * 1.15, 0.22 + row * 0.46, 0));
    }
  }
  return g;
}

function wreck() {
  const g = new THREE.Group();
  const burnt = 0x2a2623;
  g.add(box(2.6, 0.9, 4.6, burnt, 0, 0.8, 0));
  g.add(box(1.8, 0.7, 1.9, burnt, 0, 1.6, -0.2));
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.8, 6), lambert(burnt));
  barrel.rotation.x = Math.PI / 2 + 0.12;
  barrel.position.set(0, 1.7, 2.0);
  g.add(barrel);
  g.rotation.z = 0.08;
  return g;
}

function tent() {
  const g = new THREE.Group();
  g.add(gable(3.4, 2.3, 5.0, 0x5e6354));
  g.add(box(1.0, 1.5, 0.08, 0x23262b, 0, 0.75, 2.5)); // door flap
  return g;
}

function crates() {
  const g = new THREE.Group();
  g.add(box(1.5, 1.0, 1.5, 0x6b5a3c, -0.8, 0.5, 0));
  g.add(box(1.5, 1.0, 1.5, 0x4f5a3a, 0.8, 0.5, 0.1));
  const top = box(1.4, 0.9, 1.4, 0x6b5a3c, 0, 1.45, 0);
  top.rotation.y = 0.3;
  g.add(top);
  return g;
}

function drums() {
  const g = new THREE.Group();
  for (const [x, z] of [[0, 0], [1.0, 0.3], [0.4, -1.0]]) {
    const d = new THREE.Mesh(GEO.cyl, lambert(0x4a5a3a));
    d.position.set(x, 0.55, z);
    g.add(d);
    g.add(box(0.5, 0.06, 0.5, 0x2a2e26, x, 1.12, z));
  }
  return g;
}

function flagpole() {
  const g = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 7, 6), lambert(0x3b3f44));
  pole.position.y = 3.5;
  g.add(pole);
  g.add(box(1.6, 1.0, 0.04, 0xc9a227, 0.85, 6.3, 0)); // a plain ochre pennant
  return g;
}

// ---------- Definitions ----------
// crush: collapses when a tank touches it (radius = how close it must be).
// solid: [dx, dz, radius] circles that block the tank, in the prop's own space.
export const PROP_DEFS = {
  shrub:    { build: shrub,    crush: true, radius: 0.9 },
  rubble:   { build: rubble,   crush: true, radius: 0.8 },
  boulder:  { build: boulder,  solid: [[0, 0, 1.9]] },
  sandbags: { build: sandbags, solid: [[-1.2, 0, 0.9], [0, 0, 0.9], [1.2, 0, 0.9]] },
  wreck:    { build: wreck,    solid: [[0, -1.5, 1.4], [0, 0, 1.5], [0, 1.5, 1.4]] },
  tent:     { build: tent,     solid: [[0, -1.2, 1.7], [0, 1.2, 1.7]] },
  crates:   { build: crates,   solid: [[0, 0, 1.6]] },
  drums:    { build: drums,    solid: [[0.4, -0.2, 1.6]] },
  flagpole: { build: flagpole, solid: [[0, 0, 0.4]] },
};

// What a camp is made of: [type, dx, dz, rotation]. `mirror` flips it left-to-right.
export function campLayout(mirror) {
  const m = mirror ? -1 : 1;
  return [
    ["tent", -7.5 * m, -3, 0],
    ["tent", -7.5 * m, 4, 0],
    ["flagpole", -4.5 * m, -7, 0],
    ["crates", 1 * m, 7.5, 0.2],
    ["crates", 4.5 * m, 7.5, -0.15],
    ["drums", -3 * m, 7.8, 0],
  ];
}

// ---------- The collection of everything placed in the world ----------
export class PropField {
  constructor(parent) {
    this.parent = parent;
    this.items = [];
  }

  add(type, x, z, rot = 0, rand = Math.random) {
    const def = PROP_DEFS[type];
    if (!def) {
      console.warn("Unknown prop type:", type);
      return null;
    }
    const obj = def.build(rand);
    obj.position.set(x, obj.position.y, z);
    obj.rotation.y = rot;
    this.parent.add(obj);

    // Rotate the prop's collision circles with it (same maths as a Y rotation in three.js)
    const cs = Math.cos(rot);
    const sn = Math.sin(rot);
    const circles = (def.solid ?? []).map(([dx, dz, r]) => ({
      x: x + dx * cs + dz * sn,
      z: z - dx * sn + dz * cs,
      r,
    }));

    const item = { type, def, obj, x, z, circles, crushed: false, t: 0, s0: obj.scale.clone() };
    this.items.push(item);
    return item;
  }

  // Call every frame. Pushes `pos` out of solid props and collapses crushable ones.
  update(pos, heading, dt) {
    let pushed = false;
    const crushed = [];

    for (const it of this.items) {
      if (it.crushed) {
        if (it.t < 1) { // keep animating the collapse
          it.t = Math.min(1, it.t + dt * 5);
          const k = it.t;
          it.obj.scale.set(it.s0.x * (1 + 0.4 * k), it.s0.y * (1 - 0.85 * k), it.s0.z * (1 + 0.4 * k));
        }
        continue;
      }
      if (Math.abs(it.x - pos.x) > 14 || Math.abs(it.z - pos.z) > 14) continue; // too far to matter

      if (it.def.crush) {
        if (circleHullPush(pos, heading, it.x, it.z, it.def.radius)) {
          it.crushed = true;
          it.obj.rotation.z += (Math.random() - 0.5) * 0.5; // collapses at a slight angle
          crushed.push({ type: it.type, x: it.x, z: it.z });
        }
      } else {
        for (const c of it.circles) {
          const push = circleHullPush(pos, heading, c.x, c.z, c.r);
          if (!push) continue;
          pos.x += push.x;
          pos.z += push.z;
          pushed = true;
        }
      }
    }
    return { pushed, crushed };
  }
}
