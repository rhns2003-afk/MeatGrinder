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

const PART_STEP = { ok: "damaged", damaged: "disabled", disabled: "disabled" };
// When a shell gets inside, what does it find? Higher number = more likely.
const PENETRATION_MODULE_WEIGHTS = { gun: 0.12, turretRing: 1.5, ammoRack: 1 };
const HULL_MODULE_WEIGHTS = {
  // The engine sits behind the crew and transmission; a frontal hull hit can
  // damage the transmission or tracks but should not roll an engine hit.
  front: { transmission: 2, leftTrack: 1, rightTrack: 1, ammoRack: 1, gun: 0.12 },
  side:  { leftTrack: 3, rightTrack: 3, engine: 2, transmission: 1, ammoRack: 1.2, gun: 0.12 },
  rear:  { engine: 3, transmission: 2, leftTrack: 1.5, rightTrack: 1.5, ammoRack: 1, gun: 0.12 },
  top:   { engine: 2, transmission: 1.2, leftTrack: 1, rightTrack: 1, ammoRack: 1.5, gun: 0.12 },
};

// Anything that can be shot at carries one of these
export function createCombatState() {
  return {
    parts: Object.fromEntries(Object.keys(PART_NAMES).map((p) => [p, "ok"])),
    crew: Object.fromEntries(CREW_ROLES.map((r) => [r, "ok"])),
    crewHp: Object.fromEntries(CREW_ROLES.map((r) => [r, CREW_HP])),
    crewReplacementTimers: { driver: 0, gunner: 0 },
    crewReplaced: { driver: false, gunner: false },
    destroyed: false,
  };
}

function stepPart(unit, name, steps, out) {
  const before = unit.parts[name];
  for (let i = 0; i < steps; i++) unit.parts[name] = PART_STEP[unit.parts[name]];
  if (unit.parts[name] !== before) out.effects.push(`${PART_NAMES[name]} ${unit.parts[name].toUpperCase()}`);
}

function killRandomCrew(unit, hit, rand, out) {
  const alive = (unit.activeCrewRoles ?? CREW_ROLES).filter((role) => unit.crew[role] !== "out");
  if (!alive.length || rand() >= (hit.crewCasualtyChance ?? 0.18)) return;
  const role = alive[Math.floor(rand() * alive.length)];
  unit.crew[role] = "out";
  unit.crewHp[role] = 0;
  if (role === "driver" || role === "gunner") {
    unit.crewReplacementTimers ??= { driver: 0, gunner: 0 };
    unit.crewReplaced ??= { driver: false, gunner: false };
    unit.crewReplacementTimers[role] = 10;
    unit.crewReplaced[role] = false;
  }
  out.effects.push(`${role.toUpperCase()} KILLED`);
}

function damageRandomModules(unit, hit, rand, out) {
  const zoneTable = hit.zone === "turret" ? PENETRATION_MODULE_WEIGHTS : HULL_MODULE_WEIGHTS[hit.face] ?? HULL_MODULE_WEIGHTS.side;
  const candidates = Object.entries(zoneTable).filter(([name]) => name in PART_NAMES);
  const maxWeight = Math.max(1, ...candidates.map(([, weight]) => weight));
  const chance = Math.max(0, Math.min(1, hit.moduleDamageChance ?? 0.36));
  const ammoRackChance = Math.max(0, Math.min(1, hit.ammoDetonationChance ?? 1));
  for (const [name, weight] of candidates) {
    const moduleChance = chance * Math.min(1, weight / maxWeight) * (name === "ammoRack" ? ammoRackChance : 1);
    if (rand() >= moduleChance) continue;
    if (name === "ammoRack") {
      unit.destroyed = true;
      if (Number.isFinite(unit.health)) unit.health = 0;
      out.explosion = true;
      out.effects.push("AMMO RACK DETONATED");
      break;
    } else {
      stepPart(unit, name, rand() < 0.2 ? 2 : 1, out);
    }
  }
}

