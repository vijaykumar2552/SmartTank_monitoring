import { describe, expect, it } from 'vitest';
import {
  acknowledgePatch, alertNotificationKey, countNotifications, filterNotifications, nextAlertRecord,
  parseNotificationCollection, parseNotificationRecord, parseStoredAlertRecord, planAlertWrites,
  readPatch, toStoredAlertRecord, type AlertContext, type StoredAlertRecord,
} from './alertNotifications';
import { describeFirebaseFailure } from './firebaseReadErrors';
import type { TankSyncAlert } from './tankAlerts';
import type { SensorNode, TankConfiguration } from '../types';

const T0 = 1_700_000_000_000;
const ctx = (now: number, evaluable = true): AlertContext => ({ now, name: 'Tank A', property: 'Site', evaluable });

function alert(overrides: Partial<TankSyncAlert> = {}): TankSyncAlert {
  return {
    id: 'tank:t1:low-water', severity: 'warning', title: 'Low water: Tank A',
    message: 'Calculated level is 11.0%', source: 'tank', timestamp: T0 - 1000,
    type: 'low-water', nodeId: 'Node1', tankId: 't1', ...overrides,
  };
}

/** Simulates Firebase: write then read back through the parser. */
function roundTrip(record: StoredAlertRecord): StoredAlertRecord {
  return parseStoredAlertRecord(JSON.parse(JSON.stringify(record)))!;
}

function node(id: string, status: SensorNode['status']): SensorNode {
  return { id, path: `/${id}`, status, latest: null, history: [], error: null };
}

const tank = { id: 't1', name: 'Tank A', property: 'Site', nodeId: 'Node1' } as TankConfiguration;

describe('alert notification creation and deduplication', () => {
  it('creates an unread, unacknowledged first occurrence', () => {
    const created = nextAlertRecord(null, alert(), ctx(T0))!;
    expect(created).toMatchObject({
      kind: 'alert', alertId: 'tank:t1:low-water', status: 'active', occurrence: 1,
      isRead: false, acknowledged: false, firstDetectedAt: T0, tankId: 't1', nodeId: 'Node1', alertType: 'low-water',
    });
  });

  it('does not write again while the same alert stays active (refreshes)', () => {
    const stored = roundTrip(nextAlertRecord(null, alert(), ctx(T0))!);
    expect(nextAlertRecord(stored, alert(), ctx(T0 + 60_000))).toBeNull();
    expect(nextAlertRecord(stored, alert(), ctx(T0 + 3_600_000))).toBeNull();
  });

  it('plans no writes once stored state matches current alerts', () => {
    const stored = roundTrip(nextAlertRecord(null, alert(), ctx(T0))!);
    const nodes = [node('Node1', 'online')];
    expect(planAlertWrites([alert()], [], nodes, [tank], true, T0)).toHaveLength(1);
    expect(planAlertWrites([alert()], [stored], nodes, [tank], true, T0 + 5000)).toEqual([]);
  });

  it('updates message for a newer reading but keeps read and acknowledgement state', () => {
    const stored = roundTrip({ ...nextAlertRecord(null, alert(), ctx(T0))!, isRead: true, acknowledged: true, acknowledgedBy: 'ops@x' });
    const next = nextAlertRecord(stored, alert({ message: 'Calculated level is 9.0%', timestamp: T0 + 500 }), ctx(T0 + 1000))!;
    expect(next.message).toBe('Calculated level is 9.0%');
    expect(next.occurrence).toBe(1);
    expect(next.isRead).toBe(true);
    expect(next.acknowledged).toBe(true);
    expect(next.firstDetectedAt).toBe(T0);
  });

  it('updates when severity changes', () => {
    const stored = roundTrip(nextAlertRecord(null, alert(), ctx(T0))!);
    expect(nextAlertRecord(stored, alert({ severity: 'error' }), ctx(T0 + 1))?.severity).toBe('error');
  });

  it('uses Firebase-safe keys', () => {
    expect(alertNotificationKey('tank:a.b#c:low-water')).toBe('alert:tank:a_b_c:low-water');
    expect(alertNotificationKey('node:Node1:offline')).toBe('alert:node:Node1:offline');
  });
});

