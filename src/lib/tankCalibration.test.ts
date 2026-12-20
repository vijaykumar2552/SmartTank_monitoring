import { describe, expect, it } from 'vitest';
import {
  calculateTankCapacityLitres,
  calculateTankVolume,
  calculateUsableCapacityLitres,
  getCalibrationProblem,
  liquidVolumeLitres,
  parseTankConfiguration,
  rawReadingToWaterHeightMeters,
  toMeters,
  validateTankConfiguration,
} from './tankCalibration';
import type { TankConfiguration } from '../types';

function config(overrides: Partial<TankConfiguration> = {}): TankConfiguration {
  return {
    id: 'tank-a',
    name: 'Tank A',
    property: 'Site 1',
    location: '',
    nodeId: 'Node1',
    geometry: 'rectangular',
    dimensionUnit: 'm',
    length: 1,
    width: 1,
    diameter: null,
    height: 2,
    levelMeaning: 'distance-to-water',
    sensorUnit: 'cm',
    sensorMount: 'top',
    emptyReference: 200,
    fullReference: 20,
    lowWaterThresholdPercent: null,
    highWaterThresholdPercent: null,
    batteryUnit: null,
    lowBatteryThreshold: null,
    calibrationConfirmed: true,
    updatedAt: 1,
    updatedBy: 'test',
    ...overrides,
  };
}

describe('unit conversion', () => {
  it('converts mm, cm and m to metres', () => {
    expect(toMeters(1500, 'mm')).toBeCloseTo(1.5);
    expect(toMeters(150, 'cm')).toBeCloseTo(1.5);
    expect(toMeters(1.5, 'm')).toBe(1.5);
  });

  it('gives the same capacity regardless of dimension unit', () => {
    const inM = calculateTankCapacityLitres(config({ dimensionUnit: 'm', length: 2, width: 1, height: 1.5 }));
    const inCm = calculateTankCapacityLitres(config({ dimensionUnit: 'cm', length: 200, width: 100, height: 150 }));
    const inMm = calculateTankCapacityLitres(config({ dimensionUnit: 'mm', length: 2000, width: 1000, height: 1500 }));
    expect(inM).toBeCloseTo(3000);
    expect(inCm).toBeCloseTo(3000);
    expect(inMm).toBeCloseTo(3000);
  });
});

describe('tank geometry capacity', () => {
  it('rectangular: L × W × H', () => {
    expect(calculateTankCapacityLitres(config({ length: 2, width: 1, height: 1.5 }))).toBeCloseTo(3000);
  });

  it('vertical cylinder: π r² H', () => {
    const c = config({ geometry: 'vertical-cylinder', length: null, width: null, diameter: 1, height: 2 });
    expect(calculateTankCapacityLitres(c)).toBeCloseTo(Math.PI * 0.25 * 2 * 1000);
  });

  it('horizontal cylinder: π r² L, ignores height field', () => {
    const c = config({ geometry: 'horizontal-cylinder', length: 2, width: null, diameter: 1, height: null });
    expect(calculateTankCapacityLitres(c)).toBeCloseTo(Math.PI * 0.25 * 2 * 1000);
  });

  it('returns null for missing or non-positive dimensions or missing unit', () => {
    expect(calculateTankCapacityLitres(config({ width: null }))).toBeNull();
    expect(calculateTankCapacityLitres(config({ height: 0 }))).toBeNull();
    expect(calculateTankCapacityLitres(config({ length: -1 }))).toBeNull();
    expect(calculateTankCapacityLitres(config({ dimensionUnit: null }))).toBeNull();
    expect(calculateTankCapacityLitres(config({ geometry: 'vertical-cylinder', diameter: null }))).toBeNull();
  });

  it('horizontal cylinder partial fill uses circular segment area', () => {
    const dims = { geometry: 'horizontal-cylinder' as const, length: 2, width: null, diameter: 1, height: 1 };
    const full = Math.PI * 0.25 * 2 * 1000;
    expect(liquidVolumeLitres(dims, 0)).toBeCloseTo(0);
    expect(liquidVolumeLitres(dims, 0.5)).toBeCloseTo(full / 2);
    expect(liquidVolumeLitres(dims, 1)).toBeCloseTo(full);
    // h = r/2 → segment area = r²(π/3 − √3/4)
    expect(liquidVolumeLitres(dims, 0.25)).toBeCloseTo(0.25 * (Math.PI / 3 - Math.sqrt(3) / 4) * 2 * 1000);
    // symmetric: V(h) + V(D − h) = full
    expect(liquidVolumeLitres(dims, 0.3) + liquidVolumeLitres(dims, 0.7)).toBeCloseTo(full);
  });
});

