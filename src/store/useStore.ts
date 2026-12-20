import { create } from 'zustand';
import { getIdTokenResult } from 'firebase/auth';
import { ref, get as fbGet, set as fbSet, update as fbUpdate, remove as fbRemove, push as fbPush } from 'firebase/database';
import { getFirebaseAuth, getFirebaseDb } from '../lib/firebase';
import { normalizeSensorPayload, normalizeSensorHistoryPayload } from '../lib/sensorAdapter';
import { FIREBASE_PATHS } from '../constants/firebasePaths';
import { acknowledgePatch, countNotifications, parseNotificationCollection, readPatch } from '../lib/alertNotifications';
import { parseAuditLogCollection } from '../lib/auditLogs';
import { describeFirebaseFailure } from '../lib/firebaseReadErrors';
import type {
  Tank, Notification, AuditLog, TankInput, PumpLog, TankHistory, SensorNode, SensorNodeStatus, TankConfiguration,
} from '../types';

export interface SourceToast {
  id: string;
  source: string;
  message: string;
  tankName: string;
}

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';
export interface ActionResult { success: boolean; message: string }

function currentActor(): string | null {
  const user = getFirebaseAuth()?.currentUser;
  return user ? user.email ?? user.uid : null;
}

interface StoreState {
  tanks: Tank[];
  sensorNodes: SensorNode[];
  tankConfigurations: TankConfiguration[];
  registeredTankCount: number | null;
  tankRegistryError: string | null;
  notifications: Notification[];
  auditLogs: AuditLog[];
  pumpLogs: PumpLog[];
  history: TankHistory[];
  historyLoading: boolean;
  firebaseRawPayloads: Record<string, Record<string, unknown>>;
  firebaseReadPath: string | null;
  firebaseReadAt: number | null;
  firebaseLastError: string | null;
  loading: boolean;
  error: string | null;
  unreadNotifications: number;
  notificationsStatus: LoadStatus;
  notificationsError: string | null;
  /** Last failure while persisting alert lifecycle changes, or null. */
  alertSyncError: string | null;
  auditLogsStatus: LoadStatus;
  auditLogsError: string | null;
  sourceToasts: SourceToast[];

  fetchTanks: () => Promise<void>;
  fetchNotifications: () => Promise<void>;
  fetchAuditLogs: () => Promise<void>;
  fetchPumpLogs: () => Promise<void>;
  fetchHistory: () => Promise<void>;
  markNotificationRead: (id: string) => Promise<ActionResult>;
  markAllNotificationsRead: () => Promise<ActionResult>;
  acknowledgeNotification: (id: string) => Promise<ActionResult>;
  setNotificationsState: (status: LoadStatus, error?: string | null) => void;
  saveTank: (input: TankInput, source?: string, updatedBy?: string) => Promise<{ success: boolean; message: string }>;
  updateTank: (id: string, input: TankInput, source?: string, updatedBy?: string) => Promise<{ success: boolean; message: string }>;
  deleteTank: (id: string) => Promise<{ success: boolean; message: string }>;
  saveTankConfiguration: (configuration: TankConfiguration) => Promise<{ success: boolean; message: string }>;
  deleteTankConfiguration: (id: string) => Promise<{ success: boolean; message: string }>;
  setTanks: (tanks: Tank[]) => void;
  setSensorNodes: (nodes: SensorNode[]) => void;
  setSensorNode: (id: string, update: Partial<SensorNode>) => void;
  setTankConfigurations: (configurations: TankConfiguration[]) => void;
  setTankRegistry: (count: number | null, error?: string | null) => void;
  setNotifications: (n: Notification[]) => void;
  setAuditLogs: (l: AuditLog[]) => void;
  setPumpLogs: (l: PumpLog[]) => void;
  setHistory: (h: TankHistory[]) => void;
  setHistoryLoading: (loading: boolean) => void;
  setFirebaseSnapshot: (path: string, payloads: Record<string, Record<string, unknown>>) => void;
  setFirebaseLastError: (message: string) => void;
  setLoading: (loading: boolean) => void;
  setError: (message: string | null) => void;
  addNotification: (n: Notification) => void;
  addAuditLog: (log: AuditLog) => void;
  addPumpLog: (log: PumpLog) => void;
  upsertTank: (tank: Tank) => void;
  removeTank: (id: string) => void;
  pushSourceToast: (toast: SourceToast) => void;
  dismissSourceToast: (id: string) => void;
}

