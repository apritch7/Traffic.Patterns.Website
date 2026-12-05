import { buildCalibration, pointSegmentDistance, selfTestGeometry } from "./geometry.js";
import {
  CLASS_LABEL,
  deletePoint,
  formatClock,
  mergeTracks,
  nextTrackId,
  realSeconds,
  splitTrack,
  summarize,
} from "./model.js";
import { buildPoster, drawCamera, drawPlan, posterFilename } from "./render.js";

function sitePath(path) {
  return new URL(String(path).replace(/^\//, ""), document.baseURI).href;
}

const $ = (id) => document.getElementById(id);
const video = $("video");
const canvas = $("canvas");

const DEFAULT_STYLE = {
  smoothing: 0,
  opacity: 0.62,
  weight: 1.35,
  showStops: true,
  showLongStops: true,
  showArrows: false,
  showIds: false,
  showTimes: false,
  showUncertain: true,
  showBrief: false,
  minDwellSec: 20,
  longDwellSec: 180,
  colorMode: "ink",
  showReference: true,
  cropToPaths: true,
  interpretive: false,
  separate: 0,
  speedWeight: false,
  paper: true,
  cropMarks: false,
  embedPlan: false,
};

let project = null;
let mode = "observe";
let view = "footage";
let space = "camera";
let posterSpace = "camera";
let posterFocus = "sheet";
let tool = "move";
let selectedId = null;
let selectedPoint = null;
let mergeId = null;
let roiIndex = -1;
let arm = null;
let newTrace = false;
let undoStack = [];
let redoStack = [];
let dragging = null;
let frameIndex = 0;
let forceMedia = false;
let saveTimer = 0;
let pollTimer = 0;
const planImage = new Image();

function hydrate(data) {
  project = data;
  if (!project.roi || project.roi.length < 3) {
    project.roi = [
      [0, 0.675],
      [1, 0.675],
      [1, 0.935],
      [0, 0.935],
    ];
  }
  project.tracks = project.tracks || [];
  project.calibration = project.calibration || {};
  project.calibration.camera = project.calibration.camera || [null, null, null, null];
  project.calibration.plan = project.calibration.plan || [null, null, null, null];
  while (project.calibration.camera.length < 4) project.calibration.camera.push(null);
  while (project.calibration.plan.length < 4) project.calibration.plan.push(null);
  project.style = Object.assign({}, DEFAULT_STYLE, project.style || {});
  project.video.realDurationSec = project.video.realDurationSec || 3600;
}

function planNatural() {
  if (planImage.naturalWidth) return [planImage.naturalWidth, planImage.naturalHeight];
  return [1000, 1000];
}

function currentCal() {
  const [planW, planH] = planNatural();
  const cal = buildCalibration(project.calibration, project.video, planW, planH);
  cal.planW = planW;
  cal.planH = planH;
  return cal;
}

function viewState() {
  return {
    project,
    style: project.style,
    cal: currentCal(),
    view,
    mode,
    space,
    posterSpace,
    selectedId,
    selectedPoint,
    mergeId,
    frameIndex,
    roiIndex,
    arm,
    planImage,
  };
}

function setStatus(text) {
  $("saveState").textContent = text;
}

function markDirty() {
  setStatus("Unsaved");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => save(), 900);
  refresh();
}

function pushUndo() {
  undoStack.push(JSON.stringify({ tracks: project.tracks, roi: project.roi, calibration: project.calibration }));
  if (undoStack.length > 60) undoStack.shift();
  redoStack = [];
}

function undo() {
  if (!undoStack.length) return;
  redoStack.push(JSON.stringify({ tracks: project.tracks, roi: project.roi, calibration: project.calibration }));
  const prev = JSON.parse(undoStack.pop());
  project.tracks = prev.tracks;
  project.roi = prev.roi;
  project.calibration = prev.calibration;
  markDirty();
}

function redo() {
  if (!redoStack.length) return;
  undoStack.push(JSON.stringify({ tracks: project.tracks, roi: project.roi, calibration: project.calibration }));
  const next = JSON.parse(redoStack.pop());
  project.tracks = next.tracks;
  project.roi = next.roi;
  project.calibration = next.calibration;
  markDirty();
}

async function save() {
  if (!project) return;
  setStatus("Saving");
  const res = await fetch(sitePath("api/project"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(project),
  });
  setStatus(res.ok ? "Saved" : "Not saved");
}

function layoutCanvas() {
  const media = $("media");
  const mr = media.getBoundingClientRect();
  if (space === "plan") {
    const [pw, ph] = planNatural();
    const cap = Math.min(1, 1600 / Math.max(pw, ph));
    canvas.width = Math.round(pw * cap);
    canvas.height = Math.round(ph * cap);
    const scale = Math.min(mr.width / canvas.width, mr.height / canvas.height);
    const w = canvas.width * scale;
    const h = canvas.height * scale;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    canvas.style.left = `${(mr.width - w) / 2}px`;
    canvas.style.top = `${(mr.height - h) / 2}px`;
    return;
  }
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw) return;
  const vr = video.getBoundingClientRect();
  const scale = Math.min(vr.width / vw, vr.height / vh);
  const w = vw * scale;
  const h = vh * scale;
  canvas.width = vw;
  canvas.height = vh;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  canvas.style.left = `${vr.left - mr.left + (vr.width - w) / 2}px`;
  canvas.style.top = `${vr.top - mr.top + (vr.height - h) / 2}px`;
}

