import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountBrowserAuth, captureAccountAuthorization, type AccountAuthorizationRequest, type AccountBrowser } from '../src/account-auth-browser';
import { subscriptionRenewalPrice } from '../src/account-subscription-components';
import { dateLabel } from '../src/account-view';
import { CartGenie, type AccountRenewalPreview } from '../src/index';

const BASE = 'https://dashboard.example.com/api';
const CARTGENIE_ORIGIN = 'https://dashboard.example.com';
const SHOP = 'https://shop.example.com';
const BUYER = 'test-scoped-shopper-token';
const AUTH_EXCHANGE = { code: 'one-time-code', code_verifier: 'verifier' };

function sdk(fetch: typeof globalThis.fetch): CartGenie {
  return new CartGenie({ baseUrl: BASE, apiKey: 'public-key', fetch });
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status });
}

function credentials(expiresIn = 300): Response {
  return json({ token: BUYER, expires_in: expiresIn });
}

function browser(startUrl = `${SHOP}/account/orders`) {
  let href = startUrl;
  const storage = new Map<string, string>();
  const assign = vi.fn();
  const runtime: AccountBrowser = {
    location: { get href() { return href; }, assign },
    crypto: webcrypto as unknown as Crypto,
    history: {
      state: { preserve: true },
      replaceState: (_state, _unused, url) => { href = new URL(String(url), href).href; },
    },
    sessionStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value); },
      removeItem: key => { storage.delete(key); },
    },
  };
  return {
    runtime, storage, assign,
    setHref(next: string) { href = next; },
  };
}

afterEach(() => vi.useRealTimers());

