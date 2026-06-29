/**
 * Top-selling report page. Admin-only entry point for the
 * `reports:topSelling` channel: products ranked by units sold within an
 * inclusive date range (default last 30 days), with CSV / PDF / Both
 * export. The preview is row-virtualized.
 */

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { List, type RowComponentProps } from 'react-window';

import {
  Alert,
  EmptyState,
  Field,
  Input,
  PageHeader,
} from '@renderer/components/ui';
import { formatMoney, formatNumber, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';
import { useAuth } from '@renderer/lib/auth-context';

import {
  ExportButtonRow,
  ReportLoadError,
  ReportLoading,
  formatLocalDateInput,
  subtractDays,
  useReportExport,
} from './shared';

import type { TopSellingRow } from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

const ROW_HEIGHT = 44;
const TABLE_HEIGHT = 480;
const ROW_GRID_COLUMNS = '12rem 1fr 8rem 8rem';

const DEFAULT_RANGE_DAYS = 30;

export function TopSellingReportPage(): ReactElement {
  const { session } = useAuth();
  const t = useT();
  if (session?.role !== 'Admin') {
    return (
      <main data-testid="top-selling-permission-denied" className="page">
        <Alert tone="danger" title={t('error.permissionDenied')}>
          {t('error.forbidden')}
        </Alert>
      </main>
    );
  }
  return <TopSellingReportPageInner />;
}

function TopSellingReportPageInner(): ReactElement {
  const api = useApi();
  const t = useT();
  const idPrefix = useId();

  // Default range: last 30 days inclusive of today. Computed once via
  // `useState` initializers so the values do not roll over at midnight.
  const [dateFrom, setDateFrom] = useState<string>(() => {
    const today = new Date();
    return formatLocalDateInput(subtractDays(today, DEFAULT_RANGE_DAYS - 1));
  });
  const [dateTo, setDateTo] = useState<string>(() =>
    formatLocalDateInput(new Date()),
  );

  const [rows, setRows] = useState<readonly TopSellingRow[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<ErrorEnvelope | null>(null);

  const epochRef = useRef<number>(0);
  useEffect(() => {
    return () => {
      epochRef.current += 1;
    };
  }, []);

  const fetchReport = useCallback(
    (from: string, to: string): void => {
      epochRef.current += 1;
      const myEpoch = epochRef.current;
      setIsLoading(true);
      setLoadError(null);

      void (async () => {
        const result = await api['reports:topSelling']({
          dateFrom: from,
          dateTo: to,
        });
        if (epochRef.current !== myEpoch) return;
        setIsLoading(false);
        if (!result.ok) {
          setLoadError(result.error);
          setRows([]);
          return;
        }
        setRows(result.value.rows);
      })();
    },
    [api],
  );

  useEffect(() => {
    fetchReport(dateFrom, dateTo);
  }, [dateFrom, dateTo, fetchReport]);

  const exportFilter = useMemo(
    () => ({ dateFrom, dateTo }),
    [dateFrom, dateTo],
  );
  const exportState = useReportExport({
    reportId: 'topSelling',
    filter: exportFilter,
  });

  const rowProps = useMemo<RowContext>(() => ({ rows }), [rows]);

  const fromId = `${idPrefix}-from`;
  const toId = `${idPrefix}-to`;

  return (
    <main data-testid="top-selling-page" className="page">
      <PageHeader
        title={t('reports.topSelling')}
        subtitle="Products ranked by units sold within the selected date range. The default range is the last 30 days."
      />

      <section
        aria-label="Filters"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 'var(--space-4)',
          marginBottom: 'var(--space-6)',
        }}
      >
        <div style={{ flex: '1 1 12rem', maxWidth: '16rem' }}>
          <Field label={t('common.from')} htmlFor={fromId}>
            <Input
              id={fromId}
              data-testid="top-selling-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
              }}
            />
          </Field>
        </div>
        <div style={{ flex: '1 1 12rem', maxWidth: '16rem' }}>
          <Field label={t('common.to')} htmlFor={toId}>
            <Input
              id={toId}
              data-testid="top-selling-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
              }}
            />
          </Field>
        </div>
      </section>

      {loadError !== null ? (
        <ReportLoadError testId="top-selling-load-error" error={loadError} />
      ) : null}

      {isLoading && rows.length === 0 ? (
        <ReportLoading testId="top-selling-loading" />
      ) : null}

      {rows.length === 0 && !isLoading && loadError === null ? (
        <div data-testid="top-selling-empty">
          <EmptyState
            title="No sales in this range"
            description="No products were sold between the selected dates."
          />
        </div>
      ) : null}

      {rows.length > 0 ? (
        <>
          <TopSellingTableHeader />
          <List<RowContext>
            rowComponent={TopSellingRowItem}
            rowCount={rows.length}
            rowHeight={ROW_HEIGHT}
            rowProps={rowProps}
            defaultHeight={TABLE_HEIGHT}
            style={{ height: TABLE_HEIGHT }}
            data-testid="top-selling-virtualized-list"
          />
        </>
      ) : null}

      <ExportButtonRow
        testIdPrefix="top-selling-export"
        state={exportState}
        disabled={isLoading}
      />
    </main>
  );
}

function TopSellingTableHeader(): ReactElement {
  const t = useT();
  return (
    <div
      role="row"
      data-testid="top-selling-table-header"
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
      <span style={{ textAlign: 'right' }}>{t('reports.unitsSold')}</span>
      <span style={{ textAlign: 'right' }}>{t('reports.revenue')}</span>
    </div>
  );
}

interface RowContext {
  readonly rows: readonly TopSellingRow[];
}

function TopSellingRowItem(props: RowComponentProps<RowContext>): ReactElement | null {
  const { index, style, rows } = props;
  const row = rows[index];
  if (row === undefined) return null;
  return (
    <div
      style={style}
      role="row"
      data-testid={`top-selling-row-${row.productId}`}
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
        <span className="table__num">{formatNumber(row.unitsSold)}</span>
        <span className="table__num">{formatMoney(row.revenue)}</span>
      </div>
    </div>
  );
}
