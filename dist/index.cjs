"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __typeError = (msg) => {
  throw TypeError(msg);
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var __accessCheck = (obj, member, msg) => member.has(obj) || __typeError("Cannot " + msg);
var __privateGet = (obj, member, getter) => (__accessCheck(obj, member, "read from private field"), getter ? getter.call(obj) : member.get(obj));
var __privateAdd = (obj, member, value) => member.has(obj) ? __typeError("Cannot add the same private member more than once") : member instanceof WeakSet ? member.add(obj) : member.set(obj, value);
var __privateSet = (obj, member, value, setter) => (__accessCheck(obj, member, "write to private field"), setter ? setter.call(obj, value) : member.set(obj, value), value);
var __privateWrapper = (obj, member, setter, getter) => ({
  set _(value) {
    __privateSet(obj, member, value, setter);
  },
  get _() {
    return __privateGet(obj, member, getter);
  }
});

// src/index.ts
var index_exports = {};
__export(index_exports, {
  CartGenie: () => CartGenie,
  CartGenieError: () => CartGenieError,
  CartGenieNetworkError: () => CartGenieNetworkError,
  CartGenieProtocolError: () => CartGenieProtocolError,
  DEFAULT_BASE_URL: () => DEFAULT_BASE_URL,
  captureAccountAuthorization: () => captureAccountAuthorization,
  defaultStorage: () => defaultStorage,
  mountAccountAddresses: () => mountAccountAddresses,
  mountAccountLogin: () => mountAccountLogin,
  mountAccountOrder: () => mountAccountOrder,
  mountAccountOrders: () => mountAccountOrders,
  mountAccountSubscriptions: () => mountAccountSubscriptions,
  parseCheckoutReturn: () => parseCheckoutReturn,
  payWithWallet: () => payWithWallet,
  probeWalletSupport: () => probeWalletSupport,
  toPaymentOptions: () => toPaymentOptions
});
module.exports = __toCommonJS(index_exports);

// src/errors.ts
var CartGenieError = class extends Error {
  constructor(message, status, errors = {}, options = {}) {
    super(message);
    this.name = "CartGenieError";
    this.status = status;
    this.errors = errors;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.code = options.code;
    this.cause = options.cause;
    this.data = options.data;
  }
  get isValidationError() {
    return this.status === 422;
  }
  get isRateLimited() {
    return this.status === 429;
  }
  /**
   * Dotted error keys expanded into a nested object so each message can be
   * attached to its form field: { card: { number: ["..."] } }.
   *
   * Built on null-prototype objects, and paths containing prototype-polluting
   * segments (__proto__, prototype, constructor) are dropped entirely.
   */
  fieldErrors() {
    const unsafeSegments = /* @__PURE__ */ new Set(["__proto__", "prototype", "constructor"]);
    const nested = /* @__PURE__ */ Object.create(null);
    for (const [path, messages] of Object.entries(this.errors)) {
      const segments = path.split(".");
      if (segments.some((segment) => unsafeSegments.has(segment))) {
        continue;
      }
      let cursor = nested;
      segments.forEach((segment, index) => {
        if (index === segments.length - 1) {
          cursor[segment] = messages;
          return;
        }
        if (typeof cursor[segment] !== "object" || cursor[segment] === null || Array.isArray(cursor[segment])) {
          cursor[segment] = /* @__PURE__ */ Object.create(null);
        }
        cursor = cursor[segment];
      });
    }
    return nested;
  }
};
var CartGenieProtocolError = class extends CartGenieError {
  constructor(message, status) {
    super(message, status);
    this.name = "CartGenieProtocolError";
  }
};
var CartGenieNetworkError = class extends CartGenieError {
  constructor(message, cause) {
    super(message, 0, {}, { cause });
    this.name = "CartGenieNetworkError";
  }
};

// src/http.ts
var Http = class {
  constructor(config) {
    this.config = config;
    let parsed;
    try {
      parsed = new URL(config.baseUrl);
    } catch (cause) {
      throw new CartGenieError(
        `Invalid baseUrl "${config.baseUrl}" \u2014 expected an absolute URL like https://dash.cartgenie.com/api`,
        0,
        {},
        { cause }
      );
    }
    if (parsed.search || parsed.hash) {
      throw new CartGenieError(`baseUrl must not contain a query string or fragment: "${config.baseUrl}"`, 0);
    }
    this.base = parsed.origin + parsed.pathname.replace(/\/+$/, "");
  }
  async request(method, path, options = {}) {
    const { body } = await this.requestRaw(method, path, options);
    return body;
  }
  async requestRaw(method, path, options = {}) {
    const url = new URL(this.base + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== void 0) {
        url.searchParams.set(key, String(value));
      }
    }
    const doFetch = this.config.fetch ?? globalThis.fetch;
    let response;
    try {
      response = await doFetch(url.toString(), {
        method,
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          Accept: "application/json",
          ...options.body !== void 0 ? { "Content-Type": "application/json" } : {},
          ...options.headers ?? {},
          ...options.account?.token ? { "X-CartGenie-Account-Token": options.account.token } : {}
        },
        ...options.account ? {
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
          referrerPolicy: "no-referrer"
        } : {},
        body: options.body !== void 0 ? JSON.stringify(options.body) : void 0,
        signal: options.signal
      });
    } catch (cause) {
      throw new CartGenieNetworkError(`CartGenie request to ${url.pathname} failed without an HTTP response`, cause);
    }
    let text;
    try {
      text = await response.text();
    } catch (cause) {
      throw new CartGenieNetworkError(
        `CartGenie response body from ${url.pathname} could not be read \u2014 the connection dropped mid-response`,
        cause
      );
    }
    const json = text ? safeParse(text) : void 0;
    if (!response.ok) {
      const message = (json && typeof json === "object" && "message" in json && typeof json.message === "string" ? json.message : void 0) ?? `CartGenie request failed with status ${response.status}`;
      const errors = json && typeof json === "object" && "errors" in json && json.errors && typeof json.errors === "object" ? json.errors : {};
      throw new CartGenieError(message, response.status, errors, {
        retryAfterSeconds: parseRetryAfter(response.headers.get("Retry-After")),
        data: options.includeConflictData && response.status === 409 && json && typeof json === "object" && "data" in json ? json.data : void 0,
        code: json && typeof json === "object" && "code" in json && typeof json.code === "string" ? json.code : void 0
      });
    }
    if (!text && options.allowEmpty) {
      return { status: response.status, body: void 0 };
    }
    if (json === void 0) {
      throw new CartGenieProtocolError(
        `CartGenie returned status ${response.status} for ${url.pathname} but the body was not valid JSON`,
        response.status
      );
    }
    return { status: response.status, body: json };
  }
};
function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return void 0;
  }
}
function parseRetryAfter(header) {
  if (!header) {
    return void 0;
  }
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : void 0;
}

