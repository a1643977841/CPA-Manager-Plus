import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  useRequestMonitoringAvailability,
  type RequestMonitoringUnavailableReason,
} from '@/hooks/useRequestMonitoringAvailability';
import { useAuthStore } from '@/stores';

export interface MonitoringAnalyticsQueryOptions<TReq, TRes> {
  request: TReq | null;
  dataScopeKey: string;
  fetcher: (
    base: string,
    managementKey: string | undefined,
    request: TReq,
    signal?: AbortSignal
  ) => Promise<TRes>;
  enabled?: boolean;
  allowWhenDisabled?: boolean;
}

export interface MonitoringAnalyticsQueryResult<TRes> {
  enabled: boolean;
  loading: boolean;
  error: string;
  data: TRes | null;
  dataStale: boolean;
  lastRefreshedAt: Date | null;
  serviceBase: string;
  unavailableReason: RequestMonitoringUnavailableReason | '';
  refresh: (options?: { force?: boolean }) => Promise<void>;
}

export function useMonitoringAnalyticsQuery<TReq, TRes>({
  request,
  dataScopeKey,
  fetcher,
  enabled: callerEnabled = true,
  allowWhenDisabled = false,
}: MonitoringAnalyticsQueryOptions<TReq, TRes>): MonitoringAnalyticsQueryResult<TRes> {
  const managementKey = useAuthStore((state) => state.managementKey);
  const apiBase = useAuthStore((state) => state.apiBase);
  const availability = useRequestMonitoringAvailability();
  const [data, setData] = useState<TRes | null>(null);
  const [dataScopeStateKey, setDataScopeStateKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date | null>(null);
  const requestIdRef = useRef(0);
  const inFlightScopeRef = useRef('');
  const inFlightIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastFetchedScopeRef = useRef('');

  const serviceBase = availability.serviceBase;
  const analyticsReadable =
    availability.available ||
    (allowWhenDisabled &&
      availability.managerServiceAvailable &&
      availability.reason === 'monitoring_disabled');
  const enabled = Boolean(callerEnabled && analyticsReadable && serviceBase && request);
  const connectionScope = JSON.stringify([apiBase, serviceBase, managementKey]);
  const connectionScopeRef = useRef(connectionScope);
  connectionScopeRef.current = connectionScope;

  useLayoutEffect(() => {
    requestIdRef.current += 1;
    abortControllerRef.current?.abort();
    inFlightScopeRef.current = '';
    inFlightIdRef.current = 0;
    lastFetchedScopeRef.current = '';
    setData(null);
    setDataScopeStateKey('');
    setLastRefreshedAt(null);
    setError('');
    return () => {
      requestIdRef.current += 1;
    };
  }, [connectionScope]);

  const refresh = useCallback(
    async (options: { force?: boolean } = {}) => {
      if (connectionScopeRef.current !== connectionScope) return;
      if (!enabled || !request || !serviceBase) {
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        requestIdRef.current += 1;
        inFlightScopeRef.current = '';
        inFlightIdRef.current = 0;
        lastFetchedScopeRef.current = '';
        setData(null);
        setDataScopeStateKey('');
        setLastRefreshedAt(null);
        setLoading(false);
        return;
      }

      if (inFlightScopeRef.current === dataScopeKey && !options.force) {
        return;
      }
      if (!options.force && lastFetchedScopeRef.current === dataScopeKey) {
        return;
      }

      const requestId = requestIdRef.current + 1;
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      requestIdRef.current = requestId;
      inFlightScopeRef.current = dataScopeKey;
      inFlightIdRef.current = requestId;
      setLoading(true);
      setError('');

      try {
        const response = await fetcher(serviceBase, managementKey, request, controller.signal);
        if (requestIdRef.current !== requestId || connectionScopeRef.current !== connectionScope) {
          return;
        }
        lastFetchedScopeRef.current = dataScopeKey;
        setData(response);
        setDataScopeStateKey(dataScopeKey);
        setLastRefreshedAt(new Date());
      } catch (err) {
        if (controller.signal.aborted) return;
        if (requestIdRef.current !== requestId || connectionScopeRef.current !== connectionScope) {
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (inFlightIdRef.current === requestId) {
          inFlightScopeRef.current = '';
          inFlightIdRef.current = 0;
        }
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        if (requestIdRef.current === requestId) {
          setLoading(false);
        }
      }
    },
    [connectionScope, dataScopeKey, enabled, fetcher, managementKey, request, serviceBase]
  );

  useEffect(() => {
    if (!enabled) {
      void refresh();
      return;
    }
    if (availability.checking) return;
    void refresh();
  }, [availability.checking, enabled, refresh]);

  useEffect(
    () => () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    },
    []
  );

  const dataStale = Boolean(dataScopeKey && data && dataScopeStateKey !== dataScopeKey);
  const scopedData = dataScopeStateKey === dataScopeKey ? data : null;

  return useMemo(
    () => ({
      enabled,
      loading: availability.checking || loading,
      error,
      data: scopedData,
      dataStale,
      lastRefreshedAt,
      serviceBase,
      unavailableReason: availability.reason,
      refresh,
    }),
    [
      availability.checking,
      availability.reason,
      dataStale,
      enabled,
      error,
      lastRefreshedAt,
      loading,
      refresh,
      scopedData,
      serviceBase,
    ]
  );
}
