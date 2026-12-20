export type FirebaseReadFailureKind =
  | 'authentication-required'
  | 'permission-denied'
  | 'connection-failed';

export function classifyFirebaseReadFailure(
  errorCode: string,
  isAuthenticated: boolean
): FirebaseReadFailureKind {
  const normalizedCode = errorCode.toLowerCase();
  const permissionDenied = normalizedCode.includes('permission_denied') ||
    normalizedCode.includes('permission-denied');

  if (!permissionDenied) return 'connection-failed';
  return isAuthenticated ? 'permission-denied' : 'authentication-required';
}

/** Maps a Firebase read/write error to an actionable, user-facing message. */
export function describeFirebaseFailure(
  error: unknown,
  isAuthenticated: boolean,
  path: string,
  operation: 'read' | 'write' = 'read'
): { kind: FirebaseReadFailureKind; message: string } {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : error instanceof Error ? error.message : '';
  const detail = error instanceof Error ? error.message : String(error ?? 'unknown error');
  const kind = classifyFirebaseReadFailure(code, isAuthenticated);
  if (kind === 'authentication-required') {
    return { kind, message: `Sign in to TankSync to ${operation} ${path}.` };
  }
  if (kind === 'permission-denied') {
    return { kind, message: `Firebase denied ${operation} access at ${path}. Check the deployed Realtime Database rules for this account.` };
  }
  return { kind, message: `Firebase ${operation} failed at ${path}: ${detail}` };
}
