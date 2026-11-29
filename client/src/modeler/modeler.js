import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { buildTiger } from "../shared/tankModel.js";
import { loadSkins } from "../shared/skins.js";
import {
  SHAPES, PARENTS, SKINS,
  defaultModel, loadModel, saveModel, normalizeModel, normalizePart, newId,
} from "../shared/modelData.js";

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
scene.add(new THREE.GridHelper(20, 20, 0x556070, 0x7d8a99));

const axes = new THREE.AxesHelper(3); // red X, green Y, blue Z
axes.material.depthTest = false;
axes.renderOrder = 999;
scene.add(axes);

const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
camera.position.set(8, 6, 10);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.2, 0);
controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
controls.update();

function resize() {
  renderer.setSize(view.clientWidth, view.clientHeight);
  camera.aspect = view.clientWidth / view.clientHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();

// ---------- State ----------
let model = loadModel();
let selectedId = model.parts[0]?.id ?? null;
const skins = await loadSkins("tiger-p1");
let tank = null;
let history = [];
let lastSaved = JSON.stringify(model);

const current = () => model.parts.find((p) => p.id === selectedId);

function rebuild() {
  if (tank) {
    scene.remove(tank.root);
    tank.dispose();
  }
  tank = buildTiger(skins, model);
  scene.add(tank.root);
  for (const m of tank.partMeshes[selectedId] ?? []) m.material.emissive.setHex(0x335599); // highlight
}

// live(): show the change now. commit(): make it an undo step.
function live() {
  saveModel(model);
  rebuild();
}
function commit() {
  const now = JSON.stringify(model);
  if (now === lastSaved) return;
  history.push(lastSaved);
  if (history.length > 100) history.shift();
  lastSaved = now;
  saveModel(model);
}
function undo() {
  const prev = history.pop();
  if (!prev) return;
  model = JSON.parse(prev);
  lastSaved = prev;
  if (!current()) selectedId = model.parts[0]?.id ?? null;
  live();
  renderList();
  renderProps();
}

// ---------- Part list ----------
for (const [k, v] of Object.entries(SHAPES)) {
  const o = document.createElement("option");
  o.value = k;
  o.textContent = v;
  $("newShape").appendChild(o);
}

function renderList() {
  const list = $("list");
  list.innerHTML = "";
  for (const p of model.parts) {
    const b = document.createElement("button");
    b.className = "item" + (p.id === selectedId ? " active" : "");
    b.textContent = `${p.name} · ${p.shape}`;
    b.onclick = () => select(p.id);
    list.appendChild(b);
  }
}

function select(id) {
  selectedId = id;
  rebuild();
  renderList();
  renderProps();
}

$("add").onclick = () => {
  const shape = $("newShape").value;
  const p = normalizePart({
    id: newId(),
    name: `${shape} ${model.parts.length + 1}`,
    shape,
    pos: [0, 1.8, 0],
    scale: [0.5, 0.5, 0.5],
  });
  model.parts.push(p);
  selectedId = p.id;
  live(); commit(); renderList(); renderProps();
};

$("dup").onclick = () => {
  const p = current();
  if (!p) return;
  const c = JSON.parse(JSON.stringify(p));
  c.id = newId();
  c.name = p.name + " copy";
  c.pos[2] += 0.3;
  model.parts.splice(model.parts.indexOf(p) + 1, 0, c);
  selectedId = c.id;
  live(); commit(); renderList(); renderProps();
};

function deleteCurrent() {
  const p = current();
  if (!p) return;
  const i = model.parts.indexOf(p);
  model.parts.splice(i, 1);
  selectedId = model.parts[Math.min(i, model.parts.length - 1)]?.id ?? null;
  live(); commit(); renderList(); renderProps();
}
$("del").onclick = deleteCurrent;
$("undo").onclick = undo;

$("reset").onclick = () => {
  if (!confirm("Replace the current model with the default Tiger?")) return;
  model = defaultModel();
  selectedId = model.parts[0].id;
  live(); commit(); renderList(); renderProps();
};

$("export").onclick = () => {
  const blob = new Blob([JSON.stringify(model, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "tiger-model.json";
  a.click();
  URL.revokeObjectURL(a.href);
};
$("import").onclick = () => $("file").click();
$("file").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    model = normalizeModel(JSON.parse(await file.text()));
    selectedId = model.parts[0]?.id ?? null;
    live(); commit(); renderList(); renderProps();
  } catch {
    alert("That file isn't a valid model.");
  }
  e.target.value = "";
};

window.addEventListener("keydown", (e) => {
  if (e.target.closest("input, select, textarea")) return;
  if (e.ctrlKey && e.code === "KeyZ") undo();
  else if (e.code === "Delete") deleteCurrent();
});

// ---------- Click a part in the 3D view ----------
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
renderer.domElement.addEventListener("click", (e) => {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects(tank.allMeshes, false)[0];
  if (hit) select(hit.object.userData.partId);
});

// ---------- Property panel ----------
function textInput(value, set, onType) {
  const i = document.createElement("input");
  i.type = "text";
  i.value = value;
  i.oninput = () => { set(i.value); onType?.(); };
  i.onchange = commit;
  return i;
}

function numInput(value, set, step = 0.05, min) {
  const i = document.createElement("input");
  i.type = "number";
  i.step = step;
  if (min !== undefined) i.min = min;
  i.value = +Number(value).toFixed(3);
  i.oninput = () => {
    const v = parseFloat(i.value);
    if (Number.isFinite(v)) { set(v); live(); }
  };
  i.onchange = commit;
  return i;
}

function vec3(arr, step) {
  const row = document.createElement("div");
  row.className = "vec";
  [0, 1, 2].forEach((k) => row.appendChild(numInput(arr[k], (v) => (arr[k] = v), step)));
  return row;
}

function selectInput(options, value, set, after) {
  const s = document.createElement("select");
  for (const [k, v] of Object.entries(options)) {
    const o = document.createElement("option");
    o.value = k;
    o.textContent = v;
    s.appendChild(o);
  }
  s.value = value;
  s.onchange = () => { set(s.value); live(); commit(); after?.(); };
  return s;
}

function renderProps() {
  const box = $("props");
  box.innerHTML = "";
  const p = current();
  if (!p) { box.textContent = "Nothing selected. Add a shape."; return; }

  const add = (label, el, cls) => {
    const l = document.createElement("label");
    if (cls) l.className = cls;
    l.append(label, el);
    box.appendChild(l);
  };
  const head = (t) => { const h = document.createElement("h4"); h.textContent = t; box.appendChild(h); };

  head("Part");
  add("Name", textInput(p.name, (v) => (p.name = v), renderList));
  add("Parent", selectInput(PARENTS, p.parent, (v) => (p.parent = v)));
  add("Shape", selectInput(SHAPES, p.shape, (v) => (p.shape = v), renderProps));
  if (p.shape === "tube") add("Hole size (0.05 - 0.95)", numInput(p.hole, (v) => (p.hole = Math.max(0.05, Math.min(0.95, v))), 0.05, 0.05));
  if (p.shape !== "box" && p.shape !== "wedge") add("Segments (fewer = chunkier)", numInput(p.seg, (v) => (p.seg = Math.max(3, Math.min(32, Math.round(v)))), 1, 3));

  head("Transform");
  add("Position X / Y / Z", vec3(p.pos, 0.05));
  add("Rotation X / Y / Z (degrees)", vec3(p.rot, 5));
  add("Scale X / Y / Z", vec3(p.scale, 0.05));

  head("Look");
  const color = document.createElement("input");
  color.type = "color";
  color.value = p.color;
  color.oninput = () => { p.color = color.value; live(); };
  color.onchange = commit;
  add("Colour (flat colour only)", color);
  add("Surface", selectInput(SKINS, p.skin, (v) => (p.skin = v)));

  head("Copies");
  const mirror = document.createElement("input");
  mirror.type = "checkbox";
  mirror.checked = p.mirror;
  mirror.onchange = () => { p.mirror = mirror.checked; live(); commit(); };
  add("Mirror to the other side (X)", mirror, "check");
  add("Number of copies", numInput(p.count, (v) => (p.count = Math.max(1, Math.min(32, Math.round(v)))), 1, 1));
  add("Offset between copies X / Y / Z", vec3(p.step, 0.05));
  add("Tag (exhaust = smoke comes out)", textInput(p.tag, (v) => (p.tag = v.trim())));
}

rebuild();
renderList();
renderProps();

(function loop() {
  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
})();