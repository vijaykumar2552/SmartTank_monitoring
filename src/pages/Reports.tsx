import { useMemo, useState } from 'react';
import { Download, FileText, Printer, Radio } from 'lucide-react';
import { sanitizeForSpreadsheet } from '../lib/utils';
import { useStore } from '../store/useStore';
import { useNow } from '../hooks/useNow';
import type { SensorNode, SensorNodeRecord, TankConfiguration } from '../types';
import { calculateTankVolume } from '../lib/tankCalibration';
import {
  buildTankSeries, DEFAULT_GAP_THRESHOLD_MS, describeVolumeStatus, estimateVolumeChange, formatDuration, formatIst,
  istDateBoundary, summarizeByCalendar, summarizePeriod, type CalendarPeriod, type NumericSummary, type TankSeries,
  type PeriodSummary, type VolumeChangeEstimate,
} from '../lib/tankAnalytics';

interface ReportRow {
  nodeId: string;
  record: SensorNodeRecord;
  tankName: string;
  litres: number | null;
  percent: number | null;
  volumeStatus: string;
}

interface NodeReport {
  node: SensorNode;
  series: TankSeries;
  summary: PeriodSummary;
  change: VolumeChangeEstimate;
  daily: CalendarPeriod[];
  weekly: CalendarPeriod[];
}

const fmtL = (value: number) => `${value.toLocaleString('en-IN', { maximumFractionDigits: 0 })} L`;
const fmtPct = (value: number) => `${value.toFixed(1)}%`;
const fmtRaw = (value: number) => Number(value.toFixed(3)).toString();