function db() {
  const database = getFirebaseDb();
  if (!database) throw new Error('Firebase database not initialized');
  return database;
}

function inputToTank(input: TankInput, id: string): Tank {
  return {
    id,
    property: input.property,
    name: input.name,
    shape: input.shape || 'Vertical Cylinder',
    capacity: input.capacity,
    currentWater: input.currentWater,
    quantitySource: 'measured',
    waterLevel: input.waterLevel,
    pumpStatus: input.pump,
    pumpMode: input.pumpMode || 'Auto',
    battery: input.battery,
    batteryVoltage: input.batteryVoltage,
    signal: input.signal,
    temperature: input.temperature,
    humidity: input.humidity,
    flowRate: input.flowRate,
    ph: null,
    leak: input.leak,
    overflow: input.overflow,
    dryRun: input.dryRun,
    sensorHealth: input.sensorHealth,
    remarks: input.remarks,
    customImageUrl: input.customImageUrl || null,
    status: input.waterLevel >= 90 ? 'overflow_risk' : input.waterLevel <= 20 ? 'low' : 'normal',
    lastUpdated: Date.now(),
  };
}

function tankToHistory(tank: Tank, source: string, updatedBy: string): Omit<TankHistory, 'id'> {
  return {
    tankId: tank.id,
    name: tank.name,
    property: tank.property,
    capacity: tank.capacity,
    currentWater: tank.currentWater,
    quantitySource: tank.quantitySource,
    waterLevel: tank.waterLevel,
    pumpStatus: tank.pumpStatus,
    pumpMode: tank.pumpMode,
    battery: tank.battery,
    batteryVoltage: tank.batteryVoltage,
    signal: tank.signal,
    temperature: tank.temperature,
    humidity: tank.humidity,
    flowRate: tank.flowRate,
    ph: tank.ph,
    leak: tank.leak,
    overflow: tank.overflow,
    dryRun: tank.dryRun,
    sensorHealth: tank.sensorHealth,
    remarks: tank.remarks,
    source: source as TankHistory['source'],
    updatedBy,
    timestamp: Date.now(),
  };
}

