import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getAuth, getIdTokenResult } from 'firebase/auth';
import { get, limitToFirst, query, ref } from 'firebase/database';
import { ArrowLeft, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useFirebaseConfig } from '../context/FirebaseContext';
import { getFirebaseDb, initializeFirebase } from '../lib/firebase';

const DIAGNOSTIC_PATHS = [
  '/Node1',
  '/Node2',
  '/Node3',
  '/Node4',
  '/Node5',
  '/WaterLevel',
  '/nodes',
  '/live',
  '/history',
  '/tanks',
  '/audit',
  '/auditLogs',
  '/notifications',
  '/pumpLogs',
] as const;

type PathStatus = 'not-run' | 'reading' | 'read-success' | 'permission-denied' | 'other-error';

interface PathResult {
  path: string;
  status: PathStatus;
  dataExists: boolean | null;
  errorCode: string | null;
}

interface AuthResult {
  status: 'not-run' | 'signed-in' | 'signed-out' | 'unavailable';
  email: string | null;
  uid: string | null;
  roleExists: boolean | null;
  roleValue: string | null;
}

const initialAuthResult: AuthResult = {
  status: 'not-run',
  email: null,
  uid: null,
  roleExists: null,
  roleValue: null,
};

function initialPathResults(status: PathStatus): PathResult[] {
  return DIAGNOSTIC_PATHS.map((path) => ({
    path,
    status,
    dataExists: null,
    errorCode: null,
  }));
}

function getErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  return typeof error.code === 'string' ? error.code : null;
}

