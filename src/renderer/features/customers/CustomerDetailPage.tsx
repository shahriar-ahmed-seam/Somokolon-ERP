/**
 * Customer detail page: customer record plus a paginated, cursor-walked
 * page of the customer's sale history via `customers:detail`. Req 7.1,
 * 7.3, 8.3, 16.1, 16.2, 16.3.
 */

import { useCallback, useEffect, useState, type ReactElement } from 'react';

import { Button, EmptyState, Spinner } from '@renderer/components/ui';
import { formatDate, formatDateTime, formatMoney, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';

import type { CustomerDTO, SaleSummaryDTO } from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

export interface CustomerDetailPageProps {
  readonly customerId: string;
  /** Called when the user clicks "Back" to return to the list view. */
  readonly onClose: () => void;
  /**
   * Optional "edit" entry point. When provided, renders an Edit button
   * that hands the loaded customer DTO to the parent. Omitted by callers
   * that lack write permission (Cashier).
   */
  readonly onEdit?: (customer: CustomerDTO) => void;
}

interface DetailState {
  readonly customer: CustomerDTO | null;
  readonly rows: readonly SaleSummaryDTO[];
  readonly nextCursor: string | null;
  readonly totalCount: number | undefined;
  readonly isLoading: boolean;
  readonly error: ErrorEnvelope | null;
}

const HISTORY_PAGE_SIZE = 20;

const HISTORY_GRID_COLUMNS = '12rem 12rem 1fr 8rem';

export function CustomerDetailPage({
  customerId,
  onClose,
  onEdit,
}: CustomerDetailPageProps): ReactElement {
  const t = useT();
  const api = useApi();

  const [state, setState] = useState<DetailState>({
    customer: null,
    rows: [],
    nextCursor: null,
    totalCount: undefined,
    isLoading: false,
    error: null,
  });

  // Single fetch path used by both initial load and "Load more". The
  // customer slice is identical across pages; rows append to the buffer.
  const fetchPage = useCallback(
    async (cursor: string | null, isReset: boolean): Promise<void> => {
      setState((prev) => ({ ...prev, isLoading: true, error: null }));
      const result = await api['customers:detail']({
        id: customerId,
        history: {
          pageSize: HISTORY_PAGE_SIZE,
          withCount: true,
          ...(cursor !== null ? { cursor } : {}),
        },
      });
      if (!result.ok) {
        setState((prev) => ({ ...prev, isLoading: false, error: result.error }));
        return;
      }
      const { customer, history } = result.value;
      setState((prev) => ({
        customer,
        rows: isReset ? [...history.rows] : [...prev.rows, ...history.rows],
        nextCursor: history.nextCursor,
        totalCount: history.totalCount ?? prev.totalCount,
        isLoading: false,
        error: null,
      }));
    },
    [api, customerId],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (cancelled) return;
      await fetchPage(null, true);
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchPage]);

  const loadMore = useCallback((): void => {
    if (state.isLoading || state.nextCursor === null) return;
    void fetchPage(state.nextCursor, false);
  }, [fetchPage, state.isLoading, state.nextCursor]);

  if (state.error !== null && state.customer === null) {
    return <NotFoundOrError error={state.error} onBack={onClose} />;
  }

  if (state.customer === null) {
    return (
      <main className="page" data-testid="customer-detail-loading">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 'var(--space-3)',
            color: 'var(--color-muted)',
            padding: 'var(--space-10)',
          }}
        >
          <Spinner />
          {t('common.loading')}
        </div>
      </main>
    );
  }

  const customer = state.customer;
  const showingLabel =
    state.totalCount !== undefined
      ? `${t('common.showing')} ${String(state.rows.length)} ${t('common.of')} ${String(state.totalCount)}`
      : `${t('common.showing')} ${String(state.rows.length)}${state.nextCursor === null ? '' : '+'}`;

  return (
    <main data-testid="customer-detail-page" className="page">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 'var(--space-4)',
          marginBottom: 'var(--space-6)',
        }}
      >
        <Button
          type="button"
          variant="secondary"
          onClick={onClose}
          data-testid="customer-detail-back"
        >
          {t('common.back')}
        </Button>
        {onEdit !== undefined ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              onEdit(customer);
            }}
            data-testid="customer-detail-edit"
          >
            {t('common.edit')}
          </Button>
        ) : null}
      </div>

      <section
        aria-label="Customer"
        data-testid="customer-detail-card"
        className="card card--pad"
        style={{ marginBottom: 'var(--space-6)' }}
      >
        <h1
          style={{ marginBottom: 'var(--space-3)' }}
          data-testid="customer-detail-name"
        >
          {customer.name}
        </h1>
        <dl
          style={{
            display: 'grid',
            gridTemplateColumns: '8rem 1fr',
            gap: 'var(--space-2)',
            margin: 0,
          }}
        >
          <dt style={{ color: 'var(--color-muted)' }}>{t('common.phone')}</dt>
          <dd style={{ margin: 0 }} data-testid="customer-detail-phone">
            {customer.phone ?? '—'}
          </dd>
          <dt style={{ color: 'var(--color-muted)' }}>{t('common.created')}</dt>
          <dd
            style={{ margin: 0 }}
            data-testid="customer-detail-created"
            title={customer.createdAt}
          >
            {formatDate(customer.createdAt)}
          </dd>
        </dl>
      </section>

      <section aria-label="Sale history">
        <h2 style={{ fontSize: 'var(--text-lg)', marginBottom: 'var(--space-2)' }}>
          Sale history
        </h2>
        <p style={{ color: 'var(--color-muted)', marginTop: 0, marginBottom: 'var(--space-3)' }}>
          {showingLabel}
        </p>

        {state.rows.length === 0 && !state.isLoading ? (
          <div data-testid="customer-detail-history-empty">
            <EmptyState title="No sales recorded for this customer yet." />
          </div>
        ) : (
          <SaleHistoryTable rows={state.rows} />
        )}

        {state.error !== null && state.customer !== null ? (
          <div
            role="alert"
            data-testid="customer-detail-history-error"
            className="alert alert--danger"
            style={{ marginTop: 'var(--space-2)' }}
          >
            {state.error.code}: {state.error.message}
          </div>
        ) : null}

        {state.nextCursor !== null ? (
          <div style={{ marginTop: 'var(--space-3)', textAlign: 'center' }}>
            <Button
              type="button"
              variant="secondary"
              onClick={loadMore}
              disabled={state.isLoading}
              loading={state.isLoading}
              data-testid="customer-detail-load-more"
            >
              {t('common.loadMore')}
            </Button>
          </div>
        ) : null}
      </section>
    </main>
  );
}

