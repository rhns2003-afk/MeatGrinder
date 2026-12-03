const canvas = document.getElementById("grid");
const ctx = canvas.getContext("2d");
const status = document.getElementById("status");
const tileSize = 4, cell = 24;
let mission, tool = ".", painting = false, selectedUnitIndex = -1;

const terrain = [["Snow", "."], ["Deep snow", ","], ["Road", "="], ["River", "~"], ["Bridge", "b"], ["Trees", "T"], ["Wall / rock barrier", "#"], ["Hut", "h"], ["House", "H"], ["Church", "C"]];
const props = ["shrub", "boulder", "rubble", "sandbags", "wreck", "tent", "crates", "drums", "flagpole"];
const colors = { ".": "#aeb8b1", ",": "#dce0d7", "=": "#696a5d", "~": "#4c7782", b: "#806c4d", T: "#43523c", "#": "#383b35", h: "#7d6650", H: "#80745e", C: "#827a6d" };
const shellDefaults = {
  APHE: { category: "APHE", penetration: 12, postPenDamage: 6, muzzleVelocity: 50, gravity: 9.81, blastRadius: 1.5, blastDamage: 4, explosionRadius: 1.25, moduleDamageChance: 0.42, ammoDetonationChance: 0.42, crewCasualtyChance: 0.22, trackDamageChance: 0.72, barrelDamageChance: 0.08, directDamage: 100 },
  HE: { category: "HE", penetration: 1, postPenDamage: 8, muzzleVelocity: 44, gravity: 9.81, blastRadius: 8, blastDamage: 8, explosionRadius: 7.5, moduleDamageChance: 0.18, ammoDetonationChance: 0.08, crewCasualtyChance: 0.24, trackDamageChance: 0.3, barrelDamageChance: 0.025, directDamage: 70 },
  APCR: { category: "APCR", penetration: 20, postPenDamage: 5, muzzleVelocity: 68, gravity: 9.81, blastRadius: 0, blastDamage: 0, explosionRadius: 0, moduleDamageChance: 0.3, ammoDetonationChance: 0.02, crewCasualtyChance: 0.1, trackDamageChance: 0.68, barrelDamageChance: 0.065, directDamage: 85 },
};
const armorZones = ["armor.front", "armor.side", "armor.rear", "armor.top", "turretArmor.front", "turretArmor.side", "turretArmor.rear", "turretArmor.top"];
const shellValues = ["penetration", "postPenDamage", "directDamage", "muzzleVelocity", "gravity", "blastRadius", "blastDamage", "explosionRadius", "moduleDamageChance", "ammoDetonationChance", "crewCasualtyChance", "trackDamageChance", "barrelDamageChance"];

function savedMaps() {
  try { return JSON.parse(localStorage.getItem("meatgrinder-saved-maps") || "[]"); }
  catch { return []; }
}
function saveDraft() {
  if (mission) localStorage.setItem("meatgrinder-map-draft", JSON.stringify(mission));
}
function ensureMissionShape() {
  mission.props ??= []; mission.scatter ??= []; mission.camps ??= [];
  mission.objectives ??= []; mission.playerSpawns ??= [{ x: 32, z: 32, heading: Math.PI }];
  mission.enemySpawns ??= []; mission.units ??= [];
}
function selectedUnit() { return mission?.units?.[selectedUnitIndex] ?? null; }

function activate(value) {
  tool = value;
  document.querySelectorAll("[data-tool]").forEach((button) => button.classList.toggle("active", button.dataset.tool === value));
  document.querySelectorAll("[data-terrain]").forEach((button) => button.classList.toggle("active", button.dataset.terrain === value));
  document.querySelectorAll("[data-prop]").forEach((button) => button.classList.toggle("active", button.dataset.prop === value));
}
for (const [name, ch] of terrain) {
  const button = document.createElement("button"); button.textContent = name; button.dataset.terrain = ch;
  button.onclick = () => activate(ch); document.getElementById("terrain-tools").append(button);
}
for (const name of props) {
  const button = document.createElement("button"); button.textContent = name; button.dataset.prop = name;
  button.onclick = () => activate(name); document.getElementById("prop-tools").append(button);
}
document.querySelectorAll("[data-tool]").forEach((button) => button.onclick = () => activate(button.dataset.tool));

