import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import i18n from '@/i18n';
import { useNotificationStore } from '@/stores/useNotificationStore';
import { usePanelFeatureAvailability } from '@/hooks/usePanelFeatureAvailability';
import {
  usageServiceApi,
  type ApiKeyAlias,
  type ApiKeyAliasesResponse,
  type ModelPricesResponse,
  type ModelPriceSyncOptions,
  type ModelPriceSyncResponse,
  type UsageExportResponse,
  type UsageImportResponse,
  type UsageImportSession,
} from '@/services/api/usageService';
import {
  buildSwrScopeKey,
  captureSwrWriteToken,
  readSwrSnapshot,
  trackSwrActivity,
  writeSwrSnapshot,
  type SwrWriteToken,
} from '@/services/cache/swrCache';
import { invalidatePriceCaches } from '@/services/cache/swrInvalidation';
import { useAuthStore } from '@/stores';
import {
  clearModelPriceFallback,
  clearModelPrices,
  loadModelPriceFallback,
  loadModelPrices,
  saveModelPriceFallback,
  type ModelPrice,
} from '@/utils/usage';
import {
  cancelUsageImportFile,
  uploadUsageImportFile,
  type UsageImportProgress,
} from '@/services/usageImportSession';
const MODEL_PRICES_SWR_QUERY_KEY = ['model-prices'] as const;
const API_KEY_ALIASES_SWR_QUERY_KEY = ['api-key-aliases'] as const;


