import React, { useEffect, useState } from 'react';
import { MockAuditEntry } from '@/lib/mockData';
import { api, DEMO_MODE, extractApiError } from '@/lib/api';
import { AuditEntry, AuditVerifyResponse, User } from '@/types/forensic';

interface AuditTrailViewProps {
  auditLogs: MockAuditEntry[];
  user: User;
  onAuditTotalChange?: (total: number) => void;
}

export const AuditTrailView: React.FC<AuditTrailViewProps> = ({
  auditLogs,
  user,
  onAuditTotalChange,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [actionFilter, setActionFilter] = useState('all');
  const [copiedHash, setCopiedHash] = useState<string | null>(null);

  const [backendEntries, setBackendEntries] = useState<AuditEntry[]>([]);
  const [backendTotal, setBackendTotal] = useState<number>(0);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<AuditVerifyResponse | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const isAdmin = user.role === 'admin';

  const loadAuditData = async () => {
    if (DEMO_MODE) return;
    setIsLoading(true);
    setAuditError(null);
    setVerifyError(null);
    setVerifyResult(null);

    try {
      const listResp = await api.getAuditLogs({ limit: 100, offset: 0 });
      setBackendEntries(listResp.items);
      setBackendTotal(listResp.total);
      onAuditTotalChange?.(listResp.total);
    } catch (err) {
      const parsed = extractApiError(err);
      setBackendEntries([]);
      setBackendTotal(0);
      setAuditError(
        parsed.status === 403
          ? 'Admin role is required to query the full server audit trail (GET /audit).'
          : `[${parsed.code}] ${parsed.detail}`
      );
      setIsLoading(false);
      return;
    }

    try {
      const verify = await api.verifyAuditChain();
      setVerifyResult(verify);
    } catch (err) {
      const parsed = extractApiError(err);
      setVerifyError(`[${parsed.code}] ${parsed.detail}`);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadAuditData();
  }, [user.id, user.role]);

  const rows: MockAuditEntry[] = DEMO_MODE
    ? auditLogs
    : backendEntries.map((item) => ({
        timestamp: (item.ts_utc || '').replace('T', ' ').replace('Z', ' UTC').slice(0, 23),
        investigator: item.username || (item.user_id ? `user#${item.user_id}` : 'system'),
        action: item.action,
        refId: item.target_id ? `${item.target_type || 'item'}:${item.target_id}` : item.target_type || '-',
        details: item.details && Object.keys(item.details).length > 0 ? JSON.stringify(item.details) : '-',
        hash: item.entry_hash,
      }));

  const filteredLogs = rows.filter((entry) => {
    const q = searchTerm.toLowerCase();
    const matchesSearch =
      entry.investigator.toLowerCase().includes(q) ||
      entry.refId.toLowerCase().includes(q) ||
      entry.details.toLowerCase().includes(q) ||
      entry.hash.toLowerCase().includes(q);

    const matchesAction = actionFilter === 'all' || entry.action.toLowerCase() === actionFilter.toLowerCase();
    return matchesSearch && matchesAction;
  });

  const handleCopy = (hash: string) => {
    navigator.clipboard.writeText(hash);
    setCopiedHash(hash);
    setTimeout(() => setCopiedHash(null), 2000);
  };

  const handleExportCsv = async () => {
    try {
      const csvData = await api.exportAuditCsv();
      const blob = new Blob([csvData], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `strix_audit_log_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      const parsed = extractApiError(err);
      setAuditError(`[${parsed.code}] ${parsed.detail}`);
    }
  };

  const getActionBadge = (action: string) => {
    const lower = action.toLowerCase();
    if (lower.includes('export') || lower.includes('evidence')) return 'bg-steel-tint text-steel border-steel-border';
    if (lower.includes('enhance') || lower.includes('select')) return 'bg-purple-50 text-purple-700 border-purple-200';
    if (lower.includes('fail') || lower.includes('flag'))
      return 'bg-status-crimsonBg text-status-crimson border-status-crimsonBorder';
    if (lower.includes('upload') || lower.includes('ingest') || lower.includes('login'))
      return 'bg-status-emeraldBg text-status-emerald border-status-emeraldBorder';
    return 'bg-slate-100 text-slate-700 border-slate-200';
  };

  const chainVerified = DEMO_MODE || Boolean(verifyResult && verifyResult.ok);

  return (
    <section id="view-audit" className="space-y-4 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">Chain-of-Custody &amp; Audit Trail</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {DEMO_MODE
              ? 'Demo audit ledger.'
              : `Server hash-chained audit ledger (${backendTotal} total records). Admin access required for full ledger & CSV export.`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!DEMO_MODE && (
            <button
              type="button"
              onClick={() => void loadAuditData()}
              disabled={isLoading}
              className="px-3 py-1.5 text-xs font-semibold bg-white border border-hairline hover:bg-slate-50 text-slate-700 rounded"
            >
              {isLoading ? 'Loading...' : 'Refresh'}
            </button>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!DEMO_MODE && !isAdmin}
            title={!DEMO_MODE && !isAdmin ? 'Admin role required for audit CSV export' : 'Export Audit CSV'}
            className="px-3 py-1.5 text-xs font-semibold bg-white border border-hairline hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed text-slate-700 rounded flex items-center gap-1.5 transition-colors shadow-sm"
          >
            <svg className="w-3.5 h-3.5 text-slate-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
              <polyline points="7 10 12 15 17 10"></polyline>
              <line x1="12" y1="15" x2="12" y2="3"></line>
            </svg>
            Export Audit CSV
          </button>

          {chainVerified ? (
            <span className="inline-flex items-center gap-2 font-mono text-[11px] font-medium bg-white border border-hairline rounded px-3 py-1.5 text-status-emerald">
              <span className="w-2 h-2 rounded-full bg-status-emerald"></span>
              {verifyResult
                ? `SHA-256 CHAIN VERIFIED (${verifyResult.checked_count} entries)`
                : 'SHA-256 INTEGRITY VERIFIED (DEMO)'}
            </span>
          ) : verifyResult && !verifyResult.ok ? (
            <span className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold bg-red-50 border border-red-300 rounded px-3 py-1.5 text-red-800">
              CHAIN MISMATCH at #{verifyResult.first_bad_id}: {verifyResult.reason}
            </span>
          ) : (
            <span className="inline-flex items-center gap-2 font-mono text-[11px] font-medium bg-amber-50 border border-amber-300 rounded px-3 py-1.5 text-amber-900">
              {verifyError || auditError ? 'VERIFICATION UNAVAILABLE' : 'NOT YET VERIFIED'}
            </span>
          )}
        </div>
      </div>

      {(auditError || verifyError) && (
        <div className="bg-red-50 border border-red-300 text-red-900 rounded-md p-3 text-xs font-mono">
          {auditError || verifyError}
        </div>
      )}

      {/* Audit Filters */}
      <div className="bg-white border border-hairline rounded-md p-3.5 flex flex-wrap items-center gap-3">
        <input
          id="auditSearchInput"
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="Search Investigator, Case/TXN ID, Details, or SHA-256 hash..."
          className="flex-1 min-w-[220px] px-3 py-1.5 text-xs bg-canvas border border-hairline rounded text-slate-900 placeholder-slate-400 focus:outline-none focus:border-steel focus:bg-white font-mono"
        />
        <select
          id="auditActionFilter"
          value={actionFilter}
          onChange={(e) => setActionFilter(e.target.value)}
          className="px-3 py-1.5 text-xs bg-white border border-hairline rounded text-slate-700 focus:outline-none focus:border-steel"
        >
          <option value="all">Action: All Events</option>
          <option value="login_success">login_success</option>
          <option value="upload">upload</option>
          <option value="frames_selected">frames_selected</option>
          <option value="frame_enhanced">frame_enhanced</option>
          <option value="search">search</option>
          <option value="download_evidence">download_evidence</option>
          <option value="download_video">download_video</option>
        </select>
      </div>

      {/* Audit Table */}
      <div className="bg-white border border-hairline rounded-md overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-canvas border-b border-hairline text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                <th className="py-2.5 px-4 whitespace-nowrap">Timestamp</th>
                <th className="py-2.5 px-4">Investigator</th>
                <th className="py-2.5 px-4">Action</th>
                <th className="py-2.5 px-4">Target / Ref</th>
                <th className="py-2.5 px-4">Details</th>
                <th className="py-2.5 px-4">Entry SHA-256 Digest</th>
              </tr>
            </thead>
            <tbody id="auditTableBody" className="divide-y divide-hairline text-xs font-mono">
              {filteredLogs.map((entry, idx) => (
                <tr key={idx} className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">{entry.timestamp}</td>
                  <td className="py-2.5 px-4 font-sans font-medium text-slate-800">{entry.investigator}</td>
                  <td className="py-2.5 px-4">
                    <span className={`text-[10px] font-mono px-2 py-0.5 rounded border uppercase ${getActionBadge(entry.action)}`}>
                      {entry.action}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-steel font-semibold">{entry.refId}</td>
                  <td className="py-2.5 px-4 font-sans text-slate-700 max-w-[320px] break-words">{entry.details}</td>
                  <td className="py-2.5 px-4">
                    <div className="flex items-center gap-1.5 text-slate-500">
                      <span className="truncate max-w-[120px]" title={entry.hash}>
                        {entry.hash.substring(0, 16)}...
                      </span>
                      <button
                        onClick={() => handleCopy(entry.hash)}
                        className="p-1 hover:text-slate-900 rounded"
                        title="Copy full SHA-256 hash"
                      >
                        {copiedHash === entry.hash ? (
                          <span className="text-status-emerald font-sans text-[10px]">Copied</span>
                        ) : (
                          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                          </svg>
                        )}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filteredLogs.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400 font-mono text-xs">
                    {auditError ? 'Audit records unavailable.' : 'No audit records match the current filter.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};