// src/account-auth-browser.ts
var CALLBACK_KEYS = ["cg_account_state", "cg_account_code", "cg_account_error"];
var MAX_PROOF_AGE_MS = 5 * 6e4;
function captureAccountAuthorization(browser = window) {
  const url = new URL(browser.location.href);
  const params = new URLSearchParams(url.hash.slice(1));
  if (!CALLBACK_KEYS.some((key) => params.has(key))) return null;
  const [state, code, error] = CALLBACK_KEYS.map((key) => {
    const entries = params.getAll(key);
    params.delete(key);
    return entries.length === 1 ? entries[0] ?? null : null;
  });
  url.hash = params.toString();
  browser.history.replaceState(browser.history.state, "", url);
  return { state: state ?? null, code: code ?? null, error: error ?? null };
}
var AccountBrowserAuth = class {
  constructor(options, browser = window) {
    this.options = options;
    this.browser = browser;
  }
  async start(returnTo = this.browser.location.href) {
    const current = new URL(this.browser.location.href);
    const destination = new URL(returnTo, current);
    if (destination.origin !== current.origin || destination.username || destination.password) {
      throw new Error("The account return URL must be on this storefront.");
    }
    const normalized = storefrontReturnTo(destination);
    const state = randomHex(this.browser.crypto);
    const verifier = randomHex(this.browser.crypto);
    const digest = await this.browser.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const codeChallenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const authorizationUrl = new URL(await this.options.authorize({
      state,
      code_challenge: codeChallenge,
      return_to: normalized
    }));
    if (authorizationUrl.origin !== this.options.authorizationOrigin || authorizationUrl.username || authorizationUrl.password) {
      throw new Error("The account sign-in URL did not match the CartGenie API host.");
    }
    const proof = {
      state,
      verifier,
      returnTo: normalized,
      expiresAt: Date.now() + MAX_PROOF_AGE_MS
    };
    this.browser.sessionStorage.setItem(this.options.storageKey, JSON.stringify(proof));
    this.browser.location.assign(authorizationUrl.href);
  }
  async complete(response) {
    if (response === null) return "no-callback";
    const proof = this.readProof();
    if (proof === null || response.state !== proof.state) return "invalid";
    this.browser.sessionStorage.removeItem(this.options.storageKey);
    if (response.error && !response.code) return "signed-out";
    const current = storefrontReturnTo(new URL(this.browser.location.href));
    if (!response.code || response.error || proof.returnTo !== current) return "invalid";
    await this.options.exchange({ code: response.code, code_verifier: proof.verifier });
    return "authenticated";
  }
  readProof() {
    const raw = this.browser.sessionStorage.getItem(this.options.storageKey);
    if (raw === null) return null;
    try {
      const proof = JSON.parse(raw);
      if (proof && typeof proof.state === "string" && typeof proof.verifier === "string" && typeof proof.returnTo === "string" && typeof proof.expiresAt === "number" && proof.expiresAt > Date.now()) {
        return proof;
      }
    } catch {
    }
    this.browser.sessionStorage.removeItem(this.options.storageKey);
    return null;
  }
};
function storefrontReturnTo(url) {
  const [id, duplicate] = url.searchParams.getAll("id");
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  url.search = id && duplicate === void 0 && /^[a-zA-Z0-9]{1,80}$/.test(id) ? `?id=${id}` : "";
  url.hash = "";
  return url.href;
}
function randomHex(crypto) {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// src/contract.ts
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isProductShape(value) {
  return isRecord(value) && typeof value.id === "number" && typeof value.slug === "string" && typeof value.name === "string" && Array.isArray(value.variants);
}
function isCategoryShape(value) {
  return isRecord(value) && typeof value.id === "number" && typeof value.slug === "string" && typeof value.name === "string";
}
function dataOf(payload, endpoint, status) {
  if (!isRecord(payload) || !("data" in payload)) {
    throw new CartGenieProtocolError(
      `CartGenie response from ${endpoint} is missing the { data } envelope the contract promises`,
      status
    );
  }
  return payload.data;
}
function cartOf(payload, endpoint, status) {
  const data = dataOf(payload, endpoint, status);
  if (!isRecord(data) || typeof data.guid !== "string" || !Array.isArray(data.items)) {
    throw new CartGenieProtocolError(
      `CartGenie response from ${endpoint} did not include a cart with a string guid and an items array`,
      status
    );
  }
  return data;
}
function arrayOf(payload, endpoint, status) {
  const data = dataOf(payload, endpoint, status);
  if (!Array.isArray(data) || !data.every(isRecord)) {
    throw new CartGenieProtocolError(
      `CartGenie response from ${endpoint} did not include a data array of objects`,
      status
    );
  }
  return data;
}
function objectOf(payload, endpoint, status) {
  const data = dataOf(payload, endpoint, status);
  if (!isRecord(data)) {
    throw new CartGenieProtocolError(`CartGenie response from ${endpoint} did not include a data object`, status);
  }
  return data;
}
function paginatedOf(payload, endpoint, status) {
  if (!isRecord(payload) || !Array.isArray(payload.data) || !payload.data.every(isRecord)) {
    throw new CartGenieProtocolError(
      `CartGenie response from ${endpoint} is not a paginated collection with a data array of objects`,
      status
    );
  }
  return payload;
}
function productOf(payload, endpoint, status) {
  const data = dataOf(payload, endpoint, status);
  if (!isProductShape(data)) {
    throw new CartGenieProtocolError(
      `CartGenie response from ${endpoint} did not include a product with id, slug, name, and variants`,
      status
    );
  }
  return data;
}
function productsOf(payload, endpoint, status) {
  const page = paginatedOf(payload, endpoint, status);
  if (!page.data.every(isProductShape)) {
    throw new CartGenieProtocolError(
      `CartGenie response from ${endpoint} contained a product entry without id, slug, name, or variants`,
      status
    );
  }
  return page;
}
function categoriesOf(payload, endpoint, status) {
  const page = paginatedOf(payload, endpoint, status);
  if (!page.data.every(isCategoryShape)) {
    throw new CartGenieProtocolError(
      `CartGenie response from ${endpoint} contained a category entry without id, slug, or name`,
      status
    );
  }
  return page;
}
function checkoutBootstrapOf(payload, endpoint, status) {
  cartOf(payload, endpoint, status);
  if (!isRecord(payload) || !Array.isArray(payload.billing_countries) || !Array.isArray(payload.shipping_countries)) {
    throw new CartGenieProtocolError(
      `CartGenie response from ${endpoint} did not include the billing_countries and shipping_countries arrays`,
      status
    );
  }
  return payload;
}
function placeOrderResultOf(payload, endpoint, status) {
  if (!isRecord(payload) || !isRecord(payload.payment) || typeof payload.payment.state !== "string") {
    throw new CartGenieProtocolError(
      `CartGenie response from ${endpoint} did not include the payment.state the checkout contract promises`,
      status
    );
  }
  return payload;
}

// src/resources/account.ts
var ROOT = "/account";
var _credential, _sessionVersion;
var Account = class {
  constructor(http, cart, namespace, authorizationOrigin) {
    this.http = http;
    this.cart = cart;
    this.namespace = namespace;
    this.authorizationOrigin = authorizationOrigin;
    __privateAdd(this, _credential, null);
    __privateAdd(this, _sessionVersion, 0);
  }
  get hasSession() {
    return __privateGet(this, _credential) !== null && __privateGet(this, _credential).expiresAt > Date.now();
  }
  browserAuth(browser) {
    return new AccountBrowserAuth({
      storageKey: `cartgenie.account.authorization.${this.namespace}`,
      authorizationOrigin: this.authorizationOrigin,
      authorize: (input) => this.authorize(input),
      exchange: (input) => this.exchange(input)
    }, browser);
  }
  /** Returns the same result for any valid email address. */
  async requestLoginLink(email, options = {}) {
    await this.http.requestRaw("POST", `${ROOT}/auth/link`, {
      account: {},
      body: { email },
      signal: options.signal,
      allowEmpty: true
    });
  }
  async authorize(input, options = {}) {
    const path = `${ROOT}/auth/authorize`;
    const { body, status } = await this.http.requestRaw("POST", path, { account: {}, body: input, signal: options.signal });
    const url = safeUrl(record(body)?.authorization_url);
    if (!url || url.origin !== this.authorizationOrigin) {
      throw new CartGenieProtocolError("CartGenie returned an invalid account authorization URL", status);
    }
    return url.href;
  }
  /** Exchanges one browser authorization code. The shopper token stays in this instance. */
  async exchange(input, options = {}) {
    const version = ++__privateWrapper(this, _sessionVersion)._;
    __privateSet(this, _credential, null);
    const { body, status } = await this.http.requestRaw("POST", `${ROOT}/auth/exchange`, {
      account: {},
      body: input,
      signal: options.signal
    });
    const response = record(body);
    if (typeof response?.token !== "string" || !response.token.trim() || response.token.length > 2048 || !Number.isSafeInteger(response.expires_in) || response.expires_in <= 0) {
      throw new CartGenieProtocolError("CartGenie returned an invalid account session", status);
    }
    if (version !== __privateGet(this, _sessionVersion)) throw signInRequired();
    __privateSet(this, _credential, {
      token: response.token,
      expiresAt: Date.now() + response.expires_in * 1e3
    });
  }
  async session(options = {}) {
    const { body, status } = await this.request("GET", `${ROOT}/session`, options);
    if (record(body)?.authenticated !== true) {
      throw new CartGenieProtocolError("CartGenie returned an invalid account session status", status);
    }
    return { authenticated: true };
  }
  /** Revokes the server session, including when this instance's short-lived credential has expired. */
  async logout(options = {}) {
    const version = ++__privateWrapper(this, _sessionVersion)._;
    const credential = __privateGet(this, _credential);
    if (credential === null) return;
    const expiring = { ...credential, expiresAt: 0 };
    __privateSet(this, _credential, expiring);
    try {
      await this.http.requestRaw("DELETE", `${ROOT}/session`, {
        account: { token: credential.token },
        signal: options.signal,
        allowEmpty: true
      });
    } catch (error) {
      if (!(error instanceof CartGenieError && error.status === 401)) throw error;
    }
    if (version !== __privateGet(this, _sessionVersion) || __privateGet(this, _credential) !== expiring) return;
    __privateSet(this, _credential, null);
    try {
      if (typeof window !== "undefined") window.localStorage.setItem(this.logoutKey, String(Date.now()));
    } catch {
    }
  }
  watchLogout(browser, onLogout) {
    const onStorage = (event) => {
      if (event.key !== this.logoutKey || event.newValue === null) return;
      __privateWrapper(this, _sessionVersion)._++;
      __privateSet(this, _credential, null);
      onLogout();
    };
    browser.addEventListener("storage", onStorage);
    return () => browser.removeEventListener("storage", onStorage);
  }
  listOrders(options = {}) {
    return this.list(`${ROOT}/orders`, options);
  }
  getOrder(ref, options = {}) {
    return this.data("GET", `${ROOT}/orders/${reference(ref)}`, options);
  }
  /** Adds the same available variant and quantity at current prices through the normal cart. */
  async reorder(orderRef, itemRef, options = {}) {
    const path = `${ROOT}/orders/${reference(orderRef)}/items/${reference(itemRef)}/reorder`;
    const { body, status } = await this.request("POST", path, options);
    const item = record(body);
    const variant = item?.product_variant_id;
    const quantity = item?.quantity;
    if (!positiveInteger(variant) || !positiveInteger(quantity)) {
      throw new CartGenieProtocolError("CartGenie returned an invalid reorder item", status);
    }
    return this.cart.addItem({ product_variant_id: variant, quantity });
  }
  getAddresses(options = {}) {
    return this.data("GET", `${ROOT}/addresses`, options);
  }
  updateAddresses(input, options = {}) {
    return this.data("PATCH", `${ROOT}/addresses`, { ...options, body: input });
  }
  listSubscriptions(options = {}) {
    return this.list(`${ROOT}/subscriptions`, options);
  }
  controlSubscription(ref, action, options = {}) {
    return this.data("POST", `${ROOT}/subscriptions/${reference(ref)}/actions/${reference(action)}`, options);
  }
  async paymentPortalUrl(ref, options = {}) {
    const path = `${ROOT}/subscriptions/${reference(ref)}/actions/update-payment`;
    const { body, status } = await this.request("POST", path, options);
    const url = safeUrl(record(body)?.url);
    if (!url || url.protocol !== "https:") {
      throw new CartGenieProtocolError("CartGenie returned an invalid payment portal URL", status);
    }
    return url.href;
  }
  previewRenewal(ref, input, options = {}) {
    return this.data("POST", `${ROOT}/subscriptions/${reference(ref)}/renewal/preview`, { ...options, body: input });
  }
  confirmRenewal(ref, preview, options = {}) {
    const { action, include_related, items } = preview;
    const body = {
      action,
      include_related,
      ...action === "reschedule" ? { renewal_date: preview.renewal_date } : {},
      items: items.map(({ subscription_ref, previous_renewal_at, target_renewal_at }) => ({
        subscription_ref,
        previous_renewal_at,
        target_renewal_at
      }))
    };
    return this.data("POST", `${ROOT}/subscriptions/${reference(ref)}/renewal/confirm`, {
      ...options,
      body,
      includeConflictData: true
    });
  }
  async list(path, options) {
    const { body, status } = await this.request("GET", path, { signal: options.signal, query: { page: options.page } });
    const data = arrayOf(body, path, status);
    const next = record(body)?.next_page;
    if (next !== null && !positiveInteger(next)) {
      throw new CartGenieProtocolError("CartGenie returned an invalid account page cursor", status);
    }
    return { data, next_page: next };
  }
  get logoutKey() {
    return `cartgenie.account.signed-out.${this.namespace}`;
  }
  async data(method, path, options) {
    const { body, status } = await this.request(method, path, options);
    return objectOf(body, path, status);
  }
  async request(method, path, options) {
    const credential = __privateGet(this, _credential);
    const version = __privateGet(this, _sessionVersion);
    if (!credential || credential.expiresAt <= Date.now()) throw signInRequired();
    try {
      const result = await this.http.requestRaw(method, path, { ...options, account: { token: credential.token } });
      if (version !== __privateGet(this, _sessionVersion) || __privateGet(this, _credential) !== credential || credential.expiresAt <= Date.now()) {
        throw signInRequired();
      }
      return result;
    } catch (error) {
      if (error instanceof CartGenieError && error.status === 401 && version === __privateGet(this, _sessionVersion)) {
        __privateSet(this, _credential, { ...credential, expiresAt: 0 });
        __privateWrapper(this, _sessionVersion)._++;
      }
      throw error;
    }
  }
};
_credential = new WeakMap();
_sessionVersion = new WeakMap();
function reference(value) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new CartGenieError("Invalid account reference", 0);
  return value;
}
function signInRequired() {
  return new CartGenieError("Sign in to your account to continue.", 401);
}
function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}
function positiveInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function safeUrl(input) {
  if (typeof input !== "string") return null;
  try {
    const url = new URL(input);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

// src/resources/cart.ts
var CartResource = class {
  constructor(http, storage) {
    this.http = http;
    this.storage = storage;
    this.chain = Promise.resolve();
  }
  get guid() {
    return this.storage.get();
  }
  /** Forget the persisted cart. Called automatically after a successful checkout. */
  reset() {
    this.storage.clear();
  }
  /** Adds an item (quantity 1 unless given), creating the cart on first use (or a fresh one if the stored guid is stale). */
  addItem(input) {
    return this.enqueue(() => this.postItems(withQuantity(input)));
  }
  /** Adds several items in one request (`{ items: [...] }` form); each defaults to quantity 1. */
  addItems(items) {
    return this.enqueue(() => this.postItems({ items: items.map(withQuantity) }));
  }
  async get(options = {}) {
    const endpoint = `/cart/${this.encodedGuid()}`;
    return this.forgetStoredCartOn404(async () => {
      const { status, body } = await this.http.requestRaw("GET", endpoint, {
        query: { checkout: 1 },
        signal: options.signal
      });
      return cartOf(body, endpoint, status);
    });
  }
  updateItem(itemId, quantity) {
    return this.enqueue(
      () => this.forgetStoredCartOn404(async () => {
        const endpoint = `/cart/${this.encodedGuid()}/item/${itemId}`;
        const { status, body } = await this.http.requestRaw("PUT", endpoint, {
          query: { checkout: 1 },
          body: { quantity }
        });
        return cartOf(body, endpoint, status);
      })
    );
  }
  removeItem(itemId) {
    return this.enqueue(
      () => this.forgetStoredCartOn404(async () => {
        const endpoint = `/cart/${this.encodedGuid()}/item/${itemId}`;
        const { status, body } = await this.http.requestRaw("DELETE", endpoint, { query: { checkout: 1 } });
        return cartOf(body, endpoint, status);
      })
    );
  }
  /**
   * Set the customer email before applying a coupon — some discounts resolve against the customer.
   *
   * An unknown code rejects with a 422 `CartGenieError` keyed `coupon` (show it next to the code
   * field); the cart stays as it was.
   */
  applyCoupon(coupon) {
    return this.enqueue(async () => {
      const guid = this.encodedGuid();
      const endpoint = `/cart/${guid}/coupon`;
      try {
        const { status, body } = await this.http.requestRaw("POST", endpoint, {
          query: { checkout: 1 },
          body: { coupon }
        });
        return cartOf(body, endpoint, status);
      } catch (error) {
        if (!(error instanceof CartGenieError) || error.status !== 404) {
          throw error;
        }
        await this.forgetStoredCartOn404(() => this.http.requestRaw("GET", `/cart/${guid}`));
        throw new CartGenieError(error.message, 422, { coupon: [error.message] });
      }
    });
  }
  removeCoupon() {
    return this.enqueue(
      () => this.forgetStoredCartOn404(async () => {
        const endpoint = `/cart/${this.encodedGuid()}/coupon`;
        const { status, body } = await this.http.requestRaw("DELETE", endpoint, { query: { checkout: 1 } });
        return cartOf(body, endpoint, status);
      })
    );
  }
  requireGuid() {
    const guid = this.storage.get();
    if (!guid) {
      throw new CartGenieError("No cart yet \u2014 add an item first.", 0);
    }
    return guid;
  }
  encodedGuid() {
    return encodeURIComponent(this.requireGuid());
  }
  async postItems(body) {
    const guid = this.storage.get();
    if (!guid) {
      return this.createCart(body);
    }
    try {
      const endpoint = `/cart/${encodeURIComponent(guid)}/item`;
      const { status, body: responseBody } = await this.http.requestRaw("POST", endpoint, {
        query: { checkout: 1 },
        body
      });
      const cart = cartOf(responseBody, endpoint, status);
      this.storage.set(cart.guid);
      return cart;
    } catch (error) {
      if (error instanceof CartGenieError && error.status === 404) {
        this.storage.clear();
        return this.createCart(body);
      }
      throw error;
    }
  }
  async createCart(body) {
    const { status, body: responseBody } = await this.http.requestRaw("POST", "/cart/item", {
      query: { checkout: 1 },
      body
    });
    const cart = cartOf(responseBody, "/cart/item", status);
    this.storage.set(cart.guid);
    return cart;
  }
  async forgetStoredCartOn404(operation) {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof CartGenieError && error.status === 404) {
        this.storage.clear();
      }
      throw error;
    }
  }
  enqueue(operation) {
    const result = this.chain.then(operation, operation);
    this.chain = result.catch(() => void 0);
    return result;
  }
};
function withQuantity(input) {
  return { ...input, quantity: input.quantity ?? 1 };
}

