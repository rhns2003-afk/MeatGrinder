import * as THREE from "three";
import { buildTiger } from "./shared/tankModel.js";
import { loadSkins } from "./shared/skins.js";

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
  const skins = await loadSkins("tiger-p1");
  const tank = buildTiger(skins);
  scene.add(tank.root);

  let heading = 0;
  let speed = 0;
  const clock = new THREE.Clock();

  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);

    // Drive
    const throttle = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0);
    const steer = (keys.KeyA ? 1 : 0) - (keys.KeyD ? 1 : 0);
    const targetSpeed = throttle * MAX_SPEED;
    const maxChange = ACCEL * dt;
    speed += THREE.MathUtils.clamp(targetSpeed - speed, -maxChange, maxChange);
    heading += steer * HULL_TURN * dt;

    tank.root.position.x += Math.sin(heading) * speed * dt;
    tank.root.position.z += Math.cos(heading) * speed * dt;
    tank.root.rotation.y = heading;

    // Turret follows the mouse, with a limited turn rate
    raycaster.setFromCamera(mouse, camera);
    if (raycaster.ray.intersectPlane(groundPlane, aimPoint)) {
      const wanted = Math.atan2(
        aimPoint.x - tank.root.position.x,
        aimPoint.z - tank.root.position.z
      );
      const diff = angleDiff(heading + tank.turret.rotation.y, wanted);
      const step = TURRET_TURN * dt;
      tank.turret.rotation.y += THREE.MathUtils.clamp(diff, -step, step);
    }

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