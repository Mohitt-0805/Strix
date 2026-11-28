import React, { useEffect, useRef, useState } from 'react';
import { MockCase } from '@/lib/mockData';
import { api, extractApiError } from '@/lib/api';
import { buildCaseFromRun } from '@/lib/caseAdapter';
import {
  ClipOut,
  ClipPatchRequest,
  IndexDetailOut,
  IndexStatusOut,
  PublicConfig,
  RunStatusOut,
  ZoneOut,
} from '@/types/forensic';

interface IngestFootageViewProps {
  onCaseCreated: (newCase: MockCase) => void;
  onOpenCase: (caseObj: MockCase) => void;
  onAuditAction: (action: string, refId: string, details: string) => void;
  initialClipId?: string | null;
  initialRunId?: number | null;
  onJobsUpdated?: () => void;
}

type TimingMode = 'offset' | 'exact';

const DEFAULT_MAX_FRAMES = 200;
const DEFAULT_OFFSET_SEC = '100';
const ACTIVE_JOB_STORAGE_KEY = 'strix_active_job';
const POLL_TIMEOUT_MS = 120_000;
const POLL_INTERVAL_MS = 750;

function formatWallDatetimeInput(isoOrNull: string | null): string {
  if (!isoOrNull) return '';
  return isoOrNull.slice(0, 19);
}

/** Add an offset in seconds to a naive wall-clock timestamp without local-TZ drift. */
function addSecondsToWallTime(wallTime: string, offsetSec: number): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(wallTime.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const targetMs = Date.UTC(year, month, day, hour, minute, second) + Math.round(offsetSec * 1000);
  const d = new Date(targetMs);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  );
}

function formatReadableWallTime(wallTime: string): string {
  return wallTime.replace('T', ' ').slice(0, 19);
}

function roundNormalizedCoord(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  return Math.round(clamped * 10000) / 10000;
}

/** Parse any valid [x, y] pairs (even 1 or 2 points while drawing) for live preview rendering. */
function parsePartialPolygonPoints(raw: string): [number, number][] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    const pts: [number, number][] = [];
    for (const pt of parsed) {
      if (Array.isArray(pt) && pt.length === 2) {
        const x = Number(pt[0]);
        const y = Number(pt[1]);
        if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1) {
          pts.push([roundNormalizedCoord(x), roundNormalizedCoord(y)]);
        }
      }
    }
    return pts;
  } catch {
    return [];
  }
}

function parsePolygonInput(raw: string): { ok: boolean; value: [number, number][] | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null, error: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      value: null,
      error: 'Custom zone coordinates must be valid JSON (e.g. [[0.1,0.2],[0.9,0.2],[0.9,0.9],[0.1,0.9]]).',
    };
  }
  if (!Array.isArray(parsed) || parsed.length < 3) {
    return { ok: false, value: null, error: 'Custom zone polygon must contain at least 3 [x, y] points.' };
  }
  const cleaned: [number, number][] = [];
  for (let i = 0; i < parsed.length; i++) {
    const pt = parsed[i];
    if (!Array.isArray(pt) || pt.length !== 2) {
      return { ok: false, value: null, error: `Point ${i + 1} must be formatted as [x, y].` };
    }
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
      return { ok: false, value: null, error: `Point ${i + 1} coordinates must be numbers between 0 and 1.` };
    }
    cleaned.push([x, y]);
  }
  return { ok: true, value: cleaned, error: null };
}

function persistActiveJob(clipId: string | null, runId: number | null) {
  if (!clipId) {
    localStorage.removeItem(ACTIVE_JOB_STORAGE_KEY);
    return;
  }
  localStorage.setItem(ACTIVE_JOB_STORAGE_KEY, JSON.stringify({ clipId, runId }));
}

function formatProgressDisplay(progress: number | null | undefined): { pct: number | null; label: string } {
  if (progress === null || progress === undefined || Number.isNaN(progress)) {
    return { pct: null, label: 'In progress' };
  }
  const clamped = Math.max(0, Math.min(1, Number(progress)));
  const pct = Math.round(clamped * 100);
  return { pct, label: `${pct}%` };
}

function describeStage(stage: string | null | undefined, status: string): string {
  if (stage === 'waiting for models') {
    return 'Models loading on server; job queued...';
  }
  const stageLabels: Record<string, string> = {
    frames: 'Extracting video frames',
    link: 'Checking ATM zone timing',
    detect_persons: 'Detecting people',
    track: 'Tracking movement',
    faces: 'Detecting faces',
    occluders: 'Checking face obstructions',
    quality: 'Scoring image clarity',
    select: 'Selecting clearest frames',
    save: 'Saving evidence',
  };
  if (stage && stageLabels[stage]) {
    return stageLabels[stage];
  }
  return stage || status;
}

