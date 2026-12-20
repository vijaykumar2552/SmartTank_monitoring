import { useEffect } from 'react';
import { onValue, ref } from 'firebase/database';
import { useAuth } from '../context/AuthContext';
import { useFirebaseConfig } from '../context/FirebaseContext';
import { classifyFirebaseReadFailure } from '../lib/firebaseReadErrors';
import {
  createEmptySensorNodes,
  deriveSensorNodeStatus,
  normalizeSensorNode,
  SENSOR_OFFLINE_THRESHOLD_MS,
  SENSOR_STALE_THRESHOLD_MS,
} from '../lib/sensorNodes';
import { getFirebaseDb, initializeFirebase } from '../lib/firebase';
import { parseTankConfiguration } from '../lib/tankCalibration';
import { useStore } from '../store/useStore';
import { FIREBASE_PATHS } from '../constants/firebasePaths';

export function useFirebaseNodes() {
  const { config, hasConfig, isDemoMode, setStatus, setLastSync } = useFirebaseConfig();
  const { user } = useAuth();

  useEffect(() => {
    if (isDemoMode || !hasConfig) {
      useStore.getState().setSensorNodes(createEmptySensorNodes('unavailable'));
      useStore.getState().setTankRegistry(null);
      useStore.getState().setTankConfigurations([]);
      return;
    }

    let database = getFirebaseDb();
    try {
      database = database ?? initializeFirebase(config).db;
    } catch (error) {
      const message = `Firebase initialization failed: ${error instanceof Error ? error.message : 'unknown error'}`;
      useStore.getState().setSensorNodes(createEmptySensorNodes('error').map((node) => ({ ...node, error: message })));
      useStore.getState().setTankRegistry(null, message);
      useStore.getState().setTankConfigurations([]);
      setStatus('offline');
      return;
    }

    useStore.getState().setSensorNodes(createEmptySensorNodes('loading'));
    setStatus('connecting');
    let completed = 0;
    let successful = 0;
    let denied = 0;
    const unsubscribers = FIREBASE_PATHS.sensorNodes.map((id) =>
      onValue(
        ref(database, id),
        (snapshot) => {
          const node = normalizeSensorNode(id, snapshot.val());
          useStore.getState().setSensorNode(id, node);
          completed += 1;
          successful += 1;
          if (successful === 1) setStatus('connected');
          setLastSync(new Date());
          if (completed === FIREBASE_PATHS.sensorNodes.length && successful === 0) {
            setStatus(denied === completed ? 'permission-denied' : 'reconnecting');
          }
        },
        (error) => {
          completed += 1;
          const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
          const failure = classifyFirebaseReadFailure(code, Boolean(user));
          if (failure !== 'connection-failed') denied += 1;
          const message = failure === 'authentication-required'
            ? `Sign in to TankSync to read ${`/${id}`} from Firebase.`
            : failure === 'permission-denied'
              ? `Firebase denied read access at /${id}: ${error.message}`
              : `Firebase connection failed at /${id}: ${error.message}`;
          useStore.getState().setSensorNode(id, {
            status: 'error',
            error: message,
          });
          if (completed === FIREBASE_PATHS.sensorNodes.length && successful === 0) {
            setStatus(denied === completed ? 'permission-denied' : 'reconnecting');
          }
        }
      )
    );
    const unsubscribeTankRegistry = onValue(
      ref(database, FIREBASE_PATHS.tanks),
      (snapshot) => {
        const value: unknown = snapshot.val();
        const count = typeof value === 'object' && value !== null && !Array.isArray(value)
          ? Object.keys(value).length
          : 0;
        const configurations = typeof value === 'object' && value !== null && !Array.isArray(value)
          ? Object.entries(value).flatMap(([id, entry]) => {
            if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];
            const parsed = parseTankConfiguration(id, (entry as Record<string, unknown>).configuration);
            return parsed ? [parsed] : [];
          })
          : [];
        useStore.getState().setTankRegistry(count);
        useStore.getState().setTankConfigurations(configurations);
      },
      (error) => {
        const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
        const failure = classifyFirebaseReadFailure(code, Boolean(user));
        const message = failure === 'authentication-required'
          ? 'Sign in to TankSync to read the registered tank list at /tanks.'
          : failure === 'permission-denied'
            ? `Firebase denied read access at /tanks: ${error.message}`
            : `Firebase connection failed at /tanks: ${error.message}`;
        useStore.getState().setTankRegistry(null, message);
        useStore.getState().setTankConfigurations([]);
      }
    );

    const statusTimer = window.setInterval(() => {
      const now = Date.now();
      const nodes = useStore.getState().sensorNodes;
      nodes.forEach((node) => {
        if (node.status === 'error' || node.status === 'unavailable' || node.status === 'loading') return;
        if (node.latest?.timestamp === null || !node.latest) return;
        const age = now - node.latest.timestamp;
        if (age >= SENSOR_STALE_THRESHOLD_MS || age < -5 * 60_000) {
          useStore.getState().setSensorNode(node.id, {
            status: deriveSensorNodeStatus(node.latest, now),
          });
        } else if (age <= SENSOR_STALE_THRESHOLD_MS && node.status !== 'online') {
          useStore.getState().setSensorNode(node.id, { status: 'online' });
        }
      });
    }, Math.min(SENSOR_STALE_THRESHOLD_MS, SENSOR_OFFLINE_THRESHOLD_MS, 60_000));

    return () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe());
      unsubscribeTankRegistry();
      window.clearInterval(statusTimer);
    };
  }, [config, hasConfig, isDemoMode, setLastSync, setStatus, user]);
}
