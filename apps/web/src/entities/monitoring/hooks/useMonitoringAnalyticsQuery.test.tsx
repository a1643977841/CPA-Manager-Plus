import { useEffect, useMemo } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  useMonitoringAnalyticsQuery,
  type MonitoringAnalyticsQueryResult,
} from './useMonitoringAnalyticsQuery';

const connection = vi.hoisted(() => ({
  apiBase: 'http://cpa.local',
  managementKey: 'admin-key',
  serviceBase: 'http://manager.local',
  available: true,
  managerServiceAvailable: true,
  checking: false,
  reason: '' as '' | 'monitoring_disabled' | 'service_not_configured' | 'service_unavailable',
}));

vi.mock('@/hooks/useRequestMonitoringAvailability', () => ({
  useRequestMonitoringAvailability: () => ({
    checking: connection.checking,
    available: connection.available,
    managerServiceAvailable: connection.managerServiceAvailable,
    modelPricesAvailable: true,
    serviceBase: connection.serviceBase,
    reason: connection.reason,
  }),
}));

vi.mock('@/stores', () => ({
  useAuthStore: (selector: (state: { apiBase: string; managementKey: string }) => unknown) =>
    selector(connection),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

const createDeferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

interface TestResponse {
  id: string;
}

interface HarnessProps {
  dataScopeKey: string;
  enabled?: boolean;
  paused?: boolean;
  keepPreviousData?: boolean;
  securityScopeKey?: string;
  fetcher: (
    base: string,
    managementKey: string | undefined,
    request: { scope: string },
    signal?: AbortSignal
  ) => Promise<TestResponse>;
}

describe('useMonitoringAnalyticsQuery', () => {
  let renderer: ReactTestRenderer | null = null;
  let latest: MonitoringAnalyticsQueryResult<TestResponse> | null = null;

  afterEach(() => {
    renderer?.unmount();
    renderer = null;
    latest = null;
    connection.apiBase = 'http://cpa.local';
    connection.managementKey = 'admin-key';
    connection.serviceBase = 'http://manager.local';
    connection.available = true;
    connection.managerServiceAvailable = true;
    connection.checking = false;
    connection.reason = '';
  });

  function Harness({
    dataScopeKey,
    enabled = true,
    paused = false,
    keepPreviousData = false,
    securityScopeKey,
    fetcher,
  }: HarnessProps) {
    const request = useMemo(() => ({ scope: dataScopeKey }), [dataScopeKey]);
    const result = useMonitoringAnalyticsQuery<{ scope: string }, TestResponse>({
      request,
      dataScopeKey,
      fetcher,
      enabled,
      paused,
      keepPreviousData,
      securityScopeKey,
    });
    useEffect(() => {
      latest = result;
    });
    return null;
  }

  it('keeps prior data hidden on scope change when keepPreviousData is false', async () => {
    const deferreds: Array<Deferred<TestResponse>> = [];
    const fetcher = vi.fn(() => {
      const d = createDeferred<TestResponse>();
      deferreds.push(d);
      return d.promise;
    });

    await act(async () => {
      renderer = create(<Harness dataScopeKey="scope-a" fetcher={fetcher} />);
    });
    await act(async () => {
      deferreds[0].resolve({ id: 'a' });
      await flushPromises();
    });
    expect(latest?.data).toEqual({ id: 'a' });
    expect(latest?.dataStale).toBe(false);
    expect(latest?.isTransitioning).toBe(false);

    await act(async () => {
      renderer?.update(<Harness dataScopeKey="scope-b" fetcher={fetcher} />);
      await flushPromises();
    });
    expect(latest?.data).toBeNull();
    expect(latest?.dataStale).toBe(true);
    expect(latest?.isTransitioning).toBe(false);
  });

  it('retains previous data and sets dataStale/isTransitioning during transitions when keepPreviousData is true', async () => {
    const deferreds: Array<Deferred<TestResponse>> = [];
    const fetcher = vi.fn(() => {
      const d = createDeferred<TestResponse>();
      deferreds.push(d);
      return d.promise;
    });

    await act(async () => {
      renderer = create(
        <Harness
          dataScopeKey="range-today"
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
    });
    await act(async () => {
      deferreds[0].resolve({ id: 'today' });
      await flushPromises();
    });
    expect(latest?.data).toEqual({ id: 'today' });
    expect(latest?.dataStale).toBe(false);
    expect(latest?.isTransitioning).toBe(false);

    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="range-week"
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    expect(latest?.data).toEqual({ id: 'today' });
    expect(latest?.dataStale).toBe(true);
    expect(latest?.loading).toBe(true);
    expect(latest?.isTransitioning).toBe(true);

    await act(async () => {
      deferreds[1].resolve({ id: 'week' });
      await flushPromises();
    });
    expect(latest?.data).toEqual({ id: 'week' });
    expect(latest?.dataStale).toBe(false);
    expect(latest?.loading).toBe(false);
    expect(latest?.isTransitioning).toBe(false);
  });

  it('keeps cached data warm while paused, aborts in-flight requests, and skips redundant fetches on resume', async () => {
    const deferreds: Array<Deferred<TestResponse>> = [];
    const signals: Array<AbortSignal | undefined> = [];
    const fetcher = vi.fn((_b, _k, _req, signal?: AbortSignal) => {
      signals.push(signal);
      const d = createDeferred<TestResponse>();
      deferreds.push(d);
      return d.promise;
    });

    await act(async () => {
      renderer = create(
        <Harness
          dataScopeKey="scope-a"
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
    });
    await act(async () => {
      deferreds[0].resolve({ id: 'a' });
      await flushPromises();
    });
    const refreshedAt = latest?.lastRefreshedAt;
    expect(latest?.data).toEqual({ id: 'a' });
    expect(refreshedAt).toBeInstanceOf(Date);

    // Pause without changing scope: keeps cached data and does not refetch on resume.
    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="scope-a"
          paused
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    expect(latest?.data).toEqual({ id: 'a' });
    expect(latest?.lastRefreshedAt).toBe(refreshedAt);
    expect(fetcher).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="scope-a"
          paused={false}
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(latest?.data).toEqual({ id: 'a' });

    // Start a new request, then pause mid-flight: aborts in-flight and preserves prior data.
    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="scope-b"
          paused={false}
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(signals[1]?.aborted).toBe(false);

    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="scope-b"
          paused
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    expect(signals[1]?.aborted).toBe(true);
    expect(latest?.data).toEqual({ id: 'a' });
    expect(latest?.loading).toBe(false);

    // Scope changes while paused do not trigger fetch until resumed.
    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="scope-c"
          paused
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(latest?.data).toEqual({ id: 'a' });

    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="scope-c"
          paused={false}
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(latest?.isTransitioning).toBe(true);

    await act(async () => {
      deferreds[2].resolve({ id: 'c' });
      await flushPromises();
    });
    expect(latest?.data).toEqual({ id: 'c' });
    expect(latest?.isTransitioning).toBe(false);
  });

  it('clears cached data immediately on securityScopeKey change (even paused) and discards late replies', async () => {
    const deferreds: Array<Deferred<TestResponse>> = [];
    const signals: Array<AbortSignal | undefined> = [];
    const fetcher = vi.fn((_b, _k, _req, signal?: AbortSignal) => {
      signals.push(signal);
      const d = createDeferred<TestResponse>();
      deferreds.push(d);
      return d.promise;
    });

    await act(async () => {
      renderer = create(
        <Harness
          dataScopeKey="scope-shared"
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
    });
    await act(async () => {
      deferreds[0].resolve({ id: 'secret-a' });
      await flushPromises();
    });
    expect(latest?.data).toEqual({ id: 'secret-a' });

    // Start refresh for tenant-a, then switch security scope while paused.
    let pending!: Promise<void>;
    await act(async () => {
      pending = latest!.refresh({ force: true });
    });
    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="scope-shared"
          paused
          keepPreviousData
          securityScopeKey="tenant-b"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    expect(signals[1]?.aborted).toBe(true);
    expect(latest?.data).toBeNull();
    expect(latest?.lastRefreshedAt).toBeNull();

    // Late reply from tenant-a must never appear under tenant-b.
    await act(async () => {
      deferreds[1].resolve({ id: 'late-secret-a' });
      await pending;
      await flushPromises();
    });
    expect(latest?.data).toBeNull();

    // Unpause for tenant-b fetches fresh data cleanly.
    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="scope-shared"
          paused={false}
          keepPreviousData
          securityScopeKey="tenant-b"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    await act(async () => {
      deferreds[2].resolve({ id: 'tenant-b-data' });
      await flushPromises();
    });
    expect(latest?.data).toEqual({ id: 'tenant-b-data' });
  });

  it('clears cached data immediately when disabled even when keepPreviousData and paused are true', async () => {
    const deferreds: Array<Deferred<TestResponse>> = [];
    const fetcher = vi.fn(() => {
      const d = createDeferred<TestResponse>();
      deferreds.push(d);
      return d.promise;
    });

    await act(async () => {
      renderer = create(
        <Harness
          dataScopeKey="scope-a"
          enabled
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
    });
    await act(async () => {
      deferreds[0].resolve({ id: 'a' });
      await flushPromises();
    });
    expect(latest?.data).toEqual({ id: 'a' });

    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="scope-a"
          enabled={false}
          paused
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    expect(latest?.data).toBeNull();
    expect(latest?.dataStale).toBe(false);
    expect(latest?.isTransitioning).toBe(false);
  });

  it('clears transient error when returning to a previously cached scope', async () => {
    const deferreds: Array<Deferred<TestResponse>> = [];
    const fetcher = vi.fn(() => {
      const d = createDeferred<TestResponse>();
      deferreds.push(d);
      return d.promise;
    });

    await act(async () => {
      renderer = create(
        <Harness
          dataScopeKey="scope-a"
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
    });
    await act(async () => {
      deferreds[0].resolve({ id: 'a' });
      await flushPromises();
    });
    expect(latest?.data).toEqual({ id: 'a' });
    expect(latest?.error).toBe('');

    // Switch to scope-b and fail
    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="scope-b"
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    await act(async () => {
      deferreds[1].reject(new Error('500 failed'));
      await flushPromises();
    });
    expect(latest?.error).toBe('500 failed');
    expect(latest?.data).toEqual({ id: 'a' });

    // Returning to cached scope-a must clear stale error without refetching
    await act(async () => {
      renderer?.update(
        <Harness
          dataScopeKey="scope-a"
          keepPreviousData
          securityScopeKey="tenant-a"
          fetcher={fetcher}
        />
      );
      await flushPromises();
    });
    expect(latest?.error).toBe('');
    expect(latest?.data).toEqual({ id: 'a' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
