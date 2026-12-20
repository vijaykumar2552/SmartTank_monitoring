import { useMemo, useState } from 'react';
import { Activity, CalendarDays, Clock3, Droplets, Gauge, Radio } from 'lucide-react';
import type { SensorNode } from '../types';
import { useStore } from '../store/useStore';
import { useNow } from '../hooks/useNow';
import {
  buildTankSeries, currentTankReading, DAY_MS, DEFAULT_GAP_THRESHOLD_MS, describeVolumeStatus, estimateVolumeChange,
  formatDuration, formatIst, latestTimestampedRecord, summarizeByCalendar, summarizePeriod, tankVolumeAvailability,
  toChartSeries, type ChartPoint, type NumericSummary, type VolumeChangeEstimate,
} from '../lib/tankAnalytics';
import { CHART_COLORS, TrendChart } from '../components/TrendChart';

type RangeKey = '24h' | '7d' | '30d';
const RANGES: Record<RangeKey, { label: string; ms: number }> = {
  '24h': { label: 'Last 24 hours', ms: DAY_MS },
  '7d': { label: 'Last 7 days', ms: 7 * DAY_MS },
  '30d': { label: 'Last 30 days', ms: 30 * DAY_MS },
};

const fmtL = (value: number) => `${value.toLocaleString('en-IN', { maximumFractionDigits: 0 })} L`;
const fmtPct = (value: number) => `${value.toFixed(1)}%`;
const fmtRaw = (value: number) => Number(value.toFixed(3)).toString();

