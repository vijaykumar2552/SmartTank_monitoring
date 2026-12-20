import type { SensorNode, SensorNodeStatus } from '../types';

/**
 * Pump state and command contract
 * ===============================
 * Two different things are never mixed:
 *   - REPORTED state: what the device itself last uplinked (e.g. `PumpStatus: "ON"`).
 *     This is the only source for "the pump is ON/OFF".
 *   - REQUESTED state: what a user asked for. A request is never shown as the pump's state;
 *     a command only becomes `succeeded` when a reading taken AFTER the request reports
 *     the requested state.
 *
 * Repository audit (2026-12-20): no command pipeline exists.
 *   - server/ bridge handles TTS uplinks only (POST /webhooks/tts); no downlink/command endpoint.
 *   - no ESP32/firmware command handler in this repository.
 *   - no /pumps or /commands paths in the app or database rules.
 * Therefore command capability is reported as unsupported and no commands are written.
 */

export type PumpState = 'ON' | 'OFF';

export interface ReportedPumpState {
  nodeId: string;
  /** Parsed state, or null when the device sent no recognisable pump field. */
  state: PumpState | null;
  /** The raw value as received, for display/diagnostics. */
  rawValue: unknown;
  /** Field name the value came from, e.g. "PumpStatus". */
  field: string | null;
  /** Timestamp of the reading that carried the value. */
  readingTimestamp: number | null;
  nodeStatus: SensorNodeStatus;
  /** True only when the node is online, i.e. the reported state is current. */
  current: boolean;
}

const PUMP_FIELDS = ['PumpStatus', 'pumpStatus', 'Pump', 'pump'];

/** Strict parsing: only unambiguous ON/OFF values are accepted; anything else stays unknown. */
export function parsePumpState(value: unknown): PumpState | null {
  if (typeof value === 'boolean') return value ? 'ON' : 'OFF';
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return normalized === 'ON' || normalized === 'OFF' ? normalized : null;
}

export function readReportedPumpState(node: SensorNode): ReportedPumpState {
  const raw = node.latest?.raw;
  const field = raw ? PUMP_FIELDS.find((key) => Object.prototype.hasOwnProperty.call(raw, key)) ?? null : null;
  const rawValue = field && raw ? raw[field] : undefined;
  return {
    nodeId: node.id,
    state: parsePumpState(rawValue),
    rawValue,
    field,
    readingTimestamp: node.latest?.timestamp ?? null,
    nodeStatus: node.status,
    current: node.status === 'online',
  };
}

// ---------------------------------------------------------------------------
// Capability assessment
// ---------------------------------------------------------------------------

export interface PumpIntegrationEvidence {
  /** A trusted backend endpoint that accepts authenticated pump commands and relays them to the device. */
  backendCommandEndpoint: boolean;
  /** Device firmware that executes commands and acknowledges them. */
  firmwareCommandHandler: boolean;
  /** Nodes whose uplinks carry a parseable physical pump-state field (needed for confirmation). */
  nodesWithPumpFeedback: string[];
}

/** Findings from the repository audit. Change only when the real integration exists. */
export const REPOSITORY_PUMP_EVIDENCE: Omit<PumpIntegrationEvidence, 'nodesWithPumpFeedback'> = {
  backendCommandEndpoint: false,
  firmwareCommandHandler: false,
};

export interface IntegrationRequirement {
  id: 'backend' | 'firmware' | 'feedback';
  label: string;
  met: boolean;
  detail: string;
}

export function assessPumpCommandCapability(evidence: PumpIntegrationEvidence): {
  supported: boolean;
  requirements: IntegrationRequirement[];
} {
  const requirements: IntegrationRequirement[] = [
    {
      id: 'backend',
      label: 'Trusted command endpoint',
      met: evidence.backendCommandEndpoint,
      detail: evidence.backendCommandEndpoint
        ? 'Backend accepts authenticated commands.'
        : 'The server/ bridge only receives TTS uplinks; it has no endpoint that verifies the user role and sends a downlink.',
    },
    {
      id: 'firmware',
      label: 'Device command handler',
      met: evidence.firmwareCommandHandler,
      detail: evidence.firmwareCommandHandler
        ? 'Firmware executes and acknowledges commands.'
        : 'No device firmware that receives pump commands (e.g. a LoRaWAN downlink handler driving a relay) is present.',
    },
    {
      id: 'feedback',
      label: 'Physical state feedback',
      met: evidence.nodesWithPumpFeedback.length > 0,
      detail: evidence.nodesWithPumpFeedback.length > 0
        ? `Pump state reported by ${evidence.nodesWithPumpFeedback.join(', ')}.`
        : 'No node uplink reports a pump state field (e.g. PumpStatus: "ON"/"OFF"), so a command could never be confirmed.',
    },
  ];
  return { supported: requirements.every((item) => item.met), requirements };
}

