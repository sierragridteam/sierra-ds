/**
 * The PostHog client behind lib/analytics. Import lib/analytics, not this:
 * it loads this module on demand so the library stays out of the page's
 * first script.
 *
 * The slim build with two extension groups is used, and nothing is loaded
 * from PostHog's servers at run time, so a site's script policy can stay
 * `'self'`. Only the event endpoint needs to be allowed in `connect-src`.
 */
import posthog from "posthog-js/dist/module.slim.no-external.js";
import {
  AnalyticsExtensions,
  ErrorTrackingExtensions,
} from "posthog-js/dist/extension-bundles.js";
import {
  CONSENT_COOKIE,
  SECRET_PARAMS,
  prepareEvent,
  scrubDeep,
  type AnalyticsClient,
} from "./analytics";

export interface AnalyticsClientOptions {
  key: string;
  site: string;
  apiHost: string;
  autocapture: boolean;
  privateUrls: boolean;
  countAutomated: boolean;
}

export function createAnalyticsClient(
  options: AnalyticsClientOptions,
): AnalyticsClient {
  const { site, privateUrls } = options;
  // PostHog keeps the address and the referrer a visit began with (in its
  // cookie, when cookies are allowed). It rewrites them while it records an
  // event, before before_send runs, so that is where they are scrubbed:
  // on every event, and after each change of consent or identity.
  const scrubStored = () => {
    try {
      for (const store of [posthog.persistence, posthog.sessionPersistence]) {
        if (!store) continue;
        const changed: Record<string, unknown> = {};
        for (const [name, value] of Object.entries(store.props)) {
          // The ids are opaque by contract (identify) and must stay as they are.
          if (name === "distinct_id" || name === "$user_id" || name === "$device_id") continue;
          const before = JSON.stringify(value);
          if (before === undefined) continue;
          const after = scrubDeep(JSON.parse(before) as unknown, privateUrls);
          if (JSON.stringify(after) !== before) changed[name] = after;
        }
        if (Object.keys(changed).length) store.register(changed);
      }
    } catch {
      /* Storage blocked or a value that is not JSON: nothing to rewrite. */
    }
  };

  posthog.init(options.key, {
    api_host: options.apiHost,
    ui_host: "https://us.posthog.com",
    defaults: "2026-08-30",
    // No cookies or storage until the reader allows them. While they have not
    // chosen, and when they decline, visits are counted without either
    // (PostHog's cookieless mode, which the project must have enabled).
    cookieless_mode: "on_reject",
    opt_out_capturing_by_default: true,
    // The choice itself is a cookie on the parent domain: one answer for
    // every subdomain.
    opt_out_capturing_persistence_type: "cookie",
    consent_persistence_name: CONSENT_COOKIE,
    cross_subdomain_cookie: true,
    person_profiles: "identified_only",
    capture_pageview: "history_change",
    capture_pageleave: true,
    autocapture: options.autocapture,
    capture_exceptions: {
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      capture_console_errors: false,
    },
    disable_session_recording: true,
    disable_surveys: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
    opt_out_useragent_filter: options.countAutomated,
    // Mask the listed parameters in the page address as PostHog reads it.
    // What it keeps on the device is scrubbed in full below (scrubStored).
    mask_personal_data_properties: true,
    custom_personal_data_properties: [...SECRET_PARAMS],
    before_send: (event) => {
      scrubStored();
      return event ? prepareEvent(event, site, privateUrls) : event;
    },
    __extensionClasses: {
      ...ErrorTrackingExtensions,
      autocapture: AnalyticsExtensions.autocapture,
      historyAutocapture: AnalyticsExtensions.historyAutocapture,
    },
  });

  scrubStored();

  const consent = () => posthog.get_explicit_consent_status();
  const setConsent = (allow: boolean, announce = true) => {
    if (allow) {
      posthog.opt_in_capturing(announce ? undefined : { captureEventName: false });
      scrubStored();
    } else {
      posthog.opt_out_capturing();
      // PostHog clears its cookies and localStorage; its tab id is left behind.
      try {
        for (const name of Object.keys(sessionStorage))
          if (name.startsWith("ph_")) sessionStorage.removeItem(name);
      } catch {
        /* Storage blocked: nothing was kept. */
      }
    }
  };

  return {
    consent,
    setConsent,
    identify: (id, properties) => posthog.identify(id, properties),
    reset() {
      // PostHog's reset forgets the cookie choice with the identity. The
      // choice is the browser's, not the account's: put it back.
      const before = consent();
      posthog.reset();
      scrubStored();
      if (before !== "pending") setConsent(before === "granted", false);
    },
    capture: (event, properties) => {
      posthog.capture(event, properties);
    },
    captureError: (error, properties) => {
      posthog.captureException(error, properties);
    },
  };
}
