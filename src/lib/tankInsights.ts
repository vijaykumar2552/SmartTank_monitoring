import type { SensorNode, TankConfiguration } from '../types';
import {
  analyzeCoverage, buildTankSeries, DAY_MS, DEFAULT_GAP_THRESHOLD_MS, describeVolumeStatus, formatDuration,
  formatIst, SENSOR_OFFLINE_THRESHOLD_MS, tankVolumeAvailability, type TankPoint, type TankSeries,
} from './tankAnalytics';

/**
 * Rule-based tank insights (Phase 5)
 * ==================================
 * These are deterministic rules over stored readings — NOT machine learning and NOT
 * predictions. Every insight carries the evidence it was derived from, the period,
 * why it matters, a suggested action and an evidence-quality grade. Rules never
 * claim a leak, pump failure or hardware fault: level data alone cannot distinguish
 * those from normal use, so findings are described as what was observed.
 */

export type InsightKind =
  | 'no-readings'
  | 'connection-freshness'
  | 'reading-gaps'
  | 'timestamp-quality'
  | 'invalid-levels'
  | 'out-of-calibration-range'
  | 'volume-unavailable'
  | 'repeated-low-water'
  | 'rapid-volume-drop'
  | 'single-reading-spikes'
  | 'unchanged-level';

export type InsightSeverity = 'critical' | 'warning' | 'info';
export type EvidenceQuality = 'strong' | 'moderate' | 'limited';

export interface TankInsight {
  id: string;
  kind: InsightKind;
  severity: InsightSeverity;
  title: string;
  nodeId: string;
  tankId: string | null;
  tankName: string | null;
  /** What was detected, in one sentence. */
  detected: string;
  /** Concrete observations the finding is based on. */
  evidence: string[];
  period: { from: number | null; to: number | null };
  whyItMatters: string;
  suggestedAction: string;
  evidenceQuality: EvidenceQuality;
  evidenceNote: string;
}

export interface InsightOptions {
  windowMs?: number;
  /** Fall of at least this share of usable capacity… */
  rapidDropFraction?: number;
  /** …within this time is reported as a rapid drop. */
  rapidDropWindowMs?: number;
  /** A reading that departs from BOTH neighbours by this share of capacity is a spike… */
  spikeFraction?: number;
  /** …provided the neighbours agree within this share. */
  spikeNeighbourFraction?: number;
  unchangedMinMs?: number;
  unchangedMinReadings?: number;
}

export const INSIGHT_DEFAULTS: Required<InsightOptions> = {
  windowMs: 7 * DAY_MS,
  rapidDropFraction: 0.2,
  rapidDropWindowMs: 60 * 60_000,
  spikeFraction: 0.1,
  spikeNeighbourFraction: 0.02,
  unchangedMinMs: DAY_MS,
  unchangedMinReadings: 12,
};

const SEVERITY_ORDER: Record<InsightSeverity, number> = { critical: 0, warning: 1, info: 2 };

function litres(value: number): string {
  return `${value.toLocaleString('en-IN', { maximumFractionDigits: 0 })} L`;
}

function pct(value: number): string {
  return `${value.toFixed(1)}%`;
}

/** Indices of calibrated readings that jump away from both agreeing neighbours (likely sensor glitches). */
export function findSingleReadingSpikes(
  points: TankPoint[],
  capacityLitres: number,
  options: Pick<Required<InsightOptions>, 'spikeFraction' | 'spikeNeighbourFraction'>,
  maxGapMs = DEFAULT_GAP_THRESHOLD_MS
): number[] {
  const spikes: number[] = [];
  for (let i = 1; i < points.length - 1; i += 1) {
    const [before, current, after] = [points[i - 1], points[i], points[i + 1]];
    if (before.litres === null || current.litres === null || after.litres === null) continue;
    if (current.timestamp - before.timestamp > maxGapMs || after.timestamp - current.timestamp > maxGapMs) continue;
    const neighboursAgree = Math.abs(after.litres - before.litres) <= capacityLitres * options.spikeNeighbourFraction;
    const departBefore = current.litres - before.litres;
    const departAfter = current.litres - after.litres;
    const threshold = capacityLitres * options.spikeFraction;
    if (neighboursAgree && Math.sign(departBefore) === Math.sign(departAfter) &&
        Math.abs(departBefore) >= threshold && Math.abs(departAfter) >= threshold) {
      spikes.push(i);
    }
  }
  return spikes;
}

