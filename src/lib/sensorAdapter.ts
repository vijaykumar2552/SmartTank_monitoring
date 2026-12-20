/**
 * SENSOR DATA ADAPTER
 * ====================
 * This is the single place in the codebase that maps *raw* incoming sensor
 * payload field names (from Firebase, or later a REST API) onto TankSync's
 * internal canonical field names before they reach `sanitizeTank` /
 * `sanitizeTankHistory` in `utils.ts` for type coercion and safety.
 *
 * If your ESP32 firmware sends different field names than the ones already
 * listed below, add the alias to the relevant array in FIELD_ALIASES.
 * Nothing else in the app needs to change.
 *
 * This layer does NOT invent units or values — it only renames keys it
 * recognizes. Actual numeric coercion, clamping, and defaulting for missing
 * fields still happens in `sanitizeTank` / `sanitizeTankHistory`, so a field
 * your hardware doesn't send simply falls back to that function's existing
 * safe default (never fabricated sensor data).
 */
import type { Tank, TankHistory } from '../types';
import { sanitizeTank, sanitizeTankHistory } from './utils';

/** Canonical internal field name -> accepted raw key spellings (checked case-insensitively). */
export const FIELD_ALIASES: Record<string, string[]> = {
  tankId: ['tankId', 'tank_id', 'tankID'],
  name: ['name', 'tankName', 'tank_name'],
  property: ['property', 'propertyName', 'property_name', 'location'],
  deviceId: ['deviceId', 'device_id', 'deviceID'],
  shape: ['shape', 'tankShape', 'tank_shape'],
  capacity: ['capacity', 'tankCapacity', 'capacityLiters', 'capacity_l'],
  currentWater: ['currentWater', 'currentVolume', 'current_volume', 'current_water', 'volume'],
  waterLevel: ['waterLevel', 'water_level', 'level', 'waterLevelPercent', 'water_level_percent', 'levelPercent'],
  pumpStatus: ['pumpStatus', 'pump_status', 'pump', 'pumpState'],
  pumpMode: ['pumpMode', 'pump_mode'],
  pumpRuntime: ['pumpRuntime', 'pump_runtime', 'runtime'],
  battery: ['battery', 'batteryPercent', 'battery_percent', 'batteryLevel'],
  batteryVoltage: ['batteryVoltage', 'battery_voltage', 'batteryV', 'battery_v'],
  signal: ['signal', 'signalStrength', 'signal_strength', 'rssi', 'signalPercent'],
  temperature: ['temperature', 'temp', 'temperatureC', 'temperature_c'],
  humidity: ['humidity', 'humidityPercent', 'humidity_percent', 'hum'],
  flowRate: ['flowRate', 'flow_rate', 'flow'],
  ph: ['ph', 'pH', 'ph_level', 'phLevel'],
  leak: ['leak', 'leakStatus', 'leak_status', 'leakDetected'],
  overflow: ['overflow', 'overflowStatus', 'overflow_status'],
  dryRun: ['dryRun', 'dry_run', 'dryRunning'],
  sensorHealth: ['sensorHealth', 'sensorStatus', 'sensor_status', 'sensor_health'],
  status: ['status', 'deviceStatus', 'device_status'],
  remarks: ['remarks', 'notes', 'comment'],
  customImageUrl: ['customImageUrl', 'imageUrl', 'image_url'],
  lastUpdated: ['lastUpdated', 'timestamp', 'time', 'ts', 'updatedAt', 'last_updated'],
  timestamp: ['timestamp', 'time', 'ts', 'updatedAt'],
  source: ['source', 'updateSource', 'update_source'],
  updatedBy: ['updatedBy', 'updated_by', 'author'],
};

const SENSOR_FIELD_ALIASES = {
  waterLevelCm: ['waterLevelCm', 'water_level_cm'],
  distanceCm: ['distanceCm', 'distance_cm', 'sensorDistanceCm'],
  temperatureC: ['temperatureC', 'temperature_c', 'temperature', 'temp'],
  humidityPercent: ['humidityPercent', 'humidity_percent', 'humidity', 'hum'],
  waterLevelPercent: ['waterLevelPercent', 'water_level_percent', 'waterLevel', 'water_level', 'level'],
  status: ['status', 'deviceStatus', 'device_status'],
  testMode: ['testMode', 'test_mode'],
  timestamp: ['timestamp', 'lastUpdated', 'last_updated', 'time', 'ts', 'updatedAt'],
} as const;

