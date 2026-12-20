import { describe, expect, it } from 'vitest';
import {
  deriveSensorNodeStatus, normalizeSensorNode, SENSOR_OFFLINE_THRESHOLD_MS, SENSOR_STALE_THRESHOLD_MS,
} from './sensorNodes';
import { deriveCurrentAlerts } from './tankAlerts';
import type { SensorNodeRecord, TankConfiguration } from '../types';

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

function record(timestamp: number | null): SensorNodeRecord {
  return {
    key: 'k', timestampRaw: timestamp, timestamp, levelRaw: 100, level: 100, batteryRaw: null, battery: null,
    temperatureC: null, humidityPercent: null, phRaw: null, ph: null, tdsRaw: null, tds: null,
    flowRateRaw: null, flowRate: null, raw: {},
  };
}

describe('offline detection', () => {
  it('classifies freshness from the reading timestamp', () => {
    expect(deriveSensorNodeStatus(null, NOW)).toBe('unavailable');
    expect(deriveSensorNodeStatus(record(null), NOW)).toBe('unknown');
    expect(deriveSensorNodeStatus(record(NOW - 1000), NOW)).toBe('online');
    expect(deriveSensorNodeStatus(record(NOW - SENSOR_STALE_THRESHOLD_MS - 1), NOW)).toBe('stale');
    expect(deriveSensorNodeStatus(record(NOW - SENSOR_OFFLINE_THRESHOLD_MS - 1), NOW)).toBe('offline');
    expect(deriveSensorNodeStatus(record(NOW + 60 * 60_000), NOW)).toBe('unknown'); // future clock
  });
});

describe('sensor payload mapping', () => {
  it('maps a flat latest record with IST timestamp and string Level', () => {
    // 15-01-2026 17:29:00 IST = 11:59:00 UTC
    const node = normalizeSensorNode('Node1', { Level: '123.5', Battery: 3.7, TimestampIST: '15-01-2026 17:29:00' }, NOW);
    expect(node.latest?.level).toBe(123.5);
    expect(node.latest?.battery).toBe(3.7);
    expect(node.latest?.timestamp).toBe(NOW - 60_000);
    expect(node.status).toBe('online');
  });

  it('maps timestamp-keyed history and picks the newest as latest', () => {
    const node = normalizeSensorNode('Node2', {
      a: { Level: 50, TimestampIST: '15-01-2026 17:00:00' },
      b: { Level: 60, TimestampIST: '15-01-2026 17:20:00' },
      junk: 'not a record',
    }, NOW);
    expect(node.history).toHaveLength(2);
    expect(node.latest?.level).toBe(60);
  });

  it('does not invent values for missing or invalid fields', () => {
    const node = normalizeSensorNode('Node3', { Level: 'abc', TimestampIST: '99-99-2026 00:00:00' }, NOW);
    expect(node.latest?.level).toBeNull();
    expect(node.latest?.timestamp).toBeNull();
    expect(node.latest?.temperatureC).toBeNull();
    expect(normalizeSensorNode('Node4', null, NOW).status).toBe('unavailable');
  });
});

describe('alerts', () => {
  const configuration: TankConfiguration = {
    id: 't1', name: 'T1', property: 'P', location: '', nodeId: 'Node1', geometry: 'rectangular', dimensionUnit: 'm',
    length: 1, width: 1, diameter: null, height: 2, levelMeaning: 'distance-to-water', sensorUnit: 'cm', sensorMount: 'top',
    emptyReference: 200, fullReference: 20, lowWaterThresholdPercent: 20, highWaterThresholdPercent: 90,
    batteryUnit: null, lowBatteryThreshold: null, calibrationConfirmed: true, updatedAt: 1, updatedBy: 'x',
  };

  it('raises threshold alerts only for online nodes, with stable ids for deduplication', () => {
    const low = normalizeSensorNode('Node1', { Level: 180, TimestampIST: '15-01-2026 17:29:00' }, NOW); // 0.2 m → 11%
    const alerts = deriveCurrentAlerts([low], [configuration]);
    expect(alerts.map((a) => a.id)).toEqual(['tank:t1:low-water']);
    expect(deriveCurrentAlerts([low], [configuration]).map((a) => a.id)).toEqual(['tank:t1:low-water']);

    const stale = { ...low, status: 'stale' as const };
    const staleAlerts = deriveCurrentAlerts([stale], [configuration]);
    expect(staleAlerts.map((a) => a.id)).toEqual(['node:Node1:stale']);
  });

  it('raises high-water alerts', () => {
    const high = normalizeSensorNode('Node1', { Level: 30, TimestampIST: '15-01-2026 17:29:00' }, NOW); // 1.7 m → 94%
    expect(deriveCurrentAlerts([high], [configuration]).map((a) => a.id)).toEqual(['tank:t1:high-water']);
  });
});
