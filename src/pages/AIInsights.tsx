import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, ClipboardList, Droplets, Info, Lightbulb, ShieldAlert, Wrench } from 'lucide-react';
import { useStore } from '../store/useStore';
import { useNow } from '../hooks/useNow';
import { deriveCurrentAlerts } from '../lib/tankAlerts';
import { deriveTankInsights, INSIGHT_DEFAULTS, type TankInsight } from '../lib/tankInsights';
import { formatDuration, formatIst } from '../lib/tankAnalytics';

/**
 * Tank Insights (route kept at /ai-insights for existing links).
 * Findings are deterministic rules over stored readings — no machine-learning model,
 * no predictions. The page says so explicitly.
 */
export default function TankInsightsPage() {
  const nodes = useStore((state) => state.sensorNodes);
  const configurations = useStore((state) => state.tankConfigurations);
  const now = useNow();
  const [filter, setFilter] = useState('all');
  const alerts = deriveCurrentAlerts(nodes, configurations);
  const insights = useMemo(() => deriveTankInsights(nodes, configurations, now), [nodes, configurations, now]);
  const visible = insights.filter((insight) => filter === 'all' || insight.nodeId === filter);
  const onlineCount = nodes.filter((node) => node.status === 'online').length;
  const loading = nodes.length > 0 && nodes.every((node) => node.status === 'loading');
  const errors = nodes.filter((node) => node.error);

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-primary-600 dark:text-primary-400">TANKSYNC / INSIGHTS</p>
          <h1 className="mt-1 flex items-center gap-2 text-2xl font-bold text-neutral-900 dark:text-neutral-100">
            <Lightbulb className="h-6 w-6 text-primary-600 dark:text-primary-400" /> Tank Insights
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-neutral-500 dark:text-neutral-400">
            Rule-based checks over the readings stored in Firebase for the last {formatDuration(INSIGHT_DEFAULTS.windowMs)}. These are not AI or machine-learning results and make no predictions. Each finding shows its evidence; causes such as leaks or faults are never assumed.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select className="input w-auto" aria-label="Filter insights by node" value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="all">All tanks and nodes</option>
            {nodes.map((node) => {
              const configuration = configurations.find((item) => item.nodeId === node.id);
              return <option key={node.id} value={node.id}>{configuration ? `${configuration.name} (${node.id})` : node.id}</option>;
            })}
          </select>
          <Link to="/analytics" className="btn-secondary">View analytics</Link>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Summary icon={Activity} label="Online nodes" value={`${onlineCount} / ${nodes.length}`} />
        <Summary icon={Droplets} label="Configured tanks" value={String(configurations.length)} />
        <Summary icon={AlertTriangle} label="Current alerts" value={String(alerts.length)} tone={alerts.length > 0 ? 'warning' : undefined} />
        <Summary icon={Lightbulb} label="Insights (critical / warning / info)"
          value={`${insights.filter((i) => i.severity === 'critical').length} / ${insights.filter((i) => i.severity === 'warning').length} / ${insights.filter((i) => i.severity === 'info').length}`} />
      </div>

      {loading && <p className="rounded-xl border border-primary-200 bg-primary-50 px-4 py-3 text-sm text-primary-800 dark:border-primary-500/30 dark:bg-primary-500/10 dark:text-primary-300" role="status">Loading sensor data from Firebase…</p>}
      {errors.length > 0 && (
        <div className="space-y-1 rounded-xl border border-error-200 bg-error-50 p-3 text-sm text-error-700 dark:border-error-500/30 dark:bg-error-500/10 dark:text-error-300" role="alert">
          <p className="font-semibold">Insights cannot be derived for nodes that could not be read:</p>
          {errors.map((node) => <p key={node.id}>{node.error}</p>)}
        </div>
      )}

      <section className="card">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="section-title">Findings</h2>
            <p className="section-subtitle">Ordered by severity. Evidence quality reflects how directly the data supports the finding, not a statistical probability.</p>
          </div>
          <span className="badge-neutral">Rule-based · no AI model</span>
        </div>
        <div className="mt-4 space-y-3">
          {visible.map((insight) => <InsightCard key={insight.id} insight={insight} />)}
          {!loading && visible.length === 0 && (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-neutral-300 p-6 text-center text-sm text-neutral-500 dark:border-neutral-700 dark:text-neutral-400">
              <Lightbulb className="h-6 w-6 opacity-50" aria-hidden />
              {nodes.every((node) => node.history.length === 0) ? (
                <>
                  <p>No sensor readings are stored yet, so no insights can be derived.</p>
                  <p className="text-xs">Check that devices are uploading to Node1–Node5 on the <Link to="/devices" className="font-medium text-primary-600 hover:underline dark:text-primary-400">Devices</Link> page, or run <Link to="/system-health" className="font-medium text-primary-600 hover:underline dark:text-primary-400">System Health</Link>.</p>
                </>
              ) : (
                <p className="max-w-xl">No rule matched the stored readings{filter !== 'all' ? ' for this node' : ''}. This does not confirm that tanks or sensors are healthy — only that none of the checks below were triggered.</p>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="card">
        <h2 className="section-title">Current alerts</h2>
        <p className="section-subtitle">Live status and configured-threshold alerts (same source as the Dashboard and Notifications).</p>
        <div className="mt-4 space-y-3">
          {alerts.map((alert) => (
            <article key={alert.id} className={`rounded-xl border p-4 ${alert.severity === 'error' ? 'border-error-200 bg-error-50/60 dark:border-error-500/30 dark:bg-error-500/10' : 'border-warning-200 bg-warning-50/60 dark:border-warning-500/30 dark:bg-warning-500/10'}`}>
              <div className="flex items-start gap-3">
                {alert.severity === 'error' ? <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-error-600 dark:text-error-300" /> : <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning-600 dark:text-warning-300" />}
                <div>
                  <h3 className="font-semibold text-neutral-900 dark:text-neutral-100">{alert.title}</h3>
                  <p className="mt-1 text-sm text-neutral-700 dark:text-neutral-300">{alert.message}</p>
                </div>
              </div>
            </article>
          ))}
          {alerts.length === 0 && (
            <p className="rounded-xl bg-neutral-50 p-4 text-sm text-neutral-500 dark:bg-neutral-800/60 dark:text-neutral-400">
              No active alerts from current online readings. Missing thresholds and uncalibrated tanks are not treated as healthy.
            </p>
          )}
        </div>
      </section>

      <section className="card">
        <h2 className="section-title">Checks performed and their limits</h2>
        <ul className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
          <Check label="Freshness and gaps" detail="Stale/offline status and intervals longer than the offline threshold between readings." />
          <Check label="Data quality" detail="Missing, non-numeric, future-stamped, duplicated, conflicting and out-of-order records." />
          <Check label="Calibration range" detail="Readings implying a water height outside the tank (needs a confirmed calibration)." />
          <Check label="Level behaviour" detail={`Falls ≥ ${INSIGHT_DEFAULTS.rapidDropFraction * 100}% of capacity within ${formatDuration(INSIGHT_DEFAULTS.rapidDropWindowMs)}, isolated jumps, repeated low water, unchanged level ≥ ${formatDuration(INSIGHT_DEFAULTS.unchangedMinMs)}.`} />
          <Check label="Not detected" detail="Leaks, pump faults, flow, water quality and battery health are not diagnosed — no verified sensor signal exists for them." />
          <Check label="No forecasting" detail="TankSync does not predict future levels or refill times." />
        </ul>
      </section>
    </div>
  );
}

const SEVERITY_STYLES: Record<TankInsight['severity'], { accent: string; chip: string; badge: string; icon: typeof Info; label: string }> = {
  critical: { accent: 'border-l-error-500', chip: 'bg-error-50 text-error-600 dark:bg-error-500/10 dark:text-error-400', badge: 'badge-error', icon: ShieldAlert, label: 'Critical' },
  warning: { accent: 'border-l-warning-500', chip: 'bg-warning-50 text-warning-600 dark:bg-warning-500/10 dark:text-warning-400', badge: 'badge-warning', icon: AlertTriangle, label: 'Warning' },
  info: { accent: 'border-l-primary-400', chip: 'bg-primary-50 text-primary-600 dark:bg-primary-500/10 dark:text-primary-400', badge: 'badge-info', icon: Info, label: 'Info' },
};

const EVIDENCE_LEVEL: Record<TankInsight['evidenceQuality'], number> = { limited: 1, moderate: 2, strong: 3 };

function EvidenceMeter({ quality }: { quality: TankInsight['evidenceQuality'] }) {
  const level = EVIDENCE_LEVEL[quality];
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-neutral-500 dark:text-neutral-400" title="How directly the stored data supports this finding">
      <span className="flex gap-0.5" aria-hidden>
        {[1, 2, 3].map((step) => (
          <span key={step} className={`h-2 w-3 rounded-sm ${step <= level ? 'bg-primary-500' : 'bg-neutral-200 dark:bg-neutral-700'}`} />
        ))}
      </span>
      Evidence: {quality}
    </span>
  );
}

function InsightCard({ insight }: { insight: TankInsight }) {
  const style = SEVERITY_STYLES[insight.severity];
  const Icon = style.icon;
  const period = insight.period.from !== null && insight.period.to !== null
    ? `${formatIst(insight.period.from)} → ${formatIst(insight.period.to)}`
    : 'All stored records';
  return (
    <article className={`rounded-xl border border-l-4 border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 ${style.accent}`}>
      <div className="flex items-start gap-3">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${style.chip}`}><Icon className="h-5 w-5" aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold text-neutral-900 dark:text-neutral-100">{insight.title}</h3>
            <span className={style.badge}>{style.label}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400">
            <span>{insight.tankName ? `${insight.tankName} · ` : ''}{insight.nodeId}</span>
            <span>{period}</span>
            <EvidenceMeter quality={insight.evidenceQuality} />
          </div>
          <p className="mt-3 text-sm text-neutral-800 dark:text-neutral-200">{insight.detected}</p>
          <details className="group mt-2">
            <summary className="cursor-pointer text-xs font-semibold text-primary-600 hover:underline dark:text-primary-400">
              Observed evidence ({insight.evidence.length})
            </summary>
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-neutral-600 dark:text-neutral-300">
              {insight.evidence.map((line) => <li key={line}>{line}</li>)}
            </ul>
            <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">{insight.evidenceNote}</p>
          </details>
          <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
            <div className="rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800/60">
              <dt className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-neutral-500"><ClipboardList className="h-3.5 w-3.5" aria-hidden /> Why it matters</dt>
              <dd className="mt-1 text-neutral-700 dark:text-neutral-300">{insight.whyItMatters}</dd>
            </div>
            <div className="rounded-lg bg-primary-50/60 p-3 dark:bg-primary-500/10">
              <dt className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-primary-700 dark:text-primary-300"><Wrench className="h-3.5 w-3.5" aria-hidden /> Suggested action</dt>
              <dd className="mt-1 text-neutral-700 dark:text-neutral-300">{insight.suggestedAction}</dd>
            </div>
          </dl>
        </div>
      </div>
    </article>
  );
}

function Summary({ icon: Icon, label, value, tone }: { icon: typeof Info; label: string; value: string; tone?: 'warning' }) {
  return (
    <div className="card min-w-0">
      <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${tone === 'warning' ? 'bg-warning-50 text-warning-600 dark:bg-warning-500/10 dark:text-warning-400' : 'bg-primary-50 text-primary-600 dark:bg-primary-500/10 dark:text-primary-400'}`}>
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">{label}</p>
      <p className="mt-1 text-2xl font-bold text-neutral-900 dark:text-neutral-100">{value}</p>
    </div>
  );
}

function Check({ label, detail }: { label: string; detail: string }) {
  return (
    <li className="rounded-xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
      <p className="font-semibold text-neutral-800 dark:text-neutral-200">{label}</p>
      <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">{detail}</p>
    </li>
  );
}
