import { objectOf } from './contract';
import type { Http } from './http';
import { OfflinePurchaseReferences, PURCHASE_PROVIDERS, type PurchaseProvider } from './offline-purchase-references';
import type { Ga4Purchase, PurchaseTrackingResult } from './types';

export interface PurchaseTrackingConsent {
  meta?: boolean;
  ga4?: boolean;
}

export interface BrowserPurchaseEventIds {
  metaEventId?: string;
  metaPixelId?: string;
  ga4TransactionId?: string;
  ga4MeasurementId?: string;
  ga4Purchase?: Ga4Purchase;
}

export interface PurchaseTracking {
  /** Update the browser consent choices supplied by the storefront. */
  setConsent(consent: PurchaseTrackingConsent): Promise<void>;
  /** Save the current attribution to the cart before leaving the storefront. */
  sync(): Promise<void>;
  /** Identifiers to reuse if the storefront sends its own browser Purchase events. */
  browserEventIds(result: PurchaseTrackingResult): Promise<BrowserPurchaseEventIds>;
}

interface TrackingSettings {
  purchase_tracking?: { meta: boolean; ga4: boolean };
  meta_pixel_id?: string | null;
  ga4_measurement_id?: string | null;
}

interface MetaClick {
  fbclid: string;
  clicked_at: number;
}

type GoogleTagField = 'client_id' | 'session_id';
type GoogleTag = (command: 'get', measurementId: string, field: GoogleTagField, callback: (value: unknown) => void) => void;

const META_CLICK_LIFETIME = 90 * 24 * 60 * 60 * 1000;
const META_CLICK_ID = /^[A-Za-z0-9._~-]{1,512}$/;
const GOOGLE_TAG_TIMEOUT = 150;
const SYNC_TIMEOUT = 1000;

export class PurchaseTrackingClient implements PurchaseTracking {
  private consent: PurchaseTrackingConsent = {};
  private consentRevision = 0;
  private click: MetaClick | null = null;
  private settings?: TrackingSettings;
  private synced?: { guid: string; body: string };
  private pending?: { key: string; promise: Promise<void> };
  private readonly storageKey: string;
  private readonly offlinePurchases: OfflinePurchaseReferences;
  private readonly revocations = new Map<string, Promise<void>>();

  constructor(
    private readonly http: Http,
    private readonly cartGuid: () => string | null,
    namespace: string,
  ) {
    this.storageKey = `cartgenie.purchase.tracking.${namespace}`;
    this.offlinePurchases = new OfflinePurchaseReferences(namespace);
  }

  /** Update the browser consent choices supplied by the storefront. */
  setConsent(consent: PurchaseTrackingConsent): Promise<void> {
    if (typeof window === 'undefined') {
      return Promise.resolve();
    }

    if (typeof consent.meta === 'boolean' && consent.meta !== this.consent.meta) {
      this.consent.meta = consent.meta;
      this.consentRevision++;

      if (!consent.meta) {
        this.click = null;
        try {
          window.localStorage.removeItem(this.storageKey);
        } catch {
          // The browser may disable first-party storage.
        }
      }
    }

    if (typeof consent.ga4 === 'boolean' && consent.ga4 !== this.consent.ga4) {
      this.consent.ga4 = consent.ga4;
      this.consentRevision++;
    }

    return this.sync();
  }

  /** Save the current attribution to the cart before leaving the storefront. */
  sync(): Promise<void> {
    if (typeof window === 'undefined') {
      return Promise.resolve();
    }

    // The caller's deadline bounds checkout without cancelling the last queued choice.
    return bounded(async () => {
      await Promise.all([this.syncCart(), this.revokeOfflinePurchases()]);
    });
  }

  checkoutDenials(): PurchaseProvider[] {
    return PURCHASE_PROVIDERS.filter((provider) => this.consent[provider] === false);
  }

