// POS single-screen layout: product search + cart (left), totals,
// discount, customer attach (right), payment + finalize (bottom).
// Renderer-only cart state; nothing persists until `pos:finalize`.

import Decimal from 'decimal.js';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from 'react';

import { Button, Card, EmptyState, Field, Input } from '@renderer/components/ui';
import { formatMoney, useT } from '@renderer/i18n';
import { useApi } from '@renderer/lib/api';
import {
  applyDiscount,
  computeGrandTotal,
  computeSubtotal,
  computeTaxTotal,
  type TotalsItem,
} from '@shared/pos-totals';

import type {
  CustomerDTO,
  DiscountInput,
  FinalizeSaleInput,
  PaymentInput,
  PaymentMethod,
  ProductDTO,
  SaleDTO,
  SaleItemInput,
} from '@shared/dto/index';
import type { ErrorEnvelope } from '@shared/result';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Debounce window for the customer typeahead (matches AdjustPage / PurchaseCreatePage). */
const CUSTOMER_SEARCH_DEBOUNCE_MS = 250;
const CUSTOMER_SEARCH_PAGE_SIZE = 20;

/**
 * Debounce window for the product search typeahead. Tuned to feel
 * responsive while still collapsing each keystroke burst into a
 * single `products:list` call.
 */
const PRODUCT_SEARCH_DEBOUNCE_MS = 200;

/** Number of dropdown rows shown for a product search. */
const PRODUCT_SEARCH_PAGE_SIZE = 8;

/**
 * Minimum length the typed value must reach before the Enter-key
 * scanner fallback considers it a barcode candidate. Below this
 * threshold an Enter press never triggers `pos:scan`, even when the
 * dropdown has no match — the user is mid-typing.
 */
const SCANNER_MIN_BARCODE_LENGTH = 4;

/**
 * Shape required for the scanner barcode-fallback path. Alphanumeric
 * keystroke bursts of this minimum length are treated as candidate
 * barcodes; anything else (spaces, hyphens, accented characters,
 * shorter bursts) is treated as a search term and never reaches
 * `pos:scan`.
 */
const BARCODE_SHAPE = /^[a-zA-Z0-9]+$/;

/** Ordered tuple of accepted payment methods. Drives the payment buttons. */
const PAYMENT_METHODS: readonly PaymentMethod[] = ['cash', 'card', 'mobile'] as const;

/**
 * Keyboard-shortcut hints surfaced via `title` on each payment button.
 * Mirrors design.md > "Keyboard-first cashier flow": F4 cash, F5 card,
 * F6 mobile.
 */
const PAYMENT_SHORTCUT_HINT: Readonly<Record<PaymentMethod, string>> = {
  cash: 'Pay cash (F4)',
  card: 'Pay card (F5)',
  mobile: 'Pay mobile (F6)',
};

// ---------------------------------------------------------------------------
// Local cart + payment state
// ---------------------------------------------------------------------------

/**
 * One entry in the cart. `rowId` is opaque and stable across re-renders
 * (so React's `key` survives a mid-cart removal); the cashier-facing
 * identity is `product.id`. Quantity is held as an integer; the renderer
 * never sends fractional quantities to the wire.
 */
interface CartLine {
  readonly rowId: string;
  readonly product: ProductDTO;
  readonly quantity: number;
}

/**
 * One payment captured in the renderer. The wire shape is
 * `{ method, amount }` — `rowId` is renderer-only so the payments list
 * can be edited without identity drift.
 */
interface PaymentEntry {
  readonly rowId: string;
  readonly method: PaymentMethod;
  readonly amount: string;
}

/** Successful finalize notice rendered above the form. */
interface SuccessNotice {
  readonly saleId: string;
  readonly serialNo: string;
}

// ---------------------------------------------------------------------------
// Helpers (cart math, decimal formatting)
// ---------------------------------------------------------------------------

/**
 * Per-line gross helper used both for the cart row's "Line total"
 * column and for the wire `lineTotal` value. Mirrors the math
 * `pos-totals#computeSubtotal` runs internally so the per-line value
 * the cashier sees agrees with the per-line `quantity * unitPrice`
 * identity `POSService.finalizeSale#validateLine` enforces server-side.
 */
function computeLineTotal(line: CartLine): string {
  return new Decimal(line.product.sellPrice).times(line.quantity).toString();
}

/**
 * Sanitize a user-typed monetary input. Allows mid-typing fragments
 * like `'0.'` or `''` to flow through unchanged so the input element
 * does not lose the user's caret position. A leading minus sign is
 * stripped (the discount inputs are non-negative); anything else
 * outside the decimal grammar is rejected and the previous value is
 * preserved by returning it.
 */
function sanitizeDecimalInput(raw: string, previous: string): string {
  // Allow empty (lets the cashier clear the field).
  if (raw === '') return '';
  // Strip a leading minus — non-negative input.
  const cleaned = raw.replace(/^-+/, '');
  // Accept the decimal grammar OR a trailing-dot fragment.
  if (/^\d+(\.\d*)?$/.test(cleaned) || /^\.\d*$/.test(cleaned)) {
    return cleaned;
  }
  return previous;
}

/**
 * Coerce a possibly mid-typing decimal string into a wire-shaped
 * decimal `'0'` (or the input itself when fully formed). Used inside
 * the totals memo and the finalize wire builder so a fragment like
 * `'0.'` never reaches `pos-totals`'s strict parser.
 */
function normalizeDecimalForMath(raw: string): string {
  if (raw === '' || raw === '.') return '0';
  if (/^\d+(\.\d+)?$/.test(raw)) return raw;
  // Trailing-dot fragments collapse to the integer prefix.
  const m = /^(\d+)\.$/.exec(raw);
  if (m?.[1] !== undefined) return m[1];
  // `.5` → `0.5`.
  const m2 = /^\.(\d+)$/.exec(raw);
  if (m2?.[1] !== undefined) return `0.${m2[1]}`;
  return '0';
}

/** Sum payment amounts as a decimal string; malformed entries contribute 0. */
function sumPayments(payments: readonly PaymentEntry[]): string {
  let total = new Decimal(0);
  for (const p of payments) {
    const normalized = normalizeDecimalForMath(p.amount);
    try {
      total = total.plus(new Decimal(normalized));
    } catch {
      // skip malformed entries — finalize gating already disables submit
    }
  }
  return total.toString();
}

/** Compute remaining balance = max(grandTotal - sum(payments), 0). */
function computeRemainingBalance(
  grandTotal: string,
  payments: readonly PaymentEntry[],
): string {
  try {
    const balance = new Decimal(grandTotal).minus(new Decimal(sumPayments(payments)));
    return balance.lessThan(0) ? '0' : balance.toString();
  } catch {
    return grandTotal;
  }
}

/**
 * Two decimal strings are "equal as money" iff `Decimal.equals` agrees.
 * Used to gate the finalize button on `sum(payments) === grandTotal`
 * regardless of textual representation (`'10.50'` and `'10.5'`).
 */
function decimalsEqual(a: string, b: string): boolean {
  try {
    return new Decimal(a).equals(new Decimal(b));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// ID generators (stable React keys)
// ---------------------------------------------------------------------------

/**
 * Build a monotonic id factory. Pulled out so cart-row ids and payment-row
 * ids are independent counters; mid-cart removals don't shift sibling
 * keys (`'cart-3'` keeps its identity even if `'cart-2'` is removed).
 */
function makeIdFactory(prefix: string): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  };
}

// ---------------------------------------------------------------------------
// Validation-error banner shape
// ---------------------------------------------------------------------------

/**
 * Read structured details out of a `VALIDATION` envelope. Returns the
 * field name plus the optional `expected`/`actual` decimal strings that
 * `pos.service#finalizeSale` attaches to totals-identity failures so
 * the banner can render "expected X, got Y" alongside the field name.
 */
