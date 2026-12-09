// Track B (spec §7): editable layered SVG from Nano Banana 3 `svg_layering`.
// Sanitizes model-produced SVG, lists its live <text> nodes for the Studio, applies text edits,
// and rasterizes to an IG-ready JPEG. Pure string work so it runs in the browser too.

export interface SvgTextNode {
  /** Stable index among <text> elements, used as the edit key. */
  index: number;
  id: string | null;
  text: string;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
export const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);
const unescapeXml = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[e]!);

/**
 * Removes anything executable or remote from a model-produced SVG: <script>, <foreignObject>,
 * on* handlers, javascript: URLs, and external hrefs (only #fragment and data:image refs stay).
 */
export function sanitizeSvg(svg: string): string {
  const start = svg.search(/<svg[\s>]/i);
  if (start < 0) throw new Error("Not an SVG document.");
  let s = svg.slice(start);
  const end = s.toLowerCase().lastIndexOf("</svg>");
  if (end < 0) throw new Error("Unterminated SVG.");
  s = s.slice(0, end + 6);
  s = s.replace(/<script[\s\S]*?<\/script\s*>/gi, "").replace(/<script\b[^>]*\/>/gi, "");
  s = s.replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, "");
  s = s.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  s = s.replace(/\s+(xlink:)?href\s*=\s*("([^"]*)"|'([^']*)')/gi, (m, _x, _q, a?: string, b?: string) => {
    const v = (a ?? b ?? "").trim();
    return v.startsWith("#") || /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(v) ? m : "";
  });
  s = s.replace(/url\(\s*['"]?\s*(?!#)[^)]*\)/gi, "none");
  return s;
}

const TEXT_RE = /<text\b([^>]*)>([\s\S]*?)<\/text\s*>/gi;

/** Lists editable text (tspans flattened). */
export function listTextNodes(svg: string): SvgTextNode[] {
  const out: SvgTextNode[] = [];
  let m: RegExpExecArray | null;
  let i = 0;
  TEXT_RE.lastIndex = 0;
  while ((m = TEXT_RE.exec(svg))) {
    const id = /\bid\s*=\s*["']([^"']+)["']/.exec(m[1])?.[1] ?? null;
    out.push({ index: i++, id, text: unescapeXml(m[2].replace(/<[^>]+>/g, "")).trim() });
  }
  return out;
}

/** Replaces the text of the given <text> nodes (by index), keeping their attributes. */
export function applyTextEdits(svg: string, edits: Record<number, string>): string {
  let i = 0;
  TEXT_RE.lastIndex = 0;
  return svg.replace(TEXT_RE, (full, attrs: string) => {
    const idx = i++;
    if (!(idx in edits)) return full;
    return `<text${attrs}>${escapeXml(edits[idx].slice(0, 500))}</text>`;
  });
}

/** Rasterizes a (sanitized) SVG to a 1080x1350 sRGB JPEG. Server only (sharp). */
export async function rasterizeSvgToJpeg(svg: string, size = { width: 1080, height: 1350 }): Promise<Buffer> {
  const { exportSocialJpeg } = await import("@/lib/media/transcode");
  const { bytes } = await exportSocialJpeg(Buffer.from(sanitizeSvg(svg)), size);
  return bytes;
}
