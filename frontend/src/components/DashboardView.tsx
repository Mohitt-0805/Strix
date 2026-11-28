import React, { useState } from 'react';
import { MockCase } from '@/lib/mockData';
import { DEMO_MODE } from '@/lib/api';
import { ClipOut, RunResultOut, RunStatusOut } from '@/types/forensic';

interface DashboardViewProps {
  cases: MockCase[];
  clips?: ClipOut[];
  runResults?: RunResultOut[];
  runStatuses?: RunStatusOut[];
  onNavigate: (view: string) => void;
  onOpenCase: (caseObj: MockCase) => void;
  onCycleStatus: (caseId: string) => void;
  onOpenCapabilities: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  cases,
  clips = [],
  runResults = [],
  runStatuses = [],
  onNavigate,
  onOpenCase,
  onCycleStatus,
  onOpenCapabilities,
}) => {
  const [chartPeriod, setChartPeriod] = useState<'weekly' | 'monthly'>('weekly');
  const [tooltipData, setTooltipData] = useState<{ x: number; y: number; text: string; sub: string } | null>(null);

  // Connected mode uses strictly returned backend records; DEMO_MODE preserves demo KPIs.
  const totalUploadedClips = DEMO_MODE ? cases.reduce((acc, c) => acc + c.clipsCount, 0) : clips.length;
  const activeOrPendingRuns = DEMO_MODE
    ? cases.filter((c) => c.status === 'Pending Review' || c.status === 'In Progress').length
    : runStatuses.filter((r) => r.status === 'queued' || r.status === 'running').length;
  const completedRunsCount = DEMO_MODE ? cases.length : runResults.length;
  const selectedEvidenceCount = DEMO_MODE
    ? cases.filter((c) => c.status === 'Verified').length
    : runResults.reduce((acc, rr) => acc + rr.best_frames.filter((f) => Boolean(f.selected)).length, 0);

  // Reliability distribution measured from real returned run results.
  const relCounts = runResults.reduce(
    (acc, rr) => {
      for (const fr of rr.best_frames) {
        acc[fr.reliability] = (acc[fr.reliability] || 0) + 1;
      }
      return acc;
    },
    { High: 0, Medium: 0, Low: 0 } as Record<'High' | 'Medium' | 'Low', number>
  );
  const totalRealFrames = relCounts.High + relCounts.Medium + relCounts.Low;
  const statusCounts = {
    done: runStatuses.filter((r) => r.status === 'done').length,
    active: runStatuses.filter((r) => r.status === 'queued' || r.status === 'running').length,
    failed: runStatuses.filter((r) => r.status === 'failed').length,
  };

  // Demo-only static telemetry series (strictly gated behind DEMO_MODE).
  const weeklyData = [
    { label: 'Mon', value: 12, sub: '12 Reviews • 2 Flagged' },
    { label: 'Tue', value: 19, sub: '19 Reviews • 4 Flagged' },
    { label: 'Wed', value: 15, sub: '15 Reviews • 1 Flagged' },
    { label: 'Thu', value: 27, sub: '27 Reviews • 6 Flagged' },
    { label: 'Fri', value: 34, sub: '34 Reviews • 8 Flagged' },
    { label: 'Sat', value: 22, sub: '22 Reviews • 3 Flagged' },
    { label: 'Sun', value: 18, sub: '18 Reviews • 2 Flagged' },
  ];
  const monthlyData = [
    { label: 'Week 1', value: 84, sub: '84 Reviews • 14 Flagged' },
    { label: 'Week 2', value: 112, sub: '112 Reviews • 22 Flagged' },
    { label: 'Week 3', value: 96, sub: '96 Reviews • 18 Flagged' },
    { label: 'Week 4', value: 148, sub: '148 Reviews • 29 Flagged' },
  ];

  const chartPoints = chartPeriod === 'weekly' ? weeklyData : monthlyData;
  const maxVal = Math.max(...chartPoints.map((p) => p.value));
  const svgWidth = 540;
  const svgHeight = 140;
  const paddingX = 40;
  const paddingY = 25;
  const stepX = (svgWidth - paddingX * 2) / (chartPoints.length - 1);
  const coords = chartPoints.map((pt, i) => ({
    ...pt,
    x: paddingX + i * stepX,
    y: svgHeight - paddingY - (pt.value / maxVal) * (svgHeight - paddingY * 2),
  }));
  const pathD = coords.reduce((acc, curr, i) => (i === 0 ? `M ${curr.x} ${curr.y}` : `${acc} L ${curr.x} ${curr.y}`), '');
  const areaD = `${pathD} L ${coords[coords.length - 1].x} ${svgHeight - paddingY} L ${coords[0].x} ${svgHeight - paddingY} Z`;

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'Verified':
        return 'bg-status-emeraldBg text-status-emerald border-status-emeraldBorder';
      case 'Pending Review':
        return 'bg-status-amberBg text-status-amber border-status-amberBorder';
      case 'In Progress':
        return 'bg-steel-tint text-steel border-steel-border';
      default:
        return 'bg-slate-100 text-slate-700 border-slate-200';
    }
  };

  return (
    <section id="view-dashboard" className="space-y-5 max-w-[1440px] mx-auto">
      {/* Forensic Notice Banner */}
      <div className="bg-status-amberBg border border-status-amberBorder rounded-md px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start sm:items-center gap-2.5 text-xs text-slate-800">
          <svg
            className="w-4 h-4 text-status-amber shrink-0 mt-0.5 sm:mt-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
            <line x1="12" y1="9" x2="12" y2="13"></line>
            <line x1="12" y1="17" x2="12.01" y2="17"></line>
          </svg>
          <p className="leading-relaxed">
            <span className="font-semibold text-status-amber">FORENSIC NOTICE:</span> Possible matches only. Image quality
            scores reflect camera focus and illumination only; a qualified human investigator must verify every result.
          </p>
        </div>
        <button
          onClick={onOpenCapabilities}
          className="px-3 py-1.5 text-xs font-medium bg-white border border-status-amberBorder hover:bg-amber-50 text-slate-800 rounded flex items-center gap-1.5 shrink-0 transition-colors self-start sm:self-center"
        >
          Platform Capabilities
        </button>
      </div>

      {/* Dashboard Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">Investigation Overview</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {DEMO_MODE
              ? 'Simulated demo telemetry.'
              : 'Live metrics computed strictly from backend clips, pipeline runs, and selected evidence.'}
          </p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <span className="px-2.5 py-1.5 text-xs font-mono font-medium bg-white border border-hairline rounded text-slate-600 tabular-nums">
            {new Date().toISOString().slice(0, 10)}
          </span>
          <button
            onClick={() => onNavigate('ingest')}
            className="px-3.5 py-1.5 text-xs font-semibold bg-steel hover:bg-steel-hover text-white rounded flex items-center gap-1.5 transition-colors"
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <line x1="12" y1="5" x2="12" y2="19"></line>
              <line x1="5" y1="12" x2="19" y2="12"></line>
            </svg>
            New Investigation
          </button>
        </div>
      </div>

      {/* 4-Card Measured KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-hairline rounded-md p-4 flex items-start gap-3.5">
          <div className="w-9 h-9 rounded bg-steel-tint border border-steel-border text-steel flex items-center justify-center shrink-0 mt-0.5">
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polygon points="23 7 16 12 23 17 23 7"></polygon>
              <rect x="1" y="5" width="15" height="14" rx="2"></rect>
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-500">Uploaded Clips</div>
            <div id="kpiVideosProcessed" className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
              {totalUploadedClips}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">Stored clips on backend</div>
          </div>
        </div>

        <div className="bg-white border border-hairline rounded-md p-4 flex items-start gap-3.5">
          <div className="w-9 h-9 rounded bg-status-amberBg border border-status-amberBorder text-status-amber flex items-center justify-center shrink-0 mt-0.5">
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10"></circle>
              <polyline points="12 6 12 12 16 14"></polyline>
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-500">Active / Queued Runs</div>
            <div id="kpiPendingReviews" className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
              {activeOrPendingRuns}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">Queued or running jobs</div>
          </div>
        </div>

        <div className="bg-white border border-hairline rounded-md p-4 flex items-start gap-3.5">
          <div className="w-9 h-9 rounded bg-status-emeraldBg border border-status-emeraldBorder text-status-emerald flex items-center justify-center shrink-0 mt-0.5">
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-500">Completed Runs</div>
            <div id="kpiTotalInvestigations" className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
              {completedRunsCount}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">Finished pipeline runs</div>
          </div>
        </div>

        <div className="bg-white border border-hairline rounded-md p-4 flex items-start gap-3.5">
          <div className="w-9 h-9 rounded bg-slate-100 border border-slate-200 text-slate-700 flex items-center justify-center shrink-0 mt-0.5">
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
              <polyline points="14 2 14 8 20 8"></polyline>
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-500">Selected Evidence Frames</div>
            <div id="kpiReportsGenerated" className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
              {selectedEvidenceCount}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">Marked for evidence export</div>
          </div>
        </div>
      </div>

      {/* Measured Telemetry vs Architecture Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-white border border-hairline rounded-md p-4">
          {DEMO_MODE ? (
            <>
              <div className="flex items-center justify-between pb-3 mb-2 border-b border-hairline">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-800">
                    Surveillance Review Activity (Demo)
                  </h3>
                  <p className="text-[11px] text-slate-500">Simulated weekly/monthly review volumes</p>
                </div>
                <div className="flex items-center gap-1 bg-canvas border border-hairline rounded p-0.5 text-xs">
                  <button
                    id="btnChartWeekly"
                    onClick={() => setChartPeriod('weekly')}
                    className={`px-2.5 py-1 rounded font-medium transition-colors ${
                      chartPeriod === 'weekly' ? 'bg-white shadow-sm text-steel font-semibold' : 'text-slate-600'
                    }`}
                  >
                    Weekly
                  </button>
                  <button
                    id="btnChartMonthly"
                    onClick={() => setChartPeriod('monthly')}
                    className={`px-2.5 py-1 rounded font-medium transition-colors ${
                      chartPeriod === 'monthly' ? 'bg-white shadow-sm text-steel font-semibold' : 'text-slate-600'
                    }`}
                  >
                    Monthly
                  </button>
                </div>
              </div>
              <div className="relative pt-2">
                <svg id="activityChartSvg" viewBox="0 0 540 160" className="w-full h-44 overflow-visible">
                  <defs>
                    <linearGradient id="chartGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#2563EB" stopOpacity="0.25" />
                      <stop offset="100%" stopColor="#2563EB" stopOpacity="0.0" />
                    </linearGradient>
                  </defs>
                  <line x1="40" y1="25" x2="500" y2="25" stroke="#E2E8F0" strokeDasharray="3,3" />
                  <line x1="40" y1="65" x2="500" y2="65" stroke="#E2E8F0" strokeDasharray="3,3" />
                  <line x1="40" y1="115" x2="500" y2="115" stroke="#CBD5E1" strokeWidth="1" />
                  <path d={areaD} fill="url(#chartGradient)" />
                  <path d={pathD} fill="none" stroke="#2563EB" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  {coords.map((pt, i) => (
                    <g key={i}>
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={4}
                        fill="#FFFFFF"
                        stroke="#1D4ED8"
                        strokeWidth={2}
                        className="chart-point"
                        onMouseEnter={() =>
                          setTooltipData({ x: pt.x, y: pt.y - 12, text: `${pt.label}: ${pt.value}`, sub: pt.sub })
                        }
                        onMouseLeave={() => setTooltipData(null)}
                      />
                      <text x={pt.x} y={135} textAnchor="middle" fontSize={11} fill="#64748B" fontFamily="IBM Plex Mono">
                        {pt.label}
                      </text>
                    </g>
                  ))}
                </svg>
                {tooltipData && (
                  <div
                    className="absolute z-30 px-2.5 py-1.5 bg-slate-900 text-white rounded text-[11px] shadow-lg pointer-events-none transform -translate-x-1/2 -translate-y-full"
                    style={{ left: `${(tooltipData.x / svgWidth) * 100}%`, top: `${(tooltipData.y / svgHeight) * 100}%` }}
                  >
                    <div className="font-semibold">{tooltipData.text}</div>
                    <div className="text-[10px] text-slate-300 font-mono">{tooltipData.sub}</div>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div className="pb-2 border-b border-hairline flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-800">
                    Measured Run &amp; Frame Telemetry
                  </h3>
                  <p className="text-[11px] text-slate-500">Computed from returned backend runs (no synthetic baseline)</p>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  {runStatuses.length} run(s) / {totalRealFrames} frame(s)
                </span>
              </div>
              {runStatuses.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400 font-mono">
                  No pipeline runs recorded yet. Upload a clip in Ingest Footage to start processing.
                </div>
              ) : (
                <div className="space-y-3 text-xs pt-1">
                  <div className="grid grid-cols-3 gap-2 font-mono">
                    <div className="bg-canvas border border-hairline rounded p-2.5">
                      <div className="text-[10px] text-slate-500 uppercase">Done Runs</div>
                      <div className="text-base font-semibold text-status-emerald">{statusCounts.done}</div>
                    </div>
                    <div className="bg-canvas border border-hairline rounded p-2.5">
                      <div className="text-[10px] text-slate-500 uppercase">Queued / Running</div>
                      <div className="text-base font-semibold text-steel">{statusCounts.active}</div>
                    </div>
                    <div className="bg-canvas border border-hairline rounded p-2.5">
                      <div className="text-[10px] text-slate-500 uppercase">Failed Runs</div>
                      <div className="text-base font-semibold text-status-crimson">{statusCounts.failed}</div>
                    </div>
                  </div>
                  {(['High', 'Medium', 'Low'] as const).map((tier) => {
                    const count = relCounts[tier];
                    const pct = totalRealFrames > 0 ? Math.round((count / totalRealFrames) * 100) : 0;
                    return (
                      <div key={tier} className="space-y-1">
                        <div className="flex justify-between text-[11px] font-mono">
                          <span className="text-slate-700">{tier} Reliability Frames</span>
                          <span className="text-slate-900 font-semibold">
                            {count} ({pct}%)
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div className="h-full bg-steel" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white border border-hairline rounded-md p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between pb-2 mb-3 border-b border-hairline">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-800">
                Pipeline Guarantees
              </h3>
              <span className="font-mono text-[10px] text-steel font-semibold px-2 py-0.5 rounded bg-steel-tint border border-steel-border">
                ISO/IEC 27037
              </span>
            </div>
            <ul className="space-y-2 text-xs">
              <li className="flex items-start gap-2">
                <span className="text-status-emerald font-bold">✓</span>
                <div>
                  <span className="font-semibold text-slate-800">Person Detection &amp; Tracking:</span>
                  <p className="text-[11px] text-slate-500">MobileNetV3 Faster R-CNN + IoU / ByteTrack zone linking.</p>
                </div>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-status-emerald font-bold">✓</span>
                <div>
                  <span className="font-semibold text-slate-800">Face Embeddings:</span>
                  <p className="text-[11px] text-slate-500">InsightFace ArcFace 512-d normalized vectors (search via original crops).</p>
                </div>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-status-emerald font-bold">✓</span>
                <div>
                  <span className="font-semibold text-slate-800">Non-Destructive Enhancement:</span>
                  <p className="text-[11px] text-slate-500">Original images untouched; enhanced copies stamped ENHANCED.</p>
                </div>
              </li>
            </ul>
          </div>
          <button
            onClick={onOpenCapabilities}
            className="w-full mt-3 py-2 text-xs font-medium text-steel bg-steel-tint hover:bg-blue-100 border border-steel-border rounded transition-colors text-center"
          >
            View Full Forensic Capabilities Matrix &rarr;
          </button>
        </div>
      </div>

      {/* Recent Runs / Investigations Table */}
      <div className="bg-white border border-hairline rounded-md overflow-hidden">
        <div className="px-4 py-3 bg-canvas border-b border-hairline flex items-center justify-between">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-900">Recent Completed Runs</h3>
            <p className="text-[11px] text-slate-500">Click any run to inspect frames, selection, enhancement, and PDF export</p>
          </div>
          <button onClick={() => onNavigate('transactions')} className="text-xs font-medium text-steel hover:underline">
            View All ({cases.length}) &rarr;
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-canvas border-b border-hairline text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                <th className="py-2.5 px-4">Run / Clip</th>
                <th className="py-2.5 px-4">Terminal</th>
                <th className="py-2.5 px-4">Transaction Time</th>
                <th className="py-2.5 px-4">Top Frame Quality</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline text-xs">
              {cases.map((c) => (
                <tr key={c.caseId} className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-3 px-4">
                    <div className="font-mono font-semibold text-slate-900">{c.caseId}</div>
                    <div className="text-[11px] text-slate-500 truncate max-w-[220px]">{c.title}</div>
                  </td>
                  <td className="py-3 px-4 font-mono text-slate-700">
                    <div>{c.atmId}</div>
                    <div className="text-[11px] text-slate-400 font-sans">{c.camera}</div>
                  </td>
                  <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">{c.timestamp}</td>
                  <td className="py-3 px-4">
                    <span className="font-mono font-medium text-slate-800 tabular-nums">{c.quality}</span>
                    <span className="text-slate-400 text-[10px]"> / 100</span>
                  </td>
                  <td className="py-3 px-4">
                    {DEMO_MODE ? (
                      <button
                        onClick={() => onCycleStatus(c.caseId)}
                        className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border ${getStatusBadge(c.status)}`}
                      >
                        {c.status}
                      </button>
                    ) : (
                      <span className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border ${getStatusBadge(c.status)}`}>
                        {c.status}
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right">
                    <button
                      onClick={() => onOpenCase(c)}
                      className="px-2.5 py-1 text-xs font-medium text-steel bg-steel-tint hover:bg-steel hover:text-white border border-steel-border rounded transition-colors"
                    >
                      Open Inspector
                    </button>
                  </td>
                </tr>
              ))}
              {cases.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400 font-mono text-xs">
                    No completed pipeline runs available yet.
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
