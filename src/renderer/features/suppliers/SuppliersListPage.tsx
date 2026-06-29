import {
  useCallback,
  useState,
  type ChangeEvent,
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
import { VirtualizedTable } from '@renderer/components/VirtualizedTable';
import { useT } from '@renderer/i18n';
import { useAuth } from '@renderer/lib/auth-context';

import { SupplierDetailPage } from './SupplierDetailPage';
import { SupplierFormPage } from './SupplierFormPage';

import type { SupplierDTO } from '@shared/dto/index';

type ViewMode =
  | { readonly kind: 'list' }
  | { readonly kind: 'create' }
  | { readonly kind: 'edit'; readonly supplier: SupplierDTO }
  | { readonly kind: 'detail'; readonly supplierId: string };

/** Grid column template shared by the table header and rows. */
const ROW_GRID_COLUMNS = '1fr 12rem 1fr 6rem';

export function SuppliersListPage(): ReactElement {
  const { session } = useAuth();

  if (session?.role !== 'Admin') {
    return <PermissionDenied />;
  }

  return <SuppliersListPageInner />;
}

function PermissionDenied(): ReactElement {
  const t = useT();
  return (
    <main data-testid="suppliers-permission-denied" className="page">
      <Alert tone="danger" title={t('error.permissionDenied')}>
        {t('error.forbidden')}
      </Alert>
    </main>
  );
}

function SuppliersListPageInner(): ReactElement {
  const t = useT();
  const [search, setSearch] = useState('');
  const [view, setView] = useState<ViewMode>({ kind: 'list' });

  const openCreate = useCallback((): void => {
    setView({ kind: 'create' });
  }, []);

  const openEdit = useCallback((supplier: SupplierDTO): void => {
    setView({ kind: 'edit', supplier });
  }, []);

  const openDetail = useCallback((supplier: SupplierDTO): void => {
    setView({ kind: 'detail', supplierId: supplier.id });
  }, []);

  const closeForm = useCallback((): void => {
    setView({ kind: 'list' });
  }, []);

  // Declared before the form-branch early returns so React's hooks-order
  // invariant holds; stable identity keeps the virtualized list from
  // re-rendering every row on unrelated parent updates.
  const renderRow = useCallback(
    (row: SupplierDTO): ReactElement => (
      <SupplierRow row={row} onOpen={openDetail} onEdit={openEdit} />
    ),
    [openDetail, openEdit],
  );

  if (view.kind === 'create') {
    return <SupplierFormPage onClose={closeForm} />;
  }
  if (view.kind === 'edit') {
    return <SupplierFormPage supplier={view.supplier} onClose={closeForm} />;
  }
  if (view.kind === 'detail') {
    return (
      <SupplierDetailPage
        supplierId={view.supplierId}
        onClose={closeForm}
        onEdit={openEdit}
      />
    );
  }

  return (
    <main className="page">
      <PageHeader
        title={t('suppliers.title')}
        subtitle={t('suppliers.subtitle')}
        actions={
          <Button
            type="button"
            variant="primary"
            onClick={openCreate}
            data-testid="suppliers-new-button"
          >
            {t('suppliers.new')}
          </Button>
        }
      />

      <section
        aria-label="Filters"
        style={{ maxWidth: '24rem', marginBottom: 'var(--space-4)' }}
      >
        <Field label={t('common.search')} htmlFor="suppliers-search">
          <Input
            id="suppliers-search"
            type="search"
            value={search}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              setSearch(e.target.value);
            }}
            placeholder={t('suppliers.searchPlaceholder')}
          />
        </Field>
      </section>

      <SuppliersTableHeader />

      <VirtualizedTable
        channel="suppliers:list"
        pageSize={50}
        withCount
        search={search}
        rowHeight={56}
        height={560}
        renderRow={renderRow}
        emptyState={<SuppliersEmpty search={search} />}
      />
    </main>
  );
}

function SuppliersTableHeader(): ReactElement {
  const t = useT();
  return (
    <div
      role="row"
      data-testid="suppliers-table-header"
      style={{
        display: 'grid',
        gridTemplateColumns: ROW_GRID_COLUMNS,
        gap: 'var(--space-2)',
        padding: 'var(--space-3) var(--space-4)',
        fontWeight: 600,
        fontSize: 'var(--text-sm)',
        color: 'var(--color-muted)',
        background: 'var(--color-surface)',
        borderBottom: '1px solid var(--color-border)',
      }}
    >
      <span>{t('common.name')}</span>
      <span>{t('common.phone')}</span>
      <span>{t('common.address')}</span>
      <span style={{ textAlign: 'right' }}>{t('common.actions')}</span>
    </div>
  );
}

interface SupplierRowProps {
  readonly row: SupplierDTO;
  readonly onOpen: (supplier: SupplierDTO) => void;
  readonly onEdit: (supplier: SupplierDTO) => void;
}

function SupplierRow({ row, onOpen, onEdit }: SupplierRowProps): ReactElement {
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
    // Stop propagation so the row click does not also fire — the edit
    // button is a focused affordance inside a clickable row.
    e.stopPropagation();
    onEdit(row);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleOpen}
      onKeyDown={handleKey}
      data-testid={`suppliers-row-${row.id}`}
      data-supplier-id={row.id}
      style={{
        display: 'grid',
        gridTemplateColumns: ROW_GRID_COLUMNS,
        gap: 'var(--space-2)',
        padding: 'var(--space-3) var(--space-4)',
        cursor: 'pointer',
        borderBottom: '1px solid var(--color-border)',
        alignItems: 'center',
        height: '100%',
        boxSizing: 'border-box',
      }}
    >
      <span>{row.name}</span>
      <span style={{ color: 'var(--color-muted)' }}>{row.phone ?? '—'}</span>
      <span style={{ color: 'var(--color-muted)' }}>{row.address ?? '—'}</span>
      <span style={{ textAlign: 'right' }}>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={handleEdit}
          data-testid={`suppliers-row-edit-${row.id}`}
        >
          {t('common.edit')}
        </Button>
      </span>
    </div>
  );
}

function SuppliersEmpty({ search }: { readonly search: string }): ReactElement {
  const t = useT();
  const isSearching = search.trim().length > 0;
  return (
    <div data-testid="suppliers-empty">
      <EmptyState
        title={isSearching ? `No suppliers match "${search}".` : t('suppliers.empty')}
      />
    </div>
  );
}
