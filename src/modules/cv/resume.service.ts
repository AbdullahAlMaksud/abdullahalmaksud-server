import mongoose, { Schema, type Model } from "mongoose";
import { createHash } from "node:crypto";
import { CvModel } from "./cv.service.js";
import { ContentError } from "../content/content.service.js";

interface ResumeStored {
  _id: string;
  version: number;
  active: boolean;
  cvId: string;
  cvRevision: number;
  cvName: string;
  publishedAt: Date;
  filename: string;
  pdf: Buffer;
  sha256: string;
}
const schema = new Schema<ResumeStored>(
  {
    _id: { type: String },
    version: Number,
    active: Boolean,
    cvId: String,
    cvRevision: Number,
    cvName: String,
    publishedAt: Date,
    filename: String,
    pdf: Buffer,
    sha256: String,
  },
  { collection: "cv_publication", versionKey: false },
);
export const ResumeModel: Model<ResumeStored> =
  mongoose.models.CvPublication || mongoose.model<ResumeStored>("CvPublication", schema);
const key = "public-resume";
export const MAX_RESUME_BYTES = 3 * 1024 * 1024;
const conflict = () =>
  new ContentError("The public CV selection changed. Reload before publishing.", 409);

export async function getResumeSelection() {
  const row = await ResumeModel.findById(key).select("-pdf -sha256").lean();
  if (!row) return { version: 0, active: false, cvId: null };
  const source = await CvModel.exists({ _id: row.cvId, archived: { $ne: true } });
  return {
    version: row.version,
    active: !!row.active && !!source,
    cvId: row.cvId,
    cvRevision: row.cvRevision,
    cvName: row.cvName,
    publishedAt: row.publishedAt,
  };
}
export async function publishResume(
  id: string,
  revision: number,
  expectedVersion: number,
  pdf: Buffer,
) {
  if (
    pdf.length < 100 ||
    pdf.length > MAX_RESUME_BYTES ||
    pdf.subarray(0, 5).toString() !== "%PDF-" ||
    !pdf.subarray(-1024).includes(Buffer.from("%%EOF"))
  )
    throw new ContentError("Choose a valid PDF under 3 MB.", 400);
  const cv = await CvModel.findOne({ _id: id, revision, archived: { $ne: true } }).lean();
  if (!cv)
    throw new ContentError("This CV changed or was archived. Reload before publishing.", 409);
  const ascii =
    String(cv.profile.fullName)
      .replace(/[^a-zA-Z0-9 -]/g, "")
      .trim() || "Resume";
  const values = {
    active: true,
    cvId: id,
    cvRevision: revision,
    cvName: cv.name,
    pdf,
    sha256: createHash("sha256").update(pdf).digest("hex"),
    filename: `${ascii}-${cv.focus}.pdf`,
    publishedAt: new Date(),
    version: expectedVersion + 1,
  };
  if (expectedVersion === 0) {
    try {
      await ResumeModel.create({ _id: key, ...values });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw conflict();
      throw error;
    }
  } else {
    const result = await ResumeModel.updateOne(
      { _id: key, version: expectedVersion },
      { $set: values },
    );
    if (!result.matchedCount) throw conflict();
  }
  return getResumeSelection();
}
export async function removePublicResume(expectedVersion: number) {
  if (expectedVersion === 0 && !(await ResumeModel.exists({ _id: key })))
    return getResumeSelection();
  const result = await ResumeModel.updateOne(
    { _id: key, version: expectedVersion },
    { $set: { active: false }, $inc: { version: 1 } },
  );
  if (!result.matchedCount) throw conflict();
  return getResumeSelection();
}
export async function deactivateResumeForCv(id: string) {
  await ResumeModel.updateOne(
    { _id: key, cvId: id, active: true },
    { $set: { active: false }, $inc: { version: 1 } },
  );
}
export async function getPublicResume() {
  // Hydration converts BSON Binary back to a Buffer before streaming PDF bytes.
  const row = await ResumeModel.findOne({ _id: key, active: true });
  if (!row || !(await CvModel.exists({ _id: row.cvId, archived: { $ne: true } }))) return null;
  return { pdf: Buffer.from(row.pdf), filename: row.filename as string };
}
