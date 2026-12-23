import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RouteActivityContext } from '@/router/routeActivity';
import { clearSwrCache } from '@/services/cache/swrCache';
import { useAuthStore, useModelsStore } from '@/stores';
import { useUsageAnalytics } from './useUsageAnalytics';

const getAnalyticsMock = vi.fn();

vi.mock('@/services/api/usageService', () => ({
  monitoringAnalyticsApi: {
    getAnalytics: (...args: unknown[]) => getAnalyticsMock(...args),
  },
}));

vi.mock('@/hooks/useRequestMonitoringAvailability', () => ({
  useRequestMonitoringAvailability: () => ({
    available: true,
    checking: false,
    serviceBase: 'http://manager.local:8318',
    modelPricesAvailable: true,
    reason: '',
  }),
}));

vi.mock('@/features/monitoring/hooks/useUsageData', () => ({
  useUsageData: () => ({
    modelPrices: {},
    apiKeyAliases: [],
    apiKeyAliasesLoaded: true,
    apiKeyAliasesError: false,
    loadApiKeyAliases: vi.fn(async () => undefined),
  }),
}));

vi.mock('@/features/monitoring/hooks/useMonitoringMeta', () => ({
  useMonitoringMeta: () => ({
    meta: null,
    loadMeta: vi.fn(async () => undefined),
  }),
}));

function buildEmptyAnalyticsResponse() {
  return {
    meta: { generated_at: new Date().toISOString() },
    summary: {
      total_calls: 0,
      success_calls: 0,
      failure_calls: 0,
      total_tokens: 0,
      input_tokens: 0,
      output_tokens: 0,
      reasoning_tokens: 0,
      cached_tokens: 0,
      total_cost: 0,
      avg_duration_ms: 0,
    },
    timeline: [],
    facets: {
      accounts: [],
      providers: [],
      models: [],
      channels: [],
      api_keys: [],
      statuses: [],
    },
    breakdowns: {
      models: [],
      providers: [],
      accounts: [],
      channels: [],
      api_keys: [],
    },
  };
}

function Harness() {
  useUsageAnalytics();
  return null;
}

describe('useUsageAnalytics reactivation with real useMonitoringAnalytics', () => {
  const initialAuthState = useAuthStore.getState();
  const initialModelsState = useModelsStore.getState();
  let renderer: ReactTestRenderer | null = null;
  const storageMap = new Map<string, string>();

  beforeEach(() => {
    storageMap.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, String(value));
      },
      removeItem: (key: string) => {
        storageMap.delete(key);
      },
      clear: () => {
        storageMap.clear();
      },
      key: (index: number) => Array.from(storageMap.keys())[index] ?? null,
      get length() {
        return storageMap.size;
      },
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T10:00:00.000Z'));
    clearSwrCache();
    getAnalyticsMock.mockReset();
    getAnalyticsMock.mockResolvedValue(buildEmptyAnalyticsResponse());
    useAuthStore.setState({
      isAuthenticated: true,
      apiBase: 'https://api.example.com',
      managementKey: 'mgmt-key-1',
    });
    useModelsStore.setState({
      models: [],
      fetchModels: vi.fn(async () => []),
    });
  });

  afterEach(async () => {
    if (renderer) {
      await act(async () => {
        renderer?.unmount();
      });
      renderer = null;
    }
    useAuthStore.setState(initialAuthState);
    useModelsStore.setState(initialModelsState);
    clearSwrCache();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('sends the reactivated clock timestamps rather than stale pre-park timestamps', async () => {
    const t0 = Date.now();
    const renderTree = (active: boolean) => (
      <RouteActivityContext.Provider value={active}>
        <MemoryRouter initialEntries={['/usage-analytics?range=24h']}>
          <Harness />
        </MemoryRouter>
      </RouteActivityContext.Provider>
    );

    await act(async () => {
      renderer = create(renderTree(true));
      await Promise.resolve();
      await Promise.resolve();
    });

    const initialSummaryCalls = getAnalyticsMock.mock.calls
      .map((call) => call[2] as { to_ms?: number; now_ms?: number; include?: { summary?: boolean } })
      .filter((payload) => Boolean(payload?.include?.summary));
    expect(initialSummaryCalls.length).toBeGreaterThan(0);
    expect(initialSummaryCalls[initialSummaryCalls.length - 1]?.now_ms).toBe(t0);
    expect(initialSummaryCalls[initialSummaryCalls.length - 1]?.to_ms).toBe(t0);

    // Park the route, advance the clock, and clear mock history.
    await act(async () => {
      renderer?.update(renderTree(false));
      await Promise.resolve();
    });
    getAnalyticsMock.mockClear();

    const t1 = t0 + 60_000;
    vi.setSystemTime(t1);

    // Reactivating must send t1 (not stale t0) and never drop the t1 fetch.
    await act(async () => {
      renderer?.update(renderTree(true));
      await Promise.resolve();
      await Promise.resolve();
    });

    const reactivatedSummaryCalls = getAnalyticsMock.mock.calls
      .map((call) => call[2] as { to_ms?: number; now_ms?: number; include?: { summary?: boolean } })
      .filter((payload) => Boolean(payload?.include?.summary));
    expect(reactivatedSummaryCalls.length).toBeGreaterThan(0);
    for (const payload of reactivatedSummaryCalls) {
      expect(payload.now_ms).toBe(t1);
      expect(payload.to_ms).toBe(t1);
    }
  });
});
