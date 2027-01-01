#!/usr/bin/env bash
# End-to-end test against a local Cloudflare runtime and a fake Stripe API.
# Runs: quote/discounts -> payment -> thank-you lookup -> webhook -> download -> resend -> refund.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT=8799
MOCK=12111
SITE="http://localhost:$PORT"
STATE=".wrangler/e2e"
WHSEC="whsec_e2e_secret"
ADMIN="e2e-admin-token"
rm -rf "$STATE"

cleanup() {
  kill "${MOCK_PID:-}" "${DEV_PID:-}" 2>/dev/null || true
  pkill -f "wrangler dev --port $PORT" 2>/dev/null || true
  pkill -f "socket-addr=entry=localhost:$PORT" 2>/dev/null || true
}
trap cleanup EXIT

node scripts/mock-stripe.mjs $MOCK "$SITE" > /tmp/ijij-mock.log 2>&1 & MOCK_PID=$!

npx wrangler d1 migrations apply ijij-shop --local --persist-to "$STATE" >/dev/null
printf '%%PDF-1.4 fake guide for tests\n' > /tmp/ijij-guide.pdf
npx wrangler r2 object put ijij-shop-files/japan-the-complete-guide.pdf --file /tmp/ijij-guide.pdf --local --persist-to "$STATE" >/dev/null

printf '%%PDF-1.4 fake eat shop do for tests\n' > /tmp/ijij-eat.pdf
npx wrangler r2 object put ijij-shop-files/eat-shop-do.pdf --file /tmp/ijij-eat.pdf --local --persist-to "$STATE" >/dev/null

npx wrangler dev --port $PORT --persist-to "$STATE" \
  --var SITE_URL:"$SITE" --var STRIPE_API_BASE:"http://127.0.0.1:$MOCK" --var STRIPE_SECRET_KEY:sk_test_mock --var STRIPE_PUBLISHABLE_KEY:pk_test_mock \
  --var STRIPE_WEBHOOK_SECRET:"$WHSEC" --var STRIPE_PRICE_BUNDLE:price_bundle --var STRIPE_PRICE_UPGRADE:price_upgrade \
  --var PLANNER_14_URL:"https://canva.example/14" --var PLANNER_21_URL:"https://canva.example/21" --var ADMIN_TOKEN:"$ADMIN" --var EAT_LIVE:1 --var EAT_PRICE_ADDON:900 --var EAT_PRICE_ALONE:1500 \
  > /tmp/ijij-dev.log 2>&1 & DEV_PID=$!

for i in $(seq 1 60); do curl -sf "$SITE/" >/dev/null && break; sleep 1; done

pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; echo "--- dev log"; tail -30 /tmp/ijij-dev.log; exit 1; }

H=$(curl -sf "$SITE/"); [[ "$H" == *"Grab your copy"* && "$H" == *"payment-element"* ]] && pass "sales page loads" || fail "sales page"
H=$(curl -sf "$SITE/thanks"); [[ "$H" == *"Thank you"* ]] && pass "thank-you page loads" || fail "thanks page"

MOCKURL="http://127.0.0.1:$MOCK"
post() { curl -s -X POST "$SITE$1" -H 'Content-Type: application/json' -d "$2"; }
field() { node -e 'const o=JSON.parse(process.argv[1]); console.log(process.argv[2].split(".").reduce((a,k)=>a?.[k],o) ?? "")' "$1" "$2"; }
sign() { node --experimental-strip-types --no-warnings -e "import('./src/stripe.ts').then(async m=>console.log(await m.signPayload('$WHSEC', process.argv[1])))" "$1"; }

C=$(curl -sf "$SITE/api/config")
[[ "$(field "$C" bundle.display)" == "\$39" && "$(field "$C" upgrade.display)" == "\$10" && "$(field "$C" publishableKey)" == pk_test_mock ]] && pass "config: prices + publishable key" || fail "config: $C"
[[ "$(field "$C" bundle.was)" == "\$45" ]] && pass "config: crossed-out was price" || fail "config was price: $C"

