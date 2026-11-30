import * as THREE from "three";

const lambert = (color) => new THREE.MeshLambertMaterial({ color });
const SNOW = 0xe4eaf0;
const DARK = 0x23262b;

export function box(w, h, d, color, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), lambert(color));
  m.position.set(x, y, z);
  return m;
}

// A triangular roof (or tent). The ridge runs along Z, the base sits at y = 0.
export function gable(w, h, d, color) {
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 0);
  s.lineTo(w / 2, 0);
  s.lineTo(0, h);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false });
  g.translate(0, 0, -d / 2);
  return new THREE.Mesh(g, lambert(color));
}

// Dark window boxes along both long walls
function windows(g, w, d, wallH) {
  const alongZ = d >= w;
  const len = alongZ ? d : w;
  const n = Math.max(1, Math.floor(len / 3));
  for (let i = 0; i < n; i++) {
    const t = ((i + 0.5) / n - 0.5) * len;
    for (const s of [1, -1]) {
      g.add(
        alongZ
          ? box(0.1, 0.75, 0.7, DARK, s * (w / 2 + 0.02), wallH * 0.55, t)
          : box(0.7, 0.75, 0.1, DARK, t, wallH * 0.55, s * (d / 2 + 0.02))
      );
    }
  }
}

// A walled building with a pitched roof. The roof ridge runs along the longer side.
function pitched(w, d, wallH, roofH, wallColor, roofColor) {
  const g = new THREE.Group();
  g.add(box(w, wallH, d, wallColor, 0, wallH / 2, 0));
  const alongZ = d >= w;
  const roof = gable((alongZ ? w : d) + 0.5, roofH, (alongZ ? d : w) + 0.5, roofColor);
  roof.position.y = wallH;
  if (!alongZ) roof.rotation.y = Math.PI / 2;
  g.add(roof);
  windows(g, w, d, wallH);
  return g;
}

const HUT_WALLS = [0x6f5a46, 0x5e4c3b, 0x7a6650];
const HOUSE_WALLS = [0x8d8374, 0x7a6b5c, 0x9a9488];
const ROOFS = [SNOW, SNOW, 0x5a4a44];

// 1 tile: a small hut
export function buildHut(w, d, variant = 0) {
  return pitched(w, d, 2.1, 1.3, HUT_WALLS[variant % 3], ROOFS[variant % 2]);
}

// 2x2 tiles: a medium house with a chimney
export function buildHouse(w, d, variant = 0) {
  const g = pitched(w, d, 3.2, 2.2, HOUSE_WALLS[variant % 3], ROOFS[variant % 3]);
  g.add(box(0.8, 1.8, 0.8, 0x5d4b43, w * 0.22, 3.2 + 1.3, d * 0.1));
  return g;
}

// 3x4 tiles: a church with a nave, a bell tower and a small apse
export function buildChurch(w, d) {
  const long = Math.max(w, d);
  const short = Math.min(w, d);
  const stone = 0x8b8780;
  const slate = 0x4d535c;
  const g = new THREE.Group();

  const nave = pitched(short * 0.85, long * 0.68, 4.6, 2.6, stone, slate);
  nave.position.z = -long * 0.14;
  g.add(nave);

  g.add(box(short * 0.45, 3.4, 2.2, stone, 0, 1.7, -long / 2 + 1.1)); // apse

  const tw = short * 0.4; // tower at the +Z end
  const tz = long / 2 - tw / 2 - 0.3;
  g.add(box(tw, 9, tw, stone, 0, 4.5, tz));
  for (const s of [1, -1]) {
    g.add(box(0.12, 1.5, 0.9, DARK, s * (tw / 2 + 0.02), 7.4, tz));
    g.add(box(0.9, 1.5, 0.12, DARK, 0, 7.4, tz + s * (tw / 2 + 0.02)));
  }
  const spire = new THREE.Mesh(new THREE.ConeGeometry(tw * 0.78, 4.5, 4), lambert(slate));
  spire.rotation.y = Math.PI / 4;
  spire.position.set(0, 9 + 2.25, tz);
  g.add(spire);
  g.add(box(0.15, 1.3, 0.15, DARK, 0, 13.9, tz)); // cross
  g.add(box(0.7, 0.15, 0.15, DARK, 0, 14.0, tz));

  if (w > d) g.rotation.y = Math.PI / 2; // the church follows the longer side
  return g;
}

// One tile of bridge. `edges` says which sides border water (n = -z, s = +z, e = +x, w = -x),
// and those sides get a rail.
export function buildBridgeTile(ts, edges) {
  const g = new THREE.Group();
  const planksAlongX = edges.n || edges.s; // travelling along X, so planks lie across it
  const N = 8;
  for (let i = 0; i < N; i++) {
    const pos = ((i + 0.5) / N - 0.5) * ts;
    const colour = i % 2 ? 0x5b4636 : 0x4d3b2e;
    g.add(
      planksAlongX
        ? box(ts / N - 0.04, 0.14, ts, colour, pos, 0.07, 0)
        : box(ts, 0.14, ts / N - 0.04, colour, 0, 0.07, pos)
    );
  }
  const rail = 0x3b2f27;
  for (const [key, dx, dz] of [["n", 0, -1], ["s", 0, 1], ["e", 1, 0], ["w", -1, 0]]) {
    if (!edges[key]) continue;
    const alongX = dz !== 0;
    const px = dx * (ts / 2 - 0.15);
    const pz = dz * (ts / 2 - 0.15);
    g.add(box(alongX ? ts : 0.2, 0.2, alongX ? 0.2 : ts, rail, px, 1.0, pz));
    for (let i = -1; i <= 1; i++) {
      const o = i * (ts / 2 - 0.3);
      g.add(box(0.25, 1.0, 0.25, rail, alongX ? o : px, 0.5, alongX ? pz : o));
    }
  }
  return g;
}

// Broken planks left floating where a bridge tile used to be
export function buildBridgeDebris(ts) {
  const g = new THREE.Group();
  for (let i = 0; i < 4; i++) {
    const p = box(0.5, 0.14, 2.2 + Math.random() * 1.6, i % 2 ? 0x5b4636 : 0x3b2f27,
      (Math.random() - 0.5) * ts * 0.7, 0.07, (Math.random() - 0.5) * ts * 0.7);
    p.rotation.set((Math.random() - 0.5) * 0.3, Math.random() * Math.PI, (Math.random() - 0.5) * 0.3);
    g.add(p);
  }
  return g;
}