import axios, { AxiosError } from 'axios';
import {
  User,
  LoginResponse,
  PublicConfig,
  AuditListResponse,
  AuditVerifyResponse,
  ClipOut,
  ClipPatchRequest,
  EnhanceRequest,
  EnhanceResponse,
  FrameExtractRequest,
  FrameEnhanceRequest,
  FaceSearchMatch,
  IndexAcceptedResponse,
  IndexClipRequest,
  IndexDetailOut,
  IndexStatusOut,
  ProcessClipRequest,
  RunAcceptedResponse,
  RunResultOut,
  RunStatusOut,
  SearchRequest,
  SearchResponse,
  SelectionResponse,
  ZoneOut,
} from '@/types/forensic';
import { INITIAL_CASES, INITIAL_AUDIT_LOGS } from './mockData';

const API_BASE_URL = ((import.meta as any).env?.VITE_API_BASE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
export const DEMO_MODE = (import.meta as any).env?.VITE_DEMO_MODE === 'true';

export class ApiRequestError extends Error {
  status: number;
  code: string;
  detail: string;

  constructor(status: number, code: string, detail: string) {
    super(`[${code}] ${detail}`);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export function extractApiError(err: unknown): ApiRequestError {
  if (err instanceof ApiRequestError) return err;
  const axiosErr = err as AxiosError<any>;
  const status = axiosErr?.response?.status ?? 0;
  const data = axiosErr?.response?.data;
  if (data && typeof data === 'object') {
    const code = typeof data.code === 'string' ? data.code : `HTTP_${status || 'ERROR'}`;
    let detail = 'Request failed.';
    if (typeof data.detail === 'string') {
      detail = data.detail;
    } else if (Array.isArray(data.detail)) {
      detail = data.detail
        .map((d: any) => (typeof d?.msg === 'string' ? d.msg : JSON.stringify(d)))
        .join('; ');
    } else if (typeof data.message === 'string') {
      detail = data.message;
    }
    return new ApiRequestError(status, code, detail);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return new ApiRequestError(status, 'NETWORK_ERROR', msg);
}

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Attach Bearer token to all outgoing requests
apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('strix_token');
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Response interceptor to catch 401 Unauthenticated
apiClient.interceptors.response.use(
  (response) => response,
  (error: AxiosError) => {
    if (error.response?.status === 401) {
      localStorage.removeItem('strix_token');
      localStorage.removeItem('strix_user');
      window.dispatchEvent(new CustomEvent('strix:auth_expired'));
    }
    return Promise.reject(error);
  }
);

/* =========================================================================
   API Endpoints & Services (with seamless Mock Fallbacks)
   ========================================================================= */

export const api = {
  getMediaUrl(url: string | null | undefined): string | undefined {
    if (!url) return undefined;
    if (
      url.startsWith('http://') ||
      url.startsWith('https://') ||
      url.startsWith('blob:') ||
      url.startsWith('data:') ||
      url.startsWith('/sample_')
    ) {
      return url;
    }
    return `${API_BASE_URL}${url.startsWith('/') ? '' : '/'}${url}`;
  },

  // Public Configuration & Health
  async getHealth() {
    try {
      const res = await apiClient.get('/health');
      return res.data;
    } catch (err: any) {
      if (!DEMO_MODE) throw extractApiError(err);
      return { status: 'ok', db: 'ok', pipeline_mode: 'fake', ffmpeg: true, ffprobe: true };
    }
  },

  async getPublicConfig(): Promise<PublicConfig> {
    try {
      const res = await apiClient.get<PublicConfig>('/config/public');
      return res.data;
    } catch (err: any) {
      if (!DEMO_MODE) {
        throw extractApiError(err);
      }
      return {
        pipeline_mode: 'fake',
        banner: 'FAKE PIPELINE, DEMO DATA',
        notice: 'Possible matches only. A human investigator must verify every result.',
        limits: {
          max_upload_mb: 500,
          window_sec_min: 1,
          window_sec_max: 100,
          sample_fps_min: 0.5,
          sample_fps_max: 5.0,
          max_sampled_frames: 200,
          embed_dim: 512,
          signed_url_ttl_sec: 900,
        },
        accepted_extensions: ['mp4', 'avi', 'mov', 'mkv', 'wmv', 'flv', 'mpeg', 'mpg'],
        model_labels: ['MobileNetV3 Faster R-CNN', 'ByteTrack', 'InsightFace ArcFace'],
        display_tz: 'Asia/Kolkata',
      };
    }
  },

  // Authentication
  async login(username: string, password: string): Promise<LoginResponse> {
    try {
      const res = await apiClient.post<LoginResponse>('/auth/login', { username, password });
      if (res.data.access_token) {
        localStorage.setItem('strix_token', res.data.access_token);
        localStorage.setItem('strix_user', JSON.stringify(res.data.user));
      }
      return res.data;
    } catch (err: any) {
      if (!DEMO_MODE) {
        throw extractApiError(err);
      }
      const isAdmin = username.toLowerCase().includes('admin') || password.includes('admin');
      const mockUser: User = {
        id: isAdmin ? 1 : 2,
        username: username.split('@')[0] || username,
        role: isAdmin ? 'admin' : 'investigator',
        full_name: isAdmin ? 'SysAdmin A. Verma' : 'R. Sharma (Inv)',
        active: true,
        created_at: new Date().toISOString(),
      };
      const mockToken = `demo_jwt_token_${Math.random().toString(36).substring(2)}`;
      localStorage.setItem('strix_token', mockToken);
      localStorage.setItem('strix_user', JSON.stringify(mockUser));
      return {
        access_token: mockToken,
        token_type: 'bearer',
        user: mockUser,
      };
    }
  },

  async getMe(): Promise<User> {
    try {
      const res = await apiClient.get<User>('/auth/me');
      localStorage.setItem('strix_user', JSON.stringify(res.data));
      return res.data;
    } catch (err: any) {
      if (!DEMO_MODE) {
        throw extractApiError(err);
      }
      const stored = localStorage.getItem('strix_user');
      if (stored) return JSON.parse(stored);
      throw extractApiError(err);
    }
  },

  logout() {
    localStorage.removeItem('strix_token');
    localStorage.removeItem('strix_user');
  },

  // Audit Logs
  async getAuditLogs(params?: { limit?: number; offset?: number; action?: string }): Promise<AuditListResponse> {
    try {
      const res = await apiClient.get<AuditListResponse>('/audit', { params });
      return res.data;
    } catch (err: any) {
      if (!DEMO_MODE) {
        throw extractApiError(err);
      }
      const items = INITIAL_AUDIT_LOGS.map((a, idx) => ({
        id: idx + 1,
        ts_utc: a.timestamp,
        user_id: 1,
        username: a.investigator.split(' ')[0],
        role: 'investigator',
        action: a.action.toLowerCase().replace(/\s+/g, '_'),
        target_type: 'case',
        target_id: a.refId,
        details: { note: a.details },
        ip: '127.0.0.1',
        prev_hash: '0000000000000000000000000000000000000000000000000000000000000000',
        entry_hash: a.hash,
      }));
      return {
        items,
        total: items.length,
        limit: params?.limit || 50,
        offset: params?.offset || 0,
      };
    }
  },

  async verifyAuditChain(): Promise<AuditVerifyResponse> {
    try {
      const res = await apiClient.get<AuditVerifyResponse>('/audit/verify');
      return res.data;
    } catch (err: any) {
      if (!DEMO_MODE) {
        throw extractApiError(err);
      }
      return {
        ok: true,
        checked_count: INITIAL_AUDIT_LOGS.length,
        first_bad_id: null,
        reason: null,
      };
    }
  },

  async exportAuditCsv(): Promise<string> {
    try {
      const res = await apiClient.get('/audit/export.csv', { responseType: 'text' });
      return res.data;
    } catch (err: any) {
      if (!DEMO_MODE) {
        throw extractApiError(err);
      }
      let csv = 'timestamp,investigator,action,refId,details,hash\n';
      INITIAL_AUDIT_LOGS.forEach((a) => {
        csv += `"${a.timestamp}","${a.investigator}","${a.action}","${a.refId}","${a.details}","${a.hash}"\n`;
      });
      return csv;
    }
  },

  // Zones Management
  async getZones(): Promise<ZoneOut[]> {
    try {
      const res = await apiClient.get<ZoneOut[]>('/zones');
      return res.data;
    } catch (err: any) {
      if (err?.response) {
        throw extractApiError(err);
      }
      return [];
    }
  },

  // Clips Management
  async listClips(): Promise<ClipOut[]> {
    try {
      const res = await apiClient.get<ClipOut[]>('/clips');
      return res.data;
    } catch (err: any) {
      if (err?.response) {
        throw extractApiError(err);
      }
      return [];
    }
  },

  async getClip(clipId: string): Promise<ClipOut> {
    try {
      const res = await apiClient.get<ClipOut>(`/clips/${clipId}`);
      return res.data;
    } catch (err: any) {
      throw extractApiError(err);
    }
  },

  async uploadClip(
    formData: FormData,
    onUploadProgress?: (progressEvent: any) => void
  ): Promise<ClipOut> {
    try {
      const res = await apiClient.post<ClipOut>('/clips', formData, {
        headers: { 'Content-Type': undefined },
        onUploadProgress,
      });
      return res.data;
    } catch (err: any) {
      if (err?.response) {
        throw extractApiError(err);
      }
      let parsedPoly: [number, number][] | null = null;
      const rawPoly = formData.get('zone_polygon_norm');
      if (typeof rawPoly === 'string' && rawPoly.trim()) {
        try {
          parsedPoly = JSON.parse(rawPoly);
        } catch {
          throw new ApiRequestError(422, 'ZONE_INVALID', 'zone_polygon_norm must be valid JSON.');
        }
      }
      const rawStart = formData.get('clip_start_time');
      return {
        id: `clip_${Date.now()}`,
        original_filename: (formData.get('file') as File)?.name || 'sample_synthetic.mp4',
        stored_path: 'uploads/demo/sample_synthetic.mp4',
        sha256: '8f4a2c91d7e0b34f56a12c89e4b7d103a2c4f8e9102b3d4a5c6e7f8091a2b3c4',
        size_bytes: (formData.get('file') as File)?.size || 17000,
        duration_sec: 4.0,
        fps: 10.0,
        width: 320,
        height: 240,
        codec: 'h264',
        container: 'mov,mp4,m4a,3gp,3g2,mj2',
        rotation: 0,
        clip_start_time: typeof rawStart === 'string' && rawStart.trim() ? rawStart.trim() : '2026-11-26T21:14:10',
        clip_start_source: typeof rawStart === 'string' && rawStart.trim() ? 'user' : 'ffprobe_converted',
        atm_id: ((formData.get('atm_id') as string) || '').trim() || null,
        zone_polygon_norm: parsedPoly,
        notes: ((formData.get('notes') as string) || '').trim() || null,
        uploaded_by: 1,
        created_at: new Date().toISOString(),
        video_url: '/sample_synthetic.mp4',
      };
    }
  },

  async patchClip(clipId: string, req: ClipPatchRequest): Promise<ClipOut> {
    try {
      const res = await apiClient.patch<ClipOut>(`/clips/${clipId}`, req);
      return res.data;
    } catch (err: any) {
      if (err?.response) {
        throw extractApiError(err);
      }
      throw new ApiRequestError(0, 'BACKEND_UNREACHABLE', 'Backend unavailable to update clip metadata.');
    }
  },

  async processClip(clipId: string, req: ProcessClipRequest): Promise<RunAcceptedResponse> {
    try {
      const res = await apiClient.post<RunAcceptedResponse>(`/clips/${clipId}/process`, req);
      return res.data;
    } catch (err: any) {
      if (err?.response) {
        throw extractApiError(err);
      }
      throw new ApiRequestError(0, 'BACKEND_UNREACHABLE', 'Backend unavailable to start processing run.');
    }
  },

  async getRunStatus(runId: number): Promise<RunStatusOut> {
    try {
      const res = await apiClient.get<RunStatusOut>(`/runs/${runId}`);
      return res.data;
    } catch (err: any) {
      throw extractApiError(err);
    }
  },

  async getRunResult(runId: number): Promise<RunResultOut> {
    try {
      const res = await apiClient.get<RunResultOut>(`/runs/${runId}/result`);
      return res.data;
    } catch (err: any) {
      throw extractApiError(err);
    }
  },

  async saveRunSelection(runId: number, frameIds: (string | number)[]): Promise<SelectionResponse> {
    try {
      const res = await apiClient.post<SelectionResponse>(`/runs/${runId}/selection`, {
        frame_ids: frameIds,
      });
      return res.data;
    } catch (err: any) {
      throw extractApiError(err);
    }
  },

  async enhanceRunFrame(runId: number, frameId: string | number, req: EnhanceRequest): Promise<EnhanceResponse> {
    try {
      const res = await apiClient.post<EnhanceResponse>(`/runs/${runId}/frames/${frameId}/enhance`, req);
      return res.data;
    } catch (err: any) {
      throw extractApiError(err);
    }
  },

  async searchRunFrame(req: SearchRequest): Promise<SearchResponse> {
    try {
      const res = await apiClient.post<SearchResponse>('/search', req);
      return res.data;
    } catch (err: any) {
      throw extractApiError(err);
    }
  },

  async downloadRunEvidencePdf(runId: number, searchId?: number | null): Promise<Blob> {
    try {
      const res = await apiClient.get(`/runs/${runId}/evidence.pdf`, {
        params: searchId ? { search_id: searchId } : undefined,
        responseType: 'blob',
      });
      return res.data;
    } catch (err: any) {
      if (err?.response?.data instanceof Blob) {
        try {
          const text = await err.response.data.text();
          const parsed = JSON.parse(text);
          throw new ApiRequestError(
            err.response.status,
            parsed.code || `HTTP_${err.response.status}`,
            parsed.detail || 'PDF export failed.'
          );
        } catch (inner) {
          if (inner instanceof ApiRequestError) throw inner;
        }
      }
      throw extractApiError(err);
    }
  },

  async listClipRuns(clipId: string): Promise<RunStatusOut[]> {
    try {
      const res = await apiClient.get<RunStatusOut[]>(`/clips/${clipId}/runs`);
      return res.data;
    } catch (err: any) {
      if (err?.response) {
        throw extractApiError(err);
      }
      return [];
    }
  },

  async listClipIndexes(clipId: string): Promise<IndexStatusOut[]> {
    try {
      const res = await apiClient.get<IndexStatusOut[]>(`/clips/${clipId}/indexes`);
      return res.data;
    } catch (err: any) {
      if (err?.response) {
        throw extractApiError(err);
      }
      return [];
    }
  },

  async getIndex(indexId: number): Promise<IndexDetailOut> {
    try {
      const res = await apiClient.get<IndexDetailOut>(`/indexes/${indexId}`);
      return res.data;
    } catch (err: any) {
      throw extractApiError(err);
    }
  },

  async indexClip(clipId: string, payload?: IndexClipRequest): Promise<IndexAcceptedResponse> {
    try {
      const res = await apiClient.post<IndexAcceptedResponse>(`/clips/${clipId}/index`, payload ?? {});
      return res.data;
    } catch (err: any) {
      throw extractApiError(err);
    }
  },

  // Frame Extraction
  async extractFrames(clipId: string, req: FrameExtractRequest) {
    try {
      const res = await apiClient.post(`/clips/${clipId}/frames/extract`, req);
      return res.data;
    } catch {
      // Return simulated extracted frame set
      return Array.from({ length: Math.min(req.fps * (req.end_sec - req.start_sec), 16) }).map(
        (_, i) => ({
          frame_id: `f_${i + 1}`,
          timestamp_sec: req.start_sec + i * (1 / req.fps),
          quality_score: Math.round((0.65 + Math.random() * 0.3) * 100) / 100,
          flags: i % 3 === 0 ? ['low_light'] : [],
        })
      );
    }
  },

  // Crop & Non-destructive Super-Resolution Enhancement
  async enhanceFrame(frameId: string | number, req: FrameEnhanceRequest) {
    try {
      const res = await apiClient.post(`/frames/${frameId}/enhance`, req);
      return res.data;
    } catch {
      // Simulate non-destructive enhancement with mandatory ENHANCED flag
      return {
        success: true,
        method: req.method,
        scale: req.scale,
        model_version: `${req.method.toLowerCase()}_x${req.scale}_v1`,
        enhanced_label: 'ENHANCED',
        crop_box: req.crop_box,
        notice: 'Non-destructive super-resolution applied. Original pixels untouched.',
      };
    }
  },

  // Cross-Clip Face Search
  async searchFace(frameId: string | number, onlyEnhanced: boolean = false): Promise<FaceSearchMatch[]> {
    try {
      const res = await apiClient.post(`/frames/${frameId}/search`, { only_enhanced: onlyEnhanced });
      return res.data;
    } catch {
      // Mock matches demonstrating score disparity warning (> 0.15 difference)
      return [
        {
          match_id: 'MATCH-9021',
          clip_id: 'atm_clip_02_north',
          timestamp_sec: 14.8,
          original_similarity: 0.89,
          enhanced_similarity: 0.91,
          thumbnail_url: '',
          location: 'MI Road Branch, Jaipur',
          atm_id: 'ATM-JPR-014',
        },
        {
          match_id: 'MATCH-8419',
          clip_id: 'atm_clip_05_east',
          timestamp_sec: 8.2,
          original_similarity: 0.62,
          enhanced_similarity: 0.79, // Score disparity > 0.15 triggers warning!
          thumbnail_url: '',
          location: 'Malviya Nagar Sector-4, Jaipur',
          atm_id: 'ATM-JPR-003',
          flag_warning: 'Enhancement changed the result (>0.15 delta). Treat with caution.',
        },
      ];
    }
  },

  // Evidence Sheet & Export
  async addFramesToEvidence(caseId: string, frameIds: (string | number)[]) {
    try {
      const res = await apiClient.post(`/evidence/${caseId}/frames`, { frame_ids: frameIds });
      return res.data;
    } catch {
      return { success: true, count: frameIds.length };
    }
  },

  async downloadEvidencePdf(caseId: string): Promise<Blob> {
    try {
      const res = await apiClient.get(`/evidence/${caseId}/pdf`, { responseType: 'blob' });
      return res.data;
    } catch {
      // Generate synthetic PDF blob if backend route is not mounted yet
      return new Blob(
        [
          `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R/Contents 4 0 R>>endobj 4 0 obj<</Length 85>>stream\nBT /F1 12 Tf 50 700 Td (STRIX FORENSIC EVIDENCE DOSSIER: ${caseId}) Tj ET\nendstream\nendobj xref\n0 5\n0000000000 65535 f\ntrailer<</Size 5/Root 1 0 R>>startxref\n280\n%%EOF`,
        ],
        { type: 'application/pdf' }
      );
    }
  },
};
