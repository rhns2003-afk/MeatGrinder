import * as THREE from "three";
import { resolveBlastHit, resolveHit } from "./damage.js";

const SHELL_GEO = new THREE.SphereGeometry(0.12, 6, 4);
const EXPLOSION_GEO = new THREE.SphereGeometry(1, 8, 6);

function segmentTargetHit(start, end, target) {
  const segment = end.clone().sub(start);
  const length = segment.length();
  if (length === 0) return null;
  const inverseHeading = -(target.heading ?? 0);
  const origin = start.clone().sub(target.position).applyAxisAngle(new THREE.Vector3(0, 1, 0), inverseHeading);
  const direction = segment.clone().multiplyScalar(1 / length).applyAxisAngle(new THREE.Vector3(0, 1, 0), inverseHeading);
  const box = new THREE.Box3(
    new THREE.Vector3(-(target.hitHalfWidth ?? 1.35), 0, (target.hitCenterOffsetZ ?? -0.6) - (target.hitHalfLength ?? 2.8)),
    new THREE.Vector3(target.hitHalfWidth ?? 1.35, target.hitHeight ?? 2.4, (target.hitCenterOffsetZ ?? -0.6) + (target.hitHalfLength ?? 2.8)),
  );
  const localPoint = new THREE.Ray(origin, direction).intersectBox(box, new THREE.Vector3());
  if (!localPoint) return null;
  const distance = localPoint.distanceTo(origin);
  return distance <= length ? { t: distance / length, point: start.clone().addScaledVector(segment, distance / length) } : null;
}

function directHit(target, shell, direction, point) {
  if (target.kind === "infantry") {
    target.health = Math.max(0, target.health - shell.directDamage);
    if (target.health === 0) target.destroyed = true;
    return { result: "direct", effects: [`INFANTRY HIT ${Math.round(shell.directDamage)}`], destroyed: target.destroyed };
  }

  // HE detonates on contact; treat a direct hit as the centre of its blast so
  // open-top targets use the same roof penetration and crew splash rules.
  if (shell.category === "HE") {
    return resolveBlastHit(target, shell, 0, point);
  }

  const dx = point.x - target.position.x;
  const dz = point.z - target.position.z;
  const rightX = Math.cos(target.heading), rightZ = -Math.sin(target.heading);
  const forwardX = Math.sin(target.heading), forwardZ = Math.cos(target.heading);
  const localX = dx * rightX + dz * rightZ;
  const localY = point.y - target.position.y;
  const localZ = dx * forwardX + dz * forwardZ;
  const localDirX = direction.x * rightX + direction.z * rightZ;
  const localDirZ = direction.x * forwardX + direction.z * forwardZ;

  let zone = "hull";
  let face = Math.abs(localDirX) > Math.abs(localDirZ) ? "side" : localDirZ < 0 ? "front" : "rear";
  let cosInc = Math.abs(Math.abs(localDirX) > Math.abs(localDirZ) ? localDirX : localDirZ);
  let side = localX >= 0 ? "left" : "right";
  if (localY < 0.9 && Math.abs(localX) > target.hitRadius * 0.38) zone = "track";
  else {
    if (localY > 1.55) zone = "turret";
    if (direction.y < -0.72) { face = "top"; cosInc = -direction.y; }
  }

  const result = resolveHit(target, {
    zone, face, side, cosInc, pen: shell.penetration, postPenDamage: shell.postPenDamage,
    damageMode: shell.damageMode,
    crewDamageFalloffStart: shell.crewDamageFalloffStart,
    crewDamageFalloffPerMeter: shell.crewDamageFalloffPerMeter,
    crewLineRadius: shell.crewLineRadius,
    ammoDetonationChance: shell.ammoDetonationChance,
    localPoint: {
      x: THREE.MathUtils.clamp(localX, -(target.hitHalfWidth ?? 1.35), target.hitHalfWidth ?? 1.35),
      y: THREE.MathUtils.clamp(localY, 0, localY > 1.55 ? (target.turretHeight ?? 2.4) : (target.hullHeight ?? 1.7)),
      z: THREE.MathUtils.clamp(localZ, (target.hitCenterOffsetZ ?? -0.6) - (target.hitHalfLength ?? 2.8), (target.hitCenterOffsetZ ?? -0.6) + (target.hitHalfLength ?? 2.8)),
    },
    localDirection: {
      x: localDirX,
      y: direction.y,
      z: localDirZ,
    },
  });
  return result;
}

// Lightweight physical shell simulation. Targets can be registered by any
// enemy/infantry spawner; they need only a combat state and a world position.
export class ProjectileSystem {
  constructor(scene, staticWorld, onImpact = () => {}) {
    this.scene = scene;
    this.staticWorld = staticWorld;
    this.onImpact = onImpact;
    this.projectiles = [];
    this.impacts = [];
    this.targets = new Set();
    this.raycaster = new THREE.Raycaster();
    this.segment = new THREE.Vector3();
    this.up = new THREE.Vector3(0, 1, 0);
  }

