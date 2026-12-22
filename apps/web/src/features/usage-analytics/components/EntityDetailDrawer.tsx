import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  DRAWER_WIDTH,
  DrawerActionFooter,
  DrawerBodyShell,
  DrawerDefinitionList,
  DrawerDlRow,
  DrawerIdentityHeader,
  DrawerSectionCard,
  DrawerStatusPill,
  DrawerViewport,
} from '@/components/common/WorkspaceDrawer';
import { Button } from '@/components/ui/Button';
import { Drawer } from '@/components/ui/Drawer';
import {
  IconBot,
  IconKey,
  IconModelCluster,
  IconSatellite,
  IconShieldCheck,
} from '@/components/ui/icons';
import type {
  AnalyticsClientCategoryRow,
  AnalyticsClientsResponse,
} from '@/services/api/usageService';
import {
  UNAVAILABLE_COST_DISPLAY,
  formatCompactNumber,
  formatDurationMs,
  formatUsd,
} from '@/utils/usage';
import type { CubeEntityRow } from '../model/cubePivot';
import {
  applyCredentialDrillFilters,
  buildMonitoringDetailUrl,
  canDrillToMonitoring,
  type MonitoringDetailUrlFilters,
} from '../model/drilldown';
import { maskApiKeyHash } from '../model/filters';
import type {
  UsageAnalyticsFiltersState,
  UsageAnalyticsRangeBounds,
  UsageCredentialDisplayContext,
  UsageTokenAnatomyScope,
} from '../model/types';
import { TokenAnatomyStrip } from './TokenAnatomyStrip';

export type EntityDrawerTarget =
  | { kind: 'cube'; row: CubeEntityRow }
  | {
      kind: 'client';
      row: AnalyticsClientCategoryRow;
      coverage: AnalyticsClientsResponse['coverage'] | null;
    };

export interface EntityDetailDrawerProps {
  target: EntityDrawerTarget | null;
  onClose: () => void;
  bounds: UsageAnalyticsRangeBounds | null;
  activeFilters: UsageAnalyticsFiltersState;
  credentialDisplayContext?: UsageCredentialDisplayContext;
  pricingUnavailable: boolean;
  onNarrowFilter: (target: EntityDrawerTarget) => void;
}

