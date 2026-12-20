import { FIREBASE_PATHS } from '../constants/firebasePaths';
import type { SensorNode, SensorNodeRecord, SensorNodeStatus } from '../types';

export const SENSOR_STALE_THRESHOLD_MS = positiveEnvNumber(
  import.meta.env.VITE_SENSOR_STALE_THRESHOLD_MS,
  15 * 60_000
);
const configuredOfflineThreshold = positiveEnvNumber(
  import.meta.env.VITE_SENSOR_OFFLINE_THRESHOLD_MS,
  60 * 60_000
);
export const SENSOR_OFFLINE_THRESHOLD_MS = Math.max(
  configuredOfflineThreshold,
  SENSOR_STALE_THRESHOLD_MS
);

function positiveEnvNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function findRawValue(raw: Record<string, unknown>, aliases: string[]): unknown {
  const keys = Object.keys(raw);
  for (const alias of aliases) {
    const match = keys.find((key) => key.toLowerCase() === alias.toLowerCase());
    if (match !== undefined) return raw[match];
  }
  return undefined;
}

function readNumber(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e11 ? value * 1000 : value;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    return null;
  }

  const normalized = value.trim();
  const ist = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(normalized);
  if (ist) {
    const [, dayText, monthText, yearText, hourText, minuteText, secondText, millisecondText] = ist;
    const day = Number(dayText);
    const month = Number(monthText);
    const year = Number(yearText);
    const hour = Number(hourText);
    const minute = Number(minuteText);
    const second = Number(secondText);
    const millisecond = Number((millisecondText || '').padEnd(3, '0'));
    const localDate = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond));
    if (
      localDate.getUTCFullYear() !== year || localDate.getUTCMonth() !== month - 1 ||
      localDate.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59
    ) {
      return null;
    }
    return localDate.getTime() - (5 * 60 + 30) * 60_000;
  }

  if (/^\d{4}-\d{2}-\d{2}T/.test(normalized)) {
    const timestamp = Date.parse(normalized);
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasSensorField(raw: Record<string, unknown>): boolean {
  return findRawValue(raw, ['Level', 'Battery']) !== undefined;
}

function normalizeRecord(key: string, raw: Record<string, unknown>): SensorNodeRecord {
  const timestampValue = findRawValue(raw, ['TimestampIST', 'timestampIST', 'Timestamp', 'timestamp']);
  const timestamp = parseTimestamp(timestampValue);
  const levelRaw = findRawValue(raw, ['Level']);
  const batteryRaw = findRawValue(raw, ['Battery']);
  const phRaw = findRawValue(raw, ['pH']);
  const tdsRaw = findRawValue(raw, ['TDS']);
  const flowRateRaw = findRawValue(raw, ['FlowRateLpm', 'FlowRate']);
  return {
    key,
    timestampRaw: timestampValue,
    timestamp,
    levelRaw,
    level: readNumber(levelRaw),
    batteryRaw,
    battery: readNumber(batteryRaw),
    temperatureC: readBoundedNumber(findRawValue(raw, ['TemperatureC', 'Temperature', 'Temp']), 0, 50),
    humidityPercent: readBoundedNumber(findRawValue(raw, ['HumidityPercent', 'Humidity']), 0, 100),
    phRaw,
    ph: readBoundedNumber(phRaw, 0, 14),
    tdsRaw,
    tds: readNonNegativeNumber(tdsRaw),
    flowRateRaw,
    flowRate: readNonNegativeNumber(flowRateRaw),
    raw,
  };
}

function readNonNegativeNumber(value: unknown): number | null {
  const parsed = readNumber(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

function readBoundedNumber(value: unknown, minimum: number, maximum: number): number | null {
  const parsed = readNumber(value);
  return parsed !== null && parsed >= minimum && parsed <= maximum ? parsed : null;
}

export function deriveSensorNodeStatus(
  latest: SensorNodeRecord | null,
  now = Date.now()
): SensorNodeStatus {
  if (!latest) return 'unavailable';
  if (latest.timestamp === null || latest.timestamp > now + 5 * 60_000) return 'unknown';
  const age = Math.max(0, now - latest.timestamp);
  if (age > SENSOR_OFFLINE_THRESHOLD_MS) return 'offline';
  if (age > SENSOR_STALE_THRESHOLD_MS) return 'stale';
  return 'online';
}

export function normalizeSensorNode(
  id: string,
  raw: unknown,
  now = Date.now()
): SensorNode {
  const path = `/${id}`;
  if (!isRecord(raw)) {
    return { id, path, status: 'unavailable', latest: null, history: [], error: null };
  }

  const records = hasSensorField(raw)
    ? [normalizeRecord('latest', raw)]
    : Object.entries(raw)
      .filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]) && hasSensorField(entry[1]))
      .map(([key, record]) => normalizeRecord(key, record));

  const history = [...records].sort((a, b) => {
    if (a.timestamp === null) return b.timestamp === null ? 0 : 1;
    if (b.timestamp === null) return -1;
    return a.timestamp - b.timestamp;
  });
  const latest = hasSensorField(raw)
    ? records[0]
    : history.filter((record) => record.timestamp !== null).slice(-1)[0] ?? null;
  const status = latest
    ? deriveSensorNodeStatus(latest, now)
    : history.length > 0 ? 'unknown' : 'unavailable';

  return {
    id,
    path,
    status,
    latest,
    history,
    error: null,
  };
}

export function createEmptySensorNodes(status: SensorNodeStatus): SensorNode[] {
  return FIREBASE_PATHS.sensorNodes.map((id) => ({
    id,
    path: `/${id}`,
    status,
    latest: null,
    history: [],
    error: null,
  }));
}
