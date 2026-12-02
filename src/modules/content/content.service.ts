import type { Model } from "mongoose";
import { BlogModel } from "../blog/blog.model.js";
import { CaseStudyModel } from "../case-study/case-study.model.js";
import { ProjectModel } from "../project/project.model.js";
import { hash, normalizeBlocks, validateBlocks, blocksToMarkdown } from "./blocks.js";
import { env } from "../../lib/env.js";
import { commitFileToGitHub, isGitHubConfigured } from "../../lib/github.js";
import { isFeaturedFor, withFeaturedWrite } from "./featured.service.js";

export type Locale = "bn" | "en";
export const models: Record<string, Model<any>> = {
  blogs: BlogModel,
  "case-studies": CaseStudyModel,
  projects: ProjectModel,
};
for (const model of Object.values(models))
  model.schema.add({
    contentLocales: { type: Object },
    localizationVersion: { type: Number },
    contentSync: { type: Object },
    featuredLocales: { type: Object },
  });
export const localizedFields = [
  "title",
  "excerpt",
  "description",
  "longDescription",
  "content",
  "challenge",
  "solution",
  "results",
  "coreFeatures",
  "metaTitle",
  "metaDescription",
  "readingTime",
  "industry",
  "duration",
];
export const sharedFields = [
  "slug",
  "folderKey",
  "cover",
  "coverImage",
  "logo",
  "imageBg",
  "barColor",
  "screenshots",
  "author",
  "tags",
  "stack",
  "category",
  "client",
  "projectSlug",
  "github",
  "liveLink",
  "year",
  "status",
  "featuredType",
  "sortOrder",
  "createdAt",
  "updatedAt",
  "createdAtDate",
  "lastUpdate",
];
export const pick = (obj: any, keys: string[]) =>
  Object.fromEntries(
    keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, structuredClone(obj[k])]),
  );
export const localeOf = (value: unknown, fallback: Locale = "en"): Locale => {
  if (value === undefined) return fallback;
  if (value !== "bn" && value !== "en") throw new ContentError("Unsupported locale", 400);
  return value;
};
export class ContentError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export function legacyLocale(record: any): Locale {
  return /[\u0980-\u09ff]/.test(record.title || "") ? "bn" : "en";
}

export function materialize(record: any, kind: string): any {
  const row = typeof record.toObject === "function" ? record.toObject() : structuredClone(record);
  row._id = String(record._id || record.id);
  if (row.localizationVersion === 1 && row.contentLocales) return row;
  const locale = legacyLocale(row);
  const draft = pick(row, localizedFields);
  draft.content = normalizeBlocks(
    row.content || row.longDescription || [],
    String(row._id || row.id),
  );
  delete draft.longDescription;
  const published = kind === "projects" ? row.status !== "archived" : row.isPublished === true;
  row.localizationVersion = 1;
  row.contentLocales = {
    [locale]: {
      revision: 1,
      draft,
      ...(published
        ? {
            published: structuredClone(draft),
            publishedRevision: 1,
            publishedAt: row.publishedAt || row.createdAt || new Date().toISOString(),
          }
        : {}),
    },
  };
  return row;
}

export function revisionOf(record: any, locale: Locale) {
  const v = record.contentLocales?.[locale];
  return v?.draft ? hash({ revision: v.revision, draft: v.draft }) : "";
}

export function contentModeOf(variant: any): "independent" | "translation" {
  if (variant?.contentMode === "independent" || variant?.contentMode === "translation")
    return variant.contentMode;
  // Older manual English versions also have sourceRevision. Only AI provenance
  // establishes a translation relationship; a hash alone must not link languages.
  return variant?.translationJobId || variant?.translatedAt ? "translation" : "independent";
}

function shared(record: any) {
  const value = pick(record, sharedFields);
  return {
    ...value,
    id: String(record._id || record.id),
    image: value.coverImage || "",
    gitRepo: value.github || "",
    repo: value.github || "",
    link: value.liveLink || "",
    demo: value.liveLink || "",
    isFeatured: !!value.featured,
    isArchived: value.status === "archived",
    categories: value.category ? [value.category] : [],
  };
}

export function publicContent(
  input: any,
  kind: string,
  locale: Locale,
  allowUnavailable = false,
): any | null {
  const record = materialize(input, kind);
  if (record.status === "archived") return null;
  const variant = record.contentLocales[locale];
  const availableLocales = (["bn", "en"] as const).filter(
    (l) => record.contentLocales[l]?.published,
  );
  if (!variant?.published) {
    return allowUnavailable && availableLocales.length
      ? {
          id: String(record._id || record.id),
          slug: record.slug,
          locale,
          translationUnavailable: true,
          availableLocales,
        }
      : null;
  }
  const doc = structuredClone(variant.published);
  return {
    ...shared(record),
    ...doc,
    featured: isFeaturedFor(record, locale),
    isFeatured: isFeaturedFor(record, locale),
    contentType: "blocks",
    fullContent: doc.content,
    isPublished: true,
    published: true,
    publishedAt: variant.publishedAt,
    locale,
    availableLocales,
  };
}

