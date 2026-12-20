import { describe, expect, it } from 'vitest';
import { buildDashboardTrend, countGaps, defaultTrendMetric, trendTimeRange } from './dashboardTrend';
import { buildTankSeries, currentTankReading, DAY_MS, summarizeFleet, toTankPoints, cleanHistory } from './tankAnalytics';
import { calculateTankVolume } from './tankCalibration';
import { normalizeSensorNode, SENSOR_STALE_THRESHOLD_MS } from './sensorNodes';
import { deriveCurrentAlerts } from './tankAlerts';
import { countNotifications, nextAlertRecord, parseNotificationCollection, summarizeActiveAlerts } from './alertNotifications';
import { readReportedPumpState } from './pumpCommands';
import { sanitizeForSpreadsheet } from './utils';
import type { SensorNode, TankConfiguration } from '../types';

const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const MIN = 60_000;

const tank: TankConfiguration = {
  id: 't1', name: 'Rooftop', property: 'Site', location: '', nodeId: 'Node1',
  geometry: 'rectangular', dimensionUnit: 'm', length: 1, width: 1, diameter: null, height: 2,
  levelMeaning: 'distance-to-water', sensorUnit: 'cm', sensorMount: 'top', emptyReference: 200, fullReference: 20,
  lowWaterThresholdPercent: 20, highWaterThresholdPercent: 90, batteryUnit: null, lowBatteryThreshold: null,
  calibrationConfirmed: true, updatedAt: 1, updatedBy: 'x',
};

/** Builds a node from records given as [minutesAgo, Level]; stored in shuffled key order. */
function nodeFrom(id: string, records: Array<[number, unknown]>, now = NOW): SensorNode {
  const raw: Record<string, unknown> = {};
  [...records].reverse().forEach(([minutesAgo, level], index) => {
    raw[`k${index}`] = { Level: level, Battery: 3.8, Timestamp: now - minutesAgo * MIN };
  });
  return normalizeSensorNode(id, raw, now);
}

