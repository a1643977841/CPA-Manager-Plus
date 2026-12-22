import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import type { AnalyticsSubstitutionPair } from '@/services/api/usageService';
import { formatCompactNumber, UNAVAILABLE_COST_DISPLAY } from '@/utils/usage';
import {
  applyCredentialDrillFilters,
  buildMonitoringDetailUrl,
  canDrillToMonitoring,
  type MonitoringDetailUrlFilters,
} from '../model/drilldown';
import type {
  UsageAnalyticsFiltersState,
  UsageAnalyticsRangeBounds,
  UsageCredentialDisplayContext,
} from '../model/types';
import styles from '../UsageAnalyticsPage.module.scss';

export interface SubstitutionPairsPanelProps {
  pairs: AnalyticsSubstitutionPair[];
  missingResponseModelCalls: number;
  bounds: UsageAnalyticsRangeBounds | null;
  activeFilters: UsageAnalyticsFiltersState;
  credentialDisplayContext?: UsageCredentialDisplayContext;
}

export function SubstitutionPairsPanel({
  pairs,
  missingResponseModelCalls,
  bounds,
  activeFilters,
  credentialDisplayContext,
}: SubstitutionPairsPanelProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const buildPairDrillFilters = (pair: AnalyticsSubstitutionPair): MonitoringDetailUrlFilters => {
    let next: MonitoringDetailUrlFilters = {
      model: activeFilters.model,
      provider: activeFilters.provider,
      apiKeyHash: activeFilters.apiKeyHash,
      apiKeyHashes: activeFilters.apiKeyHashes,
      apiKeyId: activeFilters.apiKeyId,
      authFile: activeFilters.authFile,
      status: activeFilters.status,
      searchQuery: activeFilters.searchQuery,
      minLatencyMs: activeFilters.minLatencyMs,
      cacheStatus: activeFilters.cacheStatus,
      clientCategory: activeFilters.clientCategory,
    };
    if (activeFilters.credential !== 'all') {
      next = applyCredentialDrillFilters(next, activeFilters.credential, credentialDisplayContext);
    }
    const targetModel =
      pair.requested_model && pair.requested_model !== '-'
        ? pair.requested_model
        : pair.resolved_model;
    if (targetModel && targetModel !== '-') {
      next.model = targetModel;
    }
    return next;
  };

  return (
    <section className={styles.panelCard} data-testid="substitution-pairs-panel">
      <div className={styles.panelHeader}>
        <div className={styles.panelTitleGroup}>
          <h3 className={styles.panelTitle}>{t('usage_analytics.telemetry_substitution_title')}</h3>
          <p className={styles.panelSubtitle}>
            {t('usage_analytics.telemetry_substitution_subtitle')}
          </p>
        </div>
        {missingResponseModelCalls > 0 ? (
          <span
            className="status-pill is-warning"
            data-testid="substitution-missing-model-caption"
          >
            {t('usage_analytics.telemetry_missing_response_model_notice', {
              count: formatCompactNumber(missingResponseModelCalls),
            })}
          </span>
        ) : null}
      </div>

      {pairs.length === 0 ? (
        <EmptyState
          variant="canvas"
          title={t('usage_analytics.telemetry_substitution_empty_title')}
          description={t('usage_analytics.telemetry_substitution_empty_description')}
        />
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.comparisonTable} data-testid="substitution-pairs-table">
            <thead>
              <tr>
                <th>{t('usage_analytics.telemetry_col_requested_response')}</th>
                <th>{t('usage_analytics.telemetry_col_resolved_model')}</th>
                <th>{t('usage_analytics.telemetry_col_match_status')}</th>
                <th>{t('usage_analytics.col_requests')}</th>
                <th>{t('usage_analytics.col_share')}</th>
                <th>{t('usage_analytics.col_action')}</th>
              </tr>
            </thead>
            <tbody>
              {pairs.map((pair, idx) => {
                const drillFilters = buildPairDrillFilters(pair);
                const canDrill = Boolean(bounds && canDrillToMonitoring(drillFilters));

                return (
                  <tr
                    key={`${pair.requested_model}-${pair.response_model}-${pair.resolved_model}-${idx}`}
                    data-testid={`substitution-pair-row-${idx}`}
                  >
                    <td>
                      <span className={styles.telemetrySubstitutionPair}>
                        <strong>{pair.requested_model || UNAVAILABLE_COST_DISPLAY}</strong>
                        <span className={styles.telemetryPairArrow} aria-hidden="true">
                          →
                        </span>
                        <strong>{pair.response_model || UNAVAILABLE_COST_DISPLAY}</strong>
                      </span>
                    </td>
                    <td>{pair.resolved_model || UNAVAILABLE_COST_DISPLAY}</td>
                    <td>
                      <span
                        className={`status-pill ${pair.matches_resolved ? 'is-success' : 'is-warning'}`}
                        data-testid={`substitution-match-badge-${idx}`}
                      >
                        {pair.matches_resolved
                          ? t('usage_analytics.telemetry_substitution_expected_alias')
                          : t('usage_analytics.telemetry_substitution_mismatch')}
                      </span>
                    </td>
                    <td className={styles.numericCell}>{formatCompactNumber(pair.calls)}</td>
                    <td className={styles.numericCell}>{pair.share_pct.toFixed(1)}%</td>
                    <td>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={!canDrill}
                        data-testid={`substitution-pair-drill-${idx}`}
                        onClick={() => {
                          if (canDrill && bounds) {
                            navigate(
                              buildMonitoringDetailUrl(
                                { bucketMs: bounds.fromMs, bucketEndMs: bounds.toMs },
                                drillFilters
                              )
                            );
                          }
                        }}
                      >
                        {t('usage_analytics.view_monitoring_details')}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
