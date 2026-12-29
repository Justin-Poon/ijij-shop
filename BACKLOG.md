# Shop notes

**Tasks live in Life OS** (since 6 Dec). This file keeps notes only; open items were moved there. See CLAUDE.md "Tasks live in Life OS".

## Launch: brought forward to Sun 20 Dec 2026 by Justin (was Wed 23 Dec)
- 20 Dec: shop footer's "coming soon / waitlist" line removed; bio page's first card is the shop (`/go/shop`), old waitlist links open the shop.
Countdown in Life OS (project "Launch the v2 guide"). No waitlist (dropped 6 Dec).
- 6 Dec: Stripe live (US$40, JAPLAN10 -> $36), test data cleared, the reviewed v2 guide (92 pages) is the file buyers get
  (backups of earlier files in R2 under backups/).

## Priorities by revenue impact (Justin, 30 Nov)
1. Release the new guide. 2. Farm Facebook views (Autoposter in the studio). 3. Test Claude-made animations.

## Live setup (reference)
- 20 Dec: price dropped to US$30 (`price_1Uot5qAg0KVyXnxVPJxqXbiV`; JAPLAN10 -> $27). The US$40 price below is the old one.
- Stripe live: US$40 bundle `price_1UfTzlAg0KVyXnxV0cWRA5fd`, US$10 upgrade `price_1UeOGmAg0KVyXnxVOLfnipdc` (hidden until the
  `PLANNER_21_URL` secret is set), JAPLAN10, webhook `we_1Ue7BQAg0KVyXnxVL1OMBtNn` → https://shop.itsjustinjapan.com/api/stripe-webhook.
- Worker secrets: STRIPE_*, ADMIN_TOKEN (admin + resend tool), RESEND_API_KEY, TURNSTILE_SECRET, PLANNER_14_URL.
- Guide PDF in R2 `ijij-shop-files` as `japan-the-complete-guide.pdf`. Downloads: 60 days, 200 downloads, refresh page at /download/refresh.
- Replies: hello@itsjustinjapan.com is a Namecheap Private Email mailbox.
- Guide fixes are logged in `ijij-guide-builder/GUIDE_CHANGES.md`.

## Admin page tidy-up (20 Dec)
- Order: Overview (four numbers in a grid; tap one to see its chart) → Sales (funnel, by source, A/B) → Bio link → Reviews → Test order.
- Waitlist section removed from the page (the API and /waitlist page still exist). "Tapped the guide" on the bio stats now counts the
  new shop card (`shop`) as well as the old Etsy / Gumroad planner cards.

## How-tos
- **Free test of the buyer flow (20 Dec):** shop admin → "Test the buyer flow" → enter an email → "Send me a test order".
  It makes a US$0 order (`test_…`, left out of the stats), sends the real order email and gives the thank-you page and download link.
  It doesn't exercise Stripe's card form (`functions/api/admin/test-order.ts`; covered in `scripts/e2e.sh`).
- The FAQ promises free updates ("I'll send you the newest guide"): send it with Resend from `/admin` when someone asks.
- Keep editing the same Canva planner designs (no new copies), so existing buyers' links always open the latest version.
- Bio links: use `?src=tiktok` / `?src=ig` so the admin can tell where buyers came from.
- Web version of the guide (idea, UI inspired by Blissbook): sections collapsed by default, a menu that expands chapter → section,
  phone first, buyers only, built from the same content as the PDF. Open questions are in Life OS ("Guide as a web app").

## Waitlist: dropped (Justin, 6 Dec)
Only 2 sign-ups (both 23 Nov). The /waitlist page and code still exist; the shop's "Join the waitlist" line and the bio's
/waitlist short link get swapped on launch day (task in Life OS).