function penetrate(unit, hit, rand, out) {
  const damagePower = Math.max(0, hit.postPenDamage ?? 1);
  if (unit.kind !== "infantry" && Number.isFinite(unit.health)) {
    const before = unit.health;
    unit.health = Math.max(0, before - damagePower);
    out.hpDamage = before - unit.health;
    out.effects.push(`VEHICLE HP -${Math.round(out.hpDamage * 10) / 10} (${unit.health}/${unit.maxHealth ?? "?"})`);
    if (unit.health <= 0) unit.destroyed = true;
  }
  damageRandomModules(unit, hit, rand, out);
  if (!out.explosion) killRandomCrew(unit, hit, rand, out);
  const activeCrew = unit.activeCrewRoles ?? CREW_ROLES;
  if (activeCrew.length > 0 && activeCrew.every((role) => unit.crew[role] === "out")) unit.destroyed = true;
}

// hit = { zone: "hull" | "turret" | "track" | "gun", face: "front" | "side" | "rear" | "top",
//         pen: shell penetration, side: "left" | "right" (tracks) }
// Changes `unit` and returns what happened.
export function resolveHit(unit, hit, rand = Math.random) {
  const out = {
    result: "", effects: [], destroyed: false, explosion: false,
    eff: 0, pen: hit.pen, zone: hit.zone, face: hit.face,
  };
  if (unit.destroyed) {
    out.result = "wreck";
    return out;
  }

  if (hit.zone === "track") {
    // Exposed tracks can be damaged even when the hull armor stops the shell.
    const track = hit.side === "left" ? "leftTrack" : "rightTrack";
    if (rand() < (hit.componentDamageChance ?? 0.65)) {
      const before = unit.parts[track];
      stepPart(unit, track, rand() < 0.25 ? 2 : 1, out);
      out.result = unit.parts[track] === before ? "track-hit" : "track-damaged";
    } else out.result = "track-hit";
  } else if (hit.zone === "gun") {
    // The barrel is a much smaller external target than the tracks.
    if (rand() < (hit.componentDamageChance ?? 0.08)) {
      const before = unit.parts.gun;
      stepPart(unit, "gun", rand() < 0.08 ? 2 : 1, out);
      out.result = unit.parts.gun === before ? "gun-hit" : "gun-damaged";
    } else out.result = "gun-hit";
  } else {
    const armorTable = hit.zone === "turret" ? (unit.turretArmor ?? unit.armor) : unit.armor;
    const armor = armorTable[hit.face] ?? 50;
    out.armor = armor;
    out.eff = armor;
    if (hit.pen < armor) out.result = "non-penetrating";
    else {
      out.result = "penetrate";
      penetrate(unit, hit, rand, out);
    }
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
  hitHeight = kind === "infantry" ? 1.8 : 2.4,
  hitHalfWidth = kind === "infantry" ? 0.3 : 1.35,
  hitHalfLength = kind === "infantry" ? 0.3 : 2.8,
  hitCenterOffsetZ = kind === "infantry" ? 0 : -0.6,
  vehicleClass = kind === "infantry" ? "infantry" : openTop ? "openTop" : "armored",
  maxHealth = kind === "infantry" ? 5 : vehicleClass === "openTop" ? 6 : ["truck", "spaa", "light"].includes(vehicleClass) ? 4 : 10,
  health = maxHealth,
  hasGun = kind === "vehicle" && vehicleClass !== "truck",
  hasTracks = kind === "vehicle" && vehicleClass !== "truck",
  crewRoles = kind === "infantry" ? [] : CREW_ROLES,
  crewRoleOptions = crewRoles,
} = {}) {
  const unit = {
    ...createCombatState(), id, position, heading, kind,
    armor: { ...armor, ...(openTop ? { top: 0 } : {}) },
    turretArmor: { ...turretArmor, ...(openTop ? { top: 0 } : {}) }, openTop,
    hitHeight, hitHalfWidth, hitHalfLength, hitCenterOffsetZ,
    vehicleClass, maxHealth, health, hasGun, hasTracks,
    activeCrewRoles: [...crewRoles], crewRoleOptions: [...crewRoleOptions],
  };
  for (const role of CREW_ROLES) {
    if (!unit.activeCrewRoles.includes(role)) {
      unit.crew[role] = "absent";
      unit.crewHp[role] = 0;
    }
  }
  return unit;
}

