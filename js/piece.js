import {
  DEFAULT_GROUND,
  drawPoster,
  groundMatrix,
  posterPdf,
  posterPng,
  posterSvg,
  usablePairs,
} from "./poster.js";
import { DURATION, PUMPS, vehiclesAt } from "./trace.js";

const STORE = "shell-posters-v1";

function sitePath(path) {
  return new URL(String(path).replace(/^\//, ""), document.baseURI).href;
}
const canvas = document.getElementById("stage");
const playBtn = document.getElementById("playBtn");
const replayBtn = document.getElementById("replayBtn");
const timerEl = document.getElementById("timer");
const timeline = document.getElementById("timeline");
const hint = document.getElementById("hint");
const gallery = document.getElementById("gallery");
const thumbs = document.getElementById("thumbs");
const compare = document.getElementById("compare");
const emptyNote = document.getElementById("emptyNote");

let record = null;
let sim = { opacity: 0.65, weight: 1 };
let routes = [];
let matrix = null;
let camera = DEFAULT_GROUND.camera.map((p) => p.slice());
let plan = DEFAULT_GROUND.plan.map((p) => p.slice());
let playing = false;
let playStart = 0;
let playFrom = 0;
let shown = 0;
let raf = 0;
let posters = loadPosters();
let selected = new Set();
let aligning = false;
let drag = -1;

function clock(seconds) {
  const s = Math.max(0, Math.min(DURATION, Math.floor(seconds + 1e-6)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return [h, m, r].map((n) => String(n).padStart(2, "0")).join(":");
}

function observedAt(seconds) {
  return Math.max(0, Math.min(DURATION, seconds));
}

function loadPosters() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function savePosters() {
  localStorage.setItem(STORE, JSON.stringify(posters));
}

function sheetBox(width, height) {
  const scale = Math.min(width / 2, height / 3);
  const w = 2 * scale;
  const h = 3 * scale;
  return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}

function layout() {
  const field = canvas.parentElement.getBoundingClientRect();
  const scale = Math.min(field.width / 2, field.height / 3);
  canvas.style.width = `${Math.max(1, 2 * scale)}px`;
  canvas.style.height = `${Math.max(1, 3 * scale)}px`;
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height, box: sheetBox(width, height) };
}

function visibleVehicles() {
  return vehiclesAt(observedAt(shown));
}

function lineStyle(extra) {
  return { opacity: sim.opacity, weight: sim.weight, ...(extra || {}) };
}

function sketchOptions(extra) {
  return lineStyle({
    pumps: PUMPS,
    ...(extra || {}),
  });
}

function paint() {
  const view = layout();
  drawPoster(view.ctx, view.box, visibleVehicles(), sketchOptions({ mode: "complete" }));
  if (aligning) drawHandles(view.ctx, view.box);
  const observed = observedAt(shown);
  timerEl.textContent = clock(observed);
  timeline.value = String(Math.min(DURATION, observed));
}

function drawHandles(ctx, box) {
  ctx.save();
  plan.forEach((point, index) => {
    const x = box.x + point[0] * box.w;
    const y = box.y + point[1] * box.h;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fillStyle = index === drag ? "#B82C25" : "#EAC54F";
    ctx.strokeStyle = "#B82C25";
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();
  });
  ctx.restore();
}

function loop(now) {
  if (!playing) return;
  shown = Math.min(DURATION, playFrom + (now - playStart) / 1000);
  paint();
  if (shown >= DURATION - 0.001) {
    playing = false;
    playBtn.textContent = "Play";
    return;
  }
  raf = requestAnimationFrame(loop);
}

function play() {
  if (shown >= DURATION - 0.05) shown = 0;
  playing = true;
  playFrom = shown;
  playStart = performance.now();
  playBtn.textContent = "Pause";
  raf = requestAnimationFrame(loop);
}

function pause() {
  playing = false;
  cancelAnimationFrame(raf);
  playBtn.textContent = "Play";
}

function setMatrix() {
  if (!record || !record.video) return;
  matrix = groundMatrix(camera, plan, record.video);
  if (!matrix) hint.textContent = "Those four corners do not make a stable ground plane.";
}

function posterOptions() {
  const size = document.getElementById("size").value;
  let widthIn = 24;
  let heightIn = 36;
  if (size === "11x17") {
    widthIn = 11;
    heightIn = 17;
  } else if (size === "custom") {
    widthIn = Math.max(4, Number(document.getElementById("widthIn").value) || 24);
    heightIn = Math.max(4, Number(document.getElementById("heightIn").value) || 36);
  }
  return lineStyle({
    widthIn,
    heightIn,
    mode: document.getElementById("mode").value,
    transparent: document.getElementById("transparent").checked,
    dpi: 300,
    pumps: PUMPS,
  });
}

function downloadBlob(blob, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1500);
}

async function exportVehicles(vehicles, name, style) {
  const options = { ...posterOptions(), ...(style || {}) };
  const format = document.getElementById("format").value;
  if (format === "svg") {
    downloadBlob(new Blob([posterSvg(vehicles, options)], { type: "image/svg+xml" }), `${name}.svg`);
    return;
  }
  if (format === "pdf") {
    downloadBlob(posterPdf(vehicles, options), `${name}.pdf`);
    return;
  }
  const png = await posterPng(vehicles, options);
  downloadBlob(png.blob, `${name}-${png.dpi}dpi.png`);
  if (png.dpi < 300) hint.textContent = `This size was saved at ${png.dpi} DPI so the file could still print at ${options.widthIn} × ${options.heightIn} inches.`;
}

function shellFileName(seconds) {
  const parts = clock(seconds).split(":");
  return `Shell-${parts[1]}-${parts[2]}`;
}

function capture() {
  const observed = observedAt(shown);
  const vehicles = visibleVehicles();
  const item = {
    id: Date.now().toString(36),
    at: Number(observed.toFixed(2)),
    seed: sim.seed,
    settings: sim,
    style: { opacity: sim.opacity, weight: sim.weight },
    vehicles,
  };
  posters.unshift(item);
  savePosters();
  selected.add(item.id);
  const name = shellFileName(observed);
  const options = posterOptions();
  options.mode = "complete";
  options.transparent = false;
  options.trim = true;
  downloadBlob(new Blob([posterSvg(vehicles, options)], { type: "image/svg+xml" }), `${name}.svg`);
  hint.textContent = `Downloaded ${name}.svg`;
  renderGallery();
}

function renderGallery() {
  document.getElementById("galleryBtn").textContent = posters.length ? `Posters ${posters.length}` : "Posters";
  emptyNote.hidden = posters.length > 0;
  thumbs.innerHTML = "";
  compare.innerHTML = "";
  const chosen = posters.filter((item) => selected.has(item.id));
  compare.hidden = chosen.length < 2;
  chosen.slice(0, 3).forEach((item) => compare.appendChild(card(item, true)));
  posters.forEach((item) => thumbs.appendChild(card(item, false)));
}

function card(item, large) {
  const figure = document.createElement("figure");
  figure.className = large ? "poster large" : "poster";
  const thumb = document.createElement("div");
  thumb.className = "thumb";
  thumb.innerHTML = posterSvg(item.vehicles, {
    widthIn: 2,
    heightIn: 3,
    mode: "complete",
    opacity: item.style && item.style.opacity,
    weight: item.style && item.style.weight,
    pumps: PUMPS,
  });
  const caption = document.createElement("figcaption");
  caption.textContent = item.seed ? `${clock(item.at)}  ·  ${item.seed}` : clock(item.at);
  figure.append(thumb, caption);
  if (!large) {
    const actions = document.createElement("div");
    actions.className = "poster-actions";
    const pick = document.createElement("input");
    pick.type = "checkbox";
    pick.checked = selected.has(item.id);
    pick.setAttribute("aria-label", `Select ${clock(item.at)}`);
    pick.addEventListener("change", () => {
      if (pick.checked) selected.add(item.id);
      else selected.delete(item.id);
      renderGallery();
    });
    const one = document.createElement("button");
    one.type = "button";
    one.textContent = "Export";
    one.addEventListener("click", () =>
      exportVehicles(item.vehicles, `shell-${clock(item.at).replace(/:/g, "")}`, item.style)
    );
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Delete";
    remove.addEventListener("click", () => {
      posters = posters.filter((poster) => poster.id !== item.id);
      selected.delete(item.id);
      savePosters();
      renderGallery();
    });
    actions.append(pick, one, remove);
    figure.append(actions);
  }
  return figure;
}

function pointerSheet(event) {
  const rect = canvas.getBoundingClientRect();
  const view = sheetBox(rect.width, rect.height);
  return {
    x: (event.clientX - rect.left - view.x) / view.w,
    y: (event.clientY - rect.top - view.y) / view.h,
    view,
  };
}

canvas.addEventListener("pointerdown", (event) => {
  if (!aligning) return;
  const point = pointerSheet(event);
  let best = -1;
  let bestDist = 0.04;
  plan.forEach((corner, index) => {
    const dist = Math.hypot(corner[0] - point.x, corner[1] - point.y);
    if (dist < bestDist) {
      best = index;
      bestDist = dist;
    }
  });
  if (best < 0) return;
  drag = best;
  canvas.setPointerCapture(event.pointerId);
});

canvas.addEventListener("pointermove", (event) => {
  if (drag < 0) return;
  const point = pointerSheet(event);
  plan[drag] = [Math.min(0.98, Math.max(0.02, point.x)), Math.min(0.98, Math.max(0.02, point.y))];
  setMatrix();
  paint();
});

canvas.addEventListener("pointerup", async () => {
  if (drag < 0) return;
  drag = -1;
  try {
    await fetch(sitePath("api/calibration"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ camera, plan }),
    });
    hint.textContent = "Ground corners saved.";
  } catch {
    hint.textContent = "The corners moved on this page, but they could not be saved.";
  }
});

