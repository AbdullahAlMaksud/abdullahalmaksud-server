import assert from "node:assert/strict";
import fs from "node:fs";
import dns from "node:dns";
import mongoose from "mongoose";
import { Hono } from "hono";
import { loadRuntimeEnv } from "./runtime-env.js";
const database = `aam_resume_test_${Date.now()}`;
loadRuntimeEnv({ MONGODB_DB_NAME: database, GITHUB_TOKEN: "fixture-token" });
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { cvRoutes } = await import("../src/modules/cv/cv.routes.js");
const app = new Hono<any>();
app.use("*", async (c, next) => {
  const role = c.req.header("x-fixture-role");
  if (role) {
    c.set("user", { id: "fixture", role });
    c.set("session", { id: "fixture" });
  }
  await next();
});
app.route("/api/v1", cvRoutes);
const checks: string[] = [];
const verify = (ok: unknown, label: string) => {
  assert.ok(ok, label);
  checks.push(label);
};
const call = (path: string, method = "GET", body?: unknown, role = "admin") =>
  app.request(`http://fixture/api/v1${path}`, {
    method,
    headers: {
      ...(role ? { "x-fixture-role": role } : {}),
      ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
  });
const json = async (path: string, method = "GET", body?: unknown, role = "admin") => {
  const r = await call(path, method, body, role);
  return { status: r.status, ...((await r.json()) as any) };
};
function pdf(text: string) {
  const stream = `BT /F1 18 Tf 50 750 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const start = Buffer.byteLength(out);
  out += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(out);
}
const pdfA = pdf("Public resume fixture A"),
  pdfB = pdf("Public resume fixture B");
const form = (
  revision: number,
  version: number,
  bytes: Buffer = pdfA,
  type = "application/pdf",
) => {
  const data = new FormData();
  data.append("expectedRevision", String(revision));
  data.append("expectedVersion", String(version));
  data.append("pdf", new Blob([new Uint8Array(bytes)], { type }), "resume.pdf");
  return data;
};
const base = {
  name: "Private version A",
  focus: "it",
  profile: { fullName: "Resume Fixture", email: "private-contact@example.test" },
  sections: [
    {
      id: "private",
      type: "custom",
      title: "Private source",
      visible: false,
      entries: [{ id: "e", description: "Never expose source JSON" }],
    },
  ],
};
const originalFetch = globalThis.fetch;
await mongoose.connect(env.MONGODB_URI, { dbName: database });
try {
  verify(
    (await json("/resume/status", "GET", undefined, "")).available === false,
    "No CV is public by default",
  );
  verify(
    (await call("/resume.pdf", "GET", undefined, "")).status === 404,
    "Missing public PDF returns 404",
  );
  verify(
    (await call("/cvs/publication", "GET", undefined, "")).status === 401,
    "Public selection metadata is admin-only",
  );
  verify(
    (await call("/cvs/not-an-id/publication", "POST", form(1, 0), "")).status === 401,
    "Anonymous publishing is denied",
  );
  verify(
    (await call("/cvs/not-an-id/publication", "POST", form(1, 0), "viewer")).status === 403,
    "Non-admin publishing is denied",
  );
  const a = (await json("/cvs", "POST", base)).data;
  const b = (await json("/cvs", "POST", { ...base, name: "Private version B", focus: "writing" }))
    .data;
  let selection = (await json(`/cvs/${a.id}/publication`, "POST", form(1, 0))).data;
  verify(
    selection.active &&
      selection.cvId === a.id &&
      selection.cvRevision === 1 &&
      selection.version === 1,
    "Admin explicitly selects one saved CV revision",
  );
  const download = await call("/resume.pdf", "GET", undefined, "");
  verify(
    download.status === 200 &&
      download.headers.get("content-type") === "application/pdf" &&
      download.headers.get("content-disposition")?.includes("attachment") &&
      download.headers.get("cache-control") === "no-store",
    "Public download has PDF attachment and no-store headers",
  );
  verify(
    Buffer.from(await download.arrayBuffer()).equals(pdfA),
    "Visitor receives exactly the selected PDF bytes",
  );
  const availability = await json("/resume/status", "GET", undefined, "");
  verify(
    availability.available === true &&
      Object.keys(availability).sort().join(",") === "available,status",
    "Availability exposes no CV IDs, private names, contacts or source content",
  );
  verify(
    (await call(`/cvs/${b.id}`, "GET", undefined, "")).status === 401 &&
      (await call(`/cvs/${a.id}/markdown`, "GET", undefined, "")).status === 401,
    "Other versions and all source Markdown stay private",
  );
  const changed = (
    await json(`/cvs/${a.id}`, "PUT", {
      ...base,
      name: "Edited private draft",
      expectedRevision: 1,
    })
  ).data;
  verify(
    Buffer.from(await (await call("/resume.pdf", "GET", undefined, "")).arrayBuffer()).equals(pdfA),
    "Saving a draft does not change the reviewed public snapshot",
  );
  verify(
    (await call(`/cvs/${a.id}/publication`, "POST", form(1, selection.version))).status === 409,
    "Stale source revision cannot publish a mismatched PDF",
  );
  selection = (
    await json(`/cvs/${a.id}/publication`, "POST", form(changed.revision, selection.version, pdfB))
  ).data;
  verify(
    selection.cvRevision === 2 &&
      Buffer.from(await (await call("/resume.pdf", "GET", undefined, "")).arrayBuffer()).equals(
        pdfB,
      ),
    "Explicit update replaces the public PDF with the reviewed revision",
  );
  verify(
    (await call(`/cvs/${b.id}/publication`, "POST", form(1, 1))).status === 409,
    "Stale selection cannot overwrite another publication",
  );
  verify(
    (
      await call(
        `/cvs/${b.id}/publication`,
        "POST",
        form(1, selection.version, Buffer.from("%PDF-invalid")),
      )
    ).status === 400,
    "Reject malformed PDF uploads",
  );
  verify(
    (await call(`/cvs/${b.id}/publication`, "POST", form(1, selection.version, pdfA, "text/html")))
      .status === 400,
    "Reject non-PDF MIME types",
  );
  verify(
    (
      await call(
        `/cvs/${b.id}/publication`,
        "POST",
        form(1, selection.version, Buffer.alloc(3 * 1024 * 1024 + 1)),
      )
    ).status === 400,
    "Reject oversized PDF uploads",
  );
  const racing = await Promise.all([
    json(`/cvs/${a.id}/publication`, "POST", form(2, selection.version, pdfB)),
    json(`/cvs/${b.id}/publication`, "POST", form(1, selection.version, pdfA)),
  ]);
  verify(
    racing
      .map((r) => r.status)
      .sort()
      .join(",") === "200,409",
    "Concurrent publication has one winner and a safe conflict",
  );
  selection = racing.find((r) => r.status === 200)!.data;
  verify(
    (await json("/cvs/publication")).data.version === selection.version,
    "Reload returns the current public selection",
  );
  const winner = selection.cvId === a.id ? a : b;
  const winnerRevision = winner.id === a.id ? 2 : 1;
  const archived = (
    await json(`/cvs/${winner.id}/archive`, "POST", { expectedRevision: winnerRevision })
  ).data;
  verify(
    (await call("/resume.pdf", "GET", undefined, "")).status === 404 &&
      !(await json("/resume/status", "GET", undefined, "")).available,
    "Archiving the selected CV withdraws its public download",
  );
  await json(`/cvs/${winner.id}/restore`, "POST", { expectedRevision: archived.revision });
  verify(
    !(await json("/resume/status", "GET", undefined, "")).available,
    "Restoring a CV never republishes it automatically",
  );
  selection = (await json("/cvs/publication")).data;
  const selectedRow = (await json(`/cvs/${b.id}`)).data;
  selection = (
    await json(`/cvs/${b.id}/publication`, "POST", form(selectedRow.revision, selection.version))
  ).data;
  process.env.NEXT_PUBLIC_API_URL = "https://resume-api.fixture";
  const { GET } = await import("../../AbdullahAlMaksudWeb/src/app/resume.pdf/route.ts");
  globalThis.fetch = async (input, init) =>
    String(input) === "https://resume-api.fixture/api/v1/resume.pdf"
      ? call("/resume.pdf", "GET", undefined, "")
      : originalFetch(input, init);
  const proxy = await GET();
  verify(
    proxy.status === 200 && Buffer.from(await proxy.arrayBuffer()).equals(pdfA),
    "Website Resume route streams the selected PDF without alteration",
  );
  await json("/cvs/publication", "DELETE", { expectedVersion: selection.version });
  verify(
    (await GET()).status === 404 && !(await json("/resume/status", "GET", undefined, "")).available,
    "Removing public selection withdraws API and website PDF",
  );
  globalThis.fetch = async () => {
    throw new Error("fixture outage");
  };
  const outage = await GET();
  verify(
    outage.status === 503 && outage.headers.get("cache-control") === "no-store",
    "Website fails safely without falling back to an old private or static CV",
  );
  const report = { success: true, assertions: checks.length, checks };
  fs.writeFileSync(
    "../.bilingual-work/public-resume-verification.json",
    JSON.stringify(report, null, 2),
  );
  fs.writeFileSync("../.bilingual-work/public-resume-fixture.pdf", pdfA);
  console.log(JSON.stringify(report));
} finally {
  globalThis.fetch = originalFetch;
  assert.equal(mongoose.connection.name, database);
  assert.match(database, /^aam_resume_test_\d+$/);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
