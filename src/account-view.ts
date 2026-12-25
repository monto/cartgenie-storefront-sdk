import { captureAccountAuthorization, type AccountAuthorizationResponse } from './account-auth-browser';
import { CartGenieError } from './errors';
import type { Account } from './resources/account';

export interface AccountComponentOptions {
  loginPath?: string;
  ordersPath?: string;
  orderPath?: (ref: string) => string;
  subscriptionsPath?: string;
  addressesPath?: string;
  /** Capture the callback before loading other scripts, then pass it to the mounted component. */
  callback?: AccountAuthorizationResponse | null;
  onAuthenticated?: () => void;
}

export interface AccountView {
  account: Account;
  document: Document;
  browser: Window;
  content: HTMLElement;
  status: HTMLElement;
  signal: AbortSignal;
  options: AccountComponentOptions;
  run(button: HTMLButtonElement, work: () => Promise<void>): void;
}

export function mountAccountView(
  root: HTMLElement,
  account: Account,
  options: AccountComponentOptions,
  render: (view: AccountView) => void | Promise<void>,
  login = false,
): () => void {
  const document = root.ownerDocument;
  const browser = document.defaultView;
  if (!browser) throw new Error('Account components require a browser document.');

  let active: AbortController | undefined;
  let callback = options.callback === undefined ? captureAccountAuthorization(browser) : options.callback;
  let sessionVisible = false;
  let checking = false;
  root.classList.add('cg-account');

  const clear = () => {
    active?.abort();
    sessionVisible = false;
    root.replaceChildren();
  };

  const load = async () => {
    clear();
    const controller = new AbortController();
    active = controller;

    const status = element(document, 'p', 'Checking your account…', 'cg-account-status');
    status.setAttribute('role', 'status');
    const content = element(document, 'div', '', 'cg-account-content');
    const view: AccountView = {
      account, document, browser, content, status, signal: controller.signal, options,
      run: (button, work) => {
        if (button.disabled || view.signal.aborted) return;
        button.disabled = true;
        status.textContent = '';
        void work().catch(error => showFailure(view, error)).finally(() => {
          if (!view.signal.aborted) button.disabled = false;
        });
      },
    };
    root.append(status, content);
    const attempt = callback;
    callback = null;

    try {
      const auth = account.browserAuth(browser);
      const result = await auth.complete(attempt);
      if (view.signal.aborted) return;

      if (result === 'authenticated' || account.hasSession) {
        await account.session({ signal: view.signal });
        if (view.signal.aborted) return;

        if (login) {
          if (options.onAuthenticated) options.onAuthenticated();
          else navigate(view, options.ordersPath ?? '/account/orders');
          return;
        }

        root.prepend(accountNav(view));
        sessionVisible = true;
        status.textContent = '';
        await render(view);
        return;
      }

      if (result === 'no-callback') {
        await auth.start();
        return;
      }

      status.textContent = result === 'invalid' ? 'The sign-in request expired. Try again.' : '';

      if (login) await render(view);
      else content.append(signInLink(view));
    } catch (error) {
      if (view.signal.aborted) return;
      showFailure(view, error);
      if (login && !account.hasSession) await render(view);
      else if (!content.hasChildNodes()) content.append(signInLink(view));
    }
  };

  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) void load();
  };
  const showSignedOut = () => {
    clear();
    const link = element(document, 'a', 'Sign in to your account');
    link.href = storefrontUrl(browser, options.loginPath ?? '/account/login').href;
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
  const stopWatching = login ? undefined : account.watchLogout(browser, showSignedOut);
  browser.addEventListener('pagehide', clear);
  browser.addEventListener('pageshow', onPageShow);
  browser.addEventListener('focus', checkSession);
  document.addEventListener('visibilitychange', checkSession);
  void load();

  return () => {
    browser.removeEventListener('pagehide', clear);
    browser.removeEventListener('pageshow', onPageShow);
    browser.removeEventListener('focus', checkSession);
    document.removeEventListener('visibilitychange', checkSession);
    stopWatching?.();
    clear();
  };
}