export default function FirebaseDiagnostics() {
  const { config, hasConfig } = useFirebaseConfig();
  const { loading: authLoading } = useAuth();
  const [authResult, setAuthResult] = useState<AuthResult>(initialAuthResult);
  const [pathResults, setPathResults] = useState<PathResult[]>(initialPathResults('not-run'));
  const [refreshing, setRefreshing] = useState(false);
  const firstRun = useRef(false);

  const refreshDiagnostics = useCallback(async () => {
    setRefreshing(true);

    if (!hasConfig) {
      setAuthResult({ ...initialAuthResult, status: 'unavailable' });
      setPathResults(DIAGNOSTIC_PATHS.map((path) => ({
        path,
        status: 'other-error',
        dataExists: null,
        errorCode: 'firebase/not-configured',
      })));
      setRefreshing(false);
      return;
    }

    let database;
    try {
      const { app, db } = initializeFirebase(config);
      database = getFirebaseDb() ?? db;
      const firebaseUser = getAuth(app).currentUser;

      if (!firebaseUser) {
        setAuthResult({
          status: 'signed-out',
          email: null,
          uid: null,
          roleExists: null,
          roleValue: null,
        });
      } else {
        const baseResult: AuthResult = {
          status: 'signed-in',
          email: firebaseUser.email,
          uid: firebaseUser.uid,
          roleExists: null,
          roleValue: null,
        };
        try {
          const tokenResult = await getIdTokenResult(firebaseUser);
          const roleExists = Object.prototype.hasOwnProperty.call(tokenResult.claims, 'role');
          const role = tokenResult.claims.role;
          setAuthResult({
            ...baseResult,
            roleExists,
            roleValue: roleExists
              ? typeof role === 'string' ? role : JSON.stringify(role) ?? String(role)
              : null,
          });
        } catch {
          setAuthResult(baseResult);
        }
      }
    } catch (error) {
      const errorCode = getErrorCode(error);
      setAuthResult({ ...initialAuthResult, status: 'unavailable' });
      setPathResults(DIAGNOSTIC_PATHS.map((path) => ({
        path,
        status: 'other-error',
        dataExists: null,
        errorCode,
      })));
      setRefreshing(false);
      return;
    }

    setPathResults(initialPathResults('reading'));
    const results = await Promise.all(DIAGNOSTIC_PATHS.map(async (path): Promise<PathResult> => {
      try {
        const snapshot = await get(query(ref(database, path), limitToFirst(1)));
        return {
          path,
          status: 'read-success',
          dataExists: snapshot.exists(),
          errorCode: null,
        };
      } catch (error) {
        const errorCode = getErrorCode(error);
        return {
          path,
          status: errorCode?.toLowerCase().includes('permission_denied')
            ? 'permission-denied'
            : 'other-error',
          dataExists: null,
          errorCode,
        };
      }
    }));
    setPathResults(results);
    setRefreshing(false);
  }, [config, hasConfig]);

  useEffect(() => {
    if (authLoading || firstRun.current) return;
    firstRun.current = true;
    void refreshDiagnostics();
  }, [authLoading, refreshDiagnostics]);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-primary-600 dark:text-primary-400">TANKSYNC / TEMPORARY TOOL</p>
          <h1 className="mt-1 text-2xl font-bold text-neutral-900 dark:text-neutral-100">Firebase diagnostics</h1>
          <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
            Read-only checks. Sensor values and authentication tokens are never displayed.
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => void refreshDiagnostics()} disabled={refreshing || authLoading} className="btn-primary">
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Checking…' : 'Refresh Diagnostics'}
          </button>
          <Link to="/settings" className="btn-secondary"><ArrowLeft className="h-4 w-4" /> Settings</Link>
        </div>
      </header>

      <section className="card">
        <h2 className="mb-4 flex items-center gap-2 text-lg font-bold text-neutral-900 dark:text-neutral-100">
          <ShieldCheck className="h-5 w-5 text-primary-600 dark:text-primary-400" /> Authentication
        </h2>
        <dl className="grid gap-4 sm:grid-cols-2">
          <DiagnosticValue label="Authentication status" value={authStatusLabel(authResult.status)} />
          <DiagnosticValue label="Email" value={authResult.email ?? '—'} />
          <DiagnosticValue label="UID" value={authResult.uid ?? '—'} />
          <DiagnosticValue
            label="Custom claim `role`"
            value={authResult.roleExists === null
              ? 'Unable to inspect'
              : authResult.roleExists ? 'Present' : 'Not present'}
          />
          <DiagnosticValue label="Role claim value" value={authResult.roleValue ?? '—'} />
        </dl>
        <p className="mt-4 text-xs text-neutral-500 dark:text-neutral-400">
          The role is read from the signed-in user’s ID token claims, not from a `/users/{'{uid}'}` database record. Token values are not retained or logged.
        </p>
      </section>

      <section className="card">
        <div className="mb-4">
          <h2 className="text-lg font-bold text-neutral-900 dark:text-neutral-100">Realtime Database read access</h2>
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            Each check uses a one-child-limited read and displays only access status and whether any data exists.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="border-b border-neutral-200 text-xs uppercase text-neutral-500 dark:border-neutral-800">
              <tr>
                <th className="px-3 py-3">Path</th>
                <th className="px-3 py-3">Read result</th>
                <th className="px-3 py-3">Data exists</th>
                <th className="px-3 py-3">Error code</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {pathResults.map((result) => (
                <tr key={result.path}>
                  <td className="px-3 py-3 font-mono">{result.path}</td>
                  <td className="px-3 py-3"><PathStatusBadge status={result.status} /></td>
                  <td className="px-3 py-3">{result.dataExists === null ? '—' : result.dataExists ? 'Yes' : 'No'}</td>
                  <td className="px-3 py-3 font-mono text-xs">{result.errorCode ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function DiagnosticValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-neutral-50 p-3 dark:bg-neutral-800/60">
      <dt className="text-xs text-neutral-500 dark:text-neutral-400">{label}</dt>
      <dd className="mt-1 break-all text-sm font-semibold text-neutral-900 dark:text-neutral-100">{value}</dd>
    </div>
  );
}

function PathStatusBadge({ status }: { status: PathStatus }) {
  const style: Record<PathStatus, string> = {
    'not-run': 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
    reading: 'bg-primary-50 text-primary-700 dark:bg-primary-500/10 dark:text-primary-300',
    'read-success': 'bg-success-50 text-success-700 dark:bg-success-500/10 dark:text-success-300',
    'permission-denied': 'bg-error-50 text-error-700 dark:bg-error-500/10 dark:text-error-300',
    'other-error': 'bg-warning-50 text-warning-700 dark:bg-warning-500/10 dark:text-warning-300',
  };
  const label: Record<PathStatus, string> = {
    'not-run': 'Not tested',
    reading: 'Reading…',
    'read-success': 'Read successful',
    'permission-denied': 'Permission denied',
    'other-error': 'Other error',
  };
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${style[status]}`}>{label[status]}</span>;
}

function authStatusLabel(status: AuthResult['status']): string {
  if (status === 'signed-in') return 'Signed in';
  if (status === 'signed-out') return 'Signed out';
  if (status === 'unavailable') return 'Unavailable';
  return 'Not checked';
}
