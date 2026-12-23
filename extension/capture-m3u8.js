// Passive main-world observer that captures real HLS (#EXTM3U) playlist bodies
// returned to the page via fetch() or XMLHttpRequest, resolves all relative URIs
// to absolute URLs, and posts them to the extension's isolated content script.
// Prevents honeypot/anti-leech servers from returning a fake short ad playlist
// when MDM re-fetches the .m3u8 URL outside the player's request context.
(() => {
  if (globalThis.__mdmM3u8Hooked) return;
  globalThis.__mdmM3u8Hooked = true;

  const MAX_BYTES = 2 * 1024 * 1024;
  const M3U8_URL = /\.m3u8(?:[?#]|$)/i;
  const M3U8_MIME = /mpegurl/i;

  function looksLikeM3u8(url, contentType) {
    if (contentType && M3U8_MIME.test(contentType)) return true;
    if (url && M3U8_URL.test(url)) return true;
    return false;
  }

  function absUrl(raw, base) {
    try {
      const u = new URL(raw, base);
      return /^https?:$/i.test(u.protocol) ? u.href : null;
    } catch {
      return null;
    }
  }

  function resolveAndMeasure(text, baseUrl) {
    if (typeof text !== "string" || text.length > MAX_BYTES) return null;
    const trimmed = text.replace(/^\ufeff/, "").trimStart();
    if (!trimmed.startsWith("#EXTM3U")) return null;
    const lines = trimmed.split(/\r?\n/);
    const out = [];
    let duration = 0;
    let segments = 0;
    let master = false;
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      if (s.startsWith("#")) {
        if (s.startsWith("#EXT-X-STREAM-INF:")) master = true;
        if (s.startsWith("#EXTINF:")) {
          const val = parseFloat(s.slice(8).split(",")[0]);
          if (Number.isFinite(val) && val > 0) duration += val;
        }
        // Resolve URI="..." inside tags like #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA
        if (/URI="[^"]+"/i.test(s)) {
          const replaced = s.replace(/URI="([^"]+)"/gi, (m, uri) => {
            const full = absUrl(uri, baseUrl);
            return full ? `URI="${full}"` : m;
          });
          out.push(replaced);
        } else {
          out.push(s);
        }
      } else {
        const full = absUrl(s, baseUrl);
        if (!full) return null;
        out.push(full);
        segments += 1;
      }
    }
    if (!segments) return null;
    return { text: out.join("\n") + "\n", duration, segments, master };
  }

  function emit(url, contentType, text) {
    if (!url || !/^https?:/i.test(url)) return;
    if (!looksLikeM3u8(url, contentType) && !(typeof text === "string" && text.trimStart().startsWith("#EXTM3U"))) {
      return;
    }
    const parsed = resolveAndMeasure(text, url);
    if (!parsed) return;
    try {
      window.postMessage(
        {
          __mdmM3u8: true,
          url,
          text: parsed.text,
          duration: parsed.duration,
          segments: parsed.segments,
          master: parsed.master,
        },
        "*",
      );
    } catch {
      // Ignore postMessage failure in restricted frames.
    }
  }

  // Passive fetch() wrapper: only clones candidate responses asynchronously.
  const origFetch = globalThis.fetch;
  if (typeof origFetch === "function") {
    globalThis.fetch = function mdmPatchedFetch(...args) {
      const reqUrl =
        typeof args[0] === "string"
          ? args[0]
          : args[0] && typeof args[0].url === "string"
            ? args[0].url
            : "";
      const p = origFetch.apply(this, args);
      if (p && typeof p.then === "function") {
        p.then(
          (res) => {
            try {
              if (!res || !res.ok || typeof res.clone !== "function") return;
              const url = res.url || reqUrl;
              const ct = res.headers && typeof res.headers.get === "function" ? res.headers.get("content-type") || "" : "";
              if (!looksLikeM3u8(url, ct)) return;
              res
                .clone()
                .text()
                .then((body) => emit(url, ct, body), () => {});
            } catch {
              // Never affect the page's fetch.
            }
          },
          () => {},
        );
      }
      return p;
    };
  }

  // Passive XMLHttpRequest wrapper: attaches a read-only load listener.
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function mdmPatchedOpen(method, url, ...rest) {
    try {
      this.__mdmUrl = typeof url === "string" ? url : String(url || "");
    } catch {
      this.__mdmUrl = "";
    }
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function mdmPatchedSend(...args) {
    try {
      if (!this.__mdmListening) {
        this.__mdmListening = true;
        this.addEventListener(
          "load",
          () => {
            try {
              if (this.status < 200 || this.status >= 300) return;
              if (this.responseType !== "" && this.responseType !== "text") return;
              const url = this.responseURL || absUrl(this.__mdmUrl, location.href) || "";
              const ct = this.getResponseHeader("content-type") || "";
              if (!looksLikeM3u8(url, ct)) return;
              emit(url, ct, this.responseText);
            } catch {
              // Never affect the page's XHR.
            }
          },
          { passive: true },
        );
      }
    } catch {
      // Ignore if listener cannot be attached.
    }
    return origSend.apply(this, args);
  };
})();
