import { DEFAULT_SIM, PRESETS } from "./simulate.js";

function sitePath(path) {
  return new URL(String(path).replace(/^\//, ""), document.baseURI).href;
}

const panel = document.getElementById("simPanel");
if (panel) {
  const outputs = {
    simCount: "simCountOut",
    simDensity: "simDensityOut",
    simSoft: "simSoftOut",
    simVary: "simVaryOut",
    simWeight: "simWeightOut",
    simOpacity: "simOpacityOut",
    simDist: "simDistOut",
    simSide: "simSideOut",
    simLeft: "simLeftOut",
    simCenter: "simCenterOut",
    simRight: "simRightOut",
  };

  function showOutputs() {
    Object.entries(outputs).forEach(([inputId, outputId]) => {
      const input = document.getElementById(inputId);
      const output = document.getElementById(outputId);
      const value = Number(input.value);
      output.textContent = inputId === "simCount" ? String(Math.round(value)) : value.toFixed(2);
    });
  }

  function markPreset(name) {
    panel.querySelectorAll("[data-sim-preset]").forEach((button) => {
      button.setAttribute("aria-pressed", button.dataset.simPreset === name ? "true" : "false");
    });
  }

  function read() {
    const pressed = panel.querySelector("[data-sim-preset][aria-pressed='true']");
    return {
      ...DEFAULT_SIM,
      preset: pressed ? pressed.dataset.simPreset : "organic",
      count: Number(document.getElementById("simCount").value),
      density: Number(document.getElementById("simDensity").value),
      softness: Number(document.getElementById("simSoft").value),
      variation: Number(document.getElementById("simVary").value),
      weight: Number(document.getElementById("simWeight").value),
      opacity: Number(document.getElementById("simOpacity").value),
      distribution: Number(document.getElementById("simDist").value),
      sideEntries: Number(document.getElementById("simSide").value),
      seed: Number(document.getElementById("simSeed").value) || DEFAULT_SIM.seed,
      lanes: {
        left: Number(document.getElementById("simLeft").value),
        center: Number(document.getElementById("simCenter").value),
        right: Number(document.getElementById("simRight").value),
      },
    };
  }

  function fill(settings) {
    const merged = { ...DEFAULT_SIM, ...settings, lanes: { ...DEFAULT_SIM.lanes, ...(settings.lanes || {}) } };
    document.getElementById("simCount").value = merged.count;
    document.getElementById("simDensity").value = merged.density;
    document.getElementById("simSoft").value = merged.softness;
    document.getElementById("simVary").value = merged.variation;
    document.getElementById("simWeight").value = merged.weight;
    document.getElementById("simOpacity").value = merged.opacity;
    document.getElementById("simDist").value = merged.distribution;
    document.getElementById("simSide").value = merged.sideEntries;
    document.getElementById("simSeed").value = merged.seed;
    document.getElementById("simLeft").value = merged.lanes.left;
    document.getElementById("simCenter").value = merged.lanes.center;
    document.getElementById("simRight").value = merged.lanes.right;
    markPreset(merged.preset || "organic");
    showOutputs();
  }

  let timer = 0;
  function saveSoon() {
    clearTimeout(timer);
    timer = setTimeout(save, 200);
  }

  async function save() {
    const settings = read();
    localStorage.setItem("shell-simulation-v1", JSON.stringify(settings));
    await fetch(sitePath("api/simulation"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
  }

  panel.querySelectorAll("input").forEach((input) => {
    input.addEventListener("input", () => {
      showOutputs();
      saveSoon();
    });
  });

  panel.querySelectorAll("[data-sim-preset]").forEach((button) => {
    button.addEventListener("click", () => {
      const preset = PRESETS[button.dataset.simPreset];
      fill({ ...read(), ...preset, preset: button.dataset.simPreset });
      save();
    });
  });

  document.getElementById("simRegenerate").addEventListener("click", () => {
    document.getElementById("simSeed").value = String(Math.floor(Math.random() * 900000) + 1000);
    save();
  });

  fetch(sitePath("api/simulation"))
    .then((response) =>
      response.ok
        ? response.json()
        : fetch(sitePath("data/simulation.json")).then((file) => (file.ok ? file.json() : DEFAULT_SIM))
    )
    .then((settings) => fill(settings || DEFAULT_SIM))
    .catch(() => fill(DEFAULT_SIM));
}
