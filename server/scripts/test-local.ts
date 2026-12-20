/**
 * LOCALLY TESTED WITH SAMPLE PAYLOAD -- NOT A LIVE TEST.
 * This exercises the exact same decode -> map -> validate pipeline the
 * real webhook uses, in-process (no HTTP, no real Firebase network call
 * unless you've configured real credentials and pass --write).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { config } from '../src/config.js';
import { decodeTTSUplink, type TTSUplinkEnvelope } from '../src/ttsDecoder.js';
import { validateTelemetry } from '../src/validate.js';
import { loadDeviceTankMap, resolveTankId } from '../src/deviceTankMap.js';
import { initFirebaseAdmin, isFirebaseAdminReady, writeTelemetry } from '../src/firebaseAdmin.js';
import { normalizeSensorCollection, normalizeSensorPayload } from '../../src/lib/sensorAdapter.ts';
import { FIREBASE_PATHS, resolveTelemetryPath } from '../../src/constants/firebasePaths.ts';
import {
  ENVIRONMENTAL_READING_CONFIG,
  resolveEnvironmentalDisplayReading,
} from '../../src/lib/environmentalReadings.ts';
import { classifyFirebaseReadFailure } from '../../src/lib/firebaseReadErrors.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const samplePath = join(__dirname, 'sample-tts-payload.json');
const envelope = JSON.parse(readFileSync(samplePath, 'utf-8')) as TTSUplinkEnvelope;

console.log('=== TankSync TTS Bridge — Local Pipeline Test ===');
console.log('Source: server/scripts/sample-tts-payload.json (SAMPLE, not a real captured device payload)\n');

const aliasProbe = decodeTTSUplink({
  end_device_ids: { device_id: 'alias-check' },
  received_at: new Date().toISOString(),
  uplink_message: {
    decoded_payload: {
      water_level_percent: 67,
      water_level_cm: 84,
      distance_cm: 19.5,
      temperature_c: 26.4,
      humidity_percent: 51,
      status: 'NORMAL',
      test_mode: true,
    },
  },
});
if (
  aliasProbe.waterLevelPercent !== 67 ||
  aliasProbe.waterLevelCm !== 84 ||
  aliasProbe.distanceCm !== 19.5 ||
  aliasProbe.temperatureC !== 26.4 ||
  aliasProbe.humidityPercent !== 51 ||
  aliasProbe.deviceStatus !== 'NORMAL' ||
  aliasProbe.testMode !== true ||
  !validateTelemetry(aliasProbe).valid
) {
  throw new Error('Sensor field alias self-check failed.');
}
console.log('Sensor field alias self-check: PASSED (synthetic decoder input; no Firebase write)\n');

const frontendTimestamp = Date.now();
const frontendTank = normalizeSensorPayload({
  distance_cm: 19.5,
  water_level_cm: 84,
  water_level_percent: 67,
  temperature: 26.4,
  humidity: 51,
  status: 'NORMAL',
  test_mode: true,
  lastUpdated: frontendTimestamp,
}, 'tank001');
const exactWaterLevel = normalizeSensorPayload({
  water_level_percent: 67.25,
  water_level_cm: 84.375,
  timestamp: frontendTimestamp,
}, 'exact-water-level');
const nestedCollection = normalizeSensorCollection({
  tank001: {
    name: 'Main tank',
    capacity: 1000,
    latest: {
      distance_cm: 10,
      water_level_cm: 90,
      water_level_percent: 90,
      temperature: 27.5,
      humidity: 52,
      status: 'FULL',
      test_mode: true,
      timestamp: frontendTimestamp,
    },
  },
}, 'tanks');
const directTelemetry = normalizeSensorCollection({
  distance_cm: 10,
  water_level_cm: 90,
  water_level_percent: 90,
  status: 'FULL',
  test_mode: true,
  timestamp: frontendTimestamp,
}, 'tank001');
if (
  FIREBASE_PATHS.telemetry !== '/tanks/tank001/latest' ||
  resolveTelemetryPath() !== '/tanks/tank001/latest' ||
  resolveTelemetryPath('/tanks/custom-tank/latest') !== '/tanks/custom-tank/latest' ||
  frontendTank.id !== 'tank001' ||
  frontendTank.distanceCm !== 19.5 ||
  frontendTank.waterLevelCm !== 84 ||
  frontendTank.waterLevelPercent !== 67 ||
  frontendTank.temperatureC !== 26.4 ||
  frontendTank.humidityPercent !== 51 ||
  frontendTank.reportedStatus !== 'NORMAL' ||
  frontendTank.testMode !== true ||
  frontendTank.lastUpdated !== frontendTimestamp ||
  exactWaterLevel.waterLevelPercent !== 67.25 ||
  exactWaterLevel.waterLevel !== 67.25 ||
  exactWaterLevel.waterLevelCm !== 84.375 ||
  directTelemetry.tanks.length !== 1 ||
  directTelemetry.tanks[0].id !== 'tank001' ||
  directTelemetry.tanks[0].waterLevelPercent !== 90 ||
  directTelemetry.tanks[0].reportedStatus !== 'FULL' ||
  directTelemetry.tanks[0].testMode !== true ||
  nestedCollection.tanks.length !== 1 ||
  nestedCollection.tanks[0].id !== 'tank001' ||
  nestedCollection.tanks[0].name !== 'Main tank' ||
  nestedCollection.tanks[0].waterLevelPercent !== 90 ||
  nestedCollection.tanks[0].waterLevelCm !== 90 ||
  nestedCollection.tanks[0].distanceCm !== 10 ||
  nestedCollection.tanks[0].reportedStatus !== 'FULL' ||
  nestedCollection.tanks[0].testMode !== true ||
  nestedCollection.tanks[0].lastUpdated !== frontendTimestamp ||
  nestedCollection.rawPayloads.tank001.water_level_percent !== 90
) {
  throw new Error('Frontend Firebase payload normalization self-check failed.');
}
if (
  classifyFirebaseReadFailure('PERMISSION_DENIED', false) !== 'authentication-required' ||
  classifyFirebaseReadFailure('PERMISSION_DENIED', true) !== 'permission-denied' ||
  classifyFirebaseReadFailure('NETWORK_ERROR', true) !== 'connection-failed'
) {
  throw new Error('Firebase read failure classification self-check failed.');
}

const secondsTimestamp = normalizeSensorPayload({ waterLevel: 42, lastUpdated: 1_700_000_000 }, 'seconds');
const isoTimestamp = normalizeSensorPayload({ lastUpdated: '2026-01-02T03:04:05.000Z' }, 'iso');
const missingFrontendFields = normalizeSensorPayload({}, 'missing');
const invalidFrontendFields = normalizeSensorPayload({
  waterLevel: 101,
  waterLevelCm: -1,
  distanceCm: -1,
  temperature: 51,
  humidity: 101,
  status: 12,
  lastUpdated: Date.now() + 10 * 60_000,
}, 'invalid');
if (
  secondsTimestamp.lastUpdated !== 1_700_000_000_000 ||
  isoTimestamp.lastUpdated !== Date.parse('2026-01-02T03:04:05.000Z') ||
  secondsTimestamp.waterLevelPercent !== 42 ||
  missingFrontendFields.waterLevelPercent !== null ||
  missingFrontendFields.temperatureC !== null ||
  missingFrontendFields.humidityPercent !== null ||
  invalidFrontendFields.waterLevelPercent !== null ||
  invalidFrontendFields.waterLevelCm !== null ||
  invalidFrontendFields.distanceCm !== null ||
  invalidFrontendFields.temperatureC !== null ||
  invalidFrontendFields.humidityPercent !== null ||
  invalidFrontendFields.reportedStatus !== null ||
  invalidFrontendFields.lastUpdated !== 0
) {
  throw new Error('Frontend missing/invalid field or timestamp normalization self-check failed.');
}

const environmentalNow = Date.now();
const defaultTemperature = resolveEnvironmentalDisplayReading(
  null,
  null,
  ENVIRONMENTAL_READING_CONFIG.defaultTemperatureC,
  ENVIRONMENTAL_READING_CONFIG.temperatureRangeC,
  environmentalNow
);
const defaultHumidity = resolveEnvironmentalDisplayReading(
  undefined,
  undefined,
  ENVIRONMENTAL_READING_CONFIG.defaultHumidityPercent,
  ENVIRONMENTAL_READING_CONFIG.humidityRangePercent,
  environmentalNow
);
const liveTemperature = resolveEnvironmentalDisplayReading(
  26.4,
  environmentalNow,
  ENVIRONMENTAL_READING_CONFIG.defaultTemperatureC,
  ENVIRONMENTAL_READING_CONFIG.temperatureRangeC,
  environmentalNow
);
const staleHumidity = resolveEnvironmentalDisplayReading(
  51,
  environmentalNow - ENVIRONMENTAL_READING_CONFIG.staleAfterMs - 1,
  ENVIRONMENTAL_READING_CONFIG.defaultHumidityPercent,
  ENVIRONMENTAL_READING_CONFIG.humidityRangePercent,
  environmentalNow
);
const invalidTemperature = resolveEnvironmentalDisplayReading(
  51,
  environmentalNow,
  ENVIRONMENTAL_READING_CONFIG.defaultTemperatureC,
  ENVIRONMENTAL_READING_CONFIG.temperatureRangeC,
  environmentalNow
);
const futureHumidity = resolveEnvironmentalDisplayReading(
  51,
  environmentalNow + ENVIRONMENTAL_READING_CONFIG.futureToleranceMs + 1,
  ENVIRONMENTAL_READING_CONFIG.defaultHumidityPercent,
  ENVIRONMENTAL_READING_CONFIG.humidityRangePercent,
  environmentalNow
);
if (
  defaultTemperature.value !== 30.2 || defaultTemperature.source !== 'Default' ||
  defaultHumidity.value !== 60 || defaultHumidity.source !== 'Default' ||
  liveTemperature.value !== 26.4 || liveTemperature.source !== 'Live Sensor' ||
  staleHumidity.value !== 51 || staleHumidity.source !== 'Stale Sensor' ||
  invalidTemperature.value !== 30.2 || invalidTemperature.source !== 'Default' ||
  futureHumidity.value !== 60 || futureHumidity.source !== 'Default'
) {
  throw new Error('Environmental default/live/stale display behavior self-check failed.');
}
console.log('Frontend telemetry path selection, direct/nested payload mapping, test_mode, timestamp units, and null/invalid handling: PASSED');
console.log('Exact sensor water percentage/height preservation: PASSED');
console.log('Authentication, permission-denied, and network error classification: PASSED');
console.log('Environmental defaults, live transition, stale preservation, and future timestamp fallback: PASSED\n');

const missingTimestamp = validateTelemetry(decodeTTSUplink({
  end_device_ids: { device_id: 'timestamp-check' },
  uplink_message: { decoded_payload: { water_level_percent: 55 } },
}));
const malformedFields = validateTelemetry(decodeTTSUplink({
  end_device_ids: { device_id: 'malformed-check' },
  received_at: new Date().toISOString(),
  uplink_message: {
    decoded_payload: {
      water_level_percent: 'not-a-number',
      temperature_c: null,
      humidity_percent: 140,
    },
  },
}));
const staleReading = validateTelemetry(decodeTTSUplink({
  end_device_ids: { device_id: 'stale-check' },
  received_at: '2020-01-01T00:00:00.000Z',
  uplink_message: { decoded_payload: { water_level_percent: 55 } },
}));
if (
  missingTimestamp.valid ||
  malformedFields.valid ||
  malformedFields.sanitized.waterLevelPercent !== null ||
  malformedFields.sanitized.temperatureC !== null ||
  malformedFields.sanitized.humidityPercent !== null ||
  !staleReading.valid ||
  !staleReading.errors.some((error) => error.includes('over 24h old'))
) {
  throw new Error('Missing, malformed, or stale sensor field self-check failed.');
}
console.log('Missing timestamp, malformed/null values, range validation and stale timestamp checks: PASSED\n');

const decoded = decodeTTSUplink(envelope);
console.log('1. Decoded fields:', {
  deviceId: decoded.deviceId,
  waterLevelPercent: decoded.waterLevelPercent,
  waterLevelCm: decoded.waterLevelCm,
  distanceCm: decoded.distanceCm,
  quantityLiters: decoded.quantityLiters,
  temperatureC: decoded.temperatureC,
  humidityPercent: decoded.humidityPercent,
  ph: decoded.ph,
  pumpStatus: decoded.pumpStatus,
  deviceStatus: decoded.deviceStatus,
  testMode: decoded.testMode,
  timestamp: decoded.timestamp ? new Date(decoded.timestamp).toISOString() : null,
});

const validation = validateTelemetry(decoded);
console.log('\n2. Validation result:', validation.valid ? 'VALID' : 'INVALID');
if (validation.errors.length > 0) console.log('   Notes:', validation.errors);

// For this test, map the sample device explicitly (doesn't require the
// operator's real DEVICE_TANK_MAP to be populated to test the pipeline).
loadDeviceTankMap(JSON.stringify({ 'eui-tank-sensor-01': 'test_tank_local' }));
const tankId = resolveTankId(decoded.deviceId);
console.log(`\n3. Device -> Tank mapping: ${decoded.deviceId} -> ${tankId ?? 'UNMAPPED'}`);

const shouldWrite = process.argv.includes('--write');
if (!shouldWrite) {
  console.log('\n4. Firebase write: SKIPPED (run with --write to attempt a real write using your configured credentials)');
} else if (!config.firebaseServiceAccountPath || !config.firebaseDatabaseURL) {
  console.log('\n4. Firebase write: SKIPPED — FIREBASE_SERVICE_ACCOUNT_PATH / FIREBASE_DATABASE_URL not set in server/.env');
} else {
  const init = initFirebaseAdmin(config.firebaseServiceAccountPath, config.firebaseDatabaseURL);
  if (!init.ok || !isFirebaseAdminReady()) {
    console.log(`\n4. Firebase write: FAILED to initialize — ${init.error}`);
  } else if (!tankId || !validation.valid) {
    console.log('\n4. Firebase write: SKIPPED — device unmapped or telemetry invalid');
  } else {
    const result = await writeTelemetry(tankId, validation.sanitized);
    console.log(`\n4. Firebase write: ${result.ok ? `SUCCEEDED — check tanks/${tankId} and history/ in your Realtime Database` : `FAILED — ${result.error}`}`);
    console.log('   THIS WAS A REAL NETWORK WRITE using your configured service account, not a simulation.');
  }
}

console.log('\n=== End of local pipeline test (sample payload — not a live device test) ===');
