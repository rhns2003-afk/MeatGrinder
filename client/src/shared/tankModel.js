import * as THREE from "three";
import { atlasBoxGeometry } from "./atlasBox.js";
import { loadModel } from "./modelData.js";

export const SKIN_W = 384;
export const SKIN_H = 256;

const rad = THREE.MathUtils.degToRad;

// A dark bar across each wheel so you can see it spin
const SPOKE_GEO = new THREE.BoxGeometry(0.18, 0.92, 1.2);

function makeTexture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------- Track texture: 8x8 pixels = one link ----------
let trackBase = null;
function trackTexture() {
  if (!trackBase) {
    const c = document.createElement("canvas");
    c.width = 8;
    c.height = 8;
    const g = c.getContext("2d");
    g.fillStyle = "#3a3f45"; g.fillRect(0, 0, 8, 8);   // link body
    g.fillStyle = "#17191c"; g.fillRect(0, 0, 1, 8);   // gap between links
    g.fillStyle = "#2a2e33"; g.fillRect(1, 0, 1, 8);   // shadow beside the gap
    g.fillStyle = "#59606a"; g.fillRect(3, 2, 3, 4);   // pin / guide horn
    trackBase = makeTexture(c);
    trackBase.wrapS = trackBase.wrapT = THREE.RepeatWrapping;
  }
  return trackBase;
}

// ---------- Unit shapes. Scale on the mesh makes them any size. ----------
const cache = new Map();
const cached = (key, make) => {
  if (!cache.has(key)) cache.set(key, make());
  return cache.get(key);
};

// Extruded shapes have no useful UVs, so project them flat from the front
function planarUV(g) {
  g.computeBoundingBox();
  const { min, max } = g.boundingBox;
  const w = max.x - min.x || 1;
  const h = max.y - min.y || 1;
  const p = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) - min.x) / w, (p.getY(i) - min.y) / h);
  return g;
}

// Profile drawn in the XY plane, extruded 1 unit along Z, centred on the origin
function extruded(shape, seg, dx = 0, dy = 0) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false, curveSegments: seg, steps: 1 });
  g.translate(dx, dy, -0.5);
  return planarUV(g);
}

// For track boxes: every face gets "u" running along the track, so links line up on top too
function trackBox() {
  const g = new THREE.BoxGeometry(1, 1, 1);
  const p = g.attributes.position;
  const n = g.attributes.normal;
  const uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    if (Math.abs(n.getX(i)) > 0.5) uv.setXY(i, p.getZ(i) + 0.5, p.getY(i) + 0.5);
    else if (Math.abs(n.getY(i)) > 0.5) uv.setXY(i, p.getZ(i) + 0.5, p.getX(i) + 0.5);
    else uv.setXY(i, p.getX(i) + 0.5, p.getY(i) + 0.5);
  }
  return g;
}

function geometryFor(part, skins) {
  const seg = part.seg;
  switch (part.shape) {
    case "cylinder":
      return cached(`cyl|${seg}`, () => new THREE.CylinderGeometry(0.5, 0.5, 1, seg).rotateX(Math.PI / 2));
    case "tube":
      return cached(`tube|${seg}|${part.hole}`, () => {
        const s = new THREE.Shape();
        s.absarc(0, 0, 0.5, 0, Math.PI * 2, false);
        const h = new THREE.Path();
        h.absarc(0, 0, 0.5 * part.hole, 0, Math.PI * 2, true);
        s.holes.push(h);
        return extruded(s, seg);
      });
    case "semicircle":
      return cached(`semi|${seg}`, () => {
        const s = new THREE.Shape();
        s.moveTo(0.5, 0);
        s.absarc(0, 0, 0.5, 0, Math.PI, false);
        s.closePath();
        return extruded(s, seg, 0, -0.25);
      });
    case "quarter":
      return cached(`quarter|${seg}`, () => {
        const s = new THREE.Shape();
        s.moveTo(0, 0);
        s.lineTo(1, 0);
        s.absarc(0, 0, 1, 0, Math.PI / 2, false);
        s.closePath();
        return extruded(s, seg, -0.5, -0.5);
      });
    case "wedge":
      return cached("wedge", () => {
        const s = new THREE.Shape();
        s.moveTo(-0.5, -0.5);
        s.lineTo(0.5, -0.5);
        s.lineTo(-0.5, 0.5);
        s.closePath();
        return extruded(s, 1);
      });
    default: {
      const kind = skins[part.skin] ? "atlas" : part.skin === "tracks" ? "track" : "plain";
      return cached(`box|${kind}`, () =>
        kind === "atlas" ? atlasBoxGeometry(1, 1, 1) : kind === "track" ? trackBox() : new THREE.BoxGeometry(1, 1, 1)
      );
    }
  }
}