export interface UsagePayload {
  total_requests?: number;
  success_count?: number;
  failure_count?: number;
  total_tokens?: number;
  apis?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface UseUsageDataReturn {
  usage: UsagePayload | null;
  loading: boolean;
  error: string;
  lastRefreshedAt: Date | null;
  modelPrices: Record<string, ModelPrice>;
  /** True once the current connection scope has a successful price snapshot. */
  modelPricesLoaded: boolean;
  /** Identity of the scope the price state belongs to. */
  modelPricesScopeKey: string;
  /** True while the price read for the current scope is in flight. */
  modelPricesLoading: boolean;
  /** Re-reads prices for the current scope without dropping the snapshot. */
  reloadModelPrices: (options?: { silent?: boolean }) => Promise<void>;
  apiKeyAliases: ApiKeyAlias[];
  apiKeyAliasesLoaded?: boolean;
  apiKeyAliasesError?: boolean;
  usageServiceAvailable: boolean;
  setModelPrices: (prices: Record<string, ModelPrice>) => Promise<void>;
  loadApiKeyAliases: () => Promise<void>;
  /**
   * Runs a price sync for the current scope. Resolves `null` when another scope
   * or a newer price operation superseded it, so callers never publish a stale
   * candidate set.
   */
  syncModelPrices: (
    models?: string[],
    options?: ModelPriceSyncOptions
  ) => Promise<ModelPriceSyncResponse | null>;
  exportUsage: () => Promise<UsageExportResponse>;
  importUsage: (file: File, options?: UsageImportOptions) => Promise<UsageImportResponse>;
  cancelUsageImport: (sessionId: string, file?: File) => Promise<UsageImportSession | null>;
  loadUsage: () => Promise<void>;
}

export interface UsageImportOptions {
  signal?: AbortSignal;
  onProgress?: (progress: UsageImportProgress) => void;
}

export interface UseUsageDataOptions {
  loadUsageEvents?: boolean;
  paused?: boolean;
}

export function useUsageData({
  loadUsageEvents = true,
  paused = false,
}: UseUsageDataOptions = {}): UseUsageDataReturn {
  const managementKey = useAuthStore((state) => state.managementKey);
  const apiBase = useAuthStore((state) => state.apiBase);
  const featureAvailability = usePanelFeatureAvailability();
  const [usage, setUsage] = useState<UsagePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date | null>(null);
  const managerServiceAvailable = featureAvailability.managerServiceAvailable;
  const availabilityChecking = featureAvailability.checking;
  const modelPriceServiceBase = featureAvailability.modelPricesAvailable
    ? featureAvailability.managerServiceBase
    : '';
  const usageEventsServiceBase = featureAvailability.requestMonitoringAvailable
    ? featureAvailability.managerServiceBase
    : '';
  // Prices are read, migrated and written back per connection scope. A single
  // generation covers all three so a late response from another scope can
  // never publish into the current one.
  const modelPricesScopeKey = useMemo(
    () => JSON.stringify([apiBase, managementKey, modelPriceServiceBase]),
    [apiBase, managementKey, modelPriceServiceBase]
  );
  const swrScopeKey = useMemo(
    () => buildSwrScopeKey([modelPricesScopeKey]),
    [modelPricesScopeKey]
  );
  const initialPricesSnapshot = !availabilityChecking
    ? readSwrSnapshot<Record<string, ModelPrice>>(swrScopeKey, MODEL_PRICES_SWR_QUERY_KEY)
    : null;
  const initialAliasesSnapshot = !availabilityChecking
    ? readSwrSnapshot<ApiKeyAlias[]>(swrScopeKey, API_KEY_ALIASES_SWR_QUERY_KEY)
    : null;
  const [modelPrices, setModelPricesState] = useState<Record<string, ModelPrice>>(
    () => initialPricesSnapshot?.data ?? {}
  );
  const [modelPricesLoaded, setModelPricesLoaded] = useState(() =>
    Boolean(initialPricesSnapshot)
  );
  const [apiKeyAliases, setApiKeyAliases] = useState<ApiKeyAlias[]>(
    () => initialAliasesSnapshot?.data ?? []
  );
  const [apiKeyAliasesLoaded, setApiKeyAliasesLoaded] = useState(() =>
    Boolean(initialAliasesSnapshot)
  );
  const [apiKeyAliasesError, setApiKeyAliasesError] = useState(false);
  const [usageServiceAvailable, setUsageServiceAvailable] = useState(false);
  const requestIdRef = useRef(0);
  const aliasRequestIdRef = useRef(0);
  const aliasScopeKey = JSON.stringify([
    apiBase,
    availabilityChecking,
    managementKey,
    modelPriceServiceBase,
  ]);
  const modelPricesScopeRef = useRef(modelPricesScopeKey);
  const prevPricesScopeRef = useRef(modelPricesScopeKey);
  const prevAliasesScopeRef = useRef(aliasScopeKey);
  const modelPricesRequestIdRef = useRef(0);
  const lastConfirmedPriceRequestIdRef = useRef(0);
  const modelPricesLoadedRef = useRef(Boolean(initialPricesSnapshot));
  const modelPricesRef = useRef<Record<string, ModelPrice>>(initialPricesSnapshot?.data ?? {});
  const confirmedModelPricesRef = useRef<Record<string, ModelPrice>>(
    initialPricesSnapshot?.data ?? {}
  );
  const priceSaveQueueRef = useRef<{ scope: string; tail: Promise<void> } | null>(null);
  // The mount effect always starts a price read when uncached, so the first render is loading.
  const [modelPricesLoading, setModelPricesLoading] = useState(
    () => !paused && !initialPricesSnapshot
  );

  // Another connection's prices must not survive a scope switch, and any
  // in-flight read/migration/write for the old scope becomes stale.
  useLayoutEffect(() => {
    modelPricesScopeRef.current = modelPricesScopeKey;
    if (prevPricesScopeRef.current !== modelPricesScopeKey) {
      prevPricesScopeRef.current = modelPricesScopeKey;
      modelPricesRequestIdRef.current += 1;
      lastConfirmedPriceRequestIdRef.current = 0;
      priceSaveQueueRef.current = null;
      const snapshot = !availabilityChecking
        ? readSwrSnapshot<Record<string, ModelPrice>>(swrScopeKey, MODEL_PRICES_SWR_QUERY_KEY)
        : null;
      if (snapshot) {
        modelPricesLoadedRef.current = true;
        setModelPricesLoaded(true);
        confirmedModelPricesRef.current = snapshot.data;
        modelPricesRef.current = snapshot.data;
        setModelPricesState(snapshot.data);
        setModelPricesLoading(false);
      } else {
        modelPricesLoadedRef.current = false;
        setModelPricesLoaded(false);
        confirmedModelPricesRef.current = {};
        modelPricesRef.current = {};
        setModelPricesState({});
        setModelPricesLoading(!paused);
      }
    }
    return () => {
      modelPricesRequestIdRef.current += 1;
    };
    // Intentionally keyed on modelPricesScopeKey; swrScopeKey derives 1:1 from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelPricesScopeKey]);

  // Another connection's aliases must not survive a scope switch.
  useLayoutEffect(() => {
    if (prevAliasesScopeRef.current !== aliasScopeKey) {
      prevAliasesScopeRef.current = aliasScopeKey;
      aliasRequestIdRef.current += 1;
      const snapshot = !availabilityChecking
        ? readSwrSnapshot<ApiKeyAlias[]>(swrScopeKey, API_KEY_ALIASES_SWR_QUERY_KEY)
        : null;
      if (snapshot) {
        setApiKeyAliases(snapshot.data);
        setApiKeyAliasesError(false);
        setApiKeyAliasesLoaded(true);
      } else {
        setApiKeyAliases([]);
        setApiKeyAliasesLoaded(false);
        setApiKeyAliasesError(false);
      }
    }
    return () => {
      aliasRequestIdRef.current += 1;
    };
    // Intentionally keyed on aliasScopeKey; swrScopeKey derives from modelPricesScopeKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aliasScopeKey]);

  const getModelPricesFromApi = useCallback(async (): Promise<ModelPricesResponse> => {
    if (!modelPriceServiceBase) {
      return { prices: {} };
    }
    return trackSwrActivity(usageServiceApi.getModelPrices(modelPriceServiceBase, managementKey));
  }, [managementKey, modelPriceServiceBase]);

  const getApiKeyAliasesFromApi = useCallback(async (): Promise<ApiKeyAliasesResponse> => {
    if (!modelPriceServiceBase) {
      return { items: [] };
    }
    return trackSwrActivity(usageServiceApi.getApiKeyAliases(modelPriceServiceBase, managementKey));
  }, [managementKey, modelPriceServiceBase]);

  const saveModelPricesToApi = useCallback(
    async (prices: Record<string, ModelPrice>): Promise<ModelPricesResponse> => {
      if (!modelPriceServiceBase) {
        throw new Error('model_price_api_unavailable');
      }
      return usageServiceApi.saveModelPrices(modelPriceServiceBase, prices, managementKey);
    },
    [managementKey, modelPriceServiceBase]
  );

  const syncModelPricesFromApi = useCallback(
    async (
      models?: string[],
      options?: ModelPriceSyncOptions
    ): Promise<ModelPriceSyncResponse> => {
      if (!modelPriceServiceBase) {
        throw new Error('model_price_sync_requires_usage_service');
      }
      return usageServiceApi.syncModelPrices(modelPriceServiceBase, managementKey, models, options);
    },
    [managementKey, modelPriceServiceBase]
  );

  const exportUsageFromApi = useCallback(async (): Promise<UsageExportResponse> => {
    if (!usageEventsServiceBase) {
      throw new Error('usage_import_export_requires_usage_service');
    }
    return usageServiceApi.exportUsage(usageEventsServiceBase, managementKey);
  }, [managementKey, usageEventsServiceBase]);

  const importUsageToApi = useCallback(
    async (file: File, options?: UsageImportOptions): Promise<UsageImportResponse> => {
      if (!usageEventsServiceBase) {
        throw new Error('usage_import_export_requires_usage_service');
      }
      return uploadUsageImportFile({
        base: usageEventsServiceBase,
        managementKey,
        file,
        signal: options?.signal,
        onProgress: options?.onProgress,
      });
    },
    [managementKey, usageEventsServiceBase]
  );

  const cancelUsageImportOnApi = useCallback(
    async (sessionId: string, file?: File): Promise<UsageImportSession | null> => {
      if (!usageEventsServiceBase) {
        throw new Error('usage_import_export_requires_usage_service');
      }
      return cancelUsageImportFile({
        base: usageEventsServiceBase,
        managementKey,
        sessionId,
        file,
      });
    },
    [managementKey, usageEventsServiceBase]
  );

  const loadModelPricesFromStorage = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (availabilityChecking) return;
      if (modelPricesScopeRef.current !== modelPricesScopeKey) return;
      const requestId = modelPricesRequestIdRef.current + 1;
      modelPricesRequestIdRef.current = requestId;
      const requestScope = modelPricesScopeKey;
      const requestSwrScopeKey = buildSwrScopeKey([requestScope]);
      const hasServiceBase = Boolean(modelPriceServiceBase);
      const isCurrentRequest = () =>
        modelPricesRequestIdRef.current === requestId && modelPricesScopeRef.current === requestScope;
      const publish = (prices: Record<string, ModelPrice>, writeToken?: SwrWriteToken) => {
        modelPricesLoadedRef.current = true;
        setModelPricesLoaded(true);
        lastConfirmedPriceRequestIdRef.current = requestId;
        confirmedModelPricesRef.current = prices;
        modelPricesRef.current = prices;
        setModelPricesState(prices);
        if (hasServiceBase || !availabilityChecking) {
          writeSwrSnapshot(requestSwrScopeKey, MODEL_PRICES_SWR_QUERY_KEY, prices, writeToken);
        }
      };
      const legacyPrices = loadModelPrices();
      if (!options.silent) {
        setModelPricesLoading(true);
      }
      try {
        if (!hasServiceBase) {
          // Standalone mode persists per-scope model prices strictly in localStorage;
          // never drop them as an "authoritative empty" remote response.
          const scopedFallback = loadModelPriceFallback(requestScope);
          if (Object.keys(scopedFallback).length > 0) {
            publish(scopedFallback);
            clearModelPrices();
            return;
          }
          if (Object.keys(legacyPrices).length > 0) {
            saveModelPriceFallback(requestScope, legacyPrices);
            clearModelPrices();
            publish(legacyPrices);
            return;
          }
          publish({});
          return;
        }
        const swrWriteToken = captureSwrWriteToken(
          requestSwrScopeKey,
          MODEL_PRICES_SWR_QUERY_KEY
        );
        const response = await getModelPricesFromApi();
        if (!isCurrentRequest()) return;
        const apiPrices = response.prices ?? {};
        if (Object.keys(apiPrices).length > 0) {
          publish(apiPrices, swrWriteToken);
          clearModelPrices();
          clearModelPriceFallback(requestScope);
          return;
        }
        if (Object.keys(legacyPrices).length > 0) {
          const migrated = await saveModelPricesToApi(legacyPrices);
          if (!isCurrentRequest()) return;
          invalidatePriceCaches();
          publish(migrated.prices ?? legacyPrices);
          clearModelPrices();
          clearModelPriceFallback(requestScope);
          return;
        }
        // A successful empty result is authoritative for this scope: local edits
        // left by a failed save must neither override it nor be pushed to the
        // gateway, so they are dropped here.
        clearModelPriceFallback(requestScope);
        publish({}, swrWriteToken);
      } catch {
        if (!isCurrentRequest()) return;
        // A same-scope failure keeps the last successful snapshot; only scopes
        // that never loaded fall back to local prices.
        if (!modelPricesLoadedRef.current) {
          const scopedFallback = loadModelPriceFallback(requestScope);
          const fallbackPrices =
            Object.keys(scopedFallback).length > 0 ? scopedFallback : legacyPrices;
          confirmedModelPricesRef.current = fallbackPrices;
          modelPricesRef.current = fallbackPrices;
          setModelPricesState(fallbackPrices);
        }
      } finally {
        if (isCurrentRequest()) setModelPricesLoading(false);
      }
    },
    [
      availabilityChecking,
      getModelPricesFromApi,
      modelPriceServiceBase,
      modelPricesScopeKey,
      saveModelPricesToApi,
    ]
  );

  const reloadModelPrices = useCallback(
    async (options?: { silent?: boolean }) => {
      await loadModelPricesFromStorage(options);
    },
    [loadModelPricesFromStorage]
  );

  const loadApiKeyAliases = useCallback(async () => {
    if (availabilityChecking) {
      return;
    }
    const requestId = aliasRequestIdRef.current + 1;
    aliasRequestIdRef.current = requestId;
    const requestSwrScopeKey = swrScopeKey;
    const swrWriteToken = captureSwrWriteToken(
      requestSwrScopeKey,
      API_KEY_ALIASES_SWR_QUERY_KEY
    );
    try {
      const response = await getApiKeyAliasesFromApi();
      if (aliasRequestIdRef.current !== requestId) return;
      const items = Array.isArray(response.items) ? response.items : [];
      writeSwrSnapshot(requestSwrScopeKey, API_KEY_ALIASES_SWR_QUERY_KEY, items, swrWriteToken);
      setApiKeyAliases(items);
      setApiKeyAliasesError(false);
      setApiKeyAliasesLoaded(true);
    } catch {
      if (aliasRequestIdRef.current !== requestId) return;
      setApiKeyAliasesError(true);
      setApiKeyAliasesLoaded(false);
      useNotificationStore
        .getState()
        .showNotification(i18n.t('notification.refresh_failed'), 'error');
    }
  }, [availabilityChecking, getApiKeyAliasesFromApi, swrScopeKey]);

  const loadUsage = useCallback(async () => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    if (!loadUsageEvents) {
      setUsageServiceAvailable(false);
      setUsage(null);
      setLastRefreshedAt(null);
      setLoading(false);
      setError('');
      return;
    }

    setLoading(true);
    setError('');

    try {
      if (!usageEventsServiceBase) {
        setUsageServiceAvailable(false);
        setUsage(null);
        setLastRefreshedAt(null);
        return;
      }
      setUsageServiceAvailable(true);
      const payload = await usageServiceApi.getUsage(usageEventsServiceBase, managementKey);
      if (requestIdRef.current !== requestId) return;
      setUsage(payload ?? null);
      setLastRefreshedAt(new Date());
    } catch (err) {
      if (requestIdRef.current !== requestId) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false);
      }
    }
  }, [loadUsageEvents, managementKey, usageEventsServiceBase]);