export const useStore = create<StoreState>((set, get) => ({
  tanks: [],
  tankConfigurations: [],
  sensorNodes: ['Node1', 'Node2', 'Node3', 'Node4', 'Node5'].map((id) => ({
    id,
    path: `/${id}`,
    status: 'unavailable' as SensorNodeStatus,
    latest: null,
    history: [],
    error: null,
  })),
  registeredTankCount: null,
  tankRegistryError: null,
  notifications: [],
  auditLogs: [],
  pumpLogs: [],
  history: [],
  historyLoading: false,
  firebaseRawPayloads: {},
  firebaseReadPath: null,
  firebaseReadAt: null,
  firebaseLastError: null,
  loading: false,
  error: null,
  unreadNotifications: 0,
  notificationsStatus: 'idle',
  notificationsError: null,
  alertSyncError: null,
  auditLogsStatus: 'idle',
  auditLogsError: null,
  sourceToasts: [],

  fetchTanks: async () => {
    set({ loading: true, error: null });
    try {
      const snap = await fbGet(ref(db(), FIREBASE_PATHS.tanks));
      const val = snap.val() as Record<string, unknown> | null;
      const tanks = val
        ? Object.entries(val).map(([id, t]) => normalizeSensorPayload(t as Record<string, unknown>, id))
        : [];
      tanks.sort((a, b) => (b.lastUpdated || 0) - (a.lastUpdated || 0));
      set({ tanks, loading: false });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to fetch tanks', loading: false });
    }
  },

  fetchNotifications: async () => {
    set({ notificationsStatus: 'loading', notificationsError: null });
    try {
      const snap = await fbGet(ref(db(), FIREBASE_PATHS.notifications));
      get().setNotifications(parseNotificationCollection(snap.val()));
      set({ notificationsStatus: 'ready' });
    } catch (error) {
      const { message } = describeFirebaseFailure(error, Boolean(currentActor()), `/${FIREBASE_PATHS.notifications}`);
      set({ notificationsStatus: 'error', notificationsError: message });
    }
  },

  fetchAuditLogs: async () => {
    set({ auditLogsStatus: 'loading', auditLogsError: null });
    try {
      const snap = await fbGet(ref(db(), FIREBASE_PATHS.auditLogs));
      set({ auditLogs: parseAuditLogCollection(snap.val()).slice(0, 500), auditLogsStatus: 'ready' });
    } catch (error) {
      const { message } = describeFirebaseFailure(error, Boolean(currentActor()), `/${FIREBASE_PATHS.auditLogs}`);
      set({ auditLogsStatus: 'error', auditLogsError: message });
    }
  },

  fetchPumpLogs: async () => {
    try {
      const snap = await fbGet(ref(db(), FIREBASE_PATHS.pumpLogs));
      const val = snap.val() as Record<string, PumpLog> | null;
      const logs = val
        ? Object.entries(val).map(([id, l]) => ({ ...l, id }))
        : [];
      logs.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      set({ pumpLogs: logs.slice(0, 50) });
    } catch { /* ignore */ }
  },

  fetchHistory: async () => {
    try {
      const snap = await fbGet(ref(db(), FIREBASE_PATHS.history));
      const val = snap.val() as Record<string, unknown> | null;
      const hist = val
        ? Object.entries(val).map(([id, h]) => normalizeSensorHistoryPayload(h as Record<string, unknown>, id))
        : [];
      hist.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      set({ history: hist.slice(0, 500) });
    } catch { /* ignore */ }
  },

  markNotificationRead: async (id) => {
    const actor = currentActor();
    if (!actor) return { success: false, message: 'Sign in to update notifications.' };
    const patch = readPatch(Date.now(), actor);
    try {
      await fbUpdate(ref(db(), `${FIREBASE_PATHS.notifications}/${id}`), patch);
    } catch (error) {
      return { success: false, message: describeFirebaseFailure(error, true, `/${FIREBASE_PATHS.notifications}/${id}`, 'write').message };
    }
    get().setNotifications(get().notifications.map((n) => (n.id === id ? applyPatch(n, patch) : n)));
    return { success: true, message: 'Marked as read.' };
  },

  markAllNotificationsRead: async () => {
    const actor = currentActor();
    if (!actor) return { success: false, message: 'Sign in to update notifications.' };
    const unread = get().notifications.filter((n) => !n.isRead);
    const patch = readPatch(Date.now(), actor);
    const results = await Promise.allSettled(
      unread.map((n) => fbUpdate(ref(db(), `${FIREBASE_PATHS.notifications}/${n.id}`), patch))
    );
    const succeeded = new Set(unread.filter((_, index) => results[index].status === 'fulfilled').map((n) => n.id));
    get().setNotifications(get().notifications.map((n) => (succeeded.has(n.id) ? applyPatch(n, patch) : n)));
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failed) {
      return {
        success: false,
        message: `${succeeded.size} of ${unread.length} marked as read. ${describeFirebaseFailure(failed.reason, true, `/${FIREBASE_PATHS.notifications}`, 'write').message}`,
      };
    }
    return { success: true, message: `${succeeded.size} notifications marked as read.` };
  },

  acknowledgeNotification: async (id) => {
    const actor = currentActor();
    if (!actor) return { success: false, message: 'Sign in to acknowledge alerts.' };
    const existing = get().notifications.find((n) => n.id === id);
    if (!existing?.alert) return { success: false, message: 'Only alert notifications can be acknowledged.' };
    const patch = acknowledgePatch(Date.now(), actor, existing.isRead);
    try {
      await fbUpdate(ref(db(), `${FIREBASE_PATHS.notifications}/${id}`), patch);
    } catch (error) {
      return { success: false, message: describeFirebaseFailure(error, true, `/${FIREBASE_PATHS.notifications}/${id}`, 'write').message };
    }
    get().setNotifications(get().notifications.map((n) => (n.id === id ? applyPatch(n, patch) : n)));
    return { success: true, message: `Acknowledged by ${actor}.` };
  },

  setNotificationsState: (notificationsStatus, notificationsError = null) => set({ notificationsStatus, notificationsError }),

  saveTank: async (input, source = 'Admin', updatedBy = 'Admin') => {
    try {
      const newRef = fbPush(ref(db(), FIREBASE_PATHS.tanks));
      const id = newRef.key!;
      const tank = inputToTank(input, id);
      await fbSet(newRef, tank);

      await pushHistory(tank, source, updatedBy);
      await pushNotification(tank, null, String(input.waterLevel), source, updatedBy);
      await pushAudit(tank, null, tank as unknown as Record<string, unknown>, source, updatedBy, 'CREATE');

      set((s) => ({ tanks: [tank, ...s.tanks] }));
      return { success: true, message: 'Tank saved successfully' };
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : 'Failed to save tank' };
    }
  },

  updateTank: async (id, input, source = 'Admin', updatedBy = 'Admin') => {
    const existing = get().tanks.find((t) => t.id === id);
    try {
      const tank = inputToTank(input, id);
      await fbUpdate(ref(db(), `tanks/${id}`), tank);

      const prevLevel = existing ? String(existing.waterLevel) : null;
      await pushHistory(tank, source, updatedBy);
      await pushNotification(tank, prevLevel, String(input.waterLevel), source, updatedBy);
      await pushAudit(tank, existing || null, tank as unknown as Record<string, unknown>, source, updatedBy, 'UPDATE');

      if (existing && existing.pumpStatus !== input.pump) {
        await fbPush(ref(db(), FIREBASE_PATHS.pumpLogs), {
          tankId: id,
          name: input.name,
          property: input.property,
          pumpStatus: input.pump,
          pumpMode: input.pumpMode || 'Auto',
          previousStatus: existing.pumpStatus,
          source,
          updatedBy,
          timestamp: Date.now(),
        });
      }

      set((s) => ({ tanks: s.tanks.map((t) => (t.id === id ? tank : t)) }));
      return { success: true, message: 'Tank updated successfully' };
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : 'Failed to update tank' };
    }
  },

  deleteTank: async (id) => {
    const existing = get().tanks.find((t) => t.id === id);
    try {
      await fbRemove(ref(db(), `tanks/${id}`));
      if (existing) {
        await pushAudit(existing, existing, null, 'Admin', 'Admin', 'DELETE');
      }
      set((s) => ({ tanks: s.tanks.filter((t) => t.id !== id) }));
      return { success: true, message: 'Tank deleted successfully' };
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : 'Failed to delete tank' };
    }
  },

  saveTankConfiguration: async (configuration) => {
    const tankId = configuration.id.trim();
    if (!tankId || ['.', '#', '$', '[', ']', '/'].some((character) => tankId.includes(character))) {
      return { success: false, message: 'Tank ID must be non-empty and cannot contain Firebase path characters.' };
    }

    const user = getFirebaseAuth()?.currentUser;
    if (!user) return { success: false, message: 'Sign in before saving tank configuration.' };

    try {
      const tokenResult = await getIdTokenResult(user);
      const role = tokenResult.claims.role;
      if (role !== 'admin' && role !== 'engineer') {
        return { success: false, message: 'A Firebase Authentication role claim of admin or engineer is required to configure tanks.' };
      }

      const savedConfiguration: TankConfiguration = {
        ...configuration,
        id: tankId,
        name: configuration.name.trim(),
        property: configuration.property.trim(),
        location: (configuration.location ?? '').trim(),
        updatedAt: Date.now(),
        updatedBy: user.uid,
      };
      const previous = get().tankConfigurations.find((item) => item.id === tankId) ?? null;
      await fbUpdate(ref(db(), `${FIREBASE_PATHS.tanks}/${tankId}`), {
        configuration: savedConfiguration,
      });
      const auditError = await pushConfigurationAudit(
        previous ? 'CONFIGURATION_UPDATE' : 'CONFIGURATION_CREATE',
        savedConfiguration,
        previous,
        savedConfiguration,
        user.email ?? '',
        user.uid
      );
      set((state) => ({
        tankConfigurations: [
          savedConfiguration,
          ...state.tankConfigurations.filter((item) => item.id !== tankId),
        ],
      }));
      return {
        success: true,
        message: auditError
          ? `Tank configuration saved, but the audit log entry could not be written: ${auditError}`
          : 'Tank configuration saved and recorded in the audit log.',
      };
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error ? error.message : 'Failed to save tank configuration.',
      };
    }
  },

  deleteTankConfiguration: async (id) => {
    const user = getFirebaseAuth()?.currentUser;
    if (!user) return { success: false, message: 'Sign in before deleting tank configuration.' };

    try {
      const tokenResult = await getIdTokenResult(user);
      const role = tokenResult.claims.role;
      if (role !== 'admin' && role !== 'engineer') {
        return { success: false, message: 'A Firebase Authentication role claim of admin or engineer is required to configure tanks.' };
      }

      const previous = get().tankConfigurations.find((item) => item.id === id) ?? null;
      await fbRemove(ref(db(), `${FIREBASE_PATHS.tanks}/${id}/configuration`));
      const auditError = previous
        ? await pushConfigurationAudit('CONFIGURATION_DELETE', previous, previous, null, user.email ?? '', user.uid)
        : null;
      set((state) => ({
        tankConfigurations: state.tankConfigurations.filter((configuration) => configuration.id !== id),
      }));
      return {
        success: true,
        message: `Tank configuration deleted. Other tank data was left unchanged.${auditError ? ` Audit log entry failed: ${auditError}` : ''}`,
      };
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error ? error.message : 'Failed to delete tank configuration.',
      };
    }
  },

  setTanks: (tanks) => set({ tanks }),
  setSensorNodes: (sensorNodes) => set({ sensorNodes }),
  setSensorNode: (id, update) => set((state) => ({
    sensorNodes: state.sensorNodes.map((node) => node.id === id ? { ...node, ...update } : node),
  })),
  setTankConfigurations: (tankConfigurations) => set({ tankConfigurations }),
  setTankRegistry: (registeredTankCount, tankRegistryError = null) => set({ registeredTankCount, tankRegistryError }),
  setNotifications: (n) => set({ notifications: n, unreadNotifications: countNotifications(n).unread }),
  setAuditLogs: (l) => set({ auditLogs: l }),
  setPumpLogs: (l) => set({ pumpLogs: l }),
  setHistory: (h) => set({ history: h, historyLoading: false }),
  setHistoryLoading: (loading) => set({ historyLoading: loading }),
  setFirebaseSnapshot: (path, payloads) => set({
    firebaseReadPath: path,
    firebaseReadAt: Date.now(),
    firebaseRawPayloads: payloads,
  }),
  setFirebaseLastError: (message) => set({ firebaseLastError: message }),
  setLoading: (loading) => set({ loading }),
  setError: (message) => set({ error: message }),
  addNotification: (n) =>
    set((s) => ({ notifications: [n, ...s.notifications].slice(0, 100), unreadNotifications: s.unreadNotifications + 1 })),
  addAuditLog: (log) => set((s) => ({ auditLogs: [log, ...s.auditLogs].slice(0, 200) })),
  addPumpLog: (log) => set((s) => ({ pumpLogs: [log, ...s.pumpLogs].slice(0, 50) })),
  upsertTank: (tank) =>
    set((s) => {
      const idx = s.tanks.findIndex((t) => t.id === tank.id);
      if (idx >= 0) {
        const tanks = [...s.tanks];
        tanks[idx] = tank;
        return { tanks };
      }
      return { tanks: [tank, ...s.tanks] };
    }),
  removeTank: (id) => set((s) => ({ tanks: s.tanks.filter((t) => t.id !== id) })),

  pushSourceToast: (toast) => {
    set((s) => ({ sourceToasts: [...s.sourceToasts, toast] }));
    setTimeout(() => {
      set((s) => ({ sourceToasts: s.sourceToasts.filter((t) => t.id !== toast.id) }));
    }, 6000);
  },

  dismissSourceToast: (id) =>
    set((s) => ({ sourceToasts: s.sourceToasts.filter((t) => t.id !== id) })),
}));