// ---------- Build a tank from a model ----------
export function buildTiger(skins, model = loadModel()) {
  const root = new THREE.Group();
  const body = new THREE.Group(); // movable tank visuals, separate from the collision root
  body.name = "tank-body";
  root.add(body);
  const textures = {};
  const disposables = [];
  const allMeshes = [];
  const meshes = []; // meshes that use a paintable skin
  const exhausts = [];
  const tagged = {};
  const partMeshes = {};
  const trackTextures = [];

  for (const name of Object.keys(skins)) textures[name] = makeTexture(skins[name]);

  const turret = new THREE.Group();
  turret.name = "tank-turret";
  turret.position.y = 1.55;
  body.add(turret);
  const gun = new THREE.Group(); // pivot for the gun (elevation comes later)
  gun.name = "tank-gun";
  gun.position.y = 0.5;
  turret.add(gun);
  const gunRecoil = new THREE.Group(); // meshes slide back while the gun pivot keeps its aim
  gunRecoil.name = "tank-gun-recoil";
  gun.add(gunRecoil);
  const parents = { hull: body, turret, gun: gunRecoil };

  function materialFor(part) {
    if (skins[part.skin]) return new THREE.MeshLambertMaterial({ map: textures[part.skin] });
    if (part.skin === "tracks") {
      const t = trackTexture().clone();
      t.repeat.set(Math.max(1, part.scale[2] / 0.3), 1); // one link every 0.3 m
      t.needsUpdate = true;
      disposables.push(t);
      trackTextures.push(t);
      return new THREE.MeshLambertMaterial({ map: t });
    }
    return new THREE.MeshLambertMaterial({ color: part.color });
  }

  for (const part of model.parts) {
    const parent = parents[part.parent] ?? root;
    const list = (partMeshes[part.id] = []);
    for (const side of part.mirror ? [1, -1] : [1]) {
      for (let k = 0; k < part.count; k++) {
        const mesh = new THREE.Mesh(geometryFor(part, skins), materialFor(part));
        mesh.rotation.order = "ZYX"; // X is applied first, like Blender's XYZ
        mesh.position.set(
          (part.pos[0] + part.step[0] * k) * side,
          part.pos[1] + part.step[1] * k,
          part.pos[2] + part.step[2] * k
        );
        mesh.rotation.set(rad(part.rot[0]), rad(part.rot[1]) * side, rad(part.rot[2]) * side);
        mesh.scale.set(part.scale[0] * side, part.scale[1], part.scale[2]); // negative X scale = true mirror
        mesh.userData.partId = part.id;
        if (skins[part.skin]) {
          mesh.userData.part = part.skin; // the paint shop reads this
          meshes.push(mesh);
        }
        if (part.tag === "exhaust") {
          const anchor = new THREE.Object3D(); // smoke spawns at the -Z end
          anchor.position.set(0, 0, -0.6);
          mesh.add(anchor);
          exhausts.push(anchor);
        }
        if (part.tag === "wheel") {
          // child of the wheel, so it spins with it (sized in the wheel's unit space)
          mesh.add(new THREE.Mesh(SPOKE_GEO, new THREE.MeshLambertMaterial({ color: 0x1b1d20 })));
        }
        if (part.tag) (tagged[part.tag] ??= []).push(mesh);
        parent.add(mesh);
        list.push(mesh);
        allMeshes.push(mesh);
      }
    }
  }

  return {
    root,
    body,
    turret,
    gun,
    gunRecoil,
    textures,
    meshes,
    allMeshes,
    exhausts,
    tagged,
    partMeshes,
    trackTextures,
    launchers: tagged.launcher ?? [],
    dispose() {
      root.traverse((o) => o.material?.dispose());
      disposables.forEach((t) => t.dispose());
      Object.values(textures).forEach((t) => t.dispose());
    },
  };
}