// src/resources/categories.ts
var Categories = class {
  constructor(http) {
    this.http = http;
  }
  /** Published categories, cursor-paginated (headless stores). */
  async list(options = {}) {
    const { status, body } = await this.http.requestRaw("GET", "/categories", {
      query: { limit: options.limit, cursor: options.cursor },
      signal: options.signal
    });
    return categoriesOf(body, "/categories", status);
  }
};

// src/payment-options.ts
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
var WALLET_KEYS = {
  apple_pay: "applePay",
  google_pay: "googlePay",
  link: "link"
};
function stripeKind(methodKey) {
  if (methodKey === "card") {
    return "stripe-card";
  }
  if (methodKey in WALLET_KEYS) {
    return "stripe-wallet";
  }
  return "stripe-redirect";
}
function toPaymentOptions(methods, context = {}) {
  const options = [];
  const linkInCardElement = (context.features ?? []).includes("stripe_link_option");
  for (const gateway of methods) {
    const type = gateway.type;
    const data = isRecord2(gateway.data) ? gateway.data : {};
    const subMethods = isRecord2(data.methods) ? data.methods : {};
    if (type === "dummy") {
      options.push({ id: "dummy", label: "Card (test)", gateway: type, kind: "card-fields", data: gateway.payload });
      continue;
    }
    const isStripe = type === "stripe" || type === "test-stripe";
    const isPaypal = type === "paypal" || type === "test-paypal";
    const stripe = isStripe ? {
      publishableKey: String(data.publishable_key ?? ""),
      accountId: String(data.account_id ?? ""),
      disableLink: data.disable_link === true,
      linkInCardElement
    } : void 0;
    for (const [key, raw] of Object.entries(subMethods)) {
      const entry = isRecord2(raw) ? raw : {};
      const label = typeof entry.label === "string" ? entry.label : key;
      if (isStripe) {
        options.push({
          id: `stripe:${key}`,
          label,
          gateway: type,
          method: key,
          kind: stripeKind(key),
          wallet: WALLET_KEYS[key],
          stripe,
          data: entry
        });
      } else if (isPaypal) {
        options.push({ id: `paypal:${key}`, label, gateway: type, method: key, kind: "paypal", data: entry });
      } else if (type === "offline") {
        options.push({ id: `offline:${key}`, label, gateway: type, method: key, kind: "offline", data: entry });
      }
    }
  }
  return options;
}