# Quotes and discount codes
Q=$(post /api/quote '{"upgrade":false}');               [[ "$(field "$Q" total)" == 3900 ]] && pass "quote: bundle = 3900" || fail "quote $Q"
Q=$(post /api/quote '{"upgrade":true}');                [[ "$(field "$Q" total)" == 4900 ]] && pass "quote: with upgrade = 4900" || fail "quote $Q"
Q=$(post /api/quote '{"upgrade":true,"code":"JAPLAN10"}'); [[ "$(field "$Q" total)" == 4410 && "$(field "$Q" code)" == JAPLAN10 ]] && pass "JAPLAN10 takes 10% off (4410)" || fail "promo $Q"
Q=$(post /api/quote '{"upgrade":false,"code":"NOPE"}');  [[ "$(field "$Q" total)" == 3900 && -n "$(field "$Q" codeError)" ]] && pass "unknown code rejected: $(field "$Q" codeError)" || fail "bad code $Q"
Q=$(post /api/quote '{"upgrade":false,"code":"OLDCODE"}'); [[ "$(field "$Q" codeError)" == *expired* ]] && pass "expired code rejected" || fail "expired $Q"
Q=$(post /api/quote '{"upgrade":false,"code":"FREEBIE"}'); [[ "$(field "$Q" total)" == 3900 && -n "$(field "$Q" codeError)" ]] && pass "100% code can't zero the charge" || fail "free $Q"

# Validation
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$SITE/api/intent" -H 'Content-Type: application/json' -d '{"name":"A","email":"not-an-email"}')
[[ "$CODE" == 400 ]] && pass "bad email rejected" || fail "bad email $CODE"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$SITE/api/intent" -H 'Content-Type: application/json' -d '{"name":"A","email":"a@b.com","code":"NOPE"}')
[[ "$CODE" == 400 ]] && pass "intent with bad code rejected" || fail "bad code intent $CODE"

# 1. Buy without the upgrade, with JAPLAN10. Amount comes from the server, not the browser.
I=$(post /api/intent '{"name":"Test Buyer","email":"Buyer1@Example.com","marketing":true,"upgrade":false,"code":"japlan10","amount":1}')
[[ "$(field "$I" amount)" == 3510 ]] && pass "payment created for 3510 (server-side amount)" || fail "intent $I"
SECRET=$(field "$I" clientSecret); PI=${SECRET%%_secret_*}

O=$(curl -s "$SITE/api/order?payment_intent=$PI&payment_intent_client_secret=$SECRET")
[[ "$(field "$O" status)" == failed ]] && pass "unpaid payment gives no download" || fail "unpaid: $O"
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/api/order?payment_intent=$PI&payment_intent_client_secret=wrong")
[[ "$CODE" == 404 ]] && pass "wrong client secret can't see the order" || fail "secret check $CODE"

curl -sf -X POST "$MOCKURL/__succeed/$PI" >/dev/null
O=$(curl -sf "$SITE/api/order?payment_intent=$PI&payment_intent_client_secret=$SECRET")
[[ "$(field "$O" status)" == paid && "$(field "$O" email)" == buyer1@example.com ]] && pass "paid: thank-you page fulfils" || fail "order: $O"
[[ "$O" == *canva.example/14* && "$O" != *canva.example/21* ]] && pass "14-day only: correct planners" || fail "planners: $O"
DL=$(field "$O" downloadUrl)

# 2. Signed webhook for the same payment is idempotent
BODY="{\"id\":\"evt_1\",\"type\":\"payment_intent.succeeded\",\"data\":{\"object\":{\"id\":\"$PI\"}}}"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$SITE/api/stripe-webhook" -H "Stripe-Signature: $(sign "$BODY")" --data-binary "$BODY")
[[ "$CODE" == 200 ]] && pass "signed webhook accepted" || fail "webhook code $CODE"
O2=$(curl -sf "$SITE/api/order?payment_intent=$PI&payment_intent_client_secret=$SECRET")
[[ "$(field "$O2" downloadUrl)" == "$DL" ]] && pass "repeat fulfilment reuses the same link" || fail "link changed"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$SITE/api/stripe-webhook" -H "Stripe-Signature: t=1,v1=deadbeef" --data-binary "$BODY")
[[ "$CODE" == 400 ]] && pass "forged webhook rejected" || fail "forged webhook code $CODE"

