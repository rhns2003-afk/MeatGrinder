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
export const CREW_HP = 5;
// Positions are metres from the vehicle origin; +Z is the front, +X is left.
export const CREW_STATIONS = Object.freeze({
  commander: Object.freeze({ x: 0.45, y: 2.3, z: -0.55 }),
  gunner: Object.freeze({ x: -0.42, y: 1.8, z: -0.2 }),
  loader: Object.freeze({ x: 0.42, y: 1.8, z: -0.2 }),
  driver: Object.freeze({ x: 0.35, y: 0.95, z: 1.75 }),
  radio: Object.freeze({ x: -0.55, y: 0.95, z: 1.55 }),
});

const PART_STEP = { ok: "damaged", damaged: "disabled", disabled: "disabled" };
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
    crewHp: Object.fromEntries(CREW_ROLES.map((r) => [r, CREW_HP])),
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

function damageCrew(unit, role, damage, out) {
  if (damage <= 0 || unit.crew[role] === "out") return;
  unit.crewHp ??= Object.fromEntries(CREW_ROLES.map((r) => [r, unit.crew[r] === "wounded" ? 2 : unit.crew[r] === "out" ? 0 : CREW_HP]));
  const before = unit.crewHp[role] ?? CREW_HP;
  const after = Math.max(0, before - damage);
  unit.crewHp[role] = after;
  unit.crew[role] = after <= 0 ? "out" : after < CREW_HP ? "wounded" : "ok";
  if (after < before) out.effects.push(`${role} -${Math.round((before - after) * 10) / 10} HP (${after}/${CREW_HP})`);
}

function penetrate(unit, hit, rand, out) {
  const damagePower = Math.max(0, hit.postPenDamage ?? 1);
  const table = hit.zone === "turret" ? TURRET_INSIDE : HULL_INSIDE[hit.face] ?? HULL_INSIDE.side;
  const partTable = Object.fromEntries(Object.entries(table).filter(([name]) => name in PART_NAMES));
  const found = pickWeighted(partTable, rand);

  if (found === "ammoRack") {
    const chance = (unit.parts.ammoRack === "ok" ? 0.55 : 0.9) * (hit.ammoDetonationChance ?? 0.2);
    if (damagePower > 0 && rand() < chance) {
      unit.destroyed = true;
      out.explosion = true;
      out.effects.push("AMMO RACK DETONATED");
      return;
    }
    if (damagePower > 0) stepPart(unit, "ammoRack", 1, out);
  } else if (found in PART_NAMES) {
    if (damagePower > 0) stepPart(unit, found, rand() < 0.2 ? 2 : 1, out);
  }

  const point = hit.localPoint ?? { x: 0, y: 0, z: 0 };
  if (hit.damageMode === "line") {
    const direction = hit.localDirection ?? { x: 0, y: 0, z: -1 };
    const dirLength = Math.hypot(direction.x, direction.y, direction.z) || 1;
    for (const role of CREW_ROLES) {
      const station = CREW_STATIONS[role];
      const dx = station.x - point.x, dy = station.y - point.y, dz = station.z - point.z;
      const along = (dx * direction.x + dy * direction.y + dz * direction.z) / dirLength;
      if (along < 0 || along > 6) continue;
      const distance = Math.hypot(dx - direction.x / dirLength * along, dy - direction.y / dirLength * along, dz - direction.z / dirLength * along);
      if (distance <= (hit.crewLineRadius ?? 0.38)) damageCrew(unit, role, damagePower, out);
    }
  } else {
    for (const role of CREW_ROLES) {
      const station = CREW_STATIONS[role];
      const distance = Math.hypot(station.x - point.x, station.y - point.y, station.z - point.z);
      const falloff = Math.max(0, distance - (hit.crewDamageFalloffStart ?? 0)) * (hit.crewDamageFalloffPerMeter ?? 0.8);
      damageCrew(unit, role, Math.max(0, damagePower - falloff), out);
    }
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
    const armorTable = hit.zone === "turret" ? (unit.turretArmor ?? unit.armor) : unit.armor;
    const armor = armorTable[hit.face] ?? 50;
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

// Reusable unit state for player and enemy vehicles/infantry. `position` can be
// a THREE.Vector3 or any {x,y,z} object; rendering is kept out of this module.
export function createCombatUnit({
  id, position = { x: 0, y: 0, z: 0 }, heading = 0, kind = "vehicle",
  armor = { front: 10, side: 6, rear: 4, top: 2 },
  turretArmor = { front: 8, side: 4, rear: 4, top: 2 }, openTop = false,
  hitRadius = kind === "infantry" ? 0.4 : 2.7,
  hitHeight = kind === "infantry" ? 1.8 : 2.4,
  hitHalfWidth = kind === "infantry" ? 0.3 : 1.35,
  hitHalfLength = kind === "infantry" ? 0.3 : 2.8,
  hitCenterOffsetZ = kind === "infantry" ? 0 : -0.6,
  hullHeight = 1.7,
  turretHeight = 2.4,
  health = kind === "infantry" ? 5 : 100,
} = {}) {
  return {
    ...createCombatState(), id, position, heading, kind,
    armor: { ...armor, ...(openTop ? { top: 0 } : {}) },
    turretArmor: { ...turretArmor, ...(openTop ? { top: 0 } : {}) }, openTop,
    hitRadius, hitHeight, hitHalfWidth, hitHalfLength, hitCenterOffsetZ, hullHeight, turretHeight, health,
  };
}

// HE blast damages infantry by health and can affect open-top/roof-light vehicles.
export function resolveBlastHit(unit, shell, distance, impactPoint = unit.position, rand = Math.random) {
  if (unit.destroyed || shell.blastRadius <= 0 || shell.blastDamage <= 0 || distance >= shell.blastRadius) {
    return { result: "blast-miss", effects: [], destroyed: !!unit.destroyed };
  }
  const falloff = 1 - distance / shell.blastRadius;
  const damage = shell.blastDamage * falloff;
  if (unit.kind === "infantry") {
    unit.health = Math.max(0, unit.health - damage);
    if (unit.health === 0) unit.destroyed = true;
    return { result: "blast", effects: [`INFANTRY BLAST DAMAGE ${Math.round(damage)}`], destroyed: unit.destroyed };
  }
  const roofArmor = unit.openTop ? 0 : (unit.armor.top ?? 50);
  const blastPen = shell.penetration * falloff;
  if (blastPen < roofArmor) return { result: "blast-blocked", effects: [], destroyed: !!unit.destroyed };
  const dx = impactPoint.x - unit.position.x;
  const dz = impactPoint.z - unit.position.z;
  const rightX = Math.cos(unit.heading), rightZ = -Math.sin(unit.heading);
  const forwardX = Math.sin(unit.heading), forwardZ = Math.cos(unit.heading);
  const result = resolveHit(unit, {
    zone: "hull", face: "top", cosInc: 1, pen: blastPen,
    postPenDamage: shell.postPenDamage * falloff,
    damageMode: shell.damageMode,
    crewDamageFalloffStart: shell.crewDamageFalloffStart,
    crewDamageFalloffPerMeter: shell.crewDamageFalloffPerMeter,
    crewLineRadius: shell.crewLineRadius,
    localPoint: {
      x: dx * rightX + dz * rightZ,
      y: impactPoint.y - unit.position.y,
      z: dx * forwardX + dz * forwardZ,
    },
  }, rand);
  return { ...result, result: `blast-${result.result}` };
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
