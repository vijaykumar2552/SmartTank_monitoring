import { describe, expect, it } from 'vitest';
import {
  analyzeCoverage, buildTankSeries, cleanHistory, DAY_MS, estimateVolumeChange, istDateBoundary, istDateKey,
  istWeekKey, latestTimestampedRecord, summarizeByCalendar, summarizeNumbers, summarizePeriod, toTankPoints,
  type TankPoint,
} from './tankAnalytics';
import { calculateTankVolume, calculateUsableCapacityLitres } from './tankCalibration';
import { normalizeSensorNode, SENSOR_STALE_THRESHOLD_MS } from './sensorNodes';
import type { SensorNode, SensorNodeRecord, TankConfiguration } from '../types';

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0); // 15 Jan 2026 17:30 IST
const MIN = 60_000;

/** 1 m × 1 m × 2 m tank, top-mounted distance sensor in cm: empty 200, full 20 → litres = (200 − Level) × 10, capacity 1800 L. */
function config(overrides: Partial<TankConfiguration> = {}): TankConfiguration {
  return {
    id: 'tank-a', name: 'Tank A', property: 'Site 1', location: '', nodeId: 'Node1',
    geometry: 'rectangular', dimensionUnit: 'm', length: 1, width: 1, diameter: null, height: 2,
    levelMeaning: 'distance-to-water', sensorUnit: 'cm', sensorMount: 'top', emptyReference: 200, fullReference: 20,
    lowWaterThresholdPercent: null, highWaterThresholdPercent: null, batteryUnit: null, lowBatteryThreshold: null,
    calibrationConfirmed: true, updatedAt: 1, updatedBy: 'test', ...overrides,
  };
}

function rec(key: string, timestamp: number | null, level: number | null, battery: number | null = null): SensorNodeRecord {
  return {
    key, timestampRaw: timestamp, timestamp, levelRaw: level, level, batteryRaw: battery, battery,
    temperatureC: null, humidityPercent: null, phRaw: null, ph: null, tdsRaw: null, tds: null,
    flowRateRaw: null, flowRate: null, raw: {},
  };
}

function node(id: string, history: SensorNodeRecord[]): SensorNode {
  const latest = [...history].filter((r) => r.timestamp !== null).sort((a, b) => (a.timestamp as number) - (b.timestamp as number)).pop() ?? null;
  return { id, path: `/${id}`, status: 'online', latest, history, error: null };
}

/** Level that gives `litres` in the fixture tank. */
const levelFor = (litres: number) => 200 - litres / 10;

function points(litresSeries: number[], start: number, stepMs: number, cfg = config()): TankPoint[] {
  const readings = litresSeries.map((litres, i) => ({
    timestamp: start + i * stepMs, key: String(i), level: levelFor(litres), levelRaw: levelFor(litres), battery: null, batteryRaw: null,
  }));
  return toTankPoints(readings, cfg);
}

describe('IST calendar boundaries', () => {
  it('assigns readings to IST days, not UTC days', () => {
    expect(istDateKey(Date.UTC(2026, 0, 15, 18, 29, 59))).toBe('2026-01-15'); // 23:59:59 IST
    expect(istDateKey(Date.UTC(2026, 0, 15, 18, 30, 0))).toBe('2026-01-16'); // 00:00 IST next day
  });

  it('starts weeks on Monday in IST', () => {
    expect(istWeekKey(Date.UTC(2026, 0, 15, 6))).toBe('2026-01-12'); // Thursday
    expect(istWeekKey(Date.UTC(2026, 0, 18, 17, 30))).toBe('2026-01-12'); // Sunday 23:00 IST
    expect(istWeekKey(Date.UTC(2026, 0, 18, 18, 40))).toBe('2026-01-19'); // Monday 00:10 IST
  });

  it('computes inclusive IST date-range boundaries and rejects malformed dates', () => {
    expect(istDateBoundary('2026-01-15')).toBe(Date.UTC(2026, 0, 14, 18, 30));
    expect(istDateBoundary('2026-01-15', true)).toBe(Date.UTC(2026, 0, 15, 18, 30) - 1);
    expect(istDateBoundary('2026-02-30')).toBeNull();
    expect(istDateBoundary('')).toBeNull();
  });
});

