# Strix Ubuntu Live Startup & Verification Runbook

Concise guide to run the Strix ATM Face Evidence Finder locally with the FastAPI backend, SQLite database, real ML pipeline, and Vite React frontend.

## 1. Prerequisites & First-Time Setup

- **OS / Python**: Ubuntu Linux with Python 3.10 or 3.11 (`.venv` at repo root).
- **Media Tools**: `ffmpeg` and `ffprobe` on `PATH` (check with `which ffmpeg ffprobe`).
- **Node.js**: Node 18+ with frontend dependencies installed:
  ```bash
  cd frontend && npm install
  ```
- **Optional `.env`**: Copy [.env.example](../.env.example) to `.env` if you want persistent settings across restarts:
  ```bash
  cp .env.example .env
  ```
  > Never commit `.env`, `data_live/`, `data_baseline/`, `*.db`, or organiser clips/zones.

## 2. One-Command Startup

Make sure the script is executable (`chmod +x start_strix.sh`), then run from the repository root:

- **Real ML Mode (default)**:
  ```bash
  ./start_strix.sh
  ```
  If `.env` is absent, this uses `DATA_DIR=./data_live`, `USE_FAKE_PIPELINE=0`, `WARMUP_ON_START=1`, `CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000`, and generates a session `JWT_SECRET` if unset.

- **Fake / Baseline Mode (no GPU or ML weights required)**:
  ```bash
  ./start_strix.sh --fake
  ```
  Overrides `USE_FAKE_PIPELINE=1` and `DATA_DIR=./data_baseline`.

What `./start_strix.sh` does automatically:
1. Activates `.venv`.
2. Seeds the SQLite database (`$DATA_DIR/strix.db`) via `backend/scripts/seed_users.py` if it does not exist yet.
3. Starts Uvicorn on `http://127.0.0.1:8000` and waits for `GET /health`.
4. Starts Vite on `http://localhost:3000` with `VITE_DEMO_MODE=0` and `VITE_API_BASE_URL=http://127.0.0.1:8000`.
5. Press `Ctrl+C` (`SIGINT` / `SIGTERM`) to cleanly stop both backend and frontend.

## 3. Default Local Credentials

Initial accounts are created by `backend/scripts/seed_users.py`:
- **`admin`** (role: `admin`)
- **`investigator`** (role: `investigator`)

Passwords are **never hardcoded**. On first run when `$DATA_DIR/strix.db` is created:
- If `STRIX_ADMIN_PASSWORD` and `STRIX_INVESTIGATOR_PASSWORD` are set in `.env` or your shell environment, those passwords are used.
- Otherwise, random 16-byte URL-safe passwords are generated once and printed in the startup terminal output (`Created user '...' (role=..., password generated once: ...)`). Copy them when starting for the first time, or set known local passwords before deleting/re-seeding the DB:
  ```bash
  STRIX_ADMIN_PASSWORD="your-local-admin-pass" \
  STRIX_INVESTIGATOR_PASSWORD="your-local-inv-pass" \
  ./start_strix.sh
  ```

## 4. Offline Model & Environment Verification

Verify zero Ultralytics packages and confirm all ML models load completely offline:

```bash
source .venv/bin/activate
python scripts/check_no_ultralytics.py
python scripts/verify_models.py
```

`verify_models.py` blocks outbound network sockets and verifies:
- `torchvision` Faster R-CNN MobileNetV3 person detector (`pipeline.detect_track.load_person_detector`)
- InsightFace `buffalo_l` face detector/embedder (`pipeline.faces.get_face_app`)
- OpenCLIP `ViT-B-32` occluder classifier (`pipeline.occluders.get_model`)

To verify both offline models and precomputed demo assets together:
```bash
python scripts/verify_offline.py
```

## 5. Interactive Zone Drawing & Troubleshooting

- **Interactive ATM Zone**: After choosing a CCTV video on **Ingest Footage**, scrub/pause on any frame showing the ATM standing area, click **Draw Custom Zone**, and click 3+ corners around the zone (use **Undo Point**, **Clear Zone**, or **Apply Preset** to load a zone from `GET /zones`).
- **Missing Recording Start Time**: If an MP4 lacks embedded creation metadata, the **Advanced Settings** accordion opens automatically after upload so you can enter **Recording Start Time** (`IST`) and click **Save & Process Video** without re-uploading.
- **Health Check Fails / `ffmpeg` or `ffprobe` false**: Check `http://127.0.0.1:8000/health` and install FFmpeg (`sudo apt install ffmpeg`).
- **JWT_SECRET error on manual Uvicorn start**: `JWT_SECRET` must be at least 32 characters (handled automatically by `./start_strix.sh` or configured in `.env`).
- **Port 8000 or 3000 already in use**: Stop older processes (`ss -tulpn | grep -E '8000|3000'`) before re-running `./start_strix.sh`.
- **CUDA Out of Memory on 4 GB VRAM**: The pipeline automatically falls back to CPU; ensure `USE_FAKE_PIPELINE=0` and inspect server terminal logs if frame sampling limits are exceeded.
