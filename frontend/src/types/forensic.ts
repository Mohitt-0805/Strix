/**
 * Core forensic types strictly aligned with:
 * - docs/api-contract.md
 * - docs/sample_result.json
 * - backend/app/schemas.py
 * - pipeline/contract.py
 */

export interface User {
  id: number;
  username: string;
  role: 'admin' | 'investigator';
  full_name: string;
  active: boolean;
  created_at: string;
}

export interface LoginResponse {
  access_token: string;
  token_type: string;
  user: User;
}

export interface Metrics {
  sharpness: number;
  face_size: number;
  pose_yaw: number;
  illumination: number;
  occlusion: number;
}

export interface Enhancement {
  enhanced_path: string;
  method: string;
  scale: number;
  model_version: string;
  crop_box: [number, number, number, number];
  search_embedding_source: string;
  enhanced_url?: string;
}

export interface Frame {
  frame_id: number | string;
  frame_path: string;
  timestamp_sec: number;
  quality_score: number;
  reliability: 'High' | 'Medium' | 'Low';
  flags: string[];
  enhanced: boolean;
  enhancement: Enhancement | null;
  metrics: Metrics;
  embedding_path: string;
  match_ready?: boolean | null;
  rank_reason?: string | null;
  crop_path?: string | null;
  face_box?: number[] | null;
  flag_scores?: Record<string, number> | null;
  selected?: boolean;
  image_url?: string | null;
  crop_url?: string | null;
}

export interface PipelineResult {
  clip_id: string;
  transaction_time: string;
  person_track_id: number | null;
  best_frames: Frame[];
  link_confidence?: string | null;
  link_reason?: string | null;
  link_low_margin?: boolean | null;
  selection_reason?: string | null;
  timings_ms?: Record<string, number> | null;
  served_from_demo_pack?: boolean | null;
  requested_sample_fps?: number | null;
  effective_sample_fps?: number | null;
  warnings?: string[];
  coverage_start_sec?: number | null;
  coverage_end_sec?: number | null;
}

export interface AuditEntry {
  id: number;
  ts_utc: string;
  user_id: number | null;
  username: string | null;
  role: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  details: Record<string, any>;
  ip: string | null;
  prev_hash: string;
  entry_hash: string;
}

export interface AuditListResponse {
  items: AuditEntry[];
  total: number;
  limit: number;
  offset: number;
}

export interface AuditVerifyResponse {
  ok: boolean;
  checked_count: number;
  first_bad_id: number | null;
  reason: string | null;
}

export interface ClipOut {
  id: string;
  original_filename: string;
  stored_path: string;
  sha256: string;
  size_bytes: number;
  duration_sec: number;
  fps: number | null;
  width: number;
  height: number;
  codec: string | null;
  container: string | null;
  rotation: number;
  clip_start_time: string | null;
  clip_start_source: 'ffprobe_converted' | 'user' | 'unknown';
  atm_id: string | null;
  zone_polygon_norm: [number, number][] | null;
  notes: string | null;
  uploaded_by: number;
  created_at: string;
  video_url: string;
}

export interface PublicConfig {
  pipeline_mode: 'fake' | 'real';
  banner: string | null;
  notice: string;
  limits: {
    max_upload_mb: number;
    window_sec_min: number;
    window_sec_max: number;
    sample_fps_min: number;
    sample_fps_max: number;
    max_sampled_frames: number;
    embed_dim: number;
    signed_url_ttl_sec: number;
  };
  accepted_extensions: string[];
  model_labels: string[];
  display_tz: string;
}

export type CaseStatus = 'In Progress' | 'Pending Review' | 'Verified' | 'Flagged' | 'Archived' | 'Closed' | 'Under Review';

export interface CaseRecord {
  caseId: string;
  txnId: string;
  title: string;
  atmId: string;
  camera: string;
  location: string;
  dateCreated: string;
  timestamp: string;
  clipsCount: number;
  reviewer: string;
  status: CaseStatus;
  lastUpdated: string;
  amount: string;
  cardLast4: string;
  matchConfidence: number;
  quality: number;
  conditions: string[];
  sha256: string;
  bestFrames: Frame[];
  notes?: string;
  videoUrl?: string;
  clipId?: string;
}

export interface FrameExtractRequest {
  start_sec: number;
  end_sec: number;
  fps: number;
}

export interface FrameEnhanceRequest {
  crop_box: [number, number, number, number];
  scale: 2 | 4;
  method: 'Baseline' | 'Fast' | 'Detailed';
}

export interface FaceSearchMatch {
  match_id: string;
  clip_id: string;
  timestamp_sec: number;
  original_similarity: number;
  enhanced_similarity?: number;
  thumbnail_url: string;
  location?: string;
  atm_id?: string;
  flag_warning?: string;
}

export interface ZoneOut {
  id: string;
  note: string;
  polygon: [number, number][];
}

export interface ClipPatchRequest {
  clip_start_time?: string | null;
  atm_id?: string | null;
  zone_polygon_norm?: [number, number][] | null;
  notes?: string | null;
}

