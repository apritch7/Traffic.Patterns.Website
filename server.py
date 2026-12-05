"""Local studio server for IN PASSING. The original time-lapse is only ever read."""

from __future__ import annotations

import json
import threading
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_file

from tracker import Cancelled, analyze, probe_video

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
UPLOADS = DATA / "uploads"
ORIGINAL = ROOT / "timelapse.mov"

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024 * 1024

CANCEL = threading.Event()
RUN_LOCK = threading.Lock()
PROGRESS = {
    "running": False,
    "fraction": 0,
    "message": "",
    "frame": 0,
    "total": 0,
    "vehicles": 0,
    "error": None,
}

DEFAULT_STYLE = {
    "smoothing": 0,
    "opacity": 0.62,
    "weight": 1.35,
    "showStops": True,
    "showLongStops": True,
    "showArrows": False,
    "showIds": False,
    "showTimes": False,
    "showUncertain": True,
    "showBrief": False,
    "minDwellSec": 20,
    "longDwellSec": 180,
    "colorMode": "ink",
    "showReference": True,
    "cropToPaths": True,
    "interpretive": False,
    "separate": 0,
    "speedWeight": False,
    "paper": True,
    "cropMarks": False,
    "embedPlan": False,
}


def project_path():
    return DATA / "project.json"


def load_project():
    path = project_path()
    if path.exists():
        return json.loads(path.read_text())
    return default_project()


def movement_record(project):
    video = project.get("video") or {}
    duration = float(video.get("durationSec") or 0)
    real = float(video.get("realDurationSec") or 0)
    vehicles = []
    for track in project.get("tracks") or []:
        if track.get("hidden") or track.get("suppressed") or not track.get("points"):
            continue
        points = []
        for point in track["points"]:
            observed = (point["time"] / duration) * real if duration else 0
            points.append(
                {
                    "frame": point["frame"],
                    "videoSeconds": round(float(point["time"]), 4),
                    "observedSeconds": round(observed, 2),
                    "x": round(float(point["x"]), 5),
                    "y": round(float(point["y"]), 5),
                    "gapBefore": bool(point.get("gapBefore")),
                }
            )
        vehicles.append(
            {
                "id": track["id"],
                "type": track.get("cls"),
                "manual": bool(track.get("manual")),
                "points": points,
            }
        )
    return {
        "source": video.get("source", "timelapse.mov"),
        "video": {
            "width": video.get("width"),
            "height": video.get("height"),
            "fps": video.get("fps"),
            "frameCount": video.get("frameCount"),
            "durationSec": video.get("durationSec"),
            "realDurationSec": video.get("realDurationSec"),
        },
        "roi": project.get("roi"),
        "stabilization": project.get("stabilization"),
        "vehicles": vehicles,
    }


def save_project(project):
    DATA.mkdir(parents=True, exist_ok=True)
    tmp = DATA / "project.json.tmp"
    tmp.write_text(json.dumps(project, indent=2))
    tmp.replace(project_path())
    record = DATA / "movement.json.tmp"
    record.write_text(json.dumps(movement_record(project)))
    record.replace(DATA / "movement.json")


def default_project():
    video = probe_video(ORIGINAL) if ORIGINAL.exists() else {
        "width": 1080,
        "height": 1500,
        "fps": 30,
        "frameCount": 0,
        "durationSec": 0,
    }
    video["source"] = "timelapse.mov"
    video["realDurationSec"] = 3600
    return {
        "version": 1,
        "title": "In Passing",
        "video": video,
        "roi": [[0, 0.675], [1, 0.675], [1, 0.935], [0, 0.935]],
        "tracks": [],
        "calibration": {
            "camera": [None, None, None, None],
            "plan": [None, None, None, None],
            "reference": None,
        },
        "stabilization": None,
        "analysis": None,
        "style": dict(DEFAULT_STYLE),
    }


def resolve_video(project):
    source = project.get("video", {}).get("source", "timelapse.mov")
    if source == "timelapse.mov":
        return ORIGINAL
    candidate = UPLOADS / Path(source).name
    if candidate.exists():
        return candidate
    abort(404, "That video is not in the studio folder.")


def reference_file():
    if not DATA.exists():
        return None
    for path in sorted(DATA.glob("reference.*")):
        if path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}:
            return path
    return None