// HE blast damages infantry by health and can affect open-top/roof-light vehicles.
export function resolveBlastHit(unit, shell, distance, rand = Math.random) {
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
  if (blastPen < roofArmor) return {
    result: "blast-blocked", effects: [], destroyed: !!unit.destroyed,
    zone: "hull", face: "top", armor: roofArmor, eff: roofArmor, pen: blastPen,
  };
  const result = resolveHit(unit, {
    zone: "hull", face: "top", pen: blastPen,
    postPenDamage: shell.postPenDamage * falloff,
    moduleDamageChance: shell.moduleDamageChance,
    crewCasualtyChance: shell.crewCasualtyChance,
  }, rand);
  return { ...result, result: `blast-${result.result}` };
}

// What a unit can still do, given its damage. Everything is a multiplier, so tuning is easy.
export function capabilities(unit) {
  const p = unit.parts;
  const c = unit.crew;
  const activeCrewRoles = unit.activeCrewRoles ?? CREW_ROLES;
  const dead = unit.destroyed || (Number.isFinite(unit.health) && unit.health <= 0);

  const disabledTracks = [p.leftTrack, p.rightTrack].filter((track) => track === "disabled").length;
  const canDrive =
    !dead &&
    disabledTracks < 2 &&
    p.engine !== "disabled" && p.transmission !== "disabled" &&
    activeCrewRoles.includes("driver") && (c.driver !== "out" || unit.crewReplaced?.driver);

  let speedMul = 1;
  let turnMul = 1;
  for (const t of [p.leftTrack, p.rightTrack]) {
    if (t === "damaged") { speedMul *= 0.75; turnMul *= 0.8; }
    if (t === "disabled") { speedMul *= 0.4; turnMul *= 0.35; }
  }
  if (p.engine === "damaged") speedMul *= 0.5;
  if (p.transmission === "damaged") turnMul *= 0.5;
  if (c.driver === "wounded") speedMul *= 0.85;

  let turretMul = p.turretRing === "disabled" ? 0 : p.turretRing === "damaged" ? 0.35 : 1;
  if (c.gunner === "out" || !activeCrewRoles.includes("gunner")) turretMul *= unit.crewReplaced?.gunner ? 0.5 : 0;
  if (dead) turretMul = 0;

  let reloadMul = p.gun === "damaged" ? 1.5 : 1;
  reloadMul *= c.loader === "out" || !activeCrewRoles.includes("loader") ? 2 : c.loader === "wounded" ? 1.6 : 1;

  let spreadMul = p.gun === "damaged" ? 2 : 1;
  spreadMul *= c.gunner === "out" || !activeCrewRoles.includes("gunner") ? 4 : c.gunner === "wounded" ? 2 : 1;

  return {
    canDrive,
    canReverse: p.transmission === "ok",
    canFire: !dead && p.gun !== "disabled" && activeCrewRoles.includes("gunner") && (c.gunner !== "out" || unit.crewReplaced?.gunner),
    speedMul, turnMul, turretMul, reloadMul, spreadMul,
  };
}

export function tickCrewRecovery(unit, dt) {
  unit.crewReplacementTimers ??= { driver: 0, gunner: 0 };
  unit.crewReplaced ??= { driver: false, gunner: false };
  for (const role of ["driver", "gunner"]) {
    const remaining = unit.crewReplacementTimers[role] ?? 0;
    if (remaining <= 0 || unit.crew[role] !== "out") continue;
    unit.crewReplacementTimers[role] = Math.max(0, remaining - dt);
    if (unit.crewReplacementTimers[role] === 0) unit.crewReplaced[role] = true;
  }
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
