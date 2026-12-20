import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, CircleSlash, HeartPulse, HelpCircle, XCircle } from 'lucide-react';
import { useStore } from '../store/useStore';
import { useFirebaseConfig } from '../context/FirebaseContext';
import { useAuth } from '../context/AuthContext';
import { runHealthChecks, summarizeHealth, type HealthCheck, type HealthStatus } from '../lib/systemHealth';

const STATUS: Record<HealthStatus, { label: string; icon: typeof CheckCircle2; badge: string; iconClass: string }> = {
  passed: { label: 'Passed', icon: CheckCircle2, badge: 'badge-success', iconClass: 'text-success-600 dark:text-success-400' },
  warning: { label: 'Warning', icon: AlertTriangle, badge: 'badge-warning', iconClass: 'text-warning-600 dark:text-warning-400' },
  failed: { label: 'Failed', icon: XCircle, badge: 'badge-error', iconClass: 'text-error-600 dark:text-error-400' },
  'not-applicable': { label: 'Not applicable', icon: CircleSlash, badge: 'badge-neutral', iconClass: 'text-neutral-400' },
  'unable-to-verify': { label: 'Unable to verify', icon: HelpCircle, badge: 'badge-neutral', iconClass: 'text-neutral-500 dark:text-neutral-400' },
};
const GROUPS: HealthCheck['group'][] = ['Firebase', 'Sensors', 'Tanks', 'Hardware'];

export default function SystemHealth() {
  const { hasConfig, status } = useFirebaseConfig();
  const { user } = useAuth();
  const nodes = useStore((state) => state.sensorNodes);
  const configurations = useStore((state) => state.tankConfigurations);
  const registeredTankCount = useStore((state) => state.registeredTankCount);
  const tankRegistryError = useStore((state) => state.tankRegistryError);
  const notificationsStatus = useStore((state) => state.notificationsStatus);
  const notificationsError = useStore((state) => state.notificationsError);

  const checks = runHealthChecks({
    hasConfig, connectionStatus: status, signedIn: Boolean(user), nodes, configurations,
    registeredTankCount, tankRegistryError, notificationsStatus, notificationsError,
  });
  const summary = summarizeHealth(checks);

  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm font-semibold text-primary-600 dark:text-primary-400">TANKSYNC / SYSTEM</p>
        <h1 className="mt-1 flex items-center gap-2 text-2xl font-bold text-neutral-900 dark:text-neutral-100">
          <HeartPulse className="h-6 w-6 text-primary-600 dark:text-primary-400" /> System health
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-neutral-500 dark:text-neutral-400">
          Checks run in this browser from the data it has received. “Passed” means the check ran and succeeded here; it does not verify physical hardware.
          For a step-by-step connection test, use <Link to="/firebase-diagnostics" className="font-medium text-primary-600 hover:underline dark:text-primary-400">Firebase diagnostics</Link>.
        </p>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {(Object.keys(STATUS) as HealthStatus[]).map((key) => {
          const { label, icon: Icon, iconClass } = STATUS[key];
          return (
            <div key={key} className="card min-w-0">
              <Icon className={`h-5 w-5 ${iconClass}`} aria-hidden />
              <p className="mt-2 text-2xl font-bold text-neutral-900 dark:text-neutral-100">{summary[key]}</p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">{label}</p>
            </div>
          );
        })}
      </div>

      {GROUPS.map((group) => (
        <section key={group} className="card" aria-labelledby={`health-${group}`}>
          <h2 id={`health-${group}`} className="section-title">{group}</h2>
          <ul className="mt-3 divide-y divide-neutral-100 dark:divide-neutral-800">
            {checks.filter((check) => check.group === group).map((check) => {
              const { label, icon: Icon, badge, iconClass } = STATUS[check.status];
              return (
                <li key={check.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 items-start gap-3">
                    <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${iconClass}`} aria-hidden />
                    <div className="min-w-0">
                      <p className="font-medium text-neutral-900 dark:text-neutral-100">{check.label}</p>
                      <p className="mt-0.5 break-words text-sm text-neutral-600 dark:text-neutral-400">{check.detail}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 pl-8 sm:pl-0">
                    {check.action && check.status !== 'passed' && (
                      <Link to={check.action.to} className="text-sm font-medium text-primary-600 hover:underline dark:text-primary-400">{check.action.label}</Link>
                    )}
                    <span className={badge}>{label}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
