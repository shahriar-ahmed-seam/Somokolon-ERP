/**
 * Inventory movements browser page. Admin-only ledger browser driving
 * the shared `<VirtualizedTable>` against `inventory_movements:list`
 * with a product typeahead, movement-type select, and date-range
 * filters. Validates: Requirements 3.1, 8.2, 16.1, 16.5.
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

import {
  Alert,
  Button,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
} from '@renderer/components/ui';
import { VirtualizedTable } from '@renderer/components/VirtualizedTable';
import { formatDateTime, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';
import { useAuth } from '@renderer/lib/auth-context';

import type {
  InventoryMovementDTO,
  MovementFilter,
  MovementType,
  ProductDTO,
  ReferenceType,
} from '@shared/dto/index';

/** Click-target shape passed to {@link MovementsBrowserPageProps.onNavigate}. */
export interface MovementNavigationTarget {
  readonly referenceType: ReferenceType;
  readonly referenceId: string;
}

export interface MovementsBrowserPageProps {
  /**
   * Optional row-click navigation callback. Called with the
   * `referenceType` + `referenceId` of the clicked movement so a parent
   * (or the future router) can route to the originating sale, purchase,
   * or adjustment detail screen. Defaults to a console-only placeholder
   * until the route tree lands.
   */
  readonly onNavigate?: (target: MovementNavigationTarget) => void;
}

/** Debounce window for the product typeahead. Mirrors AdjustPage. */
const SEARCH_DEBOUNCE_MS = 250;

/** Bound on the typeahead result list so the dropdown stays bounded. */
const SEARCH_PAGE_SIZE = 10;

/** Per-row height in CSS pixels. Matches the grid header below. */
const ROW_HEIGHT = 48;

/** Visible-window height for the virtualized list. */
const TABLE_HEIGHT = 560;

/** Page size sent to `inventory_movements:list`. Server-side default is 50. */
const PAGE_SIZE = 50;

/**
 * Movement-type select options. Keep the ordering stable so the
 * `selectOptions(...)` test helper picks up the right `<option>`.
 */
const MOVEMENT_TYPE_OPTIONS: readonly { value: MovementType; label: string }[] = [
  { value: 'sale', label: 'Sale' },
  { value: 'purchase', label: 'Purchase' },
  { value: 'adjustment', label: 'Adjustment' },
  { value: 'return', label: 'Return' },
];

/** Badge tone per movement type. */
const TYPE_BADGE_TONE: Record<MovementType, string> = {
  sale: 'danger',
  purchase: 'success',
  adjustment: 'accent',
  return: 'neutral',
};

/** Grid column template shared by header + rows. */
const ROW_GRID_COLUMNS = '14rem 1fr 7rem 5rem 9rem 14rem';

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

/**
 * Placeholder navigation callback. The route tree lands `/sales/:id`,
 * `/purchases/:id`, and the adjustment audit-log entry; until then this
 * default logs through `console.info` to keep the intent greppable.
 */
const defaultNavigate = (target: MovementNavigationTarget): void => {
  // TODO(task 13.1): replace with router.navigate(...) once the route
  // tree exposes /sales/:id, /purchases/:id, and the adjustment audit
  // detail surfaces.
  console.info(
    `[MovementsBrowserPage] navigate to ${target.referenceType} ${target.referenceId} ` +
      '(router not yet wired)',
  );
};

export function MovementsBrowserPage(
  props: MovementsBrowserPageProps,
): ReactElement {
  const { session } = useAuth();

  if (session?.role !== 'Admin') {
    return <PermissionDenied />;
  }

  return <MovementsBrowserPageInner {...props} />;
}

function PermissionDenied(): ReactElement {
  const t = useT();
  return (
    <main data-testid="movements-permission-denied" className="page">
      <Alert tone="danger" title={t('error.permissionDenied')}>
        {t('error.forbidden')}
      </Alert>
    </main>
  );
}

