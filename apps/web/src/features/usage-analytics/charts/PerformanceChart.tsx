import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ComposeOption } from 'echarts/core';
import type { LineSeriesOption, ScatterSeriesOption } from 'echarts/charts';
import type {
  GridComponentOption,
  LegendComponentOption,
  TooltipComponentOption,
} from 'echarts/components';
import { EChartsView } from '@/components/charts/EChartsView';
import { EmptyState } from '@/components/ui/EmptyState';
import { SegmentedTabs, type SegmentedTabItem } from '@/components/ui/SegmentedTabs';
import type {
  AnalyticsTelemetryBucket,
  AnalyticsTelemetryDimension,
  AnalyticsTelemetryScatterPoint,
  AnalyticsTpsMode,
} from '@/services/api/usageService';
import { useThemeStore } from '@/stores';
import { getDataPalette } from '@/utils/dataPalette';
import { formatCompactNumber, formatDurationMs, UNAVAILABLE_COST_DISPLAY } from '@/utils/usage';
import { formatLocalBucketLabel } from '../model/filters';
import type { UsageAnalyticsResolvedGranularity, UsagePerformanceView } from '../model/types';
import {
  escapeHtml,
  getTooltipOption,
  tooltipHtml,
  tooltipRowHtml,
  useUsageChartTheme,
} from './chartTheme';
import styles from '../UsageAnalyticsPage.module.scss';

type PerformanceChartOption = ComposeOption<
  | LineSeriesOption
  | ScatterSeriesOption
  | GridComponentOption
  | TooltipComponentOption
  | LegendComponentOption
>;

interface ScatterDatum {
  value: [number, number];
  point: AnalyticsTelemetryScatterPoint;
}

export interface PerformanceChartProps {
  buckets: AnalyticsTelemetryBucket[];
  scatter: AnalyticsTelemetryScatterPoint[];
  granularity: UsageAnalyticsResolvedGranularity;
  view: UsagePerformanceView;
  onViewChange: (view: UsagePerformanceView) => void;
  tpsMode: AnalyticsTpsMode;
  onTpsModeChange: (mode: AnalyticsTpsMode) => void;
  dimension: AnalyticsTelemetryDimension;
  onDimensionChange: (dimension: AnalyticsTelemetryDimension) => void;
  loading?: boolean;
}

const readScatterPoint = (raw: unknown): AnalyticsTelemetryScatterPoint | null => {
  if (!raw || typeof raw !== 'object' || !('data' in raw)) return null;
  const data = raw.data;
  if (!data || typeof data !== 'object' || !('point' in data)) return null;
  const pt = data.point;
  if (!pt || typeof pt !== 'object' || !('ttft_ms' in pt) || !('latency_ms' in pt)) return null;
  return pt as AnalyticsTelemetryScatterPoint;
};

const readAxisDatum = (
  raw: unknown
): { axisValueLabel?: string; dataIndex?: number; seriesName?: string; value?: number | null } => {
  if (!raw || typeof raw !== 'object') return {};
  return {
    axisValueLabel:
      'axisValueLabel' in raw && typeof raw.axisValueLabel === 'string'
        ? raw.axisValueLabel
        : undefined,
    dataIndex:
      'dataIndex' in raw && typeof raw.dataIndex === 'number' ? raw.dataIndex : undefined,
    seriesName:
      'seriesName' in raw && typeof raw.seriesName === 'string' ? raw.seriesName : undefined,
    value: 'value' in raw && typeof raw.value === 'number' ? raw.value : null,
  };
};