export const IngestFootageView: React.FC<IngestFootageViewProps> = ({
  onCaseCreated,
  onOpenCase,
  onAuditAction,
  initialClipId = null,
  initialRunId = null,
  onJobsUpdated,
}) => {
  const [videoFile, setVideoFile] = useState<File | null>(null);

  const [publicConfig, setPublicConfig] = useState<PublicConfig | null>(null);
  const [zones, setZones] = useState<ZoneOut[]>([]);
  const [savedClips, setSavedClips] = useState<ClipOut[]>([]);

  // Primary 3-step form state
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [timingMode, setTimingMode] = useState<TimingMode>('offset');
  const [txOffsetInput, setTxOffsetInput] = useState<string>(DEFAULT_OFFSET_SEC);
  const [transactionTime, setTransactionTime] = useState<string>('');

  // Advanced Settings state (collapsed by default)
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [clipStartTime, setClipStartTime] = useState<string>('');
  const [atmId, setAtmId] = useState<string>('');
  const [zonePolygonText, setZonePolygonText] = useState<string>('');
  const [windowSec, setWindowSec] = useState<number>(10);
  const [sampleFps, setSampleFps] = useState<number>(2);
  const [tracker, setTracker] = useState<'iou' | 'bytetrack'>('iou');
  const [notes, setNotes] = useState<string>('');

  // Upload, execution & recoverable job state
  const [uploadedClip, setUploadedClip] = useState<ClipOut | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [currentStage, setCurrentStage] = useState<number>(0);
  const [apiError, setApiError] = useState<{ code: string; detail: string } | null>(null);
  const [consoleLogs, setConsoleLogs] = useState<string[]>([
    '[SYSTEM] Ready to receive CCTV footage and check server status.',
  ]);
  const [completedCase, setCompletedCase] = useState<MockCase | null>(null);

  const [activeRun, setActiveRun] = useState<RunStatusOut | null>(null);
  const [pollingNotice, setPollingNotice] = useState<string | null>(null);
  const [clipRuns, setClipRuns] = useState<RunStatusOut[]>([]);
  const [clipIndexes, setClipIndexes] = useState<IndexStatusOut[]>([]);
  const [activeIndexDetail, setActiveIndexDetail] = useState<IndexDetailOut | null>(null);
  const [isIndexing, setIsIndexing] = useState<boolean>(false);

  const mountedRef = useRef<boolean>(true);
  const activePollTokenRef = useRef<number>(0);
  const activeIndexPollRef = useRef<number>(0);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const zoneSvgRef = useRef<SVGSVGElement | null>(null);

  // Interactive zone-drawing preview state
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);
  const [isDrawingZone, setIsDrawingZone] = useState<boolean>(false);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number }>({ w: 1280, h: 720 });
  const [isPreviewPlaying, setIsPreviewPlaying] = useState<boolean>(false);
  const [previewCurrentTime, setPreviewCurrentTime] = useState<number>(0);

  useEffect(() => {
    if (!videoFile) {
      setLocalVideoUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(videoFile);
    setLocalVideoUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [videoFile]);

  const serverVideoUrl = uploadedClip ? api.getMediaUrl(uploadedClip.video_url) : undefined;
  const previewVideoUrl = localVideoUrl || serverVideoUrl || null;
  const previewPoints = parsePartialPolygonPoints(zonePolygonText);

  const displayTz = publicConfig?.display_tz || 'Asia/Kolkata';
  const tzBadge = displayTz === 'Asia/Kolkata' ? 'IST' : displayTz;
  const maxSampledFrames = publicConfig?.limits?.max_sampled_frames ?? DEFAULT_MAX_FRAMES;
  const minWindowSec = publicConfig?.limits?.window_sec_min ?? 1;
  const maxWindowSec = publicConfig?.limits?.window_sec_max ?? 100;
  const minSampleFps = publicConfig?.limits?.sample_fps_min ?? 0.5;
  const maxSampleFps = publicConfig?.limits?.sample_fps_max ?? 5.0;

  const estimatedFrames = (2 * Number(windowSec || 0) + 2) * Number(sampleFps || 0);
  const windowCapExceeded = estimatedFrames > maxSampledFrames;
  const polygonCheck = parsePolygonInput(zonePolygonText);

  const trimmedAtmId = atmId.trim();
  const atmMatchesPreset = Boolean(trimmedAtmId && zones.some((z) => z.id === trimmedAtmId));
  const terminalNeedsZone = Boolean(
    trimmedAtmId && !atmMatchesPreset && (!polygonCheck.ok || polygonCheck.value === null)
  );
  const missingStartTimeAfterUpload = Boolean(
    uploadedClip && uploadedClip.clip_start_time === null && !clipStartTime.trim()
  );

  const parsedOffsetSec = txOffsetInput.trim() === '' ? NaN : Number(txOffsetInput);
  const effectiveKnownStart = clipStartTime.trim() || formatWallDatetimeInput(uploadedClip?.clip_start_time ?? null);
  const computedOffsetClockTime =
    timingMode === 'offset' && Number.isFinite(parsedOffsetSec) && parsedOffsetSec >= 0 && effectiveKnownStart
      ? addSecondsToWallTime(effectiveKnownStart, parsedOffsetSec)
      : null;

  const appendLog = (line: string) => {
    setConsoleLogs((prev) => [...prev, line]);
  };

  const applyClipMetadataToForm = (clip: ClipOut, zoneList: ZoneOut[] = zones) => {
    const clipAtm = clip.atm_id || '';
    setAtmId(clipAtm);
    const matchingPreset = zoneList.find((z) => z.id === clipAtm);
    setSelectedPresetId(matchingPreset ? matchingPreset.id : '');
    if (clip.zone_polygon_norm) {
      setZonePolygonText(JSON.stringify(clip.zone_polygon_norm));
    } else if (matchingPreset) {
      setZonePolygonText(JSON.stringify(matchingPreset.polygon));
    } else {
      setZonePolygonText('');
    }
    setClipStartTime(formatWallDatetimeInput(clip.clip_start_time));
    setNotes(clip.notes || '');
    if (clip.width > 0 && clip.height > 0) {
      setVideoDims({ w: clip.width, h: clip.height });
    }
    if (clip.clip_start_time === null) {
      setShowAdvanced(true);
    }
  };

  const refreshClipHistory = async (clipId: string) => {
    try {
      const [runs, indexes] = await Promise.all([api.listClipRuns(clipId), api.listClipIndexes(clipId)]);
      if (!mountedRef.current) return { runs: [] as RunStatusOut[], indexes: [] as IndexStatusOut[] };
      setClipRuns(runs);
      setClipIndexes(indexes);
      if (indexes.length > 0) {
        try {
          const detail = await api.getIndex(indexes[0].index_id);
          if (mountedRef.current) setActiveIndexDetail(detail);
        } catch {
          // Keep summary list intact if detail fetch fails transiently.
        }
      } else {
        setActiveIndexDetail(null);
      }
      return { runs, indexes };
    } catch {
      return { runs: [] as RunStatusOut[], indexes: [] as IndexStatusOut[] };
    }
  };

  const pollIndexUntilSettled = async (indexId: number, clipId: string) => {
    const token = ++activeIndexPollRef.current;
    setIsIndexing(true);
    const started = Date.now();
    try {
      while (mountedRef.current && activeIndexPollRef.current === token) {
        try {
          const detail = await api.getIndex(indexId);
          if (!mountedRef.current || activeIndexPollRef.current !== token) return;
          setActiveIndexDetail(detail);
          setClipIndexes((prev) => [detail, ...prev.filter((x) => x.index_id !== detail.index_id)]);

          if (detail.status === 'done' || detail.status === 'failed') {
            appendLog(
              detail.status === 'done'
                ? `[INDEX #${indexId}] Finished (${detail.total_embeddings ?? 0} face samples across ${detail.start_sec.toFixed(1)}s-${detail.end_sec.toFixed(1)}s).`
                : `[INDEX #${indexId}] Failed: ${detail.error_message || detail.error_code || 'Indexing error'}`
            );
            void refreshClipHistory(clipId);
            onJobsUpdated?.();
            return;
          }
        } catch (err) {
          const parsed = extractApiError(err);
          if (parsed.status === 404) {
            setApiError({ code: parsed.code, detail: parsed.detail });
            return;
          }
          if (Date.now() - started > POLL_TIMEOUT_MS) {
            appendLog(`[INDEX #${indexId}] Status check paused after temporary connection issue.`);
            return;
          }
        }
        if (Date.now() - started > POLL_TIMEOUT_MS) {
          appendLog(`[INDEX #${indexId}] Still indexing in the background on the server.`);
          return;
        }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
    } finally {
      if (mountedRef.current && activeIndexPollRef.current === token) {
        setIsIndexing(false);
      }
    }
  };

  const pollRunUntilSettled = async (runId: number, clip: ClipOut) => {
    const token = ++activePollTokenRef.current;
    setIsProcessing(true);
    setPollingNotice(null);
    setApiError(null);
    persistActiveJob(clip.id, runId);
    const started = Date.now();

    try {
      while (mountedRef.current && activePollTokenRef.current === token) {
        let statusOut: RunStatusOut;
        try {
          statusOut = await api.getRunStatus(runId);
        } catch (err) {
          const parsed = extractApiError(err);
          if (parsed.status === 404) {
            setApiError({ code: parsed.code, detail: parsed.detail });
            persistActiveJob(clip.id, null);
            return;
          }
          // Transient error: keep active job saved so investigator can resume cleanly.
          setPollingNotice(
            `Connection issue while checking Run #${runId} (${parsed.detail}). The job is still saved on the server.`
          );
          appendLog(`[WARN] Lost connection while checking Run #${runId}; job remains saved on server.`);
          return;
        }

        if (!mountedRef.current || activePollTokenRef.current !== token) return;

        setActiveRun(statusOut);
        setClipRuns((prev) => {
          const others = prev.filter((r) => r.run_id !== statusOut.run_id);
          return [statusOut, ...others].sort((a, b) => b.run_id - a.run_id);
        });

        if (statusOut.stage === 'frames' || statusOut.stage === 'link' || statusOut.stage === 'waiting for models') {
          setCurrentStage(2);
        } else if (statusOut.stage === 'detect_persons' || statusOut.stage === 'track') {
          setCurrentStage(3);
        } else if (statusOut.stage === 'faces' || statusOut.stage === 'occluders') {
          setCurrentStage(4);
        } else if (
          statusOut.stage === 'quality' ||
          statusOut.stage === 'select' ||
          statusOut.stage === 'save' ||
          statusOut.status === 'done'
        ) {
          setCurrentStage(5);
        }

        if (statusOut.status === 'done' && statusOut.result) {
          const createdCase = buildCaseFromRun(clip, statusOut.result);
          setCompletedCase(createdCase);
          onCaseCreated(createdCase);
          onAuditAction(
            'Ingestion',
            `${createdCase.caseId} / ${createdCase.txnId}`,
            `Processed ${clip.original_filename}`
          );
          appendLog(
            `[DONE] Run #${runId} completed with ${statusOut.result.best_frames.length} candidate frame(s).`
          );
          void refreshClipHistory(clip.id);
          onJobsUpdated?.();
          return;
        }

        if (statusOut.status === 'failed') {
          const code = statusOut.error_code || 'RUN_FAILED';
          const detail = [statusOut.error_message, statusOut.error_advice].filter(Boolean).join(' ');
          setApiError({
            code,
            detail:
              code === 'SERVER_RESTARTED'
                ? `Run #${runId} was interrupted by a server restart. ${detail}`
                : detail || 'Processing failed.',
          });
          appendLog(`[FAILED] Run #${runId}: ${detail || code}`);
          void refreshClipHistory(clip.id);
          onJobsUpdated?.();
          return;
        }

        if (Date.now() - started > POLL_TIMEOUT_MS) {
          setPollingNotice(
            `Run #${runId} is still ${statusOut.status} (${describeStage(
              statusOut.stage,
              statusOut.status
            )}). Click "Resume Status Check" to continue monitoring.`
          );
          appendLog(`[TIMEOUT] Status checks paused after 2 minutes for Run #${runId}; job remains active.`);
          return;
        }

        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
    } finally {
      if (mountedRef.current && activePollTokenRef.current === token) {
        setIsProcessing(false);
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    (async () => {
      try {
        const [cfg, zoneList, clipsList] = await Promise.all([
          api.getPublicConfig(),
          api.getZones(),
          api.listClips(),
        ]);
        if (!mountedRef.current) return;
        setPublicConfig(cfg);
        setZones(zoneList);
        setSavedClips(clipsList);
        appendLog(`[CONFIG] Loaded ${zoneList.length} ATM zone preset(s) (max ${cfg.limits.max_sampled_frames} frames/run).`);

        let targetClipId = initialClipId || null;
        let targetRunId = initialRunId || null;
        if (!targetClipId) {
          const storedRaw = localStorage.getItem(ACTIVE_JOB_STORAGE_KEY);
          if (storedRaw) {
            try {
              const parsed = JSON.parse(storedRaw);
              if (parsed?.clipId) {
                targetClipId = String(parsed.clipId);
                targetRunId = parsed.runId ? Number(parsed.runId) : null;
              }
            } catch {
              localStorage.removeItem(ACTIVE_JOB_STORAGE_KEY);
            }
          }
        }

        if (targetClipId) {
          try {
            const clip = await api.getClip(targetClipId);
            if (!mountedRef.current) return;
            setUploadedClip(clip);
            applyClipMetadataToForm(clip, zoneList);
            appendLog(`[RECOVER] Restored ${clip.original_filename}.`);
            const { runs, indexes } = await refreshClipHistory(clip.id);
            const runToResume =
              (targetRunId && runs.find((r) => r.run_id === targetRunId)) ||
              runs.find((r) => r.status === 'queued' || r.status === 'running') ||
              runs[0] ||
              null;

            if (runToResume) {
              setActiveRun(runToResume);
              setTransactionTime(formatWallDatetimeInput(runToResume.transaction_time));
              setTxOffsetInput(String(Math.round(runToResume.tx_offset_sec * 10) / 10));
              setWindowSec(runToResume.window_sec);
              setSampleFps(runToResume.sample_fps);
              if (runToResume.status === 'queued' || runToResume.status === 'running') {
                appendLog(`[RECOVER] Resuming Run #${runToResume.run_id} (${runToResume.status}).`);
                void pollRunUntilSettled(runToResume.run_id, clip);
              } else if (runToResume.status === 'failed') {
                setApiError({
                  code: runToResume.error_code || 'RUN_FAILED',
                  detail:
                    runToResume.error_code === 'SERVER_RESTARTED'
                      ? `Run #${runToResume.run_id} was interrupted by a server restart. Click Retry Processing below.`
                      : [runToResume.error_message, runToResume.error_advice].filter(Boolean).join(' ') ||
                        'Previous run failed.',
                });
              } else if (runToResume.status === 'done' && runToResume.result) {
                setCompletedCase(buildCaseFromRun(clip, runToResume.result));
              }
            }

            const activeIdx = indexes.find((ix) => ix.status === 'queued' || ix.status === 'running');
            if (activeIdx) {
              void pollIndexUntilSettled(activeIdx.index_id, clip.id);
            }
          } catch {
            persistActiveJob(null, null);
          }
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const parsed = extractApiError(err);
        appendLog(`[WARN] Could not load server configuration: ${parsed.detail}`);
      }
    })();

    return () => {
      mountedRef.current = false;
      activePollTokenRef.current += 1;
      activeIndexPollRef.current += 1;
    };
  }, [initialClipId, initialRunId]);

  const stages = [
    { title: '1. Video Validation', desc: 'Upload verification and recording timestamp check' },
    { title: '2. ATM Zone Alignment', desc: 'Match transaction window to standing zone' },
    { title: '3. Person Detection & Tracking', desc: 'Locate and follow individuals in the ATM area' },
    { title: '4. Face & Pose Analysis', desc: 'Evaluate facial visibility, angle, and obstructions' },
    { title: '5. Clarity Ranking & Selection', desc: 'Select clearest candidate frames for review' },
  ];

  const handleVideoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    if (!picked) return;
    activePollTokenRef.current += 1;
    setVideoFile(picked);
    setUploadedClip(null);
    setActiveRun(null);
    setClipRuns([]);
    setClipIndexes([]);
    setActiveIndexDetail(null);
    setPollingNotice(null);
    setUploadProgress(0);
    setApiError(null);
    setCompletedCase(null);
    persistActiveJob(null, null);
    appendLog(`[INGEST] Selected video: ${picked.name} (${(picked.size / (1024 * 1024)).toFixed(2)} MB)`);
  };

  const handleSelectSavedClip = async (clipId: string) => {
    if (!clipId) return;
    activePollTokenRef.current += 1;
    setApiError(null);
    setPollingNotice(null);
    setCompletedCase(null);
    try {
      const clip = await api.getClip(clipId);
      setVideoFile(null);
      setIsDrawingZone(false);
      setUploadedClip(clip);
      applyClipMetadataToForm(clip);
      persistActiveJob(clip.id, null);
      const { runs, indexes } = await refreshClipHistory(clip.id);
      const latestRun = runs[0] || null;
      setActiveRun(latestRun);
      if (latestRun) {
        setTransactionTime(formatWallDatetimeInput(latestRun.transaction_time));
        setTxOffsetInput(String(Math.round(latestRun.tx_offset_sec * 10) / 10));
        if (latestRun.status === 'queued' || latestRun.status === 'running') {
          void pollRunUntilSettled(latestRun.run_id, clip);
        } else if (latestRun.status === 'done' && latestRun.result) {
          setCompletedCase(buildCaseFromRun(clip, latestRun.result));
        }
      }
      const activeIdx = indexes.find((ix) => ix.status === 'queued' || ix.status === 'running');
      if (activeIdx) {
        void pollIndexUntilSettled(activeIdx.index_id, clip.id);
      }
    } catch (err) {
      const parsed = extractApiError(err);
      setApiError({ code: parsed.code, detail: parsed.detail });
    }
  };

  const handlePresetChange = (presetId: string) => {
    setSelectedPresetId(presetId);
    setIsDrawingZone(false);
    setApiError(null);
    if (!presetId) {
      setZonePolygonText('');
      if (zones.some((z) => z.id === atmId.trim())) {
        setAtmId('');
      }
      return;
    }
    const found = zones.find((z) => z.id === presetId);
    if (found) {
      setZonePolygonText(JSON.stringify(found.polygon));
      if (!atmId.trim() || zones.some((z) => z.id === atmId.trim())) {
        setAtmId(found.id);
      }
    }
  };

  const handleLoadSample = async () => {
    setApiError(null);
    setPollingNotice(null);
    try {
      const resp = await fetch('/sample_synthetic.mp4');
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} fetching sample video`);
      }
      const blob = await resp.blob();
      const sampleFile = new File([blob], 'sample_synthetic.mp4', { type: 'video/mp4' });
      setVideoFile(sampleFile);
      setUploadedClip(null);
      setActiveRun(null);
      setClipRuns([]);
      setClipIndexes([]);
      setActiveIndexDetail(null);
      setUploadProgress(0);
      setCompletedCase(null);
      persistActiveJob(null, null);
      setClipStartTime('');
      setTxOffsetInput('2');
      setTransactionTime('2026-11-26T21:14:12');
      setWindowSec(2);
      setSampleFps(2);
      if (zones.length > 0 && !selectedPresetId) {
        const firstZone = zones[0];
        setSelectedPresetId(firstZone.id);
        setZonePolygonText(JSON.stringify(firstZone.polygon));
        setAtmId(firstZone.id);
      }
      appendLog(`[SAMPLE] Loaded sample incident video (${sampleFile.size} bytes).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setApiError({ code: 'SAMPLE_LOAD_FAILED', detail: msg });
      appendLog(`[ERROR] Failed loading sample video: ${msg}`);
    }
  };

  const handleResetUploadedClip = () => {
    activePollTokenRef.current += 1;
    activeIndexPollRef.current += 1;
    setVideoFile(null);
    setUploadedClip(null);
    setIsDrawingZone(false);
    setActiveRun(null);
    setClipRuns([]);
    setClipIndexes([]);
    setActiveIndexDetail(null);
    setPollingNotice(null);
    setUploadProgress(0);
    setApiError(null);
    setCompletedCase(null);
    persistActiveJob(null, null);
    appendLog('[INGEST] Cleared active clip; ready for a new video.');
  };

  const handleToggleDrawZone = () => {
    setApiError(null);
    if (!isDrawingZone) {
      // Starting custom drawing: pause playback so investigator can place vertices steadily.
      const vid = previewVideoRef.current;
      if (vid && !vid.paused) {
        vid.pause();
      }
      // If currently showing a preset polygon, clear it so the investigator starts fresh clicks.
      if (selectedPresetId) {
        setSelectedPresetId('');
        setZonePolygonText('');
        if (zones.some((z) => z.id === atmId.trim())) {
          setAtmId('');
        }
      }
      setIsDrawingZone(true);
    } else {
      setIsDrawingZone(false);
    }
  };

  const handleZoneCanvasClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!isDrawingZone) return;
    const svg = zoneSvgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const nx = roundNormalizedCoord((e.clientX - rect.left) / rect.width);
    const ny = roundNormalizedCoord((e.clientY - rect.top) / rect.height);
    const nextPoints: [number, number][] = [...previewPoints, [nx, ny]];

    setZonePolygonText(JSON.stringify(nextPoints));
    setSelectedPresetId('');
    if (zones.some((z) => z.id === atmId.trim())) {
      setAtmId('');
    }
    setApiError(null);
  };

  const handleUndoZonePoint = () => {
    if (previewPoints.length === 0) return;
    const nextPoints = previewPoints.slice(0, -1);
    setZonePolygonText(nextPoints.length > 0 ? JSON.stringify(nextPoints) : '');
    setSelectedPresetId('');
    if (zones.some((z) => z.id === atmId.trim())) {
      setAtmId('');
    }
    setApiError(null);
  };

  const handleClearZone = () => {
    setZonePolygonText('');
    setSelectedPresetId('');
    setIsDrawingZone(false);
    if (zones.some((z) => z.id === atmId.trim())) {
      setAtmId('');
    }
    setApiError(null);
  };

  const handleApplyPreset = () => {
    if (zones.length === 0) return;
    const targetPreset = zones.find((z) => z.id === selectedPresetId) || zones[0];
    setSelectedPresetId(targetPreset.id);
    setZonePolygonText(JSON.stringify(targetPreset.polygon));
    if (!atmId.trim() || zones.some((z) => z.id === atmId.trim())) {
      setAtmId(targetPreset.id);
    }
    setIsDrawingZone(false);
    setApiError(null);
  };

  const handleTogglePlayPause = () => {
    const vid = previewVideoRef.current;
    if (!vid) return;
    if (vid.paused) {
      void vid.play();
    } else {
      vid.pause();
    }
  };

  const handleNudgePreview = (deltaSec: number) => {
    const vid = previewVideoRef.current;
    if (!vid) return;
    const dur = Number.isFinite(vid.duration) ? vid.duration : Math.max(0, vid.currentTime + deltaSec);
    vid.currentTime = Math.max(0, Math.min(dur, vid.currentTime + deltaSec));
  };

  const resolveSubmissionTransactionTime = (clip: ClipOut): { ok: boolean; value: string; error: string | null } => {
    if (timingMode === 'exact') {
      const trimmed = transactionTime.trim();
      if (!trimmed) {
        return { ok: false, value: '', error: `Enter the exact transaction clock time (${tzBadge}).` };
      }
      return { ok: true, value: trimmed, error: null };
    }

    if (!Number.isFinite(parsedOffsetSec) || parsedOffsetSec < 0) {
      return { ok: false, value: '', error: 'Enter a valid non-negative offset in seconds from video start.' };
    }
    const baseWall = formatWallDatetimeInput(clip.clip_start_time) || clipStartTime.trim();
    const computed = baseWall ? addSecondsToWallTime(baseWall, parsedOffsetSec) : null;
    if (!computed) {
      return {
        ok: false,
        value: '',
        error: 'Recording start time is missing or invalid; enter it in Advanced Settings to compute transaction time.',
      };
    }
    return { ok: true, value: computed, error: null };
  };

  const handleUploadAndProcess = async () => {
    setApiError(null);
    setPollingNotice(null);

    if (!uploadedClip && !videoFile) {
      setApiError({ code: 'NO_FILE', detail: 'Select a CCTV video file first.' });
      return;
    }
    if (!polygonCheck.ok) {
      setApiError({ code: 'ZONE_INVALID', detail: polygonCheck.error || 'Custom zone polygon is invalid.' });
      return;
    }
    if (windowCapExceeded) {
      setApiError({
        code: 'WINDOW_CAP_EXCEEDED',
        detail: `Sampling coverage exceeds the limit of ${maxSampledFrames} frames per run (${estimatedFrames.toFixed(0)} requested). Adjust Window or Sample FPS in Advanced Settings.`,
      });
      return;
    }
    if (timingMode === 'exact' && !transactionTime.trim()) {
      setApiError({
        code: 'TRANSACTION_TIME_REQUIRED',
        detail: `Enter the exact transaction clock time (${tzBadge}) before processing.`,
      });
      return;
    }
    if (timingMode === 'offset' && (!Number.isFinite(parsedOffsetSec) || parsedOffsetSec < 0)) {
      setApiError({
        code: 'TRANSACTION_OFFSET_INVALID',
        detail: 'Enter a valid non-negative offset in seconds from the video start.',
      });
      return;
    }
    if (terminalNeedsZone) {
      setApiError({
        code: 'ZONE_REQUIRED',
        detail: `Terminal "${trimmedAtmId}" needs an ATM Zone preset or valid custom polygon in Advanced Settings.`,
      });
      return;
    }

    let activeClip = uploadedClip;

    if (!activeClip) {
      setIsUploading(true);
      setUploadProgress(0);
      setCurrentStage(1);
      try {
        const fd = new FormData();
        fd.append('file', videoFile!);
        if (trimmedAtmId) fd.append('atm_id', trimmedAtmId);
        if (clipStartTime.trim()) fd.append('clip_start_time', clipStartTime.trim());
        if (polygonCheck.value !== null) fd.append('zone_polygon_norm', JSON.stringify(polygonCheck.value));
        if (notes.trim()) fd.append('notes', notes.trim());

        activeClip = await api.uploadClip(fd, (ev) => {
          if (ev?.total) {
            const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
            setUploadProgress(pct);
          }
        });
        setUploadProgress(100);
        setUploadedClip(activeClip);
        setSavedClips((prev) => [activeClip!, ...prev.filter((c) => c.id !== activeClip!.id)]);
        persistActiveJob(activeClip.id, null);

        if (activeClip.clip_start_time && !clipStartTime.trim()) {
          setClipStartTime(formatWallDatetimeInput(activeClip.clip_start_time));
        }

        appendLog(
          `[UPLOAD] Saved ${activeClip.original_filename} (${activeClip.width}x${activeClip.height}, ${activeClip.duration_sec.toFixed(1)}s).`
        );

        const { indexes } = await refreshClipHistory(activeClip.id);
        const queuedIdx = indexes.find((ix) => ix.status === 'queued' || ix.status === 'running');
        if (queuedIdx) {
          void pollIndexUntilSettled(queuedIdx.index_id, activeClip.id);
        }

        if (activeClip.clip_start_time === null || activeClip.clip_start_source === 'unknown') {
          setShowAdvanced(true);
          setIsUploading(false);
          setApiError({
            code: 'CLIP_START_TIME_REQUIRED',
            detail:
              'Recording start time was not embedded in this video file. Enter Recording Start Time in Advanced Settings below, then click Save & Process Video.',
          });
          appendLog('[WARN] Video metadata has no recording start time; waiting for manual entry.');
          return;
        }
      } catch (err) {
        const parsed = extractApiError(err);
        setIsUploading(false);
        setCurrentStage(0);
        setApiError({ code: parsed.code, detail: parsed.detail });
        appendLog(`[ERROR] Upload failed: ${parsed.detail}`);
        return;
      } finally {
        setIsUploading(false);
      }
    } else {
      const patchPayload: ClipPatchRequest = {};
      const desiredStart = clipStartTime.trim();
      const existingStart = formatWallDatetimeInput(activeClip.clip_start_time);
      if (desiredStart && desiredStart !== existingStart) {
        patchPayload.clip_start_time = desiredStart;
      }
      const desiredAtm = trimmedAtmId || null;
      if (desiredAtm !== (activeClip.atm_id || null)) {
        patchPayload.atm_id = desiredAtm;
      }
      const existingPolyJson = activeClip.zone_polygon_norm ? JSON.stringify(activeClip.zone_polygon_norm) : '';
      const desiredPolyJson = polygonCheck.value ? JSON.stringify(polygonCheck.value) : '';
      if (desiredPolyJson !== existingPolyJson) {
        patchPayload.zone_polygon_norm = polygonCheck.value;
      }
      if ((notes.trim() || null) !== (activeClip.notes || null)) {
        patchPayload.notes = notes.trim() || null;
      }

      if (Object.keys(patchPayload).length > 0) {
        try {
          activeClip = await api.patchClip(activeClip.id, patchPayload);
          setUploadedClip(activeClip);
          appendLog(`[UPDATE] Saved updated details for ${activeClip.original_filename}.`);
        } catch (err) {
          const parsed = extractApiError(err);
          setApiError({ code: parsed.code, detail: parsed.detail });
          appendLog(`[ERROR] Failed updating clip settings: ${parsed.detail}`);
          return;
        }
      }
    }

    if (activeClip.clip_start_time === null) {
      setShowAdvanced(true);
      setApiError({
        code: 'CLIP_START_TIME_REQUIRED',
        detail: 'Enter Recording Start Time in Advanced Settings before starting processing.',
      });
      return;
    }

    const resolvedTx = resolveSubmissionTransactionTime(activeClip);
    if (!resolvedTx.ok) {
      setShowAdvanced(true);
      setApiError({ code: 'TRANSACTION_TIME_REQUIRED', detail: resolvedTx.error || 'Transaction time is required.' });
      return;
    }

    if (timingMode === 'offset') {
      setTransactionTime(resolvedTx.value);
    }

    try {
      const accepted = await api.processClip(activeClip.id, {
        transaction_time: resolvedTx.value,
        window_sec: Number(windowSec),
        sample_fps: Number(sampleFps),
        tracker,
        atm_id: trimmedAtmId || null,
      });
      appendLog(`[PROCESS] Run #${accepted.run_id} queued (${accepted.status}). Checking progress...`);
      await pollRunUntilSettled(accepted.run_id, activeClip);
    } catch (err) {
      const parsed = extractApiError(err);
      setApiError({ code: parsed.code, detail: parsed.detail });
      appendLog(`[ERROR] Processing rejected: ${parsed.detail} (clip remains saved for retry)`);
    }
  };

  const handleRetryFailedRun = async (runToRetry?: RunStatusOut) => {
    if (!uploadedClip) return;
    let txTimeToSubmit = '';
    if (runToRetry) {
      txTimeToSubmit = formatWallDatetimeInput(runToRetry.transaction_time);
      setTransactionTime(txTimeToSubmit);
      setTxOffsetInput(String(Math.round(runToRetry.tx_offset_sec * 10) / 10));
      setWindowSec(runToRetry.window_sec);
      setSampleFps(runToRetry.sample_fps);
      if (runToRetry.tracker === 'iou' || runToRetry.tracker === 'bytetrack') {
        setTracker(runToRetry.tracker);
      }
      if (runToRetry.atm_id !== null) {
        setAtmId(runToRetry.atm_id);
      }
    } else {
      const resolvedTx = resolveSubmissionTransactionTime(uploadedClip);
      if (!resolvedTx.ok) {
        setApiError({ code: 'TRANSACTION_TIME_REQUIRED', detail: resolvedTx.error || 'Transaction time is required.' });
        return;
      }
      txTimeToSubmit = resolvedTx.value;
    }

    try {
      const accepted = await api.processClip(uploadedClip.id, {
        transaction_time: txTimeToSubmit,
        window_sec: Number(runToRetry ? runToRetry.window_sec : windowSec),
        sample_fps: Number(runToRetry ? runToRetry.sample_fps : sampleFps),
        tracker:
          runToRetry && (runToRetry.tracker === 'iou' || runToRetry.tracker === 'bytetrack')
            ? runToRetry.tracker
            : tracker,
        atm_id: runToRetry?.atm_id ?? (trimmedAtmId || null),
      });
      appendLog(`[RETRY] Re-queued Run #${accepted.run_id}.`);
      await pollRunUntilSettled(accepted.run_id, uploadedClip);
    } catch (err) {
      const parsed = extractApiError(err);
      setApiError({ code: parsed.code, detail: parsed.detail });
    }
  };

  const handleTriggerIndex = async () => {
    if (!uploadedClip) return;
    setApiError(null);
    try {
      const accepted = await api.indexClip(uploadedClip.id, {
        start_sec: 0,
        end_sec: null,
        sample_fps: 1.0,
        tracker,
        faces_per_track: 3,
        atm_id: trimmedAtmId || null,
      });
      appendLog(`[INDEX] Queued search index #${accepted.index_id} for ${uploadedClip.original_filename}.`);
      await pollIndexUntilSettled(accepted.index_id, uploadedClip.id);
    } catch (err) {
      const parsed = extractApiError(err);
      setApiError({ code: parsed.code, detail: parsed.detail });
      appendLog(`[ERROR] Indexing request rejected: ${parsed.detail}`);
    }
  };

  const runProgressInfo = formatProgressDisplay(activeRun?.progress);
  const indexProgressInfo = formatProgressDisplay(activeIndexDetail?.progress);
  const autoIndexTruncated600 = Boolean(
    uploadedClip &&
      uploadedClip.duration_sec > 600 &&
      activeIndexDetail &&
      activeIndexDetail.end_sec <= 600.01 &&
      activeIndexDetail.start_sec <= 0.1
  );

  const advancedNeedsAttention = missingStartTimeAfterUpload || !polygonCheck.ok || windowCapExceeded || terminalNeedsZone;

  return (
    <section id="view-ingest" className="space-y-4 max-w-[1040px] mx-auto">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-slate-900 tracking-tight">Process CCTV Footage</h1>
            <span className="px-2 py-0.5 text-[10px] font-semibold tracking-wide bg-slate-100 text-slate-700 border border-slate-300 rounded">
              {tzBadge}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Upload ATM surveillance video, choose the ATM zone, and specify when the transaction occurred.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {savedClips.length > 0 && (
            <select
              aria-label="Open previously uploaded clip"
              value={uploadedClip?.id || ''}
              onChange={(e) => void handleSelectSavedClip(e.target.value)}
              className="px-2.5 py-2 text-xs bg-white border border-slate-300 rounded text-slate-700 max-w-[230px]"
            >
              <option value="">Open Saved Footage ({savedClips.length})</option>
              {savedClips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.original_filename} ({c.duration_sec.toFixed(0)}s)
                </option>
              ))}
            </select>
          )}
          <button
            onClick={handleLoadSample}
            type="button"
            className="px-3.5 py-2 text-xs font-semibold bg-white border border-steel text-steel hover:bg-steel-tint rounded flex items-center gap-1.5 transition-colors"
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="5 3 19 12 5 21 5 3"></polygon>
            </svg>
            Load Sample Incident
          </button>
        </div>
      </div>

      {/* Error / Recovery Banners */}
      {apiError && (
        <div
          id="ingestApiErrorBanner"
          className="bg-red-50 border border-red-300 text-red-900 rounded-md p-3.5 text-xs flex flex-wrap items-center justify-between gap-3"
        >
          <div>
            <span className="font-semibold mr-1.5">Action required:</span>
            <span>{apiError.detail}</span>
          </div>
          <div className="flex items-center gap-2">
            {uploadedClip && activeRun?.status === 'failed' && (
              <button
                type="button"
                onClick={() => void handleRetryFailedRun(activeRun)}
                className="px-3 py-1 bg-red-700 hover:bg-red-800 text-white rounded font-semibold"
              >
                Retry Processing
              </button>
            )}
            <button
              type="button"
              onClick={() => setApiError(null)}
              className="text-red-700 hover:text-red-900 font-semibold"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {pollingNotice && (
        <div className="bg-amber-50 border border-amber-300 text-amber-950 rounded-md p-3.5 text-xs flex flex-wrap items-center justify-between gap-3">
          <span>{pollingNotice}</span>
          {uploadedClip && activeRun && (
            <button
              type="button"
              onClick={() => void pollRunUntilSettled(activeRun.run_id, uploadedClip)}
              className="px-3 py-1 bg-steel hover:bg-steel-hover text-white rounded font-semibold"
            >
              Resume Status Check
            </button>
          )}
        </div>
      )}

      {uploadedClip && (
        <div className="bg-slate-50 border border-slate-300 text-slate-800 rounded-md px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-semibold text-slate-900">Active footage ready:</span>{' '}
            <span className="font-medium">{uploadedClip.original_filename}</span> ({uploadedClip.duration_sec.toFixed(1)}s)
            {uploadedClip.clip_start_time
              ? ` • Starts ${formatReadableWallTime(uploadedClip.clip_start_time)}`
              : ' • Recording start time needed'}
          </div>
          <button
            type="button"
            onClick={handleResetUploadedClip}
            className="px-2.5 py-1 bg-white border border-slate-300 rounded text-[11px] font-semibold hover:bg-slate-100"
          >
            Use Different Video
          </button>
        </div>
      )}

      {/* Primary 3-Step Investigation Form */}
      <div className="bg-white border border-hairline rounded-md p-5 space-y-5">
        {/* Step 1: CCTV Video Upload Dropzone */}
        <div>
          <label className="block text-xs font-semibold text-slate-900 mb-2">1. CCTV Video Recording</label>
          <label className="bg-canvas/50 border border-dashed border-slate-300 hover:border-steel rounded-md p-4 cursor-pointer transition-colors block">
            <input
              type="file"
              id="videoUploadInput"
              accept=".mp4,.avi,.mkv,.mov,.wmv,.flv,.mpeg,.mpg"
              className="hidden"
              onChange={handleVideoUpload}
            />
            <div className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded bg-white border border-hairline flex items-center justify-center shrink-0 text-slate-600">
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <polygon points="23 7 16 12 23 17 23 7"></polygon>
                  <rect x="1" y="5" width="15" height="14" rx="2"></rect>
                </svg>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-800">
                    Click to choose or drop CCTV video file
                  </span>
                  <span className="text-[11px] text-slate-500">.mp4, .avi, .mkv, .mov</span>
                </div>
                <div
                  id="videoUploadStatus"
                  className="mt-2 text-xs font-mono text-slate-700 bg-white border border-hairline rounded px-2.5 py-1.5 truncate"
                >
                  {videoFile
                    ? `${videoFile.name}${isUploading || uploadProgress > 0 ? ` (${uploadProgress}%)` : ''}`
                    : uploadedClip
                    ? `${uploadedClip.original_filename} (saved on server)`
                    : 'No video selected'}
                </div>
                {(isUploading || uploadProgress > 0) && (
                  <div className="mt-2 w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
                    <div
                      id="videoUploadProgressBar"
                      className="bg-steel h-1.5 transition-all duration-150"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                )}
              </div>
            </div>
          </label>
        </div>

        {/* Interactive Video Frame Preview & Click-to-Draw ATM Zone */}
        {previewVideoUrl && (
          <div className="border border-hairline rounded-md bg-canvas/30 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-semibold text-slate-900">ATM Zone Preview</span>
                <span className="text-slate-500 ml-2">
                  {isDrawingZone
                    ? 'Click on the video frame around the ATM standing area to place vertices.'
                    : 'Scrub or pause on a frame, then click Draw Custom Zone to mark vertices.'}
                </span>
              </div>
              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-white border border-hairline text-slate-700">
                {previewPoints.length === 0
                  ? 'No zone drawn'
                  : previewPoints.length < 3
                  ? `${previewPoints.length}/3+ vertices placed`
                  : `${previewPoints.length} vertices ${selectedPresetId ? '(Preset)' : '(Custom)'}`}
              </span>
            </div>

            <div
              className="relative mx-auto w-full bg-slate-950 rounded overflow-hidden border border-slate-300 select-none"
              style={{
                aspectRatio: `${videoDims.w} / ${videoDims.h}`,
                maxWidth: `min(100%, ${Math.round((380 * videoDims.w) / Math.max(1, videoDims.h))}px)`,
              }}
            >
              <video
                ref={previewVideoRef}
                key={previewVideoUrl}
                src={previewVideoUrl}
                controls={!isDrawingZone}
                playsInline
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const vid = e.currentTarget;
                  if (vid.videoWidth > 0 && vid.videoHeight > 0) {
                    setVideoDims({ w: vid.videoWidth, h: vid.videoHeight });
                  }
                  setPreviewCurrentTime(vid.currentTime || 0);
                }}
                onTimeUpdate={(e) => setPreviewCurrentTime(e.currentTarget.currentTime)}
                onPlay={() => setIsPreviewPlaying(true)}
                onPause={() => setIsPreviewPlaying(false)}
                className="block w-full h-full"
              />

              <svg
                ref={zoneSvgRef}
                id="zoneDrawOverlay"
                viewBox={`0 0 ${videoDims.w} ${videoDims.h}`}
                onClick={handleZoneCanvasClick}
                className={`absolute inset-0 w-full h-full ${
                  isDrawingZone ? 'cursor-crosshair pointer-events-auto' : 'pointer-events-none'
                }`}
              >
                {previewPoints.length >= 3 && (
                  <polygon
                    points={previewPoints.map(([x, y]) => `${x * videoDims.w},${y * videoDims.h}`).join(' ')}
                    fill={isDrawingZone ? 'rgba(14, 165, 233, 0.28)' : 'rgba(14, 165, 233, 0.18)'}
                    stroke="#0ea5e9"
                    strokeWidth={Math.max(2, videoDims.w * 0.003)}
                  />
                )}
                {previewPoints.length === 2 && (
                  <polyline
                    points={previewPoints.map(([x, y]) => `${x * videoDims.w},${y * videoDims.h}`).join(' ')}
                    fill="none"
                    stroke="#0ea5e9"
                    strokeWidth={Math.max(2, videoDims.w * 0.003)}
                    strokeDasharray={`${Math.max(6, videoDims.w * 0.009)} ${Math.max(4, videoDims.w * 0.006)}`}
                  />
                )}
                {previewPoints.map(([x, y], idx) => {
                  const r = Math.max(5, videoDims.w * 0.008);
                  const strokeW = Math.max(1.5, videoDims.w * 0.0025);
                  return (
                    <g key={`${idx}-${x}-${y}`}>
                      <circle
                        cx={x * videoDims.w}
                        cy={y * videoDims.h}
                        r={r}
                        fill={idx === 0 ? '#10b981' : '#0ea5e9'}
                        stroke="#ffffff"
                        strokeWidth={strokeW}
                      />
                      <text
                        x={x * videoDims.w + r * 1.35}
                        y={y * videoDims.h - r * 0.5}
                        fill="#ffffff"
                        stroke="#0f172a"
                        strokeWidth={Math.max(2, videoDims.w * 0.003)}
                        paintOrder="stroke"
                        fontSize={Math.max(11, videoDims.w * 0.014)}
                        fontWeight="700"
                      >
                        {idx + 1}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleTogglePlayPause}
                  className="px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-50 rounded text-[11px] font-medium text-slate-700"
                >
                  {isPreviewPlaying ? 'Pause' : 'Play'}
                </button>
                <button
                  type="button"
                  onClick={() => handleNudgePreview(-1)}
                  className="px-2 py-1 bg-white border border-slate-300 hover:bg-slate-50 rounded text-[11px] font-mono text-slate-700"
                >
                  -1s
                </button>
                <button
                  type="button"
                  onClick={() => handleNudgePreview(1)}
                  className="px-2 py-1 bg-white border border-slate-300 hover:bg-slate-50 rounded text-[11px] font-mono text-slate-700"
                >
                  +1s
                </button>
                <span className="font-mono text-[11px] text-slate-500 ml-1">
                  {previewCurrentTime.toFixed(1)}s
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  id="btnDrawCustomZone"
                  type="button"
                  onClick={handleToggleDrawZone}
                  className={`px-3 py-1.5 rounded text-[11px] font-semibold border transition-colors ${
                    isDrawingZone
                      ? 'bg-steel text-white border-steel hover:bg-steel-hover'
                      : 'bg-white text-slate-800 border-slate-300 hover:border-steel hover:text-steel'
                  }`}
                >
                  {isDrawingZone ? 'Done Drawing' : 'Draw Custom Zone'}
                </button>
                <button
                  id="btnUndoZonePoint"
                  type="button"
                  onClick={handleUndoZonePoint}
                  disabled={previewPoints.length === 0}
                  className="px-2.5 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed rounded text-[11px] font-medium text-slate-700"
                >
                  Undo Point
                </button>
                <button
                  id="btnClearZone"
                  type="button"
                  onClick={handleClearZone}
                  disabled={previewPoints.length === 0 && !selectedPresetId && !zonePolygonText.trim()}
                  className="px-2.5 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed rounded text-[11px] font-medium text-slate-700"
                >
                  Clear Zone
                </button>
                <button
                  id="btnApplyZonePreset"
                  type="button"
                  onClick={handleApplyPreset}
                  disabled={zones.length === 0}
                  className="px-2.5 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed rounded text-[11px] font-medium text-slate-700"
                >
                  Apply Preset
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Step 2 & Step 3 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-1 border-t border-hairline">
          {/* Step 2: ATM Zone Dropdown */}
          <div className="pt-3">
            <label htmlFor="zonePresetSelect" className="block text-xs font-semibold text-slate-900 mb-1.5">
              2. ATM Zone
            </label>
            <select
              id="zonePresetSelect"
              value={selectedPresetId}
              onChange={(e) => handlePresetChange(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded text-xs bg-white text-slate-800"
            >
              <option value="">
                {!selectedPresetId && previewPoints.length >= 3
                  ? `Custom Zone (${previewPoints.length} vertices)`
                  : 'Select an ATM camera zone...'}
              </option>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.note ? `${z.note} — ${z.id}` : z.id}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-500 mt-1.5">
              {!selectedPresetId && previewPoints.length > 0 && previewPoints.length < 3
                ? `Place ${3 - previewPoints.length} more point(s) on the video preview, or choose a preset.`
                : !selectedPresetId && previewPoints.length >= 3
                ? `Using custom polygon (${previewPoints.length} vertices) drawn on the video preview.`
                : 'Choose a calibrated camera zone preset or click Draw Custom Zone on the preview above.'}
            </p>
          </div>

          {/* Step 3: Transaction Timing */}
          <div className="pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label className="text-xs font-semibold text-slate-900">3. Transaction Timing</label>
              <div className="inline-flex rounded border border-slate-300 bg-slate-100 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setTimingMode('offset')}
                  className={`px-2 py-0.5 rounded font-medium transition-colors ${
                    timingMode === 'offset'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Offset (sec)
                </button>
                <button
                  type="button"
                  onClick={() => setTimingMode('exact')}
                  className={`px-2 py-0.5 rounded font-medium transition-colors ${
                    timingMode === 'exact'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Exact Clock Time
                </button>
              </div>
            </div>

            {timingMode === 'offset' ? (
              <div>
                <div className="flex items-center gap-2">
                  <input
                    id="transactionOffsetInput"
                    type="number"
                    min="0"
                    step="1"
                    value={txOffsetInput}
                    onChange={(e) => setTxOffsetInput(e.target.value)}
                    placeholder="100"
                    className="w-full px-3 py-2 border border-slate-300 rounded font-mono text-xs"
                  />
                  <span className="text-xs text-slate-600 whitespace-nowrap">sec from start</span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1.5">
                  {computedOffsetClockTime
                    ? `Matches ${formatReadableWallTime(computedOffsetClockTime)} ${tzBadge} against video start.`
                    : 'Seconds elapsed from the beginning of the recording to the transaction.'}
                </p>
              </div>
            ) : (
              <div>
                <input
                  id="transactionTimeInput"
                  type="datetime-local"
                  step="1"
                  value={transactionTime}
                  onChange={(e) => setTransactionTime(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded font-mono text-xs"
                />
                <p className="text-[11px] text-slate-500 mt-1.5">
                  Exact date and time from the bank transaction slip ({tzBadge}).
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Collapsible Advanced Settings Accordion */}
        <div className="border border-hairline rounded-md bg-canvas/40">
          <button
            type="button"
            onClick={() => setShowAdvanced((prev) => !prev)}
            aria-expanded={showAdvanced}
            className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-slate-700 hover:text-slate-900"
          >
            <span className="flex items-center gap-2">
              <span>Advanced Settings</span>
              {advancedNeedsAttention && (
                <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-semibold">
                  {missingStartTimeAfterUpload ? 'Start time required' : 'Attention needed'}
                </span>
              )}
            </span>
            <span className="text-[11px] font-normal text-slate-500">{showAdvanced ? 'Hide ▲' : 'Show ▼'}</span>
          </button>

          {showAdvanced && (
            <div className="px-3.5 pb-4 pt-2 border-t border-hairline space-y-4 text-xs bg-white rounded-b-md">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="clipStartTimeInput" className="block font-semibold text-slate-800 mb-1">
                    Recording Start Time
                  </label>
                  <input
                    id="clipStartTimeInput"
                    type="datetime-local"
                    step="1"
                    value={clipStartTime}
                    onChange={(e) => setClipStartTime(e.target.value)}
                    className={`w-full px-2.5 py-1.5 border rounded font-mono text-xs ${
                      missingStartTimeAfterUpload ? 'border-amber-500 bg-amber-50' : 'border-slate-300'
                    }`}
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Leave blank to auto-detect from video metadata. Prompted only if unavailable.
                  </p>
                </div>

                <div>
                  <label htmlFor="atmIdInput" className="block font-semibold text-slate-800 mb-1">
                    Terminal Label Override
                  </label>
                  <input
                    id="atmIdInput"
                    type="text"
                    value={atmId}
                    onChange={(e) => setAtmId(e.target.value)}
                    placeholder="Optional custom terminal or camera ID"
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono text-xs"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Optional identifier attached to the case record.
                  </p>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="zonePolygonInput" className="font-semibold text-slate-800">
                    Custom Zone Polygon (JSON)
                  </label>
                  {zonePolygonText && (
                    <button
                      type="button"
                      onClick={() => {
                        setZonePolygonText('');
                        setSelectedPresetId('');
                      }}
                      className="text-[11px] text-steel hover:underline"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <input
                  id="zonePolygonInput"
                  type="text"
                  value={zonePolygonText}
                  onChange={(e) => setZonePolygonText(e.target.value)}
                  placeholder="[[0.1,0.2],[0.9,0.2],[0.9,0.9],[0.1,0.9]]"
                  className={`w-full px-2.5 py-1.5 border rounded font-mono text-xs ${
                    polygonCheck.ok ? 'border-slate-300' : 'border-red-400 bg-red-50'
                  }`}
                />
                {!polygonCheck.ok ? (
                  <p className="text-[11px] text-red-700 mt-1">{polygonCheck.error}</p>
                ) : terminalNeedsZone ? (
                  <p className="text-[11px] text-amber-700 mt-1">
                    Terminal &ldquo;{trimmedAtmId}&rdquo; has no matching preset. Choose an ATM Zone above or enter custom coordinates.
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-500 mt-1">
                    Normalized [x, y] coordinates from 0 to 1. Auto-filled when an ATM Zone preset is chosen.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="windowSecInput" className="block font-semibold text-slate-800 mb-1">
                    Window (+/- sec)
                  </label>
                  <input
                    id="windowSecInput"
                    type="number"
                    min={minWindowSec}
                    max={maxWindowSec}
                    step="1"
                    value={windowSec}
                    onChange={(e) => setWindowSec(Number(e.target.value))}
                    className={`w-full px-2.5 py-1.5 border rounded font-mono text-xs ${
                      windowCapExceeded ? 'border-red-400 bg-red-50' : 'border-slate-300'
                    }`}
                  />
                  <p className={`text-[11px] mt-1 ${windowCapExceeded ? 'text-red-700 font-semibold' : 'text-slate-500'}`}>
                    Est. frames: {estimatedFrames.toFixed(0)} / {maxSampledFrames} limit
                  </p>
                </div>

                <div>
                  <label htmlFor="sampleFpsInput" className="block font-semibold text-slate-800 mb-1">
                    Sample FPS
                  </label>
                  <input
                    id="sampleFpsInput"
                    type="number"
                    min={minSampleFps}
                    max={maxSampleFps}
                    step="0.5"
                    value={sampleFps}
                    onChange={(e) => setSampleFps(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="trackerSelect" className="block font-semibold text-slate-800 mb-1">
                    Tracker
                  </label>
                  <select
                    id="trackerSelect"
                    value={tracker}
                    onChange={(e) => setTracker(e.target.value as 'iou' | 'bytetrack')}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs bg-white"
                  >
                    <option value="iou">Standard (IoU)</option>
                    <option value="bytetrack">ByteTrack</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="clipNotesInput" className="block font-semibold text-slate-800 mb-1">
                  Case Notes
                </label>
                <input
                  id="clipNotesInput"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional investigator notes..."
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs"
                />
              </div>
            </div>
          )}
        </div>

        {/* Submit Action */}
        <div className="flex items-center justify-end pt-1">
          <button
            id="btnRunPipeline"
            type="button"
            onClick={handleUploadAndProcess}
            disabled={(!videoFile && !uploadedClip) || isUploading || isProcessing || windowCapExceeded || !polygonCheck.ok}
            className="px-5 py-2.5 text-xs font-semibold bg-steel hover:bg-steel-hover disabled:bg-slate-300 disabled:cursor-not-allowed text-white rounded transition-colors"
          >
            {isUploading
              ? `Uploading Video (${uploadProgress}%)...`
              : isProcessing
              ? 'Processing Video...'
              : uploadedClip
              ? 'Save & Process Video'
              : 'Upload & Analyze Video'}
          </button>
        </div>
      </div>

      {/* Live / Recoverable Job Status */}
      {activeRun && (
        <div className="bg-white border border-hairline rounded-md p-4 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-slate-900">
              Processing Run #{activeRun.run_id} &bull;{' '}
              <span className="uppercase text-slate-700">{activeRun.status}</span>
              {activeRun.served_from_demo_pack && (
                <span className="ml-2 px-2 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px]">
                  Demo Result
                </span>
              )}
            </div>
            <span className="font-mono text-slate-600">
              {describeStage(activeRun.stage, activeRun.status)} ({runProgressInfo.label})
            </span>
          </div>

          <div className="w-full bg-slate-200 rounded-full h-2 overflow-hidden">
            {runProgressInfo.pct !== null ? (
              <div
                className={`h-2 transition-all duration-200 ${
                  activeRun.status === 'failed'
                    ? 'bg-red-600'
                    : activeRun.status === 'done'
                    ? 'bg-status-emerald'
                    : 'bg-steel'
                }`}
                style={{ width: `${runProgressInfo.pct}%` }}
              />
            ) : (
              <div className="h-2 w-1/3 bg-steel animate-pulse rounded-full" />
            )}
          </div>

          {activeRun.progress_message && (
            <div className="text-[11px] text-slate-600">{activeRun.progress_message}</div>
          )}

          {activeRun.result?.warnings && activeRun.result.warnings.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded p-2 text-[11px] text-amber-900 space-y-0.5">
              {activeRun.result.warnings.map((w, i) => (
                <div key={i}>Note: {w}</div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Compact Saved Runs & Indexing Status */}
      {uploadedClip && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Saved Runs */}
          <div className="bg-white border border-hairline rounded-md overflow-hidden">
            <div className="px-4 py-2 bg-canvas border-b border-hairline flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">Saved Runs ({clipRuns.length})</span>
              <button
                type="button"
                onClick={() => void refreshClipHistory(uploadedClip.id)}
                className="text-[11px] font-semibold text-steel hover:underline"
              >
                Refresh
              </button>
            </div>
            <div className="divide-y divide-hairline text-xs max-h-52 overflow-y-auto">
              {clipRuns.length === 0 ? (
                <div className="p-3.5 text-slate-400 text-[11px]">No runs started for this clip yet.</div>
              ) : (
                clipRuns.map((run) => {
                  const pInfo = formatProgressDisplay(run.progress);
                  return (
                    <div key={run.run_id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-slate-900">
                          Run #{run.run_id} &bull; <span className="capitalize">{run.status}</span> ({pInfo.label})
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Offset +{run.tx_offset_sec.toFixed(1)}s (+/-{run.window_sec}s) &bull;{' '}
                          {describeStage(run.stage, run.status)}
                        </div>
                        {run.error_message && (
                          <div className="text-[11px] text-red-700 mt-0.5">
                            {run.error_message} {run.error_advice || ''}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {run.status === 'done' && run.result && (
                          <button
                            type="button"
                            onClick={() => onOpenCase(buildCaseFromRun(uploadedClip, run.result!))}
                            className="px-2.5 py-1 text-[11px] font-semibold bg-status-emerald text-white rounded"
                          >
                            Open Result
                          </button>
                        )}
                        {(run.status === 'queued' || run.status === 'running') && (
                          <button
                            type="button"
                            onClick={() => void pollRunUntilSettled(run.run_id, uploadedClip)}
                            className="px-2.5 py-1 text-[11px] font-semibold bg-steel text-white rounded"
                          >
                            Resume
                          </button>
                        )}
                        {run.status === 'failed' && (
                          <button
                            type="button"
                            onClick={() => void handleRetryFailedRun(run)}
                            className="px-2.5 py-1 text-[11px] font-semibold bg-red-700 text-white rounded"
                          >
                            Retry
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Indexing Status */}
          <div className="bg-white border border-hairline rounded-md overflow-hidden">
            <div className="px-4 py-2 bg-canvas border-b border-hairline flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">
                Face Search Indexing ({clipIndexes.length})
              </span>
              <button
                type="button"
                disabled={isIndexing}
                onClick={() => void handleTriggerIndex()}
                className="px-2.5 py-1 text-[11px] font-semibold bg-steel hover:bg-steel-hover disabled:bg-slate-300 text-white rounded"
              >
                {isIndexing ? 'Indexing...' : 'Index / Retry'}
              </button>
            </div>
            <div className="p-3.5 text-xs space-y-2">
              {activeIndexDetail ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      Index #{activeIndexDetail.index_id} &bull; {activeIndexDetail.status.toUpperCase()} (
                      {indexProgressInfo.label})
                    </span>
                    <span className="font-mono text-[11px] text-slate-600">
                      {activeIndexDetail.start_sec.toFixed(1)}s &ndash; {activeIndexDetail.end_sec.toFixed(1)}s
                    </span>
                  </div>
                  <div className="w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
                    {indexProgressInfo.pct !== null ? (
                      <div className="bg-steel h-1.5 transition-all" style={{ width: `${indexProgressInfo.pct}%` }} />
                    ) : (
                      <div className="bg-steel h-1.5 w-1/3 animate-pulse rounded-full" />
                    )}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    {describeStage(activeIndexDetail.stage, activeIndexDetail.status)} &bull;{' '}
                    {activeIndexDetail.tracks?.length ?? 0} tracks &bull; {activeIndexDetail.total_embeddings ?? 0}{' '}
                    face samples
                  </div>
                  {autoIndexTruncated600 && (
                    <div className="bg-amber-50 border border-amber-200 rounded p-2 text-[11px] text-amber-900">
                      Auto-index covers the first 600.0s of this {uploadedClip.duration_sec.toFixed(1)}s video.
                    </div>
                  )}
                  {activeIndexDetail.warnings && activeIndexDetail.warnings.length > 0 && (
                    <div className="bg-amber-50 border border-amber-200 rounded p-2 text-[11px] text-amber-900 space-y-0.5">
                      {activeIndexDetail.warnings.map((w, idx) => (
                        <div key={idx}>Note: {w}</div>
                      ))}
                    </div>
                  )}
                  {activeIndexDetail.status === 'failed' && (
                    <div className="bg-red-50 border border-red-200 rounded p-2 text-[11px] text-red-900">
                      {activeIndexDetail.error_message || activeIndexDetail.error_code}{' '}
                      {activeIndexDetail.error_advice || ''}
                    </div>
                  )}
                </>
              ) : (
                <div className="text-slate-400 text-[11px]">
                  No search index built yet. Click &ldquo;Index / Retry&rdquo; to index faces across 0&ndash;
                  {Math.min(600, uploadedClip.duration_sec).toFixed(1)}s.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Compact Pipeline Execution Progress */}
      <div className="bg-white border border-hairline rounded-md overflow-hidden">
        <div className="px-4 py-2 bg-canvas border-b border-hairline flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-900">Pipeline Execution Progress</span>
          <span id="pipelineStatusBadge" className="font-mono text-[11px] text-slate-500">
            {isUploading || isProcessing
              ? `RUNNING • STAGE ${currentStage}/5`
              : completedCase
              ? 'COMPLETE'
              : 'IDLE'}
          </span>
        </div>

        <div id="pipelineStagesContainer" className="grid grid-cols-1 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-hairline">
          {stages.map((stg, idx) => {
            const done = currentStage > idx + 1 || (completedCase !== null && currentStage >= idx + 1);
            const active = currentStage === idx + 1 && (isUploading || isProcessing);
            return (
              <div key={idx} className="p-2.5 flex sm:flex-col items-center sm:items-start justify-between gap-1.5 text-xs">
                <div className="flex items-center gap-2">
                  <div
                    className={`w-5 h-5 rounded-full flex items-center justify-center font-mono text-[10px] font-semibold shrink-0 ${
                      done
                        ? 'bg-status-emeraldBg text-status-emerald border border-status-emeraldBorder'
                        : active
                        ? 'bg-steel-tint text-steel border border-steel animate-pulse'
                        : 'bg-slate-100 text-slate-400'
                    }`}
                  >
                    {done ? '✓' : idx + 1}
                  </div>
                  <div className="font-semibold text-[11px] text-slate-800 leading-tight">{stg.title.replace(/^\d+\.\s*/, '')}</div>
                </div>
                <span className="font-mono text-[10px] text-slate-400">
                  {done ? 'DONE' : active ? 'ACTIVE' : 'PENDING'}
                </span>
              </div>
            );
          })}
        </div>

        <div
          id="pipelineConsole"
          className="bg-sidebar text-slate-300 px-3.5 py-2.5 font-mono text-[11px] leading-relaxed h-24 overflow-y-auto border-t border-hairline"
        >
          {consoleLogs.map((log, i) => (
            <div key={i} className="text-slate-300">
              {log}
            </div>
          ))}
        </div>
      </div>

      {/* Completion Banner */}
      {completedCase && (
        <div
          id="pipelineSuccessBanner"
          className="bg-status-emeraldBg border border-status-emeraldBorder rounded-md p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div>
            <div className="text-xs font-semibold text-status-emerald">
              Analysis Complete &mdash; Evidence Ready for Review
            </div>
            <div id="pipelineSuccessDetail" className="text-xs text-slate-700 mt-0.5">
              {completedCase.caseId} &bull; {completedCase.candidates.length} candidate frame(s)
              {completedCase.quality !== null && completedCase.quality !== undefined
                ? ` • Quality Score ${completedCase.quality}/100`
                : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOpenCase(completedCase)}
            className="px-4 py-2 text-xs font-semibold bg-status-emerald hover:opacity-95 text-white rounded shrink-0"
          >
            Open in Case Inspector &rarr;
          </button>
        </div>
      )}
    </section>
  );
};