  useEffect(() => {
    if (paused) {
      return;
    }
    const pricesSnapshot = !availabilityChecking
      ? readSwrSnapshot<Record<string, ModelPrice>>(swrScopeKey, MODEL_PRICES_SWR_QUERY_KEY)
      : null;
    if (pricesSnapshot && !pricesSnapshot.isStale) {
      if (!modelPricesLoadedRef.current) {
        modelPricesLoadedRef.current = true;
        setModelPricesLoaded(true);
        confirmedModelPricesRef.current = pricesSnapshot.data;
        modelPricesRef.current = pricesSnapshot.data;
        setModelPricesState(pricesSnapshot.data);
      }
      setModelPricesLoading(false);
    } else {
      void loadModelPricesFromStorage({ silent: Boolean(pricesSnapshot) });
    }
    const aliasesSnapshot = !availabilityChecking
      ? readSwrSnapshot<ApiKeyAlias[]>(swrScopeKey, API_KEY_ALIASES_SWR_QUERY_KEY)
      : null;
    if (aliasesSnapshot && !aliasesSnapshot.isStale) {
      setApiKeyAliases(aliasesSnapshot.data);
      setApiKeyAliasesError(false);
      setApiKeyAliasesLoaded(true);
    } else {
      void loadApiKeyAliases();
    }
    void loadUsage();
  }, [
    apiBase,
    availabilityChecking,
    loadApiKeyAliases,
    loadModelPricesFromStorage,
    loadUsage,
    paused,
    swrScopeKey,
  ]);

