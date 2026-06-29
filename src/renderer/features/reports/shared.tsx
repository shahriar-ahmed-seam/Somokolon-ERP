/**
 * Shared building blocks for the four report pages: totals card grid,
 * inline status surfaces, and the CSV / PDF / Both export row driven by
 * the `reports:export` channel. Lifting these here keeps every page
 * focused on its own data shape and filter envelope.
 */

import {
  useCallback,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';

import { Alert, Button, Card, Spinner } from '@renderer/components/ui';
import { formatNumber, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';

import type {
  ReportExportFormat,
  ReportExportRequest,
  ReportExportResponse,
} from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------

/**
 * Format a `Date` as the local-timezone `YYYY-MM-DD` string a native
 * `<input type="date">` accepts.
 */
export function formatLocalDateInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${String(year).padStart(4, '0')}-${month}-${day}`;
}

/** Format a `Date` as the local-timezone `YYYY-MM` string. */
export function formatLocalMonthInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${String(year).padStart(4, '0')}-${month}`;
}

/** Subtract `days` from a date. */
export function subtractDays(date: Date, days: number): Date {
  const next = new Date(date.getTime());
  next.setDate(next.getDate() - days);
  return next;
}

// ---------------------------------------------------------------------------
// Status surfaces
// ---------------------------------------------------------------------------

interface ReportLoadErrorProps {
  readonly testId: string;
  readonly error: ErrorEnvelope;
}

export function ReportLoadError({
  testId,
  error,
}: ReportLoadErrorProps): ReactElement {
  return (
    <div data-testid={testId} style={{ marginBottom: 'var(--space-6)' }}>
      <Alert tone="danger" title={`Failed to load report (${error.code})`}>
        {error.message}
      </Alert>
    </div>
  );
}

interface ReportLoadingProps {
  readonly testId: string;
}

export function ReportLoading({ testId }: ReportLoadingProps): ReactElement {
  const t = useT();
  return (
    <div
      data-testid={testId}
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 'var(--space-2)',
        color: 'var(--color-muted)',
        marginBottom: 'var(--space-6)',
      }}
    >
      <Spinner />
      <span>{t('common.loading')}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// TotalsCardGrid
// ---------------------------------------------------------------------------

export interface TotalsCard {
  readonly label: string;
  readonly value: string;
  readonly testId: string;
  readonly accent?: boolean;
}

interface TotalsCardGridProps {
  readonly testId: string;
  readonly cards: readonly TotalsCard[];
}

export function TotalsCardGrid({
  testId,
  cards,
}: TotalsCardGridProps): ReactElement {
  return (
    <section
      aria-label="Totals"
      data-testid={testId}
      className="stat-grid"
      style={{ marginBottom: 'var(--space-8)' }}
    >
      {cards.map((c) => (
        <Card key={c.label} data-testid={c.testId} className="stat">
          <div className="stat__label">{c.label}</div>
          <div
            className={
              c.accent === true ? 'stat__value stat__value--accent' : 'stat__value'
            }
          >
            {c.value}
          </div>
        </Card>
      ))}
    </section>
  );
}

// ---------------------------------------------------------------------------
// useReportExport
// ---------------------------------------------------------------------------

export interface UseReportExportInput {
  readonly reportId: ReportExportRequest['reportId'];
  readonly filter?: ReportExportRequest['filter'];
}

export interface ReportExportSuccessNotice {
  readonly format: ReportExportFormat | 'both';
  readonly response: ReportExportResponse;
}

export interface UseReportExportResult {
  readonly isExporting: boolean;
  /** Format currently in flight, or `null` when idle. */
  readonly inFlight: ReportExportFormat | 'both' | null;
  readonly success: ReportExportSuccessNotice | null;
  readonly error: ErrorEnvelope | null;
  readonly run: (format: ReportExportFormat | 'both') => void;
  readonly reset: () => void;
}

/**
 * Drive the `reports:export` channel for a given `reportId` / `filter`
 * envelope. The hook keeps a single in-flight slot so overlapping
 * exports against the same window cannot fire. `paths` is intentionally
 * omitted — the main process opens a save dialog for each output.
 */
export function useReportExport(input: UseReportExportInput): UseReportExportResult {
  const api = useApi();
  const [inFlight, setInFlight] = useState<ReportExportFormat | 'both' | null>(null);
  const [success, setSuccess] = useState<ReportExportSuccessNotice | null>(null);
  const [error, setError] = useState<ErrorEnvelope | null>(null);

  const reset = useCallback((): void => {
    setSuccess(null);
    setError(null);
  }, []);

  const run = useCallback(
    (format: ReportExportFormat | 'both'): void => {
      if (inFlight !== null) return;
      const request: ReportExportRequest = {
        reportId: input.reportId,
        format: format === 'both' ? ['csv', 'pdf'] : format,
        ...(input.filter !== undefined ? { filter: input.filter } : {}),
      };
      setInFlight(format);
      setSuccess(null);
      setError(null);
      void (async () => {
        try {
          const result = await api['reports:export'](request);
          if (result.ok) {
            setSuccess({ format, response: result.value });
          } else {
            setError(result.error);
          }
        } finally {
          setInFlight(null);
        }
      })();
    },
    [api, inFlight, input.filter, input.reportId],
  );

  return {
    isExporting: inFlight !== null,
    inFlight,
    success,
    error,
    run,
    reset,
  };
}

// ---------------------------------------------------------------------------
// ExportButtonRow
// ---------------------------------------------------------------------------

interface ExportButtonRowProps {
  readonly testIdPrefix: string;
  readonly state: UseReportExportResult;
  /**
   * When true, all three buttons are disabled (the page is still
   * loading the underlying report or the report is empty). The hook is
   * also disabled internally while a request is in flight.
   */
  readonly disabled?: boolean;
}

export function ExportButtonRow({
  testIdPrefix,
  state,
  disabled = false,
}: ExportButtonRowProps): ReactElement {
  const t = useT();
  const isAnyDisabled = disabled || state.isExporting;

  return (
    <section aria-label="Export" style={{ marginTop: 'var(--space-6)' }}>
      <div
        style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}
      >
        <Button
          type="button"
          variant="secondary"
          data-testid={`${testIdPrefix}-csv`}
          disabled={isAnyDisabled}
          loading={state.inFlight === 'csv'}
          onClick={() => {
            state.run('csv');
          }}
        >
          {t('reports.exportCsv')}
        </Button>
        <Button
          type="button"
          variant="secondary"
          data-testid={`${testIdPrefix}-pdf`}
          disabled={isAnyDisabled}
          loading={state.inFlight === 'pdf'}
          onClick={() => {
            state.run('pdf');
          }}
        >
          {t('reports.exportPdf')}
        </Button>
        <Button
          type="button"
          variant="secondary"
          data-testid={`${testIdPrefix}-both`}
          disabled={isAnyDisabled}
          loading={state.inFlight === 'both'}
          onClick={() => {
            state.run('both');
          }}
        >
          {t('reports.exportBoth')}
        </Button>
      </div>

      {state.success !== null ? (
        <ExportSuccessNotice
          testId={`${testIdPrefix}-success`}
          notice={state.success}
        />
      ) : null}

      {state.error !== null ? (
        <ExportErrorNotice
          testId={`${testIdPrefix}-error`}
          error={state.error}
        />
      ) : null}
    </section>
  );
}

