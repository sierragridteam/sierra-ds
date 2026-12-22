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
  /** Record clicks and form submissions. Default true, and false with `privateUrls`. */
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

// "=" written plainly or percent-encoded any number of times (an address
// inside a "next=" parameter). Group 1 holds the "25"s: how deep it is encoded.
const EQUALS = /=|%((?:25){0,6})3D/gi;
// The JSON form, in an error that quotes a response: "name":"value".
const JSON_PAIR = /"([^"\\\n]{1,240})"\s{0,64}:\s{0,64}"/g;
const JSON_PAIR_ESCAPED = /\\"([^"\\\n]{1,240})\\"\s{0,64}:\s{0,64}\\"/g;
// ":" is not part of a name: PostHog writes a click's path as
// `tag.class:attr__name="value"`, and a class must not make the attribute secret.
const NAME_TAIL = /[\p{L}\p{N}_.\-\[\]~+$]{1,240}$/u;
const ESCAPE = /%([0-9A-F]{2})/gi;
// Up to the last "@" before the path: a password may hold one.
const USERINFO = /\b([a-z][a-z0-9+.\-]{0,20}:\/\/)[^/?#\s"<>]{1,512}@/gi;
const USERINFO_RELATIVE = /(^|[\s"'=(,\[;])(\/\/)[^/?#\s"<>:]{0,128}:[^/?#\s"<>]{0,512}@/g;
const EMAIL =
  /(?<!%)(?<!%[0-9A-Fa-f])(?:[\p{L}\p{N}_.+\-']|%(?:25){0,4}2[BE]){1,64}(?:@|%(?:25){0,4}40)[\p{L}\p{N}][\p{L}\p{N}\-]{0,62}(?:\.[\p{L}\p{N}\-]{1,63}){0,8}\.(?!(?:png|jpe?g|gif|svg|webp|avif|ico|js|mjs|cjs|ts|css|map|json|html?|woff2?)(?![\p{L}\p{N}]))\p{L}{2,24}/giu;
const WHOLE_ADDRESS = /^\s*(?:https?:\/\/|\/)\S*$/i;
const ADDRESS_IN_TEXT = /((?:https?|wss?):\/\/[^\s"'<>?#]{1,2048})(?:[?#]\S*)?/gi;

/** Pure: whether analytics runs for this key on this host. */
export function analyticsEnabled(
  key: string | undefined,
  hostname: string,
  hosts: readonly string[],
): key is string {
  return Boolean(key?.trim()) && hosts.includes(hostname.toLowerCase());
}

/** What stands where a token or an email address was. It must not read as a secret's name. */
const REMOVED = "<removed>";

function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name) || name.split(/[^\p{L}\p{N}]+/u).some((part) => SECRET_SHORT_NAME.test(part));
}

/** Undo percent-encoding, however many times it was applied; never throws. */
function decodeLoosely(text: string): string {
  for (let i = 0; i < 8 && text.includes("%"); i++) {
    const next = text.replace(ESCAPE, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    if (next === text) break;
    text = next;
  }
  return text;
}

/** The quote a value opens with: `"`, `'` or an escaped `\"`; "" when it is not quoted. */
function openingQuote(text: string, from: number): string {
  if (text.startsWith('\\"', from)) return '\\"';
  return text[from] === '"' || text[from] === "'" ? text[from] : "";
}

/**
 * Where the value starting at `from` ends. A quoted value ends after its
 * closing quote and whatever runs on from it, or with the text when the
 * quote is never closed. Any other ends at "&", at white space, or at an encoded "&" of an address that
 * encloses it. Nothing else ends it, not even the quote that closes the
 * markup or JSON it sits in: a password may hold any of those, and removing
 * too much costs nothing.
 */
function valueEnd(text: string, from: number, encoded: number, quote: string): number {
  if (quote) {
    let close = -1;
    for (let i = from + quote.length; i < text.length && close === -1; i++) {
      if (text.startsWith(quote, i)) close = i + quote.length;
      else if (text[i] === "\\") i++;
    }
    if (close === -1) return text.length;
    // What runs on after the closing quote goes too: the quote may have been part of the value.
    from = close;
  }
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === "&") return i;
    if (char === " " || char === "\n" || char === "\t" || char === "\r") return i;
    if (char !== "%" || encoded < 0) continue;
    let j = i + 1;
    let level = 0;
    while (level < encoded && text.startsWith("25", j)) {
      j += 2;
      level++;
    }
    if (text.startsWith("26", j)) return i;
  }
  return text.length;
}

/** Every "name=value" whose name reads as a secret loses its value. */
function scrubParams(text: string): string {
  if (!text.includes("=") && !/%(?:25)*3D/i.test(text)) return text;
  EQUALS.lastIndex = 0;
  let out = "";
  let copied = 0;
  let after = 0;
  for (let equals = EQUALS.exec(text); equals; equals = EQUALS.exec(text)) {
    // The name is whatever identifier ends at the "=", read through any encoding.
    // It cannot reach back past the "=" before this one.
    const before = text.slice(Math.max(after, equals.index - 240), equals.index);
    after = equals.index + equals[0].length;
    const decoded = decodeLoosely(before);
    const name = NAME_TAIL.exec(decoded)?.[0];
    if (!name || !isSecretName(name)) continue;
    const start = equals.index + equals[0].length;
    const encoded = equals[1] === undefined ? -1 : equals[1].length / 2;
    // A quoted value leaves its quotes, so what it sat in still parses.
    const quote = openingQuote(text, start);
    const end = valueEnd(text, start, encoded, quote);
    const quotes = quote + quote;
    out += text.slice(copied, start) + quotes;
    copied = end;
    after = end;
    EQUALS.lastIndex = end;
  }
  return copied ? out + text.slice(copied) : text;
}

function scrubJsonPairs(text: string, pair: RegExp, quote: string): string {
  pair.lastIndex = 0;
  let out = "";
  let copied = 0;
  for (let found = pair.exec(text); found; found = pair.exec(text)) {
    if (!isSecretName(found[1])) continue;
    const start = found.index + found[0].length;
    // To the closing quote, which stays; to the end when there is none.
    let end = start;
    const closes = (at: number) => at >= text.length || text.startsWith(quote, at);
    // An escaped character is stepped over whole: '\"' in JSON, '\\\"' in JSON quoted in a string.
    const step = (at: number) =>
      at + (text[at] !== "\\" ? 1 : quote === '"' ? 2 : text.startsWith('\\\\\\"', at) ? 4 : 1);
    while (!closes(end)) end = step(end);
    // A closing quote is followed by "," "}" "]" or the end. Anything else and the quote was inside the value.
    while (end < text.length && !/^(?:\\?["'])?\s*(?:[,}\]]|$)/.test(text.slice(end + quote.length, end + quote.length + 24))) {
      end = step(end);
      while (!closes(end)) end = step(end);
    }
    out += text.slice(copied, start);
    copied = Math.min(end, text.length);
    pair.lastIndex = copied;
  }
  return copied ? out + text.slice(copied) : text;
}

/** A secret "name":"value" loses its value, in JSON and in JSON quoted inside a string. */
function scrubJson(text: string): string {
  if (!text.includes('"')) return text;
  return scrubJsonPairs(scrubJsonPairs(text, JSON_PAIR, '"'), JSON_PAIR_ESCAPED, '\\"');
}

const isTokenChar = (code: number) =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 45;

/** Signed tokens: "eyJ…", a dot, a part, a dot, a part. One pass over the text. */
function scrubTokens(text: string): string {
  let at = text.indexOf("eyJ");
  if (at === -1) return text;
  const run = (from: number) => {
    let end = from;
    while (end < text.length && isTokenChar(text.charCodeAt(end))) end++;
    return end;
  };
  let out = "";
  let copied = 0;
  while (at !== -1) {
    const first = run(at);
    const second = text[first] === "." ? run(first + 1) : -1;
    const third = second !== -1 && text[second] === "." ? run(second + 1) : -1;
    // A part may be empty (no signature, no encrypted key); a header and two dots make a token.
    if (third !== -1 && first - at >= 8 && third - first > 10) {
      // An encrypted token has two parts more.
      let last = third;
      while (text[last] === "." && run(last + 1) > last + 1) last = run(last + 1);
      out += text.slice(copied, at) + REMOVED;
      copied = last;
      at = text.indexOf("eyJ", last);
    } else at = text.indexOf("eyJ", second === -1 ? first : first + 1);
  }
  return copied ? out + text.slice(copied) : text;
}

/**
 * Pure: text without the credentials and addresses of people that it
 * carries. Wherever "name=value" appears with a name that reads as a secret
 * (in a whole address, a relative one, one nested in another parameter, a
 * cookie header, an error message), the value goes and the name stays
 * ("?code=&next=/"); so does a secret "name":"value" in quoted JSON.
 * "user:password@", signed tokens (JWTs) and email addresses go wherever
 * they are. A value that is not quoted ends at "&" or white space, which is
 * exact for an address and takes too much rather than too little anywhere
 * else. `privateUrls` also drops the whole query and fragment of an
 * address: of the text when it is one, absolute or starting with "/", and of
 * any absolute address inside it.
 *
 * It does not understand prose: a secret that is a path segment, or has no
 * name before it, stays. Keep those out of addresses and error messages.
 */
export function scrubText(value: string, privateUrls = false): string {
  if (privateUrls) value = withoutQueries(value);
  // Named values, then whole things, then named values again: an address
  // that goes can take the end of a value's marker with it.
  value = scrubJson(scrubParams(value));
  if (value.includes("//")) value = value.replace(USERINFO, "$1").replace(USERINFO_RELATIVE, "$1$2");
  value = scrubTokens(value);
  if (value.includes("@") || /%(?:25)*40/.test(value)) value = value.replace(EMAIL, REMOVED);
  value = scrubJson(scrubParams(value));
  // Again: what was removed may have been all that kept the text from being an address.
  return privateUrls ? withoutQueries(value) : value;
}

function withoutQueries(value: string): string {
  if (WHOLE_ADDRESS.test(value)) {
    const end = value.search(/[?#]/);
    return end === -1 ? value : value.slice(0, end);
  }
  return value.includes("://") ? value.replace(ADDRESS_IN_TEXT, "$1") : value;
}

const isSecretAttribute = (name: string) => name.startsWith("attr__") && isSecretName(name.slice(6));
// The names PostHog gives a click's attributes. After '\"' one of these means
// the value ended in a backslash and the quote closes it.
const CHAIN_NAME_AHEAD = /(?:attr__[^"=\s]{0,200}|attr_id|nth-child|nth-of-type|text|href)="/y;

/**
 * Pure: a click's path (PostHog's `$elements_chain`) with each attribute's
 * value scrubbed on its own, and emptied when the attribute's name reads as
 * a secret (`data-token`). PostHog writes it as
 * `tag.class:name="value"name="value";tag…`, a '"' inside a value as '\"'.
 * Tags, classes and names are never changed. One pass over the text.
 */
export function scrubChain(chain: string, privateUrls = false): string {
  let out = "";
  let at = 0;
  for (let equals = chain.indexOf('="'); equals !== -1; equals = chain.indexOf('="', at)) {
    // The value runs to the first '"' with no backslash before it. One with a
    // backslash is part of the value, unless a name follows it or the text ends.
    let end = equals + 2;
    for (end = chain.indexOf('"', end); end !== -1; end = chain.indexOf('"', end + 1)) {
      if (chain[end - 1] !== "\\") break;
      CHAIN_NAME_AHEAD.lastIndex = end + 1;
      if (end + 1 >= chain.length || CHAIN_NAME_AHEAD.test(chain)) break;
    }
    // A value that is never closed runs to the end, and is closed.
    if (end === -1) end = chain.length;
    // Before the "=": a name alone, or at the start of an element its tag and classes, ":" and the name.
    const before = chain.slice(at, equals);
    const element = at === 0 || before.startsWith(";") ? before.indexOf(":attr__") : -1;
    let value = "";
    if (!isSecretAttribute(element === -1 ? before : before.slice(element + 1))) {
      const raw = chain.slice(equals + 2, Math.min(end, chain.length));
      // Read as it is written, escaped quotes and all: nothing is lost by decoding it and writing it again.
      value = scrubText(raw, privateUrls).replace(/\\+$/, "");
    }
    // A tag, classes and a name hold no white space or quote: anything that does was misread, and is text.
    out += (/[\s"]/.test(before) ? scrubText(before, privateUrls) : before) + '="' + value + '"';
    at = Math.min(end + 1, chain.length);
  }
  // No attribute at all: not a path PostHog wrote, so it is read as plain text.
  return at === 0 ? scrubText(chain, privateUrls) : out + chain.slice(at);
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

/** Properties that identify the browser, the person or the project, never scrubbed. */
export const ID_PROPERTIES: readonly string[] = [
  "distinct_id",
  "$user_id",
  "$device_id",
  "$anon_distinct_id",
  "$session_id",
  "$window_id",
  "token",
];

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
  // PostHog's own ids pass as they are: an account id is opaque by contract
  // (identify), and scrubbing one would merge everybody it matched.
  const ids = ID_PROPERTIES.map((name) => event.properties?.[name]);
  // A click's path has its own grammar; its elements may also come as a list.
  const chain = event.properties.$elements_chain;
  const elements = event.properties.$elements;
  if (Array.isArray(elements))
    for (const element of elements as Record<string, unknown>[])
      if (element && typeof element === "object")
        for (const name of Object.keys(element))
          if (isSecretAttribute(name) && typeof element[name] === "string") element[name] = "";
  const seen = new WeakSet<object>();
  scrubDeep(event.properties, privateUrls, seen);
  if (typeof chain === "string") event.properties.$elements_chain = scrubChain(chain, privateUrls);
  ID_PROPERTIES.forEach((name, i) => {
    if (ids[i] !== undefined) event.properties![name] = ids[i];
  });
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
        autocapture: options.autocapture ?? !options.privateUrls,
        privateUrls: options.privateUrls ?? false,
        countAutomated: options.countAutomated ?? false,
      }),
    )
    // A blocked or failed load must not break the page it measures.
    .catch(() => null)
    .then(resolveClient);
}

function withClient(run: (ready: AnalyticsClient) => void): Promise<void> {
  return client
    .then((ready) => {
      if (ready) run(ready);
    })
    // Analytics failing must never fail what called it (a sign-out).
    .catch(() => undefined);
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
 * `id` must be opaque (an account's uuid), never an email address: it is
 * kept in a cookie as given.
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
