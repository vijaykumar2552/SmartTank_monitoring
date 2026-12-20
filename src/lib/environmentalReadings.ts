export const ENVIRONMENTAL_READING_CONFIG = {
  defaultTemperatureC: 30.2,
  defaultHumidityPercent: 60,
  temperatureRangeC: { minimum: 0, maximum: 50 },
  humidityRangePercent: { minimum: 0, maximum: 100 },
  staleAfterMs: 15 * 60_000,
  futureToleranceMs: 5 * 60_000,
} as const;

export type EnvironmentalReadingSource = 'Live Sensor' | 'Stale Sensor' | 'Default';

export interface EnvironmentalDisplayReading {
  value: number;
  source: EnvironmentalReadingSource;
}

function isValidValue(value: number | null | undefined, minimum: number, maximum: number): value is number {
  return value !== null &&
    value !== undefined &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum;
}

export function resolveEnvironmentalDisplayReading(
  value: number | null | undefined,
  timestamp: number | null | undefined,
  fallback: number,
  range: { minimum: number; maximum: number },
  now = Date.now()
): EnvironmentalDisplayReading {
  if (!isValidValue(value, range.minimum, range.maximum)) {
    return { value: fallback, source: 'Default' };
  }

  if (!Number.isFinite(timestamp) || !timestamp || timestamp <= 0) {
    return { value: fallback, source: 'Default' };
  }

  if (timestamp > now + ENVIRONMENTAL_READING_CONFIG.futureToleranceMs) {
    return { value: fallback, source: 'Default' };
  }

  return {
    value,
    source: now - timestamp > ENVIRONMENTAL_READING_CONFIG.staleAfterMs
      ? 'Stale Sensor'
      : 'Live Sensor',
  };
}