const DIAGNOSTIC_FIELD_ALIASES = {
  waterLevelPercent: SENSOR_FIELD_ALIASES.waterLevelPercent,
  waterLevelCm: SENSOR_FIELD_ALIASES.waterLevelCm,
  distanceCm: SENSOR_FIELD_ALIASES.distanceCm,
  temperatureC: SENSOR_FIELD_ALIASES.temperatureC,
  humidityPercent: SENSOR_FIELD_ALIASES.humidityPercent,
  status: SENSOR_FIELD_ALIASES.status,
  testMode: SENSOR_FIELD_ALIASES.testMode,
  timestamp: SENSOR_FIELD_ALIASES.timestamp,
} as const;

export interface SensorPayloadDiagnostics {
  fieldsReceived: string[];
  missingFields: string[];
  nullFields: string[];
  invalidFields: string[];
  safePayload: Record<string, unknown>;
}

export function getSensorPayloadDiagnostics(raw: Record<string, unknown>): SensorPayloadDiagnostics {
  const fieldsReceived: string[] = [];
  const safePayload: Record<string, unknown> = {};
  const missingFields: string[] = [];
  const nullFields: string[] = [];
  const invalidFields: string[] = [];

  for (const [field, aliases] of Object.entries(DIAGNOSTIC_FIELD_ALIASES)) {
    const key = findRawKey(raw, [...aliases]);
    if (key === null) {
      missingFields.push(field);
      continue;
    }
    fieldsReceived.push(key);
    const value = raw[key];
    if (value === null || value === '') nullFields.push(key);
    const parsedNumber = ['waterLevelPercent', 'waterLevelCm', 'distanceCm', 'temperatureC', 'humidityPercent', 'timestamp'].includes(field)
      ? readNumber(raw, aliases)
      : null;
    const validBoolean = field !== 'testMode' || readTestMode(raw) !== null;
    const validStatus = field !== 'status' || readStatus(raw) !== null;
    const validTimestamp = field !== 'timestamp' || readTimestamp(raw) !== null;
    const validNumber = !['waterLevelPercent', 'waterLevelCm', 'distanceCm', 'temperatureC', 'humidityPercent'].includes(field)
      || parsedNumber !== null;
    if (!nullFields.includes(key) && (!validBoolean || !validStatus || !validTimestamp || !validNumber)) {
      invalidFields.push(key);
    }
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      safePayload[key] = value;
    } else {
      safePayload[key] = '[non-scalar omitted]';
    }
  }

  return { fieldsReceived, missingFields, nullFields, invalidFields, safePayload };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function findRawKey(raw: Record<string, unknown>, aliases: string[]): string | null {
  const rawKeys = Object.keys(raw);
  for (const alias of aliases) {
    const exact = rawKeys.find((k) => k === alias);
    if (exact) return exact;
  }
  // Case-insensitive fallback pass
  const lowerAliases = aliases.map((a) => a.toLowerCase());
  const ciMatch = rawKeys.find((k) => lowerAliases.includes(k.toLowerCase()));
  return ciMatch ?? null;
}

