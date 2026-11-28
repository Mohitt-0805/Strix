"""Compute same-person and different-person cosine similarity distributions from index folders."""

import argparse
import csv
from dataclasses import dataclass
import json
from pathlib import Path
import sys
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from pipeline.contract import IndexResult
from scripts.run_eval import PersonInterval, load_people


PAIR_COLUMNS = [
    "label_a",
    "label_b",
    "clip_a",
    "t_a",
    "clip_b",
    "t_b",
    "cosine",
    "both_match_ready",
    "min_face_px",
]


@dataclass
class LabelledFace:
    """Single indexed face paired with its ground-truth person_label and quality metadata."""

    person_label: str
    clip_id: str
    t: float
    match_ready: bool
    face_px: float
    vec: Any


def load_clips_map(clips_map_arg: str) -> dict[str, str] | None:
    """Load optional clip mapping CSV, or return None for AUTO mode."""
    if not clips_map_arg or clips_map_arg.strip().upper() == "AUTO":
        return None
    map_path = Path(clips_map_arg)
    if not map_path.exists():
        raise ValueError(f"clips-map file not found: {map_path}")

    with map_path.open("r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        if reader.fieldnames is None or "clip" not in reader.fieldnames:
            raise ValueError(f"clips-map CSV must include a 'clip' column: {map_path}")
        key_col = next(
            (c for c in ("index_dir", "clip_id", "source") if c in reader.fieldnames),
            reader.fieldnames[0],
        )
        mapping: dict[str, str] = {}
        for row in reader:
            k = (row.get(key_col) or "").strip()
            v = (row.get("clip") or "").strip()
            if k and v:
                mapping[k] = v
                mapping[Path(k).name] = v
    return mapping


def _clip_matches(clip_ref: str, people_clip: str) -> bool:
    """Match a clip identifier against a people CSV clip entry by full string, basename, or stem."""
    if clip_ref == people_clip:
        return True
    p_ref = Path(clip_ref)
    p_ppl = Path(people_clip)
    return (p_ref.name == p_ppl.name) or (p_ref.stem == p_ppl.stem)


def lookup_person_label(
    clip_ref: str,
    t: float,
    people: list[PersonInterval],
) -> str | None:
    """Return unique person_label at timestamp t for clip_ref, or None if unlabelled/ambiguous."""
    matches = {
        iv.person_label
        for iv in people
        if _clip_matches(clip_ref, iv.clip) and (iv.t_start - 1e-6) <= t <= (iv.t_end + 1e-6)
    }
    if len(matches) == 1:
        return next(iter(matches))
    return None


def load_labelled_faces(
    index_dirs: list[Path],
    people: list[PersonInterval],
    clips_map: dict[str, str] | None = None,
    match_ready_only: bool = False,
) -> dict[str, Any]:
    """Load index.json + index.npz across folders and attach person_label via people CSV."""
    import numpy as np

    labelled: list[LabelledFace] = []
    total_faces = 0
    unlabelled_skipped = 0
    non_ready_skipped = 0

    for idx_dir in index_dirs:
        npz_path = idx_dir / "index.npz"
        json_path = idx_dir / "index.json"
        if not npz_path.exists() or not json_path.exists():
            raise FileNotFoundError(f"Index folder must contain index.npz and index.json: {idx_dir}")

        idx_res = IndexResult.model_validate_json(json_path.read_text(encoding="utf-8"))
        npz = np.load(npz_path)
        embeddings = np.asarray(npz["embeddings"], dtype=np.float32)
        raw_meta = npz["metadata_json"].item()
        metadata = json.loads(raw_meta.decode("utf-8") if isinstance(raw_meta, bytes) else str(raw_meta))

        clip_ref = idx_res.clip_id
        if clips_map is not None:
            clip_ref = (
                clips_map.get(str(idx_dir))
                or clips_map.get(idx_dir.name)
                or clips_map.get(idx_res.clip_id)
                or idx_res.clip_id
            )

        for row_i, meta in enumerate(metadata):
            total_faces += 1
            t_val = float(meta["t"])
            label = lookup_person_label(clip_ref, t_val, people)
            if label is None:
                unlabelled_skipped += 1
                continue

            is_ready = bool(meta.get("match_ready", False))
            if match_ready_only and not is_ready:
                non_ready_skipped += 1
                continue

            vec = np.asarray(embeddings[row_i], dtype=np.float32)
            norm = float(np.linalg.norm(vec))
            if norm > 0.0:
                vec = vec / norm

            box = meta.get("face_box") or [0.0, 0.0, 0.0, 0.0]
            face_px = max(0.0, float(box[2]) - float(box[0])) if len(box) >= 4 else 0.0

            labelled.append(
                LabelledFace(
                    person_label=label,
                    clip_id=idx_res.clip_id,
                    t=t_val,
                    match_ready=is_ready,
                    face_px=round(face_px, 2),
                    vec=vec,
                )
            )

    return {
        "faces": labelled,
        "total_faces": total_faces,
        "unlabelled_skipped": unlabelled_skipped,
        "non_ready_skipped": non_ready_skipped,
    }


def build_pairs(faces: list[LabelledFace], min_gap_sec: float = 10.0) -> list[dict[str, Any]]:
    """Create unordered face pairs respecting min_gap_sec on same-clip pairs."""
    import numpy as np

    pairs: list[dict[str, Any]] = []
    n = len(faces)
    for i in range(n):
        fa = faces[i]
        for j in range(i + 1, n):
            fb = faces[j]
            same_clip = fa.clip_id == fb.clip_id
            if same_clip and abs(fa.t - fb.t) < float(min_gap_sec):
                continue

            cos = float(max(-1.0, min(1.0, float(np.dot(fa.vec, fb.vec)))))
            pairs.append(
                {
                    "label_a": fa.person_label,
                    "label_b": fb.person_label,
                    "clip_a": fa.clip_id,
                    "t_a": round(fa.t, 3),
                    "clip_b": fb.clip_id,
                    "t_b": round(fb.t, 3),
                    "cosine": round(cos, 6),
                    "both_match_ready": bool(fa.match_ready and fb.match_ready),
                    "min_face_px": round(min(fa.face_px, fb.face_px), 2),
                    "same_person": fa.person_label == fb.person_label,
                    "same_clip": same_clip,
                }
            )
    return pairs


def compute_stats(values: list[float]) -> dict[str, Any]:
    """Return n, min, p5, p25, median, p75, p95, max and 'small sample' note when n < 30."""
    import numpy as np

    n = len(values)
    note = "small sample" if n < 30 else ""
    if n == 0:
        return {
            "n": 0,
            "min": None,
            "p5": None,
            "p25": None,
            "median": None,
            "p75": None,
            "p95": None,
            "max": None,
            "note": note,
        }

    arr = np.asarray(values, dtype=np.float64)
    p5, p25, p50, p75, p95 = np.percentile(arr, [5, 25, 50, 75, 95]).tolist()
    return {
        "n": n,
        "min": round(float(np.min(arr)), 4),
        "p5": round(float(p5), 4),
        "p25": round(float(p25), 4),
        "median": round(float(p50), 4),
        "p75": round(float(p75), 4),
        "p95": round(float(p95), 4),
        "max": round(float(np.max(arr)), 4),
        "note": note,
    }


def compute_cutoff_table(
    same_scores: list[float],
    diff_scores: list[float],
    cutoffs: list[float] | None = None,
) -> list[dict[str, Any]]:
    """Compute informational recall (SAME >= cutoff) and false match rate (DIFF >= cutoff)."""
    grid = cutoffs if cutoffs is not None else [round(0.2 + 0.05 * k, 2) for k in range(13)]
    n_same = len(same_scores)
    n_diff = len(diff_scores)
    rows: list[dict[str, Any]] = []

    for c in grid:
        same_hits = sum(1 for s in same_scores if s >= c)
        diff_hits = sum(1 for d in diff_scores if d >= c)
        recall = round(same_hits / n_same, 4) if n_same > 0 else None
        fmr = round(diff_hits / n_diff, 4) if n_diff > 0 else None

        notes: list[str] = []
        if n_same < 30:
            notes.append("same: small sample")
        if n_diff < 30:
            notes.append("diff: small sample")
        rows.append(
            {
                "cutoff": c,
                "same_n": n_same,
                "same_recall": recall,
                "diff_n": n_diff,
                "diff_fmr": fmr,
                "note": "; ".join(notes),
            }
        )
    return rows


def _fmt_val(v: float | None) -> str:
    return "-" if v is None else f"{v:.4f}"


def analyze_similarity(
    index_dirs: list[Path],
    people_csv: Path,
    clips_map_arg: str = "AUTO",
    match_ready_only: bool = False,
    min_gap_sec: float = 10.0,
    out_dir: Path = Path("data/outputs/similarity"),
) -> dict[str, Any]:
    """Run full similarity distribution analysis and write similarity_report.md and pairs.csv."""
    people = load_people(people_csv)
    clips_map = load_clips_map(clips_map_arg)
    loaded = load_labelled_faces(
        index_dirs=index_dirs,
        people=people,
        clips_map=clips_map,
        match_ready_only=match_ready_only,
    )
    faces: list[LabelledFace] = loaded["faces"]
    pairs = build_pairs(faces, min_gap_sec=min_gap_sec)

    same_all = [p["cosine"] for p in pairs if p["same_person"]]
    diff_all = [p["cosine"] for p in pairs if not p["same_person"]]

    slices: list[tuple[str, list[float]]] = [
        ("SAME person (overall)", same_all),
        ("DIFFERENT person (overall)", diff_all),
        ("SAME person | both match-ready", [p["cosine"] for p in pairs if p["same_person"] and p["both_match_ready"]]),
        ("SAME person | >=1 not match-ready", [p["cosine"] for p in pairs if p["same_person"] and not p["both_match_ready"]]),
        ("DIFFERENT person | both match-ready", [p["cosine"] for p in pairs if not p["same_person"] and p["both_match_ready"]]),
        ("DIFFERENT person | >=1 not match-ready", [p["cosine"] for p in pairs if not p["same_person"] and not p["both_match_ready"]]),
        ("SAME person | same-clip", [p["cosine"] for p in pairs if p["same_person"] and p["same_clip"]]),
        ("SAME person | cross-clip", [p["cosine"] for p in pairs if p["same_person"] and not p["same_clip"]]),
        ("DIFFERENT person | same-clip", [p["cosine"] for p in pairs if not p["same_person"] and p["same_clip"]]),
        ("DIFFERENT person | cross-clip", [p["cosine"] for p in pairs if not p["same_person"] and not p["same_clip"]]),
        ("SAME person | min_face_px < 60", [p["cosine"] for p in pairs if p["same_person"] and p["min_face_px"] < 60.0]),
        ("DIFFERENT person | min_face_px < 60", [p["cosine"] for p in pairs if not p["same_person"] and p["min_face_px"] < 60.0]),
    ]

    dist_rows = [{"group": name, **compute_stats(vals)} for name, vals in slices]
    cutoff_rows = compute_cutoff_table(same_all, diff_all)

    out_dir.mkdir(parents=True, exist_ok=True)
    pairs_csv_path = out_dir / "pairs.csv"
    with pairs_csv_path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=PAIR_COLUMNS)
        writer.writeheader()
        for p in pairs:
            writer.writerow({k: p[k] for k in PAIR_COLUMNS})

    lines = [
        "# Similarity Distributions Report",
        "",
        f"- Index directories: {', '.join(f'`{d}`' for d in index_dirs)}",
        f"- People CSV: `{people_csv}` | min_gap_sec: `{min_gap_sec}` | match_ready_only: `{match_ready_only}`",
        f"- Total faces scanned: {loaded['total_faces']} | Labelled used: {len(faces)} | Unlabelled skipped: {loaded['unlabelled_skipped']} | Non-match-ready skipped: {loaded['non_ready_skipped']} | Total pairs: {len(pairs)}",
        "",
        "## Distribution Tables",
        "",
        "| group | n | min | p5 | p25 | median | p75 | p95 | max | note |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ]
    for r in dist_rows:
        lines.append(
            f"| {r['group']} | {r['n']} | {_fmt_val(r['min'])} | {_fmt_val(r['p5'])} | "
            f"{_fmt_val(r['p25'])} | {_fmt_val(r['median'])} | {_fmt_val(r['p75'])} | "
            f"{_fmt_val(r['p95'])} | {_fmt_val(r['max'])} | {r['note'] or '-'} |"
        )

    lines.extend([
        "",
        "## Cutoff Table (For Information Only)",
        "",
        "| cutoff | same_n | same_recall (>= cutoff) | diff_n | diff_fmr (>= cutoff) | note |",
        "| ---: | ---: | ---: | ---: | ---: | --- |",
    ])
    for row in cutoff_rows:
        lines.append(
            f"| {row['cutoff']:.2f} | {row['same_n']} | {_fmt_val(row['same_recall'])} | "
            f"{row['diff_n']} | {_fmt_val(row['diff_fmr'])} | {row['note'] or '-'} |"
        )

    report_text = "\n".join(lines) + "\n"
    report_path = out_dir / "similarity_report.md"
    report_path.write_text(report_text, encoding="utf-8")

    return {
        "loaded": loaded,
        "pairs": pairs,
        "dist_rows": dist_rows,
        "cutoff_rows": cutoff_rows,
        "report_path": str(report_path),
        "pairs_csv_path": str(pairs_csv_path),
        "report_text": report_text,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Analyze cosine similarity distributions from Strix index folders.")
    parser.add_argument("--index", type=Path, nargs="+", required=True, help="One or more index directories")
    parser.add_argument("--people", type=Path, default=Path("data/samples/people_organisers.csv"), help="People CSV path")
    parser.add_argument("--clips-map", type=str, default="AUTO", help="Mapping CSV path or AUTO")
    parser.add_argument("--match-ready-only", action="store_true", help="Restrict analysis to match_ready faces")
    parser.add_argument("--min-gap-sec", type=float, default=10.0, help="Minimum timestamp gap for same-clip pairs")
    parser.add_argument("--out", type=Path, default=Path("data/outputs/similarity"), help="Output directory")
    args = parser.parse_args()

    out = analyze_similarity(
        index_dirs=args.index,
        people_csv=args.people,
        clips_map_arg=args.clips_map,
        match_ready_only=args.match_ready_only,
        min_gap_sec=args.min_gap_sec,
        out_dir=args.out,
    )
    print(out["report_text"])
    print(f"Saved report: {out['report_path']}")
    print(f"Saved pairs:  {out['pairs_csv_path']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
