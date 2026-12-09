import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CartGenie,
  CartGenieError,
  CartGenieNetworkError,
  CartGenieProtocolError,
  defaultStorage,
  parseCheckoutReturn,
  payWithWallet,
  probeWalletSupport,
  type CartStorage,
  type Ga4Purchase,
  type PaymentOption,
  type PlaceOrderInput,
  type PlaceOrderResult,
  type StripeWalletClient,
} from '../src/index';

function memoryStorage(): CartStorage {
  let value: string | null = null;

  return {
    get: () => value,
    set: (guid) => {
      value = guid;
    },
    clear: () => {
      value = null;
    },
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

const BASE = 'https://dash.example.com/api';

interface RecordedCall {
  method?: string;
  headers: Record<string, string>;
  body: string;
}

function call(mock: ReturnType<typeof vi.fn>, index: number): [string, RecordedCall] {
  const entry = mock.mock.calls[index];

  if (!entry) {
    throw new Error(`expected fetch call #${index} to have been made`);
  }

  return entry as [string, RecordedCall];
}

describe('CartGenie SDK', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let sdk: CartGenie;

  beforeEach(() => {
    fetchMock = vi.fn();
    sdk = new CartGenie({
      baseUrl: BASE,
      apiKey: 'pk_test',
      storage: memoryStorage(),
      fetch: fetchMock as unknown as typeof fetch,
    });
  });

  it('defaults to the production API host when baseUrl is omitted', async () => {
    const defaultFetch = vi.fn().mockResolvedValueOnce(jsonResponse({ data: [] }));
    const defaultSdk = new CartGenie({
      apiKey: 'pk_test',
      storage: memoryStorage(),
      fetch: defaultFetch as unknown as typeof fetch,
    });

    await defaultSdk.products.list();

    expect(call(defaultFetch, 0)[0]).toBe('https://dash.cartgenie.com/api/products');
  });

  it('sends auth headers and limit on product listing', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [], meta: { next_cursor: null } }));

    await sdk.products.list({ limit: 25 });

    const [url, init] = call(fetchMock, 0);
    expect(url).toBe(`${BASE}/products?limit=25`);
    expect(init.headers.Authorization).toBe('Bearer pk_test');
    expect(init.headers.Accept).toBe('application/json');
  });

  it('converts variant measurements from integer hundredths to decimals', async () => {
    const variant = {
      id: 11,
      slug: 'red-l',
      height: 2050,
      length: 1000,
      width: null,
      weight: 12345,
    };
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ data: { id: 1, name: 'T-Shirt', slug: 't-shirt', options: [], variants: [variant] } }),
    );

    const product = await sdk.products.get('t-shirt');

    expect(product.variants[0]!.height).toBe(20.5);
    expect(product.variants[0]!.length).toBe(10);
    expect(product.variants[0]!.width).toBeNull();
    expect(product.variants[0]!.weight).toBe(123.45);
  });

  it('converts variant measurements on the catalog listing', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        data: [
          { id: 1, name: 'T-Shirt', slug: 't-shirt', options: [], variants: [{ id: 11, slug: 'red-l', weight: 50 }] },
        ],
        meta: { next_cursor: null },
      }),
    );

    const page = await sdk.products.list();

    expect(page.data[0]!.variants[0]!.weight).toBe(0.5);
  });

  it('passes search, category, sort, budget, and cart with a catalog cursor', async () => {
    const categories = [{ slug: 'drinkware', name: 'Drinkware' }];
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        data: [{
          id: 1,
          name: 'Ceramic Mug',
          slug: 'ceramic-mug',
          url: null,
          categories,
          image_url: 'https://example.com/blue-mug.jpg',
          options: [{ name: 'Color', slug: 'color', values: [{ value: 'Blue', slug: 'blue' }] }],
          variants: [{ id: 11, slug: 'blue', is_default: true, selected_options: { color: 'blue' } }],
        }],
      }),
    );

    const page = await sdk.products.list({
      limit: 10,
      cursor: 'next',
      q: 'ceramic mug',
      category: 'drinkware',
      sort: 'price_asc',
      maxPrice: 0,
      cart: 'CART1',
    });

    const url = new URL(call(fetchMock, 0)[0]);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: '10', cursor: 'next', q: 'ceramic mug', category: 'drinkware', sort: 'price_asc', max_price: '0', cart: 'CART1',
    });
    expect(page.data[0]!.url).toBeNull();
    expect(page.data[0]!.categories).toEqual(categories);
    expect(page.data[0]!.image_url).toBe('https://example.com/blue-mug.jpg');
    expect(page.data[0]!.options[0]!.values[0]!.slug).toBe('blue');
    expect(page.data[0]!.variants[0]!.selected_options).toEqual({ color: 'blue' });
  });

  it('joins slugs for slug-based product fetches', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [] }));

    await sdk.products.bySlugs(['t-shirt', 'mug']);

    expect(call(fetchMock, 0)[0]).toBe(`${BASE}/products?slugs=t-shirt%2Cmug`);
  });

  it('keeps cart pricing and cancellation on slug and detail reads', async () => {
    const product = { id: 1, name: 'Mug', slug: 'mug', variants: [] };
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: [product] }))
      .mockResolvedValueOnce(jsonResponse({ data: product }));

    const options = { cart: 'CART1', signal: new AbortController().signal };
    await sdk.products.bySlugs(['mug'], options);
    await sdk.products.get('mug', options);

    const init = expect.objectContaining({ signal: options.signal });
    expect(fetchMock).toHaveBeenNthCalledWith(1, `${BASE}/products?slugs=mug&cart=CART1`, init);
    expect(fetchMock).toHaveBeenNthCalledWith(2, `${BASE}/product/mug?cart=CART1`, init);
  });

  it('honors cancellation on an empty slug lookup without a request', async () => {
    const controller = new AbortController();
    controller.abort();

    const result = sdk.products.bySlugs([], { signal: controller.signal });

    await expect(result).rejects.toBeInstanceOf(CartGenieNetworkError);
    await expect(result).rejects.toHaveProperty('cause', controller.signal.reason);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns an empty slug lookup without requesting the full catalog', async () => {
    await expect(sdk.products.bySlugs([])).resolves.toEqual({ data: [] });
    await expect(sdk.products.bySlugs(['', ' '])).resolves.toEqual({ data: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates a cart on first addItem, persists the guid, and reuses it', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201));

    await sdk.cart.addItem({ product_variant_id: 11, quantity: 1 });
    await sdk.cart.addItem({ product_variant_id: 12 });

    expect(call(fetchMock, 0)[0]).toBe(`${BASE}/cart/item?checkout=1`);
    expect(call(fetchMock, 1)[0]).toBe(`${BASE}/cart/CART1/item?checkout=1`);
    expect(sdk.cart.guid).toBe('CART1');
  });

  it('serializes concurrent first adds so only one cart is created', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201));

    await Promise.all([
      sdk.cart.addItem({ product_variant_id: 11 }),
      sdk.cart.addItem({ product_variant_id: 12 }),
    ]);

    expect(call(fetchMock, 0)[0]).toBe(`${BASE}/cart/item?checkout=1`);
    expect(call(fetchMock, 1)[0]).toBe(`${BASE}/cart/CART1/item?checkout=1`);
    expect(sdk.cart.guid).toBe('CART1');
  });

  it('sends the batch items form through addItems', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201));

    await sdk.cart.addItems([{ product_variant_id: 11 }, { product_variant_id: 12, quantity: 2 }]);

    expect(call(fetchMock, 0)[0]).toBe(`${BASE}/cart/item?checkout=1`);
    expect(JSON.parse(call(fetchMock, 0)[1].body)).toEqual({
      items: [{ product_variant_id: 11, quantity: 1 }, { product_variant_id: 12, quantity: 2 }],
    });
  });

  it('sends quantity 1 when addItem is called without one', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201));

    await sdk.cart.addItem({ product_variant_id: 11 });

    expect(JSON.parse(call(fetchMock, 0)[1].body)).toEqual({ product_variant_id: 11, quantity: 1 });
  });

  it('appends checkout=1 to cart mutations', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }))
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }));

    await sdk.cart.addItem({ product_variant_id: 11 });
    await sdk.cart.updateItem(5, 3);
    await sdk.cart.removeItem(5);

    expect(call(fetchMock, 1)[0]).toBe(`${BASE}/cart/CART1/item/5?checkout=1`);
    expect(call(fetchMock, 1)[1].method).toBe('PUT');
    expect(JSON.parse(call(fetchMock, 1)[1].body)).toEqual({ quantity: 3 });
    expect(call(fetchMock, 2)[1].method).toBe('DELETE');
  });

  it('throws before cart-dependent calls when no cart exists', async () => {
    await expect(sdk.cart.get()).rejects.toThrow('No cart yet');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes the place-order body through and returns the top-level order_name', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ payment: { state: 'success' }, order_name: '#1001' }));

    await sdk.cart.addItem({ product_variant_id: 11 });
    const result = await sdk.checkout.placeOrder({
      customer_email: 'jane@example.com',
      payment_method: 'dummy',
      card: { number: '4242424242424242', expiry_month: 6, expiry_year: 2030, cvv: '123' },
      billing_address: { full_name: 'Jane Doe', country: 'us', zip: '94105', confirmed: true },
    });

    expect(call(fetchMock, 1)[0]).toBe(`${BASE}/cart/CART1/checkout`);
    const sent = JSON.parse(call(fetchMock, 1)[1].body);
    expect(sent.card.number).toBe('4242424242424242');
    expect(sent.billing_address.confirmed).toBe(true);
    expect(result.payment?.state).toBe('success');
    expect(result.order_name).toBe('#1001');
  });

  it('maps 422 dotted errors into nested field errors', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            message: 'The Card Number field is required.',
            errors: {
              'card.number': ['The Card Number field is required.'],
              'billing_address.region': ['Required.'],
            },
          },
          422,
        ),
      );

    await sdk.cart.addItem({ product_variant_id: 11 });

    try {
      await sdk.checkout.placeOrder({ customer_email: 'x@example.com', payment_method: 'dummy' });
      expect.unreachable('placeOrder should have thrown');
    } catch (error) {
      const e = error as CartGenieError;
      expect(e).toBeInstanceOf(CartGenieError);
      expect(e.status).toBe(422);
      expect(e.isValidationError).toBe(true);
      expect(e.fieldErrors()).toEqual({
        card: { number: ['The Card Number field is required.'] },
        billing_address: { region: ['Required.'] },
      });
    }
  });

  it('exposes Retry-After on rate-limited requests', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'Too Many Requests' }, 429, { 'Retry-After': '30' }));

    try {
      await sdk.products.list();
      expect.unreachable('list should have thrown');
    } catch (error) {
      const e = error as CartGenieError;
      expect(e.isRateLimited).toBe(true);
      expect(e.retryAfterSeconds).toBe(30);
    }
  });

  it('throws a protocol error when a 2xx body is not JSON', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 200 }));

    await expect(sdk.products.list()).rejects.toBeInstanceOf(CartGenieProtocolError);
  });

  it('wraps transport failures in a network error with the cause attached', async () => {
    const boom = new TypeError('fetch failed');
    fetchMock.mockRejectedValueOnce(boom);

    try {
      await sdk.products.list();
      expect.unreachable('list should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(CartGenieNetworkError);
      expect((error as CartGenieNetworkError).cause).toBe(boom);
    }
  });

  it('fetches shipping methods with encoded segments and typed results', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: 7, label: 'Standard', cost_total_formatted: '$5.00' }] }));

    await sdk.cart.addItem({ product_variant_id: 11 });
    const methods = await sdk.checkout.shippingMethods('us ca', '94105');

    expect(call(fetchMock, 1)[0]).toBe(`${BASE}/cart/CART1/shipping-methods/us%20ca/94105?checkout=1`);
    expect(methods[0]?.id).toBe(7);
    expect(methods[0]?.label).toBe('Standard');
  });

  it('fetches an order by id', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { id: 42, name: '#1001' } }));

    const order = await sdk.orders.get(42);

    expect(call(fetchMock, 0)[0]).toBe(`${BASE}/order/42`);
    expect(order).toEqual({ id: 42, name: '#1001' });
  });

  it('runs the checkout steps against the persisted cart', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }))
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }))
      .mockResolvedValueOnce(jsonResponse({ data: [{ type: 'dummy', payload: { 'card.number': ['required'] }, data: [] }] }));

    await sdk.cart.addItem({ product_variant_id: 11 });
    await sdk.checkout.setEmail('jane@example.com', 'Jane');
    await sdk.checkout.setAddress({ country: 'us', city: 'SF', postal_code: '94105' });
    const methods = await sdk.checkout.paymentMethods();

    expect(call(fetchMock, 1)[0]).toBe(`${BASE}/cart/CART1/email?checkout=1`);
    expect(call(fetchMock, 2)[0]).toBe(`${BASE}/cart/CART1/address?checkout=1`);
    expect(JSON.parse(call(fetchMock, 2)[1].body)).toEqual({ country: 'us', city: 'SF', postal_code: '94105' });
    expect(call(fetchMock, 3)[0]).toBe(`${BASE}/cart/CART1/payment-methods`);
    expect(methods[0]?.payload).toEqual({ 'card.number': ['required'] });
  });
});

