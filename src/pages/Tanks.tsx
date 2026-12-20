import { useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Crosshair, Save, Settings2, Trash2 } from 'lucide-react';
import { useStore } from '../store/useStore';
import {
  calculateTankCapacityLitres, calculateUsableCapacityLitres, formatWaterHeight,
  fullMarkHeightMeters, getCalibrationProblem, validateTankConfiguration,
} from '../lib/tankCalibration';
import { currentTankReading } from '../lib/tankAnalytics';
import WaterTankGraphic from '../components/WaterTankGraphic';
import type {
  LevelMeaning, MeasurementUnit, SensorNodeId, TankConfiguration, TankGeometry,
} from '../types';

const NODE_IDS: SensorNodeId[] = ['Node1', 'Node2', 'Node3', 'Node4', 'Node5'];

const NEW_CONFIGURATION: TankConfiguration = {
  id: '',
  name: '',
  property: '',
  location: '',
  nodeId: 'Node1',
  geometry: 'rectangular',
  dimensionUnit: null,
  length: null,
  width: null,
  diameter: null,
  height: null,
  levelMeaning: 'unverified',
  sensorUnit: null,
  sensorMount: 'top',
  emptyReference: null,
  fullReference: null,
  lowWaterThresholdPercent: null,
  highWaterThresholdPercent: null,
  batteryUnit: null,
  lowBatteryThreshold: null,
  calibrationConfirmed: false,
  updatedAt: null,
  updatedBy: null,
};

