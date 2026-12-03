// Functional update 1.0: partners, media library, news unpublish/delete.
// Real migrations on PGlite, real routes; only Blob/GitHub/AI are synthetic.
import assert from "node:assert/strict";
import test from "node:test";
import request from "supertest";
import { newsWorkflowFixture } from "./helpers/news-workflow-fixture.mjs";
import { buildPartnerCatalogue } from "../src/content-routes.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl+X58AAAAASUVORK5CYII=",
  "base64"
);

async function fixture(t, overrides = {}) {
  const value = await newsWorkflowFixture();
  t.after(() => value.close());
  const app = Object.keys(overrides).length ? value.makeApp(overrides) : value.app;
  async function authenticated(role) {
    const cookie = `${value.config.cookieName}=synthetic-${role}`;
    const session = await request(app).get("/api/staff/session").set("Cookie", cookie);
    assert.equal(session.body.authenticated, true);
    const csrf = session.body.csrfToken;
    return {
      session: session.body,
      write(method, path, body = {}) {
        return request(app)[method](path).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(body);
      },
      upload(path, fields = {}, file = png, filename = "logo.png") {
        const operation = request(app).post(path).set("Cookie", cookie).set("X-CSRF-Token", csrf);
        for (const [key, entry] of Object.entries(fields)) operation.field(key, entry);
        return operation.attach("file", file, filename);
      },
      get(path) { return request(app).get(path).set("Cookie", cookie); }
    };
  }
  return { ...value, app, admin: await authenticated("reviewer"), member: await authenticated("writer") };
}

test("content management is server-side restricted to content managers", async (t) => {
  const { admin, member } = await fixture(t);
  assert.ok(admin.session.permissions.includes("content:manage"));
  assert.ok(!member.session.permissions.includes("content:manage"));
  for (const path of ["/api/staff/content/partners", "/api/staff/content/media", "/api/staff/content/targets"]) {
    assert.equal((await member.get(path)).status, 403, path);
    assert.equal((await admin.get(path)).status, 200, path);
  }
  assert.equal((await member.write("post", "/api/staff/content/partners", { name: "X", category: "sponsor" })).status, 403);
  assert.equal((await member.upload("/api/staff/content/media", { folder: "partner-logos" })).status, 403);
});

