import { CREW_ROLES } from "./damage.js";

function setNumericInput(input, value) {
  input.value = Number.isFinite(value) ? String(value) : "0";
}

export function bindVehicleManager({ vehicles, shells, root = document.getElementById("vehicle-manager") }) {
  const toggle = document.getElementById("vehicle-manager-toggle");
  const vehicleSelect = root.querySelector("[data-vehicle-select]");
  const shellSelect = root.querySelector("[data-shell-select]");
  const crewCountSelect = root.querySelector("[data-crew-count]");
  const crewRoster = root.querySelector("[data-crew-roster]");
  const healthInput = root.querySelector("[data-vehicle-health]");
  const armorInputs = [...root.querySelectorAll("[data-armor-zone]")];
  const shellInputs = [...root.querySelectorAll("[data-shell-value]")];
  const vehicleById = new Map(vehicles.map((entry) => [entry.id, entry.unit]));

  for (const { id, label } of vehicles) {
    const option = document.createElement("option");
    option.value = id;
    option.textContent = label;
    vehicleSelect.append(option);
  }

  function refreshVehicle() {
    const unit = vehicleById.get(vehicleSelect.value);
    for (const input of armorInputs) {
      const [group, face] = input.dataset.armorZone.split(".");
      setNumericInput(input, unit[group][face]);
    }
    setNumericInput(healthInput, unit.maxHealth);
    for (const option of crewCountSelect.options) option.disabled = Number(option.value) > unit.crewRoleOptions.length;
    crewCountSelect.value = String(unit.activeCrewRoles.length);
    crewRoster.textContent = unit.activeCrewRoles.map((role) => role.toUpperCase()).join(" · ") || "NO CREW";
  }

  function refreshShell() {
    const shell = shells[shellSelect.value];
    for (const input of shellInputs) setNumericInput(input, shell[input.dataset.shellValue]);
  }

  for (const input of armorInputs) {
    input.addEventListener("input", () => {
      const [group, face] = input.dataset.armorZone.split(".");
      vehicleById.get(vehicleSelect.value)[group][face] = Math.max(0, Number(input.value) || 0);
    });
  }
  healthInput.addEventListener("input", () => {
    const unit = vehicleById.get(vehicleSelect.value);
    const maxHealth = Math.max(1, Number(healthInput.value) || 1);
    unit.maxHealth = maxHealth;
    unit.health = Math.min(unit.health, maxHealth);
  });
  for (const input of shellInputs) {
    input.addEventListener("input", () => {
      const key = input.dataset.shellValue;
      const value = Math.max(0, Number(input.value) || 0);
      shells[shellSelect.value][key] = value;
    });
  }

  vehicleSelect.addEventListener("change", refreshVehicle);
  crewCountSelect.addEventListener("change", () => {
    const unit = vehicleById.get(vehicleSelect.value);
    const count = Math.max(1, Math.min(unit.crewRoleOptions.length, Number(crewCountSelect.value) || 1));
    const previousRoles = new Set(unit.activeCrewRoles);
    unit.activeCrewRoles = unit.crewRoleOptions.slice(0, count);
    for (const role of CREW_ROLES) {
      if (unit.activeCrewRoles.includes(role)) {
        if (!previousRoles.has(role) || unit.crew[role] === "absent") {
          unit.crew[role] = "ok";
          unit.crewHp[role] = 5;
        }
      } else {
        unit.crew[role] = "absent";
        unit.crewHp[role] = 0;
      }
    }
    crewCountSelect.value = String(count);
    crewRoster.textContent = unit.activeCrewRoles.map((role) => role.toUpperCase()).join(" · ") || "NO CREW";
  });
  shellSelect.addEventListener("change", refreshShell);
  toggle.addEventListener("click", () => {
    const expanded = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(expanded));
    root.hidden = !expanded;
  });
  root.addEventListener("keydown", (event) => event.stopPropagation());

  refreshVehicle();
  refreshShell();
}
