import { useEffect, useState, memo } from 'react';
import { Activity, Loader2, Phone, RefreshCw, Search, User, UserX } from 'lucide-react';
import { useStore } from '../store/useStore';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, cn } from '../lib/utils';
import {
  auditTankKey, auditTankLabel, describeActor, fieldDiffs, filterAuditLogs, type AuditFilters,
} from '../lib/auditLogs';

const EMPTY_FILTERS: AuditFilters = { user: '', source: 'all', action: 'all', tank: 'all', from: '', to: '' };

function actionBadge(action: string): string {
  if (action.endsWith('DELETE')) return 'badge-error';
  if (action.endsWith('CREATE')) return 'badge-success';
  return 'badge-info';
}

function AuditLogs() {
  const { user } = useAuth();
  const auditLogs = useStore((state) => state.auditLogs);
  const status = useStore((state) => state.auditLogsStatus);
  const error = useStore((state) => state.auditLogsError);
  const fetchAuditLogs = useStore((state) => state.fetchAuditLogs);
  const [filters, setFilters] = useState<AuditFilters>(EMPTY_FILTERS);

  useEffect(() => {
    if (user) void fetchAuditLogs();
  }, [fetchAuditLogs, user]);

  const setFilter = <K extends keyof AuditFilters>(key: K, value: AuditFilters[K]) =>
    setFilters((current) => ({ ...current, [key]: value }));

  const filtered = filterAuditLogs(auditLogs, filters);
  const tanks = Array.from(
    new Map(auditLogs.filter((log) => auditTankKey(log)).map((log) => [auditTankKey(log), auditTankLabel(log)])).entries()
  ).sort((a, b) => a[1].localeCompare(b[1]));
  const actions = Array.from(new Set(auditLogs.map((log) => log.action))).sort();
  const filtersActive = JSON.stringify(filters) !== JSON.stringify(EMPTY_FILTERS);

  return (
    <div className="space-y-6">
      <div className="card">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-neutral-900 dark:text-neutral-100">Audit Logs</h3>
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              {filtered.length} of {auditLogs.length} recorded entries shown · read from <code>/auditLogs</code>
            </p>
          </div>
          <div className="flex gap-2">
            {filtersActive && <button className="btn-secondary" onClick={() => setFilters(EMPTY_FILTERS)}>Clear filters</button>}
            <button className="btn-secondary" onClick={() => void fetchAuditLogs()} disabled={!user || status === 'loading'}>
              <RefreshCw className={cn('h-4 w-4', status === 'loading' && 'animate-spin')} /> Refresh
            </button>
          </div>
        </div>

        {!user && <div className="mb-4 rounded-xl bg-warning-50 p-3 text-sm text-warning-800 dark:bg-warning-500/10 dark:text-warning-300" role="alert">Sign in to view audit logs.</div>}
        {status === 'error' && error && <div className="mb-4 rounded-xl bg-error-50 p-3 text-sm text-error-700 dark:bg-error-500/10 dark:text-error-300" role="alert">{error}</div>}

        <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label>
            <span className="label">Search user</span>
            <span className="relative block">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
              <input className="input pl-9" value={filters.user} onChange={(event) => setFilter('user', event.target.value)} placeholder="Email, name or uid…" />
            </span>
          </label>
          <label>
            <span className="label">Source</span>
            <select className="input" value={filters.source} onChange={(event) => setFilter('source', event.target.value)}>
              <option value="all">All sources</option>
              <option value="Admin">Admin</option>
              <option value="API">API</option>
              <option value="Firebase">Firebase</option>
            </select>
          </label>
          <label>
            <span className="label">Action</span>
            <select className="input" value={filters.action} onChange={(event) => setFilter('action', event.target.value)}>
              <option value="all">All actions</option>
              {actions.map((action) => <option key={action} value={action}>{action}</option>)}
            </select>
          </label>
          <label>
            <span className="label">Tank</span>
            <select className="input" value={filters.tank} onChange={(event) => setFilter('tank', event.target.value)}>
              <option value="all">All tanks</option>
              {tanks.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label>
            <span className="label">From</span>
            <input className="input" type="date" value={filters.from} onChange={(event) => setFilter('from', event.target.value)} />
          </label>
          <label>
            <span className="label">To</span>
            <input className="input" type="date" value={filters.to} onChange={(event) => setFilter('to', event.target.value)} />
          </label>
        </div>

        {status === 'loading' && auditLogs.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-neutral-400"><Loader2 className="h-5 w-5 animate-spin" /> Loading audit logs…</div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center text-neutral-400">
            <Activity className="mx-auto mb-3 h-12 w-12 opacity-40" />
            <p>{auditLogs.length === 0 ? (status === 'error' ? 'Audit logs could not be loaded.' : 'No audit entries have been recorded.') : 'No entries match these filters.'}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-neutral-50 dark:bg-neutral-800/50">
                <tr>
                  {['Date / Time', 'Actor', 'Source', 'Action', 'Tank', 'Changes'].map((h) => (
                    <th key={h} className="px-3 py-3 text-left font-semibold text-neutral-700 dark:text-neutral-300">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((log) => {
                  const actor = describeActor(log);
                  const diffs = fieldDiffs(log);
                  return (
                    <tr key={log.id} className="border-t border-neutral-100 align-top hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-800/30">
                      <td className="whitespace-nowrap px-3 py-2.5 text-neutral-600 dark:text-neutral-400">{formatDateTime(log.timestamp)}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          {actor.known
                            ? <User className="h-3.5 w-3.5 text-neutral-400" />
                            : <UserX className="h-3.5 w-3.5 text-warning-500" />}
                          <span className={cn(actor.known ? 'font-medium text-neutral-700 dark:text-neutral-300' : 'italic text-neutral-500 dark:text-neutral-400')}>
                            {actor.label}
                          </span>
                        </div>
                        {log.phoneNumber && (
                          <div className="mt-0.5 flex items-center gap-1 text-xs text-neutral-400">
                            <Phone className="h-3 w-3" /> {log.phoneNumber}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={cn('badge',
                          log.source === 'Admin' ? 'badge-info' :
                          log.source === 'API' ? 'badge-success' :
                          'bg-accent-50 text-accent-700 dark:bg-accent-500/10 dark:text-accent-400'
                        )}>{log.source}</span>
                      </td>
                      <td className="px-3 py-2.5"><span className={cn('badge', actionBadge(log.action))}>{log.action}</span></td>
                      <td className="px-3 py-2.5 text-neutral-700 dark:text-neutral-300">
                        {auditTankLabel(log)}
                        {(log.property || log.nodeId) && (
                          <div className="text-xs text-neutral-500 dark:text-neutral-400">{[log.property, log.nodeId].filter(Boolean).join(' · ')}</div>
                        )}
                      </td>
                      <td className="max-w-md px-3 py-2.5 text-xs text-neutral-500 dark:text-neutral-400">
                        {diffs.length > 0 ? (
                          <details>
                            <summary className="cursor-pointer">{diffs.length} field{diffs.length === 1 ? '' : 's'}: {diffs.map((d) => d.field).join(', ')}</summary>
                            <ul className="mt-1 space-y-0.5">
                              {diffs.map((d) => (
                                <li key={d.field} className="break-all"><code>{d.field}</code>: {d.before} → {d.after}</li>
                              ))}
                            </ul>
                          </details>
                        ) : (log.remarks ?? '—')}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(AuditLogs);
