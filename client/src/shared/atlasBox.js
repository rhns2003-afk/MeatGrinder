import * as THREE from "three";

// A box whose 6 faces each map to their own cell of a 3x2 texture grid.
// Face order in three.js: +x, -x, +y, -y, +z, -z
export function atlasBoxGeometry(w, h, d) {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv;
  for (let face = 0; face < 6; face++) {
    const col = face % 3;
    const row = Math.floor(face / 3);
    for (let v = 0; v < 4; v++) {
      const i = face * 4 + v;
      uv.setXY(i, (uv.getX(i) + col) / 3, (uv.getY(i) + row) / 2);
    }
  }
  uv.needsUpdate = true;
  return g;
}