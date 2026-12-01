import fs from "node:fs";
import dns from "node:dns";
import mongoose from "mongoose";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { models, materialize, revisionOf, syncContent } =
  await import("../src/modules/content/content.service.js");
const { TranslationJob, startTranslation, advanceTranslation, jobView } =
  await import("../src/modules/content/translation.service.js");
const { hash } = await import("../src/modules/content/blocks.js");
await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DB_NAME });
const report: any[] = [];
const path = "../.bilingual-work/existing-translations.json";
const persist = () =>
  fs.writeFileSync(
    path,
    JSON.stringify({ updatedAt: new Date().toISOString(), records: report }, null, 2),
  );
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  await TranslationJob.init();
  for (const [kind, model] of Object.entries(models)) {
    for (const raw of await model.find({}).lean()) {
      const row = materialize(raw, kind);
      if (row.localizationVersion !== 1 || !(raw as any).contentLocales)
        throw Error("Apply migration first");
      const englishHash = hash(row.contentLocales.en?.published || null);
      const item: any = {
        kind,
        id: row._id,
        slug: row.slug,
        englishHash,
        archived: row.status === "archived",
      };
      report.push(item);
      persist();
      if (
        row.contentLocales.en?.published &&
        row.status !== "archived" &&
        !row.contentLocales.bn?.draft
      ) {
        let job: any = await startTranslation(kind, row._id, "en", "bn", revisionOf(row, "en"), 0);
        let failures = 0;
        while (!["completed", "cancelled", "conflict"].includes(job.state)) {
          const deadline = job.nextRetryAt ? new Date(job.nextRetryAt).getTime() : 0;
          while (Date.now() < deadline) await delay(Math.min(10000, deadline - Date.now()));
          job = await advanceTranslation(String(job._id));
          item.job = jobView(job);
          persist();
          console.log(JSON.stringify({ slug: row.slug, ...item.job }));
          if (job.state === "retry" && ++failures >= 8) break;
          if (job.state !== "ready" && job.state !== "completed") await delay(6500);
        }
      }
      const after: any = await model.findById(row._id).lean();
      if (hash(after.contentLocales.en?.published || null) !== englishHash)
        throw Error("English publication changed");
      if (after.contentLocales.bn?.published)
        throw Error("Bengali draft was unexpectedly published");
      item.bengaliDraft = !!after.contentLocales.bn?.draft;
      item.blocks = after.contentLocales.bn?.draft?.content?.length || 0;
      for (const locale of (process.argv.includes("--skip-export") ? [] : ["en", "bn"]) as (
        "en" | "bn"
      )[])
        for (const stage of ["draft", "published"] as const) {
          if (after.contentLocales[locale]?.[stage])
            await syncContent(kind, row._id, locale, stage);
        }
      const exported: any = await model.findById(row._id).lean();
      item.sync = exported.contentSync;
      item.englishPreserved = true;
      persist();
    }
  }
} finally {
  persist();
  await mongoose.disconnect();
}