interface ExportSuccessNoticeProps {
  readonly testId: string;
  readonly notice: ReportExportSuccessNotice;
}

function ExportSuccessNotice({
  testId,
  notice,
}: ExportSuccessNoticeProps): ReactElement {
  const t = useT();
  const { response } = notice;
  const paths: ReactNode[] = [];
  if (typeof response.path === 'string') paths.push(response.path);
  if (typeof response.csvPath === 'string') paths.push(response.csvPath);
  if (typeof response.pdfPath === 'string') paths.push(response.pdfPath);
  return (
    <div
      data-testid={testId}
      style={{ marginTop: 'var(--space-3)' }}
    >
      <Alert tone="success" title={t('reports.exportDone')}>
        <span>
          {formatNumber(response.rowCount)} row
          {response.rowCount === 1 ? '' : 's'} exported.
        </span>
        {paths.length > 0 ? (
          <ul style={{ margin: 'var(--space-2) 0 0', paddingLeft: 'var(--space-5)' }}>
            {paths.map((p, i) => (
              <li key={i} style={{ wordBreak: 'break-all' }}>
                <code>{p}</code>
              </li>
            ))}
          </ul>
        ) : null}
      </Alert>
    </div>
  );
}

interface ExportErrorNoticeProps {
  readonly testId: string;
  readonly error: ErrorEnvelope;
}

function ExportErrorNotice({
  testId,
  error,
}: ExportErrorNoticeProps): ReactElement {
  const t = useT();
  const isCanceled = error.code === 'USER_CANCELED';
  return (
    <div data-testid={testId} style={{ marginTop: 'var(--space-3)' }}>
      <Alert
        tone={isCanceled ? 'info' : 'danger'}
        title={
          isCanceled
            ? t('reports.exportCanceled')
            : `Export failed (${error.code})`
        }
      >
        {isCanceled ? 'No file was written.' : error.message}
      </Alert>
    </div>
  );
}
