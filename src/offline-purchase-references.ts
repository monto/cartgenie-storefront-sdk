export const PURCHASE_PROVIDERS = ['meta', 'ga4'] as const;
export type PurchaseProvider = (typeof PURCHASE_PROVIDERS)[number];

interface OfflinePurchaseReference {
  guid: string;
  provider: PurchaseProvider;
  withdrawing: boolean;
  retryAt: number;
}

const WITHDRAWING = 'withdrawing.';
const WITHDRAWAL_RETRY_DELAY = 60_000;

export class OfflinePurchaseReferences {
  private readonly prefix: string;
  private known = new Set<string>();
  private readonly unsaved = new Set<string>();
  private readonly retryAt = new Map<string, number>();

  constructor(namespace: string) {
    this.prefix = `cartgenie.purchase.outstanding.${namespace}.`;
  }

  remember(guid: string, provider: PurchaseProvider): void {
    if (!this.known.has(this.key(guid, provider, true))) {
      this.write(this.key(guid, provider));
    }
  }

  withdraw(guid: string, provider: PurchaseProvider): void {
    if (this.write(this.key(guid, provider, true))) {
      this.remove(this.key(guid, provider));
    }
  }

  references(): OfflinePurchaseReference[] {
    try {
      const storage = window.localStorage;
      const current = new Set(this.unsaved);
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (key?.startsWith(this.prefix) && storage.getItem(key) === '1') {
          current.add(key);
        }
      }
      this.known = current;
    } catch {
      // Retain the in-memory references when browser storage is unavailable.
    }

    const references = new Map<string, OfflinePurchaseReference>();
    for (const key of this.known) {
      const stored = key.slice(this.prefix.length);
      const withdrawing = stored.startsWith(WITHDRAWING);
      const suffix = withdrawing ? stored.slice(WITHDRAWING.length) : stored;
      const separator = suffix.indexOf('.');
      const provider = suffix.slice(0, separator);
      const guid = suffix.slice(separator + 1);
      if (guid && (provider === 'meta' || provider === 'ga4') && (withdrawing || !references.has(suffix))) {
        references.set(suffix, { guid, provider, withdrawing, retryAt: withdrawing ? this.nextRetry(guid, provider) : 0 });
      }
    }

    return [...references.values()];
  }

  acknowledge(guid: string, provider: PurchaseProvider): void {
    this.remove(this.key(guid, provider));
    this.remove(this.key(guid, provider, true));
    const key = this.retryKey(guid, provider);
    this.retryAt.delete(key);
    this.remove(key);
  }

  defer(guid: string, provider: PurchaseProvider): void {
    const key = this.retryKey(guid, provider);
    const withdrawing = this.key(guid, provider, true);
    const retryAt = Date.now() + WITHDRAWAL_RETRY_DELAY;
    this.retryAt.set(key, retryAt);

    try {
      const storage = window.localStorage;
      if (storage.getItem(withdrawing) !== '1') {
        return;
      }
      storage.setItem(key, String(retryAt));
    } catch {
      // The retry deadline is still available in memory.
    }
  }

  private nextRetry(guid: string, provider: PurchaseProvider): number {
    const key = this.retryKey(guid, provider);
    const inMemory = this.retryAt.get(key) ?? 0;
    try {
      const stored = Number(window.localStorage.getItem(key));
      return Number.isSafeInteger(stored) ? Math.max(stored, inMemory) : inMemory;
    } catch {
      return inMemory;
    }
  }

  private write(key: string): boolean {
    this.known.add(key);

    try {
      window.localStorage.setItem(key, '1');
      this.unsaved.delete(key);
      return true;
    } catch {
      this.unsaved.add(key);
      return false;
    }
  }

  private remove(key: string): void {
    this.known.delete(key);
    this.unsaved.delete(key);

    try {
      window.localStorage.removeItem(key);
    } catch {
      // The acknowledged reference has been removed from memory.
    }
  }

  private key(guid: string, provider: PurchaseProvider, withdrawing = false): string {
    return `${this.prefix}${withdrawing ? WITHDRAWING : ''}${provider}.${guid}`;
  }

  private retryKey(guid: string, provider: PurchaseProvider): string {
    return `${this.prefix}retry.${provider}.${guid}`;
  }
}
