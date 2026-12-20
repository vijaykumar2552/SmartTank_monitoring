import { describe, expect, it } from 'vitest';
import { runHealthChecks, summarizeHealth, type HealthInput } from './systemHealth';
import { createEmptySensorNodes, normalizeSensorNode } from './sensorNodes';
import type { TankConfiguration } from '../types';

const NOW = Date.now();
const tank: TankConfiguration = {
  id: 't1', name: 'Rooftop', property: 'Site', location: '', nodeId: 'Node1', geometry: 'rectangular', dimensionUnit: 'm',
  length: 1, width: 1, diameter: null, height: 2, levelMeaning: 'distance-to-water', sensorUnit: 'cm', sensorMount: 'top',
  emptyReference: 200, fullReference: 20, lowWaterThresholdPercent: null, highWaterThresholdPercent: null,
  batteryUnit: null, lowBatteryThreshold: null, calibrationConfirmed: true, updatedAt: 1, updatedBy: 'x',
};
const fresh = (id: string, level: unknown = 110) => normalizeSensorNode(id, { Level: level, Timestamp: NOW - 60_000 }, NOW);

function input(overrides: Partial<HealthInput> = {}): HealthInput {
  return {
    hasConfig: true, connectionStatus: 'connected', signedIn: true,
    nodes: createEmptySensorNodes('unavailable').map((node) => (node.id === 'Node1' ? fresh('Node1') : node)),
    configurations: [tank], registeredTankCount: 1, tankRegistryError: null,
    notificationsStatus: 'ready', notificationsError: null, ...overrides,
  };
}
const byId = (checks: ReturnType<typeof runHealthChecks>, id: string) => checks.find((check) => check.id === id)!;

describe('system health checks', () => {
  it('passes what actually succeeded and warns about missing nodes', () => {
    const checks = runHealthChecks(input());
    expect(byId(checks, 'firebase-connection').status).toBe('passed');
    expect(byId(checks, 'tanks-read').status).toBe('passed');
    expect(byId(checks, 'calibration').status).toBe('passed');
    expect(byId(checks, 'data-availability').status).toBe('warning');
    expect(byId(checks, 'data-availability').detail).toMatch(/none at Node2/);
  });

  it('never passes hardware: pump integration warns, physical verification is unverifiable', () => {
    const checks = runHealthChecks(input());
    expect(byId(checks, 'pump-integration').status).toBe('warning');
    expect(byId(checks, 'physical-devices').status).toBe('unable-to-verify');
  });

  it('reports loading as unable to verify, never passed', () => {
    const checks = runHealthChecks(input({ nodes: createEmptySensorNodes('loading'), connectionStatus: 'connecting', registeredTankCount: null, notificationsStatus: 'loading' }));
    for (const id of ['firebase-connection', 'node-read', 'tanks-read', 'notifications-read', 'data-availability', 'freshness']) {
      expect(byId(checks, id).status).toBe('unable-to-verify');
    }
  });

  it('fails on permission errors and surfaces the message', () => {
    const nodes = createEmptySensorNodes('unavailable').map((node) => ({ ...node, status: 'error' as const, error: `Firebase denied read access at /${node.id}` }));
    const checks = runHealthChecks(input({ nodes, connectionStatus: 'permission-denied', tankRegistryError: 'Firebase denied read access at /tanks', registeredTankCount: null, notificationsStatus: 'error', notificationsError: 'denied' }));
    expect(byId(checks, 'firebase-connection').status).toBe('failed');
    expect(byId(checks, 'node-read').status).toBe('failed');
    expect(byId(checks, 'node-read').detail).toMatch(/denied read access/);
    expect(byId(checks, 'tanks-read').status).toBe('failed');
    expect(byId(checks, 'notifications-read').status).toBe('failed');
    expect(byId(checks, 'data-availability').status).toBe('unable-to-verify');
    expect(byId(checks, 'tank-config').status).toBe('unable-to-verify');
  });

  it('flags stale nodes, invalid readings, unassigned nodes and invalid tank records', () => {
    const nodes = createEmptySensorNodes('unavailable').map((node) => {
      if (node.id === 'Node1') return { ...fresh('Node1'), status: 'stale' as const };
      if (node.id === 'Node2') return fresh('Node2', 'abc');
      return node;
    });
    const checks = runHealthChecks(input({ nodes, registeredTankCount: 2 }));
    expect(byId(checks, 'freshness').status).toBe('warning');
    expect(byId(checks, 'freshness').detail).toMatch(/Node1 \(stale\)/);
    expect(byId(checks, 'validity').status).toBe('warning');
    expect(byId(checks, 'validity').detail).toMatch(/Node2: Level "abc" not numeric/);
    expect(byId(checks, 'tank-config').detail).toMatch(/1 record\(s\) in \/tanks have no valid configuration/);
    expect(byId(checks, 'tank-config').detail).toMatch(/no tank: Node2/);
  });

  it('warns on unconfirmed calibration and handles no tanks', () => {
    expect(byId(runHealthChecks(input({ configurations: [{ ...tank, calibrationConfirmed: false }] })), 'calibration').status).toBe('warning');
    const none = runHealthChecks(input({ configurations: [], registeredTankCount: 0 }));
    expect(byId(none, 'calibration').status).toBe('not-applicable');
    expect(byId(none, 'tank-config').status).toBe('warning');
  });

  it('fails configuration when Firebase is not configured', () => {
    const checks = runHealthChecks(input({ hasConfig: false, nodes: createEmptySensorNodes('unavailable') }));
    expect(byId(checks, 'firebase-config').status).toBe('failed');
    expect(byId(checks, 'firebase-connection').status).toBe('not-applicable');
    const summary = summarizeHealth(checks);
    expect(Object.values(summary).reduce((a, b) => a + b, 0)).toBe(checks.length);
  });
});
