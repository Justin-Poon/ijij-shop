export interface Env {
  DB: D1Database;
  FILES: R2Bucket;

  SITE_URL: string;
  EMAIL_FROM: string;
  EMAIL_REPLY_TO?: string;
  DOWNLOAD_DAYS: string;
  DOWNLOAD_MAX: string;
  GUIDE_KEY: string;

  // Secrets (set with `wrangler pages secret put` or in .dev.vars)
  STRIPE_SECRET_KEY: string;
  STRIPE_PUBLISHABLE_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  STRIPE_PRICE_BUNDLE: string;
  STRIPE_PRICE_UPGRADE: string;
  PLANNER_14_URL: string;
  PLANNER_21_URL: string;
  /** Crossed-out "was" price on the product page, in cents (e.g. "4500"). Display only: the charge is always the Stripe price. */
  PRICE_WAS?: string;
  /** The code handed out in exchange for an email on the product page (a Stripe promotion code). */
  DISCOUNT_CODE?: string;
  RESEND_API_KEY?: string;
  ADMIN_TOKEN?: string;

  // Bot protection (optional: everything still works without them)
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_HOSTNAMES?: string; // comma-separated frontend hostnames the token must come from
  CHECKOUT_LIMITER?: RateLimit;
  TRACK_LIMITER?: RateLimit;

  // Testing only: point Stripe calls at a mock server.
  STRIPE_API_BASE?: string;
}
