import * as THREE from "three";
import { TILES, OUTSIDE, BUILDING_TILES } from "../shared/tiles.js";
import { HULL_HALF_WIDTH, HULL_HALF_LENGTH, HULL_CENTER_OFFSET } from "./hull.js";
import { buildHut, buildHouse, buildChurch, buildBridgeTile, buildBridgeDebris } from "./buildings.js";
import { PropField, PROP_DEFS, campLayout } from "./props.js";

const GROUND_NOISE = 3; // speckle in the ground texture. 0 = perfectly flat (calmest)
const TEX_PX = 8;       // texture pixels per tile side
const BUILDERS = { hut: buildHut, house: buildHouse, church: buildChurch };

// ---------- Loading ----------
export async function loadMission(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load mission: ${url}`);
  return normalizeMission(await res.json());
}

export function normalizeMission(m) {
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
    scatter: Array.isArray(m.scatter) ? m.scatter : [],
    camps: (m.camps ?? []).map((c) => ({ supply: true, radius: 10, mirror: false, ...c })),
    objectives: Array.isArray(m.objectives) ? m.objectives : [],
    playerSpawns: m.playerSpawns?.length
      ? m.playerSpawns
      : [{ x: (cols * tileSize) / 2, z: (grid.length * tileSize) / 2, heading: 0 }],
    trainingTargets: Array.isArray(m.trainingTargets) ? m.trainingTargets : [],
    enemySpawns: Array.isArray(m.enemySpawns) ? m.enemySpawns : [],
    units: Array.isArray(m.units) ? m.units : [],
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

// Change one tile while the game is running (a bridge falling into the river, say)
export function setTile(m, col, row, ch) {
  const line = m.grid[row];
  m.grid[row] = line.slice(0, col) + ch + line.slice(col + 1);
}

// ---------- Collision with the tile grid ----------
// Pushes `pos` (a Vector3) out of any solid tile. Returns true if it had to push.
export function collide(m, pos, heading) {
  const ts = m.tileSize;
  const fx = Math.sin(heading), fz = Math.cos(heading);
  const rx = Math.cos(heading), rz = -Math.sin(heading);
  let pushed = false;

  for (let pass = 0; pass < 3; pass++) {
    let cx = pos.x + fx * HULL_CENTER_OFFSET;
    let cz = pos.z + fz * HULL_CENTER_OFFSET;
    const extentX = Math.abs(rx) * HULL_HALF_WIDTH + Math.abs(fx) * HULL_HALF_LENGTH;
    const extentZ = Math.abs(rz) * HULL_HALF_WIDTH + Math.abs(fz) * HULL_HALF_LENGTH;
    const c0 = Math.floor((cx - extentX) / ts), c1 = Math.floor((cx + extentX) / ts);
    const r0 = Math.floor((cz - extentZ) / ts), r1 = Math.floor((cz + extentZ) / ts);

    for (let rr = r0; rr <= r1; rr++) for (let cc = c0; cc <= c1; cc++) {
      if (!tileAtCell(m, cc, rr).solid) continue;
      const tx = (cc + 0.5) * ts, tz = (rr + 0.5) * ts;
      const dx = cx - tx, dz = cz - tz;
      const axes = [
        [1, 0, Math.abs(dx), ts / 2 + Math.abs(rx) * HULL_HALF_WIDTH + Math.abs(fx) * HULL_HALF_LENGTH],
        [0, 1, Math.abs(dz), ts / 2 + Math.abs(rz) * HULL_HALF_WIDTH + Math.abs(fz) * HULL_HALF_LENGTH],
        [rx, rz, Math.abs(dx * rx + dz * rz), HULL_HALF_WIDTH + (ts / 2) * (Math.abs(rx) + Math.abs(rz))],
        [fx, fz, Math.abs(dx * fx + dz * fz), HULL_HALF_LENGTH + (ts / 2) * (Math.abs(fx) + Math.abs(fz))],
      ];
      let best = null, depth = Infinity;
      for (const [ax, az, distance, reach] of axes) {
        const overlap = reach - distance;
        if (overlap <= 0) { best = null; depth = Infinity; break; }
        if (overlap < depth) { best = [ax, az, dx * ax + dz * az]; depth = overlap; }
      }
      if (!best) continue;
      const direction = best[2] < 0 ? -1 : 1;
      const moveX = best[0] * depth * direction;
      const moveZ = best[1] * depth * direction;
      pos.x += moveX;
      pos.z += moveZ;
      cx += moveX;
      cz += moveZ;
      pushed = true;
    }
  }
  return pushed;
}

// ---------- Finding things in the grid ----------
// Groups touching tiles of the same kind (4-way). Used for bridges and buildings.
function groupTiles(m, matches) {
  const seen = new Set();
  const groups = [];
  for (let r = 0; r < m.rows; r++) {
    for (let c = 0; c < m.cols; c++) {
      const ch = m.grid[r][c];
      if (!matches(ch) || seen.has(r * m.cols + c)) continue;
      const tiles = [];
      const stack = [[c, r]];
      seen.add(r * m.cols + c);
      while (stack.length) {
        const [cc, rr] = stack.pop();
        tiles.push([cc, rr]);
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = cc + dc, nr = rr + dr;
          if (nc < 0 || nr < 0 || nc >= m.cols || nr >= m.rows) continue;
          if (m.grid[nr][nc] !== ch || seen.has(nr * m.cols + nc)) continue;
          seen.add(nr * m.cols + nc);
          stack.push([nc, nr]);
        }
      }
      groups.push({ ch, tiles });
    }
  }
  return groups;
}

// ---------- Building the 3D world ----------
// Small seeded random generator, so the world is the same on every load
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

export function buildWorld(m) {
  const group = new THREE.Group();
  const ts = m.tileSize;
  const rand = rng(1944);

  // Ground. After rotateX the plane's top edge is row 0 and its left edge is column 0.
  const groundGeo = new THREE.PlaneGeometry(m.cols * ts, m.rows * ts);
  groundGeo.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(groundGeo, new THREE.MeshLambertMaterial({ map: groundTexture(m, rand) }));
  ground.position.set((m.cols * ts) / 2, 0, (m.rows * ts) / 2);
  group.add(ground);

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
    group.add(mesh);
  }

  // Pine trees (2 or 3 per forest tile) and ruined wall blocks
  const treeGeo = new THREE.ConeGeometry(1.3, 4.5, 6);
  treeGeo.translate(0, 2.25, 0);
  const dark = new THREE.Color(0x2a4535);
  const light = new THREE.Color(0x3d5c48);
  const wallColor = new THREE.Color(0x6e6a66);
  const trees = [];
  const walls = [];
  for (let r = 0; r < m.rows; r++) {
    for (let c = 0; c < m.cols; c++) {
      const ch = m.grid[r][c];
      if (ch === "T") {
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
      } else if (ch === "#") {
        const h = 1.6 + rand() * 1.2;
        walls.push({
          pos: [(c + 0.5) * ts, h / 2, (r + 0.5) * ts],
          scale: [ts * 0.9, h, ts * 0.9],
          color: wallColor.clone().offsetHSL(0, 0, (rand() - 0.5) * 0.06),
        });
      }
    }
  }
  instance(treeGeo, trees);
  instance(new THREE.BoxGeometry(1, 1, 1), walls);

  // Buildings: touching tiles of the same letter become one building
  let variant = 0;
  for (const { ch, tiles } of groupTiles(m, (c) => c in BUILDING_TILES)) {
    const cols = tiles.map((t) => t[0]);
    const rows = tiles.map((t) => t[1]);
    const minC = Math.min(...cols), maxC = Math.max(...cols);
    const minR = Math.min(...rows), maxR = Math.max(...rows);
    const w = (maxC - minC + 1) * ts;
    const d = (maxR - minR + 1) * ts;
    const obj = BUILDERS[BUILDING_TILES[ch]](w * 0.94, d * 0.94, variant++);
    obj.position.set(((minC + maxC + 1) / 2) * ts, 0, ((minR + maxR + 1) / 2) * ts);
    group.add(obj);
  }

  // Bridges: each group of bridge tiles is one bridge that can be destroyed
  const bridges = groupTiles(m, (c) => c === "b").map((g, i) => ({
    id: `bridge${i + 1}`,
    tiles: g.tiles,
    alive: true,
    group: new THREE.Group(),
  }));
  for (const b of bridges) {
    for (const [c, r] of b.tiles) {
      const water = (dc, dr) => tileAtCell(m, c + dc, r + dr) === TILES["~"];
      const tile = buildBridgeTile(ts, { n: water(0, -1), s: water(0, 1), e: water(1, 0), w: water(-1, 0) });
      tile.position.set((c + 0.5) * ts, 0, (r + 0.5) * ts);
      b.group.add(tile);
    }
    group.add(b.group);
  }

  // Props: hand-placed ones, camp pieces, then random scatter
  const props = new PropField(group);
  for (const p of m.props) props.add(p.type, p.x, p.z, p.rot ?? 0, rand);
  for (const camp of m.camps) {
    for (const [type, dx, dz, rot] of campLayout(camp.mirror)) {
      props.add(type, camp.x + dx, camp.z + dz, rot, rand);
    }
  }

  const keepClear = [...m.playerSpawns, ...m.camps];
  const nearKeepClear = (x, z) => keepClear.some((k) => Math.hypot(k.x - x, k.z - z) < 11);
  const openArea = (c, r) => {
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if (tileAtCell(m, c + dc, r + dr).solid) return false;
    return true;
  };

  for (const s of m.scatter) {
    const allowed = s.tiles ?? ".,";
    const needsOpen = !!PROP_DEFS[s.type]?.solid; // big solid props must never wall off a passage
    let placed = 0;
    for (let tries = 0; placed < s.count && tries < s.count * 40; tries++) {
      const x = rand() * m.cols * ts;
      const z = rand() * m.rows * ts;
      const c = Math.floor(x / ts), r = Math.floor(z / ts);
      if (!allowed.includes(m.grid[r][c])) continue;
      if (needsOpen && !openArea(c, r)) continue;
      if (nearKeepClear(x, z)) continue;
      if (props.add(s.type, x, z, rand() * Math.PI * 2, rand)) placed++;
    }
  }

  // ---------- Things the game can do to the world ----------
  function destroyBridge(id) {
    const b = bridges.find((x) => x.id === id);
    if (!b || !b.alive) return false;
    b.alive = false;
    group.remove(b.group);
    for (const [c, r] of b.tiles) {
      setTile(m, c, r, "~"); // now it's water again, so it blocks
      const debris = buildBridgeDebris(ts);
      debris.position.set((c + 0.5) * ts, 0, (r + 0.5) * ts);
      group.add(debris);
    }
    return true;
  }

  function nearestBridge(x, z) {
    let best = null;
    let bestD = Infinity;
    for (const b of bridges) {
      if (!b.alive) continue;
      for (const [c, r] of b.tiles) {
        const d = Math.hypot((c + 0.5) * ts - x, (r + 0.5) * ts - z);
        if (d < bestD) { bestD = d; best = b; }
      }
    }
    return best ? { id: best.id, distance: bestD } : null;
  }

  return {
    group,
    bridges,
    destroyBridge,
    nearestBridge,
    // Solid props push the tank, crushable ones collapse. Returns { pushed, crushed: [...] }.
    update: (pos, heading, dt) => props.update(pos, heading, dt),
  };
}
