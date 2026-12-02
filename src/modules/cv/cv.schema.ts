import { z } from "zod";
import { relativeAssetPathSchema } from "../../lib/asset-path.js";

const text = (max = 2000) => z.string().trim().max(max).default("");
const webUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    if (!value) return true;
    try {
      const url = new URL(value);
      return ["http:", "https:"].includes(url.protocol) && !!url.hostname;
    } catch {
      return false;
    }
  }, "Use an http or https URL")
  .default("");
export const cvEntrySchema = z.object({
  id: z.string().min(1).max(100),
  title: text(300),
  organization: text(300),
  location: text(300),
  startDate: text(100),
  endDate: text(100),
  url: webUrl,
  description: text(12000),
  bullets: z.array(z.string().trim().max(4000)).max(100).default([]),
});
export const cvSectionSchema = z.object({
  id: z.string().min(1).max(100),
  type: z.enum([
    "summary",
    "experience",
    "education",
    "skills",
    "projects",
    "publications",
    "languages",
    "custom",
  ]),
  title: z.string().trim().min(1).max(200),
  visible: z.boolean().default(true),
  startOnNewPage: z.boolean().default(false),
  entries: z.array(cvEntrySchema).max(100).default([]),
});
export const cvDocumentSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    focus: z.enum(["it", "design", "writing", "custom"]).default("it"),
    language: z.enum(["en", "bn"]).default("en"),
    profile: z.object({
      fullName: z.string().trim().min(1).max(250),
      headerNote: text(200),
      headline: text(300),
      email: z
        .string()
        .trim()
        .max(300)
        .refine(
          (value) => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
          "Enter a valid email",
        )
        .default(""),
      phone: text(100),
      location: text(300),
      website: webUrl,
      photoPath: relativeAssetPathSchema("photoPath")
        .refine(
          (path) => !path || (/^\/?images\//.test(path) && !path.split("/").includes("..")),
          "Choose an image from the asset library",
        )
        .default(""),
      links: z
        .array(
          z.object({
            label: z.string().trim().min(1).max(100),
            url: webUrl.refine(Boolean, "A link URL is required"),
          }),
        )
        .max(20)
        .default([]),
    }),
    sections: z.array(cvSectionSchema).max(30).default([]),
    layout: z
      .object({
        theme: z.enum(["sans", "serif", "compact", "classic"]).default("sans"),
        pageSize: z.enum(["A4", "LETTER"]).default("A4"),
        showPhoto: z.boolean().default(false),
        showPageNumbers: z.boolean().default(false),
      })
      .default({ theme: "sans", pageSize: "A4", showPhoto: false, showPageNumbers: false }),
  })
  .superRefine((value, ctx) => {
    const ids = new Set<string>();
    for (const section of value.sections) {
      if (ids.has(section.id))
        ctx.addIssue({ code: "custom", message: "Section IDs must be unique", path: ["sections"] });
      ids.add(section.id);
      const entryIds = section.entries.map((entry) => entry.id);
      if (new Set(entryIds).size !== entryIds.length)
        ctx.addIssue({
          code: "custom",
          message: "Entry IDs must be unique within each section",
          path: ["sections"],
        });
    }
    if (value.layout.showPhoto && !value.profile.photoPath)
      ctx.addIssue({
        code: "custom",
        message: "Choose a photo before enabling it",
        path: ["profile", "photoPath"],
      });
  });
export type CvDocument = z.infer<typeof cvDocumentSchema>;