async function pushHistory(tank: Tank, source: string, updatedBy: string) {
  await fbPush(ref(db(), FIREBASE_PATHS.history), tankToHistory(tank, source, updatedBy));
}

async function pushNotification(
  tank: Tank,
  prevValue: string | null,
  newValue: string,
  source: string,
  updatedBy: string
) {
  await fbPush(ref(db(), FIREBASE_PATHS.notifications), {
    name: tank.name,
    property: tank.property,
    title: `${tank.name} updated`,
    message: `${tank.name} at ${tank.property} was updated via ${source}`,
    previousValue: prevValue,
    newValue,
    source,
    updatedBy,
    isRead: false,
    type: 'info',
    timestamp: Date.now(),
  });
}

/** Changed field names between two configurations (ignores bookkeeping fields). */
export function changedConfigurationFields(
  before: TankConfiguration | null,
  after: TankConfiguration | null
): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  ['updatedAt', 'updatedBy'].forEach((key) => keys.delete(key));
  return [...keys].filter((key) =>
    (before as Record<string, unknown> | null)?.[key] !== (after as Record<string, unknown> | null)?.[key]
  ).sort();
}

/** Applies a read/acknowledge patch to a parsed notification locally. */
function applyPatch(notification: Notification, patch: Record<string, unknown>): Notification {
  const isRead = patch.isRead === true ? true : notification.isRead;
  if (!notification.alert) return { ...notification, isRead };
  return {
    ...notification,
    isRead,
    alert: {
      ...notification.alert,
      readAt: typeof patch.readAt === 'number' ? patch.readAt : notification.alert.readAt,
      readBy: typeof patch.readBy === 'string' ? patch.readBy : notification.alert.readBy,
      acknowledged: patch.acknowledged === true ? true : notification.alert.acknowledged,
      acknowledgedAt: typeof patch.acknowledgedAt === 'number' ? patch.acknowledgedAt : notification.alert.acknowledgedAt,
      acknowledgedBy: typeof patch.acknowledgedBy === 'string' ? patch.acknowledgedBy : notification.alert.acknowledgedBy,
    },
  };
}

