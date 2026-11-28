"""Tests for scripts/similarity_distributions.py with synthetic embeddings and people CSV."""

import csv
import json
from pathlib import Path

import numpy as np
import pytest

from pipeline.contract import IndexResult
from scripts.similarity_distributions import PAIR_COLUMNS, analyze_similarity


def _make_unit_vec(v0: float, v1: float, v2: float = 0.0) -> np.ndarray:
    arr = np.zeros(512, dtype=np.float32)
    arr[0] = v0
    arr[1] = v1
    arr[2] = v2
    norm = float(np.linalg.norm(arr))
    return arr / norm if norm > 0 else arr


def _write_synthetic_index(
    idx_dir: Path,
    clip_id: str,
    entries: list[dict],
) -> None:
    idx_dir.mkdir(parents=True, exist_ok=True)
    vecs = np.vstack([e["vec"] for e in entries]).astype(np.float32)
    meta = [
        {
            "track_id": e["track_id"],
            "t": e["t"],
            "quality_score": 0.8 if e["match_ready"] else 0.4,
            "reliability": "High" if e["match_ready"] else "Low",
            "match_ready": e["match_ready"],
            "flags": [],
            "face_box": [10.0, 10.0, 10.0 + e["px"], 10.0 + e["px"]],
            "crop_path": f"{clip_id}_c.jpg",
            "frame_path": f"{clip_id}_f.jpg",
            "embedding_path": f"{clip_id}_e.npy",
        }
        for e in entries
    ]
    np.savez(
        idx_dir / "index.npz",
        embeddings=vecs,
        metadata_json=np.array(json.dumps(meta)),
    )
    res = IndexResult(
        clip_id=clip_id,
        start_sec=0.0,
        end_sec=100.0,
        tracks=[],
        index_npz_path=str(idx_dir / "index.npz"),
        index_json_path=str(idx_dir / "index.json"),
        total_embeddings=len(entries),
    )
    (idx_dir / "index.json").write_text(res.model_dump_json(indent=2), encoding="utf-8")


def test_similarity_distributions_rules_percentiles_and_cutoffs(tmp_path: Path) -> None:
    """Verify time label lookup, unlabelled skipping, min_gap_sec, quality/size slices, and cutoff table."""
    # Person A ~ axis 0; Person B ~ axis 1; 1 unlabelled face on camA at t=95.
    v_a1 = _make_unit_vec(1.0, 0.0)
    v_a2 = _make_unit_vec(0.9, float(np.sqrt(1.0 - 0.9**2)))  # cos(a1, a2) = 0.90
    v_a_near = _make_unit_vec(1.0, 0.0)  # t=12 -> within 10s of t=10 -> excluded vs t=10
    v_b1 = _make_unit_vec(0.0, 1.0)      # cos(a1, b1) = 0.0, cos(a2, b1) = 0.4359

    idx_a = tmp_path / "idx_camA"
    idx_b = tmp_path / "idx_camB"
    _write_synthetic_index(
        idx_a,
        clip_id="camA",
        entries=[
            {"track_id": 1, "t": 10.0, "match_ready": True, "px": 80.0, "vec": v_a1},
            {"track_id": 1, "t": 12.0, "match_ready": True, "px": 80.0, "vec": v_a_near},
            {"track_id": 1, "t": 30.0, "match_ready": False, "px": 50.0, "vec": v_a2},
            {"track_id": 2, "t": 95.0, "match_ready": True, "px": 80.0, "vec": v_b1},  # unlabelled
        ],
    )
    _write_synthetic_index(
        idx_b,
        clip_id="camB",
        entries=[
            {"track_id": 1, "t": 20.0, "match_ready": True, "px": 55.0, "vec": v_b1},
        ],
    )

    people_csv = tmp_path / "people.csv"
    people_csv.write_text(
        "clip,t_start,t_end,person_label\n"
        "data/samples/organisers/camA.mp4,5,40,alice\n"
        "data/samples/organisers/camB.mp4,10,50,bob\n",
        encoding="utf-8",
    )

    out_dir = tmp_path / "sim_out"
    res = analyze_similarity(
        index_dirs=[idx_a, idx_b],
        people_csv=people_csv,
        clips_map_arg="AUTO",
        match_ready_only=False,
        min_gap_sec=10.0,
        out_dir=out_dir,
    )

    # 5 total faces; 1 unlabelled skipped -> 4 labelled faces kept (camA: 10, 12, 30; camB: 20).
    assert res["loaded"]["total_faces"] == 5
    assert res["loaded"]["unlabelled_skipped"] == 1
    assert len(res["loaded"]["faces"]) == 4

    # Same-clip pair (10, 12) has gap 2s < 10s -> skipped.
    # Remaining pairs:
    # - SAME: (camA@10, camA@30) gap=20, cos=0.90; (camA@12, camA@30) gap=18, cos=0.90 -> 2 same pairs
    # - DIFF: (camA@10, camB@20) cos=0.0; (camA@12, camB@20) cos=0.0; (camA@30, camB@20) cos=0.4359 -> 3 diff pairs
    pairs = res["pairs"]
    assert len(pairs) == 5
    by_group = {r["group"]: r for r in res["dist_rows"]}

    assert by_group["SAME person (overall)"]["n"] == 2
    assert by_group["SAME person (overall)"]["median"] == pytest.approx(0.9, abs=1e-4)
    assert by_group["SAME person (overall)"]["note"] == "small sample"

    assert by_group["DIFFERENT person (overall)"]["n"] == 3
    assert by_group["DIFFERENT person (overall)"]["median"] == pytest.approx(0.0, abs=1e-4)
    assert by_group["DIFFERENT person (overall)"]["max"] == pytest.approx(float(np.sqrt(1.0 - 0.9**2)), abs=1e-4)

    # Quality & size breakdowns.
    assert by_group["SAME person | >=1 not match-ready"]["n"] == 2
    assert by_group["SAME person | min_face_px < 60"]["n"] == 2
    assert by_group["DIFFERENT person | min_face_px < 60"]["n"] == 3
    assert by_group["SAME person | same-clip"]["n"] == 2
    assert by_group["DIFFERENT person | cross-clip"]["n"] == 3

    # Cutoff table checks: at cutoff 0.40, SAME recall=1.0 (both 0.90 >= 0.40), DIFF fmr=1/3.
    # At cutoff 0.50, SAME recall=1.0, DIFF fmr=0.0.
    by_cut = {round(row["cutoff"], 2): row for row in res["cutoff_rows"]}
    assert by_cut[0.40]["same_recall"] == pytest.approx(1.0, abs=1e-4)
    assert by_cut[0.40]["diff_fmr"] == pytest.approx(1.0 / 3.0, abs=1e-4)
    assert by_cut[0.50]["same_recall"] == pytest.approx(1.0, abs=1e-4)
    assert by_cut[0.50]["diff_fmr"] == pytest.approx(0.0, abs=1e-4)
    assert "small sample" in by_cut[0.50]["note"]

    # Check output files and CSV schema (no images anywhere).
    pairs_csv = Path(res["pairs_csv_path"])
    report_md = Path(res["report_path"])
    assert pairs_csv.exists() and report_md.exists()
    with pairs_csv.open("r", encoding="utf-8", newline="") as fh:
        csv_rows = list(csv.DictReader(fh))
    assert len(csv_rows) == 5
    assert list(csv_rows[0].keys()) == PAIR_COLUMNS
    assert not any(p.suffix.lower() in {".jpg", ".png"} for p in out_dir.iterdir())
