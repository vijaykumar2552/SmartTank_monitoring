import type { SensorNode, TankConfiguration } from '../types';
import {
  buildTankSeries, DAY_MS, DEFAULT_GAP_THRESHOLD_MS, describeVolumeStatus, tankVolumeAvailability, toChartSeries,
  type ChartPoint, type HistoryQuality, type TankPoint, type TimeRange,
} from './tankAnalytics';

/**
 * Dashboard trend data
 * ====================
 * Thin selection layer over the shared Phase 5 analytics: history cleaning
 * (`buildTankSeries`), calibrated volume (`toTankPoints` → `calculateTankVolume`) and
 * gap-breaking chart series (`toChartSeries`). No formula is re-implemented here and
 * nothing is interpolated or filled.
 */

export type TrendRange = '24h' | '7d' | '30d' | 'all';
export type TrendMetric = 'volume' | 'percent' | 'raw';

export const TREND_RANGES: Array<{ id: TrendRange; label: string; ms: number | null }> = [
  { id: '24h', label: '24 h', ms: DAY_MS },
  { id: '7d', label: '7 days', ms: 7 * DAY_MS },
  { id: '30d', label: '30 days', ms: 30 * DAY_MS },
  { id: 'all', label: 'All', ms: null },
];

export function trendTimeRange(range: TrendRange, now: number): TimeRange | undefined {
  const ms = TREND_RANGES.find((item) => item.id === range)?.ms ?? null;
  return ms === null ? undefined : { from: now - ms, to: now };
}

export interface DashboardTrend {
  metric: TrendMetric;
  data: ChartPoint[];
  /** Series name including unit, for tooltip and axis context. */
  label: string;
  format: (value: number) => string;
  /** False when the metric needs a confirmed calibration this tank does not have. */
  metricAvailable: boolean;
  /** Message to show instead of a chart, or null when `data` has values. */
  emptyMessage: string | null;
  /** Readings in range that produced a plotted value. */
  plottedReadings: number;
  /** Intervals between consecutive readings longer than the gap threshold (line breaks). */
  gaps: number;
  quality: HistoryQuality | null;
}

const formatLitres = (value: number) => `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })} L`;
const formatPercent = (value: number) => `${value.toFixed(1)} %`;

export function defaultTrendMetric(configuration: TankConfiguration | null): TrendMetric {
  return tankVolumeAvailability(configuration) === 'calculated' ? 'volume' : 'raw';
}

function pick(metric: TrendMetric): (point: TankPoint) => number | null {
  if (metric === 'volume') return (point) => point.litres;
  if (metric === 'percent') return (point) => point.percent;
  return (point) => point.rawLevel;
}

export function countGaps(points: TankPoint[], gapMs = DEFAULT_GAP_THRESHOLD_MS): number {
  let gaps = 0;
  for (let index = 1; index < points.length; index += 1) {
    if (points[index].timestamp - points[index - 1].timestamp > gapMs) gaps += 1;
  }
  return gaps;
}

export function buildDashboardTrend(
  node: SensorNode | undefined,
  configurations: TankConfiguration[],
  now: number,
  range: TrendRange,
  metric: TrendMetric
): DashboardTrend {
  const configuration = node ? configurations.find((item) => item.nodeId === node.id) ?? null : null;
  const sensorUnit = configuration?.sensorUnit ? ` (${configuration.sensorUnit})` : ' (raw units)';
  const label = metric === 'volume' ? 'Calibrated volume (L)' : metric === 'percent' ? 'Fill level (% of full mark)' : `Level reading${sensorUnit}`;
  const format = metric === 'volume' ? formatLitres : metric === 'percent' ? formatPercent : (value: number) => String(value);
  const base = { metric, label, format, data: [] as ChartPoint[], plottedReadings: 0, gaps: 0 };

  if (!node) {
    return { ...base, metricAvailable: false, emptyMessage: 'Select a sensor node.', quality: null };
  }

  const availability = tankVolumeAvailability(configuration);
  const metricAvailable = metric === 'raw' || availability === 'calculated';
  const series = buildTankSeries(node, configurations, now, trendTimeRange(range, now));
  const quality = series.history.quality;

  if (!metricAvailable) {
    return { ...base, metricAvailable, quality, emptyMessage: `${describeVolumeStatus(availability)}. Volume and percentage trends need a confirmed calibration; the raw Level view is still available.` };
  }

  const data = toChartSeries(series.points, pick(metric));
  const plottedReadings = series.points.filter((point) => {
    const value = pick(metric)(point);
    return typeof value === 'number' && Number.isFinite(value);
  }).length;

  let emptyMessage: string | null = null;
  if (data.length === 0) {
    if (node.status === 'error' && node.error) emptyMessage = node.error;
    else if (quality.totalRecords === 0) emptyMessage = `No history is stored for ${node.id}.`;
    else if (quality.readingsInRange === 0) emptyMessage = 'No timestamped readings in the selected range.';
    else if (metric === 'raw') emptyMessage = 'Readings in this range have no numeric Level value.';
    else emptyMessage = 'No reading in this range produced a calibrated value (missing Level or outside the calibration range).';
  }

  return {
    ...base, metricAvailable, quality, emptyMessage, data, plottedReadings,
    gaps: countGaps(series.points),
  };
}
