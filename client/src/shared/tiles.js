// One character per tile in the mission grid.
// color: ground colour [r, g, b]. solid: blocks tanks. speed: movement multiplier.
const SNOW = [213, 221, 230];
const ICE = [127, 155, 181];

export const TILES = {
  ".": { name: "Snow",         color: SNOW,            solid: false, speed: 1 },
  ",": { name: "Deep snow",    color: [186, 198, 212], solid: false, speed: 0.55 },
  "=": { name: "Road",         color: [150, 156, 163], solid: false, speed: 1.35 },
  "~": { name: "Frozen river", color: ICE,             solid: true,  speed: 0 },
  // A bridge is drawn over river-coloured ground, so when it is destroyed the tile
  // simply becomes "~" and nothing else needs repainting.
  "b": { name: "Bridge",       color: ICE,             solid: false, speed: 1 },
  "#": { name: "Wall",         color: SNOW,            solid: true,  speed: 0 },
  "T": { name: "Pine forest",  color: [200, 210, 220], solid: true,  speed: 0 },
  "h": { name: "Small hut",    color: SNOW,            solid: true,  speed: 0 },
  "H": { name: "House",        color: SNOW,            solid: true,  speed: 0 },
  "C": { name: "Church",       color: SNOW,            solid: true,  speed: 0 },
};

// Tiles that form buildings. Touching tiles of the same letter become ONE building.
export const BUILDING_TILES = { h: "hut", H: "house", C: "church" };

// Anything off the edge of the map
export const OUTSIDE = { name: "Outside", color: [0, 0, 0], solid: true, speed: 0 };