import { useState, memo } from 'react';
import { motion } from 'framer-motion';
import { AlertTriangle, Bell, BellOff, Check, CheckCheck, Loader2, Send, ShieldCheck } from 'lucide-react';
import { useStore } from '../store/useStore';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, cn } from '../lib/utils';
import { deriveCurrentAlerts } from '../lib/tankAlerts';
import {
  alertNotificationKey, countNotifications, filterNotifications, type NotificationFilter,
} from '../lib/alertNotifications';
import type { Notification } from '../types';

const FILTERS: Array<{ id: NotificationFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'active', label: 'Active alerts' },
  { id: 'unacknowledged', label: 'Unacknowledged' },
];

function NotificationsPage() {
  const { user } = useAuth();
  const notifications = useStore((state) => state.notifications);
  const status = useStore((state) => state.notificationsStatus);
  const loadError = useStore((state) => state.notificationsError);
  const syncError = useStore((state) => state.alertSyncError);
  const nodes = useStore((state) => state.sensorNodes);
  const configurations = useStore((state) => state.tankConfigurations);
  const markNotificationRead = useStore((state) => state.markNotificationRead);
  const markAllNotificationsRead = useStore((state) => state.markAllNotificationsRead);
  const acknowledgeNotification = useStore((state) => state.acknowledgeNotification);
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const counts = countNotifications(notifications);
  const filtered = filterNotifications(notifications, filter).slice(0, 300);
  const liveAlerts = deriveCurrentAlerts(nodes, configurations);
  const persistedActive = new Set(
    notifications.filter((item) => item.alert?.status === 'active').map((item) => item.id)
  );
  const unsaved = liveAlerts.filter((alert) => !persistedActive.has(alertNotificationKey(alert.id)));

  const run = async (key: string, action: () => Promise<{ success: boolean; message: string }>) => {
    setBusy(key);
    const result = await action();
    setBusy(null);
    setFeedback({ ok: result.success, text: result.message });
  };

  const filterCount = (id: NotificationFilter) =>
    id === 'all' ? counts.total : id === 'unread' ? counts.unread : id === 'active' ? counts.active : counts.unacknowledged;

  return (
    <div className="space-y-6">
      <div className="card">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-neutral-900 dark:text-neutral-100">Notifications</h3>
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              {counts.active} active alert{counts.active === 1 ? '' : 's'} · {counts.unacknowledged} unacknowledged · {counts.unread} unread of {counts.total}
            </p>
            <p className="mt-1 max-w-2xl text-xs text-neutral-500 dark:text-neutral-400">
              Alerts are derived from sensor timestamps and configured tank thresholds and saved to <code>/notifications</code>.
              A continuing alert keeps one record; when it clears it is marked resolved, and if it returns the same record becomes active again as a new occurrence.
            </p>
          </div>
          {counts.unread > 0 && (
            <button
              onClick={() => void run('all', markAllNotificationsRead)}
              className="btn-success"
              disabled={busy !== null || !user}
            >
              <CheckCheck className="h-4 w-4" /> Mark all read
            </button>
          )}
        </div>

        {!user && <Banner tone="warning">Sign in to load, read and acknowledge notifications.</Banner>}
        {status === 'error' && loadError && <Banner tone="error">{loadError}</Banner>}
        {syncError && <Banner tone="warning">Alert changes could not be saved: {syncError}</Banner>}
        {feedback && <Banner tone={feedback.ok ? 'success' : 'error'}>{feedback.text}</Banner>}

        {unsaved.length > 0 && status === 'ready' && (
          <section className="mb-5 rounded-xl border border-warning-200 bg-warning-50/60 p-3 dark:border-warning-500/30 dark:bg-warning-500/10">
            <p className="text-sm font-semibold text-warning-800 dark:text-warning-300">
              {unsaved.length} current condition{unsaved.length === 1 ? '' : 's'} not yet saved as notifications
            </p>
            <ul className="mt-1 list-disc pl-5 text-xs text-warning-800 dark:text-warning-300">
              {unsaved.map((alert) => <li key={alert.id}>{alert.title}</li>)}
            </ul>
          </section>
        )}

        <div className="mb-5 flex flex-wrap gap-2" role="tablist" aria-label="Notification filter">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={filter === item.id}
              onClick={() => setFilter(item.id)}
              className={cn('btn', filter === item.id ? 'bg-primary-600 text-white' : 'btn-secondary')}
            >
              {item.label} ({filterCount(item.id)})
            </button>
          ))}
        </div>

        {status === 'loading' || (status === 'idle' && user) ? (
          <div className="flex items-center justify-center gap-2 py-16 text-neutral-400">
            <Loader2 className="h-5 w-5 animate-spin" /> Loading notifications…
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-16 text-center text-neutral-400">
            <BellOff className="mx-auto mb-3 h-12 w-12 opacity-40" />
            <p>{!user ? 'Sign in to view notifications.' : status === 'error' ? 'Notifications could not be loaded.' : filter === 'all' ? 'No notifications recorded.' : 'Nothing matches this filter.'}</p>
          </div>
        ) : (
          <div className="space-y-2">
            {filtered.map((n, idx) => (
              <motion.div
                key={n.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.22, ease: 'easeOut', delay: Math.min(idx * 0.03, 0.5) }}
                className={cn(
                  'flex flex-wrap items-start gap-3 rounded-xl border p-4 transition-colors sm:flex-nowrap',
                  n.isRead
                    ? 'border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-800/30'
                    : 'border-primary-200 bg-primary-50/50 dark:border-primary-500/20 dark:bg-primary-500/5'
                )}
              >
                <NotificationIcon notification={n} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">{n.title}</p>
                    {!n.isRead && <span className="h-2 w-2 rounded-full bg-primary-500" aria-label="Unread" />}
                    {n.alert && (
                      <span className={cn('badge', n.alert.status === 'active'
                        ? n.alert.severity === 'error' ? 'badge-error' : 'badge-warning'
                        : 'badge-success')}
                      >
                        {n.alert.status === 'active' ? `Active · ${n.alert.severity}` : 'Resolved'}
                      </span>
                    )}
                    {n.alert && n.alert.occurrence > 1 && <span className="badge badge-info">Occurrence {n.alert.occurrence}</span>}
                  </div>
                  <p className="mt-0.5 text-sm text-neutral-600 dark:text-neutral-400">{n.message}</p>
                  {n.alert ? <AlertMeta notification={n} /> : (
                    <>
                      {(n.previousValue || n.newValue) && (
                        <div className="mt-1 flex gap-3 text-xs text-neutral-500 dark:text-neutral-400">
                          {n.previousValue && <span>Previous: {n.previousValue}</span>}
                          {n.newValue && <span>Current: {n.newValue}</span>}
                          {n.updatedBy && <span>By: {n.updatedBy}</span>}
                        </div>
                      )}
                      <p className="mt-1 text-xs text-neutral-400 dark:text-neutral-500">{formatDateTime(n.timestamp)}</p>
                    </>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  {!n.isRead && (
                    <button
                      className="btn-secondary"
                      disabled={busy !== null || !user}
                      onClick={() => void run(n.id, () => markNotificationRead(n.id))}
                    >
                      <Check className="h-4 w-4" /> Mark read
                    </button>
                  )}
                  {n.alert && !n.alert.acknowledged && (
                    <button
                      className="btn-secondary"
                      disabled={busy !== null || !user}
                      onClick={() => void run(`ack:${n.id}`, () => acknowledgeNotification(n.id))}
                    >
                      <ShieldCheck className="h-4 w-4" /> {busy === `ack:${n.id}` ? 'Saving…' : 'Acknowledge'}
                    </button>
                  )}
                </div>
              </motion.div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function AlertMeta({ notification }: { notification: Notification }) {
  const alert = notification.alert!;
  const subject = alert.tankId
    ? `Tank ${notification.name || alert.tankId}${alert.nodeId ? ` · ${alert.nodeId}` : ''}`
    : alert.nodeId ? `Sensor ${alert.nodeId}` : null;
  return (
    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-neutral-500 dark:text-neutral-400">
      {subject && <span>{subject}</span>}
      <span>Detected {formatDateTime(alert.firstDetectedAt)}</span>
      {alert.readingTimestamp !== null && <span>Reading time {formatDateTime(alert.readingTimestamp)}</span>}
      {alert.resolvedAt !== null && alert.status === 'resolved' && <span>Resolved {formatDateTime(alert.resolvedAt)}</span>}
      {alert.acknowledged && (
        <span>
          Acknowledged{alert.acknowledgedBy ? ` by ${alert.acknowledgedBy}` : ''}
          {alert.acknowledgedAt !== null ? ` · ${formatDateTime(alert.acknowledgedAt)}` : ''}
        </span>
      )}
    </div>
  );
}

function NotificationIcon({ notification }: { notification: Notification }) {
  const alert = notification.alert;
  const tone = alert
    ? alert.status === 'resolved'
      ? 'bg-success-100 text-success-600 dark:bg-success-500/20 dark:text-success-400'
      : alert.severity === 'error'
        ? 'bg-error-100 text-error-600 dark:bg-error-500/20 dark:text-error-400'
        : 'bg-warning-100 text-warning-600 dark:bg-warning-500/20 dark:text-warning-400'
    : notification.source === 'Admin'
      ? 'bg-primary-100 text-primary-600 dark:bg-primary-500/20 dark:text-primary-400'
      : 'bg-accent-100 text-accent-600 dark:bg-accent-500/20 dark:text-accent-400';
  const Icon = alert ? AlertTriangle : notification.source === 'Firebase' ? Send : Bell;
  return (
    <div className={cn('flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl', tone)}>
      <Icon className="h-5 w-5" />
    </div>
  );
}

function Banner({ tone, children }: { tone: 'error' | 'warning' | 'success'; children: React.ReactNode }) {
  const styles = {
    error: 'bg-error-50 text-error-700 dark:bg-error-500/10 dark:text-error-300',
    warning: 'bg-warning-50 text-warning-800 dark:bg-warning-500/10 dark:text-warning-300',
    success: 'bg-success-50 text-success-700 dark:bg-success-500/10 dark:text-success-300',
  };
  return <div className={cn('mb-4 rounded-xl p-3 text-sm', styles[tone])} role={tone === 'success' ? 'status' : 'alert'}>{children}</div>;
}

export default memo(NotificationsPage);