describe('dashboard trend data', () => {
  it('orders readings by timestamp regardless of storage order', () => {
    const node = nodeFrom('Node1', [[30, 150], [10, 110], [20, 130]]);
    const trend = buildDashboardTrend(node, [tank], NOW, '24h', 'raw');
    expect(trend.data.map((point) => point.value)).toEqual([150, 130, 110]);
    expect(trend.data.map((point) => point.timestamp)).toEqual([...trend.data.map((p) => p.timestamp)].sort((a, b) => a - b));
  });

  it('plots calibrated volume and percentage from the shared calibration', () => {
    const node = nodeFrom('Node1', [[10, 110], [5, 100]]);
    const volume = buildDashboardTrend(node, [tank], NOW, '24h', 'volume');
    expect(volume.data.map((p) => p.value)).toEqual([
      calculateTankVolume(110, tank).currentLitres, calculateTankVolume(100, tank).currentLitres,
    ]);
    expect(volume.data[0].value).toBeCloseTo(900);
    const percent = buildDashboardTrend(node, [tank], NOW, '24h', 'percent');
    expect(percent.data[0].value).toBeCloseTo(50);
    expect(volume.label).toMatch(/\(L\)/);
    expect(percent.label).toMatch(/%/);
  });

  it('breaks lines across data gaps instead of interpolating', () => {
    const node = nodeFrom('Node1', [[300, 120], [295, 121], [10, 150], [5, 151]]);
    const trend = buildDashboardTrend(node, [tank], NOW, '24h', 'raw');
    expect(trend.gaps).toBe(1);
    expect(trend.data.map((p) => p.value)).toEqual([120, 121, null, 150, 151]);
    // the inserted break sits inside the gap, not on a reading
    const brk = trend.data[2];
    expect(brk.timestamp).toBeGreaterThan(NOW - 295 * MIN);
    expect(brk.timestamp).toBeLessThan(NOW - 10 * MIN);
  });

  it('keeps missing or invalid readings as null, never zero', () => {
    const node = nodeFrom('Node1', [[15, 110], [10, 'n/a'], [5, 100]]);
    const raw = buildDashboardTrend(node, [tank], NOW, '24h', 'raw');
    expect(raw.data.map((p) => p.value)).toEqual([110, null, 100]);
    expect(raw.plottedReadings).toBe(2);
    expect(raw.quality?.invalidLevel).toBe(1);
    // out-of-range reading: no volume, still null
    const outOfRange = nodeFrom('Node1', [[10, 110], [5, 400]]);
    expect(buildDashboardTrend(outOfRange, [tank], NOW, '24h', 'volume').data.map((p) => p.value)[1]).toBeNull();
  });

  it('withholds volume/percentage without confirmed calibration but allows raw', () => {
    const unconfirmed = { ...tank, calibrationConfirmed: false };
    const node = nodeFrom('Node1', [[10, 110], [5, 100]]);
    const volume = buildDashboardTrend(node, [unconfirmed], NOW, '24h', 'volume');
    expect(volume.metricAvailable).toBe(false);
    expect(volume.data).toEqual([]);
    expect(volume.emptyMessage).toMatch(/Calibration required/);
    expect(buildDashboardTrend(node, [unconfirmed], NOW, '24h', 'raw').data).toHaveLength(2);
    expect(defaultTrendMetric(unconfirmed)).toBe('raw');
    expect(defaultTrendMetric(tank)).toBe('volume');
    expect(defaultTrendMetric(null)).toBe('raw');
  });

  it('applies the date range and excludes future-stamped readings', () => {
    const node = nodeFrom('Node1', [[3 * 24 * 60, 140], [10, 110], [-60, 105]]);
    expect(buildDashboardTrend(node, [tank], NOW, '24h', 'raw').data.map((p) => p.value)).toEqual([110]);
    expect(buildDashboardTrend(node, [tank], NOW, '7d', 'raw').data.filter((p) => p.value !== null)).toHaveLength(2);
    expect(trendTimeRange('all', NOW)).toBeUndefined();
    expect(trendTimeRange('30d', NOW)).toEqual({ from: NOW - 30 * DAY_MS, to: NOW });
  });

  it('gives specific empty states', () => {
    expect(buildDashboardTrend(undefined, [tank], NOW, '24h', 'raw').emptyMessage).toMatch(/Select/);
    const empty = normalizeSensorNode('Node1', null, NOW);
    expect(buildDashboardTrend(empty, [tank], NOW, '24h', 'raw').emptyMessage).toMatch(/No history/);
    const old = nodeFrom('Node1', [[5 * 24 * 60, 110]]);
    expect(buildDashboardTrend(old, [tank], NOW, '24h', 'raw').emptyMessage).toMatch(/selected range/);
    const denied: SensorNode = { ...empty, status: 'error', error: 'Firebase denied read access at /Node1: Permission denied' };
    expect(buildDashboardTrend(denied, [tank], NOW, '24h', 'raw').emptyMessage).toMatch(/denied read access/);
  });

  it('counts gaps on an empty or single-point series as zero', () => {
    expect(countGaps([])).toBe(0);
    expect(countGaps(toTankPoints(cleanHistory(nodeFrom('Node1', [[5, 110]]).history, NOW).readings, tank))).toBe(0);
  });
});

describe('dashboard fleet calculations and freshness', () => {
  const t2: TankConfiguration = { ...tank, id: 't2', name: 'Ground', nodeId: 'Node2' };
  const t3: TankConfiguration = { ...tank, id: 't3', name: 'Uncalibrated', nodeId: 'Node3', calibrationConfirmed: false };

  it('includes stale tanks in capacity but not in current volume', () => {
    const online = nodeFrom('Node1', [[5, 110]]);
    const stale = nodeFrom('Node2', [[SENSOR_STALE_THRESHOLD_MS / MIN + 5, 110]]);
    const node3 = nodeFrom('Node3', [[5, 110]]);
    expect(stale.status).toBe('stale');
    const readings = [tank, t2, t3].map((configuration) => currentTankReading(configuration, [online, stale, node3]));
    const fleet = summarizeFleet(readings);
    expect(fleet).toMatchObject({ configuredTanks: 3, calibratedTanks: 2, liveTanks: 1 });
    expect(fleet.totalCapacityLitres).toBeCloseTo(3600);
    expect(fleet.currentLitres).toBeCloseTo(900);
    expect(fleet.liveCapacityLitres).toBeCloseTo(1800);
    expect(fleet.fillPercent).toBeCloseTo(50);
    expect(readings[1].unavailableReason).toMatch(/Stale/);
    expect(readings[2].unavailableReason).toMatch(/calibration required/i);
  });

  it('reports nothing for an empty dataset', () => {
    expect(summarizeFleet([])).toMatchObject({ configuredTanks: 0, totalCapacityLitres: null, currentLitres: null, fillPercent: null });
  });
});

