import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/ui/EmptyState';
import { formatCompactNumber, UNAVAILABLE_COST_DISPLAY } from '@/utils/usage';
import {
  formatUsageUsd,
  type SankeyFlowLink,
  type SankeyFlowNode,
  type SankeyFlowResult,
} from '../model/cubePivot';
import styles from '../UsageAnalyticsPage.module.scss';

export interface SankeyFlowChartProps {
  flow: SankeyFlowResult;
  pricingUnavailable?: boolean;
  activeFilters: {
    model: string;
    provider: string;
    apiKeyHash: string;
  };
  onNodeClick: (node: SankeyFlowNode) => void;
}

const COLUMN_COLOR_VARS: Record<SankeyFlowNode['dimension'], string[]> = {
  apiKey: [
    'var(--data-blue-base)',
    'var(--data-teal-base)',
    'var(--data-cyan-base)',
    'var(--data-violet-base)',
    'var(--data-emerald-base)',
    'var(--data-amber-base)',
    'var(--data-red-base)',
  ],
  model: [
    'var(--data-violet-base)',
    'var(--data-blue-base)',
    'var(--data-teal-base)',
    'var(--data-emerald-base)',
    'var(--data-amber-base)',
    'var(--data-cyan-base)',
    'var(--data-red-base)',
  ],
  provider: [
    'var(--data-emerald-base)',
    'var(--data-teal-base)',
    'var(--data-blue-base)',
    'var(--data-amber-base)',
    'var(--data-cyan-base)',
    'var(--data-violet-base)',
    'var(--data-red-base)',
  ],
};

interface PositionedNode extends SankeyFlowNode {
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
}

interface PositionedLink extends SankeyFlowLink {
  path: string;
  color: string;
}

const SVG_WIDTH = 920;
const SVG_HEIGHT = 320;
const TOP_PAD = 28;
const BOTTOM_PAD = 18;
const NODE_WIDTH = 14;
const NODE_GAP = 10;
const COL_X = [210, 455, 700] as const;

const isWideChar = (codePoint: number): boolean =>
  codePoint >= 0x1100 &&
  (codePoint <= 0x115f ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd));

const truncateLabel = (text: string, maxWidth = 26): string => {
  const chars = Array.from(text);
  let totalWidth = 0;
  for (const ch of chars) {
    totalWidth += isWideChar(ch.codePointAt(0) ?? 0) ? 2 : 1;
  }
  if (totalWidth <= maxWidth) return text;
  const budget = Math.max(0, maxWidth - 1);
  let width = 0;
  let out = '';
  for (const ch of chars) {
    const chWidth = isWideChar(ch.codePointAt(0) ?? 0) ? 2 : 1;
    if (width + chWidth > budget) break;
    out += ch;
    width += chWidth;
  }
  return `${out}…`;
};

const formatFlowMetric = (
  metric: SankeyFlowResult['flowMetric'],
  value: number,
  pricingUnavailable: boolean
): string => {
  if (metric === 'cost') {
    return pricingUnavailable ? UNAVAILABLE_COST_DISPLAY : formatUsageUsd(value);
  }
  return formatCompactNumber(value);
};

