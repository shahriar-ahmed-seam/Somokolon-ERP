/**
 * Printer settings page: admin-only ESC/POS configuration
 * (`printer.escpos` setting) plus a live `printer:test` action.
 * Saved values take effect on the next sale without a restart.
 * Validates: Requirements 4.7, 8.2.
 */

import {
  useCallback,
  useEffect,
  useId,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';

import {
  Alert,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
} from '@renderer/components/ui';
import { useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';
import { useAuth } from '@renderer/lib/auth-context';

import type { ErrorEnvelope } from '@shared/result';

/**
 * Setting key under which the printer config is persisted. Matches
 * `escpos-adapter.ts#ESC_POS_SETTING_KEY`.
 */
const PRINTER_ESCPOS_SETTING_KEY = 'printer.escpos';

/** Discriminator union for the `kind` select. Matches `EscPosKind`. */
type PrinterKind = 'usb' | 'serial' | 'network';

const PRINTER_KIND_OPTIONS: readonly PrinterKind[] = ['usb', 'serial', 'network'];

/** Helper text rendered under the `target` input, scoped per `kind`. */
const TARGET_HELPER_TEXT: Readonly<Record<PrinterKind, string>> = {
  usb: 'Vendor:product id (e.g. 04b8:0202) or device path / printer name.',
  serial: 'Serial port path (e.g. COM3 on Windows, /dev/ttyS0 on Linux).',
  network: 'Host and port for a network printer (e.g. 192.168.1.50:9100).',
};

/** Wire shape persisted under the `printer.escpos` setting key. */
interface PrinterEscPosConfig {
  readonly kind: PrinterKind;
  readonly target: string;
}

interface FormState {
  readonly kind: PrinterKind;
  readonly target: string;
}

const BLANK_STATE: FormState = { kind: 'usb', target: '' };

/** Successful test-print response surfaced inline. */
interface TestPrintNotice {
  readonly adapter: 'escpos' | 'html' | 'pdf';
  readonly output?: string;
}

/** Narrow an unknown setting value into a `PrinterEscPosConfig`. */
function isPrinterEscPosConfig(value: unknown): value is PrinterEscPosConfig {
  if (value === null || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  if (obj.kind !== 'usb' && obj.kind !== 'serial' && obj.kind !== 'network') {
    return false;
  }
  if (typeof obj.target !== 'string') return false;
  return true;
}

export function PrinterSettingsPage(): ReactElement {
  const { session } = useAuth();

  if (session?.role !== 'Admin') {
    return <PermissionDenied />;
  }

  return <PrinterSettingsPageInner />;
}

function PermissionDenied(): ReactElement {
  const t = useT();
  return (
    <main data-testid="printer-settings-permission-denied" className="page">
      <Alert tone="danger" title={t('error.permissionDenied')}>
        {t('error.forbidden')}
      </Alert>
    </main>
  );
}

function PrinterSettingsPageInner(): ReactElement {
  const api = useApi();
  const t = useT();
  const idPrefix = useId();

  // ----- Load state ------------------------------------------------------
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<ErrorEnvelope | null>(null);
  const [state, setState] = useState<FormState>(BLANK_STATE);

  // ----- Save state ------------------------------------------------------
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<ErrorEnvelope | null>(null);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);

  // ----- Test-print state ------------------------------------------------
  const [isTestPrinting, setIsTestPrinting] = useState(false);
  const [testPrintError, setTestPrintError] = useState<ErrorEnvelope | null>(null);
  const [testPrintNotice, setTestPrintNotice] = useState<TestPrintNotice | null>(null);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setLoadError(null);

    void (async () => {
      const result = await api['settings:get']({ key: PRINTER_ESCPOS_SETTING_KEY });
      if (cancelled) return;

      setIsLoading(false);
      if (!result.ok) {
        setLoadError(result.error);
        setState(BLANK_STATE);
        return;
      }

      const value = result.value.value;
      if (value === null || value === undefined) {
        setState(BLANK_STATE);
        return;
      }
      if (isPrinterEscPosConfig(value)) {
        setState({ kind: value.kind, target: value.target });
        return;
      }
      // Malformed shape — fall back to defaults and surface inline so the
      // operator knows the row needs a fresh save.
      setLoadError({
        code: 'DB_INTEGRITY',
        message: 'Stored printer configuration has an unexpected shape.',
        details: { reason: 'unexpected_shape' },
      });
      setState(BLANK_STATE);
    })();

    return () => {
      cancelled = true;
    };
  }, [api]);

  const setKind = useCallback((next: PrinterKind): void => {
    setState((prev) => ({ ...prev, kind: next }));
    setSaveError(null);
    setSavedNotice(false);
  }, []);

  const setTarget = useCallback((next: string): void => {
    setState((prev) => ({ ...prev, target: next }));
    setSaveError(null);
    setSavedNotice(false);
  }, []);

  const handleSave = useCallback(
    (event: FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      if (isSaving) return;

      const payload: PrinterEscPosConfig = {
        kind: state.kind,
        target: state.target.trim(),
      };

      setIsSaving(true);
      setSaveError(null);
      setSavedNotice(false);
      // Clear the test-print indicator on save so the operator does not
      // conflate a stale test print with the freshly-saved configuration.
      setTestPrintError(null);
      setTestPrintNotice(null);

      void (async () => {
        try {
          const result = await api['settings:set']({
            key: PRINTER_ESCPOS_SETTING_KEY,
            value: payload,
          });
          if (result.ok) {
            setSavedNotice(true);
            return;
          }
          setSaveError(result.error);
        } finally {
          setIsSaving(false);
        }
      })();
    },
    [api, isSaving, state.kind, state.target],
  );

  const handleTestPrint = useCallback((): void => {
    if (isTestPrinting) return;

    setIsTestPrinting(true);
    setTestPrintError(null);
    setTestPrintNotice(null);

    void (async () => {
      try {
        const result = await api['printer:test']();
        if (result.ok) {
          const notice: TestPrintNotice =
            result.value.output !== undefined
              ? { adapter: result.value.adapter, output: result.value.output }
              : { adapter: result.value.adapter };
          setTestPrintNotice(notice);
          return;
        }
        setTestPrintError(result.error);
      } finally {
        setIsTestPrinting(false);
      }
    })();
  }, [api, isTestPrinting]);

  if (isLoading) {
    return (
      <main
        data-testid="printer-settings-loading"
        className="page"
        style={{ maxWidth: '576px' }}
      >
        <PageHeader
          title={t('settings.printerTitle')}
          subtitle={t('settings.printerSubtitle')}
        />
        <p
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
      </main>
    );
  }

  return (
    <main data-testid="printer-settings-page" className="page" style={{ maxWidth: '576px' }}>
      <PageHeader
        title={t('settings.printerTitle')}
        subtitle={t('settings.printerSubtitle')}
      />

      {loadError !== null ? (
        <div data-testid="printer-settings-load-error" style={{ marginBottom: 'var(--space-4)' }}>
          <Alert tone="danger" title={loadError.code}>
            {loadError.message}
          </Alert>
        </div>
      ) : null}

      <Card>
        <form onSubmit={handleSave} noValidate>
          <Field label={t('settings.connection')} htmlFor={`${idPrefix}-kind`}>
            <Select
              id={`${idPrefix}-kind`}
              data-testid="printer-settings-kind"
              required
              value={state.kind}
              onChange={(e) => {
                setKind(e.target.value as PrinterKind);
              }}
            >
              {PRINTER_KIND_OPTIONS.map((kind) => (
                <option key={kind} value={kind}>
                  {kind}
                </option>
              ))}
            </Select>
          </Field>

          <Field label={t('settings.target')} htmlFor={`${idPrefix}-target`}>
            <Input
              id={`${idPrefix}-target`}
              data-testid="printer-settings-target"
              type="text"
              value={state.target}
              onChange={(e) => {
                setTarget(e.target.value);
              }}
              aria-describedby={`${idPrefix}-target-help`}
            />
            <span
              id={`${idPrefix}-target-help`}
              data-testid="printer-settings-target-help"
              className="field__hint"
            >
              {TARGET_HELPER_TEXT[state.kind]}
            </span>
          </Field>

          {saveError !== null ? (
            <div data-testid="printer-settings-save-error" style={{ marginBottom: 'var(--space-4)' }}>
              <Alert tone="danger" title={saveError.code}>
                {saveError.message}
              </Alert>
            </div>
          ) : null}

          {savedNotice ? (
            <SuccessNotice testId="printer-settings-save-success" title="Saved">
              Printer configuration updated.
            </SuccessNotice>
          ) : null}

          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            <Button
              type="submit"
              variant="primary"
              loading={isSaving}
              data-testid="printer-settings-save"
            >
              {isSaving ? t('common.saving') : t('common.save')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              loading={isTestPrinting}
              onClick={handleTestPrint}
              data-testid="printer-settings-test"
            >
              {isTestPrinting ? 'Printing…' : t('settings.testPrint')}
            </Button>
          </div>
        </form>
      </Card>

      {testPrintError !== null ? (
        <div data-testid="printer-settings-test-error" style={{ marginTop: 'var(--space-4)' }}>
          <Alert tone="danger" title={`Test print failed (${testPrintError.code})`}>
            {testPrintError.message}
          </Alert>
        </div>
      ) : null}

      {testPrintNotice !== null ? (
        <div style={{ marginTop: 'var(--space-4)' }}>
          <SuccessNotice testId="printer-settings-test-success" title="Test print sent">
            Handled by adapter: <code>{testPrintNotice.adapter}</code>
            {testPrintNotice.output !== undefined ? (
              <>
                {' '}— saved to <code>{testPrintNotice.output}</code>
              </>
            ) : null}
          </SuccessNotice>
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
 * keeps `role="status"` so success messages are announced politely.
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
