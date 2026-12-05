import { applyH, homography } from "./geometry.js";
import { pathLength, scalePath } from "./trace.js";

export const CREAM = "#FFF8E8";
export const RED = "#B82C25";
export const GOLD = "#EAC54F";
export const PALE = "#F3E4B4";

/** Sketch arrangement, in fractions of the 2:3 sheet. */
export const STATION = {
  frame: { x: 0.045, y: 0.032, w: 0.91, h: 0.936, r: 0.04 },
  canopy: { x: 0.09, y: 0.068, w: 0.5, h: 0.128, r: 0.012 },
  store: { x: 0.085, y: 0.455, w: 0.2, h: 0.21, r: 0.016 },
  pumps: [
    { x: 0.3, y: 0.248, w: 0.17, h: 0.046 },
    { x: 0.64, y: 0.248, w: 0.17, h: 0.046 },
    { x: 0.3, y: 0.355, w: 0.17, h: 0.046 },
    { x: 0.64, y: 0.355, w: 0.17, h: 0.046 },
    { x: 0.3, y: 0.72, w: 0.17, h: 0.046 },
    { x: 0.64, y: 0.72, w: 0.17, h: 0.046 },
    { x: 0.3, y: 0.832, w: 0.17, h: 0.046 },
    { x: 0.64, y: 0.832, w: 0.17, h: 0.046 },
  ],
};

/**
 * Initial ground plane. Camera corners follow the tracked driveway.
 * Plan corners sit on the near court of the sketch, wider at the bottom
 * because that edge is closest to the camera. This is a homography, not a
 * stretch of the path box to the full sheet.
 */
export const DEFAULT_GROUND = {
  camera: [
    [0.12, 0.812],
    [0.9, 0.812],
    [0.98, 0.942],
    [0.02, 0.942],
  ],
  plan: [
    [0.26, 0.5],
    [0.78, 0.5],
    [0.9, 0.93],
    [0.12, 0.93],
  ],
};

export function usablePairs(pairs) {
  return Array.isArray(pairs) && pairs.filter((p) => p && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])).length >= 4;
}

export function groundMatrix(camera, plan, video) {
  const src = camera.slice(0, 4).map((p) => [p[0] * video.width, p[1] * video.height]);
  const dst = plan.slice(0, 4).map((p) => [p[0] * 1000, p[1] * 1500]);
  return homography(src, dst);
}

export function toSheet(H, video, point) {
  const mapped = applyH(H, point.x * video.width, point.y * video.height);
  if (!mapped) return null;
  return { x: mapped[0] / 1000, y: mapped[1] / 1500 };
}

function smooth(points) {
  if (points.length < 3) return points.map((p) => ({ ...p }));
  const radius = 2;
  return points.map((point, index) => {
    if (index === 0 || index === points.length - 1) return { ...point };
    let x = 0;
    let y = 0;
    let weight = 0;
    for (let j = -radius; j <= radius; j++) {
      const k = Math.min(points.length - 1, Math.max(0, index + j));
      const w = radius - Math.abs(j) + 1;
      x += points[k].x * w;
      y += points[k].y * w;
      weight += w;
    }
    return { ...point, x: x / weight, y: y / weight };
  });
}

function clipSegment(prev, point, t0, t1) {
  const a = prev.observedSeconds;
  const b = point.observedSeconds;
  if (b === a) return null;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (hi < t0 || lo > t1) return null;
  const at = (t) => {
    const u = (t - a) / (b - a);
    return {
      x: prev.x + (point.x - prev.x) * u,
      y: prev.y + (point.y - prev.y) * u,
      observedSeconds: t,
    };
  };
  return { start: a < t0 ? at(t0) : { ...prev }, end: b > t1 ? at(t1) : { ...point }, opens: a < t0 };
}

