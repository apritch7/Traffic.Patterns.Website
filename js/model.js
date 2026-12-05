import { distanceToEdges, pointInPolygon, applyH } from "./geometry.js";

export const CLASS_LABEL = {
  car: "Car",
  truck: "Truck",
  motorcycle: "Motorcycle",
  bus: "Bus",
};

export function realSeconds(videoTime, video) {
  if (!video.durationSec) return 0;
  return (videoTime / video.durationSec) * video.realDurationSec;
}

export function formatClock(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function quarterOf(videoTime, video) {
  const r = realSeconds(videoTime, video);
  const q = Math.min(3, Math.floor((r / video.realDurationSec) * 4));
  return q;
}

export function spanLabel(which, video) {
  const total = video.realDurationSec;
  if (which === "hour") return `${formatClock(0)}–${formatClock(total)}`;
  const a = (total / 4) * which;
  const b = (total / 4) * (which + 1);
  return `${formatClock(a)}–${formatClock(b)}`;
}

export function spanTitle(which) {
  if (which === "hour") return "The hour";
  return ["First quarter", "Second quarter", "Third quarter", "Fourth quarter"][which];
}

function pointInSpan(p, which, video) {
  if (which === "hour") return true;
  const r = realSeconds(p.time, video);
  const a = (video.realDurationSec / 4) * which;
  const b = (video.realDurationSec / 4) * (which + 1);
  if (which === 3) return r >= a && r <= b + 0.001;
  return r >= a && r < b;
}

export function edgeKind(point, roi, video) {
  if (!roi || roi.length < 3) {
    const dx = Math.min(point.x, 1 - point.x) * video.width;
    const dy = Math.min(point.y, 1 - point.y) * video.height;
    return Math.min(dx, dy) < 24 ? "boundary" : "interior";
  }
  const poly = roi.map((p) => [p[0] * video.width, p[1] * video.height]);
  const d = distanceToEdges(point.x * video.width, point.y * video.height, poly);
  return d < 28 ? "boundary" : "interior";
}

export function classifyStops(track, video, style) {
  const pts = track.points;
  const n = pts.length;
  const still = new Array(n).fill(false);
  const w = video.width;
  const h = video.height;
  for (let i = 0; i < n; i++) {
    const neighbors = [];
    if (i > 0) neighbors.push(i - 1);
    if (i < n - 1) neighbors.push(i + 1);
    if (!neighbors.length) continue;
    let slow = 0;
    for (const j of neighbors) {
      const dt = Math.max(1, Math.abs(pts[j].frame - pts[i].frame));
      const dist = Math.hypot((pts[i].x - pts[j].x) * w, (pts[i].y - pts[j].y) * h);
      if (dist / dt < 14) slow++;
    }
    still[i] = slow === neighbors.length;
  }
  for (let i = 1; i < n - 1; i++) {
    if (!still[i] && still[i - 1] && still[i + 1]) {
      const dist = Math.hypot((pts[i].x - pts[i - 1].x) * w, (pts[i].y - pts[i - 1].y) * h);
      if (dist < 20) still[i] = true;
    }
  }
  const isStop = new Array(n).fill(false);
  const stops = [];
  let s = -1;
  for (let i = 0; i <= n; i++) {
    if (i < n && still[i]) {
      if (s < 0) s = i;
    } else if (s >= 0) {
      const a = s;
      const b = i - 1;
      s = -1;
      const dwell = Math.max(0, realSeconds(pts[b].time, video) - realSeconds(pts[a].time, video));
      if (b === a || dwell < style.minDwellSec) continue;
      const xs = [];
      const ys = [];
      let uncertain = false;
      for (let k = a; k <= b; k++) {
        xs.push(pts[k].x);
        ys.push(pts[k].y);
        isStop[k] = true;
        if (k > a && pts[k].gapBefore) uncertain = true;
      }
      xs.sort((p, q) => p - q);
      ys.sort((p, q) => p - q);
      const mid = Math.floor(xs.length / 2);
      stops.push({
        x: xs[mid],
        y: ys[mid],
        dwell,
        long: dwell >= style.longDwellSec,
        uncertain,
        startTime: pts[a].time,
        endTime: pts[b].time,
        a,
        b,
      });
    }
  }
  return { isStop, stops };
}

function stopCovering(stops, index) {
  return stops.find((s) => index >= s.a && index <= s.b) || null;
}

export function smoothPoints(pts, amount) {
  const radius = amount | 0;
  if (!radius || pts.length < 3) return pts;
  return pts.map((p, i) => {
    let x = 0;
    let y = 0;
    let wsum = 0;
    for (let j = -radius; j <= radius; j++) {
      const k = Math.min(pts.length - 1, Math.max(0, i + j));
      const w = radius - Math.abs(j) + 1;
      x += pts[k].x * w;
      y += pts[k].y * w;
      wsum += w;
    }
    return { ...p, x: x / wsum, y: y / wsum };
  });
}

/**
 * Display geometry in normalized camera space.
 * Stationary runs become dots. Missing frames stay as gap endpoints, never as invented samples.
 */
export function displayGeometry(track, video, style) {
  const pts = track.points;
  if (!pts.length) return null;
  const { isStop, stops } = classifyStops(track, video, style);
  const lines = [];
  const gaps = [];
  let current = [];
  const useStops = style.showStops;

  function closeLine() {
    if (current.length) lines.push(current);
    current = [];
  }

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.gapBefore && (current.length || (useStops && i > 0))) {
      const prev = current.length
        ? current[current.length - 1]
        : useStops && isStop[i - 1]
          ? { x: stopCovering(stops, i - 1).x, y: stopCovering(stops, i - 1).y, time: pts[i - 1].time }
          : pts[i - 1];
      closeLine();
      if (prev) gaps.push([prev, p]);
    }
    if (useStops && isStop[i]) {
      if (current.length) {
        const st = stopCovering(stops, i);
        current.push({ x: st.x, y: st.y, time: p.time, anchor: true });
        closeLine();
      }
      continue;
    }
    if (useStops && i > 0 && isStop[i - 1] && !p.gapBefore) {
      const st = stopCovering(stops, i - 1);
      if (st) current.push({ x: st.x, y: st.y, time: pts[i - 1].time, anchor: true });
    }
    current.push(p);
  }
  closeLine();

  const smoothLines = lines
    .map((line) => smoothPoints(line, style.smoothing))
    .filter((line) => line.length >= 2);

  const first = pts[0];
  const last = pts[pts.length - 1];
  const dwell = stops.reduce((sum, s) => sum + (s.uncertain ? 0 : s.dwell), 0);
  return {
    lines: smoothLines,
    gaps,
    stops: useStops ? stops : [],
    first,
    last,
    entry: edgeKind(first, video.roi || null, video),
    exit: edgeKind(last, video.roi || null, video),
    dwell,
    uncertainDwell: stops.some((s) => s.uncertain),
  };
}

