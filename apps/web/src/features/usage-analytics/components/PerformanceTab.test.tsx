import { act } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EChartsView } from '@/components/charts/EChartsView';
import type { AnalyticsTelemetryResponse } from '@/services/api/usageService';
import { buildSourceInfoMap } from '@/utils/sourceResolver';
import type { UseUsageAnalyticsReturn } from '../hooks/useUsageAnalytics';
import { USAGE_ANALYTICS_DEFAULT_FILTERS } from '../model/filters';
import { PerformanceTab } from './PerformanceTab';

const { mockNavigate } = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, options?: Record<string, unknown>) => {
      if (!options) return key;
      return `${key} ${Object.entries(options)
        .map(([name, rep]) => `${name}=${String(rep)}`)
        .join(' ')}`;
    },
  }),
}));

vi.mock('@/components/charts/EChartsView', () => ({
  EChartsView: (props: Record<string, unknown>) => <div data-testid="mock-echarts" {...props} />,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE_MS = Date.UTC(2026, 6, 1, 10, 0, 0);
const HOUR_MS = 60 * 60 * 1000;

const getText = (node: ReactTestInstance): string =>
  node.children
    .map((child) => {
      if (typeof child === 'string' || typeof child === 'number') return String(child);
      return getText(child);
    })
    .join('');

const createTelemetryResponse = (
  overrides: Partial<AnalyticsTelemetryResponse> = {}
): AnalyticsTelemetryResponse => ({
  generated_at_ms: BASE_MS + 2 * HOUR_MS,
  tps_mode: 'exclude_ttft',
  dimension: 'model',
  window: {
    from_ms: BASE_MS,
    to_ms: BASE_MS + 2 * HOUR_MS,
    timezone: 'UTC',
    requested_granularity: 'hour',
    granularity: 'hour',
    coarsened: false,
  },
  coverage: {
    fact_requests: 500,
    retained_requests: 320,
    retention_start_ms: BASE_MS - 24 * HOUR_MS,
    is_truncated_by_retention: true,
    missing_response_model_calls: 14,
  },
  summary: {
    total_calls: 100,
    failed_calls: 8,
    success_rate: 92.5,
    latency: { samples: 100, sampled: true, avg: 610, p50: 420, p95: 1350 },
    ttft: { samples: 85, sampled: false, avg: 180, p50: 145, p95: 380 },
    tps: { samples: 80, sampled: false, avg: 48.2, p50: 46.4, p95: 72.1 },
  },
  buckets: [
    {
      bucket_ms: BASE_MS,
      calls: 60,
      failed_calls: 5,
      latency_p50_ms: 400,
      latency_p95_ms: 1200,
      ttft_p50_ms: 140,
      ttft_p95_ms: 340,
      tps_p50: 45.0,
      tps_p95: 70.0,
      rate_limit_429: 2,
      upstream_5xx: 1,
      stream_truncated: 1,
      force_cooldown: 1,
      other_failed: 0,
    },
    {
      bucket_ms: BASE_MS + HOUR_MS,
      calls: 40,
      failed_calls: 3,
      latency_p50_ms: null,
      latency_p95_ms: null,
      ttft_p50_ms: null,
      ttft_p95_ms: null,
      tps_p50: null,
      tps_p95: null,
      rate_limit_429: 0,
      upstream_5xx: 2,
      stream_truncated: 0,
      force_cooldown: 0,
      other_failed: 1,
    },
  ],
  by_dimension: [
    {
      key: 'gpt-4o',
      calls: 70,
      failed_calls: 4,
      success_rate: 94.3,
      latency: { samples: 70, sampled: false, avg: 380, p50: 360, p95: 900 },
      ttft: { samples: 65, sampled: false, avg: 140, p50: 130, p95: 290 },
      tps: { samples: 0, sampled: false, avg: null, p50: null, p95: null },
    },
  ],
  model_provider_matrix: [
    {
      key: 'gpt-4o',
      secondary_key: 'codex',
      calls: 70,
      failed_calls: 4,
      success_rate: 94.3,
      latency: { samples: 70, sampled: false, avg: 380, p50: 360, p95: 900 },
      ttft: { samples: 65, sampled: false, avg: 140, p50: 130, p95: 290 },
      tps: { samples: 60, sampled: false, avg: 50, p50: 48.0, p95: 75.0 },
    },
    {
      key: 'claude-3-7',
      secondary_key: 'anthropic',
      calls: 30,
      failed_calls: 4,
      success_rate: 86.7,
      latency: { samples: 0, sampled: false, avg: null, p50: null, p95: null },
      ttft: { samples: 0, sampled: false, avg: null, p50: null, p95: null },
      tps: { samples: 0, sampled: false, avg: null, p50: null, p95: null },
    },
  ],
  scatter: [
    {
      timestamp_ms: BASE_MS + 1000,
      ttft_ms: 120,
      latency_ms: 480,
      tps: 52.3,
      model: 'gpt-4o<script>xss</script>',
      provider: 'codex&co',
      failed: false,
    },
    {
      timestamp_ms: BASE_MS + 2000,
      ttft_ms: 350,
      latency_ms: 1400,
      tps: null,
      model: 'claude-3-7',
      provider: 'anthropic',
      failed: true,
    },
  ],
  movers: {
    baseline_mode: 'robust',
    risers: [
      {
        key: 'gpt-4o',
        dimension: 'model',
        current_calls: 70,
        previous_calls: 25,
        baseline_calls: 20,
        delta_calls: 50,
        delta_pct: 250,
        z_score: 3.4,
        direction: 'riser',
        kind: 'normal',
      },
      {
        key: 'o3-mini',
        dimension: 'model',
        current_calls: 15,
        previous_calls: 0,
        baseline_calls: 0,
        delta_calls: 15,
        delta_pct: null,
        z_score: 2.1,
        direction: 'riser',
        kind: 'new',
      },
    ],
    fallers: [
      {
        key: 'legacy-model',
        dimension: 'model',
        current_calls: 0,
        previous_calls: 30,
        baseline_calls: 30,
        delta_calls: -30,
        delta_pct: -100,
        z_score: -3.8,
        direction: 'faller',
        kind: 'silent',
      },
    ],
  },
  failure_groups: [
    {
      model: 'gpt-4o',
      provider: 'codex',
      credential: 'auth-idx-1',
      calls: 5,
      share_pct: 62.5,
      latest_timestamp_ms: BASE_MS + HOUR_MS,
      status_code_counts: { '429': 5 },
      fail_code_counts: { rate_limited: 5 },
      sample_summary: 'Upstream quota exhausted',
    },
    {
      model: 'claude-3-7',
      provider: 'anthropic',
      credential: '-',
      calls: 3,
      share_pct: 37.5,
      latest_timestamp_ms: BASE_MS + HOUR_MS,
      status_code_counts: { '502': 2, '504': 1 },
      fail_code_counts: { bad_gateway: 2, timeout: 1 },
      sample_summary: 'Gateway timeout',
    },
  ],
  substitution_pairs: [
    {
      requested_model: 'gpt-4o-latest',
      response_model: 'gpt-4o-2025-11',
      resolved_model: 'gpt-4o-2025-11',
      calls: 42,
      share_pct: 60.0,
      matches_resolved: true,
    },
    {
      requested_model: 'sonnet-fast',
      response_model: 'haiku-fallback',
      resolved_model: 'sonnet-4',
      calls: 8,
      share_pct: 11.4,
      matches_resolved: false,
    },
  ],
  ...overrides,
});

const createMockUsage = (
  telemetry: AnalyticsTelemetryResponse | null,
  overrides: Partial<UseUsageAnalyticsReturn> = {}
): UseUsageAnalyticsReturn => {
  const base = {
    activeTab: 'performance' as const,
    setActiveTab: vi.fn(),
    focusHint: null,
    clearFocusHint: vi.fn(),
    filters: { ...USAGE_ANALYTICS_DEFAULT_FILTERS },
    setFilters: vi.fn(),
    resetFilters: vi.fn(),
    clearFilter: vi.fn(),
    toggleFilterDimension: vi.fn(),
    metric: 'cost' as const,
    effectiveMetric: 'cost' as const,
    setMetric: vi.fn(),
    groupBy: 'total' as const,
    setGroupBy: vi.fn(),
    compare: false,
    setCompare: vi.fn(),
    anatomyScope: 'all' as const,
    setAnatomyScope: vi.fn(),
    keyComparisonView: 'table' as const,
    setKeyComparisonView: vi.fn(),
    heatmapMetric: 'requestCount' as const,
    setHeatmapMetric: vi.fn(),
    heatmapScaleMode: 'absolute' as const,
    setHeatmapScaleMode: vi.fn(),
    advancedOpen: false,
    setAdvancedOpen: vi.fn(),
    tpsMode: 'exclude_ttft' as const,
    setTpsMode: vi.fn(),
    perfDimension: 'model' as const,
    setPerfDimension: vi.fn(),
    perfView: 'tps' as const,
    setPerfView: vi.fn(),
    bounds: { fromMs: BASE_MS, toMs: BASE_MS + 2 * HOUR_MS },
    resolvedGranularity: 'hour' as const,
    browserTimeZone: 'UTC',
    loading: false,
    clientsLoading: false,
    telemetryLoading: false,
    error: '',
    clientsError: '',
    telemetryError: '',
    enabled: true,
    unavailableReason: '',
    lastRefreshedAt: null,
    refresh: vi.fn(),
    apiKeyDisplayMap: new Map(),
    credentialDisplayContext: {
      authMetaMap: new Map([
        [
          'auth-idx-1',
          {
            authIndex: 'auth-idx-1',
            label: 'Codex Primary',
            provider: 'codex',
            account: 'acct-1',
            status: 'active',
            disabled: false,
            unavailable: false,
            runtimeOnly: false,
            planType: 'pro',
            updatedAt: '2026-07-01T00:00:00Z',
          },
        ],
      ]),
      authFileMap: new Map([
        ['auth-idx-1', { name: 'codex-primary.json', type: 'codex' }],
      ]),
      sourceInfoMap: buildSourceInfoMap({}),
      channelByAuthIndex: new Map(),
    },
    authFiles: ['codex-primary.json'],
    coverage: null,
    pricingUnavailable: false,
    comparisonPricingUnavailable: false,
    isCubeFiltered: false,
    isCubeDimensionFiltered: false,
    cube: null,
    cubeSource: 'cube' as const,
    cubeCoarsened: false,
    cubeResolvedGranularity: 'hour' as const,
    cubeFirstStoredMs: null,
    filteredCubeRows: [],
    headlineMetrics: {
      calls: 100,
      failedCalls: 8,
      successRate: 0.925,
      totalTokens: 0,
      totalCostUsd: 0,
      pricedCalls: 0,
      pricedRatio: 0,
      avgLatencyMs: 610,
      avgTtftMs: 180,
      streamTps: 46.4,
      tpsSamples: 80,
      streamCalls: 80,
      pricingUnavailable: false,
      partialPricing: false,
      historicalBandingPartial: false,
      deltas: { calls: null, tokens: null, cost: null, latency: null },
      baselineMode: 'unavailable' as const,
      baselineCalls: null,
      baselineTokens: null,
      baselineCostUsd: null,
      baselineLatencyMs: null,
    },
    tokenAnatomy: {
      uncachedInput: 0,
      cacheRead: 0,
      cacheWrite: 0,
      regularOutput: 0,
      reasoningOutput: 0,
      totalWithCache: 0,
      netTokens: 0,
      cacheHitRate: 0,
      reasoningShare: 0,
      segments: [],
    },
    trendSeries: {
      buckets: [],
      bucketLabels: [],
      granularity: 'hour' as const,
      metric: 'cost' as const,
      groupBy: 'total' as const,
      series: [],
      comparisonValues: null,
    },
    latencyTrendSeries: {
      buckets: [],
      bucketLabels: [],
      granularity: 'hour' as const,
      metric: 'latency' as const,
      groupBy: 'total' as const,
      series: [],
      comparisonValues: null,
    },
    rankings: { hasPricedCalls: false, models: [], providers: [], apiKeys: [], credentials: [] },
    keyModelComposition: { keys: [], models: [], cells: {}, series: [] },
    sankeyFlow: { nodes: [], links: [], totalValue: 0, flowMetric: 'calls' as const },
    facetOptions: { models: [], providers: [], apiKeys: [], credentials: [] },
    clientsData: null,
    telemetryData: telemetry,
    summary: {
      requestCount: 100,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      estimatedCost: 0,
      averageCostPerCall: 0,
      successRate: 0.925,
      failureCount: 8,
      averageLatencyMs: 610,
      p95LatencyMs: 1350,
      p95TtftMs: 380,
      rpm30m: 0,
      tpm30m: 0,
    },
    heatmap: [],
    heatmapFirstStoredMs: null,
    heatmapRangeContext: null,
    heatmapDateOptions: [],
    selectedHeatmapDateKey: 'all',
    selectHeatmapDate: vi.fn(),
    heatmapDateLoading: false,
    heatmapDateLoaded: true,
    heatmapDateError: '',
    heatmapDateCoverage: null,
    heatmapDetailPricingUnavailable: false,
    selectedHeatmapCell: null,
    selectHeatmapCell: vi.fn(),
    heatmapDetail: null,
    ...overrides,
  };
  return base as unknown as UseUsageAnalyticsReturn;
};

describe('PerformanceTab phase-3 telemetry workspace', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
  });

  it('renders retention/sampling banner, KPI cards with em-dash on zero samples, and exact success_rate %', () => {
    const telemetry = createTelemetryResponse({
      summary: {
        total_calls: 100,
        failed_calls: 8,
        success_rate: 92.5,
        latency: { samples: 100, sampled: true, avg: 610, p50: 420, p95: 1350 },
        ttft: { samples: 85, sampled: false, avg: 180, p50: 145, p95: 380 },
        tps: { samples: 0, sampled: false, avg: null, p50: null, p95: null },
      },
    });
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<PerformanceTab usage={createMockUsage(telemetry)} />);
    });

    const banner = renderer.root.findByProps({ 'data-testid': 'telemetry-coverage-banner' });
    expect(getText(banner)).toContain('usage_analytics.telemetry_sampled_badge');
    expect(getText(banner)).toContain('320');
    expect(getText(banner)).toContain('500');
    expect(getText(banner)).toContain('14');

    const kpiGrid = renderer.root.findByProps({ 'data-testid': 'telemetry-kpi-grid' });
    const kpiText = getText(kpiGrid);
    expect(kpiText).toContain('92.5%');
    expect(kpiText).not.toContain('9250');
    expect(kpiText).toContain('145ms');
    expect(kpiText).toContain('420ms');
    expect(kpiText).toContain('—');
    expect(kpiText).not.toContain('0.0 tok/s');
  });

  it('breaks null line gaps with connectNulls=false and escapes scatter tooltip XSS', () => {
    const telemetry = createTelemetryResponse();
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<PerformanceTab usage={createMockUsage(telemetry, { perfView: 'tps' })} />);
    });

    const lineChart = renderer.root
      .findByProps({ 'data-testid': 'performance-chart-tps' })
      .findByType(EChartsView);
    expect(lineChart.props.option.series[0].connectNulls).toBe(false);
    expect(lineChart.props.option.series[0].data).toEqual([45.0, null]);
    expect(lineChart.props.option.series[1].data).toEqual([70.0, null]);

    act(() => {
      renderer.update(
        <PerformanceTab usage={createMockUsage(telemetry, { perfView: 'scatter' })} />
      );
    });

    const scatterChart = renderer.root
      .findByProps({ 'data-testid': 'performance-chart-scatter' })
      .findByType(EChartsView);
    const scatterFormatter = scatterChart.props.option.tooltip.formatter as (raw: unknown) => string;
    const htmlSuccess = scatterFormatter({
      data: { value: [120, 480], point: telemetry.scatter[0] },
    });
    expect(htmlSuccess).toContain('gpt-4o&lt;script&gt;xss&lt;/script&gt;');
    expect(htmlSuccess).not.toContain('<script>');
    expect(htmlSuccess).toContain('codex&amp;co');
    expect(htmlSuccess).toContain('52.3 tok/s');

    const htmlFailed = scatterFormatter({
      data: { value: [350, 1400], point: telemetry.scatter[1] },
    });
    expect(htmlFailed).toContain('—');
  });

  it('switches matrix/dimension table, toggles stability lanes, renders z-score movers, and guards monitoring drilldowns', () => {
    const telemetry = createTelemetryResponse();
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<PerformanceTab usage={createMockUsage(telemetry)} />);
    });

    // Movers: z-score rendered, no percentage confidence, new/silent badges shown
    const moversPanel = renderer.root.findByProps({ 'data-testid': 'telemetry-movers-panel' });
    expect(getText(moversPanel)).toContain('z = +3.4');
    expect(getText(moversPanel)).toContain('z = -3.8');
    expect(getText(moversPanel)).toContain('usage_analytics.telemetry_mover_new');
    expect(getText(moversPanel)).toContain('usage_analytics.telemetry_mover_silent');

    // Stability lane toggle chip removes that series from the chart
    const lanesChartBefore = renderer.root
      .findByProps({ 'data-testid': 'stability-lanes-chart' })
      .findByType(EChartsView);
    expect(lanesChartBefore.props.option.series).toHaveLength(5);

    const chip429 = renderer.root.findByProps({ 'data-testid': 'stability-lane-chip-rate_limit_429' });
    act(() => {
      chip429.props.onClick();
    });
    const lanesChartAfter = renderer.root
      .findByProps({ 'data-testid': 'stability-lanes-chart' })
      .findByType(EChartsView);
    expect(lanesChartAfter.props.option.series).toHaveLength(4);

    // Failure group 0 has single fail_code -> drills with status=failed, model, provider, auth_file, fail_code
    const fg0Btn = renderer.root.findByProps({ 'data-testid': 'failure-group-drill-0' });
    act(() => {
      fg0Btn.props.onClick();
    });
    expect(mockNavigate).toHaveBeenLastCalledWith(
      expect.stringContaining('status=failed')
    );
    const fg0Url = mockNavigate.mock.calls[mockNavigate.mock.calls.length - 1]?.[0] as string;
    const fg0Params = new URLSearchParams(fg0Url.split('?')[1]);
    expect(fg0Params.get('model')).toBe('gpt-4o');
    expect(fg0Params.get('provider')).toBe('codex');
    expect(fg0Params.get('auth_file')).toBe('codex-primary.json');
    expect(fg0Params.get('fail_code')).toBe('rate_limited');

    // Failure group 1 has two fail_codes -> fail_code omitted
    const fg1Btn = renderer.root.findByProps({ 'data-testid': 'failure-group-drill-1' });
    act(() => {
      fg1Btn.props.onClick();
    });
    const fg1Url = mockNavigate.mock.calls[mockNavigate.mock.calls.length - 1]?.[0] as string;
    const fg1Params = new URLSearchParams(fg1Url.split('?')[1]);
    expect(fg1Params.get('status')).toBe('failed');
    expect(fg1Params.has('fail_code')).toBe(false);

    // Substitution pairs badge + drilldown
    const subPanel = renderer.root.findByProps({ 'data-testid': 'substitution-pairs-panel' });
    expect(getText(subPanel)).toContain('usage_analytics.telemetry_substitution_expected_alias');
    expect(getText(subPanel)).toContain('usage_analytics.telemetry_substitution_mismatch');
    const subBtn = renderer.root.findByProps({ 'data-testid': 'substitution-pair-drill-1' });
    act(() => {
      subBtn.props.onClick();
    });
    const subUrl = mockNavigate.mock.calls[mockNavigate.mock.calls.length - 1]?.[0] as string;
    expect(new URLSearchParams(subUrl.split('?')[1]).get('model')).toBe('sonnet-fast');

    // Matrix row click triggers monitoring drilldown with model + provider
    const matrixBtn = renderer.root.findByProps({ 'data-testid': 'matrix-drill-btn-0' });
    act(() => {
      matrixBtn.props.onClick({ stopPropagation: () => {} });
    });
    const matrixUrl = mockNavigate.mock.calls[mockNavigate.mock.calls.length - 1]?.[0] as string;
    const matrixParams = new URLSearchParams(matrixUrl.split('?')[1]);
    expect(matrixParams.get('model')).toBe('gpt-4o');
    expect(matrixParams.get('provider')).toBe('codex');

    // Sentinel blocked disables all monitoring drilldowns
    act(() => {
      renderer.update(
        <PerformanceTab
          usage={createMockUsage(telemetry, {
            filters: {
              ...USAGE_ANALYTICS_DEFAULT_FILTERS,
              apiKeyHash: '__no_matching_api_key_id__',
            },
          })}
        />
      );
    });
    expect(renderer.root.findByProps({ 'data-testid': 'matrix-drill-btn-0' }).props.disabled).toBe(true);
    expect(renderer.root.findByProps({ 'data-testid': 'failure-group-drill-0' }).props.disabled).toBe(true);
    expect(renderer.root.findByProps({ 'data-testid': 'substitution-pair-drill-0' }).props.disabled).toBe(true);

    // Sentinel in apiKeyHashes array (with apiKeyHash='all') also disables all monitoring drilldowns
    act(() => {
      renderer.update(
        <PerformanceTab
          usage={createMockUsage(telemetry, {
            filters: {
              ...USAGE_ANALYTICS_DEFAULT_FILTERS,
              apiKeyHash: 'all',
              apiKeyHashes: ['__no_matching_api_key_id__'],
            },
          })}
        />
      );
    });
    expect(renderer.root.findByProps({ 'data-testid': 'matrix-drill-btn-0' }).props.disabled).toBe(true);
    expect(renderer.root.findByProps({ 'data-testid': 'failure-group-drill-0' }).props.disabled).toBe(true);
    expect(renderer.root.findByProps({ 'data-testid': 'substitution-pair-drill-0' }).props.disabled).toBe(true);
  });

  it('renders honest empty state when movers baseline_mode is unavailable', () => {
    const telemetry = createTelemetryResponse({
      movers: { baseline_mode: 'unavailable', risers: [], fallers: [] },
    });
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<PerformanceTab usage={createMockUsage(telemetry)} />);
    });

    expect(
      renderer.root.findByProps({ 'data-testid': 'movers-baseline-unavailable' })
    ).toBeDefined();
    expect(getText(renderer.root)).toContain(
      'usage_analytics.telemetry_movers_baseline_unavailable_title'
    );
  });
});
