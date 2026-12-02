import assert from "node:assert/strict";
import fs from "node:fs";
import dns from "node:dns";
import mongoose from "mongoose";
import { Hono } from "hono";
import { loadRuntimeEnv } from "./runtime-env.js";
const database = `aam_cv_test_${Date.now()}`;
loadRuntimeEnv({
  MONGODB_DB_NAME: database,
  GITHUB_TOKEN: "fixture-token",
  CONTENT_REPO_NAME: "private-cv-fixture",
});
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { cvRoutes } = await import("../src/modules/cv/cv.routes.js");
const { env } = await import("../src/lib/env.js");
const app = new Hono<any>();
// Test-only identity; never used by the real server.
app.use("*", async (c, next) => {
  const role = c.req.header("x-fixture-role");
  if (role) {
    c.set("user", { id: "cv-fixture", role });
    c.set("session", { id: "cv-fixture" });
  }
  await next();
});
app.route("/api/v1", cvRoutes);
app.get("/api/v1/public-sibling", (c) => c.json({ public: true }));
const checks: string[] = [];
const verify = (value: unknown, label: string) => {
  assert.ok(value, label);
  checks.push(label);
};
async function request(path: string, method = "GET", body?: unknown, role = "admin") {
  const response = await app.request(`http://fixture/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(role ? { "x-fixture-role": role } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const type = response.headers.get("content-type") || "";
  return {
    status: response.status,
    cache: response.headers.get("cache-control"),
    ...(type.includes("json") ? ((await response.json()) as any) : { text: await response.text() }),
  };
}
const entry = {
  id: "entry-a",
  title: "Verification role",
  organization: "Fixture organization",
  location: "",
  startDate: "2025",
  endDate: "Present",
  url: "https://example.test/work",
  description: "Private verification text",
  bullets: ["First exact achievement", "Second achievement"],
};
const document = {
  name: "IT verification",
  focus: "it",
  language: "en",
  profile: {
    fullName: "CV Verification",
    headerNote: "Curriculum vitae of",
    headline: "Verification specialist",
    email: "fixture@example.test",
    phone: "",
    location: "",
    website: "https://example.test",
    photoPath: "",
    links: [{ label: "Work", url: "https://example.test/work" }],
  },
  sections: [
    {
      id: "experience",
      type: "experience",
      title: "Experience",
      visible: true,
      startOnNewPage: true,
      entries: [entry],
    },
    {
      id: "hidden",
      type: "custom",
      title: "Hidden section",
      visible: false,
      entries: [{ ...entry, id: "hidden-entry", description: "Retained hidden source" }],
    },
  ],
  layout: { theme: "classic", pageSize: "A4", showPhoto: false, showPageNumbers: false },
};
const fetchOriginal = globalThis.fetch;
let privateRepo = true;
let githubFails = false;
const commits: string[] = [];
let holdCommit: Promise<void> | null = null;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (!url.startsWith("https://api.github.com/")) return fetchOriginal(input, init);
  if (githubFails) return new Response("upstream unavailable", { status: 503 });
  if (!url.includes("/contents/")) return Response.json({ private: privateRepo });
  if (init?.method !== "PUT") return new Response("missing", { status: 404 });
  const body = JSON.parse(String(init.body));
  commits.push(Buffer.from(body.content, "base64").toString("utf8"));
  if (holdCommit) await holdCommit;
  return Response.json({ content: { sha: "fixture-sha" } });
};
await mongoose.connect(env.MONGODB_URI, { dbName: database });
try {
  verify(
    (await request("/public-sibling", "GET", undefined, "")).status === 200,
    "CV authentication does not guard sibling public modules",
  );
  const anonymous = await request("/cvs", "GET", undefined, "");
  verify(
    anonymous.status === 401 && anonymous.cache?.includes("no-store"),
    "CV list is private and never anonymously cached",
  );
  verify(
    (await request("/cvs", "POST", document, "viewer")).status === 403,
    "Non-admin cannot create CVs",
  );
  verify((await request("/cvs/not-an-id")).status === 404, "Invalid CV ID returns a safe 404");
  const created = await request("/cvs", "POST", document);
  verify(
    created.status === 201 && created.data.revision === 1,
    "Create structured manual CV with ordered sections",
  );
  let current = created.data;
  verify(
    current.layout.theme === "classic" &&
      current.profile.headerNote === "Curriculum vitae of" &&
      current.sections[0].startOnNewPage === true,
    "Classic template, editable header note and manual page break persist",
  );
  const id = current.id;
  verify(
    !("syncLease" in current) && !current.archived && current.sync.status === "pending",
    "API excludes internal lease and returns pending export state",
  );
  verify(
    (await request(`/cvs/${id}`, "GET", undefined, "")).status === 401,
    "Direct CV detail cannot leak to anonymous visitors",
  );
  verify(
    (await request(`/cvs/${id}/markdown`, "GET", undefined, "")).status === 401,
    "Markdown download is admin-only",
  );
  const firstSync = await request(`/cvs/${id}/sync`, "POST", {});
  verify(
    firstSync.data.sync.status === "synced" && commits.length === 1,
    "CV Markdown exports to verified private repository",
  );
  verify(
    commits[0]!.includes("Private verification text") &&
      commits[0]!.includes("Retained hidden source") &&
      commits[0]!.includes('"showPhoto":false'),
    "Markdown retains manual text, hidden source and layout settings",
  );
  const markdown = await request(`/cvs/${id}/markdown`);
  verify(
    markdown.text.includes("# CV Verification") &&
      markdown.text.includes("First exact achievement"),
    "Downloaded Markdown includes profile and highlights",
  );
  const updated = await request(`/cvs/${id}`, "PUT", {
    ...document,
    name: "Design verification",
    focus: "design",
    sections: [document.sections[1], document.sections[0]],
    expectedRevision: current.revision,
  });
  verify(
    updated.status === 200 &&
      updated.data.revision === 2 &&
      updated.data.sections[0].id === "hidden",
    "Save edits and section reorder with optimistic revision",
  );
  verify(
    (await request(`/cvs/${id}`, "PUT", { ...document, expectedRevision: 1 })).status === 409,
    "Stale editor cannot overwrite a newer CV",
  );
  current = updated.data;
  const copied = await request(`/cvs/${id}/duplicate`, "POST", {
    name: "Writing verification",
    focus: "writing",
  });
  verify(
    copied.status === 201 &&
      copied.data.id !== id &&
      copied.data.focus === "writing" &&
      copied.data.sections[0].id === "hidden",
    "Duplicate saved CV as independent role version",
  );
  const archived = await request(`/cvs/${id}/archive`, "POST", {
    expectedRevision: current.revision,
  });
  verify(
    archived.data.archived && !(await request("/cvs")).data.some((item: any) => item.id === id),
    "Archive is recoverable and hidden from active list",
  );
  verify(
    (await request("/cvs?archived=true")).data.some((item: any) => item.id === id),
    "Archived CV remains available to administrator",
  );
  current = (
    await request(`/cvs/${id}/restore`, "POST", { expectedRevision: archived.data.revision })
  ).data;
  verify(!current.archived, "Restore archived CV without losing data");
  privateRepo = false;
  const beforePublic = commits.length;
  const blocked = await request(`/cvs/${id}/sync`, "POST", {});
  verify(
    blocked.data.sync.status === "failed" && commits.length === beforePublic,
    "Public GitHub repository is refused before any CV upload",
  );
  verify(
    (await request(`/cvs/${id}`)).data.sections.length === 2,
    "GitHub failure never discards database content",
  );
  privateRepo = true;
  githubFails = true;
  verify(
    (await request(`/cvs/${id}/sync`, "POST", {})).data.sync.status === "failed",
    "GitHub outage remains a visible retryable export failure",
  );
  githubFails = false;
  verify(
    (await request(`/cvs/${id}/sync`, "POST", {})).data.sync.status === "synced",
    "Retry repairs export after GitHub recovers",
  );
  let release = () => {};
  holdCommit = new Promise<void>((resolve) => {
    release = resolve;
  });
  const raceSync = request(`/cvs/${id}/sync`, "POST", {});
  const countBefore = commits.length;
  while (commits.length === countBefore) await new Promise((resolve) => setTimeout(resolve, 10));
  const pendingLease = await request(`/cvs/${id}/sync`, "POST", {});
  verify(pendingLease.status === 200, "Second sync request respects persisted export lease");
  const newer = await request(`/cvs/${id}`, "PUT", {
    ...document,
    name: "Newest manual CV",
    expectedRevision: current.revision,
  });
  release();
  holdCommit = null;
  const raceResult = await raceSync;
  verify(
    raceResult.data.revision === newer.data.revision && raceResult.data.sync.status === "pending",
    "Old in-flight export cannot mark a newer revision synced",
  );
  verify(
    (await request(`/cvs/${id}/sync`, "POST", {})).data.sync.status === "synced" &&
      commits.at(-1)!.includes("Newest manual CV"),
    "Latest revision exports correctly after concurrent save",
  );
  verify(
    (
      await request("/cvs", "POST", {
        ...document,
        profile: { ...document.profile, website: "javascript:alert(1)" },
      })
    ).status === 400,
    "Reject executable links in CV fields",
  );
  verify(
    (
      await request("/cvs", "POST", {
        ...document,
        profile: { ...document.profile, photoPath: "https://example.test/photo.png" },
      })
    ).status === 400,
    "Store relative photo paths only",
  );
  verify(
    (
      await request("/cvs", "POST", {
        ...document,
        layout: { ...document.layout, showPhoto: true },
      })
    ).status === 400,
    "Photo-enabled CV requires a selected photo",
  );
  verify(
    (
      await request("/cvs", "POST", {
        ...document,
        sections: [document.sections[0], document.sections[0]],
      })
    ).status === 400,
    "Reject duplicate section IDs",
  );
  verify(
    (await request(`/cvs/${id}`)).data.name === "Newest manual CV",
    "Reload returns latest manual CV after all failure checks",
  );
  const report = { success: true, assertions: checks.length, database, checks };
  fs.writeFileSync(
    "../.bilingual-work/cv-workflow-verification.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report));
} finally {
  globalThis.fetch = fetchOriginal;
  assert.equal(mongoose.connection.name, database);
  assert.match(database, /^aam_cv_test_\d+$/);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
