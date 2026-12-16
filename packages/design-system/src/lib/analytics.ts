/**
 * Visit counting and error reports through PostHog, shared by every Sierra
 * site so that one PostHog project covers them all. Each event carries the
 * site's name in `site`, beside PostHog's own `$host`, to filter by.
 *
 * Nothing runs without a key, or on a host that is not listed: development,
 * previews and test runs send nothing.
 *
 * Cookies need the reader's consent. Until they allow them, and when they
 * decline, visits are counted and nothing is kept on the device but the
 * answer. The choice is one cookie on the parent domain, so it holds on every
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

/**
 * Query and fragment parameters that carry a credential or an address.
 * PostHog masks these in what it keeps on the device (the entry address);
 * `scrubText` removes them, and anything named like them, from what is sent.
 */
export const SECRET_PARAMS: readonly string[] = [
  "access_token",
  "refresh_token",
  "provider_token",
  "provider_refresh_token",
  "id_token",
  "confirmation_token",
  "invite_token",
  "recovery_token",
  "token",
  "token_hash",
  "code",
  "otp",
  "password",
  "secret",
  "signature",
  "sig",
  "session",
  "key",
  "apikey",
  "api_key",
  "email",
];

const SECRET_NAME =
  "(?:[\\w.\\-]*(?:token|secret|password|passwd|signature|otp)[\\w.\\-]*|code|key|apikey|api_key|email|session|sig)";
// A parameter is found wherever it follows "?", "&", "#" or ";", written
// plainly or percent-encoded any number of times (an address inside a
// "next=" parameter), in a whole address or inside other text: a link's
// href in a click, a message in an error report.
const ENCODED = "%(?:25)*";
const SECRET_PARAM = new RegExp(
  `([?&#;]|${ENCODED}(?:3F|26|23|3B))(${SECRET_NAME})(=|${ENCODED}3D)(?:(?!${ENCODED}(?:26|23|3B))[^&#;\\s"'<>)\\]}])*`,
  "gi",
);
const USERINFO = /(\b[a-z][a-z0-9+.\-]*:\/\/)[^/?#@\s"'<>]+@/gi;
const WHOLE_URL = /^\s*https?:\/\/\S+\s*$/i;

/** Pure: whether analytics runs for this key on this host. */
export function analyticsEnabled(
  key: string | undefined,
  hostname: string,
  hosts: readonly string[],
): key is string {
  return Boolean(key?.trim()) && hosts.includes(hostname.toLowerCase());
}

/**
 * Pure: text without the credentials an address in it carries. The value of
 * every secret parameter is removed and its name kept ("?code=&next=/"), so
 * nothing else in the text is rewritten. "user:password@" goes too.
 * `privateUrls` also drops the whole query and fragment when the text is one
 * http(s) address.
 */
export function scrubText(value: string, privateUrls = false): string {
  if (privateUrls && WHOLE_URL.test(value)) {
    const end = value.search(/[?#]/);
    if (end !== -1) value = value.slice(0, end);
  }
  return value.replace(SECRET_PARAM, "$1$2$3").replace(USERINFO, "$1");
}

const MAX_DEPTH = 12;

function scrubValue(value: unknown, privateUrls: boolean, depth: number): unknown {
  if (typeof value === "string") return scrubText(value, privateUrls);
  if (!value || typeof value !== "object" || depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++)
      value[i] = scrubValue(value[i], privateUrls, depth + 1);
    return value;
  }
  const record = value as Record<string, unknown>;
  for (const name of Object.keys(record))
    record[name] = scrubValue(record[name], privateUrls, depth + 1);
  return value;
}

export interface AnalyticsEvent {
  properties?: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
}

/**
 * Pure: the last step before an event is sent. Names the site and scrubs
 * every text the event carries, however deep: the page, the referrer, the
 * entry page, the copies PostHog keeps on the person, the elements of a
 * click (a link's href, a form's action) and the messages of an error.
 */
export function prepareEvent<T extends AnalyticsEvent>(
  event: T,
  site: string,
  privateUrls = false,
): T {
  event.properties ??= {};
  event.properties.site = site;
  scrubValue(event.properties, privateUrls, 0);
  scrubValue(event.$set, privateUrls, 0);
  scrubValue(event.$set_once, privateUrls, 0);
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

/** Settles when startAnalytics has run; calls made before then wait for it. */
let started = false;
let resolveClient!: (client: AnalyticsClient | null) => void;
const client = new Promise<AnalyticsClient | null>((resolve) => {
  resolveClient = resolve;
});
let identity: { id: string; properties?: Record<string, unknown> } | undefined;

/**
 * Start analytics for this page. Safe to call on every page load and after
 * each client-side navigation: only the first call does anything. The other
 * functions here may be called before it; they take effect once it has run.
 */
export function startAnalytics(options: AnalyticsOptions): void {
  if (started) return;
  started = true;
  const { key, hosts } = options;
  if (
    typeof window === "undefined" ||
    !analyticsEnabled(key, window.location.hostname, hosts)
  ) {
    resolveClient(null);
    return;
  }
  import("./analytics-client")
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
    .catch(() => null)
    .then(resolveClient);
}

function withClient(run: (ready: AnalyticsClient) => void): Promise<void> {
  return client.then((ready) => {
    if (ready) run(ready);
  });
}

/**
 * The reader's choice about cookies; "off" when analytics is not running.
 * Waits for startAnalytics.
 */
export async function getConsent(): Promise<Consent> {
  const ready = await client;
  return ready ? ready.consent() : "off";
}

/** Record the reader's choice. It holds on every subdomain. */
export function setConsent(allow: boolean): void {
  void withClient((ready) => {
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
  void withClient((ready) => {
    if (identity?.id === id && ready.consent() === "granted")
      ready.identify(id, properties);
  });
}

/**
 * Sign-out: later events belong to nobody. The cookie choice is kept. The
 * identity is in a cookie shared by every Sierra site, so wait for the
 * promise (briefly) before leaving the page, or the next page is still the
 * member's.
 */
export function resetIdentity(): Promise<void> {
  identity = undefined;
  return withClient((ready) => ready.reset());
}

/** Record a named event. */
export function capture(
  event: string,
  properties?: Record<string, unknown>,
): void {
  void withClient((ready) => ready.capture(event, properties));
}

/** Report an error the page caught itself. Uncaught ones are reported without this. */
export function captureError(
  error: unknown,
  properties?: Record<string, unknown>,
): void {
  void withClient((ready) => ready.captureError(error, properties));
}
