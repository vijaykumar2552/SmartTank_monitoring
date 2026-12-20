import { lazy, Suspense } from 'react';
import { Routes, Route, Link, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { CardSkeleton } from './components/Skeleton';
import { useRealtime } from './hooks/useRealtime';
import { useAlertNotifications } from './hooks/useAlertNotifications';
import { useFirebaseNodes } from './hooks/useFirebaseNodes';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const LiveMonitoring = lazy(() => import('./pages/LiveMonitoring'));
const Analytics = lazy(() => import('./pages/Analytics'));
const AIInsights = lazy(() => import('./pages/AIInsights'));
const Tanks = lazy(() => import('./pages/Tanks'));
const Devices = lazy(() => import('./pages/Devices'));
const PumpControls = lazy(() => import('./pages/PumpControls'));
const Reports = lazy(() => import('./pages/Reports'));
const NotificationsPage = lazy(() => import('./pages/Notifications'));
const AuditLogs = lazy(() => import('./pages/AuditLogs'));
const SettingsPage = lazy(() => import('./pages/Settings'));
const SystemHealth = lazy(() => import('./pages/SystemHealth'));

function PageFallback() {
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <CardSkeleton /><CardSkeleton /><CardSkeleton /><CardSkeleton />
    </div>
  );
}

function NotFound() {
  return (
    <div className="card mx-auto max-w-lg text-center">
      <h1 className="text-lg font-bold text-neutral-900 dark:text-neutral-100">Page not found</h1>
      <p className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">This address does not match any TankSync page.</p>
      <Link to="/" className="btn-primary mt-4 inline-flex">Go to dashboard</Link>
    </div>
  );
}

export default function App() {
  useRealtime();
  useFirebaseNodes();
  // Alerts come only from useAlertNotifications (persisted). The legacy in-memory
  // useAlertsEngine (lib/alertsEngine.ts) is intentionally not mounted: it read the unused
  // legacy /tanks feed and added notifications that were never stored.
  useAlertNotifications();
  const location = useLocation();

  return (
    <div className="flex h-screen bg-neutral-50 dark:bg-neutral-950">
      <Sidebar />
      <div className="flex-1 flex flex-col overflow-hidden">
        <Header />
        <main className="min-w-0 flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
          <AnimatePresence mode="wait">
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
            >
              <Suspense fallback={<PageFallback />}>
                <Routes location={location}>
                  <Route path="/" element={<Dashboard />} />
                  <Route path="/live-monitoring" element={<LiveMonitoring />} />
                  <Route path="/analytics" element={<Analytics />} />
                  <Route path="/ai-insights" element={<AIInsights />} />
                  <Route path="/tanks" element={<Tanks />} />
                  <Route path="/devices" element={<Devices />} />
                  <Route path="/pump-controls" element={<PumpControls />} />
                  <Route path="/reports" element={<Reports />} />
                  <Route path="/notifications" element={<NotificationsPage />} />
                  <Route path="/audit-logs" element={<AuditLogs />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="/system-health" element={<SystemHealth />} />
                  <Route path="*" element={<NotFound />} />
                </Routes>
              </Suspense>
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
    </div>
  );
}
