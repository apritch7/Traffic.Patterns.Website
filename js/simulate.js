import { STATION } from "./poster.js";

/**
 * Behavioral routes for the exhibition.
 * Arrival times and stop lengths follow the recorded hour.
 * The footage shows the front driveway only, so the back pumps are simulated.
 * The measured tracks are not drawn.
 */
export const PRESETS = {
  minimal: {
    preset: "minimal",
    count: 28,
    density: 0.45,
    softness: 0.84,
    variation: 0.26,
    weight: 0.85,
    opacity: 0.42,
    distribution: 0.7,
    sideEntries: 0.2,
  },
  organic: {
    preset: "organic",
    count: 65,
    density: 0.78,
    softness: 0.72,
    variation: 0.46,
    weight: 0.95,
    opacity: 0.5,
    distribution: 0.88,
    sideEntries: 0.34,
  },
  dense: {
    preset: "dense",
    count: 74,
    density: 0.92,
    softness: 0.64,
    variation: 0.58,
    weight: 0.82,
    opacity: 0.4,
    distribution: 0.96,
    sideEntries: 0.42,
  },
};

export const DEFAULT_SIM = {
  ...PRESETS.organic,
  seed: 48217,
  lanes: { left: 0.068, center: 0.545, right: 0.875 },
  label:
    "A behavioral simulation informed by the recorded hour. Arrivals, pauses, and the front driveway follow the footage. The measured tracks are kept separately and are not drawn on the poster.",
};

const CELL = 0.008;
const GRID = Math.round(1 / CELL);
const PAD = 0.013;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function grow(rect, pad) {
  return { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 };
}

const SOLIDS = [grow(STATION.canopy, PAD), grow(STATION.store, PAD), ...STATION.pumps.map((pump) => grow(pump, PAD))];

function inside(point, rect) {
  return point[0] > rect.x && point[0] < rect.x + rect.w && point[1] > rect.y && point[1] < rect.y + rect.h;
}

function orient(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function segHit(a, b, c, d) {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

function hitsRect(a, b, rect) {
  if (inside(a, rect) || inside(b, rect)) return true;
  const corners = [
    [rect.x, rect.y],
    [rect.x + rect.w, rect.y],
    [rect.x + rect.w, rect.y + rect.h],
    [rect.x, rect.y + rect.h],
  ];
  for (let i = 0; i < 4; i++) {
    if (segHit(a, b, corners[i], corners[(i + 1) % 4])) return true;
  }
  return false;
}

function hitsSolid(points) {
  for (let i = 0; i < points.length; i++) {
    if (SOLIDS.some((rect) => inside(points[i], rect))) return true;
  }
  for (let i = 1; i < points.length; i++) {
    if (SOLIDS.some((rect) => hitsRect(points[i - 1], points[i], rect))) return true;
  }
  return false;
}

function blockedPoint(point) {
  if (point[0] < -0.001 || point[1] < -0.001 || point[0] > 1.001 || point[1] > 1.001) return true;
  return SOLIDS.some((rect) => inside(point, rect));
}

const GRID_BLOCKED = new Uint8Array((GRID + 1) * (GRID + 1));
for (let iy = 0; iy <= GRID; iy++) {
  for (let ix = 0; ix <= GRID; ix++) {
    if (blockedPoint([ix * CELL, iy * CELL])) GRID_BLOCKED[ix + iy * (GRID + 1)] = 1;
  }
}

function cellIndex(ix, iy) {
  return ix + iy * (GRID + 1);
}

function cellBlocked(ix, iy) {
  if (ix < 0 || iy < 0 || ix > GRID || iy > GRID) return true;
  return GRID_BLOCKED[cellIndex(ix, iy)] === 1;
}

function toCell(point) {
  return [clamp(Math.round(point[0] / CELL), 0, GRID), clamp(Math.round(point[1] / CELL), 0, GRID)];
}

function nearestFree(point) {
  const [sx, sy] = toCell(point);
  if (!cellBlocked(sx, sy)) return [sx, sy];
  for (let radius = 1; radius <= 8; radius++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const ix = sx + dx;
        const iy = sy + dy;
        if (!cellBlocked(ix, iy)) return [ix, iy];
      }
    }
  }
  return null;
}