function readValidationDetails(error: ErrorEnvelope | null): {
  readonly field: string | null;
  readonly expected: string | null;
  readonly actual: string | null;
} {
  if (error?.code !== 'VALIDATION' || error.details === undefined) {
    return { field: null, expected: null, actual: null };
  }
  const details = error.details as {
    field?: unknown;
    expected?: unknown;
    actual?: unknown;
  };
  return {
    field: typeof details.field === 'string' ? details.field : null,
    expected: typeof details.expected === 'string' ? details.expected : null,
    actual: typeof details.actual === 'string' ? details.actual : null,
  };
}

/** Read `productId` off an `OUT_OF_STOCK` envelope. */
function readOutOfStockProductId(error: ErrorEnvelope | null): string | null {
  if (error?.code !== 'OUT_OF_STOCK' || error.details === undefined) {
    return null;
  }
  const productId = (error.details as { productId?: unknown }).productId;
  return typeof productId === 'string' && productId.length > 0 ? productId : null;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface POSPageProps {
  /**
   * Optional callback fired after a successful finalize. Receives the
   * persisted sale so a parent (e.g. a future router landing the
   * sales-detail screen, task 13.1) can pivot. The page itself does
   * not navigate.
   */
  readonly onFinalized?: (sale: SaleDTO) => void;
}

export function POSPage({ onFinalized }: POSPageProps = {}): ReactElement {
  const api = useApi();
  const t = useT();
  const idPrefix = useId();

  // ----- Stable id factories ---------------------------------------------
  const nextCartRowId = useRef(makeIdFactory('cart')).current;
  const nextPaymentRowId = useRef(makeIdFactory('payment')).current;

  // ----- Product search + barcode fallback state ------------------------
  // The single text input drives both the typeahead (`products:list`)
  // and the barcode-scanner fallback (`pos:scan`). `searchQuery` mirrors
  // the controlled input value; `debouncedQuery` is what the typeahead
  // effect actually fires against. `highlightedIndex` is `-1` when no
  // row is keyboard-highlighted.
  const productSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [searchResults, setSearchResults] = useState<readonly ProductDTO[]>(
    [],
  );
  const [isSearching, setIsSearching] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [scanMessage, setScanMessage] = useState<string | null>(null);

  // ----- Cart state ------------------------------------------------------
  const [cart, setCart] = useState<readonly CartLine[]>([]);
  const [outOfStockProductIds, setOutOfStockProductIds] = useState<
    ReadonlySet<string>
  >(() => new Set());

  // ----- Discount + customer + payments ---------------------------------
  const [discount, setDiscount] = useState<DiscountInput>({
    kind: 'fixed',
    amount: '0',
  });
  const [customer, setCustomer] = useState<CustomerDTO | null>(null);
  const [payments, setPayments] = useState<readonly PaymentEntry[]>([]);

  // ----- Submission lifecycle -------------------------------------------
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<ErrorEnvelope | null>(null);
  const [success, setSuccess] = useState<SuccessNotice | null>(null);

  // ----- Live totals -----------------------------------------------------
  // Recomputed every render via the shared module. Memoized so a render
  // that doesn't mutate the cart or discount doesn't re-walk the lines.
  // The discount input may carry a mid-typing fragment (`''`, `'0.'`)
  // that the totals module's strict decimal parser rejects; we
  // normalize those to `'0'` so the totals stay numeric while the
  // input element preserves the user's keystrokes.
  const totals = useMemo(() => {
    const items: readonly TotalsItem[] = cart.map((line) => ({
      quantity: line.quantity,
      unitPrice: line.product.sellPrice,
      taxRate: line.product.taxRate,
    }));
    const wireDiscount: DiscountInput =
      discount.kind === 'fixed'
        ? { kind: 'fixed', amount: normalizeDecimalForMath(discount.amount) }
        : { kind: 'percent', percent: normalizeDecimalForMath(discount.percent) };
    let subtotal = '0';
    let discountAmount = '0';
    let taxTotal = '0';
    let grandTotal = '0';
    try {
      subtotal = computeSubtotal(items);
      discountAmount = applyDiscount(subtotal, wireDiscount);
      taxTotal = computeTaxTotal(items, subtotal, discountAmount);
      grandTotal = computeGrandTotal(subtotal, discountAmount, taxTotal);
    } catch {
      // Defensive: malformed cart data would throw here. The cart is
      // built from product DTOs the server vouches for, so this is an
      // unreachable safety net.
    }
    return { subtotal, discountAmount, taxTotal, grandTotal, wireDiscount };
  }, [cart, discount]);

  const remainingBalance = useMemo(
    () => computeRemainingBalance(totals.grandTotal, payments),
    [totals.grandTotal, payments],
  );

  // ----- Re-focus helper -------------------------------------------------
  // Centralizes the "search input keeps focus by default and re-focuses
  // after every action" requirement. Wrapped in a callback so it stays
  // referentially stable for the action handlers and the scan effect.
  const refocusSearch = useCallback((): void => {
    // Defer one tick so focus survives the React commit that owns
    // whichever button or input the user just interacted with.
    queueMicrotask(() => {
      productSearchInputRef.current?.focus();
    });
  }, []);

  // Initial focus.
  useEffect(() => {
    productSearchInputRef.current?.focus();
  }, []);

  // ----- Cart helper: append-or-increment for an existing line ---------
  // Pulled out so both the dropdown-pick path and the barcode-scan
  // path land in the cart through one code path. Keeps the
  // "rescan increments quantity" behaviour from before, plus a
  // matching "type-and-pick again increments quantity" behaviour.
  const addProductToCart = useCallback(
    (product: ProductDTO): void => {
      setCart((prev) => {
        const existing = prev.findIndex((line) => line.product.id === product.id);
        if (existing >= 0) {
          return prev.map((line, i) =>
            i === existing ? { ...line, quantity: line.quantity + 1 } : line,
          );
        }
        return [...prev, { rowId: nextCartRowId(), product, quantity: 1 }];
      });
      // Mark out-of-stock if the product's denormalized on-hand is
      // already non-positive. The server will re-check at finalize
      // time but flagging early stops the cashier from trying.
      if (product.onHand <= 0) {
        setOutOfStockProductIds((prev) => {
          const next = new Set(prev);
          next.add(product.id);
          return next;
        });
      }
      setServerError(null);
      setSuccess(null);
    },
    [nextCartRowId],
  );

  // ----- Barcode-scanner fallback: scan-on-Enter + scan-on-settle -------
  const performScan = useCallback(
    async (rawBarcode: string): Promise<void> => {
      const barcode = rawBarcode.trim();
      if (barcode.length === 0) return;

      const result = await api['pos:scan']({ barcode });
      if (!result.ok) {
        // The service returns Err('VALIDATION', { field: 'barcode' })
        // for empty input — we trim above so that path is unreachable
        // here. Other envelopes are surfaced through the toast layer
        // (`INTERNAL`/`UNAUTHENTICATED`); we still clear the input so
        // the cashier can try again.
        setSearchQuery('');
        setDebouncedQuery('');
        setShowResults(false);
        setSearchResults([]);
        setHighlightedIndex(-1);
        refocusSearch();
        return;
      }

      const product = result.value;
      if (product === null) {
        setScanMessage(`No product with barcode ${barcode}`);
        setSearchQuery('');
        setDebouncedQuery('');
        setShowResults(false);
        setSearchResults([]);
        setHighlightedIndex(-1);
        refocusSearch();
        return;
      }

      setScanMessage(null);
      addProductToCart(product);
      setSearchQuery('');
      setDebouncedQuery('');
      setShowResults(false);
      setSearchResults([]);
      setHighlightedIndex(-1);
      refocusSearch();
    },
    [addProductToCart, api, refocusSearch],
  );

  // ----- Product search: debounce + fetch -------------------------------
  // Mirrors the customer typeahead's two-effect pattern. The first
  // effect debounces `searchQuery` into `debouncedQuery`; the second
  // fires `products:list` against the debounced value and populates
  // the dropdown. The dropdown opens lazily on the first non-empty
  // keystroke and stays open until the cashier picks a row, presses
  // Escape, or clears the input.
  useEffect(() => {
    if (searchQuery === debouncedQuery) return undefined;
    const handle = setTimeout(() => {
      setDebouncedQuery(searchQuery);
    }, PRODUCT_SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [searchQuery, debouncedQuery]);

  useEffect(() => {
    const trimmed = debouncedQuery.trim();
    if (trimmed.length < 1) {
      setSearchResults([]);
      setIsSearching(false);
      setShowResults(false);
      setHighlightedIndex(-1);
      return undefined;
    }
    let cancelled = false;
    setIsSearching(true);
    setShowResults(true);
    void (async () => {
      const result = await api['products:list']({
        search: trimmed,
        pageSize: PRODUCT_SEARCH_PAGE_SIZE,
      });
      if (cancelled) return;
      setIsSearching(false);
      if (result.ok) {
        const rows = result.value.rows.slice(0, PRODUCT_SEARCH_PAGE_SIZE);
        setSearchResults(rows);
        setHighlightedIndex(rows.length > 0 ? 0 : -1);
      } else {
        setSearchResults([]);
        setHighlightedIndex(-1);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, debouncedQuery]);

  // ----- Settle-delay scanner fallback (REMOVED) -----------------------
  // The auto-settle timer used to fire `pos:scan` after the search
  // input had been idle for ~200ms when the value looked alphanumeric.
  // It was originally meant to support wedge scanners configured
  // WITHOUT an Enter terminator, but in practice it raced against the
  // 250ms search debounce: typing a 4th character would settle before
  // the search query advanced, the previous results window emptied
  // briefly, and the fallback fired `pos:scan('wire')` mid-keystroke.
  // For shops without a scanner this turned every typed word into a
  // failed scan.
  //
  // Real USB scanners almost universally emit a CR/LF terminator (it
  // is the default in every consumer-grade firmware), so the Enter-key
  // fallback in `handleSearchKeyDown` is sufficient. Operators with an
  // unusual terminator-less scanner can either reconfigure it or wait
  // a moment and press Enter manually. The trade-off is firmly in
  // favour of typing-first cashier flow.

  // ----- Search input handlers -----------------------------------------
  const selectSearchResult = useCallback(
    (product: ProductDTO): void => {
      addProductToCart(product);
      setScanMessage(null);
      setSearchQuery('');
      setDebouncedQuery('');
      setSearchResults([]);
      setShowResults(false);
      setHighlightedIndex(-1);
      refocusSearch();
    },
    [addProductToCart, refocusSearch],
  );

  const handleSearchKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'ArrowDown') {
        if (searchResults.length === 0) return;
        event.preventDefault();
        setShowResults(true);
        setHighlightedIndex((prev) => {
          if (prev < 0) return 0;
          return prev + 1 >= searchResults.length ? prev : prev + 1;
        });
        return;
      }
      if (event.key === 'ArrowUp') {
        if (searchResults.length === 0) return;
        event.preventDefault();
        setHighlightedIndex((prev) => {
          if (prev <= 0) return 0;
          return prev - 1;
        });
        return;
      }
      if (event.key === 'Escape') {
        if (showResults || searchResults.length > 0 || searchQuery.length > 0) {
          event.preventDefault();
          setShowResults(false);
          setHighlightedIndex(-1);
        }
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        // Highlighted dropdown row wins.
        if (
          showResults &&
          highlightedIndex >= 0 &&
          highlightedIndex < searchResults.length
        ) {
          const picked = searchResults[highlightedIndex];
          if (picked !== undefined) {
            selectSearchResult(picked);
            return;
          }
        }
        // No live dropdown match — fall back to the scanner path
        // when the value looks like a barcode.
        const trimmed = searchQuery.trim();
        if (
          trimmed.length >= SCANNER_MIN_BARCODE_LENGTH &&
          BARCODE_SHAPE.test(trimmed)
        ) {
          void performScan(trimmed);
        }
      }
    },
    [
      highlightedIndex,
      performScan,
      searchQuery,
      searchResults,
      selectSearchResult,
      showResults,
    ],
  );

  // ----- Cart mutations --------------------------------------------------
  const removeCartLine = useCallback((rowId: string): void => {
    setCart((prev) => {
      const next = prev.filter((line) => line.rowId !== rowId);
      // Drop OOS marks for products no longer in the cart.
      setOutOfStockProductIds((prevSet) => {
        const remaining = new Set<string>();
        for (const line of next) {
          if (prevSet.has(line.product.id)) {
            remaining.add(line.product.id);
          }
        }
        return remaining;
      });
      return next;
    });
    setServerError(null);
    setSuccess(null);
    refocusSearch();
  }, [refocusSearch]);

  const setLineQuantity = useCallback(
    (rowId: string, raw: string): void => {
      // Accept any text so the input can render mid-edit; clamp to
      // integer ≥ 1 when a parse succeeds. Empty string keeps the
      // field editable but the canSubmit gate rejects it below.
      const parsed = /^\d+$/.test(raw.trim()) ? Number.parseInt(raw.trim(), 10) : NaN;
      setCart((prev) =>
        prev.map((line) => {
          if (line.rowId !== rowId) return line;
          if (!Number.isInteger(parsed) || parsed < 1) {
            return { ...line, quantity: 0 }; // 0 invalidates the line
          }
          return { ...line, quantity: parsed };
        }),
      );
      // Clear OOS for the affected line's product so the cashier can
      // see whether their adjustment fixes it on the next finalize.
      const targetLine = cart.find((line) => line.rowId === rowId);
      if (targetLine !== undefined) {
        setOutOfStockProductIds((prev) => {
          if (!prev.has(targetLine.product.id)) return prev;
          const next = new Set(prev);
          next.delete(targetLine.product.id);
          return next;
        });
      }
      setServerError(null);
      setSuccess(null);
    },
    [cart],
  );

  // ----- Discount mutations ---------------------------------------------
  const setDiscountKind = useCallback((kind: 'fixed' | 'percent'): void => {
    setDiscount(
      kind === 'fixed' ? { kind: 'fixed', amount: '0' } : { kind: 'percent', percent: '0' },
    );
    setServerError(null);
    refocusSearch();
  }, [refocusSearch]);

  const setDiscountAmount = useCallback((raw: string): void => {
    setDiscount((prev) => {
      const previous = prev.kind === 'fixed' ? prev.amount : '0';
      return { kind: 'fixed', amount: sanitizeDecimalInput(raw, previous) };
    });
    setServerError(null);
  }, []);

  const setDiscountPercent = useCallback((raw: string): void => {
    // The wire format is a ratio (`'0.10'` for 10%); the input is also
    // a ratio so the cashier can enter `'0.1'` for 10%. A percent-only
    // input would be more humane long-term but matches the wire shape
    // for now.
    setDiscount((prev) => {
      const previous = prev.kind === 'percent' ? prev.percent : '0';
      return { kind: 'percent', percent: sanitizeDecimalInput(raw, previous) };
    });
    setServerError(null);
  }, []);

  // ----- Customer attach ------------------------------------------------
  const [customerQuery, setCustomerQuery] = useState('');
  const [debouncedCustomerQuery, setDebouncedCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<readonly CustomerDTO[]>(
    [],
  );
  const [isSearchingCustomer, setIsSearchingCustomer] = useState(false);

  useEffect(() => {
    if (customerQuery === debouncedCustomerQuery) return undefined;
    const handle = setTimeout(() => {
      setDebouncedCustomerQuery(customerQuery);
    }, CUSTOMER_SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [customerQuery, debouncedCustomerQuery]);

  useEffect(() => {
    if (customer !== null) return undefined;
    const trimmed = debouncedCustomerQuery.trim();
    if (trimmed.length === 0) {
      setCustomerResults([]);
      setIsSearchingCustomer(false);
      return undefined;
    }
    let cancelled = false;
    setIsSearchingCustomer(true);
    void (async () => {
      const result = await api['customers:list']({
        search: trimmed,
        pageSize: CUSTOMER_SEARCH_PAGE_SIZE,
      });
      if (cancelled) return;
      setIsSearchingCustomer(false);
      if (result.ok) {
        setCustomerResults(result.value.rows);
      } else {
        setCustomerResults([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, debouncedCustomerQuery, customer]);

  const selectCustomer = useCallback((picked: CustomerDTO): void => {
    setCustomer(picked);
    setCustomerQuery('');
    setDebouncedCustomerQuery('');
    setCustomerResults([]);
    setServerError(null);
    refocusSearch();
  }, [refocusSearch]);

  const clearCustomer = useCallback((): void => {
    setCustomer(null);
    setServerError(null);
    refocusSearch();
  }, [refocusSearch]);

  // ----- Inline customer create (task 9.3) ------------------------------
  // Cashier-friendly path for capturing a walk-in customer's details
  // mid-checkout. The IPC matrix authorizes `customers:upsert` for
  // both Admin and Cashier per Req 7.2 ("Cashier attaches a customer
  // to a sale"), so this stays inside the role surface — Cashiers
  // can both pick existing customers and add new ones without
  // leaving the POS screen. Errors surface inline below the form
  // (separate from the page-level finalize banner) so a busted
  // create attempt doesn't blow away the cart's error context.
  const [creatingCustomer, setCreatingCustomer] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [creatingCustomerSubmitting, setCreatingCustomerSubmitting] =
    useState(false);
  const [createCustomerError, setCreateCustomerError] =
    useState<ErrorEnvelope | null>(null);

  const openCreateCustomer = useCallback((): void => {
    setCreatingCustomer(true);
    setNewCustomerName('');
    setNewCustomerPhone('');
    setCreateCustomerError(null);
  }, []);

  const cancelCreateCustomer = useCallback((): void => {
    setCreatingCustomer(false);
    setNewCustomerName('');
    setNewCustomerPhone('');
    setCreateCustomerError(null);
    refocusSearch();
  }, [refocusSearch]);

  const submitCreateCustomer = useCallback((): void => {
    const trimmedName = newCustomerName.trim();
    if (trimmedName.length === 0) {
      // Mirror the service's `Err('VALIDATION', { field: 'name' })`
      // shape so the inline error renderer reads exactly the same
      // surface as the server path.
      setCreateCustomerError({
        code: 'VALIDATION',
        message: 'Name is required.',
        details: { field: 'name' },
      });
      return;
    }
    const trimmedPhone = newCustomerPhone.trim();
    setCreatingCustomerSubmitting(true);
    setCreateCustomerError(null);
    void (async () => {
      try {
        const result = await api['customers:upsert']({
          name: trimmedName,
          phone: trimmedPhone === '' ? null : trimmedPhone,
        });
        if (result.ok) {
          // Re-use the existing select path so search state, query
          // input, and result list all reset uniformly.
          selectCustomer(result.value);
          setCreatingCustomer(false);
          setNewCustomerName('');
          setNewCustomerPhone('');
        } else {
          setCreateCustomerError(result.error);
        }
      } finally {
        setCreatingCustomerSubmitting(false);
      }
    })();
  }, [api, newCustomerName, newCustomerPhone, selectCustomer]);

  // ----- Payment mutations ----------------------------------------------
  const addPayment = useCallback(
    (method: PaymentMethod): void => {
      // Pre-fill with the running balance so the common case (one
      // tender for the full amount) is one click away.
      const initialAmount = remainingBalance;
      setPayments((prev) => [
        ...prev,
        { rowId: nextPaymentRowId(), method, amount: initialAmount },
      ]);
      setServerError(null);
      refocusSearch();
    },
    [nextPaymentRowId, refocusSearch, remainingBalance],
  );

  const setPaymentAmount = useCallback((rowId: string, raw: string): void => {
    setPayments((prev) =>
      prev.map((p) => {
        if (p.rowId !== rowId) return p;
        return { ...p, amount: sanitizeDecimalInput(raw, p.amount) };
      }),
    );
    setServerError(null);
  }, []);

  const removePayment = useCallback((rowId: string): void => {
    setPayments((prev) => prev.filter((p) => p.rowId !== rowId));
    setServerError(null);
    refocusSearch();
  }, [refocusSearch]);

  // ----- Finalize gating + submit ---------------------------------------
  const hasAnyOutOfStock = outOfStockProductIds.size > 0;
  const hasInvalidLine = cart.some((line) => line.quantity < 1);
  const paymentsMatchTotal =
    cart.length > 0 && decimalsEqual(sumPayments(payments), totals.grandTotal);
  const canFinalize =
    !submitting &&
    cart.length > 0 &&
    !hasAnyOutOfStock &&
    !hasInvalidLine &&
    paymentsMatchTotal;

  const handleFinalize = useCallback((): void => {
    if (!canFinalize) return;

    const items: readonly SaleItemInput[] = cart.map((line) => ({
      productId: line.product.id,
      quantity: line.quantity,
      unitPrice: line.product.sellPrice,
      taxRate: line.product.taxRate,
      lineTotal: computeLineTotal(line),
    }));

    const wirePayments: readonly PaymentInput[] = payments.map((p) => ({
      method: p.method,
      amount: normalizeDecimalForMath(p.amount),
    }));

    const payload: FinalizeSaleInput = {
      customerId: customer?.id ?? null,
      items,
      discount: totals.wireDiscount,
      subtotal: totals.subtotal,
      discountAmount: totals.discountAmount,
      taxTotal: totals.taxTotal,
      grandTotal: totals.grandTotal,
      payments: wirePayments,
    };

    setSubmitting(true);
    setServerError(null);
    setSuccess(null);

    void (async () => {
      try {
        const result = await api['pos:finalize'](payload);
        if (result.ok) {
          // Success: clear the cart, payments, customer attach, and
          // discount. Render the success banner with the serial.
          setCart([]);
          setPayments([]);
          setDiscount({ kind: 'fixed', amount: '0' });
          setCustomer(null);
          setOutOfStockProductIds(new Set());
          setSuccess({
            saleId: result.value.saleId,
            serialNo: result.value.serialNo,
          });
          onFinalized?.(result.value.sale);
          refocusSearch();
          return;
        }
        // Map error envelopes per the task spec.
        const env = result.error;
        if (env.code === 'OUT_OF_STOCK') {
          const productId = readOutOfStockProductId(env);
          if (productId !== null) {
            setOutOfStockProductIds((prev) => {
              const next = new Set(prev);
              next.add(productId);
              return next;
            });
          }
        }
        // All envelopes (including OUT_OF_STOCK) populate the page
        // banner. Cart is preserved on every error path.
        setServerError(env);
      } finally {
        setSubmitting(false);
        refocusSearch();
      }
    })();
  }, [
    api,
    canFinalize,
    cart,
    customer,
    onFinalized,
    payments,
    refocusSearch,
    totals.discountAmount,
    totals.grandTotal,
    totals.subtotal,
    totals.taxTotal,
    totals.wireDiscount,
  ]);

  // ----- Keyboard shortcuts F1–F9 (task 13.5) ---------------------------
  // Per design.md > "Keyboard-first cashier flow":
  //   F1 add product manually   → focus the scanner input
  //   F2 apply discount         → focus the active discount input
  //   F3 attach customer        → focus the customer search input
  //   F4 / F5 / F6 pay cash/card/mobile → seed a payment for the
  //                                       running balance
  //   F9 finalize               → fires `handleFinalize` if `canFinalize`
  // Handlers run only when POSPage is mounted and either no element is
  // focused OR the scanner input is focused (the scanner is the default
  // focus target so the cashier can drive shortcuts while keeping the
  // wedge ready). When focus is in any other input/textarea/select the
  // listener bails out so F-keys do not steal text-edit focus.
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      // Ignore modifier-augmented presses so a future `Ctrl+F4` system
      // shortcut on Windows is not accidentally swallowed.
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
        return;
      }
      const key = event.key;
      if (
        key !== 'F1' &&
        key !== 'F2' &&
        key !== 'F3' &&
        key !== 'F4' &&
        key !== 'F5' &&
        key !== 'F6' &&
        key !== 'F9'
      ) {
        return;
      }
      const active = document.activeElement;
      const isFormElement =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement;
      const isProductSearch =
        active instanceof HTMLInputElement &&
        active.getAttribute('data-testid') === 'pos-product-search';
      // Suppress shortcuts when any non-search input/textarea is
      // focused so the cashier can edit a quantity or a discount field
      // without function keys hijacking focus.
      if (isFormElement && !isProductSearch) return;

      switch (key) {
        case 'F1': {
          event.preventDefault();
          productSearchInputRef.current?.focus();
          productSearchInputRef.current?.select();
          return;
        }
        case 'F2': {
          event.preventDefault();
          // Either the fixed-amount or the percent input is mounted at
          // a time depending on the discount kind. Query both so we
          // focus whichever one is currently visible.
          const target = document.querySelector<HTMLInputElement>(
            '[data-testid="pos-discount-amount"], [data-testid="pos-discount-percent"]',
          );
          target?.focus();
          target?.select();
          return;
        }
        case 'F3': {
          event.preventDefault();
          // When a customer is already attached, F3 detaches so the
          // picker is reachable. Otherwise it focuses the existing
          // search input.
          const focusSearch = (): void => {
            // Defer so a state-change-driven re-render has time to
            // mount the search input before we focus it.
            setTimeout(() => {
              const el = document.querySelector<HTMLInputElement>(
                '[data-testid="pos-customer-search"]',
              );
              el?.focus();
            }, 0);
          };
          if (customer !== null) {
            clearCustomer();
          }
          focusSearch();
          return;
        }
        case 'F4': {
          event.preventDefault();
          if (cart.length > 0 && !submitting) addPayment('cash');
          return;
        }
        case 'F5': {
          event.preventDefault();
          if (cart.length > 0 && !submitting) addPayment('card');
          return;
        }
        case 'F6': {
          event.preventDefault();
          if (cart.length > 0 && !submitting) addPayment('mobile');
          return;
        }
        case 'F9': {
          event.preventDefault();
          if (canFinalize) handleFinalize();
          return;
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => {
      window.removeEventListener('keydown', handler);
    };
  }, [
    addPayment,
    canFinalize,
    cart.length,
    clearCustomer,
    customer,
    handleFinalize,
    submitting,
  ]);

  // ---------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------

  const validationDetails = readValidationDetails(serverError);
  const isFkViolation = serverError !== null && serverError.code === 'FK_VIOLATION';
  const isOutOfStock = serverError !== null && serverError.code === 'OUT_OF_STOCK';

  return (
    <main
      data-testid="pos-page"
      style={{
        padding: 'var(--space-4)',
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) 22rem',
        gridTemplateRows: 'auto 1fr auto',
        gridTemplateAreas: `
          "scanner totals"
          "cart    totals"
          "payment totals"
        `,
        columnGap: 'var(--space-4)',
        rowGap: 'var(--space-3)',
        minHeight: '100vh',
        boxSizing: 'border-box',
      }}
    >
      {/* Product search panel (top-left) */}
      <section style={{ gridArea: 'scanner', position: 'relative' }}>
        <label
          htmlFor={`${idPrefix}-product-search`}
          className="field__label"
          style={{ display: 'block', marginBottom: 'var(--space-1)' }}
        >
          {t('pos.findProduct')}{' '}
          <span className="field__label-opt">(F1 to focus)</span>
        </label>
        <div
          id={`${idPrefix}-product-search-help`}
          className="field__hint"
          style={{ marginBottom: 'var(--space-2)' }}
        >
          {t('pos.searchHint')}
        </div>
        <div style={{ position: 'relative' }}>
          <input
            ref={productSearchInputRef}
            id={`${idPrefix}-product-search`}
            data-testid="pos-product-search"
            className="input"
            type="search"
            autoComplete="off"
            placeholder={t('pos.searchPlaceholder')}
            title="Add product manually (F1)"
            aria-autocomplete="list"
            aria-controls={`${idPrefix}-product-search-results`}
            aria-expanded={showResults}
            aria-activedescendant={
              highlightedIndex >= 0 && highlightedIndex < searchResults.length
                ? `${idPrefix}-product-search-result-${
                    searchResults[highlightedIndex]?.id ?? ''
                  }`
                : undefined
            }
            aria-describedby={`${idPrefix}-product-search-help`}
            value={searchQuery}
            onChange={(e) => {
              const next = e.target.value;
              setSearchQuery(next);
              setScanMessage(null);
              if (next.length === 0) {
                setShowResults(false);
                setSearchResults([]);
                setDebouncedQuery('');
                setHighlightedIndex(-1);
              } else {
                setShowResults(true);
              }
            }}
            onFocus={() => {
              if (searchQuery.trim().length > 0 && searchResults.length > 0) {
                setShowResults(true);
              }
            }}
            onKeyDown={handleSearchKeyDown}
            style={{ fontSize: 'var(--text-md)' }}
          />
          {showResults && searchQuery.trim().length > 0 ? (
            <ProductSearchDropdown
              idPrefix={idPrefix}
              isSearching={isSearching}
              query={debouncedQuery.trim()}
              results={searchResults}
              highlightedIndex={highlightedIndex}
              onPick={selectSearchResult}
              onHover={(index) => {
                setHighlightedIndex(index);
              }}
            />
          ) : null}
        </div>
        {scanMessage !== null ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="pos-scan-message"
            className="alert alert--danger"
            style={{ marginTop: 'var(--space-2)' }}
          >
            {scanMessage}
          </div>
        ) : null}
      </section>


      {/* Cart table (middle-left) */}
      <section
        className="card"
        style={{
          gridArea: 'cart',
          minHeight: '20rem',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <CartTableHeader />
        {cart.length === 0 ? (
          <div
            data-testid="pos-cart-empty"
            style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <EmptyState title={t('pos.cartEmpty')} />
          </div>
        ) : (
          <div role="rowgroup" style={{ flex: 1, overflowY: 'auto' }}>
            {cart.map((line) => (
              <CartRow
                key={line.rowId}
                line={line}
                outOfStock={outOfStockProductIds.has(line.product.id)}
                onQuantityChange={(value) => {
                  setLineQuantity(line.rowId, value);
                }}
                onRemove={() => {
                  removeCartLine(line.rowId);
                }}
              />
            ))}
          </div>
        )}
      </section>


      {/* Right panel — totals, discount, customer attach */}
      <aside
        className="card card--pad"
        style={{
          gridArea: 'totals',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-4)',
        }}
      >
        <TotalsPanel
          subtotal={totals.subtotal}
          discountAmount={totals.discountAmount}
          taxTotal={totals.taxTotal}
          grandTotal={totals.grandTotal}
        />
        <DiscountControl
          discount={discount}
          onKindChange={setDiscountKind}
          onAmountChange={setDiscountAmount}
          onPercentChange={setDiscountPercent}
          idPrefix={idPrefix}
        />
        <CustomerAttach
          customer={customer}
          query={customerQuery}
          onQueryChange={setCustomerQuery}
          results={customerResults}
          isSearching={isSearchingCustomer}
          onSelect={selectCustomer}
          onClear={clearCustomer}
          idPrefix={idPrefix}
          creating={creatingCustomer}
          newCustomerName={newCustomerName}
          newCustomerPhone={newCustomerPhone}
          createSubmitting={creatingCustomerSubmitting}
          createError={createCustomerError}
          onOpenCreate={openCreateCustomer}
          onCancelCreate={cancelCreateCustomer}
          onChangeNewName={setNewCustomerName}
          onChangeNewPhone={setNewCustomerPhone}
          onSubmitCreate={submitCreateCustomer}
        />
      </aside>

      {/* Payment panel (bottom-left, full width up to right column) */}
      <section style={{ gridArea: 'payment' }}>
        <PaymentPanel
          payments={payments}
          remainingBalance={remainingBalance}
          grandTotal={totals.grandTotal}
          canFinalize={canFinalize}
          submitting={submitting}
          onAddPayment={addPayment}
          onChangePaymentAmount={setPaymentAmount}
          onRemovePayment={removePayment}
          onFinalize={handleFinalize}
        />

        {/* Server-error banner */}
        {serverError !== null ? (
          <div
            role="alert"
            data-testid="pos-banner-error"
            className="alert alert--danger"
            style={{ marginTop: 'var(--space-3)' }}
          >
            <strong className="alert__title" data-testid="pos-banner-error-code">
              {serverError.code}
            </strong>
            <span data-testid="pos-banner-error-message">
              {isFkViolation
                ? 'Customer or product not found — please refresh and try again.'
                : isOutOfStock
                  ? 'One or more items are out of stock — please review the cart.'
                  : serverError.message}
            </span>
            {validationDetails.field !== null ? (
              <span data-testid="pos-banner-error-field">
                Field: <code>{validationDetails.field}</code>
                {validationDetails.expected !== null &&
                validationDetails.actual !== null ? (
                  <>
                    {' '}— expected{' '}
                    <code data-testid="pos-banner-error-expected">
                      {validationDetails.expected}
                    </code>
                    , got{' '}
                    <code data-testid="pos-banner-error-actual">
                      {validationDetails.actual}
                    </code>
                  </>
                ) : null}
              </span>
            ) : null}
          </div>
        ) : null}

        {/* Success banner */}
        {success !== null ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="pos-banner-success"
            className="alert alert--success"
            style={{ marginTop: 'var(--space-3)' }}
          >
            <strong className="alert__title">{t('pos.saleRecorded')}</strong>
            <span>
              {t('pos.serial')}:{' '}
              <span data-testid="pos-banner-success-serial">
                {success.serialNo}
              </span>
            </span>
          </div>
        ) : null}
      </section>
    </main>
  );
}


// ===========================================================================
// ProductSearchDropdown
// ===========================================================================

interface ProductSearchDropdownProps {
  readonly idPrefix: string;
  readonly isSearching: boolean;
  readonly query: string;
  readonly results: readonly ProductDTO[];
  readonly highlightedIndex: number;
  readonly onPick: (product: ProductDTO) => void;
  readonly onHover: (index: number) => void;
}

function ProductSearchDropdown({
  idPrefix,
  isSearching,
  query,
  results,
  highlightedIndex,
  onPick,
  onHover,
}: ProductSearchDropdownProps): ReactElement {
  const t = useT();
  return (
    <ul
      id={`${idPrefix}-product-search-results`}
      role="listbox"
      aria-label="Product search results"
      data-testid="pos-product-search-results"
      className="card"
      style={{
        listStyle: 'none',
        margin: 'var(--space-1) 0 0',
        padding: 0,
        position: 'absolute',
        top: '100%',
        left: 0,
        right: 0,
        zIndex: 10,
        maxHeight: '20rem',
        overflowY: 'auto',
        boxShadow: 'var(--shadow-lg)',
      }}
    >
      {isSearching && results.length === 0 ? (
        <li
          data-testid="pos-product-search-loading"
          style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
        >
          {t('pos.searching')}
        </li>
      ) : null}
      {!isSearching && results.length === 0 && query.length > 0 ? (
        <li
          data-testid="pos-product-search-empty"
          style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
        >
          {t('pos.noMatch')}
        </li>
      ) : null}
      {results.map((p, index) => {
        const highlighted = index === highlightedIndex;
        return (
          <li
            key={p.id}
            id={`${idPrefix}-product-search-result-${p.id}`}
            role="option"
            aria-selected={highlighted}
            data-testid={`pos-product-search-result-${p.id}`}
            data-highlighted={highlighted ? 'true' : undefined}
            // Use mousedown (instead of click) so the input doesn't
            // blur out from under us before the pick is recorded.
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(p);
            }}
            onMouseEnter={() => {
              onHover(index);
            }}
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 8rem 6rem 5rem 4rem',
              gap: 'var(--space-2)',
              alignItems: 'center',
              padding: 'var(--space-2) var(--space-3)',
              borderBottom: '1px solid var(--color-border)',
              cursor: 'pointer',
              background: highlighted ? 'var(--color-primary-tint)' : 'transparent',
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {p.name}
              </div>
            </div>
            <div
              style={{
                color: 'var(--color-muted)',
                fontSize: 'var(--text-sm)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {p.sku}
            </div>
            <div
              style={{
                textAlign: 'right',
                fontVariantNumeric: 'tabular-nums',
                fontWeight: 600,
              }}
            >
              {formatMoney(p.sellPrice)}
            </div>
            <div
              data-testid={`pos-product-search-result-${p.id}-on-hand`}
              style={{
                textAlign: 'right',
                color: p.onHand <= 0 ? 'var(--color-danger)' : 'var(--color-muted)',
                fontSize: 'var(--text-sm)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {p.onHand}
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid={`pos-product-search-result-${p.id}-add`}
              aria-label={`Add ${p.name}`}
              onMouseDown={(e) => {
                e.preventDefault();
                onPick(p);
              }}
            >
              {t('pos.add')}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

// ===========================================================================
// CartTableHeader / CartRow
// ===========================================================================

function CartTableHeader(): ReactElement {
  const t = useT();
  return (
    <div
      role="row"
      data-testid="pos-cart-header"
      style={{
        display: 'grid',
        gridTemplateColumns: '1fr 6rem 7rem 5rem 7rem 3rem',
        gap: 'var(--space-2)',
        padding: 'var(--space-2) var(--space-3)',
        fontWeight: 600,
        color: 'var(--color-muted)',
        background: 'var(--color-surface)',
        borderBottom: '1px solid var(--color-border)',
      }}
    >
      <span>{t('pos.product')}</span>
      <span style={{ textAlign: 'right' }}>{t('pos.qty')}</span>
      <span style={{ textAlign: 'right' }}>{t('pos.unitPrice')}</span>
      <span style={{ textAlign: 'right' }}>{t('pos.tax')}</span>
      <span style={{ textAlign: 'right' }}>{t('pos.lineTotal')}</span>
      <span></span>
    </div>
  );
}

interface CartRowProps {
  readonly line: CartLine;
  readonly outOfStock: boolean;
  readonly onQuantityChange: (value: string) => void;
  readonly onRemove: () => void;
}

function CartRow({
  line,
  outOfStock,
  onQuantityChange,
  onRemove,
}: CartRowProps): ReactElement {
  const t = useT();
  const lineTotal = computeLineTotal(line);
  return (
    <div
      role="row"
      data-testid={`pos-cart-row-${line.product.id}`}
      data-row-id={line.rowId}
      data-out-of-stock={outOfStock ? 'true' : undefined}
      style={{
        display: 'grid',
        gridTemplateColumns: '1fr 6rem 7rem 5rem 7rem 3rem',
        gap: 'var(--space-2)',
        padding: 'var(--space-2) var(--space-3)',
        minHeight: '56px',
        alignItems: 'center',
        borderBottom: '1px solid var(--color-border)',
        background: outOfStock ? 'var(--color-danger-tint)' : undefined,
      }}
    >
      <div>
        <div style={{ fontWeight: 600 }}>{line.product.name}</div>
        <div style={{ color: 'var(--color-muted)', fontSize: 'var(--text-sm)' }}>
          {line.product.sku}
        </div>
        {outOfStock ? (
          <div
            role="alert"
            data-testid={`pos-cart-row-${line.product.id}-out-of-stock`}
            className="field__error"
            style={{ marginTop: 'var(--space-1)', fontWeight: 600 }}
          >
            {t('pos.outOfStock')}
          </div>
        ) : null}
      </div>
      <Input
        data-testid={`pos-cart-row-${line.product.id}-quantity`}
        type="text"
        inputMode="numeric"
        value={line.quantity === 0 ? '' : String(line.quantity)}
        onChange={(e) => {
          onQuantityChange(e.target.value);
        }}
        invalid={line.quantity < 1}
        aria-invalid={line.quantity < 1 ? true : undefined}
        style={{ textAlign: 'right' }}
      />
      <div
        data-testid={`pos-cart-row-${line.product.id}-unit-price`}
        style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
      >
        {formatMoney(line.product.sellPrice)}
      </div>
      <div
        data-testid={`pos-cart-row-${line.product.id}-tax-rate`}
        style={{
          textAlign: 'right',
          fontVariantNumeric: 'tabular-nums',
          color: 'var(--color-muted)',
        }}
      >
        {line.product.taxRate}
      </div>
      <div
        data-testid={`pos-cart-row-${line.product.id}-line-total`}
        style={{
          textAlign: 'right',
          fontVariantNumeric: 'tabular-nums',
          fontWeight: 600,
        }}
      >
        {formatMoney(lineTotal)}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onRemove}
        data-testid={`pos-cart-row-${line.product.id}-remove`}
        aria-label={`Remove ${line.product.name}`}
      >
        ×
      </Button>
    </div>
  );
}

// ===========================================================================
// TotalsPanel
// ===========================================================================

interface TotalsPanelProps {
  readonly subtotal: string;
  readonly discountAmount: string;
  readonly taxTotal: string;
  readonly grandTotal: string;
}

function TotalsPanel({
  subtotal,
  discountAmount,
  taxTotal,
  grandTotal,
}: TotalsPanelProps): ReactElement {
  const t = useT();
  return (
    <div data-testid="pos-totals">
      <h2 style={{ margin: '0 0 var(--space-2)', fontSize: 'var(--text-md)' }}>
        {t('pos.totals')}
      </h2>
      <TotalsRow label={t('pos.subtotal')} testId="pos-totals-subtotal" value={subtotal} />
      <TotalsRow
        label={t('pos.discount')}
        testId="pos-totals-discount"
        value={discountAmount}
      />
      <TotalsRow label={t('pos.tax')} testId="pos-totals-tax" value={taxTotal} />
      <TotalsRow
        label={t('pos.grandTotal')}
        testId="pos-totals-grand"
        value={grandTotal}
        bold
      />
    </div>
  );
}

interface TotalsRowProps {
  readonly label: string;
  readonly testId: string;
  readonly value: string;
  readonly bold?: boolean;
}

function TotalsRow({ label, testId, value, bold }: TotalsRowProps): ReactElement {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        gap: 'var(--space-2)',
        padding: 'var(--space-1) 0',
        fontWeight: bold === true ? 700 : 400,
        borderTop: bold === true ? '1px solid var(--color-border-strong)' : undefined,
      }}
    >
      <span>{label}</span>
      <span data-testid={testId} style={{ fontVariantNumeric: 'tabular-nums' }}>
        {formatMoney(value)}
      </span>
    </div>
  );
}

// ===========================================================================
// DiscountControl
// ===========================================================================

interface DiscountControlProps {
  readonly discount: DiscountInput;
  readonly onKindChange: (kind: 'fixed' | 'percent') => void;
  readonly onAmountChange: (raw: string) => void;
  readonly onPercentChange: (raw: string) => void;
  readonly idPrefix: string;
}

function DiscountControl({
  discount,
  onKindChange,
  onAmountChange,
  onPercentChange,
  idPrefix,
}: DiscountControlProps): ReactElement {
  const t = useT();
  return (
    <div data-testid="pos-discount-control">
      <h2 style={{ margin: '0 0 var(--space-2)', fontSize: 'var(--text-md)' }}>
        {t('pos.discount')}{' '}
        <span className="field__label-opt" style={{ fontSize: 'var(--text-sm)' }}>
          (F2)
        </span>
      </h2>
      <div
        role="radiogroup"
        aria-label="Discount kind"
        style={{ marginBottom: 'var(--space-2)' }}
      >
        <label style={{ marginRight: 'var(--space-3)' }}>
          <input
            data-testid="pos-discount-kind-fixed"
            type="radio"
            name={`${idPrefix}-discount-kind`}
            checked={discount.kind === 'fixed'}
            onChange={() => {
              onKindChange('fixed');
            }}
          />{' '}
          {t('pos.fixed')}
        </label>
        <label>
          <input
            data-testid="pos-discount-kind-percent"
            type="radio"
            name={`${idPrefix}-discount-kind`}
            checked={discount.kind === 'percent'}
            onChange={() => {
              onKindChange('percent');
            }}
          />{' '}
          {t('pos.percent')}
        </label>
      </div>
      {discount.kind === 'fixed' ? (
        <Input
          data-testid="pos-discount-amount"
          type="text"
          inputMode="decimal"
          title="Apply discount (F2)"
          value={discount.amount}
          onChange={(e) => {
            onAmountChange(e.target.value);
          }}
        />
      ) : (
        <Input
          data-testid="pos-discount-percent"
          type="text"
          inputMode="decimal"
          title="Apply discount (F2)"
          value={discount.percent}
          onChange={(e) => {
            onPercentChange(e.target.value);
          }}
          placeholder="0.10 for 10%"
        />
      )}
    </div>
  );
}

// ===========================================================================
// CustomerAttach
// ===========================================================================

interface CustomerAttachProps {
  readonly customer: CustomerDTO | null;
  readonly query: string;
  readonly onQueryChange: (next: string) => void;
  readonly results: readonly CustomerDTO[];
  readonly isSearching: boolean;
  readonly onSelect: (customer: CustomerDTO) => void;
  readonly onClear: () => void;
  readonly idPrefix: string;
  // Inline-create form state + handlers (task 9.3). Surfacing the
  // entire form state through props keeps the component pure for
  // unit tests; the parent owns the inputs so a render that
  // succeeded an upsert can re-use the existing `selectCustomer`
  // path to apply the freshly-created row to the cart.
  readonly creating: boolean;
  readonly newCustomerName: string;
  readonly newCustomerPhone: string;
  readonly createSubmitting: boolean;
  readonly createError: ErrorEnvelope | null;
  readonly onOpenCreate: () => void;
  readonly onCancelCreate: () => void;
  readonly onChangeNewName: (next: string) => void;
  readonly onChangeNewPhone: (next: string) => void;
  readonly onSubmitCreate: () => void;
}

function CustomerAttach({
  customer,
  query,
  onQueryChange,
  results,
  isSearching,
  onSelect,
  onClear,
  idPrefix,
  creating,
  newCustomerName,
  newCustomerPhone,
  createSubmitting,
  createError,
  onOpenCreate,
  onCancelCreate,
  onChangeNewName,
  onChangeNewPhone,
  onSubmitCreate,
}: CustomerAttachProps): ReactElement {
  const t = useT();
  const showResults =
    customer === null && !creating && query.trim().length > 0;
  // Pull the inline-create form's `field` detail off the envelope so
  // the validation message can highlight the offending input.
  const createErrorField =
    createError !== null && createError.code === 'VALIDATION'
      ? readValidationDetails(createError).field
      : null;
  return (
    <div data-testid="pos-customer-attach">
      <h2 style={{ margin: '0 0 var(--space-2)', fontSize: 'var(--text-md)' }}>
        {t('pos.customer')}{' '}
        <span className="field__label-opt" style={{ fontSize: 'var(--text-sm)' }}>
          (F3)
        </span>
      </h2>
      {customer === null && !creating ? (
        <div>
          <Input
            id={`${idPrefix}-customer-search`}
            data-testid="pos-customer-search"
            type="search"
            autoComplete="off"
            placeholder={t('pos.searchCustomer')}
            title={`${t('pos.attachCustomer')} (F3)`}
            value={query}
            onChange={(e) => {
              onQueryChange(e.target.value);
            }}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            block
            data-testid="pos-customer-new"
            onClick={onOpenCreate}
            style={{ marginTop: 'var(--space-1)' }}
          >
            + {t('pos.newCustomer')}
          </Button>
          {showResults ? (
            <ul
              role="listbox"
              aria-label="Customer search results"
              data-testid="pos-customer-results"
              className="card"
              style={{
                listStyle: 'none',
                margin: 'var(--space-1) 0 0',
                padding: 0,
                maxHeight: '12rem',
                overflowY: 'auto',
              }}
            >
              {isSearching && results.length === 0 ? (
                <li
                  data-testid="pos-customer-results-loading"
                  style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
                >
                  {t('pos.searching')}
                </li>
              ) : null}
              {!isSearching && results.length === 0 ? (
                <li
                  data-testid="pos-customer-results-empty"
                  style={{ padding: 'var(--space-2) var(--space-3)', color: 'var(--color-muted)' }}
                >
                  {t('pos.noCustomers')}
                </li>
              ) : null}
              {results.map((c) => (
                <li key={c.id} role="option" aria-selected="false">
                  <button
                    type="button"
                    data-testid={`pos-customer-result-${c.id}`}
                    onClick={() => {
                      onSelect(c);
                    }}
                    style={{
                      display: 'block',
                      width: '100%',
                      textAlign: 'left',
                      padding: 'var(--space-2) var(--space-3)',
                      background: 'transparent',
                      border: 'none',
                      borderBottom: '1px solid var(--color-border)',
                      cursor: 'pointer',
                    }}
                  >
                    <strong>{c.name}</strong>
                    {c.phone !== null ? (
                      <span style={{ color: 'var(--color-muted)', marginLeft: 'var(--space-2)' }}>
                        {c.phone}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : creating ? (
        <form
          data-testid="pos-customer-new-form"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmitCreate();
          }}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-2)',
            padding: 'var(--space-3)',
            border: '1px solid var(--color-border-strong)',
            background: 'var(--color-surface)',
            borderRadius: 'var(--radius)',
          }}
        >
          <Field label={t('common.name')} htmlFor={`${idPrefix}-new-customer-name`}>
            <Input
              id={`${idPrefix}-new-customer-name`}
              data-testid="pos-customer-new-name"
              type="text"
              autoComplete="off"
              value={newCustomerName}
              onChange={(e) => {
                onChangeNewName(e.target.value);
              }}
              invalid={createErrorField === 'name'}
              aria-invalid={createErrorField === 'name' ? true : undefined}
            />
          </Field>
          <Field
            label={t('common.phone')}
            htmlFor={`${idPrefix}-new-customer-phone`}
            optional
            optionalText={t('common.optional')}
          >
            <Input
              id={`${idPrefix}-new-customer-phone`}
              data-testid="pos-customer-new-phone"
              type="tel"
              autoComplete="off"
              inputMode="tel"
              value={newCustomerPhone}
              onChange={(e) => {
                onChangeNewPhone(e.target.value);
              }}
              invalid={createErrorField === 'phone'}
              aria-invalid={createErrorField === 'phone' ? true : undefined}
            />
          </Field>
          {createError !== null ? (
            <div
              role="alert"
              data-testid="pos-customer-new-error"
              className="field__error"
              style={{ fontWeight: 600 }}
            >
              {createError.code === 'VALIDATION' && createErrorField !== null
                ? createError.message
                : createError.code === 'FORBIDDEN'
                  ? 'You do not have permission to add customers.'
                  : createError.message}
            </div>
          ) : null}
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <Button
              type="submit"
              data-testid="pos-customer-new-submit"
              disabled={createSubmitting}
              style={{ flex: 1 }}
            >
              {createSubmitting ? t('common.creating') : t('pos.createAttach')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              data-testid="pos-customer-new-cancel"
              onClick={onCancelCreate}
              disabled={createSubmitting}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : customer !== null ? (
        <div
          data-testid="pos-customer-selected"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 'var(--space-2)',
            padding: 'var(--space-2) var(--space-3)',
            border: '1px solid var(--color-border-strong)',
            background: 'var(--color-surface)',
            borderRadius: 'var(--radius)',
          }}
        >
          <div>
            <strong data-testid="pos-customer-selected-name">{customer.name}</strong>
            {customer.phone !== null ? (
              <div style={{ color: 'var(--color-muted)', fontSize: 'var(--text-sm)' }}>
                {customer.phone}
              </div>
            ) : null}
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onClear}
            data-testid="pos-customer-clear"
          >
            {t('pos.change')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// ===========================================================================
// PaymentPanel
// ===========================================================================

interface PaymentPanelProps {
  readonly payments: readonly PaymentEntry[];
  readonly remainingBalance: string;
  readonly grandTotal: string;
  readonly canFinalize: boolean;
  readonly submitting: boolean;
  readonly onAddPayment: (method: PaymentMethod) => void;
  readonly onChangePaymentAmount: (rowId: string, raw: string) => void;
  readonly onRemovePayment: (rowId: string) => void;
  readonly onFinalize: () => void;
}

function PaymentPanel({
  payments,
  remainingBalance,
  grandTotal,
  canFinalize,
  submitting,
  onAddPayment,
  onChangePaymentAmount,
  onRemovePayment,
  onFinalize,
}: PaymentPanelProps): ReactElement {
  const t = useT();
  const paymentLabel = (method: PaymentMethod): string =>
    method === 'cash'
      ? t('pos.payCash')
      : method === 'card'
        ? t('pos.payCard')
        : t('pos.payMobile');
  return (
    <Card data-testid="pos-payment-panel">
      <div
        style={{
          display: 'flex',
          gap: 'var(--space-3)',
          marginBottom: 'var(--space-3)',
          flexWrap: 'wrap',
        }}
      >
        {PAYMENT_METHODS.map((method) => (
          <Button
            key={method}
            type="button"
            variant="secondary"
            size="lg"
            data-testid={`pos-payment-add-${method}`}
            title={PAYMENT_SHORTCUT_HINT[method]}
            onClick={() => {
              onAddPayment(method);
            }}
            style={{ minHeight: '80px', minWidth: '8rem' }}
          >
            {paymentLabel(method)}
          </Button>
        ))}
      </div>

      {payments.length > 0 ? (
        <ul
          data-testid="pos-payment-list"
          style={{
            listStyle: 'none',
            margin: 0,
            padding: 0,
            marginBottom: 'var(--space-3)',
          }}
        >
          {payments.map((p) => (
            <li
              key={p.rowId}
              data-testid={`pos-payment-row-${p.rowId}`}
              style={{
                display: 'grid',
                gridTemplateColumns: '6rem 1fr 3rem',
                gap: 'var(--space-2)',
                alignItems: 'center',
                padding: 'var(--space-1) 0',
              }}
            >
              <span style={{ fontWeight: 600 }}>{paymentLabel(p.method)}</span>
              <Input
                data-testid={`pos-payment-row-${p.rowId}-amount`}
                type="text"
                inputMode="decimal"
                value={p.amount}
                onChange={(e) => {
                  onChangePaymentAmount(p.rowId, e.target.value);
                }}
                style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid={`pos-payment-row-${p.rowId}-remove`}
                aria-label="Remove payment"
                onClick={() => {
                  onRemovePayment(p.rowId);
                }}
              >
                ×
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 'var(--space-4)',
          marginTop: 'var(--space-2)',
        }}
      >
        <div>
          <div style={{ color: 'var(--color-muted)' }}>{t('pos.grandTotal')}</div>
          <div
            data-testid="pos-payment-grand-total"
            style={{
              fontWeight: 700,
              fontSize: 'var(--text-xl)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {formatMoney(grandTotal)}
          </div>
        </div>
        <div>
          <div style={{ color: 'var(--color-muted)' }}>{t('pos.remaining')}</div>
          <div
            data-testid="pos-payment-remaining"
            style={{
              fontWeight: 700,
              fontSize: 'var(--text-xl)',
              fontVariantNumeric: 'tabular-nums',
              color: decimalsEqual(remainingBalance, '0')
                ? 'var(--color-success)'
                : 'var(--color-danger)',
            }}
          >
            {formatMoney(remainingBalance)}
          </div>
        </div>
        <Button
          type="button"
          variant="primary"
          size="lg"
          data-testid="pos-finalize"
          title={`${t('pos.finalize')} (F9)`}
          disabled={!canFinalize}
          onClick={onFinalize}
          style={{ minHeight: '80px', minWidth: '12rem', fontSize: 'var(--text-xl)' }}
        >
          {submitting ? t('pos.finalizing') : t('pos.finalize')}
        </Button>
      </div>
    </Card>
  );
}
