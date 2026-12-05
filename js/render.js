import { artworkFor, formatClock, realSeconds, spanLabel, spanTitle } from "./model.js";

const INK = "#1c1b19";
const OXIDE = "#8a3a32";
const PALETTE = ["#1c1b19", "#8a3a32", "#234237", "#24344d", "#6a542c", "#4d3a38", "#35504a", "#3a342c"];
const CLASS_COLOR = { car: "#1c1b19", truck: "#8a3a32", motorcycle: "#234237", bus: "#6a542c" };

export const POSTER_W = 1200;
export const POSTER_H = 1800;

export function colorFor(track, style, video) {
  if (style.colorMode === "class") return CLASS_COLOR[track.cls] || INK;
  if (style.colorMode === "time" && track.points.length && video.realDurationSec) {
    const t = Math.max(0, Math.min(1, realSeconds(track.points[0].time, video) / video.realDurationSec));
    const a = [28, 27, 25];
    const b = [138, 58, 50];
    const c = a.map((v, i) => Math.round(v + (b[i] - a[i]) * t));
    return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
  }
  if (style.colorMode === "vehicle") return PALETTE[(track.id - 1) % PALETTE.length];
  return INK;
}

function drawings(state, which, space) {
  const { project, style, cal } = state;
  const video = { ...project.video, roi: project.roi };
  const list = [];
  project.tracks.forEach((track) => {
    const art = artworkFor(track, video, style, space, cal, which);
    if (art) list.push(art);
  });
  return list;
}

function boundsOf(list) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let any = false;
  const take = (p) => {
    any = true;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  };
  list.forEach((art) => {
    art.lines.forEach((line) => line.forEach(take));
    art.gaps.forEach((gap) => gap.forEach(take));
    art.stops.forEach(take);
  });
  if (!any) return { x: 0, y: 0, w: 1, h: 1 };
  const padX = Math.max(0.02, (maxX - minX) * 0.08);
  const padY = Math.max(0.02, (maxY - minY) * 0.08);
  const x = Math.max(0, minX - padX);
  const y = Math.max(0, minY - padY);
  const r = Math.min(1, maxX + padX);
  const b = Math.min(1, maxY + padY);
  return { x, y, w: Math.max(0.05, r - x), h: Math.max(0.05, b - y) };
}

function contain(srcW, srcH, box) {
  const s = Math.min(box.w / srcW, box.h / srcH);
  const dw = srcW * s;
  const dh = srcH * s;
  return { ox: box.x + (box.w - dw) / 2, oy: box.y + (box.h - dh) / 2, dw, dh };
}

function mapper(win, fit) {
  return (p) => [fit.ox + ((p.x - win.x) / win.w) * fit.dw, fit.oy + ((p.y - win.y) / win.h) * fit.dh];
}

function sourceSize(state, space, win) {
  if (space === "plan") {
    const w = state.cal && state.cal.planW ? state.cal.planW : 1000;
    const h = state.cal && state.cal.planH ? state.cal.planH : 1000;
    return [win.w * w, win.h * h];
  }
  return [win.w * state.project.video.width, win.h * state.project.video.height];
}

function offsetVector(line, map, amount) {
  if (!amount || line.length < 2) return [0, 0];
  const a = map(line[0]);
  const b = map(line[line.length - 1]);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  return [(-dy / len) * amount, (dx / len) * amount];
}

