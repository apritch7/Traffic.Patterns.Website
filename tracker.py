"""Detect and follow vehicles in the gas-station time-lapse.

Detections come from YOLOv8. Identity is joined only when the next sighting
is a plausible continuation: close enough for this sped-up footage, similar
in color, and not confused with another vehicle. Missing frames stay missing.
"""

from __future__ import annotations

import os
from collections import Counter
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent
MODEL_DIR = ROOT / "data" / "models"
CLASSES = {2: "car", 3: "motorcycle", 5: "bus", 7: "truck"}
MAX_PX_PER_FRAME = 520
MAX_MISSED = 6


class Cancelled(Exception):
    pass


def probe_video(path: Path) -> dict:
    import av

    container = av.open(str(path))
    stream = container.streams.video[0]
    fps = float(stream.average_rate) if stream.average_rate else 30.0
    frames = stream.frames or 0
    if stream.duration is not None and stream.time_base is not None:
        duration = float(stream.duration * stream.time_base)
    else:
        duration = 0.0
    width = stream.codec_context.width
    height = stream.codec_context.height
    container.close()
    if frames <= 0 and duration:
        frames = int(round(duration * fps))
    if duration <= 0 and frames:
        duration = frames / fps
    return {
        "width": int(width),
        "height": int(height),
        "fps": fps,
        "frameCount": int(frames),
        "durationSec": duration,
    }


def _point_in_poly(x, y, poly):
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-9) + xi):
            inside = not inside
        j = i
    return inside


def _dist_to_edges(x, y, poly):
    best = 1e9
    for i in range(len(poly)):
        ax, ay = poly[i]
        bx, by = poly[(i + 1) % len(poly)]
        dx, dy = bx - ax, by - ay
        len2 = dx * dx + dy * dy
        if len2 <= 1e-9:
            best = min(best, ((x - ax) ** 2 + (y - ay) ** 2) ** 0.5)
            continue
        t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / len2))
        px, py = ax + t * dx, ay + t * dy
        best = min(best, ((x - px) ** 2 + (y - py) ** 2) ** 0.5)
    return best


def inside_roi(nx, ny, roi, width, height):
    if len(roi) < 3:
        return True
    if _point_in_poly(nx, ny, roi):
        return True
    poly = [(p[0] * width, p[1] * height) for p in roi]
    return _dist_to_edges(nx * width, ny * height, poly) < 4


def _histogram(image, box):
    h, w = image.shape[:2]
    x1, y1, x2, y2 = [int(round(v)) for v in box]
    x1 = max(0, min(w - 1, x1))
    x2 = max(0, min(w, x2))
    y1 = max(0, min(h - 1, y1))
    y2 = max(0, min(h, y2))
    if x2 - x1 < 8 or y2 - y1 < 8:
        return None
    crop = image[y1:y2, x1:x2]
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1], None, [12, 8], [0, 180, 0, 256])
    cv2.normalize(hist, hist)
    return hist


def _hist_sim(a, b):
    if a is None or b is None:
        return None
    return float(cv2.compareHist(a, b, cv2.HISTCMP_CORREL))


def _load_model():
    import torch
    from ultralytics import YOLO

    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    weights = MODEL_DIR / "yolov8n.pt"
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    cwd = os.getcwd()
    os.chdir(MODEL_DIR)
    try:
        model = YOLO(str(weights if weights.exists() else "yolov8n.pt"))
    finally:
        os.chdir(cwd)
    return model, device


def _measure_shift(reference, gray_band):
    a = reference.astype(np.float32)
    b = gray_band.astype(np.float32)
    (sx, sy), response = cv2.phaseCorrelate(a, b)
    return float(sx), float(sy), float(response)


