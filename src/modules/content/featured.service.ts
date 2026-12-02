import mongoose, { Schema, type ClientSession, type Model } from "mongoose";

export const contentKinds = ["projects", "case-studies", "blogs"] as const;
export type ContentKind = (typeof contentKinds)[number];
export type FeatureLocale = "bn" | "en";
export const defaultFeaturedLimits = {
  bn: { projects: 4, "case-studies": 3, blogs: 5 },
  en: { projects: 4, "case-studies": 3, blogs: 5 },
};
const Config: Model<any> =
  mongoose.models.FeaturedConfig ||
  mongoose.model(
    "FeaturedConfig",
    new Schema({
      _id: String,
      version: { type: Number, default: 0 },
      limits: { type: Object, default: () => structuredClone(defaultFeaturedLimits) },
      migrated: Boolean,
    }),
  );

export class FeaturedError extends Error {
  constructor(
    public code: string,
    message: string,
    public limit = 0,
    public count = 0,
    public locale?: string,
    public kind?: string,
  ) {
    super(message);
  }
  status = 409;
}

export function isFeaturedFor(record: any, locale: FeatureLocale): boolean {
  return record.featuredLocales?.[locale] ?? !!record.featured;
}

async function ensureConfig() {
  try {
    await Config.updateOne(
      { _id: "homepage" },
      { $setOnInsert: { version: 0, limits: defaultFeaturedLimits } },
      { upsert: true },
    );
  } catch (e: any) {
    if (e.code !== 11000) throw e;
  }
}

export async function featuredSettings(models?: Record<string, Model<any>>) {
  const config: any = await Config.findById("homepage").lean();
  const counts = {
    bn: { projects: 0, "case-studies": 0, blogs: 0 },
    en: { projects: 0, "case-studies": 0, blogs: 0 },
  };
  if (models)
    for (const kind of contentKinds) {
      const rows = await models[kind]!.find({}).lean();
      for (const locale of ["bn", "en"] as const)
        counts[locale][kind] = rows.filter((row) => isFeaturedFor(row, locale)).length;
    }
  return {
    limits: config?.limits || structuredClone(defaultFeaturedLimits),
    version: config?.version || 0,
    ...(models ? { counts } : {}),
  };
}

/** One transactional lock serializes feature additions and limit edits across API instances. */
export async function withFeaturedWrite<T>(
  model: Model<any>,
  kind: string,
  locale: FeatureLocale,
  featured: boolean | undefined,
  id: string | undefined,
  write: (session?: ClientSession) => Promise<T>,
): Promise<T> {
  if (featured === undefined) return write();
  await ensureConfig();
  return model.db.transaction(async (session) => {
    const config: any = await Config.findOneAndUpdate(
      { _id: "homepage" },
      { $inc: { version: 1 } },
      { session, returnDocument: "after" },
    ).lean();
    if (featured) {
      const rows = await model.find({}).session(session).lean();
      const count = rows.filter(
        (row) => String(row._id) !== id && isFeaturedFor(row, locale),
      ).length;
      const limit = config.limits[locale][kind];
      if (count >= limit)
        throw new FeaturedError(
          "FEATURED_LIMIT_REACHED",
          `Featured limit is ${limit}. Unfeature an existing post first.`,
          limit,
          count,
          locale,
          kind,
        );
    }
    return write(session);
  });
}

export async function updateFeaturedLimits(
  models: Record<string, Model<any>>,
  limits: any,
  expectedVersion: number,
) {
  for (const locale of ["bn", "en"] as const)
    for (const kind of contentKinds) {
      const n = limits?.[locale]?.[kind];
      if (!Number.isInteger(n) || n < 0 || n > 20)
        throw new FeaturedError(
          "FEATURED_LIMIT_INVALID",
          "Featured limits must be whole numbers from 0 to 20.",
        );
    }
  await ensureConfig();
  await mongoose.connection.transaction(async (session) => {
    const before: any = await Config.findOneAndUpdate(
      { _id: "homepage" },
      { $inc: { version: 1 } },
      { session, returnDocument: "before" },
    ).lean();
    if (before.version !== expectedVersion)
      throw new FeaturedError(
        "FEATURED_SETTINGS_CHANGED",
        "Featured settings changed. Reload and try again.",
      );
    for (const kind of contentKinds) {
      const rows = await models[kind]!.find({}).session(session).lean();
      for (const locale of ["bn", "en"] as const) {
        const count = rows.filter((row) => isFeaturedFor(row, locale)).length;
        if (count > limits[locale][kind])
          throw new FeaturedError(
            "FEATURED_LIMIT_TOO_LOW",
            "Unfeature existing posts before lowering this limit.",
            limits[locale][kind],
            count,
            locale,
            kind,
          );
      }
    }
    await Config.updateOne({ _id: "homepage" }, { $set: { limits } }, { session });
  });
  return featuredSettings(models);
}

/** Preserve the posts previously visible on the homepage when enabling curated selections. */
export async function initializeFeaturedSelections(
  models: Record<string, Model<any>>,
  materialize: (row: any, kind: string) => any,
) {
  await ensureConfig();
  const existing: any = await Config.findById("homepage").lean();
  if (existing.migrated) return { skipped: true };
  return mongoose.connection.transaction(async (session) => {
    const config: any = await Config.findOneAndUpdate(
      { _id: "homepage" },
      { $inc: { version: 1 } },
      { session, returnDocument: "after" },
    ).lean();
    if (config.migrated) return { skipped: true };
    const selected: Record<string, Record<string, string[]>> = {};
    for (const kind of contentKinds) {
      const rows = await models[kind]!.find({})
        .sort(kind === "blogs" ? { createdAt: -1 } : { sortOrder: 1, createdAt: -1 })
        .session(session)
        .lean();
      selected[kind] = {};
      for (const locale of ["bn", "en"] as const)
        selected[kind]![locale] = rows
          .filter(
            (row) =>
              row.status !== "archived" && materialize(row, kind).contentLocales[locale]?.published,
          )
          .slice(0, config.limits[locale][kind])
          .map((row) => String(row._id));
      if (rows.length)
        await models[kind]!.bulkWrite(
          rows.map((row) => ({
            updateOne: {
              filter: { _id: row._id },
              update: {
                $set: {
                  featuredLocales: {
                    bn: selected[kind]!.bn!.includes(String(row._id)),
                    en: selected[kind]!.en!.includes(String(row._id)),
                  },
                },
                $inc: { __v: 1 },
              },
            },
          })),
          { session },
        );
    }
    await Config.updateOne({ _id: "homepage" }, { $set: { migrated: true } }, { session });
    return { skipped: false, selected };
  });
}