async function pushConfigurationAudit(
  action: 'CONFIGURATION_CREATE' | 'CONFIGURATION_UPDATE' | 'CONFIGURATION_DELETE',
  subject: TankConfiguration,
  before: TankConfiguration | null,
  after: TankConfiguration | null,
  userName: string,
  actorUid: string
): Promise<string | null> {
  const fields = changedConfigurationFields(before, after);
  try {
  await fbPush(ref(db(), FIREBASE_PATHS.auditLogs), {
    name: subject.name,
    property: subject.property,
    userName,
    actorUid,
    tankId: subject.id,
    nodeId: subject.nodeId,
    source: 'Admin',
    action,
    field: fields.length > 0 ? fields.join(', ') : null,
    oldValue: before ? stripNulls(before) : null,
    newValue: after ? stripNulls(after) : null,
    remarks: `${action.replace('CONFIGURATION_', 'Configuration ').toLowerCase()} for tank ${subject.id} (${subject.nodeId})`,
    timestamp: Date.now(),
  });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'unknown error';
  }
}

function stripNulls(value: TankConfiguration): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== null && entry !== undefined));
}

async function pushAudit(
  tank: Tank,
  oldVal: Tank | null,
  newVal: Record<string, unknown> | null,
  source: string,
  updatedBy: string,
  action: string
) {
  await fbPush(ref(db(), FIREBASE_PATHS.auditLogs), {
    name: tank.name,
    property: tank.property,
    userName: updatedBy,
    source,
    action,
    oldValue: oldVal ? (oldVal as unknown as Record<string, unknown>) : null,
    newValue: newVal,
    remarks: `${action} on ${tank.name}`,
    timestamp: Date.now(),
  });
}