function los(a, b) {
  const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const steps = Math.max(1, Math.ceil(dist / (CELL * 0.45)));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (blockedPoint([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return false;
  }
  return !SOLIDS.some((rect) => hitsRect(a, b, rect));
}

function noise(ix, iy, salt) {
  let n = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(salt, 1442695041)) >>> 0;
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return (n >>> 0) / 4294967296;
}

function astar(start, goal, salt, amplitude, reserved) {
  const source = nearestFree(start);
  const target = nearestFree(goal);
  if (!source || !target) return null;
  const width = GRID + 1;
  const startId = cellIndex(source[0], source[1]);
  const goalId = cellIndex(target[0], target[1]);
  const gScore = new Float64Array(width * width);
  gScore.fill(Infinity);
  gScore[startId] = 0;
  const parent = new Int32Array(width * width);
  parent.fill(-1);
  const gx = target[0];
  const gy = target[1];
  const heap = [{ id: startId, g: 0, f: Math.hypot(source[0] - gx, source[1] - gy) * CELL }];
  const dirs = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, Math.SQRT2],
    [1, -1, Math.SQRT2],
    [-1, 1, Math.SQRT2],
    [-1, -1, Math.SQRT2],
  ];
  const push = (entry) => {
    heap.push(entry);
    let i = heap.length - 1;
    while (i > 0) {
      const parentIndex = (i - 1) >> 1;
      if (heap[parentIndex].f <= heap[i].f) break;
      const swap = heap[parentIndex];
      heap[parentIndex] = heap[i];
      heap[i] = swap;
      i = parentIndex;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length && last) {
      heap[0] = last;
      let i = 0;
      while (true) {
        const left = i * 2 + 1;
        const right = left + 1;
        let best = i;
        if (left < heap.length && heap[left].f < heap[best].f) best = left;
        if (right < heap.length && heap[right].f < heap[best].f) best = right;
        if (best === i) break;
        const swap = heap[best];
        heap[best] = heap[i];
        heap[i] = swap;
        i = best;
      }
    }
    return top;
  };
  let expansions = 0;
  while (heap.length && expansions < 18000) {
    const currentEntry = pop();
    const current = currentEntry.id;
    if (currentEntry.g !== gScore[current]) continue;
    if (current === goalId) break;
    expansions += 1;
    const ix = current % width;
    const iy = (current - ix) / width;
    for (const [dx, dy, step] of dirs) {
      const nx = ix + dx;
      const ny = iy + dy;
      if (cellBlocked(nx, ny)) continue;
      if (dx !== 0 && dy !== 0 && (cellBlocked(ix + dx, iy) || cellBlocked(ix, iy + dy))) continue;
      const point = [nx * CELL, ny * CELL];
      if (reserved && reserved(point)) continue;
      const next = cellIndex(nx, ny);
      const wobble = 1 + amplitude * (noise(nx, ny, salt) - 0.5);
      const heuristic = Math.hypot(nx - gx, ny - gy) * CELL;
      const tentative = gScore[current] + step * CELL * wobble;
      if (tentative >= gScore[next]) continue;
      gScore[next] = tentative;
      parent[next] = current;
      push({ id: next, g: tentative, f: tentative + heuristic });
    }
  }
  if (!Number.isFinite(gScore[goalId])) return null;
  const cells = [];
  let cursor = goalId;
  while (cursor !== -1) {
    const ix = cursor % width;
    const iy = (cursor - ix) / width;
    cells.push([ix * CELL, iy * CELL]);
    if (cursor === startId) break;
    cursor = parent[cursor];
  }
  cells.reverse();
  return stringPull(anchorEnds(cells, start, goal));
}

function anchorEnds(points, start, goal) {
  const out = points.map((point) => point.slice());
  if (!out.length) return [start.slice(), goal.slice()];
  if (los(start, out[0]) || Math.hypot(start[0] - out[0][0], start[1] - out[0][1]) < CELL * 1.5) out[0] = start.slice();
  else out.unshift(start.slice());
  const last = out[out.length - 1];
  if (los(last, goal) || Math.hypot(goal[0] - last[0], goal[1] - last[1]) < CELL * 1.5) out[out.length - 1] = goal.slice();
  else out.push(goal.slice());
  return out;
}

function stringPull(points) {
  if (points.length < 3) return points.map((point) => point.slice());
  const out = [points[0].slice()];
  let cursor = 0;
  while (cursor < points.length - 1) {
    let farthest = cursor + 1;
    for (let i = points.length - 1; i > cursor + 1; i--) {
      if (los(points[cursor], points[i])) {
        farthest = i;
        break;
      }
    }
    out.push(points[farthest].slice());
    cursor = farthest;
  }
  return out;
}

