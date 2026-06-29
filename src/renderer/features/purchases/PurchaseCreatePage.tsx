/**
 * Purchase create page: supplier picker, invoice number, and a
 * multi-line item editor wired to `purchase:create`. Validates:
 * Requirements 5.1, 5.2, 5.3.
 */

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactElement,
} from 'react';

import {
  Alert,
  Button,
  EmptyState,
  Field,
  Input,
  PageHeader,
} from '@renderer/components/ui';
import { formatMoney, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';

import type {
  ProductDTO,
  PurchaseInput,
  SupplierDTO,
} from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Debounce window for the supplier and product typeaheads. */
const SEARCH_DEBOUNCE_MS = 250;

/** Bound on the typeahead result list so the dropdown stays bounded. */
const SEARCH_PAGE_SIZE = 20;

/** Application-level bound on the optional `invoiceNo` field. */
const INVOICE_NO_MAX = 50;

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
// Item line state
// ---------------------------------------------------------------------------

interface LineState {
  readonly key: string;
  readonly product: ProductDTO | null;
  readonly quantity: string;
  readonly unitBuyPrice: string;
}

function makeBlankLine(key: string): LineState {
  return { key, product: null, quantity: '1', unitBuyPrice: '' };
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const INT_RE = /^\d+$/;
const DECIMAL_RE = /^\d+(\.\d+)?$/;

/** Quantity validator. Mirrors the server: integer ≥ 1. */
function isQuantityValid(raw: string): boolean {
  const trimmed = raw.trim();
  if (!INT_RE.test(trimmed)) return false;
  const n = Number.parseInt(trimmed, 10);
  return Number.isInteger(n) && n >= 1;
}

/** Unit buy price validator. Mirrors the server: non-negative decimal. */
function isUnitBuyPriceValid(raw: string): boolean {
  return DECIMAL_RE.test(raw.trim());
}

/** Compute one line's total to two decimals. Returns `'0.00'` whenever
 *  either input fails to parse so the readonly cell never shows `NaN`. */
function computeLineTotal(line: LineState): string {
  const q = Number.parseInt(line.quantity.trim(), 10);
  const p = Number.parseFloat(line.unitBuyPrice.trim());
  if (!Number.isFinite(q) || !Number.isFinite(p) || q < 0 || p < 0) {
    return '0.00';
  }
  return (q * p).toFixed(2);
}

/** Grand total = sum of the per-line products. */
function computeGrandTotal(lines: readonly LineState[]): string {
  let total = 0;
  for (const line of lines) {
    const q = Number.parseInt(line.quantity.trim(), 10);
    const p = Number.parseFloat(line.unitBuyPrice.trim());
    if (Number.isFinite(q) && Number.isFinite(p) && q >= 0 && p >= 0) {
      total += q * p;
    }
  }
  return total.toFixed(2);
}

/** Check whether the form is internally consistent enough to submit. */
function canSubmit(opts: {
  supplier: SupplierDTO | null;
  invoiceNo: string;
  lines: readonly LineState[];
  submitting: boolean;
}): boolean {
  if (opts.submitting) return false;
  if (opts.supplier === null) return false;
  if (opts.lines.length === 0) return false;
  if (opts.invoiceNo.trim().length > INVOICE_NO_MAX) return false;
  for (const line of opts.lines) {
    if (line.product === null) return false;
    if (!isQuantityValid(line.quantity)) return false;
    if (!isUnitBuyPriceValid(line.unitBuyPrice)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Server-error parsing
// ---------------------------------------------------------------------------

type ValidationField =
  | { kind: 'top'; field: string }
  | { kind: 'item'; index: number; field: string };

/** Pull the `field` discriminator out of an `ErrorEnvelope`, classifying
 *  it as either top-level or per-item (`'items[N].<key>'`). */
function readValidationField(error: ErrorEnvelope | null): ValidationField | null {
  if (error === null) return null;
  if (error.code !== 'VALIDATION') return null;
  const details = error.details;
  if (details === undefined) return null;
  const field = (details as { field?: unknown }).field;
  if (typeof field !== 'string' || field.length === 0) return null;

  const m = /^items\[(\d+)\]\.(\w+)$/.exec(field);
  if (m?.[1] !== undefined && m[2] !== undefined) {
    return { kind: 'item', index: Number.parseInt(m[1], 10), field: m[2] };
  }
  return { kind: 'top', field };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface PurchaseCreatePageProps {
  /** Optional callback fired after a successful submit with the new id. */
  readonly onCreated?: (purchaseId: string) => void;
}

interface SuccessNotice {
  readonly purchaseId: string;
}

export function PurchaseCreatePage(
  { onCreated }: PurchaseCreatePageProps = {},
): ReactElement {
  const api = useApi();
  const t = useT();
  const idPrefix = useId();

  // ----- Stable line-key counter -----------------------------------------
  const lineKeyCounter = useRef(0);
  const nextLineKey = useCallback((): string => {
    lineKeyCounter.current += 1;
    return `line-${String(lineKeyCounter.current)}`;
  }, []);

  // ----- Form state -------------------------------------------------------
  const [supplier, setSupplier] = useState<SupplierDTO | null>(null);
  const [invoiceNo, setInvoiceNo] = useState('');
  const [lines, setLines] = useState<readonly LineState[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<ErrorEnvelope | null>(null);
  const [success, setSuccess] = useState<SuccessNotice | null>(null);

  // ----- Supplier typeahead state ----------------------------------------
  const [supplierQuery, setSupplierQuery] = useState('');
  const [debouncedSupplierQuery, setDebouncedSupplierQuery] = useState('');
  const [supplierResults, setSupplierResults] = useState<readonly SupplierDTO[]>([]);
  const [isSearchingSupplier, setIsSearchingSupplier] = useState(false);

  // Debounce supplier search.
  useEffect(() => {
    if (supplierQuery === debouncedSupplierQuery) return undefined;
    const handle = setTimeout(() => {
      setDebouncedSupplierQuery(supplierQuery);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [supplierQuery, debouncedSupplierQuery]);

  // Run the supplier search against `suppliers:list` once the debounced
  // query settles. Skip when a supplier is selected or the query is empty.
  useEffect(() => {
    if (supplier !== null) return undefined;
    const trimmed = debouncedSupplierQuery.trim();
    if (trimmed.length === 0) {
      setSupplierResults([]);
      setIsSearchingSupplier(false);
      return undefined;
    }
    let cancelled = false;
    setIsSearchingSupplier(true);
    void (async () => {
      const result = await api['suppliers:list']({
        search: trimmed,
        pageSize: SEARCH_PAGE_SIZE,
      });
      if (cancelled) return;
      setIsSearchingSupplier(false);
      if (result.ok) {
        setSupplierResults(result.value.rows);
      } else {
        setSupplierResults([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, debouncedSupplierQuery, supplier]);

  const selectSupplier = useCallback((s: SupplierDTO): void => {
    setSupplier(s);
    setSupplierQuery('');
    setDebouncedSupplierQuery('');
    setSupplierResults([]);
    setServerError(null);
    setSuccess(null);
  }, []);

  const clearSupplier = useCallback((): void => {
    setSupplier(null);
    setServerError(null);
  }, []);

  // ----- Item line operations --------------------------------------------
  const addLine = useCallback((): void => {
    setLines((prev) => [...prev, makeBlankLine(nextLineKey())]);
    setSuccess(null);
  }, [nextLineKey]);

  const removeLine = useCallback((index: number): void => {
    setLines((prev) => prev.filter((_, i) => i !== index));
    setServerError(null);
  }, []);

  const setLineProduct = useCallback(
    (index: number, product: ProductDTO | null): void => {
      setLines((prev) =>
        prev.map((line, i) => (i === index ? { ...line, product } : line)),
      );
      setServerError(null);
    },
    [],
  );

  const setLineQuantity = useCallback((index: number, quantity: string): void => {
    setLines((prev) =>
      prev.map((line, i) => (i === index ? { ...line, quantity } : line)),
    );
    setServerError(null);
  }, []);

  const setLineUnitBuyPrice = useCallback(
    (index: number, unitBuyPrice: string): void => {
      setLines((prev) =>
        prev.map((line, i) => (i === index ? { ...line, unitBuyPrice } : line)),
      );
      setServerError(null);
    },
    [],
  );

  // ----- Submit ----------------------------------------------------------
  const submitAllowed = canSubmit({ supplier, invoiceNo, lines, submitting });

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      if (!submitAllowed || supplier === null) return;

      const trimmedInvoice = invoiceNo.trim();
      const payload: PurchaseInput = {
        supplierId: supplier.id,
        invoiceNo: trimmedInvoice === '' ? null : trimmedInvoice,
        items: lines.map((line) => ({
          productId: line.product?.id ?? '',
          quantity: Number.parseInt(line.quantity.trim(), 10),
          unitBuyPrice: line.unitBuyPrice.trim(),
        })),
      };

      setSubmitting(true);
      setServerError(null);
      setSuccess(null);

      void (async () => {
        try {
          const result = await api['purchase:create'](payload);
          if (result.ok) {
            const purchaseId = result.value.purchaseId;
            setSupplier(null);
            setInvoiceNo('');
            setLines([]);
            setSupplierQuery('');
            setDebouncedSupplierQuery('');
            setSupplierResults([]);
            setSuccess({ purchaseId });
            onCreated?.(purchaseId);
            return;
          }
          setServerError(result.error);
        } finally {
          setSubmitting(false);
        }
      })();
    },
    [api, invoiceNo, lines, onCreated, submitAllowed, supplier],
  );

  // ----- Server-error classification -------------------------------------
  const validationField = readValidationField(serverError);
  const isFkViolation = serverError !== null && serverError.code === 'FK_VIOLATION';

  const showPageBanner =
    serverError !== null &&
    validationField?.kind !== 'item' &&
    validationField?.kind !== 'top';

  const invoiceInvalid =
    validationField?.kind === 'top' && validationField.field === 'invoiceNo';

  return (
    <main data-testid="purchase-create-page" className="page">
      <PageHeader title={t('purchases.title')} subtitle={t('purchases.subtitle')} />

      <form onSubmit={handleSubmit} noValidate>
        {/* Supplier picker ----------------------------------------- */}
        <section style={{ marginBottom: 'var(--space-5)' }}>
          <label
            htmlFor={`${idPrefix}-supplier-search`}
            className="field__label"
            style={{ display: 'block', marginBottom: 'var(--space-2)' }}
          >
            {t('purchases.supplier')} <span aria-hidden="true">*</span>
          </label>
          {supplier === null ? (
            <SupplierTypeahead
              inputId={`${idPrefix}-supplier-search`}
              query={supplierQuery}
              onQueryChange={setSupplierQuery}
              results={supplierResults}
              isSearching={isSearchingSupplier}
              onSelect={selectSupplier}
              error={
                validationField?.kind === 'top' && validationField.field === 'supplierId'
                  ? (serverError?.message ?? 'Supplier is required.')
                  : null
              }
            />
          ) : (
            <SelectedSupplierCard supplier={supplier} onClear={clearSupplier} />
          )}
        </section>

        {/* Invoice number ------------------------------------------ */}
        <section style={{ marginBottom: 'var(--space-5)' }}>
          <Field label={t('purchases.invoiceNo')} htmlFor={`${idPrefix}-invoice-no`} optional>
            <Input
              id={`${idPrefix}-invoice-no`}
              data-testid="purchase-create-invoice-no"
              type="text"
              value={invoiceNo}
              maxLength={INVOICE_NO_MAX}
              invalid={invoiceInvalid}
              onChange={(e) => {
                setInvoiceNo(e.target.value);
                setServerError(null);
              }}
              aria-invalid={invoiceInvalid ? true : undefined}
              aria-describedby={
                invoiceInvalid ? `${idPrefix}-invoice-no-error` : undefined
              }
            />
            {invoiceInvalid ? (
              <FieldError
                id={`${idPrefix}-invoice-no-error`}
                testId="purchase-create-invoice-no-error"
              >
                {serverError?.message ?? 'Invalid invoice number.'}
              </FieldError>
            ) : null}
          </Field>
        </section>

        {/* Items ---------------------------------------------------- */}
        <section style={{ marginBottom: 'var(--space-4)' }}>
          <header
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 'var(--space-3)',
            }}
          >
            <h2 style={{ fontSize: 'var(--text-lg)' }}>{t('purchases.items')}</h2>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={addLine}
              data-testid="purchase-create-add-line"
            >
              {t('purchases.addLine')}
            </Button>
          </header>

          {validationField?.kind === 'top' && validationField.field === 'items' ? (
            <FieldError
              id={`${idPrefix}-items-error`}
              testId="purchase-create-items-error"
            >
              {serverError?.message ?? 'At least one item is required.'}
            </FieldError>
          ) : null}

          {lines.length === 0 ? (
            <div data-testid="purchase-create-no-lines">
              <EmptyState title="No lines yet. Click “Add line” to start." />
            </div>
          ) : (
            <table className="table" data-testid="purchase-create-lines-table">
              <thead>
                <LineTableHeader />
              </thead>
              <tbody>
                {lines.map((line, index) => (
                  <PurchaseLineRow
                    key={line.key}
                    index={index}
                    line={line}
                    onProductChange={(p) => {
                      setLineProduct(index, p);
                    }}
                    onQuantityChange={(v) => {
                      setLineQuantity(index, v);
                    }}
                    onUnitBuyPriceChange={(v) => {
                      setLineUnitBuyPrice(index, v);
                    }}
                    onRemove={() => {
                      removeLine(index);
                    }}
                    validationField={
                      validationField?.kind === 'item' && validationField.index === index
                        ? validationField.field
                        : null
                    }
                    validationMessage={
                      validationField?.kind === 'item' && validationField.index === index
                        ? (serverError?.message ?? null)
                        : null
                    }
                  />
                ))}
              </tbody>
            </table>
          )}
        </section>

        {/* Footer: grand total + submit ---------------------------- */}
        <footer
          className="card"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 'var(--space-4)',
            marginTop: 'var(--space-6)',
            padding: 'var(--space-3) var(--space-4)',
          }}
        >
          <div>
            <span style={{ color: 'var(--color-muted)' }}>{t('common.total')}: </span>
            <strong
              data-testid="purchase-create-grand-total"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {formatMoney(computeGrandTotal(lines))}
            </strong>
          </div>
          <Button
            type="submit"
            disabled={!submitAllowed}
            loading={submitting}
            data-testid="purchase-create-submit"
          >
            {submitting ? t('common.saving') : t('purchases.save')}
          </Button>
        </footer>

        {/* Page-level banner --------------------------------------- */}
        {showPageBanner && serverError !== null ? (
          <div
            data-testid="purchase-create-banner"
            style={{ marginTop: 'var(--space-4)' }}
          >
            <Alert tone="danger" title={serverError.code}>
              {isFkViolation
                ? 'Supplier or product not found — please refresh and try again.'
                : serverError.message}
            </Alert>
          </div>
        ) : null}

        {/* Success banner ------------------------------------------ */}
        {success !== null ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="purchase-create-success"
            className="alert alert--success"
            style={{ marginTop: 'var(--space-4)' }}
          >
            <span className="alert__title">{t('purchases.recorded')}</span>
            <span>
              Purchase ID:{' '}
              <span data-testid="purchase-create-success-id">{success.purchaseId}</span>
            </span>
          </div>
        ) : null}
      </form>
    </main>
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
  readonly error: string | null;
}

function SupplierTypeahead({
  inputId,
  query,
  onQueryChange,
  results,
  isSearching,
  onSelect,
  error,
}: SupplierTypeaheadProps): ReactElement {
  const t = useT();
  const errorId = error !== null ? `${inputId}-error` : undefined;
  const showResults = query.trim().length > 0;
  return (
    <div>
      <Input
        id={inputId}
        data-testid="purchase-create-supplier-search"
        type="search"
        autoComplete="off"
        placeholder={t('purchases.searchSuppliers')}
        value={query}
        invalid={error !== null}
        onChange={(e) => {
          onQueryChange(e.target.value);
        }}
        aria-invalid={error !== null || undefined}
        aria-describedby={errorId}
      />
      {error !== null ? (
        <FieldError
          id={errorId ?? `${inputId}-error`}
          testId="purchase-create-supplier-error"
        >
          {error}
        </FieldError>
      ) : null}
      {showResults ? (
        <ul
          role="listbox"
          aria-label="Supplier search results"
          data-testid="purchase-create-supplier-results"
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
              data-testid="purchase-create-supplier-results-loading"
              style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
            >
              {t('common.searching')}
            </li>
          ) : null}
          {!isSearching && results.length === 0 ? (
            <li
              data-testid="purchase-create-supplier-results-empty"
              style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
            >
              {t('purchases.noMatchingSuppliers')}
            </li>
          ) : null}
          {results.map((s) => (
            <li key={s.id} role="option" aria-selected="false">
              <button
                type="button"
                data-testid={`purchase-create-supplier-result-${s.id}`}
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
      data-testid="purchase-create-supplier-selected"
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
        <strong data-testid="purchase-create-supplier-selected-name">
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
        data-testid="purchase-create-supplier-clear"
      >
        {t('common.change')}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Item line row
// ---------------------------------------------------------------------------

interface PurchaseLineRowProps {
  readonly index: number;
  readonly line: LineState;
  readonly onProductChange: (product: ProductDTO | null) => void;
  readonly onQuantityChange: (next: string) => void;
  readonly onUnitBuyPriceChange: (next: string) => void;
  readonly onRemove: () => void;
  /** When the server returned `VALIDATION { field: 'items[N].<key>' }`
   *  for THIS line, this is the `<key>`. `null` otherwise. */
  readonly validationField: string | null;
  readonly validationMessage: string | null;
}

function LineTableHeader(): ReactElement {
  const t = useT();
  return (
    <tr data-testid="purchase-create-lines-header">
      <th>{t('inventory.product')}</th>
      <th className="table__num">Quantity</th>
      <th className="table__num">{t('purchases.colUnitBuyPrice')}</th>
      <th className="table__num">{t('purchases.colLineTotal')}</th>
      <th aria-hidden="true" />
    </tr>
  );
}

function PurchaseLineRow({
  index,
  line,
  onProductChange,
  onQuantityChange,
  onUnitBuyPriceChange,
  onRemove,
  validationField,
  validationMessage,
}: PurchaseLineRowProps): ReactElement {
  const api = useApi();
  const t = useT();

  // ----- Product typeahead state (local to this line) -------------------
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [results, setResults] = useState<readonly ProductDTO[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  useEffect(() => {
    if (query === debouncedQuery) return undefined;
    const handle = setTimeout(() => {
      setDebouncedQuery(query);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [query, debouncedQuery]);

  useEffect(() => {
    if (line.product !== null) return undefined;
    const trimmed = debouncedQuery.trim();
    if (trimmed.length === 0) {
      setResults([]);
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
        setResults(result.value.rows);
      } else {
        setResults([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, debouncedQuery, line.product]);

  const handleSelect = (p: ProductDTO): void => {
    onProductChange(p);
    setQuery('');
    setDebouncedQuery('');
    setResults([]);
  };

  const handleClearProduct = (): void => {
    onProductChange(null);
  };

  const showResults = query.trim().length > 0;

  const quantityInvalid =
    validationField === 'quantity' || !isQuantityValid(line.quantity);
  const priceInvalid =
    validationField === 'unitBuyPrice' || !isUnitBuyPriceValid(line.unitBuyPrice);
  const productInvalid =
    validationField === 'productId' && line.product === null;

  const quantityVisualInvalid =
    validationField === 'quantity' ||
    (line.quantity !== '' && !isQuantityValid(line.quantity));
  const priceVisualInvalid = priceInvalid && line.unitBuyPrice !== '';

  return (
    <tr data-testid={`purchase-create-line-${String(index)}`} data-line-index={index}>
      {/* Product picker */}
      <td>
        {line.product === null ? (
          <div>
            <Input
              data-testid={`purchase-create-line-${String(index)}-product-search`}
              type="search"
              autoComplete="off"
              placeholder={t('products.searchPlaceholder')}
              value={query}
              invalid={productInvalid}
              onChange={(e) => {
                setQuery(e.target.value);
              }}
              aria-invalid={productInvalid || undefined}
            />
            {showResults ? (
              <ul
                role="listbox"
                aria-label="Product search results"
                data-testid={`purchase-create-line-${String(index)}-product-results`}
                className="card"
                style={{
                  listStyle: 'none',
                  margin: 'var(--space-1) 0 0',
                  padding: 0,
                  maxHeight: '12rem',
                  overflowY: 'auto',
                }}
              >
                {isSearching && results.length === 0 ? (
                  <li style={{ padding: 'var(--space-2) var(--space-2)', color: 'var(--color-muted)' }}>
                    {t('common.searching')}
                  </li>
                ) : null}
                {!isSearching && results.length === 0 ? (
                  <li style={{ padding: 'var(--space-2) var(--space-2)', color: 'var(--color-muted)' }}>
                    {t('common.noMatchingProducts')}
                  </li>
                ) : null}
                {results.map((p) => (
                  <li key={p.id} role="option" aria-selected="false">
                    <button
                      type="button"
                      data-testid={`purchase-create-line-${String(index)}-product-result-${p.id}`}
                      onClick={() => {
                        handleSelect(p);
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
            {productInvalid && validationMessage !== null ? (
              <FieldError
                id={`purchase-create-line-${String(index)}-product-error`}
                testId={`purchase-create-line-${String(index)}-product-error`}
              >
                {validationMessage}
              </FieldError>
            ) : null}
          </div>
        ) : (
          <div
            data-testid={`purchase-create-line-${String(index)}-product-selected`}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--space-2)',
              padding: 'var(--space-2) var(--space-2)',
              border: '1px solid var(--color-border)',
              background: 'var(--color-surface)',
              borderRadius: 'var(--radius)',
            }}
          >
            <div>
              <strong>{line.product.name}</strong>
              <span style={{ color: 'var(--color-muted)', marginLeft: 'var(--space-2)' }}>
                {line.product.sku}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleClearProduct}
              data-testid={`purchase-create-line-${String(index)}-product-clear`}
            >
              Change
            </Button>
          </div>
        )}
      </td>

      {/* Quantity */}
      <td className="table__num">
        <Input
          data-testid={`purchase-create-line-${String(index)}-quantity`}
          type="text"
          inputMode="numeric"
          value={line.quantity}
          invalid={quantityVisualInvalid}
          onChange={(e) => {
            onQuantityChange(e.target.value);
          }}
          aria-invalid={quantityVisualInvalid ? true : undefined}
          style={{ textAlign: 'right' }}
        />
        {validationField === 'quantity' && validationMessage !== null ? (
          <FieldError
            id={`purchase-create-line-${String(index)}-quantity-error`}
            testId={`purchase-create-line-${String(index)}-quantity-error`}
          >
            {validationMessage}
          </FieldError>
        ) : null}
      </td>

      {/* Unit buy price */}
      <td className="table__num">
        <Input
          data-testid={`purchase-create-line-${String(index)}-unit-buy-price`}
          type="text"
          inputMode="decimal"
          value={line.unitBuyPrice}
          invalid={priceVisualInvalid}
          onChange={(e) => {
            onUnitBuyPriceChange(e.target.value);
          }}
          aria-invalid={priceVisualInvalid ? true : undefined}
          style={{ textAlign: 'right' }}
        />
        {validationField === 'unitBuyPrice' && validationMessage !== null ? (
          <FieldError
            id={`purchase-create-line-${String(index)}-unit-buy-price-error`}
            testId={`purchase-create-line-${String(index)}-unit-buy-price-error`}
          >
            {validationMessage}
          </FieldError>
        ) : null}
      </td>

      {/* Line total (read-only) */}
      <td
        className="table__num"
        data-testid={`purchase-create-line-${String(index)}-line-total`}
        style={{ color: quantityInvalid || priceInvalid ? 'var(--color-faint)' : undefined }}
      >
        {formatMoney(computeLineTotal(line))}
      </td>

      {/* Remove */}
      <td className="table__num">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onRemove}
          data-testid={`purchase-create-line-${String(index)}-remove`}
          aria-label={`Remove line ${String(index + 1)}`}
        >
          ×
        </Button>
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------------------
// Field error
// ---------------------------------------------------------------------------

interface FieldErrorProps {
  readonly id: string;
  readonly testId: string;
  readonly children: string;
}

function FieldError({ id, testId, children }: FieldErrorProps): ReactElement {
  return (
    <div
      id={id}
      role="alert"
      data-testid={testId}
      className="field__error"
      style={{ marginTop: 'var(--space-1)' }}
    >
      {children}
    </div>
  );
}
