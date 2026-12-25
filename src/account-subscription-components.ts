import type {
  AccountRenewalAction,
  AccountRenewalDateChange,
  AccountRenewalInput,
  AccountRenewalItemResult,
  AccountRenewalPreview,
  AccountSubscription,
  AccountSubscriptionControl,
} from './account-types';
import { accountError, dateLabel, element, image, stateLabel, term, type AccountView } from './account-view';
import { CartGenieError } from './errors';

const renewalLabels: Record<AccountRenewalAction, string> = {
  skip_next: 'Skip next renewal',
  reschedule: 'Change renewal date',
};

const controlLabels: Record<AccountSubscriptionControl, string> = {
  pause: 'Pause',
  resume: 'Resume',
  cancel: 'Cancel subscription',
};

export function subscriptionCard(view: AccountView, initial: AccountSubscription, titleTag: 'h2' | 'h4' = 'h2'): HTMLElement {
  const card = element(view.document, 'article', '', 'cg-account-subscription');
  const render = (subscription: AccountSubscription) => {
    const inline = titleTag === 'h4';
    const heading = element(view.document, titleTag, inline ? 'Subscription' : subscription.name);
    const thumbnail = inline ? null : image(view, subscription.image_url, subscription.name);
    const fields = element(view.document, 'dl');
    if (!inline) {
      for (const option of subscription.options) term(fields, option.name, option.value);
      term(fields, 'Quantity', subscription.quantity);
    }
    term(fields, 'Status', stateLabel(subscription.status));
    const closed = subscription.status === 'canceled' || subscription.status === 'ended';
    const renewalPrice = closed ? null : subscriptionRenewalPrice(subscription);
    term(fields, renewalPrice === null ? 'Price at purchase' : 'Renewal price',
      renewalPrice ?? money(subscription.amount, subscription.currency, subscription.currency_minor_digits));
    term(fields, 'Frequency', subscription.formatted_interval);
    term(fields, 'Last billed', dateLabel(subscription.last_billed_at, subscription.store_timezone));
    const nextRenewal = closed ? null : term(fields, 'Next renewal', dateLabel(subscription.next_renewal_at, subscription.store_timezone));
    term(fields, 'Payments left', subscription.term_remaining);
    term(fields, 'Ends', dateLabel(subscription.ends_at, subscription.store_timezone));

    const actions = element(view.document, 'div', '', 'cg-account-actions');
    const panel = element(view.document, 'div');
    const apply = async (action: AccountSubscriptionControl) => {
      const changed = await view.account.controlSubscription(subscription.ref, action, { signal: view.signal });
      if (!view.signal.aborted) render(changed);
    };
    const cancel = () => {
      const prompt = element(view.document, 'p', 'Cancel this subscription and stop future renewals?');
      const confirm = actionButton(view, 'Confirm cancellation', button => view.run(button, () => apply('cancel')));
      const dismiss = actionButton(view, 'Keep subscription', () => {
        panel.replaceChildren();
        actions.hidden = false;
      });
      actions.hidden = true;
      panel.replaceChildren(prompt, confirm, dismiss);
      confirm.focus();
    };

    for (const action of subscription.actions) {
      if (action === 'update-payment') {
        actions.append(actionButton(view, 'Update payment', button => view.run(button, async () => {
          const url = await view.account.paymentPortalUrl(subscription.ref, { signal: view.signal });
          if (!view.signal.aborted) view.browser.location.assign(url);
        })));
      } else if (action === 'cancel') {
        actions.append(actionButton(view, controlLabels.cancel, cancel));
      } else if (action === 'pause' || action === 'resume') {
        actions.append(actionButton(view, controlLabels[action], button => view.run(button, () => apply(action))));
      } else if (action === 'skip_next' || action === 'reschedule') {
        actions.append(actionButton(view, renewalLabels[action], () => {
          actions.hidden = true;
          panel.replaceChildren(renewalForm(view, subscription, action, () => {
            panel.replaceChildren();
            actions.hidden = false;
          }, target => {
            if (nextRenewal) nextRenewal.textContent = dateLabel(target, subscription.store_timezone);
          }));
        }));
      }
    }

    card.replaceChildren(heading, ...(thumbnail ? [thumbnail] : []), fields, actions, panel);
  };
  render(initial);
  return card;
}