function lineWeight(line, style, map, base) {
  if (!style.speedWeight || line.length < 2) return base;
  let dist = 0;
  for (let i = 1; i < line.length; i++) {
    const a = map(line[i - 1]);
    const b = map(line[i]);
    dist += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  const dt = Math.max(0.05, (line[line.length - 1].time || 0) - (line[0].time || 0));
  const speed = dist / dt;
  const factor = Math.max(0.55, Math.min(1.8, 1.15 - speed / 800));
  return base * factor;
}

function drawArt(ctx, art, map, style, baseWeight, selected) {
  const shift = style.interpretive ? (art.id % 5 - 2) * style.separate : 0;
  const off = offsetVector(art.lines[0] || art.gaps[0] || [], map, shift);
  ctx.save();
  ctx.translate(off[0], off[1]);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = selected ? OXIDE : art.color;
  ctx.fillStyle = selected ? OXIDE : art.color;
  ctx.globalAlpha = selected ? Math.min(1, style.opacity + 0.25) : style.opacity;
  art.lines.forEach((line) => {
    ctx.beginPath();
    line.forEach((p, i) => {
      const [x, y] = map(p);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.lineWidth = lineWeight(line, style, map, baseWeight);
    ctx.setLineDash([]);
    ctx.stroke();
    if (style.showArrows && line.length >= 2) {
      const tip = map(line[line.length - 1]);
      const prev = map(line[line.length - 2]);
      strokeArrow(ctx, prev, tip, Math.max(7, baseWeight * 5));
    }
  });
  if (style.showUncertain) {
    ctx.setLineDash([5, 5]);
    ctx.globalAlpha = (selected ? 1 : style.opacity) * 0.9;
    art.gaps.forEach((gap) => {
      const a = map(gap[0]);
      const b = map(gap[1]);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.lineWidth = Math.max(0.6, baseWeight * 0.7);
      ctx.stroke();
    });
    ctx.setLineDash([]);
  }
  if (style.showStops) {
    ctx.globalAlpha = selected ? 1 : Math.min(1, style.opacity + 0.15);
    art.stops.forEach((stop) => {
      const [x, y] = map(stop);
      let r = 3.2 * (baseWeight / 1.35);
      if (style.showLongStops && stop.long) {
        const t = Math.min(1, stop.dwell / (style.longDwellSec * 2));
        r = (5.5 + t * 7) * (baseWeight / 1.35);
      }
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      if (stop.uncertain) {
        ctx.setLineDash([2, 2]);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        ctx.fill();
      }
    });
  }
  ctx.globalAlpha = 1;
  ctx.font = `${Math.max(9, baseWeight * 8)}px "Avenir Next", "Gill Sans", sans-serif`;
  if (style.showIds) {
    const anchor = (art.lines[0] && art.lines[0][0]) || art.stops[0] || (art.labels && art.labels[0]);
    if (anchor) {
      const [x, y] = map(anchor);
      ctx.fillText(String(art.id), x + 4, y - 4);
    }
  }
  if (style.showTimes && art.labels) {
    ctx.font = `${Math.max(9, baseWeight * 7)}px "Times New Roman", Times, serif`;
    art.labels.forEach((label) => {
      const [x, y] = map(label);
      const text = formatClock(realSeconds(label.time, art.video));
      ctx.fillText(text, x + 4, y + 12);
    });
  }
  ctx.restore();
}

function strokeArrow(ctx, prev, tip, size) {
  const ang = Math.atan2(tip[1] - prev[1], tip[0] - prev[0]);
  ctx.beginPath();
  ctx.moveTo(tip[0], tip[1]);
  ctx.lineTo(tip[0] - size * Math.cos(ang - 0.45), tip[1] - size * Math.sin(ang - 0.45));
  ctx.moveTo(tip[0], tip[1]);
  ctx.lineTo(tip[0] - size * Math.cos(ang + 0.45), tip[1] - size * Math.sin(ang + 0.45));
  ctx.stroke();
}

export function drawCamera(ctx, state) {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);
  const { project, style, view, mode } = state;
  if (view === "artwork") {
    ctx.fillStyle = "#f4efe6";
    ctx.fillRect(0, 0, w, h);
  }
  if (mode === "observe" && project.roi.length >= 3 && state.space !== "plan") {
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    project.roi.forEach((p, i) => {
      const x = p[0] * w;
      const y = p[1] * h;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = "rgba(16, 14, 12, 0.38)";
    ctx.fill("evenodd");
  }
  if (view !== "footage") {
    const list = drawings(state, "hour", "camera");
    const map = (p) => [p.x * w, p.y * h];
    const base = style.weight;
    list.forEach((art) => {
      const track = project.tracks.find((t) => t.id === art.id);
      art.color = colorFor(track, style, project.video);
      art.video = project.video;
      const selected = art.id === state.selectedId || art.id === state.mergeId;
      if (view === "tracking") {
        drawRawTrack(ctx, track, map, selected, base);
      } else {
        drawArt(ctx, art, map, style, base, art.id === state.selectedId);
      }
    });
  }
  if (view === "tracking") drawDetections(ctx, state);
  if (project.roi.length >= 3 && view !== "artwork") {
    ctx.beginPath();
    project.roi.forEach((p, i) => {
      const x = p[0] * w;
      const y = p[1] * h;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.strokeStyle = mode === "observe" ? "#f3efe6" : "rgba(243,239,230,0.7)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash(mode === "observe" ? [] : [4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
    if (mode === "observe") {
      project.roi.forEach((p, i) => {
        drawHandle(ctx, p[0] * w, p[1] * h, state.roiIndex === i);
      });
    }
  }
  drawCalibrationMarkers(ctx, state, "camera", w, h);
  if (state.selectedPoint && view !== "footage") {
    const track = project.tracks.find((t) => t.id === state.selectedPoint.id);
    const point = track && track.points[state.selectedPoint.index];
    if (point) drawHandle(ctx, point.x * w, point.y * h, true);
  }
}

function drawRawTrack(ctx, track, map, selected, base) {
  if (!track) return;
  ctx.save();
  ctx.strokeStyle = selected ? "#ffd0c6" : "rgba(255,255,255,0.9)";
  ctx.fillStyle = selected ? "#ffd0c6" : "rgba(255,255,255,0.9)";
  ctx.lineWidth = selected ? base + 0.8 : base;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  let open = false;
  track.points.forEach((point, index) => {
    const [x, y] = map(point);
    if (index === 0 || point.gapBefore) {
      if (open && point.gapBefore) {
        ctx.stroke();
        const [px, py] = map(track.points[index - 1]);
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.beginPath();
      ctx.moveTo(x, y);
      open = true;
    } else {
      ctx.lineTo(x, y);
    }
    if (selected) {
      ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
    }
  });
  if (open) ctx.stroke();
  ctx.restore();
}

function drawDetections(ctx, state) {
  const { project } = state;
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.lineWidth = 1.5;
  ctx.font = "14px 'Avenir Next', 'Gill Sans', sans-serif";
  project.tracks.forEach((track) => {
    if (track.hidden) return;
    if (track.suppressed && !state.style.showBrief) return;
    const point = track.points.find((p) => p.frame === state.frameIndex);
    if (!point) return;
    const selected = track.id === state.selectedId;
    ctx.strokeStyle = selected ? "#ffd0c6" : "#f2c14e";
    ctx.fillStyle = selected ? "#ffd0c6" : "#f2c14e";
    if (point.manual || !point.bbox) {
      const x = point.x * w;
      const y = point.y * h;
      ctx.beginPath();
      ctx.moveTo(x - 7, y);
      ctx.lineTo(x + 7, y);
      ctx.moveTo(x, y - 7);
      ctx.lineTo(x, y + 7);
      ctx.stroke();
    } else {
      const [bx, by, bw, bh] = point.bbox;
      ctx.strokeRect(bx * w, by * h, bw * w, bh * h);
      ctx.beginPath();
      ctx.arc(point.x * w, point.y * h, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillText(String(track.id), point.x * w + 6, point.y * h - 8);
  });
}

function drawHandle(ctx, x, y, active) {
  ctx.beginPath();
  ctx.arc(x, y, active ? 7 : 5, 0, Math.PI * 2);
  ctx.fillStyle = active ? "#8a3a32" : "#f4efe6";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#1c1b19";
  ctx.stroke();
}

function drawCalibrationMarkers(ctx, state, space, w, h) {
  const pairs = state.project.calibration;
  const list = space === "camera" ? pairs.camera : pairs.plan;
  ctx.font = "13px 'Avenir Next', 'Gill Sans', sans-serif";
  list.forEach((p, i) => {
    if (!p) return;
    const x = p[0] * w;
    const y = p[1] * h;
    drawHandle(ctx, x, y, state.arm && state.arm.space === space && state.arm.index === i);
    ctx.fillStyle = "#1c1b19";
    ctx.fillText(String.fromCharCode(65 + i), x + 8, y - 8);
  });
}

export function drawPlan(ctx, state) {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#f4efe6";
  ctx.fillRect(0, 0, w, h);
  if (state.planImage && state.style.showReference && state.planImage.complete && state.planImage.naturalWidth) {
    ctx.drawImage(state.planImage, 0, 0, w, h);
  } else {
    ctx.strokeStyle = "rgba(28,27,25,0.12)";
    ctx.lineWidth = 1;
    for (let i = 1; i < 8; i++) {
      ctx.beginPath();
      ctx.moveTo((w / 8) * i, 0);
      ctx.lineTo((w / 8) * i, h);
      ctx.moveTo(0, (h / 8) * i);
      ctx.lineTo(w, (h / 8) * i);
      ctx.stroke();
    }
  }
  if (state.cal && state.cal.ok && state.view !== "footage") {
    const list = drawings(state, "hour", "plan");
    const map = (p) => [p.x * w, p.y * h];
    list.forEach((art) => {
      const track = state.project.tracks.find((t) => t.id === art.id);
      art.color = colorFor(track, state.style, state.project.video);
      art.video = state.project.video;
      if (state.view === "tracking") {
        ctx.strokeStyle = art.id === state.selectedId ? OXIDE : "rgba(28,27,25,0.8)";
        ctx.lineWidth = state.style.weight;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        art.lines.forEach((line) => {
          ctx.beginPath();
          line.forEach((p, i) => {
            const xy = map(p);
            if (i === 0) ctx.moveTo(xy[0], xy[1]);
            else ctx.lineTo(xy[0], xy[1]);
          });
          ctx.stroke();
        });
      } else {
        drawArt(ctx, art, map, state.style, state.style.weight, art.id === state.selectedId);
      }
    });
  } else if (!state.cal || !state.cal.ok) {
    ctx.fillStyle = "rgba(28,27,25,0.72)";
    ctx.font = "16px 'Iowan Old Style', Palatino, serif";
    const note = state.cal && state.cal.reason ? state.cal.reason : "Mark the ground before the overhead view can be drawn.";
    wrapText(ctx, note, 36, 48, w - 72, 22);
  }
  drawCalibrationMarkers(ctx, state, "plan", w, h);
}

function wrapText(ctx, text, x, y, max, line) {
  const words = text.split(" ");
  let row = "";
  words.forEach((word) => {
    const trial = row ? `${row} ${word}` : word;
    if (ctx.measureText(trial).width > max) {
      ctx.fillText(row, x, y);
      row = word;
      y += line;
    } else row = trial;
  });
  if (row) ctx.fillText(row, x, y);
}

function esc(value) {
  return String(value).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function pathD(points) {
  return points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(2)} ${p[1].toFixed(2)}`)
    .join(" ");
}

export function buildPoster(state, which, imageHref) {
  const space = state.posterSpace || "camera";
  const { style, project } = state;
  const video = project.video;
  const list = drawings(state, which, space);
  list.forEach((art) => {
    const track = project.tracks.find((t) => t.id === art.id);
    art.color = colorFor(track, style, video);
    art.video = video;
  });
  const win = style.cropToPaths ? boundsOf(list) : { x: 0, y: 0, w: 1, h: 1 };
  const [srcW, srcH] = sourceSize(state, space, win);
  const drawW = 1600;
  const drawH = Math.max(280, Math.min(2200, drawW * (srcH / Math.max(1, srcW))));
  const marginX = 72;
  const marginTop = 128;
  const marginBottom = 72;
  const vbW = drawW + marginX * 2;
  const vbH = drawH + marginTop + marginBottom;
  const box = { x: marginX, y: marginTop, w: drawW, h: drawH };
  const fit = contain(srcW, srcH, box);
  const map = mapper(win, fit);
  const base = style.weight * (fit.dw / (space === "plan" ? (state.cal.planW || 1000) : video.width));
  const title = which === "hour" ? "The hour" : spanTitle(which);
  const span = spanLabel(which, video);
  const giant = which === "hour";
  const widthIn = giant ? 36 : 18;
  const heightIn = widthIn * (vbH / vbW);
  const parts = [];
  parts.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${widthIn.toFixed(2)}in" height="${heightIn.toFixed(2)}in" viewBox="0 0 ${vbW} ${vbH}">`
  );
  parts.push(`<title>In Passing — ${esc(title)}</title>`);
  parts.push(
    `<desc>Observed vehicle movement from the time-lapse. Each path is one tracked vehicle. Dashed lines are gaps in the footage, not reconstructed motion. Positions are the bottom center of each detection. ${style.interpretive && style.separate ? "An interpretive offset is applied and lives in its own layer." : "No interpretive offset is applied."}</desc>`
  );
  if (style.paper) {
    parts.push(`<g id="Paper"><rect width="${vbW}" height="${vbH}" fill="#f4efe6"/></g>`);
  }
  if (imageHref && space === "plan" && style.showReference) {
    const x = fit.ox - (win.x / win.w) * fit.dw;
    const y = fit.oy - (win.y / win.h) * fit.dh;
    const iw = fit.dw / win.w;
    const ih = fit.dh / win.h;
    parts.push(
      `<g id="Plan"><image href="${esc(imageHref)}" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${iw.toFixed(2)}" height="${ih.toFixed(2)}" preserveAspectRatio="none"/></g>`
    );
  }
  const layerName = style.interpretive && style.separate ? "Interpretive offset" : "Movement";
  parts.push(`<g id="${layerName.replace(/\s/g, "-")}" opacity="${style.opacity}">`);
  list.forEach((art) => {
    const shift = style.interpretive ? (art.id % 5 - 2) * style.separate : 0;
    const off = offsetVector(art.lines[0] || [], map, shift);
    parts.push(`<g id="vehicle-${art.id}" transform="translate(${off[0].toFixed(2)} ${off[1].toFixed(2)})">`);
    art.lines.forEach((line, index) => {
      const mapped = line.map(map);
      const weight = lineWeight(line, style, map, base);
      parts.push(
        `<path id="vehicle-${art.id}-move-${index}" d="${pathD(mapped)}" fill="none" stroke="${art.color}" stroke-width="${weight.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"/>`
      );
      if (style.showArrows && mapped.length >= 2) {
        const tip = mapped[mapped.length - 1];
        const prev = mapped[mapped.length - 2];
        const ang = Math.atan2(tip[1] - prev[1], tip[0] - prev[0]);
        const size = Math.max(7, base * 5);
        const x1 = tip[0] - size * Math.cos(ang - 0.45);
        const y1 = tip[1] - size * Math.sin(ang - 0.45);
        const x2 = tip[0] - size * Math.cos(ang + 0.45);
        const y2 = tip[1] - size * Math.sin(ang + 0.45);
        parts.push(
          `<path id="vehicle-${art.id}-arrow-${index}" d="M${tip[0].toFixed(2)} ${tip[1].toFixed(2)} L${x1.toFixed(2)} ${y1.toFixed(2)} M${tip[0].toFixed(2)} ${tip[1].toFixed(2)} L${x2.toFixed(2)} ${y2.toFixed(2)}" fill="none" stroke="${art.color}" stroke-width="${weight.toFixed(2)}" stroke-linecap="round"/>`
        );
      }
    });
    parts.push(`</g>`);
  });
  parts.push(`</g>`);
  if (style.showUncertain) {
    parts.push(`<g id="Uncertain" opacity="${style.opacity}">`);
    list.forEach((art) => {
      const shift = style.interpretive ? (art.id % 5 - 2) * style.separate : 0;
      const off = offsetVector(art.lines[0] || art.gaps[0] || [], map, shift);
      art.gaps.forEach((gap, index) => {
        const a = map(gap[0]);
        const b = map(gap[1]);
        parts.push(
          `<path id="vehicle-${art.id}-gap-${index}" d="M${(a[0] + off[0]).toFixed(2)} ${(a[1] + off[1]).toFixed(2)} L${(b[0] + off[0]).toFixed(2)} ${(b[1] + off[1]).toFixed(2)}" fill="none" stroke="${art.color}" stroke-width="${Math.max(0.6, base * 0.7).toFixed(2)}" stroke-dasharray="5 5" stroke-linecap="round"/>`
        );
      });
    });
    parts.push(`</g>`);
  }
  if (style.showStops) {
    parts.push(`<g id="Stops">`);
    list.forEach((art) => {
      const shift = style.interpretive ? (art.id % 5 - 2) * style.separate : 0;
      const off = offsetVector(art.lines[0] || [], map, shift);
      art.stops.forEach((stop, index) => {
        const [x, y] = map(stop);
        let r = 3.2 * (base / 1.35);
        if (style.showLongStops && stop.long) {
          const t = Math.min(1, stop.dwell / (style.longDwellSec * 2));
          r = (5.5 + t * 7) * (base / 1.35);
        }
        const dash = stop.uncertain ? ` stroke="${art.color}" stroke-width="1" stroke-dasharray="2 2" fill="none"` : ` fill="${art.color}"`;
        parts.push(
          `<circle id="vehicle-${art.id}-stop-${index}" cx="${(x + off[0]).toFixed(2)}" cy="${(y + off[1]).toFixed(2)}" r="${r.toFixed(2)}"${dash}/>`
        );
      });
    });
    parts.push(`</g>`);
  }
  if (style.showIds || style.showTimes) {
    parts.push(`<g id="Labels" fill="${INK}">`);
    list.forEach((art) => {
      const shift = style.interpretive ? (art.id % 5 - 2) * style.separate : 0;
      const off = offsetVector(art.lines[0] || [], map, shift);
      if (style.showIds) {
        const anchor = (art.lines[0] && art.lines[0][0]) || art.stops[0] || (art.labels && art.labels[0]);
        if (anchor) {
          const [x, y] = map(anchor);
          parts.push(
            `<text id="vehicle-${art.id}-id" x="${(x + off[0] + 4).toFixed(2)}" y="${(y + off[1] - 4).toFixed(2)}" font-family="Helvetica, Arial, sans-serif" font-size="12">${art.id}</text>`
          );
        }
      }
      if (style.showTimes) {
        art.labels.forEach((label, index) => {
          const [x, y] = map(label);
          const text = formatClock(realSeconds(label.time, video));
          parts.push(
            `<text id="vehicle-${art.id}-time-${index}" x="${(x + off[0] + 4).toFixed(2)}" y="${(y + off[1] + 14).toFixed(2)}" font-family="Times New Roman, Times, serif" font-size="11">${text}</text>`
          );
        });
      }
    });
    parts.push(`</g>`);
  }
  parts.push(`<g id="Title" fill="${INK}">`);
  parts.push(
    `<text x="90" y="78" font-family="Times New Roman, Times, serif" font-size="42" font-style="italic">In Passing</text>`
  );
  parts.push(
    `<text x="90" y="112" font-family="Helvetica, Arial, sans-serif" font-size="14" letter-spacing="2">${esc(title.toUpperCase())}  ${esc(span)}</text>`
  );
  if (space === "plan" && !(state.cal && state.cal.ok)) {
    const reason = state.cal && state.cal.reason ? state.cal.reason : "Mark the ground before the overhead view can be drawn.";
    parts.push(
      `<text x="90" y="220" font-family="Times New Roman, Times, serif" font-size="22">${esc(reason)}</text>`
    );
  }
  const kept = list.length;
  const footer = style.showUncertain
    ? `${kept} paths · ground at the base of each vehicle · dashed lines were not seen`
    : `${kept} paths · ground at the base of each vehicle`;
  parts.push(
    `<text x="72" y="${vbH - 36}" font-family="Helvetica, Arial, sans-serif" font-size="13">${esc(footer)}</text>`
  );
  parts.push(`</g>`);
  if (style.cropMarks) {
    parts.push(`<g id="Crop-marks" stroke="${INK}" stroke-width="0.6" fill="none">`);
    const m = 28;
    const len = 16;
    const corners = [
      [m, m, 1, 1],
      [vbW - m, m, -1, 1],
      [m, vbH - m, 1, -1],
      [vbW - m, vbH - m, -1, -1],
    ];
    corners.forEach(([x, y, sx, sy]) => {
      parts.push(`<path d="M${x} ${y + sy * 8} L${x} ${y + sy * (8 + len)} M${x + sx * 8} ${y} L${x + sx * (8 + len)} ${y}"/>`);
    });
    parts.push(`</g>`);
  }
  parts.push(`</svg>`);
  return parts.join("\n");
}

export function posterFilename(which, video) {
  if (which === "hour") return "in-passing-the-hour.svg";
  return `in-passing-${spanLabel(which, video).replace("–", "-").replace(/:/g, "")}.svg`;
}