ROW=$(npx wrangler d1 execute ijij-shop --local --persist-to "$STATE" --json --command "SELECT marketing, promo_code, discount, amount_total FROM orders WHERE id='$PI'" 2>/dev/null)
[[ "$ROW" == *'"marketing": 1'* && "$ROW" == *'"promo_code": "JAPLAN10"'* && "$ROW" == *'"amount_total": 3510'* ]] && pass "order saved with opt-in, code and amount" || fail "row: $ROW"

# 3. Download the PDF
H=$(curl -sf "$DL"); [[ "$H" == *"Read it in your browser"* && "$H" == *"/file"* && "$H" == *'href="/review"'* ]] && pass "download link opens the guide page" || fail "download page"
R1=$(curl -s -o /tmp/ijij-part -w '%{http_code}' -H 'Range: bytes=0-9' "$DL/file?view=1"); [[ "$R1" == 206 && $(cat /tmp/ijij-part) == $(head -c 10 /tmp/ijij-guide.pdf) ]] && pass "PDF opens in pieces (iPhone)" || fail "range $R1"
[[ $(curl -sI "$DL/file?view=1") == *"inline"* ]] && pass "read-in-browser shows the PDF, not a download" || fail "inline"
curl -sf "$DL/file" -o /tmp/ijij-dl.pdf && cmp -s /tmp/ijij-dl.pdf /tmp/ijij-guide.pdf && pass "PDF downloads" || fail "download"
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/download/$(printf 'a%.0s' {1..48})")
[[ "$CODE" == 404 ]] && pass "unknown download link is 404" || fail "bad token code $CODE"

# 4. Webhook-first order with the 21-day upgrade
I=$(post /api/intent '{"name":"Second Buyer","email":"buyer2@example.com","upgrade":true}')
SECRET2=$(field "$I" clientSecret); PI2=${SECRET2%%_secret_*}
[[ "$(field "$I" amount)" == 4900 ]] && pass "upgrade payment is 4900" || fail "intent2 $I"
curl -sf -X POST "$MOCKURL/__succeed/$PI2" >/dev/null
BODY="{\"id\":\"evt_2\",\"type\":\"payment_intent.succeeded\",\"data\":{\"object\":{\"id\":\"$PI2\"}}}"
curl -sf -X POST "$SITE/api/stripe-webhook" -H "Stripe-Signature: $(sign "$BODY")" --data-binary "$BODY" >/dev/null
O=$(curl -sf "$SITE/api/order?payment_intent=$PI2&payment_intent_client_secret=$SECRET2")
[[ "$O" == *canva.example/21* ]] && pass "upgrade order includes the 21-day planner" || fail "upgrade: $O"