function MovementsBrowserPageInner({
  onNavigate,
}: MovementsBrowserPageProps): ReactElement {
  const api = useApi();
  const t = useT();
  const idPrefix = useId();

  // Map each movement-type value to its i18n label key. Kept local to the
  // rendering component (not the module-level options constant).
  const movementTypeLabelKey = {
    sale: 'inventory.typeSale',
    purchase: 'inventory.typePurchase',
    adjustment: 'inventory.typeAdjustment',
    return: 'inventory.typeReturn',
  } as const;

  // ----- Filter state ----------------------------------------------------
  const [selectedProduct, setSelectedProduct] = useState<ProductDTO | null>(null);
  const [movementType, setMovementType] = useState<'' | MovementType>('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // ----- Typeahead state -------------------------------------------------
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [searchResults, setSearchResults] = useState<readonly ProductDTO[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  // Debounce the typeahead query so the renderer never floods the IPC
  // bridge mid-keystroke.
  useEffect(() => {
    if (query === debouncedQuery) return undefined;
    const handle = setTimeout(() => {
      setDebouncedQuery(query);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [query, debouncedQuery]);

  // Run the typeahead search when the debounced query changes. Skip
  // when a product is already selected or the query is empty.
  useEffect(() => {
    if (selectedProduct !== null) return undefined;
    const trimmed = debouncedQuery.trim();
    if (trimmed.length === 0) {
      setSearchResults([]);
      setIsSearching(false);
      return undefined;
    }

    let cancelled = false;
    setIsSearching(true);
    void (async () => {
      const result = await api['products:list']({
        search: trimmed,
        pageSize: SEARCH_PAGE_SIZE,
      });
      if (cancelled) return;
      setIsSearching(false);
      if (result.ok) {
        setSearchResults(result.value.rows);
      } else {
        setSearchResults([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, debouncedQuery, selectedProduct]);

  const selectProduct = useCallback((p: ProductDTO): void => {
    setSelectedProduct(p);
    setQuery('');
    setDebouncedQuery('');
    setSearchResults([]);
  }, []);

  const clearProduct = useCallback((): void => {
    setSelectedProduct(null);
  }, []);

  // ----- Filter envelope --------------------------------------------------
  // Date inputs return `YYYY-MM-DD` strings; widen to ISO 8601 timestamps
  // at the day boundary so the server-side `[gte, lte]` window covers the
  // whole selected day inclusively.
  const filter = useMemo<MovementFilter | undefined>(() => {
    const f: {
      productId?: string;
      movementType?: MovementType;
      dateFrom?: string;
      dateTo?: string;
    } = {};
    if (selectedProduct !== null) f.productId = selectedProduct.id;
    if (movementType !== '') f.movementType = movementType;
    if (dateFrom !== '') f.dateFrom = `${dateFrom}T00:00:00.000Z`;
    if (dateTo !== '') f.dateTo = `${dateTo}T23:59:59.999Z`;
    return Object.keys(f).length === 0 ? undefined : f;
  }, [dateFrom, dateTo, movementType, selectedProduct]);

  // ----- Row navigation --------------------------------------------------
  const navigate = onNavigate ?? defaultNavigate;
  const handleRowClick = useCallback(
    (row: InventoryMovementDTO): void => {
      navigate({
        referenceType: row.referenceType,
        referenceId: row.referenceId,
      });
    },
    [navigate],
  );

  // ----- Row renderer ----------------------------------------------------
  const renderRow = useCallback(
    (row: InventoryMovementDTO): ReactElement => (
      <MovementRow row={row} onClick={handleRowClick} />
    ),
    [handleRowClick],
  );

  // ----- Render ----------------------------------------------------------
  return (
    <main data-testid="movements-page" className="page">
      <PageHeader
        title={t('inventory.movementsTitle')}
        subtitle={t('inventory.movementsSubtitle')}
      />

      <section
        aria-label="Filters"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(16rem, 1fr) 12rem 10rem 10rem',
          gap: 'var(--space-3)',
          alignItems: 'end',
          marginBottom: 'var(--space-4)',
        }}
      >
        <div>
          <label
            htmlFor={`${idPrefix}-product-search`}
            className="field__label"
            style={{ display: 'block', marginBottom: 'var(--space-1)' }}
          >
            {t('inventory.product')}
          </label>
          {selectedProduct === null ? (
            <ProductTypeahead
              inputId={`${idPrefix}-product-search`}
              query={query}
              onQueryChange={setQuery}
              results={searchResults}
              isSearching={isSearching}
              onSelect={selectProduct}
            />
          ) : (
            <SelectedProductCard product={selectedProduct} onClear={clearProduct} />
          )}
        </div>

        <Field label={t('inventory.type')} htmlFor={`${idPrefix}-movement-type`}>
          <Select
            id={`${idPrefix}-movement-type`}
            data-testid="movements-type-filter"
            value={movementType}
            onChange={(e) => {
              setMovementType(e.target.value as '' | MovementType);
            }}
          >
            <option value="">{t('inventory.allTypes')}</option>
            {MOVEMENT_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(movementTypeLabelKey[opt.value])}
              </option>
            ))}
          </Select>
        </Field>

        <Field label={t('common.from')} htmlFor={`${idPrefix}-date-from`}>
          <Input
            id={`${idPrefix}-date-from`}
            data-testid="movements-date-from"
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
            data-testid="movements-date-to"
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
            }}
          />
        </Field>
      </section>

      <MovementsTableHeader />

      <VirtualizedTable
        channel="inventory_movements:list"
        pageSize={PAGE_SIZE}
        withCount
        {...(filter !== undefined ? { filter } : {})}
        rowHeight={ROW_HEIGHT}
        height={TABLE_HEIGHT}
        renderRow={renderRow}
        emptyState={<MovementsEmpty />}
      />
    </main>
  );
}

// ---------------------------------------------------------------------------
// Static column header
// ---------------------------------------------------------------------------

function MovementsTableHeader(): ReactElement {
  const t = useT();
  return (
    <div
      role="row"
      data-testid="movements-table-header"
      style={{
        display: 'grid',
        gridTemplateColumns: ROW_GRID_COLUMNS,
        gap: 'var(--space-2)',
        padding: 'var(--space-2) var(--space-3)',
        fontWeight: 600,
        fontSize: 'var(--text-sm)',
        color: 'var(--color-muted)',
        background: 'var(--color-surface)',
        borderBottom: '1px solid var(--color-border)',
      }}
    >
      <span>{t('inventory.timestamp')}</span>
      <span>{t('inventory.product')}</span>
      <span>{t('inventory.type')}</span>
      <span style={{ textAlign: 'right' }}>{t('common.qty')}</span>
      <span>{t('common.user')}</span>
      <span>{t('common.reference')}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Movement row
// ---------------------------------------------------------------------------

interface MovementRowProps {
  readonly row: InventoryMovementDTO;
  readonly onClick: (row: InventoryMovementDTO) => void;
}

/**
 * One ledger row. Keyboard-activatable (Enter / Space) so the click
 * target works without a pointer. A signed delta glyph keeps positive
 * vs. negative changes distinct without relying on color alone.
 */
function MovementRow({ row, onClick }: MovementRowProps): ReactElement {
  const handleClick = (): void => {
    onClick(row);
  };
  const handleKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onClick(row);
    }
  };

  const deltaSign = row.quantityDelta > 0 ? '+' : '';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={handleKey}
      data-testid={`movement-row-${row.id}`}
      data-movement-id={row.id}
      data-reference-type={row.referenceType}
      data-reference-id={row.referenceId}
      style={{
        display: 'grid',
        gridTemplateColumns: ROW_GRID_COLUMNS,
        gap: 'var(--space-2)',
        padding: 'var(--space-2) var(--space-3)',
        cursor: 'pointer',
        borderBottom: '1px solid var(--color-border)',
        alignItems: 'center',
        height: '100%',
        boxSizing: 'border-box',
      }}
    >
      <span title={row.timestamp}>{formatDateTime(row.timestamp)}</span>
      <span>{row.productName}</span>
      <MovementTypeBadge type={row.movementType} />
      <span
        style={{
          textAlign: 'right',
          color: row.quantityDelta < 0 ? 'var(--color-danger)' : 'var(--color-success)',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {deltaSign}
        {row.quantityDelta}
      </span>
      <span style={{ color: 'var(--color-muted)' }}>{row.userName}</span>
      <span style={{ color: 'var(--color-muted)', fontSize: 'var(--text-sm)' }}>
        {row.referenceType} · {row.referenceId}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Movement-type badge
// ---------------------------------------------------------------------------

function MovementTypeBadge({ type }: { type: MovementType }): ReactElement {
  return (
    <span
      data-testid={`movement-type-badge-${type}`}
      className={`badge badge--${TYPE_BADGE_TONE[type]}`}
      style={{ textTransform: 'capitalize' }}
    >
      {type}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Product typeahead
// ---------------------------------------------------------------------------

interface ProductTypeaheadProps {
  readonly inputId: string;
  readonly query: string;
  readonly onQueryChange: (next: string) => void;
  readonly results: readonly ProductDTO[];
  readonly isSearching: boolean;
  readonly onSelect: (product: ProductDTO) => void;
}

function ProductTypeahead({
  inputId,
  query,
  onQueryChange,
  results,
  isSearching,
  onSelect,
}: ProductTypeaheadProps): ReactElement {
  const t = useT();
  const showResults = query.trim().length > 0;
  return (
    <div>
      <Input
        id={inputId}
        data-testid="movements-product-search"
        type="search"
        autoComplete="off"
        placeholder={t('common.productSearchPlaceholder')}
        value={query}
        onChange={(e) => {
          onQueryChange(e.target.value);
        }}
      />
      {showResults ? (
        <ul
          role="listbox"
          aria-label="Product search results"
          data-testid="movements-product-results"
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
              data-testid="movements-product-results-loading"
              style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
            >
              {t('common.searching')}
            </li>
          ) : null}
          {!isSearching && results.length === 0 ? (
            <li
              data-testid="movements-product-results-empty"
              style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
            >
              {t('common.noMatchingProducts')}
            </li>
          ) : null}
          {results.map((p) => (
            <li key={p.id} role="option" aria-selected="false">
              <button
                type="button"
                data-testid={`movements-product-result-${p.id}`}
                onClick={() => {
                  onSelect(p);
                }}
                style={typeaheadOptionStyle}
              >
                <strong>{p.name}</strong>
                <span style={{ color: 'var(--color-muted)', marginLeft: 'var(--space-2)' }}>
                  {p.sku}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Selected product card
// ---------------------------------------------------------------------------

interface SelectedProductCardProps {
  readonly product: ProductDTO;
  readonly onClear: () => void;
}

function SelectedProductCard({
  product,
  onClear,
}: SelectedProductCardProps): ReactElement {
  const t = useT();
  return (
    <div
      data-testid="movements-selected-product"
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
        <strong data-testid="movements-selected-product-name">
          {product.name}
        </strong>
        <div style={{ color: 'var(--color-muted)', fontSize: 'var(--text-sm)' }}>
          {product.sku}
        </div>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={onClear}
        data-testid="movements-selected-product-clear"
      >
        {t('common.change')}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Empty state
// ---------------------------------------------------------------------------

function MovementsEmpty(): ReactElement {
  const t = useT();
  return (
    <div data-testid="movements-empty">
      <EmptyState title={t('inventory.movementsEmpty')} />
    </div>
  );
}