function refreshSavedMapSelect() {
  const select = document.getElementById("saved-maps");
  select.replaceChildren(new Option("Saved maps…", ""));
  for (const map of savedMaps()) select.add(new Option(map.name, map.id));
}

function draw() {
  if (!mission) return;
  canvas.width = mission.grid[0].length * cell; canvas.height = mission.grid.length * cell;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  mission.grid.forEach((row, y) => [...row].forEach((ch, x) => {
    ctx.fillStyle = colors[ch] || "#aeb8b1"; ctx.fillRect(x * cell, y * cell, cell, cell);
    ctx.strokeStyle = "#20282088"; ctx.strokeRect(x * cell, y * cell, cell, cell);
  }));
  for (const prop of mission.props) {
    ctx.fillStyle = "#171a12"; ctx.fillRect(prop.x / tileSize * cell - 5, prop.z / tileSize * cell - 5, 10, 10);
    ctx.fillStyle = "#ecdda9"; ctx.font = "9px monospace"; ctx.fillText(prop.type.slice(0, 2).toUpperCase(), prop.x / tileSize * cell - 5, prop.z / tileSize * cell + 3);
  }
  for (let index = 0; index < mission.units.length; index++) {
    const unit = mission.units[index], x = unit.x / tileSize * cell, y = unit.z / tileSize * cell;
    ctx.fillStyle = index === selectedUnitIndex ? "#fff27a" : unit.type === "activeTank" ? "#d94a42" : "#d3b46c";
    ctx.fillRect(x - 8, y - 8, 16, 16); ctx.fillStyle = "#171710"; ctx.font = "bold 9px monospace";
    ctx.fillText(unit.type === "activeTank" ? "A" : "D", x - 3, y + 3);
  }
  for (const [key, color, label] of [["playerSpawns", "#65f09b", "P"], ["enemySpawns", "#ff675c", "E"]]) {
    for (const spawn of mission[key]) {
      const x = spawn.x ?? ((mission.playerSpawns[0]?.x ?? 0) + (spawn.right ?? 0));
      const z = spawn.z ?? ((mission.playerSpawns[0]?.z ?? 0) - (spawn.forward ?? 0));
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x / tileSize * cell, z / tileSize * cell, 7, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#101010"; ctx.fillText(label, x / tileSize * cell - 3, z / tileSize * cell + 3);
    }
  }
  status.textContent = `${mission.name} · ${mission.grid[0].length} × ${mission.grid.length} tiles · ${mission.props.length} props · ${mission.units.length} vehicles · ${mission.playerSpawns.length} player spawns · ${mission.enemySpawns.length} enemy spawns`;
  refreshUnitControls();
}

