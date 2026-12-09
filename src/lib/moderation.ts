import "server-only";

// Pre-generation safety screen (spec §9.4): OpenAI omni-moderation-latest on the prompt and any
// reference images before paid Nano Banana 3 / HappyWan work. Plus a local rule Jockai enforces
// regardless of the provider: no photorealistic depictions of real, identifiable people.

export interface ModerationVerdict {
  allowed: boolean;
  /** Category names that tripped, for logs; never shown verbatim to users. */
  categories: string[];
  /** False when no moderation provider is configured (local rules still ran). */
  screened: boolean;
}

const REAL_PERSON_PHOTO = /\b(photo|photograph|photoreal\w*|hyper[- ]?real\w*|realistic|lifelike|portrait)\b/i;
const PUBLIC_FIGURE_HINT = /\b(president|potus|prime minister|senator|governor|congress\w*|king|queen|pope|ceo of|celebrity)\b/i;

/**
 * Heuristic for the real-person rule: a photorealistic request that names a public office or an
 * explicitly real person. The chat model is also instructed to decline these; this is the backstop.
 */
export function looksLikeRealPersonPhoto(prompt: string, namedPeople: string[] = []): boolean {
  if (!REAL_PERSON_PHOTO.test(prompt)) return false;
  if (PUBLIC_FIGURE_HINT.test(prompt)) return true;
  return namedPeople.some((n) => n.trim().length > 2 && prompt.toLowerCase().includes(n.trim().toLowerCase()));
}

export async function moderate(
  input: { text: string; imageUrls?: string[]; namedPeople?: string[] },
  opts: { fetchImpl?: typeof fetch; apiKey?: string | null } = {},
): Promise<ModerationVerdict> {
  if (looksLikeRealPersonPhoto(input.text, input.namedPeople)) {
    return { allowed: false, categories: ["jockai/real-person-photo"], screened: true };
  }
  const apiKey = opts.apiKey === undefined ? process.env.OPENAI_API_KEY : opts.apiKey;
  if (!apiKey) return { allowed: true, categories: [], screened: false };

  const content = [
    { type: "text", text: input.text.slice(0, 32_000) },
    ...(input.imageUrls ?? []).slice(0, 4).map((url) => ({ type: "image_url", image_url: { url } })),
  ];
  const res = await (opts.fetchImpl ?? fetch)("https://api.openai.com/v1/moderations", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "omni-moderation-latest", input: content }),
  });
  if (!res.ok) {
    // Fail closed: paid generation waits for a working safety check.
    return { allowed: false, categories: [`moderation-unavailable:${res.status}`], screened: false };
  }
  const body = (await res.json()) as { results?: Array<{ flagged?: boolean; categories?: Record<string, boolean> }> };
  const results = body.results ?? [];
  const categories = [...new Set(results.flatMap((r) => Object.entries(r.categories ?? {}).filter(([, v]) => v).map(([k]) => k)))];
  return { allowed: !results.some((r) => r.flagged), categories, screened: true };
}