describe('calibration', () => {
  it('never treats the raw distance as water height (top-mounted distance sensor)', () => {
    // sensor 200 cm above floor, full mark 20 cm below sensor → 1.8 m usable column
    expect(rawReadingToWaterHeightMeters(110, config())).toBeCloseTo(0.9);
    const result = calculateTankVolume(110, config());
    expect(result.status).toBe('calculated');
    expect(result.waterHeightMeters).toBeCloseTo(0.9);
    expect(result.currentLitres).toBeCloseTo(900);
    expect(result.capacityLitres).toBeCloseTo(1800);
    expect(result.geometricCapacityLitres).toBeCloseTo(2000);
    expect(result.remainingLitres).toBeCloseTo(900);
    expect(result.waterPercent).toBeCloseTo(50);
    expect(result.waterHeightPercent).toBeCloseTo(45);
  });

  it('handles mixed sensor (mm) and dimension (cm) units', () => {
    const c = config({ dimensionUnit: 'cm', length: 100, width: 100, height: 200, sensorUnit: 'mm', emptyReference: 2000, fullReference: 200 });
    const result = calculateTankVolume(1100, c);
    expect(result.currentLitres).toBeCloseTo(900);
    expect(result.capacityLitres).toBeCloseTo(1800);
  });

  it('water-height meaning subtracts the empty offset', () => {
    const c = config({ levelMeaning: 'water-height', emptyReference: 5, fullReference: 185 });
    const result = calculateTankVolume(75, c);
    expect(result.waterHeightMeters).toBeCloseTo(0.7);
    expect(result.currentLitres).toBeCloseTo(700);
    expect(result.capacityLitres).toBeCloseTo(1800);
  });

  it('bottom-mounted distance sensor rises with water', () => {
    const c = config({ sensorMount: 'bottom', emptyReference: 0, fullReference: 150 });
    expect(calculateTankVolume(60, c).currentLitres).toBeCloseTo(600);
  });

  it('horizontal cylinder calibrated volume', () => {
    const c = config({
      geometry: 'horizontal-cylinder', length: 2, width: null, diameter: 1, height: null,
      emptyReference: 110, fullReference: 10,
    });
    const result = calculateTankVolume(60, c); // h = 0.5 m = r
    expect(result.status).toBe('calculated');
    expect(result.currentLitres).toBeCloseTo(Math.PI * 0.25 * 2 * 1000 / 2);
  });

  it('clamps small sensor noise but rejects readings far outside the tank', () => {
    expect(calculateTankVolume(201, config()).currentLitres).toBe(0); // 1 cm below floor, within tolerance
    expect(calculateTankVolume(260, config()).status).toBe('out-of-calibration-range');
    expect(calculateTankVolume(-50, config()).status).toBe('out-of-calibration-range');
  });

  it('reports over-full readings above 100% without inventing remaining capacity', () => {
    const result = calculateTankVolume(10, config()); // 1.9 m, above 1.8 m full mark
    expect(result.waterPercent).toBeGreaterThan(100);
    expect(result.remainingLitres).toBe(0);
  });

  it('withholds volume when calibration is unconfirmed, unverified or reading missing', () => {
    expect(calculateTankVolume(110, config({ calibrationConfirmed: false })).currentLitres).toBeNull();
    expect(calculateTankVolume(110, config({ calibrationConfirmed: false })).status).toBe('calibration-required');
    expect(calculateTankVolume(110, config({ levelMeaning: 'unverified' })).status).toBe('measurement-unverified');
    const missing = calculateTankVolume(null, config());
    expect(missing.status).toBe('reading-unavailable');
    expect(missing.currentLitres).toBeNull();
    expect(missing.capacityLitres).toBeCloseTo(1800);
    expect(calculateTankVolume(Number.NaN, config()).status).toBe('reading-unavailable');
  });

  it('detects inverted or impossible references', () => {
    expect(getCalibrationProblem(config({ emptyReference: 20, fullReference: 200 }))).toMatch(/smaller/);
    expect(calculateTankVolume(110, config({ emptyReference: 20, fullReference: 200 })).status).toBe('invalid-calibration');
    expect(getCalibrationProblem(config({ emptyReference: 500, fullReference: 20 }))).toMatch(/taller than the tank/);
    expect(getCalibrationProblem(config({ sensorUnit: null }))).toMatch(/unit/);
    expect(calculateTankVolume(110, config({ fullReference: null })).status).toBe('calibration-required');
    expect(getCalibrationProblem(config())).toBeNull();
    expect(calculateUsableCapacityLitres(config({ emptyReference: 20, fullReference: 200 }))).toBeNull();
  });
});

