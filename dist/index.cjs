"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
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

// src/index.ts
var index_exports = {};
__export(index_exports, {
  CartGenie: () => CartGenie,
  CartGenieError: () => CartGenieError,
  CartGenieNetworkError: () => CartGenieNetworkError,
  CartGenieProtocolError: () => CartGenieProtocolError,
  DEFAULT_BASE_URL: () => DEFAULT_BASE_URL,
  defaultStorage: () => defaultStorage,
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
    this.cause = options.cause;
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
          ...options.headers ?? {}
        },
        body: options.body !== void 0 ? JSON.stringify(options.body) : void 0,
        signal: options.signal
      });
    } catch (cause) {
      throw new CartGenieNetworkError(`CartGenie request to ${url.pathname} failed without an HTTP response`, cause);
    }
    if (response.status === 204 && options.allowNoContent) {
      return { status: response.status, body: void 0 };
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
        retryAfterSeconds: parseRetryAfter(response.headers.get("Retry-After"))
      });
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
function orderOf(payload, endpoint, status) {
  const order = objectOf(payload, endpoint, status);
  const sibling = isRecord(payload) && isRecord(payload.analytics) ? payload.analytics : void 0;
  const existing = isRecord(order.analytics) ? order.analytics : {};
  if (!sibling && !("purchase_tracking" in existing)) {
    return order;
  }
  const analytics = { ...sibling, ...existing };
  if (isRecord(sibling?.purchase_tracking)) {
    analytics.purchase_tracking = sibling.purchase_tracking;
  } else {
    delete analytics.purchase_tracking;
  }
  return { ...order, analytics };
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

// src/offline-purchase-references.ts
var PURCHASE_PROVIDERS = ["meta", "ga4"];
var WITHDRAWING = "withdrawing.";
var WITHDRAWAL_RETRY_DELAY = 6e4;
var OfflinePurchaseReferences = class {
  constructor(namespace) {
    this.known = /* @__PURE__ */ new Set();
    this.unsaved = /* @__PURE__ */ new Set();
    this.retryAt = /* @__PURE__ */ new Map();
    this.prefix = `cartgenie.purchase.outstanding.${namespace}.`;
  }
  remember(guid, provider) {
    if (!this.known.has(this.key(guid, provider, true))) {
      this.write(this.key(guid, provider));
    }
  }
  withdraw(guid, provider) {
    if (this.write(this.key(guid, provider, true))) {
      this.remove(this.key(guid, provider));
    }
  }
  references() {
    try {
      const storage = window.localStorage;
      const current = new Set(this.unsaved);
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (key?.startsWith(this.prefix) && storage.getItem(key) === "1") {
          current.add(key);
        }
      }
      this.known = current;
    } catch {
    }
    const references = /* @__PURE__ */ new Map();
    for (const key of this.known) {
      const stored = key.slice(this.prefix.length);
      const withdrawing = stored.startsWith(WITHDRAWING);
      const suffix = withdrawing ? stored.slice(WITHDRAWING.length) : stored;
      const separator = suffix.indexOf(".");
      const provider = suffix.slice(0, separator);
      const guid = suffix.slice(separator + 1);
      if (guid && (provider === "meta" || provider === "ga4") && (withdrawing || !references.has(suffix))) {
        references.set(suffix, { guid, provider, withdrawing, retryAt: withdrawing ? this.nextRetry(guid, provider) : 0 });
      }
    }
    return [...references.values()];
  }
  acknowledge(guid, provider) {
    this.remove(this.key(guid, provider));
    this.remove(this.key(guid, provider, true));
    const key = this.retryKey(guid, provider);
    this.retryAt.delete(key);
    this.remove(key);
  }
  defer(guid, provider) {
    const key = this.retryKey(guid, provider);
    const withdrawing = this.key(guid, provider, true);
    const retryAt = Date.now() + WITHDRAWAL_RETRY_DELAY;
    this.retryAt.set(key, retryAt);
    try {
      const storage = window.localStorage;
      if (storage.getItem(withdrawing) !== "1") {
        return;
      }
      storage.setItem(key, String(retryAt));
    } catch {
    }
  }
  nextRetry(guid, provider) {
    const key = this.retryKey(guid, provider);
    const inMemory = this.retryAt.get(key) ?? 0;
    try {
      const stored = Number(window.localStorage.getItem(key));
      return Number.isSafeInteger(stored) ? Math.max(stored, inMemory) : inMemory;
    } catch {
      return inMemory;
    }
  }
  write(key) {
    this.known.add(key);
    try {
      window.localStorage.setItem(key, "1");
      this.unsaved.delete(key);
      return true;
    } catch {
      this.unsaved.add(key);
      return false;
    }
  }
  remove(key) {
    this.known.delete(key);
    this.unsaved.delete(key);
    try {
      window.localStorage.removeItem(key);
    } catch {
    }
  }
  key(guid, provider, withdrawing = false) {
    return `${this.prefix}${withdrawing ? WITHDRAWING : ""}${provider}.${guid}`;
  }
  retryKey(guid, provider) {
    return `${this.prefix}retry.${provider}.${guid}`;
  }
};

