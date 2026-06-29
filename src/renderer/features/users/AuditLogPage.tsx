/**
 * Audit log viewer page. Admin-only browser over `audit_logs` driving
 * the shared `<VirtualizedTable>` against `audit:list` with action-type,
 * user-id, and date-range filters. Validates: Requirements 13.1–13.4,
 * 16.1, 16.5, 8.2.
 */

import {
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type ReactElement,
} from 'react';

import {
  Alert,
  Badge,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
} from '@renderer/components/ui';
import { VirtualizedTable } from '@renderer/components/VirtualizedTable';
import { formatDateTime, useT } from '@renderer/i18n';
import { useAuth } from '@renderer/lib/auth-context';

import type {
  AuditActionType,
  AuditFilter,
  AuditLogDTO,
} from '@shared/dto/index';

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

/** Debounce window for the userId input. Mirrors the table's own
 *  search-debounce cadence (250 ms). */
const FILTER_DEBOUNCE_MS = 250;

/** Page size sent to `audit:list`. Server-side default is 50. */
const PAGE_SIZE = 50;

/** Per-row height in CSS pixels. Matches the grid header below. */
const ROW_HEIGHT = 56;

/** Visible-window height for the virtualized list. */
const TABLE_HEIGHT = 560;

/** Grid column template shared by header + rows. */
const ROW_GRID_COLUMNS = '12rem 10rem 16rem 10rem 1fr';

/**
 * Canonical action-type discriminators surfaced by the filter dropdown.
 * Mirrors the closed `AuditActionType` union from
 * `src/shared/dto/audit-log.ts`.
 */
const ACTION_TYPE_OPTIONS: readonly {
  readonly value: AuditActionType;
  readonly label: string;
}[] = [
  { value: 'price.change', label: 'Price change' },
  { value: 'role.change', label: 'Role change' },
  { value: 'stock.adjust', label: 'Stock adjustment' },
  { value: 'rbac.deny', label: 'RBAC denial' },
  { value: 'user.create', label: 'User create' },
  { value: 'user.update', label: 'User update' },
  { value: 'settings.update', label: 'Settings update' },
  { value: 'backup.restore', label: 'Backup restore' },
];

// ---------------------------------------------------------------------------
// Top-level component (role gate)
// ---------------------------------------------------------------------------

export function AuditLogPage(): ReactElement {
  const { session } = useAuth();

  if (session === null) {
    return <PermissionDenied reason="signin" />;
  }
  if (session.role !== 'Admin') {
    return <PermissionDenied reason="admin-only" />;
  }

  return <AuditLogPageInner />;
}

function PermissionDenied({
  reason,
}: {
  readonly reason: 'signin' | 'admin-only';
}): ReactElement {
  const t = useT();
  return (
    <main data-testid="audit-permission-denied" className="page">
      <Alert tone="danger" title={t('error.permissionDenied')}>
        {reason === 'signin'
          ? 'You must be signed in to view the audit log.'
          : 'The audit log is an Admin-only surface. Sign in as an administrator to continue.'}
      </Alert>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Page body
// ---------------------------------------------------------------------------

function AuditLogPageInner(): ReactElement {
  const t = useT();

  // Filter inputs (live, pre-debounce).
  const [actionType, setActionType] = useState<AuditActionType | ''>('');
  const [userIdInput, setUserIdInput] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Debounced mirror of the userId input.
  const [debouncedUserId, setDebouncedUserId] = useState('');
  useEffect(() => {
    if (userIdInput === debouncedUserId) return undefined;
    const handle = setTimeout(() => {
      setDebouncedUserId(userIdInput);
    }, FILTER_DEBOUNCE_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [userIdInput, debouncedUserId]);

  // Compose the filter envelope. Empty fields are dropped so the
  // server-side compiler treats them as absent.
  const filter = useMemo<AuditFilter | undefined>(() => {
    const f: {
      actionType?: AuditActionType;
      userId?: string;
      dateFrom?: string;
      dateTo?: string;
    } = {};
    if (actionType !== '') f.actionType = actionType;
    const trimmedUserId = debouncedUserId.trim();
    if (trimmedUserId.length > 0) f.userId = trimmedUserId;
    if (dateFrom !== '') f.dateFrom = `${dateFrom}T00:00:00.000Z`;
    if (dateTo !== '') f.dateTo = `${dateTo}T23:59:59.999Z`;
    return Object.keys(f).length > 0 ? f : undefined;
  }, [actionType, debouncedUserId, dateFrom, dateTo]);

  return (
    <main data-testid="audit-page" className="page">
      <PageHeader title={t('audit.title')} subtitle={t('audit.subtitle')} />

      <section
        aria-label="Audit filters"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(12rem, 1fr) minmax(12rem, 1fr) 10rem 10rem',
          gap: 'var(--space-3)',
          alignItems: 'end',
          marginBottom: 'var(--space-4)',
        }}
      >
        <Field label={t('audit.actionType')} htmlFor="audit-action-type">
          <Select
            id="audit-action-type"
            data-testid="audit-action-type"
            value={actionType}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => {
              const v = e.target.value;
              setActionType(v === '' ? '' : (v as AuditActionType));
            }}
          >
            <option value="">{t('audit.allActions')}</option>
            {ACTION_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        </Field>

        <Field label={t('audit.userId')} htmlFor="audit-user-id">
          <Input
            id="audit-user-id"
            data-testid="audit-user-id"
            type="search"
            value={userIdInput}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              setUserIdInput(e.target.value);
            }}
            placeholder={t('audit.userIdPlaceholder')}
          />
        </Field>

        <Field label={t('common.from')} htmlFor="audit-date-from">
          <Input
            id="audit-date-from"
            data-testid="audit-date-from"
            type="date"
            value={dateFrom}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              setDateFrom(e.target.value);
            }}
          />
        </Field>

        <Field label={t('common.to')} htmlFor="audit-date-to">
          <Input
            id="audit-date-to"
            data-testid="audit-date-to"
            type="date"
            value={dateTo}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              setDateTo(e.target.value);
            }}
          />
        </Field>
      </section>

      <AuditTableHeader />

      <VirtualizedTable
        channel="audit:list"
        pageSize={PAGE_SIZE}
        withCount
        {...(filter !== undefined ? { filter } : {})}
        rowHeight={ROW_HEIGHT}
        height={TABLE_HEIGHT}
        renderRow={renderAuditRow}
        emptyState={<AuditEmpty />}
      />
    </main>
  );
}

