import { SKIN_W, SKIN_H } from "./tankModel.js";

export const PARTS = ["hull", "turret", "engine"];
export const BASE_COLOR = "#e9eef1"; // winter white

const key = (slot, part) => `meatgrinder:skin:${slot}:${part}`;

export function newSkinCanvas() {
  const c = document.createElement("canvas");
  c.width = SKIN_W;
  c.height = SKIN_H;
  return c;
}

function drawUrl(canvas, url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      canvas.getContext("2d").drawImage(img, 0, 0);
      resolve();
    };
    img.onerror = resolve; // bad data: keep the base coat
    img.src = url;
  });
}

// Loads a slot's skins. Pass `existing` to reuse canvases that are already on a model.
export async function loadSkins(slot, existing) {
  const skins = {};
  for (const part of PARTS) {
    const canvas = existing?.[part] ?? newSkinCanvas();
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = BASE_COLOR;
    ctx.fillRect(0, 0, SKIN_W, SKIN_H);
    const url = localStorage.getItem(key(slot, part));
    if (url) await drawUrl(canvas, url);
    skins[part] = canvas;
  }
  return skins;
}

export function saveSkins(slot, skins) {
  for (const part of PARTS) {
    localStorage.setItem(key(slot, part), skins[part].toDataURL("image/png"));
  }
}