import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconEye } from '@/components/ui/icons';
import type {
  AnalyticsClientCategoryRow,
  AnalyticsClientsResponse,
} from '@/services/api/usageService';
import { UNAVAILABLE_COST_DISPLAY, formatCompactNumber, formatUsd } from '@/utils/usage';
import type { CubeEntityRankings, CubeEntityRow } from '../model/cubePivot';
import type { UsageInsightsFocusHint } from '../model/types';
import { ClientAttributionCard } from './ClientAttributionCard';
import styles from '../UsageAnalyticsPage.module.scss';

export interface EntityRankingGridProps {
  rankings: CubeEntityRankings;
  clientsData: AnalyticsClientsResponse | null;
  clientsLoading: boolean;
  clientsError?: string;
  pricingUnavailable: boolean;
  activeFilters: {
    model: string;
    provider: string;
    credential: string;
    clientCategory: string;
  };
  focusHint?: UsageInsightsFocusHint;
  onToggleDimension: (
    key: 'model' | 'provider' | 'credential' | 'clientCategory',
    value: string
  ) => void;
  onInspectCubeEntity: (row: CubeEntityRow) => void;
  onInspectClientCategory: (row: AnalyticsClientCategoryRow) => void;
}

const RANK_PREVIEW_LIMIT = 8;

interface DimensionRankCardProps {
  title: string;
  subtitle: string;
  rows: CubeEntityRow[];
  dimension: 'model' | 'provider' | 'credential';
  activeValue: string;
  accentColorVar: string;
  pricingUnavailable: boolean;
  isFocused: boolean;
  onToggle: (value: string) => void;
  onInspect: (row: CubeEntityRow) => void;
}

function DimensionRankCard({
  title,
  subtitle,
  rows,
  dimension,
  activeValue,
  accentColorVar,
  pricingUnavailable,
  isFocused,
  onToggle,
  onInspect,
}: DimensionRankCardProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  const visibleRows = expanded ? rows : rows.slice(0, RANK_PREVIEW_LIMIT);
  const canExpand = rows.length > RANK_PREVIEW_LIMIT;

  const isRowSelected = (row: CubeEntityRow): boolean => {
    if (!row.filterValue) return false;
    if (dimension === 'provider') {
      return activeValue.toLowerCase() === row.filterValue.toLowerCase();
    }
    return activeValue === row.filterValue;
  };

  return (
    <section
      className={[styles.panelCard, isFocused ? styles.panelCardFocused : '']
        .filter(Boolean)
        .join(' ')}
      data-testid={`ranking-card-${dimension}`}
      data-focused={isFocused ? 'true' : undefined}
    >
      <div className={styles.panelHeader}>
        <div className={styles.panelTitleGroup}>
          <h3 className={styles.panelTitle}>{title}</h3>
          <p className={styles.panelSubtitle}>{subtitle}</p>
        </div>
        {canExpand ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded
              ? t('usage_analytics.show_top_n', { count: RANK_PREVIEW_LIMIT })
              : t('usage_analytics.show_all_count', { count: rows.length })}
          </Button>
        ) : null}
      </div>

      {visibleRows.length === 0 ? (
        <EmptyState
          variant="canvas"
          title={t('usage_analytics.empty_title')}
          description={t('usage_analytics.empty_description')}
        />
      ) : (
        <ul className={styles.rankList}>
          {visibleRows.map((row) => {
            const isSelected = isRowSelected(row);
            const shareRatio = Math.min(1, Math.max(0, row.share));
            const costText =
              pricingUnavailable || row.costUsd === null
                ? UNAVAILABLE_COST_DISPLAY
                : formatUsd(row.costUsd);

            return (
              <li key={row.id} className={styles.rankItemWrap}>
                <button
                  type="button"
                  className={[
                    styles.rankRowButton,
                    isSelected ? styles.rankRowActive : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-pressed={isSelected}
                  disabled={!row.filterValue}
                  data-testid={`rank-row-${dimension}-${row.id}`}
                  onClick={() => {
                    if (row.filterValue) onToggle(row.filterValue);
                  }}
                >
                  <div className={styles.rankRowTop}>
                    <span className={styles.rankRowName} title={row.label}>
                      {row.label}
                    </span>
                    <span className={styles.rankRowStats}>
                      <strong>{costText}</strong>
                      <span>{formatCompactNumber(row.calls)}</span>
                      <span>{(row.successRate * 100).toFixed(1)}%</span>
                      <span>{(row.share * 100).toFixed(1)}%</span>
                    </span>
                  </div>
                  <div className={styles.rankBarTrack} aria-hidden="true">
                    <div
                      className={styles.rankBarFill}
                      style={
                        {
                          '--rank-color': accentColorVar,
                          '--rank-share': shareRatio,
                        } as CSSProperties
                      }
                    />
                  </div>
                </button>
                <button
                  type="button"
                  className={styles.rankInspectButton}
                  aria-label={t('usage_analytics.inspect_entity_aria', { name: row.label })}
                  title={t('usage_analytics.inspect_entity')}
                  data-testid={`inspect-${dimension}-${row.id}`}
                  onClick={() => onInspect(row)}
                >
                  <IconEye size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function EntityRankingGrid({
  rankings,
  clientsData,
  clientsLoading,
  clientsError,
  pricingUnavailable,
  activeFilters,
  focusHint,
  onToggleDimension,
  onInspectCubeEntity,
  onInspectClientCategory,
}: EntityRankingGridProps) {
  const { t } = useTranslation();

  return (
    <div className={styles.entityRankingGrid} data-testid="entity-ranking-grid">
      <DimensionRankCard
        title={t('usage_analytics.ranking_models_title')}
        subtitle={t('usage_analytics.ranking_click_to_filter')}
        rows={rankings.models}
        dimension="model"
        activeValue={activeFilters.model}
        accentColorVar="var(--data-blue-base)"
        pricingUnavailable={pricingUnavailable}
        isFocused={focusHint === 'models'}
        onToggle={(val) => onToggleDimension('model', val)}
        onInspect={onInspectCubeEntity}
      />

      <DimensionRankCard
        title={t('usage_analytics.ranking_providers_title')}
        subtitle={t('usage_analytics.ranking_click_to_filter')}
        rows={rankings.providers}
        dimension="provider"
        activeValue={activeFilters.provider}
        accentColorVar="var(--data-emerald-base)"
        pricingUnavailable={pricingUnavailable}
        isFocused={false}
        onToggle={(val) => onToggleDimension('provider', val)}
        onInspect={onInspectCubeEntity}
      />

      <DimensionRankCard
        title={t('usage_analytics.ranking_credentials_title')}
        subtitle={t('usage_analytics.ranking_click_to_filter')}
        rows={rankings.credentials}
        dimension="credential"
        activeValue={activeFilters.credential}
        accentColorVar="var(--data-violet-base)"
        pricingUnavailable={pricingUnavailable}
        isFocused={focusHint === 'credentials'}
        onToggle={(val) => onToggleDimension('credential', val)}
        onInspect={onInspectCubeEntity}
      />

      <ClientAttributionCard
        data={clientsData}
        loading={clientsLoading}
        error={clientsError}
        activeCategory={activeFilters.clientCategory}
        onToggleCategory={(category) => onToggleDimension('clientCategory', category)}
        onInspectCategory={onInspectClientCategory}
      />
    </div>
  );
}
