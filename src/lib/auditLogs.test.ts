import { describe, expect, it } from 'vitest';
import {
  auditTankKey, auditTankLabel, changedFields, describeActor, fieldDiffs, filterAuditLogs,
  parseAuditLog, parseAuditLogCollection, type AuditFilters,
} from './auditLogs';

const T = new Date('2026-03-10T10:00:00').getTime();
const ALL: AuditFilters = { user: '', source: 'all', action: 'all', tank: 'all', from: '', to: '' };

const configUpdate = {
  action: 'CONFIGURATION_UPDATE', timestamp: T, name: 'Tank A', property: 'Site', userName: 'ops@example.com',
  actorUid: 'uid-1', tankId: 't1', nodeId: 'Node1', source: 'Admin', field: 'emptyReference, name',
  oldValue: { name: 'Old', emptyReference: 200 }, newValue: { name: 'Tank A', emptyReference: 195 },
  remarks: 'configuration update for tank t1 (Node1)',
};
const legacy = { action: 'UPDATE', timestamp: T - 86_400_000 * 5, name: 'Legacy tank', property: 'P', userName: 'Admin', source: 'Admin',
  oldValue: { waterLevel: 10, lastUpdated: 1 }, newValue: { waterLevel: 20, lastUpdated: 2 } };
const minimal = { action: 'CONFIGURATION_DELETE', timestamp: T + 1000 };

const logs = parseAuditLogCollection({
  a: configUpdate, b: legacy, c: minimal,
  noAction: { timestamp: T }, noTimestamp: { action: 'X' }, junk: 5,
});

describe('audit log parsing', () => {
  it('keeps only records with timestamp and action, newest first', () => {
    expect(logs.map((log) => log.id)).toEqual(['c', 'a', 'b']);
  });

  it('handles missing optional fields safely', () => {
    const log = logs.find((item) => item.id === 'c')!;
    expect(log).toMatchObject({ name: '', property: '', userName: '', tankId: null, oldValue: null, newValue: null, source: 'Firebase' });
    expect(auditTankLabel(log)).toBe('—');
    expect(changedFields(log)).toEqual([]);
  });

  it('never surfaces API keys', () => {
    expect(parseAuditLog('x', { ...configUpdate, apiKey: 'secret' })?.apiKey).toBeNull();
  });
});

describe('actor display', () => {
  it('shows a recorded user', () => {
    expect(describeActor(logs.find((l) => l.id === 'a')!)).toEqual({ known: true, label: 'ops@example.com' });
  });

  it('distinguishes placeholder or missing actors from named users', () => {
    expect(describeActor(logs.find((l) => l.id === 'b')!)).toEqual({ known: false, label: 'Not recorded (logged as "Admin")' });
    expect(describeActor(logs.find((l) => l.id === 'c')!)).toEqual({ known: false, label: 'Not recorded' });
    expect(describeActor(parseAuditLog('u', { ...minimal, actorUid: 'uid-9' })!)).toEqual({ known: true, label: 'uid uid-9' });
  });
});

describe('changed fields', () => {
  it('uses the recorded field list for configuration events', () => {
    expect(fieldDiffs(logs.find((l) => l.id === 'a')!)).toEqual([
      { field: 'emptyReference', before: '200', after: '195' },
      { field: 'name', before: 'Old', after: 'Tank A' },
    ]);
  });

  it('derives changes for legacy records, ignoring bookkeeping fields', () => {
    expect(changedFields(logs.find((l) => l.id === 'b')!)).toEqual(['waterLevel']);
  });
});

describe('audit filters', () => {
  it('filters by user, excluding unrecorded actors', () => {
    expect(filterAuditLogs(logs, { ...ALL, user: 'ops@' }).map((l) => l.id)).toEqual(['a']);
    expect(filterAuditLogs(logs, { ...ALL, user: 'admin' })).toEqual([]);
    expect(filterAuditLogs(logs, { ...ALL, user: 'uid-1' }).map((l) => l.id)).toEqual(['a']);
  });

  it('filters by source, action and tank', () => {
    expect(filterAuditLogs(logs, { ...ALL, source: 'Admin' }).map((l) => l.id)).toEqual(['a', 'b']);
    expect(filterAuditLogs(logs, { ...ALL, action: 'CONFIGURATION_UPDATE' }).map((l) => l.id)).toEqual(['a']);
    expect(filterAuditLogs(logs, { ...ALL, tank: 't1' }).map((l) => l.id)).toEqual(['a']);
    expect(auditTankKey(logs.find((l) => l.id === 'b')!)).toBe('Legacy tank');
    expect(filterAuditLogs(logs, { ...ALL, tank: 'Legacy tank' }).map((l) => l.id)).toEqual(['b']);
  });

  it('filters by inclusive date range', () => {
    expect(filterAuditLogs(logs, { ...ALL, from: '2026-03-10', to: '2026-03-10' }).map((l) => l.id)).toEqual(['c', 'a']);
    expect(filterAuditLogs(logs, { ...ALL, to: '2026-03-09' }).map((l) => l.id)).toEqual(['b']);
  });
});