describe('buyer account SDK', () => {
  it('uses the provider renewal price and shows unavailable without one', () => {
    const subscription = { amount: 2000, currency: 'USD', currency_minor_digits: 2 };
    const format = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' });

    expect(subscriptionRenewalPrice({ ...subscription, renewal_amount: 1500 })).toBe(format.format(15));
    expect(subscriptionRenewalPrice({ ...subscription, renewal_amount: 0 })).toBe(format.format(0));
    expect(subscriptionRenewalPrice({ ...subscription, renewal_amount: null })).toBeNull();
    expect(subscriptionRenewalPrice(subscription)).toBeNull();
  });

  it('formats renewal dates in the supplied store time zone with a fallback', () => {
    const timestamp = '2026-12-13T01:30:00Z';
    const utc = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC' });
    const december12 = utc.format(new Date('2026-12-12T12:00:00Z'));
    const december13 = utc.format(new Date('2026-12-13T12:00:00Z'));

    expect(dateLabel(timestamp, 'America/New_York')).toBe(december12);
    expect(dateLabel(timestamp, 'Asia/Tokyo', 'America/New_York')).toBe(december13);
    expect(dateLabel(timestamp, undefined, 'America/New_York')).toBe(december12);
    expect(dateLabel(timestamp, 'Invalid/Zone', 'America/New_York')).toBe(december12);
    expect(dateLabel(timestamp, 'Invalid/Zone')).toBe(new Date(timestamp).toLocaleDateString());
    expect(dateLabel(null, 'America/New_York')).toBe('');
    expect(dateLabel('invalid-date', 'America/New_York')).toBe('');
  });

  it('uses the buyer credential on private account calls only', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(credentials())
      .mockResolvedValueOnce(json({ data: [], next_page: null }))
      .mockResolvedValueOnce(json({ data: [], meta: { next_cursor: null } }));
    const signedIn = sdk(fetch);
    const anotherRequest = sdk(fetch);
    await signedIn.account.requestLoginLink('buyer@example.com');
    await signedIn.account.exchange(AUTH_EXCHANGE);
    await signedIn.account.listOrders({ page: 2 });
    await signedIn.products.list();

    expect(fetch).toHaveBeenNthCalledWith(1, `${BASE}/account/auth/link`, expect.objectContaining({
      method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json', Authorization: 'Bearer public-key', 'Content-Type': 'application/json' },
    }));
    expect(fetch).toHaveBeenNthCalledWith(3, `${BASE}/account/orders?page=2`, expect.objectContaining({
      headers: { Accept: 'application/json', Authorization: 'Bearer public-key', 'X-CartGenie-Account-Token': BUYER },
    }));
    expect(fetch.mock.calls[3]?.[1]?.headers).toEqual({ Accept: 'application/json', Authorization: 'Bearer public-key' });
    expect(JSON.stringify(signedIn.account)).not.toContain(BUYER);
    await expect(anotherRequest.account.listOrders()).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('gets purchased download links through the buyer order session', async () => {
    const url = 'https://files.example.com/purchased-guide.pdf';
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(credentials())
      .mockResolvedValueOnce(json({ data: { items: [{ download_urls: [url] }] } }));
    const { account } = sdk(fetch);
    await account.exchange(AUTH_EXCHANGE);

    const order = await account.getOrder('order123');

    expect(order?.items[0]?.download_urls).toEqual([url]);
    expect(fetch).toHaveBeenNthCalledWith(2, `${BASE}/account/orders/order123`, expect.objectContaining({
      cache: 'no-store',
      headers: expect.objectContaining({ 'X-CartGenie-Account-Token': BUYER }),
    }));
  });

  it('revokes an issued credential after its short expiration', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(credentials(1))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const { account } = sdk(fetch);
    await account.exchange(AUTH_EXCHANGE);
    vi.advanceTimersByTime(1001);

    await expect(account.listOrders()).rejects.toMatchObject({ status: 401 });
    await account.logout();

    expect(account.hasSession).toBe(false);
    expect(fetch).toHaveBeenNthCalledWith(2, `${BASE}/account/session`, expect.objectContaining({
      method: 'DELETE',
      headers: expect.objectContaining({ 'X-CartGenie-Account-Token': BUYER }),
    }));
  });

  it('discards a private response that arrives after logout', async () => {
    let deliverOrder!: (response: Response) => void;
    const delayedOrder = new Promise<Response>(resolve => { deliverOrder = resolve; });
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(credentials())
      .mockReturnValueOnce(delayedOrder)
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const { account } = sdk(fetch);
    await account.exchange(AUTH_EXCHANGE);

    const request = account.getOrder('orderRef');
    await account.logout();
    deliverOrder(json({ data: { ref: 'orderRef' } }));

    await expect(request).rejects.toMatchObject({ status: 401 });
  });

  it('blocks reads under an old buyer while a different code is being exchanged', async () => {
    let finishExchange!: (response: Response) => void;
    const delayedExchange = new Promise<Response>(resolve => { finishExchange = resolve; });
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(credentials())
      .mockReturnValueOnce(delayedExchange);
    const { account } = sdk(fetch);
    await account.exchange(AUTH_EXCHANGE);

    const switching = account.exchange({ ...AUTH_EXCHANGE, code: 'another-buyer' });
    await expect(account.listOrders()).rejects.toMatchObject({ status: 401 });
    finishExchange(json({ token: 'second-buyer-token', expires_in: 60 }));
    await switching;
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('resolves a reorder through the account before using the standard cart', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(credentials())
      .mockResolvedValueOnce(json({ product_variant_id: 349, quantity: 3 }))
      .mockResolvedValueOnce(json({ data: { guid: 'newCart', items: [] } }));
    const { account } = sdk(fetch);
    await account.exchange(AUTH_EXCHANGE);
    await expect(account.reorder('orderRef', 'itemRef')).resolves.toMatchObject({ guid: 'newCart' });

    expect(fetch.mock.calls[1]?.[0]).toBe(`${BASE}/account/orders/orderRef/items/itemRef/reorder`);
    expect(fetch.mock.calls[2]?.[0]).toBe(`${BASE}/cart/item?checkout=1`);
    expect(JSON.parse(fetch.mock.calls[2]?.[1]?.body as string)).toEqual({ product_variant_id: 349, quantity: 3 });
    expect(fetch.mock.calls[2]?.[1]?.headers).not.toHaveProperty('X-CartGenie-Account-Token');
  });

  it('retries the exact reviewed schedule and exposes a changed preview to the caller', async () => {
    const input = { action: 'skip_next', include_related: true } as const;
    const dates = {
      subscription_ref: 'subscription',
      previous_renewal_at: '2026-12-12T10:00:00.000000Z',
      target_renewal_at: '2027-01-12T10:00:00.000000Z',
    };
    const preview: AccountRenewalPreview = { ...input, renewal_date: null, store_timezone: 'UTC', items: [{ ...dates, name: 'Coffee' }] };
    const result = { ...preview, items: [{ ...preview.items[0], status: 'succeeded', error_code: null, message: null }] };
    const updated = { ...preview, items: [{ ...dates, name: 'Coffee', target_renewal_at: '2027-02-12T10:00:00.000000Z' }] };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(credentials())
      .mockResolvedValueOnce(json({ data: preview }))
      .mockRejectedValueOnce(new TypeError('Connection dropped'))
      .mockResolvedValueOnce(json({ data: result }))
      .mockResolvedValueOnce(json({ code: 'renewal_quote_changed', data: updated }, 409));
    const { account } = sdk(fetch);
    await account.exchange(AUTH_EXCHANGE);
    const reviewed = await account.previewRenewal('subscription', input);
    await expect(account.confirmRenewal('subscription', reviewed)).rejects.toMatchObject({ status: 0 });
    await expect(account.confirmRenewal('subscription', reviewed)).resolves.toEqual(result);
    await expect(account.confirmRenewal('subscription', reviewed)).rejects.toMatchObject({
      status: 409, code: 'renewal_quote_changed', data: updated,
    });

    const path = `${BASE}/account/subscriptions/subscription/renewal`;
    expect(fetch.mock.calls.slice(1).map(([url, init]) => [url, init?.method, JSON.parse(init?.body as string)])).toEqual([
      [`${path}/preview`, 'POST', input],
      ...Array.from({ length: 3 }, () => [`${path}/confirm`, 'POST', { ...input, items: [dates] }]),
    ]);
  });
});

describe('browser authorization', () => {
  it('scrubs the callback before exchanges and proves the original PKCE challenge', async () => {
    const store = browser();
    const authorize = vi.fn(async (_input: AccountAuthorizationRequest) => `${CARTGENIE_ORIGIN}/account-auth#cg_account_request=opaque`);
    const exchange = vi.fn(async () => {});
    const auth = new AccountBrowserAuth({ storageKey: 'flow', authorizationOrigin: CARTGENIE_ORIGIN, authorize, exchange }, store.runtime);

    await auth.start();
    const start = authorize.mock.calls[0]?.[0];
    const verifier = JSON.parse(store.storage.get('flow') ?? '{}').verifier as string;
    const expected = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));

    expect(store.assign).toHaveBeenCalledWith(`${CARTGENIE_ORIGIN}/account-auth#cg_account_request=opaque`);
    expect(start?.code_challenge).toBe(Buffer.from(expected).toString('base64url'));
    store.setHref(`${SHOP}/account/orders#cg_account_state=${start?.state}&cg_account_code=code&section=orders`);
    const callback = captureAccountAuthorization(store.runtime);
    expect(store.runtime.location.href).toBe(`${SHOP}/account/orders#section=orders`);
    await expect(auth.complete(callback)).resolves.toBe('authenticated');

    expect(exchange).toHaveBeenCalledOnce();
    expect(exchange).toHaveBeenCalledWith({ code: 'code', code_verifier: verifier });
    expect(store.storage.size).toBe(0);
    await expect(auth.complete(callback)).resolves.toBe('invalid');
  });

  it('uses the canonical registered callback and the order reference only', async () => {
    const store = browser(`${SHOP}/account/order/?source=message&id=Ord123`);
    const authorize = vi.fn(async (_input: AccountAuthorizationRequest) => `${CARTGENIE_ORIGIN}/account-auth`);
    const exchange = vi.fn(async () => {});
    const auth = new AccountBrowserAuth({ storageKey: 'flow', authorizationOrigin: CARTGENIE_ORIGIN, authorize, exchange }, store.runtime);

    await auth.start();
    const input = authorize.mock.calls[0]?.[0];
    expect(input?.return_to).toBe(`${SHOP}/account/order?id=Ord123`);
    store.setHref(`${SHOP}/account/order?id=Ord123#cg_account_state=${input?.state}&cg_account_code=one`);
    await expect(auth.complete(captureAccountAuthorization(store.runtime))).resolves.toBe('authenticated');
    expect(exchange).toHaveBeenCalledOnce();
  });

  it('rejects unrelated origins, unsolicited codes and a successful callback on a different page', async () => {
    const store = browser();
    const authorize = vi.fn(async (_input: AccountAuthorizationRequest) => 'https://unrelated.example.org/receiver');
    const exchange = vi.fn(async () => {});
    const auth = new AccountBrowserAuth({ storageKey: 'flow', authorizationOrigin: CARTGENIE_ORIGIN, authorize, exchange }, store.runtime);

    await expect(auth.start('https://unrelated.example.org/return')).rejects.toThrow('return URL');
    await expect(auth.start()).rejects.toThrow('API host');
    expect(store.assign).not.toHaveBeenCalled();
    await expect(auth.complete({ state: 'unmatched', code: 'code', error: null })).resolves.toBe('invalid');

    authorize.mockResolvedValueOnce(`${CARTGENIE_ORIGIN}/account-auth`);
    await auth.start();
    const state = authorize.mock.calls[authorize.mock.calls.length - 1]?.[0].state;
    store.setHref(`${SHOP}/account/login#cg_account_state=${state}&cg_account_code=code`);

    await expect(auth.complete(captureAccountAuthorization(store.runtime))).resolves.toBe('invalid');
    expect(exchange).not.toHaveBeenCalled();
  });
});
