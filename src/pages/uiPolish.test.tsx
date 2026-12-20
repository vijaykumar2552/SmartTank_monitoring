import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

const state: Record<string, unknown> = {
  sensorNodes: [], tankConfigurations: [], notifications: [], notificationsStatus: 'ready',
  notificationsError: null, tankRegistryError: null, registeredTankCount: 0,
};
vi.mock('../store/useStore', () => {
  const useStore = (selector: (value: Record<string, unknown>) => unknown) => selector(state);
  useStore.setState = (patch: Record<string, unknown>) => Object.assign(state, patch);
  return { useStore };
});
vi.mock('../context/FirebaseContext', () => ({ useFirebaseConfig: () => ({ hasConfig: true, missingEnvVars: [], status: 'connected' }) }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { uid: 'u1' }, loading: false }) }));

const { useStore } = await import('../store/useStore');
const { normalizeSensorNode, createEmptySensorNodes } = await import('../lib/sensorNodes');
const { default: Dashboard } = await import('./Dashboard');
const { default: SystemHealth } = await import('./SystemHealth');
const { default: Insights } = await import('./AIInsights');
const { default: LiveMonitoring } = await import('./LiveMonitoring');

const render = (element: JSX.Element) => renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);
const withNode1 = () => createEmptySensorNodes('unavailable').map((node) => node.id === 'Node1'
  ? normalizeSensorNode('Node1', { a: { Level: 110, Timestamp: Date.now() - 60_000 }, b: { Level: 112, Timestamp: Date.now() - 30_000 } }, Date.now())
  : node);

describe('UI polish states', () => {
  it('explains an unassigned node and links to tank configuration without assigning one', () => {
    useStore.setState({ sensorNodes: withNode1(), tankConfigurations: [], registeredTankCount: 0 });
    const html = render(<Dashboard />);
    expect(html).toContain('Node1 has no tank assigned.');
    expect(html).toContain('No tank configuration has been saved yet.');
    expect(html).toContain('href="/tanks"');
    expect(html).toContain('Raw Level');
  });

  it('names invalid /tanks records as the reason when present', () => {
    useStore.setState({ sensorNodes: withNode1(), tankConfigurations: [], registeredTankCount: 2 });
    expect(render(<Dashboard />)).toContain('2 records in /tanks have no valid configuration');
  });

  it('System Health shows statuses honestly, including unverifiable hardware', () => {
    useStore.setState({ sensorNodes: withNode1(), tankConfigurations: [], registeredTankCount: 0 });
    const html = render(<SystemHealth />);
    expect(html).toContain('System health');
    expect(html).toContain('Realtime connection');
    expect(html).toContain('Physical device verification');
    expect(html).toContain('Unable to verify');
    expect(html).toContain('Pump command integration');
    expect(html).toContain('Configure tanks');
  });

  it('Insights stays labelled rule-based and explains empty data with next steps', () => {
    useStore.setState({ sensorNodes: createEmptySensorNodes('unavailable'), tankConfigurations: [] });
    const html = render(<Insights />);
    expect(html).toContain('Rule-based · no AI model');
    expect(html).toContain('No sensor readings are stored yet');
    expect(html).toContain('href="/system-health"');
  });

  it('Live Monitoring hides absent optional sensors and explains missing history', () => {
    useStore.setState({ sensorNodes: createEmptySensorNodes('unavailable'), tankConfigurations: [] });
    const html = render(<LiveMonitoring />);
    expect(html).not.toContain('Temperature');
    expect(html).toContain('No records stored at this node yet');
  });
});
