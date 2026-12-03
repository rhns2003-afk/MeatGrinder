import * as THREE from "three";
import { buildTiger } from "./shared/tankModel.js";
import { loadSkins } from "./shared/skins.js";
import { SmokeSystem } from "./shared/smoke.js";
import { initModel, loadModel } from "./shared/modelData.js";
import { loadMission, normalizeMission, buildWorld, collide, tileAt } from "./game/mission.js";
import { createTankState, stepFuel, serviceTick, repairTick, debugDamage, LIMITS, MACHINE_GUN_AMMO_CAPACITY } from "./game/tankState.js";
import { capabilities, createCombatUnit, resolveHit, tickCrewRecovery } from "./game/damage.js";
import { HULL_HALF_WIDTH, HULL_HALF_LENGTH, HULL_CENTER_OFFSET } from "./game/hull.js";
import { TIGER_TUNING } from "./game/tankTuning.js";
import { EngineAudio } from "./shared/engineAudio.js";
import { ProjectileSystem } from "./game/projectiles.js";
import { MACHINE_GUN_SHELL, PLAYER_AMMO_CAPACITY, PLAYER_SHELLS, SHELL_CATEGORY_ORDER } from "./game/shells.js";
import { bindVehicleManager } from "./game/vehicleManager.js";
import { MultiplayerClient } from "./game/multiplayer.js";

const runtimeShells = Object.fromEntries(Object.entries(PLAYER_SHELLS).map(([id, shell]) => [id, { ...shell }]));
const runtimeMachineGunShell = { ...MACHINE_GUN_SHELL };
const runtimeShellManager = { ...runtimeShells, MG: runtimeMachineGunShell };
const HULL_MG_FREEPLAY = THREE.MathUtils.degToRad(4);

// ---------- Low-res rendering ----------
const LOW_H = 270;     // internal render height in pixels
const TEXEL = 30 / LOW_H;   // world units per internal pixel (never changes)
let W = 320, H = LOW_H;     // current internal size, set in resize()

const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(1);
document.body.appendChild(renderer.domElement);

const target = new THREE.WebGLRenderTarget(320, LOW_H, {
  minFilter: THREE.NearestFilter,
  magFilter: THREE.NearestFilter,
});