// src/resources/checkout.ts
var Checkout = class {
  constructor(http, cart) {
    this.http = http;
    this.cart = cart;
    this.placing = false;
  }
  /**
   * Checkout bootstrap: the cart plus the store-configured billing_countries /
   * shipping_countries. Country and region selects MUST be rendered from these
   * lists — the API rejects values outside them; a region's id (e.g. "us-ca")
   * is the jurisdiction for setJurisdictions() and shippingMethods().
   */
  async get(options = {}) {
    const endpoint = `/cart/${this.cart.encodedGuid()}/checkout`;
    const { status, body } = await this.http.requestRaw("GET", endpoint, { signal: options.signal });
    return checkoutBootstrapOf(body, endpoint, status);
  }
  async setEmail(email, name) {
    const endpoint = `/cart/${this.cart.encodedGuid()}/email`;
    const { status, body } = await this.http.requestRaw("PATCH", endpoint, {
      query: { checkout: 1 },
      body: { email, name }
    });
    return cartOf(body, endpoint, status);
  }
  async setAddress(address) {
    const endpoint = `/cart/${this.cart.encodedGuid()}/address`;
    const { status, body } = await this.http.requestRaw("PATCH", endpoint, {
      query: { checkout: 1 },
      body: address
    });
    return cartOf(body, endpoint, status);
  }
  async setJurisdictions(billing, shipping = billing) {
    const endpoint = `/cart/${this.cart.encodedGuid()}/jurisdiction`;
    const { status, body } = await this.http.requestRaw("PUT", endpoint, {
      query: { checkout: 1 },
      body: { billing, shipping }
    });
    return cartOf(body, endpoint, status);
  }
  async shippingMethods(jurisdiction, postalCode, options = {}) {
    const segment = postalCode ? `/${encodeURIComponent(postalCode)}` : "";
    const endpoint = `/cart/${this.cart.encodedGuid()}/shipping-methods/${encodeURIComponent(jurisdiction)}${segment}`;
    const { status, body } = await this.http.requestRaw("GET", endpoint, {
      query: { checkout: 1 },
      signal: options.signal
    });
    return arrayOf(body, endpoint, status);
  }
  async setShippingMethod(methodId) {
    const endpoint = `/cart/${this.cart.encodedGuid()}/shipping-method/${encodeURIComponent(String(methodId))}`;
    const { status, body } = await this.http.requestRaw("PATCH", endpoint, { query: { checkout: 1 } });
    return cartOf(body, endpoint, status);
  }
  /**
   * Available gateways. Each entry's `payload` maps Place-Order body fields
   * (dotted paths) to their validation rules — render the payment form from it.
   */
  async paymentMethods(options = {}) {
    const endpoint = `/cart/${this.cart.encodedGuid()}/payment-methods`;
    const { status, body } = await this.http.requestRaw("GET", endpoint, { signal: options.signal });
    return arrayOf(body, endpoint, status);
  }
  /**
   * The flat list of payment options the customer chooses from — one per
   * method across every gateway (Card, Klarna, Apple Pay, PayPal, offline …),
   * not one per gateway. Each carries a `kind` describing how to complete it.
   * Render these; do not surface the gateway `type` as a choice.
   *
   * The cart is fetched alongside the gateways: its `features` decide
   * `stripe.linkInCardElement`, which the wallet helpers use to keep Link from
   * masking Apple/Google Pay in Payment Requests.
   */
  async paymentOptions(options = {}) {
    const [methods, features] = await Promise.all([
      this.paymentMethods(options),
      this.cart.get(options).then((cart) => Array.isArray(cart.features) ? cart.features : []).catch(() => [])
    ]);
    return toPaymentOptions(methods, { features });
  }
  /**
   * Checks a Place Order body against a gateway's `payload` rules from
   * paymentMethods() and returns the dotted paths of required fields that are
   * missing or empty. Run it BEFORE opening a wallet sheet — the sheet opens
   * instantly, and a missing required field otherwise surfaces as a 422 only
   * after the shopper confirms payment. Only plain `required` rules are
   * evaluated client-side (conditional rules need server state); the server
   * stays the source of truth.
   */
  validateOrder(input, rules) {
    const missing = [];
    for (const [path, fieldRules] of Object.entries(rules ?? {})) {
      if (!fieldRules.includes("required")) {
        continue;
      }
      const value = path.split(".").reduce(
        (node, key) => typeof node === "object" && node !== null ? node[key] : void 0,
        input
      );
      if (value === void 0 || value === null || value === "") {
        missing.push(path);
      }
    }
    return missing;
  }
  /**
   * Places the order. Concurrent calls on this instance are rejected while one
   * is in flight (double-click protection); cross-tab / multi-instance safety
   * relies on the idempotency key. On payment.state === 'success' the stored
   * cart guid is cleared automatically: the cart is finalized and must not be reused.
   */
  async placeOrder(input, options = {}) {
    if ((input.payment_method === "stripe" || input.payment_method === "test-stripe") && !input.stripe_payment_method) {
      throw new CartGenieError(
        'Stripe payments require stripe_payment_method in the Place Order body: a PaymentMethod "pm_\u2026" id from Stripe.js for card and wallet options, or the literal method key (e.g. "klarna") for redirect options. There is no pay-after-order path. See the SDK docs, "Payment options".',
        0
      );
    }
    if (this.placing) {
      throw new CartGenieError(
        "A checkout request is already in flight for this cart \u2014 wait for it to settle before retrying.",
        0
      );
    }
    this.placing = true;
    try {
      const endpoint = `/cart/${this.cart.encodedGuid()}/checkout`;
      const { status, body } = await this.http.requestRaw("POST", endpoint, {
        body: input,
        headers: options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : void 0
      });
      const result = placeOrderResultOf(body, endpoint, status);
      if (result.payment?.state === "success") {
        this.cart.reset();
      }
      return result;
    } finally {
      this.placing = false;
    }
  }
};

// src/resources/orders.ts
var Orders = class {
  constructor(http) {
    this.http = http;
  }
  /** Fetch an order by its id (e.g. from a confirmation deep-link or webhook payload). */
  async get(orderId, options = {}) {
    const endpoint = `/order/${encodeURIComponent(String(orderId))}`;
    const { status, body } = await this.http.requestRaw("GET", endpoint, { signal: options.signal });
    return objectOf(body, endpoint, status);
  }
};

