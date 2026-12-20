import type {
  LevelMeaning, MeasurementUnit, SensorNodeId, TankConfiguration, TankGeometry,
} from '../types';

/**
 * Tank calibration model
 * ======================
 * All internal maths is done in METRES; volumes are returned in LITRES (1 m³ = 1000 L).
 *
 * The raw sensor `Level` value is never treated as water height. It is converted
 * using the installation reference readings recorded by the operator:
 *
 *   emptyReference – raw Level reading when the tank is physically empty
 *   fullReference  – raw Level reading when the tank is at its normal full mark
 *
 * Water height above the tank floor (metres):
 *   distance-to-water, sensor mounted at top :  h = empty − reading
 *   distance-to-water, sensor mounted at bottom / water-height : h = reading − empty
 *
 * Because the sensor unit is a physical length, the difference between two readings
 * is a physical water height — no linear stretching onto the tank height is applied.
 * The full mark's height defines the usable capacity; percentages and remaining
 * capacity are relative to that usable capacity.
 */

export const UNIT_TO_METERS: Record<MeasurementUnit, number> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
};

/** Readings may exceed the physical range by sensor noise; beyond this they are rejected. */
const RANGE_TOLERANCE_FRACTION = 0.02;
const RANGE_TOLERANCE_MIN_METERS = 0.01;

export type TankCalculationStatus =
  | 'calibration-required'
  | 'measurement-unverified'
  | 'invalid-calibration'
  | 'reading-unavailable'
  | 'out-of-calibration-range'
  | 'calculated';

export interface TankVolumeCalculation {
  status: TankCalculationStatus;
  /** Geometric (brim) capacity from internal dimensions. */
  geometricCapacityLitres: number | null;
  /** Usable capacity at the calibrated full mark. Percent/remaining are relative to this. */
  capacityLitres: number | null;
  currentLitres: number | null;
  remainingLitres: number | null;
  waterHeightMeters: number | null;
  /** Water height as % of the internal tank height. */
  waterHeightPercent: number | null;
  /** Current volume as % of usable (full-mark) capacity. May exceed 100 if over the full mark. */
  waterPercent: number | null;
}

export interface TankDimensionsMeters {
  geometry: TankGeometry;
  length: number;
  width: number | null;
  diameter: number | null;
  /** Internal height of the liquid column (equals diameter for horizontal cylinders). */
  height: number;
}