export default function Analytics() {
  const nodes = useStore((state) => state.sensorNodes);
  const tankConfigurations = useStore((state) => state.tankConfigurations);
  const now = useNow();
  const [rangeKey, setRangeKey] = useState<RangeKey>('24h');
  const [selectedNode, setSelectedNode] = useState('Node1');
  const [granularity, setGranularity] = useState<'day' | 'week'>('day');
  const range = useMemo(() => ({ from: now - RANGES[rangeKey].ms, to: now }), [now, rangeKey]);

  const node = nodes.find((item) => item.id === selectedNode) ?? nodes[0];
  const series = useMemo(() => (node ? buildTankSeries(node, tankConfigurations, now, range) : null), [node, tankConfigurations, now, range]);
  // Calendar summaries use the node's full stored history, not just the selected window.
  const fullSeries = useMemo(() => (node ? buildTankSeries(node, tankConfigurations, now) : null), [node, tankConfigurations, now]);
  const summary = useMemo(() => (series ? summarizePeriod(series.points, range, now) : null), [series, range, now]);
  const change = useMemo(() => (series ? estimateVolumeChange(series.points, range, now, series.capacityLitres) : null), [series, range, now]);
  const periods = useMemo(() => (fullSeries ? summarizeByCalendar(fullSeries.points, granularity, now, fullSeries.capacityLitres) : []), [fullSeries, granularity, now]);
  const availability = tankVolumeAvailability(series?.configuration ?? null);
  const loading = nodes.length > 0 && nodes.every((item) => item.status === 'loading');

  const volumeChart = useMemo(() => toChartSeries(series?.points ?? [], (point) => point.litres), [series]);
  const percentChart = useMemo(() => toChartSeries(series?.points ?? [], (point) => point.percent), [series]);
  const levelChart = useMemo(() => toChartSeries(series?.points ?? [], (point) => point.rawLevel), [series]);
  const batteryChart = useMemo(() => toChartSeries(series?.points ?? [], (point) => point.battery), [series]);

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-primary-600 dark:text-primary-400">TANKSYNC / ANALYTICS</p>
          <h1 className="mt-1 text-2xl font-bold text-neutral-900 dark:text-neutral-100">Tank analytics</h1>
          <p className="mt-1 max-w-3xl text-sm text-neutral-500 dark:text-neutral-400">
            Measured readings from Node1–Node5. Volume uses the confirmed tank calibration; missing readings are shown as gaps, never as zero. Times are IST.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select className="input w-auto" aria-label="Select tank or node" value={node?.id ?? ''} onChange={(event) => setSelectedNode(event.target.value)}>
            {nodes.map((item) => {
              const configuration = tankConfigurations.find((entry) => entry.nodeId === item.id);
              return <option key={item.id} value={item.id}>{configuration ? `${configuration.name} (${item.id})` : `${item.id} · no tank assigned`}</option>;
            })}
          </select>
          <div className="flex rounded-xl bg-neutral-100 p-1 dark:bg-neutral-800" role="group" aria-label="Period">
            {(Object.keys(RANGES) as RangeKey[]).map((key) => (
              <button key={key} onClick={() => setRangeKey(key)} aria-pressed={rangeKey === key} className={`rounded-lg px-3 py-2 text-sm ${rangeKey === key ? 'bg-white font-semibold text-primary-700 shadow-sm dark:bg-neutral-700 dark:text-primary-300' : 'text-neutral-500'}`}>
                {key}
              </button>
            ))}
          </div>
        </div>
      </header>

      {loading && <Notice tone="info" text="Loading sensor data from Firebase…" />}
      {node && <FreshnessBanner node={node} now={now} />}
      {node?.error && <Notice tone="error" text={node.error} />}

      {series && summary && (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <StatTile icon={Activity} label={`Readings · ${RANGES[rangeKey].label.toLowerCase()}`}
              value={summary.readings.toLocaleString('en-IN')}
              detail={summary.invalidLevel > 0 ? `${summary.invalidLevel} without a usable Level` : summary.readings > 0 ? 'All with a numeric Level' : 'No readings in this period'} />
            <StatTile icon={Droplets} label="Calibrated volume (avg)"
              value={summary.litres ? fmtL(summary.litres.average) : '—'}
              detail={summary.litres ? `Min ${fmtL(summary.litres.min)} · Max ${fmtL(summary.litres.max)}` : availability === 'calculated' ? 'No calibrated readings in this period' : describeVolumeStatus(availability)} />
            <StatTile icon={Gauge} label="Fill level (avg)"
              value={summary.percent ? fmtPct(summary.percent.average) : '—'}
              detail={summary.percent ? `Min ${fmtPct(summary.percent.min)} · Max ${fmtPct(summary.percent.max)}` : 'Of usable capacity; needs calibration'} />
            <StatTile icon={CalendarDays} label="Data coverage"
              value={`${Math.round(summary.coverage.ratio * 100)}%`}
              detail={summary.coverage.longestGap ? `${summary.coverage.gaps.length} gap(s) > ${formatDuration(DEFAULT_GAP_THRESHOLD_MS)}; longest ${formatDuration(summary.coverage.longestGap.durationMs)}` : 'No gaps'} />
          </div>

          <ChangeCard change={change} />

          <div className="grid gap-5 xl:grid-cols-2">
            <ChartCard title={`Calibrated volume (L)${series.configuration ? ` · ${series.configuration.name}` : ''}`} subtitle="Derived from measured Level via the confirmed calibration" data={volumeChart} stats={summary.litres} format={fmtL} color={CHART_COLORS.volume}
              emptyMessage={availability === 'calculated' ? 'No calibrated readings in this period.' : `Volume unavailable: ${describeVolumeStatus(availability)}.`} />
            <ChartCard title="Fill level (% of usable capacity)" subtitle="Derived from calibrated volume" data={percentChart} stats={summary.percent} format={fmtPct} color={CHART_COLORS.percent}
              emptyMessage={availability === 'calculated' ? 'No calibrated readings in this period.' : 'Percentage requires a confirmed calibration; it is never estimated from raw values.'} />
            <ChartCard title="Level (raw sensor value)" subtitle="As reported by the device; unit per tank configuration" data={levelChart} stats={summary.rawLevel} format={fmtRaw} color={CHART_COLORS.raw}
              emptyMessage="No numeric Level readings in this period." />
            <ChartCard title="Battery (raw sensor value)" subtitle="As reported; unit not inferred" data={batteryChart} stats={summary.battery} format={fmtRaw} color={CHART_COLORS.battery}
              emptyMessage="No Battery readings in this period." />
          </div>

          <section className="card">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="section-title">{granularity === 'day' ? 'Daily' : 'Weekly'} summary (IST)</h2>
                <p className="section-subtitle">All stored readings for this node, grouped by IST calendar {granularity === 'day' ? 'day' : 'week (Monday start)'}.</p>
              </div>
              <div className="flex rounded-xl bg-neutral-100 p-1 dark:bg-neutral-800" role="group" aria-label="Summary granularity">
                {(['day', 'week'] as const).map((item) => (
                  <button key={item} onClick={() => setGranularity(item)} aria-pressed={granularity === item} className={`rounded-lg px-3 py-1.5 text-sm ${granularity === item ? 'bg-white font-semibold text-primary-700 shadow-sm dark:bg-neutral-700 dark:text-primary-300' : 'text-neutral-500'}`}>
                    {item === 'day' ? 'Daily' : 'Weekly'}
                  </button>
                ))}
              </div>
            </div>
            <PeriodTable periods={periods} />
          </section>

          <section className="card">
            <h2 className="section-title">Data quality · {series.nodeId}</h2>
            <p className="section-subtitle">Records excluded or corrected before any calculation.</p>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <Quality label="Stored records" value={series.history.quality.totalRecords} />
              <Quality label="Without timestamp" value={series.history.quality.untimestamped} warn />
              <Quality label="Future timestamp" value={series.history.quality.futureTimestamps} warn />
              <Quality label="Conflicting duplicates" value={series.history.quality.conflictingRecords} warn />
              <Quality label="Exact duplicates merged" value={series.history.quality.duplicateRecords} />
              <Quality label="Stored out of order" value={series.history.quality.outOfOrderRecords} />
              <Quality label="Readings in period" value={series.history.quality.readingsInRange} />
              <Quality label="Missing/invalid Level" value={series.history.quality.invalidLevel} warn />
            </dl>
          </section>
        </>
      )}

      <TankComparison nodes={nodes} now={now} range={range} rangeLabel={RANGES[rangeKey].label} />
    </div>
  );
}

