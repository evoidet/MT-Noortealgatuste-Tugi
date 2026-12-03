/* =========================================================
   SITE-CONTENT.JS — EVENTS, PROJECTS AND EVENT LIFECYCLE

   One shared source for public event and project data. Pages never
   duplicate event business logic: they mark elements with data
   attributes, and this file decides what is visible.

   Event status values:
     upcoming | registration_open | registration_closed |
     in_progress | completed | cancelled

   `status: "auto"` derives the status from the dates
   (registrationOpens, registrationCloses, start, end). Any other value
   is an explicit override set by the organisation.

   Page contract (inside an element with data-event-id="<id>"):
     data-event-show="registration_open upcoming"  visible only in these statuses
     data-event-hide="completed cancelled"         hidden in these statuses
     data-event-status-label                        receives the localized status
     data-event-link="album|summary|registration"   href from the event; hidden when empty
   ========================================================= */

(function (windowObject) {
  "use strict";

  const STATUSES = [
    "upcoming",
    "registration_open",
    "registration_closed",
    "in_progress",
    "completed",
    "cancelled"
  ];

  // Projects reuse the organisation's existing project codes (G01, L01, ...).
  const projects = [
    {
      code: "G01",
      slug: "tunnustusgala",
      titleKey: "content.projects.G01",
      page: "/tunnustusgala.html",
      status: "active",
      years: [2025, 2026]
    },
    {
      code: "L01",
      slug: "projektikirjutamise-laager",
      titleKey: "content.projects.L01",
      page: "/laager.html",
      status: "completed",
      years: [2026]
    },
    {
      code: "",
      slug: "street-dance-jam",
      titleKey: "content.projects.streetDanceJam",
      page: "/street.html",
      status: "completed",
      years: [2025]
    }
  ];

  const events = [
    {
      id: "tunnustusgala-2026",
      projectCode: "G01",
      titleKey: "content.events.tunnustusgala2026",
      page: "/tunnustusgala.html",
      start: "2026-10-17T15:00:00+03:00",
      end: "2026-10-17T23:59:00+03:00",
      registrationOpens: "",
      registrationCloses: "",
      registrationUrl: "https://docs.google.com/forms/d/1xxp0D3_DuLFPmMLZH2EcRICmdGDyRTfhAF9GT0_IIGs/viewform",
      // The gala took place on 17 October 2026.
      status: "completed",
      // Add the official photo album link here when it is available.
      albumUrl: "",
      // Shown only after this news article has been published.
      summaryArticleId: "ida-virumaa-noorte-tunnustusgala-2026-toimus-edukalt"
    },
    {
      id: "projektikirjutamise-laager-2026",
      projectCode: "L01",
      titleKey: "content.events.laager2026",
      page: "/laager.html",
      start: "2026-09-19T10:00:00+03:00",
      end: "2026-09-20T18:00:00+03:00",
      status: "completed",
      albumUrl: "",
      summaryArticleId: ""
    },
    {
      id: "street-dance-jam-2025",
      projectCode: "",
      titleKey: "content.events.streetDanceJam2025",
      page: "/street.html",
      start: "2025-08-17T12:00:00+03:00",
      end: "2025-08-17T23:59:00+03:00",
      status: "completed",
      albumUrl: "",
      summaryArticleId: ""
    }
  ];

  const safeHttpsUrl = function (value) {
    try {
      const url = new URL(String(value || ""));
      return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
    } catch {
      return "";
    }
  };

  const time = function (value) {
    const parsed = Date.parse(value || "");
    return Number.isFinite(parsed) ? parsed : null;
  };

  const resolveStatus = function (event, now) {
    if (!event) return "";
    if (event.status && event.status !== "auto") {
      return STATUSES.includes(event.status) ? event.status : "upcoming";
    }
    const current = typeof now === "number" ? now : Date.now();
    const start = time(event.start);
    const end = time(event.end) ?? start;
    const opens = time(event.registrationOpens);
    const closes = time(event.registrationCloses);
    if (end !== null && current > end) return "completed";
    if (start !== null && current >= start) return "in_progress";
    if (closes !== null && current > closes) return "registration_closed";
    if (opens !== null && current >= opens && event.registrationUrl) return "registration_open";
    if (opens === null && closes !== null && event.registrationUrl) return "registration_open";
    return "upcoming";
  };

  const findEvent = function (id) {
    return events.find(function (event) { return event.id === id; }) || null;
  };

  const findProject = function (code) {
    return projects.find(function (project) {
      return project.code && project.code === code;
    }) || null;
  };

  const isArticlePublished = function (articleId) {
    if (!articleId || !Array.isArray(windowObject.NEWS_ITEMS)) return false;
    return windowObject.NEWS_ITEMS.some(function (item) {
      return item && item.id === articleId && item.published === true;
    });
  };

  const articleHref = function (articleId) {
    const language = windowObject.I18N?.getLanguage?.() || "et";
    return `/uudised.html?id=${encodeURIComponent(articleId)}` +
      (language === "et" ? "" : `&lang=${encodeURIComponent(language)}`);
  };

  const eventLink = function (event, kind) {
    if (!event) return "";
    if (kind === "album") return safeHttpsUrl(event.albumUrl);
    if (kind === "registration") {
      return resolveStatus(event) === "registration_open" ? safeHttpsUrl(event.registrationUrl) : "";
    }
    if (kind === "summary") {
      return isArticlePublished(event.summaryArticleId) ? articleHref(event.summaryArticleId) : "";
    }
    return "";
  };

  const statusLabel = function (status) {
    return windowObject.I18N?.t?.(`content.eventStatus.${status}`) || status;
  };

  const tokens = function (value) {
    return String(value || "").split(/[\s,]+/).filter(Boolean);
  };

  const applyEventState = function (root) {
    const scope = root || windowObject.document;
    if (!scope?.querySelectorAll) return;
    scope.querySelectorAll("[data-event-id]").forEach(function (container) {
      const event = findEvent(container.getAttribute("data-event-id"));
      if (!event) return;
      const status = resolveStatus(event);
      container.setAttribute("data-event-status", status);

      const owned = function (element) {
        return element.closest("[data-event-id]") === container;
      };

      container.querySelectorAll("[data-event-show]").forEach(function (element) {
        if (!owned(element)) return;
        element.hidden = !tokens(element.getAttribute("data-event-show")).includes(status);
      });
      container.querySelectorAll("[data-event-hide]").forEach(function (element) {
        if (!owned(element)) return;
        element.hidden = tokens(element.getAttribute("data-event-hide")).includes(status);
      });
      container.querySelectorAll("[data-event-status-label]").forEach(function (element) {
        if (!owned(element)) return;
        element.textContent = statusLabel(status);
        element.setAttribute("data-status", status);
      });
      container.querySelectorAll("[data-event-link]").forEach(function (element) {
        if (!owned(element)) return;
        const href = eventLink(event, element.getAttribute("data-event-link"));
        if (href) {
          element.setAttribute("href", href);
          element.hidden = false;
        } else {
          element.removeAttribute("href");
          element.hidden = true;
        }
      });
      // A wrapper whose links are all hidden is hidden too, so no empty boxes remain.
      container.querySelectorAll("[data-event-links]").forEach(function (wrapper) {
        if (!owned(wrapper)) return;
        const visible = [...wrapper.querySelectorAll("[data-event-link]")].some(function (link) {
          return !link.hidden;
        });
        wrapper.hidden = !visible;
      });
    });
  };

  // Settings from the admin panel (published-site-content.json, added to this
  // file by the build). Invalid values are ignored and the defaults above stay.
  const overrides = windowObject.SITE_CONTENT_OVERRIDES || {};
  events.forEach(function (event) {
    const change = overrides.events?.[event.id];
    if (!change || typeof change !== "object") return;
    if (change.status === "auto" || STATUSES.includes(change.status)) event.status = change.status;
    if (safeHttpsUrl(change.albumUrl)) event.albumUrl = change.albumUrl;
  });
  projects.forEach(function (project) {
    const change = overrides.projects?.[project.slug];
    if (!change || typeof change !== "object") return;
    if (change.status === "active" || change.status === "completed") project.status = change.status;
    if (Array.isArray(change.years) && change.years.length && change.years.every(Number.isInteger)) {
      project.years = change.years.slice();
    }
  });

  // Lightweight project archive (home page): status and years on each card
  // marked data-project-slug, and filter buttons in [data-project-filters].
  // The cards stay ordinary links, so the page works without this script.
  const applyProjectArchive = function (root) {
    const scope = root || windowObject.document;
    const grid = scope?.querySelector?.("[data-project-archive]");
    if (!grid) return;
    const t = function (key, fallback) {
      return windowObject.I18N?.t?.(key) || fallback;
    };
    const entries = [...grid.querySelectorAll("[data-project-slug]")].map(function (card) {
      const project = projects.find(function (entry) { return entry.slug === card.getAttribute("data-project-slug"); });
      return project ? { card: card, project: project } : null;
    }).filter(Boolean);

    entries.forEach(function (entry) {
      const years = (entry.project.years || []).slice().sort();
      let meta = entry.card.querySelector("[data-project-meta]");
      if (!meta) {
        meta = windowObject.document.createElement("span");
        meta.className = "home-project-meta";
        meta.setAttribute("data-project-meta", "");
        const label = entry.card.querySelector(".home-project-label");
        if (label) label.insertAdjacentElement("afterend", meta);
        else entry.card.prepend(meta);
      }
      meta.textContent = [t(`content.projectStatus.${entry.project.status}`, entry.project.status), years.join(", ")]
        .filter(Boolean).join(" · ");
      meta.setAttribute("data-status", entry.project.status);
      entry.card.setAttribute("data-project-status", entry.project.status);
      entry.card.setAttribute("data-project-years", years.join(" "));
    });

    const filters = scope.querySelector("[data-project-filters]");
    if (!filters) return;
    const statuses = ["active", "completed"].filter(function (status) {
      return entries.some(function (entry) { return entry.project.status === status; });
    });
    const allYears = [...new Set(entries.flatMap(function (entry) { return entry.project.years || []; }))]
      .sort(function (a, b) { return b - a; });
    const state = { status: "", year: "" };
    const buttons = [{ kind: "all", value: "", label: t("content.projects.all", "Kõik") }]
      .concat(statuses.length > 1 ? statuses.map(function (status) {
        return { kind: "status", value: status, label: t(`content.projectStatus.${status}`, status) };
      }) : [])
      .concat(allYears.length > 1 ? allYears.map(function (year) {
        return { kind: "year", value: String(year), label: String(year) };
      }) : []);
    filters.hidden = buttons.length <= 1;
    if (filters.hidden) return;
    filters.setAttribute("aria-label", t("content.projects.filterLabel", "Projektide filter"));

    let empty = grid.parentElement?.querySelector("[data-project-empty]");
    if (!empty) {
      empty = windowObject.document.createElement("p");
      empty.className = "home-project-empty";
      empty.setAttribute("data-project-empty", "");
      empty.setAttribute("role", "status");
      empty.hidden = true;
      grid.insertAdjacentElement("afterend", empty);
    }
    empty.textContent = t("content.projects.empty", "Valitud filtriga projekte pole.");

    const render = function () {
      let visible = 0;
      entries.forEach(function (entry) {
        const show = (!state.status || entry.project.status === state.status) &&
          (!state.year || (entry.project.years || []).map(String).includes(state.year));
        entry.card.hidden = !show;
        if (show) visible += 1;
      });
      empty.hidden = visible > 0;
      filters.querySelectorAll("button").forEach(function (button) {
        const kind = button.getAttribute("data-kind");
        const active = kind === "all" ? !state.status && !state.year : state[kind] === button.getAttribute("data-value");
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", active ? "true" : "false");
      });
    };

    filters.replaceChildren(...buttons.map(function (definition) {
      const button = windowObject.document.createElement("button");
      button.type = "button";
      button.textContent = definition.label;
      button.setAttribute("data-kind", definition.kind);
      button.setAttribute("data-value", definition.value);
      button.addEventListener("click", function () {
        if (definition.kind === "all") {
          state.status = "";
          state.year = "";
        } else {
          // A second press on an active filter clears it.
          state[definition.kind] = state[definition.kind] === definition.value ? "" : definition.value;
        }
        render();
      });
      return button;
    }));
    render();
  };

  windowObject.SITE_CONTENT = Object.freeze({ events: events, projects: projects });
  windowObject.SiteContent = Object.freeze({
    STATUSES: STATUSES,
    findEvent: findEvent,
    findProject: findProject,
    resolveStatus: resolveStatus,
    statusLabel: statusLabel,
    eventLink: eventLink,
    isRegistrationOpen: function (eventId) {
      return resolveStatus(findEvent(eventId)) === "registration_open";
    },
    isCountdownActive: function (eventId) {
      const status = resolveStatus(findEvent(eventId));
      return status === "upcoming" || status === "registration_open" || status === "registration_closed";
    },
    applyEventState: applyEventState,
    applyProjectArchive: applyProjectArchive
  });

  const run = function () {
    applyEventState(windowObject.document);
    applyProjectArchive(windowObject.document);
    // Summary links depend on published news, which may load asynchronously.
    Promise.resolve(windowObject.NEWS_READY).then(function () {
      applyEventState(windowObject.document);
    });
  };

  if (windowObject.document) {
    if (windowObject.document.readyState === "loading") {
      windowObject.document.addEventListener("DOMContentLoaded", run, { once: true });
    } else {
      run();
    }
  }
})(window);