function accountNav(view: AccountView): HTMLElement {
  const nav = element(view.document, 'nav', '', 'cg-account-nav');
  nav.setAttribute('aria-label', 'Account');
  nav.append(
    internalLink(view, 'Orders', view.options.ordersPath ?? '/account/orders'),
    internalLink(view, 'Subscriptions', view.options.subscriptionsPath ?? '/account/subscriptions'),
    internalLink(view, 'Addresses', view.options.addressesPath ?? '/account/addresses'),
  );
  const logout = element(view.document, 'button', 'Sign out');
  logout.type = 'button';
  logout.addEventListener('click', () => view.run(logout, async () => {
    view.content.replaceChildren();
    await view.account.logout({ signal: view.signal });
    navigate(view, view.options.loginPath ?? '/account/login');
  }));
  nav.append(logout);
  return nav;
}

function signInLink(view: AccountView): HTMLElement {
  return internalLink(view, 'Sign in to your account', view.options.loginPath ?? '/account/login');
}

function showFailure(view: AccountView, error: unknown): void {
  if (view.signal.aborted) return;
  if (error instanceof CartGenieError && error.status === 401) {
    view.content.replaceChildren(signInLink(view));
    view.status.textContent = 'Sign in to your account to continue.';
    return;
  }
  view.status.textContent = accountError(error);
}

export function accountError(error: unknown): string {
  if (error instanceof CartGenieError) {
    if (error.code === 'renewal_group_too_large') return 'Clear the related subscriptions checkbox and update this subscription on its own.';
    if (error.status === 404) return 'This information is unavailable.';
    if (error.status === 409) return 'This information changed. Review the details and try again.';
    if (error.status === 422) return 'Check the details and try again.';
    if (error.status === 429) return 'Please wait before trying again.';
  }
  return 'We could not finish your request. Try again.';
}

export function element<K extends keyof HTMLElementTagNameMap>(
  document: Document,
  tag: K,
  text = '',
  className = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function internalLink(view: AccountView, label: string, path: string): HTMLElement {
  const url = storefrontUrl(view.browser, path);
  const link = element(view.document, 'a', label);
  link.href = url.href;
  return link;
}

export function navigate(view: AccountView, path: string): void {
  if (!view.signal.aborted) view.browser.location.assign(storefrontUrl(view.browser, path).href);
}

function storefrontUrl(browser: Window, path: string): URL {
  const url = new URL(path, browser.location.href);
  if (url.origin !== browser.location.origin || url.username || url.password) {
    throw new Error('Account pages must use the current storefront origin.');
  }
  return url;
}

export function externalLink(view: AccountView, label: string, address: string | null | undefined): HTMLElement | null {
  const url = externalUrl(address);
  if (!url) return null;

  const anchor = element(view.document, 'a', label);
  anchor.href = url.href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

export function image(view: AccountView, address: string | null | undefined, title: string): HTMLImageElement | null {
  const url = externalUrl(address);
  if (!url) return null;

  const node = element(view.document, 'img');
  node.src = url.href;
  node.alt = title;
  node.loading = 'lazy';
  node.referrerPolicy = 'no-referrer';
  return node;
}

function externalUrl(address: string | null | undefined): URL | null {
  if (!address) return null;
  try {
    const url = new URL(address);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export function dateLabel(date: string | null, ...timeZones: (string | undefined)[]): string {
  if (!date) return '';
  const value = new Date(date);
  if (!Number.isFinite(value.getTime())) return '';

  for (const timeZone of timeZones) {
    if (!timeZone) continue;
    try {
      return value.toLocaleDateString(undefined, { timeZone });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }

  return value.toLocaleDateString();
}

export function stateLabel(state: string): string {
  if (state === 'partial') return 'Partially fulfilled';
  const label = state.replace(/[-_]/g, ' ');
  return label.slice(0, 1).toUpperCase() + label.slice(1);
}

export function term(list: HTMLDListElement, name: string, value: string | number | null | undefined): HTMLElement | null {
  if (value === null || value === undefined || value === '') return null;
  const description = element(list.ownerDocument, 'dd', String(value));
  list.append(element(list.ownerDocument, 'dt', name), description);
  return description;
}