export function adminContent(input: any, kind: string, locale: Locale, list = false) {
  const record = materialize(input, kind);
  const variant = record.contentLocales[locale];
  const draft = variant?.draft || {};
  const sourceRevision = revisionOf(record, locale === "en" ? "bn" : "en");
  const localizations = Object.fromEntries(
    (["bn", "en"] as const).map((l) => {
      const v = record.contentLocales[l];
      const currentSource = revisionOf(record, l === "en" ? "bn" : "en");
      return [
        l,
        {
          revision: v?.revision || 0,
          hasDraft: !!v?.draft,
          isPublished: !!v?.published,
          publishedRevision: v?.publishedRevision || 0,
          contentMode: contentModeOf(v),
          needsUpdate:
            contentModeOf(v) === "translation" &&
            !!v?.draft &&
            !!currentSource &&
            v.sourceRevision !== currentSource,
          publishedNeedsUpdate:
            contentModeOf(v) === "translation" &&
            !!v?.published &&
            !!currentSource &&
            v.publishedSourceRevision !== currentSource,
          sync: record.contentSync?.[l] || {},
        },
      ];
    }),
  );
  const displayTitle =
    draft.title ||
    (list
      ? record.contentLocales.en?.draft?.title ||
        record.contentLocales.bn?.draft?.title ||
        record.title
      : "");
  return {
    ...shared(record),
    ...draft,
    featured: isFeaturedFor(record, locale),
    isFeatured: isFeaturedFor(record, locale),
    featuredLocales: { bn: isFeaturedFor(record, "bn"), en: isFeaturedFor(record, "en") },
    title: displayTitle,
    content: draft.content || [],
    contentType: "lexical",
    isPublished: !!variant?.published,
    publishedAt: variant?.publishedAt || "",
    locale,
    expectedRevision: variant?.revision || 0,
    draftRevisionHash: revisionOf(record, locale),
    sourceRevision,
    localization: localizations,
  };
}

/** Optimistic document write: published snapshots are never changed by saving a draft. */
export async function saveContent(
  kind: string,
  id: string | undefined,
  payload: any,
  locale: Locale,
  publish: boolean,
  parsed: any,
) {
  const model = models[kind]!;
  const existing = id ? await model.findById(id).lean() : null;
  if (id && !existing) throw new ContentError("Content not found", 404);
  const record = existing
    ? materialize(existing, kind)
    : {
        ...pick(parsed, sharedFields),
        title: parsed.title,
        slug: parsed.slug,
        contentLocales: {},
        localizationVersion: 1,
      };
  const variant = record.contentLocales[locale] || { revision: 0 };
  if (existing && payload.expectedRevision !== variant.revision)
    throw new ContentError("This draft has changed. Reload it before saving.", 409);
  const draft = { ...(variant.draft || {}), ...pick(parsed, localizedFields) };
  if (!draft.title?.trim()) throw new ContentError("A title is required");
  draft.content = await validateBlocks(payload.content ?? draft.content ?? []);
  delete draft.longDescription;
  const version = variant.revision + 1;
  const nextVariant = { ...variant, draft, revision: version };
  nextVariant.contentMode =
    payload.contentMode === "independent" ? "independent" : contentModeOf(variant);
  if (nextVariant.contentMode === "independent") {
    for (const key of [
      "sourceRevision",
      "sourceLocale",
      "translationJobId",
      "translatedAt",
      "publishedSourceRevision",
    ])
      delete nextVariant[key];
  }
  // Preserve source provenance while manually editing an AI draft.
  if (publish) {
    const sourceRevision = revisionOf(record, locale === "en" ? "bn" : "en");
    if (
      sourceRevision &&
      nextVariant.contentMode === "translation" &&
      payload.expectedSourceRevision !== sourceRevision
    )
      throw new ContentError(
        "The source changed. Reload and review it before publishing this translation.",
        409,
      );
    if (nextVariant.contentMode === "translation" && sourceRevision)
      nextVariant.sourceRevision = sourceRevision;
    nextVariant.published = structuredClone(draft);
    nextVariant.publishedRevision = version;
    nextVariant.publishedAt = variant.publishedAt || new Date().toISOString();
    nextVariant.publishedSourceRevision = nextVariant.sourceRevision;
  }
  record.contentLocales[locale] = nextVariant;
  const sync = record.contentSync || {};
  sync[locale] = {
    ...sync[locale],
    draft: { status: "pending", revision: version },
    ...(publish ? { published: { status: "pending", revision: version } } : {}),
  };
  const updates: any = {
    ...pick(parsed, sharedFields),
    title: record.title || draft.title,
    contentLocales: record.contentLocales,
    localizationVersion: 1,
    contentSync: sync,
    updatedAt: new Date(),
    isPublished: Object.values(record.contentLocales).some((v: any) => !!v.published),
  };
  const english = record.contentLocales.en?.published;
  if (english) Object.assign(updates, english, { contentType: "lexical" });
  if (updates.content) delete updates.longDescription;
  if (parsed.featured !== undefined)
    updates.featuredLocales = { ...record.featuredLocales, [locale]: parsed.featured };
  if (!existing) updates.featured = false;
  let saved;
  saved = await withFeaturedWrite(model, kind, locale, parsed.featured, id, async (session) => {
    if (existing) {
      saved = await model
        .findOneAndUpdate(
          { _id: id, __v: existing.__v ?? 0 },
          { $set: updates, $inc: { __v: 1 } },
          { returnDocument: "after", runValidators: true, session },
        )
        .lean();
      if (!saved)
        throw new ContentError("Content changed in another tab. Reload before saving.", 409);
    } else {
      const created = new model({
        ...parsed,
        ...updates,
        content: english?.content || [],
        contentType: "lexical",
      });
      await created.save({ session });
      saved = created.toObject();
    }
    return saved;
  });
  await syncContent(kind, String(saved._id), locale, publish ? "published" : "draft");
  return adminContent(await model.findById(saved._id).lean(), kind, locale);
}

