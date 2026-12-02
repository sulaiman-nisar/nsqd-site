import { defineCollection, z } from "astro:content";

const work = defineCollection({
  type: "content",
  schema: z.object({
    title: z.string(),
    client: z.string(),
    type: z.string(),
    year: z.number().optional(),
    outcome: z.string(),
    // Optional meta description override. The default is built from
    // outcome + type, which can run past Bing's 160-char cap.
    description: z.string().optional(),
    // Optional <title> override. Default: "{client}: {title}, bespoke
    // fabrication by NSQD".
    metaTitle: z.string().optional(),
    hero: z.string(),
    // Optional vertical (9:16) reel. When set, the page header goes two
    // column (intro text + click-to-play reel, hero image as its poster)
    // instead of the full-width 16:9 hero image. src is a /public path.
    reel: z
      .object({
        src: z.string(),
        duration: z.string(),
        // Optional 9:16 poster crop. Falls back to the hero image.
        poster: z.string().optional(),
        // false for a silent cut (e.g. music not cleared for the web).
        sound: z.boolean().default(true),
      })
      .optional(),
    // Optional key-facts strip under the header.
    facts: z
      .array(z.object({ value: z.string(), label: z.string() }))
      .optional(),
    // Optional grid-tile image for when the hero's framing doesn't suit the
    // 4:3 tile (e.g. a wide hero for a tall subject). Falls back to hero.
    tile: z.string().optional(),
    gallery: z.array(z.string()).optional(),
    sectors: z.array(z.string()).default([]),
    capabilities: z.array(z.string()).default([]),
    materials: z.array(z.string()).optional(),
    quantity: z.string().optional(),
    leadTime: z.string().optional(),
    deliveredAt: z.string().optional(),
    order: z.number().default(99),
    draft: z.boolean().default(false),
  }),
});

export const collections = { work };
