export const SHAPES = {
  box: "Rectangle (box)",
  cylinder: "Circle (cylinder)",
  tube: "Tube (hollow)",
  semicircle: "Semicircle",
  quarter: "Quarter circle",
  wedge: "Wedge (triangle)",
};
export const PARENTS = { hull: "Hull", turret: "Turret (rotates)", gun: "Gun pivot" };
export const SKINS = {
  "": "Flat colour",
  hull: "Paint: hull",
  turret: "Paint: turret",
  engine: "Paint: engine",
  tracks: "Track texture",
};

const KEY = "meatgrinder:model:tiger";

export const newId = () => "p" + Math.random().toString(36).slice(2, 9);

const vec = (a, d) =>
  Array.isArray(a) && a.length === 3 && a.every((n) => Number.isFinite(Number(n)))
    ? a.map(Number)
    : d.slice();

// Fills in any missing field, so old saved models keep loading as the format grows
export function normalizePart(p) {
  return {
    id: p.id ?? newId(),
    name: p.name ?? "part",
    parent: p.parent in PARENTS ? p.parent : "hull",
    shape: p.shape in SHAPES ? p.shape : "box",
    pos: vec(p.pos, [0, 0, 0]),
    rot: vec(p.rot, [0, 0, 0]),
    scale: vec(p.scale, [1, 1, 1]),
    color: p.color ?? "#4a5057",
    skin: p.skin in SKINS ? p.skin : "",
    mirror: !!p.mirror,
    count: Math.max(1, Math.min(32, Math.floor(Number(p.count) || 1))),
    step: vec(p.step, [0, 0, 0]),
    hole: Math.max(0.05, Math.min(0.95, Number(p.hole) || 0.6)),
    seg: Math.max(3, Math.min(32, Math.floor(Number(p.seg) || 8))),
    tag: p.tag ?? "",
  };
}

export function normalizeModel(m) {
  if (!m || !Array.isArray(m.parts)) throw new Error("Not a model file");
  return { version: 1, parts: m.parts.map(normalizePart) };
}

const DARK = "#2b2f33", STEEL = "#3d4247", IRON = "#4a5057";

// Tank faces +Z, left side is +X, 1 unit = 1 metre.
export function defaultModel() {
  const P = (id, name, parent, shape, pos, rot, scale, extra = {}) =>
    normalizePart({ id, name, parent, shape, pos, rot, scale, ...extra });
  return {
    version: 1,
    parts: [
      // ----- hull -----
      P("hull", "Hull", "hull", "box", [0, 1.1, 0], [0, 0, 0], [2.8, 0.9, 3.8], { skin: "hull" }),
      P("engine", "Engine deck", "hull", "box", [0, 1.15, -2.55], [0, 0, 0], [2.6, 0.7, 1.5], { skin: "engine" }),
      P("grille", "Engine grille", "hull", "box", [0, 1.52, -2.55], [0, 0, 0], [1.6, 0.04, 0.9], { color: DARK }),
      P("hatches", "Driver/radio hatches", "hull", "box", [0.7, 1.585, 1.5], [0, 0, 0], [0.5, 0.07, 0.45], { color: STEEL, mirror: true, tag: "hatch" }),
      // ----- running gear -----
      P("tracks", "Tracks", "hull", "box", [1.55, 0.4, -0.6], [0, 0, 0], [0.6, 0.8, 5.6], { skin: "tracks", mirror: true, tag: "track" }),
      P("wheels", "Road wheels", "hull", "cylinder", [1.97, 0.45, 1.5], [0, 90, 0], [0.8, 0.8, 0.25], { color: IRON, mirror: true, count: 7, step: [0, 0, -0.7], seg: 10, tag: "wheel" }),
      P("sprocket", "Drive sprocket", "hull", "cylinder", [1.97, 0.5, 2.35], [0, 90, 0], [0.9, 0.9, 0.3], { color: STEEL, mirror: true, seg: 10 }),
      P("idler", "Idler wheel", "hull", "cylinder", [1.97, 0.45, -3.55], [0, 90, 0], [0.8, 0.8, 0.3], { color: STEEL, mirror: true, seg: 10 }),
      P("exhaust", "Exhaust pipes", "hull", "cylinder", [0.9, 1.0, -3.5], [0, 0, 0], [0.24, 0.24, 0.5], { color: DARK, mirror: true, tag: "exhaust" }),
      // ----- turret -----
      P("turret", "Turret body", "turret", "box", [0, 0.45, -0.1], [0, 0, 0], [2.0, 0.9, 2.2], { skin: "turret" }),
      P("cupola", "Commander cupola", "turret", "cylinder", [0.55, 1.025, -0.55], [90, 0, 0], [0.66, 0.66, 0.25], { color: STEEL }),
      P("cupolalid", "Commander hatch", "turret", "cylinder", [0.55, 1.17, -0.55], [90, 0, 0], [0.52, 0.52, 0.05], { color: DARK, tag: "hatch" }),
      P("loader", "Loader hatch", "turret", "box", [-0.5, 0.93, -0.3], [0, 0, 0], [0.65, 0.06, 0.6], { color: STEEL, tag: "hatch" }),
      P("lplate", "Launcher plate", "turret", "box", [1.04, 0.6, 0.35], [0, 0, 0], [0.08, 0.3, 0.7], { color: DARK, mirror: true }),
      P("ltubes", "Smoke launchers", "turret", "tube", [1.16, 0.72, 0.15], [90, 0, -40], [0.11, 0.11, 0.32], { color: STEEL, mirror: true, count: 3, step: [0, 0, 0.2], hole: 0.6, seg: 8, tag: "launcher" }),
      // ----- gun -----
      P("barrel", "Barrel", "gun", "cylinder", [0, 0, 2.9], [0, 0, 0], [0.18, 0.18, 3.6], { color: DARK, tag: "gun" }),
      P("brake", "Muzzle brake", "gun", "box", [0, 0, 4.65], [0, 0, 0], [0.26, 0.26, 0.5], { color: DARK }),
      P("baffles", "Brake baffles", "gun", "box", [0, 0, 4.53], [0, 0, 0], [0.4, 0.4, 0.06], { color: DARK, count: 2, step: [0, 0, 0.24] }),
    ],
  };
}

let bundled = null; // the current model committed in public/models/tiger-model.json

export async function initModel() {
  try {
    const res = await fetch("/models/tiger-model.json");
    if (res.ok) bundled = normalizeModel(await res.json());
  } catch {
    /* no bundled file: fall back to the default */
  }
}

export function loadModel({ useLocal = true } = {}) {
  if (useLocal) {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const m = normalizeModel(JSON.parse(raw));
        if (m.parts.length) return m;
      }
    } catch {
      /* fall through */
    }
  }
  return bundled ?? defaultModel();
}

export function saveModel(m) {
  localStorage.setItem(KEY, JSON.stringify(m));
}