export async function syncContent(
  kind: string,
  id: string,
  locale: Locale,
  stage: "draft" | "published",
) {
  const model = models[kind]!;
  const record: any = await model.findById(id).lean();
  const variant = record?.contentLocales?.[locale];
  const doc = variant?.[stage];
  if (!doc) throw new ContentError("No content to export", 404);
  const revision = stage === "draft" ? variant.revision : variant.publishedRevision;
  if (
    record.contentSync?.[locale]?.[stage]?.repository === env.CONTENT_REPO_NAME &&
    record.contentSync?.[locale]?.[stage]?.status === "synced" &&
    record.contentSync[locale][stage].revision === revision
  )
    return;
  const key = `contentSync.${locale}.${stage}`;
  // Immutable revision paths prevent delayed retries from overwriting newer exports.
  const path = `content/${kind}/${id}/${locale}/${stage}-r${revision}.md`;
  try {
    if (!isGitHubConfigured()) throw new Error("GitHub export is not configured");
    if (env.CONTENT_REPO_NAME.toLowerCase() === env.GITHUB_REPO_NAME.toLowerCase())
      throw new Error(
        "Content export must use a separate private repository without asset CDN access",
      );
    const res = await fetch(
      `https://api.github.com/repos/${env.GITHUB_REPO_OWNER}/${env.CONTENT_REPO_NAME}`,
      {
        headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, "User-Agent": "portfolio-content" },
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok || !((await res.json()) as any).private)
      throw new Error("Content export requires the configured private repository");
    const metadata = {
      id,
      slug: record.slug,
      locale,
      stage,
      revision,
      sourceRevision:
        (stage === "published" ? variant.publishedSourceRevision : variant.sourceRevision) || null,
      ...pick(
        doc,
        localizedFields.filter((k) => k !== "content"),
      ),
    };
    const text = `---\n${Object.entries(metadata)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join("\n")}\n---\n\n${blocksToMarkdown(doc.content || [])}\n`;
    await commitFileToGitHub({
      repository: { name: env.CONTENT_REPO_NAME, branch: env.CONTENT_REPO_BRANCH },
      path,
      content: text,
      message: `docs(content): export ${kind}/${id} ${locale} ${stage} r${revision}`,
    });
    await model.updateOne(
      {
        _id: id,
        [`contentLocales.${locale}.${stage === "draft" ? "revision" : "publishedRevision"}`]:
          revision,
      },
      {
        $set: {
          [key]: {
            status: "synced",
            revision,
            path,
            repository: env.CONTENT_REPO_NAME,
            syncedAt: new Date().toISOString(),
          },
        },
      },
    );
  } catch (e) {
    await model.updateOne(
      {
        _id: id,
        [`contentLocales.${locale}.${stage === "draft" ? "revision" : "publishedRevision"}`]:
          revision,
      },
      {
        $set: {
          [key]: {
            status: "failed",
            revision,
            message:
              e instanceof Error
                ? e.message.replace(/https?:\/\/\S+/g, "[remote]")
                : "Export failed",
          },
        },
      },
    );
  }
}