function FreshnessBanner({ node, now }: { node: SensorNode; now: number }) {
  const latest = latestTimestampedRecord(node, now);
  const tone = node.status === 'online' ? 'success' : node.status === 'stale' ? 'warning' : node.status === 'error' || node.status === 'offline' ? 'error' : 'neutral';
  const styles: Record<string, string> = {
    success: 'border-success-200 bg-success-50 text-success-800 dark:border-success-500/30 dark:bg-success-500/10 dark:text-success-300',
    warning: 'border-warning-200 bg-warning-50 text-warning-800 dark:border-warning-500/30 dark:bg-warning-500/10 dark:text-warning-300',
    error: 'border-error-200 bg-error-50 text-error-800 dark:border-error-500/30 dark:bg-error-500/10 dark:text-error-300',
    neutral: 'border-neutral-200 bg-neutral-50 text-neutral-700 dark:border-neutral-700 dark:bg-neutral-800/60 dark:text-neutral-300',
  };
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border px-4 py-3 text-sm ${styles[tone]}`} role="status">
      <span className="inline-flex items-center gap-1.5 font-semibold"><Radio className="h-4 w-4" />{node.id}: {node.status}</span>
      <span className="inline-flex items-center gap-1.5"><Clock3 className="h-4 w-4" />
        {latest?.timestamp ? `Last reading ${formatIst(latest.timestamp)} (${formatDuration(Math.max(0, now - latest.timestamp))} ago)` : 'No timestamped reading'}
      </span>
      {node.status !== 'online' && node.status !== 'loading' && <span>Stored history is still analysed; the current level is not shown as live.</span>}
    </div>
  );
}

function ChangeCard({ change }: { change: VolumeChangeEstimate | null }) {
  if (!change) return null;
  return (
    <section className="card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="section-title">Volume change in period</h2>
        <span className="badge-warning">Estimate</span>
      </div>
      <p className="section-subtitle">
        Sum of observed falls (drawdown) and rises (inflow) between consecutive calibrated readings. Changes smaller than 1% of capacity are treated as sensor noise, and nothing is counted across reading gaps. Drawdown is a lower bound on use: water drawn while the tank is refilling is not visible.
      </p>
      {change.status === 'estimated' ? (
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <Figure label="Observed drawdown" value={fmtL(change.observedDrawdownLitres ?? 0)} />
          <Figure label="Observed inflow" value={fmtL(change.observedInflowLitres ?? 0)} />
          <Figure label="Net change (first → last reading)" value={`${(change.netChangeLitres ?? 0) > 0 ? '+' : ''}${fmtL(change.netChangeLitres ?? 0)}`} />
          <p className="text-xs text-neutral-500 dark:text-neutral-400 sm:col-span-3">
            Based on {change.calibratedReadings} calibrated readings ({formatIst(change.firstAt)} → {formatIst(change.lastAt)}), coverage {Math.round(change.coverageRatio * 100)}%, {change.skippedIntervals} interval(s) skipped at gaps.
          </p>
        </div>
      ) : (
        <Notice tone="neutral" text={`Not estimated: ${change.reason ?? 'insufficient data'}`} />
      )}
    </section>
  );
}

function PeriodTable({ periods }: { periods: ReturnType<typeof summarizeByCalendar> }) {
  return (
    <div className="mt-4 max-h-96 overflow-auto rounded-xl border border-neutral-200 dark:border-neutral-800">
      <table className="w-full min-w-[760px] text-left text-xs">
        <thead className="sticky top-0 bg-neutral-50 text-neutral-500 dark:bg-neutral-800">
          <tr>
            <th className="px-3 py-2">Period</th><th className="px-3 py-2">Readings</th><th className="px-3 py-2">Coverage</th>
            <th className="px-3 py-2">Volume min / max / avg</th><th className="px-3 py-2">Fill avg</th>
            <th className="px-3 py-2">Drawdown (est.)</th><th className="px-3 py-2">Raw Level min / max / avg</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
          {periods.map((period) => (
            <tr key={period.key}>
              <td className="whitespace-nowrap px-3 py-2 font-medium">{period.label}</td>
              <td className="px-3 py-2">{period.summary.readings}</td>
              <td className="px-3 py-2">{Math.round(period.summary.coverage.ratio * 100)}%</td>
              <td className="px-3 py-2">{triplet(period.summary.litres, fmtL)}</td>
              <td className="px-3 py-2">{period.summary.percent ? fmtPct(period.summary.percent.average) : '—'}</td>
              <td className="px-3 py-2" title={period.change.reason ?? undefined}>
                {period.change.status === 'estimated' ? fmtL(period.change.observedDrawdownLitres ?? 0) : <span className="text-neutral-400">{period.change.status === 'calibration-required' ? 'calibration required' : 'insufficient data'}</span>}
              </td>
              <td className="px-3 py-2">{triplet(period.summary.rawLevel, fmtRaw)}</td>
            </tr>
          ))}
          {periods.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-neutral-500">No timestamped readings are stored for this node.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function TankComparison({ nodes, now, range, rangeLabel }: { nodes: SensorNode[]; now: number; range: { from: number; to: number }; rangeLabel: string }) {
  const configurations = useStore((state) => state.tankConfigurations);
  const rows = configurations.map((configuration) => {
    const node = nodes.find((item) => item.id === configuration.nodeId);
    const series = node ? buildTankSeries(node, configurations, now, range) : null;
    const summary = series ? summarizePeriod(series.points, range, now) : null;
    // Same source as the Dashboard: only an online node's latest reading is shown as current.
    const current = currentTankReading(configuration, nodes);
    return { configuration, node, summary, current, change: series ? estimateVolumeChange(series.points, range, now, series.capacityLitres) : null };
  });
  return (
    <section className="card">
      <h2 className="section-title">Tank comparison · {rangeLabel.toLowerCase()}</h2>
      <p className="section-subtitle">Tanks are compared by calibrated litres and % of their own usable capacity, never by raw sensor values.</p>
      {rows.length === 0 ? <Notice tone="neutral" text="No tanks are configured. Add tanks and calibrations on the Tanks page to compare them." /> : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="border-b border-neutral-200 text-xs uppercase text-neutral-500 dark:border-neutral-800">
              <tr><th className="px-3 py-2">Tank</th><th className="px-3 py-2">Node status</th><th className="px-3 py-2">Current</th><th className="px-3 py-2">Avg fill</th><th className="px-3 py-2">Readings</th><th className="px-3 py-2">Coverage</th><th className="px-3 py-2">Drawdown (est.)</th></tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {rows.map(({ configuration, node, summary, current, change }) => (
                <tr key={configuration.id}>
                  <td className="px-3 py-2"><div className="font-semibold">{configuration.name}</div><div className="text-xs text-neutral-500">{configuration.nodeId}</div></td>
                  <td className="px-3 py-2 capitalize">{node?.status ?? 'unavailable'}</td>
                  <td className="px-3 py-2">{current.calculation.status === 'calculated' && current.calculation.currentLitres !== null && current.calculation.waterPercent !== null ? `${fmtL(current.calculation.currentLitres)} · ${fmtPct(current.calculation.waterPercent)}` : <span className="text-neutral-400">{current.unavailableReason}</span>}</td>
                  <td className="px-3 py-2">{summary?.percent ? fmtPct(summary.percent.average) : '—'}</td>
                  <td className="px-3 py-2">{summary?.readings ?? 0}</td>
                  <td className="px-3 py-2">{summary ? `${Math.round(summary.coverage.ratio * 100)}%` : '—'}</td>
                  <td className="px-3 py-2" title={change?.reason ?? undefined}>{change?.status === 'estimated' ? fmtL(change.observedDrawdownLitres ?? 0) : <span className="text-neutral-400">{change?.status === 'calibration-required' ? 'calibration required' : 'insufficient data'}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function triplet(summary: NumericSummary | null, format: (value: number) => string): string {
  return summary ? `${format(summary.min)} / ${format(summary.max)} / ${format(summary.average)}` : '—';
}

function StatTile({ label, value, detail, icon: Icon }: { label: string; value: string; detail: string; icon: typeof Radio }) {
  return (
    <div className="card">
      <Icon className="h-5 w-5 text-primary-600 dark:text-primary-400" />
      <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">{label}</p>
      <p className="mt-1 text-2xl font-bold text-neutral-900 dark:text-neutral-100">{value}</p>
      <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">{detail}</p>
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
      <p className="text-xs text-neutral-500 dark:text-neutral-400">{label}</p>
      <p className="mt-1 text-xl font-bold text-neutral-900 dark:text-neutral-100">{value}</p>
    </div>
  );
}

function Quality({ label, value, warn = false }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="rounded-xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
      <dt className="text-xs text-neutral-500 dark:text-neutral-400">{label}</dt>
      <dd className={`mt-1 text-lg font-bold ${warn && value > 0 ? 'text-warning-700 dark:text-warning-300' : 'text-neutral-900 dark:text-neutral-100'}`}>{value.toLocaleString('en-IN')}</dd>
    </div>
  );
}

function ChartCard({ title, subtitle, data, stats, format, color, emptyMessage }: {
  title: string;
  subtitle: string;
  data: ChartPoint[];
  stats: NumericSummary | null;
  format: (value: number) => string;
  color: string;
  emptyMessage: string;
}) {
  return (
    <section className="card min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="section-title">{title}</h2>
          <p className="section-subtitle">{subtitle}{stats ? ` · ${stats.count} values` : ''}</p>
        </div>
        {stats && (
          <div className="text-right text-xs text-neutral-500 dark:text-neutral-400">
            <div>Min {format(stats.min)} · Max {format(stats.max)}</div>
            <div>Average {format(stats.average)}</div>
          </div>
        )}
      </div>
      <TrendChart data={data} format={format} color={color} label={title} emptyMessage={emptyMessage} />
    </section>
  );
}

function Notice({ tone, text }: { tone: 'info' | 'error' | 'neutral'; text: string }) {
  const styles = {
    info: 'border-primary-200 bg-primary-50 text-primary-800 dark:border-primary-500/30 dark:bg-primary-500/10 dark:text-primary-300',
    error: 'border-error-200 bg-error-50 text-error-700 dark:border-error-500/30 dark:bg-error-500/10 dark:text-error-300',
    neutral: 'border-neutral-200 bg-neutral-50 text-neutral-600 dark:border-neutral-700 dark:bg-neutral-800/60 dark:text-neutral-300',
  };
  return <p className={`mt-3 rounded-xl border px-4 py-3 text-sm ${styles[tone]}`} role={tone === 'error' ? 'alert' : 'status'}>{text}</p>;
}

