import type { FirebaseConfig } from '../types';
import { FIREBASE_PATHS } from './firebasePaths';

export const DEFAULT_CONFIG: FirebaseConfig = {
  apiKey: '',
  authDomain: '',
  databaseURL: '',
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
  measurementId: '',
  telemetryPath: FIREBASE_PATHS.telemetry,
};
