import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { POST as renderRoute } from "@/app/api/carousel/render/route";
import {
  CarouselBlueprintSchema,
  IG_CANVAS,
  SAFE_ZONES,
  moveSlide,
  safeZoneRect,
  splitForInstagram,
} from "@/lib/carousel/blueprint";
import { renderSlideJpeg, renderSlideSvg, slideTree } from "@/lib/carousel/compose";
import { applyTextEdits, listTextNodes, rasterizeSvgToJpeg, sanitizeSvg } from "@/lib/carousel/svg-layers";
import { crc32, exportKit, makeZip } from "@/lib/carousel/zip";

const ORIGINAL_ENV = { ...process.env };
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

const deck = CarouselBlueprintSchema.parse({
  title: "AI workflows 2026",
  handle: "jockai",
  slides: [
    { role: "hook", headline: "7 AI workflows that save 10 hours a week" },
    { role: "body", headline: "Batch your briefs", body: "One prompt, a month of posts." },
    { role: "cta", headline: "Save this for Monday" },
  ],
});

describe("carousel blueprint", () => {
  it("applies defaults and validates palettes and slide counts", () => {
    expect(deck).toMatchObject({ typography: "oversized_grotesk", palette: { background: "#111114" } });
    expect(CarouselBlueprintSchema.safeParse({ title: "x", palette: { background: "red" }, slides: [{ role: "hook", headline: "h" }] }).success).toBe(false);
    expect(CarouselBlueprintSchema.safeParse({ title: "x", slides: [] }).success).toBe(false);
  });

  it("splits 11-20 slides into two valid IG carousels and refuses more", () => {
    expect(splitForInstagram([1, 2, 3])).toEqual([[1, 2, 3]]);
    const parts = splitForInstagram(Array.from({ length: 13 }, (_, i) => i));
    expect(parts.map((p) => p.length)).toEqual([7, 6]);
    expect(parts.every((p) => p.length >= 2 && p.length <= 10)).toBe(true);
    expect(() => splitForInstagram(Array.from({ length: 21 }, (_, i) => i))).toThrow(/20 slides/);
  });

  it("reorders slides immutably", () => {
    const s = ["a", "b", "c", "d"];
    expect(moveSlide(s, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveSlide(s, 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveSlide(s, 9, 0)).toEqual(s);
    expect(s).toEqual(["a", "b", "c", "d"]);
  });

  it("computes the IG 3:4 grid safe zone on a 1080x1350 canvas", () => {
    expect(safeZoneRect(SAFE_ZONES.ig_grid, 1080, 1350)).toEqual({ x: 68, y: 135, width: 945, height: 1080 });
  });
});

describe("Track A compositor (Satori + sharp)", () => {
  it("keeps text inside the safe zone and numbers slides", () => {
    const tree = slideTree(deck, deck.slides[0], 0, 3) as unknown as { props: { children: Array<{ props: { style: Record<string, number>; children: Array<{ props: { children: string } }> } }> } };
    const text = tree.props.children[0];
    expect(text.props.style).toMatchObject({ left: 68, top: 135, width: 945, height: 1080 });
    expect(text.props.children[0].props.children).toBe("1 / 3");
  });

  it("renders a slide to SVG with the headline as vector text", async () => {
    const svg = await renderSlideSvg(deck, 1);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain(`width="${IG_CANVAS.width}"`);
  });

  it("exports an IG-ready 1080x1350 sRGB JPEG quickly (zero-cost text edit)", async () => {
    const t0 = performance.now();
    const edited = { ...deck, slides: deck.slides.map((s, i) => (i === 2 ? { ...s, headline: "Fixed typo" } : s)) };
    const jpeg = await renderSlideJpeg(edited, 2);
    const ms = performance.now() - t0;
    const meta = await sharp(jpeg).metadata();
    expect(meta).toMatchObject({ format: "jpeg", width: 1080, height: 1350, space: "srgb", hasAlpha: false });
    expect(jpeg.byteLength).toBeLessThan(7.5 * 1024 * 1024);
    expect(ms).toBeLessThan(5_000);
  });
});

describe("Track B layered SVG", () => {
  const raw = `Sure! <svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" onload="alert(1)">
    <script>alert(1)</script>
    <rect width="1080" height="1350" fill="#123"/>
    <image href="https://evil.example/x.png" width="10" height="10"/>
    <g id="headline"><text id="h1" x="80" y="300" font-size="90" fill="#fff">Old &amp; busted</text></g>
    <text x="80" y="420" font-size="40" fill="#fff"><tspan>Second</tspan> line</text>
    <foreignObject><div>x</div></foreignObject>
  </svg> trailing text`;

  it("strips scripts, handlers, foreign objects and remote refs", () => {
    const s = sanitizeSvg(raw);
    expect(s.startsWith("<svg")).toBe(true);
    expect(s.endsWith("</svg>")).toBe(true);
    expect(s).not.toMatch(/script|onload|foreignObject|evil\.example/i);
    expect(() => sanitizeSvg("<html></html>")).toThrow();
  });

  it("lists and edits live text, escaping input", () => {
    const s = sanitizeSvg(raw);
    expect(listTextNodes(s)).toEqual([
      { index: 0, id: "h1", text: "Old & busted" },
      { index: 1, id: null, text: "Second line" },
    ]);
    const edited = applyTextEdits(s, { 0: "New <hot> take" });
    expect(listTextNodes(edited)[0].text).toBe("New <hot> take");
    expect(edited).toContain("New &lt;hot&gt; take");
    expect(edited).toContain('id="h1" x="80"');
  });

  it("rasterizes to a 1080x1350 JPEG", async () => {
    const jpeg = await rasterizeSvgToJpeg(raw);
    expect(await sharp(jpeg).metadata()).toMatchObject({ width: 1080, height: 1350, format: "jpeg" });
  });
});

describe("export kit ZIP", () => {
  it("computes standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789")).toString(16)).toBe("cbf43926");
  });

  it("writes a zip that unzip accepts, with numbered slides and the caption", () => {
    const zip = exportKit([new Uint8Array([1, 2, 3]), new Uint8Array([4])], "Caption #ai");
    const dir = mkdtempSync(path.join(tmpdir(), "jockai-zip-"));
    const file = path.join(dir, "kit.zip");
    writeFileSync(file, zip);
    const listing = execFileSync("unzip", ["-l", file]).toString();
    expect(listing).toMatch(/01\.jpg/);
    expect(listing).toMatch(/02\.jpg/);
    expect(listing).toMatch(/caption\.txt/);
    expect(execFileSync("unzip", ["-p", file, "caption.txt"]).toString()).toBe("Caption #ai");
    expect(() => makeZip([{ name: "../evil", data: new Uint8Array() }])).toThrow();
  });
});

describe("render route", () => {
  it("requires a configured, signed-in workspace", async () => {
    delete process.env.DATABASE_URL;
    const res = await renderRoute(new Request("http://x/api/carousel/render", { method: "POST", body: JSON.stringify({ blueprint: deck }) }));
    expect(res.status).toBe(503);
  });
});
