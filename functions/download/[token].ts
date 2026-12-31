// GET /download/:token             -> "Your guide is downloading" page: starts the download, with buttons to download or read it here.
// GET /download/:token/file        -> the guide PDF from R2, as a download
// GET /download/:token/file?view=1 -> the same PDF, opened in the browser
//
// The link used to go straight to the file. A download shows nothing on screen, so buyers saw a blank tab and thought the link was
// broken (Sarah, 29 Dec; 19 of 47 buyers had opened theirs 4+ times).

import type { Env } from "../../src/env.ts";
import { refreshForm } from "./refresh.ts";

interface TokenRow {
  token: string;
  file_key: string;
  expires_at: string;
  downloads: number;
  max_downloads: number;
}

function page(status: number, title: string, body: string) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><title>${title}</title><link rel="stylesheet" href="/styles.css"><main class="wrap narrow"><h1 id="t">${title}</h1>${body.startsWith("<") ? body : `<p>${body}</p>`}<p><a href="/">Back to the shop</a></p></main></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } },
  );
}

/** The name on the file, and its size for the note on the page. */
const fileInfo = (row: TokenRow, env: Env) => (env.EAT_KEY && row.file_key === env.EAT_KEY ? { name: "Eat, shop, do", mb: 25 } : { name: "Japan - the complete guide", mb: 20 });

/** The link's row if it still works, or the page explaining why it doesn't. */
async function check(token: string, env: Env): Promise<TokenRow | Response> {
  const missing = () => page(404, "Link not found", `Check the link in your email, or <a href="/download/refresh">get a fresh download link</a>.`);
  if (!/^[a-f0-9]{48}$/.test(token)) return missing();
  const row = await env.DB.prepare(`SELECT * FROM download_tokens WHERE token = ?`).bind(token).first<TokenRow>();
  if (!row) return missing();
  if (new Date(row.expires_at).getTime() < Date.now()) return page(410, "This link has expired", refreshForm(token));
  if (row.max_downloads > 0 && row.downloads >= row.max_downloads) return page(410, "Download limit reached", refreshForm(token));
  return row;
}

export const onRequestGet: PagesFunction<Env, "token"> = async ({ params, env }) => {
  const token = String(params.token);
  const row = await check(token, env);
  if (row instanceof Response) return row;
  const file = `/download/${token}/file`, info = fileInfo(row, env);
  // The download starts by itself once per visit, except inside apps' own browsers (Instagram, TikTok…), which often can't save files.
  return page(200, "Your guide is ready", `<p id="s">Tap the button to save it, or read it right here.</p>
<div class="deliver">
  <a class="btn" href="${file}">Download the guide (PDF)</a>
  <a class="btn ghost" href="${file}?view=1" target="_blank" rel="noopener">Read it in your browser</a>
</div>
<p><b>Where did it go?</b> Look for “${info.name}” in your Downloads. On an iPhone, that's in the Files app. It's about ${info.mb} MB, so give it a minute if your internet is slow.</p>
<p class="muted">Opened this inside Instagram, TikTok or your email app and nothing's happening? Open this page in Safari or Chrome instead.</p>
<p class="muted">Still stuck? Email me at <a href="mailto:hello@itsjustinjapan.com">hello@itsjustinjapan.com</a> and I'll send it to you.</p>
<p><b>Had a chance to use it?</b> I'd love to hear what you think, and it helps the next person planning their first trip. <a href="/review">Leave a quick review</a></p>
<script>
(function () {
  if (/Instagram|FBAN|FBAV|TikTok|musical_ly|Bytedance|Line\\//i.test(navigator.userAgent)) return;
  try { if (sessionStorage.getItem("dl")) return; sessionStorage.setItem("dl", "1"); } catch (e) { return; }
  document.title = document.getElementById("t").textContent = "Your guide is downloading";
  document.getElementById("s").textContent = "It should start by itself in a second. If it doesn't, tap the button.";
  setTimeout(function () { location.href = "${file}"; }, 900);
})();
</script>`);
};

export const onRequestGetFile: PagesFunction<Env, "token"> = async ({ request, params, env }) => {
  const token = String(params.token);
  const row = await check(token, env);
  if (row instanceof Response) return row;

  // Browsers' PDF readers (iPhone especially) ask for the file in pieces.
  const m = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("Range") ?? "");
  const head = await env.FILES.head(row.file_key);
  if (!head) {
    console.error(`missing R2 object ${row.file_key}`);
    return page(503, "Download unavailable", "Sorry, the file is temporarily unavailable. Please try again shortly.");
  }
  const size = head.size, from = m ? Number(m[1]) : 0, to = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (m && (from >= size || to < from)) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });

  const headers: Record<string, string> = {
    "Content-Type": "application/pdf",
    "Content-Disposition": `${new URL(request.url).searchParams.has("view") ? "inline" : "attachment"}; filename="${fileInfo(row, env).name}.pdf"`,
    "Cache-Control": "private, no-store",
    "Accept-Ranges": "bytes",
    "Content-Length": String(to - from + 1),
    ...(m ? { "Content-Range": `bytes ${from}-${to}/${size}` } : {}),
  };
  if (request.method === "HEAD") return new Response(null, { headers });

  const obj = await env.FILES.get(row.file_key, m ? { range: { offset: from, length: to - from + 1 } } : undefined);
  if (!obj) return page(503, "Download unavailable", "Sorry, the file is temporarily unavailable. Please try again shortly.");
  // Count each opening once: later pieces of the same file, and the 2-byte test iPhones send first, don't use up the limit.
  if (from === 0 && to > 1) await env.DB.prepare(`UPDATE download_tokens SET downloads = downloads + 1 WHERE token = ?`).bind(token).run();
  return new Response(obj.body, { status: m ? 206 : 200, headers });
};
