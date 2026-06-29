/**
 * Customers list page: virtualized directory browser over `customers:list`
 * with a debounced phone-prefix search. Validates Req 7.1, 7.3, 8.3, 16.x.
 */

import {
  useCallback,
  useEffect,
  useState,
  type ChangeEvent,
  type ReactElement,
} from 'react';

import { Button, EmptyState, Field, Input, PageHeader } from '@renderer/components/ui';
import { VirtualizedTable } from '@renderer/components/VirtualizedTable';
import { formatDate, useT } from '@renderer/i18n';
import { useAuth } from '@renderer/lib/auth-context';

import { CustomerDetailPage } from './CustomerDetailPage';
import { CustomerFormPage } from './CustomerFormPage';

import type { CustomerDTO, CustomerFilter } from '@shared/dto/index';

/** Debounce window for the phone-prefix input. */
const SEARCH_DEBOUNCE_MS = 300;

/** Page size sent to `customers:list`. */
const PAGE_SIZE = 50;

/** Per-row height in CSS pixels. */
const ROW_HEIGHT = 56;

/** Visible-window height for the virtualized list. */
const TABLE_HEIGHT = 560;

/** Grid column template shared by header + rows. */
const ROW_GRID_COLUMNS = '1fr 12rem 12rem 6rem';

type ViewMode =
  | { readonly kind: 'list' }
  | { readonly kind: 'create' }
  | { readonly kind: 'edit'; readonly customer: CustomerDTO }
  | { readonly kind: 'detail'; readonly customerId: string };

export function CustomersListPage(): ReactElement {
  const { session } = useAuth();

  if (session === null) {
    return <PermissionDenied />;
  }

  return <CustomersListPageInner />;
}

function PermissionDenied(): ReactElement {
  const t = useT();
  return (
    <main role="alert" data-testid="customers-permission-denied" className="page">
      <EmptyState
        title={t('error.permissionDenied')}
        description="You must be signed in to view the customer directory."
      />
    </main>
  );
}

function CustomersListPageInner(): ReactElement {
  const t = useT();
  const { session } = useAuth();
  const isAdmin = session?.role === 'Admin';

  const [phoneInput, setPhoneInput] = useState('');
  const [debouncedPhone, setDebouncedPhone] = useState('');
  const [view, setView] = useState<ViewMode>({ kind: 'list' });

  // Debounce the phone-prefix input so the forwarded filter only
  // changes on a stable keystroke sequence (Req 16.3).
  useEffect(() => {
    if (phoneInput === debouncedPhone) return undefined;
    const handle = setTimeout(() => {
      setDebouncedPhone(phoneInput);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [phoneInput, debouncedPhone]);

  const openCreate = useCallback((): void => {
    setView({ kind: 'create' });
  }, []);

  const openEdit = useCallback((customer: CustomerDTO): void => {
    setView({ kind: 'edit', customer });
  }, []);

  const openDetail = useCallback((customer: CustomerDTO): void => {
    setView({ kind: 'detail', customerId: customer.id });
  }, []);

  const closeForm = useCallback((): void => {
    setView({ kind: 'list' });
  }, []);

  // Declared before the form-branch early returns so React's
  // hooks-order invariant holds.
  const renderRow = useCallback(
    (row: CustomerDTO): ReactElement => (
      <CustomerRow row={row} canEdit={isAdmin} onOpen={openDetail} onEdit={openEdit} />
    ),
    [isAdmin, openDetail, openEdit],
  );

  if (view.kind === 'create') {
    return <CustomerFormPage onClose={closeForm} />;
  }
  if (view.kind === 'edit') {
    return <CustomerFormPage customer={view.customer} onClose={closeForm} />;
  }
  if (view.kind === 'detail') {
    return (
      <CustomerDetailPage
        customerId={view.customerId}
        onClose={closeForm}
        {...(isAdmin ? { onEdit: openEdit } : {})}
      />
    );
  }

  const trimmedPhone = debouncedPhone.trim();
  const filter: CustomerFilter | undefined =
    trimmedPhone.length > 0 ? { phonePrefix: trimmedPhone } : undefined;

  return (
    <main data-testid="customers-page" className="page">
      <PageHeader
        title={t('customers.title')}
        subtitle={t('customers.subtitle')}
        actions={
          isAdmin ? (
            <Button type="button" onClick={openCreate} data-testid="customers-new-button">
              {t('customers.new')}
            </Button>
          ) : null
        }
      />

      <section aria-label="Filters" style={{ maxWidth: '24rem', marginBottom: 'var(--space-4)' }}>
        <Field label={t('common.search')} htmlFor="customers-phone-search">
          <Input
            id="customers-phone-search"
            data-testid="customers-phone-search"
            type="search"
            inputMode="tel"
            value={phoneInput}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              setPhoneInput(e.target.value);
            }}
            placeholder={t('customers.searchPlaceholder')}
          />
        </Field>
      </section>

      <CustomersTableHeader />

      <VirtualizedTable
        channel="customers:list"
        pageSize={PAGE_SIZE}
        withCount
        {...(filter !== undefined ? { filter } : {})}
        rowHeight={ROW_HEIGHT}
        height={TABLE_HEIGHT}
        renderRow={renderRow}
        emptyState={
          <div data-testid="customers-empty">
            <EmptyState
              title={
                trimmedPhone.length > 0
                  ? `No customers match "${trimmedPhone}".`
                  : t('customers.empty')
              }
            />
          </div>
        }
      />
    </main>
  );
}

function CustomersTableHeader(): ReactElement {
  const t = useT();
  return (
    <div
      role="row"
      data-testid="customers-table-header"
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
      <span>{t('common.name')}</span>
      <span>{t('common.phone')}</span>
      <span>{t('common.created')}</span>
      <span style={{ textAlign: 'right' }}>{t('common.actions')}</span>
    </div>
  );
}

interface CustomerRowProps {
  readonly row: CustomerDTO;
  readonly canEdit: boolean;
  readonly onOpen: (customer: CustomerDTO) => void;
  readonly onEdit: (customer: CustomerDTO) => void;
}

function CustomerRow({ row, canEdit, onOpen, onEdit }: CustomerRowProps): ReactElement {
  const t = useT();

  const handleOpen = (): void => {
    onOpen(row);
  };
  const handleKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen(row);
    }
  };
  const handleEdit = (e: React.MouseEvent<HTMLButtonElement>): void => {
    // Stop propagation so the row click does not also fire.
    e.stopPropagation();
    onEdit(row);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleOpen}
      onKeyDown={handleKey}
      data-testid={`customers-row-${row.id}`}
      data-customer-id={row.id}
      style={{
        display: 'grid',
        gridTemplateColumns: ROW_GRID_COLUMNS,
        gap: 'var(--space-2)',
        padding: 'var(--space-2) var(--space-3)',
        cursor: 'pointer',
        alignItems: 'center',
        height: '100%',
        borderBottom: '1px solid var(--color-border)',
      }}
    >
      <span>{row.name}</span>
      <span style={{ color: 'var(--color-muted)' }}>{row.phone ?? '—'}</span>
      <span style={{ color: 'var(--color-muted)' }} title={row.createdAt}>
        {formatDate(row.createdAt)}
      </span>
      <span style={{ textAlign: 'right' }}>
        {canEdit ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={handleEdit}
            data-testid={`customers-row-edit-${row.id}`}
          >
            {t('common.edit')}
          </Button>
        ) : (
          <span style={{ color: 'var(--color-faint)' }}>—</span>
        )}
      </span>
    </div>
  );
}
