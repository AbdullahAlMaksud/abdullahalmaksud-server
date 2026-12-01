import fs from "node:fs";
import dns from "node:dns";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { CvModel, saveCv, syncCv, cvToMarkdown, cvView } =
  await import("../src/modules/cv/cv.service.js");
const { cvDocumentSchema } = await import("../src/modules/cv/cv.schema.js");
await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DB_NAME });
try {
  const existing = await CvModel.countDocuments();
  if (existing) {
    console.log(
      JSON.stringify({
        skipped: true,
        reason: "CV records already exist; no manual content changed",
      }),
    );
  } else {
    const versions = [
      {
        name: "IT applications",
        focus: "it",
        theme: "sans",
        sections: ["Profile", "Experience", "Projects", "Skills", "Education"],
        types: ["summary", "experience", "projects", "skills", "education"],
      },
      {
        name: "Design applications",
        focus: "design",
        theme: "compact",
        sections: ["Profile", "Projects", "Experience", "Skills", "Education"],
        types: ["summary", "projects", "experience", "skills", "education"],
      },
      {
        name: "Writing applications",
        focus: "writing",
        theme: "serif",
        sections: ["Profile", "Publications", "Experience", "Education", "Skills", "Languages"],
        types: ["summary", "publications", "experience", "education", "skills", "languages"],
      },
    ];
    const report = [];
    for (const version of versions) {
      const document = cvDocumentSchema.parse({
        name: version.name,
        focus: version.focus,
        language: "en",
        profile: { fullName: "Abdullah Al Maksud", website: "https://abdullahalmaksud.com" },
        sections: version.sections.map((title, i) => ({
          id: randomUUID(),
          type: version.types[i],
          title,
          entries: [],
        })),
        layout: { theme: version.theme, pageSize: "A4", showPhoto: false, showPageNumbers: false },
      });
      const saved = await saveCv(undefined, document);
      const exported = await syncCv(saved.id);
      assert.equal(exported.sync.status, "synced", exported.sync.message);
      const stored = cvView(await CvModel.findById(saved.id).lean());
      assert.equal(stored.name, version.name);
      const remote = await fetch(
        `https://api.github.com/repos/${env.GITHUB_REPO_OWNER}/${env.CONTENT_REPO_NAME}/contents/${exported.sync.path}?ref=${env.CONTENT_REPO_BRANCH}`,
        {
          headers: {
            Authorization: `Bearer ${env.GITHUB_TOKEN}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "CvReadbackVerification",
          },
          signal: AbortSignal.timeout(10000),
        },
      );
      assert.equal(remote.status, 200);
      const body = (await remote.json()) as { content: string };
      assert.equal(Buffer.from(body.content, "base64").toString("utf8"), cvToMarkdown(stored));
      const cdn = await fetch(`${env.ASSET_CDN_BASE_URL}/${exported.sync.path}`, {
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(cdn.status, 404);
      report.push({
        id: saved.id,
        name: saved.name,
        revision: stored.revision,
        sync: stored.sync.status,
        exactGitHubReadback: true,
        publicCdnDenied: true,
      });
    }
    fs.writeFileSync(
      "../.bilingual-work/cv-production-export-verification.json",
      JSON.stringify({ success: true, versions: report }, null, 2),
    );
    console.log(JSON.stringify({ success: true, versions: report }));
  }
} finally {
  await mongoose.disconnect();
}