# 5. Admin resend issues a fresh link
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$SITE/api/admin/resend" -d '{"email":"buyer1@example.com"}')
[[ "$CODE" == 401 ]] && pass "resend needs the admin token" || fail "resend auth $CODE"
R=$(curl -sf -X POST "$SITE/api/admin/resend" -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' -d '{"email":"buyer1@example.com"}')
NEW=$(field "$R" downloadUrl)
[[ -n "$NEW" && "$NEW" != "$DL" ]] && curl -sf "$NEW" -o /dev/null && pass "resend gives a working new link" || fail "resend: $R"

# 5b. A buyer can get a fresh link themselves with the email they bought with
H=$(curl -sf "$SITE/download/refresh"); [[ "$H" == *"Send me a fresh link"* ]] && pass "fresh-link page loads" || fail "refresh page"
count_tokens() { npx wrangler d1 execute ijij-shop --local --persist-to "$STATE" --json --command "SELECT COUNT(*) AS n FROM download_tokens" 2>/dev/null | python3 -c "import sys,json;print(json.load(sys.stdin)[0]['results'][0]['n'])"; }
N0=$(count_tokens)
H=$(curl -sf -X POST "$SITE/download/refresh" --data-urlencode "email=nobody@example.com"); N1=$(count_tokens)
[[ "$H" == *"Check your inbox"* && "$N1" == "$N0" ]] && pass "wrong email: same reply, no new link" || fail "refresh wrong email ($N0 -> $N1)"
H=$(curl -sf -X POST "$SITE/download/refresh" --data-urlencode "email=Buyer1@Example.com"); N2=$(count_tokens)
[[ "$H" == *"Check your inbox"* && "$N2" -gt "$N1" ]] && pass "right email (any case): fresh link issued" || fail "refresh right email ($N1 -> $N2)"

# 6. Refund webhook kills the download links
BODY="{\"id\":\"evt_3\",\"type\":\"charge.refunded\",\"data\":{\"object\":{\"payment_intent\":\"$PI\"}}}"
curl -sf -X POST "$SITE/api/stripe-webhook" -H "Stripe-Signature: $(sign "$BODY")" --data-binary "$BODY" >/dev/null
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$NEW")
[[ "$CODE" == 410 && $(curl -s -o /dev/null -w '%{http_code}' "$DL/file") == 410 ]] && pass "refund disables the download" || fail "after refund code $CODE"
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/api/order?payment_intent=$PI&payment_intent_client_secret=$SECRET")
[[ "$CODE" == 410 ]] && pass "refunded order shows as refunded" || fail "refunded order code $CODE"

# 7. Analytics: views and purchases attributed to a source; stats need the admin token
IG_UA="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/22A3354 Instagram 350.0.0.0.0"
T=$(curl -s -X POST "$SITE/api/track" -H 'Content-Type: application/json' -H "User-Agent: Mozilla/5.0 Safari" -d '{"source":"tt","visitor":"visitor_tiktok_1"}')
[[ "$(field "$T" source)" == tiktok ]] && pass "view tagged tiktok from ?src=tt" || fail "track: $T"
T=$(curl -s -X POST "$SITE/api/track" -H 'Content-Type: application/json' -H "User-Agent: $IG_UA" -d '{"visitor":"visitor_insta_1"}')
[[ "$(field "$T" source)" == instagram ]] && pass "Instagram in-app browser recognised" || fail "ig track: $T"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$SITE/api/track" -H 'Content-Type: application/json' -H "User-Agent: facebookexternalhit/1.1" -d '{}')
[[ "$CODE" == 204 ]] && pass "link-preview bots aren't counted" || fail "bot track $CODE"
I=$(curl -s -X POST "$SITE/api/intent" -H 'Content-Type: application/json' -H "User-Agent: Mozilla/5.0 Safari" -d '{"name":"Tok Buyer","email":"tok@example.com","source":"tiktok","visitor":"visitor_tiktok_1"}')
SECRET3=$(field "$I" clientSecret); PI3=${SECRET3%%_secret_*}
curl -sf -X POST "$MOCKURL/__succeed/$PI3" >/dev/null
curl -sf "$SITE/api/order?payment_intent=$PI3&payment_intent_client_secret=$SECRET3" >/dev/null
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/api/admin/stats")
[[ "$CODE" == 401 ]] && pass "stats need the admin token" || fail "stats auth $CODE"
# Version C of the A/B test is recorded like A and B.
curl -sf -X POST "$SITE/api/track" -H 'Content-Type: application/json' -d '{"source":"e2e","visitor":"vcvisitor00000000000000000000001","variant":"c"}' >/dev/null
VC=$(npx wrangler d1 execute ijij-shop --local --persist-to "$STATE" --json --command "SELECT COUNT(*) AS n FROM events WHERE variant='c'" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s)[0].results[0].n))')
[[ "$VC" == "1" ]] && pass "version C page views are recorded" || fail "version C events: $VC"
HOME_HTML=$(curl -sf "$SITE/")
[[ "$HOME_HTML" == *'id="vc-top" hidden'* ]] && pass "version C blocks ship hidden by default" || fail "vc-top missing or not hidden"
# Checkout steps are recorded and counted in the stats.
for EV in start submit blocked; do curl -sf -X POST "$SITE/api/track" -H 'Content-Type: application/json' -d "{\"event\":\"$EV\",\"source\":\"e2e\",\"visitor\":\"stepvisitor000000000000000000001\",\"variant\":\"a\"}" >/dev/null; done
ST=$(curl -sf "$SITE/api/admin/stats?days=7" -H "Authorization: Bearer $ADMIN")
[[ "$(field "$ST" steps.started)" == "1" && "$(field "$ST" steps.pressed)" == "1" && "$(field "$ST" steps.blocked)" == "1" ]] && pass "checkout steps counted (started, pressed, blocked)" || fail "steps: $ST"
# Free list by email: saved to the list, unsubscribe link works, bad emails refused.
CL=$(curl -s -X POST "$SITE/api/checklist" -H 'Content-Type: application/json' -d '{"email":"Lead@Example.com","source":"e2e"}')
[[ "$(field "$CL" ok)" == "true" ]] && pass "free list: sign-up accepted" || fail "checklist: $CL"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$SITE/api/checklist" -H 'Content-Type: application/json' -d '{"email":"nope"}')
[[ "$CODE" == "400" ]] && pass "free list: bad email refused" || fail "checklist bad email: $CODE"
WL=$(curl -sf "$SITE/api/admin/waitlist" -H "Authorization: Bearer $ADMIN")
[[ "$WL" == *"lead@example.com"* && "$WL" == *"checklist-e2e"* ]] && pass "free list: on the email list" || fail "waitlist: $WL"
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/unsubscribe?e=lead@example.com&t=wrong")
[[ "$CODE" == "400" ]] && pass "unsubscribe: wrong signature refused" || fail "unsubscribe bad: $CODE"
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/free/what-to-book-before-japan.pdf")
[[ "$CODE" == "200" ]] && pass "free list PDF is served" || fail "free pdf: $CODE"
# 10% off for an email: the code comes back and the address is on the list.
DC=$(curl -s -X POST "$SITE/api/discount" -H 'Content-Type: application/json' -d '{"email":"Deal@Example.com","source":"e2e"}')
[[ "$(field "$DC" code)" == "JAPLAN10" ]] && pass "discount for email: code returned" || fail "discount: $DC"
WL=$(curl -sf "$SITE/api/admin/waitlist" -H "Authorization: Bearer $ADMIN")
[[ "$WL" == *"deal@example.com"* && "$WL" == *"discount-e2e"* ]] && pass "discount for email: on the email list" || fail "waitlist: $WL"
# Bio link stats: seed two visits yesterday and one today straight into the local database, then read the stats twice.
YDAY=$(node -e 'console.log(new Intl.DateTimeFormat("en-CA",{timeZone:"Australia/Melbourne"}).format(new Date(Date.now()-864e5)))')
TDAY=$(node -e 'console.log(new Intl.DateTimeFormat("en-CA",{timeZone:"Australia/Melbourne"}).format(new Date()))')
npx wrangler d1 execute ijij-shop --local --persist-to "$STATE" --command "INSERT INTO bio_events (ts, day, kind, target, source, visitor) VALUES ('x','$YDAY','view',NULL,'instagram','a'),('x','$YDAY','click','shop','instagram','a'),('x','$TDAY','view',NULL,'tiktok','b')" >/dev/null 2>&1
B=$(curl -sf "$SITE/api/admin/bio?days=7&fresh=1" -H "Authorization: Bearer $ADMIN") || fail "bio stats"
[[ "$(field "$B" total.visitors)" == "2" && "$(field "$B" total.etsyClickers)" == "1" && "$(field "$B" trackingSince)" == "$YDAY" ]] && pass "bio stats: totals from the daily summary + today" || fail "bio stats: $B"
ROWS=$(npx wrangler d1 execute ijij-shop --local --persist-to "$STATE" --json --command "SELECT COUNT(*) AS n FROM bio_daily WHERE day='$YDAY'" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s)[0].results[0].n))')
[[ "$ROWS" == "1" ]] && pass "bio stats: yesterday saved as one summary row" || fail "bio_daily rows: $ROWS"
B2=$(curl -sf "$SITE/api/admin/bio?days=7" -H "Authorization: Bearer $ADMIN") || fail "bio stats (second load)"
[[ "$(field "$B2" total.visitors)" == "2" ]] && pass "bio stats: second load matches" || fail "bio stats second load: $B2"
S=$(curl -sf "$SITE/api/admin/stats?days=7" -H "Authorization: Bearer $ADMIN")
TT=$(node -e 'const d=JSON.parse(process.argv[1]);const r=d.sources.find(s=>s.source==="tiktok");console.log([r.visitors,r.checkouts,r.orders,r.revenue,r.conversion].join(","))' "$S")
[[ "$TT" == "1,1,1,3900,1" ]] && pass "stats: tiktok 1 visitor → 1 checkout → 1 order, 100%" || fail "stats tiktok: $TT / $S"
IG=$(node -e 'const d=JSON.parse(process.argv[1]);const r=d.sources.find(s=>s.source==="instagram");console.log([r.visitors,r.orders].join(","))' "$S")
[[ "$IG" == "1,0" ]] && pass "stats: instagram 1 visitor, 0 orders" || fail "stats ig: $IG"
for RG in today yesterday 7d 30d month year all; do
  S=$(curl -sf "$SITE/api/admin/stats?range=$RG" -H "Authorization: Bearer $ADMIN") || fail "stats range=$RG"
  OK=$(node -e 'const d=JSON.parse(process.argv[1]);const n=(d.hourly||d.daily).length;console.log(n>0&&d.since<=d.until&&typeof d.total.visits==="number"&&(d.days===1)===!!d.hourly?"ok":"bad "+JSON.stringify({n,since:d.since,until:d.until,days:d.days}))' "$S")
  [[ "$OK" == ok ]] || fail "stats range=$RG: $OK"
