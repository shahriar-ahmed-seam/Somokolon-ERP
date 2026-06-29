/**
 * Daily sales report page. Admin-only entry point for the
 * `reports:dailySales` channel: totals cards (sales count, revenue,
 * tax, discount) plus a per-payment-method breakdown table, with CSV /
 * PDF / Both export.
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
  TotalsCardGrid,
  formatLocalDateInput,
  useReportExport,
} from './shared';

import type { DailySalesReport } from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

export function DailySalesPage(): ReactElement {
  const { session } = useAuth();
  const t = useT();
  if (session?.role !== 'Admin') {
    return (
      <main data-testid="daily-sales-permission-denied" className="page">
        <Alert tone="danger" title={t('error.permissionDenied')}>
          {t('error.forbidden')}
        </Alert>
      </main>
    );
  }
  return <DailySalesPageInner />;
}

function DailySalesPageInner(): ReactElement {
  const api = useApi();
  const t = useT();
  const idPrefix = useId();

  const [date, setDate] = useState<string>(() =>
    formatLocalDateInput(new Date()),
  );

  const [report, setReport] = useState<DailySalesReport | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<ErrorEnvelope | null>(null);

  // Epoch counter — drop responses for stale date selections.
  const epochRef = useRef<number>(0);
  useEffect(() => {
    return () => {
      epochRef.current += 1;
    };
  }, []);

  const fetchReport = useCallback(
    (forDate: string): void => {
      epochRef.current += 1;
      const myEpoch = epochRef.current;
      setIsLoading(true);
      setLoadError(null);

      void (async () => {
        const result = await api['reports:dailySales']({ date: forDate });
        if (epochRef.current !== myEpoch) return;
        setIsLoading(false);
        if (!result.ok) {
          setLoadError(result.error);
          setReport(null);
          return;
        }
        setReport(result.value);
      })();
    },
    [api],
  );

  useEffect(() => {
    fetchReport(date);
  }, [date, fetchReport]);

  const exportFilter = useMemo(() => ({ date }), [date]);
  const exportState = useReportExport({
    reportId: 'dailySales',
    filter: exportFilter,
  });

  const dateId = `${idPrefix}-date`;

  return (
    <main data-testid="daily-sales-page" className="page">
      <PageHeader
        title={t('reports.daily')}
        subtitle="Totals and per-payment-method breakdown for one calendar day (UTC window). Pick a date and use the export buttons to save the underlying detail rows as CSV or PDF."
      />

      <section
        aria-label="Filters"
        style={{ maxWidth: '16rem', marginBottom: 'var(--space-6)' }}
      >
        <Field label={t('common.date')} htmlFor={dateId}>
          <Input
            id={dateId}
            data-testid="daily-sales-date"
            type="date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
            }}
          />
        </Field>
      </section>

      {loadError !== null ? (
        <ReportLoadError testId="daily-sales-load-error" error={loadError} />
      ) : null}

      {isLoading && report === null ? (
        <ReportLoading testId="daily-sales-loading" />
      ) : null}

      {report !== null ? (
        <>
          <TotalsCardGrid
            testId="daily-sales-totals"
            cards={[
              {
                label: t('reports.salesCount'),
                value: formatNumber(report.salesCount),
                testId: 'daily-sales-card-count',
              },
              {
                label: t('reports.revenue'),
                value: formatMoney(report.totalRevenue),
                testId: 'daily-sales-card-revenue',
                accent: true,
              },
              {
                label: t('reports.taxCollected'),
                value: formatMoney(report.totalTax),
                testId: 'daily-sales-card-tax',
              },
              {
                label: t('reports.discountsGiven'),
                value: formatMoney(report.totalDiscount),
                testId: 'daily-sales-card-discount',
              },
            ]}
          />

          <PaymentBreakdownTable rows={report.paymentBreakdown} />
        </>
      ) : null}

      <ExportButtonRow
        testIdPrefix="daily-sales-export"
        state={exportState}
        disabled={isLoading || report === null}
      />
    </main>
  );
}

interface PaymentBreakdownTableProps {
  readonly rows: readonly { readonly method: string; readonly amount: string }[];
}

function PaymentBreakdownTable({
  rows,
}: PaymentBreakdownTableProps): ReactElement {
  const t = useT();
  return (
    <section
      aria-label="Payment breakdown"
      style={{ marginBottom: 'var(--space-6)' }}
    >
      <h2
        style={{
          fontSize: 'var(--text-lg)',
          marginBottom: 'var(--space-3)',
        }}
      >
        {t('reports.paymentBreakdown')}
      </h2>
      {rows.length === 0 ? (
        <div data-testid="daily-sales-breakdown-empty">
          <EmptyState title="No payments recorded for this day." />
        </div>
      ) : (
        <table className="table" data-testid="daily-sales-breakdown-table">
          <thead>
            <tr>
              <th>{t('reports.method')}</th>
              <th className="table__num">{t('reports.amount')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.method}
                data-testid={`daily-sales-breakdown-row-${row.method}`}
              >
                <td>{row.method}</td>
                <td className="table__num">{formatMoney(row.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