describe('resolution and recurrence', () => {
  const active = roundTrip(nextAlertRecord(null, alert(), ctx(T0))!);

  it('resolves an active alert that is no longer present', () => {
    const resolved = nextAlertRecord(active, null, ctx(T0 + 10_000))!;
    expect(resolved.status).toBe('resolved');
    expect(resolved.resolvedAt).toBe(T0 + 10_000);
    expect(nextAlertRecord(roundTrip(resolved), null, ctx(T0 + 20_000))).toBeNull();
  });

  it('does not resolve when the condition cannot be evaluated', () => {
    expect(nextAlertRecord(active, null, ctx(T0 + 10_000, false))).toBeNull();
  });

  it('reuses the same record for a recurrence and resets read/acknowledged', () => {
    const acked = roundTrip({ ...active, isRead: true, acknowledged: true, acknowledgedBy: 'ops@x', acknowledgedAt: T0 + 1 });
    const resolved = roundTrip(nextAlertRecord(acked, null, ctx(T0 + 10_000))!);
    const recurred = nextAlertRecord(resolved, alert(), ctx(T0 + 20_000))!;
    expect(recurred).toMatchObject({
      status: 'active', occurrence: 2, isRead: false, acknowledged: false, acknowledgedBy: null,
      firstDetectedAt: T0 + 20_000, resolvedAt: null,
    });
    expect(alertNotificationKey(recurred.alertId)).toBe(alertNotificationKey(active.alertId));
  });

  it('keeps tank alerts active while their node is offline (level unknown)', () => {
    expect(planAlertWrites([], [active], [node('Node1', 'offline')], [tank], true, T0)).toEqual([]);
  });

  it('keeps tank alerts active when tank configurations cannot be read', () => {
    expect(planAlertWrites([], [active], [node('Node1', 'online')], [], false, T0)).toEqual([]);
  });

  it('resolves tank alerts when the node is online and the condition cleared', () => {
    const writes = planAlertWrites([], [active], [node('Node1', 'online')], [tank], true, T0);
    expect(writes).toHaveLength(1);
    expect(writes[0].alert).toBeNull();
  });

  it('resolves alerts for a tank whose configuration was deleted', () => {
    expect(planAlertWrites([], [active], [node('Node1', 'offline')], [], true, T0)).toHaveLength(1);
  });

  it('resolves sensor alerts once the node recovers', () => {
    const offline = roundTrip(nextAlertRecord(null, alert({ id: 'node:Node1:offline', source: 'sensor', tankId: null, type: 'offline' }), ctx(T0))!);
    expect(planAlertWrites([], [offline], [node('Node1', 'online')], [], true, T0)).toHaveLength(1);
  });
});

describe('read and acknowledgement', () => {
  it('read patch records who and when', () => {
    expect(readPatch(T0, 'ops@x')).toEqual({ isRead: true, readAt: T0, readBy: 'ops@x' });
  });

  it('acknowledging also marks unread notifications read', () => {
    expect(acknowledgePatch(T0, 'ops@x', false)).toMatchObject({ acknowledged: true, acknowledgedBy: 'ops@x', isRead: true });
    expect(acknowledgePatch(T0, 'ops@x', true)).not.toHaveProperty('isRead');
  });

  it('acknowledged state survives a Firebase round trip', () => {
    const record = { ...nextAlertRecord(null, alert(), ctx(T0))!, ...acknowledgePatch(T0 + 5, 'ops@x', false) } as StoredAlertRecord;
    const parsed = parseNotificationRecord('k', JSON.parse(JSON.stringify(record)))!;
    expect(parsed.isRead).toBe(true);
    expect(parsed.alert?.acknowledged).toBe(true);
    expect(parsed.alert?.acknowledgedBy).toBe('ops@x');
    expect(toStoredAlertRecord(parsed)?.acknowledged).toBe(true);
  });
});

describe('parsing, filtering and counts', () => {
  const stored = nextAlertRecord(null, alert(), ctx(T0))!;
  const collection = parseNotificationCollection({
    'alert:tank:t1:low-water': JSON.parse(JSON.stringify(stored)),
    legacy1: { title: 'Level updated', message: 'm', timestamp: T0 - 10, isRead: true, source: 'Admin' },
    legacyMissing: { timestamp: T0 - 20 },
    broken: { kind: 'alert', alertId: 'x' },
    noTimestamp: { title: 'x' },
    notObject: 'text',
  });

  it('keeps valid records, tolerates missing optional fields, drops malformed ones', () => {
    expect(collection.map((item) => item.id)).toEqual(['alert:tank:t1:low-water', 'legacy1', 'legacyMissing']);
    const missing = collection.find((item) => item.id === 'legacyMissing')!;
    expect(missing).toMatchObject({ title: 'Notification', message: '', isRead: false, type: 'info', source: 'Firebase' });
  });

  it('filters and counts', () => {
    expect(filterNotifications(collection, 'unread').map((n) => n.id)).toEqual(['alert:tank:t1:low-water', 'legacyMissing']);
    expect(filterNotifications(collection, 'active').map((n) => n.id)).toEqual(['alert:tank:t1:low-water']);
    expect(filterNotifications(collection, 'unacknowledged')).toHaveLength(1);
    expect(filterNotifications(collection, 'all')).toHaveLength(3);
    expect(countNotifications(collection)).toEqual({ total: 3, unread: 2, active: 1, unacknowledged: 1 });
  });
});

describe('Firebase error handling', () => {
  it('classifies permission, authentication and connection failures', () => {
    const denied = Object.assign(new Error('PERMISSION_DENIED: Permission denied'), { code: 'PERMISSION_DENIED' });
    expect(describeFirebaseFailure(denied, true, '/notifications', 'write')).toMatchObject({ kind: 'permission-denied' });
    expect(describeFirebaseFailure(denied, true, '/notifications', 'write').message).toMatch(/denied write access at \/notifications/);
    expect(describeFirebaseFailure(denied, false, '/auditLogs').kind).toBe('authentication-required');
    expect(describeFirebaseFailure(new Error('network down'), true, '/auditLogs').message).toMatch(/network down/);
  });
});
