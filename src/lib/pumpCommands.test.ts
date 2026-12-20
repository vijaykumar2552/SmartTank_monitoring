import { describe, expect, it } from 'vitest';
import {
  assessPumpCommandCapability, derivePumpCommandStatus, parsePumpState, PUMP_COMMAND_COOLDOWN_MS,
  PUMP_COMMAND_TIMEOUT_MS, readReportedPumpState, REPOSITORY_PUMP_EVIDENCE, validatePumpCommandRequest,
  type PumpCommand, type PumpCommandRequest, type ReportedPumpState,
} from './pumpCommands';
import type { SensorNode } from '../types';

const NOW = 1_700_000_000_000;

function node(raw: Record<string, unknown>, status: SensorNode['status'] = 'online', timestamp = NOW - 1000): SensorNode {
  return {
    id: 'Node1', path: '/Node1', status, error: null, history: [],
    latest: {
      key: 'latest', timestampRaw: timestamp, timestamp, levelRaw: null, level: null, batteryRaw: null, battery: null,
      temperatureC: null, humidityPercent: null, phRaw: null, ph: null, tdsRaw: null, tds: null, flowRateRaw: null, flowRate: null, raw,
    },
  };
}

const reportedOff: ReportedPumpState = readReportedPumpState(node({ PumpStatus: 'OFF' }));

function request(overrides: Partial<PumpCommandRequest> = {}): PumpCommandRequest {
  return {
    nodeId: 'Node1', target: 'ON', role: 'engineer', capabilitySupported: true, assignedTankId: 't1',
    reported: reportedOff, existingCommands: [], now: NOW, ...overrides,
  };
}

function command(overrides: Partial<PumpCommand> = {}): PumpCommand {
  return { id: 'c1', nodeId: 'Node1', tankId: 't1', target: 'ON', requestedBy: 'ops@x', requestedAt: NOW - 10_000, status: 'pending', ...overrides };
}

describe('reported pump state', () => {
  it('parses only unambiguous values', () => {
    expect(parsePumpState('on')).toBe('ON');
    expect(parsePumpState(' OFF ')).toBe('OFF');
    expect(parsePumpState(true)).toBe('ON');
    expect(parsePumpState('1')).toBeNull();
    expect(parsePumpState('running')).toBeNull();
    expect(parsePumpState(undefined)).toBeNull();
  });

  it('reports nothing when the device sends no pump field', () => {
    const reported = readReportedPumpState(node({ Level: 120, Battery: 3.7 }));
    expect(reported).toMatchObject({ state: null, field: null });
  });

  it('marks stale/offline values as not current', () => {
    expect(readReportedPumpState(node({ PumpStatus: 'ON' })).current).toBe(true);
    const stale = readReportedPumpState(node({ PumpStatus: 'ON' }, 'stale'));
    expect(stale).toMatchObject({ state: 'ON', current: false, field: 'PumpStatus' });
  });
});

describe('capability assessment', () => {
  it('is unsupported for the audited repository, even if a node reports pump state', () => {
    const result = assessPumpCommandCapability({ ...REPOSITORY_PUMP_EVIDENCE, nodesWithPumpFeedback: ['Node1'] });
    expect(result.supported).toBe(false);
    expect(result.requirements.filter((item) => !item.met).map((item) => item.id)).toEqual(['backend', 'firmware']);
  });

  it('requires physical feedback in addition to backend and firmware', () => {
    expect(assessPumpCommandCapability({ backendCommandEndpoint: true, firmwareCommandHandler: true, nodesWithPumpFeedback: [] }).supported).toBe(false);
    expect(assessPumpCommandCapability({ backendCommandEndpoint: true, firmwareCommandHandler: true, nodesWithPumpFeedback: ['Node1'] }).supported).toBe(true);
  });
});

