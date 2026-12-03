/* =========================================================
   NEWS.JS — ERALDI UUDISTE LEHE LOOGIKA

   Funktsioonid:
   - uudiste loend;
   - kategooriafiltrid;
   - otsing;
   - üksiku uudise vaade;
   - seotud uudised;
   - reveal- ja tilt-animatsioonid;
   - kerimisprogress.
   ========================================================= */

(() => {
  "use strict";

  const initNewsPage = async () => {
    await window.NEWS_READY;
    const page = document.querySelector(".news-page");
    if (!page) return;

    const t = (key, variables) => window.I18N?.t(key, variables) || "";
    const locale = window.I18N?.locale() || "et-EE";
    const currentLanguage = window.I18N?.getLanguage() || "et";
    const pluralRules = new Intl.PluralRules(currentLanguage);

    const pluralized = (baseKey, value) => {
      const category = pluralRules.select(value);

      return (
        t(`${baseKey}.${category}`) ||
        t(`${baseKey}.other`) ||
        t(baseKey)
      );
    };

    const requestedId = window.NEWS_ARTICLE_ID || new URLSearchParams(window.location.search).get("id") || "";
    const allItems = Array.isArray(window.NEWS_ITEMS)
      ? window.NEWS_ITEMS.filter((item) => item && (
          item.published !== false ||
          (window.NEWS_PREVIEW === true && item.id === requestedId)
        ))
      : [];
    const siteContent = window.SiteContent || null;
    const PAGE_SIZE = 9;

    const categories = {
      all: t("news.categories.all"),
      achievements: t("news.categories.achievements"),
      events: t("news.categories.events"),
      initiatives: t("news.categories.initiatives"),
      opportunities: t("news.categories.opportunities"),
      ...(window.NEWS_CATEGORIES || {})
    };

    const escapeHtml = (value = "") => String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");

    const safeExternalUrl = (value) => {
      try {
        const url = new URL(String(value || ""));
        return url.protocol === "https:" && !url.username && !url.password
          ? url.href
          : "";
      } catch {
        return "";
      }
    };

    const renderArticleParagraph = (paragraph, index, content, options = {}) => {
  const text = String(paragraph || "").trim();

  if (!text) return "";

  /* Отдельная ссылка превращается в красивую кнопку */
  if (/^https?:\/\/\S+$/i.test(text)) {
    // Registration and nomination links of a closed event are not shown.
    if (options.registrationClosed) return "";
    const previousText = String(content[index - 1] || "").toLowerCase();

    let linkText = t("news.ui.openLink");

    if (/registreer|registration|register|регистрац/i.test(previousText)) {
      linkText = t("news.ui.registerHere");
    }

    if (/kandida|nomination|candidate|кандидат|заявк/i.test(previousText)) {
      linkText = t("news.ui.submitCandidate");
    }

    return `
      <a
        class="news-article-link"
        href="${escapeHtml(text)}"
        target="_blank"
        rel="noopener noreferrer"
      >
        ${linkText}
        <span aria-hidden="true">↗</span>
      </a>
    `;
  }

  /* Короткие строки с двоеточием становятся подзаголовками */
  if (text.length <= 70 && text.endsWith(":")) {
    return `
      <h3 class="news-article-subheading">
        ${escapeHtml(text.slice(0, -1))}
      </h3>
    `;
  }

  return `<p>${escapeHtml(text)}</p>`;
};


    const formatDate = (item) => {
      if (item.displayDate) return item.displayDate;
      if (!item.date) return t("news.ui.soon");

      const date = new Date(`${item.date}T12:00:00`);
      if (Number.isNaN(date.getTime())) return item.date;

      return new Intl.DateTimeFormat(locale, {
        day: "numeric",
        month: "long",
        year: "numeric"
      }).format(date);
    };

    // Pinned articles stay first; everything else is newest first. `featured`
    // decides which article gets the large highlight card (see renderListing).
    const sortItems = (items) => [...items].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) {
        return Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      }

      return String(b.date || "").localeCompare(String(a.date || ""));
    });

    const itemYear = (item) => (/^\d{4}/.test(String(item.date || "")) ? String(item.date).slice(0, 4) : "");

    const realItems = sortItems(
      allItems.filter((item) => item.placeholder !== true)
    );

    const placeholderItems = sortItems(
      allItems.filter((item) => item.placeholder === true)
    );

    /* Uudiste lehel kuvame näidiseid ainult seni, kuni päris uudiseid pole. */
    const sourceItems = realItems.length ? realItems : placeholderItems;
    const sortedItems = sortItems(sourceItems);

    const params = new URLSearchParams(window.location.search);
    let activeCategory = params.get("category") || "all";
    let searchValue = params.get("q") || "";
    let activeYear = /^\d{4}$/.test(params.get("year") || "") ? params.get("year") : "";
    let visibleCount = PAGE_SIZE;
    const articleId = requestedId || null;

    if (!Object.prototype.hasOwnProperty.call(categories, activeCategory)) {
      activeCategory = "all";
    }

    const listingView = document.getElementById("newsListingView");
    const articleView = document.getElementById("newsArticleView");
    const featuredTarget = document.getElementById("newsFeatured");
    const gridTarget = document.getElementById("newsGrid");
    const filtersTarget = document.getElementById("newsFilters");
    const searchInput = document.getElementById("newsSearch");
    const resultsText = document.getElementById("newsResultsText");
    const articleTarget = document.getElementById("newsArticleContent");
    const loadStatus = document.getElementById("newsLoadStatus");
    const heroCount = document.getElementById("newsHeroCount");
    const hero = document.querySelector(".news-hero");
    const siteOrigin = "https://www.noortetugi.ee";
    const listingCanonicalUrl = `${siteOrigin}/uudised.html`;

    const setMetaContent = (selector, content) => {
      document.querySelector(selector)?.setAttribute("content", content);
    };

    if (loadStatus && window.NEWS_LOAD_STATUS === "unavailable") {
      loadStatus.hidden = false;
      loadStatus.innerHTML = `${escapeHtml(t("news.ui.listLoadError"))} <button type="button">${escapeHtml(t("news.ui.retry"))}</button>`;
      loadStatus.querySelector("button").addEventListener("click", () => window.location.reload());
    }

    const setNewsMetadata = ({
      pageTitle,
      socialTitle,
      description,
      socialDescription = description,
      canonicalUrl = listingCanonicalUrl,
      image = "/assets/logo-header.png",
      type = "website"
    }) => {
      const absoluteImageUrl = new URL(image || "/assets/logo-header.png", siteOrigin).href;

      document.title = pageTitle;
      document
        .querySelector('link[rel="canonical"]')
        ?.setAttribute("href", canonicalUrl);

      setMetaContent('meta[name="description"]', description);
      setMetaContent('meta[property="og:type"]', type);
      setMetaContent('meta[property="og:title"]', socialTitle);
      setMetaContent('meta[property="og:description"]', socialDescription);
      setMetaContent('meta[property="og:url"]', canonicalUrl);
      setMetaContent('meta[property="og:image"]', absoluteImageUrl);
    };

    if (heroCount) {
      heroCount.textContent = String(realItems.length);

      const heroCountLabel = heroCount.nextElementSibling;

      if (heroCountLabel) {
        heroCountLabel.textContent = pluralized(
          "newsPage.hero.publishedStory",
          realItems.length
        );
      }
    }

    // The production build generates /uudised/<id> pages with article-specific
    // social metadata. Local servers keep the query-string form.
    const localHost = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
    const articlePath = (id) => (localHost
      ? `/uudised.html?id=${encodeURIComponent(id)}`
      : `/uudised/${encodeURIComponent(id)}`);
    const articleUrl = (item) => {
      const path = articlePath(item.id);
      if (currentLanguage === "et") return path;
      return `${path}${path.includes("?") ? "&" : "?"}lang=${encodeURIComponent(currentLanguage)}`;
    };

    const authorHtml = (item, className = "news-author") => {
      const author = typeof item.author === "string" ? item.author.trim() : "";
      const role = typeof item.authorRole === "string" ? item.authorRole.trim() : "";
      return author || role
        ? `<span class="${className}">${escapeHtml(
            [author ? t("news.ui.author", { author }) : "", role].filter(Boolean).join(" · ")
          )}</span>`
        : "";
    };

    const imageHtml = (
      item,
      className,
      placeholderText,
      options = {}
    ) => `
      <div
        class="${className}"
        data-placeholder="${escapeHtml(placeholderText)}"
        style="--news-image-position: ${escapeHtml(
          item.imagePosition || "center center"
        )}"
      >
        ${item.image ? `<img
          class="news-image-primary${item.imageFit === "contain"
            ? " news-image-contain"
            : ""}"
          src="${escapeHtml(item.image || "")}"
          ${window.newsImageAttributes?.(item.image, className === "news-card-media"
            ? "(max-width: 760px) calc(100vw - 32px), (max-width: 1050px) calc((100vw - 70px) / 2), 392px"
            : className === "news-featured-media"
              ? "(max-width: 760px) calc(100vw - 32px), (max-width: 1050px) calc(100vw - 48px), 702px"
              : "(max-width: 760px) calc(100vw - 48px), (max-width: 1268px) calc(100vw - 80px), 1188px") || ""}
          alt="${escapeHtml(item.imageAlt || item.title || t("news.ui.photo"))}"
          width="1200"
          height="750"
          loading="${options.loading || "lazy"}"
          decoding="async"
          ${options.fetchPriority
            ? `fetchpriority="${escapeHtml(options.fetchPriority)}"`
            : ""}
        >` : ""}
      </div>
    `;

    // Folder galleries are listed by the build in /news-galleries.json, so
    // photos added to the folder appear without code changes. A missing
    // manifest (local server, failed request) simply shows no gallery.
    let galleryManifest = {};
    const loadGalleryManifest = async (item) => {
      if (!item?.galleryFolder) return;
      try {
        const response = await fetch("/news-galleries.json", { credentials: "omit" });
        if (!response.ok) return;
        const payload = await response.json();
        if (payload && typeof payload === "object" && !Array.isArray(payload)) galleryManifest = payload;
      } catch {
        galleryManifest = {};
      }
    };

    const folderGalleryHtml = (item) => {
      const entries = Array.isArray(galleryManifest[item.galleryFolder])
        ? galleryManifest[item.galleryFolder]
        : [];
      // Folder photos first, then photos chosen from the media library in the admin panel.
      const photos = entries.filter((entry) => (
        entry && typeof entry.src === "string" && entry.src.startsWith(`${item.galleryFolder}/`)
      )).concat((Array.isArray(item.gallery) ? item.gallery : []).filter((entry) => (
        entry && typeof entry.src === "string" && /^\/api\/staff\/public\/media\/[0-9a-f-]{36}$/.test(entry.src)
      )));
      if (!photos.length) return "";
      return `
        <section class="news-article-gallery" aria-label="${escapeHtml(t("news.ui.galleryTitle"))}">
          <h2>${escapeHtml(t("news.ui.galleryTitle"))}</h2>
          <div class="news-article-gallery-grid">
            ${photos.map((photo, index) => `
              <figure class="news-article-original news-article-gallery-item">
                <img
                  src="${escapeHtml(photo.src)}"
                  ${window.newsImageAttributes?.(photo.src, "(max-width: 760px) calc(50vw - 24px), 380px") || ""}
                  alt="${escapeHtml(photo.alt || `${item.imageAlt || item.title} (${index + 1})`)}"
                  ${Number(photo.width) > 0 && Number(photo.height) > 0
                    ? `width="${Math.round(photo.width)}" height="${Math.round(photo.height)}"`
                    : ""}
                  loading="lazy"
                  decoding="async"
                >
                ${photo.credit ? `<figcaption>${escapeHtml(photo.credit)}</figcaption>` : ""}
              </figure>`).join("")}
          </div>
        </section>
      `;
    };

    const originalImageHtml = (item) => {
      const images = Array.isArray(item.additionalImages) && item.additionalImages.length
        ? item.additionalImages
        : item.originalImage ? [item.originalImage] : [];
      const sources = [...new Set(images.filter((source) => typeof source === "string" && source.trim()))];
      if (!sources.length) return "";

      const width = Number(item.originalImageWidth);
      const height = Number(item.originalImageHeight);
      const dimensions = (
        Number.isFinite(width) &&
        width > 0 &&
        Number.isFinite(height) &&
        height > 0
      )
        ? `width="${Math.round(width)}" height="${Math.round(height)}"`
        : "";

      return sources.map((source) => `
        <figure class="news-article-original" data-news-reveal>
          <img
            src="${escapeHtml(source)}"
            ${window.newsImageAttributes?.(source) || ""}
            alt="${escapeHtml(
              item.imageAlt || item.title || t("news.ui.photo")
            )}"
            ${source === item.originalImage ? dimensions : ""}
            loading="lazy"
            decoding="async"
          >
        </figure>
      `).join("");
    };

    const cardHtml = (item, index = 0) => `
      <a
        class="news-card"
        href="${articleUrl(item)}"
        data-news-reveal
        data-news-tilt
        style="--news-delay:${(index % 4) * 70}ms"
        aria-label="${escapeHtml(
          t("news.ui.readLabel", { title: item.title })
        )}"
      >
        ${imageHtml(item, "news-card-media", t("news.ui.addPhoto"))}

        <div class="news-card-body">
          <div class="news-card-meta">
            <span>${escapeHtml(item.categoryLabel || t("common.nav.news"))}</span>
            ${item.pinned ? `<span class="news-pinned-badge">${escapeHtml(t("news.ui.pinned"))}</span>` : ""}
            <time datetime="${escapeHtml(item.date)}">${escapeHtml(formatDate(item))}</time>
          </div>

          <h3>${escapeHtml(item.title)}</h3>
          <p>${escapeHtml(item.excerpt)}</p>
          ${authorHtml(item)}

          <div class="news-card-footer">
            <strong>${item.placeholder
              ? t("news.ui.comingSoon")
              : t("news.ui.readMore")}</strong>
            <i aria-hidden="true">↗</i>
          </div>
        </div>
      </a>
    `;

    const featuredHtml = (item) => `
      <a
        class="news-featured-card"
        href="${articleUrl(item)}"
        data-news-reveal
        data-news-tilt
        aria-label="${escapeHtml(
          t("news.ui.openLabel", { title: item.title })
        )}"
      >
        ${imageHtml(
          item,
          "news-featured-media",
          t("news.ui.addFeaturedPhoto"),
          {
            loading: "eager",
            fetchPriority: "high"
          }
        )}

        <div class="news-featured-content">
          <div class="news-card-meta">
            <span>${escapeHtml(item.categoryLabel || t("common.nav.news"))}</span>
            <time datetime="${escapeHtml(item.date)}">${escapeHtml(formatDate(item))}</time>
          </div>

          <h2>${escapeHtml(item.title)}</h2>
          <p>${escapeHtml(item.excerpt)}</p>
          ${authorHtml(item, "news-featured-author")}

          <div class="news-featured-action">
            <strong>${item.placeholder
              ? t("news.ui.comingSoon")
              : t("news.ui.openNews")}</strong>
            <i aria-hidden="true">→</i>
          </div>
        </div>
      </a>
    `;

    const getFilteredItems = () => sortedItems.filter((item) => {
      const categoryMatch = (
        (activeCategory === "all" || item.category === activeCategory) &&
        (!activeYear || itemYear(item) === activeYear)
      );

      const needle = searchValue.trim().toLocaleLowerCase(locale);
      if (!needle) return categoryMatch;

      const haystack = [
        item.title,
        item.excerpt,
        item.author,
        item.authorRole,
        item.project,
        item.categoryLabel,
        ...(Array.isArray(item.content) ? item.content : [])
      ]
        .join(" ")
        .toLocaleLowerCase(locale);

      return categoryMatch && haystack.includes(needle);
    });

    const updateUrl = () => {
      const next = new URLSearchParams();

      if (currentLanguage !== "et") {
        next.set("lang", currentLanguage);
      }

      if (activeCategory !== "all") {
        next.set("category", activeCategory);
      }

      if (activeYear) {
        next.set("year", activeYear);
      }

      if (searchValue.trim()) {
        next.set("q", searchValue.trim());
      }

      const query = next.toString();
      window.history.replaceState(
        {},
        "",
        `/uudised.html${query ? `?${query}` : ""}`
      );
    };

    const removeBrokenImages = (root = document) => {
      root.querySelectorAll("img").forEach((image) => {
        image.addEventListener("error", () => image.remove(), { once: true });
      });
    };

    let revealObserver = null;
    const initRevealAndTilt = (root = document) => {
      // Search/filter rerenders replace these nodes. Release old targets first.
      revealObserver?.disconnect();
      const reducedMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches;

      const revealItems = root.querySelectorAll("[data-news-reveal]");

      if (reducedMotion || !("IntersectionObserver" in window)) {
        revealItems.forEach((item) => item.classList.add("is-visible"));
      } else {
        revealObserver = new IntersectionObserver(
          (entries, currentObserver) => {
            entries.forEach((entry) => {
              if (!entry.isIntersecting) return;
              entry.target.classList.add("is-visible");
              currentObserver.unobserve(entry.target);
            });
          },
          {
            threshold: 0.12,
            rootMargin: "0px 0px -45px 0px"
          }
        );

        revealItems.forEach((item) => revealObserver.observe(item));
      }

      if (
        reducedMotion ||
        !window.matchMedia("(hover: hover) and (pointer: fine)").matches
      ) {
        return;
      }

      root.querySelectorAll("[data-news-tilt]").forEach((card) => {
        if (card.dataset.newsTiltReady === "true") return;
        card.dataset.newsTiltReady = "true";

        card.addEventListener("pointermove", (event) => {
          const rect = card.getBoundingClientRect();
          const x = (event.clientX - rect.left) / rect.width;
          const y = (event.clientY - rect.top) / rect.height;

          card.style.setProperty(
            "--news-rotate-x",
            `${(y - 0.5) * -4}deg`
          );
          card.style.setProperty(
            "--news-rotate-y",
            `${(x - 0.5) * 4}deg`
          );
          card.style.setProperty("--news-shine-x", `${x * 100}%`);
          card.style.setProperty("--news-shine-y", `${y * 100}%`);
        });

        card.addEventListener("pointerleave", () => {
          card.style.setProperty("--news-rotate-x", "0deg");
          card.style.setProperty("--news-rotate-y", "0deg");
        });
      });
    };

    const renderFilters = () => {
      if (!filtersTarget) return;

      filtersTarget.innerHTML = Object.entries(categories)
        .map(([key, label]) => `
          <button
            type="button"
            class="${key === activeCategory ? "is-active" : ""}"
            data-category="${escapeHtml(key)}"
            aria-pressed="${key === activeCategory ? "true" : "false"}"
          >
            ${escapeHtml(label)}
          </button>
        `)
        .join("");

      // Year archive: shown only when articles span more than one year.
      const years = [...new Set(sourceItems.map(itemYear).filter(Boolean))].sort().reverse();
      if (years.length > 1) {
        filtersTarget.insertAdjacentHTML("beforeend", `
          <span class="news-archive-filters" role="group" aria-label="${escapeHtml(t("news.ui.archiveLabel"))}">
            ${["", ...years].map((year) => `
              <button
                type="button"
                class="news-archive-button${year === activeYear ? " is-active" : ""}"
                data-year="${escapeHtml(year)}"
                aria-pressed="${year === activeYear ? "true" : "false"}"
              >${escapeHtml(year || t("news.ui.archiveAll"))}</button>`).join("")}
          </span>`);
      }

      filtersTarget.querySelectorAll("button[data-category]").forEach((button) => {
        button.addEventListener("click", () => {
          activeCategory = button.dataset.category || "all";
          visibleCount = PAGE_SIZE;
          updateUrl();
          renderListing();
        });
      });
      filtersTarget.querySelectorAll("button[data-year]").forEach((button) => {
        button.addEventListener("click", () => {
          activeYear = button.dataset.year || "";
          visibleCount = PAGE_SIZE;
          updateUrl();
          renderListing();
        });
      });
    };

    const renderListing = () => {
      if (!listingView || !articleView || !featuredTarget || !gridTarget) {
        return;
      }

      listingView.hidden = false;
      articleView.hidden = true;

      if (hero) {
        hero.hidden = false;
      }

      setNewsMetadata({
        pageTitle: t("newsPage.meta.title"),
        socialTitle: t("newsPage.meta.title"),
        description: t("newsPage.meta.description"),
        socialDescription: t("newsPage.meta.ogDescription")
      });

      renderFilters();

      const items = getFilteredItems();
      // The highlight card is the first featured article in the current view,
      // otherwise the first article. It is never repeated in the grid.
      const featured = items.find((item) => item.featured) || items[0];
      const rest = items.filter((item) => item !== featured);
      const visibleRest = rest.slice(0, visibleCount);

      featuredTarget.innerHTML = featured
        ? featuredHtml(featured)
        : `
          <div class="news-empty-state" data-news-reveal>
            <span>⌕</span>
            <h2>${escapeHtml(t("news.ui.emptyTitle"))}</h2>
            <p>${escapeHtml(t("news.ui.emptyText"))}</p>
          </div>
        `;

      gridTarget.innerHTML = visibleRest.map(cardHtml).join("");

      // Progressive loading keeps long archives fast without page reloads.
      listingView.querySelector(".news-load-more")?.remove();
      if (rest.length > visibleRest.length) {
        gridTarget.insertAdjacentHTML("afterend", `
          <div class="news-load-more">
            <button type="button" class="news-button news-button-secondary">${escapeHtml(t("news.ui.loadMore"))}</button>
          </div>`);
        listingView.querySelector(".news-load-more button").addEventListener("click", () => {
          visibleCount += PAGE_SIZE;
          renderListing();
        });
      }

      if (resultsText) {
        const categoryText = categories[activeCategory] || categories.all;
        let resultNoun = t("news.ui.resultMany");

        if (items.length === 1) {
          resultNoun = t("news.ui.resultOne");
        } else if (
          currentLanguage === "ru" &&
          items.length % 10 >= 2 &&
          items.length % 10 <= 4 &&
          (items.length % 100 < 12 || items.length % 100 > 14)
        ) {
          resultNoun = t("news.ui.resultFew");
        }

        resultsText.textContent =
          `${categoryText}: ${items.length} ${resultNoun}`;
      }

      removeBrokenImages(listingView);
      initRevealAndTilt(listingView);
    };

    const renderArticle = (item) => {
      if (!listingView || !articleView || !articleTarget) return;

      listingView.hidden = true;
      articleView.hidden = false;

      if (hero) {
        hero.hidden = true;
      }

      const canonicalUrl = `${siteOrigin}/uudised/${encodeURIComponent(item.id)}`;

      setNewsMetadata({
        pageTitle: `${item.seoTitle || item.title} | MTÜ Noortealgatuste Tugi`,
        socialTitle: item.seoTitle || item.title,
        description: item.seoDescription || item.excerpt || item.content?.find((paragraph) => typeof paragraph === "string" && paragraph.trim())?.slice(0, 200) || item.title,
        canonicalUrl,
        image: item.ogImage || item.image,
        type: "article"
      });

      // Event lifecycle: an article about a finished or cancelled event keeps
      // its text, but loses registration/nomination calls to action.
      const event = item.eventId && siteContent ? siteContent.findEvent(item.eventId) : null;
      const eventStatus = event ? siteContent.resolveStatus(event) : "";
      const registrationClosed = Boolean(event) && eventStatus !== "registration_open";
      const eventStart = event ? String(event.start || "").slice(0, 10) : "";
      const writtenBeforeEvent = Boolean(event && item.date && eventStart && item.date < eventStart);
      const isEventSummary = Boolean(event && event.summaryArticleId === item.id);
      const summaryUrl = event && !isEventSummary ? siteContent.eventLink(event, "summary") : "";
      const albumUrl = event && (eventStatus === "completed" || isEventSummary)
        ? siteContent.eventLink(event, "album")
        : "";
      const eventNotice = event && writtenBeforeEvent && (eventStatus === "completed" || eventStatus === "cancelled")
        ? `
          <div class="news-event-notice" role="note" data-status="${escapeHtml(eventStatus)}">
            <strong>${escapeHtml(t(eventStatus === "cancelled" ? "news.ui.eventCancelledTitle" : "news.ui.eventCompletedTitle"))}</strong>
            <p>${escapeHtml(t("news.ui.eventCompletedText"))}</p>
            ${summaryUrl ? `<a class="news-article-link" href="${escapeHtml(summaryUrl)}">${escapeHtml(t("news.ui.readEventSummary"))} <span aria-hidden="true">→</span></a>` : ""}
          </div>`
        : "";

      const content = Array.isArray(item.content) && item.content.length
        ? item.content
        : [item.excerpt];
      const links = [];
      const seenLinks = new Set();
      const cta = item.cta && typeof item.cta === "object" ? item.cta : null;
      const ctaUrl = cta ? safeExternalUrl(cta.url) : "";
      if (ctaUrl && String(cta.label || "").trim() && !(registrationClosed && cta.kind === "registration")) {
        seenLinks.add(ctaUrl);
        links.push({ label: String(cta.label).trim(), url: ctaUrl, primary: true });
      }
      for (const candidate of Array.isArray(item.links) ? item.links : []) {
        const label = String(candidate?.label || "").trim();
        const url = safeExternalUrl(candidate?.url);
        if (!label || !url || seenLinks.has(url)) continue;
        seenLinks.add(url);
        links.push({ label, url });
      }
      const registrationUrl = registrationClosed ? "" : safeExternalUrl(item.registrationUrl);
      if (registrationUrl && !seenLinks.has(registrationUrl)) {
        links.push({ label: t("news.ui.register"), url: registrationUrl });
      }
      if (albumUrl && !seenLinks.has(albumUrl)) {
        links.push({ label: t("news.ui.openAlbum"), url: albumUrl });
      }

      // Explicit related articles first, then the newest articles of the same category.
      const explicitRelated = (Array.isArray(item.relatedIds) ? item.relatedIds : [])
        .map((id) => sortedItems.find((candidate) => candidate.id === id))
        .filter((candidate) => candidate && candidate.id !== item.id);
      const related = [
        ...explicitRelated,
        ...sortItems(sortedItems.filter((candidate) => (
          candidate.id !== item.id && !explicitRelated.includes(candidate)
        ))).sort((a, b) => {
          const aSame = a.category === item.category ? 1 : 0;
          const bSame = b.category === item.category ? 1 : 0;
          return bSame - aSame;
        })
      ].slice(0, 3);

      const project = item.projectCode && siteContent ? siteContent.findProject(item.projectCode) : null;
      const projectHtml = project ? `
        <div class="news-article-relation">
          <span>${escapeHtml(t("news.ui.relatedProject"))}</span>
          <a href="${escapeHtml(project.page)}">${escapeHtml(t(project.titleKey) || project.code)}</a>
        </div>` : (item.project ? `
        <div class="news-article-relation">
          <span>${escapeHtml(t("news.ui.relatedProject"))}</span>
          <strong>${escapeHtml(item.project)}</strong>
        </div>` : "");
      const eventHtml = event ? `
        <div class="news-article-relation">
          <span>${escapeHtml(t("news.ui.relatedEvent"))}</span>
          <a href="${escapeHtml(event.page)}">${escapeHtml(t(event.titleKey) || event.id)}</a>
          <em class="event-status-badge" data-status="${escapeHtml(eventStatus)}">${escapeHtml(siteContent.statusLabel(eventStatus))}</em>
        </div>` : "";

      articleTarget.innerHTML = `
        <a
          class="news-article-back"
          href="/uudised.html${currentLanguage === "et"
            ? ""
            : `?lang=${encodeURIComponent(currentLanguage)}`}"
        >
          <span aria-hidden="true">←</span>
          ${escapeHtml(t("news.ui.back"))}
        </a>

        <div class="news-article-heading" data-news-reveal>
          <div class="news-card-meta">
            <span>${escapeHtml(item.categoryLabel || t("common.nav.news"))}</span>
            <time datetime="${escapeHtml(item.date)}">${escapeHtml(formatDate(item))}</time>
          </div>

          <h1>${escapeHtml(item.title)}</h1>
          ${item.excerpt ? `<p>${escapeHtml(item.excerpt)}</p>` : ""}
          ${authorHtml(item, "news-article-author")}
        </div>

        ${window.NEWS_PREVIEW && item.published === false ? `
          <div class="news-event-notice" role="status"><strong>${escapeHtml(t("news.ui.draftPreview"))}</strong></div>` : ""}
        ${eventNotice}

        <div class="news-article-hero" data-news-reveal>
          ${imageHtml(
            item,
            "news-article-image",
            t("news.ui.addPhoto"),
            {
              loading: "eager",
              fetchPriority: "high"
            }
          )}
        </div>

        <div class="news-article-layout">
          <article class="news-article-text" data-news-reveal>
           ${content
            .map((paragraph, index) =>
              renderArticleParagraph(paragraph, index, content, { registrationClosed })
            )
            .join("")}

            ${links.length ? `<div class="news-article-links">${links.map((link) => `
              <a class="news-article-link${link.primary ? " news-article-link-primary" : ""}" href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">
                ${escapeHtml(link.label)} <span aria-hidden="true">↗</span>
              </a>`).join("")}</div>` : ""}

            ${item.placeholder ? `
              <div class="news-article-placeholder-note">
                <strong>${escapeHtml(t("news.ui.placeholderTitle"))}</strong>
                <p>
                  ${escapeHtml(t("news.ui.placeholderText"))}
                </p>
              </div>
            ` : ""}

            ${originalImageHtml(item)}
            ${folderGalleryHtml(item)}

            ${projectHtml || eventHtml ? `<div class="news-article-relations">${projectHtml}${eventHtml}</div>` : ""}

            <div data-partners-target="news:${escapeHtml(item.id)}" hidden></div>
          </article>

          <aside class="news-article-aside" data-news-reveal>
            <span>${escapeHtml(t("news.ui.shareLabel"))}</span>
            <h2>${escapeHtml(t("news.ui.shareTitle"))}</h2>
            <p>
              ${escapeHtml(t("news.ui.shareText"))}
            </p>
            <a href="mailto:juhatus@noortetugi.ee">
              juhatus@noortetugi.ee
            </a>
          </aside>
        </div>

        ${related.length ? `
          <section class="news-related">
            <div class="news-related-heading" data-news-reveal>
              <span>${escapeHtml(t("news.ui.moreLabel"))}</span>
              <h2>${escapeHtml(t("news.ui.moreTitle"))}</h2>
            </div>

            <div class="news-grid">
              ${related.map(cardHtml).join("")}
            </div>
          </section>
        ` : ""}
      `;

      removeBrokenImages(articleView);
      initRevealAndTilt(articleView);
      window.SitePartners?.renderAll(articleView);
    };

    if (searchInput) {
      searchInput.value = searchValue;

      let searchTimer = null;
      searchInput.addEventListener("input", () => {
        window.clearTimeout(searchTimer);

        searchTimer = window.setTimeout(() => {
          searchValue = searchInput.value.trim();
          visibleCount = PAGE_SIZE;
          updateUrl();
          renderListing();
        }, 140);
      });
    }

    const selectedArticle = articleId
      ? allItems.find((item) => item.id === articleId)
      : null;

    if (selectedArticle) {
      await loadGalleryManifest(selectedArticle);
      renderArticle(selectedArticle);
    } else if (articleId && listingView && articleView && articleTarget) {
      listingView.hidden = true;
      articleView.hidden = false;
      if (hero) hero.hidden = true;
      const missing = window.NEWS_ARTICLE_STATUS === "missing";
      const title = t(missing ? "news.ui.notFoundTitle" : "news.ui.loadErrorTitle");
      setNewsMetadata({ pageTitle: title, socialTitle: title, description: title });
      articleTarget.innerHTML = `
        <div class="news-empty-state" role="status">
          <h1>${escapeHtml(title)}</h1>
          <p>${escapeHtml(t(missing ? "news.ui.notFoundText" : "news.ui.loadErrorText"))}</p>
          ${missing ? "" : `<button type="button" class="news-button news-button-primary" data-news-retry>${escapeHtml(t("news.ui.retry"))}</button>`}
          <a class="news-article-back" href="/uudised.html${currentLanguage === "et" ? "" : `?lang=${encodeURIComponent(currentLanguage)}`}">${escapeHtml(t("news.ui.back"))}</a>
        </div>`;
      articleTarget.querySelector("[data-news-retry]")?.addEventListener("click", () => window.location.reload());
    } else {
      renderListing();
    }

    /* Hero valgus */
    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    if (hero && !reducedMotion) {
      hero.addEventListener("pointermove", (event) => {
        const rect = hero.getBoundingClientRect();
        const x = ((event.clientX - rect.left) / rect.width) * 100;
        const y = ((event.clientY - rect.top) / rect.height) * 100;

        hero.style.setProperty("--news-pointer-x", `${x}%`);
        hero.style.setProperty("--news-pointer-y", `${y}%`);
      });
    }

    /* Kerimisprogress */
    if (!document.querySelector(".news-scroll-progress")) {
      const progress = document.createElement("div");
      progress.className = "news-scroll-progress";
      progress.setAttribute("aria-hidden", "true");
      document.body.appendChild(progress);

      let progressFrame = 0;
      const updateProgress = () => {
        progressFrame = 0;
        const max = document.documentElement.scrollHeight - window.innerHeight;
        const value = max > 0 ? (window.scrollY / max) * 100 : 0;

        progress.style.setProperty(
          "--news-progress",
          `${Math.max(0, Math.min(100, value))}%`
        );
      };

      updateProgress();
      const scheduleProgress = () => {
        if (!progressFrame) progressFrame = requestAnimationFrame(updateProgress);
      };
      window.addEventListener("scroll", scheduleProgress, { passive: true });
      window.addEventListener("resize", scheduleProgress);
      window.addEventListener("pagehide", () => {
        cancelAnimationFrame(progressFrame);
        progressFrame = 0;
      });
      window.addEventListener("pageshow", scheduleProgress);
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initNewsPage, { once: true });
  } else {
    initNewsPage();
  }
})();