describe('history cleaning', () => {
  it('keeps one copy of exact duplicates and orders by timestamp', () => {
    const t = NOW - 60 * MIN;
    const { readings, quality } = cleanHistory([rec('b', t + MIN, 100), rec('a', t, 110), rec('c', t, 110)], NOW);
    expect(readings.map((r) => r.timestamp)).toEqual([t, t + MIN]);
    expect(quality.duplicateRecords).toBe(1);
  });

  it('excludes all records at a timestamp with conflicting levels instead of guessing', () => {
    const t = NOW - 60 * MIN;
    const { readings, quality } = cleanHistory([rec('a', t, 110), rec('b', t, 150), rec('c', t + MIN, 100)], NOW);
    expect(readings.map((r) => r.level)).toEqual([100]);
    expect(quality.conflictingTimestamps).toBe(1);
    expect(quality.conflictingRecords).toBe(2);
  });

  it('excludes future-stamped and untimestamped records and counts them', () => {
    const { readings, quality } = cleanHistory([rec('a', null, 100), rec('b', NOW + 60 * MIN, 100), rec('c', NOW - MIN, 100)], NOW);
    expect(readings).toHaveLength(1);
    expect(quality.untimestamped).toBe(1);
    expect(quality.futureTimestamps).toBe(1);
  });

  it('detects records stored out of time order (by Firebase key order)', () => {
    const t = NOW - 60 * MIN;
    const { readings, quality } = cleanHistory([rec('k1', t + 2 * MIN, 100), rec('k2', t, 100), rec('k3', t + 3 * MIN, 100)], NOW);
    expect(quality.outOfOrderRecords).toBe(1);
    expect(readings.map((r) => r.timestamp)).toEqual([t, t + 2 * MIN, t + 3 * MIN]);
  });

  it('keeps invalid levels as missing (null), never zero, and counts them', () => {
    const { readings, quality } = cleanHistory([rec('a', NOW - 2 * MIN, null), rec('b', NOW - MIN, 100)], NOW);
    expect(readings[0].level).toBeNull();
    expect(quality.invalidLevel).toBe(1);
    expect(quality.validReadings).toBe(1);
    expect(summarizeNumbers(readings.map((r) => r.level))).toEqual({ count: 1, min: 100, max: 100, average: 100 });
    expect(summarizeNumbers([null, null])).toBeNull();
  });

  it('filters to an inclusive date range', () => {
    const from = istDateBoundary('2026-01-15') as number;
    const to = istDateBoundary('2026-01-15', true) as number;
    const { readings } = cleanHistory([rec('a', from - 1, 1), rec('b', from, 2), rec('c', to, 3), rec('d', to + 1, 4)], to + DAY_MS * 2, { from, to });
    expect(readings.map((r) => r.level)).toEqual([2, 3]);
  });

  it('finds the latest reading by timestamp, not array position, and ignores future stamps', () => {
    const n = node('Node1', [rec('a', NOW - MIN, 50), rec('b', NOW - 10 * MIN, 60), rec('c', NOW + DAY_MS, 70)]);
    expect(latestTimestampedRecord(n, NOW)?.level).toBe(50);
  });
});

describe('calibrated volume', () => {
  it('uses the Phase 1 calibration and matches calculateTankVolume exactly', () => {
    const [point] = points([900], NOW - MIN, MIN);
    const direct = calculateTankVolume(levelFor(900), config());
    expect(point.litres).toBeCloseTo(900, 6);
    expect(point.litres).toBe(direct.currentLitres);
    expect(point.percent).toBe(direct.waterPercent);
    expect(point.percent).toBeCloseTo(50, 6);
  });

  it('produces no volume without a tank, without confirmed calibration, or outside the range', () => {
    const reading = { timestamp: NOW, key: 'a', level: 110, levelRaw: 110, battery: null, batteryRaw: null };
    expect(toTankPoints([reading], null)[0]).toMatchObject({ volumeStatus: 'no-tank-configured', litres: null, percent: null });
    expect(toTankPoints([reading], config({ calibrationConfirmed: false }))[0]).toMatchObject({ litres: null, percent: null });
    expect(toTankPoints([reading], config({ dimensionUnit: null }))[0]).toMatchObject({ volumeStatus: 'calibration-required', litres: null });
    expect(toTankPoints([{ ...reading, level: 400 }], config())[0]).toMatchObject({ volumeStatus: 'out-of-calibration-range', litres: null });
    expect(toTankPoints([{ ...reading, level: null }], config())[0]).toMatchObject({ volumeStatus: 'reading-unavailable', litres: null });
  });
});

