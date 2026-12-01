import assert from "node:assert/strict";
import fs from "node:fs";
import dns from "node:dns";
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { Hono } from "hono";
import { loadRuntimeEnv } from "./runtime-env.js";

const database = `aam_gallery_test_${Date.now()}`;
loadRuntimeEnv({ MONGODB_DB_NAME: database });
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { uploadRoutes } = await import("../src/modules/upload/upload.routes.js");
const { contentRoutes } = await import("../src/modules/content/content.routes.js");
const token = env.GITHUB_TOKEN;
assert.ok(token && !token.includes("your_github_"), "Real GitHub storage credentials configured");
const checks: string[] = [];
const verify = (condition: unknown, label: string) => {
  assert.ok(condition, label);
  checks.push(label);
};
const uploaded: Array<{
  path: string;
  url: string;
  sha256: string;
  bytes: number;
  githubSha: string;
  contentType: string;
}> = [];
const app = new Hono<any>();
// Fixture identity stays in this script and is never imported into the deployed API.
app.use("*", async (c, next) => {
  const role = c.req.header("x-fixture-role");
  if (role) {
    c.set("user", { id: "gallery-fixture", role });
    c.set("session", { id: "gallery-fixture" });
  }
  await next();
});
app.route("/api/v1", uploadRoutes);
app.route("/api/v1", contentRoutes);
const jsonRequest = async (path: string, method = "GET", body?: unknown, role = "admin") => {
  const response = await app.request(`http://fixture/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(role ? { "x-fixture-role": role } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, ...((await response.json()) as any) };
};
const folder = `upload-verification-${Date.now()}`;
const reportPath = "../.bilingual-work/project-image-upload-verification.json";
let connected = false;
try {
  verify(
    (await app.request("http://fixture/api/v1/upload", { method: "POST" })).status === 401,
    "Anonymous uploads are rejected",
  );
  verify(
    (
      await app.request("http://fixture/api/v1/upload", {
        method: "POST",
        headers: { "x-fixture-role": "viewer" },
      })
    ).status === 403,
    "Non-admin uploads are rejected",
  );
  for (const number of [1, 2]) {
    const bytes = fs.readFileSync(`../.bilingual-work/upload-fixtures/cover-${number}.png`);
    const form = new FormData();
    form.append("file", new File([bytes], `cover-${number}.png`, { type: "image/png" }));
    form.append("module", "project");
    form.append("folderKey", folder);
    const response = await app.request("http://fixture/api/v1/upload", {
      method: "POST",
      headers: { "x-fixture-role": "admin" },
      body: form,
    });
    const body: any = await response.json();
    verify(
      response.ok && body.success && body.pathname?.startsWith(`images/project/${folder}/`),
      `Image ${number}: upload handler commits relative path`,
    );
    const remote = await fetch(
      `https://api.github.com/repos/${env.GITHUB_REPO_OWNER}/${env.GITHUB_REPO_NAME}/contents/${body.pathname}?ref=${env.GITHUB_BRANCH}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "PortfolioUploadVerification",
        },
        signal: AbortSignal.timeout(15000),
      },
    );
    assert.equal(remote.status, 200, "GitHub file readback succeeds");
    const file: any = await remote.json();
    const fromGitHub = Buffer.from(file.content.replace(/\s/g, ""), "base64");
    verify(fromGitHub.equals(bytes), `Image ${number}: GitHub bytes match original PNG`);
    let cdn: Response | undefined;
    let cdnBytes: Buffer | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      cdn = await fetch(body.url, { signal: AbortSignal.timeout(20000) });
      cdnBytes = Buffer.from(await cdn.arrayBuffer());
      if (cdn.ok && cdnBytes.equals(bytes)) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    verify(
      cdn?.ok && cdnBytes?.equals(bytes),
      `Image ${number}: Cloudflare CDN bytes match original PNG`,
    );
    verify(
      cdn!.headers.get("content-type")?.startsWith("image/png"),
      `Image ${number}: CDN serves image/png`,
    );
    uploaded.push({
      path: body.pathname,
      url: body.url,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
      githubSha: file.sha,
      contentType: cdn!.headers.get("content-type")!,
    });
    console.log(
      JSON.stringify({ verifiedImage: number, path: body.pathname, bytes: bytes.length }),
    );
    fs.writeFileSync(
      reportPath,
      JSON.stringify({ phase: "images verified", uploaded, checks }, null, 2),
    );
  }

  // Persist/read/reorder tests use a separate disposable DB, without exporting fixture prose.
  env.GITHUB_TOKEN = "";
  await mongoose.connect(env.MONGODB_URI, { dbName: database });
  connected = true;
  const paths = uploaded.map((item) => item.path);
  const created = await jsonRequest("/projects", "POST", {
    locale: "bn",
    title: "Gallery upload verification",
    slug: folder,
    status: "prototype",
    coverImage: paths[0],
    screenshots: paths,
    content: [{ id: "intro", type: "paragraph", data: { text: "Upload verification fixture" } }],
  });
  verify(created.status === 201, "Create project draft with two cover images");
  const id = created.data.id;
  let record = (await jsonRequest(`/content/projects/${id}?locale=bn`)).data;
  verify(
    JSON.stringify(record.screenshots) === JSON.stringify(paths) && record.coverImage === paths[0],
    "Reload preserves both images and first cover",
  );
  verify(
    (await jsonRequest(`/projects/${folder}?locale=bn`, "GET", undefined, "")).status === 404,
    "Image test project remains unpublished",
  );
  const published = await jsonRequest(`/content/projects/${id}/bn/publish`, "POST", {
    expectedRevision: record.expectedRevision,
    expectedSourceRevision: record.sourceRevision,
  });
  verify(published.status === 200, "Publish isolated fixture for public gallery projection test");
  const publicProject = (await jsonRequest(`/projects/${folder}?locale=bn`, "GET", undefined, ""))
    .data;
  verify(
    JSON.stringify(publicProject.screenshots) === JSON.stringify(paths),
    "Public project projection includes full gallery",
  );
  record = published.data;
  const reversed = [...paths].reverse();
  const changed = await jsonRequest(`/projects/${id}`, "PUT", {
    locale: "bn",
    expectedRevision: record.expectedRevision,
    coverImage: reversed[0],
    screenshots: reversed,
  });
  verify(
    changed.status === 200 &&
      changed.data.coverImage === reversed[0] &&
      JSON.stringify(changed.data.screenshots) === JSON.stringify(reversed),
    "Change primary cover and image order without losing paths",
  );
  const english = (await jsonRequest(`/content/projects/${id}?locale=en`)).data;
  verify(
    JSON.stringify(english.screenshots) === JSON.stringify(reversed),
    "Image gallery shared across content languages",
  );
  const removed = await jsonRequest(`/projects/${id}`, "PUT", {
    locale: "bn",
    expectedRevision: changed.data.expectedRevision,
    coverImage: paths[0],
    screenshots: [paths[0]],
  });
  verify(
    removed.status === 200 && removed.data.screenshots.length === 1,
    "Remove one project image without dropping remaining cover",
  );
  const invalid = await jsonRequest(`/projects/${id}`, "PUT", {
    locale: "bn",
    expectedRevision: removed.data.expectedRevision,
    screenshots: ["https://untrusted.example/image.png"],
  });
  verify(invalid.status === 400, "Gallery rejects absolute asset URLs in database");
  const cleared = await jsonRequest(`/projects/${id}`, "PUT", {
    locale: "bn",
    expectedRevision: removed.data.expectedRevision,
    coverImage: "",
    screenshots: [],
  });
  verify(
    cleared.status === 200 && !cleared.data.coverImage && !cleared.data.screenshots.length,
    "Clear all images without restoring a stale cover",
  );
  fs.writeFileSync(
    reportPath,
    JSON.stringify(
      {
        success: true,
        assertions: checks.length,
        database,
        repository: `${env.GITHUB_REPO_OWNER}/${env.GITHUB_REPO_NAME}`,
        branch: env.GITHUB_BRANCH,
        uploaded,
        checks,
        scope:
          "Real GitHub and CDN uploads through the actual upload router using fixture-only identity. Database publication checks use an isolated disposable DB, not production content.",
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({ success: true, assertions: checks.length, uploaded: uploaded.length }),
  );
} finally {
  env.GITHUB_TOKEN = token;
  if (connected) {
    assert.equal(mongoose.connection.name, database);
    assert.match(database, /^aam_gallery_test_\d+$/);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}
