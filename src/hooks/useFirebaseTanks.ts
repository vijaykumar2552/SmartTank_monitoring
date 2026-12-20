import { useEffect, useCallback } from 'react';
import { ref, onValue } from 'firebase/database';
import { getFirebaseDb, initializeFirebase } from '../lib/firebase';
import { useStore } from '../store/useStore';
import { useFirebaseConfig } from '../context/FirebaseContext';
import { useAuth } from '../context/AuthContext';
import { getSensorPayloadDiagnostics, isRecord, normalizeSensorCollection } from '../lib/sensorAdapter';
import { classifyFirebaseReadFailure } from '../lib/firebaseReadErrors';
import { resolveTelemetryPath } from '../constants/firebasePaths';

const THROTTLE_MS = 2000;
let lastSyncTime = 0;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

export function useFirebaseTanks() {
  const {
    config, hasConfig, isDemoMode,
    setStatus, setLastSync, setLatency, incrementReconnect,
  } = useFirebaseConfig();
  const { user } = useAuth();
  const livePath = resolveTelemetryPath(config.telemetryPath);

  const syncTelemetry = useCallback((tanksVal: Record<string, unknown> | null, singleReadingId: string) => {
    const { setTanks, setFirebaseSnapshot } = useStore.getState();
    const { tanks, rawPayloads } = normalizeSensorCollection(tanksVal, singleReadingId);
    tanks.sort((a, b) => (b.lastUpdated || 0) - (a.lastUpdated || 0));
    setTanks(tanks);
    setFirebaseSnapshot(livePath, rawPayloads);
    if (import.meta.env.DEV) {
      console.debug('[TankSync] Realtime Database snapshot', {
        path: livePath,
        tankIds: Object.keys(rawPayloads),
        sensorPayloads: Object.fromEntries(
          Object.entries(rawPayloads).map(([id, payload]) => [
            id,
            getSensorPayloadDiagnostics(payload).safePayload,
          ])
        ),
      });
    }
  }, [livePath]);

  useEffect(() => {
    if (isDemoMode || !hasConfig) return;

    let database = getFirebaseDb();
    if (!database) {
      try {
        database = initializeFirebase(config).db;
      } catch (err) {
        console.error('Firebase live listener initialization failed:', err);
        setStatus('offline');
        useStore.getState().setLoading(false);
        useStore.getState().setFirebaseLastError(
          `Firebase initialization failed: ${err instanceof Error ? err.message : 'unknown error'}`
        );
        useStore.getState().setError(
          `Unable to initialize Firebase: ${err instanceof Error ? err.message : 'unknown error'}`
        );
        return;
      }
    }
    if (!database) {
      setStatus('offline');
      useStore.getState().setLoading(false);
      useStore.getState().setError('Firebase database is unavailable.');
      return;
    }

    setStatus('connecting');
    useStore.getState().setLoading(true);
    const telemetryNode = ref(database, livePath);

    const handleSnapshot = (snapshot: { val: () => unknown }) => {
      const now = Date.now();
      const payload = snapshot.val() as Record<string, unknown> | null;

      const doSync = () => {
        const start = Date.now();
        try {
          if (payload !== null && !isRecord(payload)) {
            throw new Error('Expected an object at the configured sensor path.');
          }
          const directReadingId = telemetryNode.key === 'latest'
            ? telemetryNode.parent?.key ?? telemetryNode.key
            : telemetryNode.key ?? 'sensor';
          syncTelemetry(payload, directReadingId);
          setStatus('connected');
          useStore.getState().setLoading(false);
          setLastSync(new Date());
          setLatency(Date.now() - start);
          useStore.getState().setError(null);
        } catch (err) {
          console.error('Firebase sensor payload normalization failed:', err);
          setStatus('reconnecting');
          useStore.getState().setLoading(false);
          incrementReconnect();
          useStore.getState().setFirebaseLastError(
            `Payload processing failed: ${err instanceof Error ? err.message : 'unknown error'}`
          );
          useStore.getState().setError(
            `Unable to process the latest Firebase sensor readings: ${err instanceof Error ? err.message : 'unknown error'}`
          );
        }
      };

      if (now - lastSyncTime < THROTTLE_MS) {
        if (pendingTimer) clearTimeout(pendingTimer);
        pendingTimer = setTimeout(() => {
          lastSyncTime = Date.now();
          doSync();
        }, THROTTLE_MS);
      } else {
        lastSyncTime = now;
        doSync();
      }
    };

    const unsub = onValue(
      telemetryNode,
      handleSnapshot,
      (error) => {
        console.error('Firebase listener error:', error);
        const errorCode = 'code' in error && typeof error.code === 'string' ? error.code : '';
        const failure = classifyFirebaseReadFailure(errorCode, Boolean(user));
        const permissionDenied = failure !== 'connection-failed';
        setStatus(failure === 'connection-failed' ? 'reconnecting' : failure);
        useStore.getState().setLoading(false);
        if (!permissionDenied) incrementReconnect();
        const message = failure === 'authentication-required'
          ? 'Sign in to TankSync to read sensor data from Firebase.'
          : failure === 'permission-denied'
            ? `Firebase denied read access at ${livePath}. Check the deployed Realtime Database rules for this signed-in account.`
            : 'Could not reach Firebase. Check the network and Realtime Database configuration.';
        useStore.getState().setFirebaseLastError(message);
        useStore.getState().setError(message);
      }
    );

    return () => {
      unsub();
      if (pendingTimer) clearTimeout(pendingTimer);
      useStore.getState().setLoading(false);
    };
  }, [hasConfig, isDemoMode, config.apiKey, config.databaseURL, livePath, setStatus, setLastSync, setLatency, incrementReconnect, syncTelemetry, user]);
}
