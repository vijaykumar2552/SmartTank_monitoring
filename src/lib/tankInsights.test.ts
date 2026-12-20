import { describe, expect, it } from 'vitest';
import { deriveTankInsights, type TankInsight } from './tankInsights';
import { createEmptySensorNodes, SENSOR_OFFLINE_THRESHOLD_MS } from './sensorNodes';
import { ROUTES, getRouteLabel } from '../constants/routes';
import type { SensorNode, SensorNodeRecord, SensorNodeStatus, TankConfiguration } from '../types';

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;

function config(overrides: Partial<TankConfiguration> = {}): TankConfiguration {
  return {
    id: 'tank-a', name: 'Tank A', property: 'Site 1', location: '', nodeId: 'Node1',
    geometry: 'rectangular', dimensionUnit: 'm', length: 1, width: 1, diameter: null, height: 2,
    levelMeaning: 'distance-to-water', sensorUnit: 'cm', sensorMount: 'top', emptyReference: 200, fullReference: 20,
    lowWaterThresholdPercent: null, highWaterThresholdPercent: null, batteryUnit: null, lowBatteryThreshold: null,
    calibrationConfirmed: true, updatedAt: 1, updatedBy: 'test', ...overrides,
  };
}

function rec(key: string, timestamp: number | null, level: number | null): SensorNodeRecord {
  return {
    key, timestampRaw: timestamp, timestamp, levelRaw: level, level, batteryRaw: null, battery: null,
    temperatureC: null, humidityPercent: null, phRaw: null, ph: null, tdsRaw: null, tds: null,
    flowRateRaw: null, flowRate: null, raw: {},
  };
}

const levelFor = (litres: number) => 200 - litres / 10; // fixture tank: capacity 1800 L

/** Readings every `step` ending at `end`, with keys in time order. */
function series(litres: number[], end = NOW, step = 5 * MIN): SensorNodeRecord[] {
  return litres.map((value, i) => rec(String(1000 + i), end - (litres.length - 1 - i) * step, levelFor(value)));
}

function node(id: string, history: SensorNodeRecord[], status: SensorNodeStatus = 'online'): SensorNode {
  const timed = history.filter((r) => r.timestamp !== null).sort((a, b) => (a.timestamp as number) - (b.timestamp as number));
  return { id, path: `/${id}`, status, latest: timed[timed.length - 1] ?? null, history: timed.concat(history.filter((r) => r.timestamp === null)), error: null };
}

const kinds = (insights: TankInsight[]) => insights.map((i) => i.kind);

describe('insight structure', () => {
  it('returns nothing for an empty dataset with no configured tanks', () => {
    expect(deriveTankInsights(createEmptySensorNodes('unavailable'), [], NOW)).toEqual([]);
  });

  it('every insight carries evidence, period, reason, action and evidence quality', () => {
    const history = [...series(Array(20).fill(1000), NOW - 3 * HOUR), rec('9999', NOW + 2 * HOUR, 100), rec('x', null, 100)];
    const insights = deriveTankInsights([node('Node1', history, 'stale')], [config()], NOW);
    expect(insights.length).toBeGreaterThan(0);
    insights.forEach((insight) => {
      expect(insight.nodeId).toBe('Node1');
      expect(insight.detected.length).toBeGreaterThan(0);
      expect(insight.evidence.length).toBeGreaterThan(0);
      expect(insight.whyItMatters.length).toBeGreaterThan(0);
      expect(insight.suggestedAction.length).toBeGreaterThan(0);
      expect(['strong', 'moderate', 'limited']).toContain(insight.evidenceQuality);
      expect(insight.evidenceNote.length).toBeGreaterThan(0);
    });
  });
});

describe('freshness and gaps', () => {
  it('reports an offline tank with the last reading time, without guessing a cause', () => {
    const history = series([1000, 1000], NOW - 3 * HOUR);
    const [insight] = deriveTankInsights([node('Node1', history, 'offline')], [config()], NOW).filter((i) => i.kind === 'connection-freshness');
    expect(insight.severity).toBe('critical');
    expect(insight.evidence.join(' ')).toMatch(/Last reading/);
    expect(insight.suggestedAction).toMatch(/cannot be determined/);
  });

  it('reports long gaps between readings inside the window', () => {
    const early = series(Array(6).fill(1000), NOW - 5 * HOUR);
    const late = series(Array(6).fill(1000), NOW);
    const insights = deriveTankInsights([node('Node1', [...early, ...late])], [config()], NOW);
    const gap = insights.find((i) => i.kind === 'reading-gaps');
    expect(gap).toBeDefined();
    expect(gap?.evidence[0]).toMatch(/4 h 35 min/);
  });

  it('does not report gaps shorter than the offline threshold', () => {
    const early = series(Array(6).fill(1000), NOW - SENSOR_OFFLINE_THRESHOLD_MS / 2 - 25 * MIN);
    const late = series(Array(6).fill(1000), NOW);
    expect(kinds(deriveTankInsights([node('Node1', [...early, ...late])], [config()], NOW))).not.toContain('reading-gaps');
  });
});