/** Recorded polylines clipped to an observation window, still in camera coordinates. */
export function cameraLines(vehicles, t0, t1) {
  const out = [];
  vehicles.forEach((vehicle) => {
    const lines = [];
    let current = [];
    const points = vehicle.points;
    points.forEach((point, index) => {
      const prev = points[index - 1];
      if (index > 0 && prev && !point.gapBefore) {
        const piece = clipSegment(prev, point, t0, t1);
        if (piece) {
          if (piece.opens) current = [];
          if (!current.length) current.push(piece.start);
          current.push(piece.end);
          if (point.observedSeconds > t1) {
            if (current.length > 1) lines.push(current);
            current = [];
          }
          return;
        }
      }
      const inside = point.observedSeconds >= t0 - 0.001 && point.observedSeconds <= t1 + 0.001;
      if (!inside) {
        if (current.length > 1) lines.push(current);
        current = [];
        return;
      }
      if (point.gapBefore && current.length) {
        if (current.length > 1) lines.push(current);
        current = [];
      }
      current.push(point);
    });
    if (current.length > 1) lines.push(current);
    if (lines.length) out.push({ id: vehicle.id, lines });
  });
  return out;
}

export function projectVehicles(vehicles, video, H, t0, t1) {
  if (!(t1 > t0)) return [];
  return cameraLines(vehicles, t0, t1)
    .map((vehicle) => {
      const lines = [];
      vehicle.lines.forEach((line) => {
        let current = [];
        smooth(line).forEach((point) => {
          const sheet = toSheet(H, video, point);
          if (!sheet || sheet.x < -0.08 || sheet.y < -0.08 || sheet.x > 1.08 || sheet.y > 1.08) {
            if (current.length > 1) lines.push(current);
            current = [];
            return;
          }
          current.push([Number(sheet.x.toFixed(5)), Number(sheet.y.toFixed(5))]);
        });
        if (current.length > 1) lines.push(current);
      });
      return { id: vehicle.id, lines };
    })
    .filter((vehicle) => vehicle.lines.length);
}

function n(value) {
  return Number(value).toFixed(4);
}

export function roundedRect(x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  return [
    `M ${n(x + radius)} ${n(y)}`,
    `H ${n(x + w - radius)}`,
    `Q ${n(x + w)} ${n(y)} ${n(x + w)} ${n(y + radius)}`,
    `V ${n(y + h - radius)}`,
    `Q ${n(x + w)} ${n(y + h)} ${n(x + w - radius)} ${n(y + h)}`,
    `H ${n(x + radius)}`,
    `Q ${n(x)} ${n(y + h)} ${n(x)} ${n(y + h - radius)}`,
    `V ${n(y + radius)}`,
    `Q ${n(x)} ${n(y)} ${n(x + radius)} ${n(y)}`,
    "Z",
  ].join(" ");
}

export function polylineCommands(points) {
  if (points.length < 2) return "";
  let d = `M ${n(points[0][0])} ${n(points[0][1])}`;
  for (let i = 1; i < points.length; i++) d += ` L ${n(points[i][0])} ${n(points[i][1])}`;
  return d;
}

