import { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  GridComponentOption,
  TooltipComponentOption,
  VisualMapComponentOption,
} from 'echarts/components';
import type { HeatmapSeriesOption } from 'echarts/charts';
import type { ComposeOption } from 'echarts/core';
import { EChartsView } from '@/components/charts/EChartsView';
import { IconInbox, IconRefreshCw } from '@/components/ui/icons';
import { buildUsageHeatmapChartData, resolveHeatmapCellStorageAndBounds } from '../model/adapters';
import { formatCostMetricValue } from '../model/filters';
import {
  PricingUnavailableContext,
  compactNumber,
  formatHeatmapMetricDisplay,
  formatHeatmapVisualValue,
  formatPercent,
  heatmapMetricValueFromDatum,
  weekdayLabelKeys,
} from '../model/displayHelpers';
import type {
  UsageHeatmapCellSelection,
  UsageHeatmapMetricKey,
  UsageHeatmapPoint,
  UsageHeatmapRangeContext,
  UsageHeatmapScaleMode,
} from '../model/types';
import {
  appendHexAlpha,
  escapeHtml,
  getHeatmapEventSelection,
  getTooltipOption,
  tooltipHtml,
  tooltipRowHtml,
  useUsageChartTheme,
} from './chartTheme';
import styles from '../UsageAnalyticsPage.module.scss';

type HeatmapChartOption = ComposeOption<
  GridComponentOption | HeatmapSeriesOption | TooltipComponentOption | VisualMapComponentOption
>;