// src/resources/products.ts
var MEASUREMENT_FIELDS = ["height", "length", "width", "weight"];
function withDisplayMeasurements(product) {
  for (const variant of product.variants ?? []) {
    for (const field of MEASUREMENT_FIELDS) {
      const raw = variant[field];
      if (typeof raw === "number") {
        variant[field] = Math.round(raw) / 100;
      }
    }
  }
  return product;
}
function withDisplayMeasurementsPage(page) {
  page.data.forEach(withDisplayMeasurements);
  return page;
}
var Products = class {
  constructor(http) {
    this.http = http;
  }
  /** Cursor-paginated catalog listing (headless stores). Follow meta.next_cursor for more pages. */
  async list(options = {}) {
    const { status, body } = await this.http.requestRaw("GET", "/products", {
      query: {
        limit: options.limit,
        cursor: options.cursor,
        q: options.q,
        category: options.category,
        sort: options.sort,
        max_price: options.maxPrice,
        cart: options.cart
      },
      signal: options.signal
    });
    return withDisplayMeasurementsPage(productsOf(body, "/products", status));
  }
  /** Fetch specific products by slug (exempt from the catalog rate limit). */
  async bySlugs(slugs, options = {}) {
    const requestedSlugs = slugs.filter((slug) => slug.trim() !== "");
    if (requestedSlugs.length === 0) {
      if (options.signal?.aborted) {
        throw new CartGenieNetworkError("CartGenie product lookup was aborted", options.signal.reason);
      }
      return { data: [] };
    }
    const { status, body } = await this.http.requestRaw("GET", "/products", {
      query: { slugs: requestedSlugs.join(","), cart: options.cart },
      signal: options.signal
    });
    return withDisplayMeasurementsPage(productsOf(body, "/products", status));
  }
  async get(slug, options = {}) {
    const endpoint = `/product/${encodeURIComponent(slug)}`;
    const { status, body } = await this.http.requestRaw("GET", endpoint, {
      query: { cart: options.cart },
      signal: options.signal
    });
    return withDisplayMeasurements(productOf(body, endpoint, status));
  }
};

// src/storage.ts
var KEY_PREFIX = "cartgenie.cart.guid";
function memoryStorage() {
  let memory = null;
  return {
    get: () => memory,
    set: (guid) => {
      memory = guid;
    },
    clear: () => {
      memory = null;
    }
  };
}
function defaultStorage(namespace = "") {
  const key = namespace ? `${KEY_PREFIX}.${namespace}` : KEY_PREFIX;
  const memory = memoryStorage();
  let usable = true;
  const attempt = (operation, fallback) => {
    if (!usable) {
      return fallback;
    }
    try {
      return operation();
    } catch {
      usable = false;
      return fallback;
    }
  };
  return {
    get: () => {
      const stored = attempt(() => localStorage.getItem(key), null);
      if (!usable) {
        return memory.get();
      }
      if (stored !== null) {
        memory.set(stored);
      }
      return stored;
    },
    set: (guid) => {
      memory.set(guid);
      attempt(() => localStorage.setItem(key, guid), void 0);
    },
    clear: () => {
      memory.clear();
      attempt(() => localStorage.removeItem(key), void 0);
    }
  };
}

// src/checkout-return.ts
function parseCheckoutReturn(search) {
  const params = new URLSearchParams(search);
  const status = params.get("cartgenie_return");
  if (status !== "success" && status !== "cancel") {
    return null;
  }
  return { status, cartGuid: params.get("cart") };
}

// src/wallets.ts
function walletRequestArgs(option) {
  const options = option.data?.options;
  return {
    // paymentRequest() throws on a lowercase country, and the throw is easy
    // to swallow — wallets then silently vanish. Force the correct case here.
    country: String(options?.country ?? "US").toUpperCase(),
    currency: String(options?.currency ?? "usd").toLowerCase()
  };
}
function disabledWallets(option) {
  return option.stripe?.disableLink || option.stripe?.linkInCardElement ? { disableWallets: ["link"] } : {};
}
var probeCache = /* @__PURE__ */ new WeakMap();
async function probeWalletSupport(stripe, options) {
  const walletOptions = options.filter((option) => option.kind === "stripe-wallet");
  if (walletOptions.length === 0) {
    return options;
  }
  const args = walletRequestArgs(walletOptions[0]);
  const disable = disabledWallets(walletOptions[0]);
  const cacheKey = `${args.country}|${args.currency}|${"disableWallets" in disable ? "no-link" : "all"}`;
  let byArgs = probeCache.get(stripe);
  if (!byArgs) {
    byArgs = /* @__PURE__ */ new Map();
    probeCache.set(stripe, byArgs);
  }
  let probe = byArgs.get(cacheKey);
  if (!probe) {
    probe = (async () => {
      const request = stripe.paymentRequest({
        country: args.country,
        currency: args.currency,
        total: { label: "Detect", amount: 1 },
        ...disable
      });
      return request.canMakePayment();
    })().catch((error) => {
      probeCache.get(stripe)?.delete(cacheKey);
      console.warn("[cartgenie] wallet probe failed \u2014 hiding wallet options", error);
      return null;
    });
    byArgs.set(cacheKey, probe);
  }
  const capability = await probe;
  return options.filter(
    (option) => option.kind !== "stripe-wallet" || capability !== null && option.wallet !== void 0 && capability[option.wallet] === true
  );
}
async function payWithWallet(stripe, option, order, placeOrder) {
  if (option.kind !== "stripe-wallet" || !option.wallet) {
    throw new CartGenieError(
      `payWithWallet() needs a stripe-wallet option; got kind "${option.kind}" (${option.id}). Card and redirect options go through placeOrder() directly.`,
      0
    );
  }
  const walletOptions = option.data?.options;
  if (!walletOptions?.total) {
    throw new CartGenieError(
      `The ${option.id} option carries no wallet total \u2014 re-read paymentOptions() for the current cart.`,
      0
    );
  }
  const request = stripe.paymentRequest({
    ...walletOptions,
    ...walletRequestArgs(option),
    ...disabledWallets(option)
  });
  const settled = new Promise((resolve, reject) => {
    request.on("paymentmethod", (ev) => {
      void (async () => {
        try {
          const result = await placeOrder({
            ...order,
            customer_email: order.customer_email || ev.payerEmail || "",
            customer_name: order.customer_name || ev.payerName || void 0,
            payment_method: option.gateway,
            stripe_payment_method: ev.paymentMethod.id
          });
          const paid = result.payment?.state === "success" || result.payment?.state === "redirect";
          ev.complete(paid ? "success" : "fail");
          resolve(result);
        } catch (error) {
          ev.complete("fail");
          reject(error);
        }
      })();
    });
    request.on("cancel", () => {
      reject(new CartGenieError("The shopper closed the wallet sheet without paying.", 0));
    });
  });
  const capability = await request.canMakePayment();
  if (!capability || capability[option.wallet] !== true) {
    throw new CartGenieError(
      `The ${option.wallet} wallet is not available on this device \u2014 filter options through probeWalletSupport() before rendering.`,
      0
    );
  }
  request.show();
  return settled;
}

