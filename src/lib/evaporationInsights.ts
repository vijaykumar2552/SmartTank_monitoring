export const EVAPORATION_MODEL_CONFIG = {
  temperature: {
    minimumC: 10,
    maximumC: 40,
    weight: 0.6,
  },
  humidityWeight: 0.4,
  riskThresholds: {
    moderate: 25,
    high: 50,
    veryHigh: 75,
  },
  freshnessMs: 15 * 60_000,
  futureToleranceMs: 5 * 60_000,
} as const;

export type EvaporationRisk = 'Low' | 'Moderate' | 'High' | 'Very High';

export interface EvaporationEstimate {
  score: number;
  risk: EvaporationRisk;
  explanation: string;
}

export type EvaporationReadingResult =
  | { available: true; estimate: EvaporationEstimate }
  | { available: false; reason: 'missing' | 'invalid' | 'stale' | 'future' };

function isValidConditions(temperatureC: number, relativeHumidityPercent: number): boolean {
  return Number.isFinite(temperatureC) &&
    temperatureC >= 0 &&
    temperatureC <= 50 &&
    Number.isFinite(relativeHumidityPercent) &&
    relativeHumidityPercent >= 0 &&
    relativeHumidityPercent <= 100;
}

/** Preliminary environmental index; it is not a physical evaporation rate. */
export function estimateEvaporationPotential(
  temperatureC: number,
  relativeHumidityPercent: number
): EvaporationEstimate | null {
  if (!isValidConditions(temperatureC, relativeHumidityPercent)) return null;

  const { temperature, humidityWeight, riskThresholds } = EVAPORATION_MODEL_CONFIG;
  const temperatureFactor = Math.max(
    0,
    Math.min(1, (temperatureC - temperature.minimumC) / (temperature.maximumC - temperature.minimumC))
  );
  const dryAirFactor = (100 - relativeHumidityPercent) / 100;
  const score = Math.round(
    100 * (temperature.weight * temperatureFactor + humidityWeight * dryAirFactor)
  );
  const risk: EvaporationRisk =
    score >= riskThresholds.veryHigh ? 'Very High' :
    score >= riskThresholds.high ? 'High' :
    score >= riskThresholds.moderate ? 'Moderate' : 'Low';

  const temperatureEffect = temperatureFactor >= 0.66
    ? 'The relatively warm air increases evaporation potential.'
    : temperatureFactor <= 0.33
      ? 'The cooler air limits evaporation potential.'
      : 'Air temperature contributes a moderate amount to evaporation potential.';
  const humidityEffect = relativeHumidityPercent < 40
    ? 'Low relative humidity increases the potential.'
    : relativeHumidityPercent >= 70
      ? 'High relative humidity reduces the potential.'
      : 'Relative humidity has a moderate effect.';

  return {
    score,
    risk,
    explanation: `${temperatureEffect} ${humidityEffect} Actual evaporation also depends on wind, sunlight, water temperature, and exposed surface area.`,
  };
}

export function evaluateEvaporationReading(
  temperatureC: number | null | undefined,
  relativeHumidityPercent: number | null | undefined,
  timestamp: number | null | undefined,
  now = Date.now()
): EvaporationReadingResult {
  if (
    temperatureC === null || temperatureC === undefined ||
    relativeHumidityPercent === null || relativeHumidityPercent === undefined ||
    timestamp === null || timestamp === undefined
  ) {
    return { available: false, reason: 'missing' };
  }
  if (
    !isValidConditions(temperatureC, relativeHumidityPercent) ||
    !Number.isFinite(timestamp) ||
    timestamp <= 0
  ) {
    return { available: false, reason: 'invalid' };
  }
  if (timestamp > now + EVAPORATION_MODEL_CONFIG.futureToleranceMs) {
    return { available: false, reason: 'future' };
  }
  if (now - timestamp > EVAPORATION_MODEL_CONFIG.freshnessMs) {
    return { available: false, reason: 'stale' };
  }
  const estimate = estimateEvaporationPotential(temperatureC, relativeHumidityPercent);
  return estimate
    ? { available: true, estimate }
    : { available: false, reason: 'invalid' };
}