export default function Reports() {
  const nodes = useStore((state) => state.sensorNodes);
  const tankConfigurations = useStore((state) => state.tankConfigurations);
  const notifications = useStore((state) => state.notifications);
  const notificationsStatus = useStore((state) => state.notificationsStatus);
  const now = useNow();
  const [nodeFilter, setNodeFilter] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const fromBoundary = fromDate ? istDateBoundary(fromDate) : null;
  const toBoundary = toDate ? istDateBoundary(toDate, true) : null;
  const dateError = (fromDate && fromBoundary === null) || (toDate && toBoundary === null)
    ? 'Enter a valid date.'
    : fromBoundary !== null && toBoundary !== null && fromBoundary > toBoundary
      ? '"From" must be on or before "To".'
      : null;
  const selectedNodes = useMemo(() => nodes.filter((node) => nodeFilter === 'all' || node.id === nodeFilter), [nodes, nodeFilter]);

  const rows = useMemo<ReportRow[]>(() => {
    if (dateError) return [];
    return selectedNodes.flatMap((node) => {
      const configuration = tankConfigurations.find((item) => item.nodeId === node.id) ?? null;
      return node.history
        .filter((record) => {
          if (fromBoundary !== null && (record.timestamp === null || record.timestamp < fromBoundary)) return false;
          if (toBoundary !== null && (record.timestamp === null || record.timestamp > toBoundary)) return false;
          return true;
        })
        .map((record) => ({ nodeId: node.id, record, ...volumeFor(record, configuration) }));
    }).sort((a, b) => (b.record.timestamp ?? -Infinity) - (a.record.timestamp ?? -Infinity));
  }, [selectedNodes, tankConfigurations, fromBoundary, toBoundary, dateError]);

  const reports = useMemo<NodeReport[]>(() => {
    if (dateError) return [];
    return selectedNodes.flatMap((node) => {
      const all = buildTankSeries(node, tankConfigurations, now);
      const first = all.points[0]?.timestamp;
      if (first === undefined && fromBoundary === null) {
        return [{ node, series: all, summary: summarizePeriod([], { from: now, to: now }, now), change: estimateVolumeChange([], { from: now, to: now }, now, all.capacityLitres), daily: [], weekly: [] }];
      }
      const range = { from: fromBoundary ?? (first as number), to: toBoundary ?? now };
      const series = buildTankSeries(node, tankConfigurations, now, range);
      return [{
        node,
        series,
        summary: summarizePeriod(series.points, range, now),
        change: estimateVolumeChange(series.points, range, now, series.capacityLitres),
        daily: summarizeByCalendar(series.points, 'day', now, series.capacityLitres),
        weekly: summarizeByCalendar(series.points, 'week', now, series.capacityLitres),
      }];
    });
  }, [selectedNodes, tankConfigurations, now, fromBoundary, toBoundary, dateError]);

  const alertRows = useMemo(() => {
    if (notificationsStatus !== 'ready' || dateError) return null;
    const from = fromBoundary ?? -Infinity;
    const to = toBoundary ?? Infinity;
    const ids = new Set(selectedNodes.map((node) => node.id));
    return notifications
      .filter((item) => item.alert && item.alert.nodeId !== null && ids.has(item.alert.nodeId))
      .filter((item) => item.alert && item.alert.firstDetectedAt <= to && (item.alert.resolvedAt ?? Infinity) >= from)
      .sort((a, b) => (b.alert?.firstDetectedAt ?? 0) - (a.alert?.firstDetectedAt ?? 0));
  }, [notifications, notificationsStatus, selectedNodes, fromBoundary, toBoundary, dateError]);

  const periodLabel = `${fromDate || 'first stored reading'} → ${toDate || 'now'} (IST)`;

  const exportReadingsCsv = () => {
    const headers = ['Node', 'Tank', 'Record key', 'Timestamp (as stored)', 'Timestamp (parsed, IST)', 'Level (original)', 'Battery (original)', 'Calculated water (L)', 'Calculated water (%)', 'Volume status', 'Raw record JSON'];
    downloadCsv(`tanksync-readings-${Date.now()}.csv`, [headers, ...rows.map((row) => [
      row.nodeId, row.tankName, row.record.key, row.record.timestampRaw ?? '', row.record.timestamp === null ? '' : formatIst(row.record.timestamp, true),
      row.record.levelRaw ?? '', row.record.batteryRaw ?? '', row.litres === null ? '' : round(row.litres, 1), row.percent === null ? '' : round(row.percent, 2),
      row.volumeStatus, JSON.stringify(row.record.raw),
    ])]);
  };

  const exportSummaryCsv = () => {
    const headers = ['Node', 'Tank', 'Period', 'Period start (IST)', 'Period end (IST)', 'Readings', 'Coverage %', 'Gaps', 'Time without readings',
      'Volume min (L)', 'Volume max (L)', 'Volume avg (L)', 'Fill avg (%)', 'Observed drawdown (L, estimate)', 'Observed inflow (L, estimate)', 'Estimate note',
      'Raw Level min', 'Raw Level max', 'Raw Level avg'];
    const line = (report: NodeReport, label: string, summary: PeriodSummary, change: VolumeChangeEstimate) => [
      report.node.id, report.series.configuration?.name ?? '', label, formatIst(summary.from), formatIst(Math.min(summary.to, now)), summary.readings,
      round(summary.coverage.ratio * 100, 1), summary.coverage.gaps.length, formatDuration(summary.coverage.gapMs),
      summary.litres ? round(summary.litres.min, 1) : '', summary.litres ? round(summary.litres.max, 1) : '', summary.litres ? round(summary.litres.average, 1) : '',
      summary.percent ? round(summary.percent.average, 2) : '',
      change.status === 'estimated' ? round(change.observedDrawdownLitres ?? 0, 1) : '', change.status === 'estimated' ? round(change.observedInflowLitres ?? 0, 1) : '',
      change.reason ?? (change.status === 'estimated' ? 'Lower bound; noise deadband 1% of capacity' : ''),
      summary.rawLevel ? summary.rawLevel.min : '', summary.rawLevel ? summary.rawLevel.max : '', summary.rawLevel ? round(summary.rawLevel.average, 3) : '',
    ];
    downloadCsv(`tanksync-summary-${Date.now()}.csv`, [headers, ...reports.flatMap((report) => [
      line(report, 'Selected range', report.summary, report.change),
      ...report.daily.map((period) => line(report, period.label, period.summary, period.change)),
    ])]);
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between print:hidden">
        <div>
          <p className="text-sm font-semibold text-primary-600 dark:text-primary-400">TANKSYNC / REPORTS</p>
          <h1 className="mt-1 text-2xl font-bold text-neutral-900 dark:text-neutral-100">Tank reports</h1>
          <p className="mt-1 max-w-3xl text-sm text-neutral-500 dark:text-neutral-400">
            Raw records are exported unchanged. Summaries use de-duplicated, timestamped readings; volume is calculated with each tank's current confirmed calibration (readings taken before a calibration change are converted with today's calibration).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={exportSummaryCsv} disabled={reports.every((report) => report.summary.readings === 0)} className="btn-primary disabled:cursor-not-allowed disabled:opacity-50"><Download className="h-4 w-4" /> Summary CSV</button>
          <button onClick={exportReadingsCsv} disabled={rows.length === 0} className="btn-secondary disabled:cursor-not-allowed disabled:opacity-50"><Download className="h-4 w-4" /> Readings CSV</button>
          <button onClick={() => window.print()} className="btn-secondary"><Printer className="h-4 w-4" /> Print</button>
        </div>
      </header>

      <section className="card print:border-0 print:p-0 print:shadow-none">
        <div className="mb-3 flex flex-wrap items-end gap-3 print:hidden">
          <label className="min-w-36">
            <span className="label">Tank / node</span>
            <select className="input" value={nodeFilter} onChange={(event) => setNodeFilter(event.target.value)}>
              <option value="all">All nodes</option>
              {nodes.map((node) => {
                const configuration = tankConfigurations.find((item) => item.nodeId === node.id);
                return <option key={node.id} value={node.id}>{configuration ? `${configuration.name} (${node.id})` : node.id}</option>;
              })}
            </select>
          </label>
          <label>
            <span className="label">From (IST)</span>
            <input className="input" type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
          </label>
          <label>
            <span className="label">To (IST, inclusive)</span>
            <input className="input" type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} />
          </label>
          <button className="btn-ghost" onClick={() => { setNodeFilter('all'); setFromDate(''); setToDate(''); }}>Clear filters</button>
        </div>
        <p className="mb-4 text-sm text-neutral-600 dark:text-neutral-300">Report period: <span className="font-semibold">{periodLabel}</span> · generated {formatIst(now)}</p>
        {dateError && <p className="mb-4 rounded-xl border border-error-200 bg-error-50 px-3 py-2 text-sm text-error-700 dark:border-error-500/30 dark:bg-error-500/10 dark:text-error-300" role="alert">{dateError}</p>}

        {nodes.some((node) => node.error) && (
          <div className="mb-4 space-y-1 rounded-xl border border-error-200 bg-error-50 p-3 text-sm text-error-700 dark:border-error-500/30 dark:bg-error-500/10 dark:text-error-300" role="alert">
            {nodes.filter((node) => node.error).map((node) => <p key={node.id}>{node.error}</p>)}
          </div>
        )}

        <div className="space-y-4">
          {reports.map((report) => <NodeReportCard key={report.node.id} report={report} now={now} />)}
        </div>
      </section>

      <section className="card">
        <h2 className="section-title">Daily and weekly summaries (IST)</h2>
        <p className="section-subtitle">Calendar periods with at least one reading in the selected range. Drawdown is shown only where the readings support an estimate.</p>
        <div className="mt-4 grid gap-5 xl:grid-cols-2">
          <SummaryTable title="Daily" reports={reports} pick={(report) => report.daily} />
          <SummaryTable title="Weekly (Monday start)" reports={reports} pick={(report) => report.weekly} />
        </div>
      </section>

      <section className="card">
        <h2 className="section-title">Alert records in period</h2>
        <p className="section-subtitle">Persisted alert records whose most recent occurrence overlaps the period. Earlier occurrences are counted in "occurrence" but their times are not stored, so totals per period are not reported.</p>
        {alertRows === null ? (
          <p className="mt-3 text-sm text-neutral-500">{notificationsStatus === 'error' ? 'Alert records could not be read.' : 'Alert records are not loaded. Open Notifications to load them; they are not included until then.'}</p>
        ) : alertRows.length === 0 ? (
          <p className="mt-3 text-sm text-neutral-500">No alert records overlap this period for the selected nodes.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="border-b border-neutral-200 text-xs uppercase text-neutral-500 dark:border-neutral-800">
                <tr><th className="px-3 py-2">Alert</th><th className="px-3 py-2">Node</th><th className="px-3 py-2">Severity</th><th className="px-3 py-2">Started</th><th className="px-3 py-2">Resolved</th><th className="px-3 py-2">Occurrence #</th></tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {alertRows.map((item) => (
                  <tr key={item.id}>
                    <td className="px-3 py-2">{item.title}</td>
                    <td className="px-3 py-2">{item.alert?.nodeId}</td>
                    <td className="px-3 py-2">{item.alert?.severity}</td>
                    <td className="whitespace-nowrap px-3 py-2">{formatIst(item.alert?.firstDetectedAt ?? null)}</td>
                    <td className="whitespace-nowrap px-3 py-2">{item.alert?.resolvedAt ? formatIst(item.alert.resolvedAt) : 'Active'}</td>
                    <td className="px-3 py-2">{item.alert?.occurrence}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <h2 className="section-title">Stored records</h2>
          {selectedNodes.map((node) => (
            <span key={node.id} className="badge-neutral"><Radio className="h-3.5 w-3.5" />{node.id}: {rows.filter((row) => row.nodeId === node.id).length}</span>
          ))}
          <span className="badge-info">Total records: {rows.length}</span>
        </div>
        <p className="mb-3 text-xs text-neutral-500 dark:text-neutral-400">Every stored record in the period, exactly as written by the device (duplicates and invalid values included). {(fromDate || toDate) ? 'Records without a timestamp are excluded when a date filter is set.' : ''}</p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-left text-sm">
            <thead className="border-b border-neutral-200 text-xs uppercase text-neutral-500 dark:border-neutral-800">
              <tr>
                <th className="px-3 py-3">Node</th>
                <th className="px-3 py-3">Tank</th>
                <th className="px-3 py-3">Timestamp (as stored)</th>
                <th className="px-3 py-3">Record key</th>
                <th className="px-3 py-3">Level (raw)</th>
                <th className="px-3 py-3">Battery (raw)</th>
                <th className="px-3 py-3">Calculated water (L)</th>
                <th className="px-3 py-3">Calculated water (%)</th>
                <th className="px-3 py-3">Raw record</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {rows.map((row) => (
                <tr key={`${row.nodeId}:${row.record.key}`}>
                  <td className="px-3 py-3 font-semibold">{row.nodeId}</td>
                  <td className="px-3 py-3">{row.tankName || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-3">{rawDisplay(row.record.timestampRaw)}</td>
                  <td className="px-3 py-3 font-mono text-xs">{row.record.key}</td>
                  <td className="px-3 py-3">{rawDisplay(row.record.levelRaw)}</td>
                  <td className="px-3 py-3">{rawDisplay(row.record.batteryRaw)}</td>
                  <td className="px-3 py-3" title={row.litres === null ? row.volumeStatus : undefined}>{row.litres?.toLocaleString(undefined, { maximumFractionDigits: 1 }) ?? '—'}</td>
                  <td className="px-3 py-3">{row.percent?.toFixed(1) ?? '—'}</td>
                  <td className="max-w-sm truncate px-3 py-3 font-mono text-xs" title={JSON.stringify(row.record.raw)}>{JSON.stringify(row.record.raw)}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr><td colSpan={9} className="px-3 py-12 text-center text-neutral-500">
                  <FileText className="mx-auto mb-2 h-6 w-6 opacity-50" />
                  No sensor records match the selected filters.
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function volumeFor(record: SensorNodeRecord, configuration: TankConfiguration | null) {
  if (!configuration) return { tankName: '', litres: null, percent: null, volumeStatus: describeVolumeStatus('no-tank-configured') };
  const result = calculateTankVolume(record.level, configuration);
  return result.status === 'calculated'
    ? { tankName: configuration.name, litres: result.currentLitres, percent: result.waterPercent, volumeStatus: 'calculated' }
    : { tankName: configuration.name, litres: null, percent: null, volumeStatus: describeVolumeStatus(result.status) };
}

function NodeReportCard({ report, now }: { report: NodeReport; now: number }) {
  const { node, series, summary, change } = report;
  const q = series.history.quality;
  const gaps = [...summary.coverage.gaps].sort((a, b) => b.durationMs - a.durationMs).slice(0, 5);
  return (
    <article className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">{series.configuration ? `${series.configuration.name} · ${node.id}` : `${node.id} · no tank assigned`}</h2>
        <span className="text-xs capitalize text-neutral-500">Current status: {node.status}</span>
      </div>
      {summary.readings === 0 ? (
        <p className="mt-2 text-sm text-neutral-500">{q.totalRecords === 0 ? 'No records are stored for this node.' : 'No timestamped readings in the selected period.'}</p>
      ) : (
        <div className="mt-3 grid gap-4 lg:grid-cols-3">
          <dl className="space-y-1 text-sm">
            <Row label="Readings" value={`${summary.readings} (${formatIst(summary.firstReadingAt)} → ${formatIst(summary.lastReadingAt)})`} />
            <Row label="Calibrated volume min / max / avg" value={triplet(summary.litres, fmtL, describeVolumeStatus(series.points.find((p) => p.volumeStatus !== 'calculated')?.volumeStatus ?? 'calculated'))} />
            <Row label="Fill min / max / avg" value={triplet(summary.percent, fmtPct, '—')} />
            <Row label="Raw Level min / max / avg" value={triplet(summary.rawLevel, fmtRaw, '—')} />
          </dl>
          <dl className="space-y-1 text-sm">
            <Row label="Data availability" value={`${Math.round(summary.coverage.ratio * 100)}% of period`} />
            <Row label={`Gaps > ${formatDuration(DEFAULT_GAP_THRESHOLD_MS)}`} value={`${summary.coverage.gaps.length} · ${formatDuration(summary.coverage.gapMs)} without readings`} />
            {gaps.map((gap) => (
              <p key={`${gap.from}`} className="pl-2 text-xs text-neutral-500">{formatIst(gap.from)} → {formatIst(Math.min(gap.to, now))} ({formatDuration(gap.durationMs)})</p>
            ))}
          </dl>
          <dl className="space-y-1 text-sm">
            <Row label="Observed drawdown (estimate)" value={change.status === 'estimated' ? fmtL(change.observedDrawdownLitres ?? 0) : 'Not estimated'} />
            <Row label="Observed inflow (estimate)" value={change.status === 'estimated' ? fmtL(change.observedInflowLitres ?? 0) : 'Not estimated'} />
            {change.reason && <p className="text-xs text-neutral-500">{change.reason}</p>}
            <Row label="Data quality" value={`${q.invalidLevel} invalid Level · ${q.duplicateRecords} duplicates merged · ${q.conflictingRecords} conflicting · ${q.futureTimestamps} future · ${q.untimestamped} untimestamped`} />
          </dl>
        </div>
      )}
    </article>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-3">
      <dt className="text-neutral-500 dark:text-neutral-400">{label}</dt>
      <dd className="text-right font-medium text-neutral-800 dark:text-neutral-200">{value}</dd>
    </div>
  );
}

function SummaryTable({ title, reports, pick }: { title: string; reports: NodeReport[]; pick: (report: NodeReport) => CalendarPeriod[] }) {
  const rows = reports.flatMap((report) => pick(report).map((period) => ({ report, period })))
    .sort((a, b) => b.period.key.localeCompare(a.period.key) || a.report.node.id.localeCompare(b.report.node.id));
  return (
    <section className="min-w-0">
      <h3 className="mb-2 text-sm font-semibold text-neutral-800 dark:text-neutral-200">{title}</h3>
      <div className="max-h-72 overflow-auto rounded-xl border border-neutral-200 dark:border-neutral-800">
        <table className="w-full min-w-[640px] text-left text-xs">
          <thead className="sticky top-0 bg-neutral-50 text-neutral-500 dark:bg-neutral-800">
            <tr>
              <th className="px-2 py-2">Period</th><th className="px-2 py-2">Node</th><th className="px-2 py-2">Readings</th><th className="px-2 py-2">Coverage</th>
              <th className="px-2 py-2">Volume min / max / avg</th><th className="px-2 py-2">Drawdown (est.)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
            {rows.map(({ report, period }) => (
              <tr key={`${period.key}:${report.node.id}`}>
                <td className="whitespace-nowrap px-2 py-2">{period.label}</td>
                <td className="px-2 py-2">{report.node.id}</td>
                <td className="px-2 py-2">{period.summary.readings}</td>
                <td className="px-2 py-2">{Math.round(period.summary.coverage.ratio * 100)}%</td>
                <td className="px-2 py-2">{triplet(period.summary.litres, fmtL, '—')}</td>
                <td className="px-2 py-2" title={period.change.reason ?? undefined}>{period.change.status === 'estimated' ? fmtL(period.change.observedDrawdownLitres ?? 0) : 'insufficient data'}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={6} className="px-2 py-4 text-center text-neutral-500">No timestamped records for summaries.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function triplet(summary: NumericSummary | null, format: (value: number) => string, empty: string): string {
  return summary ? `${format(summary.min)} / ${format(summary.max)} / ${format(summary.average)}` : empty;
}

function round(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

function csvCell(value: unknown): string {
  const safe = String(sanitizeForSpreadsheet(value) ?? '');
  return `"${safe.replace(/"/g, '""')}"`;
}

function downloadCsv(filename: string, table: unknown[][]) {
  const csv = table.map((row) => row.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function rawDisplay(value: unknown): string {
  return value === null || value === undefined ? '—' : String(value);
}