function draw() {
  if (!project || !video.videoWidth) return;
  layoutCanvas();
  const ctx = canvas.getContext("2d");
  if (space === "plan") drawPlan(ctx, viewState());
  else drawCamera(ctx, viewState());
  const fps = project.video.fps || 30;
  frameIndex = Math.max(0, Math.round(video.currentTime * fps));
  const observed = formatClock(realSeconds(video.currentTime, project.video));
  const clock = formatClock(video.currentTime);
  const total = project.video.frameCount || Math.round(video.duration * fps);
  $("timeReadout").textContent = `${clock} footage · ${observed} observed · frame ${frameIndex} / ${total}`;
  if (!video.duration) return;
  $("scrub").value = String(Math.round((video.currentTime / video.duration) * 1000));
}

function refresh() {
  draw();
  updateChrome();
  renderTrackList();
  renderInspector();
  renderCalList();
  renderNotes();
  if (mode === "compose" && !forceMedia) renderPosters();
}

function updateChrome() {
  document.querySelectorAll("[data-mode]").forEach((btn) => btn.classList.toggle("is-on", btn.dataset.mode === mode));
  document.querySelectorAll("[data-view]").forEach((btn) => btn.classList.toggle("is-on", btn.dataset.view === view));
  document.querySelectorAll("[data-space]").forEach((btn) => btn.classList.toggle("is-on", btn.dataset.space === space));
  document.querySelectorAll("[data-tool]").forEach((btn) => btn.classList.toggle("is-on", btn.dataset.tool === tool));
  document.querySelectorAll("[data-poster-space]").forEach((btn) => btn.classList.toggle("is-on", btn.dataset.posterSpace === posterSpace));
  document.querySelectorAll("[data-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.panel !== mode;
  });
  const showMedia = mode !== "compose" || forceMedia;
  $("media").hidden = !showMedia;
  $("composeStage").hidden = showMedia;
  $("transport").hidden = !showMedia;
  $("backToPosters").hidden = !(mode === "compose" && forceMedia);
  video.style.visibility = view === "artwork" || space === "plan" ? "hidden" : "visible";
}

function renderNotes() {
  const file = project.video.durationSec || 0;
  const real = project.video.realDurationSec || 3600;
  const perMinute = file ? file / (real / 60) : 0;
  $("scaleNote").textContent = file
    ? `This file is ${file.toFixed(1)} seconds. One minute at the station passes in ${perMinute.toFixed(2)} seconds of footage.`
    : "";
  const kept = project.tracks.filter((t) => !t.suppressed && !t.hidden).length;
  const brief = project.tracks.filter((t) => t.suppressed).length;
  const hand = project.tracks.filter((t) => t.manual).length;
  $("countNote").textContent = project.analysis
    ? `${kept} paths are in the drawings. ${brief} fleeting detections are set aside. ${hand} were traced by hand.`
    : "The hour has not been read yet.";
  $("stabNote").textContent = project.stabilization ? project.stabilization.note : "";
  const source = project.video.source === "timelapse.mov" ? "timelapse.mov" : project.video.source;
  $("sourceNote").textContent = `Source: ${source}`;
  const cal = currentCal();
  $("calNote").textContent = cal.ok
    ? "The overhead view is using these ground pairs. Movement outside the marked ground is left out."
    : cal.reason;
}

