import fs from "node:fs";
import dns from "node:dns";
import mongoose from "mongoose";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { models, materialize, legacyLocale, pick, localizedFields, sharedFields } =
  await import("../src/modules/content/content.service.js");
const { validateBlocks, hash } = await import("../src/modules/content/blocks.js");
const { env } = await import("../src/lib/env.js");
await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DB_NAME });
const apply = process.argv.includes("--apply");
const report: any[] = [];
try {
  for (const [kind, model] of Object.entries(models)) {
    for (const raw of await model.find({}).lean()) {
      const record: any = raw;
      const migrated = materialize(record, kind);
      const locale = legacyLocale(record);
      const variant = migrated.contentLocales[locale];
      for (const value of Object.values(migrated.contentLocales) as any[]) {
        if (value.draft) value.draft.content = await validateBlocks(value.draft.content);
        if (value.published)
          value.published.content = await validateBlocks(value.published.content);
      }
      const sharedBefore = hash(pick(record, sharedFields));
      if (apply && record.localizationVersion !== 1) {
        const updates: any = {
          localizationVersion: 1,
          contentLocales: migrated.contentLocales,
          content: variant.draft.content,
          contentType: "lexical",
          contentSync: {
            [locale]: {
              draft: { status: "pending", revision: variant.revision },
              ...(variant.published
                ? { published: { status: "pending", revision: variant.publishedRevision } }
                : {}),
            },
          },
        };
        // A project's legacy Markdown fallback is now represented by native blocks.
        if (kind === "projects") updates.longDescription = "";
        const saved = await model.updateOne(
          { _id: record._id, __v: record.__v ?? 0 },
          { $set: updates, $inc: { __v: 1 } },
          { timestamps: false },
        );
        if (!saved.modifiedCount) throw Error(`Concurrent modification: ${kind}/${record._id}`);
      }
      const after: any = apply ? await model.findById(record._id).lean() : migrated;
      if (sharedBefore !== hash(pick(after, sharedFields)))
        throw Error(`Shared fields changed: ${record.slug}`);
      report.push({
        kind,
        id: String(record._id),
        slug: record.slug,
        locale,
        alreadyMigrated: record.localizationVersion === 1,
        published: !!variant.published,
        blocks: variant.draft.content.length,
        diagrams: variant.draft.content.filter((b: any) => b.type === "markdown").length,
        bodyHash: hash(variant.draft.content),
      });
    }
  }
  fs.writeFileSync(
    `../.bilingual-work/migration-${apply ? "applied" : "dry-run"}.json`,
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify({ apply, records: report.length, report }));
} finally {
  await mongoose.disconnect();
}
