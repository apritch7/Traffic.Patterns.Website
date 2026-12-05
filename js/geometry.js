/** Ground-plane math for IN PASSING. Coordinates stay explicit and reversible. */

export function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => row.concat(b[i]));
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-10) return null;
    const tmp = M[col];
    M[col] = M[pivot];
    M[pivot] = tmp;
    const div = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row) => row[n]);
}

function mul3(A, B) {
  const C = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      C[r * 3 + c] =
        A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c];
    }
  }
  return C;
}

export function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) return null;
  const invDet = 1 / det;
  return [A * invDet, D * invDet, G * invDet, B * invDet, E * invDet, H * invDet, C * invDet, F * invDet, I * invDet];
}

function normalizePoints(pts) {
  let cx = 0;
  let cy = 0;
  pts.forEach((p) => {
    cx += p[0];
    cy += p[1];
  });
  cx /= pts.length;
  cy /= pts.length;
  let dist = 0;
  pts.forEach((p) => {
    dist += Math.hypot(p[0] - cx, p[1] - cy);
  });
  dist /= pts.length;
  const s = Math.SQRT2 / (dist || 1);
  const T = [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1];
  const npts = pts.map((p) => [(p[0] - cx) * s, (p[1] - cy) * s]);
  return { T, npts };
}

/** Homography mapping src pixel points to dst pixel points. At least 4 pairs. */
export function homography(src, dst) {
  if (src.length < 4 || src.length !== dst.length) return null;
  const ns = normalizePoints(src);
  const nd = normalizePoints(dst);
  const rows = [];
  const rhs = [];
  for (let i = 0; i < ns.npts.length; i++) {
    const [x, y] = ns.npts[i];
    const [u, v] = nd.npts[i];
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    rhs.push(u);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    rhs.push(v);
  }
  let h;
  if (rows.length === 8) {
    h = solveLinear(rows, rhs);
  } else {
    const ata = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const atb = new Array(8).fill(0);
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < 8; c++) {
        atb[c] += rows[r][c] * rhs[r];
        for (let k = 0; k < 8; k++) ata[c][k] += rows[r][c] * rows[r][k];
      }
    }
    h = solveLinear(ata, atb);
  }
  if (!h || h.some((v) => !Number.isFinite(v))) return null;
  const Hn = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  const invDst = invert3(nd.T);
  if (!invDst) return null;
  const H = mul3(mul3(invDst, Hn), ns.T);
  if (H.some((v) => !Number.isFinite(v))) return null;
  return H;
}

export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-8) return null;
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

export function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 0.0) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function distanceToEdges(x, y, poly) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    best = Math.min(best, pointSegmentDistance(x, y, a[0], a[1], b[0], b[1]));
  }
  return best;
}

export function pointSegmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function segmentsIntersect(a, b, c, d) {
  function cross(p, q, r) {
    return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  }
  function onSeg(p, q, r) {
    return (
      Math.min(p[0], r[0]) - 1e-9 <= q[0] &&
      q[0] <= Math.max(p[0], r[0]) + 1e-9 &&
      Math.min(p[1], r[1]) - 1e-9 <= q[1] &&
      q[1] <= Math.max(p[1], r[1]) + 1e-9
    );
  }
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  if (Math.abs(d1) < 1e-9 && onSeg(c, a, d)) return true;
  if (Math.abs(d2) < 1e-9 && onSeg(c, b, d)) return true;
  if (Math.abs(d3) < 1e-9 && onSeg(a, c, b)) return true;
  if (Math.abs(d4) < 1e-9 && onSeg(a, d, b)) return true;
  return false;
}

export function polygonSelfIntersects(poly) {
  const n = poly.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      if (Math.abs(i - j) <= 1) continue;
      if (i === 0 && j === n - 1) continue;
      const c = poly[j];
      const d = poly[(j + 1) % n];
      if (segmentsIntersect(a, b, c, d)) return true;
    }
  }
  return false;
}

export function polygonArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const c = poly[i];
    const n = poly[(i + 1) % poly.length];
    a += c[0] * n[1] - n[0] * c[1];
  }
  return Math.abs(a) / 2;
}

export function buildCalibration(calibration, video, planW, planH) {
  const cam = [];
  const plan = [];
  const n = Math.min(calibration.camera.length, calibration.plan.length);
  for (let i = 0; i < n; i++) {
    const c = calibration.camera[i];
    const p = calibration.plan[i];
    if (!c || !p) continue;
    cam.push([c[0] * video.width, c[1] * video.height]);
    plan.push([p[0] * planW, p[1] * planH]);
  }
  if (cam.length < 4) {
    return { ok: false, reason: "Place at least four pairs of ground points." };
  }
  if (polygonSelfIntersects(cam) || polygonSelfIntersects(plan)) {
    return {
      ok: false,
      reason: "Click the corners in the same order around the outside of the ground, on both views.",
    };
  }
  if (polygonArea(cam) < 800 || polygonArea(plan) < 400) {
    return { ok: false, reason: "The marked ground is too small to define a plane." };
  }
  const H = homography(cam, plan);
  if (!H) return { ok: false, reason: "Those points do not define a stable ground plane." };
  const inverse = invert3(H);
  if (!inverse) return { ok: false, reason: "Those points do not define a stable ground plane." };
  const camNorm = cam.map((p) => [p[0] / video.width, p[1] / video.height]);
  const planNorm = plan.map((p) => [p[0] / planW, p[1] / planH]);
  let err = 0;
  for (let i = 0; i < cam.length; i++) {
    const back = applyH(H, cam[i][0], cam[i][1]);
    if (!back) return { ok: false, reason: "Those points do not define a stable ground plane." };
    err += Math.hypot(back[0] - plan[i][0], back[1] - plan[i][1]);
  }
  err /= cam.length;
  if (err > 3) {
    return { ok: false, reason: "The pairs do not land on top of each other. Check the order." };
  }
  return { ok: true, reason: "Ground plane is set.", H, inverse, cameraPoly: camNorm, planPoly: planNorm, error: err };
}

export function selfTestGeometry() {
  const src = [
    [0, 0],
    [100, 0],
    [100, 80],
    [0, 80],
  ];
  const dst = [
    [10, 20],
    [200, 30],
    [180, 160],
    [20, 140],
  ];
  const H = homography(src, dst);
  if (!H) return "homography failed";
  for (let i = 0; i < 4; i++) {
    const p = applyH(H, src[i][0], src[i][1]);
    if (!p || Math.hypot(p[0] - dst[i][0], p[1] - dst[i][1]) > 0.05) return "reprojection failed";
  }
  const inv = invert3(H);
  const back = applyH(inv, dst[2][0], dst[2][1]);
  if (!back || Math.hypot(back[0] - src[2][0], back[1] - src[2][1]) > 0.05) return "inverse failed";
  if (!pointInPolygon(50, 40, src)) return "inside failed";
  if (pointInPolygon(150, 40, src)) return "outside failed";
  return null;
}
