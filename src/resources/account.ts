import {
  AccountBrowserAuth,
  type AccountAuthorizationRequest,
  type AccountBrowser,
  type AccountCodeExchange,
} from '../account-auth-browser';
import type {
  AccountAddresses,
  AccountOrderDetail,
  AccountOrderSummary,
  AccountPage,
  AccountRenewalInput,
  AccountSubscription,
  AccountSubscriptionControl,
  AccountRenewalPreview,
  AccountRenewalResult,
} from '../account-types';
import { arrayOf, objectOf } from '../contract';
import { CartGenieError, CartGenieProtocolError } from '../errors';
import type { CallOptions, Http, RequestOptions } from '../http';
import type { Cart } from '../types';
import type { CartResource } from './cart';

interface SessionCredential {
  token: string;
  expiresAt: number;
}

const ROOT = '/account';

export class Account {
  #credential: SessionCredential | null = null;
  #sessionVersion = 0;

  constructor(
    private readonly http: Http,
    private readonly cart: CartResource,
    private readonly namespace: string,
    private readonly authorizationOrigin: string,
  ) {}

  get hasSession(): boolean {
    return this.#credential !== null && this.#credential.expiresAt > Date.now();
  }

  browserAuth(browser?: AccountBrowser): AccountBrowserAuth {
    return new AccountBrowserAuth({
      storageKey: `cartgenie.account.authorization.${this.namespace}`,
      authorizationOrigin: this.authorizationOrigin,
      authorize: input => this.authorize(input),
      exchange: input => this.exchange(input),
    }, browser);
  }

  /** Returns the same result for any valid email address. */
  async requestLoginLink(email: string, options: CallOptions = {}): Promise<void> {
    await this.http.requestRaw('POST', `${ROOT}/auth/link`, {
      account: {}, body: { email }, signal: options.signal, allowEmpty: true,
    });
  }

  async authorize(input: AccountAuthorizationRequest, options: CallOptions = {}): Promise<string> {
    const path = `${ROOT}/auth/authorize`;
    const { body, status } = await this.http.requestRaw('POST', path, { account: {}, body: input, signal: options.signal });
    const url = safeUrl(record(body)?.authorization_url);

    if (!url || url.origin !== this.authorizationOrigin) {
      throw new CartGenieProtocolError('CartGenie returned an invalid account authorization URL', status);
    }
    return url.href;
  }

  /** Exchanges one browser authorization code. The shopper token stays in this instance. */
  async exchange(input: AccountCodeExchange, options: CallOptions = {}): Promise<void> {
    const version = ++this.#sessionVersion;
    this.#credential = null;
    const { body, status } = await this.http.requestRaw('POST', `${ROOT}/auth/exchange`, {
      account: {}, body: input, signal: options.signal,
    });
    const response = record(body);
    if (typeof response?.token !== 'string' || !response.token.trim() || response.token.length > 2048 ||
      !Number.isSafeInteger(response.expires_in) || (response.expires_in as number) <= 0) {
      throw new CartGenieProtocolError('CartGenie returned an invalid account session', status);
    }

    if (version !== this.#sessionVersion) throw signInRequired();

    this.#credential = {
      token: response.token,
      expiresAt: Date.now() + (response.expires_in as number) * 1000,
    };
  }

  async session(options: CallOptions = {}): Promise<{ authenticated: true }> {
    const { body, status } = await this.request('GET', `${ROOT}/session`, options);
    if (record(body)?.authenticated !== true) {
      throw new CartGenieProtocolError('CartGenie returned an invalid account session status', status);
    }
    return { authenticated: true };
  }

  /** Revokes the server session, including when this instance's short-lived credential has expired. */
  async logout(options: CallOptions = {}): Promise<void> {
    const version = ++this.#sessionVersion;
    const credential = this.#credential;
    if (credential === null) return;

    // Expiring locally hides private responses while retaining the credential for a safe retry.
    const expiring = { ...credential, expiresAt: 0 };
    this.#credential = expiring;
    try {
      await this.http.requestRaw('DELETE', `${ROOT}/session`, {
        account: { token: credential.token }, signal: options.signal, allowEmpty: true,
      });
    } catch (error) {
      if (!(error instanceof CartGenieError && error.status === 401)) throw error;
    }

    if (version !== this.#sessionVersion || this.#credential !== expiring) return;
    this.#credential = null;
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem(this.logoutKey, String(Date.now()));
    } catch {
      // Session checks still apply when browser storage is unavailable.
    }
  }