playBtn.addEventListener("click", () => (playing ? pause() : play()));
replayBtn.addEventListener("click", () => {
  pause();
  shown = 0;
  paint();
  play();
});
timeline.addEventListener("input", () => {
  pause();
  shown = Number(timeline.value);
  paint();
});
document.getElementById("captureBtn").addEventListener("click", capture);
document.getElementById("galleryBtn").addEventListener("click", () => {
  gallery.hidden = !gallery.hidden;
  renderGallery();
});
document.getElementById("closeGallery").addEventListener("click", () => {
  gallery.hidden = true;
});
document.getElementById("size").addEventListener("change", () => {
  document.getElementById("customSize").hidden = document.getElementById("size").value !== "custom";
});
document.getElementById("exportSelected").addEventListener("click", async () => {
  const items = posters.filter((item) => selected.has(item.id));
  const list = items.length ? items : posters;
  for (let i = 0; i < list.length; i++) {
    await exportVehicles(list[i].vehicles, `shell-${clock(list[i].at).replace(/:/g, "")}`, list[i].style);
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
});
document.getElementById("deleteSelected").addEventListener("click", () => {
  if (!selected.size) return;
  posters = posters.filter((item) => !selected.has(item.id));
  selected.clear();
  savePosters();
  renderGallery();
});
document.getElementById("alignBtn").addEventListener("click", () => {
  aligning = !aligning;
  document.getElementById("alignHint").hidden = !aligning;
  document.getElementById("alignBtn").textContent = aligning ? "Done moving" : "Move the ground";
  paint();
});
document.querySelector(".quarters").addEventListener("click", (event) => {
  const button = event.target.closest("[data-quarter]");
  if (!button) return;
  const which = button.dataset.quarter;
  const span = which === "hour" ? [0, DURATION] : [(DURATION / 4) * Number(which), (DURATION / 4) * (Number(which) + 1)];
  const vehicles = vehiclesAt(span[1]);
  const name = which === "hour" ? "shell-hour" : `shell-quarter-${Number(which) + 1}`;
  exportVehicles(vehicles, name);
});

window.addEventListener("resize", paint);

async function init() {
  const calibration = await fetch(sitePath("api/calibration")).then((response) => response.json()).catch(() => null);
  if (calibration && usablePairs(calibration.camera) && usablePairs(calibration.plan)) {
    camera = calibration.camera.slice(0, 4).map((p) => [p[0], p[1]]);
    plan = calibration.plan.slice(0, 4).map((p) => [p[0], p[1]]);
  }
  setMatrix();
  shown = 0;
  paint();
  renderGallery();
}

init();
