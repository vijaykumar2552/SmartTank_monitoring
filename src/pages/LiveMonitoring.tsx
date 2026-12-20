import { Battery, ChevronDown, Clock3, Radio, Thermometer, Wifi } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useStore } from '../store/useStore';
import { useNow } from '../hooks/useNow';
import { CHART_COLORS, TrendChart } from '../components/TrendChart';
import { buildTankSeries, DAY_MS, formatDuration, formatIst, toChartSeries } from '../lib/tankAnalytics';
import type { SensorNode, TankConfiguration } from '../types';

export default function LiveMonitoring() {
  const nodes = useStore((state) => state.sensorNodes);
  const configurations = useStore((state) => state.tankConfigurations);
  const now = useNow(60_000);

  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm font-semibold text-primary-600 dark:text-primary-400">TANKSYNC / LIVE</p>
        <h1 className="mt-1 text-2xl font-bold text-neutral-900 dark:text-neutral-100">Live Monitoring</h1>
        <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
          Listening to the five configured Realtime Database node paths. No values are inferred or fabricated.
        </p>
      </header>
      <div className="grid gap-5 xl:grid-cols-2">
        {nodes.map((node) => <NodePanel key={node.id} node={node} configurations={configurations} now={now} />)}
      </div>
    </div>
  );
}

function NodePanel({ node, configurations, now }: { node: SensorNode; configurations: TankConfiguration[]; now: number }) {
  // Last 24 h of timestamped readings, cleaned and gap-broken by the shared analytics.
  const series = buildTankSeries(node, configurations, now, { from: now - DAY_MS, to: now });
  const levelData = toChartSeries(series.points, (point) => point.rawLevel);
  const batteryData = toChartSeries(series.points, (point) => point.battery);
  const latest = node.latest;
  const unit = series.configuration?.sensorUnit;
  const emptyMessage = node.error
    ? 'History could not be read; see the error above.'
    : node.history.length === 0
      ? 'No records stored at this node yet. Check that the device is uploading to this path.'
      : 'No timestamped readings in the last 24 hours. Older history is on the Analytics page.';

  return (
    <article className="card min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Radio className="h-5 w-5 text-primary-600 dark:text-primary-400" />
            <h2 className="text-lg font-bold text-neutral-900 dark:text-neutral-100">{node.id}</h2>
          </div>
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">Realtime Database: <code>{node.path}</code></p>
        </div>
        <StatusBadge status={node.status} />
      </div>

      {node.error && <p className="mt-4 rounded-lg bg-error-50 p-3 text-sm text-error-700 dark:bg-error-500/10 dark:text-error-300" role="alert">{node.error}</p>}

      <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <ValueCard label="Level (raw)" value={rawValue(latest?.levelRaw)} icon={Radio} />
        <ValueCard label="Battery (raw)" value={rawValue(latest?.batteryRaw)} icon={Battery} />
        {latest?.temperatureC != null && <ValueCard label="Temperature" value={`${latest.temperatureC} °C`} icon={Thermometer} />}
        {latest?.humidityPercent != null && <ValueCard label="Humidity" value={`${latest.humidityPercent}%`} icon={Wifi} />}
      </div>

      <div className="mt-4 flex items-start gap-2 text-xs text-neutral-500 dark:text-neutral-400">
        <Clock3 className="h-4 w-4 shrink-0" />
        <span>
          {latest?.timestamp ? `Last reading ${formatIst(latest.timestamp)} (${formatDuration(now - latest.timestamp)} ago)` : 'No timestamped reading'}
          {latest?.timestampRaw != null && ` · as received: ${String(latest.timestampRaw)}`}
        </span>
      </div>

      <div className="mt-5">
        <h3 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">Level, last 24 hours{unit ? ` (${unit})` : ' (raw units)'}</h3>
        <TrendChart data={levelData} format={(value) => String(value)} color={CHART_COLORS.raw} label={`Level${unit ? ` (${unit})` : ' (raw)'}`} emptyMessage={emptyMessage} heightClass="h-56" />
        {batteryData.length > 0 && (
          <>
            <h3 className="mt-4 text-sm font-semibold text-neutral-800 dark:text-neutral-200">Battery, last 24 hours (raw, unit not inferred)</h3>
            <TrendChart data={batteryData} format={(value) => String(value)} color={CHART_COLORS.battery} label="Battery (raw)" emptyMessage="" heightClass="h-40" />
          </>
        )}
        {series.configuration === null && (
          <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
            No tank assigned — <Link to="/tanks" className="font-medium text-primary-600 hover:underline dark:text-primary-400">configure a tank</Link> to see calibrated volume on the Dashboard.
          </p>
        )}
      </div>

      <details className="mt-4 rounded-xl bg-neutral-50 p-3 dark:bg-neutral-800/50">
        <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-semibold text-neutral-600 dark:text-neutral-300">
          Raw latest record <ChevronDown className="h-4 w-4" />
        </summary>
        <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap break-all text-[11px] text-neutral-600 dark:text-neutral-300">
          {latest ? JSON.stringify(latest.raw, null, 2) : 'No sensor record available.'}
        </pre>
      </details>
    </article>
  );
}

function ValueCard({ label, value, icon: Icon }: { label: string; value: string; icon: typeof Radio }) {
  return (
    <div className="min-w-0 rounded-xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
      <Icon className="mb-2 h-4 w-4 text-neutral-500" />
      <p className="text-[11px] text-neutral-500 dark:text-neutral-400">{label}</p>
      <p className="mt-1 break-words text-sm font-semibold text-neutral-900 dark:text-neutral-100">{value}</p>
    </div>
  );
}

function StatusBadge({ status }: { status: SensorNode['status'] }) {
  const colors: Record<SensorNode['status'], string> = {
    loading: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
    online: 'bg-success-50 text-success-700 dark:bg-success-500/10 dark:text-success-300',
    stale: 'bg-warning-50 text-warning-700 dark:bg-warning-500/10 dark:text-warning-300',
    offline: 'bg-error-50 text-error-700 dark:bg-error-500/10 dark:text-error-300',
    unavailable: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
    unknown: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
    error: 'bg-error-50 text-error-700 dark:bg-error-500/10 dark:text-error-300',
  };
  return <span className={`rounded-full px-3 py-1 text-xs font-medium ${colors[status]}`}>{status}</span>;
}

function rawValue(value: unknown): string {
  return value === null || value === undefined ? 'Sensor data unavailable' : String(value);
}