interface SaleHistoryTableProps {
  readonly rows: readonly SaleSummaryDTO[];
}

function SaleHistoryTable({ rows }: SaleHistoryTableProps): ReactElement {
  const t = useT();
  return (
    <div
      role="table"
      data-testid="customer-detail-history-table"
      style={{
        border: '1px solid var(--color-border)',
        borderRadius: 'var(--radius-lg)',
        overflow: 'hidden',
      }}
    >
      <div
        role="row"
        style={{
          display: 'grid',
          gridTemplateColumns: HISTORY_GRID_COLUMNS,
          gap: 'var(--space-2)',
          padding: 'var(--space-3) var(--space-4)',
          fontWeight: 600,
          fontSize: 'var(--text-sm)',
          color: 'var(--color-muted)',
          background: 'var(--color-surface)',
          borderBottom: '1px solid var(--color-border)',
        }}
      >
        <span>{t('common.date')}</span>
        <span>{t('common.invoice')}</span>
        <span>{t('common.cashier')}</span>
        <span style={{ textAlign: 'right' }}>{t('common.total')}</span>
      </div>
      {rows.map((r) => (
        <div
          key={r.id}
          role="row"
          data-testid={`customer-detail-history-row-${r.id}`}
          style={{
            display: 'grid',
            gridTemplateColumns: HISTORY_GRID_COLUMNS,
            gap: 'var(--space-2)',
            padding: 'var(--space-3) var(--space-4)',
            borderBottom: '1px solid var(--color-border)',
          }}
        >
          <span title={r.createdAt}>{formatDateTime(r.createdAt)}</span>
          <span style={{ color: 'var(--color-muted)' }}>{r.serialNo}</span>
          <span style={{ color: 'var(--color-muted)' }}>{r.cashierName}</span>
          <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
            {formatMoney(r.grandTotal)}
          </span>
        </div>
      ))}
    </div>
  );
}

interface NotFoundOrErrorProps {
  readonly error: ErrorEnvelope;
  readonly onBack: () => void;
}

function NotFoundOrError({ error, onBack }: NotFoundOrErrorProps): ReactElement {
  const t = useT();
  const isNotFound =
    error.code === 'FK_VIOLATION' &&
    (error.details as { reason?: unknown } | undefined)?.reason === 'not_found';

  return (
    <main role="alert" data-testid="customer-detail-error" className="page">
      <EmptyState
        title={isNotFound ? 'Customer not found' : 'Failed to load customer'}
        description={isNotFound ? 'The customer may have been deleted.' : error.message}
        action={
          <Button
            type="button"
            variant="secondary"
            onClick={onBack}
            data-testid="customer-detail-error-back"
          >
            {t('common.back')}
          </Button>
        }
      />
    </main>
  );
}
