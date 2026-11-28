import React, { useEffect, useState } from 'react';
import { ClipOut, RunResultOut, RunStatusOut, User } from '@/types/forensic';
import { INITIAL_CASES, INITIAL_AUDIT_LOGS, MockCase, MockAuditEntry } from '@/lib/mockData';
import { api, DEMO_MODE, extractApiError } from '@/lib/api';
import { buildCaseFromRun } from '@/lib/caseAdapter';
import { LoginGate } from '@/components/LoginGate';
import { AppShell } from '@/components/AppShell';
import { DashboardView } from '@/components/DashboardView';
import { TransactionsView } from '@/components/TransactionsView';
import { CaseInspectorView } from '@/components/CaseInspectorView';
import { IngestFootageView } from '@/components/IngestFootageView';
import { AuditTrailView } from '@/components/AuditTrailView';
import { CapabilitiesModal } from '@/components/CapabilitiesModal';

export const App: React.FC = () => {
  const [user, setUser] = useState<User | null>(() => {
    if (!DEMO_MODE) return null; // Connected mode validates stored token via GET /auth/me first.
    const saved = localStorage.getItem('strix_user');
    return saved ? JSON.parse(saved) : null;
  });
  const [authChecking, setAuthChecking] = useState<boolean>(() => {
    return !DEMO_MODE && Boolean(localStorage.getItem('strix_token'));
  });
  const [unreachableBanner, setUnreachableBanner] = useState<string | null>(null);

  const [currentView, setCurrentView] = useState<string>('dashboard');
  const [cases, setCases] = useState<MockCase[]>(() => (DEMO_MODE ? INITIAL_CASES : []));
  const [activeCase, setActiveCase] = useState<MockCase | null>(() => (DEMO_MODE ? INITIAL_CASES[0] : null));
  const [auditLogs, setAuditLogs] = useState<MockAuditEntry[]>(() => (DEMO_MODE ? INITIAL_AUDIT_LOGS : []));
  const [auditCount, setAuditCount] = useState<number>(() => (DEMO_MODE ? INITIAL_AUDIT_LOGS.length : 0));

  const [capabilitiesModalOpen, setCapabilitiesModalOpen] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Connected-mode backend records
  const [backendClips, setBackendClips] = useState<ClipOut[]>([]);
  const [backendRunsByClip, setBackendRunsByClip] = useState<Record<string, RunStatusOut[]>>({});
  const [runResultsById, setRunResultsById] = useState<Record<number, RunResultOut>>({});
  const [activeClip, setActiveClip] = useState<ClipOut | null>(null);
  const [activeRunResult, setActiveRunResult] = useState<RunResultOut | null>(null);
  const [activeRunStatus, setActiveRunStatus] = useState<RunStatusOut | null>(null);
  const [resumeTarget, setResumeTarget] = useState<{ clipId: string; runId?: number } | null>(null);
  const [isSavingEvidence, setIsSavingEvidence] = useState<boolean>(false);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const validateAndRestoreSession = async () => {
    if (DEMO_MODE) return;
    const token = localStorage.getItem('strix_token');
    if (!token) {
      setAuthChecking(false);
      setUser(null);
      return;
    }
    setAuthChecking(true);
    setUnreachableBanner(null);
    try {
      const me = await api.getMe();
      setUser(me);
    } catch (err) {
      const parsed = extractApiError(err);
      if (parsed.status === 401 || parsed.status === 403) {
        api.logout();
        setUser(null);
      } else {
        setUnreachableBanner(`Backend unreachable (${parsed.code}: ${parsed.detail}).`);
      }
    } finally {
      setAuthChecking(false);
    }
  };

  useEffect(() => {
    void validateAndRestoreSession();
    const savedJob = localStorage.getItem('strix_active_job');
    if (savedJob) {
      try {
        const parsed = JSON.parse(savedJob);
        if (parsed?.clipId) {
          setResumeTarget({ clipId: String(parsed.clipId), runId: parsed.runId ? Number(parsed.runId) : undefined });
        }
      } catch {
        localStorage.removeItem('strix_active_job');
      }
    }

    const handleAuthExpired = () => {
      setUser(null);
      setBackendClips([]);
      setBackendRunsByClip({});
      setRunResultsById({});
      setActiveClip(null);
      setActiveRunResult(null);
      setActiveRunStatus(null);
      showToast('Session expired. Please sign in again.');
    };
    window.addEventListener('strix:auth_expired', handleAuthExpired);
    return () => window.removeEventListener('strix:auth_expired', handleAuthExpired);
  }, []);

  const refreshBackendClipsAndRuns = async () => {
    if (DEMO_MODE || !user) return;
    try {
      const clips = await api.listClips();
      setBackendClips(clips);

      const runsEntries = await Promise.all(
        clips.slice(0, 20).map(async (c) => {
          try {
            const runs = await api.listClipRuns(c.id);
            return [c.id, runs] as const;
          } catch {
            return [c.id, [] as RunStatusOut[]] as const;
          }
        })
      );

      const runsMap: Record<string, RunStatusOut[]> = {};
      const nextResults: Record<number, RunResultOut> = {};
      const nextCases: MockCase[] = [];

      for (const [cid, runs] of runsEntries) {
        runsMap[cid] = runs;
        const clipObj = clips.find((c) => c.id === cid) || null;
        for (const r of runs) {
          if (r.status === 'done' && r.result) {
            nextResults[r.run_id] = r.result;
            nextCases.push(buildCaseFromRun(clipObj, r.result));
          }
        }
      }

      setBackendRunsByClip(runsMap);
      setRunResultsById(nextResults);
      setCases(nextCases);

      if (activeRunResult && nextResults[activeRunResult.run_id]) {
        setActiveRunResult(nextResults[activeRunResult.run_id]);
      } else if (!activeRunResult && nextCases.length > 0 && nextCases[0].runId) {
        const firstRunId = nextCases[0].runId;
        const firstClip = clips.find((c) => c.id === nextCases[0].clipId) || null;
        const firstStatus = (firstClip && runsMap[firstClip.id]?.find((r) => r.run_id === firstRunId)) || null;
        setActiveCase(nextCases[0]);
        setActiveClip(firstClip);
        setActiveRunResult(nextResults[firstRunId] || null);
        setActiveRunStatus(firstStatus);
      }
      setUnreachableBanner(null);
    } catch (err) {
      const parsed = extractApiError(err);
      setUnreachableBanner(`Failed loading backend workspace (${parsed.code}): ${parsed.detail}`);
    }
  };

  useEffect(() => {
    if (user && !DEMO_MODE) {
      void refreshBackendClipsAndRuns();
    }
  }, [user?.id]);

  const addAuditEntry = (action: string, refId: string, details: string) => {
    if (!DEMO_MODE) return;
    const newEntry: MockAuditEntry = {
      timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
      investigator: user?.full_name || 'Investigator',
      action,
      refId,
      details,
      hash: Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join(''),
    };
    setAuditLogs((prev) => [newEntry, ...prev]);
    setAuditCount((c) => c + 1);
  };

  const handleLoginSuccess = (authenticatedUser: User) => {
    setUnreachableBanner(null);
    setUser(authenticatedUser);
    addAuditEntry('SESSION_AUTH', 'Console Access', `User ${authenticatedUser.username} signed in`);
    showToast(`Signed in as ${authenticatedUser.full_name || authenticatedUser.username}`);
  };

  const handleSignOut = () => {
    addAuditEntry('SESSION_END', 'Console Logout', `User ${user?.username} signed out`);
    api.logout();
    setUser(null);
    setBackendClips([]);
    setBackendRunsByClip({});
    setRunResultsById({});
    setActiveClip(null);
    setActiveRunResult(null);
    setActiveRunStatus(null);
    setActiveCase(DEMO_MODE ? INITIAL_CASES[0] : null);
    setCases(DEMO_MODE ? INITIAL_CASES : []);
    setCurrentView('dashboard');
  };

  const handleOpenCase = async (c: MockCase) => {
    setActiveCase(c);
    setCurrentView('inspector');
    if (!DEMO_MODE && c.runId && c.clipId) {
      const clipObj = backendClips.find((cl) => cl.id === c.clipId) || null;
      const runStatusObj = backendRunsByClip[c.clipId]?.find((r) => r.run_id === c.runId) || null;
      setActiveClip(clipObj);
      setActiveRunStatus(runStatusObj);
      try {
        const [freshClip, freshResult] = await Promise.all([api.getClip(c.clipId), api.getRunResult(c.runId)]);
        setActiveClip(freshClip);
        setActiveRunResult(freshResult);
        setRunResultsById((prev) => ({ ...prev, [freshResult.run_id]: freshResult }));
      } catch (err) {
        const fallbackRes = runResultsById[c.runId] || null;
        setActiveRunResult(fallbackRes);
        if (!fallbackRes) {
          const parsed = extractApiError(err);
          showToast(`[${parsed.code}] ${parsed.detail}`);
        }
      }
    }
  };

  const handleSaveEvidence = async (updatedCase?: MockCase) => {
    if (DEMO_MODE) {
      const target = updatedCase || activeCase;
      if (!target) return;
      setCases((prev) => prev.map((c) => (c.caseId === target.caseId ? target : c)));
      setActiveCase(target);
      showToast(`Saved ${target.caseId} (demo).`);
      return;
    }

    if (!activeRunResult) {
      showToast('No active completed run selected.');
      return;
    }
    setIsSavingEvidence(true);
    try {
      const selectedIds = activeRunResult.best_frames
        .filter((fr) => Boolean(fr.selected))
        .map((fr) => String(fr.frame_id));
      const resp = await api.saveRunSelection(activeRunResult.run_id, selectedIds);
      const updatedRes: RunResultOut = {
        ...activeRunResult,
        best_frames: activeRunResult.best_frames.map((fr) => ({
          ...fr,
          selected: resp.selected_frame_ids.includes(String(fr.frame_id)),
        })),
      };
      setActiveRunResult(updatedRes);
      setRunResultsById((prev) => ({ ...prev, [updatedRes.run_id]: updatedRes }));
      showToast(`Saved ${resp.selected_frame_ids.length} selected frame(s) on Run #${resp.run_id}.`);
    } catch (err) {
      const parsed = extractApiError(err);
      showToast(`Save failed [${parsed.code}]: ${parsed.detail}`);
    } finally {
      setIsSavingEvidence(false);
    }
  };

  const handleCaseCreated = (newCase: MockCase) => {
    setCases((prev) => [newCase, ...prev.filter((c) => c.caseId !== newCase.caseId)]);
    setActiveCase(newCase);
    void refreshBackendClipsAndRuns();
    showToast(`Case processed: ${newCase.caseId}`);
  };

  const handleRefreshMedia = async (clipId: string, runId: number) => {
    const [freshClip, freshResult] = await Promise.all([api.getClip(clipId), api.getRunResult(runId)]);
    setActiveClip(freshClip);
    setActiveRunResult(freshResult);
    setRunResultsById((prev) => ({ ...prev, [runId]: freshResult }));
  };

  const allRunStatuses: RunStatusOut[] = Object.values(backendRunsByClip).flat();
  const allRunResults: RunResultOut[] = Object.values(runResultsById);

  if (authChecking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-canvas text-xs font-mono text-slate-600">
        Validating session with backend (GET /auth/me)...
      </div>
    );
  }

  if (!user) {
    return (
      <div>
        {unreachableBanner && (
          <div className="bg-red-50 border-b border-red-300 px-4 py-2 text-xs text-red-900 font-mono flex items-center justify-between">
            <span>{unreachableBanner}</span>
            <button
              type="button"
              onClick={() => void validateAndRestoreSession()}
              className="underline font-semibold"
            >
              Retry Connection
            </button>
          </div>
        )}
        <LoginGate onLoginSuccess={handleLoginSuccess} />
      </div>
    );
  }

  return (
    <>
      {unreachableBanner && (
        <div className="bg-red-50 border-b border-red-300 px-4 py-2 text-xs text-red-900 font-mono flex items-center justify-between">
          <span>{unreachableBanner}</span>
          <button
            type="button"
            onClick={() => void refreshBackendClipsAndRuns()}
            className="underline font-semibold"
          >
            Retry Connection
          </button>
        </div>
      )}

      <AppShell
        user={user}
        currentView={currentView}
        onNavigate={setCurrentView}
        activeCase={activeCase}
        activeRunResult={activeRunResult}
        txnCount={DEMO_MODE ? cases.length : backendClips.length}
        auditCount={auditCount}
        onSignOut={handleSignOut}
        onSaveCase={() => void handleSaveEvidence()}
        isSavingEvidence={isSavingEvidence}
        onRunFullDemo={() => {
          if (DEMO_MODE) setCurrentView('inspector');
        }}
      >
        {currentView === 'dashboard' && (
          <DashboardView
            cases={cases}
            clips={backendClips}
            runResults={allRunResults}
            runStatuses={allRunStatuses}
            onNavigate={setCurrentView}
            onOpenCase={(c) => void handleOpenCase(c)}
            onCycleStatus={() => {}}
            onOpenCapabilities={() => setCapabilitiesModalOpen(true)}
          />
        )}

        {currentView === 'transactions' && (
          <TransactionsView
            cases={cases}
            onOpenCase={(c) => void handleOpenCase(c)}
            onNavigate={setCurrentView}
            backendClips={backendClips}
            backendRunsByClip={backendRunsByClip}
            onOpenSavedRun={(clip, run) => {
              if (run.result) {
                setActiveClip(clip);
                setActiveRunStatus(run);
                setActiveRunResult(run.result);
                void handleOpenCase(buildCaseFromRun(clip, run.result));
              }
            }}
            onResumeClipRun={(clipId, runId) => {
              const target = { clipId, runId: runId > 0 ? runId : undefined };
              localStorage.setItem('strix_active_job', JSON.stringify(target));
              setResumeTarget(target);
              setCurrentView('ingest');
            }}
          />
        )}

        {currentView === 'inspector' && (
          <CaseInspectorView
            activeCase={activeCase}
            activeClip={activeClip}
            activeRunResult={activeRunResult}
            activeRunStatus={activeRunStatus}
            onSaveCase={(u) => void handleSaveEvidence(u)}
            onRunResultUpdated={(updatedRes) => {
              setActiveRunResult(updatedRes);
              setRunResultsById((prev) => ({ ...prev, [updatedRes.run_id]: updatedRes }));
            }}
            onRefreshMedia={handleRefreshMedia}
            onAuditAction={addAuditEntry}
          />
        )}

        {currentView === 'ingest' && (
          <IngestFootageView
            onCaseCreated={handleCaseCreated}
            onOpenCase={(c) => void handleOpenCase(c)}
            onAuditAction={addAuditEntry}
            initialClipId={resumeTarget?.clipId || null}
            initialRunId={resumeTarget?.runId || null}
            onJobsUpdated={() => void refreshBackendClipsAndRuns()}
          />
        )}

        {currentView === 'audit' && (
          <AuditTrailView
            auditLogs={auditLogs}
            user={user}
            onAuditTotalChange={(total) => setAuditCount(total)}
          />
        )}
      </AppShell>

      <CapabilitiesModal isOpen={capabilitiesModalOpen} onClose={() => setCapabilitiesModalOpen(false)} />

      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white border border-slate-700 px-4 py-2.5 rounded shadow-xl font-mono text-xs flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-status-emerald"></span>
          <span>{toastMessage}</span>
        </div>
      )}
    </>
  );
};
