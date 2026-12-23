import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  useRequestMonitoringAvailability,
  type RequestMonitoringUnavailableReason,
} from '@/hooks/useRequestMonitoringAvailability';
import {
  monitoringAnalyticsApi,
  type MonitoringAnalyticsEventsPageRequest,
  type MonitoringAnalyticsFilters,
  type MonitoringAnalyticsInclude,
  type MonitoringAnalyticsRequest,
  type MonitoringAnalyticsResponse,
} from '@/services/api/usageService';
import { useAuthStore } from '@/stores';
import {
  buildSwrScopeKey,
  captureSwrWriteToken,
  readSwrSnapshot,
  serializeSwrQueryKey,
  trackSwrActivity,
  writeSwrSnapshot,
} from '@/services/cache/swrCache';

const DEFAULT_REFRESH_THROTTLE_MS = 5_000;

export interface UseMonitoringAnalyticsParams {
  fromMs?: number | null;
  toMs?: number | null;
  nowMs?: number;
  dataScopeKey?: string;
  searchQuery?: string;
  searchApiKeyHash?: string;
  filters?: MonitoringAnalyticsFilters;
  include?: MonitoringAnalyticsInclude;
  eventsPage?: MonitoringAnalyticsEventsPageRequest | null;
  throttleMs?: number;
  /** Allow reading stored historical analytics when only the collector switch is off. */
  allowWhenDisabled?: boolean;
}

export interface MonitoringAnalyticsRefreshOptions {
  force?: boolean;
  skipIfFresh?: boolean;
}

export interface UseMonitoringAnalyticsReturn {
  enabled: boolean;
  loading: boolean;
  error: string;
  data: MonitoringAnalyticsResponse | null;
  dataStale: boolean;
  lastRefreshedAt: Date | null;
  serviceBase: string;
  unavailableReason: RequestMonitoringUnavailableReason | '';
  refresh: (options?: MonitoringAnalyticsRefreshOptions) => Promise<void>;
}

const isFiniteTimestamp = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const stableJson = (value: unknown) => JSON.stringify(value ?? {});

const parseJson = <T>(value: string): T => JSON.parse(value) as T;

const getBrowserTimeZone = () => {
  if (typeof Intl === 'undefined') return '';
  return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
};

const buildInFlightRequestIdentityKey = (
  dataScopeKey: string | undefined,
  request: MonitoringAnalyticsRequest,
  requestKey: string
) => {
  if (!dataScopeKey) {
    return requestKey;
  }

  const eventsPage = request.include?.events_page;
  return stableJson({
    dataScopeKey,
    eventsPage: eventsPage
      ? {
          limit: eventsPage.limit ?? null,
          before_ms: eventsPage.before_ms ?? null,
          before_id: eventsPage.before_id ?? null,
        }
      : null,
  });
};

export const buildStableAnalyticsCacheKey = (
  request: MonitoringAnalyticsRequest | null,
  dataScopeKey?: string
): string => {
  if (!request) {
    return '';
  }

  const stableRequest: Record<string, unknown> = { ...request };
  delete stableRequest.now_ms;
  if (dataScopeKey?.trim()) {
    delete stableRequest.from_ms;
    delete stableRequest.to_ms;
    return serializeSwrQueryKey([dataScopeKey, stableRequest]);
  }
  return serializeSwrQueryKey([stableRequest]);
};

