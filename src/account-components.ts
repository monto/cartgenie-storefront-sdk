import type { AccountAddress, AccountOrderDetail, AccountOrderSummary } from './account-types';
import {
  accountError, dateLabel, element, externalLink, image, internalLink, mountAccountView, stateLabel, term,
  type AccountComponentOptions, type AccountView,
} from './account-view';
import { subscriptionCard } from './account-subscription-components';
import { CartGenieError } from './errors';
import type { Account } from './resources/account';

export type { AccountComponentOptions } from './account-view';

export function mountAccountLogin(root: HTMLElement, account: Account, options: AccountComponentOptions = {}): () => void {
  return mountAccountView(root, account, options, view => {
    const form = element(view.document, 'form');
    const label = element(view.document, 'label', 'Email address');
    const email = element(view.document, 'input');
    email.type = 'email';
    email.name = 'email';
    email.required = true;
    email.autocomplete = 'email';
    label.append(email);

    const send = element(view.document, 'button', 'Email me a sign-in link');
    send.type = 'submit';
    form.append(label, send);
    const availableAt = new Map<string, number>();
    const currentEmail = () => email.value.trim().toLowerCase();
    let timer = 0;
    let sending = false;
    const updateSend = () => {
      view.browser.clearTimeout(timer);
      const seconds = Math.ceil(((availableAt.get(currentEmail()) ?? 0) - Date.now()) / 1000);
      send.disabled = sending || seconds > 0;
      send.textContent = seconds > 0 ? `Resend available in ${seconds}s`
        : availableAt.has(currentEmail()) ? 'Resend sign-in link' : 'Email me a sign-in link';
      if (seconds > 0) timer = view.browser.setTimeout(updateSend, 1000);
    };
    view.signal.addEventListener('abort', () => view.browser.clearTimeout(timer), { once: true });
    email.addEventListener('input', updateSend);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (send.disabled || view.signal.aborted) return;
      const address = currentEmail();
      sending = true;
      updateSend();
      try {
        await account.requestLoginLink(address, { signal: view.signal });
        if (view.signal.aborted) return;
        availableAt.set(address, Date.now() + 60_000);
        view.status.textContent = 'If your email matches a past order, check your inbox for the sign-in link.';
      } catch (error) {
        if (!view.signal.aborted) view.status.textContent = accountError(error);
      } finally {
        sending = false;
        if (!view.signal.aborted) updateSend();
      }
    });
    view.content.append(element(view.document, 'h1', 'Sign in'), form);
  }, true);
}

export function mountAccountOrders(root: HTMLElement, account: Account, options: AccountComponentOptions = {}): () => void {
  return mountAccountView(root, account, options, async view => {
    const list = element(view.document, 'div', '', 'cg-account-list');
    const more = element(view.document, 'button', 'Load more');
    more.type = 'button';
    let nextPage: number | null = 1;
    const load = async () => {
      if (nextPage === null) return;
      const page = await account.listOrders({ page: nextPage, signal: view.signal });
      if (view.signal.aborted) return;

      page.data.forEach(order => list.append(orderCard(view, order)));
      if (nextPage === 1 && page.data.length === 0) list.append(element(view.document, 'p', 'No orders yet.'));
      nextPage = page.next_page;
      more.hidden = nextPage === null;
    };
    more.hidden = true;
    more.addEventListener('click', () => view.run(more, load));
    view.content.append(element(view.document, 'h1', 'Orders'), list, more);
    await load();
  });
}

function orderCard(view: AccountView, order: AccountOrderSummary): HTMLElement {
  const card = element(view.document, 'article', '', 'cg-account-order');
  const title = element(view.document, 'h2');
  const path = view.options.orderPath?.(order.ref) ?? `/account/order?id=${encodeURIComponent(order.ref)}`;
  title.append(internalLink(view, `Order ${order.number}`, path));
  card.append(title, orderSummary(view, order));

  const images = element(view.document, 'div', '', 'cg-account-images');
  for (const item of order.items) {
    const node = image(view, item.image_url, item.title);
    if (node) images.append(node);
  }
  if (images.hasChildNodes()) card.append(images);

  const tracking = externalLink(view, 'Track latest shipment', order.tracking_url);
  if (tracking) card.append(tracking);
  return card;
}

function orderSummary(view: AccountView, order: AccountOrderSummary): HTMLDListElement {
  const fields = element(view.document, 'dl');
  term(fields, 'Date', dateLabel(order.placed_at));
  term(fields, 'Order status', stateLabel(order.status));
  term(fields, 'Payment status', stateLabel(order.payment_status));
  term(fields, 'Total', order.formatted_total);
  return fields;
}