export function trackVisible(track, style) {
  if (track.hidden) return false;
  if (track.suppressed && !style.showBrief) return false;
  return true;
}

function projectNormalized(p, space, cal, video) {
  if (space !== "plan") return { x: p.x, y: p.y, outside: false };
  if (!cal || !cal.ok) return null;
  if (!pointInPolygon(p.x, p.y, cal.cameraPoly)) return { x: p.x, y: p.y, outside: true };
  const xy = applyH(cal.H, p.x * video.width, p.y * video.height);
  if (!xy) return { outside: true };
  const nx = xy[0] / cal.planW;
  const ny = xy[1] / cal.planH;
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return { outside: true };
  if (nx < -0.02 || ny < -0.02 || nx > 1.02 || ny > 1.02) return { outside: true };
  if (!pointInPolygon(nx, ny, cal.planPoly)) return { outside: true };
  return { x: nx, y: ny, outside: false };
}

export function artworkFor(track, video, style, space, cal, which) {
  if (!trackVisible(track, style)) return null;
  const geo = displayGeometry(track, { ...video, roi: video.roi }, style);
  if (!geo) return null;
  const mapList = (list) => {
    const out = [];
    let chunk = [];
    list.forEach((p) => {
      if (!pointInSpan(p, which, video) && !p.anchor) {
        if (chunk.length) {
          out.push(chunk);
          chunk = [];
        }
        return;
      }
      const m = projectNormalized(p, space, cal, video);
      if (!m || m.outside) {
        if (chunk.length) {
          out.push(chunk);
          chunk = [];
        }
        return;
      }
      chunk.push({ ...p, x: m.x, y: m.y });
    });
    if (chunk.length) out.push(chunk);
    return out.filter((c) => c.length >= 2);
  };

  let lines = [];
  geo.lines.forEach((line) => {
    lines = lines.concat(mapList(line));
  });

  const gaps = [];
  if (style.showUncertain) {
    geo.gaps.forEach(([a, b]) => {
      const ma = projectNormalized(a, space, cal, video);
      const mb = projectNormalized(b, space, cal, video);
      if (!ma || !mb || ma.outside || mb.outside) return;
      if (!pointInSpan(a, which, video) || !pointInSpan(b, which, video)) return;
      gaps.push([
        { ...a, x: ma.x, y: ma.y },
        { ...b, x: mb.x, y: mb.y },
      ]);
    });
  }

  const stops = [];
  geo.stops.forEach((s) => {
    const midTime = (s.startTime + s.endTime) / 2;
    if (!pointInSpan({ time: midTime }, which, video)) return;
    const m = projectNormalized(s, space, cal, video);
    if (!m || m.outside) return;
    stops.push({ ...s, x: m.x, y: m.y });
  });

  const firstIn = track.points.find((p) => pointInSpan(p, which, video));
  const lastIn = [...track.points].reverse().find((p) => pointInSpan(p, which, video));
  let labelPoints = [];
  if (firstIn) {
    const m = projectNormalized(firstIn, space, cal, video);
    if (m && !m.outside) labelPoints.push({ ...firstIn, x: m.x, y: m.y, kind: "arrive" });
  }
  if (lastIn && lastIn !== firstIn) {
    const m = projectNormalized(lastIn, space, cal, video);
    if (m && !m.outside) labelPoints.push({ ...lastIn, x: m.x, y: m.y, kind: "leave" });
  }

  if (!lines.length && !stops.length && !gaps.length) return null;
  return {
    id: track.id,
    cls: track.cls,
    lines,
    gaps,
    stops,
    labels: labelPoints,
    entry: geo.entry,
    exit: geo.exit,
  };
}

