/**
 * Manual stock adjustment page. Admin-only entry point for the
 * `inventory:adjust` channel with a debounced product typeahead,
 * signed-delta input, and audited reason. Validates: Requirements
 * 3.5, 8.2, 13.3.
 */

import {
  useCallback,
  useEffect,
  useId,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactElement,
} from 'react';

import {
  Alert,
  Button,
  Field,
  Input,
  PageHeader,
  Textarea,
} from '@renderer/components/ui';
import { useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';
import { useAuth } from '@renderer/lib/auth-context';

import type { AdjustmentInput, ProductDTO } from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

export interface AdjustPageProps {
  /**
   * Optional parent callback fired after a successful adjustment.
   * Receives the returned `movementId` so the parent can correlate the
   * new ledger row with whatever list / banner state it refreshes.
   */
  readonly onAdjusted?: (movementId: string) => void;
}

/** Debounce window for the product typeahead. */
const SEARCH_DEBOUNCE_MS = 250;

/** Bound on the typeahead result list so the dropdown never explodes. */
const SEARCH_PAGE_SIZE = 10;

/** Application-level bounds on the reason text. Mirrors `validateAdjustInput` in main. */
const REASON_MIN = 1;
const REASON_MAX = 200;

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

export function AdjustPage(props: AdjustPageProps): ReactElement {
  const { session } = useAuth();

  if (session?.role !== 'Admin') {
    return <PermissionDenied />;
  }

  return <AdjustPageInner {...props} />;
}

function PermissionDenied(): ReactElement {
  const t = useT();
  return (
    <main data-testid="adjust-permission-denied" className="page">
      <Alert tone="danger" title={t('error.permissionDenied')}>
        {t('error.forbidden')}
      </Alert>
    </main>
  );
}

interface SuccessNotice {
  readonly movementId: string;
  readonly productName: string;
  readonly delta: number;
}

function AdjustPageInner({ onAdjusted }: AdjustPageProps): ReactElement {
  const api = useApi();
  const t = useT();
  const idPrefix = useId();

  // ----- Form state -------------------------------------------------------
  const [selectedProduct, setSelectedProduct] = useState<ProductDTO | null>(null);
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<ErrorEnvelope | null>(null);
  const [success, setSuccess] = useState<SuccessNotice | null>(null);

  // ----- Typeahead state --------------------------------------------------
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

  // ----- Validation ------------------------------------------------------
  const trimmedDelta = delta.trim();
  const parsedDelta = /^-?\d+$/.test(trimmedDelta) ? Number.parseInt(trimmedDelta, 10) : NaN;
  const isDeltaValid = Number.isInteger(parsedDelta) && parsedDelta !== 0;
  const trimmedReason = reason.trim();
  const isReasonValid =
    trimmedReason.length >= REASON_MIN && trimmedReason.length <= REASON_MAX;
  const canSubmit =
    !submitting && selectedProduct !== null && isDeltaValid && isReasonValid;

  // ----- Selection handlers ----------------------------------------------
  const selectProduct = useCallback((p: ProductDTO): void => {
    setSelectedProduct(p);
    setQuery('');
    setDebouncedQuery('');
    setSearchResults([]);
    setServerError(null);
  }, []);

  const clearProduct = useCallback((): void => {
    setSelectedProduct(null);
    setServerError(null);
  }, []);

  // ----- Submit ----------------------------------------------------------
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      if (!canSubmit) return;
      if (selectedProduct === null) return;
      if (!Number.isInteger(parsedDelta)) return;

      const payload: AdjustmentInput = {
        productId: selectedProduct.id,
        quantityDelta: parsedDelta,
        reason: trimmedReason,
      };

      setSubmitting(true);
      setServerError(null);
      setSuccess(null);

      void (async () => {
        try {
          const result = await api['inventory:adjust'](payload);
          if (result.ok) {
            // Snapshot the success context BEFORE clearing the form so
            // the success indicator has a name to render against.
            setSuccess({
              movementId: result.value.movementId,
              productName: selectedProduct.name,
              delta: parsedDelta,
            });
            setSelectedProduct(null);
            setDelta('');
            setReason('');
            setQuery('');
            setDebouncedQuery('');
            setSearchResults([]);
            onAdjusted?.(result.value.movementId);
            return;
          }
          setServerError(result.error);
        } finally {
          setSubmitting(false);
        }
      })();
    },
    [api, canSubmit, onAdjusted, parsedDelta, selectedProduct, trimmedReason],
  );

  const errorField = readErrorField(serverError);
  const deltaInvalid =
    errorField === 'quantityDelta' || serverError?.code === 'OUT_OF_STOCK';

  const productError =
    errorField === 'productId' ||
    (serverError?.code === 'FK_VIOLATION' &&
      (serverError.details as { reason?: string } | undefined)?.reason === 'not_found')
      ? serverError?.code === 'FK_VIOLATION'
        ? 'Product not found.'
        : (serverError?.message ?? null)
      : null;

  // ----- Render ----------------------------------------------------------
  return (
    <main data-testid="adjust-page" className="page" style={{ maxWidth: '640px' }}>
      <PageHeader
        title={t('inventory.adjustTitle')}
        subtitle={t('inventory.adjustSubtitle')}
      />

      <form onSubmit={handleSubmit} noValidate>
        <Field label={t('inventory.product')} htmlFor={`${idPrefix}-product-search`}>
          {selectedProduct === null ? (
            <ProductTypeahead
              inputId={`${idPrefix}-product-search`}
              query={query}
              onQueryChange={setQuery}
              results={searchResults}
              isSearching={isSearching}
              onSelect={selectProduct}
              error={productError}
            />
          ) : (
            <SelectedProductCard product={selectedProduct} onClear={clearProduct} />
          )}
        </Field>

        <Field label={t('inventory.delta')} htmlFor={`${idPrefix}-delta`}>
          <Input
            id={`${idPrefix}-delta`}
            data-testid="adjust-delta"
            type="text"
            inputMode="numeric"
            placeholder="e.g. -2 or 5"
            required
            value={delta}
            invalid={deltaInvalid}
            onChange={(e) => {
              setDelta(e.target.value);
              setServerError(null);
            }}
            aria-invalid={deltaInvalid || undefined}
            aria-describedby={deltaInvalid ? `${idPrefix}-delta-error` : undefined}
          />
          {errorField === 'quantityDelta' ? (
            <FieldError id={`${idPrefix}-delta-error`} testId="adjust-delta-error">
              {serverError?.message ?? 'Invalid quantity.'}
            </FieldError>
          ) : null}
          {serverError?.code === 'OUT_OF_STOCK' ? (
            <FieldError
              id={`${idPrefix}-delta-error`}
              testId="adjust-out-of-stock-error"
            >
              Adjustment would put on-hand stock below zero.
            </FieldError>
          ) : null}
        </Field>

        <Field label={t('inventory.reason')} htmlFor={`${idPrefix}-reason`}>
          <Textarea
            id={`${idPrefix}-reason`}
            data-testid="adjust-reason"
            required
            rows={3}
            maxLength={REASON_MAX}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setServerError(null);
            }}
            aria-invalid={errorField === 'reason' || undefined}
            aria-describedby={
              errorField === 'reason' ? `${idPrefix}-reason-error` : undefined
            }
          />
          {errorField === 'reason' ? (
            <FieldError id={`${idPrefix}-reason-error`} testId="adjust-reason-error">
              {serverError?.message ?? 'Reason is required.'}
            </FieldError>
          ) : null}
        </Field>

        {/* Page-level banner for non-field envelopes */}
        {serverError !== null &&
        errorField === null &&
        serverError.code !== 'OUT_OF_STOCK' &&
        serverError.code !== 'FK_VIOLATION' ? (
          <div data-testid="adjust-banner" style={{ marginBottom: 'var(--space-4)' }}>
            <Alert tone="danger" title={serverError.code}>
              {serverError.message}
            </Alert>
          </div>
        ) : null}

        {/* Success indicator */}
        {success !== null ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="adjust-success"
            className="alert alert--success"
            style={{ marginBottom: 'var(--space-4)' }}
          >
            <span className="alert__title">Stock adjusted</span>
            <span>
              {success.delta > 0 ? '+' : ''}
              {success.delta} on {success.productName} (movement{' '}
              {success.movementId})
            </span>
          </div>
        ) : null}

        <Button
          type="submit"
          variant="primary"
          disabled={!canSubmit}
          loading={submitting}
          data-testid="adjust-submit"
        >
          {submitting ? t('common.saving') : t('inventory.apply')}
        </Button>
      </form>
    </main>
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
  /** Inline error message to render under the input, if any. */
  readonly error: string | null;
}

