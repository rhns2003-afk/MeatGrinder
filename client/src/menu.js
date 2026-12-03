const mode = document.getElementById("mode");
const map = document.getElementById("map");
const note = document.getElementById("mode-note");
const onlineOptions = document.getElementById("online-options");
const nickname = document.getElementById("nickname");
const team = document.getElementById("team");
const roomCode = document.getElementById("room-code");
const serverUrl = document.getElementById("server-url");
const isNetworkMode = () => mode.value === "1v1" || mode.value === "2v2";
const defaultMaps = { campaign: "mission1", range: "shooting-range", "1v1": "open-field", "2v2": "open-field" };
const descriptions = {
  campaign: "Campaign mission with no test targets.",
  range: "Damage testing with target vehicles, infantry, and an active Tiger.",
  "1v1": "Two human players, one Tiger on each team.",
  "2v2": "Four human players, two Tigers on each team.",
};

try {
  if (localStorage.getItem("meatgrinder-map-draft")) map.add(new Option("My browser draft", "draft"));
  const savedMaps = JSON.parse(localStorage.getItem("meatgrinder-saved-maps") || "[]");
  for (const saved of savedMaps) map.add(new Option(`${saved.name} · saved`, `saved-${saved.id}`));
} catch { /* Built-in maps remain available if local storage is invalid. */ }

nickname.value = localStorage.getItem("meatgrinder-nickname") || "";
team.value = localStorage.getItem("meatgrinder-team") || "auto";
roomCode.value = "";
serverUrl.value = localStorage.getItem("meatgrinder-server-url") ||
  (location.hostname === "localhost" || location.hostname === "127.0.0.1"
    ? "ws://localhost:2567/multiplayer"
    : `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/multiplayer`);

function updateMode() {
  const networkMode = isNetworkMode();
  note.textContent = descriptions[mode.value];
  onlineOptions.hidden = !networkMode;
  map.value = defaultMaps[mode.value];
  map.disabled = networkMode;
}
mode.addEventListener("change", updateMode);
roomCode.addEventListener("input", () => roomCode.value = roomCode.value.replace(/[^a-z0-9]/gi, "").toUpperCase());
document.getElementById("play").addEventListener("click", () => {
  const params = new URLSearchParams({ mode: mode.value, map: map.value });
  if (isNetworkMode()) {
    const name = nickname.value.trim().slice(0, 20);
    if (!name) { nickname.focus(); note.textContent = "Enter a nickname before joining a multiplayer match."; return; }
    localStorage.setItem("meatgrinder-nickname", name);
    localStorage.setItem("meatgrinder-team", team.value);
    localStorage.setItem("meatgrinder-server-url", serverUrl.value.trim());
    params.set("nickname", name); params.set("team", team.value);
    if (roomCode.value.trim()) params.set("room", roomCode.value.trim().toUpperCase());
    params.set("server", serverUrl.value.trim());
  }
  window.location.href = `/game.html?${params}`;
});
updateMode();
