import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { WebSocketServer, WebSocket } from "ws";
import { capabilities, createCombatState, CREW_ROLES, resolveBlastHit, resolveHit, tickCrewRecovery } from "../client/src/game/damage.js";
import { MACHINE_GUN_SHELL, PLAYER_AMMO_CAPACITY, PLAYER_SHELLS, PLAYER_STARTING_AMMO } from "../client/src/game/shells.js";

const PORT = Number(process.env.PORT || 2567);
const TICK_MS = 50;
const MAP_DATA = JSON.parse(readFileSync(new URL("../client/public/missions/open-field.json", import.meta.url), "utf8").replace(/^\uFEFF/, ""));
const MAP = { ...MAP_DATA, cols: MAP_DATA.grid[0].length, rows: MAP_DATA.grid.length };
const TIGER = { forwardTopSpeed: 6, reverseTopSpeed: 2.2, forwardAcceleration: 2, reverseAcceleration: 1.2, coastingDeceleration: 1.2, hullTurnRate: 0.45 };
const MULTIPLAYER_SPAWNS = {
  red: { x: 22, z: 22 },
  blue: { x: 106, z: 98 },
};
const rooms = new Map();
const sockets = new Map();
const TEAM_MAX = { "1v1": 1, "2v2": 2 };

function send(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}
function safeName(value) {
  return String(value ?? "Player").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 20) || "Player";
}
function newCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do { code = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join(""); }
  while (rooms.has(code));
  return code;
}
function roomStatus(room) {
  return room.players.size >= room.maxPlayers ? "started" : "waiting";
}
function stateFor(player) {
  return {
    id: player.id, nickname: player.nickname, team: player.team,
    x: player.x, z: player.z, heading: player.heading,
    turretYaw: normalizeAngle(player.turretWorldYaw - player.heading),
    turretWorldYaw: player.turretWorldYaw, gunPitch: player.gunPitch, speed: player.speed,
    health: player.health, maxHealth: player.maxHealth,
    parts: player.parts, crew: player.crew, crewHp: player.crewHp,
    crewReplacementTimers: player.crewReplacementTimers, crewReplaced: player.crewReplaced,
    ammoByType: player.ammoByType, machineGunAmmo: player.machineGunAmmo,
    reloadRemaining: Math.max(0, player.reloadUntil - Date.now()),
    destroyed: player.destroyed,
  };
}
function snapshot(room) {
  return { type: "state", status: roomStatus(room), players: [...room.players.values()].map(stateFor) };
}
function broadcast(room, message, exceptId = null) {
  for (const player of room.players.values()) if (player.id !== exceptId) send(player.socket, message);
}
function removePlayer(player) {
  const room = player.room;
  if (!room) return;
  room.players.delete(player.id);
  player.room = null;
  if (room.players.size === 0) rooms.delete(room.code);
  else broadcast(room, { type: "player-left", playerId: player.id, nickname: player.nickname, ...snapshot(room) });
}
function pickTeam(room, requested) {
  if (requested === "red" || requested === "blue") return requested;
  const red = [...room.players.values()].filter((player) => player.team === "red").length;
  const blue = [...room.players.values()].filter((player) => player.team === "blue").length;
  return red <= blue ? "red" : "blue";
}
function canJoinTeam(room, team) {
  return [...room.players.values()].filter((player) => player.team === team).length < TEAM_MAX[room.mode];
}
function makePlayer(socket, message, room, team) {
  const id = randomUUID();
  const base = MULTIPLAYER_SPAWNS[team];
  const opposingBase = MULTIPLAYER_SPAWNS[team === "red" ? "blue" : "red"];
  const teamSlot = [...room.players.values()].filter((player) => player.team === team).length;
  // Each team faces the opposing spawn. Facing both teams in the same world
  // direction made one team's enemy appear to be driving away from it.
  const heading = Math.atan2(opposingBase.x - base.x, opposingBase.z - base.z);
  const side = team === "red" ? 1 : -1;
  const laneOffset = side * teamSlot * 5;
  const x = base.x + Math.cos(heading) * laneOffset;
  const z = base.z - Math.sin(heading) * laneOffset;
  const combat = createCombatState();
  return {
    id, socket, room, nickname: safeName(message.nickname), team,
    x, z, heading,
    speed: 0, throttle: 0, steer: 0, turretWorldYaw: heading, gunPitch: 0,
    lastMainShot: 0, lastMgShot: 0,
    ...combat, activeCrewRoles: [...CREW_ROLES],
    armor: { front: 10, side: 6, rear: 4, top: 2 }, turretArmor: { front: 8, side: 4, rear: 4, top: 2 }, openTop: false,
    hitHeight: 2.4, hitHalfWidth: 1.35, hitHalfLength: 2.8, hitCenterOffsetZ: -0.6,
    hasTracks: true, hasGun: true,
    health: 10, maxHealth: 10,
    ammoByType: { ...PLAYER_STARTING_AMMO }, machineGunAmmo: 1200,
    reloadUntil: 0,
  };
}
function findOrCreateRoom(message) {
  const mode = message.mode;
  if (!(mode in TEAM_MAX)) throw new Error("Choose 1v1 or 2v2 multiplayer.");
  const map = "open-field";
  const requestedCode = String(message.roomCode ?? "").trim().toUpperCase();
  if (requestedCode) {
    let room = rooms.get(requestedCode);
    if (!room) {
      room = { code: requestedCode.slice(0, 8), mode, map, maxPlayers: mode === "1v1" ? 2 : 4, private: true, players: new Map(), projectiles: [] };
      rooms.set(room.code, room);
    }
    if (room.mode !== mode || room.map !== map) throw new Error("That room uses a different mode or map.");
    if (room.players.size >= room.maxPlayers) throw new Error("That room is full.");
    return room;
  }
  for (const room of rooms.values()) {
    if (room.private || room.mode !== mode || room.map !== map || room.players.size >= room.maxPlayers) continue;
    if ((message.team === "red" || message.team === "blue") && !canJoinTeam(room, message.team)) continue;
    return room;
  }
  const room = { code: newCode(), mode, map, maxPlayers: mode === "1v1" ? 2 : 4, private: false, players: new Map(), projectiles: [] };
  rooms.set(room.code, room);
  return room;
}
function joinRoom(socket, message) {
  if (sockets.get(socket)?.room) throw new Error("You are already in a match.");
  const room = findOrCreateRoom(message);
  const team = pickTeam(room, message.team);
  if (!canJoinTeam(room, team)) throw new Error(`The ${team} team is full. Choose the other team or Auto assign.`);
  const player = makePlayer(socket, message, room, team);
  room.players.set(player.id, player);
  sockets.set(socket, player);
  send(socket, { type: "joined", playerId: player.id, nickname: player.nickname, team, roomCode: room.code, mode: room.mode, map: room.map, status: roomStatus(room), players: [...room.players.values()].map(stateFor) });
  broadcast(room, snapshot(room), player.id);
  if (roomStatus(room) === "started") broadcast(room, { type: "match-started", roomCode: room.code, mode: room.mode });
}
function finiteNumber(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
}
function normalizeAngle(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.atan2(Math.sin(number), Math.cos(number)) : fallback;
}
function localPoint(point, target) {
  const dx = point.x - target.x, dz = point.z - target.z;
  const c = Math.cos(target.heading), s = Math.sin(target.heading);
  return { x: dx * c - dz * s, y: point.y, z: dx * s + dz * c };
}
function segmentBox(start, end, target, box) {
  const a = localPoint(start, target), b = localPoint(end, target);
  const d = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  let near = 0, far = 1;
  for (const axis of ["x", "y", "z"]) {
    if (Math.abs(d[axis]) < 1e-8) {
      if (a[axis] < box.min[axis] || a[axis] > box.max[axis]) return null;
      continue;
    }
    let t0 = (box.min[axis] - a[axis]) / d[axis];
    let t1 = (box.max[axis] - a[axis]) / d[axis];
    if (t0 > t1) [t0, t1] = [t1, t0];
    near = Math.max(near, t0); far = Math.min(far, t1);
    if (near > far) return null;
  }
  if (near < 0 || near > 1) return null;
  return { t: near, local: { x: a.x + d.x * near, y: a.y + d.y * near, z: a.z + d.z * near } };
}
function targetIntersection(start, end, target, category, direction) {
  const candidates = [];
  const hullBox = { min: { x: -target.hitHalfWidth, y: 0, z: target.hitCenterOffsetZ - target.hitHalfLength }, max: { x: target.hitHalfWidth, y: target.hitHeight, z: target.hitCenterOffsetZ + target.hitHalfLength } };
  const hullHit = segmentBox(start, end, target, hullBox);
  if (hullHit) candidates.push({ ...hullHit, zone: "hull" });
  const topDownNonHE = category !== "HE" && direction.y < -0.72;
  if (target.hasTracks && !topDownNonHE) {
    for (const [side, x] of [["left", 1.48], ["right", -1.48]]) {
      const hit = segmentBox(start, end, target, { min: { x: x - 0.24, y: 0.05, z: -3.35 }, max: { x: x + 0.24, y: 0.85, z: 2.15 } });
      if (hit) candidates.push({ ...hit, zone: "track", side });
    }
  }
  if (target.hasGun && !topDownNonHE) {
    const hit = segmentBox(start, end, target, { min: { x: -0.15, y: 1.68, z: 0.3 }, max: { x: 0.15, y: 1.98, z: 3.7 } });
    if (hit) candidates.push({ ...hit, zone: "gun" });
  }
  candidates.sort((a, b) => a.t - b.t);
  return candidates[0] ?? null;
}
function solidAt(x, z) {
  const col = Math.floor(x / MAP.tileSize), row = Math.floor(z / MAP.tileSize);
  if (col < 0 || row < 0 || col >= MAP.cols || row >= MAP.rows) return true;
  if ("~T#hHC".includes(MAP.grid[row][col])) return true;
  return MAP.props.some((prop) => prop.type === "boulder" && Math.hypot(x - prop.x, z - prop.z) < 1.9);
}
function segmentWorldHit(start, end) {
  const steps = Math.max(1, Math.ceil(Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z) / 0.25));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const point = { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t, z: start.z + (end.z - start.z) * t };
    if (point.y <= 0 || solidAt(point.x, point.z)) return { t, point: { ...point, y: Math.max(0, point.y) } };
  }
  return null;
}
function shellHit(room, projectile, point, directTarget = null, component = null) {
  const { shell, direction, shooter } = projectile;
  const hitPlayers = [];
  if (directTarget) {
    const loaderWasAlive = directTarget.crew.loader !== "out";
    let result;
    if (shell.category === "HE" && !component) result = resolveBlastHit(directTarget, shell, 0);
    else {
      const localDirection = localPoint({ x: direction.x, y: direction.y, z: direction.z }, { x: 0, y: 0, z: 0, heading: directTarget.heading });
      let face = Math.abs(localDirection.x) > Math.abs(localDirection.z) ? "side" : localDirection.z < 0 ? "front" : "rear";
      if (shell.category === "HE" && direction.y < -0.72) face = "top";
      const localImpact = localPoint(point, directTarget);
      const zone = component?.zone ?? (localImpact.y > 1.55 ? "turret" : "hull");
      result = resolveHit(directTarget, {
        zone: component?.zone ?? zone, face, side: component?.side ?? (localImpact.x >= 0 ? "left" : "right"),
        pen: shell.penetration, postPenDamage: shell.postPenDamage,
        moduleDamageChance: shell.moduleDamageChance, ammoDetonationChance: shell.ammoDetonationChance,
        crewCasualtyChance: shell.crewCasualtyChance,
        componentDamageChance: component?.zone === "track" ? shell.trackDamageChance : shell.barrelDamageChance,
      });
    }
    directTarget.lastHit = result;
    if (loaderWasAlive && directTarget.crew.loader === "out" && directTarget.reloadUntil > Date.now()) {
      directTarget.reloadUntil = Date.now() + (directTarget.reloadUntil - Date.now()) * 2;
    }
    hitPlayers.push({ target: directTarget, result });
  }
  if (shell.blastRadius > 0 && shell.blastDamage > 0) {
    for (const target of room.players.values()) {
      if (target === shooter || target === directTarget || target.destroyed || target.team === shooter.team) continue;
      const dx = target.x - point.x, dy = 1.2 - point.y, dz = target.z - point.z;
      const loaderWasAlive = target.crew.loader !== "out";
      const result = resolveBlastHit(target, shell, Math.hypot(dx, dy, dz));
      if (loaderWasAlive && target.crew.loader === "out" && target.reloadUntil > Date.now()) {
        target.reloadUntil = Date.now() + (target.reloadUntil - Date.now()) * 2;
      }
      if (!result.result.endsWith("miss")) { target.lastHit = result; hitPlayers.push({ target, result }); }
    }
  }
  for (const { target, result } of hitPlayers) {
    broadcast(room, { type: "hit", player: stateFor(target), result, category: shell.category });
  }
  if (hitPlayers.length) broadcast(room, snapshot(room));
}
function advanceProjectiles(room, dt) {
  for (let index = room.projectiles.length - 1; index >= 0; index--) {
    const projectile = room.projectiles[index];
    projectile.age += dt;
    if (projectile.age > 8) { room.projectiles.splice(index, 1); continue; }
    projectile.velocity.y -= projectile.shell.gravity * dt;
    const start = projectile.position;
    const end = { x: start.x + projectile.velocity.x * dt, y: start.y + projectile.velocity.y * dt, z: start.z + projectile.velocity.z * dt };
    let worldHit = segmentWorldHit(start, end), targetHit = null;
    for (const target of room.players.values()) {
      if (target === projectile.shooter || target.destroyed || target.team === projectile.shooter.team) continue;
      const hit = targetIntersection(start, end, target, projectile.shell.category, projectile.direction);
      if (hit && (!targetHit || hit.t < targetHit.hit.t)) targetHit = { target, hit };
    }
    if (targetHit && (!worldHit || targetHit.hit.t <= worldHit.t)) {
      const point = { x: start.x + (end.x - start.x) * targetHit.hit.t, y: start.y + (end.y - start.y) * targetHit.hit.t, z: start.z + (end.z - start.z) * targetHit.hit.t };
      shellHit(room, projectile, point, targetHit.target, targetHit.hit.zone === "hull" || targetHit.hit.zone === "turret" ? null : targetHit.hit);
      room.projectiles.splice(index, 1);
    } else if (worldHit) {
      shellHit(room, projectile, worldHit.point);
      room.projectiles.splice(index, 1);
    } else projectile.position = end;
  }
}
function handleMessage(socket, message) {
  if (message.type === "join") return joinRoom(socket, message);
  const player = sockets.get(socket);
  if (!player?.room) throw new Error("Join a match first.");
  const room = player.room;
  if (message.type === "input") {
    player.throttle = finiteNumber(message.throttle, 0, -1, 1);
    player.steer = finiteNumber(message.steer, 0, -1, 1);
    const turretWorldYaw = Number(message.turretWorldYaw);
    player.turretWorldYaw = normalizeAngle(Number.isFinite(turretWorldYaw)
      ? turretWorldYaw
      : player.heading + finiteNumber(message.turretYaw, 0, -Math.PI * 2, Math.PI * 2));
    player.gunPitch = finiteNumber(message.gunPitch, 0, -0.4, 0.5);
  } else if (message.type === "shot") {
    if (roomStatus(room) !== "started" || player.destroyed) return;
    const category = message.category === "MG" ? "MG" : ["APHE", "HE", "APCR"].includes(message.category) ? message.category : null;
    if (!category) throw new Error("Unknown shell type.");
    const now = Date.now();
    const abilities = capabilities(player);
    if (!abilities.canFire) return;
    let shell = category === "MG" ? MACHINE_GUN_SHELL : PLAYER_SHELLS[category];
    if (category === "MG") {
      if (player.machineGunAmmo < 1 || now - player.lastMgShot < 110) return;
      player.lastMgShot = now; player.machineGunAmmo -= 1;
    } else {
      if (now < player.reloadUntil || player.ammoByType[category] < 1) return;
      player.lastMainShot = now;
      player.ammoByType[category] -= 1;
      player.reloadUntil = now + 5000 * abilities.reloadMul;
      const focusedDamage = Number(message.focusDamage);
      if (Number.isFinite(focusedDamage)) {
        const range = category === "APHE" ? [3, 6] : category === "APCR" ? [1, 2] : [0, shell.postPenDamage];
        shell = { ...shell, postPenDamage: Math.max(range[0], Math.min(range[1], focusedDamage)) };
      }
    }
    const origin = message.origin ?? {}, direction = message.direction ?? {};
    const shotOrigin = { x: finiteNumber(origin.x, player.x, player.x - 8, player.x + 8), y: finiteNumber(origin.y, 2, 0, 8), z: finiteNumber(origin.z, player.z, player.z - 8, player.z + 8) };
    const shotDirection = { x: finiteNumber(direction.x, 0, -1, 1), y: finiteNumber(direction.y, 0, -1, 1), z: finiteNumber(direction.z, 1, -1, 1) };
    const magnitude = Math.hypot(shotDirection.x, shotDirection.y, shotDirection.z) || 1;
    for (const axis of ["x", "y", "z"]) shotDirection[axis] /= magnitude;
    const projectile = {
      shooter: player, shell, direction: shotDirection, position: shotOrigin, age: 0,
      velocity: { x: shotDirection.x * shell.muzzleVelocity, y: shotDirection.y * shell.muzzleVelocity, z: shotDirection.z * shell.muzzleVelocity },
    };
    room.projectiles.push(projectile);
    broadcast(room, { type: "shot", shooterId: player.id, category, origin: shotOrigin, direction: shotDirection, spreadRadians: 0 });
  } else if (message.type === "leave") {
    removePlayer(player);
    sockets.delete(socket);
    return;
  }
}