describe('protocol guards', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let sdk: CartGenie;

  beforeEach(() => {
    fetchMock = vi.fn();
    sdk = new CartGenie({
      baseUrl: BASE,
      apiKey: 'pk_test',
      storage: memoryStorage(),
      fetch: fetchMock as unknown as typeof fetch,
    });
  });

  it('rejects a 2xx response without the data envelope', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ message: 'ok but wrong shape' }));

    await sdk.cart.addItem({ product_variant_id: 11 });

    await expect(sdk.cart.get()).rejects.toBeInstanceOf(CartGenieProtocolError);
  });

  it('rejects a cart response whose data has no guid', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { items: [] } }, 201));

    await expect(sdk.cart.addItem({ product_variant_id: 11 })).rejects.toBeInstanceOf(CartGenieProtocolError);
  });

  it('rejects a non-paginated products response', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ something: 'else' }));

    await expect(sdk.products.list()).rejects.toBeInstanceOf(CartGenieProtocolError);
  });
});

describe('checkout safety', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let sdk: CartGenie;

  beforeEach(() => {
    fetchMock = vi.fn();
    sdk = new CartGenie({
      baseUrl: BASE,
      apiKey: 'pk_test',
      storage: memoryStorage(),
      fetch: fetchMock as unknown as typeof fetch,
    });
  });

  it('rejects a second placeOrder while the first is in flight, then allows a deliberate retry', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201));
    await sdk.cart.addItem({ product_variant_id: 11 });

    let release!: (value: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => (release = resolve)));

    const first = sdk.checkout.placeOrder({ customer_email: 'x@example.com', payment_method: 'dummy' });

    await expect(
      sdk.checkout.placeOrder({ customer_email: 'x@example.com', payment_method: 'dummy' }),
    ).rejects.toThrow('already in flight');

    release(jsonResponse({ payment: { state: 'error', message: 'declined' } }));
    await first;

    fetchMock.mockResolvedValueOnce(jsonResponse({ payment: { state: 'error', message: 'declined' } }));
    await expect(
      sdk.checkout.placeOrder({ customer_email: 'x@example.com', payment_method: 'dummy' }),
    ).resolves.toBeTruthy();
  });

  it('sends the Idempotency-Key header when provided', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ payment: { state: 'error' } }));

    await sdk.cart.addItem({ product_variant_id: 11 });
    await sdk.checkout.placeOrder(
      { customer_email: 'x@example.com', payment_method: 'dummy' },
      { idempotencyKey: 'attempt-1' },
    );

    expect(call(fetchMock, 1)[1].headers['Idempotency-Key']).toBe('attempt-1');
  });

  it('clears the stored cart guid after a successful checkout and keeps it after a failed one', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ payment: { state: 'error' } }))
      .mockResolvedValueOnce(jsonResponse({ payment: { state: 'success' }, order_name: '#1001' }));

    await sdk.cart.addItem({ product_variant_id: 11 });

    await sdk.checkout.placeOrder({ customer_email: 'x@example.com', payment_method: 'dummy' });
    expect(sdk.cart.guid).toBe('CART1');

    await sdk.checkout.placeOrder({ customer_email: 'x@example.com', payment_method: 'dummy' });
    expect(sdk.cart.guid).toBeNull();
  });
});