// src/purchase-tracking.ts
var META_CLICK_LIFETIME = 90 * 24 * 60 * 60 * 1e3;
var META_CLICK_ID = /^[A-Za-z0-9._~-]{1,512}$/;
var GOOGLE_TAG_TIMEOUT = 150;
var SYNC_TIMEOUT = 1e3;
var PurchaseTrackingClient = class {
  constructor(http, cartGuid, namespace) {
    this.http = http;
    this.cartGuid = cartGuid;
    this.consent = {};
    this.consentRevision = 0;
    this.click = null;
    this.revocations = /* @__PURE__ */ new Map();
    this.storageKey = `cartgenie.purchase.tracking.${namespace}`;
    this.offlinePurchases = new OfflinePurchaseReferences(namespace);
  }
  /** Update the browser consent choices supplied by the storefront. */
  setConsent(consent) {
    if (typeof window === "undefined") {
      return Promise.resolve();
    }
    if (typeof consent.meta === "boolean" && consent.meta !== this.consent.meta) {
      this.consent.meta = consent.meta;
      this.consentRevision++;
      if (!consent.meta) {
        this.click = null;
        try {
          window.localStorage.removeItem(this.storageKey);
        } catch {
        }
      }
    }
    if (typeof consent.ga4 === "boolean" && consent.ga4 !== this.consent.ga4) {
      this.consent.ga4 = consent.ga4;
      this.consentRevision++;
    }
    return this.sync();
  }
  /** Save the current attribution to the cart before leaving the storefront. */
  sync() {
    if (typeof window === "undefined") {
      return Promise.resolve();
    }
    return bounded(async () => {
      await Promise.all([this.syncCart(), this.revokeOfflinePurchases()]);
    });
  }
  checkoutDenials() {
    return PURCHASE_PROVIDERS.filter((provider) => this.consent[provider] === false);
  }
  syncCart() {
    if (typeof window === "undefined" || Object.keys(this.consent).length === 0) {
      return Promise.resolve();
    }
    let page;
    let guid;
    try {
      page = new URL(window.location.href);
      guid = this.cartGuid();
    } catch {
      return Promise.resolve();
    }
    if (page.protocol !== "http:" && page.protocol !== "https:") {
      return Promise.resolve();
    }
    const click = this.consent.meta === true ? page.searchParams.get("fbclid") : null;
    const fbclid = click && META_CLICK_ID.test(click) ? click : null;
    if (!guid && !fbclid) {
      return Promise.resolve();
    }
    const fullPath = page.origin + page.pathname;
    const sourceUrl = fullPath.length <= 2048 ? fullPath : page.origin;
    const key = JSON.stringify([guid, sourceUrl, this.consentRevision, fbclid]);
    if (this.pending?.key === key) {
      return this.pending.promise;
    }
    const previous = this.pending?.promise;
    const promise = (previous ?? Promise.resolve()).then(() => {
      if (this.pending?.key === key) {
        return bounded(async (signal) => {
          if (this.cartGuid() === guid) {
            await this.save(guid, sourceUrl, fbclid, signal);
          }
        });
      }
    });
    this.pending = { key, promise };
    void promise.then(() => {
      if (this.pending?.promise === promise) {
        this.pending = void 0;
      }
    });
    return promise;
  }
  /** Identifiers to reuse if the storefront sends its own browser Purchase events. */
  async browserEventIds(result) {
    const tracking = result.analytics?.purchase_tracking;
    if (typeof window === "undefined" || !tracking || tracking.paid !== true || typeof tracking.event_id !== "string" || !tracking.event_id) {
      return {};
    }
    const metaEventId = tracking.meta_event_id;
    const pixelId = tracking.meta_pixel_id;
    const checkMeta = this.consent.meta === true && !!pixelId && typeof metaEventId === "string" && !!metaEventId && metaEventId !== tracking.event_id;
    let metaSettings;
    if (checkMeta || !this.settings && this.consent.ga4 === true && typeof tracking.ga4 === "string") {
      await bounded(async (signal) => {
        metaSettings = await this.loadSettings(signal);
      });
    }
    const eventIds = {};
    const configuredMeasurementId = this.settings?.ga4_measurement_id;
    const measurementId = tracking.ga4_measurement_id ?? configuredMeasurementId;
    if (this.consent.ga4 === true && measurementId && configuredMeasurementId === measurementId && typeof tracking.ga4 === "string" && this.settings?.purchase_tracking?.ga4 !== false) {
      const clientId = ga4ClientId(await googleTagValue(measurementId, "client_id"));
      if (clientId && window.crypto?.subtle) {
        const digest = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(clientId)).catch(() => null);
        const hash = digest && Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
        if (this.consent.ga4 === true && hash === tracking.ga4) {
          eventIds.ga4TransactionId = tracking.event_id;
          eventIds.ga4MeasurementId = measurementId;
          if (tracking.ga4_purchase?.transaction_id === tracking.event_id) {
            eventIds.ga4Purchase = tracking.ga4_purchase;
          }
        }
      }
    }
    if (this.consent.meta === true && checkMeta && metaSettings?.meta_pixel_id === pixelId && metaSettings?.purchase_tracking?.meta === true) {
      eventIds.metaEventId = metaEventId;
      eventIds.metaPixelId = pixelId;
    }
    return eventIds;
  }
  /** Keep the consent-revocable parts of a finalized offline purchase. */
  rememberOfflinePurchase(guid, result) {
    const tracking = result.analytics?.purchase_tracking;
    if (typeof window === "undefined" || tracking?.paid !== false || tracking.event_id !== guid) {
      return;
    }
    for (const provider of PURCHASE_PROVIDERS) {
      if (tracking.revocable?.[provider] === true) {
        this.offlinePurchases.remember(guid, provider);
      }
    }
    void this.revokeOfflinePurchases();
  }
  revokeOfflinePurchases() {
    const targets = /* @__PURE__ */ new Map();
    const requests = /* @__PURE__ */ new Set();
    for (const { guid, provider, withdrawing, retryAt } of this.offlinePurchases.references()) {
      if (!withdrawing) {
        if (this.consent[provider] !== false) {
          continue;
        }
        this.offlinePurchases.withdraw(guid, provider);
      }
      const pending = this.revocations.get(`${provider}.${guid}`);
      if (pending) {
        requests.add(pending);
      } else if (retryAt <= Date.now()) {
        const providers = targets.get(guid) ?? [];
        providers.push(provider);
        targets.set(guid, providers);
      }
    }
    for (const [guid, providers] of targets) {
      const keys = providers.map((provider) => `${provider}.${guid}`);
      let acknowledged = false;
      const request = bounded(async (signal) => {
        await Promise.resolve();
        if (signal.aborted) {
          return;
        }
        const body = Object.fromEntries(providers.map((provider) => [provider, { allowed: false }]));
        const { status } = await this.http.requestRaw("PATCH", `/cart/${encodeURIComponent(guid)}/purchase-tracking`, {
          signal,
          body,
          allowNoContent: true
        });
        if (status === 204) {
          acknowledged = true;
          for (const provider of providers) {
            this.offlinePurchases.acknowledge(guid, provider);
          }
        }
      }).then(() => {
        if (!acknowledged) {
          for (const provider of providers) {
            this.offlinePurchases.defer(guid, provider);
          }
        }
        for (const key of keys) {
          this.revocations.delete(key);
        }
      });
      for (const key of keys) {
        this.revocations.set(key, request);
      }
      requests.add(request);
    }
    return Promise.all(requests).then(() => void 0);
  }
  captureClick(fbclid) {
    if (!this.click) {
      try {
        const saved = JSON.parse(window.localStorage.getItem(this.storageKey) ?? "null");
        if (saved && typeof saved.fbclid === "string" && META_CLICK_ID.test(saved.fbclid) && typeof saved.clicked_at === "number" && Number.isSafeInteger(saved.clicked_at) && saved.clicked_at <= Date.now() && Date.now() - saved.clicked_at < META_CLICK_LIFETIME) {
          this.click = { fbclid: saved.fbclid, clicked_at: saved.clicked_at };
        } else if (saved !== null) {
          window.localStorage.removeItem(this.storageKey);
        }
      } catch {
      }
    }
    const now = Date.now();
    if (this.click && now - this.click.clicked_at >= META_CLICK_LIFETIME) {
      this.click = null;
      try {
        window.localStorage.removeItem(this.storageKey);
      } catch {
      }
    }
    if (fbclid && META_CLICK_ID.test(fbclid) && fbclid !== this.click?.fbclid) {
      this.click = { fbclid, clicked_at: now };
      try {
        window.localStorage.setItem(this.storageKey, JSON.stringify(this.click));
      } catch {
      }
    }
  }
  async loadSettings(signal) {
    const { body, status } = await this.http.requestRaw("GET", "/settings", { signal });
    if (!signal.aborted) {
      const settings = objectOf(body, "/settings", status);
      this.settings ?? (this.settings = settings);
      return settings;
    }
  }
  async save(guid, sourceUrl, fbclid, signal) {
    if (!this.settings && (this.consent.meta === true || this.consent.ga4 === true)) {
      const denials = this.checkoutDenials();
      if (guid && denials.length) {
        await this.writeContext(guid, Object.fromEntries(denials.map((provider) => [provider, { allowed: false }])), signal).catch(() => void 0);
      }
      await this.loadSettings(signal).catch(() => void 0);
    }
    if (signal.aborted) {
      return;
    }
    const enabled = this.settings?.purchase_tracking;
    if (enabled?.meta && this.consent.meta === true) {
      this.captureClick(fbclid);
    }
    if (!guid || this.cartGuid() !== guid) {
      return;
    }
    const ga4 = enabled?.ga4 && this.consent.ga4 === true ? await ga4Identifiers(this.settings?.ga4_measurement_id) : void 0;
    const metaAllowed = enabled?.meta && this.consent.meta === true;
    const ga4Allowed = enabled?.ga4 && this.consent.ga4 === true;
    const body = {
      source_url: metaAllowed || ga4Allowed ? sourceUrl : void 0,
      meta: metaAllowed ? this.metaAttribution() : this.consent.meta === false ? { allowed: false } : void 0,
      ga4: ga4Allowed ? { allowed: true, ...ga4 } : this.consent.ga4 === false ? { allowed: false } : void 0
    };
    if (!body.meta && !body.ga4) {
      return;
    }
    await this.writeContext(guid, body, signal);
  }
  async writeContext(guid, body, signal) {
    if (signal.aborted || this.cartGuid() !== guid) {
      return;
    }
    const encoded = JSON.stringify(body);
    if (this.synced?.guid === guid && this.synced.body === encoded) {
      return;
    }
    await this.http.requestRaw("PATCH", `/cart/${encodeURIComponent(guid)}/purchase-tracking`, {
      signal,
      body,
      allowNoContent: true
    });
    if (!signal.aborted && this.cartGuid() === guid) {
      this.synced = { guid, body: encoded };
    }
  }
  metaAttribution() {
    const cookie = readCookie("_fbc");
    const fbc = cookie && cookie.length <= 600 && /^fb\.\d+\.\d{13}\.[A-Za-z0-9._~-]+$/.test(cookie) && (!this.click || cookie.split(".").slice(3).join(".") === this.click.fbclid) ? cookie : void 0;
    const browserId = readCookie("_fbp");
    const fbp = browserId && browserId.length <= 120 && /^fb\.\d+\.\d{13}\.\d+$/.test(browserId) ? browserId : void 0;
    return { allowed: true, ...this.click, fbc, fbp };
  }
};
async function ga4Identifiers(measurementId) {
  const [clientId, sessionId] = measurementId ? await Promise.all([
    googleTagValue(measurementId, "client_id"),
    googleTagValue(measurementId, "session_id")
  ]) : [];
  const normalizedSession = typeof sessionId === "string" && /^\d+$/.test(sessionId) ? Number(sessionId) : sessionId;
  const validSession = typeof normalizedSession === "number" && Number.isSafeInteger(normalizedSession) && normalizedSession > 0;
  return {
    client_id: ga4ClientId(clientId) ?? ga4ClientId(readCookie("_ga")),
    session_id: validSession ? normalizedSession : void 0
  };
}
function ga4ClientId(value) {
  return typeof value === "string" && value.length <= 100 ? /^(?:GA\d+\.\d+\.)?([1-9]\d*\.[1-9]\d*)$/.exec(value)?.[1] : void 0;
}
function googleTagValue(measurementId, field) {
  const tag = typeof window === "undefined" ? void 0 : window.gtag;
  if (typeof tag !== "function") {
    return Promise.resolve(void 0);
  }
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(void 0), GOOGLE_TAG_TIMEOUT);
    const complete = (value) => {
      clearTimeout(timeout);
      resolve(value);
    };
    try {
      tag("get", measurementId, field, complete);
    } catch {
      complete(void 0);
    }
  });
}
function readCookie(name) {
  try {
    const match = document.cookie.split(";").map((pair) => pair.trim()).find((pair) => pair.startsWith(`${name}=`));
    return match ? decodeURIComponent(match.slice(name.length + 1)) : void 0;
  } catch {
    return void 0;
  }
}
function bounded(operation) {
  const abort = new AbortController();
  let timeout;
  const deadline = new Promise((resolve) => {
    timeout = setTimeout(() => {
      abort.abort();
      resolve();
    }, SYNC_TIMEOUT);
  });
  return Promise.race([operation(abort.signal).catch(() => void 0), deadline]).finally(() => clearTimeout(timeout));
}