function readNumber(raw: Record<string, unknown>, aliases: readonly string[]): number | null {
  const key = findRawKey(raw, [...aliases]);
  if (key === null || raw[key] === null || raw[key] === '') return null;
  const value = typeof raw[key] === 'number' ? raw[key] : Number(raw[key]);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readTimestamp(raw: Record<string, unknown>): number | null {
  const key = findRawKey(raw, [...SENSOR_FIELD_ALIASES.timestamp]);
  if (key === null || raw[key] === null || raw[key] === '') return null;
  const value = raw[key];
  let timestamp: number;
  if (typeof value === 'string' && !Number.isFinite(Number(value))) {
    timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return null;
  } else {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    timestamp = numeric < 1e11 ? Math.round(numeric * 1000) : Math.round(numeric);
  }
  return timestamp > Date.now() + 5 * 60_000 ? null : timestamp;
}

function readTestMode(raw: Record<string, unknown>): boolean | null {
  const key = findRawKey(raw, [...SENSOR_FIELD_ALIASES.testMode]);
  if (key === null) return null;
  const value = raw[key];
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  return null;
}

function readStatus(raw: Record<string, unknown>): string | null {
  const key = findRawKey(raw, [...SENSOR_FIELD_ALIASES.status]);
  return key !== null && typeof raw[key] === 'string' && raw[key].trim() !== ''
    ? raw[key].trim()
    : null;
}

function sensorFields(raw: Record<string, unknown>) {
  const waterLevelPercent = readNumber(raw, SENSOR_FIELD_ALIASES.waterLevelPercent);
  const temperatureC = readNumber(raw, SENSOR_FIELD_ALIASES.temperatureC);
  const humidityPercent = readNumber(raw, SENSOR_FIELD_ALIASES.humidityPercent);
  const waterLevelCm = readNumber(raw, SENSOR_FIELD_ALIASES.waterLevelCm);
  const distanceCm = readNumber(raw, SENSOR_FIELD_ALIASES.distanceCm);
  return {
    waterLevelPercent: waterLevelPercent !== null && waterLevelPercent >= 0 && waterLevelPercent <= 100
      ? waterLevelPercent
      : null,
    waterLevelCm: waterLevelCm !== null && waterLevelCm >= 0 ? waterLevelCm : null,
    distanceCm: distanceCm !== null && distanceCm >= 0 ? distanceCm : null,
    temperatureC: temperatureC !== null && temperatureC >= 0 && temperatureC <= 50
      ? temperatureC
      : null,
    humidityPercent: humidityPercent !== null && humidityPercent >= 0 && humidityPercent <= 100
      ? humidityPercent
      : null,
    reportedStatus: readStatus(raw),
    testMode: readTestMode(raw),
  };
}

export function isSensorReadingPayload(raw: Record<string, unknown>): boolean {
  return Object.values(SENSOR_FIELD_ALIASES).some((aliases) => findRawKey(raw, [...aliases]) !== null);
}

/**
 * Remaps an arbitrary raw sensor object onto canonical internal field names.
 * Fields with no matching alias in the raw payload are simply left absent,
 * so downstream sanitize functions apply their normal safe defaults.
 */
export function remapSensorFields(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };
  for (const [canonical, aliases] of Object.entries(FIELD_ALIASES)) {
    if (canonical in out) continue; // already using the canonical name
    const rawKey = findRawKey(raw, aliases);
    if (rawKey !== null) {
      out[canonical] = raw[rawKey];
    }
  }
  return out;
}

/** Full pipeline: raw device/Firebase payload -> validated, normalized Tank. */
export function normalizeSensorPayload(raw: Record<string, unknown>, id: string): Tank {
  const mapped = remapSensorFields(raw);
  const timestamp = readTimestamp(raw);
  delete mapped.lastUpdated;
  if (timestamp !== null) mapped.lastUpdated = timestamp;
  return {
    ...sanitizeTank(mapped, id),
    ...sensorFields(raw),
  };
}

/** Full pipeline: raw device/Firebase reading -> validated, normalized TankHistory entry. */
export function normalizeSensorHistoryPayload(raw: Record<string, unknown>, id: string): TankHistory {
  const mapped = remapSensorFields(raw);
  const timestamp = readTimestamp(raw);
  delete mapped.timestamp;
  if (timestamp !== null) mapped.timestamp = timestamp;
  return {
    ...sanitizeTankHistory(mapped, id),
    ...sensorFields(raw),
  };
}

export function normalizeSensorCollection(
  rawCollection: Record<string, unknown> | null,
  directReadingId: string
): { tanks: Tank[]; rawPayloads: Record<string, Record<string, unknown>> } {
  if (!rawCollection) return { tanks: [], rawPayloads: {} };

  if (isSensorReadingPayload(rawCollection)) {
    return {
      tanks: [normalizeSensorPayload(rawCollection, directReadingId)],
      rawPayloads: { [directReadingId]: rawCollection },
    };
  }

  const rawPayloads: Record<string, Record<string, unknown>> = {};
  const tanks = Object.entries(rawCollection).flatMap(([id, value]) => {
    if (!isRecord(value)) return [];
    const latest = isRecord(value.latest) && isSensorReadingPayload(value.latest)
      ? value.latest
      : null;
    const sensorPayload = latest ? { ...value, ...latest } : value;
    rawPayloads[id] = latest ?? value;
    return [normalizeSensorPayload(sensorPayload, id)];
  });
  return { tanks, rawPayloads };
}
