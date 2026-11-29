import * as THREE from "three";
import { TILES, OUTSIDE } from "../shared/tiles.js";

const GROUND_NOISE = 3; // speckle in the ground texture. 0 = perfectly flat (calmest)
const TEX_PX = 8;       // texture pixels per tile side

// Hull collision: three circles along the tank's length
const HULL_CIRCLES = [-1.9, 0, 1.9];
const HULL_RADIUS = 1.5;

// ---------- Loading ----------
export async function loadMission(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load mission: ${url}`);
  return normalizeMission(await res.json());
}

function normalizeMission(m) {
  if (!m || !Array.isArray(m.grid) || m.grid.length === 0) throw new Error("Not a mission file");
  const tileSize = Number(m.tileSize) || 4;
  const cols = Math.max(...m.grid.map((r) => r.length));
  const grid = m.grid.map((r) => r.padEnd(cols, "T")); // a short row can't crash the game
  return {
    name: m.name ?? "Untitled",
    tileSize,
    cols,
    rows: grid.length,
    grid,
    props: Array.isArray(m.props) ? m.props : [],
    playerSpawns: m.playerSpawns?.length
      ? m.playerSpawns
      : [{ x: (cols * tileSize) / 2, z: (grid.length * tileSize) / 2, heading: 0 }],
  };
}

// ---------- Lookups ----------
export function tileAtCell(m, col, row) {
  if (col < 0 || row < 0 || col >= m.cols || row >= m.rows) return OUTSIDE;
  return TILES[m.grid[row][col]] ?? TILES["."];
}

// Which tile is under this world position?
export function tileAt(m, x, z) {
  return tileAtCell(m, Math.floor(x / m.tileSize), Math.floor(z / m.tileSize));
}

// ---------- Collision ----------
// Pushes `pos` (a Vector3) out of any solid tile. Returns true if it had to push.
export function collide(m, pos, heading) {
  const ts = m.tileSize;
  const fx = Math.sin(heading);
  const fz = Math.cos(heading);
  let pushed = false;

  for (let pass = 0; pass < 2; pass++) { // a second pass settles corners
    for (const off of HULL_CIRCLES) {
      let cx = pos.x + fx * off;
      let cz = pos.z + fz * off;
      const c0 = Math.floor((cx - HULL_RADIUS) / ts);
      const c1 = Math.floor((cx + HULL_RADIUS) / ts);
      const r0 = Math.floor((cz - HULL_RADIUS) / ts);
      const r1 = Math.floor((cz + HULL_RADIUS) / ts);

      for (let rr = r0; rr <= r1; rr++) {
        for (let cc = c0; cc <= c1; cc++) {
          if (!tileAtCell(m, cc, rr).solid) continue;
          const minX = cc * ts, maxX = minX + ts;
          const minZ = rr * ts, maxZ = minZ + ts;

          // nearest point on the tile square to the circle centre
          const nx = THREE.MathUtils.clamp(cx, minX, maxX);
          const nz = THREE.MathUtils.clamp(cz, minZ, maxZ);
          let dx = cx - nx;
          let dz = cz - nz;
          let dist = Math.hypot(dx, dz);
          let push;

          if (dist === 0) {
            // centre is inside the tile: leave through the nearest face
            const l = cx - minX, r = maxX - cx, t = cz - minZ, b = maxZ - cz;
            const least = Math.min(l, r, t, b);
            if (least === l) { dx = -1; dz = 0; }
            else if (least === r) { dx = 1; dz = 0; }
            else if (least === t) { dx = 0; dz = -1; }
            else { dx = 0; dz = 1; }
            dist = 1;
            push = least + HULL_RADIUS;
          } else if (dist < HULL_RADIUS) {
            push = HULL_RADIUS - dist;
          } else continue;

          const ox = (dx / dist) * push;
          const oz = (dz / dist) * push;
          pos.x += ox;
          pos.z += oz;
          cx += ox;
          cz += oz;
          pushed = true;
        }
      }
    }
  }
  return pushed;
}

// ---------- Building the 3D world ----------
// Small seeded random generator, so trees land in the same places every load
function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// One pixel-art texture for the whole ground: TEX_PX x TEX_PX pixels per tile
function groundTexture(m, rand) {
  const w = m.cols * TEX_PX;
  const h = m.rows * TEX_PX;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  const img = g.createImageData(w, h);

  for (let r = 0; r < m.rows; r++) {
    for (let c = 0; c < m.cols; c++) {
      const [R, G, B] = tileAtCell(m, c, r).color;
      for (let py = 0; py < TEX_PX; py++) {
        for (let px = 0; px < TEX_PX; px++) {
          const n = (rand() - 0.5) * 2 * GROUND_NOISE;
          const i = ((r * TEX_PX + py) * w + (c * TEX_PX + px)) * 4;
          img.data[i] = R + n;
          img.data[i + 1] = G + n;
          img.data[i + 2] = B + n;
          img.data[i + 3] = 255;
        }
      }
    }
  }
  g.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const lambert = (color) => new THREE.MeshLambertMaterial({ color });

// Hand-built props. To add one, add an entry here and use its name in the mission file.
const PROP_BUILDERS = {
  rock() {
    const mesh = new THREE.Mesh(new THREE.DodecahedronGeometry(1, 0), lambert(0x7b8590));
    mesh.scale.set(1.6, 0.9, 1.3);
    mesh.position.y = 0.6;
    return mesh;
  },
  sandbags() {
    const g = new THREE.Group();
    const bag = lambert(0x8a7f5f);
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < 5 - row; i++) {
        const s = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.45, 0.6), bag);
        s.position.set((i - (4 - row) / 2) * 1.15, 0.22 + row * 0.46, 0);
        g.add(s);
      }
    }
    return g;
  },
  wreck() {
    const g = new THREE.Group();
    const burnt = lambert(0x2a2623);
    const hull = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.9, 4.6), burnt);
    hull.position.y = 0.8;
    const turret = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.7, 1.9), burnt);
    turret.position.set(0, 1.6, -0.2);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.8, 6), burnt);
    barrel.rotation.x = Math.PI / 2 + 0.12;
    barrel.position.set(0, 1.7, 2.0);
    g.add(hull, turret, barrel);
    g.rotation.z = 0.08; // sitting at a slight angle
    return g;
  },
};

export function buildWorld(m) {
  const world = new THREE.Group();
  const ts = m.tileSize;
  const rand = rng(1944);

  // Ground. After rotateX the plane's top edge is row 0 and its left edge is column 0.
  const groundGeo = new THREE.PlaneGeometry(m.cols * ts, m.rows * ts);
  groundGeo.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(groundGeo, new THREE.MeshLambertMaterial({ map: groundTexture(m, rand) }));
  ground.position.set((m.cols * ts) / 2, 0, (m.rows * ts) / 2);
  world.add(ground);

  // Gather the cells of each object type
  const cells = { T: [], "#": [], H: [] };
  m.grid.forEach((row, r) => [...row].forEach((ch, c) => cells[ch]?.push([c, r])));

  // Draws many copies of one shape in a single draw call
  const dummy = new THREE.Object3D();
  function instance(geometry, items) {
    if (!items.length) return;
    const mesh = new THREE.InstancedMesh(geometry, lambert(0xffffff), items.length);
    items.forEach((it, i) => {
      dummy.position.set(...it.pos);
      dummy.rotation.set(0, it.rot ?? 0, 0);
      dummy.scale.set(...it.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, it.color);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
    mesh.frustumCulled = false;
    world.add(mesh);
  }

  // Pine trees: 2 or 3 per forest tile
  const treeGeo = new THREE.ConeGeometry(1.3, 4.5, 6);
  treeGeo.translate(0, 2.25, 0); // base sits on the ground
  const dark = new THREE.Color(0x2a4535);
  const light = new THREE.Color(0x3d5c48);
  const trees = [];
  for (const [c, r] of cells.T) {
    const n = 2 + Math.floor(rand() * 2);
    for (let i = 0; i < n; i++) {
      const s = 0.8 + rand() * 0.6;
      trees.push({
        pos: [(c + 0.2 + rand() * 0.6) * ts, 0, (r + 0.2 + rand() * 0.6) * ts],
        rot: rand() * Math.PI * 2,
        scale: [s, s, s],
        color: dark.clone().lerp(light, rand()),
      });
    }
  }
  instance(treeGeo, trees);

  // Ruined wall blocks, each a different height
  const wallColor = new THREE.Color(0x6e6a66);
  instance(
    new THREE.BoxGeometry(1, 1, 1),
    cells["#"].map(([c, r]) => {
      const h = 1.6 + rand() * 1.2;
      return {
        pos: [(c + 0.5) * ts, h / 2, (r + 0.5) * ts],
        scale: [ts * 0.9, h, ts * 0.9],
        color: wallColor.clone().offsetHSL(0, 0, (rand() - 0.5) * 0.06),
      };
    })
  );

  // Houses: a body and a pointed roof
  const houseBody = [];
  const houseRoof = [];
  for (const [c, r] of cells.H) {
    const x = (c + 0.5) * ts;
    const z = (r + 0.5) * ts;
    houseBody.push({ pos: [x, 1.5, z], scale: [ts * 0.95, 3, ts * 0.95], color: new THREE.Color(0x7d746b) });
    houseRoof.push({ pos: [x, 3.9, z], scale: [1, 1, 1], color: new THREE.Color(0xe4eaf0) });
  }
  instance(new THREE.BoxGeometry(1, 1, 1), houseBody);
  instance(new THREE.ConeGeometry(ts * 0.66, 1.8, 4).rotateY(Math.PI / 4), houseRoof);

  // Props
  for (const p of m.props) {
    const build = PROP_BUILDERS[p.type];
    if (!build) {
      console.warn("Unknown prop type:", p.type);
      continue;
    }
    const obj = build();
    obj.position.set(p.x, obj.position.y, p.z);
    obj.rotation.y = p.rot ?? 0;
    world.add(obj);
  }

  return world;
}