function dedupe(points) {
  const out = [];
  points.forEach((point) => {
    if (!point) return;
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(point[0] - prev[0], point[1] - prev[1]) > 0.006) out.push(point.slice());
  });
  return out;
}

function joinLegs(legs) {
  return dedupe(legs.flat());
}

function cubic(p0, p1, p2, p3, steps) {
  const points = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    points.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return points;
}

function traceLine(from, to) {
  const points = [];
  const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.012));
  for (let step = 1; step <= steps; step++) {
    const t = step / steps;
    points.push([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]);
  }
  return points;
}

function smoothCorners(corners, radius) {
  const points = [corners[0].slice()];
  corners.slice(1).forEach((point) => {
    const prev = points[points.length - 1];
    if (Math.hypot(point[0] - prev[0], point[1] - prev[1]) > 0.008) points.push(point.slice());
  });
  if (points.length < 3) return [points[0], ...traceLine(points[0], points[points.length - 1])];
  const out = [points[0].slice()];
  let cursor = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    const d1 = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]) || 1;
    const d2 = Math.hypot(next[0] - curr[0], next[1] - curr[1]) || 1;
    const reach = Math.min(radius, d1 * 0.42, d2 * 0.42);
    const inX = (curr[0] - prev[0]) / d1;
    const inY = (curr[1] - prev[1]) / d1;
    const outX = (next[0] - curr[0]) / d2;
    const outY = (next[1] - curr[1]) / d2;
    const turn = inX * outX + inY * outY;
    if (turn > 0.92 || reach < 0.008) {
      out.push(...traceLine(cursor, curr));
      cursor = curr;
      continue;
    }
    const start = [curr[0] - inX * reach, curr[1] - inY * reach];
    const end = [curr[0] + outX * reach, curr[1] + outY * reach];
    out.push(...traceLine(cursor, start));
    const c1 = [start[0] + (curr[0] - start[0]) * 0.55, start[1] + (curr[1] - start[1]) * 0.55];
    const c2 = [end[0] + (curr[0] - end[0]) * 0.55, end[1] + (curr[1] - end[1]) * 0.55];
    out.push(...cubic(start, c1, c2, end, 7));
    cursor = end;
  }
  out.push(...traceLine(cursor, points[points.length - 1]));
  return out;
}

function drawnCurve(points) {
  if (!points || points.length < 3) return points ? points.map((point) => point.slice()) : [];
  const samples = [points[0].slice()];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 10, p1[1] + (p2[1] - p0[1]) / 10];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 10, p2[1] - (p3[1] - p1[1]) / 10];
    samples.push(...cubic(p1, c1, c2, p2, 4));
  }
  return samples;
}

function curveClear(points) {
  return points && points.length > 1 && !hitsSolid(points) && !hitsSolid(drawnCurve(points));
}

function densify(points) {
  const out = [points[0].slice()];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1];
    const to = points[i];
    const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.016));
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      out.push([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]);
    }
  }
  return out;
}

function roundPath(corners, softness) {
  const clean = dedupe(corners);
  if (clean.length < 2 || hitsSolid(clean)) return null;
  const base = 0.026 + (softness || 0.7) * 0.04;
  for (const radius of [base, 0.03, 0.02, 0.012]) {
    const line = densify(smoothCorners(clean, radius));
    if (curveClear(line)) return line;
  }
  const plain = densify(clean);
  return curveClear(plain) ? plain : null;
}

function pathLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return total;
}

function onEdge(point) {
  return point[0] <= 0.001 || point[0] >= 0.999 || point[1] <= 0.001 || point[1] >= 0.999;
}

function outsideFrame(point) {
  const frame = STATION.frame;
  return point[0] < frame.x || point[0] > frame.x + frame.w || point[1] < frame.y || point[1] > frame.y + frame.h;
}

function reliableDwells(vehicles) {
  const dwells = [];
  vehicles.forEach((vehicle) => {
    const points = vehicle.points;
    if (!points || points.length < 2) return;
    let best = 0;
    let run = points[0].observedSeconds;
    let anchor = points[0];
    for (let i = 1; i < points.length; i++) {
      const dist = Math.hypot((points[i].x - anchor.x) * 1080, (points[i].y - anchor.y) * 1500);
      if (dist > 36 || points[i].gapBefore) {
        best = Math.max(best, points[i - 1].observedSeconds - run);
        run = points[i].observedSeconds;
        anchor = points[i];
      }
    }
    best = Math.max(best, points[points.length - 1].observedSeconds - run);
    if (best >= 12 && best <= 480) dwells.push(best);
  });
  return dwells;
}