@app.after_request
def no_cache(response):
    if request.path == "/" or request.path.startswith("/js") or request.path.startswith("/css") or request.path.startswith("/api/project"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/")
def index():
    return send_file(ROOT / "index.html")


@app.get("/sketch.jpg")
def sketch():
    path = ROOT / "sketch.jpg"
    if not path.exists():
        abort(404)
    return send_file(path, mimetype="image/jpeg")


@app.get("/editor")
@app.get("/editor.html")
def editor():
    return send_file(ROOT / "editor.html")


SIM_FILE = DATA / "simulation.json"


@app.get("/api/simulation")
def get_simulation():
    if not SIM_FILE.exists():
        abort(404)
    return send_file(SIM_FILE, mimetype="application/json", conditional=True)


@app.post("/api/simulation")
def post_simulation():
    body = request.get_json(force=True)
    if not isinstance(body, dict) or "seed" not in body:
        abort(400, "The simulation settings are incomplete.")
    DATA.mkdir(parents=True, exist_ok=True)
    SIM_FILE.write_text(json.dumps(body, indent=2) + "\n")
    return jsonify({"ok": True})


@app.get("/api/movement")
def movement():
    path = DATA / "movement.json"
    if not path.exists():
        abort(404)
    return send_file(path, mimetype="application/json", conditional=True)


def _pairs(value):
    if not isinstance(value, list) or len(value) < 4:
        return None
    pairs = []
    for point in value[:8]:
        if point is None:
            pairs.append(None)
            continue
        if not isinstance(point, (list, tuple)) or len(point) != 2:
            return None
        x = float(point[0])
        y = float(point[1])
        if not (x == x and y == y):
            return None
        pairs.append([x, y])
    return pairs


@app.get("/api/calibration")
def get_calibration():
    project = load_project()
    calibration = project.get("calibration") or {}
    return jsonify({"camera": calibration.get("camera"), "plan": calibration.get("plan")})


@app.post("/api/calibration")
def post_calibration():
    body = request.get_json(force=True)
    camera = _pairs(body.get("camera"))
    plan = _pairs(body.get("plan"))
    if camera is None or plan is None:
        abort(400, "Four camera points and four plan points are required.")
    project = load_project()
    project.setdefault("calibration", {})
    project["calibration"]["camera"] = camera
    project["calibration"]["plan"] = plan
    save_project(project)
    return jsonify({"ok": True})


@app.get("/css/<path:name>")
def css(name):
    path = (ROOT / "css" / name).resolve()
    if not str(path).startswith(str((ROOT / "css").resolve())) or not path.exists():
        abort(404)
    return send_file(path)


@app.get("/js/<path:name>")
def js(name):
    path = (ROOT / "js" / name).resolve()
    if not str(path).startswith(str((ROOT / "js").resolve())) or not path.exists():
        abort(404)
    return send_file(path)


@app.get("/api/project")
def get_project():
    project = load_project()
    ref = reference_file()
    project.setdefault("calibration", {})
    project["calibration"]["reference"] = ref.name if ref else None
    return jsonify(project)


@app.post("/api/project")
def post_project():
    project = request.get_json(force=True)
    if not isinstance(project, dict) or "tracks" not in project or "video" not in project:
        abort(400, "The project file is incomplete.")
    source = project.get("video", {}).get("source", "timelapse.mov")
    if source != "timelapse.mov":
        project["video"]["source"] = "uploads/" + Path(source).name
    else:
        project["video"]["source"] = "timelapse.mov"
    save_project(project)
    return jsonify({"ok": True})


@app.get("/api/video")
def get_video():
    project = load_project()
    path = resolve_video(project)
    if not path.exists():
        abort(404)
    mime = "video/quicktime" if path.suffix.lower() == ".mov" else "video/mp4"
    return send_file(path, mimetype=mime, conditional=True)


@app.post("/api/upload")
def upload_video():
    file = request.files.get("file")
    if not file or not file.filename:
        abort(400, "Choose a video file.")
    suffix = Path(file.filename).suffix.lower()
    if suffix not in {".mov", ".mp4", ".m4v", ".webm"}:
        abort(400, "Use a .mov, .mp4, .m4v, or .webm file.")
    UPLOADS.mkdir(parents=True, exist_ok=True)
    name = Path(file.filename).name
    dest = UPLOADS / name
    file.save(dest)
    if dest.resolve() == ORIGINAL.resolve():
        abort(400, "The original time-lapse stays untouched.")
    project = load_project()
    meta = probe_video(dest)
    project["video"] = {
        **meta,
        "source": f"uploads/{name}",
        "realDurationSec": project.get("video", {}).get("realDurationSec", 3600),
    }
    project["tracks"] = [t for t in project.get("tracks", []) if t.get("manual")]
    project["analysis"] = None
    project["stabilization"] = None
    save_project(project)
    return jsonify(project)


@app.post("/api/use-original")
def use_original():
    if not ORIGINAL.exists():
        abort(404, "timelapse.mov is not in the project folder.")
    project = load_project()
    meta = probe_video(ORIGINAL)
    kept_real = project.get("video", {}).get("realDurationSec", 3600)
    project["video"] = {**meta, "source": "timelapse.mov", "realDurationSec": kept_real}
    project["tracks"] = [t for t in project.get("tracks", []) if t.get("manual")]
    project["analysis"] = None
    project["stabilization"] = None
    save_project(project)
    return jsonify(project)


@app.post("/api/reference")
def upload_reference():
    file = request.files.get("file")
    if not file or not file.filename:
        abort(400, "Choose an image.")
    suffix = Path(file.filename).suffix.lower()
    if suffix not in {".jpg", ".jpeg", ".png", ".webp"}:
        abort(400, "Use a jpg, png, or webp image.")
    DATA.mkdir(parents=True, exist_ok=True)
    for old in DATA.glob("reference.*"):
        old.unlink()
    ext = ".jpg" if suffix in {".jpg", ".jpeg"} else suffix
    dest = DATA / f"reference{ext}"
    file.save(dest)
    project = load_project()
    project.setdefault("calibration", {})
    project["calibration"]["reference"] = dest.name
    save_project(project)
    return jsonify({"ok": True, "name": dest.name})


@app.delete("/api/reference")
def delete_reference():
    for old in DATA.glob("reference.*"):
        old.unlink()
    project = load_project()
    project.setdefault("calibration", {})
    project["calibration"]["reference"] = None
    save_project(project)
    return jsonify({"ok": True})


@app.get("/api/reference")
def get_reference():
    path = reference_file()
    if not path:
        abort(404)
    return send_file(path, conditional=True)


@app.get("/api/progress")
def get_progress():
    return jsonify(PROGRESS)


@app.post("/api/cancel")
def cancel():
    CANCEL.set()
    return jsonify({"ok": True})


def _run_analysis(video, roi, conf, real_duration):
    global PROGRESS
    try:
        result = analyze(video, roi, conf, real_duration, PROGRESS, CANCEL)
        with RUN_LOCK:
            current = load_project()
            manual = [t for t in current.get("tracks", []) if t.get("manual")]
            used = {t["id"] for t in manual}
            next_id = max(used or {0}) + 1
            auto = result["tracks"]
            for track in auto:
                while track["id"] in used:
                    track["id"] = next_id
                    next_id += 1
                used.add(track["id"])
            current["tracks"] = auto + manual
            current["roi"] = result["roi"]
            source = current.get("video", {}).get("source", "timelapse.mov")
            current["video"] = {**result["videoMeta"], "source": source}
            current["stabilization"] = result["stabilization"]
            current["analysis"] = result["analysis"]
            save_project(current)
        PROGRESS.update(
            {
                "running": False,
                "fraction": 1,
                "message": f"Kept {sum(1 for t in result['tracks'] if not t['suppressed'])} vehicles.",
                "vehicles": len(result["tracks"]),
                "error": None,
            }
        )
    except Cancelled:
        PROGRESS.update({"running": False, "fraction": 0, "message": "Reading stopped.", "error": None})
    except Exception as exc:
        PROGRESS.update({"running": False, "fraction": 0, "message": "Reading failed.", "error": str(exc)})
        print("[in passing] analysis failed:", exc, flush=True)


@app.post("/api/analyze")
def start_analysis():
    if PROGRESS.get("running"):
        return jsonify({"ok": False, "message": "A reading is already underway."}), 409
    body = request.get_json(force=True) or {}
    project = load_project()
    video = resolve_video(project)
    roi = body.get("roi") or project.get("roi")
    conf = float(body.get("conf") or 0.25)
    conf = min(0.8, max(0.05, conf))
    real_duration = float(body.get("realDurationSec") or project["video"].get("realDurationSec") or 3600)
    project["roi"] = roi
    project["video"]["realDurationSec"] = real_duration
    save_project(project)
    CANCEL.clear()
    PROGRESS.update(
        {
            "running": True,
            "fraction": 0.01,
            "message": "Opening the footage",
            "frame": 0,
            "total": project["video"].get("frameCount") or 0,
            "vehicles": 0,
            "error": None,
        }
    )
    thread = threading.Thread(
        target=_run_analysis,
        args=(video, roi, conf, real_duration),
        daemon=True,
    )
    thread.start()
    return jsonify({"ok": True})


if __name__ == "__main__":
    DATA.mkdir(parents=True, exist_ok=True)
    print("IN PASSING  →  http://127.0.0.1:5179", flush=True)
    app.run(host="127.0.0.1", port=5179, threaded=True, debug=False)
