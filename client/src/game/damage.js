// The damage model. Pure rules with no graphics, so the server can run the same code later.

export const CREW_ROLES = ["commander", "gunner", "loader", "driver", "radio"];
export const PART_NAMES = {
  leftTrack: "left track",
  rightTrack: "right track",
  engine: "engine",
  transmission: "transmission",
  gun: "gun",
  turretRing: "turret ring",
  ammoRack: "ammo rack",
};

const PART_STEP = { ok: "damaged", damaged: "disabled", disabled: "disabled" };
const CREW_STEP = { ok: "wounded", wounded: "out", out: "out" };

// When a shell gets inside, what does it find? Higher number = more likely.
const TURRET_INSIDE = { gun: 2, turretRing: 2, gunner: 2, loader: 2, commander: 2, ammoRack: 1 };
const HULL_INSIDE = {
  front: { transmission: 3, driver: 3, radio: 3, ammoRack: 1, engine: 0.5 },
  side:  { engine: 2, ammoRack: 2, driver: 1, radio: 1, transmission: 1, loader: 1 },
  rear:  { engine: 4, transmission: 2, ammoRack: 1 },
  top:   { engine: 2, transmission: 1, driver: 1, radio: 1, ammoRack: 1 },
};

// Anything that can be shot at carries one of these
export function createCombatState() {
  return {
    parts: Object.fromEntries(Object.keys(PART_NAMES).map((p) => [p, "ok"])),
    crew: Object.fromEntries(CREW_ROLES.map((r) => [r, "ok"])),
    destroyed: false,
  };
}

function pickWeighted(table, rand) {
  const entries = Object.entries(table);
  let r = rand() * entries.reduce((sum, [, w]) => sum + w, 0);
  for (const [name, w] of entries) {
    r -= w;
    if (r <= 0) return name;
  }
  return entries[entries.length - 1][0];
}

function stepPart(unit, name, steps, out) {
  const before = unit.parts[name];
  for (let i = 0; i < steps; i++) unit.parts[name] = PART_STEP[unit.parts[name]];
  if (unit.parts[name] !== before) out.effects.push(`${PART_NAMES[name]} ${unit.parts[name].toUpperCase()}`);
}

function stepCrew(unit, role, steps, out) {
  const before = unit.crew[role];
  for (let i = 0; i < steps; i++) unit.crew[role] = CREW_STEP[unit.crew[role]];
  if (unit.crew[role] !== before) out.effects.push(`${role} ${unit.crew[role].toUpperCase()}`);
}

function penetrate(unit, hit, rand, out) {
  const table = hit.zone === "turret" ? TURRET_INSIDE : HULL_INSIDE[hit.face] ?? HULL_INSIDE.side;
  const found = pickWeighted(table, rand);

  if (found === "ammoRack") {
    const chance = unit.parts.ammoRack === "ok" ? 0.55 : 0.9; // a damaged rack is much worse
    if (rand() < chance) {
      unit.destroyed = true;
      out.explosion = true;
      out.effects.push("AMMO RACK DETONATED");
      return;
    }
    stepPart(unit, "ammoRack", 1, out);
  } else if (found in PART_NAMES) {
    stepPart(unit, found, rand() < 0.3 ? 2 : 1, out);
  } else {
    stepCrew(unit, found, rand() < 0.5 ? 2 : 1, out);
  }

  // Spall: shards from the inside of the armour can hurt anyone
  for (let i = 0; i < 2; i++) {
    if (rand() < 0.4) stepCrew(unit, CREW_ROLES[Math.floor(rand() * CREW_ROLES.length)], 1, out);
  }
}

// hit = { zone: "hull" | "turret" | "track" | "gun", face: "front" | "side" | "rear" | "top",
//         cosInc: 0..1 (1 = straight on), pen: shell penetration, side: "left" | "right" (tracks) }
// Changes `unit` and returns what happened.
export function resolveHit(unit, hit, rand = Math.random) {
  const out = { result: "", effects: [], destroyed: false, explosion: false, eff: 0, pen: hit.pen };
  if (unit.destroyed) {
    out.result = "wreck";
    return out;
  }

  if (hit.zone === "track") {
    // Tracks and wheels have no armour. A hit often snaps them outright.
    stepPart(unit, hit.side === "left" ? "leftTrack" : "rightTrack", rand() < 0.4 ? 2 : 1, out);
    out.result = "track";
  } else if (hit.zone === "gun") {
    stepPart(unit, "gun", 1, out); // the barrel is not armoured either
    out.result = "gun";
  } else {
    const armor = unit.armor[hit.face] ?? 50;
    out.eff = armor / Math.max(hit.cosInc, 0.3); // angled armour is effectively thicker
    if (hit.cosInc < 0.34) out.result = "ricochet"; // grazing hit, over about 70 degrees
    else if (hit.pen < out.eff) out.result = "bounce";
    else {
      out.result = "penetrate";
      penetrate(unit, hit, rand, out);
    }
  }

  if (!unit.destroyed && CREW_ROLES.filter((r) => unit.crew[r] === "out").length >= 3) {
    unit.destroyed = true;
    out.effects.push("CREW KNOCKED OUT");
  }
  out.destroyed = unit.destroyed;
  return out;
}

// What a unit can still do, given its damage. Everything is a multiplier, so tuning is easy.
export function capabilities(unit) {
  const p = unit.parts;
  const c = unit.crew;
  const dead = unit.destroyed;

  const canDrive =
    !dead &&
    p.leftTrack !== "disabled" && p.rightTrack !== "disabled" &&
    p.engine !== "disabled" && p.transmission !== "disabled" &&
    c.driver !== "out";

  let speedMul = 1;
  let turnMul = 1;
  for (const t of [p.leftTrack, p.rightTrack]) {
    if (t === "damaged") { speedMul *= 0.75; turnMul *= 0.8; }
  }
  if (p.engine === "damaged") speedMul *= 0.5;
  if (p.transmission === "damaged") turnMul *= 0.5;
  if (c.driver === "wounded") speedMul *= 0.85;

  let turretMul = p.turretRing === "disabled" ? 0 : p.turretRing === "damaged" ? 0.35 : 1;
  if (c.gunner === "out") turretMul *= 0.5;
  if (dead) turretMul = 0;

  let reloadMul = p.gun === "damaged" ? 1.5 : 1;
  reloadMul *= c.loader === "out" ? 3 : c.loader === "wounded" ? 1.6 : 1;

  let spreadMul = p.gun === "damaged" ? 2 : 1;
  spreadMul *= c.gunner === "out" ? 4 : c.gunner === "wounded" ? 2 : 1;

  return {
    canDrive,
    canReverse: p.transmission === "ok",
    canFire: !dead && p.gun !== "disabled",
    speedMul, turnMul, turretMul, reloadMul, spreadMul,
  };
}

// Field repair: disabled -> damaged -> ok
export function improvePart(unit, name) {
  unit.parts[name] = unit.parts[name] === "disabled" ? "damaged" : "ok";
}

// Which part should a repair crew work on next? Mobility first, then the gun.
const REPAIR_ORDER = ["leftTrack", "rightTrack", "engine", "transmission", "gun", "turretRing", "ammoRack"];
export function repairTarget(unit) {
  return (
    REPAIR_ORDER.find((p) => unit.parts[p] === "disabled") ??
    REPAIR_ORDER.find((p) => unit.parts[p] === "damaged") ??
    null
  );
}