export function mountAccountOrder(root: HTMLElement, account: Account, ref: string, options: AccountComponentOptions = {}): () => void {
  return mountAccountView(root, account, options, async view => {
    const order = await account.getOrder(ref, { signal: view.signal });
    if (view.signal.aborted) return;
    view.content.append(element(view.document, 'h1', `Order ${order.number}`), orderSummary(view, order));
    renderShipments(view, order);
    renderOrderItems(view, order);
    renderOrderDetails(view, order);
  });
}

function renderShipments(view: AccountView, order: AccountOrderDetail): void {
  if (order.shipments.length === 0) return;

  const section = element(view.document, 'section', '', 'cg-account-shipments');
  section.append(element(view.document, 'h2', 'Shipments'));
  for (const shipment of order.shipments) {
    const card = element(view.document, 'article');
    const fields = element(view.document, 'dl');
    term(fields, 'Shipped', dateLabel(shipment.date));
    term(fields, 'Carrier', shipment.carrier);
    term(fields, 'Tracking number', shipment.tracking_number);
    card.append(fields);

    const tracking = externalLink(view, 'Track shipment', shipment.tracking_url);
    if (tracking) card.append(tracking);
    const images = element(view.document, 'div', '', 'cg-account-images');
    for (const item of shipment.images) {
      const node = image(view, item.url, item.alt);
      if (node) images.append(node);
    }
    if (images.hasChildNodes()) card.append(images);
    section.append(card);
  }
  view.content.append(section);
}

function renderOrderItems(view: AccountView, order: AccountOrderDetail): void {
  const section = element(view.document, 'section', '', 'cg-account-items');
  section.append(element(view.document, 'h2', 'Items'));
  for (const item of order.items) {
    const card = element(view.document, 'article');
    const title = element(view.document, 'h3');
    const product = externalLink(view, item.title, item.product_url);
    if (product) title.append(product);
    else title.textContent = item.title;
    card.append(title);
    const thumbnail = image(view, item.image_url, item.title);
    if (thumbnail) card.append(thumbnail);
    const fields = element(view.document, 'dl');
    for (const option of item.options) term(fields, option.name, option.value);
    term(fields, 'Quantity', item.quantity);
    term(fields, 'Total', item.formatted_total);
    card.append(fields);

    for (const url of item.download_urls ?? []) {
      const download = externalLink(view, 'Download', url);
      if (download) card.append(download);
    }

    if (item.can_reorder) {
      const reorder = element(view.document, 'button', 'Reorder');
      reorder.type = 'button';
      reorder.addEventListener('click', () => view.run(reorder, async () => {
        await view.account.reorder(order.ref, item.ref, { signal: view.signal });
        if (!view.signal.aborted) view.status.textContent = 'Added to your cart.';
      }));
      card.append(reorder);
    }

    if (item.subscription) card.append(subscriptionCard(view, item.subscription, 'h4'));
    section.append(card);
  }
  view.content.append(section);
}

function renderOrderDetails(view: AccountView, order: AccountOrderDetail): void {
  const totals = element(view.document, 'dl');
  term(totals, 'Subtotal', order.totals.subtotal);
  term(totals, order.totals.discount_code ? `Discount (${order.totals.discount_code})` : 'Discount', order.totals.discount);
  term(totals, 'Shipping', order.totals.shipping);
  term(totals, 'Taxes', order.totals.taxes);
  term(totals, 'Total', order.totals.total);
  term(totals, 'Refunded', order.totals.refund);

  const customer = element(view.document, 'dl', '', 'cg-account-customer');
  term(customer, 'Email', order.customer.email);
  term(customer, 'Phone', order.customer.phone);
  term(customer, 'Payment method', order.customer.payment_method);
  addressTerm(customer, 'Address for shipping', order.customer.shipping_address);
  term(customer, 'Shipping method', order.customer.shipping_method);
  addressTerm(customer, 'Address for billing', order.customer.billing_address);
  view.content.append(
    element(view.document, 'h2', 'Order totals'), totals,
    element(view.document, 'h2', 'Order details'), customer,
  );
}

function addressTerm(list: HTMLDListElement, name: string, address: string | null): void {
  const value = term(list, name, address);
  if (value) {
    value.classList.add('cg-account-address-text');
    value.style.whiteSpace = 'pre-line';
  }
}