def analyze(video_path, roi, conf, real_duration, progress, cancel_event):
    import av
    import torch

    video_path = Path(video_path)
    meta = probe_video(video_path)
    width, height = meta["width"], meta["height"]
    fps = meta["fps"]
    progress.update(
        {
            "running": True,
            "fraction": 0.02,
            "message": "Loading the detector",
            "frame": 0,
            "total": meta["frameCount"],
            "vehicles": 0,
            "error": None,
        }
    )
    model, device = _load_model()
    roi = roi or [[0, 0.675], [1, 0.675], [1, 0.935], [0, 0.935]]
    ys = [p[1] for p in roi]
    top = max(0.0, min(ys) - 0.08)
    y0 = int(height * top)

    container = av.open(str(video_path))
    stream = container.streams.video[0]
    stream.thread_type = "AUTO"

    active = []
    finished = []
    next_id = 1
    shifts = {}
    reference = None
    band_scale = None
    max_shift = 0.0
    shift_samples = []

    total = meta["frameCount"] or 1
    seen = 0

    try:
        with torch.inference_mode():
            for i, frame in enumerate(container.decode(stream)):
                if cancel_event.is_set():
                    raise Cancelled()
                image = frame.to_ndarray(format="bgr24")
                if image.shape[1] != width or image.shape[0] != height:
                    height, width = image.shape[0], image.shape[1]
                gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
                y_a = int(height * 0.40)
                y_b = int(height * 0.58)
                band = cv2.resize(gray[y_a:y_b, :], (320, 48), interpolation=cv2.INTER_AREA)
                if reference is None:
                    reference = band
                    band_scale = (width / 320.0, (y_b - y_a) / 48.0)
                    dx = dy = 0.0
                else:
                    sx, sy, response = _measure_shift(reference, band)
                    if response < 0.12:
                        dx = dy = 0.0
                    else:
                        dx = sx * band_scale[0]
                        dy = sy * band_scale[1]
                        if abs(dx) > 24 or abs(dy) > 24:
                            dx = dy = 0.0
                shifts[i] = (dx, dy)
                mag = (dx * dx + dy * dy) ** 0.5
                max_shift = max(max_shift, mag)
                shift_samples.append(mag)

                crop = image[y0:, :]
                results = model.predict(
                    source=crop,
                    classes=list(CLASSES.keys()),
                    conf=float(conf),
                    imgsz=960,
                    device=device,
                    verbose=False,
                    max_det=40,
                    agnostic_nms=True,
                )
                dets = []
                boxes = results[0].boxes
                if boxes is not None and len(boxes):
                    xyxy = boxes.xyxy.cpu().numpy()
                    confs = boxes.conf.cpu().numpy()
                    clss = boxes.cls.cpu().numpy().astype(int)
                    for box, score, cls_id in zip(xyxy, confs, clss):
                        x1, y1, x2, y2 = box
                        y1 += y0
                        y2 += y0
                        bh = y2 - y1
                        bw = x2 - x1
                        if bh < 18 or bw < 16:
                            continue
                        if bh > bw * 1.35 and bh > 160:
                            continue
                        raw_x = (x1 + x2) * 0.5
                        raw_y = y2
                        if not inside_roi(raw_x / width, raw_y / height, roi, width, height):
                            continue
                        nx = float((raw_x - dx) / width)
                        ny = float((raw_y - dy) / height)
                        full_box = (float(x1), float(y1), float(x2), float(y2))
                        hist = _histogram(image, full_box)
                        t = float(frame.time) if frame.time is not None else i / fps
                        dets.append(
                            {
                                "x": nx,
                                "y": ny,
                                "bbox": [
                                    float((x1 - dx) / width),
                                    float((y1 - dy) / height),
                                    float(bw / width),
                                    float(bh / height),
                                ],
                                "conf": float(score),
                                "cls": CLASSES.get(int(cls_id), "car"),
                                "time": t,
                                "frame": i,
                                "gapBefore": False,
                                "hist": hist,
                                "sx": nx,
                                "sy": ny,
                            }
                        )
                dets.sort(key=lambda det: det["conf"], reverse=True)
                unique = []
                for det in dets:
                    close = False
                    for kept in unique:
                        if ((det["x"] - kept["x"]) * width) ** 2 + ((det["y"] - kept["y"]) * height) ** 2 < 50 ** 2:
                            close = True
                            break
                    if not close:
                        unique.append(det)
                dets = unique
                _associate(active, finished, dets, i, width, height)
                for det_index, det in enumerate(dets):
                    if det.get("_used"):
                        continue
                    point = {k: v for k, v in det.items() if k not in ("hist", "_used", "sx", "sy")}
                    active.append(
                        {
                            "id": next_id,
                            "points": [point],
                            "hist": det["hist"],
                            "manual": False,
                            "hidden": False,
                        }
                    )
                    next_id += 1
                still = []
                for track in active:
                    if i - track["points"][-1]["frame"] > MAX_MISSED:
                        finished.append(track)
                    else:
                        still.append(track)
                active = still
                seen = i + 1
                if i % 5 == 0 or i == 0:
                    progress.update(
                        {
                            "running": True,
                            "fraction": min(0.98, seen / max(total, seen)),
                            "message": f"Reading frame {seen:,} of {max(total, seen):,}",
                            "frame": seen,
                            "total": max(total, seen),
                            "vehicles": len(finished) + len(active),
                            "error": None,
                        }
                    )
                if i and i % 100 == 0:
                    print(f"[in passing] frame {seen}  vehicles {len(finished) + len(active)}", flush=True)
    finally:
        container.close()

    finished.extend(active)
    apply_motion = max_shift >= 2.5
    # Points were stored already in stabilized coordinates. If the camera
    # barely moved, put them back in the original frame so sub-pixel noise
    # from the measurement is not baked in.
    if not apply_motion:
        for track in finished:
            for point in track["points"]:
                dx, dy = shifts.get(point["frame"], (0.0, 0.0))
                point["x"] = float(point["x"] + dx / width)
                point["y"] = float(point["y"] + dy / height)
                box = point["bbox"]
                box[0] = float(box[0] + dx / width)
                box[1] = float(box[1] + dy / height)

    tracks = []
    for track in finished:
        points = sorted(track["points"], key=lambda p: p["frame"])
        if not points:
            continue
        if points[0].get("gapBefore"):
            points[0]["gapBefore"] = False
        counts = Counter(p["cls"] for p in points)
        cls = counts.most_common(1)[0][0]
        displacement = 0.0
        origin = points[0]
        for point in points:
            displacement = max(
                displacement,
                ((point["x"] - origin["x"]) * width) ** 2 + ((point["y"] - origin["y"]) * height) ** 2,
            )
        displacement **= 0.5
        span = points[-1]["frame"] - points[0]["frame"]
        # A real stop lasts. A pump or a one-frame flicker sits still and vanishes.
        suppressed = (
            len(points) < 2
            or (len(points) < 3 and displacement < 28)
            or (displacement < 22 and span < 20)
        )
        clean_points = []
        for point in points:
            clean_points.append(
                {
                    "frame": int(point["frame"]),
                    "time": float(point["time"]),
                    "x": float(point["x"]),
                    "y": float(point["y"]),
                    "bbox": [float(v) for v in point["bbox"]],
                    "conf": float(point["conf"]),
                    "cls": point["cls"],
                    "gapBefore": bool(point["gapBefore"]),
                    "manual": False,
                }
            )
        tracks.append(
            {
                "id": int(track["id"]),
                "cls": cls,
                "points": clean_points,
                "manual": False,
                "hidden": False,
                "suppressed": bool(suppressed),
            }
        )

    tracks.sort(key=lambda t: (t["points"][0]["frame"], t["id"]))
    for index, track in enumerate(tracks, start=1):
        track["id"] = index

    samples = sorted(shift_samples) or [0.0]
    median_shift = samples[len(samples) // 2]
    if apply_motion:
        note = (
            f"The camera drifted by as much as {max_shift:.1f} pixels. "
            "Positions are held to the opening frame."
        )
    else:
        note = (
            f"The camera holds still (movement stays under {max_shift:.1f} pixels). "
            "No vibration correction was applied."
        )
    meta.update(
        {
            "width": width,
            "height": height,
            "frameCount": seen,
            "realDurationSec": float(real_duration),
        }
    )
    return {
        "videoMeta": meta,
        "tracks": tracks,
        "roi": roi,
        "stabilization": {
            "applied": bool(apply_motion),
            "maxShiftPx": round(max_shift, 2),
            "medianShiftPx": round(float(median_shift), 2),
            "note": note,
        },
        "analysis": {
            "model": "yolov8n",
            "tracker": "gated nearest-neighbor with color check",
            "imgsz": 960,
            "conf": float(conf),
            "frames": seen,
            "device": device,
            "classes": ["car", "truck", "motorcycle", "bus"],
        },
    }


def _associate(active, finished, dets, frame_index, width, height):
    pool = [t for t in active if frame_index - t["points"][-1]["frame"] <= MAX_MISSED]
    pairs = []
    for ti, track in enumerate(pool):
        last = track["points"][-1]
        dt = max(1, frame_index - last["frame"])
        for di, det in enumerate(dets):
            dist = (
                (last["x"] - det["sx"]) * width
            ) ** 2 + ((last["y"] - det["sy"]) * height) ** 2
            dist = dist ** 0.5
            if dist > MAX_PX_PER_FRAME * dt:
                continue
            sim = _hist_sim(track.get("hist"), det.get("hist"))
            if dist > 90 * dt and (sim is None or sim < 0.45):
                continue
            if sim is not None and sim < 0.2 and dist > 36:
                continue
            cost = dist / (MAX_PX_PER_FRAME * dt)
            if sim is not None:
                cost += (1.0 - sim) * 0.45
            pairs.append((cost, dist, sim if sim is not None else -1.0, ti, di, dt))
    pairs.sort(key=lambda item: item[0])
    used_t = set()
    used_d = set()
    for cost, dist, sim, ti, di, dt in pairs:
        if ti in used_t or di in used_d:
            continue
        ambiguous = False
        if dist > 80:
            for cost2, _, _, ti2, di2, _ in pairs:
                if cost2 > cost * 1.28 and cost2 > cost + 0.05:
                    break
                if ti2 == ti and di2 != di and di2 not in used_d:
                    ambiguous = True
                    break
                if di2 == di and ti2 != ti and ti2 not in used_t:
                    ambiguous = True
                    break
        if ambiguous:
            continue
        used_t.add(ti)
        used_d.add(di)
        det = dets[di]
        det["_used"] = True
        missed = frame_index - pool[ti]["points"][-1]["frame"] - 1
        point = {k: v for k, v in det.items() if k not in ("hist", "_used", "sx", "sy")}
        point["frame"] = frame_index
        point["gapBefore"] = bool(missed >= 2 or (missed >= 1 and dist > 180) or (sim >= 0 and sim < 0.5 and dist > 80))
        pool[ti]["points"].append(point)
        pool[ti]["hist"] = det.get("hist")
