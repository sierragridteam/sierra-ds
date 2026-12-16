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
 * Query parameters that carry a credential or an address, for PostHog's own
 * masking of the page address. `scrubText` is what the guarantee rests on:
 * it catches these and anything named like them, in what is sent and in
 * what PostHog keeps on the device.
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

// A parameter is secret when its name contains one of these, or is one of
// the short names. Broad on purpose: a harmless parameter that loses its
// value ("zipcode", "keyword") costs a detail in a report, a credential that
// keeps its value cannot be taken back.
const SECRET_NAME =
  /token|secret|passw|pwd|signature|otp|key|code|session|jwt|auth|hash|ticket|credential|email/i;
const SECRET_SHORT_NAME = /^(?:sig|sid|pass)$/i;

// "name=" after a separator, written plainly or percent-encoded any number
// of times (an address inside a "next=" parameter), or at the very start of
// the text. Group 2 is how many times the separator is encoded.
const PARAM_HEAD =
  /(^|[?&#;]|%((?:25){0,4})(?:3F|26|23|3B))((?:[\w.\-\[\]]|%5B|%5D){1,80})(=|%(?:25){0,4}3D)/gi;
const USERINFO = /\b((?:https?|wss?|ftp):\/\/)[^/?#@\s"'<>]{1,256}@/gi;
// Three base64url parts: a signed token (a Supabase session is one).
const JWT = /\beyJ[\w\-]{8,4096}\.[\w\-]{8,4096}\.[\w\-]{8,1024}/g;
const EMAIL = /[\w.+\-]{1,64}(?:@|%40)[a-z0-9\-]{1,63}(?:\.[a-z0-9\-]{1,63}){1,8}/gi;
const WHOLE_ADDRESS = /^\s*(?:https?:\/\/|\/)\S*$/i;
/** Pure: whether analytics runs for this key on this host. */
export function analyticsEnabled(
  key: string | undefined,
  hostname: string,
  hosts: readonly string[],
): key is string {
  return Boolean(key?.trim()) && hosts.includes(hostname.toLowerCase());
}

/** Where the value starting at `from` ends: at the next separator no more encoded than its own. */
function valueEnd(text: string, from: number, encoded: number, semicolon: boolean): number {
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === "&" || char === "#" || char === '"' || char === "'" || char === "<" || char === ">") return i;
    if (char === ";" && semicolon) return i;
    if (char === " " || char === "\n" || char === "\t" || char === "\r") return i;
    if (char !== "%" || encoded < 0) continue;
    // "%26", "%2526", …: a separator of the enclosing address, up to our own level.
    let j = i + 1;
    let level = 0;
    while (level < encoded && text.startsWith("25", j)) {
      j += 2;
      level++;
    }
    const code = text.slice(j, j + 2).toUpperCase();
    if (code === "26" || code === "23" || (code === "3B" && semicolon)) return i;
  }
  return text.length;
}

function scrubParams(text: string): string {
  PARAM_HEAD.lastIndex = 0;
  let out = "";
  let copied = 0;
  for (let head = PARAM_HEAD.exec(text); head; head = PARAM_HEAD.exec(text)) {
    const [whole, separator, levels, name] = head;
    const plainName = name.replace(/%5B|%5D|[\[\]]/gi, "");
    const start = head.index + whole.length;
    if (SECRET_NAME.test(plainName) || SECRET_SHORT_NAME.test(plainName)) {
      const encoded = levels === undefined ? -1 : levels.length / 2;
      const end = valueEnd(text, start, encoded, /^(?:;|%(?:25)*3B)$/i.test(separator));
      out += text.slice(copied, start);
      copied = end;
      PARAM_HEAD.lastIndex = end;
    } else if (whole.length === 0) PARAM_HEAD.lastIndex++;
  }
  return copied ? out + text.slice(copied) : text;
}

/**
 * Pure: text without the credentials and addresses of people that an
 * address in it carries. A parameter named like a secret keeps its name and
 * loses its value ("?code=&next=/"), wherever it is: a whole address, a
 * relative one, one nested in another parameter, one inside other text.
 * "user:password@", signed tokens (JWTs) and email addresses go too.
 * `privateUrls` also drops the whole query and fragment when the text is one
 * address, absolute or starting with "/".
 *
 * It does not understand prose: a secret that is a path segment, or sits in
 * a message with no "name=" before it, stays. Keep those out of addresses
 * and error messages.
 */
export function scrubText(value: string, privateUrls = false): string {
  if (privateUrls && WHOLE_ADDRESS.test(value)) {
    const end = value.search(/[?#]/);
    if (end !== -1) value = value.slice(0, end);
  }
  return scrubParams(value)
    .replace(USERINFO, "$1")
    .replace(JWT, "<token>")
    .replace(EMAIL, "<email>");
}

/** Pure: `value` with every text in it scrubbed, in place, however deep. */
export function scrubDeep<T>(value: T, privateUrls = false, seen = new WeakSet<object>()): T {
  if (typeof value === "string") return scrubText(value, privateUrls) as T;
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  const record = value as Record<string, unknown>;
  for (const name of Object.keys(record))
    record[name] = scrubDeep(record[name], privateUrls, seen);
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
  const seen = new WeakSet<object>();
  scrubDeep(event.properties, privateUrls, seen);
  scrubDeep(event.$set, privateUrls, seen);
  scrubDeep(event.$set_once, privateUrls, seen);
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
 * Waits for startAnalytics: call that first, on every page.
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
 * promise before leaving the page, or the next page is still the member's.
 * It settles within two seconds whatever happens.
 */
export function resetIdentity(): Promise<void> {
  identity = undefined;
  return Promise.race([
    withClient((ready) => ready.reset()),
    new Promise<void>((resolve) => setTimeout(resolve, 2000)),
  ]);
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