export function mountAccountSubscriptions(root: HTMLElement, account: Account, options: AccountComponentOptions = {}): () => void {
  return mountAccountView(root, account, options, async view => {
    const list = element(view.document, 'div', '', 'cg-account-list');
    const more = element(view.document, 'button', 'Load more');
    more.type = 'button';
    let nextPage: number | null = 1;
    const load = async () => {
      if (nextPage === null) return;
      const page = await account.listSubscriptions({ page: nextPage, signal: view.signal });
      if (view.signal.aborted) return;

      page.data.forEach(subscription => list.append(subscriptionCard(view, subscription)));
      if (nextPage === 1 && page.data.length === 0) list.append(element(view.document, 'p', 'No subscriptions yet.'));
      nextPage = page.next_page;
      more.hidden = nextPage === null;
    };
    more.hidden = true;
    more.addEventListener('click', () => view.run(more, load));
    view.content.append(element(view.document, 'h1', 'Subscriptions'), list, more);
    await load();
  });
}

const addressFields = [
  ['name', 'Name', 'name'],
  ['phone', 'Phone', 'tel'],
  ['address_line_one', 'Street address', 'address-line1'],
  ['address_line_two', 'Apartment, suite, etc.', 'address-line2'],
  ['city', 'City', 'address-level2'],
  ['state', 'State or province', 'address-level1'],
  ['postal_code', 'Postal code', 'postal-code'],
  ['country', 'Country code', 'country'],
] as const;

export function mountAccountAddresses(root: HTMLElement, account: Account, options: AccountComponentOptions = {}): () => void {
  return mountAccountView(root, account, options, async view => {
    const addresses = await account.getAddresses({ signal: view.signal });
    if (view.signal.aborted) return;
    view.content.append(
      element(view.document, 'h1', 'Saved addresses'),
      addressForm(view, 'shipping_address', addresses.shipping_address),
      addressForm(view, 'billing_address', addresses.billing_address),
    );
  });
}

let addressFormId = 0;

function addressForm(view: AccountView, key: 'shipping_address' | 'billing_address', initial: AccountAddress | null): HTMLElement {
  const purpose = key === 'shipping_address' ? 'shipping' : 'billing';
  const form = element(view.document, 'form', '', 'cg-account-address');
  const fieldset = element(view.document, 'fieldset');
  fieldset.append(element(view.document, 'legend', purpose === 'shipping' ? 'Shipping address' : 'Billing address'));
  const id = ++addressFormId;
  const inputs = addressFields.map(([name, label, auto]) => {
    const field = element(view.document, 'label', label);
    const input = element(view.document, 'input');
    input.name = name;
    input.setAttribute('autocomplete', `${purpose} ${auto}`);
    input.value = initial?.[name] ?? '';
    if (name === 'phone') input.type = 'tel';
    if (name === 'country') {
      input.pattern = '[A-Za-z]{2}';
      input.maxLength = 2;
      input.placeholder = 'US';
    }
    const error = element(view.document, 'p', '', 'cg-account-field-error');
    error.id = `cg-account-${purpose}-${id}-${name}-error`;
    error.hidden = true;
    input.setAttribute('aria-describedby', error.id);
    const showError = (message = '') => {
      error.textContent = message;
      error.hidden = !message;
      if (message) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    };
    input.addEventListener('input', () => showError());
    field.append(input);
    fieldset.append(field, error);
    return { name, input, showError };
  });

  const save = element(view.document, 'button', 'Save address');
  save.type = 'submit';
  form.addEventListener('submit', event => {
    event.preventDefault();
    view.run(save, async () => {
      const address: AccountAddress = {};
      for (const { name, input, showError } of inputs) {
        showError();
        const value = input.value.trim();
        address[name] = name === 'country' ? value.toUpperCase() || null : value || null;
      }
      try {
        const saved = await view.account.updateAddresses({ [key]: address }, { signal: view.signal });
        if (view.signal.aborted) return;
        for (const { name, input } of inputs) input.value = saved[key]?.[name] ?? '';
        view.status.textContent = 'Address saved.';
      } catch (error) {
        if (view.signal.aborted) return;
        if (!(error instanceof CartGenieError && error.isValidationError)) throw error;
        let firstInvalid: HTMLInputElement | undefined;
        for (const { name, input, showError } of inputs) {
          const message = error.errors[`${key}.${name}`]?.[0];
          if (message) {
            showError(message);
            firstInvalid ??= input;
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
