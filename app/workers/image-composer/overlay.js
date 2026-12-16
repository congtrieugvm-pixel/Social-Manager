// The layer drawn over the photos: dark gradient, tag pill, headline, subline, credit (transparent PNG).
// Plain SVG at fixed coordinates rendered by resvg. No imports, so the same code runs in a Node script.

export const SIZE = 1080;
const MAX_TEXT = 980;
const BLACK = `font-family="Inter" font-weight="900"`;
const EXTRA = `font-family="Inter" font-weight="800"`;

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clean = (s) => (typeof s === "string" ? s.normalize("NFC").replace(/\s+/g, " ").trim() : "");
const n = (x) => Math.round(x * 100) / 100;

/** SVG for the overlay. `width(text, fontAttrs)` gives the text's width at 100px. */
export function overlaySvg({ layout, tag, headline, subline, credit }, width) {
  const fit = (text, font, size, max) => Math.min(size, (max * 100) / Math.max(1, width(text, font)));
  const out = [];
  if (layout === "split") out.push(`<rect x="537" y="0" width="6" height="${SIZE}" fill="#fff"/>`);
  out.push(`<rect x="0" y="560" width="${SIZE}" height="520" fill="url(#dark)"/>`);

  const t = clean(tag).toUpperCase();
  if (t) {
    const pad = 30, height = 64;
    const size = fit(t, EXTRA, 30, SIZE - 120 - pad * 2);
    const w = (width(t, EXTRA) * size) / 100;
    // Inter capitals are 0.727 em tall: centre them in the pill.
    out.push(`<rect x="60" y="60" width="${n(w + pad * 2)}" height="${height}" rx="${height / 2}" fill="#DC2828"/>`);
    out.push(`<text x="${n(60 + pad + w / 2)}" y="${n(60 + height / 2 + size * 0.3636)}" text-anchor="middle" ${EXTRA} font-size="${n(size)}" fill="#fff">${esc(t)}</text>`);
  }

  const line = (raw, font, max, y, fill, dy, blur) => {
    const text = clean(raw).toUpperCase();
    if (!text) return;
    const attrs = `x="540" text-anchor="middle" ${font} font-size="${n(fit(text, font, max, MAX_TEXT))}"`;
    out.push(`<text ${attrs} y="${y + dy}" fill="#000" fill-opacity="0.75" filter="url(#${blur})">${esc(text)}</text>`);
    out.push(`<text ${attrs} y="${y}" fill="${fill}">${esc(text)}</text>`);
  };
  line(headline, BLACK, 150, 890, "#F5C32D", 6, "blur8");
  line(subline, EXTRA, 44, 965, "#fff", 3, "blur4");

  const c = clean(credit);
  if (c) out.push(`<text x="${SIZE - 16}" y="${SIZE - 16 - 4}" text-anchor="end" ${EXTRA} font-size="${n(fit(c, EXTRA, 18, SIZE - 32))}" fill="#fff" fill-opacity="0.85">${esc(c)}</text>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}"><defs>`
    + `<linearGradient id="dark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.96"/></linearGradient>`
    + `<filter id="blur8" x="-10%" y="-30%" width="120%" height="160%"><feGaussianBlur stdDeviation="8"/></filter>`
    + `<filter id="blur4" x="-10%" y="-40%" width="120%" height="180%"><feGaussianBlur stdDeviation="4"/></filter>`
    + `</defs>${out.join("")}</svg>`;
}

/** Render the overlay PNG with an initialised Resvg class and the two Inter font files. */
export function renderOverlay(Resvg, fontBuffers, spec) {
  const font = { fontBuffers, defaultFontFamily: "Inter", loadSystemFonts: false };
  const cache = new Map();
  const width = (text, attrs) => {
    const key = attrs + text;
    if (!cache.has(key)) {
      const r = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text x="0" y="100" ${attrs} font-size="100">${esc(text)}</text></svg>`, { font });
      const box = r.getBBox();
      cache.set(key, box ? box.width : 0);
      box?.free?.();
      r.free();
    }
    return cache.get(key);
  };
  const r = new Resvg(overlaySvg(spec, width), { font });
  const image = r.render();
  const png = image.asPng();
  image.free();
  r.free();
  return png;
}
