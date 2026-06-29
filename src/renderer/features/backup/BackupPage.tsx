/**
 * Backup management page: admin-only inspection, creation, and
 * restore of database snapshots over the `backup:*` IPC channels.
 * Validates: Requirements 8.2, 10.1, 10.2.
 */

import {
  useCallback,
  useEffect,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';

import {
  Alert,
  Button,
  Card,
  EmptyState,
  PageHeader,
  Spinner,
} from '@renderer/components/ui';
import { formatDateTime, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';
import { useAuth } from '@renderer/lib/auth-context';

import type { ErrorEnvelope } from '@shared/result';

interface SnapshotRow {
  readonly filename: string;
  readonly path: string;
  readonly takenAt: string;
  readonly sizeBytes: number;
}

interface RestoreNotice {
  readonly path: string;
  readonly batchCount: number;
  readonly appliedCount: number;
}

export function BackupPage(): ReactElement {
  const { session } = useAuth();
  if (session?.role !== 'Admin') {
    return <PermissionDenied />;
  }
  return <BackupPageInner />;
}

function PermissionDenied(): ReactElement {
  const t = useT();
  return (
    <main data-testid="backup-permission-denied" className="page">
      <Alert tone="danger" title={t('error.permissionDenied')}>
        {t('error.forbidden')}
      </Alert>
    </main>
  );
}

/** Format a byte count into a human-friendly KB/MB string. */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function BackupPageInner(): ReactElement {
  const api = useApi();
  const t = useT();

  // ----- List state ------------------------------------------------------
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<ErrorEnvelope | null>(null);
  const [snapshots, setSnapshots] = useState<readonly SnapshotRow[]>([]);

  // ----- Backup-now state ------------------------------------------------
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [backupError, setBackupError] = useState<ErrorEnvelope | null>(null);
  const [backupNotice, setBackupNotice] = useState<{ path: string } | null>(null);

  // ----- Restore state ---------------------------------------------------
  const [pendingRestore, setPendingRestore] = useState<SnapshotRow | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<ErrorEnvelope | null>(null);
  const [restoreNotice, setRestoreNotice] = useState<RestoreNotice | null>(null);

  const reload = useCallback(async (): Promise<void> => {
    setIsLoading(true);
    setLoadError(null);
    const result = await api['backup:list']();
    if (!result.ok) {
      setLoadError(result.error);
      setSnapshots([]);
      setIsLoading(false);
      return;
    }
    setSnapshots(result.value.rows);
    setIsLoading(false);
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const handleBackupNow = useCallback((): void => {
    if (isBackingUp) return;

    setIsBackingUp(true);
    setBackupError(null);
    setBackupNotice(null);

    void (async () => {
      try {
        const result = await api['backup:now']();
        if (!result.ok) {
          setBackupError(result.error);
          return;
        }
        setBackupNotice({ path: result.value.path });
        await reload();
      } finally {
        setIsBackingUp(false);
      }
    })();
  }, [api, isBackingUp, reload]);

  const beginRestore = useCallback((row: SnapshotRow): void => {
    setPendingRestore(row);
    setRestoreError(null);
    setRestoreNotice(null);
  }, []);

  const cancelRestore = useCallback((): void => {
    setPendingRestore(null);
  }, []);

  const confirmRestore = useCallback((): void => {
    if (pendingRestore === null || isRestoring) return;
    const row = pendingRestore;

    setIsRestoring(true);
    setRestoreError(null);

    void (async () => {
      try {
        const result = await api['backup:restore']({ path: row.path });
        if (!result.ok) {
          setRestoreError(result.error);
          return;
        }
        setRestoreNotice({
          path: row.path,
          batchCount: result.value.replayed.batchCount,
          appliedCount: result.value.replayed.appliedCount,
        });
        setPendingRestore(null);
        await reload();
      } finally {
        setIsRestoring(false);
      }
    })();
  }, [api, isRestoring, pendingRestore, reload]);

  return (
    <main data-testid="backup-page" className="page" style={{ maxWidth: '768px' }}>
      <PageHeader
        title={t('backup.title')}
        subtitle={t('backup.subtitle')}
        actions={
          <>
            <Button
              type="button"
              variant="primary"
              loading={isBackingUp}
              onClick={handleBackupNow}
              data-testid="backup-now"
            >
              {isBackingUp ? 'Backing up…' : t('backup.now')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              loading={isLoading}
              onClick={() => {
                void reload();
              }}
              data-testid="backup-refresh"
            >
              {isLoading ? 'Refreshing…' : t('common.refresh')}
            </Button>
          </>
        }
      />

      {/* Backup-now status */}
      {backupError !== null ? (
        <div data-testid="backup-now-error" style={{ marginBottom: 'var(--space-4)' }}>
          <Alert tone="danger" title={`Backup failed (${backupError.code})`}>
            {backupError.message}
          </Alert>
        </div>
      ) : null}
      {backupNotice !== null ? (
        <SuccessNotice testId="backup-now-success" title="Snapshot created">
          Saved to <code>{backupNotice.path}</code>
        </SuccessNotice>
      ) : null}

      {/* Restore status */}
      {restoreError !== null ? (
        <div data-testid="backup-restore-error" style={{ marginBottom: 'var(--space-4)' }}>
          <Alert tone="danger" title={`Restore failed (${restoreError.code})`}>
            {restoreError.message}
          </Alert>
        </div>
      ) : null}
      {restoreNotice !== null ? (
        <SuccessNotice testId="backup-restore-success" title="Restore complete">
          Replayed {restoreNotice.appliedCount} entries across{' '}
          {restoreNotice.batchCount} batches.
        </SuccessNotice>
      ) : null}

      {/* List */}
      {loadError !== null ? (
        <div data-testid="backup-list-error" style={{ marginBottom: 'var(--space-4)' }}>
          <Alert tone="danger" title={`Could not list snapshots (${loadError.code})`}>
            {loadError.message}
          </Alert>
        </div>
      ) : null}

      {isLoading ? (
        <p
          data-testid="backup-list-loading"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-2)',
            color: 'var(--color-muted)',
          }}
        >
          <Spinner />
          {t('common.loading')}
        </p>
      ) : snapshots.length === 0 ? (
        <div data-testid="backup-list-empty">
          <EmptyState
            title={t('backup.empty')}
            description="Click Backup now to create the first one."
          />
        </div>
      ) : (
        <Card pad={false}>
          <table data-testid="backup-list" className="table">
            <thead>
              <tr>
                <th>{t('common.file')}</th>
                <th>{t('backup.takenAt')}</th>
                <th>{t('backup.size')}</th>
                <th>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {snapshots.map((row) => (
                <tr key={row.path} data-testid="backup-row">
                  <td>
                    <code>{row.filename}</code>
                  </td>
                  <td>{formatDateTime(row.takenAt)}</td>
                  <td>{formatSize(row.sizeBytes)}</td>
                  <td>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        beginRestore(row);
                      }}
                      data-testid="backup-restore"
                    >
                      {t('backup.restore')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {/* Confirmation modal */}
      {pendingRestore !== null ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="backup-confirm-title"
          data-testid="backup-restore-confirm"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: 'var(--space-4)',
          }}
        >
          <Card style={{ maxWidth: '32rem', width: '100%' }}>
            <h2
              id="backup-confirm-title"
              style={{ marginTop: 0, fontSize: 'var(--text-lg)' }}
            >
              Restore from {pendingRestore.filename}?
            </h2>
            <p style={{ color: 'var(--color-muted)' }}>{t('backup.restoreConfirm')}</p>
            <div
              style={{
                display: 'flex',
                gap: 'var(--space-2)',
                justifyContent: 'flex-end',
                marginTop: 'var(--space-6)',
              }}
            >
              <Button
                type="button"
                variant="secondary"
                onClick={cancelRestore}
                disabled={isRestoring}
                data-testid="backup-restore-cancel"
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                variant="danger"
                loading={isRestoring}
                onClick={confirmRestore}
                data-testid="backup-restore-confirm-btn"
              >
                {isRestoring ? 'Restoring…' : 'Restore now'}
              </Button>
            </div>
          </Card>
        </div>
      ) : null}
    </main>
  );
}

interface SuccessNoticeProps {
  readonly testId: string;
  readonly title: string;
  readonly children: ReactNode;
}

/**
 * Polite success banner. Uses the design-system alert styling but
 * keeps `role="status"` so success messages are announced politely
 * rather than assertively.
 */
function SuccessNotice({ testId, title, children }: SuccessNoticeProps): ReactElement {
  return (
    <div
      className="alert alert--success"
      role="status"
      aria-live="polite"
      data-testid={testId}
      style={{ marginBottom: 'var(--space-4)' }}
    >
      <span className="alert__title">{title}</span>
      <span>{children}</span>
    </div>
  );
}