export function PerformanceChart({
  buckets,
  scatter,
  granularity,
  view,
  onViewChange,
  tpsMode,
  onTpsModeChange,
  dimension,
  onDimensionChange,
  loading = false,
}: PerformanceChartProps) {
  const { t } = useTranslation();
  const chartTheme = useUsageChartTheme();
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const palette = getDataPalette(resolvedTheme);

  const viewTabs = useMemo<SegmentedTabItem<UsagePerformanceView>[]>(
    () => [
      { id: 'tps', label: t('usage_analytics.telemetry_view_tps') },
      { id: 'ttft', label: t('usage_analytics.telemetry_view_ttft') },
      { id: 'latency', label: t('usage_analytics.telemetry_view_latency') },
      { id: 'scatter', label: t('usage_analytics.telemetry_view_scatter') },
    ],
    [t]
  );

  const tpsModeTabs = useMemo<SegmentedTabItem<AnalyticsTpsMode>[]>(
    () => [
      { id: 'exclude_ttft', label: t('usage_analytics.telemetry_tps_exclude_ttft') },
      { id: 'include_ttft', label: t('usage_analytics.telemetry_tps_include_ttft') },
    ],
    [t]
  );

  const dimensionTabs = useMemo<SegmentedTabItem<AnalyticsTelemetryDimension>[]>(
    () => [
      { id: 'model', label: t('usage_analytics.dimension_model') },
      { id: 'provider', label: t('usage_analytics.dimension_provider') },
      { id: 'credential', label: t('usage_analytics.dimension_credential') },
    ],
    [t]
  );

  const option = useMemo<PerformanceChartOption>(() => {
    if (view === 'scatter') {
      const successData: ScatterDatum[] = [];
      const failedData: ScatterDatum[] = [];
      for (const point of scatter) {
        if (!Number.isFinite(point.ttft_ms) || !Number.isFinite(point.latency_ms)) continue;
        const datum: ScatterDatum = { value: [point.ttft_ms, point.latency_ms], point };
        if (point.failed) {
          failedData.push(datum);
        } else {
          successData.push(datum);
        }
      }

      return {
        animationDuration: 220,
        grid: { top: 40, right: 20, bottom: 28, left: 16, containLabel: true },
        legend: {
          top: 0,
          textStyle: { color: chartTheme.surface.axisLabel, fontSize: 12 },
        },
        tooltip: {
          ...getTooltipOption(chartTheme),
          trigger: 'item',
          formatter: (raw: unknown) => {
            const point = readScatterPoint(raw);
            if (!point) return '';
            const modelText = escapeHtml(point.model || UNAVAILABLE_COST_DISPLAY);
            const providerText = escapeHtml(point.provider || UNAVAILABLE_COST_DISPLAY);
            const statusText = point.failed
              ? t('usage_analytics.status_failed')
              : t('usage_analytics.status_success');
            const rows = [
              tooltipRowHtml(
                chartTheme,
                escapeHtml(t('usage_analytics.dimension_provider')),
                providerText
              ),
              tooltipRowHtml(
                chartTheme,
                escapeHtml(t('usage_analytics.filter_status')),
                escapeHtml(statusText)
              ),
              tooltipRowHtml(
                chartTheme,
                escapeHtml(t('usage_analytics.ttft_short')),
                escapeHtml(formatDurationMs(point.ttft_ms))
              ),
              tooltipRowHtml(
                chartTheme,
                escapeHtml(t('usage_analytics.filter_latency')),
                escapeHtml(formatDurationMs(point.latency_ms))
              ),
              tooltipRowHtml(
                chartTheme,
                escapeHtml(t('usage_analytics.telemetry_tps_label')),
                escapeHtml(
                  typeof point.tps === 'number' && Number.isFinite(point.tps)
                    ? `${point.tps.toFixed(1)} tok/s`
                    : UNAVAILABLE_COST_DISPLAY
                )
              ),
            ].join('');
            return tooltipHtml(chartTheme, rows, modelText);
          },
        },
        xAxis: {
          type: 'value',
          name: t('usage_analytics.ttft_short'),
          nameLocation: 'middle',
          nameGap: 22,
          nameTextStyle: { color: chartTheme.surface.axisLabel, fontSize: 11 },
          splitLine: { lineStyle: { color: chartTheme.surface.splitLine } },
          axisLine: { lineStyle: { color: chartTheme.surface.axisLine } },
          axisLabel: {
            color: chartTheme.surface.axisLabel,
            fontSize: 11,
            formatter: (val: number) => formatDurationMs(val),
          },
        },
        yAxis: {
          type: 'value',
          name: t('usage_analytics.filter_latency'),
          nameTextStyle: { color: chartTheme.surface.axisLabel, fontSize: 11 },
          splitLine: { lineStyle: { color: chartTheme.surface.splitLine } },
          axisLabel: {
            color: chartTheme.surface.axisLabel,
            fontSize: 11,
            formatter: (val: number) => formatDurationMs(val),
          },
        },
        series: [
          {
            name: t('usage_analytics.status_success'),
            type: 'scatter',
            symbolSize: 8,
            itemStyle: { color: chartTheme.healthColors.success, opacity: 0.78 },
            data: successData,
          },
          {
            name: t('usage_analytics.status_failed'),
            type: 'scatter',
            symbolSize: 9,
            itemStyle: { color: chartTheme.healthColors.failure, opacity: 0.88 },
            data: failedData,
          },
        ],
      };
    }

    const bucketLabels = buckets.map((bucket) =>
      formatLocalBucketLabel(bucket.bucket_ms, granularity === 'day' ? 'day' : 'hour')
    );

    const p50Values = buckets.map((bucket) => {
      const raw =
        view === 'tps' ? bucket.tps_p50 : view === 'ttft' ? bucket.ttft_p50_ms : bucket.latency_p50_ms;
      return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    });
    const p95Values = buckets.map((bucket) => {
      const raw =
        view === 'tps' ? bucket.tps_p95 : view === 'ttft' ? bucket.ttft_p95_ms : bucket.latency_p95_ms;
      return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    });

    const p50Color =
      view === 'tps' ? palette.teal : view === 'ttft' ? palette.cyan : palette.blue;
    const p95Color = palette.amber;
    const p50Label = t('usage_analytics.telemetry_series_p50');
    const p95Label = t('usage_analytics.telemetry_series_p95');

    const formatMetric = (val: number | null | undefined): string => {
      if (typeof val !== 'number' || !Number.isFinite(val)) return UNAVAILABLE_COST_DISPLAY;
      return view === 'tps' ? `${val.toFixed(1)} tok/s` : formatDurationMs(val);
    };

    return {
      animationDuration: 220,
      grid: { top: 40, right: 20, bottom: 20, left: 16, containLabel: true },
      legend: {
        top: 0,
        textStyle: { color: chartTheme.surface.axisLabel, fontSize: 12 },
      },
      tooltip: {
        ...getTooltipOption(chartTheme),
        trigger: 'axis',
        axisPointer: {
          type: 'line',
          lineStyle: { color: chartTheme.surface.axisPointer, width: 1 },
        },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : params ? [params] : [];
          if (list.length === 0) return '';
          const first = readAxisDatum(list[0]);
          const bucket =
            typeof first.dataIndex === 'number' ? buckets[first.dataIndex] : undefined;
          const rows = list
            .map((raw) => {
              const item = readAxisDatum(raw);
              const val =
                typeof item.value === 'number' && Number.isFinite(item.value) ? item.value : null;
              return tooltipRowHtml(
                chartTheme,
                escapeHtml(item.seriesName ?? ''),
                escapeHtml(formatMetric(val))
              );
            })
            .join('');
          const countRow = bucket
            ? tooltipRowHtml(
                chartTheme,
                escapeHtml(t('usage_analytics.col_requests')),
                escapeHtml(formatCompactNumber(bucket.calls))
              )
            : '';
          return tooltipHtml(chartTheme, `${rows}${countRow}`, escapeHtml(first.axisValueLabel ?? ''));
        },
      },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: bucketLabels,
        axisLine: { lineStyle: { color: chartTheme.surface.axisLine } },
        axisLabel: { color: chartTheme.surface.axisLabel, fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: chartTheme.surface.splitLine } },
        axisLabel: {
          color: chartTheme.surface.axisLabel,
          fontSize: 11,
          formatter: (val: number) =>
            view === 'tps' ? `${val.toFixed(0)}` : formatDurationMs(val),
        },
      },
      series: [
        {
          name: p50Label,
          type: 'line',
          smooth: true,
          connectNulls: false,
          showSymbol: buckets.length <= 1,
          symbolSize: 6,
          lineStyle: { width: 2.25, color: p50Color },
          itemStyle: { color: p50Color },
          data: p50Values,
        },
        {
          name: p95Label,
          type: 'line',
          smooth: true,
          connectNulls: false,
          showSymbol: buckets.length <= 1,
          symbolSize: 5,
          lineStyle: { width: 2, type: 'dashed', color: p95Color },
          itemStyle: { color: p95Color },
          data: p95Values,
        },
      ],
    };
  }, [buckets, chartTheme, granularity, palette.amber, palette.blue, palette.cyan, palette.teal, scatter, t, view]);

  const isEmpty = view === 'scatter' ? scatter.length === 0 : buckets.length === 0;

  return (
    <section className={styles.panelCard} data-testid="performance-telemetry-chart-panel">
      <div className={styles.panelHeader}>
        <div className={styles.panelTitleGroup}>
          <h3 className={styles.panelTitle}>{t('usage_analytics.telemetry_chart_title')}</h3>
          <p className={styles.panelSubtitle}>
            {view === 'scatter'
              ? t('usage_analytics.telemetry_scatter_subtitle')
              : t('usage_analytics.telemetry_line_subtitle')}
          </p>
        </div>
        <div className={styles.telemetryControlRow}>
          <SegmentedTabs
            items={viewTabs}
            activeTab={view}
            ariaLabel={t('usage_analytics.telemetry_view_label')}
            onChange={onViewChange}
            size="sm"
            variant="joined"
            responsiveFullWidth={false}
            roleMode="group"
            idBase="perf-view"
          />
          <SegmentedTabs
            items={tpsModeTabs}
            activeTab={tpsMode}
            ariaLabel={t('usage_analytics.telemetry_tps_mode_label')}
            onChange={onTpsModeChange}
            size="sm"
            variant="joined"
            responsiveFullWidth={false}
            roleMode="group"
            idBase="perf-tps-mode"
          />
          <SegmentedTabs
            items={dimensionTabs}
            activeTab={dimension}
            ariaLabel={t('usage_analytics.telemetry_dimension_label')}
            onChange={onDimensionChange}
            size="sm"
            variant="joined"
            responsiveFullWidth={false}
            roleMode="group"
            idBase="perf-dimension"
          />
        </div>
      </div>

      {isEmpty ? (
        <EmptyState
          variant="canvas"
          title={loading ? t('common.loading') : t('usage_analytics.telemetry_chart_empty_title')}
          description={
            loading ? '' : t('usage_analytics.telemetry_chart_empty_description')
          }
        />
      ) : (
        <div className={styles.chartWrap} data-testid={`performance-chart-${view}`}>
          <EChartsView
            option={option}
            ariaLabel={t('usage_analytics.telemetry_chart_title')}
            style={{ width: '100%', height: '300px' }}
          />
        </div>
      )}
    </section>
  );
}
