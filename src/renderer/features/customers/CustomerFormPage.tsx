/**
 * Customer create / edit form. Submits `customers:upsert`; create vs edit
 * keyed off the optional `customer` prop. Admin-only. Req 7.1, 7.2, 8.3.
 */

import {
  useCallback,
  useId,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';

import { Button, EmptyState, Field, Input, PageHeader } from '@renderer/components/ui';
import { useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';
import { useAuth } from '@renderer/lib/auth-context';

import type { CustomerDTO, CustomerInput } from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

export interface CustomerFormPageProps {
  /** When provided the form opens in edit mode, pre-populated from the DTO. */
  readonly customer?: CustomerDTO;
  /**
   * Called when the user successfully submits, or clicks Cancel.
   * Receives the resulting `CustomerDTO` on success; `undefined` on cancel.
   */
  readonly onClose: (saved?: CustomerDTO) => void;
}

/** Bounds mirror `customer.service.ts` for early client feedback. */
const NAME_MIN = 1;
const NAME_MAX = 100;
const PHONE_MAX = 30;

interface FormState {
  name: string;
  phone: string;
}

function blankState(): FormState {
  return { name: '', phone: '' };
}

function stateFromDTO(c: CustomerDTO): FormState {
  return { name: c.name, phone: c.phone ?? '' };
}

interface ClientErrors {
  readonly name?: string;
  readonly phone?: string;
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
  return errors;
}

function hasErrors(errors: ClientErrors): boolean {
  return Object.keys(errors).length > 0;
}

/** Build a `CustomerInput` from validated form state. */
function buildInput(state: FormState, existingId: string | undefined): CustomerInput {
  const trimmedPhone = state.phone.trim();
  const base: CustomerInput = {
    name: state.name.trim(),
    phone: trimmedPhone === '' ? null : trimmedPhone,
  };
  if (existingId !== undefined) {
    return { ...base, id: existingId };
  }
  return base;
}

/** Pull the offending field name out of a VALIDATION error envelope. */
function readErrorField(error: ErrorEnvelope): string | null {
  const details = error.details;
  if (details === undefined) return null;
  const field = (details as { field?: unknown }).field;
  if (typeof field !== 'string' || field.length === 0) return null;
  return field;
}

export function CustomerFormPage(props: CustomerFormPageProps): ReactElement {
  const { session } = useAuth();

  if (session?.role !== 'Admin') {
    return <PermissionDenied />;
  }

  return <CustomerFormPageInner {...props} />;
}

function PermissionDenied(): ReactElement {
  const t = useT();
  return (
    <main role="alert" data-testid="customer-form-permission-denied" className="page">
      <EmptyState title={t('error.permissionDenied')} description={t('error.forbidden')} />
    </main>
  );
}

function CustomerFormPageInner({ customer, onClose }: CustomerFormPageProps): ReactElement {
  const t = useT();
  const api = useApi();
  const idPrefix = useId();
  const isEdit = customer !== undefined;

  const [state, setState] = useState<FormState>(() =>
    customer !== undefined ? stateFromDTO(customer) : blankState(),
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

      const input = buildInput(state, customer?.id);
      setSubmitting(true);
      setServerError(null);

      void (async () => {
        try {
          const result = await api['customers:upsert'](input);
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
    [api, canSubmit, customer?.id, onClose, state],
  );

  const handleCancel = useCallback((): void => {
    onClose();
  }, [onClose]);

  // VALIDATION targets a specific field; everything else is page-level.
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
    <main data-testid="customer-form-page" className="page">
      <PageHeader title={isEdit ? t('customers.edit') : t('customers.new')} />

      <form
        onSubmit={handleSubmit}
        noValidate
        className="card card--pad"
        style={{ maxWidth: '640px' }}
      >
        <TextField
          id={`${idPrefix}-name`}
          label={t('common.name')}
          required
          value={state.name}
          onChange={(v) => {
            setField('name', v);
          }}
          error={inlineMessage('name')}
        />

        <TextField
          id={`${idPrefix}-phone`}
          label={t('common.phone')}
          optionalText={t('common.optional')}
          value={state.phone}
          onChange={(v) => {
            setField('phone', v);
          }}
          error={inlineMessage('phone')}
          inputMode="tel"
        />

        {serverError !== null && serverField === null ? (
          <div
            role="alert"
            data-testid="customer-form-banner"
            className="alert alert--danger"
            style={{ marginTop: 'var(--space-4)' }}
          >
            <span className="alert__title">{serverError.code}</span>
            <span>
              {serverError.code === 'FK_VIOLATION'
                ? 'This customer no longer exists.'
                : serverError.message}
            </span>
          </div>
        ) : null}

        <div style={{ marginTop: 'var(--space-6)', display: 'flex', gap: 'var(--space-2)' }}>
          <Button
            type="submit"
            disabled={!canSubmit}
            loading={submitting}
            data-testid="customer-form-submit"
          >
            {submitting ? t('common.saving') : isEdit ? t('common.save') : t('common.create')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={handleCancel}
            disabled={submitting}
            data-testid="customer-form-cancel"
          >
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </main>
  );
}

interface TextFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly required?: boolean;
  readonly error: string | undefined;
  readonly inputMode?: 'text' | 'tel';
  readonly optionalText?: string;
}

function TextField(props: TextFieldProps): ReactElement {
  const hasError = props.error !== undefined;
  const errorId = hasError ? `${props.id}-error` : undefined;

  return (
    <Field
      label={props.label}
      htmlFor={props.id}
      {...(props.required !== true ? { optional: true } : {})}
      {...(props.optionalText !== undefined ? { optionalText: props.optionalText } : {})}
    >
      <Input
        id={props.id}
        type="text"
        invalid={hasError}
        aria-invalid={hasError}
        {...(errorId !== undefined ? { 'aria-describedby': errorId } : {})}
        required={props.required === true}
        value={props.value}
        onChange={(e) => {
          props.onChange(e.target.value);
        }}
        {...(props.inputMode !== undefined ? { inputMode: props.inputMode } : {})}
      />
      {hasError ? (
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
