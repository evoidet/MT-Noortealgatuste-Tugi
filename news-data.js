/* =========================================================
   NEWS-DATA.JS — SHARED NEWS DATA

   This file stores language-neutral publishing data only.
   Titles, dates, descriptions, image text and article content live in
   translations.js under news.items.<article-id>.

   Categories:
   achievements  = achievements
   events        = events
   initiatives   = youth initiatives
   opportunities = opportunities

   Image rules:
   - `image` is a landscape news cover between 3:2 and 8:5
     (minimum size: 1200 x 750).
   - `imageFit: "contain"` is reserved for intentional portrait posters.
   - `originalImage` may keep any aspect ratio and is shown inside the article.

   Optional article fields (functional update 1.0):
   - `pinned`        keeps the article at the top of the list;
   - `featured`      shows the article as the large highlight card;
   - `publishAt`     ISO date-time; the article stays hidden until then;
   - `eventId`       links the article to an event in site-content.js, whose
                     lifecycle status hides outdated registration buttons;
   - `projectCode`   links the article to a project (G01, L01, ...);
   - `relatedIds`    explicit related article IDs;
   - `galleryFolder` folder under assets/news whose photos the build
                     publishes as the article gallery (news-galleries.json);
   - `cta`           { label, url } primary call-to-action button;
   - `seoTitle`, `seoDescription`, `ogImage` optional social metadata.

   Drafts (`published: false`) are removed from the production build and
   can only be previewed locally with ?id=<id>&preview=1.
   ========================================================= */

