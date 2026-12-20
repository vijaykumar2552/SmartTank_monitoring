import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

const state: Record<string, unknown> = {
  sensorNodes: [], tankConfigurations: [], notifications: [], notificationsStatus: 'idle',
  notificationsError: null, tankRegistryError: null,
};
vi.mock('../store/useStore', () => {
  const useStore = (selector: (value: Record<string, unknown>) => unknown) => selector(state);
  useStore.setState = (patch: Record<string, unknown>) => Object.assign(state, patch);
  return { useStore };
});
vi.mock('../context/FirebaseContext', () => ({ useFirebaseConfig: () => ({ hasConfig: true, missingEnvVars: [] }) }));
const auth = { user: null as null | { uid: string }, loading: false };
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }));

const { useStore } = await import('../store/useStore');
const { normalizeSensorNode, createEmptySensorNodes } = await import('../lib/sensorNodes');
const { default: Dashboard } = await import('./Dashboard');
const { ProtectedRoute } = await import('../components/ProtectedRoute');
import type { TankConfiguration } from '../types';

const tank: TankConfiguration = {
  id: 't1', name: 'Rooftop Tank', property: 'Site 1', location: 'Block B', nodeId: 'Node1',
  geometry: 'rectangular', dimensionUnit: 'm', length: 1, width: 1, diameter: null, height: 2,
  levelMeaning: 'distance-to-water', sensorUnit: 'cm', sensorMount: 'top', emptyReference: 200, fullReference: 20,
  lowWaterThresholdPercent: null, highWaterThresholdPercent: null, batteryUnit: null, lowBatteryThreshold: null,
  calibrationConfirmed: true, updatedAt: 1, updatedBy: 'test',
};

const render = (element: JSX.Element) => renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);

function nodesWith(node1: unknown, status?: 'stale' | 'offline') {
  const now = Date.now();
  return createEmptySensorNodes('unavailable').map((node) => {
    if (node.id !== 'Node1') return node;
    const parsed = normalizeSensorNode('Node1', node1, now);
    return status ? { ...parsed, status } : parsed;
  });
}

describe('Dashboard page', () => {
  it('shows calibrated volume, fill and capacity from a fresh reading', () => {
    useStore.setState({ sensorNodes: nodesWith({ a: { Level: 110, Timestamp: Date.now() - 60_000 } }), tankConfigurations: [tank] });
    const html = render(<Dashboard />);
    expect(html).toContain('Rooftop Tank');
    expect(html).toContain('900 L');
    expect(html).toContain('50.0 %');
    expect(html).toContain('1,800 L');
    expect(html).not.toMatch(/demo|sample/i);
  });

  it('withholds current volume for a stale node and says why', () => {
    useStore.setState({ sensorNodes: nodesWith({ a: { Level: 110, Timestamp: Date.now() - 60_000 } }, 'stale'), tankConfigurations: [tank] });
    const html = render(<Dashboard />);
    expect(html).toContain('Stale reading; volume withheld');
    expect(html).toContain('No live calibrated reading');
    expect(html).toContain('Last Level (raw) — not current');
  });

  it('marks uncalibrated tanks as unavailable, not zero, and disables volume views', () => {
    useStore.setState({ sensorNodes: nodesWith({ a: { Level: 110, Timestamp: Date.now() - 60_000 } }), tankConfigurations: [{ ...tank, calibrationConfirmed: false }] });
    const html = render(<Dashboard />);
    expect(html).toContain('Calibration required');
    expect(html).not.toMatch(/>0 L<|>0(\.0)? %</); // no zero-filled volume or percentage
    expect(html).toContain('2,000 L'); // geometric capacity is still genuine
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Volume \(L\)<\/button>/);
  });

  it('renders empty states with no data at all', () => {
    useStore.setState({ sensorNodes: createEmptySensorNodes('unavailable'), tankConfigurations: [] });
    const html = render(<Dashboard />);
    expect(html).toContain('No tank configuration exists yet');
    expect(html).toContain('No history is stored for Node1.');
  });

  it('shows permission errors from Firebase', () => {
    const nodes = createEmptySensorNodes('unavailable').map((node) => node.id === 'Node1'
      ? { ...node, status: 'error' as const, error: 'Firebase denied read access at /Node1: Permission denied' } : node);
    useStore.setState({ sensorNodes: nodes, tankConfigurations: [], tankRegistryError: 'Firebase denied read access at /tanks: Permission denied' });
    const html = render(<Dashboard />);
    expect(html).toContain('Firebase read errors');
    expect(html).toContain('denied read access at /Node1');
    expect(html).toContain('Tank list unavailable');
    useStore.setState({ tankRegistryError: null });
  });

  it('counts active alerts from stored notifications when loaded', () => {
    useStore.setState({
      sensorNodes: nodesWith({ a: { Level: 110, Timestamp: Date.now() - 60_000 } }), tankConfigurations: [tank],
      notificationsStatus: 'ready',
      notifications: [{ id: 'alert:node:Node2:offline', title: 't', message: 'm', name: '', property: '', previousValue: null, newValue: null,
        source: 'Firebase', updatedBy: '', isRead: false, type: 'error', timestamp: 1,
        alert: { alertId: 'node:Node2:offline', alertType: 'offline', alertSource: 'sensor', nodeId: 'Node2', tankId: null, severity: 'error',
          status: 'active', occurrence: 1, firstDetectedAt: 1, lastChangedAt: 1, resolvedAt: null, readingTimestamp: null,
          acknowledged: false, acknowledgedAt: null, acknowledgedBy: null, readAt: null, readBy: null } }],
    });
    const html = render(<Dashboard />);
    expect(html).toContain('1 unacknowledged');
    useStore.setState({ notifications: [], notificationsStatus: 'idle' });
  });
});

describe('ProtectedRoute', () => {
  it('does not render protected content when signed out', () => {
    auth.user = null;
    expect(render(<ProtectedRoute><p>secret tank data</p></ProtectedRoute>)).not.toContain('secret tank data');
  });

  it('does not render protected content while auth is loading', () => {
    auth.user = null; auth.loading = true;
    expect(render(<ProtectedRoute><p>secret tank data</p></ProtectedRoute>)).not.toContain('secret tank data');
    auth.loading = false;
  });

  it('renders content for a signed-in user', () => {
    auth.user = { uid: 'u1' };
    expect(render(<ProtectedRoute><p>secret tank data</p></ProtectedRoute>)).toContain('secret tank data');
  });
});
