// Everything about the tank that is "used up": fuel, ammo and crew.
import { createCombatState, CREW_ROLES, repairTarget } from "./damage.js";
import { PLAYER_AMMO_CAPACITY, PLAYER_STARTING_AMMO, SHELL_CATEGORY_ORDER } from "./shells.js";

export { CREW_ROLES };
export const LIMITS = { fuel: 540, ammo: 92 };
export const MACHINE_GUN_AMMO_CAPACITY = 1200;

const FUEL_RATE = 30;   // litres per second while refuelling
const AMMO_RATE = 4;    // shells per second while resupplying
const MACHINE_GUN_AMMO_RATE = 80; // rounds per second while resupplying
const CREW_TIME = 2.5;  // seconds to replace one crew member

export function createTankState() {
  return {
    ...createCombatState(),
    armor: { front: 10, side: 6, rear: 4, top: 2 },
    turretArmor: { front: 8, side: 4, rear: 4, top: 2 },
    activeCrewRoles: [...CREW_ROLES],
    crewRoleOptions: ["driver", "radio", "gunner", "loader", "commander"],
    vehicleClass: "armored",
    maxHealth: 10,
    health: 10,
    hasGun: true,
    hasTracks: true,
    // Projectile collision bounds match the Tiger's hull footprint.
    hitHalfWidth: 1.35,
    hitHalfLength: 2.8,
    hitCenterOffsetZ: -0.6,
    hitHeight: 2.4,
    fuel: LIMITS.fuel,
    ammo: LIMITS.ammo,
    ammoByType: { ...PLAYER_STARTING_AMMO },
    machineGunAmmo: MACHINE_GUN_AMMO_CAPACITY,
    machineGunAmmoCapacity: MACHINE_GUN_AMMO_CAPACITY,
    crewTimer: 0,
    partRepairTimer: 0,
    partRepairTarget: null,
  };
}

// Burns fuel: a little at idle, more under load (load is 0..1)
export function stepFuel(state, dt, running, load) {
  if (!running) return;
  state.fuel = Math.max(0, state.fuel - (0.1 + 0.5 * load) * dt);
}

// Call every frame while the tank is stopped inside a supply camp.
// Returns a list of what is going on, for the HUD.
export function serviceTick(state, dt, engineOff) {
  const doing = [];

  if (state.ammo < LIMITS.ammo) {
    let remaining = Math.min(AMMO_RATE * dt, LIMITS.ammo - state.ammo);
    let added = 0;
    while (remaining > 0.00001) {
      const available = SHELL_CATEGORY_ORDER.filter((type) => state.ammoByType[type] < PLAYER_AMMO_CAPACITY[type]);
      if (!available.length) break;
      const share = remaining / available.length;
      let cycleAdded = 0;
      for (const type of available) {
        const amount = Math.min(share, PLAYER_AMMO_CAPACITY[type] - state.ammoByType[type]);
        state.ammoByType[type] += amount;
        remaining -= amount;
        added += amount;
        cycleAdded += amount;
      }
      if (cycleAdded <= 0.00001) break;
    }
    state.ammo = Math.min(LIMITS.ammo, state.ammo + added);
    doing.push("RESUPPLYING AMMO");
  }
  if (state.machineGunAmmo < state.machineGunAmmoCapacity) {
    state.machineGunAmmo = Math.min(
      state.machineGunAmmoCapacity,
      state.machineGunAmmo + MACHINE_GUN_AMMO_RATE * dt,
    );
    doing.push("RESUPPLYING MG AMMO");
  }
  if (engineOff && state.fuel < LIMITS.fuel) {
    state.fuel = Math.min(LIMITS.fuel, state.fuel + FUEL_RATE * dt);
    doing.push("REFUELLING");
  }

  const hurt = state.activeCrewRoles.find((r) => state.crew[r] === "wounded");
  if (hurt) {
    doing.push(`REPLACING ${hurt.toUpperCase()}`);
    state.crewTimer += dt;
    if (state.crewTimer >= CREW_TIME) {
      state.crew[hurt] = "ok";
      state.crewHp[hurt] = 5;
      state.crewTimer = 0;
    }
  } else {
    state.crewTimer = 0;
  }

  return doing;
}

const PART_REPAIR_SECONDS = Object.freeze({ gun: 15, leftTrack: 20, rightTrack: 20 });

// Repairs advance only while stopped. The tank stays controllable and can use
// its weapons while a track is being repaired; a disabled gun remains unable to fire.
export function repairTick(state, dt, stationary) {
  const target = repairTarget(state);
  if (!target) {
    state.partRepairTarget = null;
    state.partRepairTimer = 0;
    return "";
  }
  if (target !== state.partRepairTarget) {
    state.partRepairTarget = target;
    state.partRepairTimer = 0;
  }
  const duration = PART_REPAIR_SECONDS[target] ?? 15;
  if (stationary) state.partRepairTimer += dt;
  if (state.partRepairTimer >= duration) {
    state.parts[target] = "ok";
    state.partRepairTarget = null;
    state.partRepairTimer = 0;
    return `${target.toUpperCase()} REPAIRED`;
  }
  const remaining = Math.ceil(duration - state.partRepairTimer);
  return stationary
    ? `REPAIRING ${target.toUpperCase()} ${remaining}s`
    : `REPAIR PAUSED ${target.toUpperCase()} · STOP TO REPAIR (${remaining}s)`;
}

// TEMPORARY: stands in for combat damage until the real damage model exists
export function debugDamage(state) {
  let remove = Math.min(12, state.ammo);
  for (const type of SHELL_CATEGORY_ORDER) {
    const amount = Math.min(remove, state.ammoByType[type]);
    state.ammoByType[type] -= amount;
    remove -= amount;
    if (remove <= 0) break;
  }
  state.ammo = SHELL_CATEGORY_ORDER.reduce((sum, type) => sum + state.ammoByType[type], 0);
  state.fuel = Math.max(0, state.fuel - 80);
  const healthy = state.activeCrewRoles.filter((r) => state.crew[r] === "ok");
  if (healthy.length) {
    const role = healthy[Math.floor(Math.random() * healthy.length)];
    state.crewHp[role] = Math.random() < 0.5 ? 0 : 2;
    state.crew[role] = state.crewHp[role] === 0 ? "out" : "wounded";
  }
}
