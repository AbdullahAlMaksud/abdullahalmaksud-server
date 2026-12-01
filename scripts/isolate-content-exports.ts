import fs from "node:fs";
import dns from "node:dns";
import mongoose from "mongoose";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { models, syncContent } = await import("../src/modules/content/content.service.js");
const owner = env.GITHUB_REPO_OWNER;
const assetRepo = `/repos/${owner}/${env.GITHUB_REPO_NAME}`;
const contentRepo = `/repos/${owner}/${env.CONTENT_REPO_NAME}`;
if (assetRepo.toLowerCase() === contentRepo.toLowerCase()) throw Error("Repositories must differ");
async function api(path: string, method = "GET", body?: unknown, allow404 = false): Promise<any> {
  const r = await fetch("https://api.github.com" + path, {
    method,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "User-Agent": "portfolio-content",
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (allow404 && r.status === 404) return null;
  const j = await r.json();
  if (!r.ok) throw Error(`GitHub ${method} ${path}: HTTP ${r.status} ${j.message}`);
  return j;
}
let repo = await api(contentRepo, "GET", undefined, true);
if (!repo) {
  const me = await api("/user");
  if (me.login.toLowerCase() !== owner.toLowerCase()) throw Error("Repository owner mismatch");
  repo = await api("/user/repos", "POST", {
    name: env.CONTENT_REPO_NAME,
    private: true,
    auto_init: true,
    description:
      "Private bilingual portfolio Markdown exports; not connected to the public asset CDN.",
  });
}
if (!repo.private) throw Error("Content repository is not private");
await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DB_NAME });
try {
  const ids = new Set<string>();
  for (const [kind, model] of Object.entries(models))
    for (const row of (await model.find({}).lean()) as any[]) {
      ids.add(`${kind}/${row._id}`);
      for (const locale of ["en", "bn"] as const)
        for (const stage of ["draft", "published"] as const)
          if (row.contentLocales?.[locale]?.[stage])
            await syncContent(kind, String(row._id), locale, stage);
      const saved: any = await model.findById(row._id).lean();
      for (const locale of ["en", "bn"])
        for (const stage of ["draft", "published"])
          if (
            saved.contentLocales?.[locale]?.[stage] &&
            saved.contentSync?.[locale]?.[stage]?.repository !== env.CONTENT_REPO_NAME
          )
            throw Error(`Private copy failed: ${row.slug}/${locale}/${stage}`);
      console.log(JSON.stringify({ slug: row.slug, privateExport: true }));
    }
  const head = await api(`${assetRepo}/git/ref/heads/${env.GITHUB_BRANCH}`);
  const commit = await api(`${assetRepo}/git/commits/${head.object.sha}`);
  const tree = await api(`${assetRepo}/git/trees/${commit.tree.sha}?recursive=1`);
  if (tree.truncated) throw Error("Asset tree is truncated");
  const files = tree.tree.filter((e: any) => e.type === "blob" && e.path.startsWith("content/"));
  for (const f of files) {
    const m =
      /^content\/(blogs|case-studies|projects)\/([a-f0-9]{24})\/(en|bn)\/(draft|published)-r\d+\.md$/.exec(
        f.path,
      );
    if (!m || !ids.has(`${m[1]}/${m[2]}`)) throw Error(`Unexpected export file: ${f.path}`);
  }
  const backup = [];
  for (const file of files) {
    const b = await api(`${assetRepo}/git/blobs/${file.sha}`);
    backup.push({ ...file, content: b.content });
  }
  if (files.length)
    fs.writeFileSync(
      "../.bilingual-work/asset-export-removal-backup.json",
      JSON.stringify({ head: head.object.sha, files: backup }, null, 2),
    );
  if (files.length) {
    const nextTree = await api(`${assetRepo}/git/trees`, "POST", {
      base_tree: commit.tree.sha,
      tree: files.map((f: any) => ({ path: f.path, mode: "100644", type: "blob", sha: null })),
    });
    const next = await api(`${assetRepo}/git/commits`, "POST", {
      message: "fix(content): keep private editorial exports outside the public asset origin",
      tree: nextTree.sha,
      parents: [head.object.sha],
    });
    await api(`${assetRepo}/git/refs/heads/${env.GITHUB_BRANCH}`, "PATCH", {
      sha: next.sha,
      force: false,
    });
  }
  fs.writeFileSync(
    "../.bilingual-work/content-export-isolation.json",
    JSON.stringify(
      {
        repository: repo.full_name,
        private: repo.private,
        removedFromAssetOrigin: files.map((f: any) => f.path),
        recoverableCommit: head.object.sha,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      repository: repo.full_name,
      private: true,
      removedFromAssetOrigin: files.length,
    }),
  );
} finally {
  await mongoose.disconnect();
}
