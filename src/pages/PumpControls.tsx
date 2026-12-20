import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Clock3, History, Power, ShieldAlert, XCircle } from 'lucide-react';
import { useStore } from '../store/useStore';
import { formatDateTime } from '../lib/utils';
import {
  assessPumpCommandCapability, readReportedPumpState, REPOSITORY_PUMP_EVIDENCE,
} from '../lib/pumpCommands';

function PumpControls() {
  const nodes = useStore((state) => state.sensorNodes);
  const pumpLogs = useStore((state) => state.pumpLogs);
  const fetchPumpLogs = useStore((state) => state.fetchPumpLogs);
  const configurations = useStore((state) => state.tankConfigurations);
  const reported = nodes.map(readReportedPumpState);
  const capability = assessPumpCommandCapability({
    ...REPOSITORY_PUMP_EVIDENCE,
    nodesWithPumpFeedback: reported.filter((item) => item.state !== null).map((item) => item.nodeId),
  });

  useEffect(() => {
    void fetchPumpLogs();
  }, [fetchPumpLogs]);

  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm font-semibold text-primary-600 dark:text-primary-400">TANKSYNC / HARDWARE</p>
        <h1 className="mt-1 text-2xl font-bold text-neutral-900 dark:text-neutral-100">Pump status</h1>
        <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
          Only device-reported pump fields are shown. TankSync will not issue pump commands until a firmware command/acknowledgement contract and deployed write permissions are verified.
        </p>
      </header>

      <section className="rounded-2xl border border-warning-200 bg-warning-50 p-4 dark:border-warning-500/30 dark:bg-warning-500/10" aria-labelledby="pump-integration">
        <div className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning-700 dark:text-warning-300" />
          <div className="min-w-0 flex-1">
            <h2 id="pump-integration" className="font-semibold text-warning-900 dark:text-warning-200">
              {capability.supported ? 'Pump command integration detected' : 'Pump control requires hardware integration'}
            </h2>
            <p className="mt-1 text-sm text-warning-800 dark:text-warning-300">
              TankSync does not send pump commands and shows no ON/OFF controls, because commands could not be delivered or confirmed.
              All three requirements below must be met before controls can be enabled.
            </p>
            <ul className="mt-3 space-y-2">
              {capability.requirements.map((requirement) => (
                <li key={requirement.id} className="flex items-start gap-2 text-sm">
                  {requirement.met
                    ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success-600" aria-label="Met" />
                    : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-error-600" aria-label="Not met" />}
                  <span>
                    <strong className="text-warning-900 dark:text-warning-200">{requirement.label}:</strong>{' '}
                    <span className="text-warning-800 dark:text-warning-300">{requirement.detail}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="card">
        <h2 className="section-title">Pump fields reported by sensors</h2>
        <p className="section-subtitle">A value is shown only when the latest raw node record contains a pump-status field.</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {nodes.map((node) => {
            const pump = reported.find((item) => item.nodeId === node.id);
            const tank = configurations.find((item) => item.nodeId === node.id);
            const status = pump?.state ?? (pump?.field ? `Unrecognised value: ${JSON.stringify(pump.rawValue)}` : null);
            return (
              <article key={node.id} className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="font-semibold text-neutral-900 dark:text-neutral-100">{node.id}</h3>
                    <p className="truncate text-xs text-neutral-500 dark:text-neutral-400">{tank ? tank.name : 'No tank assigned'}</p>
                  </div>
                  <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${node.status === 'online' ? 'bg-success-50 text-success-700 dark:bg-success-500/10 dark:text-success-300' : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300'}`}>
                    {node.status}
                  </span>
                </div>
                <div className="mt-4 flex items-center gap-3">
                  <Power className="h-5 w-5 text-neutral-500" />
                  <div>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      Device-reported pump state{pump?.field ? ` (${pump.field})` : ''}
                    </p>
                    <p className="font-semibold text-neutral-900 dark:text-neutral-100">{status ?? 'Not reported by this device'}</p>
                    {pump?.state && !pump.current && (
                      <p className="text-xs text-warning-700 dark:text-warning-300">Last known only; node is {node.status}.</p>
                    )}
                  </div>
                </div>
                <p className="mt-3 flex items-start gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                  <Clock3 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>Last reading: {display(node.latest?.timestampRaw)}</span>
                </p>
                {node.error && <p className="mt-3 text-xs text-error-600 dark:text-error-300" role="alert">{node.error}</p>}
              </article>
            );
          })}
        </div>
      </section>

      <section className="card">
        <div className="mb-4 flex items-center gap-2">
          <History className="h-5 w-5 text-primary-600 dark:text-primary-400" />
          <h2 className="section-title">Application pump command records</h2>
        </div>
        <div className="mb-4 flex items-start gap-2 rounded-xl bg-neutral-50 p-3 text-xs text-neutral-600 dark:bg-neutral-800/60 dark:text-neutral-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          These are historical TankSync records, not proof that a physical pump operated.
        </div>
        {pumpLogs.length === 0 ? (
          <p className="py-8 text-center text-sm text-neutral-500 dark:text-neutral-400">No application pump command records are available.</p>
        ) : (
          <div className="space-y-2">
            {pumpLogs.map((log) => (
              <div key={log.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
                <div>
                  <p className="font-medium text-neutral-900 dark:text-neutral-100">{log.name} · {log.pumpStatus} ({log.pumpMode})</p>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">{log.previousStatus ?? 'Unknown'} → {log.pumpStatus} · {log.source} · {log.updatedBy}</p>
                </div>
                <span className="text-xs text-neutral-500 dark:text-neutral-400">{formatDateTime(log.timestamp)}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <Link to="/tanks" className="btn-secondary">Review tank and sensor configuration</Link>
    </div>
  );
}

function display(value: unknown): string {
  return value === null || value === undefined ? 'Sensor data unavailable' : String(value);
}

export default PumpControls;