describe('cross-page consistency', () => {
  it('dashboard card, trend, history and alerts agree on the same reading', () => {
    const node = nodeFrom('Node1', [[20, 150], [5, 175]]); // latest 175 cm → 0.25 m → 250 L
    const current = currentTankReading(tank, [node]);
    const trend = buildDashboardTrend(node, [tank], NOW, '24h', 'volume');
    const series = buildTankSeries(node, [tank], NOW);
    expect(current.calculation.currentLitres).toBeCloseTo(250);
    expect(trend.data[trend.data.length - 1].value).toBe(current.calculation.currentLitres);
    expect(series.points[series.points.length - 1].litres).toBe(current.calculation.currentLitres);
    expect(series.points[series.points.length - 1].percent).toBe(current.calculation.waterPercent);
    const lowAlert = deriveCurrentAlerts([node], [tank]).find((alert) => alert.type === 'low-water');
    expect(lowAlert?.message).toContain(`${current.calculation.waterPercent?.toFixed(1)}%`);
  });

  it('offline nodes produce no current volume, alerts or pump state anywhere', () => {
    const node = { ...nodeFrom('Node1', [[5, 175]]), status: 'offline' as const };
    node.latest = { ...node.latest!, raw: { ...node.latest!.raw, PumpStatus: 'ON' } };
    expect(currentTankReading(tank, [node]).calculation.currentLitres).toBeNull();
    expect(deriveCurrentAlerts([node], [tank]).map((alert) => alert.type)).toEqual(['offline']);
    expect(readReportedPumpState(node)).toMatchObject({ state: 'ON', current: false });
    // history is still shown on the trend (it is genuine), only "current" is withheld
    expect(buildDashboardTrend(node, [tank], NOW, '24h', 'volume').data).toHaveLength(1);
  });

  it('active-alert counts come from stored notification state once loaded', () => {
    const alert = deriveCurrentAlerts([nodeFrom('Node1', [[5, 175]])], [tank])[0];
    const stored = nextAlertRecord(null, alert, { now: NOW, name: 'Rooftop', property: 'Site', evaluable: true })!;
    const notifications = parseNotificationCollection({ [`alert:${alert.id}`]: { ...stored, acknowledged: true } });
    const summary = summarizeActiveAlerts(notifications, 'ready', 99);
    expect(summary).toEqual({ active: 1, unacknowledged: 0, unread: 1, source: 'stored' });
    expect(summary.active).toBe(countNotifications(notifications).active);
    expect(summarizeActiveAlerts([], 'error', 2)).toEqual({ active: 2, unacknowledged: null, unread: null, source: 'live' });
    expect(summarizeActiveAlerts(notifications, 'loading', 3).source).toBe('live');
  });
});

describe('CSV spreadsheet sanitization', () => {
  it('keeps plain negative and signed numbers numeric', () => {
    for (const value of ['-3.5', '-12', '+2', '-0.25', '-.5', '-1.2e-3', '3.14']) {
      expect(sanitizeForSpreadsheet(value)).toBe(value);
    }
  });

  it('still neutralizes formulas and look-alikes', () => {
    for (const value of ['=SUM(A1:A2)', '+1+1', '-1+2', '-A1', '@cmd', '-2-3', '-1e', '\t=1', '\r=1', '=1', '- 3', '-1,5']) {
      expect(sanitizeForSpreadsheet(value)).toBe(`'${value}`);
    }
  });

  it('leaves non-strings and ordinary text unchanged', () => {
    expect(sanitizeForSpreadsheet(-3.5)).toBe(-3.5);
    expect(sanitizeForSpreadsheet(null)).toBeNull();
    expect(sanitizeForSpreadsheet('Tank A')).toBe('Tank A');
    expect(sanitizeForSpreadsheet('')).toBe('');
  });
});