test("partners are created once, linked to several targets, unlinked without deletion and published", async (t) => {
  const { admin, state, engine } = await fixture(t);

  const invalid = await admin.write("post", "/api/staff/content/partners", {
    name: "Näidisrahastaja", category: "funder", websiteUrl: "http://example.org"
  });
  assert.equal(invalid.status, 422, JSON.stringify(invalid.body));

  const logo = await admin.upload("/api/staff/content/media", {
    folder: "partner-logos", altText: "Näidisrahastaja logo", credit: "", usageNotes: "Ametlik logo"
  });
  assert.equal(logo.status, 201, JSON.stringify(logo.body));
  assert.equal(logo.body.item.width, 1);
  assert.equal(logo.body.item.blobUrl, undefined, "private Blob URLs are never returned");
  assert.ok(state.blobs.size >= 1);

  const created = await admin.write("post", "/api/staff/content/partners", {
    name: "Näidisrahastaja", category: "funder", websiteUrl: "https://example.org/",
    logoMediaId: logo.body.item.id, logoSize: "featured", acknowledgement: "Kaasrahastatud näidisfondist"
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const partner = created.body.item;

  const duplicate = await admin.write("post", "/api/staff/content/partners", { name: " näidisrahastaja ", category: "sponsor" });
  assert.equal(duplicate.status, 409);

  const linked = await admin.write("put", `/api/staff/content/partners/${partner.id}/links`, {
    version: partner.version,
    links: [
      { targetType: "news", targetId: "ida-virumaa-noorte-tunnustusgala-toimub-taas", displayOrder: 1 },
      { targetType: "event", targetId: "tunnustusgala-2026", displayOrder: 2, logoSize: "standard" },
      { targetType: "project", targetId: "g01", displayOrder: 3 }
    ]
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  assert.deepEqual(linked.body.item.links.map((link) => `${link.targetType}:${link.targetId}`).sort(),
    ["event:tunnustusgala-2026", "news:ida-virumaa-noorte-tunnustusgala-toimub-taas", "project:G01"]);

  const stale = await admin.write("put", `/api/staff/content/partners/${partner.id}/links`, { version: partner.version, links: [] });
  assert.equal(stale.status, 409, "optimistic locking rejects stale writes");

  const badTarget = await admin.write("put", `/api/staff/content/partners/${partner.id}/links`, {
    version: linked.body.item.version, links: [{ targetType: "news", targetId: "../etc/passwd" }]
  });
  assert.equal(badTarget.status, 422);

  const unlinked = await admin.write("put", `/api/staff/content/partners/${partner.id}/links`, {
    version: linked.body.item.version,
    links: linked.body.item.links.filter((link) => link.targetType !== "project")
  });
  assert.equal(unlinked.status, 200);
  assert.equal(unlinked.body.item.links.length, 2);
  assert.equal((await admin.get(`/api/staff/content/partners/${partner.id}`)).status, 200, "partner still exists");

  const preview = JSON.parse((await admin.get("/api/staff/content/partners/preview")).text);
  assert.equal(preview.partners[partner.id].name, "Näidisrahastaja");
  assert.equal(preview.partners[partner.id].logo.src, `/api/staff/public/media/${logo.body.item.id}`);
  assert.deepEqual(Object.keys(preview.targets), ["event:tunnustusgala-2026", "news:ida-virumaa-noorte-tunnustusgala-toimub-taas"]);
  assert.equal(preview.targets["event:tunnustusgala-2026"][0].size, "standard");

  let listing = await admin.get("/api/staff/content/partners");
  assert.equal(listing.body.publication.pendingChanges, true);
  const published = await admin.write("post", "/api/staff/content/partners/publish");
  assert.equal(published.status, 200, JSON.stringify(published.body));
  listing = await admin.get("/api/staff/content/partners");
  assert.equal(listing.body.publication.pendingChanges, false);

  const archived = await admin.write("patch", `/api/staff/content/partners/${partner.id}`, {
    version: unlinked.body.item.version, status: "archived"
  });
  assert.equal(archived.status, 200, JSON.stringify(archived.body));
  const afterArchive = JSON.parse((await admin.get("/api/staff/content/partners/preview")).text);
  assert.deepEqual(afterArchive, { version: 1, partners: {}, targets: {} }, "archived partners are not public");

  const inUse = await admin.write("delete", `/api/staff/content/partners/${partner.id}`, { version: archived.body.item.version });
  assert.equal(inUse.status, 409, "partners with associations cannot be deleted");

  const actions = (await engine.query("SELECT action FROM audit_logs ORDER BY id")).rows.map((row) => row.action);
  for (const action of ["MEDIA_UPLOADED", "PARTNER_CREATED", "PARTNER_LINKS_UPDATED", "PARTNERS_PUBLISHED", "PARTNER_ARCHIVED"]) {
    assert.ok(actions.includes(action), action);
  }
});

test("media library serves images publicly, refuses other files and protects used assets", async (t) => {
  const { admin, app, state } = await fixture(t);

  const pdf = await admin.upload("/api/staff/content/media", { folder: "news" },
    Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF"), "dokument.pdf");
  assert.ok(pdf.status >= 400 && pdf.status < 500, "only images are accepted");

  const badFolder = await admin.upload("/api/staff/content/media", { folder: "finance" });
  assert.equal(badFolder.status, 422);

  const uploaded = await admin.upload("/api/staff/content/media", { folder: "tunnustusgala-2026", eventId: "tunnustusgala-2026", projectCode: "G01" });
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
  const media = uploaded.body.item;

  const publicResponse = await request(app).get(`/api/staff/public/media/${media.id}`);
  assert.equal(publicResponse.status, 200);
  assert.equal(publicResponse.headers["content-type"], "image/png");
  assert.deepEqual(Buffer.from(publicResponse.body), png);
  assert.equal((await request(app).get("/api/staff/public/media/00000000-0000-4000-8000-000000000000")).status, 404);

  const filtered = await admin.get("/api/staff/content/media?folder=tunnustusgala-2026&event=tunnustusgala-2026");
  assert.deepEqual(filtered.body.items.map((item) => item.id), [media.id]);
  assert.equal((await admin.get("/api/staff/content/media?folder=news")).body.items.length, 0);

  const updated = await admin.write("patch", `/api/staff/content/media/${media.id}`, { altText: "Gala lava", credit: "Foto: näidis" });
  assert.equal(updated.body.item.altText, "Gala lava");

  const partner = await admin.write("post", "/api/staff/content/partners", {
    name: "Logo kasutaja", category: "supporter", logoMediaId: media.id
  });
  const refused = await admin.write("delete", `/api/staff/content/media/${media.id}`);
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.body.references.partners.map((entry) => entry.id), [partner.body.item.id]);

  const replaced = await admin.upload(`/api/staff/content/media/${media.id}/replace`, {}, png, "uus.png");
  assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
  assert.equal(replaced.body.item.id, media.id, "replacement keeps the public URL");
  assert.equal(replaced.body.item.originalName, "uus.png");
  assert.equal(state.blobs.size, 1, "the previous Blob object is removed");

  await admin.write("patch", `/api/staff/content/partners/${partner.body.item.id}`, { version: partner.body.item.version, logoMediaId: "" });
  const deleted = await admin.write("delete", `/api/staff/content/media/${media.id}`);
  assert.equal(deleted.status, 204);
  assert.equal(state.blobs.size, 0);
  assert.equal((await request(app).get(`/api/staff/public/media/${media.id}`)).status, 404);
});

test("published news can be unpublished and only unpublished news can be deleted", async (t) => {
  const { admin, member, state, app } = await fixture(t);
  const created = await member.write("post", "/api/staff/submissions", {
    type: "news",
    data: {
      title: "Noorte töötuba", slug: "noorte-tootuba", content: ["Noored osalesid ühises töötoas."],
      pinned: true, eventId: "tunnustusgala-2026", projectCode: "g01",
      relatedIds: ["ida-virumaa-noorte-tunnustusgala-toimub-taas"],
      cta: { label: "Loe rohkem", url: "https://example.org/info" },
      seoTitle: "Töötuba", seoDescription: "Noorte töötoa kokkuvõte"
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.item.id;
  const submitted = await member.write("post", `/api/staff/submissions/${id}/submit`);
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  const article = state.publishedNews.find((item) => item.submissionId === id);
  assert.equal(article.pinned, true);
  assert.equal(article.projectCode, "G01");
  assert.equal(article.eventId, "tunnustusgala-2026");
  assert.deepEqual(article.cta, { label: "Loe rohkem", url: "https://example.org/info" });
  assert.equal(article.seoTitle, "Töötuba");

  const deletePublished = await member.write("delete", `/api/staff/submissions/${id}`);
  assert.equal(deletePublished.status, 409);

  const otherMember = await admin.get(`/api/staff/submissions/${id}`);
  assert.equal(otherMember.status, 200);

  const unpublished = await member.write("post", `/api/staff/submissions/${id}/unpublish`);
  assert.equal(unpublished.status, 200, JSON.stringify(unpublished.body));
  assert.equal(unpublished.body.item.status.toLowerCase(), "draft");
  assert.ok(!state.publishedNews.some((item) => item.submissionId === id), "removed from published-news.json");

  const again = await member.write("post", `/api/staff/submissions/${id}/unpublish`);
  assert.equal(again.status, 409);

  const deleted = await member.write("delete", `/api/staff/submissions/${id}`);
  assert.equal(deleted.status, 204);
  assert.equal((await member.get(`/api/staff/submissions/${id}`)).status, 404);
  assert.equal((await request(app).get("/api/staff/session")).status, 200);
});

test("news unpublish keeps the article published when GitHub fails, so it can be retried", async (t) => {
  const { member, state } = await fixture(t);
  const created = await member.write("post", "/api/staff/submissions", {
    type: "news", data: { title: "Teine uudis", slug: "teine-uudis", content: ["Sisu."] }
  });
  await member.write("post", `/api/staff/submissions/${created.body.item.id}/submit`);
  state.failPublish = true;
  const failed = await member.write("post", `/api/staff/submissions/${created.body.item.id}/unpublish`);
  assert.ok(failed.status >= 500, JSON.stringify(failed.body));
  const current = await member.get(`/api/staff/submissions/${created.body.item.id}`);
  assert.equal(current.body.item.status.toLowerCase(), "published");
  state.failPublish = false;
  const retried = await member.write("post", `/api/staff/submissions/${created.body.item.id}/unpublish`);
  assert.equal(retried.status, 200);
});

test("public partner catalogue is deterministic and contains only active partners", () => {
  const media = new Map([["m1", { id: "m1", width: 300, height: 100, altText: "A logo" }]]);
  const partners = [
    { id: "b", name: "B", status: "active", category: "sponsor", priority: 1, logoSize: "standard", logoBackground: "dark",
      logoMediaId: "m1", websiteUrl: "https://b.example/", links: [{ targetType: "event", targetId: "x", displayOrder: 5, logoSize: null }] },
    { id: "a", name: "A", status: "archived", category: "funder", priority: 0, logoSize: "featured", logoBackground: "light",
      logoMediaId: null, websiteUrl: "", links: [{ targetType: "event", targetId: "x", displayOrder: 1, logoSize: null }] }
  ];
  const first = buildPartnerCatalogue(partners, media);
  assert.equal(first, buildPartnerCatalogue([...partners].reverse(), media));
  const parsed = JSON.parse(first);
  assert.deepEqual(Object.keys(parsed.partners), ["b"]);
  assert.deepEqual(parsed.targets, { "event:x": [{ partnerId: "b", order: 5 }] });
  assert.equal(parsed.partners.b.logo.background, "dark");
});

test("site content: events, projects and article photos are set in the admin, validated, versioned and published", async (t) => {
  const SUMMARY = "ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt";
  const written = [];
  const siteContentPublisher = { async write(content) { written.push(content); return { commitSha: "site-commit" }; } };
  const { admin, member, engine } = await fixture(t, { siteContentPublisher });

  assert.equal((await member.get("/api/staff/content/site-content")).status, 403);
  assert.equal((await member.write("put", "/api/staff/content/site-content", { version: 0, value: {} })).status, 403);

  const cover = (await admin.upload("/api/staff/content/media", { folder: "tunnustusgala-2026", altText: "Gala laval" })).body.item;
  const photo = (await admin.upload("/api/staff/content/media", { folder: "tunnustusgala-2026", credit: "Foto: näidis" })).body.item;

  const initial = await admin.get("/api/staff/content/site-content");
  assert.equal(initial.status, 200);
  assert.equal(initial.body.settings.version, 0);
  assert.equal(initial.body.publication.pendingChanges, false, "nothing to publish before anything is saved");
  const summary = initial.body.defaults.articles.find((article) => article.id === SUMMARY);
  assert.equal(summary.published, false, "the gala summary is a draft in the code");
  assert.ok(initial.body.defaults.events.some((event) => event.id === "tunnustusgala-2026"));
  assert.ok(initial.body.defaults.projects.some((project) => project.slug === "tunnustusgala"));

  const put = (version, value) => admin.write("put", "/api/staff/content/site-content", { version, value });
  assert.equal((await put(0, { events: { "tunnustusgala-2026": { albumUrl: "http://photos.example.org/a" } } })).status, 422,
    "album links must use https");
  assert.equal((await put(0, { events: { "tundmatu-sundmus": { status: "completed" } } })).status, 422, "unknown events are refused");
  assert.equal((await put(0, { articles: { "tundmatu-artikkel": { publication: "published" } } })).status, 422);
  assert.equal((await put(0, { articles: { [SUMMARY]: { coverMediaId: "00000000-0000-4000-8000-000000000009" } } })).status, 422,
    "only existing media-library images can be used");
  assert.equal((await put(0, { events: {}, projects: {}, articles: {}, extra: {} })).status, 422);

  const value = {
    events: { "tunnustusgala-2026": { status: "", albumUrl: "https://photos.example.org/gala-2026" } },
    projects: { tunnustusgala: { status: "active", years: [2026, 2025, 2026] } },
    articles: { [SUMMARY]: { publication: "published", date: "2026-12-10", coverMediaId: cover.id, galleryMediaIds: [photo.id, cover.id] } }
  };
  const saved = await put(0, value);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.settings.version, 1);
  assert.equal((await put(0, value)).status, 409, "a stale version is refused");

  const preview = JSON.parse((await admin.get("/api/staff/content/site-content/preview")).text);
  assert.deepEqual(preview.events, { "tunnustusgala-2026": { albumUrl: "https://photos.example.org/gala-2026" } });
  assert.deepEqual(preview.projects, { tunnustusgala: { status: "active", years: [2025, 2026] } });
  const article = preview.articles[SUMMARY];
  assert.equal(article.published, true);
  assert.equal(article.date, "2026-12-10");
  assert.equal(article.cover.src, `/api/staff/public/media/${cover.id}`);
  assert.equal(article.cover.alt, "Gala laval");
  assert.deepEqual(article.gallery.map((entry) => entry.src), [`/api/staff/public/media/${photo.id}`, `/api/staff/public/media/${cover.id}`]);
  assert.equal(article.gallery[0].credit, "Foto: näidis");

  let state = await admin.get("/api/staff/content/site-content");
  assert.equal(state.body.publication.pendingChanges, true);
  const published = await admin.write("post", "/api/staff/content/site-content/publish");
  assert.equal(published.status, 200, JSON.stringify(published.body));
  assert.equal(written.length, 1);
  assert.deepEqual(JSON.parse(written[0]), preview, "the published file is exactly the preview");
  state = await admin.get("/api/staff/content/site-content");
  assert.equal(state.body.publication.pendingChanges, false);

  const refused = await admin.write("delete", `/api/staff/content/media/${photo.id}`);
  assert.equal(refused.status, 409, "photos used by an article cannot be deleted");
  assert.equal(refused.body.references.siteContent, true);

  const actions = (await engine.query("SELECT action FROM audit_logs ORDER BY id")).rows.map((row) => row.action);
  assert.ok(actions.includes("SITE_CONTENT_UPDATED"));
  assert.ok(actions.includes("SITE_CONTENT_PUBLISHED"));
});
