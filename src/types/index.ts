export type TankShape =
  | 'Rectangle'
  | 'Circle'
  | 'Vertical Cylinder'
  | 'Horizontal Cylinder'
  | 'Square'
  | 'Custom Image';

export type SensorNodeId = 'Node1' | 'Node2' | 'Node3' | 'Node4' | 'Node5';
export type TankGeometry = 'rectangular' | 'vertical-cylinder' | 'horizontal-cylinder';
export type MeasurementUnit = 'mm' | 'cm' | 'm';
export type LevelMeaning = 'unverified' | 'distance-to-water' | 'water-height';

export interface TankConfiguration {
  id: string;
  name: string;
  property: string;
  /** Free-text physical location (e.g. "Rooftop, Block B"). */
  location: string;
  nodeId: SensorNodeId;
  geometry: TankGeometry;
  dimensionUnit: MeasurementUnit | null;
  length: number | null;
  width: number | null;
  diameter: number | null;
  height: number | null;
  levelMeaning: LevelMeaning;
  sensorUnit: MeasurementUnit | null;
  sensorMount: 'top' | 'bottom';
  emptyReference: number | null;
  fullReference: number | null;
  lowWaterThresholdPercent: number | null;
  highWaterThresholdPercent: number | null;
  batteryUnit: 'volts' | 'percent' | null;
  lowBatteryThreshold: number | null;
  calibrationConfirmed: boolean;
  updatedAt: number | null;
  updatedBy: string | null;
}

export type PumpStatus = 'ON' | 'OFF';
export type PumpMode = 'Manual' | 'Auto';
export type SensorHealth = 'Good' | 'Fair' | 'Poor' | 'Offline';
export type UpdateSource = 'Admin' | 'API' | 'Firebase';
export type NotificationType = 'info' | 'warning' | 'error' | 'success';

export interface SensorReadingFields {
  /** Sensor-specific values remain null when the device did not upload them. */
  waterLevelPercent?: number | null;
  waterLevelCm?: number | null;
  distanceCm?: number | null;
  temperatureC?: number | null;
  humidityPercent?: number | null;
  reportedStatus?: string | null;
  testMode?: boolean | null;
}

export type SensorNodeStatus =
  | 'loading'
  | 'online'
  | 'stale'
  | 'offline'
  | 'unavailable'
  | 'unknown'
  | 'error';

export interface SensorNodeRecord {
  key: string;
  timestampRaw: unknown;
  timestamp: number | null;
  levelRaw: unknown;
  level: number | null;
  batteryRaw: unknown;
  battery: number | null;
  temperatureC: number | null;
  humidityPercent: number | null;
  phRaw: unknown;
  ph: number | null;
  tdsRaw: unknown;
  tds: number | null;
  flowRateRaw: unknown;
  flowRate: number | null;
  raw: Record<string, unknown>;
}

export interface SensorNode {
  id: string;
  path: string;
  status: SensorNodeStatus;
  latest: SensorNodeRecord | null;
  history: SensorNodeRecord[];
  error: string | null;
}

export interface Tank extends SensorReadingFields {
  id: string;
  property: string;
  name: string;
  shape: TankShape;
  capacity: number;
  currentWater: number;
  /** Whether currentWater came directly from the sensor payload or was derived from waterLevel x capacity because the sensor didn't send a volume. Never silently presented as measured when it wasn't. */
  quantitySource: 'measured' | 'calculated' | 'unavailable';
  waterLevel: number;
  pumpStatus: PumpStatus;
  pumpMode: PumpMode;
  battery: number;
  batteryVoltage: number;
  signal: number;
  temperature: number;
  humidity: number;
  flowRate: number;
  ph: number | null;
  leak: boolean;
  overflow: boolean;
  dryRun: boolean;
  sensorHealth: SensorHealth;
  remarks: string;
  customImageUrl: string | null;
  status: string;
  lastUpdated: number;
}

