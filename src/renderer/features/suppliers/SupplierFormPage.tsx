import {
  useCallback,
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
  Textarea,
} from '@renderer/components/ui';
import { useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';

import type { SupplierDTO, SupplierInput } from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

export interface SupplierFormPageProps {
  /** When provided the form opens in edit mode, pre-populated from the DTO. */
  readonly supplier?: SupplierDTO;
  /**
   * Called when the user successfully submits, or clicks Cancel.
   * Receives the resulting `SupplierDTO` on success; receives
   * `undefined` on cancel.
   */
  readonly onClose: (saved?: SupplierDTO) => void;
}

// Bounds mirror `supplier.service.ts` so the renderer can give early
// feedback before submitting.
const NAME_MIN = 1;
const NAME_MAX = 100;
const PHONE_MAX = 30;
const ADDRESS_MAX = 200;

interface FormState {
  name: string;
  phone: string;
  address: string;
}

function blankState(): FormState {
  return { name: '', phone: '', address: '' };
}

function stateFromDTO(s: SupplierDTO): FormState {
  return {
    name: s.name,
    phone: s.phone ?? '',
    address: s.address ?? '',
  };
}

interface ClientErrors {
  readonly name?: string;
  readonly phone?: string;
  readonly address?: string;
}

function validate(state: FormState): ClientErrors {
  const errors: { -readonly [K in keyof ClientErrors]?: string } = {};
  const trimmedName = state.name.trim();
  if (trimmedName.length < NAME_MIN) {
    errors.name = 'Name is required.';
  } else if (trimmedName.length > NAME_MAX) {
    errors.name = `Name must be ${String(NAME_MAX)} characters or fewer.`;
  }
  if (state.phone.trim().length > PHONE_MAX) {
    errors.phone = `Phone must be ${String(PHONE_MAX)} characters or fewer.`;
  }
  if (state.address.trim().length > ADDRESS_MAX) {
    errors.address = `Address must be ${String(ADDRESS_MAX)} characters or fewer.`;
  }
  return errors;
}

function hasErrors(errors: ClientErrors): boolean {
  return Object.keys(errors).length > 0;
}

function buildInput(state: FormState, existingId: string | undefined): SupplierInput {
  const trimmedPhone = state.phone.trim();
  const trimmedAddress = state.address.trim();
  const base: SupplierInput = {
    name: state.name.trim(),
    phone: trimmedPhone === '' ? null : trimmedPhone,
    address: trimmedAddress === '' ? null : trimmedAddress,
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

export function SupplierFormPage({
  supplier,
  onClose,
}: SupplierFormPageProps): ReactElement {
  const api = useApi();
  const t = useT();
  const idPrefix = useId();
  const isEdit = supplier !== undefined;

  const [state, setState] = useState<FormState>(() =>
    supplier !== undefined ? stateFromDTO(supplier) : blankState(),
  );
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<ErrorEnvelope | null>(null);

  const setField = useCallback(<K extends keyof FormState>(key: K, value: string): void => {
    setState((prev) => ({ ...prev, [key]: value }));
    setServerError(null);
  }, []);

  const clientErrors = validate(state);
  const canSubmit = !submitting && !hasErrors(clientErrors);

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      if (!canSubmit) return;

      const input = buildInput(state, supplier?.id);
      setSubmitting(true);
      setServerError(null);

      void (async () => {
        try {
          const result = await api['suppliers:upsert'](input);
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
    [api, canSubmit, onClose, state, supplier?.id],
  );

  const handleCancel = useCallback((): void => {
    onClose();
  }, [onClose]);

  // VALIDATION targets a specific field; everything else falls through
  // to the page-level banner.
  const serverField =
    serverError !== null && serverError.code === 'VALIDATION'
      ? readErrorField(serverError)
      : null;

  const inlineMessage = (key: keyof FormState): string | undefined => {
    const clientMsg = clientErrors[key];
    if (clientMsg !== undefined) return clientMsg;
    if (serverField === key && serverError !== null) {
      return serverError.message;
    }
    return undefined;
  };

  return (
    <main className="page" style={{ maxWidth: '640px' }}>
      <PageHeader title={isEdit ? t('suppliers.edit') : t('suppliers.new')} />

      <Card>
        <form onSubmit={handleSubmit} noValidate>
          <FormField
            id={`${idPrefix}-name`}
            label={t('common.name')}
            required
            value={state.name}
            onChange={(v) => {
              setField('name', v);
            }}
            error={inlineMessage('name')}
          />

          <FormField
            id={`${idPrefix}-phone`}
            label={t('common.phone')}
            optionalText={t('common.optional')}
            optional
            value={state.phone}
            onChange={(v) => {
              setField('phone', v);
            }}
            error={inlineMessage('phone')}
          />

          <FormField
            id={`${idPrefix}-address`}
            label={t('common.address')}
            optionalText={t('common.optional')}
            optional
            value={state.address}
            onChange={(v) => {
              setField('address', v);
            }}
            error={inlineMessage('address')}
            multiline
          />

          {serverError !== null && serverField === null ? (
            <div data-testid="supplier-form-banner" style={{ marginTop: 'var(--space-4)' }}>
              <Alert tone="danger" title={serverError.code}>
                {serverError.code === 'FK_VIOLATION'
                  ? 'This supplier no longer exists.'
                  : serverError.message}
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
              data-testid="supplier-form-submit"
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
              data-testid="supplier-form-cancel"
            >
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      </Card>
    </main>
  );
}

interface FormFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly required?: boolean;
  readonly optional?: boolean;
  readonly optionalText?: string;
  readonly multiline?: boolean;
  readonly error: string | undefined;
}

function FormField(props: FormFieldProps): ReactElement {
  const errorId = props.error !== undefined ? `${props.id}-error` : undefined;
  const invalid = props.error !== undefined;
  const shared = {
    id: props.id,
    'aria-invalid': invalid,
    'aria-describedby': errorId,
    required: props.required === true,
    value: props.value,
    onChange: (
      e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      props.onChange(e.target.value);
    },
  };

  return (
    <Field
      label={props.label}
      htmlFor={props.id}
      optional={props.optional === true}
      {...(props.optionalText !== undefined ? { optionalText: props.optionalText } : {})}
    >
      {props.multiline === true ? (
        <Textarea {...shared} rows={3} maxLength={ADDRESS_MAX} />
      ) : (
        <Input {...shared} type="text" invalid={invalid} />
      )}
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