  watchLogout(browser: Window, onLogout: () => void): () => void {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== this.logoutKey || event.newValue === null) return;
      this.#sessionVersion++;
      this.#credential = null;
      onLogout();
    };
    browser.addEventListener('storage', onStorage);
    return () => browser.removeEventListener('storage', onStorage);
  }

  listOrders(options: AccountListOptions = {}): Promise<AccountPage<AccountOrderSummary>> {
    return this.list<AccountOrderSummary>(`${ROOT}/orders`, options);
  }

  getOrder(ref: string, options: CallOptions = {}): Promise<AccountOrderDetail> {
    return this.data<AccountOrderDetail>('GET', `${ROOT}/orders/${reference(ref)}`, options);
  }

  /** Adds the same available variant and quantity at current prices through the normal cart. */
  async reorder(orderRef: string, itemRef: string, options: CallOptions = {}): Promise<Cart> {
    const path = `${ROOT}/orders/${reference(orderRef)}/items/${reference(itemRef)}/reorder`;
    const { body, status } = await this.request('POST', path, options);
    const item = record(body);
    const variant = item?.product_variant_id;
    const quantity = item?.quantity;
    if (!positiveInteger(variant) || !positiveInteger(quantity)) {
      throw new CartGenieProtocolError('CartGenie returned an invalid reorder item', status);
    }

    return this.cart.addItem({ product_variant_id: variant, quantity });
  }

  getAddresses(options: CallOptions = {}): Promise<AccountAddresses> {
    return this.data<AccountAddresses>('GET', `${ROOT}/addresses`, options);
  }

  updateAddresses(input: Partial<AccountAddresses>, options: CallOptions = {}): Promise<AccountAddresses> {
    return this.data<AccountAddresses>('PATCH', `${ROOT}/addresses`, { ...options, body: input });
  }

  listSubscriptions(options: AccountListOptions = {}): Promise<AccountPage<AccountSubscription>> {
    return this.list<AccountSubscription>(`${ROOT}/subscriptions`, options);
  }

  controlSubscription(ref: string, action: AccountSubscriptionControl, options: CallOptions = {}): Promise<AccountSubscription> {
    return this.data<AccountSubscription>('POST', `${ROOT}/subscriptions/${reference(ref)}/actions/${reference(action)}`, options);
  }

  async paymentPortalUrl(ref: string, options: CallOptions = {}): Promise<string> {
    const path = `${ROOT}/subscriptions/${reference(ref)}/actions/update-payment`;
    const { body, status } = await this.request('POST', path, options);
    const url = safeUrl(record(body)?.url);
    if (!url || url.protocol !== 'https:') {
      throw new CartGenieProtocolError('CartGenie returned an invalid payment portal URL', status);
    }
    return url.href;
  }

  previewRenewal(ref: string, input: AccountRenewalInput, options: CallOptions = {}): Promise<AccountRenewalPreview> {
    return this.data<AccountRenewalPreview>('POST', `${ROOT}/subscriptions/${reference(ref)}/renewal/preview`, { ...options, body: input });
  }

  confirmRenewal(ref: string, preview: AccountRenewalPreview, options: CallOptions = {}): Promise<AccountRenewalResult> {
    const { action, include_related, items } = preview;
    const body = {
      action,
      include_related,
      ...(action === 'reschedule' ? { renewal_date: preview.renewal_date } : {}),
      items: items.map(({ subscription_ref, previous_renewal_at, target_renewal_at }) => ({
        subscription_ref, previous_renewal_at, target_renewal_at,
      })),
    };

    return this.data<AccountRenewalResult>('POST', `${ROOT}/subscriptions/${reference(ref)}/renewal/confirm`, {
      ...options, body, includeConflictData: true,
    });
  }

  private async list<T>(path: string, options: AccountListOptions): Promise<AccountPage<T>> {
    const { body, status } = await this.request('GET', path, { signal: options.signal, query: { page: options.page } });
    const data = arrayOf<T>(body, path, status);
    const next = record(body)?.next_page;
    if (next !== null && !positiveInteger(next)) {
      throw new CartGenieProtocolError('CartGenie returned an invalid account page cursor', status);
    }
    return { data, next_page: next };
  }

  private get logoutKey(): string {
    return `cartgenie.account.signed-out.${this.namespace}`;
  }

  private async data<T>(method: string, path: string, options: RequestOptions): Promise<T> {
    const { body, status } = await this.request(method, path, options);
    return objectOf<T>(body, path, status);
  }

  private async request(method: string, path: string, options: RequestOptions): Promise<{ status: number; body: unknown }> {
    const credential = this.#credential;
    const version = this.#sessionVersion;
    if (!credential || credential.expiresAt <= Date.now()) throw signInRequired();

    try {
      const result = await this.http.requestRaw(method, path, { ...options, account: { token: credential.token } });
      if (version !== this.#sessionVersion || this.#credential !== credential || credential.expiresAt <= Date.now()) {
        throw signInRequired();
      }
      return result;
    } catch (error) {
      if (error instanceof CartGenieError && error.status === 401 && version === this.#sessionVersion) {
        this.#credential = { ...credential, expiresAt: 0 };
        this.#sessionVersion++;
      }
      throw error;
    }
  }
}

export interface AccountListOptions extends CallOptions {
  page?: number;
}

function reference(value: string): string {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new CartGenieError('Invalid account reference', 0);
  return value;
}

function signInRequired(): CartGenieError {
  return new CartGenieError('Sign in to your account to continue.', 401);
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function safeUrl(input: unknown): URL | null {
  if (typeof input !== 'string') return null;
  try {
    const url = new URL(input);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}