function isPositive(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function toMeters(value: number, unit: MeasurementUnit): number {
  return value * UNIT_TO_METERS[unit];
}

export function fromMeters(meters: number, unit: MeasurementUnit): number {
  return meters / UNIT_TO_METERS[unit];
}

/** Internal dimensions converted to metres, or null if incomplete/invalid for the geometry. */
export function getTankDimensionsMeters(config: TankConfiguration): TankDimensionsMeters | null {
  const unit = config.dimensionUnit;
  if (!unit) return null;
  const conv = (value: number | null) => (isFiniteNumber(value) ? toMeters(value, unit) : null);
  const length = conv(config.length);
  const width = conv(config.width);
  const diameter = conv(config.diameter);
  const height = conv(config.height);

  if (config.geometry === 'rectangular' && isPositive(length) && isPositive(width) && isPositive(height)) {
    return { geometry: 'rectangular', length, width, diameter: null, height };
  }
  if (config.geometry === 'vertical-cylinder' && isPositive(diameter) && isPositive(height)) {
    return { geometry: 'vertical-cylinder', length: diameter, width: null, diameter, height };
  }
  if (config.geometry === 'horizontal-cylinder' && isPositive(length) && isPositive(diameter)) {
    return { geometry: 'horizontal-cylinder', length, width: null, diameter, height: diameter };
  }
  return null;
}

/**
 * Liquid volume (litres) for a water height in metres. Height is clamped to [0, tank height].
 * Horizontal cylinder uses the circular-segment area: A = r²·acos((r−h)/r) − (r−h)·√(2rh − h²).
 */
export function liquidVolumeLitres(dimensions: TankDimensionsMeters, waterHeightMeters: number): number {
  const h = Math.min(Math.max(waterHeightMeters, 0), dimensions.height);
  if (dimensions.geometry === 'rectangular') {
    return dimensions.length * (dimensions.width ?? 0) * h * 1000;
  }
  const radius = (dimensions.diameter ?? 0) / 2;
  if (dimensions.geometry === 'vertical-cylinder') {
    return Math.PI * radius ** 2 * h * 1000;
  }
  const segmentArea = radius ** 2 * Math.acos((radius - h) / radius)
    - (radius - h) * Math.sqrt(Math.max(0, 2 * radius * h - h ** 2));
  return segmentArea * dimensions.length * 1000;
}

export function calculateTankCapacityLitres(config: TankConfiguration): number | null {
  const dimensions = getTankDimensionsMeters(config);
  if (!dimensions) return null;
  const capacity = liquidVolumeLitres(dimensions, dimensions.height);
  return Number.isFinite(capacity) && capacity > 0 ? capacity : null;
}

/** Direction of the raw reading relative to water height: +1 rises with water, −1 falls. */
function readingDirection(config: TankConfiguration): 1 | -1 {
  return config.levelMeaning === 'distance-to-water' && config.sensorMount === 'top' ? -1 : 1;
}

/** Physical water height (m) implied by a raw reading, or null if calibration is incomplete. */
export function rawReadingToWaterHeightMeters(rawLevel: number, config: TankConfiguration): number | null {
  if (!config.sensorUnit || !isFiniteNumber(config.emptyReference) || !isFiniteNumber(rawLevel)) return null;
  const delta = toMeters(rawLevel, config.sensorUnit) - toMeters(config.emptyReference, config.sensorUnit);
  return readingDirection(config) * delta;
}

/** Height of the calibrated full mark (m), or null when references are missing/invalid. */
export function fullMarkHeightMeters(config: TankConfiguration): number | null {
  if (!isFiniteNumber(config.fullReference)) return null;
  const height = rawReadingToWaterHeightMeters(config.fullReference, config);
  return height !== null && height > 0 ? height : null;
}

function rangeToleranceMeters(tankHeight: number): number {
  return Math.max(RANGE_TOLERANCE_MIN_METERS, tankHeight * RANGE_TOLERANCE_FRACTION);
}

/**
 * Returns a human-readable calibration problem, or null when the calibration is
 * structurally complete and consistent with the tank dimensions.
 */
export function getCalibrationProblem(config: TankConfiguration): string | null {
  const dimensions = getTankDimensionsMeters(config);
  if (!dimensions) return 'Valid positive internal dimensions and a dimension unit are required.';
  if (config.levelMeaning === 'unverified') return 'Verify what the sensor Level field measures.';
  if (!config.sensorUnit) return 'Choose the unit of the sensor Level reading.';
  if (!isFiniteNumber(config.emptyReference) || !isFiniteNumber(config.fullReference)) {
    return 'Enter both the empty-tank and full-tank reference readings.';
  }
  const fullHeight = fullMarkHeightMeters(config);
  if (fullHeight === null) {
    return readingDirection(config) === -1
      ? 'For a top-mounted distance sensor the full reading must be smaller than the empty reading.'
      : 'The full reading must be larger than the empty reading for this sensor type.';
  }
  if (fullHeight > dimensions.height + rangeToleranceMeters(dimensions.height)) {
    return 'The empty/full references imply a water column taller than the tank. Check the units and readings.';
  }
  return null;
}

/** Usable capacity at the calibrated full mark, independent of any live reading. */
export function calculateUsableCapacityLitres(config: TankConfiguration): number | null {
  if (getCalibrationProblem(config) !== null) return null;
  const dimensions = getTankDimensionsMeters(config);
  const fullHeight = fullMarkHeightMeters(config);
  if (!dimensions || fullHeight === null) return null;
  return liquidVolumeLitres(dimensions, fullHeight);
}

export function formatWaterHeight(meters: number | null, unit: MeasurementUnit | null): string {
  if (meters === null || unit === null) return 'Calibration required';
  return `${fromMeters(meters, unit).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${unit}`;
}

/**
 * Converts a raw Level reading to calibrated water volume.
 * `rawLevel` must be null when the reading is unavailable, stale or offline —
 * callers decide freshness; this function never invents a value.
 */
export function calculateTankVolume(
  rawLevel: number | null,
  config: TankConfiguration
): TankVolumeCalculation {
  const geometricCapacityLitres = calculateTankCapacityLitres(config);
  const base: TankVolumeCalculation = {
    status: 'calibration-required',
    geometricCapacityLitres,
    capacityLitres: null,
    currentLitres: null,
    remainingLitres: null,
    waterHeightMeters: null,
    waterHeightPercent: null,
    waterPercent: null,
  };

  const dimensions = getTankDimensionsMeters(config);
  if (!dimensions) return base;
  if (config.levelMeaning === 'unverified') return { ...base, status: 'measurement-unverified' };
  const problem = getCalibrationProblem(config);
  if (problem !== null) {
    const incomplete = !config.sensorUnit || !isFiniteNumber(config.emptyReference) || !isFiniteNumber(config.fullReference);
    return { ...base, status: incomplete ? 'calibration-required' : 'invalid-calibration' };
  }
  if (!config.calibrationConfirmed) return base;

  const capacityLitres = calculateUsableCapacityLitres(config);
  if (capacityLitres === null || capacityLitres <= 0) return { ...base, status: 'invalid-calibration' };
  const withCapacity = { ...base, capacityLitres };

  if (!isFiniteNumber(rawLevel)) return { ...withCapacity, status: 'reading-unavailable' };
  const rawHeight = rawReadingToWaterHeightMeters(rawLevel, config);
  if (rawHeight === null) return { ...withCapacity, status: 'reading-unavailable' };

  const tolerance = rangeToleranceMeters(dimensions.height);
  if (rawHeight < -tolerance || rawHeight > dimensions.height + tolerance) {
    return { ...withCapacity, status: 'out-of-calibration-range' };
  }
  const waterHeightMeters = Math.min(Math.max(rawHeight, 0), dimensions.height);
  const currentLitres = liquidVolumeLitres(dimensions, waterHeightMeters);

  return {
    status: 'calculated',
    geometricCapacityLitres,
    capacityLitres,
    currentLitres,
    remainingLitres: Math.max(0, capacityLitres - currentLitres),
    waterHeightMeters,
    waterHeightPercent: (waterHeightMeters / dimensions.height) * 100,
    waterPercent: (currentLitres / capacityLitres) * 100,
  };
}

export function isSensorNodeId(value: unknown): value is SensorNodeId {
  return value === 'Node1' || value === 'Node2' || value === 'Node3' || value === 'Node4' || value === 'Node5';
}

const FORBIDDEN_KEY_CHARACTERS = ['.', '#', '$', '[', ']', '/'];

/** Validates a configuration before it is written to Firebase. Returns an error message or null. */
export function validateTankConfiguration(
  configuration: TankConfiguration,
  existing: TankConfiguration[]
): string | null {
  const tankId = configuration.id.trim();
  if (!tankId) return 'Tank ID is required.';
  if (FORBIDDEN_KEY_CHARACTERS.some((character) => tankId.includes(character))) {
    return 'Tank ID contains a character Firebase does not allow in a key (. # $ [ ] /).';
  }
  if (tankId.length > 64) return 'Tank ID must be 64 characters or fewer.';
  if (!configuration.name.trim() || !configuration.property.trim()) return 'Tank name and property/site are required.';
  if (configuration.name.trim().length > 100 || configuration.property.trim().length > 100 ||
      (configuration.location ?? '').trim().length > 200) {
    return 'Name and property must be 100 characters or fewer; location 200 or fewer.';
  }
  if (!isSensorNodeId(configuration.nodeId)) return 'Choose a valid sensor node.';
  if (existing.some((item) => item.id.trim() !== tankId && item.nodeId === configuration.nodeId)) {
    return `${configuration.nodeId} is already assigned to another tank.`;
  }

  const dimensions = [configuration.length, configuration.width, configuration.diameter, configuration.height];
  if (dimensions.some((value) => value !== null && (!Number.isFinite(value) || value <= 0))) {
    return 'Entered tank dimensions must be finite and greater than zero.';
  }
  if (dimensions.some((value) => value !== null) && !configuration.dimensionUnit) {
    return 'Choose a dimension unit for the entered tank dimensions.';
  }
  if ([configuration.emptyReference, configuration.fullReference].some((value) => value !== null && !Number.isFinite(value))) {
    return 'Reference readings must be finite numbers.';
  }
  if ((configuration.emptyReference !== null || configuration.fullReference !== null) && !configuration.sensorUnit) {
    return 'Choose the sensor unit for the reference readings.';
  }

  const low = configuration.lowWaterThresholdPercent;
  const high = configuration.highWaterThresholdPercent;
  if ([low, high].some((value) => value !== null && !Number.isFinite(value))) return 'Water thresholds must be finite numbers.';
  if (low !== null && (low < 0 || low > 100)) return 'Low water threshold must be between 0 and 100%.';
  if (high !== null && (high < 0 || high > 100)) return 'High water threshold must be between 0 and 100%.';
  if (low !== null && high !== null && low >= high) return 'Low water threshold must be below the high water threshold.';

  if (configuration.lowBatteryThreshold !== null &&
      (!Number.isFinite(configuration.lowBatteryThreshold) || configuration.lowBatteryThreshold < 0)) {
    return 'Battery threshold must be a finite non-negative number.';
  }
  if (configuration.batteryUnit === 'percent' && configuration.lowBatteryThreshold !== null && configuration.lowBatteryThreshold > 100) {
    return 'A percentage battery threshold cannot exceed 100.';
  }
  if (configuration.lowBatteryThreshold !== null && configuration.batteryUnit === null) {
    return 'Choose the battery unit before setting a battery threshold.';
  }

  if (configuration.calibrationConfirmed) {
    const problem = getCalibrationProblem(configuration);
    if (problem) return `Cannot confirm calibration: ${problem}`;
  }
  return null;
}

export function parseTankConfiguration(id: string, value: unknown): TankConfiguration | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.name !== 'string' || typeof raw.property !== 'string' || !isSensorNodeId(raw.nodeId)) return null;
  const geometry = parseGeometry(raw.geometry);
  const dimensionUnit = parseUnit(raw.dimensionUnit);
  const sensorUnit = parseUnit(raw.sensorUnit);
  const levelMeaning = parseMeaning(raw.levelMeaning);
  if (!geometry || !levelMeaning || (raw.sensorMount !== 'top' && raw.sensorMount !== 'bottom')) return null;

  return {
    id,
    name: raw.name,
    property: raw.property,
    location: typeof raw.location === 'string' ? raw.location : '',
    nodeId: raw.nodeId,
    geometry,
    dimensionUnit,
    length: readNullableNumber(raw.length),
    width: readNullableNumber(raw.width),
    diameter: readNullableNumber(raw.diameter),
    height: readNullableNumber(raw.height),
    levelMeaning,
    sensorUnit,
    sensorMount: raw.sensorMount,
    emptyReference: readNullableNumber(raw.emptyReference),
    fullReference: readNullableNumber(raw.fullReference),
    lowWaterThresholdPercent: readNullableNumber(raw.lowWaterThresholdPercent),
    highWaterThresholdPercent: readNullableNumber(raw.highWaterThresholdPercent),
    batteryUnit: raw.batteryUnit === 'volts' || raw.batteryUnit === 'percent' ? raw.batteryUnit : null,
    lowBatteryThreshold: readNullableNumber(raw.lowBatteryThreshold),
    calibrationConfirmed: raw.calibrationConfirmed === true,
    updatedAt: readNullableNumber(raw.updatedAt),
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : null,
  };
}

function parseGeometry(value: unknown): TankGeometry | null {
  return value === 'rectangular' || value === 'vertical-cylinder' || value === 'horizontal-cylinder'
    ? value
    : null;
}

function parseUnit(value: unknown): MeasurementUnit | null {
  return value === 'mm' || value === 'cm' || value === 'm' ? value : null;
}

function parseMeaning(value: unknown): LevelMeaning | null {
  return value === 'unverified' || value === 'distance-to-water' || value === 'water-height'
    ? value
    : null;
}

function readNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