function refreshUnitControls() {
  const select = document.getElementById("unit-select"), panel = document.getElementById("unit-config");
  const previous = selectedUnitIndex;
  select.replaceChildren(new Option("Select a placed vehicle", ""));
  mission.units.forEach((unit, index) => select.add(new Option(`${unit.name} (${unit.type})`, String(index))));
  if (previous >= 0 && previous < mission.units.length) select.value = String(previous);
  const unit = selectedUnit();
  panel.replaceChildren(); panel.hidden = !unit;
  if (!unit) return;
  const addInput = (labelText, value, onInput, type = "number") => {
    const label = document.createElement("label"); label.textContent = labelText;
    const input = document.createElement("input"); input.type = type; input.value = String(value);
    if (type === "number") { input.step = "0.1"; input.min = "0"; }
    input.addEventListener("input", () => { onInput(type === "number" ? Number(input.value) : input.value); saveDraft(); });
    label.append(input); panel.append(label); return input;
  };
  addInput("Name", unit.name, (value) => { unit.name = value; }, "text");
  const typeLabel = document.createElement("label"); typeLabel.textContent = "Vehicle role";
  const typeSelect = document.createElement("select");
  typeSelect.add(new Option("Dummy target", "dummyTank")); typeSelect.add(new Option("Active enemy", "activeTank"));
  typeSelect.value = unit.type; typeSelect.addEventListener("change", () => { unit.type = typeSelect.value; saveDraft(); draw(); });
  typeLabel.append(typeSelect); panel.append(typeLabel);
  addInput("World X", unit.x, (value) => { unit.x = value; }).addEventListener("change", draw);
  addInput("World Z", unit.z, (value) => { unit.z = value; }).addEventListener("change", draw);
  addInput("Heading (degrees)", Math.round((unit.heading ?? 0) * 180 / Math.PI), (value) => { unit.heading = value * Math.PI / 180; });
  addInput("Maximum HP", unit.maxHealth, (value) => { unit.maxHealth = Math.max(1, value); });
  const heading = document.createElement("strong"); heading.textContent = "HULL AND TURRET ARMOR"; panel.append(heading);
  for (const path of armorZones) {
    const [group, face] = path.split("."); unit[group] ??= { front: 10, side: 6, rear: 4, top: 2 };
    addInput(`${group === "armor" ? "Hull" : "Turret"} ${face}`, unit[group][face], (value) => { unit[group][face] = value; });
  }
  const shellHeading = document.createElement("strong"); shellHeading.textContent = "ACTIVE TANK SHELL"; panel.append(shellHeading);
  unit.shell ??= structuredClone(shellDefaults.APHE);
  const categoryLabel = document.createElement("label"); categoryLabel.textContent = "Shell type";
  const category = document.createElement("select");
  for (const type of Object.keys(shellDefaults)) category.add(new Option(type, type));
  category.value = unit.shell.category ?? "APHE";
  category.addEventListener("change", () => { unit.shell = structuredClone(shellDefaults[category.value]); saveDraft(); draw(); });
  categoryLabel.append(category); panel.append(categoryLabel);
  for (const key of shellValues) {
    if (!(key in unit.shell)) unit.shell[key] = shellDefaults[unit.shell.category ?? "APHE"][key];
    addInput(key, unit.shell[key], (value) => { unit.shell[key] = value; });
  }
}

async function loadMap(id) {
  const draft = localStorage.getItem("meatgrinder-map-draft");
  if (id === "draft" && draft) mission = JSON.parse(draft);
  else {
    const response = await fetch(`/missions/${id}.json`);
    mission = await response.json();
  }
  ensureMissionShape(); selectedUnitIndex = -1;
  document.getElementById("map-name").value = mission.name; saveDraft(); draw();
}

function place(event) {
  const rect = canvas.getBoundingClientRect();
  const col = Math.floor((event.clientX - rect.left) / cell), row = Math.floor((event.clientY - rect.top) / cell);
  if (col < 0 || row < 0 || col >= mission.grid[0].length || row >= mission.grid.length) return;
  const x = (col + 0.5) * tileSize, z = (row + 0.5) * tileSize;
  if (tool === "player" || tool === "enemy") {
    const list = tool === "player" ? mission.playerSpawns : mission.enemySpawns;
    list.push({ x, z, heading: Number(document.getElementById("heading").value) * Math.PI / 180 });
  } else if (tool === "dummyTank" || tool === "activeTank") {
    const id = `unit-${Date.now()}`;
    const category = "APHE";
    mission.units.push({ id, name: tool === "activeTank" ? "Active Tiger" : "Dummy Tiger", type: tool, x, z, heading: Math.PI, maxHealth: 10,
      armor: { front: 10, side: 6, rear: 4, top: 2 }, turretArmor: { front: 8, side: 4, rear: 4, top: 2 }, shell: structuredClone(shellDefaults[category]) });
    selectedUnitIndex = mission.units.length - 1;
  } else if (Object.hasOwn(colors, tool)) mission.grid[row] = mission.grid[row].slice(0, col) + tool + mission.grid[row].slice(col + 1);
  else {
    mission.props = mission.props.filter((prop) => Math.hypot(prop.x - x, prop.z - z) > tileSize * 0.5);
    mission.props.push({ type: tool, x, z, rot: 0 });
  }
  saveDraft(); draw();
}