// ---------------------------------------------------------------------------
// Command contract (for the backend/firmware integration; nothing is sent today)
// ---------------------------------------------------------------------------

export type PumpCommandStatus = 'pending' | 'succeeded' | 'failed' | 'timed-out';

export interface PumpCommand {
  id: string;
  nodeId: string;
  tankId: string;
  target: PumpState;
  requestedBy: string;
  requestedAt: number;
  status: PumpCommandStatus;
  /** Set by the backend/device when delivery or execution fails. */
  error?: string | null;
  confirmedAt?: number | null;
}

export const PUMP_COMMAND_TIMEOUT_MS = 2 * 60_000;
export const PUMP_COMMAND_COOLDOWN_MS = 30_000;
const COMMAND_ROLES = new Set(['admin', 'engineer']);

export interface PumpCommandRequest {
  nodeId: string;
  target: unknown;
  role: unknown;
  capabilitySupported: boolean;
  assignedTankId: string | null;
  reported: ReportedPumpState | null;
  existingCommands: PumpCommand[];
  now: number;
}

export type PumpCommandValidation = { ok: true; target: PumpState } | { ok: false; reason: string };

export function validatePumpCommandRequest(request: PumpCommandRequest): PumpCommandValidation {
  if (!request.capabilitySupported) {
    return { ok: false, reason: 'Pump command integration is not available; no command was sent.' };
  }
  if (typeof request.role !== 'string' || !COMMAND_ROLES.has(request.role)) {
    return { ok: false, reason: 'An admin or engineer role is required to control pumps.' };
  }
  const target = request.target === 'ON' || request.target === 'OFF' ? request.target : null;
  if (!target) return { ok: false, reason: 'Command target must be ON or OFF.' };
  if (!request.assignedTankId) return { ok: false, reason: `${request.nodeId} is not assigned to a tank.` };
  if (!request.reported?.current) {
    return { ok: false, reason: `${request.nodeId} is not online; its pump state cannot be confirmed.` };
  }
  if (request.reported.state === target) {
    return { ok: false, reason: `The device already reports the pump as ${target}.` };
  }
  const forNode = request.existingCommands.filter((command) => command.nodeId === request.nodeId);
  const pending = forNode.find((command) => resolveStatus(command, request.reported, request.now) === 'pending');
  if (pending) {
    return { ok: false, reason: `A ${pending.target} command for ${request.nodeId} is still awaiting confirmation.` };
  }
  const recent = forNode.find((command) => command.target === target && request.now - command.requestedAt < PUMP_COMMAND_COOLDOWN_MS);
  if (recent) {
    return { ok: false, reason: `A ${target} command was sent less than ${PUMP_COMMAND_COOLDOWN_MS / 1000} s ago. Wait before retrying.` };
  }
  return { ok: true, target };
}

/**
 * Derives a command's status from device evidence. `succeeded` requires a reading taken
 * after the request that reports the requested state — the request alone proves nothing.
 */
export function derivePumpCommandStatus(
  command: PumpCommand,
  reported: Pick<ReportedPumpState, 'state' | 'readingTimestamp'> | null,
  now: number,
  timeoutMs = PUMP_COMMAND_TIMEOUT_MS
): { status: PumpCommandStatus; confirmedAt: number | null } {
  if (command.status === 'failed' || command.status === 'succeeded' || command.status === 'timed-out') {
    return { status: command.status, confirmedAt: command.confirmedAt ?? null };
  }
  if (reported && reported.readingTimestamp !== null && reported.readingTimestamp > command.requestedAt &&
      reported.state === command.target) {
    return { status: 'succeeded', confirmedAt: reported.readingTimestamp };
  }
  if (now - command.requestedAt > timeoutMs) return { status: 'timed-out', confirmedAt: null };
  return { status: 'pending', confirmedAt: null };
}

function resolveStatus(command: PumpCommand, reported: ReportedPumpState | null, now: number): PumpCommandStatus {
  return derivePumpCommandStatus(command, reported, now).status;
}