  private syncCart(): Promise<void> {
    if (typeof window === 'undefined' || Object.keys(this.consent).length === 0) {
      return Promise.resolve();
    }

    let page: URL;
    let guid: string | null;
    try {
      page = new URL(window.location.href);
      guid = this.cartGuid();
    } catch {
      return Promise.resolve();
    }

    if (page.protocol !== 'http:' && page.protocol !== 'https:') {
      return Promise.resolve();
    }

    const click = this.consent.meta === true ? page.searchParams.get('fbclid') : null;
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
        this.pending = undefined;
      }
    });

    return promise;
  }

  /** Identifiers to reuse if the storefront sends its own browser Purchase events. */
  async browserEventIds(result: PurchaseTrackingResult): Promise<BrowserPurchaseEventIds> {
    const tracking = result.analytics?.purchase_tracking;
    if (typeof window === 'undefined' || !tracking || tracking.paid !== true ||
        typeof tracking.event_id !== 'string' || !tracking.event_id) {
      return {};
    }

    const metaEventId = tracking.meta_event_id;
    const pixelId = tracking.meta_pixel_id;
    const checkMeta = this.consent.meta === true && !!pixelId &&
      typeof metaEventId === 'string' && !!metaEventId && metaEventId !== tracking.event_id;
    let metaSettings: TrackingSettings | undefined;
    if (checkMeta || (!this.settings && this.consent.ga4 === true && typeof tracking.ga4 === 'string')) {
      await bounded(async (signal) => {
        metaSettings = await this.loadSettings(signal);
      });
    }

    const eventIds: BrowserPurchaseEventIds = {};
    const configuredMeasurementId = this.settings?.ga4_measurement_id;
    const measurementId = tracking.ga4_measurement_id ?? configuredMeasurementId;
    if (this.consent.ga4 === true && measurementId && configuredMeasurementId === measurementId &&
        typeof tracking.ga4 === 'string' && this.settings?.purchase_tracking?.ga4 !== false) {
      const clientId = ga4ClientId(await googleTagValue(measurementId, 'client_id'));
      if (clientId && window.crypto?.subtle) {
        const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(clientId)).catch(() => null);
        const hash = digest && Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');

        if (this.consent.ga4 === true && hash === tracking.ga4) {
          eventIds.ga4TransactionId = tracking.event_id;
          eventIds.ga4MeasurementId = measurementId;
          if (tracking.ga4_purchase?.transaction_id === tracking.event_id) {
            eventIds.ga4Purchase = tracking.ga4_purchase;
          }
        }
      }
    }

    if (this.consent.meta === true && checkMeta && metaSettings?.meta_pixel_id === pixelId &&
        metaSettings?.purchase_tracking?.meta === true) {
      eventIds.metaEventId = metaEventId;
      eventIds.metaPixelId = pixelId;
    }

    return eventIds;
  }

  /** Keep the consent-revocable parts of a finalized offline purchase. */
  rememberOfflinePurchase(guid: string, result: PurchaseTrackingResult): void {
    const tracking = result.analytics?.purchase_tracking;
    if (typeof window === 'undefined' || tracking?.paid !== false || tracking.event_id !== guid) {
      return;
    }

    for (const provider of PURCHASE_PROVIDERS) {
      if (tracking.revocable?.[provider] === true) {
        this.offlinePurchases.remember(guid, provider);
      }
    }

    void this.revokeOfflinePurchases();
  }

  private revokeOfflinePurchases(): Promise<void> {
    const targets = new Map<string, PurchaseProvider[]>();
    const requests = new Set<Promise<void>>();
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
        const { status } = await this.http.requestRaw('PATCH', `/cart/${encodeURIComponent(guid)}/purchase-tracking`, {
          signal,
          body,
          allowNoContent: true,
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

    return Promise.all(requests).then(() => undefined);
  }

  private captureClick(fbclid: string | null): void {
    if (!this.click) {
      try {
        const saved = JSON.parse(window.localStorage.getItem(this.storageKey) ?? 'null') as Partial<MetaClick> | null;
        if (saved && typeof saved.fbclid === 'string' && META_CLICK_ID.test(saved.fbclid) &&
            typeof saved.clicked_at === 'number' && Number.isSafeInteger(saved.clicked_at) &&
            saved.clicked_at <= Date.now() && Date.now() - saved.clicked_at < META_CLICK_LIFETIME) {
          this.click = { fbclid: saved.fbclid, clicked_at: saved.clicked_at };
        } else if (saved !== null) {
          window.localStorage.removeItem(this.storageKey);
        }
      } catch {
        // Inaccessible storage still permits tracking for this page.
      }
    }

    const now = Date.now();
    if (this.click && now - this.click.clicked_at >= META_CLICK_LIFETIME) {
      this.click = null;
      try {
        window.localStorage.removeItem(this.storageKey);
      } catch {
        // The expired click is still absent from memory.
      }
    }

    if (fbclid && META_CLICK_ID.test(fbclid) && fbclid !== this.click?.fbclid) {
      this.click = { fbclid, clicked_at: now };
      try {
        window.localStorage.setItem(this.storageKey, JSON.stringify(this.click));
      } catch {
        // Keep the click in memory if storage is unavailable.
      }
    }
  }

  private async loadSettings(signal: AbortSignal): Promise<TrackingSettings | undefined> {
    const { body, status } = await this.http.requestRaw('GET', '/settings', { signal });
    if (!signal.aborted) {
      const settings = objectOf<TrackingSettings>(body, '/settings', status);
      this.settings ??= settings;
      return settings;
    }
  }

  private async save(guid: string | null, sourceUrl: string, fbclid: string | null, signal: AbortSignal): Promise<void> {
    if (!this.settings && (this.consent.meta === true || this.consent.ga4 === true)) {
      const denials = this.checkoutDenials();
      // A settings lookup must not stand between the buyer's refusal and the cart.
      if (guid && denials.length) {
        await this.writeContext(guid, Object.fromEntries(denials.map((provider) => [provider, { allowed: false }])), signal)
          .catch(() => undefined);
      }
      await this.loadSettings(signal).catch(() => undefined);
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

    const ga4 = enabled?.ga4 && this.consent.ga4 === true ? await ga4Identifiers(this.settings?.ga4_measurement_id) : undefined;
    const metaAllowed = enabled?.meta && this.consent.meta === true;
    const ga4Allowed = enabled?.ga4 && this.consent.ga4 === true;
    const body = {
      source_url: metaAllowed || ga4Allowed ? sourceUrl : undefined,
      meta: metaAllowed ? this.metaAttribution() : this.consent.meta === false ? { allowed: false } : undefined,
      ga4: ga4Allowed ? { allowed: true, ...ga4 } : this.consent.ga4 === false ? { allowed: false } : undefined,
    };
    if (!body.meta && !body.ga4) {
      return;
    }

    await this.writeContext(guid, body, signal);
  }

  private async writeContext(guid: string, body: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    if (signal.aborted || this.cartGuid() !== guid) {
      return;
    }
    const encoded = JSON.stringify(body);
    if (this.synced?.guid === guid && this.synced.body === encoded) {
      return;
    }

    await this.http.requestRaw('PATCH', `/cart/${encodeURIComponent(guid)}/purchase-tracking`, {
      signal,
      body,
      allowNoContent: true,
    });

    if (!signal.aborted && this.cartGuid() === guid) {
      this.synced = { guid, body: encoded };
    }
  }

  private metaAttribution() {
    const cookie = readCookie('_fbc');
    const fbc = cookie && cookie.length <= 600 && /^fb\.\d+\.\d{13}\.[A-Za-z0-9._~-]+$/.test(cookie) &&
      (!this.click || cookie.split('.').slice(3).join('.') === this.click.fbclid) ? cookie : undefined;
    const browserId = readCookie('_fbp');
    const fbp = browserId && browserId.length <= 120 && /^fb\.\d+\.\d{13}\.\d+$/.test(browserId) ? browserId : undefined;

    return { allowed: true, ...this.click, fbc, fbp };
  }
}

async function ga4Identifiers(measurementId?: string | null) {
  const [clientId, sessionId] = measurementId ? await Promise.all([
    googleTagValue(measurementId, 'client_id'),
    googleTagValue(measurementId, 'session_id'),
  ]) : [];

  const normalizedSession = typeof sessionId === 'string' && /^\d+$/.test(sessionId) ? Number(sessionId) : sessionId;
  const validSession = typeof normalizedSession === 'number' && Number.isSafeInteger(normalizedSession) && normalizedSession > 0;
  return {
    client_id: ga4ClientId(clientId) ?? ga4ClientId(readCookie('_ga')),
    session_id: validSession ? normalizedSession : undefined,
  };
}

function ga4ClientId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 100 ? /^(?:GA\d+\.\d+\.)?([1-9]\d*\.[1-9]\d*)$/.exec(value)?.[1] : undefined;
}

function googleTagValue(measurementId: string, field: GoogleTagField): Promise<unknown> {
  const tag = typeof window === 'undefined' ? undefined : (window as Window & { gtag?: GoogleTag }).gtag;
  if (typeof tag !== 'function') {
    return Promise.resolve(undefined);
  }

  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(undefined), GOOGLE_TAG_TIMEOUT);
    const complete = (value: unknown) => {
      clearTimeout(timeout);
      resolve(value);
    };

    try {
      tag('get', measurementId, field, complete);
    } catch {
      complete(undefined);
    }
  });
}

function readCookie(name: string): string | undefined {
  try {
    const match = document.cookie.split(';').map((pair) => pair.trim()).find((pair) => pair.startsWith(`${name}=`));
    return match ? decodeURIComponent(match.slice(name.length + 1)) : undefined;
  } catch {
    return undefined;
  }
}

function bounded(operation: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const abort = new AbortController();
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<void>((resolve) => {
    timeout = setTimeout(() => {
      abort.abort();
      resolve();
    }, SYNC_TIMEOUT);
  });

  return Promise.race([operation(abort.signal).catch(() => undefined), deadline]).finally(() => clearTimeout(timeout));
}
