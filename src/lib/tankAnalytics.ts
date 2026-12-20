import type { SensorNode, SensorNodeRecord, SensorNodeStatus, TankConfiguration } from '../types';
import {
  calculateTankVolume, calculateUsableCapacityLitres, type TankCalculationStatus, type TankVolumeCalculation,
} from './tankCalibration';
import { SENSOR_OFFLINE_THRESHOLD_MS, SENSOR_STALE_THRESHOLD_MS } from './sensorNodes';

/**
 * Phase 5 shared analytics
 * ========================
 * Pure functions used by Analytics, Reports and Insights so that every page shows
 * the same numbers. Layers are kept separate:
 *
 *   SensorNodeRecord  – raw record from Firebase (never modified)
 *   CleanReading      – one timestamped record per instant, after de-duplication
 *   TankPoint         – a clean reading plus the Phase 1 calibrated volume (or why none)
 *   PeriodSummary     – derived min/max/average/coverage for a period
 *   VolumeChangeEstimate – an ESTIMATE, produced only when the data supports it
 *
 * Rules: missing readings are never zero, nothing is interpolated, tanks are never
 * mixed, and volume always comes from `calculateTankVolume` (never from a percentage).
 * All calendar boundaries are IST (UTC+05:30, no daylight saving).
 */

export const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;
export const DAY_MS = 24 * 60 * 60_000;
/** Readings this far in the future are treated as clock errors (same tolerance as node status). */
export const FUTURE_TOLERANCE_MS = 5 * 60_000;
/** An interval between readings longer than this is a gap (the dashboard's stale window). */
export const DEFAULT_GAP_THRESHOLD_MS = SENSOR_STALE_THRESHOLD_MS;
export { SENSOR_OFFLINE_THRESHOLD_MS, SENSOR_STALE_THRESHOLD_MS };

// ---------------------------------------------------------------------------
// IST calendar helpers
// ---------------------------------------------------------------------------

/** YYYY-MM-DD of the IST calendar day containing `timestamp`. */
export function istDateKey(timestamp: number): string {
  return new Date(timestamp + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** YYYY-MM-DD of the Monday (IST) starting the week containing `timestamp`. */
export function istWeekKey(timestamp: number): string {
  const shifted = new Date(timestamp + IST_OFFSET_MS);
  const daysSinceMonday = (shifted.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() - daysSinceMonday))
    .toISOString().slice(0, 10);
}

/**
 * Epoch ms of the start of an IST calendar date (YYYY-MM-DD), or of its last
 * millisecond when `endOfDay` is true. Returns null for malformed dates.
 */
export function istDateBoundary(date: string, endOfDay = false): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  const start = Date.UTC(year, month - 1, day) - IST_OFFSET_MS;
  return endOfDay ? start + DAY_MS - 1 : start;
}

/** Human-readable IST date-time, e.g. "15 Jan 2026, 17:29 IST". */
export function formatIst(timestamp: number | null, withSeconds = false): string {
  if (timestamp === null || !Number.isFinite(timestamp)) return '—';
  return `${new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', ...(withSeconds ? { second: '2-digit' } : {}), hour12: false,
  }).format(new Date(timestamp))} IST`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 48) return rest ? `${hours} h ${rest} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days} d ${restHours} h` : `${days} d`;
}

// ---------------------------------------------------------------------------
// History cleaning
// ---------------------------------------------------------------------------

export interface CleanReading {
  timestamp: number;
  key: string;
  /** Parsed numeric Level, or null when the stored value is missing/non-numeric. */
  level: number | null;
  levelRaw: unknown;
  battery: number | null;
  batteryRaw: unknown;
}

