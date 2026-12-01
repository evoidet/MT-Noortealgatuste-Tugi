import { createHash } from "node:crypto";
import PizZip from "pizzip";

// ASiC-E (BDOC/DigiDoc4) container packaging and STRUCTURAL inspection only.
//
// This module never verifies signatures cryptographically and never says a
// signature is valid. Certificate, OCSP/timestamp and XAdES validation needs a
// dedicated validator (e.g. RIA SiVa) and is tracked as a separate task.

export const ASICE_MIME = "application/vnd.etsi.asic-e+zip";
const MAX_ENTRIES = 200;
const MAX_TOTAL_BYTES = 80 * 1024 * 1024;

/** True when the bytes start with an ASiC-E "mimetype" entry (ETSI EN 319 162). */
export function isAsiceBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 30 + 8 + ASICE_MIME.length) return false;
  if (buffer.readUInt32LE(0) !== 0x04034b50) return false;
  const method = buffer.readUInt16LE(8);
  const nameLength = buffer.readUInt16LE(26);
  const extraLength = buffer.readUInt16LE(28);
  if (method !== 0 || nameLength !== 8) return false;
  if (buffer.subarray(30, 38).toString("latin1") !== "mimetype") return false;
  const start = 30 + nameLength + extraLength;
  return buffer.subarray(start, start + ASICE_MIME.length).toString("latin1") === ASICE_MIME;
}

const sha256 = (content) => createHash("sha256").update(content).digest("hex");

function xmlEscape(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Unsigned container for DigiDoc4: the user opens it, signs and saves.
 * @param {Array<{ name: string, content: Buffer, mimeType: string }>} files
 */
export function buildUnsignedAsice(files) {
  const names = new Set();
  for (const file of files) {
    if (!/^[A-Za-z0-9._-]{1,200}$/.test(file.name) || names.has(file.name)) {
      throw Object.assign(new Error("Container file names must be unique and safe."), { code: "ASICE_FILE_NAME_INVALID" });
    }
    names.add(file.name);
  }
  const zip = new PizZip();
  // The mimetype entry must be first and stored without compression.
  zip.file("mimetype", ASICE_MIME, { compression: "STORE" });
  const manifest = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>',
    '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">',
    `  <manifest:file-entry manifest:full-path="/" manifest:media-type="${ASICE_MIME}"/>`,
    ...files.map((file) =>
      `  <manifest:file-entry manifest:full-path="${xmlEscape(file.name)}" manifest:media-type="${xmlEscape(file.mimeType)}"/>`),
    "</manifest:manifest>",
    "",
  ].join("\n");
  zip.file("META-INF/manifest.xml", manifest);
  for (const file of files) zip.file(file.name, file.content);
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE", mimeType: ASICE_MIME });
}

/**
 * Structural check of an uploaded container against the expected files.
 * Result codes (never a validity verdict):
 *   NOT_ASICE, TOO_LARGE, NOT_SIGNED, FILE_MISSING, FILE_EXTRA, FILE_CHANGED,
 *   REPORT_CHANGED, SIGNATURE_SCOPE_INCOMPLETE
 * @param {Buffer} buffer
 * @param {{ reportFile: string, files: Array<{ name: string, sha256: string }> }} expected
 */
export function inspectAsice(buffer, expected) {
  const issues = [];
  if (!isAsiceBuffer(buffer)) return { structureOk: false, issues: [{ code: "NOT_ASICE" }], signatureCount: 0, files: [] };
  let zip;
  try {
    zip = new PizZip(buffer, { checkCRC32: true });
  } catch {
    return { structureOk: false, issues: [{ code: "NOT_ASICE" }], signatureCount: 0, files: [] };
  }
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  const declaredSize = entries.reduce((sum, entry) => sum + Number(/** @type {any} */ (entry)._data?.uncompressedSize || 0), 0);
  if (entries.length > MAX_ENTRIES || declaredSize > MAX_TOTAL_BYTES) {
    return { structureOk: false, issues: [{ code: "TOO_LARGE" }], signatureCount: 0, files: [] };
  }
  const signatureEntries = entries.filter((entry) => /^META-INF\/[^/]*signatures[^/]*\.xml$/i.test(entry.name));
  const dataEntries = entries.filter((entry) => entry.name !== "mimetype" && !entry.name.startsWith("META-INF/"));
  if (!signatureEntries.length) issues.push({ code: "NOT_SIGNED" });

  const actual = new Map(dataEntries.map((entry) => [entry.name, sha256(entry.asNodeBuffer())]));
  for (const file of expected.files) {
    if (!actual.has(file.name)) {
      issues.push({ code: "FILE_MISSING", file: file.name });
    } else if (actual.get(file.name) !== file.sha256) {
      issues.push({ code: file.name === expected.reportFile ? "REPORT_CHANGED" : "FILE_CHANGED", file: file.name });
    }
  }
  const expectedNames = new Set(expected.files.map((file) => file.name));
  for (const name of actual.keys()) if (!expectedNames.has(name)) issues.push({ code: "FILE_EXTRA", file: name });

  // Every signature must reference every data file (XAdES ds:Reference URI).
  // This only checks that the references exist, not that they verify.
  for (const entry of signatureEntries) {
    const xml = entry.asText();
    const referenced = new Set([...xml.matchAll(/<(?:\w+:)?Reference\b[^>]*\bURI="([^"#][^"]*)"/g)]
      .map((match) => { try { return decodeURIComponent(match[1]); } catch { return match[1]; } }));
    if ([...actual.keys()].some((name) => !referenced.has(name))) {
      issues.push({ code: "SIGNATURE_SCOPE_INCOMPLETE", file: entry.name });
    }
  }
  return {
    structureOk: issues.length === 0,
    issues,
    signatureCount: signatureEntries.length,
    files: [...actual.keys()],
  };
}