describe('command validation and authorization', () => {
  it('accepts a valid request', () => {
    expect(validatePumpCommandRequest(request())).toEqual({ ok: true, target: 'ON' });
  });

  it('refuses everything when the integration is unavailable', () => {
    expect(validatePumpCommandRequest(request({ capabilitySupported: false }))).toMatchObject({ ok: false, reason: expect.stringMatching(/not available/) });
  });

  it('requires admin or engineer role', () => {
    for (const role of [undefined, null, 'viewer', 'ADMIN', '']) {
      expect(validatePumpCommandRequest(request({ role })).ok).toBe(false);
    }
    expect(validatePumpCommandRequest(request({ role: 'admin' })).ok).toBe(true);
  });

  it('validates target, tank assignment and node freshness', () => {
    expect(validatePumpCommandRequest(request({ target: 'START' })).ok).toBe(false);
    expect(validatePumpCommandRequest(request({ assignedTankId: null })).ok).toBe(false);
    expect(validatePumpCommandRequest(request({ reported: readReportedPumpState(node({ PumpStatus: 'OFF' }, 'offline')) })))
      .toMatchObject({ ok: false, reason: expect.stringMatching(/not online/) });
    expect(validatePumpCommandRequest(request({ reported: null })).ok).toBe(false);
  });

  it('rejects a command for a state the device already reports', () => {
    expect(validatePumpCommandRequest(request({ target: 'OFF' }))).toMatchObject({ ok: false, reason: expect.stringMatching(/already reports/) });
  });
});

describe('duplicate prevention', () => {
  it('blocks while a command for the node is pending', () => {
    const result = validatePumpCommandRequest(request({ existingCommands: [command({ target: 'ON' })] }));
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/awaiting confirmation/) });
  });

  it('blocks repeating the same target within the cooldown even after failure', () => {
    const failed = command({ status: 'failed', requestedAt: NOW - PUMP_COMMAND_COOLDOWN_MS + 1000 });
    expect(validatePumpCommandRequest(request({ existingCommands: [failed] }))).toMatchObject({ ok: false, reason: expect.stringMatching(/Wait/) });
  });

  it('allows a retry after a timed-out command and the cooldown', () => {
    const old = command({ requestedAt: NOW - PUMP_COMMAND_TIMEOUT_MS - 1 });
    expect(validatePumpCommandRequest(request({ existingCommands: [old] })).ok).toBe(true);
  });

  it('ignores commands for other nodes', () => {
    expect(validatePumpCommandRequest(request({ existingCommands: [command({ nodeId: 'Node2' })] })).ok).toBe(true);
  });
});

describe('command status', () => {
  it('stays pending without physical confirmation, even if requested', () => {
    expect(derivePumpCommandStatus(command(), null, NOW).status).toBe('pending');
  });

  it('does not treat an old reading as confirmation', () => {
    const before = { state: 'ON' as const, readingTimestamp: NOW - 20_000 };
    expect(derivePumpCommandStatus(command(), before, NOW).status).toBe('pending');
  });

  it('succeeds only when a later reading reports the requested state', () => {
    expect(derivePumpCommandStatus(command(), { state: 'OFF', readingTimestamp: NOW - 1000 }, NOW).status).toBe('pending');
    expect(derivePumpCommandStatus(command(), { state: 'ON', readingTimestamp: NOW - 1000 }, NOW))
      .toEqual({ status: 'succeeded', confirmedAt: NOW - 1000 });
  });

  it('times out without confirmation', () => {
    const old = command({ requestedAt: NOW - PUMP_COMMAND_TIMEOUT_MS - 1 });
    expect(derivePumpCommandStatus(old, { state: 'OFF', readingTimestamp: NOW - 500 }, NOW).status).toBe('timed-out');
  });

  it('keeps backend-reported failure and final states', () => {
    expect(derivePumpCommandStatus(command({ status: 'failed', error: 'downlink rejected' }), { state: 'ON', readingTimestamp: NOW }, NOW).status).toBe('failed');
    expect(derivePumpCommandStatus(command({ status: 'succeeded', confirmedAt: 5 }), null, NOW)).toEqual({ status: 'succeeded', confirmedAt: 5 });
  });
});