(function (windowObject) {
  "use strict";

  const t = function (key) {
    return windowObject.I18N?.t(key) || "";
  };

  const categoryLabels = {
    all: t("news.categories.all"),
    achievements: t("news.categories.achievements"),
    events: t("news.categories.events"),
    initiatives: t("news.categories.initiatives"),
    opportunities: t("news.categories.opportunities")
  };

  const items = [
    {
      id: "ida-virumaa-noorte-tunnustusgala-toimub-taas",
      category: "events",
      date: "2026-06-28",
      image: "/assets/news/tunnustusgala/tunnustusgala-2026.webp",
      imagePosition: "center center",
      // The original announcement stays in the archive. The event status in
      // site-content.js marks it as completed and removes the nomination link.
      eventId: "tunnustusgala-2026",
      projectCode: "G01",
      relatedIds: ["ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt"],
      featured: false,
      placeholder: false,
      published: true
    },
    {
      // DRAFT: publish only after the text, cover photo and album link have
      // been reviewed. Steps: FUNCTIONAL-UPDATE-1.0.md, section 13.
      id: "ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt",
      category: "events",
      // Set the publication date when publishing.
      date: "2026-12-03",
      image: "/assets/news/tunnustusgala-2026-kokkuvote/kaanepilt.jpg",
      imagePosition: "center center",
      galleryFolder: "/assets/news/tunnustusgala-2026-kokkuvote/galerii",
      eventId: "tunnustusgala-2026",
      projectCode: "G01",
      relatedIds: ["ida-virumaa-noorte-tunnustusgala-toimub-taas"],
      featured: true,
      placeholder: false,
      published: false
    },
    {
      id: "projektikirjutamise-laager-toimub-esmakordselt",
      category: "events",
      date: "2026-06-28",
      image: "/assets/news/laager/laager.jpg",
      imagePosition: "center 24%",
      featured: false,
      placeholder: false,
      published: true
    },
    {
      id: "avasta-erasmus-voimalused-vitatiimis",
      category: "opportunities",
      date: "2026-07-01",
      image: "/assets/news/erasmus-vitatiim/erasmus-vitatiim.jpg",
      imagePosition: "center center",
      featured: false,
      placeholder: false,
      published: true
    },
    {
      id: "narvas-toimus-koolitus-erasmus-ja-rohkem-avasta-mis-euroopa-sulle-pakub",
      category: "events",
      date: "2026-07-16",
      image: "/assets/news/erasmus-vitatiim/erasmus-koolitus.jpg",
      imagePosition: "center 62%",
      featured: false,
      placeholder: false,
      published: true
    }
  ];

  // Settings from the admin panel (published-site-content.json, added to this
  // file by the build): publication, date, cover photo and gallery photos of
  // the articles above. Only media-library images (public assets) are used.
  const articleOverrides = windowObject.SITE_CONTENT_OVERRIDES?.articles || {};
  const mediaPhoto = function (photo) {
    return photo && typeof photo.src === "string" && /^\/api\/staff\/public\/media\/[0-9a-f-]{36}$/.test(photo.src)
      ? photo
      : null;
  };
  items.forEach(function (item) {
    const change = articleOverrides[item.id];
    if (!change || typeof change !== "object") return;
    if (typeof change.published === "boolean") item.published = change.published;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(change.date || ""))) item.date = change.date;
    const cover = mediaPhoto(change.cover);
    if (cover) {
      item.image = cover.src;
      item.imagePosition = "center center";
      item.imageWidth = cover.width || 0;
      item.imageHeight = cover.height || 0;
    }
    if (Array.isArray(change.gallery)) item.gallery = change.gallery.map(mediaPhoto).filter(Boolean);
    // Text from the admin panel (plain text, escaped when rendered). It replaces
    // the text in translations.js; a language without its own text uses the
    // Estonian one, so a changed article never mixes old and new wording.
    if (change.text && typeof change.text === "object") {
      const textOverride = {};
      ["et", "en", "ru"].forEach(function (language) {
        const entry = change.text[language];
        if (!entry || typeof entry !== "object") return;
        const value = {};
        if (typeof entry.title === "string" && entry.title.trim()) value.title = entry.title;
        if (typeof entry.excerpt === "string" && entry.excerpt.trim()) value.excerpt = entry.excerpt;
        if (Array.isArray(entry.content)) {
          const content = entry.content.filter(function (paragraph) { return typeof paragraph === "string" && paragraph.trim(); });
          if (content.length) value.content = content;
        }
        if (Object.keys(value).length) textOverride[language] = value;
      });
      if (textOverride.et) item.textOverride = textOverride;
    }
  });

  const withTextOverride = function (item) {
    if (!item.textOverride) return item;
    const language = windowObject.I18N && typeof windowObject.I18N.getLanguage === "function"
      ? windowObject.I18N.getLanguage()
      : "et";
    return { ...item, ...item.textOverride.et, ...(item.textOverride[language] || {}) };
  };

  windowObject.NEWS_CATEGORIES = categoryLabels;
  windowObject.NEWS_ITEMS = windowObject.I18N
    ? windowObject.I18N.localizeNewsItems(items).map(withTextOverride).map(function (item) {
        return {
          ...item,
          categoryLabel:
            categoryLabels[item.category] || t("common.nav.news")
        };
      })
    : items;

  // Repository content is the public source of truth. Legacy hand-authored
  // entries above and staff-published entries in published-news.json are both
  // deployed from main; PostgreSQL is not queried for article content.
  windowObject.NEWS_LOAD_STATUS = "unavailable";
  // publishAt (ISO date-time) hides an article until that moment. This is a
  // visibility schedule for a static site: the text is already deployed, so
  // it must not be used for confidential or embargoed content.
  const isVisibleNow = function (item) {
    if (!item || !item.publishAt) return true;
    const at = Date.parse(item.publishAt);
    return !Number.isFinite(at) || at <= Date.now();
  };
  // Build tools and the staff app read the complete catalogue (drafts
  // included) so draft slugs stay reserved. Pages only see NEWS_ITEMS.
  windowObject.NEWS_CATALOGUE = items;
  const inBrowser = Boolean(windowObject.location) && typeof URLSearchParams === "function";
  const searchParams = inBrowser ? new URLSearchParams(windowObject.location.search || "") : null;
  const pathArticleId = (String(windowObject.location?.pathname || "")
    .match(/^\/uudised\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\.html)?\/?$/) || [])[1] || "";
  const requestedArticleId = searchParams?.get("id") || pathArticleId;
  // Draft preview works only on a local development server, never in production.
  const localPreview = searchParams?.get("preview") === "1" &&
    /^(localhost|127\.0\.0\.1|\[::1\])$/.test(String(windowObject.location?.hostname || ""));
  windowObject.NEWS_ARTICLE_ID = requestedArticleId;
  windowObject.NEWS_PREVIEW = Boolean(localPreview);
  windowObject.NEWS_ITEMS = windowObject.NEWS_ITEMS.filter(function (item) {
    if (localPreview && item.id === requestedArticleId) return true;
    return item.published === true && isVisibleNow(item);
  });

  const isPublishedArticle = function (item) {
    return item && item.published === true && isVisibleNow(item) && typeof item.id === "string" && item.id.trim() &&
      typeof item.title === "string" && item.title.trim() && Array.isArray(item.content) &&
      item.content.some(function (paragraph) { return typeof paragraph === "string" && paragraph.trim(); });
  };
  const localizedRepositoryArticle = function (article, language) {
    const source = article?.translations?.[article.sourceLanguage] || article;
    const localized = article?.translations?.[language] || {};
    return { ...article, ...source, ...localized, translations: undefined };
  };
  const mergeArticles = function (published) {
    const merged = new Map(windowObject.NEWS_ITEMS.map(function (item) { return [item.id, item]; }));
    published.filter(isPublishedArticle).forEach(function (item) {
      const existing = merged.get(item.id);
      if (existing && existing.submissionId !== item.submissionId) return;
      merged.set(item.id, { ...item, categoryLabel: categoryLabels[item.category] || t("common.nav.news") });
    });
    windowObject.NEWS_ITEMS = [...merged.values()];
  };

  if (typeof windowObject.fetch === "function") {
    const language = windowObject.I18N?.getLanguage() || "et";
    const requestJson = async function () {
      // AbortSignal.timeout is not available in every supported browser.
      const controller = typeof windowObject.AbortController === "function"
        ? new windowObject.AbortController() : null;
      const timer = controller
        ? windowObject.setTimeout(function () { controller.abort(); }, 5000) : null;
      try {
        const response = await windowObject.fetch("/published-news.json", {
          credentials: "omit",
          signal: controller?.signal || windowObject.AbortSignal?.timeout?.(5000)
        });
        if (!response.ok) throw Object.assign(new Error("Published news unavailable"), { status: response.status });
        return await response.json();
      } finally {
        if (timer !== null) windowObject.clearTimeout(timer);
      }
    };
    windowObject.NEWS_LOAD_STATUS = "loading";
    windowObject.NEWS_READY = (async function () {
      try {
        const payload = await requestJson();
        if (!Array.isArray(payload)) throw new Error("Invalid repository news response");
        mergeArticles(payload.map(function (article) {
          return localizedRepositoryArticle(article, language);
        }));
        windowObject.NEWS_LOAD_STATUS = "ready";
      } catch {
        // Legacy static news stays available during deployment/CDN failures.
        windowObject.NEWS_LOAD_STATUS = "unavailable";
      }

      const articleId = requestedArticleId;
      if (!articleId) return;
      windowObject.NEWS_ARTICLE_STATUS = windowObject.NEWS_ITEMS.some(function (item) {
        return item.id === articleId;
      }) ? "ready" : windowObject.NEWS_LOAD_STATUS === "ready" ? "missing" : "unavailable";
    })();
  }
})(window);
