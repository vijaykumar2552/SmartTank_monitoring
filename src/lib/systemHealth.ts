import type { ConnectionStatus, SensorNode, TankConfiguration } from '../types';
import { getCalibrationProblem } from './tankCalibration';
import { assessPumpCommandCapability, readReportedPumpState, REPOSITORY_PUMP_EVIDENCE } from './pumpCommands';

/**
 * System health checks
 * ====================
 * Each check is computed only from data this browser session actually received.
 * A check that could not run is "unable-to-verify" — never "passed".
 * Nothing here contacts hardware; physical devices are never claimed to be verified.
 */

export type HealthStatus = 'passed' | 'warning' | 'failed' | 'not-applicable' | 'unable-to-verify';

export interface HealthCheck {
  id: string;
  group: 'Firebase' | 'Sensors' | 'Tanks' | 'Hardware';
  label: string;
  status: HealthStatus;
  detail: string;
  action?: { to: string; label: string };
}

export interface HealthInput {
  hasConfig: boolean;
  connectionStatus: ConnectionStatus;
  signedIn: boolean;
  nodes: SensorNode[];
  configurations: TankConfiguration[];
  registeredTankCount: number | null;
  tankRegistryError: string | null;
  notificationsStatus: 'idle' | 'loading' | 'ready' | 'error';
  notificationsError: string | null;
}

const list = (items: string[]) => items.join(', ');

