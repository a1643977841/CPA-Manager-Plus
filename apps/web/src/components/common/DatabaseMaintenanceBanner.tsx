import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isHistoricalBackfillActive, normalizeHistoricalBackfillPercent } from '@/services/api/historicalBackfill';
import { useDatabaseMaintenance } from './useDatabaseMaintenance';
import styles from './DatabaseMaintenanceBanner.module.scss';

const CLEANUP_COMMAND = 'cleanup-derived';

const formatCount = (value: number | undefined, locale: string) =>
  Number.isFinite(value) && Number(value) >= 0 ? Number(value).toLocaleString(locale) : '0';

const normalizeCount = (value: number | undefined) =>
  Number.isFinite(value) && Number(value) >= 0 ? Number(value) : 0;

export function DatabaseMaintenanceBanner() {
  const { t, i18n } = useTranslation();
  const { status } = useDatabaseMaintenance();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const backfillTitleId = useId();

  const maintenance = status?.databaseMaintenance;
  const backfill = status?.historicalBackfill;
  const showBackfill = backfill && backfill.status !== 'completed';
  const percent = normalizeHistoricalBackfillPercent(backfill);
  const progressText = backfill ? t('database_maintenance.backfill_progress', {
    copied: formatCount(backfill.copiedEvents, i18n.language),
    total: formatCount(backfill.totalEvents, i18n.language),
    percent: percent.toLocaleString(i18n.language, { maximumFractionDigits: 1 }),
  }) : '';
  if (!maintenance?.required && !showBackfill) return null;

  const deferredIndexCount = normalizeCount(maintenance?.deferredIndexes);
  const offlineJobCount = normalizeCount(maintenance?.offlineJobs);
  const deferredIndexes = t('database_maintenance.query_index_count', {
    count: deferredIndexCount,
    formattedCount: formatCount(deferredIndexCount, i18n.language),
  });
  const offlineJobs = t('database_maintenance.offline_job_count', {
    count: offlineJobCount,
    formattedCount: formatCount(offlineJobCount, i18n.language),
  });
  const summary =
    deferredIndexCount > 0 && offlineJobCount > 0
      ? t('database_maintenance.summary_both', { indexes: deferredIndexes, jobs: offlineJobs })
      : deferredIndexCount > 0
        ? t('database_maintenance.summary_indexes', { indexes: deferredIndexes })
        : t('database_maintenance.summary_jobs', { jobs: offlineJobs });

  return (
    <div className={styles.wrapper}>
    {maintenance?.required ? (
    <aside className={styles.banner} role="status" aria-live="polite">
      <span className={styles.icon} aria-hidden="true">
        !
      </span>
      <div className={styles.content}>
        <div className={styles.headingRow}>
          <div>
            <h2 className={styles.title}>{t('database_maintenance.title')}</h2>
            <p className={styles.summary}>{summary}</p>
          </div>
          <span className={styles.badge}>{t('database_maintenance.badge')}</span>
        </div>
        <p className={styles.body}>{t('database_maintenance.body')}</p>
        <p className={styles.safeNote}>{t('database_maintenance.data_safe')}</p>

        <details
          className={styles.details}
          open={detailsOpen}
          onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
        >
          <summary>{t('database_maintenance.steps_title')}</summary>
          <p className={styles.stepsIntro}>{t('database_maintenance.steps_intro')}</p>
          <div className={styles.commandGrid}>
            <section className={styles.commandBlock}>
              <h3>{t('database_maintenance.docker_title')}</h3>
              <code>
                <span>docker compose stop cpamp</span>
                <span>docker compose run --rm --no-deps \</span>
                <span>
                  &nbsp;&nbsp;cpamp cleanup-derived --db-path /data/usage.sqlite
                </span>
                <span>docker compose start cpamp</span>
              </code>
            </section>
            <section className={styles.commandBlock}>
              <h3>{t('database_maintenance.native_title')}</h3>
              <code>
                <span>cpamp {CLEANUP_COMMAND}</span>
                <span>cpamp {CLEANUP_COMMAND} --db-path /path/to/usage.sqlite</span>
              </code>
            </section>
          </div>
          <p className={styles.stepsNote}>{t('database_maintenance.steps_note')}</p>
        </details>
      </div>
    </aside>
    ) : null}
    {showBackfill && backfill ? (
      <aside className={`${styles.banner} ${styles.backfill} ${styles[backfill.status] ?? ''}`} aria-labelledby={backfillTitleId}>
        <div className={styles.content}>
          <div className={styles.headingRow}>
            <div>
              <h2 id={backfillTitleId} className={styles.title}>{t('database_maintenance.backfill_title')}</h2>
              <p className={styles.summary}>{progressText}</p>
            </div>
            <span className={styles.backfillBadge} role={backfill.status === 'failed' ? 'alert' : 'status'}>
              {t(`database_maintenance.backfill_status_${backfill.status}`, { defaultValue: backfill.status })}
            </span>
          </div>
          <div className={styles.progress} role="progressbar" aria-labelledby={backfillTitleId} aria-valuetext={progressText} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <div className={styles.progressFill} style={{ width: `${percent}%` }} />
          </div>
          <p className={styles.body}>{isHistoricalBackfillActive(backfill) && backfill.status !== 'paused'
            ? t('database_maintenance.backfill_body')
            : t('usage_service_errors.historical_backfill_pending')}</p>
          {(backfill.status === 'paused' || backfill.status === 'failed') && backfill.lastError?.trim() ? <p className={styles.safeNote}>{backfill.lastError}</p> : null}
          {backfill.status === 'failed' ? <p className={styles.safeNote}>{t('database_maintenance.backfill_failed_hint')}</p> : null}
        </div>
      </aside>
    ) : null}
    </div>
  );
}
