// One character per tile in the mission grid.
// color: ground colour [r, g, b]. solid: blocks tanks. speed: movement multiplier.
export const TILES = {
  ".": { name: "Snow",         color: [213, 221, 230], solid: false, speed: 1 },
  ",": { name: "Deep snow",    color: [186, 198, 212], solid: false, speed: 0.55 },
  "=": { name: "Road",         color: [150, 156, 163], solid: false, speed: 1.15 },
  "~": { name: "Frozen river", color: [127, 155, 181], solid: true,  speed: 0 },
  "#": { name: "Wall",         color: [213, 221, 230], solid: true,  speed: 0 },
  "T": { name: "Pine forest",  color: [200, 210, 220], solid: true,  speed: 0 },
  "H": { name: "Ruined house", color: [213, 221, 230], solid: true,  speed: 0 },
};

// Anything off the edge of the map
export const OUTSIDE = { name: "Outside", color: [0, 0, 0], solid: true, speed: 0 };