## Current planners on Gumroad (26 Nov, from Justin)
- 14-day: https://justinjapan.gumroad.com/l/editable-14-day
- 21-day: https://justinjapan.gumroad.com/l/editable-21-day
- 4 Dec: switched back to Etsy (Justin). The Gumroad labels stay in bio/worker.ts so it's a one-line swap in bio/index.html next time.
- 21 Dec: bio stats used up D1's free 5M daily row reads (about 35 queries over bio_events per admin page load). Now one read per load, counted in code (functions/api/admin/bio.ts). If bio_events gets very large (100k+ rows), move to a daily roll-up table.
- 22 Dec: price shown as $45 crossed out, $30 (PRICE_WAS in wrangler.toml; display only, Stripe still charges $30). Justin's call after being told the guide was only ever sold at $40 and $30. Listing says 92 pages (counted from the PDF); hero image redone with 92.
- 22 Dec: bio stats now read one summary row per finished day (table bio_daily, migration 0008, applied live) plus today's visits, and the result is kept for 5 minutes ("Refresh now" on the admin page counts again). Totals over several days are the days added up, so a returning visitor counts once per day (Justin OK'd this). Parked: counting at write time; Cloudflare's analytics store.
- 22 Dec: A/B test now has version C, the long sales page (public/index.html blocks with class `vc`, public/vc.css, product.js `variant === "c"`): sale bar with a 6-hour countdown that restarts per visitor, problems, how it works, page-number questions, six unblurred pages (public/inside/), contents, offer box joined to the normal checkout form, the real review carousel, about Justin, final button, buy bar, leaving pop-up. New visitors: 50% C, 25% A, 25% B (`?v=c` forces it). Refund policy now has a 7-day money-back promise (Justin asked for the guarantee). Justin's calls, flagged to him: the restarting countdown and the $45 was-price.
- 22 Dec: Etsy sales per day are in the shop database (table etsy_daily, migration 0009, day totals only, loaded from Justin's 2026 Sold-orders CSV: 968 orders to 22 Dec). The Bio link stats show Guide sales (Etsy + shop), sales per guide tap and sales per post. To refresh: get a new CSV from Justin and run scripts/etsy-daily.py.
- 22 Dec (later): Justin took version C out of the A/B test. Back to 50/50 A and B; visitors who had C are re-drawn; the C page is kept and `?v=c` previews it. The 7-day money-back promise is still in the refund policy.
- 23 Dec: funnel check. Live page loads, price shows, card form mounts in ~2.6 s, Purchase validates, bio link redirects. Stripe has 3 payments ever, all succeeded (no declines). Turnstile: 310 checks issued 20-22 Dec, 187 solved; the rest may be bounces, bots or my own test visits. Added checkout steps to tracking (events `start`, `submit`, `blocked`; shown in the admin funnel) to see whether real people are stopped by the bot check.
- 23 Dec: price US$29 (`price_1UpZFdAg0KVyXnxVaCBdNzUC`; JAPLAN10 -> $26.10), still shown against a crossed-out $45. Rating line under the price: 4.6 from 142 Etsy reviews (from Justin's export). Bio card no longer says NEW.
- 23 Dec: email capture on the shop page ("Free: my Japan booking list"; Justin found "Not ready to buy yet?" too salesy): POST /api/checklist saves the address to table waitlist (source checklist-…) and emails the free list (public/free/what-to-book-before-japan.pdf, pages 17-19 of the guide). Every list email has an unsubscribe link (/unsubscribe, signed). Admin has an Email list section. Also: approximate local price beside the US$ price (src/localprice.ts, display only), 12 more Etsy reviews in the carousel.
- 23 Dec: one-tap pay at the top of the shop page (Stripe Express Checkout Element: Apple Pay / Google Pay / Link, own Elements group, `mountExpress` in product.js). Only shows when the device has a wallet. NOT tested with a real wallet payment yet (can't from the build machine): Justin to try it once.
- 23 Dec: the free-list sign-up is hidden on the shop page for now (the section has `hidden`); Justin wants it nicer before it goes back. The endpoint, email, PDF and admin Email list are all still in place.
- 23 Dec: 10% off for an email, as a pop-up with the guide cover (opens once per visitor after ~10 s or a third of the way down; link under the price reopens it): POST /api/discount saves the address (table waitlist, source discount-…) and returns DISCOUNT_CODE (JAPLAN10), which the page shows and applies. No email is sent.
- 23 Dec: local-currency charging (Justin: "charge in local currency"). Visitors in AUD, CAD, GBP, EUR, SGD, NZD, HKD, CHF, SEK, NOK, DKK, PLN countries see and are charged a round local price (US price x daily rate, e.g. A$45); everyone else pays US dollars (others outside the US see their currency with "charged as US$29"). `quoteFor` in src/pricing.ts, `toLocal` in src/localprice.ts; the page sends the currency + total it showed and the server honours it within 3%. Orders keep what was paid (amount_total, currency) plus amount_usd (migration 0010, applied live) so the stats still add up in US dollars. Popup photo: Spenser Sembrat / Unsplash.
- 23 Dec (later): price US$19 (`price_1Upap3Ag0KVyXnxV69FDeoO9`; JAPLAN10 -> $17.10; about A$29 for an Australian), still against a crossed-out $45.
- 23 Dec (later): Justin switched off the 10%-for-an-email pop-up and the one-tap pay button for now. Both are still in the code: remove `hidden` on `.tenoff-link` and `data-off` on `#express` in public/index.html to bring them back. The discount code box in the checkout still works.
- 23 Dec (evening): price back to US$30 (`price_1Uot5qAg0KVyXnxVPJxqXbiV`), still against a crossed-out $45.
- 24 Dec: price US$10 (`price_1UpxMmAg0KVyXnxVd8Ak2bre`), still against a crossed-out $45.
- 24 Dec: hello@itsjustinjapan.com added to the bio page footer, under the social icons.
