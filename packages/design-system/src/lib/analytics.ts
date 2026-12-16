/**
 * Visit counting and error reports through PostHog, shared by every Sierra
 * site so that one PostHog project covers them all. Each event carries the
 * site's name in `site`, beside PostHog's own `$host`, to filter by.
 *
 * Nothing runs without a key, or on a host that is not listed: development,
 * previews and test runs send nothing.
 *
 * Cookies need the reader's consent. Until they allow them, and when they
 * decline, visits are counted without cookies or any other storage on the
 * device. The choice is one cookie on the parent domain, so it holds on every
 * subdomain. `Analytics.astro` renders the question; a site with its own
 * design asks it itself with `getConsent()` and `setConsent()`.
 *
 * The PostHog library is loaded on demand, in its own chunk, bundled with the
 * site: no script comes from another origin.
 */

export interface AnalyticsOptions {
  /** The PostHog project key. Empty or missing turns analytics off. */
  key: string | undefined;
  /** The site's name on every event: "website", "grid", "members". */
  site: string;
  /** Hostnames it runs on. Any other host (localhost, a preview) sends nothing. */
  hosts: readonly string[];
  /** Record clicks and form submissions. Default true; turn off where pages hold private data. */
  autocapture?: boolean;
  /** Remove the whole query string and fragment from recorded addresses, not only the known secrets. */
  privateUrls?: boolean;
  /** Where events are sent. Default PostHog US. */
  apiHost?: string;
  /**
   * Send events from automated browsers too. They are dropped by default,
   * which keeps crawlers out of the counts; an end-to-end test sets this.
   */
  countAutomated?: boolean;
}

/** "off" when analytics is not running here. */
export type Consent = "granted" | "denied" | "pending" | "off";

/** The cookie holding the choice, on the parent domain. */
export const CONSENT_COOKIE = "sierra_analytics_consent";
/** Fired on `document` when the choice changes; `detail` is the new Consent. */
export const CONSENT_EVENT = "sierra:analytics-consent";
/** Fired on `document` to ask the question again (a "Cookies" link). */
export const CONSENT_OPEN_EVENT = "sierra:analytics-consent-open";

const DEFAULT_API_HOST = "https://us.i.posthog.com";

/** Query and fragment parameters that can carry a credential or an address. */
const SECRET_PARAMS = new Set([
  "access_token",
  "refresh_token",
  "provider_token",
  "provider_refresh_token",
  "id_token",
  "token",
  "token_hash",
  "code",
  "otp",
  "password",
  "secret",
  "key",
  "apikey",
  "api_key",
  "email",
]);

/** Pure: whether analytics runs for this key on this host. */
export function analyticsEnabled(
  key: string | undefined,
  hostname: string,
  hosts: readonly string[],
): key is string {
  return Boolean(key?.trim()) && hosts.includes(hostname.toLowerCase());
}

function scrubParams(text: string): string {
  const params = new URLSearchParams(text);
  let changed = false;
  for (const name of [...params.keys()]) {
    if (!SECRET_PARAMS.has(name.toLowerCase())) continue;
    params.delete(name);
    changed = true;
  }
  return changed ? params.toString() : text;
}

/**
 * Pure: an address without what must not leave the browser. Credentials in
 * the query or the fragment are always removed; `privateUrls` removes both
 * parts whole. A value that is not an http(s) address is returned unchanged.
 */
export function scrubUrl(value: string, privateUrls = false): string {
  if (!/^https?:\/\//i.test(value)) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (privateUrls) {
    if (!url.search && !url.hash) return value;
    url.search = "";
    url.hash = "";
    return url.href;
  }
  const search = url.search ? scrubParams(url.search.slice(1)) : "";
  // A fragment is scrubbed only when it is a parameter list (an OAuth
  // "#access_token=…"); "#section" and "#/route" stay as they are.
  const fragment = url.hash.slice(1);
  const hash =
    fragment.includes("=") && !fragment.startsWith("/")
      ? scrubParams(fragment)
      : fragment;
  if (search === url.search.slice(1) && hash === fragment) return value;
  url.search = search;
  url.hash = hash;
  return url.href;
}

