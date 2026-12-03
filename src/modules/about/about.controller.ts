import type { Context } from "hono";
import { z } from "zod";

import { isAuthDatabaseConnected } from "../../lib/database.js";
import type { AppEnv } from "../../lib/types.js";
import { getDefaultAboutData } from "../site/site.defaults.js";
import type { SupportedLocale } from "../site/site.model.js";
import {
  ABOUT_SECTION_DEFAULTS,
  ABOUT_SECTION_IDS,
  BN_ABOUT_EDUCATION,
  BN_ABOUT_EXPERIENCE,
} from "./about.defaults.js";
import { AboutModel } from "./about.model.js";

const sectionId = z.enum(ABOUT_SECTION_IDS);
const text = z.string();
const url = z
  .string()
  .trim()
  .refine((value) => {
    if (!value) return true;
    if (/[\r\n\\]/.test(value)) return false;
    if (value.startsWith("/")) return !value.startsWith("//");
    try {
      return ["https:", "http:"].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, "Use a site-relative path or a full HTTP(S) link.");

const sectionSchema = z.object({
  eyebrow: text.optional(),
  title: text.optional(),
  subtitle: text.optional(),
  currentLabel: text.optional(),
  visible: z.boolean().optional(),
});

const items = z.array(z.record(z.string(), z.unknown()));
const aboutUpdate = z.object({
  header: z.record(z.string(), text).optional(),
  pillars: items.optional(),
  principles: items.optional(),
  experience: items.optional(),
  education: items.optional(),
  skillsCategories: items.optional(),
  sections: z.partialRecord(sectionId, sectionSchema).optional(),
  sectionOrder: z
    .array(sectionId)
    .length(ABOUT_SECTION_IDS.length)
    .refine((order) => new Set(order).size === ABOUT_SECTION_IDS.length)
    .optional(),
  actions: z
    .object({
      backLabel: text.optional(),
      cvMode: z.enum(["published", "custom", "hidden"]).optional(),
      cvUrl: url.optional(),
      cvLabel: text.optional(),
      contactUrl: url.optional(),
      contactLabel: text.optional(),
      contactVisible: z.boolean().optional(),
    })
    .refine((actions) => actions.cvMode !== "custom" || Boolean(actions.cvUrl), {
      path: ["cvUrl"],
      message: "Enter a CV URL to use a custom link.",
    })
    .optional(),
  seo: z
    .object({ title: text.optional(), description: text.optional(), image: url.optional() })
    .optional(),
  expectedUpdatedAt: z.iso.datetime().optional(),
});

const parseLocale = (raw?: string | null): SupportedLocale => (raw === "bn" ? "bn" : "en");
const getAboutKey = (locale: SupportedLocale) => (locale === "bn" ? "main_bn" : "main");

const ensureAboutDoc = async (locale: SupportedLocale) => {
  const key = getAboutKey(locale);
  const existing = await AboutModel.findOne({ key });
  if (existing) return existing;
  return AboutModel.findOneAndUpdate(
    { key },
    { $setOnInsert: getDefaultAboutData(locale) },
    { upsert: true, returnDocument: "after" },
  ).orFail();
};

function readAbout(about: Awaited<ReturnType<typeof ensureAboutDoc>>, locale: SupportedLocale) {
  const { experienceConfigured, educationConfigured, ...data } = about.toJSON();
  const sections = Object.fromEntries(
    ABOUT_SECTION_IDS.map((id) => [
      id,
      { ...ABOUT_SECTION_DEFAULTS[locale][id], ...data.sections?.[id] },
    ]),
  );
  return {
    ...data,
    locale,
    sections,
    sectionOrder: data.sectionOrder?.length ? data.sectionOrder : ABOUT_SECTION_IDS,
    actions: data.actions ?? {},
    seo: data.seo ?? {},
    pillars: data.pillars ?? [],
    principles: data.principles ?? [],
    experience:
      locale === "bn" && !experienceConfigured && !data.experience?.length
        ? BN_ABOUT_EXPERIENCE
        : (data.experience ?? []),
    education:
      locale === "bn" && !educationConfigured && !data.education?.length
        ? BN_ABOUT_EDUCATION
        : (data.education ?? []),
    skillsCategories: data.skillsCategories ?? [],
  };
}

export const getAboutData = async (c: Context<AppEnv>) => {
  if (!isAuthDatabaseConnected()) {
    return c.json({ success: false, message: "Database is disconnected." }, 503);
  }
  try {
    const locale = parseLocale(c.req.query("locale"));
    const data = readAbout(await ensureAboutDoc(locale), locale);
    return c.json({ ...data, success: true, data });
  } catch (error) {
    return c.json({ success: false, message: (error as Error).message }, 500);
  }
};

export const updateAboutData = async (c: Context<AppEnv>) => {
  if (!isAuthDatabaseConnected()) {
    return c.json({ success: false, message: "Database is disconnected." }, 503);
  }
  try {
    const result = aboutUpdate.safeParse(await c.req.json().catch(() => null));
    if (!result.success) {
      const issue = result.error.issues[0];
      return c.json(
        {
          success: false,
          message: issue
            ? issue.path.join(".") + ": " + issue.message
            : "Invalid About page content.",
        },
        400,
      );
    }

    const locale = parseLocale(c.req.query("locale"));
    const key = getAboutKey(locale);
    const { expectedUpdatedAt, header, ...fields } = result.data;
    await ensureAboutDoc(locale);
    const about = await AboutModel.findOneAndUpdate(
      { key, ...(expectedUpdatedAt ? { updatedAt: new Date(expectedUpdatedAt) } : {}) },
      {
        $set: {
          ...fields,
          ...(header
            ? Object.fromEntries(
                Object.entries(header)
                  .filter(([name]) => /^[a-z][a-zA-Z0-9]*$/.test(name) && name !== "constructor")
                  .map(([name, value]) => ["header." + name, value]),
              )
            : {}),
          ...(fields.experience !== undefined ? { experienceConfigured: true } : {}),
          ...(fields.education !== undefined ? { educationConfigured: true } : {}),
          locale,
        },
      },
      { returnDocument: "after", runValidators: true },
    );

    if (!about) {
      return c.json(
        {
          success: false,
          message: "The About page was updated elsewhere. Reload it and try again.",
        },
        409,
      );
    }
    return c.json({ success: true, data: readAbout(about, locale) });
  } catch (error) {
    return c.json({ success: false, message: (error as Error).message }, 500);
  }
};
