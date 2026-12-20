/**
 * FIREBASE REALTIME DATABASE — PATH CONFIGURATION
 * ================================================
 * This is the ONE place to change if your Firebase Realtime Database uses
 * different top-level paths than TankSync's defaults. Every hook and page
 * that reads/writes tank data imports these constants instead of hardcoding
 * path strings.
 *
 * Live sensor roots:
 *   Node1 ... Node5 -> current records or timestamp-keyed sensor history
 *
 * Legacy management paths remain available to existing features:
 *   tanks/{tankId}          -> tank configuration and management fields
 *   history/{entryId}       -> append-only log of every tank update (for charts/reports)
 *   notifications/{id}      -> user-facing alerts/notifications
 *   auditLogs/{id}          -> who/what/when changed a tank (compliance trail)
 *   pumpLogs/{id}           -> pump ON/OFF transitions
 */
export const FIREBASE_PATHS = {
  telemetry: '/Node1',
  tanks: 'tanks',
  history: 'history',
  notifications: 'notifications',
  auditLogs: 'auditLogs',
  pumpLogs: 'pumpLogs',
  sensorNodes: ['Node1', 'Node2', 'Node3', 'Node4', 'Node5'],
} as const;

export function resolveTelemetryPath(configuredPath?: string | null): string {
  return configuredPath || FIREBASE_PATHS.telemetry;
}

export type FirebasePathKey = keyof typeof FIREBASE_PATHS;
