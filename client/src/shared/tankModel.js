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

  const skinMaterial = (part) => {
    textures[part] = makeTexture(skins[part]);
    return new THREE.MeshLambertMaterial({ map: textures[part] });
  };
  const dark = new THREE.MeshLambertMaterial({ color: 0x2b2f33 });

  // Hull
  const hull = new THREE.Mesh(atlasBoxGeometry(2.8, 0.9, 3.8), skinMaterial("hull"));
  hull.position.y = 1.1;
  hull.userData.part = "hull";
  root.add(hull);

  // Tracks (separate objects so they can break independently later)
  for (const side of [1, -1]) {
    const track = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.8, 4.2), dark);
    track.position.set(side * 1.55, 0.4, 0);
    track.name = side > 0 ? "trackLeft" : "trackRight";
    root.add(track);
  }

  // Turret pivot: rotating this rotates turret and gun together
  const turret = new THREE.Group();
  turret.position.y = 1.55;
  root.add(turret);

  const turretMesh = new THREE.Mesh(atlasBoxGeometry(2.0, 0.9, 2.2), skinMaterial("turret"));
  turretMesh.position.set(0, 0.45, -0.1);
  turretMesh.userData.part = "turret";
  turret.add(turretMesh);

  const barrelGeo = new THREE.CylinderGeometry(0.09, 0.09, 3.6, 8);
  barrelGeo.rotateX(Math.PI / 2); // cylinder axis y -> z
  const barrel = new THREE.Mesh(barrelGeo, dark);
  barrel.position.set(0, 0.5, 2.9);
  barrel.name = "gun";
  turret.add(barrel);

  return { root, turret, textures, meshes: [hull, turretMesh] };
}