// ---------------------------------------------------------------------------
// Static column header
// ---------------------------------------------------------------------------

function AuditTableHeader(): ReactElement {
  const t = useT();
  return (
    <div
      role="row"
      data-testid="audit-table-header"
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
      <span>{t('common.timestamp')}</span>
      <span>{t('audit.action')}</span>
      <span>{t('audit.entity')}</span>
      <span>{t('audit.user')}</span>
      <span>{t('common.summary')}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Audit row
// ---------------------------------------------------------------------------

/**
 * Module-level row renderer so the function identity is stable across
 * renders — `<VirtualizedTable>` re-mounts rows whenever `renderRow`
 * changes identity (Req 16.5).
 */
function renderAuditRow(row: AuditLogDTO): ReactElement {
  return <AuditRow row={row} />;
}

interface AuditRowProps {
  readonly row: AuditLogDTO;
}

function AuditRow({ row }: AuditRowProps): ReactElement {
  return (
    <div
      role="row"
      data-testid={`audit-row-${row.id}`}
      data-audit-id={row.id}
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
      <span style={{ color: 'var(--color-muted)' }} title={row.timestamp}>
        {formatDateTime(row.timestamp)}
      </span>
      <span>
        <Badge tone="neutral">{row.actionType}</Badge>
      </span>
      <span
        style={{ color: 'var(--color-muted)' }}
        title={`${row.entityType}:${row.entityId}`}
      >
        {row.entityType}:{truncate(row.entityId, 24)}
      </span>
      <span style={{ color: 'var(--color-muted)' }}>
        {row.userName ??
          (row.userId === null ? 'system' : truncate(row.userId, 12))}
      </span>
      <span
        style={{
          color: 'var(--color-muted)',
          fontSize: 'var(--text-sm)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {summarize(row)}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Empty state
// ---------------------------------------------------------------------------

function AuditEmpty(): ReactElement {
  const t = useT();
  return (
    <div data-testid="audit-empty">
      <EmptyState title={t('audit.empty')} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

/**
 * Build a compact one-line summary of a row's before/after snapshots.
 * Detail rendering is intentionally minimal — a dedicated diff viewer is
 * out of scope for V1.
 */
function summarize(row: AuditLogDTO): string {
  const previous = compactJson(row.previous);
  const next = compactJson(row.next);
  if (previous === null && next === null) return '';
  if (previous === null) return `→ ${next ?? ''}`;
  if (next === null) return `${previous} →`;
  return `${previous} → ${next}`;
}

function compactJson(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  try {
    const json = JSON.stringify(value);
    return truncate(json ?? '', 80);
  } catch {
    return null;
  }
}