function arrivals(vehicles, count, density, random) {
  const times = vehicles
    .map((vehicle) => vehicle.points?.[0]?.observedSeconds)
    .filter((time) => Number.isFinite(time))
    .sort((a, b) => a - b);
  const chosen = [];
  for (let i = 0; i < count; i++) {
    const u = (i + random() * 0.35) / count;
    const rank = times.length ? times[Math.min(times.length - 1, Math.floor(clamp(u, 0, 0.999) * times.length))] : u * 3600;
    const even = u * 3400;
    const mixed = rank * density + even * (1 - density);
    chosen.push(clamp(mixed + (random() - 0.5) * 40, 8, 3400));
  }
  chosen.sort((a, b) => a - b);
  return chosen;
}

const LEFT_GATES = [
  [0, 0.8],
  [0, 0.87],
  [0, 0.93],
  [0.12, 1],
  [0.2, 1],
];
const RIGHT_GATES = [
  [1, 0.78],
  [1, 0.86],
  [1, 0.92],
  [0.8, 1],
  [0.9, 1],
];
const FRONT_GATES = [
  [0.55, 1],
  [0.48, 1],
  [0.62, 1],
];
const BACK_GATES = [
  [0.86, 0],
  [0.93, 0],
  [1, 0.16],
  [1, 0.24],
];

function pick(list, random) {
  return list[Math.floor(random() * list.length)].slice();
}

function samePoint(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.04;
}

function stallsForPump(pumpIndex) {
  const pump = STATION.pumps[pumpIndex];
  const cy = pump.y + pump.h * 0.5;
  return [
    { id: `${pumpIndex}-west`, pump: pumpIndex, side: "west", x: pump.x - 0.036, y: cy },
    { id: `${pumpIndex}-east`, pump: pumpIndex, side: "east", x: pump.x + pump.w + 0.036, y: cy },
  ];
}

function stallPoints(stall, nudge) {
  const x = stall.x + nudge;
  return {
    before: [x, stall.y + 0.058],
    stop: [x, stall.y],
    after: [x, stall.y - 0.05],
  };
}

function storeSpot(nudge) {
  return {
    before: [0.16 + nudge, 0.78],
    stop: [0.17 + nudge, 0.7],
    after: [0.16 + nudge, 0.9],
  };
}

function overlaps(a0, a1, b0, b1) {
  return a1 > b0 + 0.5 && b1 > a0 + 0.5;
}

function stallBusy(occupancy, id, t0, t1) {
  return occupancy.some((item) => item.id === id && overlaps(item.t0, item.t1, t0, t1));
}

function reserveBody(reservations, a, b, t0, t1) {
  const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const steps = Math.max(1, Math.ceil(dist / 0.02));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    reservations.push({
      x: a[0] + (b[0] - a[0]) * t,
      y: a[1] + (b[1] - a[1]) * t,
      t0,
      t1,
      rad: 0.028,
    });
  }
}

function makeReserved(reservations, t0, t1) {
  const active = reservations.filter((item) => overlaps(item.t0, item.t1, t0, t1));
  if (!active.length) return null;
  return (point) => active.some((item) => Math.hypot(point[0] - item.x, point[1] - item.y) < item.rad);
}

function buildRoads() {
  const xs = [0.05, 0.25, 0.5, 0.6, 0.86];
  const ys = [0.22, 0.325, 0.42, 0.56, 0.69, 0.8, 0.93, 0.975];
  const nodes = [];
  xs.forEach((x) => ys.forEach((y) => {
    const point = [x, y];
    if (!blockedPoint(point)) nodes.push(point);
  }));
  [...LEFT_GATES, ...RIGHT_GATES, ...FRONT_GATES, ...BACK_GATES].forEach((gate) => {
    if (!blockedPoint(gate)) nodes.push(gate.slice());
  });
  const links = nodes.map(() => []);
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const dx = Math.abs(nodes[i][0] - nodes[j][0]);
      const dy = Math.abs(nodes[i][1] - nodes[j][1]);
      if (dx > 0.03 && dy > 0.03) continue;
      if (dx + dy > 0.38 || dx + dy < 0.015) continue;
      if (!los(nodes[i], nodes[j])) continue;
      const weight = Math.hypot(dx, dy);
      links[i].push([j, weight]);
      links[j].push([i, weight]);
    }
  }
  return { nodes, links };
}

