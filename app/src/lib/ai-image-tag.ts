// Marks an image file as AI-made with the industry-standard tag (IPTC "Digital Source Type", kept in
// the file's XMP). Meta reads it when a photo is uploaded and shows "AI info" for it; editing the post
// (is_ai_generated) answers success for a photo post but was not seen to show the label (2026-12-26).
// Only the metadata changes: the picture's own bytes are copied as they are.

const SOURCE_TYPE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";
const XMP = `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" Iptc4xmpExt:DigitalSourceType="${SOURCE_TYPE}"/></rdf:RDF></x:xmpmeta><?xpacket end="r"?>`;
const JPEG_XMP = "http://ns.adobe.com/xap/1.0/\0";
const PNG_XMP = "XML:com.adobe.xmp\0";

const enc = new TextEncoder();
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const read32 = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const startsWith = (b: Uint8Array, at: number, s: string) => { for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false; return true; };
function join(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
function crc32(b: Uint8Array) {
  let c = 0xffffffff;
  for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; }
  return (c ^ 0xffffffff) >>> 0;
}

/** JPEG: our XMP segment goes after the JFIF / EXIF ones; an XMP already there is replaced. */
function tagJpeg(b: Uint8Array): Uint8Array | null {
  const head: Uint8Array[] = [b.subarray(0, 2)], rest: Uint8Array[] = [];
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff && b[i + 1] >= 0xe0 && b[i + 1] <= 0xef) {
    const end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
    if (end < i + 4 || end > b.length) return null;
    const isApp1 = b[i + 1] === 0xe1;
    if (!(isApp1 && startsWith(b, i + 4, JPEG_XMP))) (b[i + 1] === 0xe0 || (isApp1 && startsWith(b, i + 4, "Exif\0")) ? head : rest).push(b.subarray(i, end));
    i = end;
  }
  if (b[i] !== 0xff) return null;
  const body = enc.encode(JPEG_XMP + XMP), len = body.length + 2;
  return join([...head, new Uint8Array([0xff, 0xe1, len >> 8, len & 255]), body, ...rest, b.subarray(i)]);
}

/** PNG: an iTXt chunk right after IHDR; an XMP chunk already there is replaced. */
function tagPng(b: Uint8Array): Uint8Array | null {
  const chunks: Uint8Array[] = [];
  for (let i = 8; i < b.length;) {
    if (i + 12 > b.length) return null;
    const end = i + 12 + read32(b, i);
    if (end > b.length) return null;
    if (!(startsWith(b, i + 4, "iTXt") && startsWith(b, i + 8, PNG_XMP))) chunks.push(b.subarray(i, end));
    i = end;
  }
  if (!chunks.length || !startsWith(chunks[0], 4, "IHDR")) return null;
  // keyword \0, not compressed (flag, method), empty language, empty translated keyword, text
  const typed = enc.encode(`iTXt${PNG_XMP}\0\0\0\0${XMP}`);
  const chunk = join([new Uint8Array(u32(typed.length - 4)), typed, new Uint8Array(u32(crc32(typed)))]);
  return join([b.subarray(0, 8), chunks[0], chunk, ...chunks.slice(1)]);
}

/** The same image carrying the AI tag. GIF / WebP, or a file we cannot parse, come back unchanged. */
export function tagAiImage(bytes: Uint8Array, mime: string): Uint8Array {
  return (mime === "image/jpeg" ? tagJpeg(bytes) : mime === "image/png" ? tagPng(bytes) : null) ?? bytes;
}

/** The link Facebook should fetch for an AI photo: our own store adds the tag with ?ai=1; an outside
 *  link is used as it is (we do not host that file). */
export const aiImageUrl = (url: string) => (/^https?:\/\/[^/?#]+\/api\/media\/[A-Za-z0-9_-]{43}$/.test(url) ? `${url}?ai=1` : url);