export default function Tanks() {
  const configurations = useStore((state) => state.tankConfigurations);
  const nodes = useStore((state) => state.sensorNodes);
  const registryError = useStore((state) => state.tankRegistryError);
  const saveConfiguration = useStore((state) => state.saveTankConfiguration);
  const deleteConfiguration = useStore((state) => state.deleteTankConfiguration);
  const [form, setForm] = useState<TankConfiguration>(NEW_CONFIGURATION);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const selectedNode = nodes.find((node) => node.id === form.nodeId);
  const capacityLitres = calculateTankCapacityLitres(form);
  // Same current-reading rule as every other page (online node only), applied to the unsaved form.
  const current = currentTankReading(form, nodes);
  const liveLevel = current.live ? selectedNode?.latest?.level ?? null : null;
  const calculation = current.calculation;
  const calibrationProblem = getCalibrationProblem(form);
  const usableCapacityLitres = calculateUsableCapacityLitres(form);
  const fullHeight = fullMarkHeightMeters(form);
  const savedVersion = configurations.find((item) => item.id === form.id.trim());
  const unsavedChanges = !savedVersion || JSON.stringify({ ...savedVersion, updatedAt: null, updatedBy: null })
    !== JSON.stringify({ ...form, updatedAt: null, updatedBy: null });
  const captureReading = (key: 'emptyReference' | 'fullReference') => {
    if (liveLevel === null) return;
    update(key, liveLevel);
    setMessage({ ok: true, text: `Captured the current ${form.nodeId} Level reading (${liveLevel}) as the ${key === 'emptyReference' ? 'empty' : 'full'} reference. Only use this when the tank is physically ${key === 'emptyReference' ? 'empty' : 'at its full mark'}.` });
  };

  const update = <K extends keyof TankConfiguration>(key: K, value: TankConfiguration[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setMessage(null);
  };

  const selectConfiguration = (configuration: TankConfiguration) => {
    setForm({ ...configuration });
    setEditing(true);
    setMessage(null);
  };

  const reset = () => {
    setForm(NEW_CONFIGURATION);
    setEditing(false);
    setMessage(null);
  };

  const submit = async () => {
    const validationError = validateTankConfiguration(form, configurations);
    if (validationError) {
      setMessage({ ok: false, text: validationError });
      return;
    }

    setSaving(true);
    const result = await saveConfiguration(form);
    setSaving(false);
    setMessage({ ok: result.success, text: result.message });
    if (result.success) {
      const saved = { ...form, id: form.id.trim(), name: form.name.trim(), property: form.property.trim(), location: form.location.trim() };
      setForm(saved);
      setEditing(true);
    }
  };

  const remove = async () => {
    if (!editing || !window.confirm(`Delete the calibration and sensor assignment for "${form.name}"? Other tank data will remain unchanged.`)) return;
    setDeleting(true);
    const result = await deleteConfiguration(form.id);
    setDeleting(false);
    setMessage({ ok: result.success, text: result.message });
    if (result.success) reset();
  };

  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm font-semibold text-primary-600 dark:text-primary-400">TANKSYNC / ASSETS</p>
        <h1 className="mt-1 text-2xl font-bold text-neutral-900 dark:text-neutral-100">Tank configuration</h1>
        <p className="mt-1 max-w-3xl text-sm text-neutral-500 dark:text-neutral-400">
          Map a tank to one sensor node and enter its internal dimensions and verified Level calibration. Raw Firebase readings are kept unchanged.
        </p>
      </header>

      {registryError && (
        <div className="rounded-xl border border-error-200 bg-error-50 p-4 text-sm text-error-700 dark:border-error-500/30 dark:bg-error-500/10 dark:text-error-300" role="alert">
          {registryError}
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.3fr)_minmax(300px,0.7fr)]">
        <section className="card">
          <div className="mb-5 flex items-center justify-between gap-3">
            <div>
              <h2 className="section-title">{editing ? 'Edit tank configuration' : 'Configure a tank'}</h2>
              <p className="section-subtitle">Stored under <code>/tanks/&lt;tankId&gt;/configuration</code>.</p>
            </div>
            {editing && <button className="btn-secondary" onClick={reset}>New configuration</button>}
          </div>

          <div className="space-y-6">
            <fieldset className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-3 text-sm font-semibold text-neutral-700 dark:text-neutral-300">Tank and sensor</legend>
              <Field label="Tank ID" help="Firebase key; cannot contain . # $ [ ] or /.">
                <input className="input" value={form.id} onChange={(event) => update('id', event.target.value)} disabled={editing} />
              </Field>
              <Field label="Tank name">
                <input className="input" value={form.name} onChange={(event) => update('name', event.target.value)} />
              </Field>
              <Field label="Property / site">
                <input className="input" value={form.property} onChange={(event) => update('property', event.target.value)} />
              </Field>
              <Field label="Location" help="Optional, e.g. Rooftop, Block B.">
                <input className="input" value={form.location} onChange={(event) => update('location', event.target.value)} />
              </Field>
              <Field label="Sensor node">
                <select className="input" value={form.nodeId} onChange={(event) => update('nodeId', event.target.value as SensorNodeId)}>
                  {NODE_IDS.map((nodeId) => {
                    const owner = configurations.find((item) => item.nodeId === nodeId && item.id !== form.id.trim());
                    const node = nodes.find((item) => item.id === nodeId);
                    return (
                      <option key={nodeId} value={nodeId} disabled={Boolean(owner)}>
                        {nodeId} — {owner ? `assigned to ${owner.name}` : node?.status ?? 'unavailable'}
                      </option>
                    );
                  })}
                </select>
              </Field>
            </fieldset>

            <fieldset className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-3 text-sm font-semibold text-neutral-700 dark:text-neutral-300">Tank dimensions</legend>
              <Field label="Geometry">
                <select className="input" value={form.geometry} onChange={(event) => update('geometry', event.target.value as TankGeometry)}>
                  <option value="rectangular">Rectangular prism</option>
                  <option value="vertical-cylinder">Vertical cylinder</option>
                  <option value="horizontal-cylinder">Horizontal cylinder</option>
                </select>
              </Field>
              <Field label="Dimension unit">
                <UnitSelect value={form.dimensionUnit} onChange={(value) => update('dimensionUnit', value)} />
              </Field>
              {form.geometry !== 'vertical-cylinder' && (
                <NumericField label="Internal length" value={form.length} onChange={(value) => update('length', value)} />
              )}
              {form.geometry === 'rectangular' && (
                <NumericField label="Internal width" value={form.width} onChange={(value) => update('width', value)} />
              )}
              {form.geometry !== 'rectangular' && (
                <NumericField label="Internal diameter" value={form.diameter} onChange={(value) => update('diameter', value)} />
              )}
              {form.geometry !== 'horizontal-cylinder' && (
                <NumericField label="Internal height" value={form.height} onChange={(value) => update('height', value)} />
              )}
              <div className="sm:col-span-2 rounded-xl bg-neutral-50 p-3 text-sm dark:bg-neutral-800/60">
                <span className="text-neutral-500 dark:text-neutral-400">Calculated geometric capacity: </span>
                <strong>{capacityLitres === null ? 'Enter valid dimensions and units' : `${formatLitres(capacityLitres)} L`}</strong>
              </div>
            </fieldset>

            <fieldset className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-3 text-sm font-semibold text-neutral-700 dark:text-neutral-300">Level sensor calibration</legend>
              <Field label="Meaning of source field `Level`" help="Select only after confirming the sensor documentation or testing.">
                <select className="input" value={form.levelMeaning} onChange={(event) => update('levelMeaning', event.target.value as LevelMeaning)}>
                  <option value="unverified">Unknown / not verified</option>
                  <option value="distance-to-water">Distance from sensor to water</option>
                  <option value="water-height">Water height</option>
                </select>
              </Field>
              <Field label="Sensor unit">
                <UnitSelect value={form.sensorUnit} onChange={(value) => update('sensorUnit', value)} />
              </Field>
              {form.levelMeaning === 'distance-to-water' && (
                <Field label="Sensor mounting position">
                  <select className="input" value={form.sensorMount} onChange={(event) => update('sensorMount', event.target.value as 'top' | 'bottom')}>
                    <option value="top">Top of tank</option>
                    <option value="bottom">Bottom of tank</option>
                  </select>
                </Field>
              )}
              <div>
                <NumericField
                  label={form.levelMeaning === 'distance-to-water' && form.sensorMount === 'top' ? 'Empty reading (sensor → tank floor)' : 'Level reading when tank is empty'}
                  value={form.emptyReference}
                  unit={form.sensorUnit}
                  onChange={(value) => update('emptyReference', value)}
                />
                <CaptureButton disabled={liveLevel === null} onClick={() => captureReading('emptyReference')} />
              </div>
              <div>
                <NumericField
                  label={form.levelMeaning === 'distance-to-water' && form.sensorMount === 'top' ? 'Full reading (sensor → full-mark surface)' : 'Level reading at full mark'}
                  value={form.fullReference}
                  unit={form.sensorUnit}
                  onChange={(value) => update('fullReference', value)}
                />
                <CaptureButton disabled={liveLevel === null} onClick={() => captureReading('fullReference')} />
              </div>
              <div className="sm:col-span-2 rounded-xl border border-warning-200 bg-warning-50 p-3 text-xs text-warning-800 dark:border-warning-500/30 dark:bg-warning-500/10 dark:text-warning-300">
                References are raw Level values from the sensor when the tank is physically empty and at its normal full mark (or measured installation distances in the sensor unit).
                Water height is the physical difference from the empty reference — it is not stretched to the tank height. Do not enter estimated values.
              </div>
              <div className={`sm:col-span-2 rounded-xl p-3 text-sm ${calibrationProblem ? 'bg-error-50 text-error-700 dark:bg-error-500/10 dark:text-error-300' : form.calibrationConfirmed ? 'bg-success-50 text-success-700 dark:bg-success-500/10 dark:text-success-300' : 'bg-neutral-50 text-neutral-700 dark:bg-neutral-800/60 dark:text-neutral-300'}`} role="status">
                <strong>Calibration status: </strong>
                {calibrationProblem
                  ? `Incomplete — ${calibrationProblem}`
                  : form.calibrationConfirmed
                    ? `Complete. Full mark at ${formatWaterHeight(fullHeight, form.dimensionUnit)} water height; usable capacity ${usableCapacityLitres === null ? '—' : `${formatLitres(usableCapacityLitres)} L`}.`
                    : 'Values are consistent but not yet confirmed. Volumes stay hidden until you confirm below.'}
              </div>
              <label className="sm:col-span-2 flex items-start gap-3 rounded-xl border border-neutral-200 p-3 text-sm dark:border-neutral-700">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={form.calibrationConfirmed}
                  onChange={(event) => update('calibrationConfirmed', event.target.checked)}
                />
                <span>I have verified the Level meaning, units, tank dimensions, and empty/full reference readings.</span>
              </label>
            </fieldset>

            <fieldset className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-3 text-sm font-semibold text-neutral-700 dark:text-neutral-300">Alert thresholds (optional)</legend>
              <NumericField label="Low water alert (%)" value={form.lowWaterThresholdPercent} min={0} max={100} onChange={(value) => update('lowWaterThresholdPercent', value)} />
              <NumericField label="High water alert (%)" value={form.highWaterThresholdPercent} min={0} max={100} onChange={(value) => update('highWaterThresholdPercent', value)} />
              <Field label="Battery field unit">
                <select className="input" value={form.batteryUnit ?? ''} onChange={(event) => update('batteryUnit', event.target.value === 'volts' || event.target.value === 'percent' ? event.target.value : null)}>
                  <option value="">Unknown / not configured</option>
                  <option value="volts">Volts (V)</option>
                  <option value="percent">Percent (%)</option>
                </select>
              </Field>
              <NumericField
                label="Low battery alert threshold"
                value={form.lowBatteryThreshold}
                unit={form.batteryUnit === 'volts' ? 'V' : form.batteryUnit === 'percent' ? '%' : undefined}
                min={0}
                max={form.batteryUnit === 'percent' ? 100 : undefined}
                onChange={(value) => update('lowBatteryThreshold', value)}
              />
            </fieldset>
          </div>

          {message && (
            <div className={`mt-5 flex items-start gap-2 rounded-xl p-3 text-sm ${message.ok ? 'bg-success-50 text-success-700 dark:bg-success-500/10 dark:text-success-300' : 'bg-error-50 text-error-700 dark:bg-error-500/10 dark:text-error-300'}`} role={message.ok ? 'status' : 'alert'}>
              {message.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
              {message.text}
            </div>
          )}

          <div className="mt-5 flex flex-wrap gap-3">
            <button className="btn-primary" onClick={() => void submit()} disabled={saving || deleting}>
              <Save className="h-4 w-4" /> {saving ? 'Saving…' : 'Save configuration'}
            </button>
            {editing && <button className="btn-secondary" onClick={reset}>Cancel edit</button>}
            {editing && (
              <button className="btn-danger" onClick={() => void remove()} disabled={saving || deleting}>
                <Trash2 className="h-4 w-4" /> {deleting ? 'Deleting…' : 'Delete configuration'}
              </button>
            )}
          </div>
          <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">
            Saving requires a signed-in Firebase Authentication user with a `role` custom claim of `admin` or `engineer`; deployed Realtime Database rules must also authorize the write. No database rules are changed by TankSync.
          </p>
        </section>

        <aside className="space-y-6">
          <section className="card">
            <div className="mb-4 flex items-center gap-2">
              <Settings2 className="h-5 w-5 text-primary-600 dark:text-primary-400" />
              <h2 className="section-title">Live calibration preview</h2>
            </div>
            <div className="flex flex-col items-center gap-3">
              <WaterTankGraphic
                geometry={form.geometry}
                waterHeightPercent={calculation.status === 'calculated' ? calculation.waterHeightPercent : null}
                volumePercent={calculation.status === 'calculated' ? calculation.waterPercent : null}
                label={form.name || 'Tank preview'}
              />
              <div className="w-full space-y-2 text-sm">
                <PreviewRow label="Assigned node" value={form.nodeId} />
                <PreviewRow label="Connection" value={selectedNode?.status ?? 'unavailable'} />
                <PreviewRow label="Raw Level" value={selectedNode?.latest?.levelRaw == null ? 'Sensor data unavailable' : String(selectedNode.latest.levelRaw)} />
                <PreviewRow label="Battery (source field)" value={selectedNode?.latest?.batteryRaw == null ? 'Sensor data unavailable' : String(selectedNode.latest.batteryRaw)} />
                <PreviewRow label="TimestampIST" value={selectedNode?.latest?.timestampRaw == null ? 'Sensor data unavailable' : String(selectedNode.latest.timestampRaw)} />
                <PreviewRow label="Calibration" value={calculation.capacityLitres !== null ? 'Configured and confirmed' : current.unavailableReason ?? '—'} />
                <PreviewRow label="Usable capacity" value={calculation.capacityLitres === null ? 'Calibration required' : `${formatLitres(calculation.capacityLitres)} L`} />
                <PreviewRow label="Current water" value={calculation.currentLitres === null ? current.unavailableReason ?? '—' : `${formatLitres(calculation.currentLitres)} L`} />
                <PreviewRow label="Remaining" value={calculation.remainingLitres === null ? '—' : `${formatLitres(calculation.remainingLitres)} L`} />
                <PreviewRow label="Level" value={calculation.waterPercent === null ? '—' : `${calculation.waterPercent.toFixed(1)} %`} />
                <PreviewRow label="Calibrated water height" value={calculation.status === 'calculated' ? formatWaterHeight(calculation.waterHeightMeters, form.dimensionUnit) : current.unavailableReason ?? '—'} />
              </div>
              {unsavedChanges && (
                <p className="w-full rounded-lg bg-warning-50 p-2 text-xs text-warning-800 dark:bg-warning-500/10 dark:text-warning-300">
                  Preview uses unsaved form values. Save to apply them to the dashboard, alerts and reports.
                </p>
              )}
            </div>
            {selectedNode?.error && <p className="mt-3 rounded-lg bg-error-50 p-2 text-xs text-error-700 dark:bg-error-500/10 dark:text-error-300">{selectedNode.error}</p>}
          </section>

          <section className="card">
            <h2 className="section-title">Configured tanks ({configurations.length})</h2>
            <div className="mt-3 space-y-2">
              {configurations.map((configuration) => {
                const reading = currentTankReading(configuration, nodes);
                const result = reading.calculation;
                const capacity = result.capacityLitres;
                return (
                  <button
                    key={configuration.id}
                    className={`w-full rounded-xl border p-3 text-left transition hover:border-primary-300 dark:hover:border-primary-700 ${editing && form.id === configuration.id ? 'border-primary-400 bg-primary-50/50 dark:bg-primary-500/10' : 'border-neutral-200 dark:border-neutral-800'}`}
                    onClick={() => selectConfiguration(configuration)}
                  >
                    <span className="block font-semibold text-neutral-900 dark:text-neutral-100">{configuration.name}</span>
                    <span className="block text-xs text-neutral-500 dark:text-neutral-400">{configuration.property}{configuration.location ? ` · ${configuration.location}` : ''} · {configuration.nodeId}</span>
                    <span className="mt-1 block text-xs text-neutral-600 dark:text-neutral-300">
                      {result.currentLitres === null ? reading.unavailableReason : `${formatLitres(result.currentLitres)} / ${capacity === null ? '—' : formatLitres(capacity)} L`}
                    </span>
                  </button>
                );
              })}
              {configurations.length === 0 && (
                <p className="rounded-xl border border-dashed border-neutral-300 p-4 text-sm text-neutral-500 dark:border-neutral-700">
                  No saved tank configurations are available. If this list should contain existing records, verify read permission at <code>/tanks</code>.
                </p>
              )}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {help && <span className="mt-1 block text-xs text-neutral-500 dark:text-neutral-400">{help}</span>}
    </label>
  );
}

function UnitSelect({ value, onChange }: { value: MeasurementUnit | null; onChange: (value: MeasurementUnit | null) => void }) {
  return (
    <select className="input" value={value ?? ''} onChange={(event) => onChange(event.target.value ? event.target.value as MeasurementUnit : null)}>
      <option value="">Choose unit</option>
      <option value="mm">mm</option>
      <option value="cm">cm</option>
      <option value="m">m</option>
    </select>
  );
}

function NumericField({ label, value, unit, min, max, onChange }: {
  label: string;
  value: number | null;
  unit?: string | null;
  min?: number;
  max?: number;
  onChange: (value: number | null) => void;
}) {
  return (
    <Field label={unit ? `${label} (${unit})` : label}>
      <input
        className="input"
        type="number"
        step="any"
        min={min}
        max={max}
        value={value ?? ''}
        onChange={(event) => {
          if (event.target.value === '') {
            onChange(null);
            return;
          }
          const parsed = Number(event.target.value);
          onChange(Number.isFinite(parsed) ? parsed : null);
        }}
      />
    </Field>
  );
}

function CaptureButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary-600 disabled:cursor-not-allowed disabled:text-neutral-400 dark:text-primary-400"
      disabled={disabled}
      onClick={onClick}
      title={disabled ? 'Requires an online node with a numeric Level reading' : undefined}
    >
      <Crosshair className="h-3 w-3" /> Use current live reading
    </button>
  );
}

function PreviewRow({ label, value }: { label: string; value: string }) {
  return <div className="flex items-start justify-between gap-3"><span className="text-neutral-500 dark:text-neutral-400">{label}</span><span className="max-w-[65%] break-all text-right font-medium text-neutral-900 dark:text-neutral-100">{value}</span></div>;
}

function formatLitres(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 1 });
}
