// Product page: live prices, discount codes, the 21-day bump, reviews and the on-page
// Stripe payment form. Amounts are always recalculated on the server.
(function () {
  const $ = (id) => document.getElementById(id);
  const form = $("checkout");
  const btn = $("purchase");
  // ---- Listing-image A/B test --------------------------------------------------------
  // Each visitor is put in a version at random and stays there (remembered in this browser):
  // A = cover only, B = image gallery, 50/50. C = the long sales page (22 Dec), now preview-only.
  // ?v=a / ?v=b / ?v=c forces a version. The version is sent with the page view and the checkout,
  // so the shop admin can compare which one sells better.
  // The same script runs the Eat, shop, do page (/eat-shop-do), which isn't part of the test.
  const bothPage = document.body.dataset.product === "both"; // the joint listing (/bundle)
  const eatPage = bothPage || document.body.dataset.product === "eat";
  // ?preview=eat shows Eat, shop, do before it's on sale. Nothing can be bought in a preview and it isn't counted in the stats.
  const preview = new URLSearchParams(location.search).get("preview") === "eat";
  const variant = (function () {
    if (eatPage) return null;
    const ok = (x) => x === "a" || x === "b" || x === "c";
    const forced = new URLSearchParams(location.search).get("v");
    let v = ok(forced) ? forced : null;
    try { v = v || localStorage.getItem("ijij-ab"); } catch {}
    // C is out of the test (Justin, 22 Dec): nobody is given it any more, and visitors who had it are re-drawn into A or B.
    // The page itself is kept, and ?v=c still shows it for a preview.
    if (v === "c" && forced !== "c") v = null;
    if (!ok(v)) v = Math.random() < 0.5 ? "a" : "b";
    try { localStorage.setItem("ijij-ab", v); } catch {}
    return v;
  })();
  if (variant === "c") {
    document.body.classList.add("v-c");
    document.querySelectorAll(".vc").forEach((el) => (el.hidden = false));
    const fonts = $("vc-fonts"); if (fonts) fonts.media = "all";
    // Countdown that restarts: each visitor gets their own 6-hour clock, remembered on their device.
    const SPAN = 6 * 3600 * 1000; let ends = 0;
    try { ends = Number(localStorage.getItem("ijij-sale-ends")) || 0; } catch {}
    const restart = () => { ends = Date.now() + SPAN; try { localStorage.setItem("ijij-sale-ends", String(ends)); } catch {} };
    const pad = (n) => String(n).padStart(2, "0");
    const tick = () => {
      if (ends <= Date.now()) restart();
      const s = Math.max(0, Math.floor((ends - Date.now()) / 1000));
      const html = `<span>${pad(Math.floor(s / 3600))}h</span><span>${pad(Math.floor((s % 3600) / 60))}m</span><span>${pad(s % 60)}s</span>`;
      const c1 = $("clock"), c2 = $("clock2");
      if (c1) c1.innerHTML = html;
      if (c2) { c2.innerHTML = html; c2.querySelectorAll("span").forEach((x) => (x.style.background = "var(--maroon)")); }
    };
    tick(); setInterval(tick, 1000);
    // Leaving pop-up, once per visit: on a computer when the pointer leaves through the top of the page; on a phone
    // when someone who has read past halfway scrolls quickly back up. Never while they are filling in the checkout.
    const pop = $("pop"); let shown = false;
    const busy = () => { const a = document.activeElement; return !!(a && a.closest && a.closest("#checkout")); };
    const showPop = () => { if (shown || !pop || pop.open || busy() || !pop.showModal) return; shown = true; pop.showModal(); };
    document.addEventListener("mouseout", (e) => { if (!e.relatedTarget && e.clientY <= 0) showPop(); });
    let deepest = 0, lastY = 0, lastT = 0;
    addEventListener("scroll", () => {
      const y = scrollY, now = performance.now(), max = document.documentElement.scrollHeight - innerHeight;
      deepest = Math.max(deepest, y / Math.max(1, max));
      if (deepest > 0.5 && lastY - y > 500 && now - lastT < 400) showPop();
      if (now - lastT > 350) { lastY = y; lastT = now; }
    }, { passive: true });
    // The real review carousel sits under "What people said about my last guide"; the three short quotes there are
    // only a stand-in until the reviews have loaded.
    const rv = $("reviews"), quotes = document.querySelector("#vc-bottom .quotes");
    if (rv && quotes) {
      rv.querySelector("hr")?.remove(); quotes.before(rv);
      new MutationObserver(() => { if (!rv.hidden) quotes.hidden = true; }).observe(rv, { attributes: true, attributeFilter: ["hidden"] });
    }
    if (pop) {
      $("pop-x").addEventListener("click", () => pop.close());
      pop.addEventListener("click", (e) => { if (e.target === pop || (e.target.closest && e.target.closest("a"))) pop.close(); });
    }
  }
  if (variant === "b") {
    document.body.classList.add("v-b");
    const g = $("gallery"), track = $("g-track"), dots = $("g-dots");
    if (g && track && dots) {
      g.hidden = false;
      [...track.children].forEach((_, i) => { const d = document.createElement("button"); d.setAttribute("aria-label", `Image ${i + 1}`); d.onclick = () => track.scrollTo({ left: track.clientWidth * i, behavior: "smooth" }); dots.append(d); });
      const mark = () => { const i = Math.round(track.scrollLeft / track.clientWidth); [...dots.children].forEach((d, j) => d.classList.toggle("on", j === i)); };
      track.addEventListener("scroll", mark, { passive: true }); mark();
      const go = (d) => { const n = track.children.length, i = Math.round(track.scrollLeft / track.clientWidth); track.scrollTo({ left: track.clientWidth * ((i + d + n) % n), behavior: "smooth" }); };
      $("g-prev").onclick = () => go(-1); $("g-next").onclick = () => go(1);
    }
  }
  const state = { upgrade: false, eat: eatPage, guide: bothPage || !eatPage, pending: null, quoteId: 0, code: "", total: null, currency: "usd", stripe: null, elements: null, busy: false, turnstile: "", turnstileId: null };

  // ---- Attribution -------------------------------------------------------------------
  // Remember where this visitor first came from (TikTok, Instagram...) for 30 days, so a
  // purchase made on a later visit still counts for the right source. Stored only in this browser.
  const attribution = (function () {
    const qs = new URLSearchParams(location.search);
    const fresh = {
      source: qs.get("src") || qs.get("utm_source") || "",
      campaign: qs.get("c") || qs.get("utm_campaign") || "",
      referrer: document.referrer && !document.referrer.startsWith(location.origin) ? document.referrer : "",
    };
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem("ijij-attr") || "null"); } catch {}
    const visitor = (saved && saved.visitor) || (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : String(Math.random()).slice(2) + Date.now());
    const expired = !saved || Date.now() - (saved.at || 0) > 30 * 86400000;
    const a = !expired && !fresh.source ? saved : { ...fresh, visitor, at: Date.now() };
    a.visitor = visitor;
    try { localStorage.setItem("ijij-attr", JSON.stringify(a)); } catch {}
    return a;
  })();
  // Checkout steps, each sent once per page load, so the shop admin can show where people stop.
  const stepsSent = {};
  const step = (event) => {
    if (preview || stepsSent[event]) return; stepsSent[event] = true;
    fetch("/api/track", { method: "POST", headers: { "Content-Type": "application/json" }, keepalive: true,
      body: JSON.stringify({ event, source: attribution.source, campaign: attribution.campaign, visitor: attribution.visitor, variant }) }).catch(() => {});
  };
  if (eatPage && !bothPage) step("eat-page");
  if (!preview) fetch("/api/track", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: attribution.source, campaign: attribution.campaign, referrer: attribution.referrer, visitor: attribution.visitor, variant }),
    keepalive: true,
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      // Lock in what the server worked out (e.g. "tiktok" from the in-app browser) for later visits.
      if (d && d.source && !attribution.source) {
        attribution.source = d.source;
        try { localStorage.setItem("ijij-attr", JSON.stringify(attribution)); } catch {}
      }
    })
    .catch(() => {});

  // ---- Free list by email ------------------------------------------------------------
  // The bot check for this form is only loaded when someone taps into the email box.
  const free = { token: "", id: null, key: null, busy: false };
  function mountFreeCheck() {
    if (free.id !== null || !free.key || !window.turnstile) return;
    free.id = window.turnstile.render("#free-turnstile", {
      sitekey: free.key, action: "waitlist", appearance: "interaction-only",
      callback: (t) => (free.token = t),
      "before-interactive-callback": () => $("free-turnstile").classList.add("show"),
      "after-interactive-callback": () => $("free-turnstile").classList.remove("show"),
      "error-callback": () => $("free-turnstile").classList.add("show"),
      "expired-callback": () => (free.token = ""),
    });
  }
  const freeForm = $("free-form");
  if (freeForm) {
    freeForm.addEventListener("focusin", mountFreeCheck);
    freeForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (free.busy) return;
      const msg = $("free-msg"), b = $("free-send"), email = $("free-email").value.trim();
      msg.className = "code-msg";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { msg.textContent = "Please enter a valid email."; msg.classList.add("bad"); return; }
      mountFreeCheck();
      free.busy = true; b.disabled = true; b.textContent = "Sending…";
      // Give the bot check a few seconds to finish if the button was pressed straight away.
      for (let i = 0; i < 16 && free.key && !free.token; i++) await new Promise((r) => setTimeout(r, 500));
      try {
        const r = await fetch("/api/checklist", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, source: attribution.source, turnstile: free.token }) });
        const d = await r.json().catch(() => ({}));
        if (window.turnstile && free.id !== null) { window.turnstile.reset(free.id); free.token = ""; }
        if (!r.ok) throw new Error(d.error || "That didn't work. Please try again.");
        msg.textContent = "Sent! Check your inbox (and the spam folder, just in case)."; msg.classList.add("good");
        $("free-email").value = ""; step("lead");
      } catch (err) { msg.textContent = err.message; msg.classList.add("bad"); }
      free.busy = false; b.disabled = false; b.textContent = "Send me the list";
    });
  }

  // ---- Bot check (Cloudflare Turnstile) ----------------------------------------------
  function mountTurnstile(siteKey) {
    if (!siteKey) return;
    free.key = siteKey;
    window.onTurnstileLoad = function () {
      state.turnstileId = window.turnstile.render("#turnstile", {
        sitekey: siteKey,
        action: "checkout",
        appearance: "interaction-only",
        callback: (t) => (state.turnstile = t),
        // Invisible for most people: only open up space if Cloudflare needs the visitor to click.
        "before-interactive-callback": () => $("turnstile").classList.add("show"),
        "after-interactive-callback": () => $("turnstile").classList.remove("show"),
        "error-callback": () => { $("turnstile").classList.add("show"); },
        "expired-callback": () => (state.turnstile = ""),
      });
    };
    const sc = document.createElement("script");
    sc.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoad&render=explicit";
    sc.async = true;
    document.head.appendChild(sc);
  }

  const setPrice = (key, text) => document.querySelectorAll(`[data-price="${key}"]`).forEach((el) => (el.textContent = text));
  // What to tell a buyer when Stripe says no (Justin, 26 Dec): what happened, that they weren't charged, and what to do next.
  // "Not charged" is only said when Stripe confirms the payment failed, never for a dropped connection.
  // Suspected fraud, lost or stolen cards get the plain "declined" line on purpose.
  function payFailMessage(error) {
    const code = error?.code || "", decline = error?.decline_code || "";
    const safe = "You haven't been charged.";
    if (decline === "insufficient_funds") return `Your bank says there isn't enough in that account. ${safe} Try another card.`;
    if (code === "expired_card" || decline === "expired_card") return `That card has expired. ${safe} Try another card.`;
    if (/^(incorrect|invalid)_(cvc|number|zip|expiry)/.test(code) || /^(incorrect|invalid)_(cvc|number|zip|expiry)/.test(decline)) return `Some of the card details don't match. ${safe} Check them and try again.`;
    if (code === "payment_intent_authentication_failure") return `Your bank couldn't confirm it was you. ${safe} Try again, or use another card.`;
    if (code === "processing_error" || decline === "processing_error" || decline === "try_again_later") return `Something went wrong at the bank's end. ${safe} Wait a minute and try again.`;
    if (error?.type === "card_error" || code === "card_declined" || code === "payment_intent_payment_attempt_failed") return `Your bank declined this payment, sorry! ${safe} Trying a different card usually works.`;
    if (error?.type === "api_connection_error") return "The connection dropped. Check your email for a receipt before trying again.";
    return error?.message || "That payment didn't go through. Please try again.";
  }
  const payError = (msg) => {
    const el = $("pay-error");
    el.textContent = msg || "";
    if (msg) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  // ---- Totals ------------------------------------------------------------------------
  // Only the newest answer counts, so quick taps can't leave an old total on the page. `pending` lets Purchase wait for it.
  function refreshQuote() {
    const p = loadQuote(++state.quoteId);
    state.pending = p.catch(() => {});
    return p;
  }
  async function loadQuote(id) {
    const r = await fetch("/api/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ upgrade: state.upgrade, eat: state.eat, guide: state.guide, preview, code: state.code, currency: state.currency }),
    });
    if (!r.ok) throw new Error("quote");
    const q = await r.json();
    if (id !== state.quoteId) return q;
    state.total = q.total;
    state.currency = q.currency;
    $("total").textContent = q.totalDisplay;
    // With two things in the order, list them above the total.
    const items = [["line-guide", "sum-guide", q.bundle, q.bundleDisplay], ["line-eat", "sum-eat", q.eat, q.eatDisplay], ["line-upgrade", "sum-upgrade", q.upgrade, q.upgradeDisplay]];
    const many = bothPage || items.filter((i) => i[2] > 0).length > 1;
    for (const [line, sum, amount, text] of items) if ($(line)) { $(line).hidden = !(many && amount > 0); $(sum).textContent = text; }
    $("line-discount").hidden = !q.discount;
    $("discount").textContent = q.discount ? `-${q.discountDisplay}` : "";
    if (state.elements) state.elements.update({ amount: q.total, currency: q.currency });
    if (state.exElements) state.exElements.update({ amount: q.total, currency: q.currency });
    return q;
  }

  $("upgrade")?.addEventListener("change", (e) => {
    state.upgrade = e.target.checked;
    refreshQuote().catch(() => {});
  });

  // ---- Eat, shop, do -------------------------------------------------------------------
  // On the main page it's a card in the checkout with a + button and a pop-up of what's inside. On its own page the buyer
  // picks it alone or with the main guide.
  function setEat(on) {
    if (state.busy || state.eat === on) return;
    const show = () => {
      const b = $("eat-add");
      b.setAttribute("aria-pressed", String(state.eat));
      b.querySelector("b").textContent = state.eat ? "✓" : "+";
      b.querySelector("span").textContent = state.eat ? "Added" : "Add";
      $("eat-card").classList.toggle("on", state.eat);
      $("eat-pop-add").textContent = state.eat ? "Added! Back to checkout" : `Add it for ${$("eat-card").dataset.price}`;
    };
    state.eat = on; show();
    if (on) step("eat-add");
    refreshQuote().catch(() => { state.eat = !on; show(); payError("That didn't work. Please try again."); });
  }
  // The joint listing: both guides to start with, or just one. ?pick=guide or ?pick=eat starts on that one.
  const showTab = (name) => ["guide", "eat", "plan"].forEach((n) => {
    const on = n === name;
    $(`tab-${n}`).setAttribute("aria-selected", String(on)); $(`tab-${n}`).tabIndex = on ? 0 : -1;
    $(`panel-${n}`).hidden = !on;
  });
  function mountPicks(cfg) {
    const e = cfg.eat, radios = [...document.querySelectorAll('input[name="pick"]')];
    const PICKS = {
      both: { price: e.both.display, name: "The bundle: both guides + 14-day planner", go: "Get the bundle", title: "My Japan bundle: 2 guides + 14-day planner" },
      guide: { price: cfg.bundle.display, name: "The Essential Japan Guide + 14-day planner", go: "Get the Essential Japan Guide", title: "The Essential Japan Guide + 14-day planner", tab: "guide" },
      eat: { price: e.alone.display, name: "Eat, shop, do", go: "Get Eat, shop, do", title: "Eat, shop, do: my guide to where to go", tab: "eat" },
    };
    const show = (v) => {
      const p = PICKS[v];
      radios.forEach((r) => (r.checked = r.value === v));
      state.eat = v !== "guide"; state.guide = v !== "eat";
      $("pick-price").textContent = p.price;
      $("pick-was").textContent = v === "both" && e.save ? e.apart.display : "";
      $("pick-save").textContent = v === "both" && e.save ? `Save ${e.save.display}` : "";
      $("pick-title").textContent = p.title;
      $("pick-name").textContent = p.name; $("pick-go").textContent = p.go;
      $("cover-guide").hidden = !state.guide; $("cover-eat").hidden = !state.eat;
      if (p.tab) showTab(p.tab);
    };
    const want = new URLSearchParams(location.search).get("pick");
    show(PICKS[want] ? want : "both");
    const now = () => (state.eat ? (state.guide ? "both" : "eat") : "guide");
    radios.forEach((r) => r.addEventListener("change", () => {
      if (!r.checked) return;
      const before = now();
      if (state.busy) return show(before);
      show(r.value);
      refreshQuote().catch(() => { show(before); payError("That didn't work. Please try again."); });
    }));
  }
  if (bothPage) {
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    tabs.forEach((t, i) => {
      t.addEventListener("click", () => showTab(t.id.slice(4)));
      t.addEventListener("keydown", (ev) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[ev.key];
        if (!step) return;
        const next = tabs[(i + step + tabs.length) % tabs.length];
        showTab(next.id.slice(4)); next.focus();
      });
    });
    const zoom = $("zoom");
    document.querySelectorAll(".peek img").forEach((img) => {
      const open = () => { $("zoom-img").src = img.src; $("zoom-img").alt = img.alt; zoom.showModal?.(); };
      img.tabIndex = 0; img.setAttribute("role", "button");
      img.addEventListener("click", open);
      img.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(); } });
    });
    $("zoom-x").addEventListener("click", () => zoom.close());
    zoom.addEventListener("click", (ev) => { if (ev.target === zoom) zoom.close(); });
  }
  function mountEat(cfg) {
    const e = cfg.eat;
    if (!e) return;
    setPrice("eat-addon", e.addOn.display); setPrice("eat-alone", e.alone.display); setPrice("eat-both", e.both.display);
    document.querySelectorAll("[data-eat-save]").forEach((el) => { if (e.save) el.textContent = `Save ${e.save.display}`; else el.hidden = true; });
    if (bothPage) return mountPicks(cfg);
    if (eatPage) {
      if (preview) $("main-link").href = "/?preview=eat";
      document.querySelectorAll('input[name="pick"]').forEach((r) => r.addEventListener("change", () => {
        if (state.busy || !r.checked) return;
        state.guide = r.value === "both";
        refreshQuote().catch(() => payError("That didn't work. Please try again."));
      }));
      // Coming from the main guide's checkout: they were already buying that one, so start with both.
      if (new URLSearchParams(location.search).get("from") === "guide") $("pick-both").checked = true;
      state.guide = $("pick-both").checked;
      return;
    }
    const card = $("eat-card"), pop = $("eat-pop");
    card.dataset.price = e.addOn.display;
    card.hidden = false;
    $("compare").hidden = false;
    const page = `/eat-shop-do?from=guide${preview ? "&preview=eat" : ""}`;
    $("eat-page-link").href = page;
    $("eat-add").addEventListener("click", () => setEat(!state.eat));
    const open = () => { step("eat-info"); if (pop.showModal) pop.showModal(); else location.href = page; };
    $("eat-more").addEventListener("click", open);
    $("eat-thumb").addEventListener("click", open);
    $("eat-compare").addEventListener("click", open);
    $("eat-pop-x").addEventListener("click", () => pop.close());
    pop.addEventListener("click", (ev) => { if (ev.target === pop) pop.close(); });
    $("eat-pop-add").addEventListener("click", () => { setEat(true); pop.close(); });
  }
  // Name and email carry over between the two pages. Kept in this tab only.
  try {
    const kept = JSON.parse(sessionStorage.getItem("ijij-form") || "{}");
    for (const id of ["name", "email"]) if (kept[id] && !$(id).value) $(id).value = kept[id];
    const keep = () => sessionStorage.setItem("ijij-form", JSON.stringify({ name: $("name").value, email: $("email").value }));
    for (const id of ["name", "email"]) $(id).addEventListener("input", keep);
  } catch {}

  async function applyCode() {
    const typed = $("code").value.trim();
    const msg = $("code-msg");
    msg.className = "code-msg";
    state.code = typed;
    try {
      const q = await refreshQuote();
      if (!typed) return (msg.textContent = "");
      if (q.codeError) {
        state.code = "";
        msg.textContent = q.codeError;
        msg.classList.add("bad");
        await refreshQuote();
      } else {
        msg.textContent = `${q.code} applied: you save ${q.discountDisplay}`;
        msg.classList.add("good");
      }
    } catch {
      msg.textContent = "Couldn't check that code. Try again.";
      msg.classList.add("bad");
    }
  }
  $("apply").addEventListener("click", applyCode);
  $("code").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      applyCode();
    }
  });

  // ---- 10% off for an email (pop-up) ---------------------------------------------------
  // Opens once per visitor, about 10 seconds in (or sooner if they scroll a third of the way down), never while they are
  // typing in the checkout. The link under the price opens it any time. The code is shown, typed into the discount box
  // and applied to the total.
  const tenoff = $("tenoff"), tenPop = $("tenoff-pop");
  const tenOn = !!$("tenoff-open") && !$("tenoff-open").closest("[hidden]"); // the link is hidden in the page = the offer is switched off
  if (tenoff && tenPop && tenPop.showModal && variant !== "c" && tenOn) {
    const seen = () => { try { return !!localStorage.getItem("ijij-tenoff"); } catch { return false; } };
    const mark = () => { try { localStorage.setItem("ijij-tenoff", "1"); } catch {} };
    const inCheckout = () => { const a = document.activeElement; return !!(a && a.closest && a.closest("#checkout")); };
    const open = (auto) => { if (tenPop.open || (auto && (seen() || inCheckout() || state.busy || state.code))) return; mark(); tenPop.showModal(); };
    $("tenoff-open").addEventListener("click", () => open(false));
    setTimeout(() => open(true), 10000);
    const onScroll = () => { const max = document.documentElement.scrollHeight - innerHeight; if (max > 0 && scrollY / max > 0.33) { removeEventListener("scroll", onScroll); open(true); } };
    addEventListener("scroll", onScroll, { passive: true });
    $("tenoff-x").addEventListener("click", () => tenPop.close());
    tenPop.addEventListener("click", (e) => { if (e.target === tenPop) tenPop.close(); });
    $("tenoff-done").addEventListener("click", () => { tenPop.close(); form.scrollIntoView({ behavior: "smooth", block: "start" }); });
    tenoff.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = $("tenoff-msg"), b = $("tenoff-go"), email = $("tenoff-email").value.trim();
      msg.className = "code-msg";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { msg.textContent = "Please enter a valid email."; msg.classList.add("bad"); return; }
      b.disabled = true;
      try {
        const r = await fetch("/api/discount", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, source: attribution.source }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.code) throw new Error(d.error || "That didn't work. Please try again.");
        step("lead");
        $("code").value = d.code;
        if (!$("email").value) $("email").value = email;
        await applyCode();
        tenoff.classList.add("done");
        $("tenoff-title").textContent = "Here's your code";
        msg.innerHTML = `<strong>${esc(d.code)}</strong><br>I've already applied it. Your total is now ${esc($("total").textContent)}.`; msg.classList.add("good");
        $("tenoff-done").hidden = false;
      } catch (err) { msg.textContent = err.message; msg.classList.add("bad"); }
      b.disabled = false;
    });
  }

  // ---- Stripe payment form -----------------------------------------------------------
  function mountStripe(cfg) {
    if (!window.Stripe || !cfg.publishableKey) {
      payError("Payments couldn't load. Please refresh the page.");
      return;
    }
    state.stripe = window.Stripe(cfg.publishableKey);
    state.elements = state.stripe.elements({
      mode: "payment",
      amount: state.total ?? cfg.bundle.amount,
      currency: cfg.currency,
      appearance: {
        theme: "stripe",
        variables: { colorPrimary: "#6b1234", colorText: "#2a2426", borderRadius: "8px", fontFamily: "Inter, system-ui, sans-serif" },
      },
      fonts: [{ cssSrc: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap" }],
    });
    const pe = state.elements.create("payment", { layout: "tabs", fields: { billingDetails: { name: "never", email: "never" } } });
    pe.mount("#payment-element");
    pe.on("ready", () => { if (preview) btn.textContent = "Preview only"; else btn.disabled = false; });
    try { mountExpress(cfg); } catch (err) { console.error("one-tap pay unavailable", err); }
  }

  // ---- One-tap pay at the top of the page (Apple Pay / Google Pay / Link) -------------
  // Its own Stripe Elements group, so the card form below can stay empty. The wallet hands over the name and email.
  // The box stays hidden unless the visitor's device actually has a wallet set up.
  function mountExpress(cfg) {
    const box = $("express");
    if (!box || variant === "c" || box.hasAttribute("data-off")) return;
    state.exElements = state.stripe.elements({ mode: "payment", amount: state.total ?? cfg.bundle.amount, currency: cfg.currency });
    const ex = state.exElements.create("expressCheckout", { buttonHeight: 48, buttonType: { applePay: "buy", googlePay: "buy" } });
    const exError = (m) => { const el = $("express-error"); if (el) el.textContent = m || ""; };
    ex.on("ready", (e) => { const m = e.availablePaymentMethods; if (m && Object.values(m).some(Boolean)) box.hidden = false; });
    ex.on("click", (e) => { exError(""); step("start"); e.resolve({ emailRequired: true }); });
    ex.on("confirm", async (e) => {
      step("submit");
      const bd = e.billingDetails || {};
      const email = (bd.email || "").trim();
      const name = (bd.name || "").trim() || email.split("@")[0];
      try {
        if (!email) throw new Error("Your wallet didn't share an email address. Please pay by card below so I know where to send the guide.");
        const { error: submitError } = await state.exElements.submit();
        if (submitError) throw new Error(submitError.message);
        // Give the bot check a few seconds if the button was tapped the moment the page opened.
        for (let i = 0; i < 12 && state.turnstileId !== null && !state.turnstile; i++) await new Promise((r) => setTimeout(r, 500));
        const r = await fetch("/api/intent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name, email, marketing: $("marketing").checked, upgrade: state.upgrade, eat: state.eat, guide: state.guide, code: state.code,
            source: attribution.source, campaign: attribution.campaign, visitor: attribution.visitor, variant, turnstile: state.turnstile,
            currency: state.currency, total: state.total,
          }),
        });
        const d = await r.json();
        if (window.turnstile && state.turnstileId !== null) { window.turnstile.reset(state.turnstileId); state.turnstile = ""; }
        if (r.status === 403 && d.turnstile) step("blocked");
        if (!r.ok) throw new Error(d.error || "Something went wrong.");
        const { error } = await state.stripe.confirmPayment({
          elements: state.exElements,
          clientSecret: d.clientSecret,
          confirmParams: { return_url: `${location.origin}/thanks`, payment_method_data: { billing_details: { name, email } } },
        });
        // Only reached if the payment failed; success redirects to /thanks.
        throw new Error(payFailMessage(error));
      } catch (err) {
        if (typeof e.paymentFailed === "function") e.paymentFailed({ reason: "fail" });
        exError(err.message);
      }
    });
    ex.mount("#express-element");
  }

  form.addEventListener("focusin", () => step("start"));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (state.busy || preview || !state.elements) return;
    step("submit");
    payError("");
    const name = $("name").value.trim();
    const email = $("email").value.trim();
    if (!name) return payError("Please enter your name."), $("name").focus();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return payError("Please enter a valid email."), $("email").focus();

    state.busy = true;
    btn.disabled = true;
    btn.textContent = "Processing…";
    try {
      await state.pending; // a total that's still being worked out
      const { error: submitError } = await state.elements.submit();
      if (submitError) throw new Error(submitError.message);

      const r = await fetch("/api/intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name, email, marketing: $("marketing").checked, upgrade: state.upgrade, eat: state.eat, guide: state.guide, code: state.code,
          source: attribution.source, campaign: attribution.campaign, visitor: attribution.visitor, variant, turnstile: state.turnstile,
            currency: state.currency, total: state.total,
        }),
      });
      const d = await r.json();
      // Each bot-check token works once: get a fresh one ready for any retry.
      if (window.turnstile && state.turnstileId !== null) { window.turnstile.reset(state.turnstileId); state.turnstile = ""; }
      if (r.status === 403 && d.turnstile) step("blocked");
      if (!r.ok) throw new Error(d.error || "Something went wrong.");

      const { error } = await state.stripe.confirmPayment({
        elements: state.elements,
        clientSecret: d.clientSecret,
        confirmParams: {
          return_url: `${location.origin}/thanks`,
          payment_method_data: { billing_details: { name, email } },
        },
      });
      // Only reached if the payment failed; success redirects to /thanks.
      throw new Error(payFailMessage(error));
    } catch (err) {
      payError(err.message);
      state.busy = false;
      btn.disabled = false;
      btn.textContent = "Purchase";
    }
  });

  // ---- "Last checked" month in the FAQ: always the current month ----------------------
  const checked = $("checked-month");
  if (checked) checked.textContent = new Date().toLocaleDateString("en-AU", { month: "long", year: "numeric" });

  // ---- Reviews -----------------------------------------------------------------------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  // Reviews left on /review (once approved) come first, then the Etsy reviews in reviews.json.
  const getList = (url) => fetch(url).then((r) => (r.ok ? r.json() : [])).then((l) => (Array.isArray(l) ? l : [])).catch(() => []);
  if ($("review-track")) Promise.all([getList("/api/reviews"), getList("/reviews.json")])
    .then(([own, etsy]) => {
      const list = [...own.map((r) => ({ ...r, source: r.verified ? "Verified buyer" : "Guide buyer" })), ...etsy.map((r) => ({ ...r, source: "" }))];
      if (!list.length) return;
      const track = $("review-track");
      track.innerHTML = list
        .map((rv) => {
          const stars = '<span class="ic star" style="--i:url(/icons/star-fill.svg)"></span>'.repeat(Math.max(1, Math.min(5, rv.stars || 5)));
          return `<article class="review">
            <div class="stars" aria-label="${rv.stars || 5} out of 5">${stars}</div>
            <div class="who"><span class="initial">${esc((rv.name || "?").trim()[0] || "?")}</span><span>${esc(rv.name || "")}${rv.source ? `<small class="src">${esc(rv.source)}</small>` : ""}</span></div>
            <p class="text">${esc(rv.text || "")}</p>
            <button type="button" class="more">Show more</button>
          </article>`;
        })
        .join("");
      track.querySelectorAll(".review").forEach((card) => {
        const text = card.querySelector(".text");
        const more = card.querySelector(".more");
        requestAnimationFrame(() => {
          if (text.scrollHeight <= text.clientHeight + 2) more.remove();
        });
        more.addEventListener("click", () => {
          card.classList.toggle("open");
          more.textContent = card.classList.contains("open") ? "Show less" : "Show more";
        });
      });
      const step = () => (track.querySelector(".review")?.offsetWidth || 260) + 12;
      $("rev-prev").onclick = () => track.scrollBy({ left: -step(), behavior: "smooth" });
      $("rev-next").onclick = () => track.scrollBy({ left: step(), behavior: "smooth" });
      $("reviews").hidden = false;
    })
    .catch(() => {});

  // ---- Start -------------------------------------------------------------------------
  fetch(`/api/config${preview ? "?preview=eat" : ""}`)
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then(async (cfg) => {
      setPrice("bundle", cfg.bundle.display);
      // A crossed-out "was" price before the real one, when the shop has one set.
      // Version C has its own crossed-out prices in the page: fill them in, or hide them when there's no "was" price.
      document.querySelectorAll("[data-was]").forEach((el) => { if (cfg.bundle.was) el.textContent = cfg.bundle.was; else el.hidden = true; });
      if (cfg.bundle.was) document.querySelectorAll('.price[data-price="bundle"]').forEach((el) => {
        const s = document.createElement("s"); s.className = "was"; s.textContent = cfg.bundle.was;
        el.prepend(s, " ");
      });
      // Outside the US the price is shown in the visitor's own money (Justin, 23 Dec: "just show the local pricing symbol"),
      // with a small line saying the card is charged in US dollars, since that is what actually happens.
      if (cfg.local) document.querySelectorAll('.price[data-price="bundle"]').forEach((el) => {
        el.textContent = cfg.local.display;
        if (cfg.local.was) { const s = document.createElement("s"); s.className = "was"; s.textContent = cfg.local.was; el.prepend(s, " "); }
        const n = document.createElement("span"); n.className = "local"; n.textContent = `charged as US${cfg.bundle.display}`;
        el.append(" ", n);
      });
      setPrice("upgrade", cfg.upgrade.display);
      if (cfg.upgrade.available === false && $("upgrade")) {
        $("upgrade").closest(".bump").hidden = true;
        $("upgrade").checked = false;
        state.upgrade = false;
      }
      mountTurnstile(cfg.turnstileSiteKey);
      state.total = cfg.bundle.amount;
      state.currency = cfg.currency;
      $("total").textContent = cfg.bundle.display;
      mountEat(cfg);
      if (eatPage) {
        if (!cfg.eat) return payError("This guide isn't on sale yet.");
        await refreshQuote();
      }
      const start = () => mountStripe(cfg);
      if (window.Stripe) start();
      else window.addEventListener("load", start, { once: true });
    })
    .catch(() => payError("The shop couldn't load. Please refresh the page."));
})();