  const setModelPrices = useCallback(
    async (prices: Record<string, ModelPrice>) => {
      // The callback may be captured by a previous connection. Never bump the
      // current generation or write to the gateway for a scope that is gone.
      if (modelPricesScopeRef.current !== modelPricesScopeKey) return;
      const requestScope = modelPricesScopeKey;
      const previousTail =
        priceSaveQueueRef.current?.scope === requestScope ? priceSaveQueueRef.current.tail : null;
      let release!: () => void;
      const currentTail = new Promise<void>((resolve) => {
        release = resolve;
      });
      priceSaveQueueRef.current = { scope: requestScope, tail: currentTail };
      try {
        if (previousTail) {
          await previousTail;
        }
        if (modelPricesScopeRef.current !== requestScope) return;
        const requestId = modelPricesRequestIdRef.current + 1;
        modelPricesRequestIdRef.current = requestId;
        const hasServiceBase = Boolean(modelPriceServiceBase);
        const isCurrentRequest = () =>
          modelPricesRequestIdRef.current === requestId &&
          modelPricesScopeRef.current === requestScope;
        if (!hasServiceBase) {
          modelPricesLoadedRef.current = true;
          setModelPricesLoaded(true);
          lastConfirmedPriceRequestIdRef.current = requestId;
          confirmedModelPricesRef.current = prices;
          modelPricesRef.current = prices;
          setModelPricesState(prices);
          clearModelPrices();
          saveModelPriceFallback(requestScope, prices);
          setModelPricesLoading(false);
          invalidatePriceCaches();
          if (!availabilityChecking) {
            writeSwrSnapshot(buildSwrScopeKey([requestScope]), MODEL_PRICES_SWR_QUERY_KEY, prices);
          }
          return;
        }
        if (isCurrentRequest()) {
          modelPricesRef.current = prices;
          setModelPricesState(prices);
        }
        try {
          const response = await saveModelPricesToApi(prices);
          if (modelPricesScopeRef.current !== requestScope) return;
          const savedPrices = response.prices ?? prices;
          if (requestId > lastConfirmedPriceRequestIdRef.current) {
            lastConfirmedPriceRequestIdRef.current = requestId;
            confirmedModelPricesRef.current = savedPrices;
          }
          if (!isCurrentRequest()) return;
          modelPricesLoadedRef.current = true;
          setModelPricesLoaded(true);
          modelPricesRef.current = savedPrices;
          setModelPricesState(savedPrices);
          clearModelPrices();
          clearModelPriceFallback(requestScope);
          invalidatePriceCaches();
          writeSwrSnapshot(
            buildSwrScopeKey([requestScope]),
            MODEL_PRICES_SWR_QUERY_KEY,
            savedPrices
          );
        } catch (err) {
          if (isCurrentRequest()) {
            const baseline = confirmedModelPricesRef.current;
            modelPricesRef.current = baseline;
            setModelPricesState(baseline);
          }
          throw err;
        } finally {
          if (isCurrentRequest()) setModelPricesLoading(false);
        }
      } finally {
        release();
        if (priceSaveQueueRef.current?.tail === currentTail) {
          priceSaveQueueRef.current = null;
        }
      }
    },
    [availabilityChecking, modelPriceServiceBase, modelPricesScopeKey, saveModelPricesToApi]
  );

