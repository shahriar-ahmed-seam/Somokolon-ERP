import {
  useCallback,
  useEffect,
  useState,
  type ReactElement,
} from 'react';

import {
  Alert,
  Button,
  Card,
  EmptyState,
  PageHeader,
  Spinner,
} from '@renderer/components/ui';
import { formatDate, formatMoney, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';

import type { PurchaseSummaryDTO, SupplierDTO } from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

export interface SupplierDetailPageProps {
  readonly supplierId: string;
  /** Called when the user clicks "Back" to return to the list view. */
  readonly onClose: () => void;
  /**
   * Optional "edit" entry point. When provided, renders an Edit button
   * in the header that hands the loaded supplier DTO to the parent.
   */
  readonly onEdit?: (supplier: SupplierDTO) => void;
}

interface DetailState {
  readonly supplier: SupplierDTO | null;
  readonly rows: readonly PurchaseSummaryDTO[];
  readonly nextCursor: string | null;
  readonly totalCount: number | undefined;
  readonly isLoading: boolean;
  readonly error: ErrorEnvelope | null;
}

const HISTORY_PAGE_SIZE = 20;

export function SupplierDetailPage({
  supplierId,
  onClose,
  onEdit,
}: SupplierDetailPageProps): ReactElement {
  const api = useApi();
  const t = useT();

  const [state, setState] = useState<DetailState>({
    supplier: null,
    rows: [],
    nextCursor: null,
    totalCount: undefined,
    isLoading: false,
    error: null,
  });

  // Single fetch path used by both initial load and "Load more". The
  // supplier slice on the response is identical across pages; the rows
  // append to the accumulated buffer.
  const fetchPage = useCallback(
    async (cursor: string | null, isReset: boolean): Promise<void> => {
      setState((prev) => ({ ...prev, isLoading: true, error: null }));
      const result = await api['suppliers:detail']({
        id: supplierId,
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
      const { supplier, history } = result.value;
      setState((prev) => ({
        supplier,
        rows: isReset ? [...history.rows] : [...prev.rows, ...history.rows],
        nextCursor: history.nextCursor,
        totalCount: history.totalCount ?? prev.totalCount,
        isLoading: false,
        error: null,
      }));
    },
    [api, supplierId],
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

  if (state.error !== null && state.supplier === null) {
    return <NotFoundOrError error={state.error} onBack={onClose} />;
  }

  if (state.supplier === null) {
    return (
      <main className="page" data-testid="supplier-detail-loading">
        <Spinner label={t('common.loading')} />
      </main>
    );
  }

  const supplier = state.supplier;
  const showingLabel =
    state.totalCount !== undefined
      ? `${t('common.showing')} ${String(state.rows.length)} ${t('common.of')} ${String(state.totalCount)}`
      : `${t('common.showing')} ${String(state.rows.length)}${state.nextCursor === null ? '' : '+'}`;

  return (
    <main className="page">
      <PageHeader
        title={t('suppliers.detail')}
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              data-testid="supplier-detail-back"
            >
              {t('common.back')}
            </Button>
            {onEdit !== undefined ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  onEdit(supplier);
                }}
                data-testid="supplier-detail-edit"
              >
                {t('common.edit')}
              </Button>
            ) : null}
          </>
        }
      />

      <Card
        aria-label="Supplier"
        data-testid="supplier-detail-card"
        style={{ marginBottom: 'var(--space-6)' }}
      >
        <h2
          data-testid="supplier-detail-name"
          style={{ marginBottom: 'var(--space-3)' }}
        >
          {supplier.name}
        </h2>
        <dl
          style={{
            display: 'grid',
            gridTemplateColumns: '8rem 1fr',
            gap: 'var(--space-2)',
            margin: 0,
          }}
        >
          <dt style={{ color: 'var(--color-muted)' }}>{t('common.phone')}</dt>
          <dd style={{ margin: 0 }} data-testid="supplier-detail-phone">
            {supplier.phone ?? '—'}
          </dd>
          <dt style={{ color: 'var(--color-muted)' }}>{t('common.address')}</dt>
          <dd style={{ margin: 0 }} data-testid="supplier-detail-address">
            {supplier.address ?? '—'}
          </dd>
        </dl>
      </Card>

      <section aria-label="Purchase history">
        <h2 style={{ fontSize: 'var(--text-lg)', marginBottom: 'var(--space-2)' }}>
          {t('suppliers.history')}
        </h2>
        <p
          style={{
            color: 'var(--color-muted)',
            marginTop: 0,
            marginBottom: 'var(--space-3)',
          }}
        >
          {showingLabel}
        </p>

        {state.rows.length === 0 && !state.isLoading ? (
          <div data-testid="supplier-detail-history-empty">
            <EmptyState title={t('purchases.empty')} />
          </div>
        ) : (
          <PurchaseHistoryTable rows={state.rows} />
        )}

        {state.error !== null && state.supplier !== null ? (
          <div
            data-testid="supplier-detail-history-error"
            style={{ marginTop: 'var(--space-2)' }}
          >
            <Alert tone="danger">
              {state.error.code}: {state.error.message}
            </Alert>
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
              data-testid="supplier-detail-load-more"
            >
              {state.isLoading ? t('common.loading') : t('common.loadMore')}
            </Button>
          </div>
        ) : null}
      </section>
    </main>
  );
}

interface PurchaseHistoryTableProps {
  readonly rows: readonly PurchaseSummaryDTO[];
}

function PurchaseHistoryTable({ rows }: PurchaseHistoryTableProps): ReactElement {
  const t = useT();
  return (
    <table className="table" data-testid="supplier-detail-history-table">
      <thead>
        <tr>
          <th>{t('common.date')}</th>
          <th>{t('purchases.invoiceNo')}</th>
          <th className="table__num">{t('purchases.items')}</th>
          <th className="table__num">{t('common.total')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} data-testid={`supplier-detail-history-row-${r.id}`}>
            <td title={r.createdAt}>{formatDate(r.createdAt)}</td>
            <td>{r.invoiceNo ?? '—'}</td>
            <td className="table__num">{r.itemCount}</td>
            <td className="table__num">{formatMoney(r.total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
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
    <main className="page" data-testid="supplier-detail-error">
      <Alert
        tone="danger"
        title={isNotFound ? 'Supplier not found' : 'Failed to load supplier'}
      >
        {isNotFound ? 'The supplier may have been deleted.' : error.message}
      </Alert>
      <div style={{ marginTop: 'var(--space-4)' }}>
        <Button
          type="button"
          variant="secondary"
          onClick={onBack}
          data-testid="supplier-detail-error-back"
        >
          {t('common.back')}
        </Button>
      </div>
    </main>
  );
}
