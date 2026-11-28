import { MockCase } from '@/lib/mockData';
import { ClipOut, RunResultOut } from '@/types/forensic';

export function buildCaseFromRun(clip: ClipOut | null, result: RunResultOut): MockCase {
  const frames = result.best_frames || [];
  const topFrame = frames[0];
  const topQualityPct = topFrame ? Math.round(topFrame.quality_score * 100) : 0;
  const txTimeStr = (result.transaction_time || '').replace('T', ' ').slice(0, 19);

  return {
    caseId: `RUN-${result.run_id}`,
    txnId: result.clip_id.slice(0, 12).toUpperCase(),
    title: clip ? `Processed ${clip.original_filename}` : `Processed Clip ${result.clip_id.slice(0, 8)}`,
    atmId: clip?.atm_id || 'NO-TERMINAL',
    camera: clip ? `${clip.width}x${clip.height} ${clip.codec || 'video'}` : 'CCTV Clip',
    location: clip?.notes || 'Uploaded CCTV Clip',
    dateCreated: txTimeStr.slice(0, 10) || new Date().toISOString().slice(0, 10),
    timestamp: txTimeStr,
    clipsCount: 1,
    reviewer: 'Active Investigator',
    status: 'In Progress',
    lastUpdated: 'Just now',
    amount: 'N/A',
    cardLast4: '----',
    matchConfidence:
      result.link_confidence === 'High' ? 92.0 : result.link_confidence === 'Medium' ? 68.0 : 35.0,
    quality: topQualityPct,
    conditions: topFrame?.flags?.length ? topFrame.flags : [],
    sha256: clip?.sha256 || '',
    events: [{ label: 'Transaction Event', time: 0, clock: txTimeStr.slice(11, 19) || '00:00:00' }],
    faceProfile: { skinTone: 170, hairStyle: 'short', glasses: false, cap: false, beard: false, seed: 14 },
    primaryCandidateIdx: 0,
    candidates: frames.map((fr, idx) => ({
      id: idx + 1,
      label: String(fr.frame_id),
      time: fr.timestamp_sec,
      yaw: Math.round(fr.metrics?.pose_yaw ?? 0),
      pitch: 0,
      score: Math.round(fr.quality_score * 100),
      metrics: {
        sharpness: Math.round((fr.metrics?.sharpness ?? 0) * 100),
        illumination: Math.round((fr.metrics?.illumination ?? 0) * 100),
        pose: Math.round((1 - Math.min(1, Math.abs(fr.metrics?.pose_yaw ?? 0) / 45)) * 100),
        occlusion: Math.round((1 - (fr.metrics?.occlusion ?? 0)) * 100),
        resolution: Math.round((fr.metrics?.face_size ?? 0) * 100),
      },
      blur: 0.2,
      dark: 0.2,
      glare: false,
    })),
    clipId: result.clip_id,
    runId: result.run_id,
    servedFromDemoPack: result.served_from_demo_pack,
  };
}
