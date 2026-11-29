import * as THREE from "three";
import { buildTiger } from "./shared/tankModel.js";
import { loadSkins } from "./shared/skins.js";
import { SmokeSystem } from "./shared/smoke.js";
import { initModel } from "./shared/modelData.js";

// ---------- Low-res rendering ----------
const LOW_H = 180;     // internal render height in pixels
const VIEW_SIZE = 30;  // how many world units tall the screen shows

const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(1);
document.body.appendChild(renderer.domElement);

const target = new THREE.WebGLRenderTarget(320, LOW_H, {
  minFilter: THREE.NearestFilter,
  magFilter: THREE.NearestFilter,
});

const screenScene = new THREE.Scene();
const screenCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
screenScene.add(
  new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial({ map: target.texture })
  )
);

// ---------- World ----------
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fb0c4);

scene.add(new THREE.AmbientLight(0xb4c3e0, 1.5));
const sun = new THREE.DirectionalLight(0xfff0dd, 2.0);
sun.position.set(-10, 20, 5);
scene.add(sun);

const groundGeo = new THREE.PlaneGeometry(400, 400);
groundGeo.rotateX(-Math.PI / 2);
scene.add(new THREE.Mesh(groundGeo, new THREE.MeshLambertMaterial({ color: 0xd5dde6 })));

// Scattered pine trees so you can see yourself moving
const treeGeo = new THREE.ConeGeometry(1.2, 4, 5);
const treeMat = new THREE.MeshLambertMaterial({ color: 0x2f4a3a });
for (let i = 0; i < 80; i++) {
  const tree = new THREE.Mesh(treeGeo, treeMat);
  const x = (Math.random() - 0.5) * 120;
  const z = (Math.random() - 0.5) * 120;
  if (Math.hypot(x, z) < 8) continue; // keep the start area clear
  tree.position.set(x, 2, z);
  scene.add(tree);
}

// ---------- Isometric camera ----------
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
const CAM_OFFSET = new THREE.Vector3(25, 25, 25); // (1,1,1) direction = classic isometric

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const aspect = w / h;
  renderer.setSize(w, h);
  target.setSize(Math.round(LOW_H * aspect), LOW_H);
  camera.left = (-VIEW_SIZE / 2) * aspect;
  camera.right = (VIEW_SIZE / 2) * aspect;
  camera.top = VIEW_SIZE / 2;
  camera.bottom = -VIEW_SIZE / 2;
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
const MAX_SPEED = 6;     // units per second
const ACCEL = 8;
const HULL_TURN = 1.2;   // radians per second
const TURRET_TURN = 0.9; // slow on purpose: a Tiger turret is heavy

function angleDiff(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

async function main() {
  await initModel();
  const skins = await loadSkins("tiger-p1");
  const tank = buildTiger(skins);
  scene.add(tank.root);

  const smoke = new SmokeSystem(scene, 160);
  const engineLabel = document.getElementById("engine");

  let heading = 0;
  let speed = 0;

  // Engine state
  let engineOn = true;
  let startTimer = 0; // seconds left while the engine is starting
  const STARTUP_TIME = 1.2;

  window.addEventListener("keydown", (e) => {
    if (e.code !== "KeyI" || e.repeat) return;
    engineOn = !engineOn;
    startTimer = engineOn ? STARTUP_TIME : 0;
  });

  const emitTimers = new Array(16).fill(0); // one per exhaust
  const tip = new THREE.Vector3();
  const clock = new THREE.Clock();

  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);

    if (engineOn && startTimer > 0) startTimer = Math.max(0, startTimer - dt);
    const running = engineOn && startTimer === 0;

    // Drive (only while the engine is running)
    const throttle = running ? (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0) : 0;
    const steer = running ? (keys.KeyA ? 1 : 0) - (keys.KeyD ? 1 : 0) : 0;
    const targetSpeed = throttle * MAX_SPEED;
    const maxChange = (running ? ACCEL : ACCEL * 0.6) * dt; // coasts down when the engine is off
    speed += THREE.MathUtils.clamp(targetSpeed - speed, -maxChange, maxChange);
    heading += steer * HULL_TURN * dt;

    tank.root.position.x += Math.sin(heading) * speed * dt;
    tank.root.position.z += Math.cos(heading) * speed * dt;
    tank.root.rotation.y = heading;

    // Turret follows the mouse (hand-cranked and slow when the engine is off)
    raycaster.setFromCamera(mouse, camera);
    if (raycaster.ray.intersectPlane(groundPlane, aimPoint)) {
      const wanted = Math.atan2(
        aimPoint.x - tank.root.position.x,
        aimPoint.z - tank.root.position.z
      );
      const diff = angleDiff(heading + tank.turret.rotation.y, wanted);
      const step = TURRET_TURN * (running ? 1 : 0.35) * dt;
      tank.turret.rotation.y += THREE.MathUtils.clamp(diff, -step, step);
    }

    // ---------- Exhaust smoke ----------
    tank.root.updateMatrixWorld(true); // so exhaust positions are current
    const load = running
      ? THREE.MathUtils.clamp(Math.abs(speed) / MAX_SPEED + Math.abs(steer) * 0.3, 0, 1)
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
    smoke.update(dt);

    engineLabel.textContent =
      "ENGINE: " + (!engineOn ? "OFF" : startTimer > 0 ? "STARTING" : "ON");

    // Camera follows the tank
    const p = tank.root.position;
    camera.position.set(p.x + CAM_OFFSET.x, CAM_OFFSET.y, p.z + CAM_OFFSET.z);
    camera.lookAt(p.x, 0, p.z);

    // Render the scene small, then show it big
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.render(screenScene, screenCam);

    requestAnimationFrame(frame);
  }
  frame();
}

main();

main();