// src/resources/cart.ts
var CartResource = class {
  constructor(http, storage, onCartAvailable) {
    this.http = http;
    this.storage = storage;
    this.onCartAvailable = onCartAvailable;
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
      return this.notifyCartAvailable(cartOf(body, endpoint, status));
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
        return this.notifyCartAvailable(cartOf(body, endpoint, status));
      })
    );
  }
  removeItem(itemId) {
    return this.enqueue(
      () => this.forgetStoredCartOn404(async () => {
        const endpoint = `/cart/${this.encodedGuid()}/item/${itemId}`;
        const { status, body } = await this.http.requestRaw("DELETE", endpoint, { query: { checkout: 1 } });
        return this.notifyCartAvailable(cartOf(body, endpoint, status));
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
        return this.notifyCartAvailable(cartOf(body, endpoint, status));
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
        return this.notifyCartAvailable(cartOf(body, endpoint, status));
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
      return this.notifyCartAvailable(cart);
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
    return this.notifyCartAvailable(cart);
  }
  notifyCartAvailable(cart) {
    this.onCartAvailable?.();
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
  constructor(http, cart, purchaseTracking) {
    this.http = http;
    this.cart = cart;
    this.purchaseTracking = purchaseTracking;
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
      const guid = this.cart.requireGuid();
      const endpoint = `/cart/${encodeURIComponent(guid)}/checkout`;
      if (this.purchaseTracking) {
        await this.purchaseTracking.sync();
        if (this.cart.guid !== guid) {
          throw new CartGenieError("The cart changed during checkout preparation. Review the current cart before placing the order.", 0);
        }
      }
      const { purchase_tracking_denials: callerDenials, ...checkoutBody } = input;
      const denials = [.../* @__PURE__ */ new Set([
        ...this.purchaseTracking?.checkoutDenials() ?? [],
        ...Array.isArray(callerDenials) ? callerDenials.filter((provider) => provider === "meta" || provider === "ga4") : []
      ])];
      const { status, body } = await this.http.requestRaw("POST", endpoint, {
        body: denials.length ? { ...checkoutBody, purchase_tracking_denials: denials } : checkoutBody,
        headers: options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : void 0
      });
      const result = placeOrderResultOf(body, endpoint, status);
      if (result.payment?.state === "success") {
        if (this.cart.guid === guid) {
          this.cart.reset();
        }
        if (input.payment_method === "offline") {
          this.purchaseTracking?.rememberOfflinePurchase(guid, result);
        }
      }
      return result;
    } finally {
      this.placing = false;
    }
  }
};

// src/resources/orders.ts
var Orders = class {
  constructor(http, purchaseTracking) {
    this.http = http;
    this.purchaseTracking = purchaseTracking;
  }
  /** Fetch an order by its id (e.g. from a confirmation deep-link or webhook payload). */
  async get(orderId, options = {}) {
    const id = String(orderId);
    const endpoint = `/order/${encodeURIComponent(id)}`;
    const { status, body } = await this.http.requestRaw("GET", endpoint, { signal: options.signal });
    const order = orderOf(body, endpoint, status);
    if (this.purchaseTracking) {
      this.purchaseTracking.rememberOfflinePurchase(id, order);
    }
    return order;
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
    const purchaseTracking = config.purchaseTracking ? new PurchaseTrackingClient(http, () => storage.get(), namespace) : void 0;
    this.purchaseTracking = purchaseTracking;
    this.products = new Products(http);
    this.categories = new Categories(http);
    this.cart = new CartResource(http, storage, purchaseTracking ? () => {
      void purchaseTracking.sync();
    } : void 0);
    this.checkout = new Checkout(http, this.cart, purchaseTracking);
    this.orders = new Orders(http, purchaseTracking);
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
  defaultStorage,
  parseCheckoutReturn,
  payWithWallet,
  probeWalletSupport,
  toPaymentOptions
});