export interface HistoryQuality {
  /** All records in the node (before range filtering). */
  totalRecords: number;
  /** Records without a parseable timestamp — they cannot be placed in any period. */
  untimestamped: number;
  /** Records stamped more than FUTURE_TOLERANCE_MS after `now` — excluded as clock errors. */
  futureTimestamps: number;
  /** Extra copies of an identical reading at the same timestamp (one copy is kept). */
  duplicateRecords: number;
  /** Timestamps carrying different Level values; all copies are excluded (cannot tell which is right). */
  conflictingTimestamps: number;
  conflictingRecords: number;
  /** Records stored (by Firebase key order) after a record with a later timestamp. */
  outOfOrderRecords: number;
  /** Records in range whose Level is missing or non-numeric. */
  invalidLevel: number;
  /** Unique, timestamped readings inside the range (valid or not). */
  readingsInRange: number;
  /** Readings in range with a numeric Level. */
  validReadings: number;
}

export interface CleanHistory {
  readings: CleanReading[];
  quality: HistoryQuality;
}

export interface TimeRange {
  from: number;
  to: number;
}

/** Firebase orders numeric-looking keys numerically before other keys, which sort lexicographically. */
function compareFirebaseKeys(a: string, b: string): number {
  const numericA = /^-?\d+$/.test(a);
  const numericB = /^-?\d+$/.test(b);
  if (numericA && numericB) return Number(a) - Number(b);
  if (numericA) return -1;
  if (numericB) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b));
}

/**
 * De-duplicates and orders a node's history and reports every data-quality issue found.
 * Only timestamped, non-future, non-conflicting records inside `range` are returned.
 */
export function cleanHistory(records: SensorNodeRecord[], now: number, range?: TimeRange): CleanHistory {
  const quality: HistoryQuality = {
    totalRecords: records.length, untimestamped: 0, futureTimestamps: 0, duplicateRecords: 0,
    conflictingTimestamps: 0, conflictingRecords: 0, outOfOrderRecords: 0, invalidLevel: 0,
    readingsInRange: 0, validReadings: 0,
  };

  let latestSeen = -Infinity;
  [...records].sort((a, b) => compareFirebaseKeys(a.key, b.key)).forEach((record) => {
    if (record.timestamp === null) return;
    if (record.timestamp < latestSeen) quality.outOfOrderRecords += 1;
    latestSeen = Math.max(latestSeen, record.timestamp);
  });

  const byTimestamp = new Map<number, SensorNodeRecord[]>();
  records.forEach((record) => {
    if (record.timestamp === null || !Number.isFinite(record.timestamp)) {
      quality.untimestamped += 1;
      return;
    }
    if (record.timestamp > now + FUTURE_TOLERANCE_MS) {
      quality.futureTimestamps += 1;
      return;
    }
    const group = byTimestamp.get(record.timestamp);
    if (group) group.push(record);
    else byTimestamp.set(record.timestamp, [record]);
  });

  const readings: CleanReading[] = [];
  byTimestamp.forEach((group, timestamp) => {
    const first = group[0];
    if (group.length > 1) {
      const conflicting = group.some((record) => !sameValue(record.level, first.level));
      if (conflicting) {
        quality.conflictingTimestamps += 1;
        quality.conflictingRecords += group.length;
        return;
      }
      quality.duplicateRecords += group.length - 1;
    }
    if (range && (timestamp < range.from || timestamp > range.to)) return;
    readings.push({
      timestamp, key: first.key, level: first.level, levelRaw: first.levelRaw,
      battery: first.battery, batteryRaw: first.batteryRaw,
    });
  });

  readings.sort((a, b) => a.timestamp - b.timestamp);
  quality.readingsInRange = readings.length;
  quality.validReadings = readings.filter((reading) => reading.level !== null).length;
  quality.invalidLevel = quality.readingsInRange - quality.validReadings;
  return { readings, quality };
}