export function curveCommands(points) {
  if (points.length < 2) return "";
  const p = points.map((pair) => ({ x: pair[0], y: pair[1] }));
  let d = `M ${n(p[0].x)} ${n(p[0].y)}`;
  if (p.length === 2) return `${d} L ${n(p[1].x)} ${n(p[1].y)}`;
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[Math.max(0, i - 1)];
    const p1 = p[i];
    const p2 = p[i + 1];
    const p3 = p[Math.min(p.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 10;
    const c1y = p1.y + (p2.y - p0.y) / 10;
    const c2x = p2.x - (p3.x - p1.x) / 10;
    const c2y = p2.y - (p3.y - p1.y) / 10;
    d += ` C ${n(c1x)} ${n(c1y)} ${n(c2x)} ${n(c2y)} ${n(p2.x)} ${n(p2.y)}`;
  }
  return d;
}

function pumpShapes(width, height, pumps) {
  const X = (v) => v * width;
  const Y = (v) => v * height;
  const shapes = [];
  pumps.forEach((pump, index) => {
    const id = pump.id || index + 1;
    const outer = Math.min(X(pump.w), Y(pump.h)) * 0.45;
    shapes.push({
      id: `pump-${id}`,
      fill: GOLD,
      d: roundedRect(X(pump.x), Y(pump.y), X(pump.w), Y(pump.h), outer),
    });
    const insetX = pump.w * 0.22;
    const insetY = pump.h * 0.18;
    shapes.push({
      id: `pump-${id}-face`,
      fill: CREAM,
      d: roundedRect(
        X(pump.x + insetX),
        Y(pump.y + insetY),
        X(pump.w - insetX * 2),
        Y(pump.h - insetY * 2),
        Math.min(X(pump.w), Y(pump.h)) * 0.28
      ),
    });
  });
  return shapes;
}

function stationPaths(width, height) {
  const X = (v) => v * width;
  const Y = (v) => v * height;
  const shapes = [];
  const frame = STATION.frame;
  shapes.push({
    id: "frame",
    fill: "none",
    d: roundedRect(X(frame.x), Y(frame.y), X(frame.w), Y(frame.h), X(frame.r)),
  });
  const canopy = STATION.canopy;
  shapes.push({
    id: "canopy",
    fill: PALE,
    d: roundedRect(X(canopy.x), Y(canopy.y), X(canopy.w), Y(canopy.h), X(canopy.r)),
  });
  const store = STATION.store;
  shapes.push({
    id: "store",
    fill: GOLD,
    d: roundedRect(X(store.x), Y(store.y), X(store.w), Y(store.h), X(store.r)),
  });
  STATION.pumps.forEach((pump, index) => {
    shapes.push({
      id: `pump-${index + 1}`,
      fill: GOLD,
      d: roundedRect(X(pump.x), Y(pump.y), X(pump.w), Y(pump.h), Math.min(X(pump.w), Y(pump.h)) * 0.45),
    });
    const insetX = pump.w * 0.22;
    const insetY = pump.h * 0.28;
    shapes.push({
      id: `pump-${index + 1}-face`,
      fill: CREAM,
      d: roundedRect(
        X(pump.x + insetX),
        Y(pump.y + insetY),
        X(pump.w - insetX * 2),
        Y(pump.h - insetY * 2),
        Math.min(X(pump.w), Y(pump.h)) * 0.28
      ),
    });
  });
  return shapes;
}

function parseCubics(d) {
  const tokens = d.trim().split(/\s+/);
  const cubics = [];
  let i = 0;
  let x = 0;
  let y = 0;
  while (i < tokens.length) {
    const op = tokens[i++];
    if (op === "M") {
      x = Number(tokens[i++]);
      y = Number(tokens[i++]);
    } else if (op === "C") {
      const c1 = { x: Number(tokens[i++]), y: Number(tokens[i++]) };
      const c2 = { x: Number(tokens[i++]), y: Number(tokens[i++]) };
      const end = { x: Number(tokens[i++]), y: Number(tokens[i++]) };
      cubics.push([{ x, y }, c1, c2, end]);
      x = end.x;
      y = end.y;
    }
  }
  return cubics;
}

function cubicCommand(cubic, first) {
  const coords = cubic
    .slice(1)
    .map((point) => `${point.x.toFixed(3)} ${point.y.toFixed(3)}`)
    .join(" ");
  if (!first) return `C ${coords}`;
  return `M ${cubic[0].x.toFixed(3)} ${cubic[0].y.toFixed(3)} C ${coords}`;
}

function measuredLength(d) {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  return path.getTotalLength();
}

function splitCubic(cubic, t) {
  const lerp = (a, b) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const a = lerp(cubic[0], cubic[1]);
  const b = lerp(cubic[1], cubic[2]);
  const c = lerp(cubic[2], cubic[3]);
  const d = lerp(a, b);
  const e = lerp(b, c);
  return [cubic[0], a, d, lerp(d, e)];
}

/** The drawn portion of a route, as path data with the hidden tail removed. */
export function trimPath(d, fraction) {
  if (!(fraction > 0)) return "";
  if (fraction >= 0.999) return d;
  const cubics = parseCubics(d);
  if (!cubics.length) return "";
  const visible = Math.min(measuredLength(d), pathLength(d) * fraction);
  let remaining = visible;
  const commands = [];
  cubics.forEach((cubic) => {
    if (remaining <= 0.05) return;
    const whole = measuredLength(cubicCommand(cubic, true));
    if (whole <= remaining + 0.05) {
      commands.push(cubicCommand(cubic, commands.length === 0));
      remaining -= whole;
      return;
    }
    let lo = 0;
    let hi = 1;
    for (let step = 0; step < 24; step += 1) {
      const mid = (lo + hi) / 2;
      const length = measuredLength(cubicCommand(splitCubic(cubic, mid), true));
      if (length < remaining) lo = mid;
      else hi = mid;
    }
    commands.push(cubicCommand(splitCubic(cubic, hi), commands.length === 0));
    remaining = 0;
  });
  return commands.join(" ");
}

export function posterSvg(vehicles, options) {
  const width = options.widthIn * 100;
  const height = options.heightIn * 100;
  const mode = options.mode || "complete";
  const showPaper = !options.transparent && mode !== "lines";
  const showStation = mode === "complete" || mode === "station";
  const showLines = mode === "complete" || mode === "lines";
  const architecture = options.pumps ? pumpShapes(width, height, options.pumps) : stationPaths(width, height);
  const parts = [];
  parts.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${options.widthIn}in" height="${options.heightIn}in" viewBox="0 0 ${n(width)} ${n(height)}">`
  );
  if (showPaper) {
    parts.push(`<g id="Paper"><rect width="${n(width)}" height="${n(height)}" fill="${CREAM}"/></g>`);
  }
  if (showStation) {
    parts.push(`<g id="Station" fill="none" stroke="${RED}" stroke-width="2.2" stroke-linejoin="round">`);
    architecture.forEach((shape) => {
      parts.push(`<path id="${shape.id}" d="${shape.d}" fill="${shape.fill}"/>`);
    });
    parts.push(`</g>`);
  }
  if (showLines) {
    parts.push(`<g id="Movement" fill="none" stroke="${RED}" stroke-linecap="round" stroke-linejoin="round">`);
    vehicles.forEach((vehicle) => {
      const opacity = vehicle.opacity ?? options.opacity ?? 0.5;
      const widthScale = (options.weight || 1) * (vehicle.weight || 1);
      if (vehicle.d) {
        const d = scalePath(vehicle.d, width, height);
        const length = pathLength(d);
        const drawn = vehicle.draw == null ? 1 : vehicle.draw;
        if (drawn <= 0) return;
        const visible = options.trim ? trimPath(d, drawn) : d;
        if (!visible) return;
        const dash = options.trim
          ? ""
          : ` stroke-dasharray="${length.toFixed(2)}" stroke-dashoffset="${(length * (1 - drawn)).toFixed(2)}"`;
        parts.push(
          `<path id="route-${vehicle.id}" d="${visible}" stroke-width="${(1.55 * widthScale).toFixed(3)}" stroke-opacity="${opacity.toFixed(3)}"${dash}/>`
        );
        return;
      }
      vehicle.lines.forEach((line, index) => {
        const mapped = line.map((pair) => [pair[0] * width, pair[1] * height]);
        const d = vehicle.raw ? polylineCommands(mapped) : curveCommands(mapped);
        if (d) {
          parts.push(
            `<path id="vehicle-${vehicle.id}-${index}" d="${d}" stroke-width="${(1.55 * widthScale).toFixed(3)}" stroke-opacity="${opacity.toFixed(3)}"/>`
          );
        }
      });
    });
    parts.push(`</g>`);
  }
  parts.push(`</svg>`);
  return parts.join("\n");
}

