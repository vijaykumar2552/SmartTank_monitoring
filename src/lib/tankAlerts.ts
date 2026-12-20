import type { SensorNode, TankConfiguration } from '../types';
import { currentTankReading } from './tankAnalytics';

export interface TankSyncAlert {
  id: string;
  severity: 'error' | 'warning';
  title: string;
  message: string;
  source: 'sensor' | 'tank';
  timestamp: number | null;
  /** Alert type, e.g. offline, stale, low-water (last segment of the id). */
  type: string;
  nodeId: string | null;
  tankId: string | null;
}

export function deriveCurrentAlerts(
  nodes: SensorNode[],
  configurations: TankConfiguration[]
): TankSyncAlert[] {
  const alerts: Array<Omit<TankSyncAlert, 'type' | 'nodeId' | 'tankId'>> = [];

  nodes.forEach((node) => {
    if (node.status === 'error') {
      const errorMessage = node.error?.toLowerCase() ?? '';
      const authenticationRequired = errorMessage.includes('sign in');
      const permissionDenied = errorMessage.includes('permission') || errorMessage.includes('denied');
      alerts.push({
        id: `node:${node.id}:error`,
        severity: 'error',
        title: authenticationRequired
          ? `${node.id} authentication required`
          : permissionDenied ? `${node.id} read permission denied` : `${node.id} connection error`,
        message: node.error ?? `Unable to read ${node.path}.`,
        source: 'sensor',
        timestamp: node.latest?.timestamp ?? null,
      });
    } else if (node.status === 'offline') {
      alerts.push({
        id: `node:${node.id}:offline`,
        severity: 'error',
        title: `${node.id} is offline`,
        message: 'No recent sensor timestamp is available.',
        source: 'sensor',
        timestamp: node.latest?.timestamp ?? null,
      });
    } else if (node.status === 'stale') {
      alerts.push({
        id: `node:${node.id}:stale`,
        severity: 'warning',
        title: `${node.id} data is stale`,
        message: 'The latest reading is older than the configured freshness window.',
        source: 'sensor',
        timestamp: node.latest?.timestamp ?? null,
      });
    }
  });

  configurations.forEach((configuration) => {
    const node = nodes.find((item) => item.id === configuration.nodeId);
    if (!node || node.status !== 'online' || !node.latest) return;

    const battery = node.latest.battery;
    if (configuration.batteryUnit && configuration.lowBatteryThreshold !== null &&
        battery !== null && battery <= configuration.lowBatteryThreshold) {
      alerts.push({
        id: `tank:${configuration.id}:low-battery`,
        severity: 'warning',
        title: `Low battery: ${configuration.name}`,
        message: `${configuration.nodeId} Battery is ${String(node.latest.batteryRaw)} ${configuration.batteryUnit === 'volts' ? 'V' : '%'}; configured alert threshold is ${configuration.lowBatteryThreshold}.`,
        source: 'tank',
        timestamp: node.latest.timestamp,
      });
    }

    // Same source as every page's "current volume" (online-gated latest reading).
    const { calculation } = currentTankReading(configuration, nodes);
    if (calculation.status === 'calculated') {
      if (configuration.lowWaterThresholdPercent !== null &&
          (calculation.waterPercent ?? 101) <= configuration.lowWaterThresholdPercent) {
        alerts.push({
          id: `tank:${configuration.id}:low-water`,
          severity: 'warning',
          title: `Low water: ${configuration.name}`,
          message: `Calculated level is ${calculation.waterPercent?.toFixed(1)}%; configured low threshold is ${configuration.lowWaterThresholdPercent}%.`,
          source: 'tank',
          timestamp: node.latest.timestamp,
        });
      }
      if (configuration.highWaterThresholdPercent !== null &&
          (calculation.waterPercent ?? -1) >= configuration.highWaterThresholdPercent) {
        alerts.push({
          id: `tank:${configuration.id}:high-water`,
          severity: 'warning',
          title: `High water: ${configuration.name}`,
          message: `Calculated level is ${calculation.waterPercent?.toFixed(1)}%; configured high threshold is ${configuration.highWaterThresholdPercent}%.`,
          source: 'tank',
          timestamp: node.latest.timestamp,
        });
      }
    } else if (calculation.status === 'out-of-calibration-range') {
      alerts.push({
        id: `tank:${configuration.id}:calibration-range`,
        severity: 'error',
        title: `Level outside calibration references: ${configuration.name}`,
        message: `Raw Level ${String(node.latest.levelRaw)} implies a water height outside the tank (beyond sensor-noise tolerance); no volume is calculated. Check sensor placement and calibration.`,
        source: 'tank',
        timestamp: node.latest.timestamp,
      });
    }
  });

  return alerts.map((alert) => {
    // id format: <scope>:<subject>:<type>; subject (tank id) may itself contain ':'.
    const scope = alert.id.slice(0, alert.id.indexOf(':'));
    const type = alert.id.slice(alert.id.lastIndexOf(':') + 1);
    const subject = alert.id.slice(scope.length + 1, alert.id.length - type.length - 1);
    if (scope === 'node') return { ...alert, type, nodeId: subject, tankId: null };
    const configuration = configurations.find((item) => item.id === subject);
    return { ...alert, type, nodeId: configuration?.nodeId ?? null, tankId: subject };
  });
}
