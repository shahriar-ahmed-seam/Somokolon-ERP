import {
  useCallback,
  useEffect,
  useId,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';

import {
  Alert,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  Select,
} from '@renderer/components/ui';
import { useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';

import type { CategoryDTO, ProductDTO, ProductInput } from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

export interface ProductFormPageProps {
  /** When provided the form opens in edit mode, pre-populated from the DTO. */
  readonly product?: ProductDTO;
  /**
   * Optional category list. Passing it from the list page avoids a second
   * `categories:list` round trip; if omitted, the form fetches its own copy
   * on mount.
   */
  readonly categories?: readonly CategoryDTO[];
  /**
   * Called when the user successfully submits, or clicks Cancel. Receives the
   * resulting `ProductDTO` on success; receives `undefined` on cancel.
   */
  readonly onClose: (saved?: ProductDTO) => void;
}

// Each field is held as its raw string; numeric coercion happens once at
// submit time so the user can type `12.` without snapping back to `12`.
interface FormState {
  sku: string;
  name: string;
  categoryId: string;
  barcode: string;
  buyPrice: string;
  sellPrice: string;
  taxRate: string;
  warrantyMonths: string;
  reorderLevel: string;
}

function blankState(): FormState {
  return {
    sku: '',
    name: '',
    categoryId: '',
    barcode: '',
    buyPrice: '0',
    sellPrice: '0',
    taxRate: '0',
    warrantyMonths: '0',
    reorderLevel: '0',
  };
}

function stateFromDTO(p: ProductDTO): FormState {
  return {
    sku: p.sku,
    name: p.name,
    categoryId: p.categoryId,
    barcode: p.barcode ?? '',
    buyPrice: p.buyPrice,
    sellPrice: p.sellPrice,
    taxRate: p.taxRate,
    warrantyMonths: String(p.warrantyMonths),
    reorderLevel: String(p.reorderLevel),
  };
}

interface ClientErrors {
  readonly sku?: string;
  readonly name?: string;
  readonly categoryId?: string;
  readonly buyPrice?: string;
  readonly sellPrice?: string;
  readonly taxRate?: string;
  readonly warrantyMonths?: string;
  readonly reorderLevel?: string;
}

const DECIMAL_RE = /^\d+(\.\d+)?$/;
const INT_RE = /^\d+$/;

// Client-side guardrails gate the submit button; the server still validates
// everything authoritatively.
function validate(state: FormState): ClientErrors {
  const errors: { -readonly [K in keyof ClientErrors]?: string } = {};
  if (state.sku.trim().length === 0) errors.sku = 'SKU is required.';
  if (state.name.trim().length === 0) errors.name = 'Name is required.';
  if (state.categoryId.length === 0) errors.categoryId = 'Category is required.';

  if (!DECIMAL_RE.test(state.buyPrice.trim())) {
    errors.buyPrice = 'Buy price must be a non-negative number.';
  }
  if (!DECIMAL_RE.test(state.sellPrice.trim())) {
    errors.sellPrice = 'Sell price must be a non-negative number.';
  }
  if (!DECIMAL_RE.test(state.taxRate.trim())) {
    errors.taxRate = 'Tax rate must be a non-negative number.';
  }
  if (!INT_RE.test(state.warrantyMonths.trim())) {
    errors.warrantyMonths = 'Warranty months must be a non-negative integer.';
  }
  if (!INT_RE.test(state.reorderLevel.trim())) {
    errors.reorderLevel = 'Reorder level must be a non-negative integer.';
  }
  return errors;
}

function hasErrors(errors: ClientErrors): boolean {
  return Object.keys(errors).length > 0;
}

function buildInput(state: FormState, existingId: string | undefined): ProductInput {
  const trimmedBarcode = state.barcode.trim();
  const base: ProductInput = {
    sku: state.sku.trim(),
    name: state.name.trim(),
    categoryId: state.categoryId,
    buyPrice: state.buyPrice.trim(),
    sellPrice: state.sellPrice.trim(),
    taxRate: state.taxRate.trim(),
    warrantyMonths: Number.parseInt(state.warrantyMonths.trim(), 10),
    reorderLevel: Number.parseInt(state.reorderLevel.trim(), 10),
    barcode: trimmedBarcode === '' ? null : trimmedBarcode,
  };
  if (existingId !== undefined) {
    return { ...base, id: existingId };
  }
  return base;
}

function readErrorField(error: ErrorEnvelope): string | null {
  const details = error.details;
  if (details === undefined) return null;
  const field = (details as { field?: unknown }).field;
  if (typeof field !== 'string' || field.length === 0) return null;
  return field;
}

export function ProductFormPage({
  product,
  categories,
  onClose,
}: ProductFormPageProps): ReactElement {
  const api = useApi();
  const t = useT();
  const idPrefix = useId();
  const isEdit = product !== undefined;

  const [state, setState] = useState<FormState>(() =>
    product !== undefined ? stateFromDTO(product) : blankState(),
  );
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<ErrorEnvelope | null>(null);

  // Either supplied by the parent (cheap path) or fetched once here. The
  // cancellation flag prevents a late response clobbering an unmounted form.
  const [localCategories, setLocalCategories] = useState<readonly CategoryDTO[]>(
    categories ?? [],
  );
  const needsCategoryFetch = categories === undefined;
  useEffect(() => {
    if (!needsCategoryFetch) return undefined;
    let cancelled = false;
    void (async () => {
      const result = await api['categories:list']();
      if (cancelled) return;
      if (result.ok) {
        setLocalCategories(result.value.rows);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, needsCategoryFetch]);

  const setField = useCallback(<K extends keyof FormState>(key: K, value: string): void => {
    setState((prev) => ({ ...prev, [key]: value }));
    // Clear the server error as soon as the user edits; the next submit
    // re-issues the request and either confirms the fix or re-surfaces it.
    setServerError(null);
  }, []);

  const clientErrors = validate(state);
  const canSubmit = !submitting && !hasErrors(clientErrors);

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      if (!canSubmit) return;

      const input = buildInput(state, product?.id);
      setSubmitting(true);
      setServerError(null);

      void (async () => {
        try {
          const result = await api['products:upsert'](input);
          if (result.ok) {
            onClose(result.value);
            return;
          }
          setServerError(result.error);
        } finally {
          setSubmitting(false);
        }
      })();
    },
    [api, canSubmit, onClose, product?.id, state],
  );

  const handleCancel = useCallback((): void => {
    onClose();
  }, [onClose]);

  // For VALIDATION and UNIQUE_VIOLATION envelopes the service tells us which
  // field tripped; anything else lives in the page-level banner.
  const serverField =
    serverError !== null &&
    (serverError.code === 'VALIDATION' || serverError.code === 'UNIQUE_VIOLATION')
      ? readErrorField(serverError)
      : null;

  const inlineMessage = (key: keyof FormState): string | undefined => {
    const clientMsg = clientErrors[key as keyof ClientErrors];
    if (clientMsg !== undefined) return clientMsg;
    if (serverField === key && serverError !== null) {
      if (serverError.code === 'UNIQUE_VIOLATION') {
        return `This ${key} is already in use.`;
      }
      return serverError.message;
    }
    return undefined;
  };

  const barcodeError =
    serverField === 'barcode' && serverError !== null
      ? serverError.code === 'UNIQUE_VIOLATION'
        ? 'This barcode is already in use.'
        : serverError.message
      : undefined;

  return (
    <main className="page" style={{ maxWidth: '640px' }}>
      <PageHeader title={isEdit ? t('products.edit') : t('products.new')} />

      <Card>
        <form onSubmit={handleSubmit} noValidate>
          <ProductField
            id={`${idPrefix}-sku`}
            label={t('products.sku')}
            required
            value={state.sku}
            onChange={(v) => {
              setField('sku', v);
            }}
            error={inlineMessage('sku')}
          />

          <ProductField
            id={`${idPrefix}-name`}
            label={t('common.name')}
            required
            value={state.name}
            onChange={(v) => {
              setField('name', v);
            }}
            error={inlineMessage('name')}
          />

          <ProductSelectField
            id={`${idPrefix}-categoryId`}
            label={t('products.category')}
            required
            value={state.categoryId}
            onChange={(v) => {
              setField('categoryId', v);
            }}
            options={localCategories}
            error={inlineMessage('categoryId')}
          />

          <ProductField
            id={`${idPrefix}-barcode`}
            label={t('products.barcode')}
            optionalText={t('common.optional')}
            optional
            value={state.barcode}
            onChange={(v) => {
              setField('barcode', v);
            }}
            error={barcodeError}
          />

          <ProductField
            id={`${idPrefix}-buyPrice`}
            label={t('products.buyPrice')}
            required
            inputMode="decimal"
            value={state.buyPrice}
            onChange={(v) => {
              setField('buyPrice', v);
            }}
            error={inlineMessage('buyPrice')}
          />

          <ProductField
            id={`${idPrefix}-sellPrice`}
            label={t('products.sellPrice')}
            required
            inputMode="decimal"
            value={state.sellPrice}
            onChange={(v) => {
              setField('sellPrice', v);
            }}
            error={inlineMessage('sellPrice')}
          />

          <ProductField
            id={`${idPrefix}-taxRate`}
            label={t('products.taxRate')}
            required
            inputMode="decimal"
            value={state.taxRate}
            onChange={(v) => {
              setField('taxRate', v);
            }}
            error={inlineMessage('taxRate')}
          />

          <ProductField
            id={`${idPrefix}-warrantyMonths`}
            label={t('products.warranty')}
            required
            inputMode="numeric"
            value={state.warrantyMonths}
            onChange={(v) => {
              setField('warrantyMonths', v);
            }}
            error={inlineMessage('warrantyMonths')}
          />

          <ProductField
            id={`${idPrefix}-reorderLevel`}
            label={t('products.reorderLevel')}
            required
            inputMode="numeric"
            value={state.reorderLevel}
            onChange={(v) => {
              setField('reorderLevel', v);
            }}
            error={inlineMessage('reorderLevel')}
          />

          {serverError !== null && serverField === null ? (
            <div data-testid="product-form-banner" style={{ marginTop: 'var(--space-4)' }}>
              <Alert tone="danger" title={serverError.code}>
                {serverError.message}
              </Alert>
            </div>
          ) : null}

          <div
            style={{
              marginTop: 'var(--space-6)',
              display: 'flex',
              gap: 'var(--space-2)',
            }}
          >
            <Button
              type="submit"
              variant="primary"
              disabled={!canSubmit}
              loading={submitting}
              data-testid="product-form-submit"
            >
              {submitting
                ? t('common.saving')
                : isEdit
                  ? t('common.save')
                  : t('common.create')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={handleCancel}
              disabled={submitting}
              data-testid="product-form-cancel"
            >
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      </Card>
    </main>
  );
}

interface ProductFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly required?: boolean;
  readonly optional?: boolean;
  readonly optionalText?: string;
  readonly inputMode?: 'decimal' | 'numeric';
  /**
   * Inline error message. Typed as `string | undefined` (not optional) so
   * callers can forward a validation lookup directly under
   * `exactOptionalPropertyTypes`.
   */
  readonly error: string | undefined;
}

function ProductField(props: ProductFieldProps): ReactElement {
  const errorId = props.error !== undefined ? `${props.id}-error` : undefined;
  const invalid = props.error !== undefined;
  return (
    <Field
      label={props.label}
      htmlFor={props.id}
      optional={props.optional === true}
      {...(props.optionalText !== undefined ? { optionalText: props.optionalText } : {})}
    >
      <Input
        id={props.id}
        type="text"
        required={props.required === true}
        invalid={invalid}
        aria-invalid={invalid}
        aria-describedby={errorId}
        {...(props.inputMode !== undefined ? { inputMode: props.inputMode } : {})}
        value={props.value}
        onChange={(e) => {
          props.onChange(e.target.value);
        }}
      />
      {props.error !== undefined ? (
        <span
          id={errorId}
          role="alert"
          data-testid={`${props.id}-error`}
          className="field__error"
        >
          {props.error}
        </span>
      ) : null}
    </Field>
  );
}

interface ProductSelectFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly options: readonly CategoryDTO[];
  readonly required?: boolean;
  readonly error: string | undefined;
}

function ProductSelectField(props: ProductSelectFieldProps): ReactElement {
  const errorId = props.error !== undefined ? `${props.id}-error` : undefined;
  const invalid = props.error !== undefined;
  return (
    <Field label={props.label} htmlFor={props.id}>
      <Select
        id={props.id}
        required={props.required === true}
        invalid={invalid}
        aria-invalid={invalid}
        aria-describedby={errorId}
        value={props.value}
        onChange={(e) => {
          props.onChange(e.target.value);
        }}
      >
        <option value="">Select a category…</option>
        {props.options.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
      {props.error !== undefined ? (
        <span
          id={errorId}
          role="alert"
          data-testid={`${props.id}-error`}
          className="field__error"
        >
          {props.error}
        </span>
      ) : null}
    </Field>
  );
}