describe('tank separation', () => {
  it('never mixes readings or configuration between nodes', () => {
    const configurations = [config(), config({ id: 'tank-b', name: 'Tank B', nodeId: 'Node2', length: 2 })];
    const n1 = node('Node1', [rec('a', NOW - MIN, 110)]);
    const n2 = node('Node2', [rec('a', NOW - MIN, 110), rec('b', NOW - 2 * MIN, 120)]);
    const s1 = buildTankSeries(n1, configurations, NOW);
    const s2 = buildTankSeries(n2, configurations, NOW);
    expect(s1.configuration?.id).toBe('tank-a');
    expect(s2.configuration?.id).toBe('tank-b');
    expect(s1.points).toHaveLength(1);
    expect(s2.points).toHaveLength(2);
    expect(s1.points[0].litres).toBeCloseTo(900, 6);
    expect(s2.points[1].litres).toBeCloseTo(1800, 6); // same Level, twice the floor area
    const s3 = buildTankSeries(node('Node3', [rec('a', NOW, 110)]), configurations, NOW);
    expect(s3.configuration).toBeNull();
    expect(s3.points[0].litres).toBeNull();
  });
});

describe('coverage and gaps', () => {
  it('reports gaps longer than the stale threshold, including leading and trailing', () => {
    const range = { from: NOW - 4 * 60 * MIN, to: NOW };
    const ts = [0, 5, 10, 15].map((m) => range.from + 60 * MIN + m * MIN).concat([range.from + 200 * MIN]);
    const result = analyzeCoverage(ts, range, NOW, SENSOR_STALE_THRESHOLD_MS);
    expect(result.gaps.map((g) => g.position)).toEqual(['leading', 'between', 'trailing']);
    expect(result.gaps[1].durationMs).toBe(125 * MIN);
    expect(result.longestGap?.durationMs).toBe(125 * MIN);
    expect(result.ratio).toBeCloseTo(1 - (60 + 125 + 40) / 240, 6);
    expect(result.medianIntervalMs).toBe(5 * MIN);
  });

  it('treats an empty period as fully uncovered and clips future range ends to now', () => {
    const empty = analyzeCoverage([], { from: NOW - 60 * MIN, to: NOW + DAY_MS }, NOW);
    expect(empty.ratio).toBe(0);
    expect(empty.to).toBe(NOW);
    expect(empty.gaps[0].durationMs).toBe(60 * MIN);
  });
});