const screenScene = new THREE.Scene();
const screenCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const post = new THREE.ShaderMaterial({
  uniforms: {
    tMap: { value: target.texture },
    uSize: { value: new THREE.Vector2(320, LOW_H) }, // internal pixels, set in resize()
    uSeed: { value: 0 },
    uOn: { value: 1 },       // P toggles
    uLevels: { value: 8 },   // shades per colour channel (fewer = harsher)
    uDither: { value: 1 },   // 0 = hard bands, 1 = full dither
    uGrain: { value: 0.04 }, // 0 = none
    uVignette: { value: 0.35 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tMap;
    uniform vec2 uSize;
    uniform float uSeed, uOn, uLevels, uDither, uGrain, uVignette;
    varying vec2 vUv;

    // 4x4 ordered (Bayer) threshold, values 0..15/16
    float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
    float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }

    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

    void main() {
      vec3 c = texture2D(tMap, vUv).rgb;
      c = pow(c, vec3(1.0 / 2.2)); // linear -> display colour, so the dither is perceptually even

      if (uOn > 0.5) {
        vec2 px = floor(vUv * uSize); // internal pixel coordinate: the pattern is fixed to the screen

        // cold, slightly washed-out grade
        float l = dot(c, vec3(0.299, 0.587, 0.114));
        c = mix(vec3(l), c, 0.85) * vec3(0.96, 1.0, 1.05);

        // limit colours with ordered dithering
        float steps = uLevels - 1.0;
        vec3 v = clamp(c, 0.0, 1.0) * steps;
        vec3 lo = floor(v);
        float thr = mix(0.5, bayer4(px) + 0.03125, uDither);
        c = (lo + step(vec3(thr), v - lo)) / steps;

        // film grain, refreshed a few times a second
        c += (hash(px + uSeed) - 0.5) * uGrain;

        // vignette
        c *= 1.0 - uVignette * smoothstep(0.35, 0.85, distance(vUv, vec2(0.5)));
      }

      gl_FragColor = vec4(c, 1.0);
    }
  `,
});

const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), post);
screenScene.add(quad);

// ---------- World ----------
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fb0c4);

scene.add(new THREE.AmbientLight(0xb4c3e0, 1.5));
const sun = new THREE.DirectionalLight(0xfff0dd, 2.0);
sun.position.set(-10, 20, 5);
scene.add(sun);

// ---------- Isometric camera ----------
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
const CAM_OFFSET = new THREE.Vector3(25, 25, 25); // (1,1,1) direction = classic isometric
scene.add(camera); // also renders the camera-attached pixel cursor marks

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const scale = Math.max(1, Math.round((window.innerHeight * dpr) / LOW_H)); // device pixels per game pixel
  W = Math.ceil(window.innerWidth / scale);
  H = Math.ceil(window.innerHeight / scale);

  renderer.setSize(W * scale, H * scale, false);
  renderer.domElement.style.width = W * scale + "px";
  renderer.domElement.style.height = H * scale + "px";

  // Render 1 extra pixel on every side so the sub-pixel shift never shows an edge
  target.setSize(W + 2, H + 2);
  post.uniforms.uSize.value.set(W + 2, H + 2);
  quad.scale.set((W + 2) / W, (H + 2) / H, 1);

  const hw = ((W + 2) * TEXEL) / 2;
  const hh = ((H + 2) * TEXEL) / 2;
  camera.left = -hw;
  camera.right = hw;
  camera.top = hh;
  camera.bottom = -hh;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();

// ---------- Input ----------
const keys = {};
window.addEventListener("keydown", (e) => (keys[e.code] = true));
window.addEventListener("keyup", (e) => (keys[e.code] = false));

const mouse = new THREE.Vector2();
window.addEventListener("mousemove", (e) => {
  mouse.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
});

const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const aimPoint = new THREE.Vector3();

// ---------- Tank ----------
const TRACK_GAUGE = 1.55;  // distance from the tank's centre to each track (metres)
const WHEEL_RADIUS = 0.4;
const TRACK_SCROLL = 1;    // 0 turns off the track texture scrolling, 0.5 halves it

function angleDiff(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

async function main() {
  await initModel();
  const params = new URLSearchParams(window.location.search);
  const requestedMap = params.get("map");
  const savedMapId = requestedMap?.startsWith("saved-") ? requestedMap.slice("saved-".length) : null;
  const mapId = ["mission1", "shooting-range", "open-field", "draft"].includes(requestedMap) || savedMapId ? requestedMap : "mission1";
  const mode = params.get("mode") ?? "campaign";
  const isMultiplayer = mode === "1v1" || mode === "2v2";
  let multiplayer = null;
  const savedMap = savedMapId
    ? JSON.parse(localStorage.getItem("meatgrinder-saved-maps") ?? "[]").find((entry) => entry.id === savedMapId)?.mission
    : null;
  const mission = savedMapId
    ? normalizeMission(savedMap)
    : mapId === "draft"
      ? normalizeMission(JSON.parse(localStorage.getItem("meatgrinder-map-draft") ?? "null"))
      : await loadMission(`/missions/${mapId}.json`);
  const world = buildWorld(mission);
  scene.add(world.group);
  const skins = await loadSkins("tiger-p1");
  // Gameplay always uses the deployed bundled model; the modeler can still
  // use its localStorage draft without overriding the public game model.
  const tank = buildTiger(skins, loadModel({ useLocal: false }));
  scene.add(tank.root);
  const addMachineGunModel = (parent, position) => {
    const assembly = new THREE.Group();
    assembly.position.copy(position);
    const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.95), new THREE.MeshLambertMaterial({ color: 0x242824 }));
    barrel.position.z = 0.44;
    assembly.add(barrel);
    const muzzle = new THREE.Object3D();
    muzzle.position.z = 0.92;
    assembly.add(muzzle);
    parent.add(assembly);
    return { assembly, muzzle };
  };
  const coaxMachineGun = addMachineGunModel(tank.gun, new THREE.Vector3(-0.34, -0.13, 0.42));
  const hullMachineGun = addMachineGunModel(tank.body, new THREE.Vector3(0, 0.72, 1.65));
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0, 4.9);
  tank.gunRecoil.add(muzzle);
  // Visualize the same rectangular footprint used by world collision checks.
  const hitbox = new THREE.Group();
  hitbox.name = "player-hitbox-debug";
  const hitboxMaterial = new THREE.LineBasicMaterial({
    color: 0x39ff88, side: THREE.DoubleSide, transparent: true, opacity: 0.9,
    depthWrite: false,
  });
  const playerHitboxShape = new THREE.EdgesGeometry(new THREE.BoxGeometry(
    HULL_HALF_WIDTH * 2, 1.8, HULL_HALF_LENGTH * 2,
  ));
  const playerHitboxLines = new THREE.LineSegments(playerHitboxShape, hitboxMaterial);
  playerHitboxLines.position.set(0, 0.9, HULL_CENTER_OFFSET);
  hitbox.add(playerHitboxLines);
  hitbox.visible = false;
  tank.root.add(hitbox);
  const hitboxToggle = document.getElementById("hitbox-toggle");
  hitboxToggle.addEventListener("click", () => {
    hitbox.visible = !hitbox.visible;
    for (const target of testTargets) target.debugHitbox.visible = hitbox.visible;
    hitboxToggle.setAttribute("aria-pressed", String(hitbox.visible));
    hitboxToggle.textContent = hitbox.visible ? "Hide vehicle hitboxes" : "Show vehicle hitboxes";
  });
  const spawn = mission.playerSpawns[0];
  tank.root.position.set(spawn.x, 0, spawn.z);
  // Which side each animated part is on (left = +X)
  const sideOf = (m) => (m.position.x >= 0 ? 1 : -1);
  const tracks = (tank.tagged.track ?? []).map((m) => ({ mesh: m, side: sideOf(m) }));
  const wheels = (tank.tagged.wheel ?? []).map((m) => ({ mesh: m, side: sideOf(m) }));

  const smoke = new SmokeSystem(scene, 160);
  const hitReportPanel = document.getElementById("shell-hit-report");
  const hitReportText = document.getElementById("shell-hit-report-text");
  let hitReportTimer = 0;
  const wrecks = [];
  const explosionEffects = [];
  function createWreckVisual(unit, ammoExplosion = false) {
    if (unit.kind !== "vehicle" || (!unit.hasTracks && !unit.hasGun) || unit.wreckRoot) return;
    const wreck = tank.root.clone(true);
    wreck.visible = true;
    wreck.position.set(unit.position.x, unit.position.y ?? 0, unit.position.z);
    wreck.rotation.set(0, unit.heading ?? 0, 0.035);
    wreck.getObjectByName("tank-body")?.position.set(0, 0, 0);
    const body = wreck.getObjectByName("tank-body");
    if (body) body.rotation.z = -0.045;
    const turret = wreck.getObjectByName("tank-turret");
    if (turret) turret.rotation.y += 0.42;
    const gun = wreck.getObjectByName("tank-gun");
    if (gun) gun.rotation.x += 0.24;
    wreck.traverse((object) => {
      if (object.name === "player-hitbox-debug") object.visible = false;
      if (!object.isMesh) return;
      const charMaterial = (material) => {
        const copy = material.clone();
        if (copy.color) copy.color.lerp(new THREE.Color(0x17140f), 0.72);
        if (copy.emissive) {
          copy.emissive.setHex(0x32190c);
          copy.emissiveIntensity = 0.5;
        }
        return copy;
      };
      object.material = Array.isArray(object.material)
        ? object.material.map(charMaterial)
        : charMaterial(object.material);
      object.castShadow = false;
    });
    scene.add(wreck);
    // Jagged burnt armor plates and a displaced track make wrecks read as destroyed.
    const wreckMetal = new THREE.MeshLambertMaterial({ color: 0x27251e, emissive: 0x180d06 });
    for (const [x, y, z, sx, sy, sz, rz] of [
      [-1.15, 0.82, 0.45, 0.72, 0.12, 0.45, -0.32],
      [0.82, 1.2, -1.15, 0.8, 0.1, 0.38, 0.4],
      [-1.62, 0.36, -0.2, 0.5, 0.18, 2.2, 0.08],
      [1.62, 0.33, 0.35, 0.48, 0.18, 1.8, -0.12],
    ]) {
      const plate = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), wreckMetal.clone());
      plate.position.set(x, y, z); plate.rotation.z = rz; wreck.add(plate);
    }
    const fire = new THREE.Group();
    const flames = [];
    for (const [x, z, scale] of [[-0.55, -0.7, 0.72], [0.45, -0.45, 0.58], [0.05, 0.8, 0.48]]) {
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.32, 1.35, 5), new THREE.MeshBasicMaterial({ color: 0xff6a18, transparent: true, opacity: 0.82, depthWrite: false }));
      flame.position.set(x, 1.05, z); flame.scale.setScalar(scale); fire.add(flame); flames.push(flame);
      const core = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.85, 5), new THREE.MeshBasicMaterial({ color: 0xffd05a, transparent: true, opacity: 0.9, depthWrite: false }));
      core.position.set(x, 0.86, z); core.scale.setScalar(scale * 0.72); fire.add(core); flames.push(core);
    }
    wreck.add(fire);
    unit.wreckRoot = wreck;
    unit.visualRoot && (unit.visualRoot.visible = false);
    wrecks.push({ root: wreck, fire, flames, smokeTimer: 0, age: 0 });
    if (ammoExplosion) {
      const origin = new THREE.Vector3(unit.position.x, 1.1, unit.position.z);
      const flashMaterial = new THREE.MeshBasicMaterial({ color: 0xff8a28, transparent: true, opacity: 0.95, depthWrite: false, toneMapped: false });
      const flash = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), flashMaterial);
      flash.position.copy(origin); scene.add(flash);
      explosionEffects.push({ mesh: flash, material: flashMaterial, age: 0, life: 1.05, debris: [] });
      for (let i = 0; i < 18; i++) {
        const size = 0.18 + Math.random() * 0.44;
        const material = new THREE.MeshLambertMaterial({ color: Math.random() < 0.55 ? 0x29251d : 0x8c3920, emissive: 0x311408 });
        const shard = new THREE.Mesh(new THREE.BoxGeometry(size, size * (0.5 + Math.random()), size), material);
        shard.position.copy(origin).add(new THREE.Vector3((Math.random() - 0.5) * 2.4, Math.random() * 1.8, (Math.random() - 0.5) * 2.4));
        scene.add(shard);
        explosionEffects[explosionEffects.length - 1].debris.push({ mesh: shard, velocity: new THREE.Vector3((Math.random() - 0.5) * 11, 5 + Math.random() * 10, (Math.random() - 0.5) * 11), spin: (Math.random() - 0.5) * 9 });
      }
      for (let i = 0; i < 42; i++) smoke.emit(origin, { vel: new THREE.Vector3((Math.random() - 0.5) * 5, 1.5 + Math.random() * 5, (Math.random() - 0.5) * 5), size0: 0.24, size1: 2.8 + Math.random() * 2, life: 1.8 + Math.random(), alpha: 0.86, shade: 0.12 });
      engineAudio.playAmmoExplosion();
    }
  }
  const projectileSystem = new ProjectileSystem(scene, world.group, ({ position, shell, hitResults }) => {
    engineAudio.playShellImpact(shell);
    for (const { target, result } of hitResults) {
      if (!result.destroyed) continue;
      createWreckVisual(target, result.explosion === true);
      if (target === state) tank.root.visible = false;
    }
    const report = [`Shell: ${shell.name ?? shell.category} | penetration ${shell.penetration}`];
    if (!hitResults.length) {
      report.push("Target: terrain / no vehicle hit", "Armor: none", "Damage: none");
    } else {
      for (const { target, result } of hitResults) {
        report.push(`${target.name ?? target.id ?? target.kind}: ${result.result.toUpperCase().replaceAll("-", " ")}`);
        if (result.zone === "infantry") report.push("Armor: none (infantry)");
        else if (result.zone === "track" || result.zone === "gun") report.push(`Armor: bypassed (exposed ${result.zone === "gun" ? "barrel" : "track"})`);
        else if (result.armor !== undefined) {
          const area = [result.zone, result.face].filter(Boolean).join(" ");
          report.push(`${area} armor ${Number(result.armor).toFixed(1)}`);
        }
        if (result.pen !== undefined && result.pen !== shell.penetration) report.push(`Impact penetration ${Number(result.pen).toFixed(1)}`);
        if (result.effects?.length) report.push(`Damage: ${result.effects.join(", ")}`);
        else report.push("Damage: none");
        if (target.kind === "infantry") report.push(`Infantry HP remaining: ${Math.floor(target.health)}/5`);
        else report.push(`Vehicle HP: ${Math.floor(target.health)}/${target.maxHealth}`);
        if (result.destroyed) report.push("Target destroyed");
      }
    }
    hitReportText.textContent = report.join("\n");
    hitReportPanel.hidden = false;
    hitReportTimer = 7;
    const count = shell.category === "HE" ? 24 : shell.category === "APHE" ? 7 : 0;
    for (let i = 0; i < count; i++) {
      smoke.emit(position, {
        vel: new THREE.Vector3(
          (Math.random() - 0.5) * shell.explosionRadius * 1.2,
          0.8 + Math.random() * (shell.category === "HE" ? 2.8 : 1.4),
          (Math.random() - 0.5) * shell.explosionRadius * 1.2
        ),
        size0: 0.12, size1: shell.category === "HE" ? 2.2 : 0.8,
        life: shell.category === "HE" ? 1.4 : 0.8,
        alpha: shell.category === "HE" ? 0.75 : 0.55,
        shade: shell.category === "HE" ? 0.22 : 0.38,
      });
    }
  });
  const testTargets = [];
  const enemyTanks = [];
  const testForward = new THREE.Vector3(Math.sin(spawn.heading ?? 0), 0, Math.cos(spawn.heading ?? 0));
  const testRight = new THREE.Vector3(Math.cos(spawn.heading ?? 0), 0, -Math.sin(spawn.heading ?? 0));
  const makeTargetPosition = (forward, right) => new THREE.Vector3(spawn.x, 0, spawn.z)
    .addScaledVector(testForward, forward).addScaledVector(testRight, right);
  const makeDebugHitbox = (target, color) => {
    const geometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(
      target.hitHalfWidth * 2, target.hitHeight, target.hitHalfLength * 2,
    ));
    const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
      color, transparent: true, opacity: 0.95, depthWrite: false,
    }));
    lines.position.set(0, target.hitHeight * 0.5, target.hitCenterOffsetZ);
    lines.visible = true;
    const debugGroup = new THREE.Group();
    debugGroup.add(lines);
    const frontZ = target.hitCenterOffsetZ + target.hitHalfLength;
    const markerY = target.hitHeight * 0.5;
    const markerGeometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, markerY, target.hitCenterOffsetZ), new THREE.Vector3(0, markerY, frontZ),
      new THREE.Vector3(0, markerY, frontZ), new THREE.Vector3(-0.38, markerY, frontZ - 0.58),
      new THREE.Vector3(0, markerY, frontZ), new THREE.Vector3(0.38, markerY, frontZ - 0.58),
    ]);
    const frontMarker = new THREE.LineSegments(markerGeometry, new THREE.LineBasicMaterial({
      color: 0xffe45c, transparent: true, opacity: 1, depthWrite: false,
    }));
    debugGroup.add(frontMarker);
    debugGroup.visible = hitbox.visible;
    return debugGroup;
  };
  const addTankTarget = ({ id, name, forward, right, x, z, openTop = false, team = "red", unitSpec = null }) => {
    const position = Number.isFinite(x) && Number.isFinite(z)
      ? new THREE.Vector3(x, 0, z)
      : makeTargetPosition(forward, right);
    const heading = unitSpec?.heading ?? ((spawn.heading ?? 0) + Math.PI);
    const target = createCombatUnit({
      id, position, heading, openTop,
      armor: unitSpec?.armor ?? (openTop ? { front: 4, side: 3, rear: 2, top: 1 } : undefined),
      turretArmor: unitSpec?.turretArmor ?? (openTop ? { front: 2, side: 2, rear: 2, top: 0 } : undefined),
      maxHealth: unitSpec?.maxHealth,
      crewRoles: openTop ? ["driver", "gunner", "loader", "commander"] : ["driver", "radio", "gunner", "loader", "commander"],
      crewRoleOptions: openTop ? ["driver", "gunner", "loader", "commander"] : ["driver", "radio", "gunner", "loader", "commander"],
      vehicleClass: openTop ? "openTop" : "armored",
    });
    target.name = name;
    const root = openTop ? new THREE.Group() : tank.root.clone(true);
    root.traverse((object) => {
      if (object.name === "player-hitbox-debug") object.visible = false;
    });
    root.position.copy(position);
    root.rotation.y = heading;
    if (!openTop) {
      const enemyTurret = root.getObjectByName("tank-turret");
      const enemyGun = root.getObjectByName("tank-gun");
      const enemyMuzzle = new THREE.Object3D();
      enemyMuzzle.position.set(0, 0, 4.9);
      root.getObjectByName("tank-gun-recoil")?.add(enemyMuzzle);
      target.team = team;
      target.aiShell = unitSpec?.shell
        ? { ...runtimeShells[unitSpec.shell.category ?? "APHE"], ...unitSpec.shell }
        : runtimeShells.APHE;
      target.aiTurret = enemyTurret;
      target.aiGun = enemyGun;
      target.aiMuzzle = enemyMuzzle;
      target.aiCooldown = 2 + Math.random() * 2;
      if (team === "red") enemyTanks.push(target);
    }
    if (openTop) {
    const hull = new THREE.Mesh(new THREE.BoxGeometry(2.7, 1.35, 5.6), new THREE.MeshLambertMaterial({ color: openTop ? 0x76634b : 0x667258 }));
    hull.position.set(0, 0.75, -0.6);
    root.add(hull);
    for (const side of [-1, 1]) {
      const track = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.72, 5.5), new THREE.MeshLambertMaterial({ color: 0x292d2b }));
      track.position.set(side * 1.42, 0.43, -0.6);
      root.add(track);
    }
    const turret = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.78, 2.25), new THREE.MeshLambertMaterial({ color: openTop ? 0x9b7950 : 0x788265 }));
    turret.position.set(0, 1.75, -0.25);
    root.add(turret);
    if (openTop) {
      const crewShield = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.25, 1.6), new THREE.MeshLambertMaterial({ color: 0x4f493d }));
      crewShield.position.set(0, 2.12, -0.3);
      root.add(crewShield);
    }
    const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 3.3), new THREE.MeshLambertMaterial({ color: 0x343834 }));
    barrel.position.set(0, 1.83, 1.95);
    root.add(barrel);
    const marker = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.35, 0.65), new THREE.MeshLambertMaterial({ color: 0xb34e3d }));
    marker.position.set(0, 2.25, -0.55);
    root.add(marker);
    }
    const debugHitbox = makeDebugHitbox(target, openTop ? 0xffd34e : 0x43e9ff);
    root.add(debugHitbox);
    target.visualRoot = root;
    target.debugHitbox = debugHitbox;
    target.name = name;
    scene.add(root);
    projectileSystem.addTarget(target);
    testTargets.push(target);
  };
  const remotePlayers = new Map();
  function upsertRemotePlayer(playerData, ammoExplosion = false) {
    if (playerData.id === multiplayer?.playerId) return;
    let remote = remotePlayers.get(playerData.id);
    if (!remote) {
      const position = new THREE.Vector3(playerData.x, 0, playerData.z);
      remote = createCombatUnit({ id: playerData.id, position, heading: playerData.heading, maxHealth: playerData.maxHealth ?? 10 });
      remote.name = playerData.nickname || "Player";
      remote.team = playerData.team;
      remote.remotePlayerId = playerData.id;
      remote.networkTarget = {
        position: position.clone(), heading: playerData.heading,
        turretWorldYaw: playerData.turretWorldYaw ?? playerData.heading + (playerData.turretYaw ?? 0),
        gunPitch: playerData.gunPitch ?? 0,
      };
      const root = tank.root.clone(true);
      root.position.copy(position); root.rotation.y = playerData.heading;
      root.traverse((object) => { if (object.name === "player-hitbox-debug") object.visible = false; });
      remote.aiTurret = root.getObjectByName("tank-turret");
      remote.aiGun = root.getObjectByName("tank-gun");
      remote.aiMuzzle = root.getObjectByName("tank-gun-recoil");
      remote.visualRoot = root;
      remote.debugHitbox = makeDebugHitbox(remote, playerData.team === "red" ? 0xff6262 : 0x55aaff);
      root.add(remote.debugHitbox);
      scene.add(root); projectileSystem.addTarget(remote); testTargets.push(remote);
      remotePlayers.set(playerData.id, remote);
    }
    const target = remote.networkTarget;
    target.position.set(playerData.x, 0, playerData.z);
    target.heading = playerData.heading;
    target.turretWorldYaw = playerData.turretWorldYaw ?? playerData.heading + (playerData.turretYaw ?? 0);
    target.gunPitch = playerData.gunPitch ?? 0;
    remote.nickname = playerData.nickname;
    remote.team = playerData.team;
    remote.health = playerData.health ?? remote.health;
    remote.maxHealth = playerData.maxHealth ?? remote.maxHealth;
    remote.ammoByType = { ...remote.ammoByType, ...(playerData.ammoByType ?? {}) };
    remote.machineGunAmmo = playerData.machineGunAmmo ?? remote.machineGunAmmo;
    remote.parts = { ...remote.parts, ...(playerData.parts ?? {}) };
    remote.crew = { ...remote.crew, ...(playerData.crew ?? {}) };
    remote.crewHp = { ...remote.crewHp, ...(playerData.crewHp ?? {}) };
    remote.destroyed = !!playerData.destroyed;
    if (remote.destroyed) createWreckVisual(remote, ammoExplosion);
  }
  function removeRemotePlayer(playerId) {
    const remote = remotePlayers.get(playerId);
    if (!remote) return;
    scene.remove(remote.visualRoot);
    if (remote.wreckRoot) scene.remove(remote.wreckRoot);
    projectileSystem.targets.delete(remote);
    const index = testTargets.indexOf(remote); if (index >= 0) testTargets.splice(index, 1);
    remotePlayers.delete(playerId);
  }
  const addInfantryTarget = (index, forward, right) => {
    const position = makeTargetPosition(forward, right);
    const target = createCombatUnit({
      id: `test-infantry-${index}`, kind: "infantry", position,
      hitHeight: 1.8, hitHalfWidth: 0.3, hitHalfLength: 0.3,
      hitCenterOffsetZ: 0, health: 5,
    });
    target.name = `Infantry ${index}`;
    const root = new THREE.Group();
    root.position.copy(position);
    const uniform = new THREE.MeshLambertMaterial({ color: 0x6b765d });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.92, 0.34), uniform);
    body.position.y = 0.98;
    root.add(body);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshLambertMaterial({ color: 0xc5a47c }));
    head.position.y = 1.65;
    root.add(head);
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.72, 0.35), new THREE.MeshLambertMaterial({ color: 0x393d36 }));
    legs.position.y = 0.38;
    root.add(legs);
    const debugHitbox = makeDebugHitbox(target, 0xff6c6c);
    root.add(debugHitbox);
    target.visualRoot = root;
    target.debugHitbox = debugHitbox;
    scene.add(root);
    projectileSystem.addTarget(target);
    testTargets.push(target);
  };
  if (mission.units.length) {
    mission.units.forEach((unitSpec, index) => addTankTarget({
      id: unitSpec.id ?? `map-unit-${index + 1}`,
      name: unitSpec.name ?? (unitSpec.type === "activeTank" ? `Active Tiger ${index + 1}` : `Dummy Tiger ${index + 1}`),
      x: unitSpec.x, z: unitSpec.z, forward: unitSpec.forward, right: unitSpec.right,
      team: unitSpec.type === "activeTank" ? "red" : "neutral", unitSpec,
    }));
  }
  if (mapId === "shooting-range" || mode === "range") {
  if (!mission.units.length) addTankTarget({ id: "test-armored-tank", name: "Armored test tank", forward: 17, right: -2.5 });
  addTankTarget({ id: "test-open-top", name: "Open-top test vehicle", forward: 25, right: 3.5, openTop: true });
  const truckPosition = makeTargetPosition(20, 0);
  const truckTarget = createCombatUnit({
    id: "test-truck", position: truckPosition, heading: (spawn.heading ?? 0) + Math.PI,
    armor: { front: 0.8, side: 0.6, rear: 0.5, top: 0.3 },
    turretArmor: { front: 0.8, side: 0.6, rear: 0.5, top: 0.3 },
    hitHeight: 2.2, hitHalfWidth: 1.15, hitHalfLength: 2.1, hitCenterOffsetZ: -0.1,
    crewRoles: ["driver", "radio"], crewRoleOptions: ["driver", "radio"],
    vehicleClass: "truck",
  });
  truckTarget.name = "Unarmored test truck";
  const truckRoot = new THREE.Group();
  truckRoot.position.copy(truckPosition);
  truckRoot.rotation.y = truckTarget.heading;
  const truckMaterial = new THREE.MeshLambertMaterial({ color: 0x796b50 });
  const truckBed = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.8, 4.2), truckMaterial);
  truckBed.position.set(0, 0.75, -0.1);
  truckRoot.add(truckBed);
  const truckCab = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.2, 1.35), new THREE.MeshLambertMaterial({ color: 0x95825d }));
  truckCab.position.set(0, 1.35, 1.05);
  truckRoot.add(truckCab);
  for (const side of [-1, 1]) {
    for (const z of [-1.5, 1.3]) {
      const wheel = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.6, 0.62), new THREE.MeshLambertMaterial({ color: 0x242624 }));
      wheel.position.set(side * 1.16, 0.36, z);
      truckRoot.add(wheel);
    }
  }
  truckTarget.visualRoot = truckRoot;
  truckTarget.debugHitbox = makeDebugHitbox(truckTarget, 0xffad52);
  truckRoot.add(truckTarget.debugHitbox);
  scene.add(truckRoot);
  projectileSystem.addTarget(truckTarget);
  testTargets.push(truckTarget);
  addInfantryTarget(1, 13, 5.2);
  addInfantryTarget(2, 15, 6.6);
  addInfantryTarget(3, 17, 8);
  }
  const engineLabel = document.getElementById("engine");

  let heading = spawn.heading ?? 0;
  let speed = 0;
  const state = createTankState();
  state.id = "player-tiger";
  state.name = "Tiger H1";
  state.kind = "vehicle";
  state.team = "blue";
  state.position = tank.root.position;
  state.heading = heading;
  projectileSystem.addTarget(state);
  const engineAudio = new EngineAudio();
  bindVehicleManager({
    vehicles: [
      { id: "player", label: "Tiger H1 (player)", unit: state },
      ...testTargets.filter((target) => target.kind === "vehicle").map((target) => ({ id: target.id, label: target.name, unit: target })),
    ],
    shells: runtimeShellManager,
  });
  const status = document.getElementById("status");
  const combatHud = {
    hpCurrent: document.getElementById("combat-hp-current"),
    hpMaximum: document.getElementById("combat-hp-maximum"),
    hpFill: document.getElementById("combat-hp-fill"),
    alerts: document.getElementById("combat-alerts"),
    mgAmmo: document.getElementById("mg-ammo"),
    reloadLabel: document.getElementById("reload-label"),
    reloadFill: document.getElementById("reload-fill"),
    chamber: document.getElementById("chamber-status"),
    shellCards: [...document.querySelectorAll("[data-weapon-shell]")],
    shellAmmo: Object.fromEntries([...document.querySelectorAll("[data-shell-ammo]")]
      .map((element) => [element.dataset.shellAmmo, element])),
  };
  const multiplayerPanel = document.getElementById("multiplayer-panel");
  const multiplayerStatus = document.getElementById("multiplayer-status");
  const multiplayerRoster = document.getElementById("multiplayer-roster");
  let networkInitialized = false;
  let networkSelfPose = null;
  function applyNetworkPlayers(players, roomStatus = "waiting") {
    const present = new Set(players.map((player) => player.id));
    for (const player of players) {
      if (player.id === multiplayer?.playerId) {
        state.team = player.team; state.health = player.health; state.destroyed = player.destroyed;
        state.parts = { ...state.parts, ...(player.parts ?? {}) };
        state.crew = { ...state.crew, ...(player.crew ?? {}) };
        state.crewHp = { ...state.crewHp, ...(player.crewHp ?? {}) };
        state.crewReplacementTimers = { ...state.crewReplacementTimers, ...(player.crewReplacementTimers ?? {}) };
        state.crewReplaced = { ...state.crewReplaced, ...(player.crewReplaced ?? {}) };
        state.ammoByType = { ...state.ammoByType, ...(player.ammoByType ?? {}) };
        state.ammo = Object.values(state.ammoByType).reduce((sum, count) => sum + count, 0);
        state.machineGunAmmo = player.machineGunAmmo ?? state.machineGunAmmo;
        if (Number.isFinite(player.reloadRemaining)) reloadRemaining = Math.max(0, player.reloadRemaining / 1000);
        const serverPosition = new THREE.Vector3(player.x, 0, player.z);
        networkSelfPose = { position: serverPosition, heading: player.heading };
        if (!networkInitialized) {
          tank.root.position.copy(serverPosition);
          heading = player.heading;
          tank.root.rotation.y = heading;
        }
        speed = player.speed ?? speed;
        state.position = tank.root.position; state.heading = heading;
        if (state.destroyed) tank.root.visible = false;
        networkInitialized = true;
      } else upsertRemotePlayer(player);
    }
    for (const id of remotePlayers.keys()) if (!present.has(id)) removeRemotePlayer(id);
    const roster = players.map((player) => `${player.team.toUpperCase()} · ${player.nickname}${player.id === multiplayer?.playerId ? " (you)" : ""}`).join("   |   ");
    multiplayerRoster.textContent = roster || "Waiting for players…";
    const needed = (mode === "1v1" ? 2 : 4) - players.length;
    if (hitbox.visible) {
      const toDegrees = (radians) => Math.round((((radians * 180 / Math.PI) % 360) + 360) % 360);
      multiplayerRoster.textContent = players.map((player) => {
        const self = player.id === multiplayer?.playerId ? " (you)" : "";
        const hullYaw = toDegrees(player.heading ?? 0);
        const turretYaw = toDegrees(player.turretWorldYaw ?? ((player.heading ?? 0) + (player.turretYaw ?? 0)));
        return `${player.team.toUpperCase()} · ${player.nickname}${self} H${hullYaw}° T${turretYaw}°`;
      }).join("   |   ");
    }
    multiplayerStatus.textContent = roomStatus === "started"
      ? `MATCH LIVE · ${multiplayer?.roomCode ?? ""}`
      : `ROOM ${multiplayer?.roomCode ?? "…"} · WAITING FOR ${needed} PLAYER${needed === 1 ? "" : "S"}`;
  }
  if (isMultiplayer) {
    multiplayerPanel.hidden = false;
    const serverUrl = params.get("server") || (location.hostname === "localhost"
      ? "ws://localhost:2567/multiplayer"
      : `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/multiplayer`);
    multiplayer = new MultiplayerClient({ url: serverUrl, onEvent: (message) => {
      if (message.type === "joined") {
        state.id = message.playerId; state.name = message.nickname; state.team = message.team;
        multiplayerPanel.hidden = false;
        applyNetworkPlayers(message.players, message.status);
      } else if (message.type === "state") applyNetworkPlayers(message.players ?? [], message.status);
      else if (message.type === "match-started") multiplayerStatus.textContent = `MATCH LIVE · ${message.roomCode}`;
      else if (message.type === "hit") {
        const hitPlayer = message.player;
        if (hitPlayer.id === multiplayer.playerId) {
          state.health = hitPlayer.health; state.destroyed = hitPlayer.destroyed;
          state.parts = { ...state.parts, ...(hitPlayer.parts ?? {}) };
          state.crew = { ...state.crew, ...(hitPlayer.crew ?? {}) };
          state.crewHp = { ...state.crewHp, ...(hitPlayer.crewHp ?? {}) };
          state.crewReplacementTimers = { ...state.crewReplacementTimers, ...(hitPlayer.crewReplacementTimers ?? {}) };
          state.crewReplaced = { ...state.crewReplaced, ...(hitPlayer.crewReplaced ?? {}) };
          if (state.destroyed) { createWreckVisual(state, message.result.explosion === true); tank.root.visible = false; }
        } else {
          upsertRemotePlayer(hitPlayer, message.result.explosion === true);
          const remote = remotePlayers.get(hitPlayer.id); if (remote) remote.lastHit = message.result;
        }
        const shell = message.category === "MG" ? runtimeMachineGunShell : runtimeShells[message.category];
        if (shell) engineAudio.playShellImpact(shell);
        const hit = message.result;
        const armorText = Number.isFinite(hit.armor) ? hit.armor : "bypassed";
        const impactText = hit.zone
          ? `${hit.zone}${hit.face ? ` ${hit.face}` : ""} armor ${armorText} · pen ${Number.isFinite(hit.pen) ? hit.pen : "—"}`
          : "No armor plate hit";
        hitReportText.textContent = `${hitPlayer.nickname}: ${hit.result.toUpperCase().replaceAll("-", " ")}\n${impactText}\n${(hit.effects ?? []).join(", ") || "No module or HP damage"}`;
        hitReportPanel.hidden = false; hitReportTimer = 5;
      }
      else if (message.type === "shot" && message.shooterId !== multiplayer.playerId) {
        const shooter = remotePlayers.get(message.shooterId);
        if (!shooter) return;
        const shell = message.category === "MG" ? runtimeMachineGunShell : runtimeShells[message.category];
        if (shell) {
          projectileSystem.fire({
            origin: new THREE.Vector3(message.origin.x, message.origin.y, message.origin.z),
            direction: new THREE.Vector3(message.direction.x, message.direction.y, message.direction.z),
            shell, shooter, spreadRadians: message.spreadRadians ?? 0, visualOnly: true,
          });
          engineAudio.playShellShot(shell);
        }
      } else if (message.type === "error") multiplayerStatus.textContent = message.message;
      else if (message.type === "disconnected") multiplayerStatus.textContent = "Disconnected from match server.";
    } });
    document.getElementById("multiplayer-menu").addEventListener("click", () => multiplayer?.leave());
    multiplayer.connect({
      mode, map: mapId, nickname: params.get("nickname") ?? localStorage.getItem("meatgrinder-nickname") ?? "Player",
      team: params.get("team") ?? localStorage.getItem("meatgrinder-team") ?? "auto",
      roomCode: params.get("room") ?? "",
    }).catch((error) => {
      multiplayerStatus.textContent = `${error.message} Start the server with npm run dev in the server folder.`;
      multiplayerRoster.textContent = "No bots will be spawned for 1v1 or 2v2.";
    });
  }
  let previousAlertText = "";
  let reloadDuration = 0;
  let loaderWasOut = false;
  let complete = false;

  // Engine state
  let engineOn = true;
  let startTimer = 0; // seconds left while the engine is starting
  const STARTUP_TIME = 1.2;
  let aiming = false;
  let selectedShellCategory = "APHE";
  let loadedShellCategory = "APHE";
  let reloadShellCategory = null;
  let reloadRemaining = 0;
  const machineGunTimers = { coax: 0, hull: 0 };
  let barrelRecoil = 0, barrelRecoilVelocity = 0;
  let hullRecoil = 0, hullRecoilVelocity = 0;
  const muzzleWorld = new THREE.Vector3();
  const shellDirection = new THREE.Vector3();
  const predictedImpact = new THREE.Vector3();
  let hasPredictedImpact = false;
  let aimingBracketScale = TIGER_TUNING.aimingBracketMovingScale;
  let focusTarget = null;
  let focusProgress = 0;
  let displayedFocusProgress = 0;
  let focusAimStage = 0;
  let focusAimComponent = null;

  function selectShellCategory(category) {
    if (!runtimeShells[category] || selectedShellCategory === category) return;
    selectedShellCategory = category;
    if (reloadRemaining > 0) {
      reloadShellCategory = category;
      reloadDuration = TIGER_TUNING.baseReloadSeconds * capabilities(state).reloadMul;
      reloadRemaining = reloadDuration;
    } else if (!loadedShellCategory && state.ammoByType[category] > 0) {
      reloadShellCategory = category;
      reloadDuration = TIGER_TUNING.baseReloadSeconds * capabilities(state).reloadMul;
      reloadRemaining = reloadDuration;
    }
  }

  function aimedShellCategory() {
    return loadedShellCategory ?? reloadShellCategory ?? selectedShellCategory;
  }

  function makePixelMark(pattern, color) {
    const group = new THREE.Group();
    const cell = TEXEL * 1.5;
    const geometry = new THREE.PlaneGeometry(cell, cell);
    const material = new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, toneMapped: false });
    const height = pattern.length;
    const width = Math.max(...pattern.map((row) => row.length));
    pattern.forEach((row, y) => {
      [...row].forEach((pixel, x) => {
        if (pixel !== "#") return;
        const square = new THREE.Mesh(geometry, material);
        square.position.set((x - (width - 1) / 2) * cell, ((height - 1) / 2 - y) * cell, 0);
        group.add(square);
      });
    });
    group.position.z = -2;
    camera.add(group);
    return group;
  }

  const normalCursor = makePixelMark(["..#..", "..#..", "#####", "..#..", "..#.."], 0xffffff);
  const targetBrackets = makePixelMark([
    "##           ##", "#             #", "#             #", "#             #",
    "#             #", "#             #", "#             #", "#             #", "##           ##",
  ], 0xff554a);
  const focusBrackets = makePixelMark([
    "#########", "#       #", "#       #", "#       #", "#       #",
    "#       #", "#       #", "#       #", "#########",
  ], 0xff554a);
  const impactCursor = makePixelMark(["..#..", "..#..", "#####", "..#..", "..#.."], 0xffdc62);
  targetBrackets.visible = false;
  focusBrackets.visible = false;
  impactCursor.visible = false;

  window.addEventListener("mousedown", (e) => {
    if (e.button === 2) {
      e.preventDefault();
      mouse.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
      aiming = true;
    } else if (e.button === 0 && aiming) {
      e.preventDefault();
      fireSelectedShell();
    }
  });
  window.addEventListener("mouseup", (e) => {
    if (e.button !== 2) return;
    aiming = false;
  });
  window.addEventListener("blur", () => {
    aiming = false;
  });
  window.addEventListener("contextmenu", (e) => e.preventDefault());

  const unlockAudio = () => {
    engineAudio.unlock();
    engineAudio.setEngineOn(engineOn);
    window.removeEventListener("keydown", unlockAudio);
    window.removeEventListener("pointerdown", unlockAudio);
  };
  window.addEventListener("keydown", unlockAudio);
  window.addEventListener("pointerdown", unlockAudio);

  window.addEventListener("keydown", (e) => {
    if (e.code !== "KeyI" || e.repeat) return;
    if (!engineOn && state.fuel <= 0) return; // no fuel, no start
    engineOn = !engineOn;
    startTimer = engineOn ? STARTUP_TIME : 0;
    engineAudio.setEngineOn(engineOn, engineOn);
  });
  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    if (e.code === "KeyF") {
      e.preventDefault();
      fireSelectedShell();
    }
    const shellIndex = { Digit1: 0, Digit2: 1, Digit3: 2 }[e.code];
    if (shellIndex !== undefined) selectShellCategory(SHELL_CATEGORY_ORDER[shellIndex]);
    if (e.code === "KeyK") {
      // Temporary combat hook: press K to simulate a frontal hit while combat is built.
      debugDamage(state);
      const result = resolveHit(state, { zone: "hull", face: "front", pen: 120 });
      state.lastHit = result;
    }
    if (e.code === "KeyB") {                   // TEST: blow up the nearest bridge
      const p = tank.root.position;
      const b = world.nearestBridge(p.x, p.z);
      if (b) world.destroyBridge(b.id);
    }
  });
  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyP" && !e.repeat) post.uniforms.uOn.value = 1 - post.uniforms.uOn.value;
  });

  const emitTimers = new Array(16).fill(0); // one per exhaust
  const tip = new THREE.Vector3();
  const camRight = new THREE.Vector3();
  const camUp = new THREE.Vector3();
  const camFwd = new THREE.Vector3();
  const hullMGStatus = document.getElementById("hull-mg-status");
  const clock = new THREE.Clock();

  function spreadForSpeed(currentSpeed) {
    const still = TIGER_TUNING.aimingStationarySpeedThreshold;
    const slow = TIGER_TUNING.aimingSlowSpeedThreshold;
    if (currentSpeed <= still) return TIGER_TUNING.aimingSpreadStationary;
    if (currentSpeed <= slow) {
      const t = (currentSpeed - still) / Math.max(slow - still, 0.001);
      return THREE.MathUtils.lerp(TIGER_TUNING.aimingSpreadStationary, TIGER_TUNING.aimingSpreadSlow, t);
    }
    const t = THREE.MathUtils.clamp((currentSpeed - slow) / Math.max(TIGER_TUNING.forwardTopSpeed - slow, 0.001), 0, 1);
    return THREE.MathUtils.lerp(TIGER_TUNING.aimingSpreadSlow, TIGER_TUNING.aimingSpreadMoving, t);
  }

  function isBarrelAlignedWithAimPoint() {
    tank.root.updateMatrixWorld(true);
    muzzle.getWorldPosition(muzzleWorld);
    const wantedYaw = Math.atan2(aimPoint.x - tank.root.position.x, aimPoint.z - tank.root.position.z);
    const yawError = angleDiff(heading + tank.turret.rotation.y, wantedYaw);
    const range = Math.hypot(aimPoint.x - muzzleWorld.x, aimPoint.z - muzzleWorld.z);
    const aimingShell = runtimeShells[aimedShellCategory()];
    const muzzleSpeed = aimingShell.muzzleVelocity;
    const gravity = aimingShell.gravity;
    const height = aimPoint.y - muzzleWorld.y;
    const speedSquared = muzzleSpeed * muzzleSpeed;
    const discriminant = speedSquared * speedSquared - gravity * (gravity * range * range + 2 * height * speedSquared);
    if (discriminant < 0) return false;
    const tangent = range > 0.01 ? (speedSquared - Math.sqrt(discriminant)) / (gravity * range) : 0;
    const wantedElevation = THREE.MathUtils.clamp(
      Math.atan(tangent), TIGER_TUNING.aimingGunMinElevation, TIGER_TUNING.aimingGunMaxElevation,
    );
    const elevationError = -tank.gun.rotation.x - wantedElevation;
    const tolerance = THREE.MathUtils.degToRad(TIGER_TUNING.targetFocusAlignmentToleranceDegrees);
    return Math.abs(yawError) <= tolerance && Math.abs(elevationError) <= tolerance;
  }

  function fireSelectedShell() {
    const abilities = capabilities(state);
    if (!aiming || !abilities.canFire || reloadRemaining > 0 || (multiplayer && !multiplayer.started)) return;
    const firedCategory = loadedShellCategory;
    if (!firedCategory || state.ammoByType[firedCategory] < 1) return;
    const baseShell = runtimeShells[firedCategory];
    let focusedShell = firedCategory === "APHE"
      ? {
        ...baseShell,
        postPenDamage: THREE.MathUtils.lerp(
          TIGER_TUNING.apheFocusDamageMinimum,
          TIGER_TUNING.apheFocusDamageMaximum,
          focusProgress,
        ),
      }
      : firedCategory === "APCR"
        ? {
          ...baseShell,
          postPenDamage: THREE.MathUtils.lerp(
            TIGER_TUNING.apcrFocusDamageMinimum,
            TIGER_TUNING.apcrFocusDamageMaximum,
            focusProgress,
          ),
        }
        : baseShell;
    if (focusAimComponent?.zone === "track") {
      focusedShell = {
        ...focusedShell,
        trackDamageChance: THREE.MathUtils.lerp(
          baseShell.trackDamageChance ?? 0.65,
          TIGER_TUNING.targetFocusTrackDamageChance,
          focusProgress,
        ),
      };
    } else if (focusAimComponent?.zone === "gun") {
      focusedShell = {
        ...focusedShell,
        barrelDamageChance: THREE.MathUtils.lerp(
          baseShell.barrelDamageChance ?? 0.08,
          TIGER_TUNING.targetFocusBarrelDamageChance,
          focusProgress,
        ),
      };
    }
    const focusSpreadMultiplier = THREE.MathUtils.lerp(1, TIGER_TUNING.targetFocusSpreadMultiplier, focusProgress);
    tank.root.updateMatrixWorld(true);
    muzzle.getWorldPosition(muzzleWorld);
    tank.gun.getWorldDirection(shellDirection);
    const firedDirection = projectileSystem.fire({
      origin: muzzleWorld,
      direction: shellDirection,
      shell: focusedShell,
      shooter: state,
      spreadRadians: spreadForSpeed(Math.abs(speed)) * abilities.spreadMul * focusSpreadMultiplier,
      visualOnly: !!multiplayer,
    });
    if (multiplayer) multiplayer.sendShot(firedCategory, muzzleWorld, firedDirection, 0, focusedShell.postPenDamage);
    engineAudio.playShellShot(baseShell);
    barrelRecoilVelocity += TIGER_TUNING.barrelRecoilImpulse;
    hullRecoilVelocity += TIGER_TUNING.hullRecoilImpulse;
    state.ammoByType[firedCategory] -= 1;
    state.ammo -= 1;
    loadedShellCategory = null;
    reloadShellCategory = selectedShellCategory;
    reloadDuration = TIGER_TUNING.baseReloadSeconds * abilities.reloadMul;
    reloadRemaining = reloadDuration;
  }

  function fireMachineGun(kind, mount, rate, spread) {
    if (machineGunTimers[kind] > 0 || state.machineGunAmmo < 1 || (multiplayer && !multiplayer.started)) return;
    tank.root.updateMatrixWorld(true);
    mount.muzzle.getWorldPosition(muzzleWorld);
    mount.muzzle.getWorldDirection(shellDirection);
    const firedDirection = projectileSystem.fire({
      origin: muzzleWorld, direction: shellDirection,
      shell: runtimeMachineGunShell, shooter: state, spreadRadians: spread, visualOnly: !!multiplayer,
    });
    if (multiplayer) multiplayer.sendShot("MG", muzzleWorld, firedDirection, 0);
    engineAudio.playMachineGunShot();
    state.machineGunAmmo = Math.max(0, state.machineGunAmmo - 1);
    machineGunTimers[kind] = 1 / rate;
  }

  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);
    tickCrewRecovery(state, dt);
    for (const target of testTargets) tickCrewRecovery(target, dt);
    if (state.crew.loader === "out" && !loaderWasOut) {
      loaderWasOut = true;
      if (reloadRemaining > 0) { reloadRemaining += reloadDuration; reloadDuration *= 2; }
    } else if (state.crew.loader !== "out") loaderWasOut = false;
    for (const remote of remotePlayers.values()) {
      const blend = 1 - Math.exp(-12 * dt);
      remote.visualRoot.position.lerp(remote.networkTarget.position, blend);
      remote.visualRoot.rotation.y += angleDiff(remote.visualRoot.rotation.y, remote.networkTarget.heading) * blend;
      remote.position.copy(remote.visualRoot.position);
      remote.heading = remote.visualRoot.rotation.y;
      if (remote.aiTurret) {
        const localTurretYaw = angleDiff(remote.visualRoot.rotation.y, remote.networkTarget.turretWorldYaw);
        remote.aiTurret.rotation.y += angleDiff(remote.aiTurret.rotation.y, localTurretYaw) * blend;
      }
      if (remote.aiGun) remote.aiGun.rotation.x += (remote.networkTarget.gunPitch - remote.aiGun.rotation.x) * blend;
    }
    for (const enemy of enemyTanks) {
      if (enemy.destroyed || !enemy.aiTurret || !enemy.aiGun) continue;
      const enemyAbilities = capabilities(enemy);
      const dx = tank.root.position.x - enemy.position.x;
      const dz = tank.root.position.z - enemy.position.z;
      const distance = Math.max(1, Math.hypot(dx, dz));
      const wantedYaw = Math.atan2(dx, dz);
      const localYaw = angleDiff(enemy.heading, wantedYaw);
      enemy.aiTurret.rotation.y += THREE.MathUtils.clamp(angleDiff(enemy.aiTurret.rotation.y, localYaw), -0.42 * dt, 0.42 * dt);
      const elevation = Math.atan2(1.0 - 2.05, distance);
      enemy.aiGun.rotation.x += THREE.MathUtils.clamp(-elevation - enemy.aiGun.rotation.x, -0.18 * dt, 0.18 * dt);
      enemy.aiCooldown -= dt;
      if (enemy.aiCooldown <= 0 && enemyAbilities.canFire && Math.abs(angleDiff(enemy.heading + enemy.aiTurret.rotation.y, wantedYaw)) < 0.12) {
        enemy.visualRoot.updateMatrixWorld(true);
        const origin = enemy.aiMuzzle.getWorldPosition(new THREE.Vector3());
        const direction = enemy.aiGun.getWorldDirection(new THREE.Vector3());
        projectileSystem.fire({ origin, direction, shell: enemy.aiShell ?? runtimeShells.APHE, shooter: enemy, spreadRadians: 0.018 * enemyAbilities.spreadMul });
        enemy.aiCooldown = (4.5 + Math.random() * 2.5) * enemyAbilities.reloadMul;
      }
    }
    const wasReloading = reloadRemaining > 0;
    reloadRemaining = Math.max(0, reloadRemaining - dt);
    if (wasReloading && reloadRemaining === 0) {
      loadedShellCategory = reloadShellCategory && state.ammoByType[reloadShellCategory] > 0
        ? reloadShellCategory
        : null;
      reloadShellCategory = null;
    }
    hitReportTimer = Math.max(0, hitReportTimer - dt);
    if (hitReportTimer === 0) hitReportPanel.hidden = true;
    machineGunTimers.coax = Math.max(0, machineGunTimers.coax - dt);
    machineGunTimers.hull = Math.max(0, machineGunTimers.hull - dt);
    const abilities = capabilities(state);

    if (engineOn && startTimer > 0) startTimer = Math.max(0, startTimer - dt);
    const running = engineOn && startTimer === 0;
    // Fuel: a little at idle, more under load. An empty tank stalls the engine.
    stepFuel(state, dt, running, Math.abs(speed) / TIGER_TUNING.forwardTopSpeed);
    if (state.fuel <= 0 && engineOn) {
      engineOn = false;
      startTimer = 0;
      engineAudio.setEngineOn(false);
    }

    // Drive (only while the engine is running)
    const networkCanControl = !multiplayer || multiplayer.started;
    const throttle = running && networkCanControl ? (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0) : 0;
    const steer = running && networkCanControl ? (keys.KeyA ? 1 : 0) - (keys.KeyD ? 1 : 0) : 0;
    const terrain = 1; // YOUR TURN: the speed multiplier of the tile under the tank
    const speedLimit = throttle < 0 ? TIGER_TUNING.reverseTopSpeed : TIGER_TUNING.forwardTopSpeed;
    const targetSpeed = abilities.canDrive && (throttle >= 0 || abilities.canReverse)
      ? throttle * speedLimit * terrain * abilities.speedMul
      : 0;
    const acceleration = throttle < 0
      ? TIGER_TUNING.reverseAcceleration
      : throttle > 0
        ? TIGER_TUNING.forwardAcceleration
        : TIGER_TUNING.coastingDeceleration;
    const maxChange = (running ? acceleration : TIGER_TUNING.coastingDeceleration) * dt;
    speed += THREE.MathUtils.clamp(targetSpeed - speed, -maxChange, maxChange);
    // Opposite-direction input is braking until the tank stops, not engine load.
    const braking = Math.abs(speed) > 0.001 && throttle * speed < 0;
    const audioLoad = running && !braking
      ? THREE.MathUtils.clamp(Math.abs(speed) / TIGER_TUNING.forwardTopSpeed + Math.abs(throttle) * 0.55, 0, 1)
      : 0;
    const engineLoad = running
      ? THREE.MathUtils.clamp(Math.abs(speed) / TIGER_TUNING.forwardTopSpeed + Math.abs(throttle) * 0.55, 0, 1)
      : 0;
    engineAudio.update(startTimer > 0, audioLoad);
    if (multiplayer) {
      // The server owns online movement. Smoothly follow its snapshots instead of
      // running a second local simulation that fights the authoritative pose.
      if (networkSelfPose) {
        const blend = 1 - Math.exp(-dt * 14);
        tank.root.position.lerp(networkSelfPose.position, blend);
        heading += angleDiff(heading, networkSelfPose.heading) * blend;
      }
    } else {
      heading += steer * TIGER_TUNING.hullTurnRate * abilities.turnMul * dt;
      tank.root.position.x += Math.sin(heading) * speed * dt;
      tank.root.position.z += Math.cos(heading) * speed * dt;
      // Push the tank out of walls, trees, houses and water
      if (collide(mission, tank.root.position, heading)) speed *= Math.max(0, 1 - 6 * dt);
      // Solid props block the tank; shrubs and rubble collapse under it
      const hit = world.update(tank.root.position, heading, dt);
      if (hit.pushed) speed *= Math.max(0, 1 - 6 * dt);
      for (const c of hit.crushed) {
        for (let i = 0; i < 6; i++) {
          smoke.emit(new THREE.Vector3(c.x, 0.4, c.z), {
            vel: new THREE.Vector3((Math.random() - 0.5) * 1.6, 0.8 + Math.random() * 0.8, (Math.random() - 0.5) * 1.6),
            size0: 0.2, size1: 0.8, life: 0.8, alpha: 0.5, shade: 0.95,
          });
        }
      }
    }
    tank.root.rotation.y = heading;
    state.heading = heading;
    // Each track moves at its own speed: steering slows one side and speeds up the other
    const omega = steer * TIGER_TUNING.hullTurnRate * abilities.turnMul;
    const sideSpeed = (side) => speed - side * omega * TRACK_GAUGE;

    for (const t of tracks) {
      const tex = t.mesh.material.map;
      const link = t.mesh.scale.z / tex.repeat.x; // length of one link in metres
      const next = tex.offset.x - (sideSpeed(t.side) * TRACK_SCROLL * dt) / link;
      tex.offset.x = ((next % 1) + 1) % 1; // keep the number small
    }
    for (const w of wheels) {
      w.mesh.rotateZ((w.side * sideSpeed(w.side) * dt) / WHEEL_RADIUS);
    }
    // The turret follows the target cursor only while right mouse is held.
    raycaster.setFromCamera(mouse, camera);
    const hasCursorGroundPoint = raycaster.ray.intersectPlane(groundPlane, aimPoint);
    let cursorTarget = null;
    if (aiming && hasCursorGroundPoint) {
      for (const target of testTargets) {
        if (target.destroyed) continue;
        const halfWidth = target.hitHalfWidth ?? 1.35;
        const halfLength = target.hitHalfLength ?? 2.8;
        const centerZ = target.hitCenterOffsetZ ?? -0.6;
        const hitHeight = target.hitHeight ?? 2.4;
        const c = Math.cos(target.heading ?? 0);
        const s = Math.sin(target.heading ?? 0);
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const localX of [-halfWidth, halfWidth]) {
          for (const localZ of [centerZ - halfLength, centerZ + halfLength]) {
            for (const y of [0, hitHeight]) {
              const corner = new THREE.Vector3(
                target.position.x + localX * c + localZ * s,
                target.position.y + y,
                target.position.z - localX * s + localZ * c,
              ).project(camera);
              minX = Math.min(minX, corner.x);
              maxX = Math.max(maxX, corner.x);
              minY = Math.min(minY, corner.y);
              maxY = Math.max(maxY, corner.y);
            }
          }
        }
        if (mouse.x >= minX && mouse.x <= maxX && mouse.y >= minY && mouse.y <= maxY) {
          cursorTarget = target;
          break;
        }
      }
    }
    if (cursorTarget) {
      if (focusTarget !== cursorTarget) {
        focusProgress = 0;
        focusAimStage = 0;
        focusAimComponent = null;
      }
      focusTarget = cursorTarget;
    } else if (focusProgress > 0) {
      focusProgress = Math.max(0, focusProgress - dt / Math.max(TIGER_TUNING.targetFocusDecaySeconds, 0.01));
      if (focusProgress === 0) focusTarget = null;
    } else {
      focusTarget = null;
      focusAimStage = 0;
      focusAimComponent = null;
    }
    if (focusTarget && aimedShellCategory() !== "HE" && focusProgress > 0) {
      const dx = tank.root.position.x - focusTarget.position.x;
      const dz = tank.root.position.z - focusTarget.position.z;
      const localX = dx * Math.cos(focusTarget.heading ?? 0) - dz * Math.sin(focusTarget.heading ?? 0);
      const localZ = dx * Math.sin(focusTarget.heading ?? 0) + dz * Math.cos(focusTarget.heading ?? 0);
      const face = Math.abs(localX) > Math.abs(localZ) ? "side" : localZ >= 0 ? "front" : "rear";
      const armor = focusTarget.armor?.[face] ?? Infinity;
      const cannotPenetrate = runtimeShells[aimedShellCategory()].penetration < armor;
      if (!cannotPenetrate) {
        // Keep the aim point in the hull so penetrating shots can reach crew
        // and hull modules such as the ammo rack.
        focusAimStage = 0;
        focusAimComponent = null;
      } else if (focusProgress >= TIGER_TUNING.targetFocusPrecisionAimThreshold && focusAimStage < 2) {
        focusAimStage = 2;
        focusAimComponent = focusTarget.hasGun && Math.random() < TIGER_TUNING.targetFocusBarrelAimChance
          ? { zone: "gun" }
          : focusTarget.hasTracks
            ? { zone: "track", side: Math.random() < 0.5 ? -1 : 1 }
            : null;
      } else if (focusProgress >= TIGER_TUNING.targetFocusTrackAimThreshold && focusAimStage < 1) {
        focusAimStage = 1;
        focusAimComponent = focusTarget.hasTracks && Math.random() < TIGER_TUNING.targetFocusTrackAimChance
          ? { zone: "track", side: Math.random() < 0.5 ? -1 : 1 }
          : null;
      }
    } else if (aimedShellCategory() === "HE") {
      focusAimStage = 0;
      focusAimComponent = null;
    }
    let hullMachineGunInArc = false;
    let wantedHullMGYaw = 0;
    if (hasCursorGroundPoint) {
      const cursorBearing = Math.atan2(aimPoint.x - tank.root.position.x, aimPoint.z - tank.root.position.z);
      const hullMGOffset = angleDiff(heading, cursorBearing);
      hullMachineGunInArc = Math.abs(hullMGOffset) <= HULL_MG_FREEPLAY;
      wantedHullMGYaw = THREE.MathUtils.clamp(hullMGOffset, -HULL_MG_FREEPLAY, HULL_MG_FREEPLAY);
    }
    hullMachineGun.assembly.rotation.y = THREE.MathUtils.damp(hullMachineGun.assembly.rotation.y, wantedHullMGYaw, 8, dt);
    let barrelAligned = false;
    if (aiming && hasCursorGroundPoint) {
      if (focusTarget) {
        const localX = focusAimComponent?.zone === "track" ? focusAimComponent.side * 1.48 : 0;
        const localY = focusAimComponent?.zone === "track" ? 0.45 : focusAimComponent?.zone === "gun" ? 1.83 : 1.25;
        const localZ = focusAimComponent?.zone === "track" ? 1.35 : focusAimComponent?.zone === "gun" ? 3.3 : (focusTarget.hitCenterOffsetZ ?? -0.6);
        const targetCos = Math.cos(focusTarget.heading ?? 0);
        const targetSin = Math.sin(focusTarget.heading ?? 0);
        aimPoint.set(
          focusTarget.position.x + localX * targetCos + localZ * targetSin,
          focusTarget.position.y + localY,
          focusTarget.position.z - localX * targetSin + localZ * targetCos,
        );
      }
      barrelAligned = isBarrelAlignedWithAimPoint();
      if (cursorTarget && barrelAligned) {
        focusProgress = Math.min(1, focusProgress + dt / Math.max(TIGER_TUNING.targetFocusBuildSeconds, 0.01));
      }
      displayedFocusProgress = THREE.MathUtils.damp(
        displayedFocusProgress,
        cursorTarget && barrelAligned ? focusProgress : 0,
        TIGER_TUNING.targetFocusBracketResponse,
        dt,
      );
      hasPredictedImpact = false;
      const wanted = Math.atan2(
        aimPoint.x - tank.root.position.x,
        aimPoint.z - tank.root.position.z
      );
      const diff = angleDiff(heading + tank.turret.rotation.y, wanted);
      const engineTurretMultiplier = running ? 1 : TIGER_TUNING.turretTurnRateEngineOffMultiplier;
      const step = TIGER_TUNING.turretTurnRate * abilities.turretMul * engineTurretMultiplier * dt;
      tank.turret.rotation.y += THREE.MathUtils.clamp(diff, -step, step);

      // Set barrel elevation so the predicted ballistic arc reaches the ground target.
      tank.root.updateMatrixWorld(true);
      muzzle.getWorldPosition(muzzleWorld);
      const range = Math.hypot(aimPoint.x - muzzleWorld.x, aimPoint.z - muzzleWorld.z);
      const aimingShell = runtimeShells[aimedShellCategory()];
      const muzzleSpeed = aimingShell.muzzleVelocity;
      const gravity = aimingShell.gravity;
      const height = aimPoint.y - muzzleWorld.y;
      const speedSquared = muzzleSpeed * muzzleSpeed;
      const discriminant = speedSquared * speedSquared - gravity * (gravity * range * range + 2 * height * speedSquared);
      if (discriminant >= 0) {
        const tangent = range > 0.01 ? (speedSquared - Math.sqrt(discriminant)) / (gravity * range) : 0;
        const targetElevation = THREE.MathUtils.clamp(
          Math.atan(tangent), TIGER_TUNING.aimingGunMinElevation, TIGER_TUNING.aimingGunMaxElevation
        );
        const currentElevation = -tank.gun.rotation.x;
        const elevationStep = TIGER_TUNING.aimingGunElevationRate * dt;
        const elevation = currentElevation + THREE.MathUtils.clamp(targetElevation - currentElevation, -elevationStep, elevationStep);
        tank.gun.rotation.x = -elevation;
      }

      tank.root.updateMatrixWorld(true);
      muzzle.getWorldPosition(muzzleWorld);
      tank.gun.getWorldDirection(shellDirection);
      const verticalSpeed = shellDirection.y * muzzleSpeed;
      const flightTime = (verticalSpeed + Math.sqrt(verticalSpeed * verticalSpeed + 2 * gravity * muzzleWorld.y)) / gravity;
      predictedImpact.copy(muzzleWorld).addScaledVector(shellDirection, muzzleSpeed * flightTime);
      predictedImpact.y = 0;
      hasPredictedImpact = true;
    } else {
      hasPredictedImpact = false;
      displayedFocusProgress = THREE.MathUtils.damp(
        displayedFocusProgress, 0, TIGER_TUNING.targetFocusBracketResponse, dt,
      );
    }

    const barrelRecoilAcceleration =
      -TIGER_TUNING.barrelRecoilSpring * barrelRecoil - TIGER_TUNING.barrelRecoilDamping * barrelRecoilVelocity;
    barrelRecoilVelocity += barrelRecoilAcceleration * dt;
    barrelRecoil = Math.max(0, barrelRecoil + barrelRecoilVelocity * dt);
    if (barrelRecoil === 0 && barrelRecoilVelocity < 0) barrelRecoilVelocity = 0;
    tank.gunRecoil.position.z = -barrelRecoil;

    const hullRecoilAcceleration =
      -TIGER_TUNING.hullRecoilSpring * hullRecoil - TIGER_TUNING.hullRecoilDamping * hullRecoilVelocity;
    hullRecoilVelocity += hullRecoilAcceleration * dt;
    hullRecoil = Math.max(0, hullRecoil + hullRecoilVelocity * dt);
    if (hullRecoil === 0 && hullRecoilVelocity < 0) hullRecoilVelocity = 0;
    tank.body.position.z = -hullRecoil;

    // ---------- Exhaust smoke ----------
    tank.root.updateMatrixWorld(true); // so exhaust positions are current
    const load = running
      ? THREE.MathUtils.clamp(engineLoad + Math.abs(steer) * 0.3, 0, 1)
      : 0;

    let rate = 0; // puffs per second, per exhaust
    if (startTimer > 0) rate = 30; // startup burst
    else if (running) rate = 3 + 14 * load; // idle is thin, driving is thick
    const heavy = startTimer > 0 ? 1 : load; // 0 = idle smoke, 1 = hard working

    tank.exhausts.forEach((exhaust, i) => {
      emitTimers[i] += rate * dt;
      while (emitTimers[i] >= 1) {
        emitTimers[i] -= 1;
        exhaust.getWorldPosition(tip);
        smoke.emit(tip, {
          vel: new THREE.Vector3(
            -Math.sin(heading) * 0.8 + (Math.random() - 0.5) * 0.4,
            0.9 + heavy * 0.6 + Math.random() * 0.3,
            -Math.cos(heading) * 0.8 + (Math.random() - 0.5) * 0.4
          ),
          size0: 0.12 + 0.1 * heavy,
          size1: 0.5 + 0.6 * heavy,
          life: 1.2 + 0.8 * heavy,
          alpha: 0.25 + 0.35 * heavy,
          shade: 0.75 - 0.55 * heavy, // light grey at idle, dark when working
        });
      }
    });
    if (keys.Space) {
      fireMachineGun("coax", coaxMachineGun, 8, 0.004);
      if (hullMachineGunInArc) fireMachineGun("hull", hullMachineGun, 7, 0.009);
    }
    hullMGStatus.textContent = hullMachineGunInArc ? "HULL MG: IN ARC" : "HULL MG: OUT OF ARC";
    projectileSystem.update(dt);
    for (const target of testTargets) target.visualRoot.visible = !target.destroyed;
    for (const wreckRecord of wrecks) {
      wreckRecord.age += dt;
      wreckRecord.flames.forEach((flame, index) => {
        const flicker = 0.86 + Math.sin(wreckRecord.age * 17 + index * 2.1) * 0.14 + Math.random() * 0.08;
        flame.scale.y = flicker;
        flame.material.opacity = 0.68 + Math.random() * 0.25;
      });
      wreckRecord.smokeTimer += dt;
      if (wreckRecord.smokeTimer >= 0.22) {
        wreckRecord.smokeTimer = 0;
        wreckRecord.root.updateMatrixWorld(true);
        const smokeOrigin = new THREE.Vector3(0, 1.5, -0.4).applyMatrix4(wreckRecord.root.matrixWorld);
        smoke.emit(smokeOrigin, {
          vel: new THREE.Vector3((Math.random() - 0.5) * 0.5, 0.65 + Math.random() * 0.4, (Math.random() - 0.5) * 0.5),
          size0: 0.2, size1: 1.6, life: 2.2, alpha: 0.45, shade: 0.18,
        });
      }
    }
    for (let i = explosionEffects.length - 1; i >= 0; i--) {
      const effect = explosionEffects[i]; effect.age += dt;
      const t = Math.min(1, effect.age / effect.life);
      effect.mesh.scale.setScalar(0.5 + t * 7.5);
      effect.material.opacity = (1 - t) * 0.95;
      for (const shard of effect.debris) {
        shard.velocity.y -= 14 * dt;
        shard.mesh.position.addScaledVector(shard.velocity, dt);
        shard.mesh.rotation.x += shard.spin * dt;
        shard.mesh.rotation.z += shard.spin * 0.7 * dt;
      }
      if (t < 1) continue;
      scene.remove(effect.mesh); effect.mesh.geometry.dispose(); effect.material.dispose();
      for (const shard of effect.debris) { scene.remove(shard.mesh); shard.mesh.geometry.dispose(); shard.mesh.material.dispose(); }
      explosionEffects.splice(i, 1);
    }
    smoke.update(dt);

    engineLabel.textContent =
      "ENGINE: " + (!engineOn ? "OFF" : startTimer > 0 ? "STARTING" : "ON");
    // ---------- Supply camps ----------
    const tp = tank.root.position;
    const camp = mission.camps.find((c) => c.supply && Math.hypot(c.x - tp.x, c.z - tp.z) < c.radius);
    const stopped = Math.abs(speed) < 0.6;
    const doing = camp && stopped ? serviceTick(state, dt, !engineOn) : [];
    const repairStatus = repairTick(state, dt, Math.abs(speed) < 0.12);

    // ---------- Objective ----------
    let objective = "";
    for (const o of mission.objectives) {
      if (o.type !== "reachCamp") continue;
      const goal = mission.camps.find((c) => c.id === o.camp);
      if (!goal) continue;
      const dist = Math.hypot(goal.x - tp.x, goal.z - tp.z);
      if (dist < goal.radius * 0.6) complete = true;
      objective = complete ? `MISSION COMPLETE: you reached the ${goal.name}` : `OBJECTIVE: ${o.text} (${Math.round(dist)} m)`;
    }

    // ---------- HUD ----------
    const notes = [];
    if (camp && !stopped) notes.push("stop to resupply");
    if (camp && stopped && engineOn && state.fuel < LIMITS.fuel) notes.push("engine off (I) to refuel");
    notes.push(...doing);
    if (state.lastHit) notes.push(`LAST HIT: ${state.lastHit.result.toUpperCase()}${state.lastHit.effects.length ? ` — ${state.lastHit.effects.join(", ")}` : ""}`);
    if (!abilities.canDrive) notes.push("MOBILITY DISABLED");
    if (camp && !notes.length) notes.push("fully stocked");
    const targetReadout = testTargets.map((target) => {
      if (target.kind === "infantry") return `${target.name}: ${Math.floor(target.health)}/5 HP${target.destroyed ? " OUT" : ""}`;
      const casualties = target.activeCrewRoles.filter((role) => target.crew[role] === "out").length;
      return `${target.name}: ${Math.floor(target.health)}/${target.maxHealth} HP · CREW ${target.activeCrewRoles.length - casualties}/${target.activeCrewRoles.length}${target.lastHit ? ` · ${target.lastHit.result.toUpperCase()}` : ""}${target.destroyed ? " DESTROYED" : ""}`;
    });
    status.textContent = [
      objective,
      `FUEL ${Math.round(state.fuel)}/${LIMITS.fuel} L   AMMO ${Math.floor(state.ammo)}/${LIMITS.ammo}` + (state.fuel <= 0 ? "   OUT OF FUEL" : ""),
      repairStatus,
      focusTarget ? `AIM ${focusTarget.name}  FOCUS ${Math.round(focusProgress * 100)}%${aimedShellCategory() === "APHE" ? `  APHE POST-PEN ${THREE.MathUtils.lerp(TIGER_TUNING.apheFocusDamageMinimum, TIGER_TUNING.apheFocusDamageMaximum, focusProgress).toFixed(1)}` : aimedShellCategory() === "APCR" ? `  APCR POST-PEN ${THREE.MathUtils.lerp(TIGER_TUNING.apcrFocusDamageMinimum, TIGER_TUNING.apcrFocusDamageMaximum, focusProgress).toFixed(1)}` : ""}` : "",
      cursorTarget ? (barrelAligned ? "BARREL ON TARGET" : "ALIGNING BARREL") : "",
      `${mission.name.toUpperCase()}  (vehicle hitboxes toggle above)`,
      ...targetReadout,
      camp ? `${camp.name}: ${notes.join(" · ")}` : "",
    ].filter(Boolean).join("\n");

    combatHud.hpCurrent.textContent = String(Math.floor(state.health));
    combatHud.hpMaximum.textContent = String(state.maxHealth);
    const healthRatio = THREE.MathUtils.clamp(state.health / Math.max(state.maxHealth, 1), 0, 1);
    combatHud.hpFill.style.width = `${healthRatio * 100}%`;
    combatHud.hpFill.classList.toggle("warning", healthRatio <= 0.6 && healthRatio > 0.3);
    combatHud.hpFill.classList.toggle("critical", healthRatio <= 0.3);
    for (const [category, element] of Object.entries(combatHud.shellAmmo)) {
      element.textContent = String(Math.floor(state.ammoByType[category]));
    }
    for (const card of combatHud.shellCards) {
      card.classList.toggle("selected", card.dataset.weaponShell === selectedShellCategory);
    }
    combatHud.chamber.textContent = loadedShellCategory
      ? `CHAMBER ${loadedShellCategory}${loadedShellCategory !== selectedShellCategory ? ` · NEXT ${selectedShellCategory}` : ""}`
      : reloadRemaining > 0
        ? `LOADING ${reloadShellCategory ?? selectedShellCategory}`
        : "CHAMBER EMPTY";
    combatHud.mgAmmo.textContent = `${Math.floor(state.machineGunAmmo)}/${state.machineGunAmmoCapacity ?? MACHINE_GUN_AMMO_CAPACITY}`;

    const partLabels = {
      leftTrack: "LEFT TRACK", rightTrack: "RIGHT TRACK", engine: "ENGINE",
      transmission: "TRANSMISSION", gun: "MAIN GUN", turretRing: "TURRET RING", ammoRack: "AMMO RACK",
    };
    const damageAlerts = Object.entries(state.parts)
      .filter(([, condition]) => condition !== "ok")
      .map(([part, condition]) => `${partLabels[part] ?? part.toUpperCase()} ${condition.toUpperCase()}`);
    damageAlerts.push(...state.activeCrewRoles
      .filter((role) => state.crew[role] === "out" || state.crew[role] === "wounded")
      .map((role) => `${role.toUpperCase()} ${state.crew[role] === "out" ? "KILLED" : "WOUNDED"}`));
    for (const role of ["driver", "gunner"]) {
      if (state.crew[role] === "out" && (state.crewReplacementTimers[role] ?? 0) > 0) damageAlerts.push(`${role.toUpperCase()} REPLACEMENT ${Math.ceil(state.crewReplacementTimers[role])}s`);
      else if (state.crewReplaced[role]) damageAlerts.push(`${role.toUpperCase()} REPLACED`);
    }
    const alertText = damageAlerts.length ? damageAlerts.join("|") : "NOMINAL";
    if (alertText !== previousAlertText) {
      combatHud.alerts.replaceChildren();
      for (const message of damageAlerts.length ? damageAlerts : ["CREW & MODULES NOMINAL"]) {
        const badge = document.createElement("span");
        badge.className = damageAlerts.length ? "combat-alert" : "combat-alert nominal";
        badge.textContent = message;
        combatHud.alerts.append(badge);
      }
      previousAlertText = alertText;
    }

    const selectedAmmo = state.ammoByType[selectedShellCategory];
    const reloadReady = reloadRemaining <= 0 && abilities.canFire && loadedShellCategory !== null;
    const reloadProgress = reloadDuration > 0
      ? THREE.MathUtils.clamp(1 - reloadRemaining / reloadDuration, 0, 1)
      : 1;
    combatHud.reloadFill.style.width = `${reloadProgress * 100}%`;
    combatHud.reloadFill.classList.toggle("ready", reloadReady);
    combatHud.reloadLabel.classList.toggle("ready", reloadReady);
    combatHud.reloadLabel.classList.toggle("disabled", !abilities.canFire || (!loadedShellCategory && reloadRemaining <= 0));
    combatHud.reloadLabel.textContent = !abilities.canFire
      ? "GUN DISABLED"
      : reloadRemaining > 0
        ? `RELOAD ${reloadRemaining.toFixed(1)}s`
        : loadedShellCategory
          ? "READY"
          : selectedAmmo <= 0
            ? "OUT OF AMMO"
            : "LOAD ROUND";

    // Camera follows the tank, snapped to the pixel grid
    const p = tank.root.position;
    camera.position.set(p.x + CAM_OFFSET.x, CAM_OFFSET.y, p.z + CAM_OFFSET.z);
    camera.lookAt(p.x, 0, p.z);
    camera.updateMatrixWorld();
    camera.matrixWorld.extractBasis(camRight, camUp, camFwd);

    const cx = camera.position.dot(camRight);
    const cy = camera.position.dot(camUp);
    const sx = Math.round(cx / TEXEL) * TEXEL;
    const sy = Math.round(cy / TEXEL) * TEXEL;
    camera.position.addScaledVector(camRight, sx - cx).addScaledVector(camUp, sy - cy);
    camera.updateMatrixWorld();

    const cursorX = mouse.x * (camera.right - camera.left) / 2;
    const cursorY = mouse.y * (camera.top - camera.bottom) / 2;
    normalCursor.visible = !aiming;
    targetBrackets.visible = aiming;
    focusBrackets.visible = aiming && Boolean(cursorTarget);
    const focusedVehicle = cursorTarget
      ? cursorTarget.kind === "vehicle"
      : focusTarget?.kind === "vehicle" && focusProgress > 0;
    impactCursor.visible = aiming && hasPredictedImpact && !focusedVehicle;
    normalCursor.position.set(cursorX, cursorY, -2);
    targetBrackets.position.set(cursorX, cursorY, -2);
    const currentSpeed = Math.abs(speed);
    const wantedBracketScale = currentSpeed <= TIGER_TUNING.aimingStationarySpeedThreshold
      ? TIGER_TUNING.aimingBracketStillScale
      : currentSpeed <= TIGER_TUNING.aimingSlowSpeedThreshold
        ? TIGER_TUNING.aimingBracketSlowScale
        : TIGER_TUNING.aimingBracketMovingScale;
    aimingBracketScale = THREE.MathUtils.damp(
      aimingBracketScale, wantedBracketScale, TIGER_TUNING.aimingBracketScaleResponse, dt
    );
    targetBrackets.scale.setScalar(aimingBracketScale);
    if (cursorTarget) {
      const halfWidth = cursorTarget.hitHalfWidth ?? 1.35;
      const halfLength = cursorTarget.hitHalfLength ?? 2.8;
      const centerZ = cursorTarget.hitCenterOffsetZ ?? -0.6;
      const hitHeight = cursorTarget.hitHeight ?? 2.4;
      const headingCos = Math.cos(cursorTarget.heading ?? 0);
      const headingSin = Math.sin(cursorTarget.heading ?? 0);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const localX of [-halfWidth, halfWidth]) {
        for (const localZ of [centerZ - halfLength, centerZ + halfLength]) {
          for (const y of [0, hitHeight]) {
            const corner = new THREE.Vector3(
              cursorTarget.position.x + localX * headingCos + localZ * headingSin,
              cursorTarget.position.y + y,
              cursorTarget.position.z - localX * headingSin + localZ * headingCos,
            ).project(camera);
            minX = Math.min(minX, corner.x);
            maxX = Math.max(maxX, corner.x);
            minY = Math.min(minY, corner.y);
            maxY = Math.max(maxY, corner.y);
          }
        }
      }
      const bracketCenterX = (minX + maxX) * 0.5;
      const bracketCenterY = (minY + maxY) * 0.5;
      focusBrackets.position.set(
        THREE.MathUtils.clamp(bracketCenterX, -1, 1) * (camera.right - camera.left) / 2,
        THREE.MathUtils.clamp(bracketCenterY, -1, 1) * (camera.top - camera.bottom) / 2,
        -2,
      );
      const focusBracketPadding = THREE.MathUtils.lerp(
        TIGER_TUNING.targetFocusBracketLargeScale,
        TIGER_TUNING.targetFocusBracketSmallScale,
        displayedFocusProgress,
      );
      const markCell = TEXEL * 1.5;
      const bracketWidth = (maxX - minX) * (camera.right - camera.left) * 0.5;
      const bracketHeight = (maxY - minY) * (camera.top - camera.bottom) * 0.5;
      const squareSize = Math.max(bracketWidth, bracketHeight)
        * focusBracketPadding * TIGER_TUNING.targetFocusBracketSizeMultiplier;
      focusBrackets.scale.set(
        squareSize / (9 * markCell),
        squareSize / (9 * markCell),
        1,
      );
    }
    if (hasPredictedImpact) {
      const projectedImpact = predictedImpact.clone().project(camera);
      const impactX = THREE.MathUtils.clamp(projectedImpact.x, -1, 1) * (camera.right - camera.left) / 2;
      const impactY = THREE.MathUtils.clamp(projectedImpact.y, -1, 1) * (camera.top - camera.bottom) / 2;
      impactCursor.position.set(impactX, impactY, -2);
    }

    // Put the leftover fraction back as a tiny shift of the whole image
    quad.position.set((((sx - cx) / TEXEL) * 2) / W, (((sy - cy) / TEXEL) * 2) / H, 0);

    // Render the scene small, then show it big
    post.uniforms.uSeed.value = Math.floor(performance.now() / 100) % 1000; // new grain 10x per second
    if (multiplayer) multiplayer.sendInput({ throttle, steer, turretWorldYaw: heading + tank.turret.rotation.y, gunPitch: tank.gun.rotation.x });
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.render(screenScene, screenCam);

    requestAnimationFrame(frame);
  }
  frame();
}

main();
