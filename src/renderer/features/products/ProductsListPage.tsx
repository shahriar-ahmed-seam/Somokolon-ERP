import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type ReactElement,
} from 'react';

import {
  Button,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
} from '@renderer/components/ui';
import { VirtualizedTable } from '@renderer/components/VirtualizedTable';
import { formatMoney, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';
import { useAuth } from '@renderer/lib/auth-context';

import { ProductFormPage } from './ProductFormPage';

import type { CategoryDTO, ProductDTO, ProductFilter } from '@shared/dto/index';

type ViewMode =
  | { readonly kind: 'list' }
  | { readonly kind: 'create' }
  | { readonly kind: 'edit'; readonly product: ProductDTO };

/** Grid column template shared by the table header and rows. */
const ROW_GRID_COLUMNS = '8rem 1fr 12rem 8rem 6rem';

export function ProductsListPage(): ReactElement {
  const t = useT();
  const api = useApi();
  const { session } = useAuth();
  const isAdmin = session?.role === 'Admin';

  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState<string>('');
  const [lowStockOnly, setLowStockOnly] = useState(false);

  // Categories are a tiny reference table loaded once on mount; failures
  // leave the dropdown empty (the toast wrapper in useApi() surfaces them).
  const [categories, setCategories] = useState<readonly CategoryDTO[]>([]);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await api['categories:list']();
      if (cancelled) return;
      if (result.ok) {
        setCategories(result.value.rows);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api]);

  // Build the filter envelope inline so undefined fields are absent rather
  // than explicitly undefined (exactOptionalPropertyTypes); useMemo keeps
  // the object identity stable so the data hook does not see a content-
  // equivalent filter as a reset trigger.
  const filter = useMemo<ProductFilter | undefined>(() => {
    const f: { categoryId?: string; lowStockOnly?: boolean } = {};
    if (categoryId !== '') f.categoryId = categoryId;
    if (lowStockOnly) f.lowStockOnly = true;
    return Object.keys(f).length === 0 ? undefined : f;
  }, [categoryId, lowStockOnly]);

  const [view, setView] = useState<ViewMode>({ kind: 'list' });

  const openCreate = useCallback((): void => {
    setView({ kind: 'create' });
  }, []);

  const openEdit = useCallback((product: ProductDTO): void => {
    setView({ kind: 'edit', product });
  }, []);

  const closeForm = useCallback((): void => {
    setView({ kind: 'list' });
  }, []);

  // Declared before the form-branch early returns so React's hooks-order
  // invariant holds; stable identity keeps the virtualized list from
  // re-rendering every row on unrelated parent updates.
  const renderRow = useCallback(
    (row: ProductDTO): ReactElement => (
      <ProductRow row={row} isAdmin={isAdmin} onEdit={openEdit} />
    ),
    [isAdmin, openEdit],
  );

  if (view.kind === 'create') {
    return <ProductFormPage onClose={closeForm} categories={categories} />;
  }
  if (view.kind === 'edit') {
    return (
      <ProductFormPage
        product={view.product}
        onClose={closeForm}
        categories={categories}
      />
    );
  }

  return (
    <main className="page">
      <PageHeader
        title={t('products.title')}
        subtitle={t('products.subtitle')}
        actions={
          isAdmin ? (
            <Button
              type="button"
              variant="primary"
              onClick={openCreate}
              data-testid="products-new-button"
            >
              {t('products.new')}
            </Button>
          ) : undefined
        }
      />

      <section
        aria-label="Filters"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 'var(--space-3)',
          alignItems: 'flex-end',
          marginBottom: 'var(--space-4)',
        }}
      >
        <div style={{ flex: '1 1 16rem' }}>
          <Field label={t('common.search')} htmlFor="products-search">
            <Input
              id="products-search"
              type="search"
              value={search}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                setSearch(e.target.value);
              }}
              placeholder={t('products.searchPlaceholder')}
            />
          </Field>
        </div>

        <div style={{ minWidth: '12rem' }}>
          <Field label={t('products.category')} htmlFor="products-category">
            <Select
              id="products-category"
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
              }}
            >
              <option value="">{t('products.allCategories')}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <label
          htmlFor="products-low-stock"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-2)',
            height: '40px',
          }}
        >
          <input
            id="products-low-stock"
            type="checkbox"
            checked={lowStockOnly}
            onChange={(e) => {
              setLowStockOnly(e.target.checked);
            }}
          />
          {t('products.lowStockOnly')}
        </label>
      </section>

      <ProductTableHeader />

      <VirtualizedTable
        channel="products:list"
        pageSize={50}
        withCount
        search={search}
        {...(filter !== undefined ? { filter } : {})}
        rowHeight={56}
        height={560}
        renderRow={renderRow}
        emptyState={<ProductsEmpty search={search} />}
      />
    </main>
  );
}

function ProductTableHeader(): ReactElement {
  const t = useT();
  return (
    <div
      role="row"
      data-testid="products-table-header"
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
      <span>{t('products.sku')}</span>
      <span>{t('common.name')}</span>
      <span>{t('products.category')}</span>
      <span style={{ textAlign: 'right' }}>{t('products.sellPrice')}</span>
      <span style={{ textAlign: 'right' }}>{t('common.onHand')}</span>
    </div>
  );
}

interface ProductRowProps {
  readonly row: ProductDTO;
  readonly isAdmin: boolean;
  readonly onEdit: (product: ProductDTO) => void;
}

function ProductRow({ row, isAdmin, onEdit }: ProductRowProps): ReactElement {
  const handleClick = (): void => {
    if (isAdmin) onEdit(row);
  };

  const handleKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!isAdmin) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onEdit(row);
    }
  };

  return (
    <div
      role={isAdmin ? 'button' : undefined}
      tabIndex={isAdmin ? 0 : -1}
      onClick={isAdmin ? handleClick : undefined}
      onKeyDown={isAdmin ? handleKey : undefined}
      data-testid={`products-row-${row.id}`}
      data-product-id={row.id}
      style={{
        display: 'grid',
        gridTemplateColumns: ROW_GRID_COLUMNS,
        gap: 'var(--space-2)',
        padding: 'var(--space-3) var(--space-4)',
        cursor: isAdmin ? 'pointer' : 'default',
        borderBottom: '1px solid var(--color-border)',
        alignItems: 'center',
        height: '100%',
        boxSizing: 'border-box',
      }}
    >
      <span>{row.sku}</span>
      <span>{row.name}</span>
      <span style={{ color: 'var(--color-muted)' }}>{row.categoryName ?? '—'}</span>
      <span style={{ textAlign: 'right' }}>{formatMoney(row.sellPrice)}</span>
      <span style={{ textAlign: 'right' }}>{row.onHand}</span>
    </div>
  );
}

function ProductsEmpty({ search }: { readonly search: string }): ReactElement {
  const t = useT();
  const isSearching = search.trim().length > 0;
  return (
    <div data-testid="products-empty">
      <EmptyState
        title={isSearching ? `No products match "${search}".` : t('products.empty')}
      />
    </div>
  );
}