// src/account-view.ts
function mountAccountView(root, account, options, render, login = false) {
  const document = root.ownerDocument;
  const browser = document.defaultView;
  if (!browser) throw new Error("Account components require a browser document.");
  let active;
  let callback = options.callback === void 0 ? captureAccountAuthorization(browser) : options.callback;
  let sessionVisible = false;
  let checking = false;
  root.classList.add("cg-account");
  const clear = () => {
    active?.abort();
    sessionVisible = false;
    root.replaceChildren();
  };
  const load = async () => {
    clear();
    const controller = new AbortController();
    active = controller;
    const status = element(document, "p", "Checking your account\u2026", "cg-account-status");
    status.setAttribute("role", "status");
    const content = element(document, "div", "", "cg-account-content");
    const view = {
      account,
      document,
      browser,
      content,
      status,
      signal: controller.signal,
      options,
      run: (button, work) => {
        if (button.disabled || view.signal.aborted) return;
        button.disabled = true;
        status.textContent = "";
        void work().catch((error) => showFailure(view, error)).finally(() => {
          if (!view.signal.aborted) button.disabled = false;
        });
      }
    };
    root.append(status, content);
    const attempt = callback;
    callback = null;
    try {
      const auth = account.browserAuth(browser);
      const result = await auth.complete(attempt);
      if (view.signal.aborted) return;
      if (result === "authenticated" || account.hasSession) {
        await account.session({ signal: view.signal });
        if (view.signal.aborted) return;
        if (login) {
          if (options.onAuthenticated) options.onAuthenticated();
          else navigate(view, options.ordersPath ?? "/account/orders");
          return;
        }
        root.prepend(accountNav(view));
        sessionVisible = true;
        status.textContent = "";
        await render(view);
        return;
      }
      if (result === "no-callback") {
        await auth.start();
        return;
      }
      status.textContent = result === "invalid" ? "The sign-in request expired. Try again." : "";
      if (login) await render(view);
      else content.append(signInLink(view));
    } catch (error) {
      if (view.signal.aborted) return;
      showFailure(view, error);
      if (login && !account.hasSession) await render(view);
      else if (!content.hasChildNodes()) content.append(signInLink(view));
    }
  };
  const onPageShow = (event) => {
    if (event.persisted) void load();
  };
  const showSignedOut = () => {
    clear();
    const link = element(document, "a", "Sign in to your account");
    link.href = storefrontUrl(browser, options.loginPath ?? "/account/login").href;
    root.append(link);
  };
  const checkSession = async () => {
    if (document.hidden || !sessionVisible || checking || !active) return;
    const { signal } = active;
    checking = true;
    try {
      await account.session({ signal });
    } catch (error) {
      if (!signal.aborted && error instanceof CartGenieError && error.status === 401) showSignedOut();
    } finally {
      checking = false;
    }
  };
  const stopWatching = login ? void 0 : account.watchLogout(browser, showSignedOut);
  browser.addEventListener("pagehide", clear);
  browser.addEventListener("pageshow", onPageShow);
  browser.addEventListener("focus", checkSession);
  document.addEventListener("visibilitychange", checkSession);
  void load();
  return () => {
    browser.removeEventListener("pagehide", clear);
    browser.removeEventListener("pageshow", onPageShow);
    browser.removeEventListener("focus", checkSession);
    document.removeEventListener("visibilitychange", checkSession);
    stopWatching?.();
    clear();
  };
}
function accountNav(view) {
  const nav = element(view.document, "nav", "", "cg-account-nav");
  nav.setAttribute("aria-label", "Account");
  nav.append(
    internalLink(view, "Orders", view.options.ordersPath ?? "/account/orders"),
    internalLink(view, "Subscriptions", view.options.subscriptionsPath ?? "/account/subscriptions"),
    internalLink(view, "Addresses", view.options.addressesPath ?? "/account/addresses")
  );
  const logout = element(view.document, "button", "Sign out");
  logout.type = "button";
  logout.addEventListener("click", () => view.run(logout, async () => {
    view.content.replaceChildren();
    await view.account.logout({ signal: view.signal });
    navigate(view, view.options.loginPath ?? "/account/login");
  }));
  nav.append(logout);
  return nav;
}
function signInLink(view) {
  return internalLink(view, "Sign in to your account", view.options.loginPath ?? "/account/login");
}
function showFailure(view, error) {
  if (view.signal.aborted) return;
  if (error instanceof CartGenieError && error.status === 401) {
    view.content.replaceChildren(signInLink(view));
    view.status.textContent = "Sign in to your account to continue.";
    return;
  }
  view.status.textContent = accountError(error);
}
function accountError(error) {
  if (error instanceof CartGenieError) {
    if (error.code === "renewal_group_too_large") return "Clear the related subscriptions checkbox and update this subscription on its own.";
    if (error.status === 404) return "This information is unavailable.";
    if (error.status === 409) return "This information changed. Review the details and try again.";
    if (error.status === 422) return "Check the details and try again.";
    if (error.status === 429) return "Please wait before trying again.";
  }
  return "We could not finish your request. Try again.";
}
function element(document, tag, text = "", className = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function internalLink(view, label, path) {
  const url = storefrontUrl(view.browser, path);
  const link = element(view.document, "a", label);
  link.href = url.href;
  return link;
}
function navigate(view, path) {
  if (!view.signal.aborted) view.browser.location.assign(storefrontUrl(view.browser, path).href);
}
function storefrontUrl(browser, path) {
  const url = new URL(path, browser.location.href);
  if (url.origin !== browser.location.origin || url.username || url.password) {
    throw new Error("Account pages must use the current storefront origin.");
  }
  return url;
}
function externalLink(view, label, address) {
  const url = externalUrl(address);
  if (!url) return null;
  const anchor = element(view.document, "a", label);
  anchor.href = url.href;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  return anchor;
}
function image(view, address, title) {
  const url = externalUrl(address);
  if (!url) return null;
  const node = element(view.document, "img");
  node.src = url.href;
  node.alt = title;
  node.loading = "lazy";
  node.referrerPolicy = "no-referrer";
  return node;
}
function externalUrl(address) {
  if (!address) return null;
  try {
    const url = new URL(address);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}
function dateLabel(date, ...timeZones) {
  if (!date) return "";
  const value = new Date(date);
  if (!Number.isFinite(value.getTime())) return "";
  for (const timeZone of timeZones) {
    if (!timeZone) continue;
    try {
      return value.toLocaleDateString(void 0, { timeZone });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return value.toLocaleDateString();
}
function stateLabel(state) {
  if (state === "partial") return "Partially fulfilled";
  const label = state.replace(/[-_]/g, " ");
  return label.slice(0, 1).toUpperCase() + label.slice(1);
}
function term(list, name, value) {
  if (value === null || value === void 0 || value === "") return null;
  const description = element(list.ownerDocument, "dd", String(value));
  list.append(element(list.ownerDocument, "dt", name), description);
  return description;
}

// src/account-subscription-components.ts
var renewalLabels = {
  skip_next: "Skip next renewal",
  reschedule: "Change renewal date"
};
var controlLabels = {
  pause: "Pause",
  resume: "Resume",
  cancel: "Cancel subscription"
};
function subscriptionCard(view, initial, titleTag = "h2") {
  const card = element(view.document, "article", "", "cg-account-subscription");
  const render = (subscription) => {
    const inline = titleTag === "h4";
    const heading = element(view.document, titleTag, inline ? "Subscription" : subscription.name);
    const thumbnail = inline ? null : image(view, subscription.image_url, subscription.name);
    const fields = element(view.document, "dl");
    if (!inline) {
      for (const option of subscription.options) term(fields, option.name, option.value);
      term(fields, "Quantity", subscription.quantity);
    }
    term(fields, "Status", stateLabel(subscription.status));
    const closed = subscription.status === "canceled" || subscription.status === "ended";
    const renewalPrice = closed ? null : subscriptionRenewalPrice(subscription);
    term(
      fields,
      renewalPrice === null ? "Price at purchase" : "Renewal price",
      renewalPrice ?? money(subscription.amount, subscription.currency, subscription.currency_minor_digits)
    );
    term(fields, "Frequency", subscription.formatted_interval);
    term(fields, "Last billed", dateLabel(subscription.last_billed_at, subscription.store_timezone));
    const nextRenewal = closed ? null : term(fields, "Next renewal", dateLabel(subscription.next_renewal_at, subscription.store_timezone));
    term(fields, "Payments left", subscription.term_remaining);
    term(fields, "Ends", dateLabel(subscription.ends_at, subscription.store_timezone));
    const actions = element(view.document, "div", "", "cg-account-actions");
    const panel = element(view.document, "div");
    const apply = async (action) => {
      const changed = await view.account.controlSubscription(subscription.ref, action, { signal: view.signal });
      if (!view.signal.aborted) render(changed);
    };
    const cancel = () => {
      const prompt = element(view.document, "p", "Cancel this subscription and stop future renewals?");
      const confirm = actionButton(view, "Confirm cancellation", (button) => view.run(button, () => apply("cancel")));
      const dismiss = actionButton(view, "Keep subscription", () => {
        panel.replaceChildren();
        actions.hidden = false;
      });
      actions.hidden = true;
      panel.replaceChildren(prompt, confirm, dismiss);
      confirm.focus();
    };
    for (const action of subscription.actions) {
      if (action === "update-payment") {
        actions.append(actionButton(view, "Update payment", (button) => view.run(button, async () => {
          const url = await view.account.paymentPortalUrl(subscription.ref, { signal: view.signal });
          if (!view.signal.aborted) view.browser.location.assign(url);
        })));
      } else if (action === "cancel") {
        actions.append(actionButton(view, controlLabels.cancel, cancel));
      } else if (action === "pause" || action === "resume") {
        actions.append(actionButton(view, controlLabels[action], (button) => view.run(button, () => apply(action))));
      } else if (action === "skip_next" || action === "reschedule") {
        actions.append(actionButton(view, renewalLabels[action], () => {
          actions.hidden = true;
          panel.replaceChildren(renewalForm(view, subscription, action, () => {
            panel.replaceChildren();
            actions.hidden = false;
          }, (target) => {
            if (nextRenewal) nextRenewal.textContent = dateLabel(target, subscription.store_timezone);
          }));
        }));
      }
    }
    card.replaceChildren(heading, ...thumbnail ? [thumbnail] : [], fields, actions, panel);
  };
  render(initial);
  return card;
}
function renewalForm(view, subscription, action, close, updateDate) {
  const panel = element(view.document, "section", "", "cg-account-renewal");
  const form = element(view.document, "form");
  const inputs = element(view.document, "fieldset");
  inputs.append(element(view.document, "legend", renewalLabels[action]));
  const date = action === "reschedule" ? element(view.document, "input") : null;
  if (date) {
    const label = element(view.document, "label", "New renewal date");
    date.type = "date";
    date.required = true;
    label.append(date);
    inputs.append(label);
  }
  const related = element(view.document, "input");
  related.type = "checkbox";
  related.checked = true;
  const relatedLabel = element(view.document, "label");
  relatedLabel.append(related, "Include eligible subscriptions with the same renewal date");
  relatedLabel.hidden = true;
  const review = element(view.document, "button", "Review change");
  review.type = "submit";
  inputs.append(relatedLabel, review);
  form.append(inputs);
  const output = element(view.document, "section", "", "cg-account-renewal-result");
  output.setAttribute("aria-live", "polite");
  let pending = false;
  let needsRetry = false;
  inputs.addEventListener("change", () => output.replaceChildren());
  const confirmButton = (label, preview) => actionButton(view, label, (button) => view.run(button, () => confirm(preview)));
  const showPreview = (preview, message) => {
    if (preview.include_related) relatedLabel.hidden = preview.items.length <= 1;
    const summary = renewalSummary(view, preview.items, preview.store_timezone, subscription.store_timezone);
    output.replaceChildren(summary, confirmButton("Confirm", preview));
    if (message) output.prepend(element(view.document, "p", message));
  };
  const confirm = async (preview) => {
    pending = true;
    needsRetry = false;
    inputs.disabled = true;
    try {
      const result = await view.account.confirmRenewal(subscription.ref, preview, { signal: view.signal });
      if (view.signal.aborted) return;
      const summary = renewalSummary(view, result.items, result.store_timezone, subscription.store_timezone);
      output.replaceChildren(summary);
      const updated = result.items.find((item) => item.subscription_ref === subscription.ref && item.status === "succeeded");
      if (updated) updateDate(updated.target_renewal_at);
      needsRetry = result.items.some((item) => item.status === "unknown");
    } catch (error) {
      if (view.signal.aborted) return;
      if (error instanceof CartGenieError && error.status === 401) throw error;
      if (error instanceof CartGenieError && error.status === 409 && error.code !== "subscription_action_in_progress") {
        const fresh = error.data;
        if (error.code === "renewal_quote_changed" && Array.isArray(fresh?.items)) {
          showPreview(fresh, "The renewal details changed. Review the updated dates before confirming.");
        } else {
          output.replaceChildren(element(view.document, "p", accountError(error)));
        }
        return;
      }
      if (error instanceof CartGenieError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429 && error.code !== "subscription_action_in_progress") {
        output.replaceChildren(element(view.document, "p", accountError(error)));
        return;
      }
      needsRetry = true;
      output.replaceChildren(element(view.document, "p", "We could not verify the result. Retry the same confirmation."));
    } finally {
      pending = false;
      inputs.disabled = needsRetry;
      if (needsRetry && !view.signal.aborted) output.append(confirmButton("Retry this confirmation", preview));
    }
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (pending || needsRetry) return;
    view.run(review, async () => {
      const input = action === "reschedule" ? { action, include_related: related.checked, renewal_date: date?.value ?? "" } : { action, include_related: related.checked };
      pending = true;
      inputs.disabled = true;
      output.replaceChildren();
      try {
        const preview = await view.account.previewRenewal(subscription.ref, input, { signal: view.signal });
        if (!view.signal.aborted) showPreview(preview);
      } catch (error) {
        if (error instanceof CartGenieError && error.status === 401) throw error;
        if (error instanceof CartGenieError && error.code === "renewal_group_too_large") relatedLabel.hidden = false;
        if (!view.signal.aborted) output.append(element(view.document, "p", accountError(error)));
      } finally {
        pending = false;
        inputs.disabled = false;
      }
    });
  });
  related.addEventListener("change", () => output.replaceChildren());
  panel.append(form, output, actionButton(view, "Close", () => {
    if (pending || needsRetry) {
      view.status.textContent = "Check the renewal result before closing.";
      return;
    }
    close();
  }));
  return panel;
}
function renewalSummary(view, items, timezone, subscriptionTimeZone) {
  const list = element(view.document, "ul");
  for (const item of items) {
    const line = element(view.document, "li");
    const fields = element(view.document, "dl");
    line.append(element(view.document, "strong", item.name), fields);
    term(fields, "Previous renewal", dateLabel(item.previous_renewal_at, timezone, subscriptionTimeZone));
    term(fields, "New renewal", dateLabel(item.target_renewal_at, timezone, subscriptionTimeZone));
    if ("status" in item) term(fields, "Result", item.message ?? stateLabel(item.status));
    list.append(line);
  }
  return list;
}
function subscriptionRenewalPrice(subscription) {
  const amount = subscription.renewal_amount;
  return typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0 ? money(amount, subscription.currency, subscription.currency_minor_digits) : null;
}
function money(amount, currency, minorDigits) {
  return new Intl.NumberFormat(void 0, {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: minorDigits,
    maximumFractionDigits: minorDigits
  }).format(amount / 10 ** minorDigits);
}
function actionButton(view, label, run) {
  const button = element(view.document, "button", label);
  button.type = "button";
  button.addEventListener("click", () => run(button));
  return button;
}

// src/account-components.ts
function mountAccountLogin(root, account, options = {}) {
  return mountAccountView(root, account, options, (view) => {
    const form = element(view.document, "form");
    const label = element(view.document, "label", "Email address");
    const email = element(view.document, "input");
    email.type = "email";
    email.name = "email";
    email.required = true;
    email.autocomplete = "email";
    label.append(email);
    const send = element(view.document, "button", "Email me a sign-in link");
    send.type = "submit";
    form.append(label, send);
    const availableAt = /* @__PURE__ */ new Map();
    const currentEmail = () => email.value.trim().toLowerCase();
    let timer = 0;
    let sending = false;
    const updateSend = () => {
      view.browser.clearTimeout(timer);
      const seconds = Math.ceil(((availableAt.get(currentEmail()) ?? 0) - Date.now()) / 1e3);
      send.disabled = sending || seconds > 0;
      send.textContent = seconds > 0 ? `Resend available in ${seconds}s` : availableAt.has(currentEmail()) ? "Resend sign-in link" : "Email me a sign-in link";
      if (seconds > 0) timer = view.browser.setTimeout(updateSend, 1e3);
    };
    view.signal.addEventListener("abort", () => view.browser.clearTimeout(timer), { once: true });
    email.addEventListener("input", updateSend);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (send.disabled || view.signal.aborted) return;
      const address = currentEmail();
      sending = true;
      updateSend();
      try {
        await account.requestLoginLink(address, { signal: view.signal });
        if (view.signal.aborted) return;
        availableAt.set(address, Date.now() + 6e4);
        view.status.textContent = "If your email matches a past order, check your inbox for the sign-in link.";
      } catch (error) {
        if (!view.signal.aborted) view.status.textContent = accountError(error);
      } finally {
        sending = false;
        if (!view.signal.aborted) updateSend();
      }
    });
    view.content.append(element(view.document, "h1", "Sign in"), form);
  }, true);
}
function mountAccountOrders(root, account, options = {}) {
  return mountAccountView(root, account, options, async (view) => {
    const list = element(view.document, "div", "", "cg-account-list");
    const more = element(view.document, "button", "Load more");
    more.type = "button";
    let nextPage = 1;
    const load = async () => {
      if (nextPage === null) return;
      const page = await account.listOrders({ page: nextPage, signal: view.signal });
      if (view.signal.aborted) return;
      page.data.forEach((order) => list.append(orderCard(view, order)));
      if (nextPage === 1 && page.data.length === 0) list.append(element(view.document, "p", "No orders yet."));
      nextPage = page.next_page;
      more.hidden = nextPage === null;
    };
    more.hidden = true;
    more.addEventListener("click", () => view.run(more, load));
    view.content.append(element(view.document, "h1", "Orders"), list, more);
    await load();
  });
}
function orderCard(view, order) {
  const card = element(view.document, "article", "", "cg-account-order");
  const title = element(view.document, "h2");
  const path = view.options.orderPath?.(order.ref) ?? `/account/order?id=${encodeURIComponent(order.ref)}`;
  title.append(internalLink(view, `Order ${order.number}`, path));
  card.append(title, orderSummary(view, order));
  const images = element(view.document, "div", "", "cg-account-images");
  for (const item of order.items) {
    const node = image(view, item.image_url, item.title);
    if (node) images.append(node);
  }
  if (images.hasChildNodes()) card.append(images);
  const tracking = externalLink(view, "Track latest shipment", order.tracking_url);
  if (tracking) card.append(tracking);
  return card;
}
function orderSummary(view, order) {
  const fields = element(view.document, "dl");
  term(fields, "Date", dateLabel(order.placed_at));
  term(fields, "Order status", stateLabel(order.status));
  term(fields, "Payment status", stateLabel(order.payment_status));
  term(fields, "Total", order.formatted_total);
  return fields;
}
function mountAccountOrder(root, account, ref, options = {}) {
  return mountAccountView(root, account, options, async (view) => {
    const order = await account.getOrder(ref, { signal: view.signal });
    if (view.signal.aborted) return;
    view.content.append(element(view.document, "h1", `Order ${order.number}`), orderSummary(view, order));
    renderShipments(view, order);
    renderOrderItems(view, order);
    renderOrderDetails(view, order);
  });
}
function renderShipments(view, order) {
  if (order.shipments.length === 0) return;
  const section = element(view.document, "section", "", "cg-account-shipments");
  section.append(element(view.document, "h2", "Shipments"));
  for (const shipment of order.shipments) {
    const card = element(view.document, "article");
    const fields = element(view.document, "dl");
    term(fields, "Shipped", dateLabel(shipment.date));
    term(fields, "Carrier", shipment.carrier);
    term(fields, "Tracking number", shipment.tracking_number);
    card.append(fields);
    const tracking = externalLink(view, "Track shipment", shipment.tracking_url);
    if (tracking) card.append(tracking);
    const images = element(view.document, "div", "", "cg-account-images");
    for (const item of shipment.images) {
      const node = image(view, item.url, item.alt);
      if (node) images.append(node);
    }
    if (images.hasChildNodes()) card.append(images);
    section.append(card);
  }
  view.content.append(section);
}
function renderOrderItems(view, order) {
  const section = element(view.document, "section", "", "cg-account-items");
  section.append(element(view.document, "h2", "Items"));
  for (const item of order.items) {
    const card = element(view.document, "article");
    const title = element(view.document, "h3");
    const product = externalLink(view, item.title, item.product_url);
    if (product) title.append(product);
    else title.textContent = item.title;
    card.append(title);
    const thumbnail = image(view, item.image_url, item.title);
    if (thumbnail) card.append(thumbnail);
    const fields = element(view.document, "dl");
    for (const option of item.options) term(fields, option.name, option.value);
    term(fields, "Quantity", item.quantity);
    term(fields, "Total", item.formatted_total);
    card.append(fields);
    for (const url of item.download_urls ?? []) {
      const download = externalLink(view, "Download", url);
      if (download) card.append(download);
    }
    if (item.can_reorder) {
      const reorder = element(view.document, "button", "Reorder");
      reorder.type = "button";
      reorder.addEventListener("click", () => view.run(reorder, async () => {
        await view.account.reorder(order.ref, item.ref, { signal: view.signal });
        if (!view.signal.aborted) view.status.textContent = "Added to your cart.";
      }));
      card.append(reorder);
    }
    if (item.subscription) card.append(subscriptionCard(view, item.subscription, "h4"));
    section.append(card);
  }
  view.content.append(section);
}
function renderOrderDetails(view, order) {
  const totals = element(view.document, "dl");
  term(totals, "Subtotal", order.totals.subtotal);
  term(totals, order.totals.discount_code ? `Discount (${order.totals.discount_code})` : "Discount", order.totals.discount);
  term(totals, "Shipping", order.totals.shipping);
  term(totals, "Taxes", order.totals.taxes);
  term(totals, "Total", order.totals.total);
  term(totals, "Refunded", order.totals.refund);
  const customer = element(view.document, "dl", "", "cg-account-customer");
  term(customer, "Email", order.customer.email);
  term(customer, "Phone", order.customer.phone);
  term(customer, "Payment method", order.customer.payment_method);
  addressTerm(customer, "Address for shipping", order.customer.shipping_address);
  term(customer, "Shipping method", order.customer.shipping_method);
  addressTerm(customer, "Address for billing", order.customer.billing_address);
  view.content.append(
    element(view.document, "h2", "Order totals"),
    totals,
    element(view.document, "h2", "Order details"),
    customer
  );
}
function addressTerm(list, name, address) {
  const value = term(list, name, address);
  if (value) {
    value.classList.add("cg-account-address-text");
    value.style.whiteSpace = "pre-line";
  }
}
function mountAccountSubscriptions(root, account, options = {}) {
  return mountAccountView(root, account, options, async (view) => {
    const list = element(view.document, "div", "", "cg-account-list");
    const more = element(view.document, "button", "Load more");
    more.type = "button";
    let nextPage = 1;
    const load = async () => {
      if (nextPage === null) return;
      const page = await account.listSubscriptions({ page: nextPage, signal: view.signal });
      if (view.signal.aborted) return;
      page.data.forEach((subscription) => list.append(subscriptionCard(view, subscription)));
      if (nextPage === 1 && page.data.length === 0) list.append(element(view.document, "p", "No subscriptions yet."));
      nextPage = page.next_page;
      more.hidden = nextPage === null;
    };
    more.hidden = true;
    more.addEventListener("click", () => view.run(more, load));
    view.content.append(element(view.document, "h1", "Subscriptions"), list, more);
    await load();
  });
}
var addressFields = [
  ["name", "Name", "name"],
  ["phone", "Phone", "tel"],
  ["address_line_one", "Street address", "address-line1"],
  ["address_line_two", "Apartment, suite, etc.", "address-line2"],
  ["city", "City", "address-level2"],
  ["state", "State or province", "address-level1"],
  ["postal_code", "Postal code", "postal-code"],
  ["country", "Country code", "country"]
];
function mountAccountAddresses(root, account, options = {}) {
  return mountAccountView(root, account, options, async (view) => {
    const addresses = await account.getAddresses({ signal: view.signal });
    if (view.signal.aborted) return;
    view.content.append(
      element(view.document, "h1", "Saved addresses"),
      addressForm(view, "shipping_address", addresses.shipping_address),
      addressForm(view, "billing_address", addresses.billing_address)
    );
  });
}
var addressFormId = 0;
function addressForm(view, key, initial) {
  const purpose = key === "shipping_address" ? "shipping" : "billing";
  const form = element(view.document, "form", "", "cg-account-address");
  const fieldset = element(view.document, "fieldset");
  fieldset.append(element(view.document, "legend", purpose === "shipping" ? "Shipping address" : "Billing address"));
  const id = ++addressFormId;
  const inputs = addressFields.map(([name, label, auto]) => {
    const field = element(view.document, "label", label);
    const input = element(view.document, "input");
    input.name = name;
    input.setAttribute("autocomplete", `${purpose} ${auto}`);
    input.value = initial?.[name] ?? "";
    if (name === "phone") input.type = "tel";
    if (name === "country") {
      input.pattern = "[A-Za-z]{2}";
      input.maxLength = 2;
      input.placeholder = "US";
    }
    const error = element(view.document, "p", "", "cg-account-field-error");
    error.id = `cg-account-${purpose}-${id}-${name}-error`;
    error.hidden = true;
    input.setAttribute("aria-describedby", error.id);
    const showError = (message = "") => {
      error.textContent = message;
      error.hidden = !message;
      if (message) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    };
    input.addEventListener("input", () => showError());
    field.append(input);
    fieldset.append(field, error);
    return { name, input, showError };
  });
  const save = element(view.document, "button", "Save address");
  save.type = "submit";
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    view.run(save, async () => {
      const address = {};
      for (const { name, input, showError } of inputs) {
        showError();
        const value = input.value.trim();
        address[name] = name === "country" ? value.toUpperCase() || null : value || null;
      }
      try {
        const saved = await view.account.updateAddresses({ [key]: address }, { signal: view.signal });
        if (view.signal.aborted) return;
        for (const { name, input } of inputs) input.value = saved[key]?.[name] ?? "";
        view.status.textContent = "Address saved.";
      } catch (error) {
        if (view.signal.aborted) return;
        if (!(error instanceof CartGenieError && error.isValidationError)) throw error;
        let firstInvalid;
        for (const { name, input, showError } of inputs) {
          const message = error.errors[`${key}.${name}`]?.[0];
          if (message) {
            showError(message);
            firstInvalid ?? (firstInvalid = input);
          }
        }
        if (!firstInvalid) throw error;
        firstInvalid.focus();
      }
    });
  });
  fieldset.append(save);
  form.append(fieldset);
  return form;
}

