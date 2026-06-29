/**
 * Low-stock report page. Lists every product whose on-hand quantity is
 * at or below its reorder level via the `reports:lowStock` channel.
 * Available to both Admin and Cashier. The preview is row-virtualized
 * so very large catalogs keep the mounted DOM count bounded.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { List, type RowComponentProps } from 'react-window';

import { Alert, Button, PageHeader } from '@renderer/components/ui';
import { formatNumber, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';
import { useAuth } from '@renderer/lib/auth-context';

import {
  ExportButtonRow,
  ReportLoadError,
  ReportLoading,
  useReportExport,
} from './shared';

import type { LowStockRow } from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

const ROW_HEIGHT = 44;
const TABLE_HEIGHT = 480;
const ROW_GRID_COLUMNS = '12rem 1fr 8rem 8rem';

export function LowStockReportPage(): ReactElement {
  const { session } = useAuth();
  const t = useT();
  if (session === null) {
    return (
      <main data-testid="low-stock-permission-denied" className="page">
        <Alert tone="danger" title={t('error.permissionDenied')}>
          {t('error.forbidden')}
        </Alert>
      </main>
    );
  }
  return <LowStockReportPageInner />;
}

function LowStockReportPageInner(): ReactElement {
  const api = useApi();
  const t = useT();

  const [rows, setRows] = useState<readonly LowStockRow[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<ErrorEnvelope | null>(null);

  const epochRef = useRef<number>(0);
  useEffect(() => {
    return () => {
      epochRef.current += 1;
    };
  }, []);

  const fetchReport = useCallback((): void => {
    epochRef.current += 1;
    const myEpoch = epochRef.current;
    setIsLoading(true);
    setLoadError(null);

    void (async () => {
      const result = await api['reports:lowStock']();
      if (epochRef.current !== myEpoch) return;
      setIsLoading(false);
      if (!result.ok) {
        setLoadError(result.error);
        setRows([]);
        return;
      }
      setRows(result.value.rows);
    })();
  }, [api]);

  useEffect(() => {
    fetchReport();
  }, [fetchReport]);

  // Low-stock export takes no filter — the underlying SELECT mirrors
  // the read-side projection.
  const exportState = useReportExport({
    reportId: 'lowStock',
  });

  const rowProps = useMemo<RowContext>(() => ({ rows }), [rows]);

  return (
    <main data-testid="low-stock-page" className="page">
      <PageHeader
        title={t('reports.lowStock')}
        subtitle="Every product whose on-hand quantity is at or below its reorder level. Use the export buttons to save the list as CSV or PDF."
      />

      <section
        aria-label="Refresh"
        style={{
          display: 'flex',
          gap: 'var(--space-3)',
          marginBottom: 'var(--space-4)',
          alignItems: 'center',
        }}
      >
        <Button
          type="button"
          variant="secondary"
          data-testid="low-stock-refresh"
          onClick={fetchReport}
          loading={isLoading}
        >
          {t('common.refresh')}
        </Button>
        <span
          data-testid="low-stock-summary"
          style={{ color: 'var(--color-muted)' }}
          aria-live="polite"
        >
          {rows.length === 0 && !isLoading && loadError === null
            ? 'All stock levels are above their reorder thresholds.'
            : `${rows.length} product${rows.length === 1 ? '' : 's'} below reorder level`}
        </span>
      </section>

      {loadError !== null ? (
        <ReportLoadError testId="low-stock-load-error" error={loadError} />
      ) : null}

      {isLoading && rows.length === 0 ? (
        <ReportLoading testId="low-stock-loading" />
      ) : null}

      {rows.length > 0 ? (
        <>
          <LowStockTableHeader />
          <List<RowContext>
            rowComponent={LowStockRowItem}
            rowCount={rows.length}
            rowHeight={ROW_HEIGHT}
            rowProps={rowProps}
            defaultHeight={TABLE_HEIGHT}
            style={{ height: TABLE_HEIGHT }}
            data-testid="low-stock-virtualized-list"
          />
        </>
      ) : null}

      <ExportButtonRow
        testIdPrefix="low-stock-export"
        state={exportState}
        disabled={isLoading || rows.length === 0}
      />
    </main>
  );
}

function LowStockTableHeader(): ReactElement {
  const t = useT();
  return (
    <div
      role="row"
      data-testid="low-stock-table-header"
      style={{
        display: 'grid',
        gridTemplateColumns: ROW_GRID_COLUMNS,
        gap: 'var(--space-2)',
        padding: 'var(--space-3) var(--space-4)',
        fontWeight: 600,
        fontSize: 'var(--text-sm)',
        color: 'var(--color-muted)',
        background: 'var(--color-surface)',
        borderBottom: '1px solid var(--color-border)',
      }}
    >
      <span>{t('products.sku')}</span>
      <span>{t('common.name')}</span>
      <span style={{ textAlign: 'right' }}>{t('common.onHand')}</span>
      <span style={{ textAlign: 'right' }}>{t('products.reorderLevel')}</span>
    </div>
  );
}

interface RowContext {
  readonly rows: readonly LowStockRow[];
}

function LowStockRowItem(props: RowComponentProps<RowContext>): ReactElement | null {
  const { index, style, rows } = props;
  const row = rows[index];
  if (row === undefined) return null;
  return (
    <div
      style={style}
      role="row"
      data-testid={`low-stock-row-${row.productId}`}
    >
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: ROW_GRID_COLUMNS,
          gap: 'var(--space-2)',
          padding: 'var(--space-3) var(--space-4)',
          borderBottom: '1px solid var(--color-border)',
          alignItems: 'center',
          height: '100%',
          boxSizing: 'border-box',
          fontSize: 'var(--text-sm)',
        }}
      >
        <span style={{ color: 'var(--color-muted)' }}>{row.sku}</span>
        <span>{row.name}</span>
        <span
          className="table__num"
          style={{ color: row.onHand === 0 ? 'var(--color-danger)' : 'var(--color-success)' }}
        >
          {formatNumber(row.onHand)}
        </span>
        <span className="table__num">{formatNumber(row.reorderLevel)}</span>
      </div>
    </div>
  );
}