export interface RapidDrop {
  from: number;
  to: number;
  fromLitres: number;
  toLitres: number;
  dropLitres: number;
}

/** Largest fall within `windowMs`, comparing only readings not separated by a gap. */
export function findLargestRapidDrop(points: TankPoint[], windowMs: number, maxGapMs = DEFAULT_GAP_THRESHOLD_MS): RapidDrop | null {
  const calibrated = points.filter((point) => point.litres !== null);
  let best: RapidDrop | null = null;
  let runStart = 0;
  for (let j = 0; j < calibrated.length; j += 1) {
    if (j > 0 && calibrated[j].timestamp - calibrated[j - 1].timestamp > maxGapMs) runStart = j;
    for (let i = j - 1; i >= runStart; i -= 1) {
      if (calibrated[j].timestamp - calibrated[i].timestamp > windowMs) break;
      const drop = (calibrated[i].litres as number) - (calibrated[j].litres as number);
      if (drop > 0 && (!best || drop > best.dropLitres)) {
        best = {
          from: calibrated[i].timestamp, to: calibrated[j].timestamp,
          fromLitres: calibrated[i].litres as number, toLitres: calibrated[j].litres as number, dropLitres: drop,
        };
      }
    }
  }
  return best;
}

export interface LowWaterEpisode {
  start: number;
  end: number;
  minimumPercent: number;
}

/** Separate low-water episodes: an episode ends only when a calibrated reading is above the threshold. */
export function findLowWaterEpisodes(points: TankPoint[], thresholdPercent: number): LowWaterEpisode[] {
  const episodes: LowWaterEpisode[] = [];
  let current: LowWaterEpisode | null = null;
  points.forEach((point) => {
    if (point.percent === null) return;
    if (point.percent <= thresholdPercent) {
      if (current) {
        current.end = point.timestamp;
        current.minimumPercent = Math.min(current.minimumPercent, point.percent);
      } else {
        current = { start: point.timestamp, end: point.timestamp, minimumPercent: point.percent };
        episodes.push(current);
      }
    } else {
      current = null;
    }
  });
  return episodes;
}

export interface UnchangedRun {
  from: number;
  to: number;
  readings: number;
  value: number;
}

/** Longest run of identical raw Level values without a reading gap. */
export function findLongestUnchangedRun(points: TankPoint[], maxGapMs = DEFAULT_GAP_THRESHOLD_MS): UnchangedRun | null {
  let best: UnchangedRun | null = null;
  let run: UnchangedRun | null = null;
  let previous: TankPoint | null = null;
  for (const point of points) {
    if (point.rawLevel === null) { run = null; previous = point; continue; }
    const continues = run !== null && previous !== null && previous.rawLevel === point.rawLevel &&
      point.timestamp - previous.timestamp <= maxGapMs;
    if (continues && run) {
      run.to = point.timestamp;
      run.readings += 1;
    } else {
      run = { from: point.timestamp, to: point.timestamp, readings: 1, value: point.rawLevel };
    }
    if (!best || run.to - run.from > best.to - best.from) best = { ...run };
    previous = point;
  }
  return best;
}