done
TD=$(node -e 'const d=JSON.parse(process.argv[1]);console.log([d.total.orders,d.total.views>=d.total.visits,d.hourly.reduce((n,h)=>n+h.orders,0)].join(","))' "$(curl -sf "$SITE/api/admin/stats?range=today" -H "Authorization: Bearer $ADMIN")")
[[ "$TD" == 2,true,2 ]] && pass "stats ranges (today…all time), hourly series for one day" || fail "stats today: $TD"
YD=$(node -e 'const d=JSON.parse(process.argv[1]);console.log(d.total.orders)' "$(curl -sf "$SITE/api/admin/stats?range=yesterday" -H "Authorization: Bearer $ADMIN")")
[[ "$YD" == 0 ]] && pass "stats: yesterday excludes today's orders" || fail "stats yesterday: $YD"
H=$(curl -sf "$SITE/admin"); [[ "$H" == *"Shop admin"* ]] && pass "stats page loads" || fail "admin page"
H=$(curl -sf "$SITE/policies"); [[ "$H" == *"Refunds"* && "$H" == *"Privacy"* ]] && pass "policies page loads" || fail "policies page"
[[ "$(field "$C" upgrade.available)" == true ]] && pass "upgrade offered when the 21-day link is set" || fail "upgrade availability: $C"

