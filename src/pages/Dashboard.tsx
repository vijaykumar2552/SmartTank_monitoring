import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity, AlertTriangle, ArrowRight, Battery, Bell, CheckCircle2, Clock3, Droplets, Gauge, LineChart as LineChartIcon, Radio, Settings2, Wifi,
} from 'lucide-react';
import { useFirebaseConfig } from '../context/FirebaseContext';
import { useStore } from '../store/useStore';
import type { SensorNode } from '../types';
import { calculateTankCapacityLitres, formatWaterHeight } from '../lib/tankCalibration';
import { deriveCurrentAlerts } from '../lib/tankAlerts';
import { summarizeActiveAlerts } from '../lib/alertNotifications';
import {
  currentTankReading, formatDuration, formatIst, summarizeFleet,
} from '../lib/tankAnalytics';
import {
  buildDashboardTrend, defaultTrendMetric, TREND_RANGES, type TrendMetric, type TrendRange,
} from '../lib/dashboardTrend';
import { useNow } from '../hooks/useNow';
import WaterTankGraphic from '../components/WaterTankGraphic';
import { CHART_COLORS, TrendChart } from '../components/TrendChart';

const METRICS: Array<{ id: TrendMetric; label: string }> = [
  { id: 'volume', label: 'Volume (L)' },
  { id: 'percent', label: 'Fill (%)' },
  { id: 'raw', label: 'Raw Level' },
];

