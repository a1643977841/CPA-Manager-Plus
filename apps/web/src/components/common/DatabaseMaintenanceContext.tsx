import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePanelFeatureAvailability } from '@/hooks/usePanelFeatureAvailability';
import { isHistoricalBackfillActive } from '@/services/api/historicalBackfill';
import { usageServiceApi, type UsageServiceStatus } from '@/services/api/usageService';
import { useAuthStore } from '@/stores';
import {
  DatabaseMaintenanceContext,
  type DatabaseMaintenanceContextValue,
} from './useDatabaseMaintenance';

export const DATABASE_MAINTENANCE_REFRESH_INTERVAL_MS = 60_000;
export const HISTORICAL_BACKFILL_REFRESH_INTERVAL_MS = 10_000;

const readErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : String(error);

export function DatabaseMaintenanceProvider({ children }: { children: ReactNode }) {
  const managementKey = useAuthStore((state) => state.managementKey);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const { checking, managerServiceAvailable, managerServiceBase } = usePanelFeatureAvailability();
  const scope = useMemo(
    () =>
      !checking && connectionStatus === 'connected' && managerServiceAvailable &&
      managerServiceBase && managementKey
        ? { base: managerServiceBase, key: managementKey }
        : null,
    [checking, connectionStatus, managerServiceAvailable, managerServiceBase, managementKey]
  );
  const [snapshot, setSnapshot] = useState<{
    scope: NonNullable<typeof scope>;
    status: UsageServiceStatus | null;
    loading: boolean;
    error: string;
    archiveBlockedByConflict: boolean;
  } | null>(null);
  const current = snapshot?.scope === scope ? snapshot : null;
  const status = current?.status ?? null;
  const loading = current?.loading ?? false;
  const error = current?.error ?? '';
  const archiveBlockedByConflict = current?.archiveBlockedByConflict ?? false;
  const backfillActive = isHistoricalBackfillActive(status?.historicalBackfill);
  const inFlight = useRef<{ scope: NonNullable<typeof scope>; promise: Promise<UsageServiceStatus | null> } | null>(null);

  const refresh = useCallback<DatabaseMaintenanceContextValue['refresh']>((options) => {
    if (typeof window === 'undefined' || !scope) return Promise.resolve();
    const archiveConflict = options?.archiveConflict === true;
    // A pre-conflict response cannot establish that the server gate is now clear.
    if (!archiveConflict && inFlight.current?.scope === scope) return inFlight.current.promise;

    setSnapshot((previous) => ({
      scope,
      status: previous?.scope === scope ? previous.status : null,
      loading: true,
      error: '',
      archiveBlockedByConflict: archiveConflict || (previous?.scope === scope && previous.archiveBlockedByConflict),
    }));
    const promise = Promise.resolve().then(async () => {
      if (inFlight.current?.promise !== promise) return null;
      try {
        const nextStatus = await usageServiceApi.getStatus(scope.base, scope.key, 'database-maintenance');
        if (inFlight.current?.promise !== promise) return null;
        setSnapshot({ scope, status: nextStatus, loading: false, error: '', archiveBlockedByConflict: false });
        return nextStatus;
      } catch (nextError: unknown) {
        if (inFlight.current?.promise !== promise) return null;
        setSnapshot((previous) => ({
          scope,
          status: previous?.scope === scope ? previous.status : null,
          loading: false,
          error: readErrorMessage(nextError),
          archiveBlockedByConflict: previous?.scope === scope && previous.archiveBlockedByConflict,
        }));
        return null;
      } finally {
        if (inFlight.current?.promise === promise) inFlight.current = null;
      }
    });
    inFlight.current = { scope, promise };
    return promise;
  }, [scope]);

  useEffect(() => {
    void refresh();
    return () => {
      if (inFlight.current?.scope === scope) inFlight.current = null;
    };
  }, [scope, refresh]);

  useEffect(() => {
    if (typeof window === 'undefined' || !scope) return;
    const interval = backfillActive
      ? HISTORICAL_BACKFILL_REFRESH_INTERVAL_MS
      : DATABASE_MAINTENANCE_REFRESH_INTERVAL_MS;
    const timer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') void refresh();
    }, interval);
    return () => window.clearInterval(timer);
  }, [backfillActive, scope, refresh]);

  useEffect(() => {
    if (typeof document === 'undefined' || !scope) return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [scope, refresh]);

  const value = useMemo<DatabaseMaintenanceContextValue>(
    () => ({ status, loading, error, archiveBlockedByConflict, refresh }),
    [status, loading, error, archiveBlockedByConflict, refresh]
  );

  return (
    <DatabaseMaintenanceContext.Provider value={value}>
      {children}
    </DatabaseMaintenanceContext.Provider>
  );
}
