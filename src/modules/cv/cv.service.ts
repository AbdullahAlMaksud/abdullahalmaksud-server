import mongoose, { Schema, type Model } from "mongoose";
import { randomUUID } from "node:crypto";
import { env } from "../../lib/env.js";
import { commitFileToGitHub, isGitHubConfigured } from "../../lib/github.js";
import { ContentError } from "../content/content.service.js";
import type { CvDocument } from "./cv.schema.js";

const schema = new Schema(
  {
    schemaVersion: { type: Number, default: 1 },
    name: { type: String, required: true },
    focus: { type: String, required: true },
    language: { type: String, default: "en" },
    profile: { type: Object, required: true },
    sections: { type: Array, default: [] },
    layout: { type: Object, required: true },
    revision: { type: Number, default: 1 },
    archived: { type: Boolean, default: false },
    sync: { type: Object, default: { status: "pending" } },
    syncLease: { type: Object },
  },
  { timestamps: true, collection: "cvs" },
);
export const CvModel: Model<any> = mongoose.models.Cv || mongoose.model("Cv", schema);
export const cvView = (record: any) => {
  const value = typeof record.toObject === "function" ? record.toObject() : record;
  const { _id, __v: _version, syncLease: _lease, ...data } = value;
  return { id: String(_id), ...data };
};
const cleanLine = (value: string) =>
  value.replace(/\r?\n/g, " ").replace(/[\\`*_{}[\]<>#|]/g, "\\$&");
const lines = (value: string) => value.split(/\r?\n/).map(cleanLine).join("\n");
export function cvToMarkdown(
  cv: CvDocument & { id?: string; revision?: number; archived?: boolean },
) {
  const metadata = {
    type: "cv",
    schemaVersion: 1,
    id: cv.id,
    name: cv.name,
    focus: cv.focus,
    language: cv.language,
    revision: cv.revision,
    archived: !!cv.archived,
    layout: cv.layout,
    photoPath: cv.profile.photoPath,
    sectionOrder: cv.sections.map((section) => ({
      id: section.id,
      type: section.type,
      visible: section.visible,
      startOnNewPage: !!section.startOnNewPage,
    })),
  };
  const frontmatter = Object.entries(metadata)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join("\n");
  const profile = cv.profile;
  const body = [
    profile.headerNote && cleanLine(profile.headerNote),
    `# ${cleanLine(profile.fullName)}`,
    profile.headline && cleanLine(profile.headline),
    [profile.email, profile.phone, profile.location, profile.website]
      .filter(Boolean)
      .map(cleanLine)
      .join(" | "),
    ...profile.links.map((link) => `${cleanLine(link.label)}: ${link.url}`),
  ].filter(Boolean);
  if (profile.photoPath) body.push(`Photo: ${profile.photoPath}`);
  for (const section of cv.sections) {
    body.push(`## ${cleanLine(section.title)}`);
    if (section.startOnNewPage) body.push("<!-- Start on a new PDF page. -->");
    if (!section.visible) body.push("<!-- Hidden in PDF; retained in source. -->");
    for (const entry of section.entries) {
      if (entry.title) body.push(`### ${cleanLine(entry.title)}`);
      const details = [
        entry.organization,
        entry.location,
        [entry.startDate, entry.endDate].filter(Boolean).join(" - "),
      ].filter(Boolean);
      if (details.length) body.push(details.map(cleanLine).join(" | "));
      if (entry.url) body.push(entry.url);
      if (entry.description) body.push(lines(entry.description));
      if (entry.bullets.length)
        body.push(
          entry.bullets
            .filter(Boolean)
            .map((bullet) => `- ${cleanLine(bullet)}`)
            .join("\n"),
        );
    }
  }
  return `---\n${frontmatter}\n---\n\n${body.join("\n\n")}\n`;
}
export async function saveCv(
  id: string | undefined,
  document: CvDocument,
  expectedRevision?: number,
) {
  if (!id)
    return cvView(
      await CvModel.create({ ...document, revision: 1, sync: { status: "pending", revision: 1 } }),
    );
  const saved = await CvModel.findOneAndUpdate(
    { _id: id, revision: expectedRevision },
    {
      $set: { ...document, sync: { status: "pending", revision: (expectedRevision || 0) + 1 } },
      $inc: { revision: 1 },
    },
    { returnDocument: "after", runValidators: true },
  ).lean();
  if (!saved) {
    if (!(await CvModel.exists({ _id: id }))) throw new ContentError("CV not found", 404);
    throw new ContentError("This CV changed in another tab. Reload before saving.", 409);
  }
  return cvView(saved);
}
export async function syncCv(id: string) {
  const lease = randomUUID();
  const record: any = await CvModel.findOneAndUpdate(
    {
      _id: id,
      $or: [{ syncLease: { $exists: false } }, { "syncLease.expiresAt": { $lt: Date.now() } }],
    },
    { $set: { syncLease: { key: lease, expiresAt: Date.now() + 60000 } } },
    { returnDocument: "after", timestamps: false },
  ).lean();
  if (!record) {
    const current = await CvModel.findById(id).lean();
    if (!current) throw new ContentError("CV not found", 404);
    return cvView(current);
  }
  const revision = record.revision;
  const path = `cv/${id}/cv.md`;
  try {
    if (!isGitHubConfigured()) throw new Error("GitHub export is not configured");
    if (env.CONTENT_REPO_NAME.toLowerCase() === env.GITHUB_REPO_NAME.toLowerCase())
      throw new Error("CV exports require a separate private content repository");
    const repository = await fetch(
      `https://api.github.com/repos/${env.GITHUB_REPO_OWNER}/${env.CONTENT_REPO_NAME}`,
      {
        headers: {
          Authorization: `Bearer ${env.GITHUB_TOKEN}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "PortfolioCvExport",
        },
        signal: AbortSignal.timeout(7000),
      },
    );
    if (!repository.ok || !((await repository.json()) as { private?: boolean }).private)
      throw new Error("CV export requires a verified private GitHub repository");
    await commitFileToGitHub({
      repository: { name: env.CONTENT_REPO_NAME, branch: env.CONTENT_REPO_BRANCH },
      path,
      content: cvToMarkdown(cvView(record)),
      message: `docs(cv): export ${id} revision ${revision}`,
    });
    await CvModel.updateOne(
      { _id: id, revision, "syncLease.key": lease },
      {
        $set: {
          sync: {
            status: "synced",
            revision,
            path,
            repository: env.CONTENT_REPO_NAME,
            syncedAt: new Date().toISOString(),
          },
        },
      },
      { timestamps: false },
    );
  } catch (error) {
    await CvModel.updateOne(
      { _id: id, revision, "syncLease.key": lease },
      {
        $set: {
          sync: {
            status: "failed",
            revision,
            message:
              error instanceof Error
                ? error.message.replace(/https?:\/\/\S+/g, "[remote]")
                : "CV export failed",
          },
        },
      },
      { timestamps: false },
    );
  } finally {
    await CvModel.updateOne(
      { _id: id, "syncLease.key": lease },
      { $unset: { syncLease: 1 } },
      { timestamps: false },
    );
  }
  return cvView(await CvModel.findById(id).lean());
}