export function SankeyFlowChart({
  flow,
  pricingUnavailable = false,
  activeFilters,
  onNodeClick,
}: SankeyFlowChartProps) {
  const { t } = useTranslation();
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredLinkId, setHoveredLinkId] = useState<string | null>(null);

  const layout = useMemo(() => {
    const columns: [SankeyFlowNode[], SankeyFlowNode[], SankeyFlowNode[]] = [[], [], []];
    for (const node of flow.nodes) {
      columns[node.column].push(node);
    }

    const usableHeight = SVG_HEIGHT - TOP_PAD - BOTTOM_PAD;
    const positionedNodes: PositionedNode[] = [];
    const nodeById = new Map<string, PositionedNode>();

    columns.forEach((colNodes, colIdx) => {
      if (colNodes.length === 0) return;
      const totalGap = Math.max(0, colNodes.length - 1) * NODE_GAP;
      const available = Math.max(40, usableHeight - totalGap);
      const colSum = colNodes.reduce(
        (sum, item) => sum + (Number.isFinite(item.value) && item.value > 0 ? item.value : 0),
        0
      );
      const minNodeHeight = Math.min(12, available / Math.max(1, colNodes.length));
      const rawHeights = colNodes.map((item) => {
        const val = Number.isFinite(item.value) && item.value > 0 ? item.value : 0;
        return colSum > 0 ? Math.max(minNodeHeight, (val / colSum) * available) : minNodeHeight;
      });
      const rawTotal = rawHeights.reduce((sum, h) => sum + h, 0);
      const scale = rawTotal > 0 ? available / rawTotal : 1;

      let cursorY = TOP_PAD;
      colNodes.forEach((node, idx) => {
        const height = Math.max(6, rawHeights[idx] * scale);
        const palette = COLUMN_COLOR_VARS[node.dimension];
        const color = node.isOther
          ? 'var(--data-slate-base)'
          : palette[idx % palette.length];
        const positioned: PositionedNode = {
          ...node,
          x: COL_X[colIdx],
          y: cursorY,
          width: NODE_WIDTH,
          height,
          color,
        };
        positionedNodes.push(positioned);
        nodeById.set(node.id, positioned);
        cursorY += height + NODE_GAP;
      });
    });

    // Pre-scale per-node link thicknesses so every node's outgoing / incoming
    // bands always sum to at most the node's own height. Without this, small
    // nodes (e.g. value 1 beside a 10,000 sibling) get minimum-height links
    // that overflow the node and invert top/bottom coordinates.
    const outgoingTotals = new Map<string, number>();
    const incomingTotals = new Map<string, number>();
    for (const link of flow.links) {
      if (!Number.isFinite(link.value) || link.value <= 0) continue;
      const source = nodeById.get(link.sourceId);
      const target = nodeById.get(link.targetId);
      if (!source || !target || source.value <= 0 || target.value <= 0) continue;
      outgoingTotals.set(source.id, (outgoingTotals.get(source.id) ?? 0) + link.value);
      incomingTotals.set(target.id, (incomingTotals.get(target.id) ?? 0) + link.value);
    }

    const outOffsets = new Map<string, number>();
    const inOffsets = new Map<string, number>();
    const positionedLinks: PositionedLink[] = [];

    for (const link of flow.links) {
      if (!Number.isFinite(link.value) || link.value <= 0) continue;
      const source = nodeById.get(link.sourceId);
      const target = nodeById.get(link.targetId);
      if (!source || !target || source.value <= 0 || target.value <= 0) continue;

      const outgoingTotal = outgoingTotals.get(source.id) ?? 0;
      const incomingTotal = incomingTotals.get(target.id) ?? 0;
      if (outgoingTotal <= 0 || incomingTotal <= 0) continue;
      const sHeight = (link.value / outgoingTotal) * source.height;
      const tHeight = (link.value / incomingTotal) * target.height;
      const sOffset = outOffsets.get(source.id) ?? 0;
      const tOffset = inOffsets.get(target.id) ?? 0;
      const sourceBottom = source.y + source.height;
      const targetBottom = target.y + target.height;
      const y0Top = Math.min(Math.max(source.y, source.y + sOffset), sourceBottom);
      const y0Bottom = Math.min(sourceBottom, Math.max(y0Top, y0Top + sHeight));
      const y1Top = Math.min(Math.max(target.y, target.y + tOffset), targetBottom);
      const y1Bottom = Math.min(targetBottom, Math.max(y1Top, y1Top + tHeight));

      outOffsets.set(source.id, Math.max(0, sOffset + sHeight));
      inOffsets.set(target.id, Math.max(0, tOffset + tHeight));

      const x0 = source.x + source.width;
      const x1 = target.x;
      const cx = (x0 + x1) / 2;

      const path = [
        `M ${x0} ${y0Top.toFixed(2)}`,
        `C ${cx} ${y0Top.toFixed(2)}, ${cx} ${y1Top.toFixed(2)}, ${x1} ${y1Top.toFixed(2)}`,
        `L ${x1} ${y1Bottom.toFixed(2)}`,
        `C ${cx} ${y1Bottom.toFixed(2)}, ${cx} ${y0Bottom.toFixed(2)}, ${x0} ${y0Bottom.toFixed(2)}`,
        'Z',
      ].join(' ');

      positionedLinks.push({
        ...link,
        path,
        color: source.color,
      });
    }

    return { positionedNodes, positionedLinks, nodeById };
  }, [flow]);

  const isNodeActiveFilter = (node: SankeyFlowNode): boolean => {
    if (node.isOther || !node.filterValue) return false;
    if (node.dimension === 'apiKey') {
      return activeFilters.apiKeyHash.toLowerCase() === node.filterValue.toLowerCase();
    }
    if (node.dimension === 'model') {
      return activeFilters.model === node.filterValue;
    }
    return activeFilters.provider.toLowerCase() === node.filterValue.toLowerCase();
  };

  const connectedNodeIds = useMemo(() => {
    if (!hoveredNodeId && !hoveredLinkId) return null;
    const set = new Set<string>();
    if (hoveredNodeId) {
      set.add(hoveredNodeId);
      for (const link of flow.links) {
        if (link.sourceId === hoveredNodeId || link.targetId === hoveredNodeId) {
          set.add(link.sourceId);
          set.add(link.targetId);
        }
      }
    }
    if (hoveredLinkId) {
      const link = flow.links.find((item) => item.id === hoveredLinkId);
      if (link) {
        set.add(link.sourceId);
        set.add(link.targetId);
      }
    }
    return set;
  }, [flow.links, hoveredLinkId, hoveredNodeId]);

  const hoveredSummary = useMemo(() => {
    if (hoveredLinkId) {
      const link = flow.links.find((item) => item.id === hoveredLinkId);
      if (link) {
        return `${link.sourceLabel} → ${link.targetLabel} · ${formatFlowMetric(
          flow.flowMetric,
          link.value,
          pricingUnavailable
        )} (${(link.share * 100).toFixed(1)}%) · ${formatCompactNumber(link.calls)} ${t(
          'usage_analytics.requests_unit'
        )}`;
      }
    }
    if (hoveredNodeId) {
      const node = flow.nodes.find((item) => item.id === hoveredNodeId);
      if (node) {
        return `${node.label} · ${formatFlowMetric(
          flow.flowMetric,
          node.value,
          pricingUnavailable
        )} (${(node.share * 100).toFixed(1)}%) · ${formatCompactNumber(node.calls)} ${t(
          'usage_analytics.requests_unit'
        )}`;
      }
    }
    return t('usage_analytics.sankey_interaction_hint');
  }, [flow.flowMetric, flow.links, flow.nodes, hoveredLinkId, hoveredNodeId, pricingUnavailable, t]);

  const topMobileSummary = useMemo(() => {
    const topLink = flow.links[0];
    if (!topLink) return '';
    return `${topLink.sourceLabel} → ${topLink.targetLabel} (${(topLink.share * 100).toFixed(1)}%)`;
  }, [flow.links]);

  if (flow.nodes.length === 0 || flow.links.length === 0) {
    return (
      <section className={styles.panelCard} data-testid="sankey-flow-card">
        <div className={styles.panelHeader}>
          <div className={styles.panelTitleGroup}>
            <h2 className={styles.panelTitle}>{t('usage_analytics.sankey_title')}</h2>
            <p className={styles.panelSubtitle}>{t('usage_analytics.sankey_subtitle')}</p>
          </div>
        </div>
        <EmptyState
          variant="canvas"
          title={t('usage_analytics.empty_title')}
          description={t('usage_analytics.empty_description')}
        />
      </section>
    );
  }

  return (
    <section className={styles.panelCard} data-testid="sankey-flow-card">
      <div className={styles.panelHeader}>
        <div className={styles.panelTitleGroup}>
          <h2 className={styles.panelTitle}>{t('usage_analytics.sankey_title')}</h2>
          <p className={styles.panelSubtitle}>{hoveredSummary}</p>
        </div>
      </div>

      <div className={styles.sankeySvgWrap} data-testid="sankey-flow-diagram">
        <svg
          className={styles.sankeySvg}
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          role="group"
          aria-label={t('usage_analytics.sankey_title')}
        >
          <text x={COL_X[0]} y={14} className={styles.sankeyColumnTitle} textAnchor="end">
            {t('usage_analytics.sankey_col_api_key')}
          </text>
          <text x={COL_X[1] + NODE_WIDTH / 2} y={14} className={styles.sankeyColumnTitle} textAnchor="middle">
            {t('usage_analytics.sankey_col_model')}
          </text>
          <text x={COL_X[2] + NODE_WIDTH} y={14} className={styles.sankeyColumnTitle} textAnchor="start">
            {t('usage_analytics.sankey_col_provider')}
          </text>

          <g>
            {layout.positionedLinks.map((link) => {
              const isHighlighted =
                hoveredLinkId === link.id ||
                (hoveredNodeId !== null &&
                  (link.sourceId === hoveredNodeId || link.targetId === hoveredNodeId));
              const isDimmed =
                (hoveredNodeId !== null || hoveredLinkId !== null) && !isHighlighted;
              return (
                <path
                  key={link.id}
                  d={link.path}
                  fill={link.color}
                  className={styles.sankeyLink}
                  fillOpacity={isHighlighted ? 0.68 : isDimmed ? 0.1 : 0.34}
                  onMouseEnter={() => {
                    setHoveredLinkId(link.id);
                    setHoveredNodeId(null);
                  }}
                  onMouseLeave={() => setHoveredLinkId(null)}
                >
                  <title>
                    {`${link.sourceLabel} → ${link.targetLabel}: ${formatFlowMetric(
                      flow.flowMetric,
                      link.value,
                      pricingUnavailable
                    )} (${(link.share * 100).toFixed(1)}%)`}
                  </title>
                </path>
              );
            })}
          </g>

          <g>
            {layout.positionedNodes.map((node) => {
              const clickable = !node.isOther && Boolean(node.filterValue);
              const isActive = isNodeActiveFilter(node);
              const isDimmed =
                connectedNodeIds !== null && !connectedNodeIds.has(node.id);
              const labelX =
                node.column === 0
                  ? node.x - 8
                  : node.column === 2
                    ? node.x + node.width + 8
                    : node.x + node.width + 8;
              const anchor = node.column === 0 ? 'end' : 'start';
              const labelY = node.y + node.height / 2;

              return (
                <g
                  key={node.id}
                  className={clickable ? styles.sankeyNodeClickable : styles.sankeyNode}
                  opacity={isDimmed ? 0.38 : 1}
                  role={clickable ? 'button' : undefined}
                  tabIndex={clickable ? 0 : undefined}
                  aria-pressed={clickable ? isActive : undefined}
                  aria-label={clickable ? `${node.label} (${(node.share * 100).toFixed(1)}%)` : undefined}
                  onMouseEnter={() => {
                    setHoveredNodeId(node.id);
                    setHoveredLinkId(null);
                  }}
                  onMouseLeave={() => setHoveredNodeId(null)}
                  onClick={() => {
                    if (clickable) onNodeClick(node);
                  }}
                  onKeyDown={(event) => {
                    if (!clickable) return;
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onNodeClick(node);
                    }
                  }}
                >
                  <rect
                    x={node.x}
                    y={node.y}
                    width={node.width}
                    height={node.height}
                    rx={3}
                    fill={node.color}
                    stroke={isActive ? 'var(--text-primary)' : 'none'}
                    strokeWidth={isActive ? 2 : 0}
                  />
                  {node.height >= 26 ? (
                    <text
                      x={labelX}
                      y={labelY}
                      textAnchor={anchor}
                      className={styles.sankeyNodeLabel}
                    >
                      <tspan x={labelX} dy="-0.15em">
                        {truncateLabel(node.label)}
                      </tspan>
                      <tspan x={labelX} dy="1.25em" className={styles.sankeyNodeMeta}>
                        {`${formatFlowMetric(flow.flowMetric, node.value, pricingUnavailable)} · ${(node.share * 100).toFixed(0)}%`}
                      </tspan>
                    </text>
                  ) : (
                    <text
                      x={labelX}
                      y={labelY}
                      dy="0.35em"
                      textAnchor={anchor}
                      className={styles.sankeyNodeLabel}
                    >
                      {truncateLabel(node.label)}
                    </text>
                  )}
                  <title>
                    {`${node.label}: ${formatFlowMetric(
                      flow.flowMetric,
                      node.value,
                      pricingUnavailable
                    )} (${(node.share * 100).toFixed(1)}%)`}
                  </title>
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      <div className={styles.sankeyMobileNote} data-testid="sankey-mobile-note">
        <span>{t('usage_analytics.sankey_mobile_notice')}</span>
        {topMobileSummary ? <strong>{topMobileSummary}</strong> : null}
      </div>
    </section>
  );
}
