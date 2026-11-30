// Everything about the tank that is "used up": fuel, ammo and crew.
export const CREW_ROLES = ["commander", "gunner", "loader", "driver", "radio"]; // a Tiger had five
export const LIMITS = { fuel: 540, ammo: 92 };

const FUEL_RATE = 30;   // litres per second while refuelling
const AMMO_RATE = 4;    // shells per second while resupplying
const CREW_TIME = 2.5;  // seconds to replace one crew member

export function createTankState() {
  return {
    fuel: LIMITS.fuel,
    ammo: LIMITS.ammo,
    crew: Object.fromEntries(CREW_ROLES.map((r) => [r, "ok"])), // ok | wounded | out
    crewTimer: 0,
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
    state.ammo = Math.min(LIMITS.ammo, state.ammo + AMMO_RATE * dt);
    doing.push("RESUPPLYING AMMO");
  }
  if (engineOff && state.fuel < LIMITS.fuel) {
    state.fuel = Math.min(LIMITS.fuel, state.fuel + FUEL_RATE * dt);
    doing.push("REFUELLING");
  }

  const hurt = CREW_ROLES.find((r) => state.crew[r] !== "ok");
  if (hurt) {
    doing.push(`REPLACING ${hurt.toUpperCase()}`);
    state.crewTimer += dt;
    if (state.crewTimer >= CREW_TIME) {
      state.crew[hurt] = "ok";
      state.crewTimer = 0;
    }
  } else {
    state.crewTimer = 0;
  }
  return doing;
}

// TEMPORARY: stands in for combat damage until the real damage model exists
export function debugDamage(state) {
  state.ammo = Math.max(0, state.ammo - 12);
  state.fuel = Math.max(0, state.fuel - 80);
  const healthy = CREW_ROLES.filter((r) => state.crew[r] === "ok");
  if (healthy.length) {
    state.crew[healthy[Math.floor(Math.random() * healthy.length)]] = Math.random() < 0.5 ? "wounded" : "out";
  }
}