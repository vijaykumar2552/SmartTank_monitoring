import { memo } from 'react';
import { Link } from 'react-router-dom';
import { Activity, Battery, Clock3, Radio, Thermometer, Wifi } from 'lucide-react';
import { useStore } from '../store/useStore';
import { currentTankReading } from '../lib/tankAnalytics';
import { SENSOR_OFFLINE_THRESHOLD_MS, SENSOR_STALE_THRESHOLD_MS } from '../lib/sensorNodes';
import type { SensorNode } from '../types';

function Devices() {
  const nodes = useStore((state) => state.sensorNodes);
  const configurations = useStore((state) => state.tankConfigurations);
  const counts = nodes.reduce<Record<string, number>>((acc, node) => {
    acc[node.status] = (acc[node.status] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-primary-600 dark:text-primary-400">TANKSYNC / SENSORS</p>
          <h1 className="mt-1 text-2xl font-bold text-neutral-900 dark:text-neutral-100">Sensor nodes</h1>
          <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
            Node readings and connectivity come from Firebase. A node is not treated as an attached pump or a tank until configured.
          </p>
        </div>
        <Link to="/tanks" className="btn-primary">Configure tanks</Link>
      </header>

      <div className="flex flex-wrap gap-2 text-xs" aria-label="Node status summary">
        {(['online', 'stale', 'offline', 'unknown', 'unavailable', 'error', 'loading'] as const)
          .filter((status) => counts[status])
          .map((status) => (
            <span key={status} className="rounded-full bg-neutral-100 px-3 py-1 font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
              {counts[status]} {status}
            </span>
          ))}
        <span className="px-1 py-1 text-neutral-500 dark:text-neutral-400">
          Stale after {Math.round(SENSOR_STALE_THRESHOLD_MS / 60_000)} min · offline after {Math.round(SENSOR_OFFLINE_THRESHOLD_MS / 60_000)} min without a new timestamp
        </span>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {nodes.map((node) => {
          const tank = configurations.find((configuration) => configuration.nodeId === node.id);
          const reading = tank ? currentTankReading(tank, nodes) : null;
          const calculation = reading?.calculation ?? null;
          const fields = node.latest ? Object.keys(node.latest.raw).sort() : [];
          const latest = node.latest;
          const optionalReadings = latest ? [
            { label: 'Temperature', value: latest.temperatureC === null ? null : `${latest.temperatureC} °C`, icon: Thermometer },
            { label: 'Humidity', value: latest.humidityPercent === null ? null : `${latest.humidityPercent} %`, icon: Wifi },
            { label: 'pH', value: latest.ph === null ? null : String(latest.ph), icon: Activity },
            { label: 'TDS (source field)', value: latest.tdsRaw == null ? null : String(latest.tdsRaw), icon: Activity },
            { label: 'Flow rate (source field)', value: latest.flowRateRaw == null ? null : String(latest.flowRateRaw), icon: Activity },
          ].filter((reading) => reading.value !== null) : [];
          return (
            <article key={node.id} className="card">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-lg font-bold text-neutral-900 dark:text-neutral-100">
                    <Radio className="h-5 w-5 text-primary-600 dark:text-primary-400" /> {node.id}
                  </h2>
                  <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">{node.path}</p>
                </div>
                <NodeStatus node={node} />
              </div>

              <div className="mt-4 rounded-xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
                <p className="text-xs text-neutral-500 dark:text-neutral-400">Assigned tank</p>
                {tank ? (
                  <>
                    <p className="mt-1 font-semibold text-neutral-900 dark:text-neutral-100">{tank.name} <span className="font-normal text-neutral-500">· {tank.property}{tank.location ? ` · ${tank.location}` : ''}</span></p>
                    <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-300">
                      {calculation?.status === 'calculated' && calculation.waterPercent !== null && calculation.currentLitres !== null
                        ? `Calibrated: ${calculation.waterPercent.toFixed(1)} % · ${calculation.currentLitres.toLocaleString(undefined, { maximumFractionDigits: 1 })} L`
                        : reading?.unavailableReason ?? 'Volume unavailable'}
                    </p>
                  </>
                ) : (
                  <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">Not configured</p>
                )}
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3">
                <Reading icon={Activity} label="Level (raw)" value={display(node.latest?.levelRaw)} />
                <Reading icon={Battery} label="Battery (source field)" value={display(node.latest?.batteryRaw)} />
                {optionalReadings.map((reading) => (
                  <Reading key={reading.label} icon={reading.icon} label={reading.label} value={reading.value ?? ''} />
                ))}
              </div>
              {latest && latest.levelRaw !== undefined && latest.level === null && (
                <p className="mt-3 rounded-lg bg-warning-50 p-2 text-xs text-warning-800 dark:bg-warning-500/10 dark:text-warning-300" role="alert">
                  Read error: Level value {JSON.stringify(latest.levelRaw)} is not numeric.
                </p>
              )}
              {latest && latest.timestamp === null && (
                <p className="mt-3 rounded-lg bg-warning-50 p-2 text-xs text-warning-800 dark:bg-warning-500/10 dark:text-warning-300" role="alert">
                  Timestamp missing or unparseable; online status cannot be determined.
                </p>
              )}

              <div className="mt-4">
                <p className="text-xs text-neutral-500 dark:text-neutral-400">Available sensor fields</p>
                <p className="mt-1 text-xs font-mono text-neutral-700 dark:text-neutral-300">{fields.length > 0 ? fields.join(', ') : 'No sensor record received'}</p>
              </div>

              <div className="mt-4 flex items-start gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                <Clock3 className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Last communication: {latest?.timestamp ? `${new Date(latest.timestamp).toLocaleString()} (${formatAge(Date.now() - latest.timestamp)})` : 'unknown'}
                  <br />TimestampIST (as received): {display(latest?.timestampRaw)}
                </span>
              </div>

              {node.error && <p className="mt-3 rounded-lg bg-error-50 p-3 text-xs text-error-700 dark:bg-error-500/10 dark:text-error-300" role="alert">{node.error}</p>}

              <div className="mt-4 flex items-center justify-between border-t border-neutral-100 pt-3 text-xs text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
                <span>{node.history.length} available history records</span>
                <Link to="/live-monitoring" className="font-semibold text-primary-600 hover:text-primary-700 dark:text-primary-400">View history</Link>
              </div>
              {node.history.length > 0 && (
                <div className="mt-2 space-y-1">
                  {node.history.slice(-3).reverse().map((record) => (
                    <div key={record.key} className="flex justify-between gap-3 text-xs text-neutral-500 dark:text-neutral-400">
                      <span className="truncate">{display(record.timestampRaw)}</span>
                      <span className="shrink-0">Level {display(record.levelRaw)} · Battery {display(record.batteryRaw)}</span>
                    </div>
                  ))}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}

function Reading({ icon: Icon, label, value }: { icon: typeof Radio; label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
      <Icon className="mb-2 h-4 w-4 text-primary-600 dark:text-primary-400" />
      <p className="text-xs text-neutral-500 dark:text-neutral-400">{label}</p>
      <p className="mt-1 break-words text-sm font-semibold text-neutral-900 dark:text-neutral-100">{value}</p>
    </div>
  );
}

function NodeStatus({ node }: { node: SensorNode }) {
  const styles: Record<SensorNode['status'], string> = {
    loading: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
    online: 'bg-success-50 text-success-700 dark:bg-success-500/10 dark:text-success-300',
    stale: 'bg-warning-50 text-warning-700 dark:bg-warning-500/10 dark:text-warning-300',
    offline: 'bg-error-50 text-error-700 dark:bg-error-500/10 dark:text-error-300',
    unavailable: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
    unknown: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
    error: 'bg-error-50 text-error-700 dark:bg-error-500/10 dark:text-error-300',
  };
  return <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${styles[node.status]}`}>{node.status}</span>;
}

function formatAge(ms: number): string {
  if (ms < 0) return 'timestamp is in the future';
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

function display(value: unknown): string {
  return value === null || value === undefined ? 'Sensor data unavailable' : String(value);
}

export default memo(Devices);