describe('data quality', () => {
  it('flags conflicting, future and untimestamped records', () => {
    const history = [...series([1000, 1000, 1000]), rec('a', NOW - HOUR, 100), rec('b', NOW - HOUR, 150), rec('c', NOW + DAY(), 100), rec('d', null, 100)];
    const insight = deriveTankInsights([node('Node1', history)], [config()], NOW).find((i) => i.kind === 'timestamp-quality');
    expect(insight?.severity).toBe('warning');
    const text = insight?.evidence.join(' ') ?? '';
    expect(text).toMatch(/no readable timestamp/);
    expect(text).toMatch(/future/);
    expect(text).toMatch(/different Level values/);
  });

  it('flags missing Level values as missing, not zero', () => {
    const history = [...series([1000, 1000, 1000]), rec('z', NOW - 2 * MIN, null)];
    const insight = deriveTankInsights([node('Node1', history)], [config()], NOW).find((i) => i.kind === 'invalid-levels');
    expect(insight?.evidence.join(' ')).toMatch(/never as zero/);
  });

  it('reports volume as unavailable and runs no volume rules without confirmed calibration', () => {
    const dropping = series([1700, 1500, 1200, 900, 600, 300]);
    const insights = deriveTankInsights([node('Node1', dropping)], [config({ calibrationConfirmed: false, lowWaterThresholdPercent: 30 })], NOW);
    expect(kinds(insights)).toContain('volume-unavailable');
    expect(kinds(insights)).not.toContain('rapid-volume-drop');
    expect(kinds(insights)).not.toContain('repeated-low-water');
  });

  it('flags readings outside the calibration range', () => {
    const history = [...series([1000, 1000, 1000]), rec('o1', NOW - 20 * MIN, 400), rec('o2', NOW - 30 * MIN, 400), rec('o3', NOW - 40 * MIN, 400)];
    const insight = deriveTankInsights([node('Node1', history)], [config()], NOW).find((i) => i.kind === 'out-of-calibration-range');
    expect(insight?.severity).toBe('warning');
    expect(insight?.detected).toMatch(/3 reading/);
  });
});

describe('level behaviour', () => {
  it('reports a rapid fall as an observation, never as a confirmed leak or fault', () => {
    const insights = deriveTankInsights([node('Node1', series([1700, 1600, 1400, 1200, 1000, 900, 900]))], [config()], NOW);
    const drop = insights.find((i) => i.kind === 'rapid-volume-drop');
    expect(drop).toBeDefined();
    expect(drop?.detected).toMatch(/fell 800 L/);
    expect(`${drop?.title} ${drop?.detected}`).not.toMatch(/leak|fail|fault|malfunction/i);
    expect(drop?.whyItMatters).toMatch(/cannot tell these apart/);
  });

  it('does not flag gradual use as a rapid fall', () => {
    const gradual = Array.from({ length: 30 }, (_, i) => 1700 - i * 10);
    expect(kinds(deriveTankInsights([node('Node1', series(gradual))], [config()], NOW))).not.toContain('rapid-volume-drop');
  });

  it('treats a single reading that jumps and returns as a sensor spike, not a drop', () => {
    const insights = deriveTankInsights([node('Node1', series([1500, 1500, 1500, 300, 1500, 1500, 1500]))], [config()], NOW);
    expect(kinds(insights)).toContain('single-reading-spikes');
    expect(kinds(insights)).not.toContain('rapid-volume-drop');
  });

  it('requires two separate low-water episodes before reporting repeated low water', () => {
    const cfg = config({ lowWaterThresholdPercent: 20 });
    const once = series([1000, 500, 300, 300, 300, 1500, 1500]);
    expect(kinds(deriveTankInsights([node('Node1', once)], [cfg], NOW))).not.toContain('repeated-low-water');
    const twice = series([1000, 300, 300, 1500, 1500, 300, 300, 1500], NOW, 30 * MIN);
    const insight = deriveTankInsights([node('Node1', twice)], [cfg], NOW).find((i) => i.kind === 'repeated-low-water');
    expect(insight?.detected).toMatch(/2 separate occasions/);
    expect(insight?.evidence).toHaveLength(2);
  });

  it('reports a long unchanged level with limited evidence quality', () => {
    const flat = series(Array(110).fill(1000), NOW, HOUR / 4 - MIN); // 109 × 14 min ≈ 25 h
    const insight = deriveTankInsights([node('Node1', flat)], [config()], NOW).find((i) => i.kind === 'unchanged-level');
    expect(insight?.evidenceQuality).toBe('limited');
    expect(insight?.whyItMatters).toMatch(/normal if the tank was not used/);
  });
});

describe('tank separation and naming', () => {
  it('derives each insight from its own node only', () => {
    const configurations = [config(), config({ id: 'tank-b', name: 'Tank B', nodeId: 'Node2' })];
    const insights = deriveTankInsights([
      node('Node1', series(Array(10).fill(1000))),
      node('Node2', series([1700, 1600, 1400, 1200, 1000, 900, 900])),
    ], configurations, NOW);
    const drops = insights.filter((i) => i.kind === 'rapid-volume-drop');
    expect(drops).toHaveLength(1);
    expect(drops[0]).toMatchObject({ nodeId: 'Node2', tankId: 'tank-b' });
  });

  it('does not present rule-based insights as AI, while keeping the existing route', () => {
    const route = ROUTES.find((r) => r.path === '/ai-insights');
    expect(route).toBeDefined();
    expect(route?.label).toBe('Tank Insights');
    expect(getRouteLabel('/ai-insights')).not.toMatch(/\bAI\b/);
    // Phase 1–4 routes remain registered.
    ['/', '/analytics', '/reports', '/tanks', '/devices', '/pump-controls', '/notifications', '/audit-logs', '/settings']
      .forEach((path) => expect(ROUTES.some((r) => r.path === path)).toBe(true));
  });
});

function DAY(): number {
  return 24 * HOUR;
}