function renderTrackList() {
  const list = $("trackList");
  const videoMeta = { ...project.video, roi: project.roi };
  const rows = project.tracks
    .filter((t) => project.style.showBrief || !t.suppressed)
    .slice()
    .sort((a, b) => (a.points[0] ? a.points[0].frame : 0) - (b.points[0] ? b.points[0].frame : 0));
  list.innerHTML = rows
    .map((track) => {
      const info = summarize(track, videoMeta, project.style);
      const on = track.id === selectedId || track.id === mergeId;
      return `<button type="button" class="track-row${on ? " is-on" : ""}" data-id="${track.id}">
        <em>${track.id}</em>
        <span>${CLASS_LABEL[track.cls] || track.cls}${track.manual ? " · traced" : ""}${track.suppressed ? " · fleeting" : ""}${track.hidden ? " · hidden" : ""}
          <small>${info.arrival}–${info.departure} · ${Math.round(info.dwell)}s still · ${info.entry === "boundary" ? "entered" : "first seen"} / ${info.exit === "boundary" ? "left" : "last seen"}</small>
        </span>
        <small>${track.points.length}</small>
      </button>`;
    })
    .join("");
}

function renderInspector() {
  const track = project.tracks.find((t) => t.id === selectedId);
  const tools = $("inspectTools");
  if (!track) {
    $("inspectNote").textContent = mergeId
      ? "Shift-click a second path, then merge."
      : "Select a path on the picture or in the list. Shift-click a second path to merge.";
    tools.hidden = true;
    return;
  }
  const info = summarize(track, { ...project.video, roi: project.roi }, project.style);
  const point = selectedPoint && selectedPoint.id === track.id ? track.points[selectedPoint.index] : null;
  $("inspectNote").textContent = point
    ? `Path ${track.id}, point ${selectedPoint.index + 1} of ${track.points.length}, at ${formatClock(realSeconds(point.time, project.video))}.`
    : `Path ${track.id}. ${info.arrival} to ${info.departure}. ${Math.round(info.dwell)} seconds still. ${info.entry === "boundary" ? "It meets the boundary on arrival." : "It is first seen inside the ground."} ${info.exit === "boundary" ? "It meets the boundary when it leaves." : "It is last seen inside the ground."}${info.uncertain ? " Part of the path was not seen." : ""}`;
  tools.hidden = false;
  $("classSelect").value = track.cls;
  $("mergeBtn").disabled = !mergeId;
  $("splitBtn").disabled = !point;
  $("breakBtn").disabled = !point || !selectedPoint || selectedPoint.index === 0;
  $("deletePointBtn").disabled = !point;
  $("keepBtn").hidden = !track.suppressed;
  $("hideBtn").textContent = track.hidden ? "Show path" : "Hide path";
}

function renderCalList() {
  const root = $("calList");
  const letters = "ABCDEFGH";
  const n = Math.max(project.calibration.camera.length, project.calibration.plan.length);
  let html = "";
  for (let i = 0; i < n; i++) {
    const armedCam = arm && arm.space === "camera" && arm.index === i;
    const armedPlan = arm && arm.space === "plan" && arm.index === i;
    html += `<div class="stack" style="margin-bottom:6px">
      <button type="button" data-arm="camera" data-index="${i}" class="${armedCam ? "oxide solid" : ""}">${letters[i]} on footage</button>
      <button type="button" data-arm="plan" data-index="${i}" class="${armedPlan ? "oxide solid" : ""}">${letters[i]} on plan</button>
    </div>`;
  }
  root.innerHTML = html;
}

function referenceHref() {
  if (!project.style.showReference || posterSpace !== "plan" || !project.calibration.reference) return null;
  return sitePath(`api/reference?v=${encodeURIComponent(project.calibration.reference)}`);
}

function renderPosters() {
  const sheet = $("posterSheet");
  const items = posterFocus === "sheet" ? [0, 1, 2, 3, "hour"] : [posterFocus];
  const state = viewState();
  sheet.className = posterFocus === "sheet" ? "poster-sheet" : "";
  sheet.innerHTML = items
    .map((which) => {
      const svg = buildPoster(state, which, referenceHref()).replace(/^<\?xml[^>]*>\n/, "");
      const giant = which === "hour" ? " giant" : "";
      const wrap = posterFocus === "sheet" ? "poster-card" : "poster-focus";
      return `<div class="${wrap}${giant}" data-focus="${which}">${svg}<p class="poster-label">${which === "hour" ? "The hour" : "Quarter"}</p></div>`;
    })
    .join("");
}

function eventPoint(event) {
  const rect = canvas.getBoundingClientRect();
  const x = ((event.clientX - rect.left) / rect.width) * canvas.width;
  const y = ((event.clientY - rect.top) / rect.height) * canvas.height;
  return { x, y, nx: x / canvas.width, ny: y / canvas.height };
}

function hitRadius() {
  return Math.max(10, canvas.width / 90);
}

