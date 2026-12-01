import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { buildTiger, SKIN_W, SKIN_H } from "../shared/tankModel.js";
import { loadSkins, saveSkins } from "../shared/skins.js";
import { initModel, loadModel } from "../shared/modelData.js";

const $ = (id) => document.getElementById(id);
const view = $("view");

// ---------- Scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(1);
view.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fb0c4);
scene.add(new THREE.AmbientLight(0xb4c3e0, 1.5));
const sun = new THREE.DirectionalLight(0xfff0dd, 2.0);
sun.position.set(-10, 20, 8);
scene.add(sun);

const groundGeo = new THREE.PlaneGeometry(60, 60);
groundGeo.rotateX(-Math.PI / 2);
scene.add(new THREE.Mesh(groundGeo, new THREE.MeshLambertMaterial({ color: 0xd5dde6 })));

const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
camera.position.set(7, 5, 9);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.2, 0);
// Left mouse is reserved for painting
controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
controls.update();

function resize() {
  const w = view.clientWidth;
  const h = view.clientHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();

// ---------- State ----------
let slot = "tiger-p1";
await initModel();
let skins = await loadSkins(slot);
// Paint the deployed bundled model, not an older model saved in this browser.
const tank = buildTiger(skins, loadModel({ useLocal: false }));
scene.add(tank.root);

let tool = "brush";
let painting = false;

// ---------- UI ----------
const PALETTE = [
  "#e9eef1", // winter white
  "#b9c2c9", // light grey wash
  "#8d9a8a", // worn grey-green
  "#4a4f55", // dark grey
  "#6b6f73", // panzer grey
  "#b59a5a", // dark yellow
  "#6b3f2a", // red-brown
  "#111111", // black
];
for (const c of PALETTE) {
  const b = document.createElement("button");
  b.style.background = c;
  b.title = c;
  b.onclick = () => ($("color").value = c);
  $("palette").appendChild(b);
}

function setTool(name) {
  tool = name;
  $("tool-brush").classList.toggle("active", name === "brush");
  $("tool-spray").classList.toggle("active", name === "spray");
}
$("tool-brush").onclick = () => setTool("brush");
$("tool-spray").onclick = () => setTool("spray");

function status(msg) {
  $("status").textContent = msg;
  setTimeout(() => ($("status").textContent = ""), 1500);
}

function markDirty(part) {
  tank.textures[part].needsUpdate = true;
}

$("slot").onchange = async (e) => {
  slot = e.target.value;
  await loadSkins(slot, skins); // reuse canvases, redraw their content
  for (const part of Object.keys(skins)) markDirty(part);
};

$("fill").onclick = () => {
  const part = $("part").value;
  const ctx = skins[part].getContext("2d");
  ctx.fillStyle = $("color").value;
  ctx.fillRect(0, 0, SKIN_W, SKIN_H);
  markDirty(part);
  saveSkins(slot, skins);
  status("Filled and saved");
};

$("export").onclick = () => {
  const part = $("part").value;
  skins[part].toBlob((blob) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${slot}-${part}.png`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
};

$("import").onclick = () => $("file").click();
$("file").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const part = $("part").value;
  const bmp = await createImageBitmap(file);
  skins[part].getContext("2d").drawImage(bmp, 0, 0, SKIN_W, SKIN_H);
  markDirty(part);
  saveSkins(slot, skins);
  e.target.value = "";
  status("Imported and saved");
};

// ---------- Painting ----------
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();

function paintAt(e) {
  const rect = renderer.domElement.getBoundingClientRect();
  ndc.set(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects(tank.meshes, false)[0];
  if (!hit || !hit.uv) return;

  const part = hit.object.userData.part;
  const ctx = skins[part].getContext("2d");
  const x = Math.floor(hit.uv.x * SKIN_W);
  const y = Math.floor((1 - hit.uv.y) * SKIN_H);
  const size = Math.max(1, Number($("size").value) || 4);

  ctx.fillStyle = $("color").value;
  if (tool === "spray") {
    for (let i = 0; i < size * 3; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * size * 1.5;
      ctx.fillRect(Math.round(x + Math.cos(a) * r), Math.round(y + Math.sin(a) * r), 1, 1);
    }
  } else {
    ctx.fillRect(x - Math.floor(size / 2), y - Math.floor(size / 2), size, size);
  }
  markDirty(part);
}

const dom = renderer.domElement;
dom.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  painting = true;
  paintAt(e);
});
dom.addEventListener("pointermove", (e) => {
  if (painting) paintAt(e);
});
window.addEventListener("pointerup", () => {
  if (!painting) return;
  painting = false;
  saveSkins(slot, skins);
  status("Saved");
});

// ---------- Loop ----------
function loop() {
  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
loop();