export interface TankHistory extends SensorReadingFields {
  id: string;
  tankId: string;
  name: string;
  property: string;
  capacity: number;
  currentWater: number;
  quantitySource: 'measured' | 'calculated' | 'unavailable';
  waterLevel: number;
  pumpStatus: PumpStatus;
  pumpMode: PumpMode;
  battery: number;
  batteryVoltage: number;
  signal: number;
  temperature: number;
  humidity: number;
  flowRate: number;
  ph: number | null;
  leak: boolean;
  overflow: boolean;
  dryRun: boolean;
  sensorHealth: SensorHealth;
  remarks: string;
  source: UpdateSource;
  updatedBy: string;
  timestamp: number;
}

export type AlertSeverity = 'error' | 'warning';
export type AlertLifecycleStatus = 'active' | 'resolved';

/**
 * Persisted alert state stored alongside a notification at /notifications/{alertKey}.
 * One record per stable alert id; recurrences reuse the record and increment `occurrence`.
 */
export interface AlertNotificationState {
  alertId: string;
  alertType: string;
  alertSource: 'sensor' | 'tank';
  nodeId: string | null;
  tankId: string | null;
  severity: AlertSeverity;
  status: AlertLifecycleStatus;
  occurrence: number;
  firstDetectedAt: number;
  lastChangedAt: number;
  resolvedAt: number | null;
  readingTimestamp: number | null;
  acknowledged: boolean;
  acknowledgedAt: number | null;
  acknowledgedBy: string | null;
  readAt: number | null;
  readBy: string | null;
}

export interface Notification {
  /** Present only for records created by the alert lifecycle (kind: 'alert'). */
  alert?: AlertNotificationState;
  id: string;
  name: string;
  property: string;
  title: string;
  message: string;
  previousValue: string | null;
  newValue: string | null;
  source: UpdateSource;
  updatedBy: string;
  isRead: boolean;
  type: NotificationType;
  timestamp: number;
}

export interface AuditLog {
  /** Firebase Auth uid of the actor, when recorded. */
  actorUid?: string | null;
  tankId?: string | null;
  nodeId?: string | null;
  id: string;
  name: string;
  property: string;
  userName: string;
  phoneNumber: string | null;
  apiKey: string | null;
  source: UpdateSource;
  action: string;
  oldValue: Record<string, unknown> | null;
  newValue: Record<string, unknown> | null;
  field: string | null;
  ipAddress: string | null;
  remarks: string | null;
  timestamp: number;
}

export interface PumpLog {
  id: string;
  tankId: string;
  name: string;
  property: string;
  pumpStatus: PumpStatus;
  pumpMode: PumpMode;
  previousStatus: string | null;
  source: UpdateSource;
  updatedBy: string;
  timestamp: number;
}

export interface BatteryLog {
  id: string;
  tankId: string;
  name: string;
  property: string;
  battery: number;
  batteryVoltage: number;
  source: UpdateSource;
  updatedBy: string;
  timestamp: number;
}

export interface SensorLog {
  id: string;
  tankId: string;
  name: string;
  property: string;
  temperature: number;
  humidity: number;
  signal: number;
  flowRate: number;
  source: UpdateSource;
  updatedBy: string;
  timestamp: number;
}

export interface TankInput {
  property: string;
  name: string;
  shape?: TankShape;
  capacity: number;
  currentWater: number;
  waterLevel: number;
  pump: PumpStatus;
  pumpMode?: PumpMode;
  battery: number;
  batteryVoltage: number;
  signal: number;
  temperature: number;
  humidity: number;
  flowRate: number;
  leak: boolean;
  overflow: boolean;
  dryRun: boolean;
  sensorHealth: SensorHealth;
  remarks: string;
  customImageUrl?: string;
}

export interface AppSettings {
  autoPump: boolean;
  highThreshold: number;
  lowThreshold: number;
}

export interface Telemetry {
  waterLevel: number;
  flowRate: number;
  pumpActive: boolean;
}

export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  databaseURL: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId: string;
  telemetryPath: string;
}

export type ConnectionStatus =
  | 'connected'
  | 'connecting'
  | 'reconnecting'
  | 'offline'
  | 'demo'
  | 'authentication-required'
  | 'permission-denied';

export interface AuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  provider: string;
}
