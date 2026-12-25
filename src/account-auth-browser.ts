export interface AccountBrowser {
  readonly location: Pick<Location, 'href' | 'assign'>;
  readonly history: Pick<History, 'state' | 'replaceState'>;
  readonly crypto: Pick<Crypto, 'getRandomValues' | 'subtle'>;
  readonly sessionStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

export interface AccountAuthorizationRequest {
  state: string;
  code_challenge: string;
  return_to: string;
}

export interface AccountCodeExchange {
  code: string;
  code_verifier: string;
}

export interface AccountAuthorizationResponse {
  state: string | null;
  code: string | null;
  error: string | null;
}

interface AccountBrowserAuthOptions {
  storageKey: string;
  authorizationOrigin: string;
  authorize(input: AccountAuthorizationRequest): Promise<string>;
  exchange(input: AccountCodeExchange): Promise<void>;
}

interface AccountAuthorizationProof {
  state: string;
  verifier: string;
  returnTo: string;
  expiresAt: number;
}

const CALLBACK_KEYS = ['cg_account_state', 'cg_account_code', 'cg_account_error'] as const;
const MAX_PROOF_AGE_MS = 5 * 60_000;

/** Removes the callback before any request or third-party script needs to read the URL. */
export function captureAccountAuthorization(browser: AccountBrowser = window): AccountAuthorizationResponse | null {
  const url = new URL(browser.location.href);
  const params = new URLSearchParams(url.hash.slice(1));
  if (!CALLBACK_KEYS.some(key => params.has(key))) return null;

  const [state, code, error] = CALLBACK_KEYS.map(key => {
    const entries = params.getAll(key);
    params.delete(key);
    return entries.length === 1 ? entries[0] ?? null : null;
  });
  url.hash = params.toString();
  browser.history.replaceState(browser.history.state, '', url);

  return { state: state ?? null, code: code ?? null, error: error ?? null };
}

export class AccountBrowserAuth {
  private readonly options: AccountBrowserAuthOptions;
  private readonly browser: AccountBrowser;

  constructor(options: AccountBrowserAuthOptions, browser: AccountBrowser = window) {
    this.options = options;
    this.browser = browser;
  }

  async start(returnTo = this.browser.location.href): Promise<void> {
    const current = new URL(this.browser.location.href);
    const destination = new URL(returnTo, current);
    if (destination.origin !== current.origin || destination.username || destination.password) {
      throw new Error('The account return URL must be on this storefront.');
    }
    const normalized = storefrontReturnTo(destination);

    const state = randomHex(this.browser.crypto);
    const verifier = randomHex(this.browser.crypto);
    const digest = await this.browser.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const codeChallenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const authorizationUrl = new URL(await this.options.authorize({
      state,
      code_challenge: codeChallenge,
      return_to: normalized,
    }));
    if (authorizationUrl.origin !== this.options.authorizationOrigin || authorizationUrl.username || authorizationUrl.password) {
      throw new Error('The account sign-in URL did not match the CartGenie API host.');
    }

    const proof: AccountAuthorizationProof = {
      state,
      verifier,
      returnTo: normalized,
      expiresAt: Date.now() + MAX_PROOF_AGE_MS,
    };
    this.browser.sessionStorage.setItem(this.options.storageKey, JSON.stringify(proof));
    this.browser.location.assign(authorizationUrl.href);
  }

  async complete(response: AccountAuthorizationResponse | null): Promise<'no-callback' | 'authenticated' | 'signed-out' | 'invalid'> {
    if (response === null) return 'no-callback';

    const proof = this.readProof();
    if (proof === null || response.state !== proof.state) return 'invalid';
    this.browser.sessionStorage.removeItem(this.options.storageKey);

    if (response.error && !response.code) return 'signed-out';

    const current = storefrontReturnTo(new URL(this.browser.location.href));
    if (!response.code || response.error || proof.returnTo !== current) return 'invalid';

    await this.options.exchange({ code: response.code, code_verifier: proof.verifier });
    return 'authenticated';
  }

  private readProof(): AccountAuthorizationProof | null {
    const raw = this.browser.sessionStorage.getItem(this.options.storageKey);
    if (raw === null) return null;

    try {
      const proof = JSON.parse(raw) as Partial<AccountAuthorizationProof> | null;
      if (proof && typeof proof.state === 'string' && typeof proof.verifier === 'string' &&
        typeof proof.returnTo === 'string' && typeof proof.expiresAt === 'number' && proof.expiresAt > Date.now()) {
        return proof as AccountAuthorizationProof;
      }
    } catch {
      // The browser may contain an incomplete authorization attempt.
    }

    this.browser.sessionStorage.removeItem(this.options.storageKey);
    return null;
  }
}

function storefrontReturnTo(url: URL): string {
  const [id, duplicate] = url.searchParams.getAll('id');
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  url.search = id && duplicate === undefined && /^[a-zA-Z0-9]{1,80}$/.test(id) ? `?id=${id}` : '';
  url.hash = '';
  return url.href;
}

function randomHex(crypto: AccountBrowser['crypto']): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
}
