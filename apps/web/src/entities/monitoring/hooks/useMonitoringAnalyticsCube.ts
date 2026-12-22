import { useMemo } from 'react';
import {
  monitoringAnalyticsApi,
  type AnalyticsCubeGranularity,
  type AnalyticsCubeRequest,
  type AnalyticsCubeResponse,
  type MonitoringAnalyticsFilters,
} from '@/services/api/usageService';
import {
  useMonitoringAnalyticsQuery,
  type MonitoringAnalyticsQueryResult,
} from './useMonitoringAnalyticsQuery';

export interface UseMonitoringAnalyticsCubeParams {
  fromMs?: number | null;
  toMs?: number | null;
  timezone?: string;
  granularity?: AnalyticsCubeGranularity;
  includeComparison?: boolean;
  filters?: MonitoringAnalyticsFilters;
  dataScopeKey?: string;
  enabled?: boolean;
  allowWhenDisabled?: boolean;
}

export type UseMonitoringAnalyticsCubeReturn =
  MonitoringAnalyticsQueryResult<AnalyticsCubeResponse>;

const isFiniteTimestamp = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export function useMonitoringAnalyticsCube({
  fromMs,
  toMs,
  timezone,
  granularity = 'auto',
  includeComparison = true,
  filters,
  dataScopeKey,
  enabled = true,
  allowWhenDisabled = false,
}: UseMonitoringAnalyticsCubeParams): UseMonitoringAnalyticsCubeReturn {
  const filtersKey = useMemo(() => JSON.stringify(filters ?? {}), [filters]);

  const request = useMemo<AnalyticsCubeRequest | null>(() => {
    if (!enabled || !isFiniteTimestamp(fromMs) || !isFiniteTimestamp(toMs) || fromMs <= 0 || fromMs >= toMs) {
      return null;
    }
    const parsedFilters = JSON.parse(filtersKey) as MonitoringAnalyticsFilters;
    const payload: AnalyticsCubeRequest = {
      from_ms: fromMs,
      to_ms: toMs,
      granularity,
      include_comparison: includeComparison,
    };
    if (timezone) {
      payload.timezone = timezone;
    }
    if (Object.keys(parsedFilters).length > 0) {
      payload.filters = parsedFilters;
    }
    return payload;
  }, [enabled, filtersKey, fromMs, granularity, includeComparison, timezone, toMs]);

  const resolvedScopeKey = useMemo(
    () => dataScopeKey || (request ? JSON.stringify(request) : ''),
    [dataScopeKey, request]
  );

  return useMonitoringAnalyticsQuery<AnalyticsCubeRequest, AnalyticsCubeResponse>({
    request,
    dataScopeKey: resolvedScopeKey,
    fetcher: monitoringAnalyticsApi.getAnalyticsCube,
    enabled,
    allowWhenDisabled,
  });
}
