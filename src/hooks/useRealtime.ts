import { useEffect } from 'react';
import { limitToLast, onValue, orderByChild, query, ref } from 'firebase/database';
import { getFirebaseAuth, getFirebaseDb, initializeFirebase } from '../lib/firebase';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../store/useStore';
import { useFirebaseConfig } from '../context/FirebaseContext';
import { FIREBASE_PATHS } from '../constants/firebasePaths';
import { normalizeSensorHistoryPayload } from '../lib/sensorAdapter';
import { parseNotificationCollection } from '../lib/alertNotifications';
import { describeFirebaseFailure } from '../lib/firebaseReadErrors';

const HISTORY_LIMIT = 500;

/**
 * Owns the `notifications` and capped `history` realtime listeners plus the
 * one-off initial fetches for pumpLogs/auditLogs. Live tank data is owned exclusively
 * by `useFirebaseTanks` (which also respects the user-configurable Telemetry
 * Path from Settings) — this hook intentionally does NOT also subscribe to
 * the tanks node, to avoid running two listeners against the same data.
 */
export function useRealtime() {
  const { config, hasConfig, isDemoMode } = useFirebaseConfig();
  const { fetchPumpLogs, fetchAuditLogs, pushSourceToast } = useStore();
  // Re-subscribe on sign-in/out so a permission-denied listener recovers after authentication.
  const { user } = useAuth();

  useEffect(() => {
    if (isDemoMode || !hasConfig) return;

    let database = getFirebaseDb();
    if (!database) {
      try {
        database = initializeFirebase(config).db;
      } catch (err) {
        console.error('Firebase history listener initialization failed:', err);
        useStore.getState().setFirebaseLastError(
          `Firebase history initialization failed: ${err instanceof Error ? err.message : 'unknown error'}`
        );
        useStore.getState().setError('Unable to connect to Firebase sensor history.');
        return;
      }
    }

    const notifNode = ref(database, FIREBASE_PATHS.notifications);
    const historyNode = query(
      ref(database, FIREBASE_PATHS.history),
      orderByChild('timestamp'),
      limitToLast(HISTORY_LIMIT)
    );
    useStore.getState().setHistoryLoading(true);
    useStore.getState().setNotificationsState('loading');
    const unsubNotifs = onValue(
      notifNode,
      (snap) => {
        const notifs = parseNotificationCollection(snap.val());
        const latest = notifs[0];
        // Toast only legacy Firebase-sourced updates; alert records have their own UI.
        if (latest && !latest.isRead && latest.source === 'Firebase' && !latest.alert) {
          pushSourceToast({
            id: latest.id,
            source: latest.source,
            message: latest.message,
            tankName: latest.name,
          });
        }
        useStore.getState().setNotifications(notifs);
        useStore.getState().setNotificationsState('ready');
      },
      (err) => {
        console.error('notifications listener error:', err);
        const { message } = describeFirebaseFailure(err, Boolean(getFirebaseAuth()?.currentUser), `/${FIREBASE_PATHS.notifications}`);
        useStore.getState().setNotificationsState('error', message);
      }
    );

    const unsubHistory = onValue(
      historyNode,
      (snap) => {
        const val = snap.val() as Record<string, unknown> | null;
        const history = val
          ? Object.entries(val).map(([id, entry]) =>
            normalizeSensorHistoryPayload(entry as Record<string, unknown>, id)
          )
          : [];
        history.sort((a, b) => a.timestamp - b.timestamp);
        useStore.getState().setHistory(history);
        useStore.getState().setError(null);
      },
      (err) => {
        console.error('history listener error:', err);
        useStore.getState().setHistoryLoading(false);
        useStore.getState().setFirebaseLastError(err.message);
        useStore.getState().setError(`Unable to load sensor history: ${err.message}`);
      }
    );

    fetchPumpLogs();
    fetchAuditLogs();

    return () => {
      unsubNotifs();
      unsubHistory();
      useStore.getState().setHistoryLoading(false);
    };
  }, [config, hasConfig, isDemoMode, fetchPumpLogs, fetchAuditLogs, pushSourceToast, user]);
}