export function runHealthChecks(input: HealthInput): HealthCheck[] {
  const { nodes, configurations } = input;
  const loading = nodes.some((node) => node.status === 'loading');
  const checks: HealthCheck[] = [];

  // ---- Firebase -----------------------------------------------------------
  checks.push(input.hasConfig
    ? { id: 'firebase-config', group: 'Firebase', label: 'Firebase configuration', status: 'passed', detail: 'Web app configuration is present.' }
    : { id: 'firebase-config', group: 'Firebase', label: 'Firebase configuration', status: 'failed', detail: 'Required VITE_FIREBASE_* settings are missing.', action: { to: '/settings', label: 'Open settings' } });

  const connection: Record<ConnectionStatus, [HealthStatus, string]> = {
    connected: ['passed', 'Realtime listener connected in this browser session.'],
    connecting: ['unable-to-verify', 'Still connecting to the Realtime Database.'],
    reconnecting: ['warning', 'Connection lost or no node could be read; retrying.'],
    offline: ['failed', 'Firebase could not be initialised or reached.'],
    demo: ['not-applicable', 'Demo mode: no live database connection.'],
    'authentication-required': ['failed', 'Firebase requires sign-in for these paths.'],
    'permission-denied': ['failed', 'Firebase rules denied read access for this account.'],
  };
  const [connStatus, connDetail] = input.hasConfig ? connection[input.connectionStatus] : ['not-applicable', 'No configuration to connect with.'] as [HealthStatus, string];
  checks.push({ id: 'firebase-connection', group: 'Firebase', label: 'Realtime connection', status: connStatus, detail: connDetail,
    ...(connStatus === 'failed' ? { action: { to: '/firebase-diagnostics', label: 'Run diagnostics' } } : {}) });

  const denied = nodes.filter((node) => node.status === 'error');
  checks.push(loading
    ? { id: 'node-read', group: 'Firebase', label: 'Sensor path read access', status: 'unable-to-verify', detail: 'Sensor paths are still loading.' }
    : denied.length > 0
      ? { id: 'node-read', group: 'Firebase', label: 'Sensor path read access', status: denied.length === nodes.length ? 'failed' : 'warning',
          detail: `Read failed for ${list(denied.map((node) => node.id))}: ${denied[0].error ?? 'unknown error'}`, action: { to: '/firebase-diagnostics', label: 'Run diagnostics' } }
      : { id: 'node-read', group: 'Firebase', label: 'Sensor path read access', status: input.hasConfig ? 'passed' : 'not-applicable',
          detail: input.hasConfig ? `Read succeeded for ${nodes.length} node path${nodes.length === 1 ? '' : 's'}.` : 'No configuration.' });

  checks.push(input.tankRegistryError
    ? { id: 'tanks-read', group: 'Firebase', label: 'Tank list read access', status: 'failed', detail: input.tankRegistryError }
    : input.registeredTankCount === null
      ? { id: 'tanks-read', group: 'Firebase', label: 'Tank list read access', status: 'unable-to-verify', detail: '/tanks has not been read yet.' }
      : { id: 'tanks-read', group: 'Firebase', label: 'Tank list read access', status: 'passed', detail: `/tanks read: ${input.registeredTankCount} record${input.registeredTankCount === 1 ? '' : 's'}.` });

  const notif: Record<HealthInput['notificationsStatus'], HealthCheck> = {
    ready: { id: 'notifications-read', group: 'Firebase', label: 'Notifications read access', status: 'passed', detail: '/notifications loaded.' },
    error: { id: 'notifications-read', group: 'Firebase', label: 'Notifications read access', status: 'failed', detail: input.notificationsError ?? 'Notifications could not be loaded.' },
    loading: { id: 'notifications-read', group: 'Firebase', label: 'Notifications read access', status: 'unable-to-verify', detail: 'Still loading.' },
    idle: { id: 'notifications-read', group: 'Firebase', label: 'Notifications read access', status: 'unable-to-verify', detail: input.signedIn ? 'Not loaded yet.' : 'Sign in required.' },
  };
  checks.push(notif[input.notificationsStatus]);

  // ---- Sensors ------------------------------------------------------------
  const withData = nodes.filter((node) => node.latest !== null || node.history.length > 0);
  if (loading) {
    checks.push({ id: 'data-availability', group: 'Sensors', label: 'Data availability', status: 'unable-to-verify', detail: 'Sensor paths are still loading.' });
  } else if (withData.length === 0) {
    checks.push({ id: 'data-availability', group: 'Sensors', label: 'Data availability', status: denied.length ? 'unable-to-verify' : 'failed',
      detail: denied.length ? 'Sensor paths could not be read.' : 'No sensor records exist at any node path.' });
  } else {
    const missing = nodes.filter((node) => !withData.includes(node)).map((node) => node.id);
    checks.push({ id: 'data-availability', group: 'Sensors', label: 'Data availability', status: missing.length ? 'warning' : 'passed',
      detail: missing.length ? `Records at ${list(withData.map((n) => n.id))}; none at ${list(missing)}.` : `Records found at all ${nodes.length} nodes.` });
  }

  const online = nodes.filter((node) => node.status === 'online');
  const notCurrent = withData.filter((node) => node.status !== 'online');
  checks.push(loading || withData.length === 0
    ? { id: 'freshness', group: 'Sensors', label: 'Node freshness', status: loading ? 'unable-to-verify' : 'not-applicable', detail: loading ? 'Still loading.' : 'No node has data to assess.' }
    : { id: 'freshness', group: 'Sensors', label: 'Node freshness', status: online.length === 0 ? 'failed' : notCurrent.length ? 'warning' : 'passed',
        detail: notCurrent.length
          ? `${online.length} online; not current: ${list(notCurrent.map((node) => `${node.id} (${node.status})`))}.`
          : `All ${online.length} node${online.length === 1 ? '' : 's'} with data are reporting within the freshness window.`,
        action: { to: '/devices', label: 'View devices' } });

  const invalid = withData.flatMap((node) => {
    const issues: string[] = [];
    if (!node.latest) issues.push('no latest record');
    else {
      if (node.latest.level === null) issues.push(node.latest.levelRaw === undefined ? 'Level missing' : `Level ${JSON.stringify(node.latest.levelRaw)} not numeric`);
      if (node.latest.timestamp === null) issues.push('timestamp missing or unparseable');
    }
    return issues.length ? [`${node.id}: ${issues.join(', ')}`] : [];
  });
  checks.push(withData.length === 0
    ? { id: 'validity', group: 'Sensors', label: 'Latest reading validity', status: loading ? 'unable-to-verify' : 'not-applicable', detail: 'No readings to validate.' }
    : { id: 'validity', group: 'Sensors', label: 'Latest reading validity', status: invalid.length ? 'warning' : 'passed',
        detail: invalid.length ? invalid.join('; ') : 'Latest readings have a numeric Level and a parseable timestamp.' });

  // ---- Tanks --------------------------------------------------------------
  const invalidRecords = input.registeredTankCount !== null ? input.registeredTankCount - configurations.length : 0;
  const unassigned = withData.filter((node) => !configurations.some((item) => item.nodeId === node.id)).map((node) => node.id);
  if (input.tankRegistryError) {
    checks.push({ id: 'tank-config', group: 'Tanks', label: 'Tank configuration', status: 'unable-to-verify', detail: 'The tank list could not be read.' });
  } else if (configurations.length === 0) {
    checks.push({ id: 'tank-config', group: 'Tanks', label: 'Tank configuration', status: 'warning',
      detail: invalidRecords > 0 ? `${invalidRecords} record(s) in /tanks have no valid configuration.` : 'No tank has been configured; volumes cannot be calculated.',
      action: { to: '/tanks', label: 'Configure tanks' } });
  } else {
    const problems = [
      ...(invalidRecords > 0 ? [`${invalidRecords} record(s) in /tanks have no valid configuration`] : []),
      ...(unassigned.length ? [`nodes with data but no tank: ${list(unassigned)}`] : []),
    ];
    checks.push({ id: 'tank-config', group: 'Tanks', label: 'Tank configuration', status: problems.length ? 'warning' : 'passed',
      detail: problems.length ? `${configurations.length} configured; ${problems.join('; ')}.` : `${configurations.length} tank${configurations.length === 1 ? '' : 's'} configured and mapped to nodes.`,
      action: { to: '/tanks', label: 'Open tanks' } });
  }

  if (configurations.length === 0) {
    checks.push({ id: 'calibration', group: 'Tanks', label: 'Calibration readiness', status: 'not-applicable', detail: 'No configured tanks.' });
  } else {
    const notReady = configurations.flatMap((item) => {
      const problem = getCalibrationProblem(item);
      if (problem) return [`${item.name}: ${problem}`];
      if (!item.calibrationConfirmed) return [`${item.name}: not confirmed`];
      return [];
    });
    checks.push({ id: 'calibration', group: 'Tanks', label: 'Calibration readiness', status: notReady.length ? 'warning' : 'passed',
      detail: notReady.length ? notReady.join('; ') : `All ${configurations.length} tank calibration(s) complete and confirmed.`,
      action: { to: '/tanks', label: 'Open tanks' } });
  }

  // ---- Hardware -----------------------------------------------------------
  const capability = assessPumpCommandCapability({
    ...REPOSITORY_PUMP_EVIDENCE,
    nodesWithPumpFeedback: nodes.filter((node) => readReportedPumpState(node).state !== null).map((node) => node.id),
  });
  checks.push({ id: 'pump-integration', group: 'Hardware', label: 'Pump command integration', status: capability.supported ? 'passed' : 'warning',
    detail: capability.supported ? 'Command pipeline requirements met.' : `Not integrated — missing: ${list(capability.requirements.filter((r) => !r.met).map((r) => r.label.toLowerCase()))}. Pump controls are disabled.`,
    action: { to: '/pump-controls', label: 'View pump status' } });
  checks.push({ id: 'physical-devices', group: 'Hardware', label: 'Physical device verification', status: 'unable-to-verify',
    detail: 'TankSync only sees data the devices upload; sensor accuracy, wiring and installation cannot be verified from this app.' });

  return checks;
}

export function summarizeHealth(checks: HealthCheck[]): Record<HealthStatus, number> {
  const summary: Record<HealthStatus, number> = { passed: 0, warning: 0, failed: 0, 'not-applicable': 0, 'unable-to-verify': 0 };
  checks.forEach((check) => { summary[check.status] += 1; });
  return summary;
}
