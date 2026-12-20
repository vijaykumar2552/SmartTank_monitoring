import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// Zustand renders its initial state during SSR, so the store hook is replaced by a plain state object.
const state: Record<string, unknown> = { sensorNodes: [], tankConfigurations: [], notifications: [], notificationsStatus: 'idle' };
vi.mock('../store/useStore', () => {
  const useStore = (selector: (value: Record<string, unknown>) => unknown) => selector(state);
  useStore.setState = (patch: Record<string, unknown>) => Object.assign(state, patch);
  return { useStore };
});

const { useStore } = await import('../store/useStore');
const { normalizeSensorNode, createEmptySensorNodes } = await import('../lib/sensorNodes');
const { default: Analytics } = await import('./Analytics');
const { default: Reports } = await import('./Reports');
const { default: Insights } = await import('./AIInsights');
import type { TankConfiguration } from '../types';

const configuration: TankConfiguration = {
  id: 'tank-a', name: 'Rooftop Tank', property: 'Site 1', location: '', nodeId: 'Node1',
  geometry: 'rectangular', dimensionUnit: 'm', length: 1, width: 1, diameter: null, height: 2,
  levelMeaning: 'distance-to-water', sensorUnit: 'cm', sensorMount: 'top', emptyReference: 200, fullReference: 20,
  lowWaterThresholdPercent: 20, highWaterThresholdPercent: null, batteryUnit: null, lowBatteryThreshold: null,
  calibrationConfirmed: true, updatedAt: 1, updatedBy: 'test',
};

function render(element: JSX.Element): string {
  return renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);
}

function seedLive() {
  const now = Date.now();
  const history: Record<string, unknown> = {};
  for (let i = 0; i < 30; i += 1) {
    history[`r${String(i).padStart(3, '0')}`] = { Level: 110 + i, Battery: 3.9, Timestamp: now - (29 - i) * 5 * 60_000 };
  }
  history.dup = { Level: 139, Battery: 3.9, Timestamp: now }; // exact duplicate of the newest reading
  const nodes = createEmptySensorNodes('unavailable').map((node) => (node.id === 'Node1' ? normalizeSensorNode('Node1', history, now) : node));
  useStore.setState({ sensorNodes: nodes, tankConfigurations: [configuration] });
}

describe('Phase 5 pages render from real store data', () => {
  it('Analytics shows calibrated volume, coverage, data quality and an IST note', () => {
    seedLive();
    const html = render(<Analytics />);
    expect(html).toContain('Tank analytics');
    expect(html).toContain('Rooftop Tank (Node1)');
    expect(html).toContain('Calibrated volume (avg)');
    expect(html).toContain('Exact duplicates merged');
    expect(html).toContain('Times are IST');
    expect(html).not.toMatch(/NaN|undefined L|Infinity/);
  });

  it('Reports shows per-tank summaries, availability and both exports', () => {
    seedLive();
    const html = render(<Reports />);
    expect(html).toContain('Rooftop Tank · Node1');
    expect(html).toContain('Data availability');
    expect(html).toContain('Summary CSV');
    expect(html).toContain('Readings CSV');
    expect(html).toContain('Alert records are not loaded');
    expect(html).not.toMatch(/NaN|Infinity/);
  });

  it('Insights page is labelled rule-based, not AI', () => {
    seedLive();
    const html = render(<Insights />);
    expect(html).toContain('Tank Insights');
    expect(html).toContain('not AI or machine-learning');
    expect(html).toContain('make no predictions');
    expect(html).not.toMatch(/AI Insights|AI-powered|Operational insights/);
  });

  it('all three pages render honest empty states with no data', () => {
    useStore.setState({ sensorNodes: createEmptySensorNodes('unavailable'), tankConfigurations: [] });
    expect(render(<Analytics />)).toContain('No tanks are configured');
    expect(render(<Reports />)).toContain('No records are stored for this node.');
    expect(render(<Insights />)).toContain('No sensor readings are stored yet');
  });

  it('shows permission errors instead of empty analytics', () => {
    useStore.setState({
      sensorNodes: createEmptySensorNodes('error').map((node) => ({ ...node, error: `Firebase denied read access at /${node.id}: permission_denied` })),
      tankConfigurations: [],
    });
    expect(render(<Analytics />)).toContain('Firebase denied read access at /Node1');
    expect(render(<Insights />)).toContain('Insights cannot be derived for nodes that could not be read');
  });
});