  const syncModelPrices = useCallback(
    async (models?: string[], options?: ModelPriceSyncOptions) => {
      if (modelPricesScopeRef.current !== modelPricesScopeKey) return null;
      const requestId = modelPricesRequestIdRef.current + 1;
      modelPricesRequestIdRef.current = requestId;
      const requestScope = modelPricesScopeKey;
      const isCurrentRequest = () =>
        modelPricesRequestIdRef.current === requestId &&
        modelPricesScopeRef.current === requestScope;
      try {
        const response = await syncModelPricesFromApi(models, options);
        // A superseded sync must not hand its candidates to the caller: they
        // belong to the previous scope and would be saved to the current one.
        if (!isCurrentRequest()) return null;
        const syncedPrices = response.prices ?? {};
        modelPricesLoadedRef.current = true;
        setModelPricesLoaded(true);
        lastConfirmedPriceRequestIdRef.current = requestId;
        confirmedModelPricesRef.current = syncedPrices;
        modelPricesRef.current = syncedPrices;
        setModelPricesState(syncedPrices);
        clearModelPrices();
        clearModelPriceFallback(requestScope);
        invalidatePriceCaches();
        writeSwrSnapshot(
          buildSwrScopeKey([requestScope]),
          MODEL_PRICES_SWR_QUERY_KEY,
          syncedPrices
        );
        return response;
      } finally {
        if (isCurrentRequest()) setModelPricesLoading(false);
      }
    },
    [modelPricesScopeKey, syncModelPricesFromApi]
  );

  return {
    usage,
    loading,
    error,
    lastRefreshedAt,
    modelPrices,
    modelPricesLoaded,
    modelPricesLoading,
    modelPricesScopeKey,
    reloadModelPrices,
    apiKeyAliases,
    apiKeyAliasesLoaded,
    apiKeyAliasesError,
    usageServiceAvailable: managerServiceAvailable || usageServiceAvailable,
    setModelPrices,
    loadApiKeyAliases,
    syncModelPrices,
    exportUsage: exportUsageFromApi,
    importUsage: importUsageToApi,
    cancelUsageImport: cancelUsageImportOnApi,
    loadUsage,
  };
}