describe('volume change estimate', () => {
  const capacity = calculateUsableCapacityLitres(config()) as number;
  const start = NOW - 60 * MIN;
  const range = { from: start, to: NOW };

  it('requires a confirmed calibration', () => {
    expect(estimateVolumeChange(points([1000, 900], start, MIN), range, NOW, null).status).toBe('calibration-required');
  });

  it('refuses to estimate from too few, too short or too sparse readings', () => {
    expect(estimateVolumeChange(points([1000, 900, 800], start, 20 * MIN), range, NOW, capacity))
      .toMatchObject({ status: 'insufficient-data', observedDrawdownLitres: null });
    const short = estimateVolumeChange(points([1000, 990, 980, 970, 960, 950], NOW - 10 * MIN, 2 * MIN), range, NOW, capacity);
    expect(short.status).toBe('insufficient-data');
    expect(short.reason).toMatch(/span/);
    const day = { from: NOW - DAY_MS, to: NOW };
    const sparse = estimateVolumeChange(points([1000, 990, 980, 970, 960, 950, 940, 930, 920, 910, 900, 890, 880], start, 5 * MIN), day, NOW, capacity);
    expect(sparse.status).toBe('insufficient-data');
    expect(sparse.reason).toMatch(/cover/);
  });

  it('sums observed drawdown and inflow from calibrated readings', () => {
    const series = [1000, 980, 960, 940, 920, 900, 1100, 1100, 1080, 1060, 1040, 1020, 1000];
    const result = estimateVolumeChange(points(series, start, 5 * MIN), range, NOW, capacity);
    expect(result.status).toBe('estimated');
    expect(result.observedDrawdownLitres).toBeCloseTo(100 + 100, 6);
    expect(result.observedInflowLitres).toBeCloseTo(200, 6);
    expect(result.netChangeLitres).toBeCloseTo(0, 6);
  });

  it('does not count sensor noise below the deadband as usage', () => {
    const noisy = [1000, 1005, 995, 1004, 996, 1003, 997, 1002, 998, 1001, 999, 1000, 1000];
    const result = estimateVolumeChange(points(noisy, start, 5 * MIN), range, NOW, capacity);
    expect(result.status).toBe('estimated');
    expect(result.observedDrawdownLitres).toBe(0);
    expect(result.observedInflowLitres).toBe(0);
  });

  it('does not count changes across a reading gap (no interpolation)', () => {
    const day = { from: NOW - 3 * 60 * MIN, to: NOW };
    const early = points([1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000], day.from, 5 * MIN);
    const late = points([500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500], day.from + 120 * MIN, 5 * MIN);
    const result = estimateVolumeChange([...early, ...late], day, NOW, capacity, { minCoverage: 0.5 });
    expect(result.status).toBe('estimated');
    expect(result.observedDrawdownLitres).toBe(0);
    expect(result.skippedIntervals).toBe(1);
    expect(result.netChangeLitres).toBeCloseTo(-500, 6); // the measured difference is still reported separately
  });
});

describe('summaries and report consistency', () => {
  it('splits daily summaries at IST midnight and keeps totals consistent', () => {
    const midnight = istDateBoundary('2026-01-15') as number;
    const series = points([900, 800, 700, 600], midnight - 10 * MIN, 5 * MIN);
    const days = summarizeByCalendar(series, 'day', NOW, 1800);
    expect(days.map((d) => d.key)).toEqual(['2026-01-15', '2026-01-14']);
    expect(days[1].summary.readings + days[0].summary.readings).toBe(series.length);
    expect(days[1].summary.litres?.max).toBeCloseTo(900, 6);
    expect(days[0].summary.litres?.min).toBeCloseTo(600, 6);
    const whole = summarizePeriod(series, { from: midnight - DAY_MS, to: NOW }, NOW);
    expect(whole.litres?.min).toBeCloseTo(Math.min(...days.map((d) => d.summary.litres?.min as number)), 6);
    expect(whole.litres?.max).toBeCloseTo(Math.max(...days.map((d) => d.summary.litres?.max as number)), 6);
  });

  it('gives the same latest volume as the Dashboard calculation for an online node', () => {
    const raw = { a: { Level: 130, TimestampIST: '15-01-2026 17:20:00' }, b: { Level: 120, TimestampIST: '15-01-2026 17:25:00' } };
    const n = normalizeSensorNode('Node1', raw, NOW);
    const series = buildTankSeries(n, [config()], NOW);
    const latestPoint = series.points[series.points.length - 1];
    expect(latestPoint.litres).toBe(calculateTankVolume(n.latest?.level ?? null, config()).currentLitres);
    expect(latestPoint.litres).toBeCloseTo(800, 6);
  });

  it('handles empty datasets without inventing values', () => {
    const summary = summarizePeriod([], { from: NOW - DAY_MS, to: NOW }, NOW);
    expect(summary).toMatchObject({ readings: 0, litres: null, percent: null, rawLevel: null, firstReadingAt: null });
    expect(summary.coverage.ratio).toBe(0);
    expect(summarizeByCalendar([], 'week', NOW, 1800)).toEqual([]);
  });
});
