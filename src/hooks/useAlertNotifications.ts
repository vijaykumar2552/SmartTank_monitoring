import { useEffect, useRef } from 'react';
import { ref, runTransaction } from 'firebase/database';
import { useAuth } from '../context/AuthContext';
import { FIREBASE_PATHS } from '../constants/firebasePaths';
import { getFirebaseDb } from '../lib/firebase';
import {
  nextAlertRecord, parseStoredAlertRecord, planAlertWrites, toStoredAlertRecord,
} from '../lib/alertNotifications';
import { describeFirebaseFailure } from '../lib/firebaseReadErrors';
import { deriveCurrentAlerts } from '../lib/tankAlerts';
import { useStore } from '../store/useStore';

/**
 * Persists derived alerts to /notifications/{alertKey} with a transaction per record,
 * so concurrent tabs/clients cannot create duplicates or double-count recurrences.
 * Runs only once sensor nodes, tank configurations and stored notifications are loaded,
 * so a page refresh cannot misread "not loaded yet" as "resolved".
 */
export function useAlertNotifications() {
  const { user } = useAuth();
  const nodes = useStore((state) => state.sensorNodes);
  const configurations = useStore((state) => state.tankConfigurations);
  const registeredTankCount = useStore((state) => state.registeredTankCount);
  const tankRegistryError = useStore((state) => state.tankRegistryError);
  const notifications = useStore((state) => state.notifications);
  const notificationsStatus = useStore((state) => state.notificationsStatus);
  const inFlight = useRef(new Set<string>());

  useEffect(() => {
    const database = getFirebaseDb();
    if (!user || !database || notificationsStatus !== 'ready') return;
    if (nodes.some((node) => node.status === 'loading')) return;
    if (registeredTankCount === null && tankRegistryError === null) return;

    const alerts = deriveCurrentAlerts(nodes, configurations);
    const stored = notifications.flatMap((item) => {
      const record = toStoredAlertRecord(item);
      return record ? [record] : [];
    });
    const writes = planAlertWrites(alerts, stored, nodes, configurations, tankRegistryError === null, Date.now())
      .filter((write) => !inFlight.current.has(write.key));

    writes.forEach(({ key, alert, context }) => {
      inFlight.current.add(key);
      runTransaction(ref(database, `${FIREBASE_PATHS.notifications}/${key}`), (current: unknown) => {
        const next = nextAlertRecord(parseStoredAlertRecord(current), alert, { ...context, now: Date.now() });
        return next ?? undefined; // undefined aborts: nothing to change
      })
        .then(() => useStore.setState({ alertSyncError: null }))
        .catch((error: unknown) => {
          useStore.setState({
            alertSyncError: describeFirebaseFailure(error, true, `/${FIREBASE_PATHS.notifications}`, 'write').message,
          });
        })
        .finally(() => inFlight.current.delete(key));
    });
  }, [user, nodes, configurations, registeredTankCount, tankRegistryError, notifications, notificationsStatus]);
}