function crc32(bytes) {
  let c = ~0;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return ~c >>> 0;
}

export function posterPdf(vehicles, options) {
  const width = options.widthIn * 72;
  const height = options.heightIn * 72;
  const mode = options.mode || "complete";
  const showPaper = !options.transparent && mode !== "lines";
  const showStation = mode === "complete" || mode === "station";
  const showLines = mode === "complete" || mode === "lines";
  const architecture = options.pumps ? pumpShapes(width, height, options.pumps) : stationPaths(width, height);
  const commands = [];
  const fill = (hex) => {
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    return `${r.toFixed(4)} ${g.toFixed(4)} ${b.toFixed(4)}`;
  };
  if (showPaper) {
    commands.push(`${fill(CREAM)} rg`);
    commands.push(`0 0 ${width.toFixed(2)} ${height.toFixed(2)} re f`);
  }
  if (showStation) {
    architecture.forEach((shape) => {
      commands.push(`${shape.fill === "none" ? fill(RED) : fill(shape.fill)} rg`);
      commands.push(`${fill(RED)} RG`);
      commands.push("2.2 w");
      commands.push(svgToPdf(shape.d, height));
      commands.push(shape.fill === "none" ? "S" : "B");
    });
  }
  if (showLines) {
    commands.push("/Ink gs");
    commands.push(`${fill(RED)} RG`);
    commands.push(`${(1.05 * (options.weight || 1)).toFixed(3)} w`);
    commands.push("1 J 1 j");
    vehicles.forEach((vehicle) => {
      if (vehicle.d) {
        const d = scalePath(vehicle.d, width, height);
        const length = pathLength(d);
        const drawn = vehicle.draw == null ? 1 : vehicle.draw;
        commands.push(`[${(length * drawn).toFixed(2)} ${(length + 2).toFixed(2)}] 0 d`);
        commands.push(svgToPdf(d, height));
        commands.push("S");
        commands.push("[] 0 d");
        return;
      }
      vehicle.lines.forEach((line) => {
        const mapped = line.map((pair) => [pair[0] * width, pair[1] * height]);
        const d = vehicle.raw ? polylineCommands(mapped) : curveCommands(mapped);
        if (!d) return;
        commands.push(svgToPdf(d, height));
        commands.push("S");
      });
    });
  }
  const stream = commands.join("\n");
  const objects = [];
  objects.push("1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj");
  objects.push("2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj");
  const opacity = options.opacity ?? 0.5;
  objects.push(
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width.toFixed(2)} ${height.toFixed(2)}] /Contents 4 0 R /Resources << /ExtGState << /Ink << /Type /ExtGState /CA ${opacity.toFixed(3)} /ca ${opacity.toFixed(3)} >> >> /ProcSet [/PDF] >> >> endobj`
  );
  objects.push(`4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`);
  let body = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object) => {
    offsets.push(body.length);
    body += object + "\n";
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n`;
  body += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i++) body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Blob([body], { type: "application/pdf" });
}