# 8. Reviews: saved as pending, hidden until approved, verified when the email matches an order
H=$(curl -sf "$SITE/review"); [[ "$H" == *"How did it go?"* ]] && pass "review page loads" || fail "review page"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$SITE/api/review" -H 'Content-Type: application/json' -d '{"name":"Tok","email":"tok@example.com","stars":5,"text":"x"}')
[[ "$CODE" == 400 ]] && pass "too-short review rejected" || fail "short review $CODE"
R=$(post /api/review '{"name":"Tok B.","email":"TOK@example.com","stars":5,"text":"The planner made Tokyo so easy.","consent":true}')
[[ "$(field "$R" ok)" == true ]] && pass "review submitted" || fail "review submit: $R"
post /api/review '{"name":"Shy","email":"shy@example.com","stars":4,"text":"Great but please keep this private.","consent":false}' >/dev/null
P=$(curl -sf "$SITE/api/reviews"); [[ "$P" == "[]" ]] && pass "nothing public before approval" || fail "public before approval: $P"
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/api/admin/reviews")
[[ "$CODE" == 401 ]] && pass "review admin needs the token" || fail "review admin auth $CODE"
A=$(curl -sf "$SITE/api/admin/reviews?status=pending" -H "Authorization: Bearer $ADMIN")
TOKID=$(node -e 'const d=JSON.parse(process.argv[1]);const r=d.reviews.find(x=>x.name==="Tok B.");console.log(r&&r.verified===1?r.id:"")' "$A")
SHYID=$(node -e 'const d=JSON.parse(process.argv[1]);const r=d.reviews.find(x=>x.name==="Shy");console.log(r&&r.verified===0?r.id:"")' "$A")
[[ -n "$TOKID" && -n "$SHYID" ]] && pass "buyer's review marked verified, stranger's not" || fail "verified flags: $A"
curl -sf -X POST "$SITE/api/admin/reviews" -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' -d "{\"id\":$TOKID,\"status\":\"approved\"}" >/dev/null
curl -sf -X POST "$SITE/api/admin/reviews" -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' -d "{\"id\":$SHYID,\"status\":\"approved\"}" >/dev/null
P=$(curl -sf "$SITE/api/reviews")
[[ "$P" == *"Tok B."* && "$P" == *'"verified":true'* && "$P" != *"Shy"* && "$P" != *"@"* ]] && pass "approved review public, private one never shown, no emails" || fail "public reviews: $P"
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/api/review")
[[ "$CODE" == 405 ]] && pass "GET /api/review is 405" || fail "review method $CODE"

