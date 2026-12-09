import { orderOf } from '../contract';
import type { CallOptions, Http } from '../http';
import type { PurchaseTrackingClient } from '../purchase-tracking';
import type { Order } from '../types';

export class Orders {
  constructor(
    private readonly http: Http,
    private readonly purchaseTracking?: PurchaseTrackingClient,
  ) {}

  /** Fetch an order by its id (e.g. from a confirmation deep-link or webhook payload). */
  async get(orderId: number | string, options: CallOptions = {}): Promise<Order> {
    const id = String(orderId);
    const endpoint = `/order/${encodeURIComponent(id)}`;
    const { status, body } = await this.http.requestRaw('GET', endpoint, { signal: options.signal });
    const order = orderOf(body, endpoint, status);
    if (this.purchaseTracking) {
      this.purchaseTracking.rememberOfflinePurchase(id, order);
    }

    return order;
  }
}