describe('purchase tracking', () => {
  const cart = { guid: 'CART1', items: [] };
  const settings = {
    data: { purchase_tracking: { meta: true, ga4: true }, ga4_measurement_id: 'G-PURCHASE', meta_pixel_id: '123456789' },
  };
  const landing = 'https://store.example.com/product?fbclid=first-click&other=private#section';
  const checkoutPage = 'https://store.example.com/checkout?coupon=VALUE';
  let page: { location: { href: string }; crypto: typeof webcrypto; gtag?: ReturnType<typeof vi.fn> };
  let cookies: { cookie: string };
  let persisted: Map<string, string>;

  beforeEach(() => {
    persisted = new Map();
    page = { location: { href: landing }, crypto: webcrypto };
    cookies = { cookie: '' };
    vi.stubGlobal('window', Object.assign(page, { localStorage: {
      get length() { return persisted.size; },
      key: (index: number) => Array.from(persisted.keys())[index] ?? null,
      getItem: (key: string) => persisted.get(key) ?? null,
      setItem: (key: string, value: string) => persisted.set(key, value),
      removeItem: (key: string) => persisted.delete(key),
    } }));
    vi.stubGlobal('document', cookies);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function storefront(fetchMock: ReturnType<typeof vi.fn>, storage = memoryStorage(), apiKey = 'pk_test', baseUrl = BASE) {
    return new CartGenie({
      baseUrl,
      apiKey,
      storage,
      fetch: fetchMock as unknown as typeof fetch,
      purchaseTracking: true,
    });
  }

  it('keeps browser capture and tracking calls disabled until the storefront supplies consent', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ data: cart }, 201));
    const sdk = storefront(fetchMock);

    await sdk.cart.addItem({ product_variant_id: 11 });
    await sdk.purchaseTracking?.sync();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(persisted.size).toBe(0);
  });

  it('skips the tracking endpoint when the store settings contain no purchase integrations', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: { ga4_measurement_id: 'G-PURCHASE' } }))
      .mockResolvedValueOnce(jsonResponse({ data: cart }, 201))
      .mockResolvedValueOnce(jsonResponse({ data: cart, payment: { state: 'success' } }));
    const sdk = storefront(fetchMock);

    await sdk.purchaseTracking?.setConsent({ meta: true, ga4: true });
    await sdk.cart.addItem({ product_variant_id: 11 });
    await sdk.checkout.placeOrder({ customer_email: 'user@example.com', payment_method: 'dummy' });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${BASE}/settings`, `${BASE}/cart/item?checkout=1`, `${BASE}/cart/CART1/checkout`,
    ]);
    expect(persisted.size).toBe(0);
  });

  it('carries the first Meta click across navigation and saves permitted matching data before payment', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: cart }, 201))
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse({ data: cart, payment: { state: 'success' } }));
    const landingFetch = vi.fn().mockResolvedValueOnce(jsonResponse(settings));
    await storefront(landingFetch).purchaseTracking?.setConsent({ meta: true });
    expect(call(landingFetch, 0)[0]).toBe(`${BASE}/settings`);
    expect(landingFetch).toHaveBeenCalledTimes(1);

    const stored = JSON.parse(Array.from(persisted.values())[0]!);
    page.location.href = checkoutPage;
    cookies.cookie = '_fbc=fb.1.1700000000000.different-click; _fbp=fb.1.1700000000000.456';
    page.gtag = vi.fn((_command, _target, field, complete) => complete(field === 'client_id' ? '123.456' : 1700000000));

    const sdk = storefront(fetchMock);
    await sdk.purchaseTracking?.setConsent({ meta: true, ga4: true });
    await sdk.cart.addItem({ product_variant_id: 11 });
    await sdk.checkout.placeOrder({ customer_email: 'user@example.com', payment_method: 'dummy' });

    const [url, request] = call(fetchMock, 2);
    expect(url).toBe(`${BASE}/cart/CART1/purchase-tracking`);
    expect(request.headers.Authorization).toBe('Bearer pk_test');
    expect(JSON.parse(request.body)).toEqual({
      source_url: 'https://store.example.com/checkout',
      meta: { allowed: true, fbclid: 'first-click', clicked_at: stored.clicked_at, fbp: 'fb.1.1700000000000.456' },
      ga4: { allowed: true, client_id: '123.456', session_id: 1700000000 },
    });
    expect(page.gtag).toHaveBeenCalledWith('get', 'G-PURCHASE', 'client_id', expect.any(Function));
    expect(call(fetchMock, 3)[0]).toBe(`${BASE}/cart/CART1/checkout`);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('withdraws only the selected category and never restores a stored click from another store', async () => {
    await storefront(vi.fn().mockResolvedValueOnce(jsonResponse(settings))).purchaseTracking?.setConsent({ meta: true });
    page.location.href = checkoutPage;
    cookies.cookie = '_ga=GA1.1.123.456';

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const storage = memoryStorage();
    storage.set('CART1');
    const sdk = storefront(fetchMock, storage, 'pk_other');

    await sdk.purchaseTracking?.setConsent({ meta: true, ga4: true });
    await sdk.purchaseTracking?.setConsent({ meta: false });

    expect(JSON.parse(call(fetchMock, 1)[1].body).meta).toEqual({ allowed: true });
    expect(JSON.parse(call(fetchMock, 2)[1].body)).toMatchObject({
      meta: { allowed: false },
      ga4: { allowed: true, client_id: '123.456' },
    });
  });

  it('retains the landing click when the cart is created while store settings are loading', async () => {
    const storage = memoryStorage();
    let finishSettings!: (reply: Response) => void;
    let signalSettings!: () => void;
    const settingsStarted = new Promise<void>((resolve) => { signalSettings = resolve; });
    const pendingSettings = new Promise<Response>((resolve) => { finishSettings = resolve; });
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => { signalSettings(); return pendingSettings; })
      .mockResolvedValueOnce(jsonResponse({ data: cart }, 201))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const sdk = storefront(fetchMock, storage);
    const consent = sdk.purchaseTracking?.setConsent({ meta: true });
    await settingsStarted;

    page.location.href = checkoutPage;
    await sdk.cart.addItem({ product_variant_id: 11 });
    finishSettings(jsonResponse(settings));
    await Promise.all([consent, sdk.purchaseTracking?.sync()]);

    expect(JSON.parse(call(fetchMock, 2)[1].body).meta).toMatchObject({ allowed: true, fbclid: 'first-click' });
  });

  it('keeps checkout working when a tracking request hangs', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(jsonResponse({ data: cart }, 201))
      .mockImplementationOnce(() => new Promise<Response>(() => {}))
      .mockResolvedValueOnce(jsonResponse({ data: cart, payment: { state: 'success' } }));
    const sdk = storefront(fetchMock);
    await sdk.purchaseTracking?.setConsent({ meta: true });
    await sdk.cart.addItem({ product_variant_id: 11 });

    const order = sdk.checkout.placeOrder(
      { customer_email: 'user@example.com', payment_method: 'dummy' },
      { idempotencyKey: 'checkout-key' },
    );
    await vi.advanceTimersByTimeAsync(1000);

    await expect(order).resolves.toMatchObject({ payment: { state: 'success' } });
    expect(call(fetchMock, 3)[1].headers['Idempotency-Key']).toBe('checkout-key');
    expect(sdk.cart.guid).toBeNull();
  });

  it('sends checkout denials even when the configured destination is unavailable and the PATCH fails', async () => {
    const storage = memoryStorage();
    storage.set('CART1');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: { purchase_tracking: { meta: false, ga4: true }, ga4_measurement_id: 'G-PURCHASE' } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse({ message: 'Please retry' }, 503))
      .mockResolvedValueOnce(jsonResponse({ message: 'Please retry' }, 503))
      .mockResolvedValueOnce(jsonResponse({ payment: { state: 'success' } }));
    const sdk = storefront(fetchMock, storage);
    await sdk.purchaseTracking?.setConsent({ ga4: true });
    await sdk.purchaseTracking?.setConsent({ meta: false });

    await sdk.checkout.placeOrder({
      customer_email: 'user@example.com', payment_method: 'dummy', purchase_tracking_denials: ['ga4', 'meta'],
    });

    expect(JSON.parse(call(fetchMock, 2)[1].body).meta).toEqual({ allowed: false });
    expect(JSON.parse(call(fetchMock, 3)[1].body).meta).toEqual({ allowed: false });
    expect(call(fetchMock, 4)[0]).toBe(`${BASE}/cart/CART1/checkout`);
    expect(JSON.parse(call(fetchMock, 4)[1].body).purchase_tracking_denials).toEqual(['meta', 'ga4']);
  });

  it('forwards an explicit checkout denial with SDK purchase tracking disabled', async () => {
    const storage = memoryStorage();
    storage.set('CART1');
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ payment: { state: 'success' } }));
    const sdk = new CartGenie({ apiKey: 'token', baseUrl: BASE, fetch: fetchMock, storage });

    await sdk.checkout.placeOrder({
      customer_email: 'user@example.com', payment_method: 'offline', purchase_tracking_denials: ['meta'],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(call(fetchMock, 0)[1].body).purchase_tracking_denials).toEqual(['meta']);
  });

  it('allocates a fresh request deadline to the newest choice after a slow previous update', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    storage.set('CART1');
    let acknowledge!: (reply: Response) => void;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockImplementationOnce(() => new Promise<Response>(() => {}))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { acknowledge = resolve; }));
    const sdk = storefront(fetchMock, storage);
    const grant = sdk.purchaseTracking?.setConsent({ meta: true });
    await vi.advanceTimersByTimeAsync(50);
    const withdrawal = sdk.purchaseTracking?.setConsent({ meta: false });

    await vi.advanceTimersByTimeAsync(1200);
    await Promise.all([grant, withdrawal]);

    expect(JSON.parse(call(fetchMock, 2)[1].body)).toEqual({ meta: { allowed: false } });
    expect(fetchMock.mock.calls[2]?.[1]?.signal.aborted).toBe(false);
    acknowledge(new Response(null, { status: 204 }));
    await sdk.purchaseTracking?.sync();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not submit the checkout when the cart changes while tracking is syncing', async () => {
    const storage = memoryStorage();
    storage.set('CART1');
    let finishTracking!: (reply: Response) => void;
    let signalTracking!: () => void;
    const trackingStarted = new Promise<void>((resolve) => { signalTracking = resolve; });
    const pendingTracking = new Promise<Response>((resolve) => { finishTracking = resolve; });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(settings)).mockImplementationOnce(() => {
      signalTracking();
      return pendingTracking;
    });
    const sdk = storefront(fetchMock, storage);
    const sync = sdk.purchaseTracking?.setConsent({ meta: true });
    await trackingStarted;

    const result = sdk.checkout.placeOrder({ customer_email: 'user@example.com', payment_method: 'dummy' });
    const assertion = expect(result).rejects.toThrow('The cart changed during checkout preparation');
    storage.set('CART2');
    finishTracking(new Response(null, { status: 204 }));

    await Promise.all([sync, assertion]);
    expect(sdk.cart.guid).toBe('CART2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps a replacement cart when the submitted cart succeeds', async () => {
    const storage = memoryStorage();
    storage.set('CART1');
    let finishCheckout!: (reply: Response) => void;
    let signalCheckout!: () => void;
    const checkoutStarted = new Promise<void>((resolve) => { signalCheckout = resolve; });
    const pendingCheckout = new Promise<Response>((resolve) => { finishCheckout = resolve; });
    const fetchMock = vi.fn().mockImplementationOnce(() => { signalCheckout(); return pendingCheckout; });
    const sdk = storefront(fetchMock, storage);
    const result = sdk.checkout.placeOrder({ customer_email: 'user@example.com', payment_method: 'dummy' });
    await checkoutStarted;

    storage.set('CART2');
    finishCheckout(jsonResponse({ payment: { state: 'success' } }));

    await expect(result).resolves.toMatchObject({ payment: { state: 'success' } });
    expect(sdk.cart.guid).toBe('CART2');
  });

  it('only pairs paid browser events and requires the actual matching GA4 client id', async () => {
    page.gtag = vi.fn((_command, _target, field, complete) => complete(field === 'client_id' ? '123.456' : 1700000000));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockImplementation(() => Promise.resolve(jsonResponse(settings)));
    const storage = memoryStorage();
    storage.set('CART1');
    const sdk = storefront(fetchMock, storage);
    await sdk.purchaseTracking?.setConsent({ meta: true, ga4: true });

    const purchase: Ga4Purchase = {
      transaction_id: 'CART1', currency: 'USD', value: 25, shipping: 3, tax: 2,
      items: [{ item_id: 'V2', item_group_id: 'P1', item_name: 'T-shirt', price: 25, quantity: 1 }],
    };
    const tracking = {
      event_id: 'CART1', meta: false, meta_event_id: 'META1', meta_pixel_id: '123456789',
      ga4: createHash('sha256').update('123.456').digest('hex'), ga4_measurement_id: 'G-PURCHASE', ga4_purchase: purchase,
    };
    const order = (paid: boolean) => ({ analytics: { purchase_tracking: { paid, ...tracking } } });

    await expect(sdk.purchaseTracking?.browserEventIds(order(false))).resolves.toEqual({});
    await expect(sdk.purchaseTracking?.browserEventIds(order(true))).resolves.toEqual({
      metaEventId: 'META1', metaPixelId: '123456789', ga4TransactionId: 'CART1', ga4MeasurementId: 'G-PURCHASE', ga4Purchase: purchase,
    });
    page.gtag = vi.fn((_command, _target, _field, complete) => complete('999.456'));
    await expect(sdk.purchaseTracking?.browserEventIds(order(true))).resolves.toEqual({ metaEventId: 'META1', metaPixelId: '123456789' });
  });

  it('skips the paired GA4 event when the checkout destination differs from the configured browser stream', async () => {
    page.gtag = vi.fn((_command, _target, field, complete) => complete(field === 'client_id' ? '123.456' : 1700000000));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse(settings));
    const storage = memoryStorage();
    storage.set('CART1');
    const sdk = storefront(fetchMock, storage);
    await sdk.purchaseTracking?.setConsent({ meta: true, ga4: true });
    page.gtag.mockClear();

    const result = { analytics: { purchase_tracking: {
      paid: true, event_id: 'CART1', meta: false, meta_event_id: 'META1', meta_pixel_id: '123456789',
      ga4: createHash('sha256').update('123.456').digest('hex'), ga4_measurement_id: 'G-OTHER',
    } } };

    await expect(sdk.purchaseTracking?.browserEventIds(result)).resolves.toEqual({ metaEventId: 'META1', metaPixelId: '123456789' });
    expect(page.gtag).not.toHaveBeenCalled();
  });

  it('preserves paid tracking from the order envelope and pairs browser events using that receipt', async () => {
    page.location.href = checkoutPage;
    page.gtag = vi.fn((_command, _target, _field, complete) => complete('123.456'));
    const analytics = { purchase_tracking: {
      paid: true, event_id: 'CART1', meta: false, meta_event_id: 'META1', meta_pixel_id: '123456789',
      ga4: createHash('sha256').update('123.456').digest('hex'), ga4_measurement_id: 'G-PURCHASE',
    } };
    const existingAnalytics = {
      legacy_total: 40,
      source: 'order',
      purchase_tracking: { paid: false, event_id: 'LEGACY' },
    };
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      data: { name: '#1001', analytics: existingAnalytics },
      analytics: { ...analytics, source: 'envelope', provider_status: 'paired' },
    })).mockResolvedValueOnce(jsonResponse(settings));
    const sdk = storefront(fetchMock);
    await sdk.purchaseTracking?.setConsent({ meta: true, ga4: true });

    const receipt = await sdk.orders.get('CART1');

    expect(receipt.analytics).toEqual({ ...existingAnalytics, ...analytics, provider_status: 'paired' });
    expect(receipt.name).toBe('#1001');
    expect(call(fetchMock, 0)[0]).toBe(`${BASE}/order/CART1`);
    await expect(sdk.purchaseTracking?.browserEventIds(receipt)).resolves.toEqual({
      metaEventId: 'META1', metaPixelId: '123456789', ga4TransactionId: 'CART1', ga4MeasurementId: 'G-PURCHASE',
    });
    expect(call(fetchMock, 1)[0]).toBe(`${BASE}/settings`);
  });

  it.each([undefined, 'CART1'])('skips Meta pairing without a separate event ID (%s)', async (metaEventId) => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(settings));
    const sdk = storefront(fetchMock);
    await sdk.purchaseTracking?.setConsent({ meta: true });

    const result = { analytics: { purchase_tracking: {
      paid: true, event_id: 'CART1', meta: true, meta_event_id: metaEventId, meta_pixel_id: '123456789',
    } } };

    await expect(sdk.purchaseTracking?.browserEventIds(result)).resolves.toEqual({});
  });

  it.each([
    ['a removed Pixel', () => jsonResponse({ data: { meta_pixel_id: null } })],
    ['a different Pixel', () => jsonResponse({ data: { ...settings.data, meta_pixel_id: '987654321' } })],
    ['an inactive integration', () => jsonResponse({ data: { ...settings.data, purchase_tracking: { meta: false, ga4: true } } })],
    ['an unavailable settings endpoint', () => new Response(null, { status: 503 })],
  ] as const)('skips the receipt Pixel after checking current settings with %s', async (_scenario, refreshSettings) => {
    page.gtag = vi.fn((_command, _target, _field, complete) => complete('123.456'));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(refreshSettings());
    const sdk = storefront(fetchMock);
    await sdk.purchaseTracking?.setConsent({ meta: true, ga4: true });

    const receipt = { analytics: { purchase_tracking: {
      paid: true, event_id: 'CART1', meta: false, meta_event_id: 'META1', meta_pixel_id: '123456789',
      ga4: createHash('sha256').update('123.456').digest('hex'), ga4_measurement_id: 'G-PURCHASE',
    } } };

    await expect(sdk.purchaseTracking?.browserEventIds(receipt)).resolves.toEqual({
      ga4TransactionId: 'CART1', ga4MeasurementId: 'G-PURCHASE',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not pair a cartless paid receipt with a different current GA4 stream', async () => {
    page.location.href = checkoutPage;
    page.gtag = vi.fn((_command, _target, _field, complete) => complete('123.456'));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: { name: '#1001' }, analytics: { purchase_tracking: {
        paid: true, event_id: 'CART1', ga4_measurement_id: 'G-PREVIOUS',
        ga4: createHash('sha256').update('123.456').digest('hex'),
      } } }))
      .mockResolvedValueOnce(jsonResponse(settings));
    const sdk = storefront(fetchMock);
    await sdk.purchaseTracking?.setConsent({ ga4: true });
    const receipt = await sdk.orders.get('CART1');

    await expect(sdk.purchaseTracking?.browserEventIds(receipt)).resolves.toEqual({});
    expect(call(fetchMock, 1)[0]).toBe(`${BASE}/settings`);
    expect(page.gtag).not.toHaveBeenCalled();
  });

  it('withdraws consent for multiple unpaid offline purchases across a reload and retries only unacknowledged providers', async () => {
    vi.useFakeTimers();
    let created = 0;
    const revocations: Array<{ guid: string; body: unknown }> = [];
    let failSecondMeta = true;
    const fetchMock = vi.fn(async (url: string, request: RecordedCall) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/settings')) {
        return jsonResponse(settings);
      }
      if (path.endsWith('/cart/item')) {
        return jsonResponse({ data: { guid: `CART${++created}`, items: [] } }, 201);
      }
      const guid = path.split('/').slice(-2)[0]!;
      if (path.endsWith('/checkout')) {
        return jsonResponse({
          payment: { state: 'success' },
          analytics: { purchase_tracking: {
            paid: false, event_id: guid,
            revocable: guid === 'CART1' ? { meta: true, ga4: true } : { meta: true },
          } },
        });
      }
      const body = JSON.parse(request.body);
      if (!('source_url' in body)) {
        revocations.push({ guid, body });
        if (guid === 'CART2' && failSecondMeta) {
          failSecondMeta = false;
          return jsonResponse({ message: 'Please retry' }, 503);
        }
      }
      return new Response(null, { status: 204 });
    });
    const sdk = storefront(fetchMock);
    const offline = { customer_email: 'user@example.com', payment_method: 'offline', offline_payment_method: 'bank-transfer' };
    await sdk.purchaseTracking?.setConsent({ meta: true, ga4: true });

    for (let index = 0; index < 2; index++) {
      await sdk.cart.addItem({ product_variant_id: 11 });
      await sdk.checkout.placeOrder(offline);
      expect(sdk.cart.guid).toBeNull();
    }

    const otherScopeFetch = vi.fn();
    await storefront(otherScopeFetch, memoryStorage(), 'other-key').purchaseTracking?.setConsent({ meta: false });
    await storefront(otherScopeFetch, memoryStorage(), 'pk_test', 'https://other.example.com/api').purchaseTracking?.setConsent({ meta: false });
    expect(otherScopeFetch).not.toHaveBeenCalled();

    const nextPage = storefront(fetchMock);
    await nextPage.cart.addItem({ product_variant_id: 12 });
    await nextPage.purchaseTracking?.setConsent({ meta: false });
    expect(revocations.filter(({ guid }) => guid !== 'CART3')).toEqual([
      { guid: 'CART1', body: { meta: { allowed: false } } },
      { guid: 'CART2', body: { meta: { allowed: false } } },
    ]);
    expect(nextPage.cart.guid).toBe('CART3');

    const reloaded = storefront(fetchMock);
    await reloaded.purchaseTracking?.setConsent({ meta: false });
    expect(revocations.filter(({ guid }) => guid !== 'CART3')).toHaveLength(2);
    vi.setSystemTime(Date.now() + 60_000);
    await reloaded.purchaseTracking?.setConsent({ meta: false });
    await reloaded.purchaseTracking?.setConsent({ ga4: false });
    expect(revocations.filter(({ guid }) => guid !== 'CART3').slice(2)).toEqual([
      { guid: 'CART2', body: { meta: { allowed: false } } },
      { guid: 'CART1', body: { ga4: { allowed: false } } },
    ]);

    const noOutstanding = vi.fn();
    await storefront(noOutstanding).purchaseTracking?.setConsent({ meta: false, ga4: false });
    expect(noOutstanding).not.toHaveBeenCalled();
  });

  it.each([
    { method: 'offline', status: { paid: true, event_id: 'CART1', revocable: { meta: true } } },
    { method: 'dummy', status: { paid: false, event_id: 'CART1', revocable: { meta: true } } },
    { method: 'offline', status: { paid: false, event_id: 'UNRELATED', revocable: { meta: true } } },
    { method: 'offline', status: { paid: false, event_id: 'CART1', revocable: {} } },
    { method: 'offline', status: { paid: false, event_id: 'CART1', meta: false } },
  ])('leaves out unrelated, paid and unmarked offline purchases from withdrawal', async ({ method, status }) => {
    const storage = memoryStorage();
    storage.set('CART1');
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      payment: { state: 'success' }, analytics: { purchase_tracking: status },
    }));
    const sdk = storefront(fetchMock, storage);

    await sdk.checkout.placeOrder({ customer_email: 'user@example.com', payment_method: method });
    await sdk.purchaseTracking?.setConsent({ meta: false, ga4: false });

    expect(sdk.cart.guid).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reapplies an explicit refusal if the pending offline receipt arrives after consent changed', async () => {
    const storage = memoryStorage();
    storage.set('CART1');
    let requestStarted!: () => void;
    let finishCheckout!: (response: Response) => void;
    const started = new Promise<void>((resolve) => { requestStarted = resolve; });
    const response = new Promise<Response>((resolve) => { finishCheckout = resolve; });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockImplementationOnce(() => { requestStarted(); return response; })
      .mockResolvedValueOnce(jsonResponse({ message: 'Checkout is still in progress' }, 503))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const sdk = storefront(fetchMock, storage);
    await sdk.purchaseTracking?.setConsent({ meta: true, ga4: true });

    const checkout = sdk.checkout.placeOrder({ customer_email: 'user@example.com', payment_method: 'offline' });
    await started;
    await sdk.purchaseTracking?.setConsent({ meta: false });
    finishCheckout(jsonResponse({ payment: { state: 'success' }, analytics: { purchase_tracking: {
      paid: false, event_id: 'CART1', revocable: { meta: true, ga4: true },
    } } }));
    await checkout;
    await sdk.purchaseTracking?.setConsent({ meta: false });

    expect(sdk.cart.guid).toBeNull();
    const [url, request] = call(fetchMock, 4);
    expect(url).toBe(`${BASE}/cart/CART1/purchase-tracking`);
    expect(JSON.parse(request.body)).toEqual({ meta: { allowed: false } });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it.each([{ meta: true }, { ga4: true }])('retries the saved offline refusal after reload with choices %j', async (newChoices) => {
    vi.useFakeTimers();
    page.location.href = checkoutPage;
    const storage = memoryStorage();
    storage.set('CART1');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ payment: { state: 'success' }, analytics: { purchase_tracking: {
        paid: false, event_id: 'CART1', revocable: { meta: true, ga4: true },
      } } }))
      .mockResolvedValueOnce(jsonResponse({ message: 'Please retry' }, 503))
      .mockResolvedValueOnce(jsonResponse({ message: 'Unavailable' }, 404))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const sdk = storefront(fetchMock, storage);
    await sdk.checkout.placeOrder({ customer_email: 'user@example.com', payment_method: 'offline' });
    await sdk.purchaseTracking?.setConsent({ meta: false });
    vi.setSystemTime(Date.now() + 59_999);
    const reloaded = storefront(fetchMock);
    await reloaded.purchaseTracking?.setConsent(newChoices);
    await reloaded.purchaseTracking?.sync();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.setSystemTime(Date.now() + 1);
    await storefront(fetchMock).purchaseTracking?.setConsent(newChoices);
    await storefront(fetchMock).purchaseTracking?.setConsent(newChoices);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    vi.setSystemTime(Date.now() + 60_000);
    await storefront(fetchMock).purchaseTracking?.setConsent(newChoices);

    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const index of [1, 2, 3]) {
      const [url, request] = call(fetchMock, index);
      expect(url).toBe(`${BASE}/cart/CART1/purchase-tracking`);
      expect(JSON.parse(request.body)).toEqual({ meta: { allowed: false } });
    }
  });

  it('waits for a pending offline refusal when the caller awaits tracking sync', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    storage.set('CART1');
    let finishWithdrawal!: (reply: Response) => void;
    let signalWithdrawal!: () => void;
    const withdrawalStarted = new Promise<void>((resolve) => { signalWithdrawal = resolve; });
    const pendingWithdrawal = new Promise<Response>((resolve) => { finishWithdrawal = resolve; });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ payment: { state: 'success' }, analytics: { purchase_tracking: {
        paid: false, event_id: 'CART1', revocable: { meta: true },
      } } }))
      .mockResolvedValueOnce(jsonResponse({ message: 'Unavailable' }, 404))
      .mockImplementationOnce(() => { signalWithdrawal(); return pendingWithdrawal; });
    const sdk = storefront(fetchMock, storage);
    await sdk.checkout.placeOrder({ customer_email: 'user@example.com', payment_method: 'offline' });
    await sdk.purchaseTracking?.setConsent({ meta: false });
    vi.setSystemTime(Date.now() + 60_000);

    let synced = false;
    const sync = sdk.purchaseTracking?.sync().then(() => { synced = true; });
    await withdrawalStarted;
    await Promise.resolve();
    expect(synced).toBe(false);

    finishWithdrawal(new Response(null, { status: 204 }));
    await sync;
    expect(synced).toBe(true);
    expect(persisted.size).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('records a refusal before a same-tick grant and does not change the active cart', async () => {
    vi.useFakeTimers();
    page.location.href = checkoutPage;
    const storage = memoryStorage();
    storage.set('OFFLINE');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ payment: { state: 'success' }, analytics: { purchase_tracking: {
        paid: false, event_id: 'OFFLINE', revocable: { meta: true },
      } } }))
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse({ message: 'Please retry' }, 503))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const sdk = storefront(fetchMock, storage);
    await sdk.checkout.placeOrder({ customer_email: 'user@example.com', payment_method: 'offline' });
    storage.set('ACTIVE');
    await sdk.purchaseTracking?.setConsent({ meta: true });

    const refusal = sdk.purchaseTracking?.setConsent({ meta: false });
    expect([...persisted.keys()].some((key) => key.endsWith('.withdrawing.meta.OFFLINE'))).toBe(true);
    const grant = sdk.purchaseTracking?.setConsent({ meta: true });
    await Promise.all([refusal, grant]);
    vi.setSystemTime(Date.now() + 60_000);
    await sdk.purchaseTracking?.setConsent({ meta: true });

    expect(sdk.cart.guid).toBe('ACTIVE');
    expect(call(fetchMock, 2)[0]).toBe(`${BASE}/cart/ACTIVE/purchase-tracking`);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    for (const index of [3, 4]) {
      const [url, request] = call(fetchMock, index);
      expect(url).toBe(`${BASE}/cart/OFFLINE/purchase-tracking`);
      expect(JSON.parse(request.body)).toEqual({ meta: { allowed: false } });
    }
  });

  it('recovers withdrawal on an authorized offline receipt read with no saved cart', async () => {
    const analytics = { purchase_tracking: {
      paid: false, event_id: 'OFFLINE', revocable: { meta: true, ga4: true },
    } };
    const receiptFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: { name: '#1001' }, analytics }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const sdk = storefront(receiptFetch);
    await sdk.purchaseTracking?.setConsent({ meta: false, ga4: true });
    expect(persisted.size).toBe(0);
    expect(receiptFetch).not.toHaveBeenCalled();

    const receipt = await sdk.orders.get('OFFLINE');
    await sdk.purchaseTracking?.setConsent({ ga4: true });

    expect(receipt.analytics).toEqual(analytics);
    expect(sdk.cart.guid).toBeNull();
    expect(call(receiptFetch, 0)[0]).toBe(`${BASE}/order/OFFLINE`);
    expect(call(receiptFetch, 1)[0]).toBe(`${BASE}/cart/OFFLINE/purchase-tracking`);
    expect(JSON.parse(call(receiptFetch, 1)[1].body)).toEqual({ meta: { allowed: false } });
    expect(receiptFetch).toHaveBeenCalledTimes(2);
  });

  it('only registers withdrawal from authoritative analytics for a matching receipt when tracking is enabled', async () => {
    const receiptResponse = { data: { name: '#1001' }, analytics: { purchase_tracking: {
      paid: false, event_id: 'OFFLINE', revocable: { meta: true },
    } } };
    const receiptFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(receiptResponse))
      .mockResolvedValueOnce(jsonResponse(receiptResponse))
      .mockResolvedValueOnce(jsonResponse({ data: { ...receiptResponse.data, analytics: receiptResponse.analytics } }));
    const disabled = new CartGenie({ baseUrl: BASE, apiKey: 'pk_test', fetch: receiptFetch as unknown as typeof fetch });
    await disabled.orders.get('OFFLINE');

    const sdk = storefront(receiptFetch);
    await sdk.purchaseTracking?.setConsent({ meta: false });
    await sdk.orders.get('UNRELATED');
    const legacyReceipt = await sdk.orders.get('OFFLINE');
    await sdk.purchaseTracking?.setConsent({ meta: false });

    expect(legacyReceipt.analytics).toEqual({});
    expect(receiptFetch).toHaveBeenCalledTimes(3);
    expect(persisted.size).toBe(0);
    expect(sdk.cart.guid).toBeNull();
  });

  it('preserves unrelated receipt analytics and ignores embedded purchase tracking without an authoritative value', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      data: { name: '#1001', analytics: { legacy_total: 40, purchase_tracking: { paid: true, event_id: 'EMBEDDED', meta: true } } },
      analytics: { provider_status: 'unknown' },
    }));
    const sdk = storefront(fetchMock);
    const receipt = await sdk.orders.get('CART1');

    expect(receipt).toEqual({ name: '#1001', analytics: { legacy_total: 40, provider_status: 'unknown' } });
  });
});

describe('configuration validation', () => {
  it('throws a clear error for an invalid baseUrl', () => {
    expect(() => new CartGenie({ apiKey: 'pk', baseUrl: 'not a url', storage: memoryStorage() })).toThrow(
      'Invalid baseUrl',
    );
  });

  it('throws when baseUrl carries a query string or fragment', () => {
    expect(
      () => new CartGenie({ apiKey: 'pk', baseUrl: 'https://x.example.com/api?foo=1', storage: memoryStorage() }),
    ).toThrow('query string or fragment');
  });
});

describe('field error safety', () => {
  it('drops prototype-polluting paths and uses null-prototype objects', () => {
    const error = new CartGenieError('Validation failed', 422, {
      '__proto__.polluted': ['nope'],
      'constructor.prototype.polluted': ['nope'],
      'card.number': ['Required.'],
    });

    const fields = error.fieldErrors();

    expect(Object.keys(fields)).toEqual(['card']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(fields)).toBeNull();
  });
});

describe('default storage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function fakeLocalStorage(failAfterWrites = Infinity) {
    const map = new Map<string, string>();
    let writes = 0;

    return {
      store: map,
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        writes += 1;
        if (writes > failAfterWrites) {
          throw new DOMException('quota', 'QuotaExceededError');
        }
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
    };
  }

  it('namespaces the guid key per store so instances do not collide', async () => {
    const fake = fakeLocalStorage();
    vi.stubGlobal('localStorage', fake);

    const first = defaultStorage('store-a');
    const second = defaultStorage('store-b');

    first.set('CART_A');
    second.set('CART_B');

    expect(first.get()).toBe('CART_A');
    expect(second.get()).toBe('CART_B');
    expect(fake.store.size).toBe(2);
  });

  it('keeps serving the guid from memory when localStorage starts throwing mid-session', () => {
    const fake = fakeLocalStorage(1);
    vi.stubGlobal('localStorage', fake);

    const storage = defaultStorage('store-a');

    storage.set('CART_1');
    expect(storage.get()).toBe('CART_1');

    storage.set('CART_2');
    expect(storage.get()).toBe('CART_2');
  });
});

describe('contract hardening', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let sdk: CartGenie;

  beforeEach(() => {
    fetchMock = vi.fn();
    sdk = new CartGenie({
      baseUrl: BASE,
      apiKey: 'pk_test',
      storage: memoryStorage(),
      fetch: fetchMock as unknown as typeof fetch,
    });
  });

  it('rejects a placeOrder response without payment.state', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({}));

    await sdk.cart.addItem({ product_variant_id: 11 });

    await expect(
      sdk.checkout.placeOrder({ customer_email: 'x@example.com', payment_method: 'dummy' }),
    ).rejects.toBeInstanceOf(CartGenieProtocolError);
  });

  it('rejects a cart response whose data has no items array', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1' } }, 201));

    await expect(sdk.cart.addItem({ product_variant_id: 11 })).rejects.toBeInstanceOf(CartGenieProtocolError);
  });

  it('reports the actual response status on protocol errors', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1' } }, 201));

    try {
      await sdk.cart.addItem({ product_variant_id: 11 });
      expect.unreachable('addItem should have thrown');
    } catch (error) {
      expect((error as CartGenieProtocolError).status).toBe(201);
    }
  });

  it('wraps a mid-response connection drop in a network error', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: () => Promise.reject(new TypeError('terminated')),
    } as unknown as Response);

    await expect(sdk.products.list()).rejects.toBeInstanceOf(CartGenieNetworkError);
  });
});

describe('storage resilience and namespacing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('mirrors successful reads so a later storage failure keeps the guid', () => {
    let reads = 0;
    const fake = {
      getItem: () => {
        reads += 1;
        if (reads > 1) {
          throw new DOMException('blocked', 'SecurityError');
        }

        return 'CART_X';
      },
      setItem: () => {},
      removeItem: () => {},
    };
    vi.stubGlobal('localStorage', fake);

    const storage = defaultStorage('ns');

    expect(storage.get()).toBe('CART_X');
    expect(storage.get()).toBe('CART_X');
  });

  it('namespaces the default storage by host and key so staging and production do not share a cart', async () => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
    });

    const makeSdk = (baseUrl: string, guid: string) => {
      const mock = vi.fn().mockResolvedValueOnce(jsonResponse({ data: { guid, items: [] } }, 201));

      return new CartGenie({ baseUrl, apiKey: 'pk_same', fetch: mock as unknown as typeof fetch });
    };

    await makeSdk('https://staging.example.com/api', 'CART_STAGING').cart.addItem({ product_variant_id: 1 });
    await makeSdk('https://prod.example.com/api', 'CART_PROD').cart.addItem({ product_variant_id: 1 });

    const guids = [...map.values()].filter((value) => value.startsWith('CART_'));
    expect(guids.sort()).toEqual(['CART_PROD', 'CART_STAGING']);
    expect(map.size).toBe(2);
  });
});

describe('model shape guards', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let sdk: CartGenie;

  beforeEach(() => {
    fetchMock = vi.fn();
    sdk = new CartGenie({
      baseUrl: BASE,
      apiKey: 'pk_test',
      storage: memoryStorage(),
      fetch: fetchMock as unknown as typeof fetch,
    });
  });

  it('rejects a product listing entry without the base product fields', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ id: 1, name: 'No slug', variants: [] }] }));

    await expect(sdk.products.list()).rejects.toBeInstanceOf(CartGenieProtocolError);
  });

  it('rejects a single product without a variants array', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { id: 1, slug: 't-shirt', name: 'T-Shirt' } }));

    await expect(sdk.products.get('t-shirt')).rejects.toBeInstanceOf(CartGenieProtocolError);
  });

  it('accepts a product with the base fields present', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ data: [{ id: 1, slug: 't-shirt', name: 'T-Shirt', variants: [{ id: 11, slug: '' }] }] }),
    );

    const page = await sdk.products.list();

    expect(page.data[0]?.slug).toBe('t-shirt');
  });

  it('rejects a category entry without the base category fields', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ id: 3, name: 'Apparel' }] }));

    await expect(sdk.categories.list()).rejects.toBeInstanceOf(CartGenieProtocolError);
  });
});

describe('checkout bootstrap', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let sdk: CartGenie;

  beforeEach(() => {
    fetchMock = vi.fn();
    sdk = new CartGenie({
      baseUrl: BASE,
      apiKey: 'pk_test',
      storage: memoryStorage(),
      fetch: fetchMock as unknown as typeof fetch,
    });
  });

  it('returns the cart with the store-configured country lists', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(
        jsonResponse({
          data: { guid: 'CART1', items: [], checkout: { has_shipping: true } },
          billing_countries: [
            {
              id: 'us',
              label: 'United States',
              region_label: 'State',
              jurisdiction_region_required: true,
              regions: [{ id: 'us-ca', label: 'California', country: 'us' }],
            },
          ],
          shipping_countries: [
            { id: 'gb', label: 'United Kingdom', jurisdiction_region_required: false, regions: [] },
          ],
        }),
      );

    await sdk.cart.addItem({ product_variant_id: 11 });
    const bootstrap = await sdk.checkout.get();

    expect(call(fetchMock, 1)[0]).toBe(`${BASE}/cart/CART1/checkout`);
    expect(bootstrap.billing_countries[0]?.regions[0]?.id).toBe('us-ca');
    expect(bootstrap.shipping_countries[0]?.id).toBe('gb');
    expect(bootstrap.data.guid).toBe('CART1');
  });

  it('rejects a bootstrap response without the country arrays', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }));

    await sdk.cart.addItem({ product_variant_id: 11 });

    await expect(sdk.checkout.get()).rejects.toBeInstanceOf(CartGenieProtocolError);
  });
});

describe('payment options (gateway → method flattening)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let sdk: CartGenie;

  beforeEach(() => {
    fetchMock = vi.fn();
    sdk = new CartGenie({
      baseUrl: BASE,
      apiKey: 'pk_test',
      storage: memoryStorage(),
      fetch: fetchMock as unknown as typeof fetch,
    });
  });

  const mixedGateways = [
    {
      type: 'stripe',
      payload: { stripe_payment_method: ['required'] },
      data: {
        publishable_key: 'pk_live_x',
        account_id: 'acct_x',
        methods: {
          card: { label: 'Card' },
          klarna: { label: 'Klarna', countries: ['us'] },
          apple_pay: { label: 'Apple Pay', options: { country: 'US' } },
          google_pay: { label: 'Google Pay', options: { country: 'US' } },
        },
      },
    },
    { type: 'paypal', payload: {}, data: { methods: { paypal: { label: 'PayPal' } } } },
    {
      type: 'offline',
      payload: {},
      data: { methods: { bank_transfer: { id: 'bank_transfer', label: 'Bank transfer', instructions_html: '<p>Wire…</p>' } } },
    },
  ];

  it('flattens every gateway into one option per customer-facing method', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ data: mixedGateways }));

    await sdk.cart.addItem({ product_variant_id: 11 });
    const opts = await sdk.checkout.paymentOptions();

    expect(opts.map((o) => o.label)).toEqual(['Card', 'Klarna', 'Apple Pay', 'Google Pay', 'PayPal', 'Bank transfer']);
    expect(opts.every((o) => o.label !== 'Stripe' && o.label !== 'stripe')).toBe(true);
  });

  it('tags each option with the flow that completes it and the gateway to post', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ data: mixedGateways }));

    await sdk.cart.addItem({ product_variant_id: 11 });
    const opts = await sdk.checkout.paymentOptions();
    const byId = Object.fromEntries(opts.map((o) => [o.id, o]));

    expect(byId['stripe:card']?.kind).toBe('stripe-card');
    expect(byId['stripe:card']?.stripe).toEqual({
      publishableKey: 'pk_live_x',
      accountId: 'acct_x',
      disableLink: false,
      linkInCardElement: false,
    });
    expect(byId['stripe:card']?.gateway).toBe('stripe');
    expect(byId['stripe:card']?.wallet).toBeUndefined();
    expect(byId['stripe:klarna']?.kind).toBe('stripe-redirect');
    expect(byId['stripe:klarna']?.wallet).toBeUndefined();
    expect(byId['stripe:apple_pay']?.kind).toBe('stripe-wallet');
    expect(byId['stripe:apple_pay']?.wallet).toBe('applePay');
    expect(byId['stripe:google_pay']?.wallet).toBe('googlePay');
    expect(byId['paypal:paypal']?.kind).toBe('paypal');
    expect(byId['offline:bank_transfer']?.kind).toBe('offline');
    expect((byId['offline:bank_transfer']?.data as { instructions_html?: string }).instructions_html).toContain('Wire');
  });

  it('represents the dummy test gateway as a single card-fields option', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ data: [{ type: 'dummy', payload: { 'card.number': ['required'] }, data: [] }] }));

    await sdk.cart.addItem({ product_variant_id: 11 });
    const opts = await sdk.checkout.paymentOptions();

    expect(opts).toHaveLength(1);
    expect(opts[0]).toMatchObject({ id: 'dummy', gateway: 'dummy', kind: 'card-fields' });
  });
});

describe('stripe place-order guard', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let sdk: CartGenie;

  beforeEach(() => {
    fetchMock = vi.fn();
    sdk = new CartGenie({
      baseUrl: BASE,
      apiKey: 'pk_test',
      storage: memoryStorage(),
      fetch: fetchMock as unknown as typeof fetch,
    });
  });

  it('throws before the request when a stripe order has no stripe_payment_method', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201));
    await sdk.cart.addItem({ product_variant_id: 11 });

    await expect(
      sdk.checkout.placeOrder({ customer_email: 'x@example.com', payment_method: 'stripe' }),
    ).rejects.toThrow('stripe_payment_method');
    // No checkout request was made — the guard fired client-side.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('allows a stripe order that carries the payment method token', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ payment: { state: 'success' }, order_name: '#1' }));

    await sdk.cart.addItem({ product_variant_id: 11 });
    const result = await sdk.checkout.placeOrder({
      customer_email: 'x@example.com',
      payment_method: 'stripe',
      stripe_payment_method: 'pm_123',
    });

    expect(result.payment?.state).toBe('success');
  });
});

describe('stale cart recovery', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let sdk: CartGenie;

  beforeEach(() => {
    fetchMock = vi.fn();
    sdk = new CartGenie({
      baseUrl: BASE,
      apiKey: 'pk_test',
      storage: memoryStorage(),
      fetch: fetchMock as unknown as typeof fetch,
    });
  });

  it('starts a fresh cart when addItem hits a 404 on the stored guid', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'OLD', items: [] } }, 201)) // first cart
      .mockResolvedValueOnce(jsonResponse({ message: 'Resource not found' }, 404)) // stale guid add
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'NEW', items: [] } }, 201)); // fresh create

    await sdk.cart.addItem({ product_variant_id: 11 });
    expect(sdk.cart.guid).toBe('OLD');

    const cart = await sdk.cart.addItem({ product_variant_id: 12 });

    expect(call(fetchMock, 1)[0]).toBe(`${BASE}/cart/OLD/item?checkout=1`); // tried the stale cart
    expect(call(fetchMock, 2)[0]).toBe(`${BASE}/cart/item?checkout=1`); // then created fresh
    expect(cart.guid).toBe('NEW');
    expect(sdk.cart.guid).toBe('NEW');
  });

  it('clears the stored guid when cart.get 404s', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'OLD', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ message: 'Resource not found' }, 404));

    await sdk.cart.addItem({ product_variant_id: 11 });

    await expect(sdk.cart.get()).rejects.toBeInstanceOf(CartGenieError);
    expect(sdk.cart.guid).toBeNull();
  });

  it('keeps the cart when an unknown coupon code answers 404', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ message: 'Invalid coupon code.' }, 404))
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }));

    await sdk.cart.addItem({ product_variant_id: 11 });
    const failure = await sdk.cart.applyCoupon('NOPE').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(CartGenieError);
    expect((failure as CartGenieError).isValidationError).toBe(true);
    expect((failure as CartGenieError).errors).toEqual({ coupon: ['Invalid coupon code.'] });
    expect(call(fetchMock, 2)[0]).toBe(`${BASE}/cart/CART1`);
    expect(sdk.cart.guid).toBe('CART1');
  });

  it('forgets the cart when the coupon 404 comes from a cart that is gone', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'OLD', items: [] } }, 201))
      .mockResolvedValueOnce(jsonResponse({ message: 'Resource not found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ message: 'Resource not found' }, 404));

    await sdk.cart.addItem({ product_variant_id: 11 });

    await expect(sdk.cart.applyCoupon('SAVE10')).rejects.toBeInstanceOf(CartGenieError);
    expect(sdk.cart.guid).toBeNull();
  });

  it('propagates disableLink from the stripe gateway to wallet options', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            {
              type: 'stripe',
              payload: { stripe_payment_method: ['required'] },
              data: {
                publishable_key: 'pk',
                account_id: 'acct',
                disable_link: true,
                methods: { apple_pay: { label: 'Apple Pay', options: { country: 'US' } } },
              },
            },
          ],
        }),
      );

    await sdk.cart.addItem({ product_variant_id: 11 });
    const opts = await sdk.checkout.paymentOptions();

    expect(opts[0]?.stripe?.disableLink).toBe(true);
  });

  it('sets linkInCardElement from the cart features', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { guid: 'CART1', items: [] } }, 201))
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            {
              type: 'stripe',
              payload: { stripe_payment_method: ['required'] },
              data: {
                publishable_key: 'pk',
                account_id: 'acct',
                disable_link: false,
                methods: { google_pay: { label: 'Google Pay', options: { country: 'US' } } },
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ data: { guid: 'CART1', items: [], features: ['stripe_link_option'] } }),
      );

    await sdk.cart.addItem({ product_variant_id: 11 });
    const opts = await sdk.checkout.paymentOptions();

    expect(opts[0]?.stripe?.linkInCardElement).toBe(true);
    expect(opts[0]?.stripe?.disableLink).toBe(false);
  });
});

describe('parseCheckoutReturn', () => {
  it('parses a success return with the cart guid', () => {
    expect(parseCheckoutReturn('?cartgenie_return=success&cart=CART1')).toEqual({
      status: 'success',
      cartGuid: 'CART1',
    });
  });

  it('parses a cancel return', () => {
    expect(parseCheckoutReturn('?cartgenie_return=cancel&cart=CART1')).toEqual({
      status: 'cancel',
      cartGuid: 'CART1',
    });
  });

  it('returns null when the marker parameter is absent', () => {
    expect(parseCheckoutReturn('?utm_source=newsletter')).toBeNull();
    expect(parseCheckoutReturn('')).toBeNull();
  });

  it('returns null for an unknown status value', () => {
    expect(parseCheckoutReturn('?cartgenie_return=paid')).toBeNull();
  });

  it('reports a null cart guid when the parameter is missing', () => {
    expect(parseCheckoutReturn('?cartgenie_return=success')).toEqual({
      status: 'success',
      cartGuid: null,
    });
  });
});

function walletOption(overrides: Partial<PaymentOption> = {}): PaymentOption {
  return {
    id: 'stripe:google_pay',
    label: 'Google Pay',
    gateway: 'stripe',
    method: 'google_pay',
    kind: 'stripe-wallet',
    wallet: 'googlePay',
    stripe: { publishableKey: 'pk', accountId: 'acct', disableLink: false, linkInCardElement: false },
    data: { label: 'Google Pay', options: { country: 'us', currency: 'USD', total: { label: 'Total', amount: 12345 } } },
    ...overrides,
  };
}

const cardOption: PaymentOption = {
  id: 'stripe:card',
  label: 'Card',
  gateway: 'stripe',
  method: 'card',
  kind: 'stripe-card',
  stripe: { publishableKey: 'pk', accountId: 'acct', disableLink: false, linkInCardElement: false },
};

function fakeStripe(capability: Record<string, boolean> | null | Error) {
  const paymentRequest = vi.fn((_options: Record<string, unknown>) => ({
    canMakePayment: vi.fn(() => (capability instanceof Error ? Promise.reject(capability) : Promise.resolve(capability))),
    show: vi.fn(),
    on: vi.fn(),
  }));

  return { stripe: { paymentRequest } as unknown as StripeWalletClient, paymentRequest };
}

describe('probeWalletSupport', () => {
  it('probes once with fixed uppercased args and filters wallets by capability', async () => {
    const { stripe, paymentRequest } = fakeStripe({ applePay: false, googlePay: true, link: true });
    const apple = walletOption({ id: 'stripe:apple_pay', method: 'apple_pay', wallet: 'applePay' });

    const visible = await probeWalletSupport(stripe, [cardOption, apple, walletOption()]);

    expect(visible.map((o) => o.id)).toEqual(['stripe:card', 'stripe:google_pay']);
    expect(paymentRequest).toHaveBeenCalledOnce();
    expect(paymentRequest).toHaveBeenCalledWith({
      country: 'US',
      currency: 'usd',
      total: { label: 'Detect', amount: 1 },
    });

    await probeWalletSupport(stripe, [walletOption()]);
    expect(paymentRequest).toHaveBeenCalledOnce();
  });

  it('passes disableWallets link when the store disables Link', async () => {
    const { stripe, paymentRequest } = fakeStripe({ googlePay: true });
    const option = walletOption({
      stripe: { publishableKey: 'pk', accountId: 'acct', disableLink: true, linkInCardElement: false },
    });

    await probeWalletSupport(stripe, [option]);

    expect(paymentRequest.mock.calls[0]![0]).toMatchObject({ disableWallets: ['link'] });
  });

  it('excludes link from the payment request when Link lives in the card element', async () => {
    const { stripe, paymentRequest } = fakeStripe({ googlePay: true });
    const option = walletOption({
      stripe: { publishableKey: 'pk', accountId: 'acct', disableLink: false, linkInCardElement: true },
    });

    const visible = await probeWalletSupport(stripe, [option]);

    expect(paymentRequest.mock.calls[0]![0]).toMatchObject({ disableWallets: ['link'] });
    expect(visible.map((o) => o.id)).toEqual(['stripe:google_pay']);
  });

  it('drops every wallet when the device reports none', async () => {
    const { stripe } = fakeStripe(null);

    const visible = await probeWalletSupport(stripe, [cardOption, walletOption()]);

    expect(visible).toEqual([cardOption]);
  });

  it('drops wallets instead of throwing when the probe rejects', async () => {
    const { stripe } = fakeStripe(new Error('boom'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const visible = await probeWalletSupport(stripe, [cardOption, walletOption()]);

    expect(visible).toEqual([cardOption]);
    warn.mockRestore();
  });

  it('returns the list untouched when no wallet options exist', async () => {
    const { stripe, paymentRequest } = fakeStripe({ googlePay: true });

    const visible = await probeWalletSupport(stripe, [cardOption]);

    expect(visible).toEqual([cardOption]);
    expect(paymentRequest).not.toHaveBeenCalled();
  });
});

describe('payWithWallet', () => {
  function fakeWalletStripe(capability: Record<string, boolean> | null) {
    const handlers: Record<string, (ev: unknown) => void> = {};
    const canMakePayment = vi.fn(() => Promise.resolve(capability));
    const show = vi.fn();
    const paymentRequest = vi.fn((_options: Record<string, unknown>) => ({
      canMakePayment,
      show,
      on: vi.fn((event: string, handler: (ev: unknown) => void) => {
        handlers[event] = handler;
      }),
    }));

    return { stripe: { paymentRequest } as unknown as StripeWalletClient, paymentRequest, canMakePayment, show, handlers };
  }

  const order: PlaceOrderInput = { customer_email: '', payment_method: 'stripe' };

  it('awaits canMakePayment on the same instance, then shows and places the order', async () => {
    const { stripe, paymentRequest, canMakePayment, show, handlers } = fakeWalletStripe({ googlePay: true });
    const placeOrder = vi.fn(async (input: PlaceOrderInput) => ({ payment: { state: 'success' }, order_name: '#1', data: undefined }) as PlaceOrderResult);

    const settled = payWithWallet(stripe, walletOption(), order, placeOrder);

    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    expect(canMakePayment).toHaveBeenCalledOnce();
    expect(paymentRequest.mock.calls[0]![0]).toMatchObject({ country: 'US', currency: 'usd', total: { label: 'Total', amount: 12345 } });

    const complete = vi.fn();
    handlers['paymentmethod']!({ paymentMethod: { id: 'pm_wallet_1' }, payerEmail: 'payer@example.com', payerName: 'Pay Er', complete });

    const result = await settled;

    expect(placeOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        payment_method: 'stripe',
        stripe_payment_method: 'pm_wallet_1',
        customer_email: 'payer@example.com',
        customer_name: 'Pay Er',
      }),
    );
    expect(complete).toHaveBeenCalledWith('success');
    expect(result.order_name).toBe('#1');
  });

  it('keeps the order email when it is already set', async () => {
    const { stripe, show, handlers } = fakeWalletStripe({ googlePay: true });
    const placeOrder = vi.fn(async () => ({ payment: { state: 'success' } }) as PlaceOrderResult);

    const settled = payWithWallet(stripe, walletOption(), { ...order, customer_email: 'form@example.com' }, placeOrder);

    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    handlers['paymentmethod']!({ paymentMethod: { id: 'pm_1' }, payerEmail: 'payer@example.com', complete: vi.fn() });
    await settled;

    expect(placeOrder).toHaveBeenCalledWith(expect.objectContaining({ customer_email: 'form@example.com' }));
  });

  it('completes the sheet with fail and rejects when placeOrder throws', async () => {
    const { stripe, show, handlers } = fakeWalletStripe({ googlePay: true });
    const placeOrder = vi.fn(async () => {
      throw new CartGenieError('validation', 422);
    });

    const settled = payWithWallet(stripe, walletOption(), order, placeOrder);

    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    const complete = vi.fn();
    handlers['paymentmethod']!({ paymentMethod: { id: 'pm_1' }, complete });

    await expect(settled).rejects.toThrow('validation');
    expect(complete).toHaveBeenCalledWith('fail');
  });

  it.each(['none', 'error', 'cancelled'])('completes the sheet with fail when the payment comes back %s', async (state) => {
    const { stripe, show, handlers } = fakeWalletStripe({ googlePay: true });
    const placeOrder = vi.fn(async () => ({ payment: { state, message: 'Payment failed, please try again.' } }) as PlaceOrderResult);

    const settled = payWithWallet(stripe, walletOption(), order, placeOrder);

    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    const complete = vi.fn();
    handlers['paymentmethod']!({ paymentMethod: { id: 'pm_1' }, complete });
    const result = await settled;

    expect(complete).toHaveBeenCalledWith('fail');
    expect(result.payment?.state).toBe(state);
  });

  it('throws before opening the sheet when the option has no wallet total', async () => {
    const { stripe, paymentRequest } = fakeWalletStripe({ googlePay: true });
    const option = walletOption({ data: { label: 'Google Pay', options: { country: 'US', currency: 'usd' } } });

    await expect(payWithWallet(stripe, option, order, vi.fn())).rejects.toThrow('no wallet total');
    expect(paymentRequest).not.toHaveBeenCalled();
  });

  it('rejects when the shopper closes the sheet', async () => {
    const { stripe, show, handlers } = fakeWalletStripe({ googlePay: true });

    const settled = payWithWallet(stripe, walletOption(), order, vi.fn());

    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    handlers['cancel']!(undefined);

    await expect(settled).rejects.toThrow('closed the wallet sheet');
  });

  it('throws before show when the wallet is unavailable on this device', async () => {
    const { stripe, show } = fakeWalletStripe({ googlePay: false });

    await expect(payWithWallet(stripe, walletOption(), order, vi.fn())).rejects.toThrow('not available on this device');
    expect(show).not.toHaveBeenCalled();
  });

  it('rejects non-wallet options outright', async () => {
    const { stripe } = fakeWalletStripe({ googlePay: true });

    await expect(payWithWallet(stripe, cardOption, order, vi.fn())).rejects.toThrow('needs a stripe-wallet option');
  });
});

describe('checkout.validateOrder', () => {
  it('reports required fields that are missing or empty, including dotted paths', () => {
    const sdk = new CartGenie({ apiKey: 'k', baseUrl: 'https://api.example.com', storage: memoryStorage(), fetch: vi.fn() });

    const rules = {
      customer_email: ['required', 'email'],
      customer_name: ['required', 'string'],
      'shipping_address.email': ['required', 'email'],
      'billing_address.zip': ['nullable', 'string'],
      shipping_method: ['nullable'],
    };

    const missing = sdk.checkout.validateOrder(
      {
        customer_email: '',
        customer_name: 'Jane',
        payment_method: 'stripe',
        shipping_address: { country: 'us' },
      },
      rules,
    );

    expect(missing).toEqual(['customer_email', 'shipping_address.email']);

    expect(
      sdk.checkout.validateOrder(
        {
          customer_email: 'jane@example.com',
          customer_name: 'Jane',
          payment_method: 'stripe',
          shipping_address: { country: 'us', email: 'jane@example.com' },
        },
        rules,
      ),
    ).toEqual([]);

    expect(sdk.checkout.validateOrder({ customer_email: 'x@y.z', payment_method: 'stripe' }, null)).toEqual([]);
  });
});

describe('documented wallet Express checkout', () => {
  const guide = readFileSync(new URL('../docs/storefront-api.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const section = guide.split('### Apple Pay and Google Pay Express in a headless storefront\n')[1];
  const code = section?.match(/\x60\x60\x60js\n([\s\S]*?)\n\x60\x60\x60/)?.[1];
  if (!code) throw new Error('The wallet Express example is missing from the guide.');

  const loadExample = new Function('Stripe', 'fetch', 'crypto', 'window', code + '\nreturn mountWalletExpress;');
  const checkout = (total: number) => ({
    total, has_shipping: true, shipping_method: { id: 10 }, shipping_jurisdiction: 'us-ca',
  });

  async function mount(submit: (options: RequestInit) => Promise<Response>, checkPayment = vi.fn()) {
    const handlers: Record<string, (event: unknown) => unknown> = {};
    const button = { disabled: false, hidden: true, onclick: null as (() => void) | null };
    const show = vi.fn();
    const update = vi.fn();
    const showQuote = vi.fn();
    const showError = vi.fn();
    const showOrder = vi.fn();
    const submissions: RecordedCall[] = [];
    let loads = 0;
    const fetchMock = vi.fn(async (url: string, options: RequestInit) => {
      if (url.endsWith('/payment-methods')) {
        return jsonResponse({ data: [{
          type: 'stripe', data: { publishable_key: 'pk_fixture', account_id: 'acct_fixture' },
        }] });
      }
      if (url.endsWith('/stripe-express-callbacks/payment-request')) {
        return jsonResponse({ data: { options: { total: { label: 'Total', amount: 4500 } } } });
      }
      if (url.endsWith('/stripe-express-callbacks/shipping-address-change')) {
        const total = loads > 1 ? 5200 : 4500;
        return jsonResponse({
          data: { checkout: checkout(total) },
          stripe_data: { status: 'success', total: { label: 'Total', amount: total } },
        });
      }
      expect(url).toBe(BASE + '/cart/CART1/checkout');
      if (options.method === 'GET') {
        loads++;
        return jsonResponse({
          data: {
            guid: 'CART1', items: [], checkout: checkout(loads > 1 ? 5200 : 4500),
            express_payment_methods: ['google_pay'],
          },
          billing_countries: [], shipping_countries: [],
        });
      }
      expect(options.method).toBe('POST');
      submissions.push(options as unknown as RecordedCall);
      return submit(options);
    });
    const storage = memoryStorage();
    storage.set('CART1');
    const cartgenie = new CartGenie({
      baseUrl: BASE, apiKey: 'pk_fixture', storage, fetch: fetchMock as unknown as typeof fetch,
    });
    const attachStripe = () => ({
      paymentRequest: () => ({
        canMakePayment: async () => ({ googlePay: true }),
        show, update,
        on(event: string, listener: (data: unknown) => unknown) { handlers[event] = listener; },
      }),
    });
    const randomUUID = vi.fn().mockReturnValueOnce('first-attempt').mockReturnValueOnce('second-attempt');
    const mountWalletExpress = loadExample(attachStripe, fetchMock, { randomUUID }, { location: { assign: vi.fn() } });

    await mountWalletExpress({
      cartgenie, apiKey: 'pk_fixture', baseUrl: BASE, stripeCountry: 'US',
      walletType: 'google_pay', button, showQuote, showError, showOrder, checkPayment,
    });

    const address = {
      country: 'US', region: 'CA', city: 'Test City', postalCode: '94043',
      addressLine: ['123 Test Street'], recipient: 'Test Buyer',
    };
    const requestQuote = () => handlers['shippingaddresschange']!({ shippingAddress: address, updateWith: vi.fn() });
    const confirm = (complete = vi.fn()) => handlers['paymentmethod']!({
      complete, payerName: 'Test Buyer', payerEmail: 'buyer@example.com', shippingAddress: address,
      shippingOption: { id: '10' },
      paymentMethod: { id: 'pm_wallet_fixture', billing_details: {
        address: { country: 'US', state: 'CA', line1: '123 Test Street', postal_code: '94043' },
      } },
    });
    return { button, show, update, showQuote, showError, showOrder, submissions, requestQuote, confirm, handlers, loads: () => loads, randomUUID };
  }

  it('refreshes the total after a rejected coupon and lets the shopper open the wallet again', async () => {
    const placeOrder = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        message: 'Coupon expired.', errors: { coupon: ['Coupon expired.'] },
      }, 422))
      .mockResolvedValueOnce(jsonResponse({ payment: { state: 'success' }, order_name: '123' }));
    const wallet = await mount(placeOrder);
    wallet.button.onclick!();
    await wallet.requestQuote();
    const complete = vi.fn();
    await wallet.confirm(complete);

    expect(complete).toHaveBeenCalledWith('fail');
    expect(wallet.showError).toHaveBeenCalledWith('Coupon expired.');
    expect(wallet.showQuote).toHaveBeenLastCalledWith(checkout(5200));
    expect(wallet.button.disabled).toBe(false);
    expect(wallet.submissions).toHaveLength(1);

    await wallet.confirm(); // A repeat from the rejected sheet cannot submit again.
    expect(wallet.submissions).toHaveLength(1);
    wallet.button.onclick!();
    expect(wallet.show).toHaveBeenCalledTimes(2);
    expect(wallet.update).toHaveBeenLastCalledWith({
      total: { label: 'Total', amount: 5200 }, shippingOptions: [],
    });
    expect(wallet.update.mock.invocationCallOrder[wallet.update.mock.calls.length - 1])
      .toBeLessThan(wallet.show.mock.invocationCallOrder[1]!);
    await wallet.requestQuote();
    await wallet.confirm();

    expect(wallet.submissions.map(call => call.headers['Idempotency-Key']))
      .toEqual(['first-attempt', 'second-attempt']);
    expect(JSON.parse(wallet.submissions[1]!.body).displayed_total).toBe(5200);
    expect(wallet.showOrder).toHaveBeenCalledWith(expect.objectContaining({ order_name: '123' }));
  });

  it.each(['pending', 'failed'] as const)('checks the timed-out attempt before handling a %s result', async outcome => {
    const placeOrder = vi.fn().mockRejectedValue(new Error('Timed out'));
    let finishCheck!: (result: string) => void;
    const paymentStatus = new Promise<string>(resolve => { finishCheck = resolve; });
    const checkPayment = vi.fn(() => paymentStatus);
    const wallet = await mount(placeOrder, checkPayment);
    wallet.button.onclick!();
    await wallet.requestQuote();
    const complete = vi.fn();
    const handling = wallet.confirm(complete);

    await vi.waitFor(() => expect(checkPayment).toHaveBeenCalledWith({
      cartGuid: 'CART1', idempotencyKey: 'first-attempt',
    }));
    expect(complete).toHaveBeenCalledWith('fail');
    expect(checkPayment).toHaveBeenCalledOnce();
    expect(wallet.loads()).toBe(1);
    expect(wallet.button.disabled).toBe(true);

    wallet.handlers['cancel']!({});
    wallet.button.onclick!();
    await wallet.confirm();
    expect(wallet.show).toHaveBeenCalledOnce();
    expect(wallet.randomUUID).toHaveBeenCalledOnce();

    finishCheck(outcome);
    await handling;
    expect(wallet.button.disabled).toBe(outcome === 'pending');
    expect(wallet.loads()).toBe(outcome === 'failed' ? 2 : 1);
    expect(wallet.submissions).toHaveLength(1);
  });
});
