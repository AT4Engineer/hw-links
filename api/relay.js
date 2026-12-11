============================================================
export const config = { runtime: "nodejs", maxDuration: 30 };

const HTML_TYPES = /^text\/html|application\/xhtml/i;

function abs(base, href) {
  try { return new URL(href, base).href; } catch { return null; }
}

function proxied(u, base) {
  if (!u) return null;
  const a = abs(base, u);
  if (!a) return null;
  if (!/^https?:/i.test(a)) return null;
  if (a.startsWith(base)) return a;
  return "/api/relay?u=" + encodeURIComponent(a);
}

function rewriteHTML(html, baseUrl) {
  const baseTag = `<base href="/api/relay?u=${encodeURIComponent(baseUrl)}&wrap=0">`;
  html = html.replace(
    /\b(src|href|action|poster)\s*=\s*(["'])([^"']+)\2/gi,
    (m, attr, q, val) => {
      const p = proxied(val, baseUrl);
      return p ? `${attr}=${q}${p}${q}` : m;
    }
  );
  html = html.replace(/\bsrcset\s*=\s*(["'])([^"']+)\1/gi, (m, q, list) => {
    const parts = list.split(",").map(part => {
      const seg = part.trim().split(/\s+/);
      if (!seg[0]) return part;
      const p = proxied(seg[0], baseUrl);
      return p ? [p, ...seg.slice(1)].join(" ") : part;
    });
    return `srcset=${q}${parts.join(", ")}${q}`;
  });
  html = html.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (m, q, u) => {
    if (/^data:/i.test(u)) return m;
    const p = proxied(u, baseUrl);
    return p ? `url(${q}${p}${q})` : m;
  });
  html = html.replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, "");
  html = html.replace(/integrity\s*=\s*(["'])[^"']*\1/gi, "");
  html = html.replace(/\s(nonce)\s*=\s*(["'])[^"']*\2/gi, "");
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head[^>]*>/i, (m) => m + baseTag);
  } else {
    html = baseTag + html;
  }
  html = html.replace(/<\/body>/i,
    `<script>document.addEventListener("click",function(e){
       var a=e.target.closest&&e.target.closest("a[target=_blank]");
       if(a)a.removeAttribute("target");
     },true);</script></body>`);
  return html;
}

export default async function handler(req, res) {
  const raw = req.query.u || req.query.url;
  if (!raw) { res.status(400).send("missing ?u="); return; }
  let target;
  try {
    target = new URL(raw.startsWith("http") ? raw : "https://" + raw);
  } catch {
    res.status(400).send("bad url"); return;
  }
  if (!/^https?:$/.test(target.protocol)) { res.status(400).send("unsupported scheme"); return; }

  const fwdHeaders = {
    "accept": req.headers.accept || "*/*",
    "accept-language": req.headers["accept-language"] || "en-US,en;q=0.9",
    "referer": target.origin,
    "user-agent": req.headers["user-agent"] || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
  };
  const opts = { headers: fwdHeaders, redirect: "follow" };
  if (req.method === "POST") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    opts.method = "POST";
    opts.body = Buffer.concat(chunks);
    opts.headers["content-type"] = req.headers["content-type"] || "application/x-www-form-urlencoded";
  }
  let upstream;
  try { upstream = await fetch(target.href, opts); }
  catch (e) { res.status(502).send("upstream unreachable: " + e.message); return; }

  const ctype = upstream.headers.get("content-type") || "application/octet-stream";
  if (!HTML_TYPES.test(ctype)) {
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.status(upstream.status);
    res.setHeader("content-type", ctype);
    const cache = upstream.headers.get("cache-control");
    if (cache) res.setHeader("cache-control", cache);
    res.send(buf);
    return;
  }
  let body = await upstream.text();
  body = rewriteHTML(body, upstream.url || target.href);
  res.status(200);
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-frame-options", "SAMEORIGIN");
  res.setHeader("content-security-policy", "");
  res.send(body);
}
