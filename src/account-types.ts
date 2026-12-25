export interface AccountPage<T> {
  data: T[];
  next_page: number | null;
}

export interface AccountOrderImage {
  title: string;
  image_url: string | null;
}

export interface AccountOrderSummary {
  ref: string;
  number: string;
  status: string;
  payment_status: string;
  placed_at: string;
  formatted_total: string;
  tracking_url: string | null;
  items: AccountOrderImage[];
}

export interface AccountOption {
  name: string;
  value: string;
}

export interface AccountOrderItem extends AccountOrderImage {
  ref: string;
  product_url: string | null;
  options: AccountOption[];
  quantity: number;
  formatted_total: string;
  can_reorder: boolean;
  download_urls?: string[];
  subscription: AccountSubscription | null;
}

export interface AccountShipment {
  date: string | null;
  carrier: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  images: { url: string; alt: string }[];
}

export interface AccountOrderDetail extends AccountOrderSummary {
  items: AccountOrderItem[];
  shipments: AccountShipment[];
  totals: {
    subtotal: string;
    discount: string | null;
    discount_code: string | null;
    shipping: string | null;
    taxes: string | null;
    total: string;
    refund: string | null;
  };
  customer: {
    email: string;
    phone: string | null;
    payment_method: string | null;
    shipping_address: string | null;
    shipping_method: string | null;
    billing_address: string | null;
  };
}

export interface AccountAddress {
  name?: string | null;
  phone?: string | null;
  address_line_one?: string | null;
  address_line_two?: string | null;
  city?: string | null;
  postal_code?: string | null;
  country?: string | null;
  state?: string | null;
}

export interface AccountAddresses {
  shipping_address: AccountAddress | null;
  billing_address: AccountAddress | null;
}

export type AccountSubscriptionState = 'active' | 'paused' | 'past-due' | 'canceled' | 'ended' | 'pending';

export type AccountSubscriptionControl = 'pause' | 'resume' | 'cancel';
export type AccountRenewalAction = 'skip_next' | 'reschedule';
export type AccountSubscriptionAction = AccountSubscriptionControl | 'update-payment' | AccountRenewalAction;

export interface AccountSubscription {
  ref: string;
  order_ref: string;
  order_number: string;
  name: string;
  quantity: number;
  image_url: string | null;
  options: AccountOption[];
  status: AccountSubscriptionState;
  /** Purchase amount in the currency's minor unit. */
  amount: number;
  /** Current provider renewal price in minor units, when available. */
  renewal_amount?: number | null;
  currency: string;
  currency_minor_digits: number;
  interval: string | null;
  interval_count: number;
  formatted_interval: string | null;
  created_at: string | null;
  last_billed_at: string | null;
  next_renewal_at: string | null;
  store_timezone?: string;
  ends_at: string | null;
  term_remaining: number | null;
  actions: AccountSubscriptionAction[];
}

export type AccountRenewalInput =
  | { action: 'skip_next'; include_related: boolean }
  | { action: 'reschedule'; include_related: boolean; renewal_date: string };

export interface AccountRenewalDateChange {
  subscription_ref: string;
  name: string;
  previous_renewal_at: string;
  target_renewal_at: string;
}

type AccountRenewalSelection = AccountRenewalInput & {
  renewal_date: string | null;
  store_timezone: string;
};

export type AccountRenewalPreview = AccountRenewalSelection & {
  items: AccountRenewalDateChange[];
};

export interface AccountRenewalItemResult extends AccountRenewalDateChange {
  status: 'succeeded' | 'failed' | 'unknown';
  error_code: string | null;
  message: string | null;
}

export type AccountRenewalResult = AccountRenewalSelection & {
  items: AccountRenewalItemResult[];
};
