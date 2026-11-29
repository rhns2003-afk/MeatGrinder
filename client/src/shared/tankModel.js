import * as THREE from "three";
import { atlasBoxGeometry } from "./atlasBox.js";

export const SKIN_W = 384;
export const SKIN_H = 256;

function makeTexture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Tank faces +z. Left side is +x. 1 unit = 1 metre.
export function buildTiger(skins) {
  const root = new THREE.Group();
  const textures = {};
  const meshes = []; // paintable meshes

  const dark = new THREE.MeshLambertMaterial({ color: 0x2b2f33 });
  const steel = new THREE.MeshLambertMaterial({ color: 0x3d4247 });

  // A box with its own paintable skin
  const skinned = (part, w, h, d, parent, x, y, z) => {
    textures[part] = makeTexture(skins[part]);
    const m = new THREE.Mesh(
      atlasBoxGeometry(w, h, d),
      new THREE.MeshLambertMaterial({ map: textures[part] })
    );
    m.position.set(x, y, z);
    m.userData.part = part;
    parent.add(m);
    meshes.push(m);
    return m;
  };

  // A plain, unpainted box
  const box = (mat, w, h, d, parent, x, y, z) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };

  // ---------- Hull ----------
  skinned("hull", 2.8, 0.9, 3.8, root, 0, 1.1, 0);

  // Longer engine deck at the rear
  skinned("engine", 2.6, 0.7, 1.5, root, 0, 1.15, -2.55);
  box(dark, 1.6, 0.04, 0.9, root, 0, 1.52, -2.55); // engine grille

  // Driver and radio operator hatches
  box(steel, 0.5, 0.07, 0.45, root, 0.7, 1.585, 1.5);
  box(steel, 0.5, 0.07, 0.45, root, -0.7, 1.585, 1.5);

  // ---------- Tracks (separate so they can break independently later) ----------
  for (const side of [1, -1]) {
    const track = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.8, 5.6), dark);
    track.position.set(side * 1.55, 0.4, -0.6);
    track.name = side > 0 ? "trackLeft" : "trackRight";
    root.add(track);
  }

  // ---------- Exhausts ----------
  const exhausts = []; // anchor points where smoke spawns
  for (const side of [1, -1]) {
    const pipeGeo = new THREE.CylinderGeometry(0.1, 0.12, 0.5, 8);
    pipeGeo.rotateX(Math.PI / 2);
    const pipe = new THREE.Mesh(pipeGeo, dark);
    pipe.position.set(side * 0.9, 1.0, -3.5);
    pipe.name = side > 0 ? "exhaustLeft" : "exhaustRight";
    root.add(pipe);

    const anchor = new THREE.Object3D();
    anchor.position.set(side * 0.9, 1.0, -3.8);
    root.add(anchor);
    exhausts.push(anchor);
  }

  // ---------- Turret ----------
  const turret = new THREE.Group();
  turret.position.y = 1.55;
  root.add(turret);

  skinned("turret", 2.0, 0.9, 2.2, turret, 0, 0.45, -0.1); // top is at y = 0.9

  // Commander cupola (left, rear) with a hinged lid
  const cupola = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.25, 8), steel);
  cupola.position.set(0.55, 1.025, -0.55);
  turret.add(cupola);

  const commanderHatch = new THREE.Group(); // pivot at the rear edge
  commanderHatch.position.set(0.55, 1.15, -0.85);
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.05, 8), dark);
  lid.position.z = 0.3;
  commanderHatch.add(lid);
  turret.add(commanderHatch);

  // Loader hatch (right, rear), hinged at the back
  const loaderHatch = new THREE.Group();
  loaderHatch.position.set(-0.5, 0.93, -0.6);
  box(steel, 0.65, 0.06, 0.6, loaderHatch, 0, 0, 0.3);
  turret.add(loaderHatch);

  // Smoke / anti-infantry launchers: 3 tubes per side
  const launchers = [];
  for (const side of [1, -1]) {
    const group = new THREE.Group();
    group.position.set(side * 1.04, 0.6, 0.35);
    group.name = side > 0 ? "launcherLeft" : "launcherRight";
    box(dark, 0.08, 0.3, 0.7, group, 0, 0, 0); // mounting plate
    for (let i = -1; i <= 1; i++) {
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.32, 6), steel);
      tube.position.set(side * 0.12, 0.12, i * 0.2);
      tube.rotation.z = -side * 0.7; // tilt outward
      group.add(tube);
    }
    turret.add(group);
    launchers.push(group);
  }

  // ---------- Gun ----------
  const barrelGeo = new THREE.CylinderGeometry(0.09, 0.09, 3.6, 8);
  barrelGeo.rotateX(Math.PI / 2); // cylinder axis y -> z
  const barrel = new THREE.Mesh(barrelGeo, dark);
  barrel.position.set(0, 0.5, 2.9); // tip at z = 4.7
  barrel.name = "gun";
  turret.add(barrel);

  // Muzzle brake
  const brake = new THREE.Group();
  brake.position.set(0, 0.5, 4.65);
  brake.name = "muzzleBrake";
  box(dark, 0.26, 0.26, 0.5, brake, 0, 0, 0);
  box(dark, 0.4, 0.4, 0.06, brake, 0, 0, -0.12);
  box(dark, 0.4, 0.4, 0.06, brake, 0, 0, 0.12);
  turret.add(brake);

  return {
    root,
    turret,
    textures,
    meshes,
    exhausts,
    launchers,
    hatches: { commander: commanderHatch, loader: loaderHatch },
  };
}