export function useMonitoringAnalytics({
  fromMs,
  toMs,
  nowMs,
  dataScopeKey,
  searchQuery,
  searchApiKeyHash,
  filters,
  include,
  eventsPage,
  throttleMs = DEFAULT_REFRESH_THROTTLE_MS,
  allowWhenDisabled = false,
}: UseMonitoringAnalyticsParams): UseMonitoringAnalyticsReturn {
  const managementKey = useAuthStore((state) => state.managementKey);
  const apiBase = useAuthStore((state) => state.apiBase);
  const availability = useRequestMonitoringAvailability();
  const filtersKey = useMemo(() => stableJson(filters), [filters]);
  const includeKey = useMemo(() => stableJson(include), [include]);
  const eventsPageKey = useMemo(() => JSON.stringify(eventsPage ?? null), [eventsPage]);

  const request = useMemo<MonitoringAnalyticsRequest | null>(() => {
    if (!isFiniteTimestamp(fromMs) || !isFiniteTimestamp(toMs) || fromMs <= 0 || fromMs >= toMs) {
      return null;
    }

    const nextFilters = parseJson<MonitoringAnalyticsFilters>(filtersKey);
    const nextInclude = parseJson<MonitoringAnalyticsInclude>(includeKey);
    const nextEventsPage = parseJson<MonitoringAnalyticsEventsPageRequest | null>(eventsPageKey);
    if (nextEventsPage) {
      nextInclude.events_page = nextEventsPage;
    }

    const payload: MonitoringAnalyticsRequest = {
      from_ms: fromMs,
      to_ms: toMs,
    };
    const timeZone = getBrowserTimeZone();
    if (timeZone) {
      payload.time_zone = timeZone;
    }
    if (isFiniteTimestamp(nowMs)) {
      payload.now_ms = nowMs;
    }

    const normalizedSearchQuery = searchQuery?.trim();
    if (normalizedSearchQuery) {
      payload.search_query = normalizedSearchQuery;
    }

    const normalizedApiKeyHash = searchApiKeyHash?.trim();
    if (normalizedApiKeyHash) {
      payload.search_api_key_hash = normalizedApiKeyHash;
    }

    if (Object.keys(nextFilters).length > 0) {
      payload.filters = nextFilters;
    }
    if (Object.keys(nextInclude).length > 0) {
      payload.include = nextInclude;
    }
    return payload;
  }, [eventsPageKey, filtersKey, fromMs, includeKey, nowMs, searchApiKeyHash, searchQuery, toMs]);

  const requestKey = useMemo(() => (request ? stableJson(request) : ''), [request]);
  const inFlightRequestIdentityKey = useMemo(
    () => (request ? buildInFlightRequestIdentityKey(dataScopeKey, request, requestKey) : ''),
    [dataScopeKey, request, requestKey]
  );
  const activeDataScopeKey = dataScopeKey || requestKey;
  const serviceBase = availability.serviceBase;
  const analyticsReadable =
    availability.available ||
    (allowWhenDisabled &&
      availability.managerServiceAvailable &&
      availability.reason === 'monitoring_disabled');
  const enabled = analyticsReadable && Boolean(serviceBase) && Boolean(request);
  const connectionScope = JSON.stringify([apiBase, serviceBase, managementKey]);
  const swrScopeKey = useMemo(
    () => buildSwrScopeKey([apiBase, serviceBase, managementKey]),
    [apiBase, serviceBase, managementKey]
  );
  const stableCacheKey = useMemo(
    () => buildStableAnalyticsCacheKey(request, dataScopeKey),
    [dataScopeKey, request]
  );
  const swrQueryKey = useMemo(
    () => ['monitoring-analytics', stableCacheKey] as const,
    [stableCacheKey]
  );
  const initialSnapshot =
    enabled && stableCacheKey
      ? readSwrSnapshot<MonitoringAnalyticsResponse>(swrScopeKey, swrQueryKey)
      : null;

  const [dataState, setDataState] = useState<{
    connectionScope: string;
    response: MonitoringAnalyticsResponse | null;
    dataScopeStateKey: string;
    lastRefreshedAt: Date | null;
  }>(() => ({
    connectionScope,
    response: initialSnapshot?.data ?? null,
    dataScopeStateKey: initialSnapshot ? activeDataScopeKey : '',
    lastRefreshedAt: initialSnapshot ? new Date(initialSnapshot.updatedAt) : null,
  }));
  const [loading, setLoading] = useState(() => Boolean(enabled && !initialSnapshot));
  const [error, setError] = useState('');
  const requestIdRef = useRef(0);
  const lastStartedAtRef = useRef(0);
  const lastRequestKeyRef = useRef('');
  const inFlightRequestIdentityKeyRef = useRef('');
  const inFlightRequestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const connectionScopeRef = useRef(connectionScope);
  connectionScopeRef.current = connectionScope;
  const prevConnectionScopeRef = useRef(connectionScope);
  const prevStableCacheKeyRef = useRef(stableCacheKey);
  const prevEnabledRef = useRef(enabled);
  const lastEffectIdentityRef = useRef<{
    connectionScope: string;
    stableCacheKey: string;
    requestKey: string;
  } | null>(null);

  useLayoutEffect(() => {
    if (prevConnectionScopeRef.current !== connectionScope) {
      prevConnectionScopeRef.current = connectionScope;
      prevStableCacheKeyRef.current = stableCacheKey;
      prevEnabledRef.current = enabled;
      lastEffectIdentityRef.current = null;
      requestIdRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      inFlightRequestIdentityKeyRef.current = '';
      inFlightRequestIdRef.current = 0;
      lastRequestKeyRef.current = '';
      lastStartedAtRef.current = 0;

      const snapshot =
        enabled && stableCacheKey
          ? readSwrSnapshot<MonitoringAnalyticsResponse>(swrScopeKey, swrQueryKey)
          : null;
      setDataState({
        connectionScope,
        response: snapshot?.data ?? null,
        dataScopeStateKey: snapshot ? activeDataScopeKey : '',
        lastRefreshedAt: snapshot ? new Date(snapshot.updatedAt) : null,
      });
      setError('');
      setLoading(Boolean(enabled && !snapshot));
    }
    return () => {
      requestIdRef.current += 1;
    };
    // Intentionally keyed on connectionScope so same-scope filter/nowMs changes do not invalidate in-flight requestIdRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionScope]);

  useLayoutEffect(() => {
    const cacheKeyChanged = prevStableCacheKeyRef.current !== stableCacheKey;
    const enabledBecameTrue = !prevEnabledRef.current && enabled;
    prevStableCacheKeyRef.current = stableCacheKey;
    prevEnabledRef.current = enabled;

    if (!cacheKeyChanged && !enabledBecameTrue) {
      return;
    }
    if (!enabled || !stableCacheKey) {
      return;
    }

    const snapshot = readSwrSnapshot<MonitoringAnalyticsResponse>(swrScopeKey, swrQueryKey);
    if (snapshot) {
      setDataState({
        connectionScope,
        response: snapshot.data,
        dataScopeStateKey: activeDataScopeKey,
        lastRefreshedAt: new Date(snapshot.updatedAt),
      });
      setError('');
      setLoading(false);
    } else if (enabledBecameTrue && lastRequestKeyRef.current !== requestKey) {
      setLoading(true);
    }
  }, [
    activeDataScopeKey,
    connectionScope,
    enabled,
    requestKey,
    stableCacheKey,
    swrQueryKey,
    swrScopeKey,
  ]);


  const refresh = useCallback(
    async (options: MonitoringAnalyticsRefreshOptions = {}) => {
      if (connectionScopeRef.current !== connectionScope) return;
      if (!enabled || !request || !serviceBase) {
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        requestIdRef.current += 1;
        inFlightRequestIdentityKeyRef.current = '';
        inFlightRequestIdRef.current = 0;
        lastRequestKeyRef.current = '';
        setDataState({
          connectionScope,
          response: null,
          dataScopeStateKey: '',
          lastRefreshedAt: null,
        });
        setLoading(false);
        return;
      }

      const shouldSkipIfFresh = options.skipIfFresh === true || options.force === false;
      if (shouldSkipIfFresh && stableCacheKey) {
        const snapshot = readSwrSnapshot<MonitoringAnalyticsResponse>(swrScopeKey, swrQueryKey);
        if (snapshot && !snapshot.isStale) {
          abortControllerRef.current?.abort();
          abortControllerRef.current = null;
          requestIdRef.current += 1;
          inFlightRequestIdentityKeyRef.current = '';
          inFlightRequestIdRef.current = 0;
          lastRequestKeyRef.current = requestKey;
          setDataState((previous) =>
            previous.connectionScope === connectionScope &&
            previous.response === snapshot.data &&
            previous.dataScopeStateKey === activeDataScopeKey &&
            previous.lastRefreshedAt?.getTime() === snapshot.updatedAt
              ? previous
              : {
                  connectionScope,
                  response: snapshot.data,
                  dataScopeStateKey: activeDataScopeKey,
                  lastRefreshedAt: new Date(snapshot.updatedAt),
                }
          );
          setError('');
          setLoading(false);
          return;
        }
      }

      if (inFlightRequestIdentityKeyRef.current === inFlightRequestIdentityKey) {
        return;
      }

      const startedAt = Date.now();
      const isSameRequest = lastRequestKeyRef.current === requestKey;
      if (
        !options.force &&
        isSameRequest &&
        startedAt - lastStartedAtRef.current < Math.max(0, throttleMs)
      ) {
        return;
      }

      const requestId = requestIdRef.current + 1;
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      requestIdRef.current = requestId;
      lastStartedAtRef.current = startedAt;
      lastRequestKeyRef.current = requestKey;
      inFlightRequestIdentityKeyRef.current = inFlightRequestIdentityKey;
      inFlightRequestIdRef.current = requestId;
      setLoading(true);
      setError('');

      const swrWriteToken = stableCacheKey
        ? captureSwrWriteToken(swrScopeKey, swrQueryKey)
        : undefined;
      try {
        const response = await trackSwrActivity(
          monitoringAnalyticsApi.getAnalytics(
            serviceBase,
            managementKey,
            request,
            controller.signal
          )
        );
        if (requestIdRef.current !== requestId || connectionScopeRef.current !== connectionScope)
          return;
        if (stableCacheKey) {
          writeSwrSnapshot(swrScopeKey, swrQueryKey, response, swrWriteToken);
        }
        setDataState({
          connectionScope,
          response,
          dataScopeStateKey: activeDataScopeKey,
          lastRefreshedAt: new Date(),
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        if (requestIdRef.current !== requestId || connectionScopeRef.current !== connectionScope)
          return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (inFlightRequestIdRef.current === requestId) {
          inFlightRequestIdentityKeyRef.current = '';
          inFlightRequestIdRef.current = 0;
        }
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        if (requestIdRef.current === requestId) {
          setLoading(false);
        }
      }
    },
    [
      activeDataScopeKey,
      connectionScope,
      enabled,
      inFlightRequestIdentityKey,
      managementKey,
      request,
      requestKey,
      serviceBase,
      stableCacheKey,
      swrQueryKey,
      swrScopeKey,
      throttleMs,
    ]
  );

  useEffect(() => {
    if (availability.checking) {
      return;
    }
    if (!enabled || !stableCacheKey) {
      lastEffectIdentityRef.current = null;
      void refresh({ skipIfFresh: true });
      return;
    }
    const previous = lastEffectIdentityRef.current;
    const isSameCacheKeyTimestampUpdate = Boolean(
      previous &&
        previous.connectionScope === connectionScope &&
        previous.stableCacheKey === stableCacheKey &&
        previous.requestKey !== requestKey
    );
    lastEffectIdentityRef.current = {
      connectionScope,
      stableCacheKey,
      requestKey,
    };
    void refresh(isSameCacheKeyTimestampUpdate ? {} : { skipIfFresh: true });
  }, [availability.checking, connectionScope, enabled, refresh, requestKey, stableCacheKey]);

  useEffect(
    () => () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    },
    []
  );

  const scopedResponse = dataState.connectionScope === connectionScope ? dataState.response : null;
  const scopedDataScopeStateKey =
    dataState.connectionScope === connectionScope ? dataState.dataScopeStateKey : '';
  const scopedLastRefreshedAt =
    dataState.connectionScope === connectionScope ? dataState.lastRefreshedAt : null;
  const dataStale = Boolean(
    dataScopeKey && scopedResponse && scopedDataScopeStateKey !== activeDataScopeKey
  );

  return useMemo(
    () => ({
      enabled,
      loading: availability.checking || loading,
      error,
      data: scopedResponse,
      dataStale,
      lastRefreshedAt: scopedLastRefreshedAt,
      serviceBase,
      unavailableReason: availability.reason,
      refresh,
    }),
    [
      availability.checking,
      availability.reason,
      enabled,
      error,
      dataStale,
      loading,
      refresh,
      scopedLastRefreshedAt,
      scopedResponse,
      serviceBase,
    ]
  );
}