const ROADS = buildRoads();

function roadBlocked(a, b, reserved) {
  if (!reserved) return false;
  const steps = 5;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (reserved([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return true;
  }
  return false;
}

function connectPoint(point, nodes, links, reserved) {
  const id = nodes.length;
  nodes.push(point.slice());
  links.push([]);
  for (let index = 0; index < id; index++) {
    const other = nodes[index];
    const dx = Math.abs(other[0] - point[0]);
    const dy = Math.abs(other[1] - point[1]);
    const dist = Math.hypot(dx, dy);
    if (dist < 0.012 || dist > 0.42) continue;
    if (dx > 0.04 && dy > 0.04 && dist > 0.14) continue;
    if (!los(other, point) || roadBlocked(other, point, reserved)) continue;
    links[id].push([index, dist]);
    links[index].push([id, dist]);
  }
  return id;
}

function graphPath(start, goal, salt, amplitude, reserved) {
  const nodes = ROADS.nodes.map((point) => point.slice());
  const links = ROADS.links.map((list) => list.map((pair) => pair.slice()));
  const source = connectPoint(start, nodes, links, reserved);
  const target = connectPoint(goal, nodes, links, reserved);
  const score = new Float64Array(nodes.length);
  score.fill(Infinity);
  score[source] = 0;
  const parent = new Int32Array(nodes.length);
  parent.fill(-1);
  const heap = [{ id: source, g: 0, f: 0 }];
  const push = (entry) => {
    heap.push(entry);
    let i = heap.length - 1;
    while (i > 0) {
      const parentIndex = (i - 1) >> 1;
      if (heap[parentIndex].f <= heap[i].f) break;
      const swap = heap[parentIndex];
      heap[parentIndex] = heap[i];
      heap[i] = swap;
      i = parentIndex;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length && last) {
      heap[0] = last;
      let i = 0;
      while (true) {
        const left = i * 2 + 1;
        const right = left + 1;
        let best = i;
        if (left < heap.length && heap[left].f < heap[best].f) best = left;
        if (right < heap.length && heap[right].f < heap[best].f) best = right;
        if (best === i) break;
        const swap = heap[best];
        heap[best] = heap[i];
        heap[i] = swap;
        i = best;
      }
    }
    return top;
  };
  while (heap.length) {
    const current = pop();
    if (current.g !== score[current.id]) continue;
    if (current.id === target) break;
    links[current.id].forEach(([next, weight]) => {
      const wobble = 1 + amplitude * (noise(current.id, next, salt) - 0.5);
      const tentative = score[current.id] + weight * wobble;
      if (roadBlocked(nodes[current.id], nodes[next], reserved)) return;
      if (tentative >= score[next]) return;
      score[next] = tentative;
      parent[next] = current.id;
      const left = Math.hypot(nodes[next][0] - goal[0], nodes[next][1] - goal[1]);
      push({ id: next, g: tentative, f: tentative + left });
    });
  }
  if (!Number.isFinite(score[target])) return null;
  const path = [];
  let cursor = target;
  while (cursor !== -1) {
    path.push(nodes[cursor].slice());
    if (cursor === source) break;
    cursor = parent[cursor];
  }
  path.reverse();
  return path.length > 1 ? path : null;
}

function routeLeg(start, goal, salt, amplitude, reserved) {
  if (!start || !goal) return null;
  if (los(start, goal) && Math.hypot(goal[0] - start[0], goal[1] - start[1]) < 0.16 && !roadBlocked(start, goal, reserved)) {
    return [start.slice(), goal.slice()];
  }
  return graphPath(start, goal, salt, amplitude, reserved);
}

function reverses(from, path) {
  if (!path || path.length < 2) return false;
  const next = path[Math.min(path.length - 1, 2)];
  const dy = next[1] - from[1];
  const dx = Math.abs(next[0] - from[0]);
  return dy > 0.045 && dx < 0.06;
}

function turnout(from, stall) {
  const away = stall.side === "west" ? -1 : 1;
  const options = [0.12, 0.18, 0.08].flatMap((dist) => [
    [from[0] + away * dist, from[1] - 0.06],
    [from[0] + away * dist, from[1] - 0.02],
    [from[0] + away * dist, from[1] + 0.08],
  ]);
  return options.find((point) => point[0] > 0.02 && point[0] < 0.98 && point[1] > 0.04 && point[1] < 0.98 && !blockedPoint(point));
}

function exitOrder(entrance, stall, random) {
  const fromLeft = entrance[0] < 0.45;
  const same = fromLeft ? LEFT_GATES : RIGHT_GATES;
  const opposite = fromLeft ? RIGHT_GATES : LEFT_GATES;
  const deep = stall && stall.y < 0.5;
  const roll = random();
  const groups = [];
  if (roll < 0.34) groups.push(same, opposite);
  else if (roll < 0.7) groups.push(opposite, same);
  else if (deep) groups.push(BACK_GATES, opposite, same);
  else groups.push(opposite, same);
  if (deep && roll < 0.7 && random() < 0.35) groups.unshift(BACK_GATES);
  const gates = [];
  groups.forEach((group) => {
    const gate = group[Math.floor(random() * group.length)];
    if (!samePoint(gate, entrance) && !gates.some((item) => samePoint(item, gate))) gates.push(gate.slice());
  });
  return gates;
}

function apronLoop(entrance) {
  return entrance[0] < 0.5
    ? [entrance.slice(), [0.86, 0.95], [0.2, 0.98]]
    : [entrance.slice(), [0.16, 0.95], [0.82, 0.98]];
}

function buildDrive(entrance, spot, exit, stall, settings, salt, reserved, loop) {
  const amplitude = 0.05 + (settings.variation || 0) * 0.22;
  const start = loop ? apronLoop(entrance).at(-1) : entrance;
  const into = routeLeg(start, spot.before, salt, amplitude, reserved);
  if (!into) return null;
  let away = routeLeg(spot.after, exit, salt + 17, amplitude, reserved);
  if (!away) return null;
  if (stall && reverses(spot.after, away)) {
    const bend = turnout(spot.after, stall);
    if (bend) {
      const first = routeLeg(spot.after, bend, salt + 3, amplitude, reserved);
      const second = routeLeg(bend, exit, salt + 9, amplitude, reserved);
      if (first && second) away = joinLegs([first, second]);
    }
  }
  const prefix = loop ? [apronLoop(entrance)] : [];
  const corners = joinLegs([...prefix, into, [spot.before, spot.stop, spot.after], away]);
  if (pathLength(corners) > 2.35) return null;
  const line = roundPath(corners, settings.softness);
  if (!line || !onEdge(line[0]) || !onEdge(line[line.length - 1])) return null;
  if (!outsideFrame(line[0]) || !outsideFrame(line[line.length - 1])) return null;
  return { line, stop: spot.stop };
}

function buildPass(entrance, exit, settings, salt, reserved) {
  const amplitude = 0.05 + (settings.variation || 0) * 0.22;
  const corners = routeLeg(entrance, exit, salt, amplitude, reserved);
  if (!corners || pathLength(corners) > 1.8) return null;
  const line = roundPath(corners, settings.softness);
  if (!line || !onEdge(line[0]) || !onEdge(line[line.length - 1])) return null;
  if (!outsideFrame(line[0]) || !outsideFrame(line[line.length - 1])) return null;
  return { line, stop: line[Math.floor(line.length / 2)] };
}

function splitLine(line, stop) {
  let index = Math.floor(line.length / 2);
  if (stop) {
    let best = Infinity;
    line.forEach((point, pointIndex) => {
      const dist = Math.hypot(point[0] - stop[0], point[1] - stop[1]);
      if (dist < best) {
        best = dist;
        index = pointIndex;
      }
    });
  }
  index = clamp(index, 1, line.length - 2);
  return { approach: line.slice(0, index + 1), depart: line.slice(index) };
}

function chooseEntrance(random, sideEntries) {
  const roll = random();
  if (roll < 0.12) return pick(FRONT_GATES, random);
  if (roll < 0.12 + 0.88 * clamp(sideEntries, 0, 1)) return pick(RIGHT_GATES, random);
  return pick(LEFT_GATES, random);
}

function stallChoices(entrance, distribution, random, forced) {
  const all = [];
  for (let pump = 0; pump < 8; pump++) {
    stallsForPump(pump).forEach((stall) => {
      all.push({ stall, dist: Math.hypot(stall.x - entrance[0], stall.y - entrance[1]), back: pump < 4 });
    });
  }
  const deeper = random() < 0.22 + clamp(distribution, 0, 1) * 0.45;
  let ranked;
  if (deeper) {
    const backs = all.filter((item) => item.back);
    backs.forEach((item) => {
      item.score = item.dist * (0.45 + random()) + random() * 0.2;
    });
    backs.sort((a, b) => a.score - b.score);
    const fronts = all.filter((item) => !item.back).sort((a, b) => a.dist - b.dist);
    ranked = backs.concat(fronts);
  } else {
    all.sort((a, b) => a.dist - b.dist);
    const near = all.slice(0, 3);
    for (let i = near.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const swap = near[i];
      near[i] = near[j];
      near[j] = swap;
    }
    ranked = near.concat(all.slice(3));
  }
  const stalls = ranked.map((item) => item.stall);
  if (!Number.isInteger(forced)) return stalls;
  return stalls.filter((stall) => stall.pump === forced).concat(stalls.filter((stall) => stall.pump !== forced));
}

function scheduleTimes(arrive, lengthIn, lengthOut, dwell, speed) {
  let inbound = Math.max(8, lengthIn / speed);
  let outbound = Math.max(8, lengthOut / speed);
  let pause = dwell;
  const room = 3580 - arrive;
  const need = inbound + pause + outbound;
  if (need > room) {
    const scale = Math.max(0.28, room / need);
    inbound *= scale;
    pause *= scale;
    outbound *= scale;
  }
  return {
    approachEnd: arrive + inbound,
    dwellEnd: arrive + inbound + pause,
    leave: arrive + inbound + pause + outbound,
  };
}

export function simulate(vehicles, raw) {
  const settings = {
    ...DEFAULT_SIM,
    ...raw,
    lanes: { ...DEFAULT_SIM.lanes, ...(raw && raw.lanes) },
  };
  const random = mulberry32(Number(settings.seed) || 1);
  const count = clamp(Math.round(settings.count) || 1, 1, 120);
  const dwells = reliableDwells(vehicles || []);
  const times = arrivals(vehicles || [], count, clamp(settings.density, 0, 1), random);
  const plans = times.map((arrive) => {
    const roll = random();
    const kind = roll < 0.08 ? "pass" : roll < 0.18 ? "store" : "pump";
    const dwell = kind === "pass" ? 0 : dwells.length ? dwells[Math.floor(random() * dwells.length)] : 20 + random() * 70;
    return {
      arrive,
      kind,
      dwell: kind === "pass" ? 0 : clamp(dwell, 12, 180),
      entrance: chooseEntrance(random, settings.sideEntries ?? 0.34),
      speed: 0.012 + random() * 0.007,
      nudge: (random() - 0.5) * 0.01,
      salt: Math.floor(random() * 9000) + 1,
    };
  });

  const fuelIndexes = plans.map((plan, index) => (plan.kind === "pump" ? index : -1)).filter((index) => index >= 0);
  const pumpOrder = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = pumpOrder.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const swap = pumpOrder[i];
    pumpOrder[i] = pumpOrder[j];
    pumpOrder[j] = swap;
  }
  fuelIndexes.forEach((index, order) => {
    if (order < pumpOrder.length) plans[index].forcedPump = pumpOrder[order];
  });

  const occupancy = [];
  const reservations = [];
  const built = plans.map((plan, index) => {
    const windowEnd = plan.arrive + plan.dwell + 100;
    const reserved = makeReserved(reservations, plan.arrive, windowEnd);
    let shaped = null;
    let stall = null;
    if (plan.kind === "pass") {
      const exits = exitOrder(plan.entrance, null, random);
      for (const exit of exits) {
        shaped = buildPass(plan.entrance, exit, settings, plan.salt, reserved);
        if (shaped) break;
      }
    } else if (plan.kind === "store") {
      const spot = storeSpot(plan.nudge);
      const exits = exitOrder(plan.entrance, { y: 0.7, side: "west" }, random);
      for (const exit of exits) {
        shaped = buildDrive(plan.entrance, spot, exit, { side: "west", y: 0.7 }, settings, plan.salt, reserved);
        if (shaped) {
          stall = { id: "store", pump: null };
          break;
        }
      }
    } else {
      const choices = stallChoices(plan.entrance, settings.distribution, random, plan.forcedPump);
      let defer = 0;
      let tried = 0;
      for (const candidate of choices) {
        tried += 1;
        const guessIn = Math.hypot(candidate.x - plan.entrance[0], candidate.y - plan.entrance[1]) / plan.speed + defer;
        const t0 = plan.arrive + guessIn;
        const t1 = t0 + plan.dwell;
        if (stallBusy(occupancy, candidate.id, t0, t1)) {
          if (defer === 0 && random() < 0.55) defer = 1;
          continue;
        }
        const spot = stallPoints(candidate, plan.nudge);
        if (blockedPoint(spot.stop) || blockedPoint(spot.before) || blockedPoint(spot.after)) continue;
        const exits = exitOrder(plan.entrance, candidate, random);
        for (const exit of exits) {
          shaped = buildDrive(plan.entrance, spot, exit, candidate, settings, plan.salt, reserved, defer > 0);
          if (shaped) {
            stall = candidate;
            break;
          }
        }
        if (shaped) break;
        if (tried > 6) break;
      }
    }
    if (!shaped) {
      const fallbackExit = plan.entrance[0] < 0.5 ? [1, 0.9] : [0, 0.9];
      shaped = buildPass(plan.entrance, fallbackExit, settings, plan.salt, null);
      stall = null;
    }
    if (!shaped) return null;
    const parts = splitLine(shaped.line, shaped.stop);
    const lengthIn = pathLength(parts.approach);
    const lengthOut = pathLength(parts.depart);
    const timing = scheduleTimes(plan.arrive, lengthIn, lengthOut, stall ? plan.dwell : 0, plan.speed);
    if (stall && stall.id) {
      occupancy.push({ id: stall.id, t0: timing.approachEnd, t1: timing.dwellEnd });
      reserveBody(reservations, parts.approach[Math.max(0, parts.approach.length - 4)], shaped.stop, timing.approachEnd, timing.dwellEnd);
    }
    return {
      id: index + 1,
      kind: stall && stall.pump != null ? "pump" : plan.kind === "store" && stall ? "store" : shaped && stall ? plan.kind : plan.kind === "pump" && !stall ? "pass" : plan.kind,
      pump: stall ? stall.pump : null,
      stallId: stall ? stall.id : null,
      arrive: plan.arrive,
      approachEnd: timing.approachEnd,
      dwellEnd: timing.dwellEnd,
      leave: timing.leave,
      approach: parts.approach,
      depart: parts.depart,
      opacity: clamp((settings.opacity || 0.5) * (0.92 + random() * 0.16), 0.4, 0.6),
      weight: clamp((settings.weight || 1) * (0.94 + random() * 0.1), 0.7, 1.3),
      stylized: true,
    };
  });
  return built.filter(Boolean);
}

export function partial(points, amount) {
  if (!points || points.length < 2) return points ? points.slice() : [];
  if (amount <= 0) return [points[0].slice()];
  if (amount >= 1) return points.map((point) => point.slice());
  const lengths = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const step = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    lengths.push(step);
    total += step;
  }
  let remain = total * amount;
  const out = [points[0].slice()];
  for (let i = 1; i < points.length; i++) {
    const step = lengths[i - 1];
    if (remain <= step) {
      const t = step === 0 ? 0 : remain / step;
      out.push([
        points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t,
        points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t,
      ]);
      return out;
    }
    remain -= step;
    out.push(points[i].slice());
  }
  return out;
}