describe('configuration validation', () => {
  it('accepts a complete configuration', () => {
    expect(validateTankConfiguration(config(), [])).toBeNull();
  });

  it('rejects invalid Firebase keys and missing names', () => {
    expect(validateTankConfiguration(config({ id: 'a/b' }), [])).toMatch(/Firebase/);
    expect(validateTankConfiguration(config({ id: '  ' }), [])).toMatch(/required/);
    expect(validateTankConfiguration(config({ name: '' }), [])).toMatch(/name/);
  });

  it('rejects assigning one sensor node to two tanks', () => {
    expect(validateTankConfiguration(config(), [config({ id: 'other' })])).toMatch(/already assigned/);
    expect(validateTankConfiguration(config(), [config()])).toBeNull(); // editing itself
  });

  it('validates dimensions, units and thresholds', () => {
    expect(validateTankConfiguration(config({ length: 0 }), [])).toMatch(/greater than zero/);
    expect(validateTankConfiguration(config({ dimensionUnit: null }), [])).toMatch(/dimension unit/);
    expect(validateTankConfiguration(config({ lowWaterThresholdPercent: 80, highWaterThresholdPercent: 20 }), [])).toMatch(/below/);
    expect(validateTankConfiguration(config({ highWaterThresholdPercent: 120 }), [])).toMatch(/between 0 and 100/);
    expect(validateTankConfiguration(config({ lowBatteryThreshold: 3 }), [])).toMatch(/battery unit/);
  });

  it('refuses to confirm an inconsistent calibration but allows saving it unconfirmed', () => {
    const bad = config({ emptyReference: 20, fullReference: 200 });
    expect(validateTankConfiguration(bad, [])).toMatch(/Cannot confirm calibration/);
    expect(validateTankConfiguration({ ...bad, calibrationConfirmed: false }, [])).toBeNull();
  });
});

describe('parseTankConfiguration', () => {
  it('parses legacy records without location', () => {
    const { id: _id, location: _location, ...stored } = config();
    const parsed = parseTankConfiguration('tank-a', stored);
    expect(parsed?.location).toBe('');
    expect(parsed?.emptyReference).toBe(200);
  });

  it('rejects malformed records', () => {
    expect(parseTankConfiguration('x', null)).toBeNull();
    expect(parseTankConfiguration('x', { ...config(), nodeId: 'Node9' })).toBeNull();
    expect(parseTankConfiguration('x', { ...config(), geometry: 'sphere' })).toBeNull();
  });

  it('drops non-numeric dimension values instead of guessing', () => {
    expect(parseTankConfiguration('x', { ...config(), length: '100' })?.length).toBeNull();
  });
});