// src/index.ts
var DEFAULT_BASE_URL = "https://dash.cartgenie.com/api";
var CartGenie = class {
  constructor(config) {
    const baseUrl = config.baseUrl ?? DEFAULT_BASE_URL;
    const http = new Http({
      baseUrl,
      apiKey: config.apiKey,
      fetch: config.fetch
    });
    const namespace = fingerprint(`${baseUrl}|${config.apiKey}`);
    const storage = config.storage ?? defaultStorage(namespace);
    this.products = new Products(http);
    this.categories = new Categories(http);
    this.cart = new CartResource(http, storage);
    this.checkout = new Checkout(http, this.cart);
    this.orders = new Orders(http);
    this.account = new Account(http, this.cart, namespace, new URL(baseUrl).origin);
  }
};
function fingerprint(value) {
  let hash = 5381;
  for (let index = 0; index < value.length; index++) {
    hash = (hash << 5) + hash + value.charCodeAt(index) | 0;
  }
  return Math.abs(hash).toString(36);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CartGenie,
  CartGenieError,
  CartGenieNetworkError,
  CartGenieProtocolError,
  DEFAULT_BASE_URL,
  captureAccountAuthorization,
  defaultStorage,
  mountAccountAddresses,
  mountAccountLogin,
  mountAccountOrder,
  mountAccountOrders,
  mountAccountSubscriptions,
  parseCheckoutReturn,
  payWithWallet,
  probeWalletSupport,
  toPaymentOptions
});
