import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import PizZip from "pizzip";

import { ASICE_MIME, buildUnsignedAsice, inspectAsice, isAsiceBuffer } from "../src/asice.js";

const sha = (content) => createHash("sha256").update(content).digest("hex");
const files = [
  { name: "kuluaruanne_ka-1_ooaar_oie.pdf", content: Buffer.from("%PDF-1.3 report"), mimeType: "application/pdf" },
  { name: "ka-1_r01_kuludokument_tsekk.pdf", content: Buffer.from("%PDF-1.3 receipt"), mimeType: "application/pdf" },
];
const expected = { reportFile: files[0].name, files: files.map((file) => ({ name: file.name, sha256: sha(file.content) })) };

// Simulates what DigiDoc4 adds when signing: a XAdES file referencing each
// data file. Not a real signature; the module must never treat it as valid.
function fakeSign(container, referenced = files.map((file) => file.name), replace = {}) {
  const zip = new PizZip(container);
  for (const [name, content] of Object.entries(replace)) zip.file(name, content);
  zip.file("META-INF/signatures0.xml", `<asic:XAdESSignatures xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:Signature>${
    referenced.map((name) => `<ds:Reference Id="r" URI="${encodeURIComponent(name)}"/>`).join("")
  }<ds:Reference URI="#S0-SignedProperties"/></ds:Signature></asic:XAdESSignatures>`);
  // Rebuild with the mimetype entry first and stored, as DigiDoc4 does.
  const out = new PizZip();
  out.file("mimetype", ASICE_MIME, { compression: "STORE" });
  for (const entry of Object.values(zip.files)) {
    if (entry.name !== "mimetype" && !entry.dir) out.file(entry.name, entry.asNodeBuffer());
  }
  return out.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

test("an unsigned container is a well-formed ASiC-E package with a manifest", () => {
  const container = buildUnsignedAsice(files);
  assert.equal(isAsiceBuffer(container), true);
  const zip = new PizZip(container);
  assert.equal(Object.keys(zip.files)[0], "mimetype");
  assert.match(zip.file("META-INF/manifest.xml").asText(), /full-path="kuluaruanne_ka-1_ooaar_oie\.pdf" manifest:media-type="application\/pdf"/);
  const result = inspectAsice(container, expected);
  assert.equal(result.structureOk, false);
  assert.deepEqual(result.issues, [{ code: "NOT_SIGNED" }]);
  assert.throws(() => buildUnsignedAsice([{ ...files[0], name: "../x.pdf" }]), { code: "ASICE_FILE_NAME_INVALID" });
});

test("a signed container with the same files passes the structural check only", () => {
  const result = inspectAsice(fakeSign(buildUnsignedAsice(files)), expected);
  assert.deepEqual(result, { structureOk: true, issues: [], signatureCount: 1, files: files.map((file) => file.name) });
  assert.equal("valid" in result, false);
});

test("a replaced report, a changed or missing file and partial signature scope are reported", () => {
  const container = buildUnsignedAsice(files);
  const swapped = inspectAsice(fakeSign(container, undefined, { [files[0].name]: Buffer.from("%PDF-1.3 other report") }), expected);
  assert.deepEqual(swapped.issues, [{ code: "REPORT_CHANGED", file: files[0].name }]);

  const changed = inspectAsice(fakeSign(container, undefined, { [files[1].name]: Buffer.from("edited") }), expected);
  assert.deepEqual(changed.issues, [{ code: "FILE_CHANGED", file: files[1].name }]);

  const extra = inspectAsice(fakeSign(container, [...files.map((file) => file.name), "extra.pdf"], { "extra.pdf": Buffer.from("x") }), expected);
  assert.deepEqual(extra.issues, [{ code: "FILE_EXTRA", file: "extra.pdf" }]);

  const partial = inspectAsice(fakeSign(container, [files[0].name]), expected);
  assert.deepEqual(partial.issues, [{ code: "SIGNATURE_SCOPE_INCOMPLETE", file: "META-INF/signatures0.xml" }]);

  const missing = inspectAsice(fakeSign(buildUnsignedAsice([files[0]]), [files[0].name]), expected);
  assert.deepEqual(missing.issues, [{ code: "FILE_MISSING", file: files[1].name }]);
});

test("ordinary ZIP files and other formats are not containers", () => {
  const zip = new PizZip();
  zip.file("a.txt", "x");
  const plain = zip.generate({ type: "nodebuffer" });
  assert.equal(isAsiceBuffer(plain), false);
  assert.deepEqual(inspectAsice(plain, expected).issues, [{ code: "NOT_ASICE" }]);
  assert.deepEqual(inspectAsice(Buffer.from("%PDF-1.3"), expected).issues, [{ code: "NOT_ASICE" }]);
});