export function EntityDetailDrawer({
  target,
  onClose,
  bounds,
  activeFilters,
  credentialDisplayContext,
  pricingUnavailable,
  onNarrowFilter,
}: EntityDetailDrawerProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [anatomyScope, setAnatomyScope] = useState<UsageTokenAnatomyScope>('all');

  const drillFilters = useMemo<MonitoringDetailUrlFilters>(() => {
    const base: MonitoringDetailUrlFilters = applyCredentialDrillFilters(
      {
        model: activeFilters.model,
        apiKeyHash: activeFilters.apiKeyHash,
        apiKeyHashes: activeFilters.apiKeyHashes,
        apiKeyId: activeFilters.apiKeyId,
        provider: activeFilters.provider,
        authFile: activeFilters.authFile,
        clientCategory: activeFilters.clientCategory,
        status: activeFilters.status,
        searchQuery: activeFilters.searchQuery,
        minLatencyMs: activeFilters.minLatencyMs,
        cacheStatus: activeFilters.cacheStatus,
      },
      activeFilters.credential,
      credentialDisplayContext
    );
    if (!target) return base;
    if (target.kind === 'client') {
      return { ...base, clientCategory: target.row.category };
    }
    const { row } = target;
    if (row.dimension === 'model') {
      return { ...base, model: row.rawKey };
    }
    if (row.dimension === 'provider') {
      return { ...base, provider: row.rawKey };
    }
    if (row.dimension === 'apiKey') {
      return {
        ...base,
        apiKeyHash: row.rawKey || '__no_matching_api_key_id__',
        apiKeyHashes: undefined,
        apiKeyId: undefined,
      };
    }
    const credentialSpecific: MonitoringDetailUrlFilters = {
      ...(row.authIndex ? { authIndex: row.authIndex } : {}),
      ...(row.authFile ? { authFile: row.authFile } : {}),
      ...(!row.authIndex && !row.authFile && row.account ? { account: row.account } : {}),
    };
    if (!row.authIndex && !row.authFile && !row.account && row.rawKey) {
      // Preserve a pre-existing search query instead of silently replacing it
      // with the credential's free-text key.
      const baseSearch = String(base.searchQuery ?? '').trim();
      credentialSpecific.searchQuery =
        baseSearch && !baseSearch.toLowerCase().includes(row.rawKey.toLowerCase())
          ? `${baseSearch} ${row.rawKey}`
          : baseSearch || row.rawKey;
    }
    return {
      ...base,
      ...credentialSpecific,
    };
  }, [activeFilters, credentialDisplayContext, target]);

  const canDrill = useMemo(() => {
    if (!target) return false;
    if (target.kind === 'cube' && !target.row.canDrill) return false;
    return canDrillToMonitoring(drillFilters);
  }, [drillFilters, target]);

  const handleDrillToMonitoring = () => {
    if (!canDrill) return;
    const point = bounds
      ? { bucketMs: bounds.fromMs, bucketEndMs: bounds.toMs }
      : null;
    navigate(buildMonitoringDetailUrl(point, drillFilters));
    onClose();
  };

  const identityTitle = useMemo(() => {
    if (!target) return '';
    if (target.kind === 'client') {
      return t(`usage_analytics.client_category_${target.row.category}`, {
        defaultValue: target.row.category,
      });
    }
    return target.row.label;
  }, [t, target]);

  const identityIcon = useMemo(() => {
    if (!target) return null;
    if (target.kind === 'client') return <IconBot size={18} />;
    if (target.row.dimension === 'model') return <IconModelCluster size={18} />;
    if (target.row.dimension === 'provider') return <IconSatellite size={18} />;
    if (target.row.dimension === 'apiKey') return <IconKey size={18} />;
    return <IconShieldCheck size={18} />;
  }, [target]);

  const dimensionLabel = useMemo(() => {
    if (!target) return '';
    if (target.kind === 'client') return t('usage_analytics.filter_client_category');
    return t(`usage_analytics.dimension_${target.row.dimension}`);
  }, [t, target]);

  const successRate = target
    ? target.kind === 'client'
      ? Math.max(0, Math.min(1, (target.row.success_rate ?? 0) / 100))
      : target.row.successRate
    : 0;

  return (
    <Drawer
      open={Boolean(target)}
      onClose={onClose}
      width={DRAWER_WIDTH.LG}
      title={
        target ? (
          <DrawerIdentityHeader
            icon={identityIcon}
            iconBoxed
            title={identityTitle}
            titleTrailing={
              <DrawerStatusPill tone={successRate >= 0.95 ? 'success' : 'warning'} dot>
                {(successRate * 100).toFixed(1)}% {t('usage_analytics.success_short')}
              </DrawerStatusPill>
            }
            metaItems={[dimensionLabel]}
            testId="entity-detail-drawer-header"
          />
        ) : undefined
      }
      footer={
        target ? (
          <DrawerActionFooter
            left={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="drawer-narrow-filter-btn"
                onClick={() => onNarrowFilter(target)}
              >
                {t('usage_analytics.drawer_narrow_filter')}
              </Button>
            }
            right={
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={!canDrill}
                data-testid="drawer-view-monitoring-btn"
                onClick={handleDrillToMonitoring}
              >
                {t('usage_analytics.view_monitoring_details')}
              </Button>
            }
          />
        ) : undefined
      }
    >
      {target ? (
        <DrawerBodyShell testId="entity-detail-drawer">
          <DrawerViewport>
            <DrawerSectionCard title={t('usage_analytics.drawer_kpi_section')}>
              {target.kind === 'cube' ? (
                <DrawerDefinitionList>
                  <DrawerDlRow label={t('usage_analytics.col_requests')}>
                    {formatCompactNumber(target.row.calls)}
                  </DrawerDlRow>
                  <DrawerDlRow label={t('usage_analytics.col_tokens')}>
                    {formatCompactNumber(target.row.totalTokens)}
                  </DrawerDlRow>
                  <DrawerDlRow label={t('usage_analytics.col_cost')}>
                    {pricingUnavailable || target.row.costUsd === null
                      ? UNAVAILABLE_COST_DISPLAY
                      : formatUsd(target.row.costUsd)}
                  </DrawerDlRow>
                  <DrawerDlRow label={t('usage_analytics.col_cost_per_call')}>
                    {pricingUnavailable || target.row.costPerCall === null
                      ? UNAVAILABLE_COST_DISPLAY
                      : formatUsd(target.row.costPerCall)}
                  </DrawerDlRow>
                  <DrawerDlRow label={t('usage_analytics.col_avg_latency')}>
                    {target.row.avgLatencyMs === null
                      ? UNAVAILABLE_COST_DISPLAY
                      : formatDurationMs(target.row.avgLatencyMs)}
                  </DrawerDlRow>
                  <DrawerDlRow label={t('usage_analytics.col_avg_ttft')}>
                    {target.row.avgTtftMs === null
                      ? UNAVAILABLE_COST_DISPLAY
                      : formatDurationMs(target.row.avgTtftMs)}
                  </DrawerDlRow>
                  <DrawerDlRow label={t('usage_analytics.stream_tps_label')}>
                    {target.row.avgStreamTps === null
                      ? UNAVAILABLE_COST_DISPLAY
                      : `${target.row.avgStreamTps.toFixed(1)} tok/s`}
                  </DrawerDlRow>
                  <DrawerDlRow label={t('usage_analytics.col_share')}>
                    {(target.row.share * 100).toFixed(1)}%
                  </DrawerDlRow>
                </DrawerDefinitionList>
              ) : (
                <DrawerDefinitionList>
                  <DrawerDlRow label={t('usage_analytics.col_requests')}>
                    {formatCompactNumber(target.row.calls)}
                  </DrawerDlRow>
                  <DrawerDlRow label={t('usage_analytics.col_tokens')}>
                    {formatCompactNumber(target.row.total_tokens)}
                  </DrawerDlRow>
                  <DrawerDlRow label={t('usage_analytics.col_avg_latency')}>
                    {target.row.avg_latency_ms === null
                      ? UNAVAILABLE_COST_DISPLAY
                      : formatDurationMs(target.row.avg_latency_ms)}
                  </DrawerDlRow>
                  <DrawerDlRow label={t('usage_analytics.col_share')}>
                    {(target.row.share_pct ?? 0).toFixed(1)}%
                  </DrawerDlRow>
                </DrawerDefinitionList>
              )}
            </DrawerSectionCard>

            {target.kind === 'cube' ? (
              <TokenAnatomyStrip
                anatomy={target.row.anatomy}
                scope={anatomyScope}
                onScopeChange={setAnatomyScope}
                compact
              />
            ) : null}

            {target.kind === 'cube' && target.row.relatedBreakdown.length > 0 ? (
              <DrawerSectionCard title={t('usage_analytics.drawer_related_section')}>
                <DrawerDefinitionList>
                  {target.row.relatedBreakdown.map((rel) => (
                    <DrawerDlRow key={rel.id} label={rel.label}>
                      {formatCompactNumber(rel.calls)} {t('usage_analytics.requests_unit')} ·{' '}
                      {(rel.share * 100).toFixed(1)}%
                      {!pricingUnavailable && rel.costUsd !== null
                        ? ` · ${formatUsd(rel.costUsd)}`
                        : ''}
                    </DrawerDlRow>
                  ))}
                </DrawerDefinitionList>
              </DrawerSectionCard>
            ) : null}

            <DrawerSectionCard title={t('usage_analytics.drawer_identity_section')}>
              <DrawerDefinitionList>
                {target.kind === 'cube' ? (
                  <>
                    {target.row.dimension === 'apiKey' ? (
                      <DrawerDlRow label={t('usage_analytics.api_key_hash_masked')} mono>
                        {maskApiKeyHash(target.row.rawKey)}
                      </DrawerDlRow>
                    ) : null}
                    {target.row.provider ? (
                      <DrawerDlRow label={t('usage_analytics.filter_provider')}>
                        {target.row.provider}
                      </DrawerDlRow>
                    ) : null}
                    {target.row.account ? (
                      <DrawerDlRow label={t('usage_analytics.account_label')}>
                        {target.row.account}
                      </DrawerDlRow>
                    ) : null}
                    {target.row.authFile ? (
                      <DrawerDlRow label={t('usage_analytics.filter_auth_file')} mono>
                        {target.row.authFile}
                      </DrawerDlRow>
                    ) : null}
                  </>
                ) : (
                  <>
                    <DrawerDlRow label={t('usage_analytics.filter_client_category')}>
                      {target.row.category}
                    </DrawerDlRow>
                    {target.coverage ? (
                      <DrawerDlRow label={t('usage_analytics.client_coverage_label')}>
                        {t('usage_analytics.client_coverage_caption', {
                          retained: formatCompactNumber(target.coverage.retained_requests),
                          fact: formatCompactNumber(target.coverage.fact_requests),
                        })}
                      </DrawerDlRow>
                    ) : null}
                  </>
                )}
              </DrawerDefinitionList>
            </DrawerSectionCard>
          </DrawerViewport>
        </DrawerBodyShell>
      ) : null}
    </Drawer>
  );
}