function seriesInsights(node: SensorNode, series: TankSeries, now: number, settings: Required<InsightOptions>): TankInsight[] {
  const insights: TankInsight[] = [];
  const configuration = series.configuration;
  const subject = {
    nodeId: node.id,
    tankId: configuration?.id ?? null,
    tankName: configuration?.name ?? null,
  };
  const label = configuration ? `${configuration.name} (${node.id})` : node.id;
  const window = { from: now - settings.windowMs, to: now };
  const windowText = `last ${formatDuration(settings.windowMs)}`;
  const { quality } = series.history;
  const points = series.points;
  const add = (insight: Omit<TankInsight, 'id' | 'nodeId' | 'tankId' | 'tankName'>) =>
    insights.push({ id: `${node.id}:${insight.kind}`, ...subject, ...insight });

  if (node.status === 'error' || node.status === 'loading') return insights;

  if (quality.totalRecords === 0) {
    if (configuration) {
      add({
        kind: 'no-readings', severity: 'warning', title: `No readings stored for ${label}`,
        detected: `Firebase path /${node.id} contains no sensor records.`,
        evidence: [`0 records at /${node.id}.`, `Tank "${configuration.name}" is assigned to this node.`],
        period: { from: null, to: null },
        whyItMatters: 'No level, volume or trend can be shown for this tank.',
        suggestedAction: 'Confirm the device is installed, powered and writing to this node path.',
        evidenceQuality: 'strong', evidenceNote: 'Based on the full contents of the node path.',
      });
    }
    return insights;
  }

  // Current freshness — uses the same status the Dashboard shows.
  if (node.status === 'stale' || node.status === 'offline') {
    const lastAt = node.latest?.timestamp ?? null;
    add({
      kind: 'connection-freshness', severity: node.status === 'offline' ? 'critical' : 'warning',
      title: `${label} is ${node.status}`,
      detected: `The newest reading is ${lastAt === null ? 'of unknown age' : `${formatDuration(now - lastAt)} old`}.`,
      evidence: [
        `Last reading: ${formatIst(lastAt)}.`,
        `Stale after ${formatDuration(DEFAULT_GAP_THRESHOLD_MS)}, offline after ${formatDuration(SENSOR_OFFLINE_THRESHOLD_MS)} without a reading.`,
      ],
      period: { from: lastAt, to: now },
      whyItMatters: 'Current level and volume are not shown while readings are not fresh; alerts cannot fire for this tank.',
      suggestedAction: 'Check the device power, battery and network connection. The cause cannot be determined from the data.',
      evidenceQuality: 'strong', evidenceNote: 'Based on the stored reading timestamp.',
    });
  }

  const inWindow = points.filter((point) => point.timestamp >= window.from);
  const coverage = analyzeCoverage(inWindow.map((point) => point.timestamp), window, now, DEFAULT_GAP_THRESHOLD_MS);
  const longGaps = coverage.gaps.filter((gap) => gap.position !== 'trailing' && gap.durationMs > SENSOR_OFFLINE_THRESHOLD_MS);
  const firstEverAt = points[0]?.timestamp ?? null;
  const relevantGaps = longGaps.filter((gap) => gap.position !== 'leading' || (firstEverAt !== null && firstEverAt < window.from));
  if (relevantGaps.length > 0) {
    const longest = relevantGaps.reduce((a, b) => (b.durationMs > a.durationMs ? b : a));
    add({
      kind: 'reading-gaps',
      severity: relevantGaps.length >= 3 || longest.durationMs >= 6 * 60 * 60_000 ? 'warning' : 'info',
      title: `${relevantGaps.length} reading gap${relevantGaps.length === 1 ? '' : 's'} for ${label}`,
      detected: `${relevantGaps.length} interval${relevantGaps.length === 1 ? '' : 's'} longer than ${formatDuration(SENSOR_OFFLINE_THRESHOLD_MS)} had no reading in the ${windowText}.`,
      evidence: [
        `Longest gap: ${formatDuration(longest.durationMs)} (${formatIst(longest.from)} → ${formatIst(longest.to)}).`,
        `Total time without readings: ${formatDuration(relevantGaps.reduce((sum, gap) => sum + gap.durationMs, 0))}.`,
        ...(coverage.medianIntervalMs !== null ? [`Typical interval between readings: ${formatDuration(coverage.medianIntervalMs)}.`] : []),
      ],
      period: window,
      whyItMatters: 'Level changes during a gap are not observed, so trends and estimates for those periods are incomplete.',
      suggestedAction: 'Check whether the device lost power or connectivity at those times.',
      evidenceQuality: 'strong', evidenceNote: 'Based on stored reading timestamps.',
    });
  }

  const timestampIssues = quality.untimestamped + quality.futureTimestamps + quality.conflictingRecords + quality.duplicateRecords + quality.outOfOrderRecords;
  if (timestampIssues > 0) {
    const evidence: string[] = [];
    if (quality.untimestamped) evidence.push(`${quality.untimestamped} record(s) have no readable timestamp and are excluded from all analytics.`);
    if (quality.futureTimestamps) evidence.push(`${quality.futureTimestamps} record(s) are stamped in the future (device clock error) and are excluded.`);
    if (quality.conflictingTimestamps) evidence.push(`${quality.conflictingTimestamps} timestamp(s) carry ${quality.conflictingRecords} records with different Level values; all are excluded.`);
    if (quality.duplicateRecords) evidence.push(`${quality.duplicateRecords} exact duplicate record(s) were counted once.`);
    if (quality.outOfOrderRecords) evidence.push(`${quality.outOfOrderRecords} record(s) were stored out of time order; they are re-ordered by timestamp.`);
    add({
      kind: 'timestamp-quality',
      severity: quality.futureTimestamps || quality.conflictingRecords ? 'warning' : 'info',
      title: `Timestamp issues in ${label} history`,
      detected: `${timestampIssues} record(s) needed exclusion, de-duplication or re-ordering.`,
      evidence,
      period: { from: null, to: null },
      whyItMatters: 'Excluded records are not shown in charts or reports; duplicates would otherwise double-count readings.',
      suggestedAction: 'Check the device clock (NTP sync) and that each reading is written once.',
      evidenceQuality: 'strong', evidenceNote: `Based on all ${quality.totalRecords} stored records.`,
    });
  }

  const invalidInWindow = inWindow.filter((point) => point.rawLevel === null).length;
  if (invalidInWindow > 0) {
    const share = invalidInWindow / Math.max(1, inWindow.length);
    add({
      kind: 'invalid-levels', severity: share >= 0.1 ? 'warning' : 'info',
      title: `Missing or non-numeric Level values for ${label}`,
      detected: `${invalidInWindow} of ${inWindow.length} readings in the ${windowText} have no usable Level.`,
      evidence: [`${pct(share * 100)} of readings in the window.`, 'These readings are shown as missing, never as zero.'],
      period: window,
      whyItMatters: 'Level, volume and alerts cannot be evaluated for those readings.',
      suggestedAction: 'Check the sensor wiring and the firmware that formats the Level field.',
      evidenceQuality: 'strong', evidenceNote: 'Based on stored Level values.',
    });
  }

  const availability = tankVolumeAvailability(configuration);
  if (availability !== 'calculated') {
    add({
      kind: 'volume-unavailable', severity: 'info',
      title: `Volume analytics unavailable for ${label}`,
      detected: describeVolumeStatus(availability) + '.',
      evidence: [configuration ? `Tank "${configuration.name}" calibration status: ${availability}.` : `No tank configuration references ${node.id}.`],
      period: { from: null, to: null },
      whyItMatters: 'Without a confirmed calibration, only raw sensor values can be shown — no litres, percentage or usage estimate.',
      suggestedAction: configuration ? 'Complete and confirm the tank calibration on the Tanks page.' : 'Assign this node to a tank on the Tanks page if it is in use.',
      evidenceQuality: 'strong', evidenceNote: 'Based on the saved tank configuration.',
    });
    return insights;
  }

  const capacity = series.capacityLitres as number;
  const outOfRange = inWindow.filter((point) => point.volumeStatus === 'out-of-calibration-range');
  if (outOfRange.length > 0) {
    add({
      kind: 'out-of-calibration-range', severity: outOfRange.length >= 3 ? 'warning' : 'info',
      title: `Readings outside the calibration range for ${label}`,
      detected: `${outOfRange.length} reading(s) in the ${windowText} imply a water height outside the tank.`,
      evidence: [
        `First: ${formatIst(outOfRange[0].timestamp)}; last: ${formatIst(outOfRange[outOfRange.length - 1].timestamp)}.`,
        `Raw values: ${Array.from(new Set(outOfRange.map((point) => point.rawLevel))).slice(0, 5).join(', ')}.`,
      ],
      period: window,
      whyItMatters: 'No volume is calculated for these readings; repeated cases suggest a mounting or calibration problem.',
      suggestedAction: 'Re-check sensor mounting and the empty/full reference readings.',
      evidenceQuality: outOfRange.length >= 3 ? 'strong' : 'moderate',
      evidenceNote: 'Based on the Phase 1 calibration range check.',
    });
  }

  const calibratedInWindow = inWindow.filter((point) => point.litres !== null);
  const spikeIndexes = findSingleReadingSpikes(calibratedInWindow, capacity, settings);
  if (spikeIndexes.length > 0) {
    const examples = spikeIndexes.slice(0, 3).map((index) => {
      const point = calibratedInWindow[index];
      return `${formatIst(point.timestamp)}: ${litres(point.litres as number)} between ${litres(calibratedInWindow[index - 1].litres as number)} and ${litres(calibratedInWindow[index + 1].litres as number)}.`;
    });
    add({
      kind: 'single-reading-spikes', severity: spikeIndexes.length >= 3 ? 'warning' : 'info',
      title: `Isolated reading jumps for ${label}`,
      detected: `${spikeIndexes.length} single reading(s) jumped by ≥ ${pct(settings.spikeFraction * 100)} of capacity and immediately returned.`,
      evidence: examples,
      period: window,
      whyItMatters: 'Water cannot leave and return within one reading interval, so these are most likely measurement glitches (e.g. ripples, obstruction or echo).',
      suggestedAction: 'Inspect the sensor for obstructions or condensation if this recurs.',
      evidenceQuality: spikeIndexes.length >= 3 ? 'moderate' : 'limited',
      evidenceNote: 'Pattern-based: a real event between readings cannot be fully excluded.',
    });
  }

  const spikeTimestamps = new Set(spikeIndexes.map((index) => calibratedInWindow[index].timestamp));
  const withoutSpikes = calibratedInWindow.filter((point) => !spikeTimestamps.has(point.timestamp));
  const drop = findLargestRapidDrop(withoutSpikes, settings.rapidDropWindowMs);
  if (drop && drop.dropLitres >= capacity * settings.rapidDropFraction) {
    add({
      kind: 'rapid-volume-drop', severity: 'warning',
      title: `Rapid level fall for ${label}`,
      detected: `Calibrated volume fell ${litres(drop.dropLitres)} (${pct((drop.dropLitres / capacity) * 100)} of usable capacity) in ${formatDuration(drop.to - drop.from)}.`,
      evidence: [
        `${formatIst(drop.from)}: ${litres(drop.fromLitres)} → ${formatIst(drop.to)}: ${litres(drop.toLitres)}.`,
        `Threshold: ≥ ${pct(settings.rapidDropFraction * 100)} of capacity within ${formatDuration(settings.rapidDropWindowMs)}.`,
      ],
      period: { from: drop.from, to: drop.to },
      whyItMatters: 'A fast fall may be heavy legitimate use, an open outlet or a leak. Level data alone cannot tell these apart.',
      suggestedAction: 'Check whether the fall matches known usage at that time; inspect outlets and valves if it does not.',
      evidenceQuality: 'moderate',
      evidenceNote: 'Measured change between calibrated readings; the cause is not determined.',
    });
  }

  const threshold = configuration?.lowWaterThresholdPercent ?? null;
  if (threshold !== null) {
    const episodes = findLowWaterEpisodes(withoutSpikes, threshold);
    if (episodes.length >= 2) {
      add({
        kind: 'repeated-low-water', severity: 'warning',
        title: `Repeated low water for ${label}`,
        detected: `Water fell to or below the ${threshold}% low threshold on ${episodes.length} separate occasions in the ${windowText}.`,
        evidence: episodes.slice(-5).map((episode) => `${formatIst(episode.start)} – ${formatIst(episode.end)}, lowest ${pct(episode.minimumPercent)}.`),
        period: { from: episodes[0].start, to: episodes[episodes.length - 1].end },
        whyItMatters: 'Recurring low levels risk running the tank dry between refills.',
        suggestedAction: 'Review the refill schedule or the low-water threshold for this tank.',
        evidenceQuality: coverage.ratio >= 0.8 ? 'strong' : 'moderate',
        evidenceNote: `Readings cover ${Math.round(coverage.ratio * 100)}% of the window; episodes are separated by a reading above the threshold.`,
      });
    }
  }

  const unchanged = findLongestUnchangedRun(inWindow);
  if (unchanged && unchanged.to - unchanged.from >= settings.unchangedMinMs && unchanged.readings >= settings.unchangedMinReadings) {
    add({
      kind: 'unchanged-level', severity: 'info',
      title: `Level unchanged for ${formatDuration(unchanged.to - unchanged.from)} on ${label}`,
      detected: `${unchanged.readings} consecutive readings reported exactly the same Level (${unchanged.value}).`,
      evidence: [`${formatIst(unchanged.from)} → ${formatIst(unchanged.to)}, no reading gaps in between.`],
      period: { from: unchanged.from, to: unchanged.to },
      whyItMatters: 'This is normal if the tank was not used; otherwise the sensor may be reporting a fixed value.',
      suggestedAction: 'If water was used during this time, check that the sensor is responding.',
      evidenceQuality: 'limited',
      evidenceNote: 'Usage information is not available to confirm either explanation.',
    });
  }

  return insights;
}

export function deriveTankInsights(
  nodes: SensorNode[],
  configurations: TankConfiguration[],
  now: number,
  options: InsightOptions = {}
): TankInsight[] {
  const settings = { ...INSIGHT_DEFAULTS, ...options };
  return nodes
    .flatMap((node) => seriesInsights(node, buildTankSeries(node, configurations, now), now, settings))
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.nodeId.localeCompare(b.nodeId));
}
