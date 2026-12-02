// Data-driven shell archetypes. Enemy loadouts can use these same variants or
// create their own with createShellVariant(category, overrides).
export const SHELL_CATEGORY_ORDER = ["APHE", "HE", "APCR"];

export const SHELL_ARCHETYPES = Object.freeze({
  APHE: Object.freeze({
    category: "APHE", penetration: 12, postPenDamage: 6, moduleDamageChance: 0.42, crewCasualtyChance: 0.22,
    trackDamageChance: 0.72, barrelDamageChance: 0.08,
    ammoDetonationChance: 0.42, muzzleVelocity: 50, gravity: 9.81, directDamage: 100,
    blastRadius: 1.5, blastDamage: 4, explosionRadius: 1.25,
    projectileColor: 0xffd27a, explosionColor: 0xff8b32,
  }),
  HE: Object.freeze({
    category: "HE", penetration: 1, postPenDamage: 8, moduleDamageChance: 0.18, crewCasualtyChance: 0.24,
    trackDamageChance: 0.3, barrelDamageChance: 0.025,
    ammoDetonationChance: 0.08, muzzleVelocity: 44, gravity: 9.81, directDamage: 70,
    blastRadius: 8, blastDamage: 8, explosionRadius: 7.5,
    projectileColor: 0xffe69a, explosionColor: 0xffbd36,
  }),
  APCR: Object.freeze({
    category: "APCR", penetration: 20, postPenDamage: 5, moduleDamageChance: 0.3, crewCasualtyChance: 0.1,
    trackDamageChance: 0.68, barrelDamageChance: 0.065,
    ammoDetonationChance: 0.02, muzzleVelocity: 68, gravity: 9.81, directDamage: 85,
    blastRadius: 0, blastDamage: 0, explosionRadius: 0,
    projectileColor: 0xd9f3ff, explosionColor: 0xffffff,
  }),
});

export function createShellVariant(category, overrides = {}) {
  const archetype = SHELL_ARCHETYPES[category];
  if (!archetype) throw new Error(`Unknown shell category: ${category}`);
  const shell = {
    ...archetype,
    id: `${category.toLowerCase()}-custom`,
    name: category,
    ...overrides,
    category,
  };
  for (const key of ["penetration", "postPenDamage", "muzzleVelocity", "gravity", "directDamage", "blastRadius", "blastDamage", "explosionRadius"]) {
    const mustBePositive = key === "muzzleVelocity" || key === "gravity";
    if (!Number.isFinite(shell[key]) || shell[key] < 0 || (mustBePositive && shell[key] === 0)) {
      throw new Error(`Invalid ${key} for shell ${shell.id}`);
    }
  }
  return Object.freeze(shell);
}

export const PLAYER_SHELLS = Object.freeze({
  APHE: createShellVariant("APHE", { id: "pzgr39-aphe", name: "PzGr.39 APHE" }),
  HE: createShellVariant("HE", { id: "sprgr-l43-he", name: "Sprgr. L/4.3 HE" }),
  APCR: createShellVariant("APCR", { id: "pzgr40-apcr", name: "PzGr.40 APCR" }),
});

// The Tiger's bow/coax machine guns share an unarmoured, non-explosive round.
export const MACHINE_GUN_SHELL = Object.freeze({
  id: "mg-3-damage", name: "Machine gun", category: "MG",
  penetration: 1, postPenDamage: 3, moduleDamageChance: 0.1, crewCasualtyChance: 0.025,
  trackDamageChance: 0.5, barrelDamageChance: 0.04,
  ammoDetonationChance: 0,
  muzzleVelocity: 78, gravity: 9.81, directDamage: 3,
  blastRadius: 0, blastDamage: 0, explosionRadius: 0,
  projectileColor: 0xfff4c2, explosionColor: 0xffffff,
});

export const PLAYER_AMMO_CAPACITY = Object.freeze({ APHE: 36, HE: 32, APCR: 24 });
export const PLAYER_STARTING_AMMO = Object.freeze({ APHE: 36, HE: 32, APCR: 24 });

// Example helper for enemy designers. Enemy profiles can override velocity,
// penetration, filler, blast radius, and even the display name independently.
export const createEnemyShell = createShellVariant;