function svgToPdf(d, pageHeight) {
  const tokens = d.replace(/([MLHVQCZ])/gi, " $1 ").trim().split(/\s+/);
  const out = [];
  let i = 0;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  const yOf = (y) => pageHeight - y;
  while (i < tokens.length) {
    const op = tokens[i++];
    if (op === "M") {
      cx = Number(tokens[i++]);
      cy = Number(tokens[i++]);
      sx = cx;
      sy = cy;
      out.push(`${cx.toFixed(2)} ${yOf(cy).toFixed(2)} m`);
    } else if (op === "L") {
      cx = Number(tokens[i++]);
      cy = Number(tokens[i++]);
      out.push(`${cx.toFixed(2)} ${yOf(cy).toFixed(2)} l`);
    } else if (op === "H") {
      cx = Number(tokens[i++]);
      out.push(`${cx.toFixed(2)} ${yOf(cy).toFixed(2)} l`);
    } else if (op === "V") {
      cy = Number(tokens[i++]);
      out.push(`${cx.toFixed(2)} ${yOf(cy).toFixed(2)} l`);
    } else if (op === "Q") {
      const x1 = Number(tokens[i++]);
      const y1 = Number(tokens[i++]);
      const x = Number(tokens[i++]);
      const y = Number(tokens[i++]);
      const c1x = cx + (2 / 3) * (x1 - cx);
      const c1y = cy + (2 / 3) * (y1 - cy);
      const c2x = x + (2 / 3) * (x1 - x);
      const c2y = y + (2 / 3) * (y1 - y);
      out.push(`${c1x.toFixed(2)} ${yOf(c1y).toFixed(2)} ${c2x.toFixed(2)} ${yOf(c2y).toFixed(2)} ${x.toFixed(2)} ${yOf(y).toFixed(2)} c`);
      cx = x;
      cy = y;
    } else if (op === "C") {
      const x1 = Number(tokens[i++]);
      const y1 = Number(tokens[i++]);
      const x2 = Number(tokens[i++]);
      const y2 = Number(tokens[i++]);
      const x = Number(tokens[i++]);
      const y = Number(tokens[i++]);
      out.push(`${x1.toFixed(2)} ${yOf(y1).toFixed(2)} ${x2.toFixed(2)} ${yOf(y2).toFixed(2)} ${x.toFixed(2)} ${yOf(y).toFixed(2)} c`);
      cx = x;
      cy = y;
    } else if (op === "Z") {
      out.push("h");
      cx = sx;
      cy = sy;
    }
  }
  return out.join("\n");
}

