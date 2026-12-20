import type { AuditLog, UpdateSource } from '../types';

const SOURCES: UpdateSource[] = ['Admin', 'API', 'Firebase'];
/** Values older code wrote as `userName` that identify a channel, not a person. */
const PLACEHOLDER_ACTORS = new Set(['admin', 'api', 'firebase', 'system', 'unknown', '']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nullableStr(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** Parses one /auditLogs child safely. Returns null when it lacks a usable timestamp or action. */
export function parseAuditLog(id: string, value: unknown): AuditLog | null {
  if (!isRecord(value)) return null;
  const timestamp = typeof value.timestamp === 'number' && Number.isFinite(value.timestamp) ? value.timestamp : null;
  const action = nullableStr(value.action);
  if (timestamp === null || action === null) return null;
  return {
    id,
    timestamp,
    action,
    name: nullableStr(value.name) ?? '',
    property: nullableStr(value.property) ?? '',
    userName: typeof value.userName === 'string' ? value.userName : '',
    actorUid: nullableStr(value.actorUid),
    tankId: nullableStr(value.tankId),
    nodeId: nullableStr(value.nodeId),
    phoneNumber: nullableStr(value.phoneNumber),
    apiKey: null, // never surface API keys in the UI
    source: SOURCES.includes(value.source as UpdateSource) ? value.source as UpdateSource : 'Firebase',
    oldValue: isRecord(value.oldValue) ? value.oldValue : null,
    newValue: isRecord(value.newValue) ? value.newValue : null,
    field: nullableStr(value.field),
    ipAddress: nullableStr(value.ipAddress),
    remarks: nullableStr(value.remarks),
  };
}

export function parseAuditLogCollection(value: unknown): AuditLog[] {
  if (!isRecord(value)) return [];
  return Object.entries(value)
    .flatMap(([id, entry]) => {
      const parsed = parseAuditLog(id, entry);
      return parsed ? [parsed] : [];
    })
    .sort((a, b) => b.timestamp - a.timestamp);
}

export interface ActorDescription {
  /** True only when a specific person (email/name/uid) was recorded. */
  known: boolean;
  label: string;
}

export function describeActor(log: AuditLog): ActorDescription {
  const name = log.userName.trim();
  if (name && !PLACEHOLDER_ACTORS.has(name.toLowerCase())) return { known: true, label: name };
  if (log.actorUid) return { known: true, label: `uid ${log.actorUid}` };
  return {
    known: false,
    label: name ? `Not recorded (logged as "${name}")` : 'Not recorded',
  };
}

/** Affected tank identifier for filtering: tank id when recorded, else the tank name. */
export function auditTankKey(log: AuditLog): string {
  return log.tankId ?? log.name;
}

export function auditTankLabel(log: AuditLog): string {
  if (log.tankId && log.name) return `${log.name} (${log.tankId})`;
  return log.name || log.tankId || '—';
}

export function changedFields(log: AuditLog): string[] {
  if (log.field) return log.field.split(',').map((item) => item.trim()).filter(Boolean);
  if (!log.oldValue || !log.newValue) return [];
  const keys = new Set([...Object.keys(log.oldValue), ...Object.keys(log.newValue)]);
  return [...keys]
    .filter((key) => !['updatedAt', 'updatedBy', 'lastUpdated'].includes(key))
    .filter((key) => JSON.stringify(log.oldValue?.[key]) !== JSON.stringify(log.newValue?.[key]))
    .sort();
}

export interface FieldDiff {
  field: string;
  before: string;
  after: string;
}

function formatValue(value: unknown): string {
  if (value === undefined || value === null) return '—';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export function fieldDiffs(log: AuditLog): FieldDiff[] {
  return changedFields(log).map((field) => ({
    field,
    before: formatValue(log.oldValue?.[field]),
    after: formatValue(log.newValue?.[field]),
  }));
}

export interface AuditFilters {
  user: string;
  source: string;
  action: string;
  tank: string;
  from: string;
  to: string;
}

export function filterAuditLogs(logs: AuditLog[], filters: AuditFilters): AuditLog[] {
  const user = filters.user.trim().toLowerCase();
  const from = filters.from ? new Date(`${filters.from}T00:00:00`).getTime() : null;
  const to = filters.to ? new Date(`${filters.to}T23:59:59.999`).getTime() : null;
  return logs.filter((log) => {
    if (filters.source !== 'all' && log.source !== filters.source) return false;
    if (filters.action !== 'all' && log.action !== filters.action) return false;
    if (filters.tank !== 'all' && auditTankKey(log) !== filters.tank) return false;
    if (user) {
      const actor = describeActor(log);
      const haystack = `${actor.known ? actor.label : ''} ${log.actorUid ?? ''}`.toLowerCase();
      if (!haystack.includes(user)) return false;
    }
    if (from !== null && log.timestamp < from) return false;
    if (to !== null && log.timestamp > to) return false;
    return true;
  });
}