function blocked(x, z) {
  // Sample the Tiger's footprint so both hull edges respect map walls and river tiles.
  for (const [ox, oz] of [[0, 0], [-1.15, -2.4], [1.15, -2.4], [-1.15, 2.4], [1.15, 2.4]]) {
    if (solidAt(x + ox, z + oz)) return true;
  }
  return false;
}
function tickRoom(room, dt) {
  for (const player of room.players.values()) {
    tickCrewRecovery(player, dt);
    const abilities = capabilities(player);
    const throttle = abilities.canDrive ? player.throttle : 0;
    const targetSpeed = throttle < 0 ? -TIGER.reverseTopSpeed * abilities.speedMul : throttle > 0 ? TIGER.forwardTopSpeed * abilities.speedMul : 0;
    const acceleration = throttle < 0 ? TIGER.reverseAcceleration : throttle > 0 ? TIGER.forwardAcceleration : TIGER.coastingDeceleration;
    player.speed += Math.max(-acceleration * dt, Math.min(acceleration * dt, targetSpeed - player.speed));
    const nextHeading = player.heading + (abilities.canDrive ? player.steer * abilities.turnMul : 0) * TIGER.hullTurnRate * dt;
    player.heading = ((nextHeading % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const nextX = player.x + Math.sin(player.heading) * player.speed * dt;
    const nextZ = player.z + Math.cos(player.heading) * player.speed * dt;
    if (!blocked(nextX, nextZ)) { player.x = nextX; player.z = nextZ; }
    else player.speed = 0;
  }
  advanceProjectiles(room, dt);
  broadcast(room, snapshot(room));
}

const httpServer = createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, rooms: rooms.size }));
  } else { response.writeHead(404); response.end("Not found"); }
});
const websocketServer = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
httpServer.on("upgrade", (request, socket, head) => {
  if (new URL(request.url, "http://localhost").pathname !== "/multiplayer") { socket.destroy(); return; }
  websocketServer.handleUpgrade(request, socket, head, (websocket) => websocketServer.emit("connection", websocket, request));
});
websocketServer.on("connection", (socket) => {
  sockets.set(socket, null);
  socket.on("message", (raw) => {
    try { handleMessage(socket, JSON.parse(raw.toString())); }
    catch (error) { send(socket, { type: "error", message: error.message || "Could not process that request." }); }
  });
  socket.on("close", () => { const player = sockets.get(socket); if (player) removePlayer(player); sockets.delete(socket); });
});
setInterval(() => { for (const room of rooms.values()) if (room.players.size) tickRoom(room, TICK_MS / 1000); }, TICK_MS);
httpServer.listen(PORT, "0.0.0.0", () => console.log(`MeatGrinder multiplayer server listening on :${PORT}`));
