import { beforeEach, describe, expect, it, vi } from 'vitest';

const update = vi.fn();
let currentUser: { email: string | null; uid: string } | null = { email: 'ops@example.com', uid: 'u1' };

vi.mock('firebase/database', () => ({
  ref: (_db: unknown, path: string) => ({ path }),
  update: (...args: unknown[]) => update(...args),
  get: vi.fn(), set: vi.fn(), remove: vi.fn(), push: vi.fn(),
}));
vi.mock('firebase/auth', () => ({ getIdTokenResult: vi.fn() }));
vi.mock('../lib/firebase', () => ({
  getFirebaseDb: () => ({}),
  getFirebaseAuth: () => ({ currentUser }),
}));

const { useStore } = await import('./useStore');
const { parseNotificationCollection } = await import('../lib/alertNotifications');

const seed = () => useStore.getState().setNotifications(parseNotificationCollection({
  'alert:node:Node1:offline': {
    kind: 'alert', alertId: 'node:Node1:offline', alertType: 'offline', alertSource: 'sensor', nodeId: 'Node1',
    severity: 'error', status: 'active', occurrence: 1, firstDetectedAt: 1000, title: 'Node1 is offline',
    message: 'm', isRead: false, acknowledged: false, timestamp: 1000,
  },
  legacy: { title: 'x', message: 'y', timestamp: 500, isRead: false },
}));

describe('notification store actions', () => {
  beforeEach(() => {
    update.mockReset();
    currentUser = { email: 'ops@example.com', uid: 'u1' };
    seed();
  });

  it('marks one notification read and records the actor', async () => {
    update.mockResolvedValue(undefined);
    const result = await useStore.getState().markNotificationRead('legacy');
    expect(result.success).toBe(true);
    expect(update).toHaveBeenCalledWith({ path: 'notifications/legacy' }, expect.objectContaining({ isRead: true, readBy: 'ops@example.com' }));
    expect(useStore.getState().unreadNotifications).toBe(1);
  });

  it('does not change local state when Firebase denies the write', async () => {
    update.mockRejectedValue(Object.assign(new Error('PERMISSION_DENIED'), { code: 'PERMISSION_DENIED' }));
    const result = await useStore.getState().markNotificationRead('legacy');
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/denied write access/);
    expect(useStore.getState().unreadNotifications).toBe(2);
  });

  it('acknowledges alerts only, persisting who acknowledged', async () => {
    update.mockResolvedValue(undefined);
    expect((await useStore.getState().acknowledgeNotification('legacy')).success).toBe(false);
    const result = await useStore.getState().acknowledgeNotification('alert:node:Node1:offline');
    expect(result.success).toBe(true);
    const alert = useStore.getState().notifications.find((n) => n.id === 'alert:node:Node1:offline')!;
    expect(alert.alert?.acknowledged).toBe(true);
    expect(alert.alert?.acknowledgedBy).toBe('ops@example.com');
    expect(alert.isRead).toBe(true);
  });

  it('mark all read reports partial failures accurately', async () => {
    update.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('network down'));
    const result = await useStore.getState().markAllNotificationsRead();
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/^1 of 2 marked as read/);
    expect(useStore.getState().unreadNotifications).toBe(1);
  });

  it('requires sign-in', async () => {
    currentUser = null;
    expect((await useStore.getState().markAllNotificationsRead()).message).toMatch(/Sign in/);
    expect(update).not.toHaveBeenCalled();
  });
});
