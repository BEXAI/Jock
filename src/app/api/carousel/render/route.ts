// POST /api/carousel/render: re-renders a carousel deck (or one slide) from its blueprint.
// Zero AI spend: Satori + sharp only. Body { blueprint, index? } -> image/jpeg, or a ZIP export
// kit (01.jpg..NN.jpg + caption.txt) when index is omitted. Signed-in workspace members only.
import { z } from "zod";
import { CarouselBlueprintSchema } from "@/lib/carousel/blueprint";
import { renderDeck, renderSlideJpeg } from "@/lib/carousel/compose";
import { exportKit } from "@/lib/carousel/zip";
import { readJson, withWorkspace } from "@/lib/dal/route";

export const maxDuration = 60;

const BodySchema = z.object({
  blueprint: CarouselBlueprintSchema,
  index: z.int().min(0).max(34).optional(),
  caption: z.string().max(2200).default(""),
});

export async function POST(req: Request) {
  return withWorkspace(req, async () => {
    const body = BodySchema.parse(await readJson(req, 25_000_000));
    if (body.index !== undefined) {
      if (body.index >= body.blueprint.slides.length) return Response.json({ error: "No such slide." }, { status: 400 });
      const jpeg = await renderSlideJpeg(body.blueprint, body.index);
      return new Response(new Uint8Array(jpeg), { headers: { "content-type": "image/jpeg", "cache-control": "no-store" } });
    }
    const slides = await renderDeck(body.blueprint);
    const zip = exportKit(slides, body.caption);
    const name = body.blueprint.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "carousel";
    return new Response(new Uint8Array(zip), {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${name}.zip"`,
        "cache-control": "no-store",
      },
    });
  });
}