export function summarize(track, video, style) {
  if (!track.points.length) {
    return { arrival: "—", departure: "—", dwell: 0, entry: "interior", exit: "interior", stops: 0 };
  }
  const geo = displayGeometry(track, video, { ...style, showStops: true });
  return {
    arrival: formatClock(realSeconds(geo.first.time, video)),
    departure: formatClock(realSeconds(geo.last.time, video)),
    dwell: geo.dwell,
    entry: geo.entry,
    exit: geo.exit,
    stops: geo.stops.length,
    uncertain: geo.gaps.length > 0 || geo.uncertainDwell,
  };
}

export function nextTrackId(tracks) {
  return tracks.reduce((m, t) => Math.max(m, t.id), 0) + 1;
}

export function mergeTracks(tracks, idA, idB) {
  const a = tracks.find((t) => t.id === idA);
  const b = tracks.find((t) => t.id === idB);
  if (!a || !b || a === b) return { tracks, message: "Select two different paths." };
  const combined = a.points.concat(b.points).sort((p, q) => p.frame - q.frame || q.conf - p.conf);
  const points = [];
  let dropped = 0;
  combined.forEach((p) => {
    const prev = points[points.length - 1];
    if (prev && prev.frame === p.frame) {
      dropped++;
      if ((p.conf || 0) > (prev.conf || 0)) points[points.length - 1] = { ...p, gapBefore: prev.gapBefore };
      return;
    }
    const copy = { ...p };
    if (prev && copy.frame - prev.frame > 1) copy.gapBefore = true;
    points.push(copy);
  });
  if (points[0]) points[0].gapBefore = false;
  const cls = a.points.length >= b.points.length ? a.cls : b.cls;
  const merged = {
    ...a,
    cls,
    points,
    manual: a.manual || b.manual,
    suppressed: false,
    hidden: false,
  };
  const next = tracks.filter((t) => t.id !== idA && t.id !== idB).concat(merged);
  next.sort((p, q) => p.points[0].frame - q.points[0].frame);
  const message = dropped
    ? "Merged. Where both were marked on the same frame, the clearer point was kept. Unseen stretches stay dashed."
    : "Merged. Unseen stretches stay dashed.";
  return { tracks: next, selectedId: a.id, message };
}

export function splitTrack(tracks, id, index) {
  const track = tracks.find((t) => t.id === id);
  if (!track) return { tracks, message: "Select a path to split." };
  if (index <= 0 || index >= track.points.length) {
    return { tracks, message: "Choose a point in the middle of the path." };
  }
  const nid = nextTrackId(tracks);
  const left = { ...track, points: track.points.slice(0, index).map((p) => ({ ...p })) };
  const rightPoints = track.points.slice(index).map((p) => ({ ...p }));
  rightPoints[0] = { ...rightPoints[0], gapBefore: false };
  const right = {
    ...track,
    id: nid,
    points: rightPoints,
    manual: track.manual,
    suppressed: false,
  };
  const next = tracks.filter((t) => t.id !== id).concat(left, right);
  return { tracks: next, selectedId: nid, message: `Split into ${track.id} and ${nid}.` };
}

export function deletePoint(tracks, id, index) {
  const next = tracks.map((t) => {
    if (t.id !== id) return t;
    const points = t.points.filter((_, i) => i !== index).map((p) => ({ ...p }));
    if (points[0]) points[0].gapBefore = false;
    return { ...t, points };
  }).filter((t) => t.points.length);
  return next;
}