function Dashboard() {
  const nodes = useStore((state) => state.sensorNodes);
  const tankConfigurations = useStore((state) => state.tankConfigurations);
  const tankRegistryError = useStore((state) => state.tankRegistryError);
  const registeredTankCount = useStore((state) => state.registeredTankCount);
  const notifications = useStore((state) => state.notifications);
  const notificationsStatus = useStore((state) => state.notificationsStatus);
  const notificationsError = useStore((state) => state.notificationsError);
  const { hasConfig, missingEnvVars } = useFirebaseConfig();
  const now = useNow(60_000);

  // Shared sources (same functions as Tanks, Devices, Analytics, Reports, Notifications).
  const readings = useMemo(
    () => tankConfigurations.map((configuration) => currentTankReading(configuration, nodes)),
    [tankConfigurations, nodes]
  );
  const fleet = summarizeFleet(readings);
  const alertSummary = summarizeActiveAlerts(
    notifications, notificationsStatus, deriveCurrentAlerts(nodes, tankConfigurations).length
  );
  const statusCounts = nodes.reduce<Record<string, number>>((acc, node) => {
    acc[node.status] = (acc[node.status] ?? 0) + 1;
    return acc;
  }, {});
  const loadingNodes = (statusCounts.loading ?? 0) > 0;

  // Trend selection: default to the first configured tank's node, else Node1.
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const nodeId = selectedNodeId ?? tankConfigurations[0]?.nodeId ?? nodes[0]?.id ?? 'Node1';
  const selectedNode = nodes.find((node) => node.id === nodeId);
  const selectedConfiguration = tankConfigurations.find((item) => item.nodeId === nodeId) ?? null;
  const [range, setRange] = useState<TrendRange>('7d');
  const [metricChoice, setMetricChoice] = useState<TrendMetric | null>(null);
  const metric = metricChoice ?? defaultTrendMetric(selectedConfiguration);
  const trend = useMemo(
    () => buildDashboardTrend(selectedNode, tankConfigurations, now, range, metric),
    [selectedNode, tankConfigurations, now, range, metric]
  );
  const selectedReading = readings.find((reading) => reading.configuration.nodeId === nodeId) ?? null;

  const selectNode = (id: string) => {
    setSelectedNodeId(id);
    setMetricChoice(null);
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-primary-600 dark:text-primary-400">TANKSYNC / MONITORING</p>
          <h1 className="mt-1 text-2xl font-bold text-neutral-900 dark:text-neutral-100">Water overview</h1>
          <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
            Volumes are calculated only from fresh readings with a confirmed calibration. Times are IST.
          </p>
        </div>
        <Link to="/live-monitoring" className="btn-primary self-start sm:self-auto">Open live monitoring</Link>
      </header>

      {!hasConfig && (
        <div className="rounded-xl border border-warning-200 bg-warning-50 px-4 py-3 text-sm text-warning-800 dark:border-warning-500/30 dark:bg-warning-500/10 dark:text-warning-300" role="status">
          Firebase is not configured. Add the Firebase Web App settings to <code>.env</code> and restart the app.
          {missingEnvVars.length > 0 && <span className="mt-1 block font-mono text-xs">Missing: {missingEnvVars.join(', ')}</span>}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <OverviewCard
          label="Configured tanks"
          value={tankRegistryError ? '—' : tankConfigurations.length}
          detail={tankRegistryError ? 'Tank list unavailable (read error)' : `${fleet.calibratedTanks} calibrated · ${fleet.liveTanks} with live volume`}
          icon={Droplets}
        />
        <OverviewCard
          label="Nodes online"
          value={loadingNodes ? '…' : `${statusCounts.online ?? 0} / ${nodes.length}`}
          detail={loadingNodes ? 'Loading sensor nodes' : ['stale', 'offline', 'error', 'unknown', 'unavailable']
            .filter((status) => statusCounts[status]).map((status) => `${statusCounts[status]} ${status}`).join(' · ') || 'All nodes reporting'}
          icon={Wifi}
        />
        <OverviewCard
          label="Active alerts"
          value={alertSummary.active}
          detail={alertSummary.source === 'stored'
            ? `${alertSummary.unacknowledged} unacknowledged`
            : notificationsStatus === 'error' ? 'Live count; stored notifications unavailable' : 'Live count; loading notifications'}
          icon={AlertTriangle}
          tone={alertSummary.active > 0 ? 'warning' : undefined}
        />
        <OverviewCard
          label="Unread notifications"
          value={alertSummary.unread ?? '—'}
          detail={notificationsStatus === 'error' ? notificationsError ?? 'Notifications unavailable' : 'Stored in /notifications'}
          icon={Bell}
        />
      </div>

      <section className="card" aria-labelledby="fleet-volume">
        <div className="mb-4 flex items-start gap-3">
          <Droplets className="mt-1 h-5 w-5 shrink-0 text-primary-600 dark:text-primary-400" />
          <div>
            <h2 id="fleet-volume" className="section-title">Calibrated water volume</h2>
            <p className="section-subtitle">
              Totals include only tanks with a confirmed calibration. Current water, fill and remaining include only tanks whose node is online.
            </p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <VolumeSummary
            label={`Calibrated capacity (${fleet.calibratedTanks} of ${fleet.configuredTanks} tanks)`}
            value={fleet.totalCapacityLitres === null ? 'Calibration required' : formatLitres(fleet.totalCapacityLitres)}
            detail="Sum of full-mark capacities"
          />
          <VolumeSummary
            label={`Current water (${fleet.liveTanks} live)`}
            value={fleet.currentLitres === null ? 'No live calibrated reading' : formatLitres(fleet.currentLitres)}
          />
          <VolumeSummary
            label="Fill level (live tanks)"
            value={fleet.fillPercent === null ? '—' : `${fleet.fillPercent.toFixed(1)} %`}
            detail={fleet.liveCapacityLitres === null ? undefined : `of ${formatLitres(fleet.liveCapacityLitres)} live capacity`}
          />
          <VolumeSummary
            label="Remaining capacity (live tanks)"
            value={fleet.remainingLitres === null ? '—' : formatLitres(fleet.remainingLitres)}
          />
        </div>
      </section>

      <section className="grid gap-6 xl:grid-cols-[minmax(0,1.7fr)_minmax(280px,1fr)]">
        <div className="card min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="section-title flex items-center gap-2"><LineChartIcon className="h-5 w-5 text-primary-600 dark:text-primary-400" /> History</h2>
              <p className="section-subtitle">Recorded readings only; lines break where readings are more than 15 min apart.</p>
            </div>
            <select
              className="input w-full sm:w-auto sm:min-w-48"
              aria-label="Select tank or sensor node"
              value={nodeId}
              onChange={(event) => selectNode(event.target.value)}
            >
              {nodes.map((node) => {
                const tank = tankConfigurations.find((item) => item.nodeId === node.id);
                return <option key={node.id} value={node.id}>{tank ? `${tank.name} (${node.id})` : `${node.id} — no tank`}</option>;
              })}
            </select>
          </div>
          {!selectedConfiguration && (
            <UnassignedNotice nodeId={nodeId} registeredTankCount={registeredTankCount} configuredCount={tankConfigurations.length} registryError={tankRegistryError} />
          )}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl
              label="Metric"
              options={METRICS.map((item) => ({ ...item, disabled: item.id !== 'raw' && defaultTrendMetric(selectedConfiguration) !== 'volume' }))}
              value={metric}
              onChange={(value) => setMetricChoice(value)}
            />
            <SegmentedControl
              label="Range"
              options={TREND_RANGES.map((item) => ({ id: item.id, label: item.label }))}
              value={range}
              onChange={(value) => setRange(value)}
            />
          </div>
          <TrendChart
            data={trend.data}
            format={trend.format}
            color={CHART_COLORS[metric]}
            label={trend.label}
            emptyMessage={trend.emptyMessage ?? 'No data.'}
          />
          {trend.data.length > 0 && (
            <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
              {trend.label} · {trend.plottedReadings} reading{trend.plottedReadings === 1 ? '' : 's'}
              {trend.gaps > 0 ? ` · ${trend.gaps} gap${trend.gaps === 1 ? '' : 's'} (line broken)` : ''}
              {trend.quality && trend.quality.invalidLevel > 0 ? ` · ${trend.quality.invalidLevel} without numeric Level` : ''}
            </p>
          )}
        </div>

        <div className="card min-w-0">
          <h2 className="section-title">{selectedConfiguration ? selectedConfiguration.name : nodeId}</h2>
          <p className="section-subtitle">
            {selectedConfiguration ? `${selectedConfiguration.property}${selectedConfiguration.location ? ` · ${selectedConfiguration.location}` : ''} · ${nodeId}` : 'No tank assigned to this node'}
          </p>
          {selectedNode && <div className="mt-3"><NodeStatus node={selectedNode} /></div>}
          <div className="mt-5 grid grid-cols-2 gap-3">
            <Metric
              label="Current water"
              value={selectedReading
                ? selectedReading.calculation.currentLitres === null ? selectedReading.unavailableReason ?? '—' : formatLitres(selectedReading.calculation.currentLitres)
                : 'No tank configured'}
              icon={Droplets}
            />
            <Metric
              label="Fill level"
              value={selectedReading?.calculation.waterPercent == null ? '—' : `${selectedReading.calculation.waterPercent.toFixed(1)} %`}
              icon={Activity}
            />
            <Metric label={selectedNode?.status === 'online' ? 'Latest Level (raw)' : 'Last Level (raw)'} value={displayRaw(selectedNode?.latest?.levelRaw)} icon={Activity} />
            <Metric label="Battery (source field)" value={displayRaw(selectedNode?.latest?.batteryRaw)} icon={Battery} />
          </div>
          <LastReading node={selectedNode} now={now} />
          {selectedNode?.error && <p className="mt-3 rounded-lg bg-error-50 p-2 text-xs text-error-700 dark:bg-error-500/10 dark:text-error-300" role="alert">{selectedNode.error}</p>}
        </div>
      </section>

      <section className="card">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="section-title">Tanks</h2>
            <p className="section-subtitle">Unconfigured or uncalibrated tanks remain unavailable, never zero.</p>
          </div>
          <Link to="/tanks" className="text-sm font-semibold text-primary-600 hover:text-primary-700 dark:text-primary-400">Configure tanks</Link>
        </div>
        {tankRegistryError ? (
          <EmptyMessage message={tankRegistryError} />
        ) : readings.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {readings.map(({ configuration, node, calculation, usableCapacityLitres, unavailableReason }) => {
              const geometric = calculateTankCapacityLitres(configuration);
              return (
                <article key={configuration.id} className="min-w-0 rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm transition hover:shadow-md dark:border-neutral-800 dark:bg-neutral-900">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="truncate font-semibold text-neutral-900 dark:text-neutral-100">{configuration.name}</h3>
                      <p className="truncate text-xs text-neutral-500 dark:text-neutral-400">{configuration.property} · {configuration.nodeId}</p>
                    </div>
                    <NodeStatus node={node ?? { id: configuration.nodeId, path: `/${configuration.nodeId}`, status: 'unavailable', latest: null, history: [], error: null }} compact />
                  </div>
                  <div className="my-4 flex justify-center">
                    <WaterTankGraphic
                      geometry={configuration.geometry}
                      waterHeightPercent={calculation.status === 'calculated' ? calculation.waterHeightPercent : null}
                      volumePercent={calculation.status === 'calculated' ? calculation.waterPercent : null}
                      label={configuration.name}
                    />
                  </div>
                  <div className="space-y-1.5 text-sm">
                    <MetricRow label="Water" value={calculation.currentLitres === null ? unavailableReason ?? '—' : formatLitres(calculation.currentLitres)} />
                    <MetricRow label="Fill level" value={calculation.waterPercent === null ? '—' : `${calculation.waterPercent.toFixed(1)} %`} />
                    <MetricRow label="Capacity (full mark)" value={usableCapacityLitres === null ? 'Calibration required' : formatLitres(usableCapacityLitres)} />
                    <MetricRow label="Remaining" value={calculation.remainingLitres === null ? '—' : formatLitres(calculation.remainingLitres)} />
                    <MetricRow label="Water height" value={calculation.status === 'calculated' ? formatWaterHeight(calculation.waterHeightMeters, configuration.dimensionUnit) : '—'} />
                    <MetricRow label="Geometric capacity" value={geometric === null ? 'Dimensions required' : formatLitres(geometric)} />
                    <MetricRow label="Last reading" value={node?.latest?.timestamp ? `${formatIst(node.latest.timestamp)} (${formatDuration(now - node.latest.timestamp)} ago)` : 'None'} />
                  </div>
                  <button className="mt-3 text-xs font-semibold text-primary-600 hover:text-primary-700 dark:text-primary-400" onClick={() => selectNode(configuration.nodeId)}>
                    Show history
                  </button>
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyMessage message="No tank configuration exists yet. Configure tank geometry, node mapping, Level meaning, units and empty/full references before volumes are available." />
        )}
      </section>

      <section>
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h2 className="section-title">Sensor nodes</h2>
            <p className="section-subtitle">Status comes from each node’s own reading timestamp.</p>
          </div>
          <Link to="/devices" className="text-sm font-semibold text-primary-600 hover:text-primary-700 dark:text-primary-400">View devices</Link>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {nodes.map((node) => (
            <button
              key={node.id}
              onClick={() => selectNode(node.id)}
              className={`card min-w-0 text-left transition hover:border-primary-300 dark:hover:border-primary-700 ${node.id === nodeId ? 'border-primary-400' : ''}`}
              aria-pressed={node.id === nodeId}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-neutral-900 dark:text-neutral-100">{node.id}</span>
                <NodeStatus node={node} compact />
              </div>
              <p className="mt-1 truncate text-xs text-neutral-500 dark:text-neutral-400">
                {tankConfigurations.find((item) => item.nodeId === node.id)?.name ?? 'No tank assigned'}
              </p>
              <p className="mt-3 truncate text-2xl font-bold text-neutral-900 dark:text-neutral-100">{displayRaw(node.latest?.levelRaw, '—')}</p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">{node.status === 'online' ? 'Level (raw)' : 'Last Level (raw) — not current'}</p>
              <p className="mt-3 truncate text-xs text-neutral-500 dark:text-neutral-400">
                {node.latest?.timestamp ? `${formatDuration(now - node.latest.timestamp)} ago` : node.error ? 'Read error' : 'No sensor reading'}
              </p>
            </button>
          ))}
        </div>
      </section>

      {(nodes.some((node) => node.error) || tankRegistryError) && (
        <section className="card border-error-200 dark:border-error-500/30" aria-label="Firebase read errors">
          <h2 className="mb-3 flex items-center gap-2 font-semibold text-error-700 dark:text-error-300">
            <AlertTriangle className="h-4 w-4" /> Firebase read errors
          </h2>
          <ul className="space-y-2 text-sm text-error-700 dark:text-error-300">
            {nodes.filter((node) => node.error).map((node) => <li key={node.id}>{node.error}</li>)}
            {tankRegistryError && <li>{tankRegistryError}</li>}
          </ul>
        </section>
      )}
    </div>
  );
}

function UnassignedNotice({ nodeId, registeredTankCount, configuredCount, registryError }: {
  nodeId: string; registeredTankCount: number | null; configuredCount: number; registryError: string | null;
}) {
  const invalidRecords = registeredTankCount !== null ? registeredTankCount - configuredCount : 0;
  const reason = registryError
    ? `The tank list at /tanks could not be read (${registryError}), so no tank can be matched to ${nodeId}.`
    : invalidRecords > 0
      ? `${invalidRecords} record${invalidRecords === 1 ? '' : 's'} in /tanks ${invalidRecords === 1 ? 'has' : 'have'} no valid configuration, and no saved configuration uses ${nodeId}.`
      : configuredCount === 0
        ? 'No tank configuration has been saved yet.'
        : `None of the ${configuredCount} configured tank${configuredCount === 1 ? '' : 's'} uses ${nodeId}.`;
  return (
    <div className="mt-4 flex flex-col gap-3 rounded-xl border border-primary-200 bg-primary-50/70 p-3 text-sm sm:flex-row sm:items-center sm:justify-between dark:border-primary-500/30 dark:bg-primary-500/10" role="status">
      <div className="flex items-start gap-2">
        <Gauge className="mt-0.5 h-4 w-4 shrink-0 text-primary-600 dark:text-primary-400" aria-hidden />
        <p className="text-primary-900 dark:text-primary-200">
          <strong>{nodeId} has no tank assigned.</strong> {reason} Volume and fill views need a tank with dimensions and a confirmed calibration; only the raw Level is shown.
        </p>
      </div>
      <Link to="/tanks" className="btn-primary shrink-0 self-start sm:self-auto">
        <Settings2 className="h-4 w-4" /> Configure tank <ArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

function SegmentedControl<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: Array<{ id: T; label: string; disabled?: boolean }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap rounded-xl bg-neutral-100 p-1 dark:bg-neutral-800">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          disabled={option.disabled}
          aria-pressed={value === option.id}
          title={option.disabled ? 'Requires a confirmed calibration' : undefined}
          onClick={() => onChange(option.id)}
          className={`rounded-lg px-3 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${value === option.id ? 'bg-white text-primary-700 shadow-sm dark:bg-neutral-700 dark:text-primary-300' : 'text-neutral-600 hover:text-neutral-900 dark:text-neutral-300 dark:hover:text-neutral-100'}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function LastReading({ node, now }: { node: SensorNode | undefined; now: number }) {
  const timestamp = node?.latest?.timestamp ?? null;
  return (
    <div className="mt-4 flex items-start gap-2 rounded-xl bg-neutral-50 p-3 text-xs text-neutral-600 dark:bg-neutral-800/60 dark:text-neutral-300">
      <Clock3 className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="min-w-0 break-words">
        {timestamp !== null
          ? <>Last reading {formatIst(timestamp)} ({formatDuration(now - timestamp)} ago)</>
          : 'No timestamped reading'}
        {node?.latest?.timestampRaw != null && <><br />As received: {String(node.latest.timestampRaw)}</>}
      </span>
    </div>
  );
}

function OverviewCard({ label, value, detail, icon: Icon, tone }: {
  label: string; value: number | string; detail: string; icon: typeof Radio; tone?: 'warning';
}) {
  return (
    <div className="card min-w-0">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-medium text-neutral-500 dark:text-neutral-400">{label}</p>
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${tone === 'warning' ? 'bg-warning-50 text-warning-600 dark:bg-warning-500/10 dark:text-warning-400' : 'bg-primary-50 text-primary-600 dark:bg-primary-500/10 dark:text-primary-400'}`}>
          <Icon className="h-5 w-5" aria-hidden />
        </span>
      </div>
      <p className="mt-3 text-2xl font-bold text-neutral-900 sm:text-3xl dark:text-neutral-100">{value}</p>
      <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">{detail}</p>
    </div>
  );
}

function NodeStatus({ node, compact = false }: { node: SensorNode; compact?: boolean }) {
  const styles: Record<SensorNode['status'], string> = {
    loading: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
    online: 'bg-success-50 text-success-700 dark:bg-success-500/10 dark:text-success-300',
    stale: 'bg-warning-50 text-warning-700 dark:bg-warning-500/10 dark:text-warning-300',
    offline: 'bg-error-50 text-error-700 dark:bg-error-500/10 dark:text-error-300',
    unavailable: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
    unknown: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
    error: 'bg-error-50 text-error-700 dark:bg-error-500/10 dark:text-error-300',
  };
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${styles[node.status]}`}>
      {node.status === 'online' ? <CheckCircle2 className="h-3.5 w-3.5" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {!compact && node.status === 'unavailable' ? 'Unavailable' : node.status}
    </span>
  );
}

function Metric({ label, value, icon: Icon }: { label: string; value: string; icon: typeof Radio }) {
  return (
    <div className="min-w-0 rounded-xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
      <Icon className="mb-2 h-4 w-4 text-primary-600 dark:text-primary-400" />
      <p className="text-xs text-neutral-500 dark:text-neutral-400">{label}</p>
      <p className="mt-1 break-words text-sm font-semibold text-neutral-900 dark:text-neutral-100">{value}</p>
    </div>
  );
}

function MetricRow({ label, value }: { label: string; value: string }) {
  return <div className="flex items-start justify-between gap-3"><span className="text-neutral-500 dark:text-neutral-400">{label}</span><span className="max-w-[65%] break-words text-right font-medium text-neutral-900 dark:text-neutral-100">{value}</span></div>;
}

function EmptyMessage({ message }: { message: string }) {
  return (
    <div className="flex min-h-32 items-center justify-center rounded-xl border border-dashed border-neutral-300 px-6 py-8 text-center text-sm text-neutral-500 dark:border-neutral-700 dark:text-neutral-400">
      {message}
    </div>
  );
}

function VolumeSummary({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-primary-100 bg-gradient-to-br from-primary-50/80 to-white p-4 dark:border-primary-500/20 dark:from-primary-500/10 dark:to-neutral-900">
      <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{label}</p>
      <p className="mt-1 break-words text-xl font-bold text-neutral-900 dark:text-neutral-100">{value}</p>
      {detail && <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">{detail}</p>}
    </div>
  );
}

function formatLitres(value: number): string {
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })} L`;
}

function displayRaw(value: unknown, fallback = 'Sensor data unavailable'): string {
  return value === null || value === undefined ? fallback : String(value);
}

export default Dashboard;