# Free test order from the admin (no Stripe): real download link + thank-you page, left out of the stats
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$SITE/api/admin/test-order" -d '{"email":"me@example.com"}')
[[ "$CODE" == 401 ]] && pass "test order needs the admin token" || fail "test order unauth $CODE"
BEFORE=$(curl -sf -H "Authorization: Bearer $ADMIN" "$SITE/api/admin/stats")
T=$(curl -sf -X POST -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' "$SITE/api/admin/test-order" -d '{"email":"me@example.com"}')
TDL=$(node -e 'console.log(JSON.parse(process.argv[1]).downloadUrl)' "$T"); TTH=$(node -e 'console.log(JSON.parse(process.argv[1]).thanksUrl)' "$T")
[[ "$T" == *'"order":"test_'* ]] && pass "test order made" || fail "test order: $T"
[[ $(curl -s -o /dev/null -w '%{http_code}' "$TDL") == 200 ]] && pass "test order download link works" || fail "test download"
O=$(curl -sf "$SITE/api/order?${TTH#*\?}"); [[ "$O" == *'"status":"paid"'* && "$O" == *"me@example.com"* ]] && pass "test order thank-you lookup" || fail "test thanks: $O"
[[ $(curl -s -o /dev/null -w '%{http_code}' "$SITE/api/order?test=test_nope&t=x") == 404 ]] && pass "unknown test order is 404" || fail "test order 404"
AFTER=$(curl -sf -H "Authorization: Bearer $ADMIN" "$SITE/api/admin/stats")
[[ "$(node -e 'const s=JSON.parse(process.argv[1]);console.log(JSON.stringify([s.totals,s.sources,s.ab]))' "$BEFORE")" == "$(node -e 'const s=JSON.parse(process.argv[1]);console.log(JSON.stringify([s.totals,s.sources,s.ab]))' "$AFTER")" ]] && pass "test order left out of the stats" || fail "stats changed by a test order"

# Eat, shop, do: with the main guide, on its own, and links for both when they were bought separately
H=$(curl -sf "$SITE/eat-shop-do"); [[ "$H" == *'data-product="eat"'* && "$H" == *"payment-element"* ]] && pass "eat: its page loads" || fail "eat page"
[[ "$(field "$C" eat.addOn.amount)" == 900 && "$(field "$C" eat.alone.amount)" == 1500 && "$(field "$C" eat.both.amount)" == 4800 && "$(field "$C" eat.save.amount)" == 600 && "$(field "$C" eat.apart.amount)" == 5400 ]] && pass "eat: prices in config" || fail "eat config: $C"
[[ "$(curl -s -o /dev/null -w '%{http_code}' "$SITE/bundle")" == 302 ]] && pass "eat: the bundle page stays hidden when the guide is on sale" || fail "bundle page is public"
H=$(curl -sf "$SITE/bundle?preview=eat"); [[ "$H" == *'data-product="both"'* && "$H" == *"payment-element"* ]] && pass "eat: the bundle page loads" || fail "bundle page"
Q=$(post /api/quote '{"eat":true}');                       [[ "$(field "$Q" total)" == 4800 ]] && pass "eat: added to the guide = 4800" || fail "eat quote $Q"
Q=$(post /api/quote '{"eat":true,"guide":false,"upgrade":true}'); [[ "$(field "$Q" total)" == 1500 ]] && pass "eat: alone = 1500, never with a planner" || fail "eat alone quote $Q"
Q=$(post /api/quote '{"guide":false}');                    [[ "$(field "$Q" total)" == 3900 ]] && pass "eat: an order can't be empty" || fail "empty quote $Q"
buy() { local i s p; i=$(post /api/intent "$1"); s=$(field "$i" clientSecret); p=${s%%_secret_*}; curl -sf -X POST "$MOCKURL/__succeed/$p" >/dev/null; curl -sf "$SITE/api/order?payment_intent=$p&payment_intent_client_secret=$s"; }
O=$(buy '{"name":"Both","email":"both@example.com","eat":true}')
[[ "$(field "$O" files.length)" == 2 && "$(field "$O" files.1.kind)" == eat && "$O" == *canva.example/14* ]] && pass "eat: order with both has two links and the planner" || fail "both order: $O"
curl -sf "$(field "$O" files.1.url)/file" -o /tmp/ijij-eat-dl.pdf && cmp -s /tmp/ijij-eat-dl.pdf /tmp/ijij-eat.pdf && pass "eat: downloads the right PDF" || fail "eat download"
curl -sf "$(field "$O" files.0.url)/file" -o /tmp/ijij-dl2.pdf && cmp -s /tmp/ijij-dl2.pdf /tmp/ijij-guide.pdf && pass "eat: the main guide still downloads too" || fail "guide download"
[[ $(curl -sI "$(field "$O" files.1.url)/file") == *'filename="Eat, shop, do.pdf"'* ]] && pass "eat: file is named Eat, shop, do" || fail "eat filename"
sleep 61 # payment attempts are limited to 6 a minute
O=$(buy '{"name":"Solo","email":"solo@example.com","eat":true,"guide":false}')
[[ "$(field "$O" files.length)" == 1 && "$(field "$O" files.0.kind)" == eat && "$O" != *canva.example* ]] && pass "eat: on its own, no guide or planner" || fail "alone order: $O"
sleep 1; buy '{"name":"Solo","email":"solo@example.com"}' >/dev/null
R=$(curl -sf -X POST "$SITE/api/admin/resend" -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' -d '{"email":"solo@example.com"}')
[[ "$(field "$R" orders)" == 2 ]] && pass "eat: resend covers guides bought separately" || fail "resend both: $R"
N0=$(count_tokens); curl -sf -X POST "$SITE/download/refresh" --data-urlencode "email=both@example.com" >/dev/null; N1=$(count_tokens)
[[ $((N1 - N0)) == 2 ]] && pass "eat: fresh links for both guides" || fail "refresh both ($N0 -> $N1)"
ST=$(curl -sf "$SITE/api/admin/stats?range=today" -H "Authorization: Bearer $ADMIN")
[[ "$(field "$ST" eat.together)" == 1 && "$(field "$ST" eat.alone)" == 1 ]] && pass "eat: counted in the stats" || fail "eat stats: $ST"

echo "All end-to-end checks passed."