function scrubRecord(
  record: Record<string, unknown> | undefined,
  privateUrls: boolean,
): void {
  if (!record) return;
  for (const [name, value] of Object.entries(record)) {
    if (typeof value === "string") record[name] = scrubUrl(value, privateUrls);
  }
}

export interface AnalyticsEvent {
  properties?: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
}

/**
 * Pure: the last step before an event is sent. Names the site and scrubs
 * every address the event carries (the page, the referrer, the entry page and
 * the copies PostHog keeps on the person).
 */
export function prepareEvent<T extends AnalyticsEvent>(
  event: T,
  site: string,
  privateUrls = false,
): T {
  event.properties ??= {};
  event.properties.site = site;
  scrubRecord(event.properties, privateUrls);
  scrubRecord(event.$set, privateUrls);
  scrubRecord(event.$set_once, privateUrls);
  for (const nested of ["$set", "$set_once"] as const) {
    const record = event.properties[nested];
    if (record && typeof record === "object")
      scrubRecord(record as Record<string, unknown>, privateUrls);
  }
  return event;
}

/** What this module needs of the PostHog client (lib/analytics-client). */
export interface AnalyticsClient {
  consent(): Exclude<Consent, "off">;
  setConsent(allow: boolean): void;
  identify(id: string, properties?: Record<string, unknown>): void;
  reset(): void;
  capture(event: string, properties?: Record<string, unknown>): void;
  captureError(error: unknown, properties?: Record<string, unknown>): void;
}

let client: Promise<AnalyticsClient | null> | undefined;
let identity: { id: string; properties?: Record<string, unknown> } | undefined;

/**
 * Start analytics for this page. Safe to call on every page load and after
 * each client-side navigation: only the first call does anything.
 */
export function startAnalytics(options: AnalyticsOptions): void {
  if (client) return;
  const { key, hosts } = options;
  if (
    typeof window === "undefined" ||
    !analyticsEnabled(key, window.location.hostname, hosts)
  ) {
    client = Promise.resolve(null);
    return;
  }
  client = import("./analytics-client")
    .then(({ createAnalyticsClient }) =>
      createAnalyticsClient({
        key,
        site: options.site,
        apiHost: options.apiHost ?? DEFAULT_API_HOST,
        autocapture: options.autocapture ?? true,
        privateUrls: options.privateUrls ?? false,
        countAutomated: options.countAutomated ?? false,
      }),
    )
    // A blocked or failed load must not break the page it measures.
    .catch(() => null);
}

function withClient(run: (ready: AnalyticsClient) => void): void {
  void client?.then((ready) => {
    if (ready) run(ready);
  });
}

/** The reader's choice about cookies; "off" when analytics is not running. */
export async function getConsent(): Promise<Consent> {
  const ready = await client;
  return ready ? ready.consent() : "off";
}

/** Record the reader's choice. It holds on every subdomain. */
export function setConsent(allow: boolean): void {
  withClient((ready) => {
    ready.setConsent(allow);
    // A member who signed in before allowing cookies is named from here on.
    if (allow && identity) ready.identify(identity.id, identity.properties);
    document.dispatchEvent(
      new CustomEvent<Consent>(CONSENT_EVENT, { detail: ready.consent() }),
    );
  });
}

/** Ask the question again, from a "Cookies" link or button. */
export function openConsent(): void {
  document.dispatchEvent(new CustomEvent(CONSENT_OPEN_EVENT));
}

/**
 * Tie this browser's events to a signed-in person. Without consent to
 * cookies the visit stays anonymous; the name is applied if they allow them.
 */
export function identify(
  id: string,
  properties?: Record<string, unknown>,
): void {
  identity = { id, properties };
  withClient((ready) => {
    if (ready.consent() === "granted") ready.identify(id, properties);
  });
}

/** Sign-out: later events belong to nobody. The cookie choice is kept. */
export function resetIdentity(): void {
  identity = undefined;
  withClient((ready) => ready.reset());
}

/** Record a named event. */
export function capture(
  event: string,
  properties?: Record<string, unknown>,
): void {
  withClient((ready) => ready.capture(event, properties));
}

/** Report an error the page caught itself. Uncaught ones are reported without this. */
export function captureError(
  error: unknown,
  properties?: Record<string, unknown>,
): void {
  withClient((ready) => ready.captureError(error, properties));
}
