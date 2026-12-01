import dns from "node:dns";
import mongoose from "mongoose";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { models, syncContent } = await import("../src/modules/content/content.service.js");
await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DB_NAME });
try {
  for (const [kind, m] of Object.entries(models))
    for (const row of (await m.find({}).lean()) as any[])
      for (const l of ["en", "bn"] as const)
        for (const s of ["draft", "published"] as const) {
          if (!row.contentLocales?.[l]?.[s]) continue;
          const status = row.contentSync?.[l]?.[s];
          if (status?.status !== "synced" || status?.repository !== env.CONTENT_REPO_NAME) {
            console.log(JSON.stringify({ slug: row.slug, locale: l, stage: s, status }));
            if (process.argv.includes("--retry")) await syncContent(kind, String(row._id), l, s);
          }
        }
} finally {
  await mongoose.disconnect();
}
