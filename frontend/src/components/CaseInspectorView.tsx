import React, { useEffect, useRef, useState } from 'react';
import { MockCase } from '@/lib/mockData';
import { drawForensicFace, renderCCTVFrame } from '@/lib/forensicCanvas';
import { api, DEMO_MODE, extractApiError } from '@/lib/api';
import ReactCrop, { Crop, PixelCrop } from 'react-image-crop';
import { ReactCompareSlider, ReactCompareSliderImage } from 'react-compare-slider';
import {
  ClipOut,
  EnhanceResponse,
  Frame,
  RunResultOut,
  RunStatusOut,
  SearchResponse,
} from '@/types/forensic';

interface CaseInspectorViewProps {
  activeCase: MockCase | null;
  activeClip?: ClipOut | null;
  activeRunResult?: RunResultOut | null;
  activeRunStatus?: RunStatusOut | null;
  onSaveCase: (updatedCase: MockCase) => void;
  onRunResultUpdated?: (updatedResult: RunResultOut) => void;
  onRefreshMedia?: (clipId: string, runId: number) => Promise<void>;
  onAuditAction: (action: string, refId: string, details: string) => void;
}

export const CaseInspectorView: React.FC<CaseInspectorViewProps> = ({
  activeCase,
  activeClip = null,
  activeRunResult = null,
  activeRunStatus = null,
  onSaveCase,
  onRunResultUpdated,
  onRefreshMedia,
  onAuditAction,
}) => {
  const [currentCase, setCurrentCase] = useState<MockCase | null>(activeCase);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [videoDuration, setVideoDuration] = useState<number>(activeClip?.duration_sec || 36);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1.0);
  const [isEscalated, setIsEscalated] = useState<boolean>(false);

  // Overlays
  const [showBBox, setShowBBox] = useState<boolean>(true);
  const [showLandmarks, setShowLandmarks] = useState<boolean>(true);
  const [showClahe, setShowClahe] = useState<boolean>(false);
  const [showAlignmentGuides, setShowAlignmentGuides] = useState<boolean>(true);

  // Selected frame index (for real best_frames OR demo candidates)
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [selectedFrameIds, setSelectedFrameIds] = useState<string[]>([]);
  const [isSavingSelection, setIsSavingSelection] = useState<boolean>(false);
  const [inspectorStatusMsg, setInspectorStatusMsg] = useState<string | null>(null);
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const [mediaExpired, setMediaExpired] = useState<boolean>(false);

  // Full-frame natural image dimensions (for face_box overlay + crop scaling)
  const [frameNatSize, setFrameNatSize] = useState<{ w: number; h: number } | null>(null);

  // Tool tabs
  const [activeTool, setActiveTool] = useState<'standard' | 'crop_enhance' | 'face_search' | 'extract_frames'>('standard');

  // Enhance tool state
  const [crop, setCrop] = useState<Crop>({ unit: '%', width: 40, height: 40, x: 30, y: 20 });
  const [completedCrop, setCompletedCrop] = useState<PixelCrop | null>(null);
  const [enhanceScale, setEnhanceScale] = useState<2 | 4>(4);
  const [isEnhancing, setIsEnhancing] = useState<boolean>(false);
  const [enhanceResp, setEnhanceResp] = useState<EnhanceResponse | null>(null);

  // Search tool state
  const [includeShortTracks, setIncludeShortTracks] = useState<boolean>(false);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [searchResp, setSearchResp] = useState<SearchResponse | null>(null);

  // Demo-mode-only Extract frames
  const [extractStart, setExtractStart] = useState<number>(10.0);
  const [extractEnd, setExtractEnd] = useState<number>(25.0);
  const [extractFps, setExtractFps] = useState<number>(2.0);
  const [extractedFrames, setExtractedFrames] = useState<any[]>([]);
  const [isExtracting, setIsExtracting] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fullImgRef = useRef<HTMLImageElement | null>(null);
  const enhanceImgRef = useRef<HTMLImageElement | null>(null);

  // Demo canvases
  const cctvCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rawFaceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const restoredFaceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const candidateCanvasesRef = useRef<(HTMLCanvasElement | null)[]>([]);

  useEffect(() => {
    setCurrentCase(activeCase);
    setSelectedIdx(activeCase?.primaryCandidateIdx || 0);
  }, [activeCase]);

  useEffect(() => {
    if (activeRunResult) {
      const preselected = activeRunResult.best_frames
        .filter((f) => Boolean(f.selected))
        .map((f) => String(f.frame_id));
      setSelectedFrameIds(preselected);
      setMediaExpired(false);
      setInspectorError(null);
      setEnhanceResp(null);
      setSearchResp(null);
      setSelectedIdx(0);
      if (activeRunResult.best_frames[0]) {
        setCurrentTime(activeRunResult.best_frames[0].timestamp_sec);
      }
      if (activeClip?.duration_sec) {
        setVideoDuration(activeClip.duration_sec);
      }
    }
  }, [activeRunResult?.run_id, activeClip?.id]);

  // Demo-mode canvas animation loop (strictly gated behind DEMO_MODE)
  useEffect(() => {
    if (!DEMO_MODE || !currentCase || activeRunResult) return;
    let animId: number;
    let lastTs = performance.now();

    const loop = (now: number) => {
      const dt = (now - lastTs) / 1000;
      lastTs = now;
      if (isPlaying) {
        setCurrentTime((prev) => {
          const next = prev + dt * playbackSpeed;
          return next > 36.0 ? 0 : next;
        });
      }
      if (cctvCanvasRef.current) {
        renderCCTVFrame(
          cctvCanvasRef.current,
          currentCase,
          currentTime,
          { bbox: showBBox, landmarks: showLandmarks, clahe: showClahe },
          isPlaying
        );
      }
      animId = requestAnimationFrame(loop);
    };
    animId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animId);
  }, [DEMO_MODE, activeRunResult, isPlaying, playbackSpeed, currentCase, currentTime, showBBox, showLandmarks, showClahe]);

  useEffect(() => {
    if (!DEMO_MODE || !currentCase || activeRunResult) return;
    const cand = currentCase.candidates[selectedIdx] || currentCase.candidates[0];
    if (!cand) return;
    if (rawFaceCanvasRef.current) {
      drawForensicFace(rawFaceCanvasRef.current, currentCase.faceProfile, {
        isRaw: true,
        yaw: cand.yaw,
        pitch: cand.pitch,
        blur: cand.blur,
        dark: cand.dark,
        glare: cand.glare,
        handOcc: cand.handOcc,
        showGuide: false,
      });
    }
    if (restoredFaceCanvasRef.current) {
      drawForensicFace(restoredFaceCanvasRef.current, currentCase.faceProfile, {
        isRaw: false,
        yaw: cand.yaw,
        pitch: cand.pitch,
        blur: cand.blur,
        dark: cand.dark,
        glare: cand.glare,
        handOcc: cand.handOcc,
        showGuide: showAlignmentGuides,
      });
    }
    currentCase.candidates.forEach((c, idx) => {
      const cvs = candidateCanvasesRef.current[idx];
      if (cvs) {
        drawForensicFace(cvs, currentCase.faceProfile, {
          isRaw: idx !== currentCase.primaryCandidateIdx,
          yaw: c.yaw,
          pitch: c.pitch,
          blur: c.blur,
          dark: c.dark,
          glare: c.glare,
          handOcc: c.handOcc,
        });
      }
    });
  }, [DEMO_MODE, activeRunResult, selectedIdx, currentCase, showAlignmentGuides]);

  // Connected empty state when no run is active
  if (!DEMO_MODE && !activeRunResult) {
    return (
      <section id="view-inspector" className="max-w-[900px] mx-auto bg-white border border-hairline rounded-md p-8 text-center space-y-3">
        <h2 className="text-base font-semibold text-slate-900">No Processed Run Selected</h2>
        <p className="text-xs text-slate-500">
          Select a completed clip run from Dashboard or Transactions, or upload and process CCTV footage in Ingest Footage.
        </p>
      </section>
    );
  }

  const realFrames: Frame[] = activeRunResult?.best_frames || [];
  const selectedRealFrame: Frame | null = realFrames[selectedIdx] || realFrames[0] || null;
  const durationSec = Math.max(0.1, activeClip?.duration_sec || videoDuration || 30);

  const seekVideo = (targetSec: number) => {
    const clamped = Math.max(0, Math.min(durationSec, targetSec));
    setCurrentTime(clamped);
    if (videoRef.current) {
      videoRef.current.currentTime = clamped;
    }
  };

  const handleStepFrame = (deltaFrames: number) => {
    const fps = activeClip?.fps && activeClip.fps > 0 ? activeClip.fps : 25;
    if (videoRef.current) {
      videoRef.current.pause();
    }
    setIsPlaying(false);
    seekVideo(currentTime + deltaFrames / fps);
  };

  const handleTogglePlay = () => {
    if (videoRef.current) {
      if (videoRef.current.paused) {
        void videoRef.current.play();
        setIsPlaying(true);
      } else {
        videoRef.current.pause();
        setIsPlaying(false);
      }
      return;
    }
    setIsPlaying((p) => !p);
  };

  const handleCycleSpeed = () => {
    const speeds = [0.25, 0.5, 1.0, 2.0];
    const next = speeds[(speeds.indexOf(playbackSpeed) + 1) % speeds.length];
    setPlaybackSpeed(next);
    if (videoRef.current) {
      videoRef.current.playbackRate = next;
    }
  };

  const handleToggleSelectedFrame = (frameId: string | number) => {
    const fid = String(frameId);
    setSelectedFrameIds((prev) => (prev.includes(fid) ? prev.filter((x) => x !== fid) : [...prev, fid]));
  };

  const handleSaveSelection = async () => {
    if (!activeRunResult) return;
    setIsSavingSelection(true);
    setInspectorError(null);
    setInspectorStatusMsg(null);
    try {
      const resp = await api.saveRunSelection(activeRunResult.run_id, selectedFrameIds);
      setSelectedFrameIds(resp.selected_frame_ids);
      const updatedFrames = activeRunResult.best_frames.map((fr) => ({
        ...fr,
        selected: resp.selected_frame_ids.includes(String(fr.frame_id)),
      }));
      onRunResultUpdated?.({ ...activeRunResult, best_frames: updatedFrames });
      setInspectorStatusMsg(`Saved ${resp.selected_frame_ids.length} selected frame(s) on server.`);
    } catch (err) {
      const parsed = extractApiError(err);
      setInspectorError(`[${parsed.code}] ${parsed.detail}`);
    } finally {
      setIsSavingSelection(false);
    }
  };

  const computeFullFrameCropBox = (): [number, number, number, number] => {
    const img = enhanceImgRef.current || fullImgRef.current;
    const natW = frameNatSize?.w || img?.naturalWidth || activeClip?.width || 640;
    const natH = frameNatSize?.h || img?.naturalHeight || activeClip?.height || 480;

    if (img && completedCrop && completedCrop.width >= 4 && completedCrop.height >= 4 && img.width > 0 && img.height > 0) {
      const scaleX = natW / img.width;
      const scaleY = natH / img.height;
      const x = Math.max(0, Math.round(completedCrop.x * scaleX));
      const y = Math.max(0, Math.round(completedCrop.y * scaleY));
      const w = Math.max(8, Math.min(natW - x, Math.round(completedCrop.width * scaleX)));
      const h = Math.max(8, Math.min(natH - y, Math.round(completedCrop.height * scaleY)));
      return [x, y, w, h];
    }

    if (selectedRealFrame?.face_box && selectedRealFrame.face_box.length === 4) {
      const [fx, fy, fw, fh] = selectedRealFrame.face_box;
      const x = Math.max(0, Math.round(fx));
      const y = Math.max(0, Math.round(fy));
      const w = Math.max(8, Math.min(natW - x, Math.round(fw)));
      const h = Math.max(8, Math.min(natH - y, Math.round(fh)));
      return [x, y, w, h];
    }

    const w = Math.max(16, Math.round(natW * 0.4));
    const h = Math.max(16, Math.round(natH * 0.4));
    return [Math.round((natW - w) / 2), Math.round((natH - h) / 2), w, h];
  };

  const handleEnhanceFrame = async () => {
    if (!activeRunResult || !selectedRealFrame) return;
    setIsEnhancing(true);
    setInspectorError(null);
    setInspectorStatusMsg(null);
    try {
      const cropBox = computeFullFrameCropBox();
      const resp = await api.enhanceRunFrame(activeRunResult.run_id, selectedRealFrame.frame_id, {
        crop_box: cropBox,
        scale: enhanceScale,
        method: 'lanczos',
      });
      setEnhanceResp(resp);
      const updatedFrames = activeRunResult.best_frames.map((fr) =>
        String(fr.frame_id) === String(selectedRealFrame.frame_id)
          ? {
              ...fr,
              enhanced: true,
              enhancement: {
                enhanced_path: resp.enhanced_url,
                method: resp.method,
                scale: resp.scale,
                model_version: resp.model_version,
                crop_box: resp.crop_box as [number, number, number, number],
                search_embedding_source: resp.search_embedding_source,
                enhanced_url: resp.enhanced_url,
              },
            }
          : fr
      );
      onRunResultUpdated?.({ ...activeRunResult, best_frames: updatedFrames });
      setInspectorStatusMsg(
        `Enhanced frame ${resp.frame_id} (${resp.method} x${resp.scale}${resp.cached ? ', cached' : ''}).`
      );
    } catch (err) {
      const parsed = extractApiError(err);
      setInspectorError(`[${parsed.code}] ${parsed.detail}`);
    } finally {
      setIsEnhancing(false);
    }
  };

  const handleSearchFrame = async () => {
    if (!activeRunResult || !selectedRealFrame) return;
    setIsSearching(true);
    setInspectorError(null);
    try {
      const resp = await api.searchRunFrame({
        run_id: activeRunResult.run_id,
        frame_id: selectedRealFrame.frame_id,
        top_k: 10,
        best_per_clip: true,
        include_short_tracks: includeShortTracks,
      });
      setSearchResp(resp);
    } catch (err) {
      const parsed = extractApiError(err);
      setInspectorError(`[${parsed.code}] ${parsed.detail}`);
    } finally {
      setIsSearching(false);
    }
  };

  const handleExportEvidencePdf = async () => {
    setInspectorError(null);
    try {
      if (activeRunResult) {
        const blob = await api.downloadRunEvidencePdf(activeRunResult.run_id, searchResp?.search_id ?? null);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `evidence_RUN-${activeRunResult.run_id}${searchResp ? `_search-${searchResp.search_id}` : ''}.pdf`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        setInspectorStatusMsg(
          `Downloaded Evidence PDF${searchResp ? ` (including search #${searchResp.search_id})` : ''}.`
        );
      } else if (DEMO_MODE && currentCase) {
        const blob = await api.downloadEvidencePdf(currentCase.caseId);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `STRIX_EVIDENCE_${currentCase.caseId}.pdf`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      const parsed = extractApiError(err);
      setInspectorError(`[${parsed.code}] ${parsed.detail}`);
    }
  };

  const handleRefreshUrls = async () => {
    if (!activeRunResult || !onRefreshMedia) return;
    setInspectorError(null);
    try {
      await onRefreshMedia(activeRunResult.clip_id, activeRunResult.run_id);
      setMediaExpired(false);
      setInspectorStatusMsg('Refreshed signed media URLs from server.');
    } catch (err) {
      const parsed = extractApiError(err);
      setInspectorError(`[${parsed.code}] ${parsed.detail}`);
    }
  };

  const activeOriginalFrameUrl = selectedRealFrame ? api.getMediaUrl(selectedRealFrame.image_url) : undefined;
  const activeCropUrl = selectedRealFrame
    ? api.getMediaUrl(selectedRealFrame.crop_url || selectedRealFrame.image_url)
    : undefined;
  const activeEnhancedUrl =
    (enhanceResp && String(enhanceResp.frame_id) === String(selectedRealFrame?.frame_id)
      ? api.getMediaUrl(enhanceResp.enhanced_url)
      : undefined) ||
    api.getMediaUrl(selectedRealFrame?.enhancement?.enhanced_url);

  const bboxOverlayStyle = (() => {
    if (!showBBox || !selectedRealFrame?.face_box || selectedRealFrame.face_box.length !== 4 || !frameNatSize) {
      return null;
    }
    const [bx, by, bw, bh] = selectedRealFrame.face_box;
    if (frameNatSize.w <= 0 || frameNatSize.h <= 0 || bw <= 0 || bh <= 0) return null;
    return {
      left: `${Math.max(0, Math.min(100, (bx / frameNatSize.w) * 100))}%`,
      top: `${Math.max(0, Math.min(100, (by / frameNatSize.h) * 100))}%`,
      width: `${Math.max(0, Math.min(100, (bw / frameNatSize.w) * 100))}%`,
      height: `${Math.max(0, Math.min(100, (bh / frameNatSize.h) * 100))}%`,
    };
  })();

  const demoCandidate = DEMO_MODE && currentCase ? currentCase.candidates[selectedIdx] || currentCase.candidates[0] : null;

  return (
    <section id="view-inspector" className="space-y-4 max-w-[1440px] mx-auto">
      {/* Mandatory Human Verification Notice + Fake / Demo Pack Badges */}
      <div className="bg-status-amberBg border border-status-amberBorder rounded-md px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-800">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-status-amber">MANDATORY PROTOCOL:</span>
          <span>
            {activeRunResult?.notice ||
              'Possible matches only. A human investigator must verify every result.'}
          </span>
          {activeRunResult?.pipeline_mode === 'fake' && activeRunResult.banner && (
            <span className="px-2 py-0.5 rounded bg-slate-900 text-white font-mono text-[10px] font-bold">
              {activeRunResult.banner}
            </span>
          )}
          {activeRunResult?.served_from_demo_pack && (
            <span className="px-2 py-0.5 rounded bg-amber-200 text-amber-950 font-mono text-[10px] font-semibold border border-amber-400">
              precomputed demo result
            </span>
          )}
        </div>
        <span className="font-mono text-[10px] text-slate-500 font-semibold uppercase">ISO/IEC 27037</span>
      </div>

      {/* Warnings & Low Margin / Selection Reason Strip */}
      {activeRunResult &&
        (activeRunResult.link_low_margin ||
          (activeRunResult.warnings && activeRunResult.warnings.length > 0) ||
          (activeRunResult.show_selection_reason && activeRunResult.selection_reason)) && (
          <div className="bg-amber-50 border border-amber-300 rounded-md p-3 text-xs text-amber-950 space-y-1">
            {activeRunResult.link_low_margin && (
              <div className="font-semibold">
                LOW MARGIN LINKING: Top two person tracks scored within 20%; verify track association manually.
              </div>
            )}
            {activeRunResult.show_selection_reason && activeRunResult.selection_reason && (
              <div>
                <span className="font-semibold">Selection Note:</span> {activeRunResult.selection_reason}
              </div>
            )}
            {activeRunResult.warnings?.map((w, idx) => (
              <div key={idx} className="font-mono text-[11px]">
                WARNING: {w}
              </div>
            ))}
          </div>
        )}

      {(inspectorError || inspectorStatusMsg || mediaExpired) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-xs bg-white border-hairline">
          <div className="space-y-0.5">
            {inspectorError && <div className="text-red-700 font-mono font-semibold">{inspectorError}</div>}
            {inspectorStatusMsg && <div className="text-status-emerald font-semibold">{inspectorStatusMsg}</div>}
            {mediaExpired && (
              <div className="text-amber-800">
                A signed media URL failed or expired. Click Refresh Signed URLs to renew tokens.
              </div>
            )}
          </div>
          {activeRunResult && onRefreshMedia && (
            <button
              type="button"
              onClick={() => void handleRefreshUrls()}
              className="px-3 py-1.5 text-xs font-semibold bg-white border border-steel text-steel rounded hover:bg-steel-tint"
            >
              Refresh Signed URLs
            </button>
          )}
        </div>
      )}

      {/* Case Metadata & Tool Bar */}
      <div className="bg-white border border-hairline rounded-md p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div>
            <div className="flex items-center gap-2">
              <span id="inspCaseId" className="font-mono text-base font-semibold text-slate-900">
                {activeRunResult ? `RUN-${activeRunResult.run_id}` : currentCase?.caseId}
              </span>
              <span className="text-slate-300">/</span>
              <span id="inspTxnId" className="font-mono text-xs font-medium text-steel">
                {activeClip?.original_filename || currentCase?.txnId}
              </span>
            </div>
            <div id="inspTitleSub" className="text-xs text-slate-500 mt-0.5">
              Terminal: {activeClip?.atm_id || currentCase?.atmId || 'none'} &bull; Track:{' '}
              {activeRunResult
                ? activeRunResult.person_track_id !== null
                  ? `#${activeRunResult.person_track_id}`
                  : 'None linked'
                : 'Demo'}{' '}
              &bull; Link: {activeRunResult?.link_confidence || 'N/A'}
              {activeRunResult?.effective_sample_fps != null &&
                ` (${activeRunResult.effective_sample_fps} fps)`}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex rounded border border-hairline bg-canvas p-0.5 text-xs font-medium text-slate-600">
            <button
              onClick={() => setActiveTool('standard')}
              className={`px-2.5 py-1 rounded transition-colors ${
                activeTool === 'standard' ? 'bg-white text-steel font-semibold shadow-sm' : 'hover:text-slate-900'
              }`}
            >
              Surveillance
            </button>
            <button
              onClick={() => setActiveTool('crop_enhance')}
              className={`px-2.5 py-1 rounded transition-colors ${
                activeTool === 'crop_enhance' ? 'bg-white text-steel font-semibold shadow-sm' : 'hover:text-slate-900'
              }`}
            >
              Crop &amp; Enhance
            </button>
            <button
              onClick={() => setActiveTool('face_search')}
              className={`px-2.5 py-1 rounded transition-colors ${
                activeTool === 'face_search' ? 'bg-white text-steel font-semibold shadow-sm' : 'hover:text-slate-900'
              }`}
            >
              Cross-Clip Search
            </button>
            {DEMO_MODE && (
              <button
                onClick={() => setActiveTool('extract_frames')}
                className={`px-2.5 py-1 rounded transition-colors ${
                  activeTool === 'extract_frames' ? 'bg-white text-steel font-semibold shadow-sm' : 'hover:text-slate-900'
                }`}
              >
                Extract Frames
              </button>
            )}
          </div>

          <button
            id="btnFlagEscalation"
            disabled={!DEMO_MODE}
            onClick={() => {
              if (!DEMO_MODE || !currentCase) return;
              const next = !isEscalated;
              setIsEscalated(next);
              onAuditAction('Flag Escalation', currentCase.caseId, next ? 'Escalated (demo)' : 'Cleared (demo)');
            }}
            title={!DEMO_MODE ? 'Supervisor escalation status is available in Demo mode only (not persisted on backend)' : ''}
            className="px-3 py-1.5 text-xs font-medium border border-hairline bg-white disabled:opacity-45 disabled:cursor-not-allowed rounded text-slate-700"
          >
            {DEMO_MODE ? (isEscalated ? 'Escalated' : 'Flag Escalation') : 'Escalation (Demo Only)'}
          </button>

          <button
            onClick={() => void handleExportEvidencePdf()}
            className="px-3.5 py-1.5 text-xs font-semibold bg-steel hover:bg-steel-hover text-white rounded flex items-center gap-1.5 transition-colors shadow-sm"
          >
            Export Evidence PDF{searchResp ? ` (+Search #${searchResp.search_id})` : ''}
          </button>
        </div>
      </div>

      {/* 2-Column Forensic Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN (7/12): Real Video Player & Timeline */}
        <div className="xl:col-span-7 space-y-4">
          <div className="bg-white border border-hairline rounded-md overflow-hidden">
            <div className="px-4 py-2.5 bg-canvas border-b border-hairline flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <span>CCTV Feed Playback</span>
                <span className="font-mono text-[11px] font-normal text-slate-500">
                  {activeClip
                    ? `${activeClip.width}x${activeClip.height} • ${activeClip.fps ? `${activeClip.fps.toFixed(1)}fps` : 'video'}`
                    : 'Synthetic Canvas (Demo)'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-700 font-medium">
                <label className="flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    id="toggleBBox"
                    checked={showBBox}
                    onChange={(e) => setShowBBox(e.target.checked)}
                    className="accent-steel rounded"
                  />
                  <span>Face Box Overlay</span>
                </label>
                {DEMO_MODE && !activeRunResult && (
                  <>
                    <label className="flex items-center gap-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={showLandmarks}
                        onChange={(e) => setShowLandmarks(e.target.checked)}
                        className="accent-steel rounded"
                      />
                      <span>68-pt Landmarks</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={showClahe}
                        onChange={(e) => setShowClahe(e.target.checked)}
                        className="accent-steel rounded"
                      />
                      <span>CLAHE (Demo)</span>
                    </label>
                  </>
                )}
              </div>
            </div>

            {/* Viewport: Real <video> for connected runs, Canvas fallback strictly in DEMO_MODE */}
            <div className="relative bg-[#0B0F17] aspect-video w-full overflow-hidden flex items-center justify-center">
              {activeRunResult ? (
                <video
                  ref={videoRef}
                  controls
                  src={api.getMediaUrl(activeRunResult.video_url)}
                  onLoadedMetadata={(e) => {
                    const dur = e.currentTarget.duration;
                    if (Number.isFinite(dur) && dur > 0) setVideoDuration(dur);
                    e.currentTarget.playbackRate = playbackSpeed;
                  }}
                  onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onError={() => setMediaExpired(true)}
                  className="w-full h-full object-contain"
                />
              ) : (
                <canvas ref={cctvCanvasRef} width={640} height={360} className="w-full h-full block" />
              )}
            </div>

            {/* Transport Controls & Real Timeline Scrubbing */}
            <div className="px-4 py-2.5 border-t border-hairline bg-white flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => handleStepFrame(-1)}
                  className="px-2 py-1 text-xs font-mono border border-hairline rounded hover:bg-canvas text-slate-700"
                >
                  -1f
                </button>
                <button
                  onClick={handleTogglePlay}
                  className="px-3.5 py-1 text-xs font-semibold bg-steel hover:bg-steel-hover text-white rounded flex items-center gap-1.5 min-w-[82px] justify-center"
                >
                  {isPlaying ? 'Pause' : 'Play'}
                </button>
                <button
                  onClick={() => handleStepFrame(1)}
                  className="px-2 py-1 text-xs font-mono border border-hairline rounded hover:bg-canvas text-slate-700"
                >
                  +1f
                </button>
                <button
                  id="btnSpeed"
                  onClick={handleCycleSpeed}
                  className="px-2.5 py-1 text-xs font-mono border border-hairline rounded hover:bg-canvas text-slate-700"
                >
                  {playbackSpeed.toFixed(2)}x
                </button>
              </div>

              <div className="font-mono text-xs tabular-nums text-slate-600 flex items-center gap-3">
                <span id="playerTimecode">
                  t={currentTime.toFixed(2)}s / {durationSec.toFixed(2)}s
                </span>
                {activeRunStatus && (
                  <button
                    type="button"
                    onClick={() => seekVideo(activeRunStatus.tx_offset_sec)}
                    className="text-[11px] text-steel font-semibold hover:underline"
                  >
                    TX @ {activeRunStatus.tx_offset_sec.toFixed(2)}s
                  </button>
                )}
              </div>
            </div>

            {/* Ranked Frame / Event Timeline */}
            <div className="px-4 py-3.5 border-t border-hairline bg-canvas space-y-2.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold uppercase tracking-wider text-slate-500">
                  {activeRunResult ? 'Ranked Frame Timeline' : 'Synchronized Event Timeline (Demo)'}
                </span>
                <span className="font-mono text-steel">Click any chip to seek</span>
              </div>

              <input
                id="timelineScrubber"
                type="range"
                min="0"
                max={durationSec}
                step="0.05"
                value={Math.min(durationSec, currentTime)}
                onChange={(e) => seekVideo(parseFloat(e.target.value))}
                className="forensic-slider w-full"
              />

              {activeRunResult ? (
                <div className="flex flex-wrap gap-1.5">
                  {realFrames.map((fr, idx) => (
                    <button
                      key={String(fr.frame_id)}
                      onClick={() => {
                        setSelectedIdx(idx);
                        seekVideo(fr.timestamp_sec);
                      }}
                      className={`px-2.5 py-1.5 rounded border text-left text-[11px] font-mono transition-colors ${
                        selectedIdx === idx
                          ? 'bg-steel-tint border-steel text-steel font-semibold'
                          : 'bg-white border-hairline hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      #{idx + 1} t={fr.timestamp_sec.toFixed(2)}s ({fr.reliability})
                    </button>
                  ))}
                  {realFrames.length === 0 && (
                    <span className="text-xs text-slate-500 font-mono">No candidate frames returned for this run.</span>
                  )}
                </div>
              ) : (
                DEMO_MODE &&
                currentCase && (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                    {currentCase.events.map((ev, i) => (
                      <button
                        key={i}
                        onClick={() => seekVideo(ev.time)}
                        className="p-2 rounded border bg-white border-hairline text-left text-xs"
                      >
                        <div className="text-[10px] uppercase truncate">{ev.label}</div>
                        <div className="font-mono text-[11px]">t+{ev.time.toFixed(1)}s</div>
                      </button>
                    ))}
                  </div>
                )
              )}
            </div>
          </div>

          {/* Full-Frame Still Evidence Preview + face_box Overlay */}
          {activeRunResult && selectedRealFrame && (
            <div className="bg-white border border-hairline rounded-md overflow-hidden">
              <div className="px-4 py-2 bg-canvas border-b border-hairline flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800">
                  Extracted Evidence Frame ({selectedRealFrame.frame_id}) @ {selectedRealFrame.timestamp_sec.toFixed(2)}s
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  {selectedRealFrame.face_box
                    ? `face_box=${JSON.stringify(selectedRealFrame.face_box)}`
                    : 'No face_box metadata'}
                </span>
              </div>
              <div className="p-3 bg-slate-950 flex items-center justify-center">
                <div className="relative inline-block max-w-full">
                  {activeOriginalFrameUrl ? (
                    <img
                      ref={fullImgRef}
                      src={activeOriginalFrameUrl}
                      alt={`Evidence frame ${selectedRealFrame.frame_id}`}
                      onLoad={(e) =>
                        setFrameNatSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                      }
                      onError={() => setMediaExpired(true)}
                      className="max-h-[340px] w-auto block rounded"
                    />
                  ) : (
                    <div className="p-8 text-xs font-mono text-slate-400">Image URL unavailable</div>
                  )}
                  {bboxOverlayStyle && (
                    <div
                      className="absolute border-2 border-emerald-400 pointer-events-none shadow"
                      style={bboxOverlayStyle}
                    />
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT COLUMN (5/12): Candidate Selection, Crops, Flag Scores, Enhance & Search */}
        <div className="xl:col-span-5 space-y-4">
          {activeTool === 'standard' && (
            <>
              {/* Raw Crop vs Enhanced Crop + Selection Persistence */}
              <div className="bg-white border border-hairline rounded-md overflow-hidden">
                <div className="px-4 py-2.5 bg-canvas border-b border-hairline flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">
                    Evidence Crop Comparison{' '}
                    {selectedRealFrame ? `(${selectedRealFrame.frame_id})` : demoCandidate ? `(${demoCandidate.label})` : ''}
                  </span>
                  {activeRunResult && (
                    <button
                      type="button"
                      disabled={isSavingSelection}
                      onClick={() => void handleSaveSelection()}
                      className="px-2.5 py-1 text-[11px] font-semibold bg-steel hover:bg-steel-hover disabled:opacity-50 text-white rounded"
                    >
                      {isSavingSelection
                        ? 'Saving...'
                        : `Save Selection (${selectedFrameIds.length})`}
                    </button>
                  )}
                </div>

                <div className="p-4 space-y-3">
                  {activeRunResult && selectedRealFrame ? (
                    <>
                      <div className="grid grid-cols-2 gap-3.5">
                        <div>
                          <div className="text-[10px] font-mono text-slate-500 mb-1">ORIGINAL CROP</div>
                          <div className="border border-hairline rounded overflow-hidden bg-slate-950 aspect-square flex items-center justify-center">
                            {activeCropUrl ? (
                              <img
                                src={activeCropUrl}
                                alt="Original face crop"
                                onError={() => setMediaExpired(true)}
                                className="w-full h-full object-contain"
                              />
                            ) : (
                              <span className="text-[11px] text-slate-400 font-mono">No crop</span>
                            )}
                          </div>
                        </div>
                        <div>
                          <div className="flex items-center justify-between text-[10px] font-mono text-steel font-medium mb-1">
                            <span>ENHANCED VIEW</span>
                            {activeEnhancedUrl && (
                              <span className="px-1 bg-red-600 text-white text-[9px] font-bold rounded">ENHANCED</span>
                            )}
                          </div>
                          <div className="border border-hairline rounded overflow-hidden bg-slate-950 aspect-square flex items-center justify-center">
                            {activeEnhancedUrl ? (
                              <img
                                src={activeEnhancedUrl}
                                alt="Enhanced face crop"
                                onError={() => setMediaExpired(true)}
                                className="w-full h-full object-contain"
                              />
                            ) : (
                              <span className="text-[11px] text-slate-400 font-mono text-center px-2">
                                Use Crop &amp; Enhance tab to generate 2x/4x copy
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="text-[11px] font-mono text-slate-600 pt-2 border-t border-hairline space-y-1">
                        <div>
                          Quality: {(selectedRealFrame.quality_score * 100).toFixed(1)} / 100 | Reliability:{' '}
                          <strong>{selectedRealFrame.reliability}</strong> | Match Ready:{' '}
                          <strong>{String(selectedRealFrame.match_ready ?? 'N/A')}</strong>
                        </div>
                        {selectedRealFrame.rank_reason && <div>Rank: {selectedRealFrame.rank_reason}</div>}
                        <div>
                          Flags:{' '}
                          {selectedRealFrame.flags.length > 0 ? selectedRealFrame.flags.join(', ') : 'None'}
                        </div>
                        {selectedRealFrame.flag_scores &&
                          Object.keys(selectedRealFrame.flag_scores).length > 0 && (
                            <div className="bg-canvas border border-hairline rounded p-2 mt-1">
                              <div className="text-[10px] font-sans font-semibold text-slate-600 mb-0.5">
                                Occluder flag scores (model estimates — can be wrong in both directions):
                              </div>
                              <div>
                                {Object.entries(selectedRealFrame.flag_scores)
                                  .map(([k, v]) => `${k}: ${Number(v).toFixed(2)}`)
                                  .join(' | ')}
                              </div>
                            </div>
                          )}
                      </div>
                    </>
                  ) : (
                    DEMO_MODE &&
                    demoCandidate && (
                      <div className="grid grid-cols-2 gap-3.5">
                        <canvas ref={rawFaceCanvasRef} width={192} height={192} className="w-full border rounded" />
                        <canvas ref={restoredFaceCanvasRef} width={192} height={192} className="w-full border rounded" />
                      </div>
                    )
                  )}
                </div>
              </div>

              {/* Candidate Frame Selection Grid */}
              <div className="bg-white border border-hairline rounded-md p-4">
                <div className="flex items-center justify-between mb-2.5">
                  <h3 className="text-xs font-semibold text-slate-900">Ranked Candidate Frames</h3>
                  <span className="text-[11px] font-mono text-slate-500">Check to include in Evidence PDF</span>
                </div>
                {activeRunResult ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    {realFrames.map((fr, idx) => {
                      const fid = String(fr.frame_id);
                      const isChecked = selectedFrameIds.includes(fid);
                      const thumbUrl = api.getMediaUrl(fr.crop_url || fr.image_url);
                      return (
                        <div
                          key={fid}
                          onClick={() => {
                            setSelectedIdx(idx);
                            seekVideo(fr.timestamp_sec);
                          }}
                          className={`cursor-pointer rounded border p-2 transition-all ${
                            selectedIdx === idx
                              ? 'border-steel ring-2 ring-steel/20 bg-steel-tint'
                              : 'border-hairline hover:border-slate-300 bg-canvas'
                          }`}
                        >
                          <div className="aspect-square bg-slate-950 rounded overflow-hidden mb-1.5 flex items-center justify-center">
                            {thumbUrl ? (
                              <img src={thumbUrl} alt={fid} className="w-full h-full object-contain" />
                            ) : (
                              <span className="text-[10px] font-mono text-slate-500">{fid}</span>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-1 text-[10px] font-mono">
                            <span className="font-semibold text-slate-800 truncate">
                              #{idx + 1} {fid}
                            </span>
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => handleToggleSelectedFrame(fid)}
                              aria-label={`Select frame ${fid}`}
                              className="accent-steel"
                            />
                          </div>
                          <div className="text-[10px] font-mono text-status-emerald">
                            {(fr.quality_score * 100).toFixed(0)}/100 ({fr.reliability})
                          </div>
                        </div>
                      );
                    })}
                    {realFrames.length === 0 && (
                      <div className="col-span-3 text-xs text-slate-400 font-mono py-4 text-center">
                        No candidate frames extracted in this run.
                      </div>
                    )}
                  </div>
                ) : (
                  DEMO_MODE &&
                  currentCase && (
                    <div className="grid grid-cols-4 gap-2.5">
                      {currentCase.candidates.map((c, i) => (
                        <div
                          key={c.id}
                          onClick={() => setSelectedIdx(i)}
                          className={`cursor-pointer rounded border p-1.5 text-center ${
                            selectedIdx === i ? 'border-steel bg-steel-tint' : 'border-hairline bg-canvas'
                          }`}
                        >
                          <canvas
                            ref={(el) => (candidateCanvasesRef.current[i] = el)}
                            width={64}
                            height={64}
                            className="w-full h-auto block mb-1"
                          />
                          <div className="text-[10px] font-mono font-semibold">{c.label}</div>
                        </div>
                      ))}
                    </div>
                  )
                )}
              </div>
            </>
          )}

          {/* CROP & ENHANCE TOOL */}
          {activeTool === 'crop_enhance' && (
            <div className="bg-white border border-hairline rounded-md p-4 space-y-4">
              <div className="flex items-center justify-between border-b border-hairline pb-2.5">
                <div>
                  <h3 className="text-xs font-semibold text-slate-900">Non-Destructive Face Crop &amp; Lanczos Enhancement</h3>
                  <p className="text-[11px] text-slate-500">
                    Draws crop coordinates in full-frame pixels; original frame remains untouched.
                  </p>
                </div>
                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-700 border border-red-300">
                  ENHANCED MARKING
                </span>
              </div>

              {activeOriginalFrameUrl ? (
                <>
                  <div className="bg-slate-950 rounded p-2 flex justify-center overflow-hidden">
                    <ReactCrop crop={crop} onChange={(c) => setCrop(c)} onComplete={(px) => setCompletedCrop(px)}>
                      <img
                        ref={enhanceImgRef}
                        src={activeOriginalFrameUrl}
                        alt="Select crop region on full frame"
                        onLoad={(e) =>
                          setFrameNatSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                        }
                        className="max-h-[280px] w-auto block"
                      />
                    </ReactCrop>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">Scale Factor (Lanczos)</label>
                      <select
                        value={enhanceScale}
                        onChange={(e) => setEnhanceScale(Number(e.target.value) as 2 | 4)}
                        className="w-full px-2.5 py-1.5 bg-canvas border border-hairline rounded"
                      >
                        <option value={2}>2x Lanczos Upscale</option>
                        <option value={4}>4x Lanczos Upscale</option>
                      </select>
                    </div>
                    <div className="flex flex-col justify-end">
                      <button
                        type="button"
                        onClick={() => void handleEnhanceFrame()}
                        disabled={isEnhancing || !selectedRealFrame}
                        className="w-full py-2 bg-steel hover:bg-steel-hover disabled:opacity-50 text-white text-xs font-semibold rounded"
                      >
                        {isEnhancing ? 'Enhancing...' : `Enhance (${enhanceScale}x)`}
                      </button>
                    </div>
                  </div>

                  {activeEnhancedUrl && (
                    <div className="space-y-2">
                      <div className="text-[11px] font-mono text-slate-600">
                        Side-by-Side Comparison (Original vs Enhanced):
                      </div>
                      <div className="border border-hairline rounded overflow-hidden aspect-video bg-slate-900">
                        <ReactCompareSlider
                          itemOne={
                            <ReactCompareSliderImage
                              src={api.getMediaUrl(enhanceResp?.original_url || selectedRealFrame?.image_url) || ''}
                              alt="Original untouched frame"
                            />
                          }
                          itemTwo={<ReactCompareSliderImage src={activeEnhancedUrl} alt="Enhanced crop" />}
                          className="w-full h-full"
                        />
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="text-xs text-slate-400 font-mono py-8 text-center">
                  Select a frame with an available full-frame image URL to enhance.
                </div>
              )}
            </div>
          )}

          {/* CROSS-CLIP SEARCH TOOL */}
          {activeTool === 'face_search' && (
            <div className="bg-white border border-hairline rounded-md p-4 space-y-4">
              <div className="flex items-center justify-between border-b border-hairline pb-2.5">
                <div>
                  <h3 className="text-xs font-semibold text-slate-900">Cross-Clip Cosine Similarity Search</h3>
                  <p className="text-[11px] text-slate-500">
                    Searches completed run frames and indexed clip faces across other uploaded clips.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSearchFrame()}
                  disabled={isSearching || !activeRunResult || !selectedRealFrame}
                  className="px-3 py-1.5 bg-steel text-white text-xs font-semibold rounded hover:bg-steel-hover disabled:opacity-50"
                >
                  {isSearching ? 'Searching...' : 'Search Network'}
                </button>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeShortTracks}
                  onChange={(e) => setIncludeShortTracks(e.target.checked)}
                  className="accent-steel rounded"
                />
                <span>Include short-track index faces (`include_short_tracks`)</span>
              </label>

              {searchResp && (
                <div className="bg-amber-50 border border-amber-200 rounded p-2.5 text-[11px] text-amber-950 space-y-0.5">
                  <div className="font-semibold">{searchResp.notice}</div>
                  <div className="font-mono">
                    Search #{searchResp.search_id} | Note: {searchResp.score_note}
                  </div>
                </div>
              )}

              <div className="space-y-2 max-h-[380px] overflow-y-auto">
                {searchResp && searchResp.matches.length === 0 && (
                  <div className="text-center py-6 text-xs text-slate-500 font-mono">
                    0 matching faces found across other clips in the database.
                  </div>
                )}

                {searchResp?.matches.map((m, idx) => {
                  const thumb = api.getMediaUrl(m.crop_url || m.frame_url);
                  return (
                    <div key={`${m.source}-${m.clip_id}-${idx}`} className="p-3 bg-canvas border border-hairline rounded-md flex items-start gap-3">
                      <div className="w-14 h-14 bg-slate-950 rounded overflow-hidden shrink-0 flex items-center justify-center">
                        {thumb ? (
                          <img src={thumb} alt={`Match ${m.clip_id}`} className="w-full h-full object-contain" />
                        ) : (
                          <span className="text-[10px] text-slate-500 font-mono">no crop</span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1 text-xs space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                          <span className="font-mono text-slate-900 truncate">
                            {m.filename} ({m.source === 'run' ? `run #${m.run_id}` : `index #${m.index_id}`})
                          </span>
                          <span className="text-status-emerald font-mono">
                            cos={m.score.toFixed(3)} ({(m.score * 100).toFixed(1)}%)
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 font-mono">
                          t={m.timestamp_sec.toFixed(2)}s | rel={m.reliability}
                          {m.track_id !== null && ` | track #${m.track_id}`}
                          {m.short_track && (
                            <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px]">
                              short_track (low confidence)
                            </span>
                          )}
                        </div>
                        {m.flags && m.flags.length > 0 && (
                          <div className="text-[11px] text-slate-500 font-mono">Flags: {m.flags.join(', ')}</div>
                        )}
                      </div>
                    </div>
                  );
                })}

                {!searchResp && !isSearching && (
                  <div className="text-center py-8 text-xs text-slate-400 font-mono">
                    Select a candidate frame and click &ldquo;Search Network&rdquo; to query indexed faces &amp; runs.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* DEMO-ONLY EXTRACT FRAMES */}
          {DEMO_MODE && activeTool === 'extract_frames' && currentCase && (
            <div className="bg-white border border-hairline rounded-md p-4 space-y-3 text-xs">
              <div className="font-semibold text-slate-900">Extract Frames (Demo Only)</div>
              <div className="grid grid-cols-3 gap-2">
                <input type="number" value={extractStart} onChange={(e) => setExtractStart(Number(e.target.value))} className="border p-1" />
                <input type="number" value={extractEnd} onChange={(e) => setExtractEnd(Number(e.target.value))} className="border p-1" />
                <input type="number" value={extractFps} onChange={(e) => setExtractFps(Number(e.target.value))} className="border p-1" />
              </div>
              <button
                onClick={async () => {
                  setIsExtracting(true);
                  try {
                    const frs = await api.extractFrames(currentCase.clipId || currentCase.caseId, {
                      start_sec: extractStart,
                      end_sec: extractEnd,
                      fps: extractFps,
                    });
                    setExtractedFrames(frs);
                  } finally {
                    setIsExtracting(false);
                  }
                }}
                disabled={isExtracting}
                className="w-full py-2 bg-steel text-white font-semibold rounded"
              >
                {isExtracting ? 'Extracting...' : 'Extract'}
              </button>
              <div className="text-[11px] font-mono text-slate-500">{extractedFrames.length} frames extracted</div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