  addTarget(target) {
    this.targets.add(target);
    return () => this.targets.delete(target);
  }

  fire({ origin, direction, shell, shooter = null, spreadRadians = 0 }) {
    const shotDirection = direction.clone().normalize();
    if (spreadRadians > 0) {
      const right = new THREE.Vector3().crossVectors(shotDirection, this.up).normalize();
      if (right.lengthSq() === 0) right.set(1, 0, 0);
      const up = new THREE.Vector3().crossVectors(right, shotDirection).normalize();
      const angle = Math.random() * Math.PI * 2;
      const radius = Math.sqrt(Math.random()) * Math.tan(spreadRadians);
      shotDirection.addScaledVector(right, Math.cos(angle) * radius);
      shotDirection.addScaledVector(up, Math.sin(angle) * radius).normalize();
    }

    const material = new THREE.MeshBasicMaterial({ color: shell.projectileColor, toneMapped: false });
    const mesh = new THREE.Mesh(SHELL_GEO, material);
    mesh.position.copy(origin);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), shotDirection);
    this.scene.add(mesh);
    this.projectiles.push({
      mesh, material, shell, shooter, direction: shotDirection,
      velocity: shotDirection.multiplyScalar(shell.muzzleVelocity), age: 0,
    });
    return true;
  }

  update(dt) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const projectile = this.projectiles[i];
      projectile.age += dt;
      if (projectile.age > 8) { this.removeProjectile(i); continue; }

      const start = projectile.mesh.position.clone();
      projectile.velocity.y -= projectile.shell.gravity * dt;
      const end = start.clone().addScaledVector(projectile.velocity, dt);
      this.segment.copy(end).sub(start);
      const segmentLength = this.segment.length();
      let worldHit = null;
      if (segmentLength > 0) {
        this.raycaster.set(start, this.segment.multiplyScalar(1 / segmentLength));
        this.raycaster.far = segmentLength;
        worldHit = this.raycaster.intersectObject(this.staticWorld, true)[0] ?? null;
      }

      let targetHit = null;
      for (const target of this.targets) {
        if (target === projectile.shooter || target.destroyed) continue;
        const hit = segmentTargetHit(start, end, target);
        if (!hit || (targetHit && hit.t >= targetHit.hit.t)) continue;
        targetHit = { target, hit };
      }

      const worldT = worldHit ? worldHit.distance / Math.max(segmentLength, 1e-6) : Infinity;
      if (targetHit && targetHit.hit.t <= worldT) {
        this.impact(projectile, targetHit.hit.point, targetHit.target);
        this.removeProjectile(i);
      } else if (worldHit) {
        this.impact(projectile, worldHit.point, null);
        this.removeProjectile(i);
      } else {
        projectile.mesh.position.copy(end);
      }
    }

    for (let i = this.impacts.length - 1; i >= 0; i--) {
      const effect = this.impacts[i];
      effect.life -= dt;
      if (effect.life <= 0) {
        this.scene.remove(effect.mesh);
        effect.material.dispose();
        this.impacts.splice(i, 1);
        continue;
      }
      const progress = 1 - effect.life / effect.duration;
      effect.mesh.scale.setScalar(effect.radius * (0.25 + progress * 0.75));
      effect.material.opacity = 0.9 * (1 - progress);
    }
  }

  impact(projectile, point, directTarget) {
    const { shell } = projectile;
    let directResult = null;
    if (directTarget) {
      directResult = directHit(directTarget, shell, projectile.direction, point);
      directTarget.lastHit = directResult;
    }

    if (shell.blastRadius > 0 && shell.blastDamage > 0) {
      for (const target of this.targets) {
        if (target === projectile.shooter || target.destroyed) continue;
        if (target === directTarget && (directResult?.result === "penetrate" || directResult?.result === "blast-penetrate")) continue;
        const center = new THREE.Vector3(target.position.x, target.position.y + target.hitHeight * 0.5, target.position.z);
        const distance = center.distanceTo(point);
        const result = resolveBlastHit(target, shell, distance, point);
        if (!result.result.endsWith("miss") && result.result !== "blast-blocked") target.lastHit = result;
      }
    }

    if (shell.explosionRadius > 0) {
      const material = new THREE.MeshBasicMaterial({
        color: shell.explosionColor, transparent: true, opacity: 0.9,
        depthWrite: false, toneMapped: false,
      });
      const mesh = new THREE.Mesh(EXPLOSION_GEO, material);
      mesh.position.copy(point);
      mesh.position.y += shell.explosionRadius * 0.2;
      mesh.scale.setScalar(shell.explosionRadius * 0.25);
      this.scene.add(mesh);
      const duration = shell.category === "HE" ? 0.45 : 0.28;
      this.impacts.push({ mesh, material, radius: shell.explosionRadius, duration, life: duration });
    }

    this.onImpact({ position: point, shell, directTarget });
  }

  removeProjectile(index) {
    const projectile = this.projectiles[index];
    this.scene.remove(projectile.mesh);
    projectile.material.dispose();
    this.projectiles.splice(index, 1);
  }
}