function renewalForm(
  view: AccountView,
  subscription: AccountSubscription,
  action: AccountRenewalAction,
  close: () => void,
  updateDate: (target: string) => void,
): HTMLElement {
  const panel = element(view.document, 'section', '', 'cg-account-renewal');
  const form = element(view.document, 'form');
  const inputs = element(view.document, 'fieldset');
  inputs.append(element(view.document, 'legend', renewalLabels[action]));
  const date = action === 'reschedule' ? element(view.document, 'input') : null;
  if (date) {
    const label = element(view.document, 'label', 'New renewal date');
    date.type = 'date';
    date.required = true;
    label.append(date);
    inputs.append(label);
  }

  const related = element(view.document, 'input');
  related.type = 'checkbox';
  related.checked = true;
  const relatedLabel = element(view.document, 'label');
  relatedLabel.append(related, 'Include eligible subscriptions with the same renewal date');
  relatedLabel.hidden = true;
  const review = element(view.document, 'button', 'Review change');
  review.type = 'submit';
  inputs.append(relatedLabel, review);
  form.append(inputs);

  const output = element(view.document, 'section', '', 'cg-account-renewal-result');
  output.setAttribute('aria-live', 'polite');
  let pending = false;
  let needsRetry = false;
  inputs.addEventListener('change', () => output.replaceChildren());

  const confirmButton = (label: string, preview: AccountRenewalPreview) =>
    actionButton(view, label, button => view.run(button, () => confirm(preview)));

  const showPreview = (preview: AccountRenewalPreview, message?: string) => {
    if (preview.include_related) relatedLabel.hidden = preview.items.length <= 1;
    const summary = renewalSummary(view, preview.items, preview.store_timezone, subscription.store_timezone);
    output.replaceChildren(summary, confirmButton('Confirm', preview));
    if (message) output.prepend(element(view.document, 'p', message));
  };

  const confirm = async (preview: AccountRenewalPreview) => {
    pending = true;
    needsRetry = false;
    inputs.disabled = true;
    try {
      const result = await view.account.confirmRenewal(subscription.ref, preview, { signal: view.signal });
      if (view.signal.aborted) return;

      const summary = renewalSummary(view, result.items, result.store_timezone, subscription.store_timezone);
      output.replaceChildren(summary);
      const updated = result.items.find(item => item.subscription_ref === subscription.ref && item.status === 'succeeded');
      if (updated) updateDate(updated.target_renewal_at);
      needsRetry = result.items.some(item => item.status === 'unknown');
    } catch (error) {
      if (view.signal.aborted) return;
      if (error instanceof CartGenieError && error.status === 401) throw error;
      if (error instanceof CartGenieError && error.status === 409 && error.code !== 'subscription_action_in_progress') {
        const fresh = error.data as AccountRenewalPreview | undefined;
        if (error.code === 'renewal_quote_changed' && Array.isArray(fresh?.items)) {
          showPreview(fresh, 'The renewal details changed. Review the updated dates before confirming.');
        } else {
          output.replaceChildren(element(view.document, 'p', accountError(error)));
        }
        return;
      }

      if (error instanceof CartGenieError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429 && error.code !== 'subscription_action_in_progress') {
        output.replaceChildren(element(view.document, 'p', accountError(error)));
        return;
      }

      needsRetry = true;
      output.replaceChildren(element(view.document, 'p', 'We could not verify the result. Retry the same confirmation.'));
    } finally {
      pending = false;
      inputs.disabled = needsRetry;
      if (needsRetry && !view.signal.aborted) output.append(confirmButton('Retry this confirmation', preview));
    }
  };

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (pending || needsRetry) return;

    view.run(review, async () => {
      const input: AccountRenewalInput = action === 'reschedule'
        ? { action, include_related: related.checked, renewal_date: date?.value ?? '' }
        : { action, include_related: related.checked };
      pending = true;
      inputs.disabled = true;
      output.replaceChildren();
      try {
        const preview = await view.account.previewRenewal(subscription.ref, input, { signal: view.signal });
        if (!view.signal.aborted) showPreview(preview);
      } catch (error) {
        if (error instanceof CartGenieError && error.status === 401) throw error;
        if (error instanceof CartGenieError && error.code === 'renewal_group_too_large') relatedLabel.hidden = false;
        if (!view.signal.aborted) output.append(element(view.document, 'p', accountError(error)));
      } finally {
        pending = false;
        inputs.disabled = false;
      }
    });
  });
  related.addEventListener('change', () => output.replaceChildren());

  panel.append(form, output, actionButton(view, 'Close', () => {
    if (pending || needsRetry) {
      view.status.textContent = 'Check the renewal result before closing.';
      return;
    }
    close();
  }));
  return panel;
}

function renewalSummary(
  view: AccountView,
  items: (AccountRenewalDateChange | AccountRenewalItemResult)[],
  timezone: string,
  subscriptionTimeZone?: string,
): HTMLElement {
  const list = element(view.document, 'ul');
  for (const item of items) {
    const line = element(view.document, 'li');
    const fields = element(view.document, 'dl');
    line.append(element(view.document, 'strong', item.name), fields);
    term(fields, 'Previous renewal', dateLabel(item.previous_renewal_at, timezone, subscriptionTimeZone));
    term(fields, 'New renewal', dateLabel(item.target_renewal_at, timezone, subscriptionTimeZone));
    if ('status' in item) term(fields, 'Result', item.message ?? stateLabel(item.status));
    list.append(line);
  }
  return list;
}

export function subscriptionRenewalPrice(
  subscription: Pick<AccountSubscription, 'renewal_amount' | 'currency' | 'currency_minor_digits'>,
): string | null {
  const amount = subscription.renewal_amount;
  return typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0
    ? money(amount, subscription.currency, subscription.currency_minor_digits)
    : null;
}

function money(amount: number, currency: string, minorDigits: number): string {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: currency.toUpperCase(),
    minimumFractionDigits: minorDigits,
    maximumFractionDigits: minorDigits,
  }).format(amount / 10 ** minorDigits);
}

function actionButton(view: AccountView, label: string, run: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const button = element(view.document, 'button', label);
  button.type = 'button';
  button.addEventListener('click', () => run(button));
  return button;
}