export interface ProcessClipRequest {
  transaction_time: string;
  window_sec: number;
  sample_fps: number;
  tracker: 'iou' | 'bytetrack';
  atm_id?: string | null;
}

export interface RunAcceptedResponse {
  run_id: number;
  status: 'queued' | 'running' | 'done' | 'failed';
}

export interface RunResultOut {
  run_id: number;
  clip_id: string;
  pipeline_mode: 'fake' | 'real';
  served_from_demo_pack: boolean;
  banner: string | null;
  notice: string;
  video_url: string;
  transaction_time: string;
  person_track_id: number | null;
  best_frames: Frame[];
  link_confidence?: string | null;
  link_reason?: string | null;
  link_low_margin?: boolean;
  selection_reason?: string | null;
  show_selection_reason?: boolean;
  timings_ms?: Record<string, number> | null;
  requested_sample_fps?: number | null;
  effective_sample_fps?: number | null;
  warnings?: string[];
  coverage_start_sec?: number | null;
  coverage_end_sec?: number | null;
}

export interface RunStatusOut {
  run_id: number;
  clip_id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  stage: string | null;
  /** 0.0-1.0 fraction or null when indeterminate; convert to % only at display time. */
  progress: number | null;
  progress_message: string | null;
  error_code: string | null;
  error_message: string | null;
  error_advice: string | null;
  transaction_time: string;
  tx_offset_sec: number;
  window_sec: number;
  sample_fps: number;
  tracker: string;
  atm_id: string | null;
  pipeline_mode: 'fake' | 'real';
  served_from_demo_pack: boolean;
  link_low_margin: boolean;
  created_by?: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  result: RunResultOut | null;
}

export interface IndexClipRequest {
  start_sec?: number;
  end_sec?: number | null;
  sample_fps?: number;
  tracker?: 'iou' | 'bytetrack';
  faces_per_track?: number;
  atm_id?: string | null;
}

export interface IndexAcceptedResponse {
  index_id: number;
  status: 'queued' | 'running' | 'done' | 'failed';
}

export interface IndexFaceOut {
  id: number;
  track_id: number;
  t: number;
  quality_score: number;
  reliability: 'High' | 'Medium' | 'Low';
  match_ready: boolean;
  flags: string[];
  flag_scores?: Record<string, number> | null;
  face_box?: number[] | null;
  short_track: boolean;
  crop_url: string | null;
  frame_url: string | null;
}

export interface IndexTrackOut {
  track_id: number;
  first_t: number;
  last_t: number;
  n_observations: number;
  short_track: boolean;
  confidence_note?: string | null;
  dwell_sec_in_zone?: number | null;
  reason?: string | null;
  face_count: number;
  faces: IndexFaceOut[];
}

export interface IndexStatusOut {
  index_id: number;
  clip_id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  stage: string | null;
  /** 0.0-1.0 fraction or null when indeterminate. */
  progress: number | null;
  progress_message: string | null;
  error_code: string | null;
  error_message: string | null;
  error_advice: string | null;
  start_sec: number;
  end_sec: number;
  sample_fps: number;
  tracker: string;
  faces_per_track: number;
  atm_id: string | null;
  total_embeddings: number | null;
  timings_ms: Record<string, number> | null;
  pipeline_mode: 'fake' | 'real';
  served_from_demo_pack: boolean;
  requested_sample_fps?: number | null;
  effective_sample_fps?: number | null;
  warnings?: string[] | null;
  coverage_start_sec?: number | null;
  coverage_end_sec?: number | null;
  created_by: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface IndexDetailOut extends IndexStatusOut {
  tracks: IndexTrackOut[];
}

export interface SearchMatchOut {
  source: 'run' | 'index';
  track_id: number | null;
  short_track: boolean;
  clip_id: string;
  filename: string;
  run_id: number | null;
  index_id: number | null;
  frame_id: string | null;
  t: number | null;
  timestamp_sec: number;
  score: number;
  reliability: 'High' | 'Medium' | 'Low';
  flags: string[];
  flag_scores?: Record<string, number> | null;
  crop_url: string | null;
  frame_url: string | null;
}

export interface SearchResponse {
  search_id: number;
  run_id: number;
  frame_id: string;
  top_k: number;
  matches: SearchMatchOut[];
  notice: string;
  score_note: string;
  scope: string;
  created_at: string;
}

export interface SearchRequest {
  run_id: number;
  frame_id: string | number;
  top_k?: number;
  best_per_clip?: boolean;
  include_short_tracks?: boolean;
}

export interface SelectionRequest {
  frame_ids: (string | number)[];
}

export interface SelectionResponse {
  run_id: number;
  selected_frame_ids: string[];
}

export interface EnhanceRequest {
  crop_box: [number, number, number, number];
  scale: 2 | 4;
  method: 'lanczos';
}

export interface EnhanceResponse {
  run_id: number;
  frame_id: string;
  original_url: string;
  enhanced_url: string;
  method: string;
  scale: number;
  model_version: string;
  crop_box: number[];
  face_box?: number[] | null;
  search_embedding_source: string;
  cached: boolean;
}
