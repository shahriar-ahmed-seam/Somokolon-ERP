/**
 * Monthly sales report page. Admin-only entry point for the
 * `reports:monthlySales` channel: headline totals only (no
 * per-payment-method breakdown), with CSV / PDF / Both export.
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

import { Alert, Field, Input, PageHeader } from '@renderer/components/ui';
import { formatMoney, formatNumber, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';
import { useAuth } from '@renderer/lib/auth-context';

import {
  ExportButtonRow,
  ReportLoadError,
  ReportLoading,
  TotalsCardGrid,
  formatLocalMonthInput,
  useReportExport,
} from './shared';

import type { MonthlySalesReport } from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

export function MonthlySalesPage(): ReactElement {
  const { session } = useAuth();
  const t = useT();
  if (session?.role !== 'Admin') {
    return (
      <main data-testid="monthly-sales-permission-denied" className="page">
        <Alert tone="danger" title={t('error.permissionDenied')}>
          {t('error.forbidden')}
        </Alert>
      </main>
    );
  }
  return <MonthlySalesPageInner />;
}

function MonthlySalesPageInner(): ReactElement {
  const api = useApi();
  const t = useT();
  const idPrefix = useId();

  const [month, setMonth] = useState<string>(() =>
    formatLocalMonthInput(new Date()),
  );

  const [report, setReport] = useState<MonthlySalesReport | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<ErrorEnvelope | null>(null);

  const epochRef = useRef<number>(0);
  useEffect(() => {
    return () => {
      epochRef.current += 1;
    };
  }, []);

  const fetchReport = useCallback(
    (forMonth: string): void => {
      epochRef.current += 1;
      const myEpoch = epochRef.current;
      setIsLoading(true);
      setLoadError(null);

      void (async () => {
        const result = await api['reports:monthlySales']({ month: forMonth });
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
    fetchReport(month);
  }, [month, fetchReport]);

  const exportFilter = useMemo(() => ({ month }), [month]);
  const exportState = useReportExport({
    reportId: 'monthlySales',
    filter: exportFilter,
  });

  const monthId = `${idPrefix}-month`;

  return (
    <main data-testid="monthly-sales-page" className="page">
      <PageHeader
        title={t('reports.monthly')}
        subtitle="Headline totals for one calendar month (UTC window). Pick a month and use the export buttons to save the underlying detail rows as CSV or PDF."
      />

      <section
        aria-label="Filters"
        style={{ maxWidth: '16rem', marginBottom: 'var(--space-6)' }}
      >
        <Field label={t('reports.month')} htmlFor={monthId}>
          <Input
            id={monthId}
            data-testid="monthly-sales-month"
            type="month"
            value={month}
            onChange={(e) => {
              setMonth(e.target.value);
            }}
          />
        </Field>
      </section>

      {loadError !== null ? (
        <ReportLoadError testId="monthly-sales-load-error" error={loadError} />
      ) : null}

      {isLoading && report === null ? (
        <ReportLoading testId="monthly-sales-loading" />
      ) : null}

      {report !== null ? (
        <TotalsCardGrid
          testId="monthly-sales-totals"
          cards={[
            {
              label: t('reports.salesCount'),
              value: formatNumber(report.salesCount),
              testId: 'monthly-sales-card-count',
            },
            {
              label: t('reports.revenue'),
              value: formatMoney(report.totalRevenue),
              testId: 'monthly-sales-card-revenue',
              accent: true,
            },
            {
              label: t('reports.taxCollected'),
              value: formatMoney(report.totalTax),
              testId: 'monthly-sales-card-tax',
            },
            {
              label: t('reports.discountsGiven'),
              value: formatMoney(report.totalDiscount),
              testId: 'monthly-sales-card-discount',
            },
          ]}
        />
      ) : null}

      <ExportButtonRow
        testIdPrefix="monthly-sales-export"
        state={exportState}
        disabled={isLoading || report === null}
      />
    </main>
  );
}