export function UsageHeatmapChart({
  firstStoredMs = null,
  loading = false,
  metric,
  onSelect,
  points,
  rangeContext,
  scaleMode,
  selectedCell,
}: {
  firstStoredMs?: number | null;
  loading?: boolean;
  metric: UsageHeatmapMetricKey;
  onSelect: (cell: UsageHeatmapCellSelection | null) => void;
  points: UsageHeatmapPoint[];
  rangeContext?: UsageHeatmapRangeContext;
  scaleMode: UsageHeatmapScaleMode;
  selectedCell: UsageHeatmapCellSelection | null;
}) {
  const { t } = useTranslation();
  const chartTheme = useUsageChartTheme();
  const pricingUnavailable = useContext(PricingUnavailableContext);
  const hours = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);
  const weekdays = weekdayLabelKeys.map((key) => t(key));
  const data = buildUsageHeatmapChartData(points, metric, scaleMode);
  const maxVisualValue = Math.max(0, ...data.map((point) => point[2]));
  const maxValue = maxVisualValue > 0 ? maxVisualValue : 1;
  const minLegendLabel = formatHeatmapVisualValue(metric, scaleMode, 0, pricingUnavailable);
  const maxLegendLabel = formatHeatmapVisualValue(metric, scaleMode, maxValue, pricingUnavailable);
  const chartData = data.map((point) => {
    const [hour, weekday, , calls] = point;
    const selected = selectedCell?.hour === hour && selectedCell.weekday === weekday;
    const beforeFirstStored =
      calls === 0 && rangeContext
        ? resolveHeatmapCellStorageAndBounds(
            rangeContext,
            { weekday, hour },
            firstStoredMs
          ).isBeforeFirstStored
        : false;
    if (selected) {
      return {
        value: point,
        itemStyle: {
          borderColor: chartTheme.axisColors.requests,
          borderWidth: 1,
          shadowBlur: 8,
          shadowColor: appendHexAlpha(chartTheme.axisColors.requests, '66'),
        },
      };
    }
    if (beforeFirstStored) {
      return {
        value: point,
        itemStyle: {
          color: chartTheme.surface.barBackground,
          borderColor: chartTheme.surface.heatmapCellBorder,
          borderType: 'dashed' as const,
          opacity: 0.55,
        },
      };
    }
    return point;
  });
  const option: HeatmapChartOption = {
    animationDuration: 260,
    backgroundColor: 'transparent',
    grid: { bottom: 78, containLabel: true, left: 8, right: 14, top: 10 },
    tooltip: {
      appendToBody: true,
      ...getTooltipOption(chartTheme),
      borderRadius: 10,
      borderWidth: 1,
      confine: true,
      formatter: (params: unknown) => {
        const item = params as { value?: number[] };
        const [hour, weekday, visualValue, calls, success, failure, tokens, cost, failureRate] =
          item.value ?? [];
        const metricValue = heatmapMetricValueFromDatum(metric, calls, tokens, cost, failureRate);
        const beforeFirstStored =
          (calls ?? 0) === 0 && rangeContext && typeof hour === 'number' && typeof weekday === 'number'
            ? resolveHeatmapCellStorageAndBounds(
                rangeContext,
                { weekday, hour },
                firstStoredMs
              ).isBeforeFirstStored
            : false;
        const statusNoticeRow =
          (calls ?? 0) === 0
            ? tooltipRowHtml(
                chartTheme,
                escapeHtml(t('usage_analytics.heatmap_cell_status_label')),
                escapeHtml(
                  beforeFirstStored
                    ? t('usage_analytics.heatmap_before_first_stored')
                    : t('usage_analytics.heatmap_zero_traffic')
                )
              )
            : '';
        return tooltipHtml(
          chartTheme,
          `${statusNoticeRow}${tooltipRowHtml(
            chartTheme,
            escapeHtml(t(`usage_analytics.heatmap_metric_${metric}`)),
            escapeHtml(formatHeatmapMetricDisplay(metric, metricValue, pricingUnavailable))
          )}${tooltipRowHtml(
            chartTheme,
            escapeHtml(t('usage_analytics.heatmap_color_value')),
            escapeHtml(
              formatHeatmapVisualValue(metric, scaleMode, visualValue ?? 0, pricingUnavailable)
            )
          )}${tooltipRowHtml(
            chartTheme,
            escapeHtml(t('usage_analytics.metric_request_count')),
            escapeHtml(compactNumber(calls ?? 0))
          )}${tooltipRowHtml(
            chartTheme,
            escapeHtml(t('usage_analytics.metric_total_tokens')),
            escapeHtml(compactNumber(tokens ?? 0))
          )}${tooltipRowHtml(
            chartTheme,
            escapeHtml(t('usage_analytics.metric_estimated_cost')),
            escapeHtml(formatCostMetricValue(cost ?? 0, pricingUnavailable))
          )}${tooltipRowHtml(
            chartTheme,
            escapeHtml(t('usage_analytics.metric_failure_count')),
            escapeHtml(compactNumber(failure ?? 0))
          )}${tooltipRowHtml(
            chartTheme,
            escapeHtml(t('usage_analytics.failure_rate')),
            escapeHtml(formatPercent(failureRate ?? 0))
          )}${tooltipRowHtml(
            chartTheme,
            escapeHtml(t('usage_analytics.status_success')),
            escapeHtml(compactNumber(success ?? 0))
          )}`,
          escapeHtml(`${weekdays[weekday] ?? ''} ${hours[hour] ?? ''}`)
        );
      },
      padding: 0,
    },
    visualMap: {
      bottom: 28,
      calculable: true,
      dimension: 2,
      formatter: () => '',
      inRange: { color: chartTheme.heatmapColors },
      itemHeight: 148,
      itemWidth: 16,
      left: 'center',
      max: maxValue,
      min: 0,
      orient: 'horizontal',
      textStyle: { color: chartTheme.surface.axisLabel, fontSize: 11 },
    },
    xAxis: {
      axisLabel: { color: chartTheme.surface.axisLabel, fontSize: 10 },
      axisTick: { show: false },
      data: hours,
      splitArea: { show: true },
      type: 'category',
    },
    yAxis: {
      axisLabel: { color: chartTheme.surface.axisLabel, fontSize: 11, fontWeight: 700 },
      axisTick: { show: false },
      data: weekdays,
      splitArea: { show: true },
      type: 'category',
    },
    series: [
      {
        data: chartData,
        encode: { x: 0, y: 1, value: 2, tooltip: [2, 3, 4] },
        emphasis: {
          itemStyle: {
            borderColor: chartTheme.axisColors.requests,
            borderWidth: 1,
            shadowBlur: 6,
            shadowColor: appendHexAlpha(chartTheme.axisColors.requests, '4D'),
          },
        },
        itemStyle: { borderColor: chartTheme.surface.heatmapCellBorder, borderWidth: 1 },
        label: { show: false },
        name: t('usage_analytics.heatmap_title'),
        type: 'heatmap',
      },
    ],
  };

  if (loading) {
    return (
      <div className={styles.chartEmptyInline}>
        <IconRefreshCw size={24} />
        <span>{t('common.loading')}</span>
      </div>
    );
  }

  if (metric === 'estimatedCost' && pricingUnavailable) {
    return (
      <div className={styles.chartEmptyInline}>
        <IconInbox size={24} />
        <span>{t('usage_analytics.pricing_unavailable_short')}</span>
      </div>
    );
  }

  if (data.length === 0) {
    return (
      <div className={styles.chartEmptyInline}>
        <IconInbox size={24} />
        <span>{t('usage_analytics.empty_title')}</span>
      </div>
    );
  }

  return (
    <div className={styles.heatmapChartFrame}>
      <EChartsView
        option={option}
        className={styles.echartsCanvas}
        style={{ height: 380 }}
        ariaLabel={t('usage_analytics.heatmap_title')}
        onClick={(event) => onSelect(getHeatmapEventSelection(event))}
      />
      <div className={styles.heatmapLegendLabels} aria-hidden="true">
        <span>{minLegendLabel}</span>
        <span>{maxLegendLabel}</span>
      </div>
    </div>
  );
}