function ProductTypeahead({
  inputId,
  query,
  onQueryChange,
  results,
  isSearching,
  onSelect,
  error,
}: ProductTypeaheadProps): ReactElement {
  const t = useT();
  const errorId = error !== null ? `${inputId}-error` : undefined;
  const showResults = query.trim().length > 0;
  return (
    <div>
      <Input
        id={inputId}
        data-testid="adjust-product-search"
        type="search"
        autoComplete="off"
        placeholder={t('common.productSearchPlaceholder')}
        value={query}
        invalid={error !== null}
        onChange={(e) => {
          onQueryChange(e.target.value);
        }}
        aria-invalid={error !== null || undefined}
        aria-describedby={errorId}
      />
      {error !== null ? (
        <div
          id={errorId}
          role="alert"
          data-testid="adjust-product-error"
          className="field__error"
          style={{ marginTop: 'var(--space-1)' }}
        >
          {error}
        </div>
      ) : null}
      {showResults ? (
        <ul
          role="listbox"
          aria-label="Product search results"
          data-testid="adjust-product-results"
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
              data-testid="adjust-product-results-loading"
              style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
            >
              {t('common.searching')}
            </li>
          ) : null}
          {!isSearching && results.length === 0 ? (
            <li
              data-testid="adjust-product-results-empty"
              style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
            >
              {t('common.noMatchingProducts')}
            </li>
          ) : null}
          {results.map((p) => (
            <li key={p.id} role="option" aria-selected="false">
              <button
                type="button"
                data-testid={`adjust-product-result-${p.id}`}
                onClick={() => {
                  onSelect(p);
                }}
                style={typeaheadOptionStyle}
              >
                <strong>{p.name}</strong>
                <span style={{ color: 'var(--color-muted)', marginLeft: 'var(--space-2)' }}>
                  {p.sku} · on hand {p.onHand}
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
      data-testid="adjust-selected-product"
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
        <strong data-testid="adjust-selected-product-name">{product.name}</strong>
        <div style={{ color: 'var(--color-muted)', fontSize: 'var(--text-sm)' }}>
          {product.sku} · on hand {product.onHand}
        </div>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={onClear}
        data-testid="adjust-selected-product-clear"
      >
        {t('common.change')}
      </Button>
    </div>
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Pull the offending field name out of an `ErrorEnvelope` for VALIDATION
 * envelopes. Other envelopes are not field-scoped and are handled by the
 * call site.
 */
function readErrorField(
  error: ErrorEnvelope | null,
): 'productId' | 'quantityDelta' | 'reason' | null {
  if (error === null) return null;
  if (error.code !== 'VALIDATION') return null;
  const details = error.details;
  if (details === undefined) return null;
  const field = (details as { field?: unknown }).field;
  if (field === 'productId' || field === 'quantityDelta' || field === 'reason') {
    return field;
  }
  return null;
}
