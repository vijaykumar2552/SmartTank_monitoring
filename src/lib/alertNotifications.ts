import type {
  AlertNotificationState, Notification, NotificationType, SensorNode, TankConfiguration, UpdateSource,
} from '../types';
import type { TankSyncAlert } from './tankAlerts';

/**
 * Alert notification lifecycle
 * ============================
 * Each stable alert id (e.g. `node:Node1:offline`, `tank:t1:low-water`) maps to ONE
 * record at /notifications/{alertNotificationKey(id)}.
 *
 *   not stored      + alert active  → create, occurrence 1, unread, unacknowledged
 *   active          + alert active  → no write, unless severity/title changed or a newer
 *                                     sensor reading changed the message (read/ack kept)
 *   active          + alert absent  → resolved (only if the condition could be evaluated)
 *   resolved        + alert absent  → no write
 *   resolved        + alert active  → recurrence: same record, occurrence + 1,
 *                                     unread and unacknowledged again
 *
 * Because the key is the alert id, a continuously active alert never produces a
 * second record no matter how often the page refreshes.
 */

export const ALERT_RECORD_KIND = 'alert';

const FORBIDDEN_KEY_CHARACTERS = /[.#$[\]/]/g;

export function alertNotificationKey(alertId: string): string {
  return `alert:${alertId}`.replace(FORBIDDEN_KEY_CHARACTERS, '_');
}

/** Shape written to Firebase for an alert notification. */
export interface StoredAlertRecord extends AlertNotificationState {
  kind: typeof ALERT_RECORD_KIND;
  title: string;
  message: string;
  name: string;
  property: string;
  type: NotificationType;
  source: UpdateSource;
  updatedBy: string;
  isRead: boolean;
  /** Sort key: start of the current occurrence, or resolution time once resolved. */
  timestamp: number;
}

export interface AlertContext {
  now: number;
  /** Tank name/property for display; empty for sensor-level alerts. */
  name: string;
  property: string;
  /**
   * Whether the absence of the alert can be trusted as "resolved". False, for example,
   * for a tank threshold alert while its node is offline (the level is unknown).
   */
  evaluable: boolean;
}

function newOccurrence(alert: TankSyncAlert, context: AlertContext, occurrence: number): StoredAlertRecord {
  return {
    kind: ALERT_RECORD_KIND,
    alertId: alert.id,
    alertType: alert.type,
    alertSource: alert.source,
    nodeId: alert.nodeId,
    tankId: alert.tankId,
    severity: alert.severity,
    status: 'active',
    occurrence,
    firstDetectedAt: context.now,
    lastChangedAt: context.now,
    resolvedAt: null,
    readingTimestamp: alert.timestamp,
    acknowledged: false,
    acknowledgedAt: null,
    acknowledgedBy: null,
    readAt: null,
    readBy: null,
    title: alert.title,
    message: alert.message,
    name: context.name,
    property: context.property,
    type: alert.severity,
    source: 'Firebase',
    updatedBy: 'TankSync monitor',
    isRead: false,
    timestamp: context.now,
  };
}

/**
 * Pure lifecycle step. Returns the record to write, or null when no write is needed.
 */
export function nextAlertRecord(
  existing: StoredAlertRecord | null,
  alert: TankSyncAlert | null,
  context: AlertContext
): StoredAlertRecord | null {
  if (alert) {
    if (!existing) return newOccurrence(alert, context, 1);
    if (existing.status === 'resolved') return newOccurrence(alert, context, existing.occurrence + 1);
    const severityChanged = existing.severity !== alert.severity || existing.title !== alert.title;
    const newerReading = alert.timestamp !== existing.readingTimestamp && existing.message !== alert.message;
    if (!severityChanged && !newerReading) return null;
    return {
      ...existing,
      severity: alert.severity,
      type: alert.severity,
      title: alert.title,
      message: alert.message,
      readingTimestamp: alert.timestamp,
      lastChangedAt: context.now,
    };
  }
  if (!existing || existing.status === 'resolved' || !context.evaluable) return null;
  return {
    ...existing,
    status: 'resolved',
    resolvedAt: context.now,
    lastChangedAt: context.now,
    timestamp: context.now,
  };
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function nullableStr(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parses a stored alert record; null if the value is not a valid alert record. */
export function parseStoredAlertRecord(value: unknown): StoredAlertRecord | null {
  if (!isRecord(value) || value.kind !== ALERT_RECORD_KIND) return null;
  const alertId = str(value.alertId);
  const severity = value.severity === 'error' || value.severity === 'warning' ? value.severity : null;
  const status = value.status === 'active' || value.status === 'resolved' ? value.status : null;
  const alertSource = value.alertSource === 'sensor' || value.alertSource === 'tank' ? value.alertSource : null;
  const firstDetectedAt = num(value.firstDetectedAt);
  if (!alertId || !severity || !status || !alertSource || firstDetectedAt === null) return null;
  const occurrence = num(value.occurrence);
  return {
    kind: ALERT_RECORD_KIND,
    alertId,
    alertType: str(value.alertType, 'unknown'),
    alertSource,
    nodeId: nullableStr(value.nodeId),
    tankId: nullableStr(value.tankId),
    severity,
    status,
    occurrence: occurrence !== null && occurrence >= 1 ? Math.floor(occurrence) : 1,
    firstDetectedAt,
    lastChangedAt: num(value.lastChangedAt) ?? firstDetectedAt,
    resolvedAt: num(value.resolvedAt),
    readingTimestamp: num(value.readingTimestamp),
    acknowledged: value.acknowledged === true,
    acknowledgedAt: num(value.acknowledgedAt),
    acknowledgedBy: nullableStr(value.acknowledgedBy),
    readAt: num(value.readAt),
    readBy: nullableStr(value.readBy),
    title: str(value.title, alertId),
    message: str(value.message),
    name: str(value.name),
    property: str(value.property),
    type: severity,
    source: 'Firebase',
    updatedBy: str(value.updatedBy, 'TankSync monitor'),
    isRead: value.isRead === true,
    timestamp: num(value.timestamp) ?? firstDetectedAt,
  };
}

const NOTIFICATION_TYPES: NotificationType[] = ['info', 'warning', 'error', 'success'];
const UPDATE_SOURCES: UpdateSource[] = ['Admin', 'API', 'Firebase'];

/** Parses any /notifications child (alert lifecycle or legacy record) safely. */
export function parseNotificationRecord(id: string, value: unknown): Notification | null {
  if (!isRecord(value)) return null;
  const alert = parseStoredAlertRecord(value);
  if (alert) {
    const { kind: _kind, title, message, name, property, type, source, updatedBy, isRead, timestamp, ...state } = alert;
    return {
      id, alert: state, title, message, name, property, type, source, updatedBy, isRead, timestamp,
      previousValue: null, newValue: null,
    };
  }
  if (value.kind === ALERT_RECORD_KIND) return null; // malformed alert record
  const timestamp = num(value.timestamp);
  if (timestamp === null) return null;
  return {
    id,
    name: str(value.name),
    property: str(value.property),
    title: str(value.title, 'Notification'),
    message: str(value.message),
    previousValue: nullableStr(value.previousValue),
    newValue: nullableStr(value.newValue),
    source: UPDATE_SOURCES.includes(value.source as UpdateSource) ? value.source as UpdateSource : 'Firebase',
    updatedBy: str(value.updatedBy),
    isRead: value.isRead === true,
    type: NOTIFICATION_TYPES.includes(value.type as NotificationType) ? value.type as NotificationType : 'info',
    timestamp,
  };
}

export function parseNotificationCollection(value: unknown): Notification[] {
  if (!isRecord(value)) return [];
  return Object.entries(value)
    .flatMap(([id, entry]) => {
      const parsed = parseNotificationRecord(id, entry);
      return parsed ? [parsed] : [];
    })
    .sort((a, b) => b.timestamp - a.timestamp);
}

/** Reconstructs the stored shape from a parsed notification (for lifecycle comparison). */
export function toStoredAlertRecord(notification: Notification): StoredAlertRecord | null {
  if (!notification.alert) return null;
  return {
    ...notification.alert,
    kind: ALERT_RECORD_KIND,
    title: notification.title,
    message: notification.message,
    name: notification.name,
    property: notification.property,
    type: notification.alert.severity,
    source: notification.source,
    updatedBy: notification.updatedBy,
    isRead: notification.isRead,
    timestamp: notification.timestamp,
  };
}

/** Patch applied when a user reads a notification. */
export function readPatch(now: number, actor: string): Record<string, unknown> {
  return { isRead: true, readAt: now, readBy: actor };
}

/** Patch applied when a user acknowledges an alert (also marks it read). */
export function acknowledgePatch(now: number, actor: string, alreadyRead: boolean): Record<string, unknown> {
  return {
    acknowledged: true,
    acknowledgedAt: now,
    acknowledgedBy: actor,
    ...(alreadyRead ? {} : readPatch(now, actor)),
  };
}

export type NotificationFilter = 'all' | 'unread' | 'active' | 'unacknowledged';

export function filterNotifications(notifications: Notification[], filter: NotificationFilter): Notification[] {
  switch (filter) {
    case 'unread': return notifications.filter((item) => !item.isRead);
    case 'active': return notifications.filter((item) => item.alert?.status === 'active');
    case 'unacknowledged': return notifications.filter((item) => item.alert?.status === 'active' && !item.alert.acknowledged);
    default: return notifications;
  }
}

export function countNotifications(notifications: Notification[]) {
  return {
    total: notifications.length,
    unread: notifications.filter((item) => !item.isRead).length,
    active: notifications.filter((item) => item.alert?.status === 'active').length,
    unacknowledged: notifications.filter((item) => item.alert?.status === 'active' && !item.alert.acknowledged).length,
  };
}

export interface PlannedAlertWrite {
  key: string;
  alert: TankSyncAlert | null;
  context: AlertContext;
}

/**
 * Pure planning step: compares current alerts with stored records and returns only the
 * records whose lifecycle state must change. Exported for tests.
 */
export function planAlertWrites(
  alerts: TankSyncAlert[],
  stored: StoredAlertRecord[],
  nodes: SensorNode[],
  configurations: TankConfiguration[],
  configurationsReadable: boolean,
  now: number
): PlannedAlertWrite[] {
  const storedByKey = new Map(stored.map((record) => [alertNotificationKey(record.alertId), record]));
  const activeKeys = new Set<string>();
  const writes: PlannedAlertWrite[] = [];

  const contextFor = (source: 'sensor' | 'tank', nodeId: string | null, tankId: string | null): AlertContext => {
    const configuration = tankId ? configurations.find((item) => item.id === tankId) : undefined;
    let evaluable = true;
    if (source === 'tank') {
      if (!configurationsReadable) evaluable = false;
      else if (configuration) {
        evaluable = nodes.find((node) => node.id === configuration.nodeId)?.status === 'online';
      }
    }
    return {
      now,
      name: configuration?.name ?? nodeId ?? '',
      property: configuration?.property ?? '',
      evaluable,
    };
  };

  alerts.forEach((alert) => {
    const key = alertNotificationKey(alert.id);
    activeKeys.add(key);
    const context = contextFor(alert.source, alert.nodeId, alert.tankId);
    if (nextAlertRecord(storedByKey.get(key) ?? null, alert, context)) writes.push({ key, alert, context });
  });

  storedByKey.forEach((record, key) => {
    if (activeKeys.has(key)) return;
    const context = contextFor(record.alertSource, record.nodeId, record.tankId);
    if (nextAlertRecord(record, null, context)) writes.push({ key, alert: null, context });
  });
  return writes;
}

export interface ActiveAlertSummary {
  active: number;
  unacknowledged: number | null;
  unread: number | null;
  /** 'stored' = from persisted notification state; 'live' = derived now because stored state is unavailable. */
  source: 'stored' | 'live';
}

/**
 * Single source for "active alerts" counts shown in the sidebar and dashboard. Uses the
 * persisted notification state (same numbers as the Notifications page) once loaded,
 * and falls back to the live-derived count only while that state is unavailable.
 */
export function summarizeActiveAlerts(
  notifications: Notification[],
  notificationsStatus: 'idle' | 'loading' | 'ready' | 'error',
  liveAlertCount: number
): ActiveAlertSummary {
  if (notificationsStatus !== 'ready') {
    return { active: liveAlertCount, unacknowledged: null, unread: null, source: 'live' };
  }
  const counts = countNotifications(notifications);
  return { active: counts.active, unacknowledged: counts.unacknowledged, unread: counts.unread, source: 'stored' };
}
