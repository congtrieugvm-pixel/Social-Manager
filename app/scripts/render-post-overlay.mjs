// Preview of the compose_post_image text layer: node scripts/render-post-overlay.mjs <out.png> [spec json]
import fs from "node:fs";
import { createRequire } from "node:module";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { renderOverlay } from "../workers/image-composer/overlay.js";
const require = createRequire(import.meta.url);
await initWasm(fs.readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm")));
const font = (f) => fs.readFileSync(new URL(`../workers/image-composer/fonts/${f}.ttf`, import.meta.url));
const spec = JSON.parse(process.argv[3] || "{}");
const t = performance.now();
const png = renderOverlay(Resvg, [font("Inter-Black"), font("Inter-ExtraBold")], { layout: "single", headline: "31 & 10", ...spec });
fs.writeFileSync(process.argv[2], png);
console.log(`${png.length} bytes, ${Math.round(performance.now() - t)} ms`);
