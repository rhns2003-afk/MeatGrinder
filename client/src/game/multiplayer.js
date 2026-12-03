export class MultiplayerClient {
  constructor({ url, onEvent = () => {} }) {
    this.url = url;
    this.onEvent = onEvent;
    this.socket = null;
    this.playerId = null;
    this.roomCode = null;
    this.team = null;
    this.started = false;
    this.lastInputAt = 0;
  }

  connect(joinData) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.url);
      this.socket = socket;
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true; socket.close(); reject(new Error("The match server did not answer in time."));
      }, 8000);
      socket.addEventListener("open", () => socket.send(JSON.stringify({ type: "join", ...joinData })));
      socket.addEventListener("message", (event) => {
        let message;
        try { message = JSON.parse(event.data); }
        catch { return; }
        if (message.type === "joined") {
          this.playerId = message.playerId; this.roomCode = message.roomCode; this.team = message.team;
          this.started = message.status === "started";
          if (!settled) { settled = true; clearTimeout(timeout); resolve(message); }
        } else if (message.type === "match-started") this.started = true;
        else if (message.type === "state") this.started = message.status === "started";
        this.onEvent(message);
        if (message.type === "error" && !settled) {
          settled = true; clearTimeout(timeout); socket.close(); reject(new Error(message.message));
        }
      });
      socket.addEventListener("error", () => {
        if (!settled) { settled = true; clearTimeout(timeout); reject(new Error("Could not connect to the multiplayer server.")); }
      });
      socket.addEventListener("close", () => {
        clearTimeout(timeout);
        if (!settled) { settled = true; reject(new Error("The multiplayer server closed the connection.")); }
        else this.onEvent({ type: "disconnected" });
      });
    });
  }

  send(message) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  sendInput(input, now = performance.now()) {
    if (now - this.lastInputAt < 45) return;
    this.lastInputAt = now;
    const { turretYaw, turretWorldYaw, ...controls } = input;
    const worldYaw = Number.isFinite(Number(turretWorldYaw)) ? Number(turretWorldYaw) : Number(turretYaw);
    const normalizedTurretWorldYaw = Number.isFinite(worldYaw)
      ? Math.atan2(Math.sin(worldYaw), Math.cos(worldYaw))
      : 0;
    this.send({ type: "input", ...controls, turretWorldYaw: normalizedTurretWorldYaw });
  }

  sendShot(category, origin, direction, spreadRadians = 0, focusDamage = null) {
    this.send({ type: "shot", category, origin: origin.toArray ? { x: origin.x, y: origin.y, z: origin.z } : origin,
      direction: direction.toArray ? { x: direction.x, y: direction.y, z: direction.z } : direction, spreadRadians, focusDamage });
  }

  leave() {
    this.send({ type: "leave" });
    this.socket?.close();
  }
}
