/**
 * Purchases list page: read-only browser of recent purchases driving
 * the shared `<VirtualizedTable>` against `purchases:list`, with a
 * supplier picker and date-range filters. Validates: Requirements 5.1,
 * 5.2, 5.3, 16.1, 16.3, 16.5.
 */

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type CSSProperties,
  type ReactElement,
} from 'react';

import { Button, EmptyState, Field, Input, PageHeader } from '@renderer/components/ui';
import { VirtualizedTable } from '@renderer/components/VirtualizedTable';
import { formatDateTime, formatMoney, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';

import type {
  PurchaseSummaryDTO,
  PurchasesFilter,
  SupplierDTO,
} from '@shared/dto/index';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Debounce window for the supplier typeahead. */
const SEARCH_DEBOUNCE_MS = 250;

/** Bound on the typeahead result list. */
const SEARCH_PAGE_SIZE = 20;

/** Per-row height in CSS pixels. Matches the grid header below. */
const ROW_HEIGHT = 48;

/** Visible-window height for the virtualized list. */
const TABLE_HEIGHT = 560;

/** Page size sent to `purchases:list`. Server-side default is 50. */
const PAGE_SIZE = 50;

/** Grid column template shared by header + rows. */
const ROW_GRID_COLUMNS = '12rem 1fr 10rem 6rem 8rem';

/** Shared style for a full-width, left-aligned typeahead result button. */
const typeaheadOptionStyle: CSSProperties = {
  display: 'block',
  width: '100%',
  textAlign: 'left',
  padding: 'var(--space-2) var(--space-3)',
  background: 'transparent',
  border: 'none',
  borderBottom: '1px solid var(--color-border)',
  cursor: 'pointer',
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function PurchasesListPage(): ReactElement {
  const api = useApi();
  const t = useT();
  const idPrefix = useId();

  // ----- Filter state ----------------------------------------------------
  const [supplier, setSupplier] = useState<SupplierDTO | null>(null);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // ----- Supplier typeahead state ----------------------------------------
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [results, setResults] = useState<readonly SupplierDTO[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  // Debounce supplier search.
  useEffect(() => {
    if (query === debouncedQuery) return undefined;
    const handle = setTimeout(() => {
      setDebouncedQuery(query);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [query, debouncedQuery]);

  // Run the supplier search against `suppliers:list` once the debounced
  // query settles. Skip when a supplier is selected or the query is empty.
  useEffect(() => {
    if (supplier !== null) return undefined;
    const trimmed = debouncedQuery.trim();
    if (trimmed.length === 0) {
      setResults([]);
      setIsSearching(false);
      return undefined;
    }
    let cancelled = false;
    setIsSearching(true);
    void (async () => {
      const result = await api['suppliers:list']({
        search: trimmed,
        pageSize: SEARCH_PAGE_SIZE,
      });
      if (cancelled) return;
      setIsSearching(false);
      if (result.ok) {
        setResults(result.value.rows);
      } else {
        setResults([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, debouncedQuery, supplier]);

  const selectSupplier = useCallback((s: SupplierDTO): void => {
    setSupplier(s);
    setQuery('');
    setDebouncedQuery('');
    setResults([]);
  }, []);

  const clearSupplier = useCallback((): void => {
    setSupplier(null);
  }, []);

  // ----- Filter envelope -------------------------------------------------
  // Date inputs return `YYYY-MM-DD` strings; widen to ISO 8601 timestamps
  // at the day boundary so the server-side `[gte, lte]` window covers the
  // whole selected day inclusively.
  const filter = useMemo<PurchasesFilter | undefined>(() => {
    const f: { supplierId?: string; dateFrom?: string; dateTo?: string } = {};
    if (supplier !== null) f.supplierId = supplier.id;
    if (dateFrom !== '') f.dateFrom = `${dateFrom}T00:00:00.000Z`;
    if (dateTo !== '') f.dateTo = `${dateTo}T23:59:59.999Z`;
    return Object.keys(f).length === 0 ? undefined : f;
  }, [dateFrom, dateTo, supplier]);

  // ----- Row renderer ----------------------------------------------------
  const renderRow = useCallback(
    (row: PurchaseSummaryDTO): ReactElement => <PurchaseRow row={row} />,
    [],
  );

  // ----- Render ----------------------------------------------------------
  return (
    <main data-testid="purchases-list-page" className="page">
      <PageHeader title={t('purchases.title')} subtitle={t('purchases.subtitle')} />

      <section
        aria-label="Filters"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(16rem, 1fr) 10rem 10rem',
          gap: 'var(--space-3)',
          alignItems: 'end',
          marginBottom: 'var(--space-4)',
        }}
      >
        <div>
          <label
            htmlFor={`${idPrefix}-supplier-search`}
            className="field__label"
            style={{ display: 'block', marginBottom: 'var(--space-1)' }}
          >
            {t('purchases.supplier')}
          </label>
          {supplier === null ? (
            <SupplierTypeahead
              inputId={`${idPrefix}-supplier-search`}
              query={query}
              onQueryChange={setQuery}
              results={results}
              isSearching={isSearching}
              onSelect={selectSupplier}
            />
          ) : (
            <SelectedSupplierCard supplier={supplier} onClear={clearSupplier} />
          )}
        </div>

        <Field label={t('common.from')} htmlFor={`${idPrefix}-date-from`}>
          <Input
            id={`${idPrefix}-date-from`}
            data-testid="purchases-date-from"
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
            }}
          />
        </Field>

        <Field label={t('common.to')} htmlFor={`${idPrefix}-date-to`}>
          <Input
            id={`${idPrefix}-date-to`}
            data-testid="purchases-date-to"
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
            }}
          />
        </Field>
      </section>

      <PurchasesTableHeader />

      <VirtualizedTable
        channel="purchases:list"
        pageSize={PAGE_SIZE}
        withCount
        {...(filter !== undefined ? { filter } : {})}
        rowHeight={ROW_HEIGHT}
        height={TABLE_HEIGHT}
        renderRow={renderRow}
        emptyState={
          <div data-testid="purchases-empty">
            <EmptyState title={t('purchases.empty')} />
          </div>
        }
      />
    </main>
  );
}

// ---------------------------------------------------------------------------
// Static column header
// ---------------------------------------------------------------------------

function PurchasesTableHeader(): ReactElement {
  const t = useT();
  return (
    <div
      role="row"
      data-testid="purchases-table-header"
      style={{
        display: 'grid',
        gridTemplateColumns: ROW_GRID_COLUMNS,
        gap: 'var(--space-2)',
        padding: 'var(--space-2) var(--space-3)',
        fontWeight: 600,
        fontSize: 'var(--text-sm)',
        color: 'var(--color-muted)',
        borderBottom: '1px solid var(--color-border)',
        background: 'var(--color-surface)',
      }}
    >
      <span>{t('common.created')}</span>
      <span>{t('purchases.supplier')}</span>
      <span>Invoice #</span>
      <span style={{ textAlign: 'right' }}>{t('purchases.items')}</span>
      <span style={{ textAlign: 'right' }}>{t('common.total')}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Purchase row (read-only)
// ---------------------------------------------------------------------------

interface PurchaseRowProps {
  readonly row: PurchaseSummaryDTO;
}

function PurchaseRow({ row }: PurchaseRowProps): ReactElement {
  return (
    <div
      role="row"
      data-testid={`purchases-row-${row.id}`}
      data-purchase-id={row.id}
      style={{
        display: 'grid',
        gridTemplateColumns: ROW_GRID_COLUMNS,
        gap: 'var(--space-2)',
        padding: 'var(--space-2) var(--space-3)',
        borderBottom: '1px solid var(--color-border)',
        alignItems: 'center',
        height: '100%',
        boxSizing: 'border-box',
      }}
    >
      <span title={row.createdAt}>{formatDateTime(row.createdAt)}</span>
      <span>{row.supplierName}</span>
      <span style={{ color: 'var(--color-muted)' }}>{row.invoiceNo ?? '—'}</span>
      <span style={{ textAlign: 'right' }}>{row.itemCount}</span>
      <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
        {formatMoney(row.total)}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Supplier typeahead
// ---------------------------------------------------------------------------

interface SupplierTypeaheadProps {
  readonly inputId: string;
  readonly query: string;
  readonly onQueryChange: (next: string) => void;
  readonly results: readonly SupplierDTO[];
  readonly isSearching: boolean;
  readonly onSelect: (supplier: SupplierDTO) => void;
}

function SupplierTypeahead({
  inputId,
  query,
  onQueryChange,
  results,
  isSearching,
  onSelect,
}: SupplierTypeaheadProps): ReactElement {
  const t = useT();
  const showResults = query.trim().length > 0;
  return (
    <div>
      <Input
        id={inputId}
        data-testid="purchases-supplier-search"
        type="search"
        autoComplete="off"
        placeholder={t('purchases.searchSuppliers')}
        value={query}
        onChange={(e) => {
          onQueryChange(e.target.value);
        }}
      />
      {showResults ? (
        <ul
          role="listbox"
          aria-label="Supplier search results"
          data-testid="purchases-supplier-results"
          className="card"
          style={{
            listStyle: 'none',
            margin: 'var(--space-1) 0 0',
            padding: 0,
            maxHeight: '14rem',
            overflowY: 'auto',
          }}
        >
          {isSearching && results.length === 0 ? (
            <li
              data-testid="purchases-supplier-results-loading"
              style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
            >
              {t('common.searching')}
            </li>
          ) : null}
          {!isSearching && results.length === 0 ? (
            <li
              data-testid="purchases-supplier-results-empty"
              style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
            >
              {t('purchases.noMatchingSuppliers')}
            </li>
          ) : null}
          {results.map((s) => (
            <li key={s.id} role="option" aria-selected="false">
              <button
                type="button"
                data-testid={`purchases-supplier-result-${s.id}`}
                onClick={() => {
                  onSelect(s);
                }}
                style={typeaheadOptionStyle}
              >
                <strong>{s.name}</strong>
                {s.phone !== null ? (
                  <span style={{ color: 'var(--color-muted)', marginLeft: 'var(--space-2)' }}>
                    {s.phone}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

interface SelectedSupplierCardProps {
  readonly supplier: SupplierDTO;
  readonly onClear: () => void;
}

function SelectedSupplierCard({
  supplier,
  onClear,
}: SelectedSupplierCardProps): ReactElement {
  const t = useT();
  return (
    <div
      data-testid="purchases-supplier-selected"
      className="card"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 'var(--space-2)',
        padding: 'var(--space-2) var(--space-3)',
      }}
    >
      <div>
        <strong data-testid="purchases-supplier-selected-name">
          {supplier.name}
        </strong>
        {supplier.phone !== null ? (
          <div style={{ color: 'var(--color-muted)', fontSize: 'var(--text-sm)' }}>
            {supplier.phone}
          </div>
        ) : null}
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={onClear}
        data-testid="purchases-supplier-clear"
      >
        {t('common.change')}
      </Button>
    </div>
  );
}