function hitRoi(nx, ny) {
  const w = canvas.width;
  const h = canvas.height;
  let best = -1;
  let bestD = hitRadius();
  project.roi.forEach((p, i) => {
    const d = Math.hypot(p[0] * w - nx * w, p[1] * h - ny * h);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

function hitCal(which, nx, ny) {
  const list = which === "plan" ? project.calibration.plan : project.calibration.camera;
  let best = -1;
  let bestD = hitRadius();
  list.forEach((p, i) => {
    if (!p) return;
    const d = Math.hypot((p[0] - nx) * canvas.width, (p[1] - ny) * canvas.height);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

function visibleTracks() {
  return project.tracks.filter((t) => !t.hidden && (project.style.showBrief || !t.suppressed));
}

function hitPoint(nx, ny) {
  const tracks = selectedId ? project.tracks.filter((t) => t.id === selectedId) : visibleTracks();
  let best = null;
  let bestD = hitRadius();
  tracks.forEach((track) => {
    track.points.forEach((p, index) => {
      const d = Math.hypot((p.x - nx) * canvas.width, (p.y - ny) * canvas.height);
      if (d < bestD) {
        bestD = d;
        best = { id: track.id, index };
      }
    });
  });
  return best;
}

function hitPath(nx, ny) {
  const w = canvas.width;
  const h = canvas.height;
  let best = null;
  let bestD = hitRadius() + 4;
  visibleTracks().forEach((track) => {
    for (let i = 1; i < track.points.length; i++) {
      const a = track.points[i - 1];
      const b = track.points[i];
      const d = pointSegmentDistance(nx * w, ny * h, a.x * w, a.y * h, b.x * w, b.y * h);
      if (d < bestD) {
        bestD = d;
        best = track.id;
      }
    }
  });
  return best;
}

function moveGround(track, index, nx, ny) {
  const point = track.points[index];
  if (point.bbox) {
    point.bbox[0] += nx - point.x;
    point.bbox[1] += ny - point.y;
  }
  point.x = Math.max(0, Math.min(1, nx));
  point.y = Math.max(0, Math.min(1, ny));
}

function insertRoi(nx, ny) {
  const w = project.video.width;
  const h = project.video.height;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < project.roi.length; i++) {
    const a = project.roi[i];
    const b = project.roi[(i + 1) % project.roi.length];
    const d = pointSegmentDistance(nx * w, ny * h, a[0] * w, a[1] * h, b[0] * w, b[1] * h);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  project.roi.splice(best + 1, 0, [nx, ny]);
  roiIndex = best + 1;
}

function addTrace(nx, ny) {
  let track = project.tracks.find((t) => t.id === selectedId && t.manual);
  if (!track || newTrace) {
    track = {
      id: nextTrackId(project.tracks),
      cls: $("traceClass").value,
      points: [],
      manual: true,
      hidden: false,
      suppressed: false,
    };
    project.tracks.push(track);
    selectedId = track.id;
    newTrace = false;
  }
  const fps = project.video.fps || 30;
  const point = {
    frame: frameIndex,
    time: frameIndex / fps,
    x: nx,
    y: ny,
    bbox: null,
    conf: 1,
    cls: track.cls,
    gapBefore: false,
    manual: true,
  };
  const existing = track.points.findIndex((p) => p.frame === frameIndex);
  if (existing >= 0) track.points[existing] = point;
  else track.points.push(point);
  track.points.sort((a, b) => a.frame - b.frame);
  selectedPoint = { id: track.id, index: track.points.findIndex((p) => p.frame === frameIndex) };
}

function onPointerDown(event) {
  if (mode === "compose" && !forceMedia) return;
  if (event.button !== 0) return;
  const p = eventPoint(event);
  if (arm) {
    pushUndo();
    const list = arm.space === "plan" ? project.calibration.plan : project.calibration.camera;
    list[arm.index] = [p.nx, p.ny];
    const next = list.findIndex((item, index) => item == null && index > arm.index);
    arm = next >= 0 ? { space: arm.space, index: next } : null;
    markDirty();
    return;
  }
  const calHit = hitCal(space, p.nx, p.ny);
  if (calHit >= 0 && (mode === "compose" || space === "plan")) {
    pushUndo();
    dragging = { type: "cal", space, index: calHit };
    canvas.setPointerCapture(event.pointerId);
    return;
  }
  if (mode === "observe" && space === "camera") {
    const hit = hitRoi(p.nx, p.ny);
    if (hit >= 0) {
      pushUndo();
      roiIndex = hit;
      dragging = { type: "roi", index: hit };
      canvas.setPointerCapture(event.pointerId);
      draw();
      return;
    }
    if (tool === "place") {
      pushUndo();
      insertRoi(p.nx, p.ny);
      markDirty();
    }
    return;
  }
  if (tool === "trace" && space === "camera") {
    pushUndo();
    addTrace(p.nx, p.ny);
    markDirty();
    return;
  }
  const point = space === "camera" ? hitPoint(p.nx, p.ny) : null;
  if (point) {
    pushUndo();
    selectedId = point.id;
    selectedPoint = point;
    mergeId = null;
    dragging = { type: "point", id: point.id, index: point.index };
    canvas.setPointerCapture(event.pointerId);
    refresh();
    return;
  }
  const path = space === "camera" ? hitPath(p.nx, p.ny) : null;
  if (path) {
    if (event.shiftKey && selectedId && selectedId !== path) mergeId = path;
    else {
      selectedId = path;
      mergeId = null;
      selectedPoint = null;
    }
    refresh();
    return;
  }
  selectedId = null;
  selectedPoint = null;
  mergeId = null;
  refresh();
}

function onPointerMove(event) {
  if (!dragging) return;
  const p = eventPoint(event);
  if (dragging.type === "roi") {
    project.roi[dragging.index] = [Math.max(0, Math.min(1, p.nx)), Math.max(0, Math.min(1, p.ny))];
    draw();
    return;
  }
  if (dragging.type === "cal") {
    const list = dragging.space === "plan" ? project.calibration.plan : project.calibration.camera;
    list[dragging.index] = [Math.max(0, Math.min(1, p.nx)), Math.max(0, Math.min(1, p.ny))];
    draw();
    return;
  }
  if (dragging.type === "point" && space === "camera") {
    const track = project.tracks.find((t) => t.id === dragging.id);
    if (track) moveGround(track, dragging.index, p.nx, p.ny);
    draw();
  }
}

function onPointerUp() {
  if (!dragging) return;
  dragging = null;
  markDirty();
}

function step(dir) {
  video.pause();
  const fps = project.video.fps || 30;
  const max = Math.max(0, (project.video.frameCount || Math.round(video.duration * fps)) - 1);
  frameIndex = Math.max(0, Math.min(max, frameIndex + dir));
  video.currentTime = frameIndex / fps;
}

function togglePlay() {
  if (video.paused) video.play();
  else video.pause();
}

function applyStyleControls() {
  const style = project.style;
  ["showStops", "showLongStops", "showArrows", "showIds", "showTimes", "showUncertain", "showBrief", "showReference", "cropToPaths", "interpretive", "speedWeight", "paper", "cropMarks", "embedPlan"].forEach((key) => {
    const el = $(key);
    if (el) el.checked = !!style[key];
  });
  $("smoothing").value = style.smoothing;
  $("opacity").value = style.opacity;
  $("weight").value = style.weight;
  $("separate").value = style.separate;
  $("minDwell").value = style.minDwellSec;
  $("longDwell").value = style.longDwellSec;
  $("colorMode").value = style.colorMode;
  $("smoothingOut").textContent = style.smoothing;
  $("opacityOut").textContent = Number(style.opacity).toFixed(2);
  $("weightOut").textContent = Number(style.weight).toFixed(2);
  $("separateOut").textContent = style.separate;
  $("conf").value = "0.25";
  $("confOut").textContent = "0.25";
  $("realMinutes").value = String(Math.round((project.video.realDurationSec || 3600) / 60));
}

function readStyle() {
  const style = project.style;
  ["showStops", "showLongStops", "showArrows", "showIds", "showTimes", "showUncertain", "showBrief", "showReference", "cropToPaths", "interpretive", "speedWeight", "paper", "cropMarks", "embedPlan"].forEach((key) => {
    const el = $(key);
    if (el) style[key] = el.checked;
  });
  style.smoothing = Number($("smoothing").value);
  style.opacity = Number($("opacity").value);
  style.weight = Number($("weight").value);
  style.separate = Number($("separate").value);
  style.minDwellSec = Number($("minDwell").value) || 20;
  style.longDwellSec = Number($("longDwell").value) || 180;
  style.colorMode = $("colorMode").value;
  project.video.realDurationSec = (Number($("realMinutes").value) || 60) * 60;
  $("smoothingOut").textContent = style.smoothing;
  $("opacityOut").textContent = style.opacity.toFixed(2);
  $("weightOut").textContent = style.weight.toFixed(2);
  $("separateOut").textContent = style.separate;
  $("confOut").textContent = Number($("conf").value).toFixed(2);
}

function download(filename, text, mime) {
  const blob = new Blob([text], { type: mime || "image/svg+xml" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function embeddedPlan() {
  if (!project.style.embedPlan || posterSpace !== "plan" || !planImage.naturalWidth) return null;
  const max = 1800;
  const scale = Math.min(1, max / Math.max(planImage.naturalWidth, planImage.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(planImage.naturalWidth * scale);
  c.height = Math.round(planImage.naturalHeight * scale);
  c.getContext("2d").drawImage(planImage, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.82);
}

function exportOne() {
  const which = posterFocus === "sheet" ? "hour" : posterFocus;
  const href = embeddedPlan();
  download(posterFilename(which, project.video), buildPoster(viewState(), which, href));
}

async function exportAll() {
  const href = embeddedPlan();
  const items = [0, 1, 2, 3, "hour"];
  for (const which of items) {
    download(posterFilename(which, project.video), buildPoster(viewState(), which, href));
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
}

function reloadVideo() {
  const source = (project.video && project.video.source) || "timelapse.mov";
  const file = source === "timelapse.mov" ? "timelapse.mov" : source.split("/").pop();
  let triedFile = false;
  video.onerror = () => {
    if (triedFile) return;
    triedFile = true;
    video.src = sitePath(file);
    video.load();
  };
  video.src = sitePath(`api/video?v=${Date.now()}`);
  video.load();
}

function loadReference() {
  if (!project.calibration.reference) {
    planImage.removeAttribute("src");
    return;
  }
  planImage.onload = () => refresh();
  planImage.src = sitePath(`api/reference?v=${Date.now()}`);
}

async function poll() {
  const res = await fetch(sitePath("api/progress"));
  const progress = await res.json();
  const bar = $("progress");
  if (progress.running || (progress.fraction > 0 && progress.fraction < 1)) bar.hidden = false;
  $("progressFill").style.width = `${Math.round((progress.fraction || 0) * 100)}%`;
  const eta = progress.running && progress.fraction > 0.02 ? "" : "";
  $("progressText").textContent = progress.error
    ? progress.error
    : `${progress.message || "Reading"}${progress.vehicles ? ` · ${progress.vehicles} paths so far` : ""}${eta}`;
  if (progress.running) {
    pollTimer = setTimeout(poll, 400);
    return;
  }
  clearTimeout(pollTimer);
  if (progress.fraction >= 1 && !progress.error) {
    const fresh = await fetch(sitePath("api/project"));
    const style = project.style;
    const minutes = project.video.realDurationSec;
    hydrate(await fresh.json());
    project.style = style;
    project.video.realDurationSec = minutes;
    bar.hidden = true;
    view = "tracking";
    mode = "correct";
    refresh();
    setStatus("Saved");
  }
}

async function analyze() {
  const automatic = project.tracks.some((t) => !t.manual);
  if (automatic && !confirm("Reading again replaces the tracked paths, including corrections to them. Paths you traced by hand are kept.")) return;
  readStyle();
  await save();
  $("progress").hidden = false;
  $("progressText").textContent = "Opening the footage";
  const res = await fetch(sitePath("api/analyze"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      roi: project.roi,
      conf: Number($("conf").value),
      realDurationSec: project.video.realDurationSec,
    }),
  });
  if (!res.ok) {
    $("progressText").textContent = "Could not start.";
    return;
  }
  poll();
}

function bind() {
  document.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      mode = btn.dataset.mode;
      forceMedia = mode !== "compose";
      if (mode === "observe") view = view === "artwork" ? "footage" : view;
      if (mode === "correct" && view === "footage") view = "tracking";
      if (mode === "correct") tool = "select";
      refresh();
    });
  });
  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      view = btn.dataset.view;
      if (mode === "compose") forceMedia = true;
      refresh();
    });
  });
  document.querySelectorAll("[data-space]").forEach((btn) => {
    btn.addEventListener("click", () => {
      space = btn.dataset.space;
      if (mode === "compose") forceMedia = true;
      refresh();
    });
  });
  document.querySelectorAll("[data-tool]").forEach((btn) => {
    btn.addEventListener("click", () => {
      tool = btn.dataset.tool;
      updateChrome();
    });
  });
  $("backToPosters").addEventListener("click", () => {
    forceMedia = false;
    arm = null;
    refresh();
  });
  $("saveBtn").addEventListener("click", save);
  $("playBtn").addEventListener("click", togglePlay);
  $("prevBtn").addEventListener("click", () => step(-1));
  $("nextBtn").addEventListener("click", () => step(1));
  $("scrub").addEventListener("input", () => {
    if (!video.duration) return;
    video.currentTime = (Number($("scrub").value) / 1000) * video.duration;
  });
  $("analyzeBtn").addEventListener("click", analyze);
  $("cancelBtn").addEventListener("click", () => fetch(sitePath("api/cancel"), { method: "POST" }));
  $("uploadBtn").addEventListener("click", () => $("uploadInput").click());
  $("uploadInput").addEventListener("change", async () => {
    const file = $("uploadInput").files[0];
    if (!file) return;
    const body = new FormData();
    body.append("file", file);
    const res = await fetch(sitePath("api/upload"), { method: "POST", body });
    if (!res.ok) {
      setStatus("Not saved");
      return;
    }
    hydrate(await res.json());
    applyStyleControls();
    reloadVideo();
    refresh();
  });
  $("originalBtn").addEventListener("click", async () => {
    const res = await fetch(sitePath("api/use-original"), { method: "POST" });
    hydrate(await res.json());
    applyStyleControls();
    reloadVideo();
    refresh();
  });
  $("undoBtn").addEventListener("click", undo);
  $("redoBtn").addEventListener("click", redo);
  $("newPathBtn").addEventListener("click", () => {
    tool = "trace";
    newTrace = true;
    mode = "correct";
    view = "tracking";
    space = "camera";
    forceMedia = true;
    updateChrome();
  });
  $("mergeBtn").addEventListener("click", () => {
    if (!selectedId || !mergeId) return;
    pushUndo();
    const result = mergeTracks(project.tracks, selectedId, mergeId);
    project.tracks = result.tracks;
    selectedId = result.selectedId;
    mergeId = null;
    selectedPoint = null;
    markDirty();
  });
  $("splitBtn").addEventListener("click", () => {
    if (!selectedPoint) return;
    pushUndo();
    const result = splitTrack(project.tracks, selectedPoint.id, selectedPoint.index);
    project.tracks = result.tracks;
    selectedId = result.selectedId || selectedId;
    selectedPoint = null;
    markDirty();
  });
  $("breakBtn").addEventListener("click", () => {
    if (!selectedPoint || selectedPoint.index === 0) return;
    pushUndo();
    const track = project.tracks.find((t) => t.id === selectedPoint.id);
    track.points[selectedPoint.index].gapBefore = true;
    markDirty();
  });
  $("deletePointBtn").addEventListener("click", () => {
    if (!selectedPoint) return;
    pushUndo();
    project.tracks = deletePoint(project.tracks, selectedPoint.id, selectedPoint.index);
    selectedPoint = null;
    if (!project.tracks.some((t) => t.id === selectedId)) selectedId = null;
    markDirty();
  });
  $("deletePathBtn").addEventListener("click", () => {
    if (!selectedId) return;
    pushUndo();
    project.tracks = project.tracks.filter((t) => t.id !== selectedId);
    selectedId = null;
    selectedPoint = null;
    mergeId = null;
    markDirty();
  });
  $("keepBtn").addEventListener("click", () => {
    const track = project.tracks.find((t) => t.id === selectedId);
    if (!track) return;
    pushUndo();
    track.suppressed = false;
    markDirty();
  });
  $("hideBtn").addEventListener("click", () => {
    const track = project.tracks.find((t) => t.id === selectedId);
    if (!track) return;
    pushUndo();
    track.hidden = !track.hidden;
    markDirty();
  });
  $("classSelect").addEventListener("change", () => {
    const track = project.tracks.find((t) => t.id === selectedId);
    if (!track) return;
    pushUndo();
    track.cls = $("classSelect").value;
    markDirty();
  });
  $("trackList").addEventListener("click", (event) => {
    const row = event.target.closest("[data-id]");
    if (!row) return;
    const id = Number(row.dataset.id);
    if (event.shiftKey && selectedId && selectedId !== id) mergeId = id;
    else {
      selectedId = id;
      mergeId = null;
      selectedPoint = null;
    }
    const track = project.tracks.find((t) => t.id === id);
    if (track && track.points[0] && !event.shiftKey) {
      frameIndex = track.points[0].frame;
      video.currentTime = track.points[0].time;
      view = "tracking";
      space = "camera";
      forceMedia = true;
    }
    refresh();
  });
  $("showBrief").addEventListener("change", () => {
    readStyle();
    markDirty();
  });
  ["smoothing", "opacity", "weight", "separate", "minDwell", "longDwell", "colorMode", "realMinutes", "conf"].forEach((id) => {
    $(id).addEventListener("input", () => {
      readStyle();
      setStatus("Unsaved");
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => save(), 900);
      draw();
      if (mode === "compose" && !forceMedia) renderPosters();
      else renderNotes();
    });
  });
  ["showStops", "showLongStops", "showArrows", "showIds", "showTimes", "showUncertain", "showReference", "cropToPaths", "interpretive", "speedWeight", "paper", "cropMarks", "embedPlan"].forEach((id) => {
    $(id).addEventListener("change", () => {
      readStyle();
      markDirty();
    });
  });
  document.querySelectorAll("[data-poster]").forEach((btn) => {
    btn.addEventListener("click", () => {
      posterFocus = btn.dataset.poster === "hour" || btn.dataset.poster === "sheet" ? btn.dataset.poster : Number(btn.dataset.poster);
      forceMedia = false;
      mode = "compose";
      refresh();
    });
  });
  document.querySelectorAll("[data-poster-space]").forEach((btn) => {
    btn.addEventListener("click", () => {
      posterSpace = btn.dataset.posterSpace;
      refresh();
    });
  });
  $("calList").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-arm]");
    if (!btn) return;
    arm = { space: btn.dataset.arm, index: Number(btn.dataset.index) };
    space = arm.space;
    forceMedia = true;
    mode = "compose";
    view = "footage";
    refresh();
  });
  $("addPairBtn").addEventListener("click", () => {
    if (project.calibration.camera.length >= 8) return;
    pushUndo();
    project.calibration.camera.push(null);
    project.calibration.plan.push(null);
    markDirty();
  });
  $("clearCalBtn").addEventListener("click", () => {
    pushUndo();
    project.calibration.camera = [null, null, null, null];
    project.calibration.plan = [null, null, null, null];
    arm = null;
    markDirty();
  });
  $("refBtn").addEventListener("click", () => $("refInput").click());
  $("refInput").addEventListener("change", async () => {
    const file = $("refInput").files[0];
    if (!file) return;
    const body = new FormData();
    body.append("file", file);
    const res = await fetch(sitePath("api/reference"), { method: "POST", body });
    if (!res.ok) return;
    const data = await res.json();
    project.calibration.reference = data.name;
    loadReference();
    markDirty();
  });
  $("clearRefBtn").addEventListener("click", async () => {
    await fetch(sitePath("api/reference"), { method: "DELETE" });
    project.calibration.reference = null;
    planImage.removeAttribute("src");
    markDirty();
  });
  $("exportOne").addEventListener("click", exportOne);
  $("exportAll").addEventListener("click", exportAll);
  $("exportJson").addEventListener("click", () => {
    download("in-passing-record.json", JSON.stringify(project, null, 2), "application/json");
  });
  $("posterSheet").addEventListener("click", (event) => {
    const card = event.target.closest("[data-focus]");
    if (!card || posterFocus !== "sheet") return;
    const value = card.dataset.focus;
    posterFocus = value === "hour" ? "hour" : Number(value);
    renderPosters();
  });
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("contextmenu", (event) => {
    if (mode !== "observe" || space !== "camera") return;
    event.preventDefault();
    const p = eventPoint(event);
    const hit = hitRoi(p.nx, p.ny);
    if (hit >= 0 && project.roi.length > 3) {
      pushUndo();
      project.roi.splice(hit, 1);
      roiIndex = -1;
      markDirty();
    }
  });
  video.addEventListener("loadedmetadata", () => {
    if (project && video.videoWidth) {
      project.video.width = video.videoWidth;
      project.video.height = video.videoHeight;
      if (!project.video.durationSec) project.video.durationSec = video.duration;
    }
    refresh();
  });
  video.addEventListener("play", () => {
    $("playBtn").textContent = "Pause";
    const loop = () => {
      draw();
      if (!video.paused) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  video.addEventListener("pause", () => {
    $("playBtn").textContent = "Play";
    draw();
  });
  video.addEventListener("seeked", draw);
  window.addEventListener("resize", draw);
  document.addEventListener("keydown", (event) => {
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (event.key === " ") {
      event.preventDefault();
      togglePlay();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      step(event.shiftKey ? Math.round(project.video.fps || 30) : 1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      step(event.shiftKey ? -Math.round(project.video.fps || 30) : -1);
    } else if ((event.key === "z" || event.key === "Z") && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    } else if ((event.key === "Backspace" || event.key === "Delete") && selectedPoint) {
      event.preventDefault();
      $("deletePointBtn").click();
    }
  });
}

async function init() {
  const geometryError = selfTestGeometry();
  if (geometryError) console.error(geometryError);
  bind();
  let res = await fetch(sitePath("api/project"));
  if (!res.ok) res = await fetch(sitePath("data/project.json"));
  if (!res.ok) {
    $("countNote").textContent = "The studio server is not answering.";
    return;
  }
  hydrate(await res.json());
  applyStyleControls();
  reloadVideo();
  loadReference();
  refresh();
  const progress = await fetch(sitePath("api/progress"));
  if (!progress.ok) return;
  const body = await progress.json();
  if (body.running) poll();
}

init();
