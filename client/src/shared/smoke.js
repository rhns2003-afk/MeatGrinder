import * as THREE from "three";

const GEO = new THREE.BoxGeometry(1, 1, 1);

// A fixed pool of cubes that are reused, so we never create objects mid-game.
export class SmokeSystem {
  constructor(scene, count = 160) {
    this.next = 0;
    this.items = [];
    for (let i = 0; i < count; i++) {
      const material = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(GEO, material);
      mesh.visible = false;
      scene.add(mesh);
      this.items.push({ mesh, material, life: 0, maxLife: 1, vel: new THREE.Vector3(), size0: 0.1, size1: 0.5, alpha: 0.4 });
    }
  }

  // opts: { vel, size0, size1, life, alpha, shade }
  emit(pos, opts) {
    const p = this.items[this.next];
    this.next = (this.next + 1) % this.items.length; // overwrites the oldest if the pool is full
    p.mesh.position.copy(pos);
    p.mesh.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
    p.mesh.visible = true;
    p.vel.copy(opts.vel);
    p.size0 = opts.size0;
    p.size1 = opts.size1;
    p.life = p.maxLife = opts.life;
    p.alpha = opts.alpha;
    p.material.color.setScalar(opts.shade);
  }

  update(dt) {
    for (const p of this.items) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.visible = false;
        continue;
      }
      const t = 1 - p.life / p.maxLife; // 0 = just born, 1 = about to vanish
      p.mesh.position.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(1 - 0.6 * dt); // drag
      p.mesh.scale.setScalar(THREE.MathUtils.lerp(p.size0, p.size1, t));
      p.material.opacity = p.alpha * (1 - t);
    }
  }
}