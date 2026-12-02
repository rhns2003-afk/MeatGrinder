import * as THREE from "three";
import { buildTiger } from "./shared/tankModel.js";
import { loadSkins } from "./shared/skins.js";
import { SmokeSystem } from "./shared/smoke.js";
import { initModel, loadModel } from "./shared/modelData.js";
import { loadMission, buildWorld, collide, tileAt } from "./game/mission.js";
import { createTankState, stepFuel, serviceTick, debugDamage, LIMITS } from "./game/tankState.js";
import { capabilities, createCombatUnit, resolveHit } from "./game/damage.js";
import { HULL_HALF_WIDTH, HULL_HALF_LENGTH, HULL_CENTER_OFFSET } from "./game/hull.js";
import { TIGER_TUNING } from "./game/tankTuning.js";
import { EngineAudio } from "./shared/engineAudio.js";
import { ProjectileSystem } from "./game/projectiles.js";
import { PLAYER_AMMO_CAPACITY, PLAYER_SHELLS, SHELL_CATEGORY_ORDER } from "./game/shells.js";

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
  const mission = await loadMission("/missions/mission1.json");
  const world = buildWorld(mission);
  scene.add(world.group);
  const skins = await loadSkins("tiger-p1");
  // Gameplay always uses the deployed bundled model; the modeler can still
  // use its localStorage draft without overriding the public game model.
  const tank = buildTiger(skins, loadModel({ useLocal: false }));
  scene.add(tank.root);
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0, 4.9);
  tank.gunRecoil.add(muzzle);
  // Visualize the same rectangular footprint used by world collision checks.
  const hitbox = new THREE.Group();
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
    hitboxToggle.textContent = hitbox.visible ? "Hide hitboxes" : "Show hitboxes";
  });
  const spawn = mission.playerSpawns[0];
  tank.root.position.set(spawn.x, 0, spawn.z);
  // Which side each animated part is on (left = +X)
  const sideOf = (m) => (m.position.x >= 0 ? 1 : -1);
  const tracks = (tank.tagged.track ?? []).map((m) => ({ mesh: m, side: sideOf(m) }));
  const wheels = (tank.tagged.wheel ?? []).map((m) => ({ mesh: m, side: sideOf(m) }));

  const smoke = new SmokeSystem(scene, 160);
  const projectileSystem = new ProjectileSystem(scene, world.group, ({ position, shell }) => {
    engineAudio.playShellImpact(shell);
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
    lines.visible = hitbox.visible;
    return lines;
  };
  const addTankTarget = ({ id, name, forward, right, openTop = false }) => {
    const position = makeTargetPosition(forward, right);
    const heading = (spawn.heading ?? 0) + Math.PI;
    const target = createCombatUnit({
      id, position, heading, openTop,
      armor: openTop ? { front: 4, side: 3, rear: 2, top: 1 } : undefined,
      turretArmor: openTop ? { front: 2, side: 2, rear: 2, top: 0 } : undefined,
    });
    target.name = name;
    const root = new THREE.Group();
    root.position.copy(position);
    root.rotation.y = heading;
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
    const debugHitbox = makeDebugHitbox(target, openTop ? 0xffd34e : 0x43e9ff);
    root.add(debugHitbox);
    target.visualRoot = root;
    target.debugHitbox = debugHitbox;
    target.name = name;
    scene.add(root);
    projectileSystem.addTarget(target);
    testTargets.push(target);
  };
  const addInfantryTarget = (index, forward, right) => {
    const position = makeTargetPosition(forward, right);
    const target = createCombatUnit({
      id: `test-infantry-${index}`, kind: "infantry", position,
      hitRadius: 0.4, hitHeight: 1.8, hitHalfWidth: 0.3, hitHalfLength: 0.3,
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
  addTankTarget({ id: "test-armored-tank", name: "Armored test tank", forward: 17, right: -2.5 });
  addTankTarget({ id: "test-open-top", name: "Open-top test vehicle", forward: 25, right: 3.5, openTop: true });
  addInfantryTarget(1, 13, 5.2);
  addInfantryTarget(2, 15, 6.6);
  addInfantryTarget(3, 17, 8);
  const engineLabel = document.getElementById("engine");

  let heading = spawn.heading ?? 0;
  let speed = 0;
  const state = createTankState();
  const engineAudio = new EngineAudio();
  const status = document.getElementById("status");
  let complete = false;

  // Engine state
  let engineOn = true;
  let startTimer = 0; // seconds left while the engine is starting
  const STARTUP_TIME = 1.2;
  let aiming = false;
  let selectedShellCategory = "APHE";
  let reloadRemaining = 0;
  let barrelRecoil = 0, barrelRecoilVelocity = 0;
  let hullRecoil = 0, hullRecoilVelocity = 0;
  const muzzleWorld = new THREE.Vector3();
  const shellDirection = new THREE.Vector3();
  const predictedImpact = new THREE.Vector3();
  let hasPredictedImpact = false;
  let aimingBracketScale = TIGER_TUNING.aimingBracketMovingScale;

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
  const impactCursor = makePixelMark(["..#..", "..#..", "#####", "..#..", "..#.."], 0xffdc62);
  targetBrackets.visible = false;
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
    const shellIndex = { Digit1: 0, Digit2: 1, Digit3: 2 }[e.code];
    if (shellIndex !== undefined) selectedShellCategory = SHELL_CATEGORY_ORDER[shellIndex];
    if (e.code === "KeyK") {
      // Temporary combat hook: press K to simulate a frontal hit while combat is built.
      debugDamage(state);
      const result = resolveHit(state, { zone: "hull", face: "front", cosInc: 1, pen: 120 });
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

  function fireSelectedShell() {
    const abilities = capabilities(state);
    if (!aiming || !abilities.canFire || reloadRemaining > 0) return;
    if (state.ammoByType[selectedShellCategory] < 1) return;
    tank.root.updateMatrixWorld(true);
    muzzle.getWorldPosition(muzzleWorld);
    tank.gun.getWorldDirection(shellDirection);
    projectileSystem.fire({
      origin: muzzleWorld,
      direction: shellDirection,
      shell: PLAYER_SHELLS[selectedShellCategory],
      shooter: state,
      spreadRadians: spreadForSpeed(Math.abs(speed)) * abilities.spreadMul,
    });
    engineAudio.playShellShot(PLAYER_SHELLS[selectedShellCategory]);
    barrelRecoilVelocity += TIGER_TUNING.barrelRecoilImpulse;
    hullRecoilVelocity += TIGER_TUNING.hullRecoilImpulse;
    state.ammoByType[selectedShellCategory] -= 1;
    state.ammo -= 1;
    reloadRemaining = TIGER_TUNING.baseReloadSeconds * abilities.reloadMul;
  }

  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);
    reloadRemaining = Math.max(0, reloadRemaining - dt);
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
    const throttle = running ? (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0) : 0;
    const steer = running ? (keys.KeyA ? 1 : 0) - (keys.KeyD ? 1 : 0) : 0;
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
    tank.root.rotation.y = heading;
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
    if (aiming && raycaster.ray.intersectPlane(groundPlane, aimPoint)) {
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
      const muzzleSpeed = PLAYER_SHELLS[selectedShellCategory].muzzleVelocity;
      const gravity = PLAYER_SHELLS[selectedShellCategory].gravity;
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
    projectileSystem.update(dt);
    for (const target of testTargets) target.visualRoot.visible = !target.destroyed;
    smoke.update(dt);

    engineLabel.textContent =
      "ENGINE: " + (!engineOn ? "OFF" : startTimer > 0 ? "STARTING" : "ON");
    // ---------- Supply camps ----------
    const tp = tank.root.position;
    const camp = mission.camps.find((c) => c.supply && Math.hypot(c.x - tp.x, c.z - tp.z) < c.radius);
    const stopped = Math.abs(speed) < 0.6;
    const doing = camp && stopped ? serviceTick(state, dt, !engineOn) : [];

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
    const crew = Object.entries(state.crew).map(([r, s]) => `${r.slice(0, 3).toUpperCase()} ${s} ${Math.floor(state.crewHp[r])}/5HP`).join(" · ");
    const targetReadout = testTargets.map((target) => {
      if (target.kind === "infantry") return `${target.name}: ${Math.floor(target.health)}/5 HP${target.destroyed ? " OUT" : ""}`;
      const crewReadout = Object.entries(target.crewHp).map(([role, hp]) => `${role.slice(0, 3).toUpperCase()}${Math.floor(hp)}`).join(" ");
      return `${target.name}: ${crewReadout}${target.lastHit ? `  ${target.lastHit.result.toUpperCase()}` : ""}${target.destroyed ? " DESTROYED" : ""}`;
    });
    status.textContent = [
      objective,
      `FUEL ${Math.round(state.fuel)}/${LIMITS.fuel} L   AMMO ${Math.floor(state.ammo)}/${LIMITS.ammo}` + (state.fuel <= 0 ? "   OUT OF FUEL" : ""),
      `SHELL ${selectedShellCategory}  PEN ${PLAYER_SHELLS[selectedShellCategory].penetration}  ${Math.floor(state.ammoByType[selectedShellCategory])}/${PLAYER_AMMO_CAPACITY[selectedShellCategory]}  [1 APHE  2 HE  3 APCR]${reloadRemaining > 0 ? `  RELOAD ${reloadRemaining.toFixed(1)}s` : ""}`,
      `CREW ${crew}`,
      "TEST TARGETS  (hitboxes toggle above)",
      ...targetReadout,
      camp ? `${camp.name}: ${notes.join(" · ")}` : "",
    ].filter(Boolean).join("\n");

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
    impactCursor.visible = aiming && hasPredictedImpact;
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
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.render(screenScene, screenCam);

    requestAnimationFrame(frame);
  }
  frame();
}

main();