export function drawn(route, time) {
  if (!route || time <= route.arrive) return null;
  if (time < route.approachEnd) {
    const line = partial(route.approach, (time - route.arrive) / Math.max(0.001, route.approachEnd - route.arrive));
    return line.length > 1 ? line : null;
  }
  if (time < route.dwellEnd || !route.depart) return route.approach.map((point) => point.slice());
  const head = route.approach.map((point) => point.slice());
  if (time >= route.leave) return head.concat(route.depart.slice(1).map((point) => point.slice()));
  const tail = partial(route.depart, (time - route.dwellEnd) / Math.max(0.001, route.leave - route.dwellEnd));
  return head.concat(tail.slice(1));
}

function asVehicle(route, line) {
  if (!line || line.length < 2) return null;
  return {
    id: route.id,
    kind: route.kind,
    stylized: true,
    opacity: route.opacity,
    weight: route.weight,
    lines: [line],
  };
}

export function routesAt(routes, time) {
  return routes.map((route) => asVehicle(route, drawn(route, time))).filter(Boolean);
}

export function routesBetween(routes, start, end) {
  return routes
    .map((route) => {
      const before = drawn(route, start);
      const after = drawn(route, end);
      if (!after || after.length < 2) return null;
      if (!before || before.length < 2) return asVehicle(route, after);
      const rest = after.slice(Math.max(0, before.length - 1));
      return asVehicle(route, rest);
    })
    .filter(Boolean);
}