export function drawPoster(ctx, box, vehicles, options) {
  const mode = options.mode || "complete";
  const showPaper = !options.transparent && mode !== "lines";
  const showStation = mode === "complete" || mode === "station";
  const showLines = mode === "complete" || mode === "lines";
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.w, box.h);
  ctx.clip();
  if (showPaper) {
    ctx.fillStyle = CREAM;
    ctx.fillRect(box.x, box.y, box.w, box.h);
  }
  if (options.underlay && options.content) {
    const c = options.content;
    ctx.drawImage(options.underlay, box.x + c.x * box.w, box.y + c.y * box.h, c.w * box.w, c.h * box.h);
  }
  const architecture = options.pumps ? pumpShapes(1, 1, options.pumps) : stationPaths(1, 1);
  if (showStation) {
    ctx.lineJoin = "round";
    ctx.strokeStyle = RED;
    ctx.lineWidth = Math.max(1, box.w * 0.0035);
    architecture.forEach((shape) => {
      const path = new Path2D(shape.d);
      const scaled = new Path2D();
      scaled.addPath(path, new DOMMatrix([box.w, 0, 0, box.h, box.x, box.y]));
      if (shape.fill !== "none") {
        ctx.fillStyle = shape.fill;
        ctx.fill(scaled);
      }
      ctx.stroke(scaled);
    });
  }
  if (showLines) {
    ctx.strokeStyle = RED;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const base = Math.max(0.75, box.w * 0.00215) * (options.weight || 1);
    vehicles.forEach((vehicle) => {
      ctx.globalAlpha = vehicle.opacity ?? options.opacity ?? 0.5;
      ctx.lineWidth = base * (vehicle.weight || 1);
      if (vehicle.d) {
        const d = scalePath(vehicle.d, box.w, box.h);
        const path = new Path2D(d);
        const moved = new Path2D();
        moved.addPath(path, new DOMMatrix([1, 0, 0, 1, box.x, box.y]));
        const length = pathLength(d);
        const drawn = vehicle.draw == null ? 1 : vehicle.draw;
        ctx.setLineDash(drawn < 0.999 ? [Math.max(0.01, length * drawn), length + 4] : []);
        ctx.stroke(moved);
        ctx.setLineDash([]);
        return;
      }
      vehicle.lines.forEach((line) => {
        const d = vehicle.raw ? polylineCommands(line) : curveCommands(line);
        if (!d) return;
        const path = new Path2D(d);
        const scaled = new Path2D();
        scaled.addPath(path, new DOMMatrix([box.w, 0, 0, box.h, box.x, box.y]));
        ctx.stroke(scaled);
      });
    });
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

export async function posterPng(vehicles, options) {
  let dpi = options.dpi || 300;
  let width = Math.round(options.widthIn * dpi);
  let height = Math.round(options.heightIn * dpi);
  const maxEdge = 10800;
  if (Math.max(width, height) > maxEdge) {
    const scale = maxEdge / Math.max(width, height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
    dpi = width / options.widthIn;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  drawPoster(ctx, { x: 0, y: 0, w: width, h: height }, vehicles, options);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  const stamped = await stampPngDpi(blob, dpi);
  return { blob: stamped, dpi: Math.round(dpi) };
}

async function stampPngDpi(blob, dpi) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const ppm = Math.round(dpi / 0.0254);
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4);
  view.setUint32(8, ppm);
  view.setUint32(12, ppm);
  chunk[16] = 1;
  view.setUint32(17, crc32(chunk.subarray(4, 17)));
  let offset = 8;
  while (offset + 8 < bytes.length) {
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    if (type === "IDAT" || type === "IEND") break;
    offset += 12 + length;
  }
  const out = new Uint8Array(bytes.length + chunk.length);
  out.set(bytes.subarray(0, offset), 0);
  out.set(chunk, offset);
  out.set(bytes.subarray(offset), offset + chunk.length);
  return new Blob([out], { type: "image/png" });
}