/** Newest reading by timestamp (not by array position), ignoring future-stamped records. */
export function latestTimestampedRecord(node: SensorNode | undefined, now: number): SensorNodeRecord | null {
  if (!node) return null;
  let best: SensorNodeRecord | null = null;
  const candidates = node.history.length > 0 ? node.history : node.latest ? [node.latest] : [];
  for (const record of candidates) {
    if (record.timestamp === null || record.timestamp > now + FUTURE_TOLERANCE_MS) continue;
    if (best === null || (best.timestamp ?? -Infinity) < record.timestamp) best = record;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Calibrated points
// ---------------------------------------------------------------------------

export type PointVolumeStatus = TankCalculationStatus | 'no-tank-configured';

export interface TankPoint {
  timestamp: number;
  rawLevel: number | null;
  battery: number | null;
  volumeStatus: PointVolumeStatus;
  /** Calibrated litres from the Phase 1 model; null unless volumeStatus is 'calculated'. */
  litres: number | null;
  /** Percent of usable (full-mark) capacity; null unless volumeStatus is 'calculated'. */
  percent: number | null;
}

/**
 * Applies the tank's CURRENT calibration to each reading. Historical readings taken
 * before a calibration change are converted with today's calibration — callers must say so.
 */
export function toTankPoints(readings: CleanReading[], configuration: TankConfiguration | null): TankPoint[] {
  return readings.map((reading) => {
    if (!configuration) {
      return {
        timestamp: reading.timestamp, rawLevel: reading.level, battery: reading.battery,
        volumeStatus: 'no-tank-configured', litres: null, percent: null,
      };
    }
    const result = calculateTankVolume(reading.level, configuration);
    const calculated = result.status === 'calculated';
    return {
      timestamp: reading.timestamp, rawLevel: reading.level, battery: reading.battery,
      volumeStatus: result.status,
      litres: calculated ? result.currentLitres : null,
      percent: calculated ? result.waterPercent : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Summaries
// ---------------------------------------------------------------------------

export interface NumericSummary {
  count: number;
  min: number;
  max: number;
  average: number;
}

/** Min/max/mean of the finite values only; null when there are none (never zero-filled). */
export function summarizeNumbers(values: Array<number | null>): NumericSummary | null {
  const finite = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (finite.length === 0) return null;
  let min = finite[0];
  let max = finite[0];
  let sum = 0;
  finite.forEach((value) => {
    if (value < min) min = value;
    if (value > max) max = value;
    sum += value;
  });
  return { count: finite.length, min, max, average: sum / finite.length };
}

export interface ReadingGap {
  from: number;
  to: number;
  durationMs: number;
  /** 'leading'/'trailing' gaps run from the range edge to the first/last reading. */
  position: 'leading' | 'between' | 'trailing';
}

export interface CoverageResult {
  /** Range actually assessed: [from, min(to, now)]. */
  from: number;
  to: number;
  spanMs: number;
  gaps: ReadingGap[];
  gapMs: number;
  /** 1 − gapMs/spanMs; 0 when there are no readings. */
  ratio: number;
  longestGap: ReadingGap | null;
  medianIntervalMs: number | null;
}

/**
 * Finds intervals longer than `thresholdMs` with no reading. A reading "covers" the
 * time up to the next reading only when that interval is within the threshold.
 */
export function analyzeCoverage(
  timestamps: number[],
  range: TimeRange,
  now: number,
  thresholdMs = DEFAULT_GAP_THRESHOLD_MS
): CoverageResult {
  const to = Math.min(range.to, now);
  const from = Math.min(range.from, to);
  const spanMs = Math.max(0, to - from);
  const sorted = timestamps.filter((t) => t >= from && t <= to).sort((a, b) => a - b);
  const gaps: ReadingGap[] = [];
  if (sorted.length === 0) {
    if (spanMs > 0) gaps.push({ from, to, durationMs: spanMs, position: 'leading' });
  } else {
    if (sorted[0] - from > thresholdMs) gaps.push({ from, to: sorted[0], durationMs: sorted[0] - from, position: 'leading' });
    for (let i = 1; i < sorted.length; i += 1) {
      const interval = sorted[i] - sorted[i - 1];
      if (interval > thresholdMs) gaps.push({ from: sorted[i - 1], to: sorted[i], durationMs: interval, position: 'between' });
    }
    const last = sorted[sorted.length - 1];
    if (to - last > thresholdMs) gaps.push({ from: last, to, durationMs: to - last, position: 'trailing' });
  }
  const gapMs = gaps.reduce((sum, gap) => sum + gap.durationMs, 0);
  const intervals = sorted.slice(1).map((t, i) => t - sorted[i]).sort((a, b) => a - b);
  const medianIntervalMs = intervals.length === 0
    ? null
    : intervals.length % 2 === 1
      ? intervals[(intervals.length - 1) / 2]
      : (intervals[intervals.length / 2 - 1] + intervals[intervals.length / 2]) / 2;
  return {
    from, to, spanMs, gaps, gapMs,
    ratio: sorted.length === 0 || spanMs === 0 ? 0 : Math.max(0, Math.min(1, 1 - gapMs / spanMs)),
    longestGap: gaps.reduce<ReadingGap | null>((longest, gap) => (!longest || gap.durationMs > longest.durationMs ? gap : longest), null),
    medianIntervalMs,
  };
}

export interface PeriodSummary {
  from: number;
  to: number;
  readings: number;
  firstReadingAt: number | null;
  lastReadingAt: number | null;
  rawLevel: NumericSummary | null;
  battery: NumericSummary | null;
  /** Calibrated litres (derived from measured readings via Phase 1 calibration). */
  litres: NumericSummary | null;
  percent: NumericSummary | null;
  calibratedReadings: number;
  outOfCalibrationRange: number;
  invalidLevel: number;
  coverage: CoverageResult;
}

export function summarizePeriod(
  points: TankPoint[],
  range: TimeRange,
  now: number,
  thresholdMs = DEFAULT_GAP_THRESHOLD_MS
): PeriodSummary {
  const inRange = points.filter((point) => point.timestamp >= range.from && point.timestamp <= range.to);
  return {
    from: range.from,
    to: range.to,
    readings: inRange.length,
    firstReadingAt: inRange[0]?.timestamp ?? null,
    lastReadingAt: inRange[inRange.length - 1]?.timestamp ?? null,
    rawLevel: summarizeNumbers(inRange.map((point) => point.rawLevel)),
    battery: summarizeNumbers(inRange.map((point) => point.battery)),
    litres: summarizeNumbers(inRange.map((point) => point.litres)),
    percent: summarizeNumbers(inRange.map((point) => point.percent)),
    calibratedReadings: inRange.filter((point) => point.volumeStatus === 'calculated').length,
    outOfCalibrationRange: inRange.filter((point) => point.volumeStatus === 'out-of-calibration-range').length,
    invalidLevel: inRange.filter((point) => point.rawLevel === null).length,
    coverage: analyzeCoverage(inRange.map((point) => point.timestamp), range, now, thresholdMs),
  };
}

export interface CalendarPeriod {
  /** YYYY-MM-DD of the IST day, or of the Monday starting the IST week. */
  key: string;
  label: string;
  range: TimeRange;
  summary: PeriodSummary;
  change: VolumeChangeEstimate;
}

/** IST daily or weekly (Monday-start) buckets that contain at least one reading. */
export function summarizeByCalendar(
  points: TankPoint[],
  granularity: 'day' | 'week',
  now: number,
  capacityLitres: number | null,
  thresholdMs = DEFAULT_GAP_THRESHOLD_MS
): CalendarPeriod[] {
  const keys = new Set(points.map((point) => (granularity === 'day' ? istDateKey(point.timestamp) : istWeekKey(point.timestamp))));
  return Array.from(keys).sort().reverse().map((key) => {
    const from = istDateBoundary(key) as number;
    const range = { from, to: from + (granularity === 'day' ? DAY_MS : 7 * DAY_MS) - 1 };
    return {
      key,
      label: granularity === 'day' ? key : `Week of ${key}`,
      range,
      summary: summarizePeriod(points, range, now, thresholdMs),
      change: estimateVolumeChange(points, range, now, capacityLitres, { maxGapMs: thresholdMs }),
    };
  });
}

// ---------------------------------------------------------------------------
// Volume change estimate (drawdown / inflow)
// ---------------------------------------------------------------------------

export interface VolumeChangeOptions {
  /** Consecutive calibrated readings further apart than this are not compared. */
  maxGapMs?: number;
  minCalibratedReadings?: number;
  /** Minimum share of the assessed period covered by calibrated readings. */
  minCoverage?: number;
  minSpanMs?: number;
  /** Changes smaller than this share of usable capacity are treated as sensor noise. */
  deadbandFraction?: number;
}

export const VOLUME_CHANGE_DEFAULTS: Required<VolumeChangeOptions> = {
  maxGapMs: DEFAULT_GAP_THRESHOLD_MS,
  minCalibratedReadings: 6,
  minCoverage: 0.5,
  minSpanMs: 60 * 60_000,
  deadbandFraction: 0.01,
};

export interface VolumeChangeEstimate {
  status: 'estimated' | 'insufficient-data' | 'calibration-required';
  reason: string | null;
  /** Sum of observed level falls (L). A LOWER BOUND on usage: inflow during use hides drawdown. */
  observedDrawdownLitres: number | null;
  /** Sum of observed level rises (L), e.g. refills. */
  observedInflowLitres: number | null;
  /** Last calibrated volume minus first calibrated volume in the period (measured difference). */
  netChangeLitres: number | null;
  deadbandLitres: number | null;
  calibratedReadings: number;
  comparedIntervals: number;
  skippedIntervals: number;
  coverageRatio: number;
  firstAt: number | null;
  lastAt: number | null;
}

/**
 * Estimates drawdown and inflow from calibrated volume, using a hysteresis deadband so
 * sensor noise is not counted as usage. Intervals longer than `maxGapMs` break the
 * series (no interpolation across gaps). Returns 'insufficient-data' with a reason
 * rather than a misleading figure when readings are sparse.
 */
export function estimateVolumeChange(
  points: TankPoint[],
  range: TimeRange,
  now: number,
  capacityLitres: number | null,
  options: VolumeChangeOptions = {}
): VolumeChangeEstimate {
  const settings = { ...VOLUME_CHANGE_DEFAULTS, ...options };
  const calibrated = points.filter((point) =>
    point.timestamp >= range.from && point.timestamp <= range.to && point.litres !== null);
  const coverage = analyzeCoverage(calibrated.map((point) => point.timestamp), range, now, settings.maxGapMs);
  const base: VolumeChangeEstimate = {
    status: 'insufficient-data', reason: null, observedDrawdownLitres: null, observedInflowLitres: null,
    netChangeLitres: null, deadbandLitres: null, calibratedReadings: calibrated.length,
    comparedIntervals: 0, skippedIntervals: 0, coverageRatio: coverage.ratio,
    firstAt: calibrated[0]?.timestamp ?? null, lastAt: calibrated[calibrated.length - 1]?.timestamp ?? null,
  };
  if (capacityLitres === null || capacityLitres <= 0) {
    return { ...base, status: 'calibration-required', reason: 'The tank has no confirmed calibration, so volume changes cannot be calculated.' };
  }
  const deadbandLitres = capacityLitres * settings.deadbandFraction;
  const withDeadband = { ...base, deadbandLitres };
  if (calibrated.length < settings.minCalibratedReadings) {
    return { ...withDeadband, reason: `Needs at least ${settings.minCalibratedReadings} calibrated readings in the period; ${calibrated.length} available.` };
  }
  const spanMs = calibrated[calibrated.length - 1].timestamp - calibrated[0].timestamp;
  if (spanMs < settings.minSpanMs) {
    return { ...withDeadband, reason: `Calibrated readings span only ${formatDuration(spanMs)}; at least ${formatDuration(settings.minSpanMs)} is required.` };
  }
  if (coverage.ratio < settings.minCoverage) {
    return {
      ...withDeadband,
      reason: `Calibrated readings cover ${Math.round(coverage.ratio * 100)}% of the period; at least ${Math.round(settings.minCoverage * 100)}% is required for an estimate.`,
    };
  }

  let drawdown = 0;
  let inflow = 0;
  let compared = 0;
  let skipped = 0;
  let reference = calibrated[0].litres as number;
  for (let i = 1; i < calibrated.length; i += 1) {
    const current = calibrated[i].litres as number;
    if (calibrated[i].timestamp - calibrated[i - 1].timestamp > settings.maxGapMs) {
      skipped += 1;
      reference = current; // restart after a gap; changes across the gap are not counted
      continue;
    }
    compared += 1;
    if (current <= reference - deadbandLitres) {
      drawdown += reference - current;
      reference = current;
    } else if (current >= reference + deadbandLitres) {
      inflow += current - reference;
      reference = current;
    }
  }
  return {
    ...withDeadband,
    status: 'estimated',
    observedDrawdownLitres: drawdown,
    observedInflowLitres: inflow,
    netChangeLitres: (calibrated[calibrated.length - 1].litres as number) - (calibrated[0].litres as number),
    comparedIntervals: compared,
    skippedIntervals: skipped,
  };
}

// ---------------------------------------------------------------------------
// Per-tank assembly
// ---------------------------------------------------------------------------

export interface TankSeries {
  nodeId: string;
  configuration: TankConfiguration | null;
  capacityLitres: number | null;
  history: CleanHistory;
  points: TankPoint[];
}

/** Builds the analysed series for exactly one node and the one tank mapped to it. */
export function buildTankSeries(
  node: SensorNode,
  configurations: TankConfiguration[],
  now: number,
  range?: TimeRange
): TankSeries {
  const configuration = configurations.find((item) => item.nodeId === node.id) ?? null;
  const history = cleanHistory(node.history, now, range);
  return {
    nodeId: node.id,
    configuration,
    capacityLitres: confirmedUsableCapacityLitres(configuration),
    history,
    points: toTankPoints(history.readings, configuration),
  };
}

export function describeVolumeStatus(status: PointVolumeStatus): string {
  switch (status) {
    case 'calculated': return 'Calibrated volume available';
    case 'no-tank-configured': return 'No tank is assigned to this node';
    case 'calibration-required': return 'Calibration required (dimensions, references or confirmation missing)';
    case 'measurement-unverified': return 'Level meaning not verified';
    case 'invalid-calibration': return 'Calibration is invalid';
    case 'reading-unavailable': return 'Level reading missing or non-numeric';
    case 'out-of-calibration-range': return 'Reading outside calibration range';
    default: return status;
  }
}

/** Why a configured tank produces no volume, independent of any single reading. */
export function tankVolumeAvailability(configuration: TankConfiguration | null): PointVolumeStatus {
  if (!configuration) return 'no-tank-configured';
  const status = calculateTankVolume(null, configuration).status;
  return status === 'reading-unavailable' ? 'calculated' : status;
}

// ---------------------------------------------------------------------------
// Current state (single source for "current volume" on every page)
// ---------------------------------------------------------------------------

/** Usable (full-mark) capacity only when the calibration is confirmed; null otherwise. */
export function confirmedUsableCapacityLitres(configuration: TankConfiguration | null): number | null {
  if (!configuration || !configuration.calibrationConfirmed) return null;
  return calculateUsableCapacityLitres(configuration);
}

export interface CurrentTankReading {
  configuration: TankConfiguration;
  node: SensorNode | null;
  nodeStatus: SensorNodeStatus;
  /** True only when the node is online, i.e. the latest reading is fresh. */
  live: boolean;
  /** Phase 1 calculation from the latest reading, or from no reading when the node is not online. */
  calculation: TankVolumeCalculation;
  usableCapacityLitres: number | null;
  /** Why no current volume is shown, or null when it is shown. */
  unavailableReason: string | null;
}

/**
 * The current calibrated state of one tank. A volume is produced only from an ONLINE
 * node's latest reading — stale, offline, errored or unknown nodes never show a current
 * volume. Every page that shows "current" volume uses this function.
 */
export function currentTankReading(configuration: TankConfiguration, nodes: SensorNode[]): CurrentTankReading {
  const node = nodes.find((item) => item.id === configuration.nodeId) ?? null;
  const nodeStatus: SensorNodeStatus = node?.status ?? 'unavailable';
  const live = nodeStatus === 'online';
  const calculation = calculateTankVolume(live ? node?.latest?.level ?? null : null, configuration);
  return {
    configuration, node, nodeStatus, live, calculation,
    usableCapacityLitres: confirmedUsableCapacityLitres(configuration),
    unavailableReason: calculation.status === 'calculated' ? null : describeCurrentVolumeUnavailable(calculation.status, nodeStatus),
  };
}

export function describeCurrentVolumeUnavailable(status: TankCalculationStatus, nodeStatus: SensorNodeStatus): string {
  if (status === 'calibration-required' || status === 'invalid-calibration' || status === 'measurement-unverified') {
    if (status === 'measurement-unverified') return 'Level meaning unverified';
    if (status === 'invalid-calibration') return 'Invalid calibration';
    return 'Tank calibration required';
  }
  if (nodeStatus === 'stale') return 'Stale reading; volume withheld';
  if (nodeStatus === 'offline') return 'Offline; volume withheld';
  if (nodeStatus === 'error') return 'Read error; volume withheld';
  if (nodeStatus === 'loading') return 'Loading…';
  if (nodeStatus === 'unknown') return 'Reading time unknown; volume withheld';
  if (nodeStatus === 'unavailable') return 'No sensor data';
  if (status === 'out-of-calibration-range') return 'Outside calibration range';
  return 'Sensor data unavailable';
}

export interface FleetSummary {
  configuredTanks: number;
  /** Tanks with a confirmed, valid calibration. */
  calibratedTanks: number;
  /** Calibrated tanks with a fresh reading that produced a volume. */
  liveTanks: number;
  /** Sum of usable capacity of all calibrated tanks; null when none are calibrated. */
  totalCapacityLitres: number | null;
  /** Usable capacity of the live tanks only (the denominator of fillPercent). */
  liveCapacityLitres: number | null;
  currentLitres: number | null;
  remainingLitres: number | null;
  /** currentLitres ÷ liveCapacityLitres — never divides by capacity of tanks without a reading. */
  fillPercent: number | null;
}

export function summarizeFleet(readings: CurrentTankReading[]): FleetSummary {
  const calibrated = readings.filter((reading) => reading.usableCapacityLitres !== null);
  const live = readings.filter((reading) => reading.calculation.status === 'calculated');
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const liveCapacity = live.length ? sum(live.map((reading) => reading.calculation.capacityLitres as number)) : null;
  const current = live.length ? sum(live.map((reading) => reading.calculation.currentLitres as number)) : null;
  return {
    configuredTanks: readings.length,
    calibratedTanks: calibrated.length,
    liveTanks: live.length,
    totalCapacityLitres: calibrated.length ? sum(calibrated.map((reading) => reading.usableCapacityLitres as number)) : null,
    liveCapacityLitres: liveCapacity,
    currentLitres: current,
    remainingLitres: live.length ? sum(live.map((reading) => reading.calculation.remainingLitres as number)) : null,
    fillPercent: liveCapacity && current !== null ? (current / liveCapacity) * 100 : null,
  };
}

// ---------------------------------------------------------------------------
// Chart series
// ---------------------------------------------------------------------------

export interface ChartPoint {
  timestamp: number;
  /** null = no value (missing reading or an inserted gap break); never zero-filled. */
  value: number | null;
}

/**
 * Time-ordered chart data with an explicit null point inserted wherever consecutive
 * readings are further apart than `gapMs`, so line charts break instead of
 * interpolating across missing data. Returns [] when there is no value to draw.
 */
export function toChartSeries(
  points: TankPoint[],
  pick: (point: TankPoint) => number | null,
  gapMs = DEFAULT_GAP_THRESHOLD_MS
): ChartPoint[] {
  const ordered = [...points].sort((a, b) => a.timestamp - b.timestamp);
  const data: ChartPoint[] = [];
  let previous: number | null = null;
  for (const point of ordered) {
    if (previous !== null && point.timestamp - previous > gapMs) {
      data.push({ timestamp: previous + 1, value: null });
    }
    const value = pick(point);
    data.push({ timestamp: point.timestamp, value: typeof value === 'number' && Number.isFinite(value) ? value : null });
    previous = point.timestamp;
  }
  return data.some((item) => item.value !== null) ? data : [];
}