canvas.addEventListener("pointerdown", (event) => { painting = true; canvas.setPointerCapture(event.pointerId); place(event); });
canvas.addEventListener("pointermove", (event) => { if (painting && Object.hasOwn(colors, tool)) place(event); });
canvas.addEventListener("pointerup", () => painting = false);
document.getElementById("map-name").addEventListener("input", (event) => { if (mission) { mission.name = event.target.value; saveDraft(); draw(); } });
document.getElementById("load-template").onclick = () => loadMap(document.getElementById("template").value);
document.getElementById("clear-props").onclick = () => { mission.props = []; saveDraft(); draw(); };
document.getElementById("clear-spawns").onclick = () => { mission.playerSpawns = []; mission.enemySpawns = []; saveDraft(); draw(); };
document.getElementById("unit-select").addEventListener("change", (event) => { selectedUnitIndex = event.target.value === "" ? -1 : Number(event.target.value); draw(); });
document.getElementById("delete-unit").onclick = () => { if (selectedUnitIndex < 0) return; mission.units.splice(selectedUnitIndex, 1); selectedUnitIndex = -1; saveDraft(); draw(); };
document.getElementById("new").onclick = () => {
  mission = { version: 2, name: "Untitled Field", tileSize, grid: Array.from({ length: 24 }, (_, row) => row === 0 || row === 23 ? "T".repeat(24) : "T" + ".".repeat(22) + "T"), props: [], scatter: [], camps: [], objectives: [], playerSpawns: [], enemySpawns: [], units: [] };
  selectedUnitIndex = -1; document.getElementById("map-name").value = mission.name; saveDraft(); draw();
};
document.getElementById("save-map").onclick = () => {
  const maps = savedMaps();
  const id = mission.savedMapId ?? `map-${Date.now()}`;
  const entry = { id, name: mission.name, mission: JSON.parse(JSON.stringify(mission)) };
  delete entry.mission.savedMapId;
  const index = maps.findIndex((map) => map.id === id);
  if (index < 0) maps.push(entry); else maps[index] = entry;
  mission.savedMapId = id;
  localStorage.setItem("meatgrinder-saved-maps", JSON.stringify(maps)); saveDraft(); refreshSavedMapSelect();
  document.getElementById("saved-maps").value = id;
  status.textContent = `Saved “${mission.name}” in this browser. It is now available in the main menu.`;
};
document.getElementById("load-saved").onclick = () => {
  const entry = savedMaps().find((map) => map.id === document.getElementById("saved-maps").value);
  if (!entry) return;
  mission = JSON.parse(JSON.stringify(entry.mission)); mission.savedMapId = entry.id; ensureMissionShape();
  selectedUnitIndex = -1; document.getElementById("map-name").value = mission.name; saveDraft(); draw();
};
document.getElementById("export").onclick = () => {
  const exportMission = JSON.parse(JSON.stringify(mission)); delete exportMission.savedMapId;
  const blob = new Blob([JSON.stringify(exportMission, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob), anchor = document.createElement("a");
  anchor.href = url; anchor.download = `${mission.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`; anchor.click(); URL.revokeObjectURL(url);
};
document.getElementById("import").onclick = () => document.getElementById("file").click();
document.getElementById("file").onchange = async (event) => {
  const file = event.target.files[0]; if (!file) return;
  mission = JSON.parse(await file.text()); ensureMissionShape(); selectedUnitIndex = -1;
  document.getElementById("map-name").value = mission.name; saveDraft(); draw();
};
document.getElementById("load-saved");
refreshSavedMapSelect();
loadMap("draft").then(() => activate("."));
