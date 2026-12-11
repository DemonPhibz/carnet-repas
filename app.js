(() => {
  "use strict";

  const STORAGE_KEY_CFG = "carnet_repas_github_cfg_v1";
  const STORAGE_KEY_PREFS = "carnet_repas_prefs_v1";
  const STORAGE_KEY_GEMINI = "carnet_repas_gemini_key_v1";

  const DEFAULT_AISLES = [
    "Fruits & légumes",
    "Viande & poisson",
    "Frais & crèmerie",
    "Épicerie",
    "Surgelés",
    "Autres",
  ];

  // Cycle standard du vendredi soir au vendredi midi
  const DAY_GROUPS = [
    { label: "Vendredi", sub: "Début de semaine", slots: [{ key: "ven_soir", period: "Soir" }] },
    {
      label: "Samedi",
      sub: "Week-end",
      slots: [
        { key: "sam_midi", period: "Midi" },
        { key: "sam_soir", period: "Soir" },
      ],
    },
    {
      label: "Dimanche",
      sub: "Week-end",
      slots: [
        { key: "dim_midi", period: "Midi" },
        { key: "dim_soir", period: "Soir" },
      ],
    },
    {
      label: "Lundi",
      sub: "Semaine",
      slots: [
        { key: "lun_midi", period: "Midi" },
        { key: "lun_soir", period: "Soir" },
      ],
    },
    {
      label: "Mardi",
      sub: "Semaine",
      slots: [
        { key: "mar_midi", period: "Midi" },
        { key: "mar_soir", period: "Soir" },
      ],
    },
    {
      label: "Mercredi",
      sub: "Semaine",
      slots: [
        { key: "mer_midi", period: "Midi" },
        { key: "mer_soir", period: "Soir" },
      ],
    },
    {
      label: "Jeudi",
      sub: "Semaine",
      slots: [
        { key: "jeu_midi", period: "Midi" },
        { key: "jeu_soir", period: "Soir" },
      ],
    },
    { label: "Vendredi", sub: "Fin de semaine", slots: [{ key: "ven_midi", period: "Midi" }] },
  ];

  const ALL_SLOTS = DAY_GROUPS.flatMap((g) =>
    g.slots.map((s) => ({
      key: s.key,
      day: g.label,
      period: s.period,
      label: `${g.label} · ${s.period}`,
    }))
  );

  // ==================== ÉTAT GLOBAL ====================
  const state = {
    mode: "none", // "github" | "local" | "none"
    cfg: {
      owner: "",
      repo: "carnet-repas-data",
      branch: "main",
      path: "carnet-repas.json",
      token: "",
    },
    prefs: {
      autosave: true,
      hideChecked: false,
    },
    sha: null,
    dirty: false,
    saving: false,
    saveTimer: null,
    data: null,
    activeView: "planning",
    activeWeek: null,
    recipeFilters: {
      search: "",
      origin: "perso",
      audience: "all",
      tag: "",
    },
    slotModalContext: null, // { weekKey, slotKey }
    imageCache: new Map(), // imgKey -> data:image/jpeg;base64,...
    imageMissing: new Set(),
    imagePending: new Map(),
    pendingPhotoDataUrl: null,
    pendingPhotoUrl: null,
    pendingPhotoRemoved: false,
    geminiKey: "",
    scanPhotoDataUrl: null,
    scanThumbDataUrl: null,
    scanAnalysis: null,
    scanContextNotes: [],
  };

  // ==================== UTILITAIRES ====================
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function capitalize(str) {
    if (!str) return "";
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  function detectDefaultOwner() {
    const host = window.location.hostname || "";
    const match = host.match(/^([a-z0-9-]+)\.github\.io$/i);
    return match ? match[1] : "";
  }

  function decodeBase64Utf8(base64) {
    const cleaned = base64.replace(/\s+/g, "");
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  function encodeBase64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function getWeekKeys() {
    if (!state.data || !state.data.weeks) return [];
    return Object.keys(state.data.weeks);
  }

  function formatWeekLabel(key) {
    if (!key) return "";
    if (key === "both") return "Les deux semaines";
    if (key.toLowerCase() === "sans") return "Semaine sans";
    return `Semaine ${capitalize(key)}`;
  }

  function formatAudienceBadge(audience) {
    if (!audience || audience === "both") return "Les deux";
    if (audience.toLowerCase() === "sans") return "Sans";
    return capitalize(audience);
  }

  function normalizeText(str) {
    return String(str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();
  }

  function showToast(message, type = "") {
    const container = $("toast-container");
    const el = document.createElement("div");
    el.className = `toast ${type ? `toast--${type}` : ""}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(6px)";
      el.style.transition = "opacity 200ms ease, transform 200ms ease";
      setTimeout(() => el.remove(), 220);
    }, 3000);
  }

  function normalizeData(raw) {
    const data = raw && typeof raw === "object" ? raw : {};
    if (!Array.isArray(data.dishes)) data.dishes = [];
    if (!data.weeks || typeof data.weeks !== "object") {
      data.weeks = { semaine_a: {}, semaine_b: {} };
    }
    if (!data.shoppingScope) data.shoppingScope = "both";
    if (!Array.isArray(data.extraShopping)) data.extraShopping = [];
    if (!data.checkedShopping || typeof data.checkedShopping !== "object") {
      data.checkedShopping = {};
    }
    if (!Array.isArray(data.archives)) data.archives = [];
    if (!Array.isArray(data.nutritionLog)) data.nutritionLog = [];
    if (!Array.isArray(data.sportLog)) data.sportLog = [];
    if (!data.nutritionGoals || typeof data.nutritionGoals !== "object") {
      data.nutritionGoals = { calories: 2000, proteins: 90 };
    } else {
      data.nutritionGoals.calories = Number(data.nutritionGoals.calories) || 2000;
      data.nutritionGoals.proteins = Number(data.nutritionGoals.proteins) || 90;
    }
    if (!data.fileUpdatedAt) data.fileUpdatedAt = Date.now();

    for (const wk of Object.keys(data.weeks)) {
      if (!data.weeks[wk] || typeof data.weeks[wk] !== "object") {
        data.weeks[wk] = {};
      }
      for (const slot of ALL_SLOTS) {
        if (!data.weeks[wk][slot.key]) {
          data.weeks[wk][slot.key] = { type: "empty" };
        }
      }
    }
    return data;
  }

  // ==================== PERSISTANCE LOCALE & GITHUB ====================
  function loadSavedConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY_CFG) || "null");
      if (saved && typeof saved === "object") {
        state.cfg = {
          owner: saved.owner || detectDefaultOwner(),
          repo: saved.repo || "carnet-repas-data",
          branch: saved.branch || "main",
          path: saved.path || "carnet-repas.json",
          token: saved.token || "",
        };
      } else {
        state.cfg.owner = detectDefaultOwner();
      }
    } catch {
      state.cfg.owner = detectDefaultOwner();
    }

    try {
      const prefs = JSON.parse(localStorage.getItem(STORAGE_KEY_PREFS) || "null");
      if (prefs && typeof prefs === "object") {
        state.prefs.autosave = prefs.autosave !== false;
        state.prefs.hideChecked = Boolean(prefs.hideChecked);
      }
    } catch {
      // keep defaults
    }

    try {
      state.geminiKey = localStorage.getItem(STORAGE_KEY_GEMINI) || "";
    } catch {
      state.geminiKey = "";
    }
  }

  function saveConfig() {
    localStorage.setItem(STORAGE_KEY_CFG, JSON.stringify(state.cfg));
  }

  function savePrefs() {
    localStorage.setItem(STORAGE_KEY_PREFS, JSON.stringify(state.prefs));
  }

  function clearSavedConfig() {
    localStorage.removeItem(STORAGE_KEY_CFG);
    state.cfg.token = "";
    state.sha = null;
    state.mode = "none";
  }

  function githubHeaders(token) {
    return {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }

  async function fetchFromGitHub(cfg) {
    const owner = encodeURIComponent(cfg.owner.trim());
    const repo = encodeURIComponent(cfg.repo.trim());
    const path = cfg.path
      .trim()
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    const branch = encodeURIComponent(cfg.branch.trim() || "main");
    const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${branch}&_t=${Date.now()}`;

    const res = await fetch(url, {
      method: "GET",
      headers: githubHeaders(cfg.token.trim()),
      cache: "no-store",
    });

    if (!res.ok) {
      if (res.status === 401) {
        throw new Error("Jeton invalide ou expiré (401). Vérifiez que vous avez bien copié le jeton en entier.");
      }
      if (res.status === 403) {
        throw new Error("Accès refusé (403). Vérifiez que le jeton a bien accès à « carnet-repas-data » avec Contents : Read and write.");
      }
      if (res.status === 404) {
        throw new Error("Dépôt ou fichier introuvable (404). Vérifiez le nom du compte, du dépôt privé et du fichier JSON.");
      }
      throw new Error(`Erreur GitHub (${res.status}) lors du chargement.`);
    }

    const payload = await res.json();
    if (!payload.content) {
      throw new Error("Le fichier récupéré depuis GitHub est vide ou illisible.");
    }
    const text = decodeBase64Utf8(payload.content);
    const parsed = JSON.parse(text);
    return { data: normalizeData(parsed), sha: payload.sha };
  }

  async function pushToGitHub({ force = false } = {}) {
    if (state.mode !== "github" || !state.data) return;
    if (state.saving) return;

    state.saving = true;
    updateSyncStatus("saving", "Sauvegarde…");

    try {
      const cfg = state.cfg;
      const owner = encodeURIComponent(cfg.owner.trim());
      const repo = encodeURIComponent(cfg.repo.trim());
      const path = cfg.path
        .trim()
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const branch = cfg.branch.trim() || "main";

      let targetSha = state.sha;
      if (force) {
        const latest = await fetchFromGitHub(cfg);
        targetSha = latest.sha;
      }

      state.data.fileUpdatedAt = Date.now();
      const jsonString = JSON.stringify(state.data, null, 2) + "\n";

      const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}`;
      const res = await fetch(url, {
        method: "PUT",
        headers: {
          ...githubHeaders(cfg.token.trim()),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: `Mise à jour Carnet Repas (${new Date().toLocaleString("fr-FR")})`,
          content: encodeBase64Utf8(jsonString),
          sha: targetSha,
          branch,
        }),
      });

      if (res.status === 409) {
        $("conflict-banner").hidden = false;
        updateSyncStatus("error", "Conflit détecté");
        showToast("Le fichier a été modifié sur un autre appareil.", "error");
        return;
      }

      if (!res.ok) {
        if (res.status === 403 || res.status === 401) {
          throw new Error("Permission d'écriture refusée. Vérifiez que Contents est bien en Read and write.");
        }
        throw new Error(`Erreur GitHub (${res.status}) lors de l'enregistrement.`);
      }

      const result = await res.json();
      state.sha = result.content.sha;
      state.dirty = false;
      $("conflict-banner").hidden = true;
      updateSyncStatus("ok", "Synchronisé");
    } catch (err) {
      updateSyncStatus("error", "Erreur synchro");
      showToast(err.message || "Impossible d'enregistrer sur GitHub.", "error");
    } finally {
      state.saving = false;
    }
  }

  function markDirty() {
    state.dirty = true;
    state.data.fileUpdatedAt = Date.now();
    if (state.mode === "github") {
      updateSyncStatus("dirty", "Modifications…");
      if (state.prefs.autosave) {
        clearTimeout(state.saveTimer);
        state.saveTimer = setTimeout(() => {
          pushToGitHub();
        }, 1200);
      }
    } else {
      updateSyncStatus("local", "Mode local (non enregistré)");
    }
  }

  function updateSyncStatus(kind, label) {
    const pill = $("sync-status");
    const text = $("sync-status-text");
    pill.className = `sync-pill sync-pill--${kind}`;
    text.textContent = label;
  }

  // ==================== RENDU GLOBAL ====================
  function openApp() {
    $("auth-screen").hidden = true;
    $("app-shell").hidden = false;
    const keys = getWeekKeys();
    if (!state.activeWeek || !keys.includes(state.activeWeek)) {
      state.activeWeek = keys[0] || null;
    }
    $("toggle-hide-checked").checked = state.prefs.hideChecked;
    $("toggle-autosave").checked = state.prefs.autosave;
    renderAll();
  }

  function renderAll() {
    if (!state.data) return;
    renderNavBadges();
    renderPlanning();
    renderRecipes();
    renderShopping();
    renderNutrition();
    renderArchives();
  }

  const ONE_MONTH_MS = 30 * 24 * 60 * 60 * 1000;

  function getPlannedDishIds() {
    const ids = new Set();
    if (!state.data || !state.data.weeks) return ids;
    Object.values(state.data.weeks).forEach((week) => {
      if (!week || typeof week !== "object") return;
      Object.values(week).forEach((slot) => {
        if (slot && slot.type === "dish" && slot.dishId) ids.add(slot.dishId);
      });
    });
    return ids;
  }

  function isDishArchived(dish, plannedIds = null) {
    if (!dish) return false;
    if (dish.favorite) return false;
    const activeSet = plannedIds || getPlannedDishIds();
    if (activeSet.has(dish.id)) return false;
    if (dish.archived === true) return true;
    if (dish.manualQuick) {
      const refTime = Number(dish.lastUsedAt || dish.createdAt || 0);
      if (refTime > 0 && Date.now() - refTime >= ONE_MONTH_MS) {
        return true;
      }
    }
    return false;
  }

  function renderNavBadges() {
    const plannedIds = getPlannedDishIds();
    const activeDishes = state.data.dishes.filter((d) => !isDishArchived(d, plannedIds)).length;
    $("nav-recipes-count").textContent = String(activeDishes);
    const items = computeShoppingItems();
    const unchecked = items.filter((item) => !state.data.checkedShopping[item.key]).length;
    $("nav-shopping-count").textContent = String(unchecked);
  }

  function switchView(viewName) {
    state.activeView = viewName;
    document.querySelectorAll(".view").forEach((sec) => {
      const active = sec.id === `view-${viewName}`;
      sec.hidden = !active;
      sec.classList.toggle("is-active", active);
    });
    document.querySelectorAll("[data-view]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.view === viewName);
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function getDishById(id) {
    return state.data.dishes.find((d) => d.id === id) || null;
  }

  // ==================== VUE 1 : PLANNING ====================
  function renderPlanning() {
    const weekKeys = getWeekKeys();
    const switcher = $("week-switcher");
    switcher.innerHTML = weekKeys
      .map(
        (wk) => `
      <button type="button" class="seg-btn ${wk === state.activeWeek ? "is-active" : ""}" role="tab" aria-selected="${wk === state.activeWeek}" data-week="${escapeHtml(wk)}">
        ${escapeHtml(formatWeekLabel(wk))}
      </button>`
      )
      .join("");

    const weekData = state.data.weeks[state.activeWeek] || {};
    let plannedCount = 0;
    let outCount = 0;
    let emptyCount = 0;

    ALL_SLOTS.forEach(({ key }) => {
      const slot = weekData[key] || { type: "empty" };
      if (slot.type === "dish" && slot.dishId) plannedCount += 1;
      else if (slot.type === "out") outCount += 1;
      else emptyCount += 1;
    });

    $("week-summary").innerHTML = `
      <span class="summary-chip">${plannedCount} repas prévus</span>
      <span>${outCount} extérieurs · ${emptyCount} libres</span>
    `;

    const moonIcon = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`;
    const sunIcon = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`;

    const colHeadersHtml = `
      <div class="planning-col-header planning-col-header--soir">${moonIcon}<span>Soir</span></div>
      <div class="planning-col-header planning-col-header--midi">${sunIcon}<span>Midi</span></div>
    `;

    const cardsHtml = ALL_SLOTS.map(({ key, day, period }) => {
      const slot = weekData[key] || { type: "empty" };
      const isSoir = period === "Soir";
      let stateClass = "meal-card--empty";
      let bodyHtml = "";
      let rightMeta = "";

      if (slot.type === "dish" && slot.dishId) {
        const dish = getDishById(slot.dishId);
        if (dish) {
          stateClass = "meal-card--dish";
          rightMeta = dish.time ? `<span class="slot-time">${escapeHtml(dish.time)} min</span>` : "";
          const tagsHtml = (dish.tags || [])
            .slice(0, 3)
            .map((t) => `<span class="tag">${escapeHtml(t)}</span>`)
            .join("");

          const cachedUrl = dish.imgKey ? state.imageCache.get(dish.imgKey) : null;
          const canFetch = Boolean(dish.imgKey && state.mode === "github" && !state.imageMissing.has(dish.imgKey));
          let thumbHtml = "";
          if (cachedUrl) {
            thumbHtml = `
              <div class="meal-thumb has-photo">
                <img class="meal-thumb-img" src="${cachedUrl}" alt="${escapeHtml(dish.name)}" />
              </div>
            `;
          } else if (canFetch) {
            thumbHtml = `
              <div class="meal-thumb meal-thumb--loading" data-img-key="${escapeHtml(dish.imgKey)}" data-dish-name="${escapeHtml(dish.name)}"></div>
            `;
          } else if (dish.imgUrl) {
            thumbHtml = `
              <div class="meal-thumb has-photo">
                <img class="meal-thumb-img" src="${escapeHtml(dish.imgUrl)}" alt="${escapeHtml(dish.name)}" loading="lazy" referrerpolicy="no-referrer" />
              </div>
            `;
          }

          bodyHtml = `
            <div class="meal-card-content">
              ${thumbHtml}
              <div class="meal-card-info">
                <div class="slot-dish-name">${escapeHtml(dish.name)}</div>
                ${dish.notes ? `<p class="meal-card-desc">${escapeHtml(dish.notes)}</p>` : ""}
                ${slot.note ? `<div class="slot-note">Note : ${escapeHtml(slot.note)}</div>` : ""}
                ${tagsHtml ? `<div class="slot-tags">${tagsHtml}</div>` : ""}
              </div>
            </div>
          `;
        } else {
          bodyHtml = `<div class="slot-state-empty">Plat supprimé — choisir un autre plat</div>`;
        }
      } else if (slot.type === "out") {
        stateClass = "meal-card--out";
        bodyHtml = `
          <div class="slot-state-out">À l'extérieur / pas de cuisine</div>
          ${slot.note ? `<div class="slot-note">${escapeHtml(slot.note)}</div>` : ""}
        `;
      } else {
        bodyHtml = `<div class="slot-state-empty">+ Choisir un repas</div>`;
      }

      const canClean = slot.type !== "empty";
      const footerHtml = canClean
        ? `
          <div class="meal-card-footer">
            <button type="button" class="meal-clean-btn" data-clear-slot="${escapeHtml(key)}" title="Vider ce créneau">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>
              <span>Clean</span>
            </button>
          </div>
        `
        : "";

      return `
        <article class="meal-card ${isSoir ? "meal-card--soir" : "meal-card--midi"} ${stateClass}">
          <button type="button" class="meal-card-main" data-slot-key="${escapeHtml(key)}">
            <div class="meal-card-header">
              <span class="meal-card-day">
                ${isSoir ? moonIcon : sunIcon}
                <span>${escapeHtml(day)}</span>
                <span class="meal-card-period">${escapeHtml(period)}</span>
              </span>
              ${rightMeta}
            </div>
            <div class="meal-card-body">
              ${bodyHtml}
            </div>
          </button>
          ${footerHtml}
        </article>
      `;
    }).join("");

    const grid = $("planning-grid");
    grid.innerHTML = colHeadersHtml + cardsHtml;
    hydratePlanningImages();
  }

  let pendingQuickDishPhotoDataUrl = null;

  function resetSlotQuickCreateForm() {
    pendingQuickDishPhotoDataUrl = null;
    $("quick-dish-desc").value = "";
    $("quick-dish-photo-input").value = "";
    $("quick-dish-photo-name").textContent = "";
    $("quick-dish-status").hidden = true;
    $("quick-dish-status").textContent = "";
    $("quick-dish-use-ai").checked = true;
  }

  function openSlotModal(weekKey, slotKey) {
    state.slotModalContext = { weekKey, slotKey };
    const slotInfo = ALL_SLOTS.find((s) => s.key === slotKey);
    const current = (state.data.weeks[weekKey] && state.data.weeks[weekKey][slotKey]) || { type: "empty" };

    resetSlotQuickCreateForm();
    $("modal-slot-title").textContent = slotInfo ? slotInfo.label : slotKey;
    $("modal-slot-subtitle").textContent = formatWeekLabel(weekKey);
    $("slot-note-input").value = current.note || "";
    $("slot-note-details").open = Boolean(current.note);
    $("slot-dish-search").value = "";
    $("slot-match-week").checked = true;

    renderSlotDishOptions();
    $("modal-slot").hidden = false;
  }

  function renderSlotDishOptions() {
    if (!state.slotModalContext) return;
    const { weekKey, slotKey } = state.slotModalContext;
    const current = (state.data.weeks[weekKey] && state.data.weeks[weekKey][slotKey]) || { type: "empty" };
    const q = normalizeText($("slot-dish-search").value);
    const matchWeek = $("slot-match-week").checked;
    const plannedIds = getPlannedDishIds();

    const dishes = state.data.dishes
      .filter((dish) => {
        const archived = isDishArchived(dish, plannedIds);
        if (archived && !q) return false;
        if (matchWeek && dish.audience && dish.audience !== "both" && dish.audience !== weekKey) {
          return false;
        }
        if (!q) return true;
        const hay = normalizeText(
          `${dish.name} ${(dish.tags || []).join(" ")} ${dish.notes || ""} ${(dish.ingredients || [])
            .map((i) => i.name)
            .join(" ")}`
        );
        return hay.includes(q);
      })
      .sort((a, b) => {
        const archDiff = Number(isDishArchived(a, plannedIds)) - Number(isDishArchived(b, plannedIds));
        if (archDiff !== 0) return archDiff;
        return Number(Boolean(b.favorite)) - Number(Boolean(a.favorite));
      });

    const listEl = $("slot-dish-list");
    if (!dishes.length) {
      listEl.innerHTML = `<div class="empty-state"><p>Aucun plat ne correspond à ce filtre. Tapez-le directement dans « Ajouter un nouveau repas à la main » ci-dessus ou décochez « Adaptés à cette semaine ».</p></div>`;
      return;
    }

    listEl.innerHTML = dishes
      .map((dish) => {
        const selected = current.type === "dish" && current.dishId === dish.id;
        const archived = isDishArchived(dish, plannedIds);
        const originLabel = archived ? "Archivé" : dish.origin === "idee" ? "Inspiration" : "Mon plat";
        const favPrefix = dish.favorite ? "★ " : "";
        return `
          <button type="button" class="slot-dish-option ${selected ? "is-selected" : ""}" data-pick-dish="${escapeHtml(dish.id)}">
            <div>
              <div class="slot-dish-option-title">${favPrefix}${escapeHtml(dish.name)}</div>
              <div class="slot-dish-option-meta">
                ${escapeHtml(originLabel)} · ${escapeHtml(formatAudienceBadge(dish.audience))}${dish.time ? ` · ${escapeHtml(dish.time)} min` : ""}
              </div>
            </div>
            <span class="badge ${archived ? "badge--archived" : dish.origin === "idee" ? "badge--idee" : "badge--perso"}">
              ${selected ? "Sélectionné" : "Choisir"}
            </span>
          </button>
        `;
      })
      .join("");
  }

  function setSlotValue(weekKey, slotKey, newSlot) {
    if (!state.data.weeks[weekKey]) state.data.weeks[weekKey] = {};
    const prev = state.data.weeks[weekKey][slotKey];

    // Met à jour les compteurs et la date de dernière utilisation
    if (prev && prev.type === "dish" && prev.dishId && prev.dishId !== newSlot.dishId) {
      const oldDish = getDishById(prev.dishId);
      if (oldDish && oldDish.counts && typeof oldDish.counts[weekKey] === "number" && oldDish.counts[weekKey] > 0) {
        oldDish.counts[weekKey] -= 1;
      }
    }
    if (newSlot.type === "dish" && newSlot.dishId) {
      const dish = getDishById(newSlot.dishId);
      if (dish) {
        dish.lastUsedAt = Date.now();
        dish.archived = false;
        if (!prev || prev.dishId !== newSlot.dishId) {
          if (!dish.counts || typeof dish.counts !== "object") dish.counts = {};
          dish.counts[weekKey] = (dish.counts[weekKey] || 0) + 1;
        }
      }
    }

    state.data.weeks[weekKey][slotKey] = newSlot;
    markDirty();
    renderAll();
  }

  // ==================== IMAGES PRIVÉES (DÉPÔT DATA) ====================
  const RECIPE_PLACEHOLDER_ICON = `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 17h18"/><path d="M5 17a7 7 0 0 1 14 0"/><path d="M12 10V7"/><path d="M10 7h4"/></svg>`;

  function slugifyImageKey(name) {
    const base = normalizeText(name)
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32);
    return base ? `${base}_${Date.now().toString(36)}` : `plat_${Date.now().toString(36)}`;
  }

  async function fetchDishImage(imgKey) {
    if (!imgKey || state.mode !== "github") return null;
    if (state.imageCache.has(imgKey)) return state.imageCache.get(imgKey);
    if (state.imageMissing.has(imgKey)) return null;
    if (state.imagePending.has(imgKey)) return state.imagePending.get(imgKey);

    const promise = (async () => {
      try {
        const owner = encodeURIComponent(state.cfg.owner.trim());
        const repo = encodeURIComponent(state.cfg.repo.trim());
        const branch = encodeURIComponent(state.cfg.branch.trim() || "main");
        const safeKey = encodeURIComponent(imgKey);
        const url = `https://api.github.com/repos/${owner}/${repo}/contents/images/${safeKey}.jpg?ref=${branch}`;

        const res = await fetch(url, {
          method: "GET",
          headers: githubHeaders(state.cfg.token.trim()),
        });

        if (!res.ok) {
          state.imageMissing.add(imgKey);
          return null;
        }
        const payload = await res.json();
        if (!payload.content) {
          state.imageMissing.add(imgKey);
          return null;
        }
        const b64 = payload.content.replace(/\s+/g, "");
        const dataUrl = `data:image/jpeg;base64,${b64}`;
        state.imageCache.set(imgKey, dataUrl);
        return dataUrl;
      } catch {
        return null;
      } finally {
        state.imagePending.delete(imgKey);
      }
    })();

    state.imagePending.set(imgKey, promise);
    return promise;
  }

  async function uploadDishImageToGitHub(imgKey, dataUrl) {
    if (state.mode !== "github") return;
    const base64Content = dataUrl.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
    const owner = encodeURIComponent(state.cfg.owner.trim());
    const repo = encodeURIComponent(state.cfg.repo.trim());
    const branch = state.cfg.branch.trim() || "main";
    const safeKey = encodeURIComponent(imgKey);
    const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/images/${safeKey}.jpg`;

    let existingSha = null;
    try {
      const checkRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
        method: "GET",
        headers: githubHeaders(state.cfg.token.trim()),
        cache: "no-store",
      });
      if (checkRes.ok) {
        const meta = await checkRes.json();
        existingSha = meta.sha || null;
      }
    } catch {
      // ignore, create fresh
    }

    const body = {
      message: `Photo recette : ${imgKey}`,
      content: base64Content,
      branch,
    };
    if (existingSha) body.sha = existingSha;

    const putRes = await fetch(apiUrl, {
      method: "PUT",
      headers: {
        ...githubHeaders(state.cfg.token.trim()),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    if (!putRes.ok) {
      throw new Error(`Impossible d'enregistrer la photo (${putRes.status}).`);
    }

    state.imageCache.set(imgKey, dataUrl);
    state.imageMissing.delete(imgKey);
  }

  function resizeImageFileToDataUrl(file, maxW = 720, maxH = 480) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Lecture de l'image impossible."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Format d'image non pris en charge."));
        img.onload = () => {
          const ratio = Math.min(maxW / img.width, maxH / img.height, 1);
          const w = Math.max(1, Math.round(img.width * ratio));
          const h = Math.max(1, Math.round(img.height * ratio));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL("image/jpeg", 0.82));
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  }

  async function hydratePlanningImages() {
    const slots = Array.from(document.querySelectorAll("#planning-grid .meal-thumb[data-img-key]"));
    if (!slots.length) return;

    const concurrency = 4;
    let cursor = 0;

    async function worker() {
      while (cursor < slots.length) {
        const el = slots[cursor++];
        const key = el.dataset.imgKey;
        if (!key) continue;

        const dataUrl = await fetchDishImage(key);
        if (!el.isConnected) continue;
        el.classList.remove("meal-thumb--loading");

        if (dataUrl) {
          const img = document.createElement("img");
          img.className = "meal-thumb-img";
          img.alt = el.dataset.dishName || "";
          img.src = dataUrl;
          el.prepend(img);
          requestAnimationFrame(() => el.classList.add("has-photo"));
        } else {
          el.remove();
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, slots.length) }, () => worker()));
  }

  async function hydrateRecipeImages() {
    const slots = Array.from(document.querySelectorAll("#recipes-grid .recipe-media[data-img-key]"));
    if (!slots.length) return;

    const concurrency = 4;
    let cursor = 0;

    async function worker() {
      while (cursor < slots.length) {
        const el = slots[cursor++];
        const key = el.dataset.imgKey;
        if (!key) continue;

        const dataUrl = await fetchDishImage(key);
        if (!el.isConnected) continue;
        el.classList.remove("recipe-media--loading");

        if (dataUrl) {
          const img = document.createElement("img");
          img.className = "recipe-photo";
          img.alt = el.dataset.dishName || "";
          img.src = dataUrl;
          const placeholder = el.querySelector(".recipe-placeholder");
          if (placeholder) placeholder.remove();
          el.prepend(img);
          requestAnimationFrame(() => el.classList.add("has-photo"));
        } else {
          el.classList.add("recipe-media--placeholder");
          if (!el.querySelector(".recipe-placeholder")) {
            const ph = document.createElement("div");
            ph.className = "recipe-placeholder";
            ph.innerHTML = `${RECIPE_PLACEHOLDER_ICON}<span>Photo à ajouter</span>`;
            el.prepend(ph);
          }
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, slots.length) }, () => worker()));
  }

  // ==================== VUE 2 : RECETTES ====================
  const STAR_ICON = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;

  function getDishUsageTotal(dish) {
    return Object.values(dish.counts || {}).reduce((acc, v) => acc + (Number(v) || 0), 0);
  }

  // ==================== CRÉATION RAPIDE DE RECETTE (IA + PHOTO) ====================
  function createPastelDishCardDataUrl(dishName, tags = []) {
    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 480;
    const ctx = canvas.getContext("2d");

    // Fond lin / bleu eau / vert d'eau pastel
    const bg = ctx.createLinearGradient(0, 0, 720, 480);
    bg.addColorStop(0, "#e6f4f6");
    bg.addColorStop(0.55, "#eef7f5");
    bg.addColorStop(1, "#dff2ea");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 720, 480);

    // Halos aquarelle pastel
    const halo1 = ctx.createRadialGradient(170, 120, 20, 170, 120, 260);
    halo1.addColorStop(0, "rgba(118, 194, 204, 0.28)");
    halo1.addColorStop(1, "rgba(118, 194, 204, 0)");
    ctx.fillStyle = halo1;
    ctx.fillRect(0, 0, 720, 480);

    const halo2 = ctx.createRadialGradient(560, 360, 20, 560, 360, 270);
    halo2.addColorStop(0, "rgba(104, 184, 162, 0.28)");
    halo2.addColorStop(1, "rgba(104, 184, 162, 0)");
    ctx.fillStyle = halo2;
    ctx.fillRect(0, 0, 720, 480);

    // Assiette céramique artisanale centrée
    ctx.save();
    ctx.shadowColor = "rgba(23, 50, 54, 0.10)";
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 10;
    ctx.beginPath();
    ctx.arc(360, 222, 132, 0, Math.PI * 2);
    ctx.fillStyle = "#fafefd";
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(360, 222, 132, 0, Math.PI * 2);
    ctx.strokeStyle = "#c3deda";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(360, 222, 98, 0, Math.PI * 2);
    ctx.strokeStyle = "#d9ece9";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Emblème culinaire fin (fourchette + brin d'herbe)
    ctx.strokeStyle = "#2e8b94";
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Cloche / bol minimaliste
    ctx.beginPath();
    ctx.arc(360, 232, 46, Math.PI, 0, false);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(300, 232);
    ctx.lineTo(420, 232);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(360, 178, 7, 0, Math.PI * 2);
    ctx.fillStyle = "#388b73";
    ctx.fill();

    // Petite vapeur douce
    ctx.strokeStyle = "#5aa89a";
    ctx.lineWidth = 3.5;
    [338, 360, 382].forEach((x, idx) => {
      ctx.beginPath();
      ctx.moveTo(x, 162 - (idx === 1 ? 6 : 0));
      ctx.quadraticCurveTo(x - 6, 150, x + 2, 138 - (idx === 1 ? 4 : 0));
      ctx.stroke();
    });

    // Titre du plat discret en bas de l'illustration
    const title = String(dishName || "Nouveau plat").trim();
    ctx.fillStyle = "#173236";
    ctx.font = '600 24px Georgia, "Times New Roman", serif';
    ctx.textAlign = "center";
    const clipped = title.length > 40 ? `${title.slice(0, 39)}…` : title;
    ctx.fillText(clipped, 360, 412);

    if (tags && tags.length) {
      ctx.fillStyle = "#4c6d73";
      ctx.font = '600 15px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(tags.slice(0, 3).map((t) => `#${t}`).join("   "), 360, 444);
    }

    return canvas.toDataURL("image/jpeg", 0.85);
  }

  async function enrichDishWithGemini(description) {
    const apiKey = (state.geminiKey || "").replace(/\s+/g, "");
    if (!apiKey) return null;

    const prompt = [
      "Tu es un assistant cuisine français. À partir du titre de repas saisi par l'utilisateur, génère uniquement les ingrédients pour la liste de courses, le temps estimé, des étiquettes courtes et une requête photo en anglais.",
      `Titre exact saisi par l'utilisateur : "${description}"`,
      "IMPORTANT : si l'utilisateur mentionne congelé / surgelé / en boîte / déjà prêt, conserve bien cette indication sur l'ingrédient correspondant (et utilise le rayon Surgelés si adapté).",
      `Rayons autorisés pour aisle : ${DEFAULT_AISLES.join(", ")}.`,
      'Réponds UNIQUEMENT en JSON strict : {"notes":"","time":25,"tags":["rapide"],"photoQuery":"3 to 5 English words for a food photo search","ingredients":[{"name":"Ingrédient","qty":"200 g","aisle":"Fruits & légumes"}]}',
    ].join("\n");

    const models = (await discoverGeminiModels(apiKey)).slice(0, 3);
    for (const model of models) {
      try {
        const useFastThinking = /gemini-(2\.5|3|4)/i.test(model);
        let res = await callGeminiOnce(apiKey, model, prompt, null, useFastThinking);
        if (res.status === 400 && useFastThinking) {
          res = await callGeminiOnce(apiKey, model, prompt, null, false);
        }
        if (!res.ok) continue;
        const payload = await res.json();
        const parts = payload?.candidates?.[0]?.content?.parts || [];
        const rawText = parts.filter((p) => p && !p.thought && p.text).map((p) => p.text).join("\n");
        const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
        const match = cleaned.match(/\{[\s\S]*\}/);
        if (!match) continue;
        const parsed = JSON.parse(match[0]);
        return {
          notes: String(parsed.notes || "").trim(),
          time: Math.max(5, Math.min(240, Math.round(Number(parsed.time) || 25))),
          tags: Array.isArray(parsed.tags) ? parsed.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 4) : [],
          photoQuery: String(parsed.photoQuery || "").trim(),
          ingredients: Array.isArray(parsed.ingredients)
            ? parsed.ingredients
                .filter((i) => i && i.name)
                .map((i) => ({
                  name: String(i.name).trim(),
                  qty: String(i.qty || "").trim(),
                  aisle: DEFAULT_AISLES.includes(i.aisle) ? i.aisle : "Épicerie",
                }))
            : [],
        };
      } catch {
        continue;
      }
    }
    return null;
  }

  // ==================== RECHERCHE AUTOMATIQUE DE VRAIES PHOTOS CULINAIRES ====================
  const FOOD_PHRASES_FR_EN = [
    ["patate douce", "sweet potato"],
    ["pomme de terre", "potato"],
    ["haricot vert", "green beans"],
    ["petit poi", "green peas"],
    ["pois chiche", "chickpea"],
    ["chou fleur", "cauliflower"],
    ["croque monsieur", "croque monsieur"],
    ["hachis parmentier", "shepherds pie"],
    ["pot au feu", "beef stew"],
    ["salade verte", "green salad"],
    ["pate", "pasta"],
    ["viande hachee", "ground beef"],
    ["steak hache", "beef burger"],
    ["filet mignon", "pork tenderloin"],
    ["magret", "duck breast"],
    ["cabillaud", "cod fish"],
    ["colin", "white fish"],
  ];

  const FOOD_WORDS_FR_EN = {
    brocoli: "broccoli",
    viande: "steak",
    boeuf: "beef",
    porc: "pork",
    poulet: "chicken",
    dinde: "turkey",
    veau: "veal",
    agneau: "lamb",
    jambon: "ham",
    lardon: "bacon",
    saucisse: "sausage",
    saumon: "salmon",
    thon: "tuna",
    crevette: "shrimp",
    poisson: "fish",
    oeuf: "eggs",
    omelette: "omelette",
    quiche: "quiche",
    tarte: "savory tart",
    pizza: "pizza",
    burger: "burger",
    salade: "salad",
    soupe: "soup",
    veloute: "cream soup",
    gratin: "gratin",
    lasagne: "lasagna",
    risotto: "risotto",
    riz: "rice",
    semoule: "couscous",
    couscous: "couscous",
    lentille: "lentils",
    curry: "curry",
    wok: "stir fry",
    wrap: "wrap",
    tortilla: "tortilla",
    taco: "tacos",
    crepe: "crepe",
    galette: "buckwheat crepe",
    gaufre: "waffle",
    gnocchi: "gnocchi",
    puree: "mashed potatoes",
    frite: "fries",
    courgette: "zucchini",
    carotte: "carrot",
    tomate: "tomato",
    poireau: "leek",
    epinard: "spinach",
    champignon: "mushroom",
    aubergine: "eggplant",
    poivron: "bell pepper",
    avocat: "avocado",
    oignon: "onion",
    legume: "vegetables",
    fromage: "cheese",
    chevre: "goat cheese",
    mozza: "mozzarella",
    mozzarella: "mozzarella",
    pesto: "pesto",
    bolognaise: "bolognese",
    carbonara: "carbonara",
    ratatouille: "ratatouille",
    blanquette: "stew",
    tartiflette: "tartiflette",
    raclette: "raclette",
    chili: "chili con carne",
    bowl: "bowl",
    poke: "poke bowl",
    nouille: "noodles",
    ramen: "ramen",
    pad: "pad thai",
    polenta: "polenta",
    taboule: "tabbouleh",
    sandwich: "sandwich",
    panini: "panini",
    roti: "roast",
    poelee: "pan fried",
  };

  const FOOD_STOP_WORDS = new Set([
    "de", "du", "des", "la", "le", "les", "et", "au", "aux", "avec", "sans",
    "a", "un", "une", "en", "sur", "maison", "congel", "congele", "congelee",
    "surgele", "frais", "fraiche", "plat", "repas", "midi", "soir", "plus",
  ]);

  function translateDishToEnglishKeywords(text) {
    let cleaned = normalizeText(text)
      .replace(/[+/&,()[\]'"’.:;!?-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return [];

    // Normalise les pluriels simples sur les expressions composées
    const found = [];
    for (const [frPhrase, enPhrase] of FOOD_PHRASES_FR_EN) {
      const pattern = new RegExp(`\\b${frPhrase.replace(/\s+/g, "[sx]?\\s+")}[sx]?\\b`, "g");
      if (pattern.test(cleaned)) {
        found.push(enPhrase);
        cleaned = cleaned.replace(pattern, " ");
      }
    }

    const tokens = cleaned.split(/\s+/).filter((w) => w.length >= 2 && !FOOD_STOP_WORDS.has(w));
    for (const tok of tokens) {
      const stemSimple = tok.replace(/[sx]$/, "");
      if (FOOD_WORDS_FR_EN[tok]) {
        found.push(FOOD_WORDS_FR_EN[tok]);
      } else if (FOOD_WORDS_FR_EN[stemSimple]) {
        found.push(FOOD_WORDS_FR_EN[stemSimple]);
      } else if (/^[a-z]{3,}$/.test(tok)) {
        found.push(tok);
      }
    }
    return Array.from(new Set(found));
  }

  function buildFoodPhotoQueries(dishName, description = "", aiQuery = "") {
    const queries = [];
    if (aiQuery && aiQuery.trim()) {
      queries.push(aiQuery.trim());
    }
    const enTerms = translateDishToEnglishKeywords(`${dishName} ${description}`);
    if (enTerms.length >= 3) {
      queries.push(`${enTerms.slice(0, 3).join(" ")} plate`);
      queries.push(`${enTerms.slice(0, 2).join(" ")} food`);
      queries.push(`${enTerms[0]} ${enTerms[2]} meal`);
    } else if (enTerms.length === 2) {
      queries.push(`${enTerms.join(" ")} dish`);
      queries.push(`${enTerms[0]} meal`);
    } else if (enTerms.length === 1) {
      queries.push(`${enTerms[0]} dish food`);
    }
    const cleanFr = String(dishName || description || "")
      .replace(/[+/&,()[\]]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleanFr) {
      queries.push(`${cleanFr} plat`);
    }
    return Array.from(new Set(queries.filter(Boolean)));
  }

  async function searchOpenverseFoodPhotos(query, limit = 6) {
    try {
      const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&category=photograph&aspect_ratio=wide&page_size=12`;
      const res = await fetchWithTimeout(url, { method: "GET" }, 7000);
      if (!res.ok) return [];
      const data = await res.json();
      const items = Array.isArray(data.results) ? data.results : [];
      const badTitle = /\b(logo|icon|map|diagram|flag|portrait|building|sign|chart|poster|menu|restaurant exterior)\b/i;
      const out = [];
      for (const item of items) {
        if (!item || item.mature) continue;
        const imgUrl = item.thumbnail || item.url;
        if (!imgUrl || !/^https:\/\//i.test(imgUrl)) continue;
        if (/\.(svg|gif|tif|tiff)(\?|$)/i.test(item.url || "")) continue;
        if (item.width && item.width < 300) continue;
        if (item.title && badTitle.test(item.title)) continue;
        out.push({ url: imgUrl, title: item.title || query, source: "openverse" });
        if (out.length >= limit) break;
      }
      return out;
    } catch {
      return [];
    }
  }

  async function searchWikimediaFoodPhotos(query, limit = 6) {
    try {
      const url =
        `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=12` +
        `&gsrsearch=${encodeURIComponent(`${query} filetype:bitmap`)}` +
        `&prop=imageinfo&iiprop=url|mime|dimensions&iiurlwidth=720&format=json&origin=*`;
      const res = await fetchWithTimeout(url, { method: "GET" }, 7000);
      if (!res.ok) return [];
      const data = await res.json();
      const pagesObj = data?.query?.pages;
      if (!pagesObj) return [];
      const pages = Object.values(pagesObj).sort((a, b) => (a.index || 999) - (b.index || 999));
      const badName = /\b(logo|icon|map|diagram|flag|coat_of_arms|portrait|building|street|sign|supermarket|market_stall|farm|field|plant|flower|seed)\b/i;
      const out = [];
      for (const page of pages) {
        const info = page?.imageinfo?.[0];
        if (!info) continue;
        if (!/^image\/(jpeg|png|webp)$/i.test(info.mime || "")) continue;
        const thumb = info.thumburl || info.url;
        if (!thumb || !/^https:\/\//i.test(thumb)) continue;
        if (info.width && info.height && (info.width < 320 || info.width < info.height * 0.7)) continue;
        if (badName.test(page.title || "")) continue;
        out.push({ url: thumb, title: (page.title || "").replace(/^File:/i, ""), source: "wikimedia" });
        if (out.length >= limit) break;
      }
      return out;
    } catch {
      return [];
    }
  }

  async function searchMealDbFoodPhotos(dishName, description = "", limit = 4) {
    const terms = translateDishToEnglishKeywords(`${dishName} ${description}`);
    const candidates = terms.slice(0, 2);
    const out = [];
    for (const term of candidates) {
      const keyword = term.split(" ")[0];
      if (!keyword || keyword.length < 3) continue;
      try {
        const res = await fetchWithTimeout(
          `https://www.themealdb.com/api/json/v1/1/search.php?s=${encodeURIComponent(keyword)}`,
          { method: "GET" },
          5000
        );
        if (!res.ok) continue;
        const data = await res.json();
        const meals = Array.isArray(data.meals) ? data.meals : [];
        for (const m of meals) {
          if (m && m.strMealThumb && /^https:\/\//i.test(m.strMealThumb)) {
            out.push({ url: m.strMealThumb, title: m.strMeal || term, source: "themealdb" });
            if (out.length >= limit) return out;
          }
        }
      } catch {
        continue;
      }
    }
    return out;
  }

  function verifyImageUrlLoadable(url, timeoutMs = 4500) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      const img = new Image();
      img.referrerPolicy = "no-referrer";
      img.onload = () => done(img.naturalWidth >= 120 && img.naturalHeight >= 80);
      img.onerror = () => done(false);
      img.src = url;
    });
  }

  async function findRealFoodPhotos(dishName, description = "", aiQuery = "", maxResults = 6) {
    const queries = buildFoodPhotoQueries(dishName, description, aiQuery);
    const seen = new Set();
    const collected = [];

    const addResults = (list) => {
      for (const item of list) {
        if (!item || !item.url || seen.has(item.url)) continue;
        seen.add(item.url);
        collected.push(item);
        if (collected.length >= maxResults) return true;
      }
      return false;
    };

    for (const q of queries.slice(0, 3)) {
      const [ov, wm] = await Promise.all([
        searchOpenverseFoodPhotos(q, maxResults),
        searchWikimediaFoodPhotos(q, maxResults),
      ]);
      // Alterne Openverse et Wikimedia pour maximiser la diversité et la pertinence
      const maxLen = Math.max(ov.length, wm.length);
      const interleaved = [];
      for (let i = 0; i < maxLen; i++) {
        if (ov[i]) interleaved.push(ov[i]);
        if (wm[i]) interleaved.push(wm[i]);
      }
      if (addResults(interleaved)) break;
    }

    if (collected.length < maxResults) {
      const mealDb = await searchMealDbFoodPhotos(dishName, description, maxResults - collected.length);
      addResults(mealDb);
    }

    return collected.slice(0, maxResults);
  }

  async function pickBestRealFoodPhotoUrl(dishName, description = "", aiQuery = "") {
    const photos = await findRealFoodPhotos(dishName, description, aiQuery, 6);
    for (const photo of photos) {
      const ok = await verifyImageUrlLoadable(photo.url, 4500);
      if (ok) return photo.url;
    }
    return null;
  }

  function buildRecipeCardHtml(dish, { isArchivedView = false } = {}) {
    const isIdea = dish.origin === "idee";
    const isFav = Boolean(dish.favorite);
    const ingNames = (dish.ingredients || []).map((i) => i.name).filter(Boolean);
    const ingPreview = ingNames.length
      ? `<strong>Ingrédients (${ingNames.length}) :</strong> ${escapeHtml(ingNames.slice(0, 5).join(", "))}${ingNames.length > 5 ? "…" : ""}`
      : `<span>Aucun ingrédient listé</span>`;

    const totalCount = getDishUsageTotal(dish);
    const tagsHtml = (dish.tags || [])
      .map((t) => `<span class="tag">#${escapeHtml(t)}</span>`)
      .join("");

    const cachedUrl = dish.imgKey ? state.imageCache.get(dish.imgKey) : null;
    const canFetch = Boolean(dish.imgKey && state.mode === "github" && !state.imageMissing.has(dish.imgKey));
    const timePill = dish.time ? `<span class="recipe-time-pill">${escapeHtml(dish.time)} min</span>` : "";
    const favBtn = `
      <button type="button" class="fav-btn ${isFav ? "is-fav" : ""}" data-toggle-fav="${escapeHtml(dish.id)}" title="${isFav ? "Retirer des favoris" : "Ajouter aux favoris"}" aria-label="${isFav ? "Retirer des favoris" : "Ajouter aux favoris"}" aria-pressed="${isFav}">
        ${STAR_ICON}
      </button>
    `;

    let mediaHtml = "";
    if (cachedUrl) {
      mediaHtml = `
        <div class="recipe-media has-photo">
          <img class="recipe-photo" src="${cachedUrl}" alt="${escapeHtml(dish.name)}" />
          ${favBtn}
          ${timePill}
        </div>
      `;
    } else if (canFetch) {
      mediaHtml = `
        <div class="recipe-media recipe-media--loading" data-img-key="${escapeHtml(dish.imgKey)}" data-dish-name="${escapeHtml(dish.name)}">
          ${favBtn}
          ${timePill}
        </div>
      `;
    } else if (dish.imgUrl) {
      mediaHtml = `
        <div class="recipe-media has-photo">
          <img class="recipe-photo" src="${escapeHtml(dish.imgUrl)}" alt="${escapeHtml(dish.name)}" loading="lazy" referrerpolicy="no-referrer" />
          ${favBtn}
          ${timePill}
        </div>
      `;
    } else {
      mediaHtml = `
        <div class="recipe-media recipe-media--placeholder">
          <div class="recipe-placeholder">${RECIPE_PLACEHOLDER_ICON}<span>Photo à ajouter</span></div>
          ${favBtn}
          ${timePill}
        </div>
      `;
    }

    const actionsHtml = isArchivedView
      ? `
        <button type="button" class="btn btn--soft btn--sm" data-restore-dish="${escapeHtml(dish.id)}">Restaurer</button>
        <button type="button" class="btn btn--ghost btn--sm" data-assign-dish="${escapeHtml(dish.id)}">Planifier</button>
        <button type="button" class="btn btn--ghost btn--sm" data-edit-dish="${escapeHtml(dish.id)}">Modifier</button>
      `
      : `
        <button type="button" class="btn btn--soft btn--sm" data-assign-dish="${escapeHtml(dish.id)}">Planifier</button>
        <button type="button" class="btn btn--ghost btn--sm" data-edit-dish="${escapeHtml(dish.id)}">Modifier</button>
      `;

    return `
      <article class="recipe-card">
        ${mediaHtml}
        <div class="recipe-card-body">
          <div class="recipe-card-top">
            <div class="recipe-badges">
              <span class="badge ${isArchivedView ? "badge--archived" : isIdea ? "badge--idee" : "badge--perso"}">${isArchivedView ? "Archivée (> 1 mois)" : isIdea ? "Inspiration" : "Mon plat"}</span>
              <span class="badge badge--audience">${escapeHtml(formatAudienceBadge(dish.audience))}</span>
            </div>
          </div>

          <h2 class="recipe-title">${escapeHtml(dish.name)}</h2>
          ${dish.notes ? `<p class="recipe-notes">${escapeHtml(dish.notes)}</p>` : ""}
          ${tagsHtml ? `<div class="slot-tags">${tagsHtml}</div>` : ""}
          <div class="recipe-ingredients-preview">${ingPreview}</div>
        </div>

        <div class="recipe-card-footer">
          <span class="recipe-counts">${totalCount > 0 ? `Fait ${totalCount}×` : "Pas encore compté"}</span>
          <div class="recipe-card-actions">
            ${actionsHtml}
          </div>
        </div>
      </article>
    `;
  }

  function renderRecipes() {
    const weekKeys = getWeekKeys();
    const audienceSelect = $("audience-filter");
    const prevVal = state.recipeFilters.audience;
    audienceSelect.innerHTML = `
      <option value="all">Toutes les semaines</option>
      <option value="both">Les deux semaines</option>
      ${weekKeys.map((wk) => `<option value="${escapeHtml(wk)}">${escapeHtml(formatWeekLabel(wk))}</option>`).join("")}
    `;
    audienceSelect.value = prevVal;

    const plannedIds = getPlannedDishIds();
    const archivedCount = state.data.dishes.filter((d) => isDishArchived(d, plannedIds)).length;
    const archCountEl = $("recipes-archived-count");
    if (archCountEl) archCountEl.textContent = String(archivedCount);

    // Synchronise l'onglet actif d'origine
    $("origin-filter")
      .querySelectorAll(".seg-btn")
      .forEach((b) => b.classList.toggle("is-active", b.dataset.origin === state.recipeFilters.origin));

    // Collecte des tags
    const tagSet = new Set();
    state.data.dishes.forEach((d) => (d.tags || []).forEach((t) => tagSet.add(t)));
    const allTags = Array.from(tagSet).sort((a, b) => a.localeCompare(b, "fr"));

    if (state.recipeFilters.tag && !allTags.includes(state.recipeFilters.tag)) {
      state.recipeFilters.tag = "";
    }

    $("tags-filter-bar").innerHTML = allTags.length
      ? `<button type="button" class="tag-filter-btn ${!state.recipeFilters.tag ? "is-active" : ""}" data-tag="">Toutes les étiquettes</button>` +
        allTags
          .map(
            (tag) => `
          <button type="button" class="tag-filter-btn ${state.recipeFilters.tag === tag ? "is-active" : ""}" data-tag="${escapeHtml(tag)}">
            #${escapeHtml(tag)}
          </button>`
          )
          .join("")
      : "";

    const isArchivedTab = state.recipeFilters.origin === "archived";
    const q = normalizeText(state.recipeFilters.search);
    const filtered = state.data.dishes.filter((dish) => {
      const archived = isDishArchived(dish, plannedIds);
      if (isArchivedTab) {
        if (!archived) return false;
      } else {
        if (archived) return false;
        if (state.recipeFilters.origin !== "all" && dish.origin !== state.recipeFilters.origin) {
          return false;
        }
      }
      if (state.recipeFilters.audience !== "all") {
        if (state.recipeFilters.audience === "both") {
          if (dish.audience !== "both") return false;
        } else if (dish.audience !== state.recipeFilters.audience && dish.audience !== "both") {
          return false;
        }
      }
      if (state.recipeFilters.tag && !(dish.tags || []).includes(state.recipeFilters.tag)) {
        return false;
      }
      if (!q) return true;
      const hay = normalizeText(
        `${dish.name} ${dish.notes || ""} ${(dish.tags || []).join(" ")} ${(dish.ingredients || [])
          .map((i) => i.name)
          .join(" ")}`
      );
      return hay.includes(q);
    });

    const container = $("recipes-grid");
    if (!filtered.length) {
      const hasActiveFilters = Boolean(
        state.recipeFilters.search || state.recipeFilters.audience !== "all" || state.recipeFilters.tag
      );
      if (isArchivedTab && !hasActiveFilters) {
        container.innerHTML = `
          <div class="empty-state">
            <h3>Aucune recette archivée</h3>
            <p>Les plats ajoutés à la main depuis le planning (hors favoris) qui ne sont pas recuisinés pendant 1 mois apparaîtront ici automatiquement.</p>
          </div>
        `;
      } else {
        container.innerHTML = `
          <div class="empty-state">
            <h3>Aucune recette trouvée</h3>
            <p>Essayez d'élargir vos filtres ou ajoutez un nouveau plat à votre carnet.</p>
            ${hasActiveFilters ? `<div style="margin-top: 14px;"><button type="button" class="btn btn--soft btn--sm" data-reset-filters>Réinitialiser les filtres</button></div>` : ""}
          </div>
        `;
      }
      return;
    }

    const byUsageThenName = (a, b) => {
      const diff = getDishUsageTotal(b) - getDishUsageTotal(a);
      if (diff !== 0) return diff;
      return (a.name || "").localeCompare(b.name || "", "fr");
    };

    if (isArchivedTab) {
      const sorted = [...filtered].sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
      container.innerHTML = `
        <div class="archives-info-banner">
          Les recettes ajoutées à la main (hors favoris) et inutilisées depuis plus d'un mois sont classées ici automatiquement pour garder votre onglet <strong>Mes plats</strong> bien clair. Cliquez sur <strong>Restaurer</strong> ou <strong>Planifier</strong> pour les remettre en avant.
        </div>
        <div class="recipes-grid">${sorted.map((d) => buildRecipeCardHtml(d, { isArchivedView: true })).join("")}</div>
      `;
    } else if (state.recipeFilters.origin === "perso") {
      const favorites = filtered.filter((d) => Boolean(d.favorite)).sort(byUsageThenName);
      const others = filtered.filter((d) => !d.favorite).sort(byUsageThenName);

      const favoritesBody = favorites.length
        ? `<div class="recipes-grid">${favorites.map((d) => buildRecipeCardHtml(d)).join("")}</div>`
        : `
          <div class="favorites-empty-hint">
            ${STAR_ICON}
            <span>Cliquez sur l'étoile d'un plat ci-dessous pour l'épingler ici dans <strong>Mes favoris</strong>.</span>
          </div>
        `;

      const othersBody = others.length
        ? `<div class="recipes-grid">${others.map((d) => buildRecipeCardHtml(d)).join("")}</div>`
        : `<div class="favorites-empty-hint"><span>Tous vos plats affichés sont déjà épinglés dans vos favoris !</span></div>`;

      container.innerHTML = `
        <div class="recipes-section">
          <div class="recipes-section-header">
            <h2 class="recipes-section-title">
              ${STAR_ICON}
              <span>Mes favoris</span>
              <span class="recipes-section-count">${favorites.length}</span>
            </h2>
          </div>
          ${favoritesBody}
        </div>

        <div class="recipes-divider" role="separator">
          <span class="recipes-divider-pill">Déjà utilisés · Moins récurrents (${others.length})</span>
        </div>

        <div class="recipes-section">
          ${othersBody}
        </div>
      `;
    } else {
      const sorted = [...filtered].sort((a, b) => {
        const favDiff = Number(Boolean(b.favorite)) - Number(Boolean(a.favorite));
        if (favDiff !== 0) return favDiff;
        return byUsageThenName(a, b);
      });
      container.innerHTML = `<div class="recipes-grid">${sorted.map((d) => buildRecipeCardHtml(d)).join("")}</div>`;
    }

    hydrateRecipeImages();
  }

  function populateDishAudienceSelect(selectEl, selectedValue = "both") {
    const weekKeys = getWeekKeys();
    selectEl.innerHTML = `
      <option value="both">Les deux semaines</option>
      ${weekKeys.map((wk) => `<option value="${escapeHtml(wk)}">${escapeHtml(formatWeekLabel(wk))}</option>`).join("")}
    `;
    selectEl.value = selectedValue || "both";
  }

  function createIngredientRow(ing = { name: "", qty: "", aisle: "Fruits & légumes" }) {
    const row = document.createElement("div");
    row.className = "ingredient-row";
    const aisles = Array.from(new Set([...DEFAULT_AISLES, ...(ing.aisle ? [ing.aisle] : [])]));
    row.innerHTML = `
      <input type="text" class="ing-name" placeholder="Ingrédient" value="${escapeHtml(ing.name || "")}" required />
      <input type="text" class="ing-qty" placeholder="Quantité" value="${escapeHtml(ing.qty || "")}" />
      <select class="ing-aisle">
        ${aisles.map((a) => `<option value="${escapeHtml(a)}" ${a === ing.aisle ? "selected" : ""}>${escapeHtml(a)}</option>`).join("")}
      </select>
      <button type="button" class="icon-btn ing-remove" aria-label="Retirer cet ingrédient">✕</button>
    `;
    row.querySelector(".ing-remove").addEventListener("click", () => row.remove());
    return row;
  }

  function updateDishPhotoPreview(urlOrDataUrl) {
    const box = $("dish-photo-preview");
    const removeBtn = $("btn-remove-dish-photo");
    if (urlOrDataUrl) {
      box.innerHTML = `<img src="${escapeHtml(urlOrDataUrl)}" alt="Aperçu" referrerpolicy="no-referrer" />`;
      removeBtn.hidden = false;
    } else {
      box.innerHTML = `<span>Aucune photo</span>`;
      removeBtn.hidden = true;
    }
  }

  async function openDishModal(dishId = null) {
    const dish = dishId ? getDishById(dishId) : null;
    state.pendingPhotoDataUrl = null;
    state.pendingPhotoUrl = null;
    state.pendingPhotoRemoved = false;
    $("dish-photo-input").value = "";
    const suggestionsEl = $("dish-photo-suggestions");
    if (suggestionsEl) {
      suggestionsEl.hidden = true;
      suggestionsEl.innerHTML = "";
    }

    $("modal-dish-title").textContent = dish ? "Modifier le plat" : "Nouveau plat";
    $("dish-id").value = dish ? dish.id : "";
    $("dish-name").value = dish ? dish.name : "";
    $("dish-origin").value = dish ? dish.origin || "perso" : state.recipeFilters.origin === "idee" ? "idee" : "perso";
    populateDishAudienceSelect($("dish-audience"), dish ? dish.audience : "both");
    $("dish-time").value = dish && typeof dish.time === "number" ? dish.time : 25;
    $("dish-tags").value = dish && Array.isArray(dish.tags) ? dish.tags.join(", ") : "";
    $("dish-favorite").checked = Boolean(dish && dish.favorite);
    $("dish-notes").value = dish ? dish.notes || "" : "";
    $("btn-delete-dish").hidden = !dish;

    const list = $("dish-ingredients-list");
    list.innerHTML = "";
    const ingredients = dish && Array.isArray(dish.ingredients) && dish.ingredients.length ? dish.ingredients : [];
    if (ingredients.length) {
      ingredients.forEach((ing) => list.appendChild(createIngredientRow(ing)));
    } else {
      list.appendChild(createIngredientRow());
    }

    updateDishPhotoPreview(dish && !dish.imgKey && dish.imgUrl ? dish.imgUrl : null);
    $("modal-dish").hidden = false;
    $("dish-name").focus();

    if (dish && dish.imgKey) {
      const url = await fetchDishImage(dish.imgKey);
      if (url && !$("modal-dish").hidden && $("dish-id").value === dish.id && !state.pendingPhotoDataUrl && !state.pendingPhotoUrl && !state.pendingPhotoRemoved) {
        updateDishPhotoPreview(url);
      }
    }
  }

  function openAssignModal(dishId) {
    const dish = getDishById(dishId);
    if (!dish) return;
    $("assign-dish-id").value = dish.id;
    $("modal-assign-dish-name").textContent = dish.name;

    const weekKeys = getWeekKeys();
    const weekSelect = $("assign-week");
    weekSelect.innerHTML = weekKeys
      .map((wk) => `<option value="${escapeHtml(wk)}">${escapeHtml(formatWeekLabel(wk))}</option>`)
      .join("");
    if (dish.audience && weekKeys.includes(dish.audience)) {
      weekSelect.value = dish.audience;
    } else if (state.activeWeek) {
      weekSelect.value = state.activeWeek;
    }

    const slotSelect = $("assign-slot");
    slotSelect.innerHTML = ALL_SLOTS.map(
      (s) => `<option value="${escapeHtml(s.key)}">${escapeHtml(s.label)}</option>`
    ).join("");
    $("assign-note").value = "";

    $("modal-assign").hidden = false;
  }

  // ==================== VUE 3 : COURSES ====================
  function combineQuantities(list) {
    const cleaned = list.map((q) => String(q || "").trim()).filter(Boolean);
    if (!cleaned.length) return "";
    if (cleaned.length === 1) return cleaned[0];

    // Tente d'additionner si toutes les quantités partagent la même unité (ex: "400 g" + "600 g" -> "1000 g")
    const parsed = cleaned.map((q) => {
      const m = q.match(/^(\d+(?:[.,]\d+)?)\s*(.*)$/);
      if (!m) return null;
      return { value: parseFloat(m[1].replace(",", ".")), unit: m[2].trim().toLowerCase(), rawUnit: m[2].trim() };
    });

    if (parsed.every((p) => p !== null) && new Set(parsed.map((p) => p.unit)).size === 1) {
      const sum = parsed.reduce((acc, p) => acc + p.value, 0);
      const formatted = Number.isInteger(sum) ? String(sum) : sum.toFixed(1).replace(".", ",");
      return parsed[0].rawUnit ? `${formatted} ${parsed[0].rawUnit}` : formatted;
    }

    return cleaned.join(" + ");
  }

  function computeShoppingItems() {
    const scope = state.data.shoppingScope || "both";
    const weekKeys = scope === "both" ? getWeekKeys() : [scope].filter((k) => state.data.weeks[k]);

    const map = new Map();

    weekKeys.forEach((wk) => {
      const week = state.data.weeks[wk] || {};
      Object.values(week).forEach((slot) => {
        if (!slot || slot.type !== "dish" || !slot.dishId) return;
        const dish = getDishById(slot.dishId);
        if (!dish || !Array.isArray(dish.ingredients)) return;

        dish.ingredients.forEach((ing) => {
          if (!ing || !ing.name) return;
          const aisle = ing.aisle || "Autres";
          const key = `${normalizeText(aisle)}::${normalizeText(ing.name)}`;
          if (!map.has(key)) {
            map.set(key, {
              key,
              name: ing.name.trim(),
              aisle,
              qtys: [],
              sources: new Set(),
              isExtra: false,
            });
          }
          const entry = map.get(key);
          if (ing.qty) entry.qtys.push(ing.qty);
          entry.sources.add(dish.name);
        });
      });
    });

    const items = Array.from(map.values()).map((entry) => ({
      key: entry.key,
      name: entry.name,
      aisle: entry.aisle,
      qty: combineQuantities(entry.qtys),
      sources: Array.from(entry.sources),
      isExtra: false,
    }));

    // Ajoute les articles hors menu (extraShopping)
    (state.data.extraShopping || []).forEach((extra, index) => {
      const obj = typeof extra === "string" ? { id: `extra_${index}`, name: extra, qty: "", aisle: "Autres" } : extra;
      if (!obj || !obj.name) return;
      const key = obj.id || `extra::${normalizeText(obj.name)}::${index}`;
      items.push({
        key,
        name: obj.name,
        aisle: obj.aisle || "Autres",
        qty: obj.qty || "",
        sources: ["Ajout manuel"],
        isExtra: true,
        extraIndex: index,
      });
    });

    return items;
  }

  function renderShopping() {
    const weekKeys = getWeekKeys();
    const scopeCtrl = $("shopping-scope-control");
    const scopes = [
      { key: "both", label: "Les deux semaines" },
      ...weekKeys.map((wk) => ({ key: wk, label: formatWeekLabel(wk) })),
    ];

    scopeCtrl.innerHTML = scopes
      .map(
        (s) => `
      <button type="button" class="seg-btn ${(state.data.shoppingScope || "both") === s.key ? "is-active" : ""}" data-scope="${escapeHtml(s.key)}">
        ${escapeHtml(s.label)}
      </button>`
      )
      .join("");

    const allItems = computeShoppingItems();
    const checkedCount = allItems.filter((i) => Boolean(state.data.checkedShopping[i.key])).length;
    const totalCount = allItems.length;
    const pct = totalCount ? Math.round((checkedCount / totalCount) * 100) : 0;

    $("shopping-progress-label").textContent = `${checkedCount} / ${totalCount} articles cochés`;
    $("shopping-progress-pct").textContent = `${pct} %`;
    $("shopping-progress-fill").style.width = `${pct}%`;

    const visibleItems = state.prefs.hideChecked
      ? allItems.filter((i) => !state.data.checkedShopping[i.key])
      : allItems;

    const container = $("shopping-aisles");
    if (!visibleItems.length) {
      container.innerHTML = `
        <div class="empty-state field--span2">
          <h3>${totalCount ? "Toutes les courses sont cochées !" : "Liste de courses vide"}</h3>
          <p>${
            totalCount
              ? "Décochez « Masquer les articles cochés » ou réinitialisez la liste pour vos prochaines courses."
              : "Planifiez des plats dans votre semaine ou ajoutez un article manuel ci-dessus."
          }</p>
        </div>
      `;
      return;
    }

    // Regroupement par rayon dans l'ordre naturel
    const byAisle = new Map();
    visibleItems.forEach((item) => {
      if (!byAisle.has(item.aisle)) byAisle.set(item.aisle, []);
      byAisle.get(item.aisle).push(item);
    });

    const sortedAisles = Array.from(byAisle.keys()).sort((a, b) => {
      const ia = DEFAULT_AISLES.indexOf(a);
      const ib = DEFAULT_AISLES.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b, "fr");
    });

    container.innerHTML = sortedAisles
      .map((aisle) => {
        const items = byAisle.get(aisle).sort((a, b) => a.name.localeCompare(b.name, "fr"));
        const rowsHtml = items
          .map((item) => {
            const checked = Boolean(state.data.checkedShopping[item.key]);
            return `
              <li class="shopping-item ${checked ? "is-checked" : ""}">
                <input type="checkbox" data-check-item="${escapeHtml(item.key)}" ${checked ? "checked" : ""} />
                <div class="shopping-item-content" data-toggle-item="${escapeHtml(item.key)}">
                  <div class="shopping-item-line">
                    <span class="shopping-item-name">${escapeHtml(item.name)}</span>
                    ${item.qty ? `<span class="shopping-item-qty">${escapeHtml(item.qty)}</span>` : ""}
                  </div>
                  <div class="shopping-item-sources">${escapeHtml(item.sources.join(" · "))}</div>
                </div>
                ${
                  item.isExtra
                    ? `<button type="button" class="shopping-remove-extra" data-remove-extra="${item.extraIndex}" title="Supprimer">✕</button>`
                    : ""
                }
              </li>
            `;
          })
          .join("");

        return `
          <section class="aisle-card">
            <div class="aisle-header">
              <h2 class="aisle-title">${escapeHtml(aisle)}</h2>
              <span class="aisle-count">${items.length}</span>
            </div>
            <ul class="shopping-items">${rowsHtml}</ul>
          </section>
        `;
      })
      .join("");
  }

  // ==================== VUE 4 : NUTRITION (PHOTO IA + SUIVI) ====================
  function getTodayIsoDate() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function guessMealPeriodByHour() {
    const h = new Date().getHours();
    if (h < 11) return "Petit-déj";
    if (h < 15) return "Midi";
    if (h < 18) return "Goûter";
    return "Soir";
  }

  function formatFrenchDayHeading(isoDate) {
    const today = getTodayIsoDate();
    if (isoDate === today) return "Aujourd'hui";
    const yest = new Date();
    yest.setDate(yest.getDate() - 1);
    const yIso = `${yest.getFullYear()}-${String(yest.getMonth() + 1).padStart(2, "0")}-${String(yest.getDate()).padStart(2, "0")}`;
    if (isoDate === yIso) return "Hier";
    const [yy, mm, dd] = isoDate.split("-").map(Number);
    if (!yy || !mm || !dd) return isoDate;
    return capitalize(new Date(yy, mm - 1, dd).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }));
  }

  function updateGeminiKeyUi() {
    const hasKey = Boolean(state.geminiKey && state.geminiKey.trim());
    const pill = $("ai-key-status-pill");
    const text = $("ai-key-status-text");
    pill.className = `sync-pill ${hasKey ? "sync-pill--ok" : "sync-pill--local"}`;
    text.textContent = hasKey ? "IA photo active" : "Clé IA non configurée";
    $("input-gemini-key").value = state.geminiKey || "";
    $("btn-clear-gemini-key").hidden = !hasKey;
    $("nutrition-ai-setup").open = !hasKey;
  }

  let cachedGeminiModelsKey = "";
  let cachedGeminiModels = [];

  function rankGeminiModel(modelId) {
    const id = modelId.toLowerCase();
    let score = 0;
    // Priorité absolue aux modèles Flash-Lite gratuits et rapides, puis Flash stables et Gemini 4 Hydrogen
    if (id.includes("flash")) score += 80;
    if (id.includes("lite")) score += 30;
    if (id.includes("hydrogen")) score += 75;
    if (id.includes("latest")) score += 10;
    if (id.includes("pro")) score -= 35;
    if (/(neon|carbon|argon)/i.test(id)) score -= 60;
    if (id.includes("exp")) score -= 30;
    if (id.includes("preview")) score -= 18;
    if (id.includes("thinking")) score -= 45;

    const verMatch = id.match(/gemini-(\d+(?:\.\d+)?)/);
    if (verMatch) {
      score += parseFloat(verMatch[1]) * 6;
    }
    return score;
  }

  function fetchWithTimeout(url, options, timeoutMs = 14000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
  }

  async function discoverGeminiModels(apiKey) {
    if (cachedGeminiModelsKey === apiKey && cachedGeminiModels.length) {
      return cachedGeminiModels;
    }

    const fallback = [
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-4-hydrogen",
      "gemini-flash-latest",
    ];

    try {
      const res = await fetchWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`,
        { method: "GET" },
        10000
      );
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        throw new Error("Clé API Gemini invalide ou refusée. Vérifiez la clé dans Google AI Studio.");
      }
      if (!res.ok) return fallback;

      const data = await res.json();
      const models = (data.models || [])
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
        .map((m) => String(m.name || "").replace(/^models\//, ""))
        .filter((id) => /^gemini-/i.test(id))
        .filter(
          (id) =>
            !/(embed|aqa|imagen|veo|tts|audio|live|robotics|computer-use|deep-research|learnlm|image-generation|-image\b|nano-banana)/i.test(
              id
            )
        )
        .sort((a, b) => rankGeminiModel(b) - rankGeminiModel(a));

      if (models.length) {
        cachedGeminiModelsKey = apiKey;
        cachedGeminiModels = models;
        return models;
      }
    } catch (err) {
      if (err && /invalide|refusée/i.test(err.message)) throw err;
    }

    return fallback;
  }

  async function callGeminiOnce(apiKey, model, prompt, base64OrNull, useFastThinking) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const isGen3Or4 = /gemini-(3|4)/i.test(model);
    const isGen25 = /gemini-2\.5/i.test(model);

    const generationConfig = {
      maxOutputTokens: 1500,
      responseMimeType: "application/json",
    };
    if (!isGen3Or4) {
      generationConfig.temperature = 0.2;
    }
    if (useFastThinking) {
      if (isGen3Or4) {
        // Gemini 3.x (dont 3.8 Flash) et Gemini 4 Hydrogen utilisent thinkingLevel ("LOW"), pas thinkingBudget
        generationConfig.thinkingConfig = { thinkingLevel: "LOW" };
      } else if (isGen25) {
        generationConfig.thinkingConfig = { thinkingBudget: 0 };
      }
    }

    const parts = [{ text: prompt }];
    if (base64OrNull) {
      parts.push({ inlineData: { mimeType: "image/jpeg", data: base64OrNull } });
    }

    return fetchWithTimeout(
      endpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig,
        }),
      },
      28000
    );
  }

  async function analyzeMealWithGemini({
    dataUrl = null,
    description = "",
    previousAnalysis = null,
    editedMealName = "",
    refinement = "",
    contextNotes = [],
    onProgress = null,
  }) {
    const apiKey = (state.geminiKey || "").replace(/\s+/g, "");
    if (!apiKey) {
      throw new Error("Configurez d'abord votre clé Google Gemini gratuite juste au-dessus pour lancer l'estimation IA.");
    }

    const base64 = dataUrl ? dataUrl.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "") : null;
    const promptLines = [
      "Tu es un diététicien-nutritionniste. Estime rapidement l'apport nutritionnel de ce repas en français.",
      base64
        ? "Une photo du repas est jointe."
        : "Aucune photo : base-toi uniquement sur la description du repas fournie par l'utilisateur.",
    ];

    if (description) {
      promptLines.push(`Description / précision initiale : ${description}`);
    }
    if (contextNotes && contextNotes.length) {
      promptLines.push(`Précisions cumulées de l'utilisateur : ${contextNotes.join(" ; ")}`);
    }
    if (previousAnalysis) {
      promptLines.push(
        `Estimation précédente : "${previousAnalysis.mealName}" (${previousAnalysis.calories} kcal, ${previousAnalysis.proteins} g protéines).`
      );
    }
    if (editedMealName && (!previousAnalysis || editedMealName !== previousAnalysis.mealName)) {
      promptLines.push(`Nouveau titre / description modifiée par l'utilisateur : "${editedMealName}".`);
    }
    if (refinement) {
      promptLines.push(`Nouveau complément / correction à prendre IMPÉRATIVEMENT en compte : "${refinement}".`);
    }
    if (previousAnalysis && (refinement || (editedMealName && editedMealName !== previousAnalysis.mealName))) {
      promptLines.push(
        "IMPORTANT : Recalcule précisément les calories, la fourchette, les protéines, les glucides, les lipides et le détail des aliments en intégrant toutes les corrections et compléments ci-dessus."
      );
    }

    promptLines.push(
      'Réponds UNIQUEMENT en JSON strict : {"mealName":"...","calories":500,"caloriesMin":450,"caloriesMax":550,"proteins":25,"carbs":45,"fat":18,"confidence":"haute|moyenne|faible","items":[{"name":"...","portion":"~100 g","calories":200,"proteins":15}],"comment":"1 phrase courte."}'
    );

    const prompt = promptLines.join("\n");

    if (onProgress) onProgress("Sélection du modèle IA rapide…");
    const models = (await discoverGeminiModels(apiKey)).slice(0, 5);
    let lastErr = null;

    for (const model of models) {
      if (onProgress) onProgress(`Calcul en cours (${model})…`);
      let res;
      try {
        const useFastThinking = /gemini-(2\.5|3|4)/i.test(model);
        res = await callGeminiOnce(apiKey, model, prompt, base64, useFastThinking);

        if (res.status === 400 && useFastThinking) {
          let errBody = "";
          try {
            errBody = await res.clone().text();
          } catch {
            // ignore
          }
          if (/thinking/i.test(errBody)) {
            res = await callGeminiOnce(apiKey, model, prompt, base64, false);
          }
        }
      } catch (err) {
        const msg = err?.message || "";
        if (err && err.name === "AbortError") {
          lastErr = new Error(`Délai dépassé sur ${model}. Réessayez dans un instant.`);
        } else if (/failed to fetch|load failed|networkerror/i.test(msg)) {
          lastErr = new Error(
            "Connexion interrompue pendant l'envoi vers Google Gemini. Restez sur la page quelques secondes pendant l'analyse et réessayez."
          );
        } else {
          lastErr = new Error(msg || "Erreur réseau.");
        }
        continue;
      }

      if (!res.ok) {
        let detail = "";
        try {
          const errJson = await res.json();
          detail = errJson?.error?.message || "";
        } catch {
          // ignore
        }

        if (res.status === 401 || res.status === 403) {
          throw new Error("Clé API Gemini invalide ou refusée. Vérifiez la clé dans Google AI Studio.");
        }
        if (res.status === 404 || res.status === 429 || res.status === 503) {
          lastErr = new Error(
            res.status === 429
              ? "Limite gratuite temporaire atteinte sur Google Gemini. Réessayez dans une minute."
              : detail || `Modèle ${model} indisponible.`
          );
          continue;
        }
        if (res.status === 400 && /API key/i.test(detail)) {
          throw new Error("Clé API Gemini invalide. Vérifiez que vous avez bien copié toute la clé.");
        }
        lastErr = new Error(detail || `Erreur API Gemini (${res.status}).`);
        continue;
      }

      const payload = await res.json();
      const parts = payload?.candidates?.[0]?.content?.parts || [];
      const rawText = parts.filter((p) => p && !p.thought && p.text).map((p) => p.text).join("\n");
      const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        lastErr = new Error("Réponse inattendue de l'IA, nouvelle tentative…");
        continue;
      }
      const parsed = JSON.parse(jsonMatch[0]);
      if (cachedGeminiModels.length) {
        cachedGeminiModels = [model, ...cachedGeminiModels.filter((m) => m !== model)];
      }
      return {
        mealName: String(parsed.mealName || editedMealName || description || "Repas").trim(),
        calories: Math.max(0, Math.round(Number(parsed.calories) || 0)),
        caloriesMin: Math.max(0, Math.round(Number(parsed.caloriesMin) || 0)),
        caloriesMax: Math.max(0, Math.round(Number(parsed.caloriesMax) || 0)),
        proteins: Math.max(0, Math.round(Number(parsed.proteins) || 0)),
        carbs: Math.max(0, Math.round(Number(parsed.carbs) || 0)),
        fat: Math.max(0, Math.round(Number(parsed.fat) || 0)),
        confidence: String(parsed.confidence || "moyenne"),
        items: Array.isArray(parsed.items) ? parsed.items : [],
        comment: String(parsed.comment || "").trim(),
      };
    }

    throw lastErr || new Error("Impossible d'estimer ce repas pour le moment.");
  }

  function renderScanResult(analysis) {
    state.scanAnalysis = analysis;
    $("result-meal-name").value = analysis.mealName;
    if (!$("result-meal-period").value) {
      $("result-meal-period").value = guessMealPeriodByHour();
    }
    $("result-calories").value = analysis.calories;
    $("result-proteins").value = analysis.proteins;

    const rangeEl = $("result-calories-range");
    rangeEl.textContent =
      analysis.caloriesMin && analysis.caloriesMax
        ? `Fourchette : ${analysis.caloriesMin} – ${analysis.caloriesMax} kcal`
        : "";
    $("result-confidence").textContent = `Confiance : ${analysis.confidence}`;

    const pills = [];
    if (analysis.carbs) pills.push(`<span class="tag">Glucides ~${escapeHtml(analysis.carbs)} g</span>`);
    if (analysis.fat) pills.push(`<span class="tag">Lipides ~${escapeHtml(analysis.fat)} g</span>`);
    $("result-extra-macros").innerHTML = pills.join("");

    const breakdownEl = $("result-breakdown");
    if (analysis.items && analysis.items.length) {
      breakdownEl.hidden = false;
      breakdownEl.innerHTML =
        `<div class="nutrition-breakdown-title">Détail estimé du repas</div>` +
        analysis.items
          .map(
            (it) => `
          <div class="nutrition-breakdown-row">
            <span>${escapeHtml(it.name || "")}${it.portion ? ` <em>(${escapeHtml(it.portion)})</em>` : ""}</span>
            <span class="nutrition-breakdown-vals">${Math.round(Number(it.calories) || 0)} kcal · ${Math.round(Number(it.proteins) || 0)} g prot</span>
          </div>`
          )
          .join("");
    } else {
      breakdownEl.hidden = true;
      breakdownEl.innerHTML = "";
    }

    const commentEl = $("result-comment");
    if (analysis.comment) {
      commentEl.textContent = analysis.comment;
      commentEl.hidden = false;
    } else {
      commentEl.hidden = true;
    }

    $("nutrition-result-form").hidden = false;
  }

  function resetNutritionScan() {
    state.scanPhotoDataUrl = null;
    state.scanThumbDataUrl = null;
    state.scanAnalysis = null;
    state.scanContextNotes = [];
    $("nutrition-workspace").hidden = true;
    $("nutrition-workspace").classList.remove("nutrition-workspace--text-only");
    $("nutrition-preview-col").hidden = false;
    $("nutrition-result-form").hidden = true;
    $("nutrition-error").hidden = true;
    $("nutrition-hint-input").value = "";
    $("result-refine-input").value = "";
  }

  async function runNutritionAnalysis({ isRefinement = false, textOnly = false } = {}) {
    const hasPhoto = Boolean(state.scanPhotoDataUrl && !textOnly);
    const initialDesc = $("nutrition-hint-input").value.trim();
    const refinement = isRefinement ? $("result-refine-input").value.trim() : "";
    const editedMealName = isRefinement ? $("result-meal-name").value.trim() : "";

    if (!hasPhoto && !initialDesc && !editedMealName && !refinement) {
      showToast("Décrivez votre repas ou ajoutez une photo pour lancer l'estimation.", "error");
      return;
    }

    const workspace = $("nutrition-workspace");
    workspace.hidden = false;
    workspace.classList.toggle("nutrition-workspace--text-only", !hasPhoto);
    $("nutrition-preview-col").hidden = !hasPhoto;

    $("nutrition-error").hidden = true;
    $("nutrition-result-form").hidden = true;
    $("nutrition-loading").hidden = false;
    const statusP = $("nutrition-loading").querySelector("p");

    try {
      const result = await analyzeMealWithGemini({
        dataUrl: hasPhoto ? state.scanPhotoDataUrl : null,
        description: initialDesc,
        previousAnalysis: isRefinement ? state.scanAnalysis : null,
        editedMealName,
        refinement,
        contextNotes: state.scanContextNotes,
        onProgress: (msg) => {
          if (statusP) statusP.textContent = msg;
        },
      });

      if (refinement) {
        state.scanContextNotes.push(refinement);
        $("result-refine-input").value = "";
      } else if (isRefinement && editedMealName && state.scanAnalysis && editedMealName !== state.scanAnalysis.mealName) {
        state.scanContextNotes.push(`Description modifiée : ${editedMealName}`);
      }

      if (!isRefinement) {
        $("result-meal-period").value = guessMealPeriodByHour();
      }
      renderScanResult(result);
      if (isRefinement) {
        showToast("Calories et protéines recalculées !", "ok");
      }
    } catch (err) {
      $("nutrition-error").textContent = err.message || "Erreur lors de l'analyse IA.";
      $("nutrition-error").hidden = false;
      if (isRefinement && state.scanAnalysis) {
        $("nutrition-result-form").hidden = false;
      }
      if (!state.geminiKey) {
        $("nutrition-ai-setup").open = true;
      }
    } finally {
      $("nutrition-loading").hidden = true;
      if (statusP) statusP.textContent = "Estimation des portions, des calories et de l'apport en protéines.";
    }
  }

  async function handleNutritionPhotoFile(file) {
    if (!file) return;
    try {
      const compactUrl = await resizeImageFileToDataUrl(file, 640, 480);
      state.scanPhotoDataUrl = compactUrl;
      state.scanThumbDataUrl = compactUrl;
      state.scanAnalysis = null;
      state.scanContextNotes = [];
      $("result-refine-input").value = "";
      $("nutrition-preview-img").src = compactUrl;
      await runNutritionAnalysis({ isRefinement: false, textOnly: false });
    } catch (err) {
      showToast(err.message || "Impossible de lire cette photo.", "error");
    }
  }

  async function hydrateNutritionImages() {
    const slots = Array.from(document.querySelectorAll("#nutrition-log-list .nutrition-entry-thumb[data-img-key]"));
    if (!slots.length) return;
    for (const el of slots) {
      const key = el.dataset.imgKey;
      if (!key) continue;
      const url = await fetchDishImage(key);
      if (!el.isConnected) continue;
      if (url) {
        el.innerHTML = `<img src="${url}" alt="${escapeHtml(el.dataset.mealName || "")}" />`;
      } else {
        el.remove();
      }
    }
  }

  const CHEVRON_DOWN_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;

  const nutritionOpenWeeks = new Map(); // weekKey -> boolean
  const nutritionOpenDays = new Map(); // dateKey -> boolean

  function parseIsoLocalDate(isoDate) {
    const [y, m, d] = String(isoDate || "").split("-").map(Number);
    return new Date(y || 2026, (m || 1) - 1, d || 1);
  }

  function formatIsoLocalDate(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function getMonSunWeekInfo(isoDate) {
    const d = parseIsoLocalDate(isoDate);
    const dow = (d.getDay() + 6) % 7; // 0 = Lundi .. 6 = Dimanche
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow);
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    return {
      weekKey: formatIsoLocalDate(monday),
      monday,
      sunday,
      mondayIso: formatIsoLocalDate(monday),
      sundayIso: formatIsoLocalDate(sunday),
    };
  }

  function formatWeekRangeFrench(monday, sunday) {
    const sameMonth = monday.getMonth() === sunday.getMonth() && monday.getFullYear() === sunday.getFullYear();
    const startFmt = sameMonth
      ? String(monday.getDate())
      : monday.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
    const endFmt = sunday.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
    return `Du lundi ${startFmt} au dimanche ${endFmt}`;
  }

  function formatDetailedDayTitle(isoDate) {
    const d = parseIsoLocalDate(isoDate);
    const full = capitalize(d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }));
    const today = getTodayIsoDate();
    if (isoDate === today) return `Aujourd'hui · ${full}`;
    const yest = new Date();
    yest.setDate(yest.getDate() - 1);
    if (isoDate === formatIsoLocalDate(yest)) return `Hier · ${full}`;
    return full;
  }

  function formatNumFr(n) {
    return Math.round(Number(n) || 0).toLocaleString("fr-FR");
  }

  function renderNutrition() {
    updateGeminiKeyUi();
    const today = getTodayIsoDate();
    $("nutrition-today-date").textContent = capitalize(
      new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })
    );

    const goals = state.data.nutritionGoals || { calories: 2000, proteins: 90 };
    $("goal-calories").value = goals.calories;
    $("goal-proteins").value = goals.proteins;
    if (!$("sport-date").value) $("sport-date").value = today;

    const log = state.data.nutritionLog || [];
    const sportLog = state.data.sportLog || [];
    const currentWeekKey = getMonSunWeekInfo(today).weekKey;

    const todayEntries = log.filter((e) => e.date === today);
    const todaySports = sportLog.filter((s) => s.date === today);
    const todayKcal = todayEntries.reduce((acc, e) => acc + (Number(e.calories) || 0), 0);
    const todayProt = todayEntries.reduce((acc, e) => acc + (Number(e.proteins) || 0), 0);
    const todaySportKcal = todaySports.reduce((acc, s) => acc + (Number(s.calories) || 0), 0);
    const todayNetKcal = Math.max(0, todayKcal - todaySportKcal);

    const thisWeekSports = sportLog.filter((s) => getMonSunWeekInfo(s.date || today).weekKey === currentWeekKey);
    const thisWeekSportKcal = thisWeekSports.reduce((acc, s) => acc + (Number(s.calories) || 0), 0);

    const effectiveDailyKcal = todaySportKcal > 0 ? todayNetKcal : todayKcal;
    const kcalPct = Math.min(100, Math.round((effectiveDailyKcal / (goals.calories || 2000)) * 100));
    const protPct = Math.min(100, Math.round((todayProt / (goals.proteins || 90)) * 100));

    $("daily-kcal-title").textContent = todaySportKcal > 0 ? "Calories (net après sport)" : "Calories";
    $("daily-kcal-label").textContent =
      todaySportKcal > 0
        ? `${formatNumFr(todayNetKcal)} / ${formatNumFr(goals.calories)} kcal (${formatNumFr(todayKcal)} − ${formatNumFr(todaySportKcal)})`
        : `${formatNumFr(todayKcal)} / ${formatNumFr(goals.calories)} kcal`;
    $("daily-kcal-fill").style.width = `${kcalPct}%`;
    $("daily-prot-label").textContent = `${formatNumFr(todayProt)} / ${formatNumFr(goals.proteins)} g`;
    $("daily-prot-fill").style.width = `${protPct}%`;

    const sportSummaryEl = $("daily-sport-summary");
    if (sportSummaryEl) {
      const parts = [];
      if (todaySportKcal > 0) {
        parts.push(`<span class="badge badge--sport">Sport aujourd'hui : −${formatNumFr(todaySportKcal)} kcal</span>`);
      }
      if (thisWeekSportKcal > 0) {
        parts.push(
          `<span class="badge badge--sport">Sport cette semaine : −${formatNumFr(thisWeekSportKcal)} kcal (${thisWeekSports.length} ${thisWeekSports.length > 1 ? "séances" : "séance"})</span>`
        );
      } else {
        parts.push(`<span>Sport cette semaine : <strong>aucune séance enregistrée</strong></span>`);
      }
      sportSummaryEl.innerHTML = `
        <div class="daily-sport-summary-items">${parts.join("")}</div>
        <button type="button" class="btn btn--ghost btn--xs" data-open-sport-form>+ Ajouter du sport</button>
      `;
    }

    const list = $("nutrition-log-list");
    if (!log.length && !sportLog.length) {
      list.innerHTML = `
        <div class="empty-state">
          <h3>Aucun repas analysé pour le moment</h3>
          <p>Prenez votre prochain plat en photo (ou décrivez-le) ci-dessus pour obtenir une estimation des calories et des protéines.</p>
        </div>
      `;
      return;
    }

    // 1. Regroupe les repas et séances de sport par journée
    const byDate = new Map();
    const ensureDay = (d) => {
      if (!byDate.has(d)) byDate.set(d, { entries: [], sports: [] });
      return byDate.get(d);
    };
    log.forEach((entry) => {
      ensureDay(entry.date || today).entries.push(entry);
    });
    sportLog.forEach((sport) => {
      ensureDay(sport.date || today).sports.push(sport);
    });

    // 2. Regroupe les journées par semaine (du lundi au dimanche)
    const byWeek = new Map();
    byDate.forEach(({ entries, sports }, dateKey) => {
      const wk = getMonSunWeekInfo(dateKey);
      if (!byWeek.has(wk.weekKey)) {
        byWeek.set(wk.weekKey, { info: wk, days: [] });
      }
      byWeek.get(wk.weekKey).days.push({ dateKey, entries, sports });
    });

    const sortedWeeks = Array.from(byWeek.values()).sort((a, b) =>
      b.info.weekKey.localeCompare(a.info.weekKey)
    );

    list.innerHTML = sortedWeeks
      .map(({ info, days }) => {
        days.sort((a, b) => b.dateKey.localeCompare(a.dateKey));

        const weekAllEntries = days.flatMap((d) => d.entries);
        const weekAllSports = days.flatMap((d) => d.sports);
        const weekKcal = weekAllEntries.reduce((acc, e) => acc + (Number(e.calories) || 0), 0);
        const weekProt = weekAllEntries.reduce((acc, e) => acc + (Number(e.proteins) || 0), 0);
        const weekCarbs = weekAllEntries.reduce((acc, e) => acc + (Number(e.carbs) || 0), 0);
        const weekFat = weekAllEntries.reduce((acc, e) => acc + (Number(e.fat) || 0), 0);
        const weekSportKcal = weekAllSports.reduce((acc, s) => acc + (Number(s.calories) || 0), 0);
        const weekNetKcal = Math.max(0, weekKcal - weekSportKcal);

        const dayCount = days.length;
        const avgKcal = dayCount ? Math.round((weekSportKcal > 0 ? weekNetKcal : weekKcal) / dayCount) : 0;
        const avgProt = dayCount ? Math.round(weekProt / dayCount) : 0;

        const isCurrentWeek = info.weekKey === currentWeekKey;
        const isFinishedWeek = info.sundayIso < today;
        const weekOpen = nutritionOpenWeeks.has(info.weekKey)
          ? nutritionOpenWeeks.get(info.weekKey)
          : !isFinishedWeek;

        const weekHeading = isCurrentWeek
          ? "Cette semaine"
          : `Semaine du ${info.monday.toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}`;
        const defaultSportDateForWeek = isCurrentWeek ? today : info.sundayIso;

        const daysHtml = days
          .map(({ dateKey, entries, sports }) => {
            const dayKcal = entries.reduce((acc, e) => acc + (Number(e.calories) || 0), 0);
            const dayProt = entries.reduce((acc, e) => acc + (Number(e.proteins) || 0), 0);
            const dayCarbs = entries.reduce((acc, e) => acc + (Number(e.carbs) || 0), 0);
            const dayFat = entries.reduce((acc, e) => acc + (Number(e.fat) || 0), 0);
            const daySportKcal = sports.reduce((acc, s) => acc + (Number(s.calories) || 0), 0);
            const dayNetKcal = Math.max(0, dayKcal - daySportKcal);

            const isToday = dateKey === today;
            const isFinishedDay = dateKey < today;
            const dayOpen = nutritionOpenDays.has(dateKey)
              ? nutritionOpenDays.get(dateKey)
              : !isFinishedDay;

            const sportCardsHtml = sports
              .map(
                (s) => `
                  <article class="sport-entry-card">
                    <div class="sport-entry-info">
                      <span class="sport-entry-title">${escapeHtml(s.activity || "Séance de sport")}</span>
                      <span class="badge badge--sport">−${formatNumFr(s.calories)} kcal</span>
                    </div>
                    <button type="button" class="icon-btn" data-delete-sport="${escapeHtml(s.id)}" title="Supprimer cette séance" aria-label="Supprimer cette séance">✕</button>
                  </article>
                `
              )
              .join("");

            const cardsHtml = entries
              .map((entry) => {
                const cachedUrl = entry.imgKey ? state.imageCache.get(entry.imgKey) : null;
                const canFetch = Boolean(entry.imgKey && state.mode === "github" && !state.imageMissing.has(entry.imgKey));
                let thumbHtml = "";
                if (cachedUrl) {
                  thumbHtml = `<div class="nutrition-entry-thumb"><img src="${cachedUrl}" alt="${escapeHtml(entry.name)}" /></div>`;
                } else if (canFetch) {
                  thumbHtml = `<div class="nutrition-entry-thumb" data-img-key="${escapeHtml(entry.imgKey)}" data-meal-name="${escapeHtml(entry.name)}"></div>`;
                }

                const itemsSummary =
                  Array.isArray(entry.items) && entry.items.length
                    ? entry.items.map((i) => `${i.name}${i.portion ? ` (${i.portion})` : ""}`).join(" · ")
                    : "";

                return `
                  <article class="nutrition-entry-card">
                    ${thumbHtml}
                    <div class="nutrition-entry-body">
                      <div class="nutrition-entry-top">
                        <span class="nutrition-entry-title">${escapeHtml(entry.name)}</span>
                        <div class="nutrition-entry-actions">
                          <button type="button" class="btn btn--ghost btn--sm" data-edit-nutrition="${escapeHtml(entry.id)}">Modifier</button>
                          <button type="button" class="icon-btn" data-delete-nutrition="${escapeHtml(entry.id)}" title="Supprimer cette entrée" aria-label="Supprimer">✕</button>
                        </div>
                      </div>
                      <div class="nutrition-entry-stats">
                        ${entry.period ? `<span class="tag">${escapeHtml(entry.period)}</span>` : ""}
                        <span class="badge badge--audience">${escapeHtml(entry.calories)} kcal</span>
                        <span class="badge badge--perso">${escapeHtml(entry.proteins)} g protéines</span>
                        ${entry.carbs ? `<span class="tag">G : ${escapeHtml(entry.carbs)} g</span>` : ""}
                        ${entry.fat ? `<span class="tag">L : ${escapeHtml(entry.fat)} g</span>` : ""}
                      </div>
                      ${itemsSummary ? `<div class="nutrition-entry-details">${escapeHtml(itemsSummary)}</div>` : ""}
                      ${entry.comment ? `<div class="nutrition-entry-details"><em>${escapeHtml(entry.comment)}</em></div>` : ""}
                    </div>
                  </article>
                `;
              })
              .join("");

            const metaBits = [];
            if (entries.length) metaBits.push(`${entries.length} repas`);
            if (sports.length) metaBits.push(`${sports.length} ${sports.length > 1 ? "séances sport" : "séance sport"}`);

            return `
              <details class="nutrition-day-card ${isToday ? "nutrition-day-card--today" : ""}" data-nut-day="${escapeHtml(dateKey)}" ${dayOpen ? "open" : ""}>
                <summary class="nutrition-day-summary">
                  <div class="nutrition-day-info">
                    <div class="nutrition-day-title-row">
                      <h4 class="nutrition-day-title">${escapeHtml(formatDetailedDayTitle(dateKey))}</h4>
                      <span class="nutrition-day-meta">${escapeHtml(metaBits.join(" · "))}</span>
                    </div>
                    <div class="nutrition-day-totals">
                      <span class="badge badge--audience">${formatNumFr(dayKcal)} kcal</span>
                      ${daySportKcal > 0 ? `<span class="badge badge--sport">Sport : −${formatNumFr(daySportKcal)} kcal</span>` : ""}
                      ${daySportKcal > 0 ? `<span class="badge badge--net">Net : ${formatNumFr(dayNetKcal)} kcal</span>` : ""}
                      <span class="badge badge--perso">${formatNumFr(dayProt)} g protéines</span>
                      ${dayCarbs ? `<span class="tag">G : ${formatNumFr(dayCarbs)} g</span>` : ""}
                      ${dayFat ? `<span class="tag">L : ${formatNumFr(dayFat)} g</span>` : ""}
                    </div>
                  </div>
                  <span class="nutrition-chevron" aria-hidden="true">${CHEVRON_DOWN_ICON}</span>
                </summary>
                <div class="nutrition-day-entries">
                  ${sportCardsHtml}
                  ${cardsHtml}
                </div>
              </details>
            `;
          })
          .join("");

        const weekSportSummaryText = weekSportKcal > 0
          ? `Sport sur cette semaine : <strong>${weekAllSports.length} ${weekAllSports.length > 1 ? "séances" : "séance"} · −${formatNumFr(weekSportKcal)} kcal brûlées</strong>`
          : `Sport sur cette semaine : aucune séance enregistrée`;

        return `
          <details class="nutrition-week-card ${isFinishedWeek ? "nutrition-week-card--closed" : ""}" data-nut-week="${escapeHtml(info.weekKey)}" ${weekOpen ? "open" : ""}>
            <summary class="nutrition-week-summary">
              <div class="nutrition-week-info">
                <div class="nutrition-week-title-row">
                  <h3 class="nutrition-week-title">${escapeHtml(weekHeading)}</h3>
                  <span class="nutrition-week-range">${escapeHtml(formatWeekRangeFrench(info.monday, info.sunday))} · ${dayCount} ${dayCount > 1 ? "jours" : "jour"}</span>
                </div>
                <div class="nutrition-week-totals">
                  <span class="badge badge--audience">Repas : ${formatNumFr(weekKcal)} kcal</span>
                  ${weekSportKcal > 0 ? `<span class="badge badge--sport">Sport : −${formatNumFr(weekSportKcal)} kcal (${weekAllSports.length})</span>` : ""}
                  ${weekSportKcal > 0 ? `<span class="badge badge--net">Net : ${formatNumFr(weekNetKcal)} kcal</span>` : ""}
                  <span class="badge badge--perso">${formatNumFr(weekProt)} g protéines</span>
                  ${weekCarbs ? `<span class="tag">G : ${formatNumFr(weekCarbs)} g</span>` : ""}
                  ${weekFat ? `<span class="tag">L : ${formatNumFr(weekFat)} g</span>` : ""}
                  <span class="nutrition-avg-hint">· moy. ${formatNumFr(avgKcal)} kcal${weekSportKcal > 0 ? " net" : ""}/j · ${formatNumFr(avgProt)} g prot/j</span>
                </div>
              </div>
              <span class="nutrition-chevron" aria-hidden="true">${CHEVRON_DOWN_ICON}</span>
            </summary>
            <div class="nutrition-week-body">
              <div class="week-sport-bar">
                <span>${weekSportSummaryText}</span>
                <button type="button" class="btn btn--soft btn--xs" data-add-sport-date="${escapeHtml(defaultSportDateForWeek)}">+ Ajouter du sport</button>
              </div>
              ${daysHtml}
            </div>
          </details>
        `;
      })
      .join("");

    hydrateNutritionImages();
  }

  let editingNutritionItems = null;

  function openNutritionEditModal(entryId) {
    const entry = (state.data.nutritionLog || []).find((e) => e.id === entryId);
    if (!entry) return;
    editingNutritionItems = Array.isArray(entry.items) ? entry.items : [];
    $("edit-nut-id").value = entry.id;
    $("edit-nut-name").value = entry.name || "";
    $("edit-nut-period").value = entry.period || "Soir";
    $("edit-nut-date").value = entry.date || getTodayIsoDate();
    $("edit-nut-calories").value = Number(entry.calories) || 0;
    $("edit-nut-proteins").value = Number(entry.proteins) || 0;
    $("edit-nut-carbs").value = entry.carbs ? Number(entry.carbs) : "";
    $("edit-nut-fat").value = entry.fat ? Number(entry.fat) : "";
    $("edit-nut-comment").value = entry.comment || "";
    $("edit-nut-refine").value = "";
    $("edit-nut-error").hidden = true;
    $("modal-nutrition-edit").hidden = false;
    $("edit-nut-name").focus();
  }

  // ==================== VUE 5 : ARCHIVES ====================
  function renderArchives() {
    const list = $("archives-list");
    const archives = state.data.archives || [];

    if (!archives.length) {
      list.innerHTML = `
        <div class="empty-state">
          <h3>Aucune semaine archivée pour le moment</h3>
          <p>Depuis l'onglet Planning, cliquez sur « Archiver cette semaine » pour conserver un historique de vos menus.</p>
        </div>
      `;
      return;
    }

    list.innerHTML = archives
      .map((arch, idx) => {
        const dateLabel = arch.date ? new Date(arch.date).toLocaleDateString("fr-FR", { dateStyle: "long" }) : "";
        const meals = [];
        const slotsObj = arch.slots || {};
        ALL_SLOTS.forEach(({ key, label }) => {
          const s = slotsObj[key];
          if (s && s.type === "dish" && s.dishId) {
            const dish = getDishById(s.dishId);
            meals.push(`${label} : ${dish ? dish.name : s.dishName || s.dishId}`);
          }
        });

        return `
          <article class="archive-card">
            <div class="archive-card-top">
              <div>
                <h2 class="archive-title">${escapeHtml(arch.label || formatWeekLabel(arch.weekKey || ""))}</h2>
                <div class="archive-meta">${escapeHtml(dateLabel)} · ${meals.length} repas</div>
              </div>
              <div class="recipe-card-actions">
                <button type="button" class="btn btn--soft btn--sm" data-restore-archive="${idx}">Restaurer</button>
                <button type="button" class="btn btn--danger-ghost btn--sm" data-delete-archive="${idx}">Supprimer</button>
              </div>
            </div>
            <div class="archive-meals">
              ${meals.length ? meals.map((m) => `<span class="tag">${escapeHtml(m)}</span>`).join("") : `<span class="archive-meta">Aucun plat enregistré</span>`}
            </div>
          </article>
        `;
      })
      .join("");
  }

  // ==================== EXPORT / IMPORT LOCAL ====================
  function downloadBackupJson() {
    if (!state.data) return;
    const blob = new Blob([JSON.stringify(state.data, null, 2) + "\n"], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `carnet-repas-${stamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Copie locale téléchargée.", "ok");
  }

  function handleLocalFileImport(file, { keepGitHubMode = false } = {}) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ""));
        state.data = normalizeData(parsed);
        if (!keepGitHubMode) {
          state.mode = "local";
          updateSyncStatus("local", "Mode local");
          openApp();
        } else {
          markDirty();
          renderAll();
        }
        showToast("Fichier JSON chargé avec succès.", "ok");
      } catch {
        showToast("Le fichier sélectionné n'est pas un JSON valide.", "error");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  // ==================== CONNEXION & ÉVÉNEMENTS ====================
  function fillAuthForm() {
    $("input-owner").value = state.cfg.owner || "";
    $("input-repo").value = state.cfg.repo || "carnet-repas-data";
    $("input-branch").value = state.cfg.branch || "main";
    $("input-path").value = state.cfg.path || "carnet-repas.json";
    $("input-token").value = state.cfg.token || "";
    if (!state.cfg.owner) {
      $("auth-advanced").open = true;
    }
  }

  function openSettingsModal() {
    const box = $("settings-connection-info");
    if (state.mode === "github") {
      const updated = state.data.fileUpdatedAt
        ? new Date(state.data.fileUpdatedAt).toLocaleString("fr-FR")
        : "—";
      box.innerHTML = `
        <div><strong>Mode :</strong> Synchronisé avec GitHub privé</div>
        <div><strong>Dépôt :</strong> <code>${escapeHtml(state.cfg.owner)}/${escapeHtml(state.cfg.repo)}</code> (${escapeHtml(state.cfg.branch)})</div>
        <div><strong>Fichier :</strong> <code>${escapeHtml(state.cfg.path)}</code></div>
        <div><strong>Dernière mise à jour :</strong> ${escapeHtml(updated)}</div>
      `;
    } else {
      box.innerHTML = `
        <div><strong>Mode :</strong> Fichier local (hors-ligne)</div>
        <div>Connectez votre jeton GitHub pour synchroniser entre tous vos appareils.</div>
      `;
    }
    $("modal-settings").hidden = false;
  }

  function closeAllModals() {
    document.querySelectorAll(".modal-backdrop").forEach((m) => (m.hidden = true));
  }

  function bindEvents() {
    // Afficher / masquer le jeton
    $("toggle-token-visibility").addEventListener("click", () => {
      const input = $("input-token");
      input.type = input.type === "password" ? "text" : "password";
    });

    // Formulaire de connexion GitHub
    $("auth-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errBox = $("auth-error");
      errBox.hidden = true;

      const cfg = {
        owner: $("input-owner").value.trim(),
        repo: $("input-repo").value.trim() || "carnet-repas-data",
        branch: $("input-branch").value.trim() || "main",
        path: $("input-path").value.trim() || "carnet-repas.json",
        token: $("input-token").value.trim(),
      };

      if (!cfg.owner) {
        $("auth-advanced").open = true;
        errBox.textContent = "Indiquez votre nom de compte GitHub dans les paramètres du dépôt.";
        errBox.hidden = false;
        return;
      }
      if (!cfg.token) {
        errBox.textContent = "Veuillez coller votre jeton d'accès GitHub (github_pat_...).";
        errBox.hidden = false;
        return;
      }

      const btn = $("btn-connect");
      btn.disabled = true;
      btn.querySelector("span").textContent = "Connexion en cours…";

      try {
        const { data, sha } = await fetchFromGitHub(cfg);
        state.cfg = cfg;
        state.data = data;
        state.sha = sha;
        state.mode = "github";
        state.dirty = false;
        saveConfig();
        updateSyncStatus("ok", "Synchronisé");
        openApp();
        showToast("Carnet chargé depuis votre dépôt privé.", "ok");
      } catch (err) {
        errBox.textContent = err.message || "Impossible de se connecter à GitHub.";
        errBox.hidden = false;
      } finally {
        btn.disabled = false;
        btn.querySelector("span").textContent = "Ouvrir mon carnet";
      }
    });

    // Import fichier local depuis l'écran d'accueil
    $("local-file-input").addEventListener("change", (e) => {
      handleLocalFileImport(e.target.files[0], { keepGitHubMode: false });
      e.target.value = "";
    });

    // Navigation entre vues
    document.querySelectorAll("[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    // Actions topbar
    $("btn-sync-now").addEventListener("click", () => {
      if (state.mode === "github") {
        clearTimeout(state.saveTimer);
        pushToGitHub();
      } else {
        downloadBackupJson();
      }
    });

    $("btn-refresh").addEventListener("click", async () => {
      if (state.mode !== "github") return;
      if (state.dirty && !confirm("Des modifications locales ne sont pas encore enregistrées. Recharger quand même depuis GitHub ?")) {
        return;
      }
      try {
        updateSyncStatus("saving", "Actualisation…");
        const { data, sha } = await fetchFromGitHub(state.cfg);
        state.data = data;
        state.sha = sha;
        state.dirty = false;
        state.imageCache.clear();
        state.imageMissing.clear();
        $("conflict-banner").hidden = true;
        updateSyncStatus("ok", "Synchronisé");
        renderAll();
        showToast("Données actualisées depuis GitHub.", "ok");
      } catch (err) {
        updateSyncStatus("error", "Erreur");
        showToast(err.message, "error");
      }
    });

    $("btn-settings").addEventListener("click", openSettingsModal);

    // Conflits
    $("btn-conflict-reload").addEventListener("click", async () => {
      try {
        const { data, sha } = await fetchFromGitHub(state.cfg);
        state.data = data;
        state.sha = sha;
        state.dirty = false;
        $("conflict-banner").hidden = true;
        updateSyncStatus("ok", "Synchronisé");
        renderAll();
        showToast("Version GitHub rechargée.", "ok");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btn-conflict-force").addEventListener("click", () => {
      pushToGitHub({ force: true });
    });

    // Planning : switcher de semaine
    $("week-switcher").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-week]");
      if (!btn) return;
      state.activeWeek = btn.dataset.week;
      renderPlanning();
    });

    // Planning : clic sur un créneau ou sur Clean
    $("planning-grid").addEventListener("click", (e) => {
      const clearBtn = e.target.closest("[data-clear-slot]");
      if (clearBtn) {
        setSlotValue(state.activeWeek, clearBtn.dataset.clearSlot, { type: "empty" });
        showToast("Créneau vidé.");
        return;
      }
      const row = e.target.closest("[data-slot-key]");
      if (!row) return;
      openSlotModal(state.activeWeek, row.dataset.slotKey);
    });

    // Planning : archiver / réinitialiser
    $("btn-archive-week").addEventListener("click", () => {
      const wk = state.activeWeek;
      if (!wk) return;
      const defaultLabel = `${formatWeekLabel(wk)} — ${new Date().toLocaleDateString("fr-FR")}`;
      const label = prompt("Nom de l'archive :", defaultLabel);
      if (label === null) return;

      const slotsClone = JSON.parse(JSON.stringify(state.data.weeks[wk] || {}));
      Object.values(slotsClone).forEach((s) => {
        if (s && s.type === "dish" && s.dishId) {
          const d = getDishById(s.dishId);
          if (d) s.dishName = d.name;
        }
      });

      state.data.archives.unshift({
        id: `arch_${Date.now()}`,
        date: new Date().toISOString(),
        label: label.trim() || defaultLabel,
        weekKey: wk,
        slots: slotsClone,
      });
      markDirty();
      renderArchives();
      showToast("Semaine ajoutée aux archives.", "ok");
    });

    $("btn-clear-week").addEventListener("click", () => {
      const wk = state.activeWeek;
      if (!wk) return;
      if (!confirm(`Réinitialiser tous les créneaux de « ${formatWeekLabel(wk)} » à vide ?`)) return;
      ALL_SLOTS.forEach(({ key }) => {
        state.data.weeks[wk][key] = { type: "empty" };
      });
      markDirty();
      renderAll();
      showToast("Semaine réinitialisée.");
    });

    // Modale Slot
    $("slot-set-out").addEventListener("click", () => {
      if (!state.slotModalContext) return;
      const note = $("slot-note-input").value.trim();
      const value = note ? { type: "out", note } : { type: "out" };
      setSlotValue(state.slotModalContext.weekKey, state.slotModalContext.slotKey, value);
      $("modal-slot").hidden = true;
    });

    $("quick-dish-photo-input").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        pendingQuickDishPhotoDataUrl = await resizeImageFileToDataUrl(file, 720, 480);
        $("quick-dish-photo-name").textContent = `Photo prête : ${file.name}`;
      } catch (err) {
        showToast(err.message || "Impossible de lire cette photo.", "error");
      }
      e.target.value = "";
    });

    $("slot-quick-create-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.slotModalContext) return;
      const desc = $("quick-dish-desc").value.trim();
      if (!desc) return;

      const submitBtn = $("btn-quick-create-submit");
      const statusEl = $("quick-dish-status");
      const useAi = $("quick-dish-use-ai").checked;
      submitBtn.disabled = true;
      statusEl.hidden = false;

      try {
        // Conserve toujours exactement le titre saisi par l'utilisateur (ex. « purée congelé + poulet »)
        const dishName = desc;
        let notes = "";
        let time = 25;
        let tags = [];
        let ingredients = [];
        let aiPhotoQuery = "";

        if (useAi && state.geminiKey) {
          statusEl.textContent = "Préparation des ingrédients pour la liste de courses…";
          const enriched = await enrichDishWithGemini(desc);
          if (enriched) {
            notes = enriched.notes || "";
            time = enriched.time || 25;
            tags = enriched.tags || [];
            ingredients = enriched.ingredients || [];
            aiPhotoQuery = enriched.photoQuery || "";
          }
        }

        // Photo : photo perso > vraie photo culinaire (Openverse / Wikimedia / TheMealDB, gratuit sans clé) > carte pastel
        const now = Date.now();
        let imgKey = "";
        let imgUrl = "";

        if (pendingQuickDishPhotoDataUrl) {
          const baseImgKey = slugifyImageKey(dishName);
          const keyTaken = state.data.dishes.some((d) => d.imgKey === baseImgKey);
          imgKey = keyTaken ? `${baseImgKey}_${now.toString(36).slice(-4)}` : baseImgKey;
          if (state.mode === "github") {
            statusEl.textContent = "Enregistrement privé de votre photo…";
            await uploadDishImageToGitHub(imgKey, pendingQuickDishPhotoDataUrl);
          } else {
            state.imageCache.set(imgKey, pendingQuickDishPhotoDataUrl);
          }
        } else if (useAi) {
          statusEl.textContent = "Recherche d'une vraie photo culinaire…";
          const foundUrl = await pickBestRealFoodPhotoUrl(dishName, desc, aiPhotoQuery);
          if (foundUrl) {
            imgUrl = foundUrl;
          } else {
            const fallbackDataUrl = createPastelDishCardDataUrl(dishName, tags);
            const baseImgKey = slugifyImageKey(dishName);
            const keyTaken = state.data.dishes.some((d) => d.imgKey === baseImgKey);
            imgKey = keyTaken ? `${baseImgKey}_${now.toString(36).slice(-4)}` : baseImgKey;
            if (state.mode === "github") {
              statusEl.textContent = "Création de l'illustration de la recette…";
              await uploadDishImageToGitHub(imgKey, fallbackDataUrl);
            } else {
              state.imageCache.set(imgKey, fallbackDataUrl);
            }
          }
        }

        const weekCounts = {};
        getWeekKeys().forEach((wk) => (weekCounts[wk] = 0));
        const newDish = {
          id: `d_${now.toString(36)}`,
          name: dishName,
          origin: "perso",
          audience: "both",
          time,
          favorite: false,
          manualQuick: true,
          archived: false,
          createdAt: now,
          lastUsedAt: now,
          imgKey,
          imgUrl,
          tags,
          notes,
          counts: weekCounts,
          ingredients,
        };

        state.data.dishes.unshift(newDish);

        const note = $("slot-note-input").value.trim();
        const slotVal = { type: "dish", dishId: newDish.id };
        if (note) slotVal.note = note;
        setSlotValue(state.slotModalContext.weekKey, state.slotModalContext.slotKey, slotVal);

        resetSlotQuickCreateForm();
        $("modal-slot").hidden = true;
        showToast(`« ${newDish.name} » ajouté au planning et à vos recettes !`, "ok");
      } catch (err) {
        statusEl.textContent = err.message || "Erreur lors de la création du plat.";
        showToast(err.message || "Erreur lors de la création du plat.", "error");
      } finally {
        submitBtn.disabled = false;
      }
    });

    $("slot-set-empty").addEventListener("click", () => {
      if (!state.slotModalContext) return;
      setSlotValue(state.slotModalContext.weekKey, state.slotModalContext.slotKey, { type: "empty" });
      $("modal-slot").hidden = true;
    });

    $("slot-dish-search").addEventListener("input", renderSlotDishOptions);
    $("slot-match-week").addEventListener("change", renderSlotDishOptions);

    $("slot-dish-list").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-pick-dish]");
      if (!btn || !state.slotModalContext) return;
      const note = $("slot-note-input").value.trim();
      const slotVal = { type: "dish", dishId: btn.dataset.pickDish };
      if (note) slotVal.note = note;
      setSlotValue(state.slotModalContext.weekKey, state.slotModalContext.slotKey, slotVal);
      $("modal-slot").hidden = true;
    });

    // Recettes : filtres
    $("recipes-search").addEventListener("input", (e) => {
      state.recipeFilters.search = e.target.value;
      renderRecipes();
    });

    $("origin-filter").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-origin]");
      if (!btn) return;
      state.recipeFilters.origin = btn.dataset.origin;
      $("origin-filter")
        .querySelectorAll(".seg-btn")
        .forEach((b) => b.classList.toggle("is-active", b === btn));
      renderRecipes();
    });

    $("audience-filter").addEventListener("change", (e) => {
      state.recipeFilters.audience = e.target.value;
      renderRecipes();
    });

    $("tags-filter-bar").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-tag]");
      if (!btn) return;
      state.recipeFilters.tag = btn.dataset.tag;
      renderRecipes();
    });

    $("btn-new-dish").addEventListener("click", () => openDishModal(null));

    $("recipes-grid").addEventListener("click", (e) => {
      const restoreBtn = e.target.closest("[data-restore-dish]");
      if (restoreBtn) {
        const dish = getDishById(restoreBtn.dataset.restoreDish);
        if (!dish) return;
        dish.archived = false;
        dish.lastUsedAt = Date.now();
        markDirty();
        renderAll();
        showToast(`« ${dish.name} » restauré dans Mes plats.`, "ok");
        return;
      }
      const favBtn = e.target.closest("[data-toggle-fav]");
      if (favBtn) {
        const dish = getDishById(favBtn.dataset.toggleFav);
        if (!dish) return;
        dish.favorite = !dish.favorite;
        if (dish.favorite) {
          dish.archived = false;
        }
        markDirty();
        renderAll();
        showToast(dish.favorite ? "Ajouté à Mes favoris ★" : "Retiré des favoris.", "ok");
        return;
      }
      const resetBtn = e.target.closest("[data-reset-filters]");
      if (resetBtn) {
        state.recipeFilters.search = "";
        state.recipeFilters.audience = "all";
        state.recipeFilters.tag = "";
        $("recipes-search").value = "";
        renderRecipes();
        return;
      }
      const editBtn = e.target.closest("[data-edit-dish]");
      if (editBtn) {
        openDishModal(editBtn.dataset.editDish);
        return;
      }
      const assignBtn = e.target.closest("[data-assign-dish]");
      if (assignBtn) {
        openAssignModal(assignBtn.dataset.assignDish);
      }
    });

    // Modale Recette (ajout / édition / suppression / photo privée)
    $("btn-add-ingredient-row").addEventListener("click", () => {
      const row = createIngredientRow();
      $("dish-ingredients-list").appendChild(row);
      row.querySelector(".ing-name").focus();
    });

    $("btn-find-dish-photo").addEventListener("click", async () => {
      const name = $("dish-name").value.trim();
      const notes = $("dish-notes").value.trim();
      if (!name) {
        showToast("Saisissez d'abord le nom du plat pour trouver une photo.", "info");
        $("dish-name").focus();
        return;
      }
      const btn = $("btn-find-dish-photo");
      const box = $("dish-photo-suggestions");
      btn.disabled = true;
      btn.textContent = "Recherche…";
      box.hidden = false;
      box.innerHTML = `<div class="photo-suggestion-status">Recherche de vraies photos culinaires pour « ${escapeHtml(name)} »…</div>`;

      try {
        const photos = await findRealFoodPhotos(name, notes, "", 6);
        if (!photos.length) {
          box.innerHTML = `<div class="photo-suggestion-status">Aucune photo trouvée pour ce nom. Essayez un nom plus simple ou utilisez « Photo perso ».</div>`;
        } else {
          box.innerHTML = `
            <div class="photo-suggestion-status">Cliquez sur la photo qui vous plaît :</div>
            <div class="photo-suggestion-grid">
              ${photos
                .map(
                  (p) => `
                <button type="button" class="photo-suggestion-btn" data-pick-photo-url="${escapeHtml(p.url)}" title="${escapeHtml(p.title || name)}">
                  <img src="${escapeHtml(p.url)}" alt="${escapeHtml(name)}" loading="lazy" referrerpolicy="no-referrer" />
                </button>
              `
                )
                .join("")}
            </div>
          `;
        }
      } catch {
        box.innerHTML = `<div class="photo-suggestion-status">Erreur réseau pendant la recherche de photos.</div>`;
      } finally {
        btn.disabled = false;
        btn.textContent = "Trouver une photo";
      }
    });

    $("dish-photo-suggestions").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-pick-photo-url]");
      if (!btn) return;
      const url = btn.dataset.pickPhotoUrl;
      if (!url) return;
      state.pendingPhotoUrl = url;
      state.pendingPhotoDataUrl = null;
      state.pendingPhotoRemoved = false;
      updateDishPhotoPreview(url);
      $("dish-photo-suggestions")
        .querySelectorAll(".photo-suggestion-btn")
        .forEach((b) => b.classList.toggle("is-selected", b === btn));
    });

    $("dish-photo-input").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const dataUrl = await resizeImageFileToDataUrl(file, 720, 480);
        state.pendingPhotoDataUrl = dataUrl;
        state.pendingPhotoUrl = null;
        state.pendingPhotoRemoved = false;
        updateDishPhotoPreview(dataUrl);
      } catch (err) {
        showToast(err.message || "Impossible de préparer cette photo.", "error");
      }
      e.target.value = "";
    });

    $("btn-remove-dish-photo").addEventListener("click", () => {
      state.pendingPhotoDataUrl = null;
      state.pendingPhotoUrl = null;
      state.pendingPhotoRemoved = true;
      updateDishPhotoPreview(null);
    });

    $("dish-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const id = $("dish-id").value;
      const name = $("dish-name").value.trim();
      if (!name) return;

      const submitBtn = $("dish-form").querySelector('button[type="submit"]');
      submitBtn.disabled = true;

      try {
        const origin = $("dish-origin").value;
        const audience = $("dish-audience").value;
        const time = Math.max(0, parseInt($("dish-time").value, 10) || 0);
        const tags = $("dish-tags")
          .value.split(",")
          .map((t) => t.trim())
          .filter(Boolean);
        const favorite = Boolean($("dish-favorite").checked);
        const notes = $("dish-notes").value.trim();

        const ingredients = [];
        $("dish-ingredients-list")
          .querySelectorAll(".ingredient-row")
          .forEach((row) => {
            const ingName = row.querySelector(".ing-name").value.trim();
            if (!ingName) return;
            ingredients.push({
              name: ingName,
              qty: row.querySelector(".ing-qty").value.trim(),
              aisle: row.querySelector(".ing-aisle").value,
            });
          });

        let targetDish = id ? getDishById(id) : null;
        let finalImgKey = targetDish ? targetDish.imgKey || "" : "";
        let finalImgUrl = targetDish ? targetDish.imgUrl || "" : "";

        if (state.pendingPhotoRemoved) {
          finalImgKey = "";
          finalImgUrl = "";
        } else if (state.pendingPhotoDataUrl) {
          finalImgKey = finalImgKey || slugifyImageKey(name);
          finalImgUrl = "";
          if (state.mode === "github") {
            submitBtn.textContent = "Envoi de la photo…";
            await uploadDishImageToGitHub(finalImgKey, state.pendingPhotoDataUrl);
          } else {
            state.imageCache.set(finalImgKey, state.pendingPhotoDataUrl);
          }
        } else if (state.pendingPhotoUrl) {
          finalImgKey = "";
          finalImgUrl = state.pendingPhotoUrl;
        }

        if (targetDish) {
          targetDish.name = name;
          targetDish.origin = origin;
          targetDish.audience = audience;
          targetDish.time = time;
          targetDish.favorite = favorite;
          if (favorite) targetDish.archived = false;
          targetDish.imgKey = finalImgKey;
          targetDish.imgUrl = finalImgUrl;
          targetDish.tags = tags;
          targetDish.notes = notes;
          targetDish.ingredients = ingredients;
          showToast("Plat mis à jour.", "ok");
        } else {
          const weekCounts = {};
          getWeekKeys().forEach((wk) => (weekCounts[wk] = 0));
          const prefix = origin === "idee" ? "i_" : "d_";
          const newDish = {
            id: `${prefix}${Date.now().toString(36)}`,
            name,
            origin,
            audience,
            time,
            favorite,
            imgKey: finalImgKey,
            imgUrl: finalImgUrl,
            tags,
            notes,
            counts: weekCounts,
            ingredients,
          };
          state.data.dishes.unshift(newDish);
          showToast("Nouveau plat ajouté au carnet.", "ok");
        }

        state.pendingPhotoDataUrl = null;
        state.pendingPhotoUrl = null;
        state.pendingPhotoRemoved = false;
        $("modal-dish").hidden = true;
        markDirty();
        renderAll();
      } catch (err) {
        showToast(err.message || "Erreur lors de l'enregistrement.", "error");
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Enregistrer le plat";
      }
    });

    $("btn-delete-dish").addEventListener("click", () => {
      const id = $("dish-id").value;
      const dish = getDishById(id);
      if (!dish) return;
      if (!confirm(`Supprimer définitivement « ${dish.name} » ?`)) return;

      state.data.dishes = state.data.dishes.filter((d) => d.id !== id);
      // Nettoie les créneaux qui pointaient dessus
      getWeekKeys().forEach((wk) => {
        Object.keys(state.data.weeks[wk]).forEach((sk) => {
          const slot = state.data.weeks[wk][sk];
          if (slot && slot.type === "dish" && slot.dishId === id) {
            state.data.weeks[wk][sk] = { type: "empty" };
          }
        });
      });

      $("modal-dish").hidden = true;
      markDirty();
      renderAll();
      showToast("Plat supprimé.");
    });

    // Modale Planifier depuis Recettes
    $("assign-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const dishId = $("assign-dish-id").value;
      const weekKey = $("assign-week").value;
      const slotKey = $("assign-slot").value;
      const note = $("assign-note").value.trim();

      const slotVal = { type: "dish", dishId };
      if (note) slotVal.note = note;
      setSlotValue(weekKey, slotKey, slotVal);
      $("modal-assign").hidden = true;
      showToast(`Plat ajouté à ${formatWeekLabel(weekKey)}.`, "ok");
    });

    // Courses : scope, masquage, cochage, extras, copie
    $("shopping-scope-control").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-scope]");
      if (!btn) return;
      state.data.shoppingScope = btn.dataset.scope;
      markDirty();
      renderShopping();
      renderNavBadges();
    });

    $("toggle-hide-checked").addEventListener("change", (e) => {
      state.prefs.hideChecked = e.target.checked;
      savePrefs();
      renderShopping();
    });

    $("shopping-aisles").addEventListener("change", (e) => {
      const input = e.target.closest("[data-check-item]");
      if (!input) return;
      const key = input.dataset.checkItem;
      if (input.checked) {
        state.data.checkedShopping[key] = true;
      } else {
        delete state.data.checkedShopping[key];
      }
      markDirty();
      renderShopping();
      renderNavBadges();
    });

    $("shopping-aisles").addEventListener("click", (e) => {
      const removeBtn = e.target.closest("[data-remove-extra]");
      if (removeBtn) {
        const idx = parseInt(removeBtn.dataset.removeExtra, 10);
        if (!Number.isNaN(idx)) {
          state.data.extraShopping.splice(idx, 1);
          markDirty();
          renderShopping();
          renderNavBadges();
        }
        return;
      }
      const rowContent = e.target.closest("[data-toggle-item]");
      if (rowContent) {
        const key = rowContent.dataset.toggleItem;
        if (state.data.checkedShopping[key]) delete state.data.checkedShopping[key];
        else state.data.checkedShopping[key] = true;
        markDirty();
        renderShopping();
        renderNavBadges();
      }
    });

    $("extra-shopping-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const name = $("extra-item-name").value.trim();
      if (!name) return;
      const qty = $("extra-item-qty").value.trim();
      const aisle = $("extra-item-aisle").value;

      state.data.extraShopping.push({
        id: `extra_${Date.now().toString(36)}`,
        name,
        qty,
        aisle,
      });
      $("extra-item-name").value = "";
      $("extra-item-qty").value = "";
      markDirty();
      renderShopping();
      renderNavBadges();
    });

    $("btn-uncheck-all").addEventListener("click", () => {
      state.data.checkedShopping = {};
      markDirty();
      renderShopping();
      renderNavBadges();
      showToast("Liste réinitialisée.");
    });

    $("btn-copy-shopping").addEventListener("click", async () => {
      const items = computeShoppingItems().filter((i) => !state.data.checkedShopping[i.key]);
      if (!items.length) {
        showToast("Aucun article restant à copier.");
        return;
      }
      const grouped = new Map();
      items.forEach((i) => {
        if (!grouped.has(i.aisle)) grouped.set(i.aisle, []);
        grouped.get(i.aisle).push(i);
      });
      const lines = ["Liste de courses :"];
      grouped.forEach((arr, aisle) => {
        lines.push(`\n• ${aisle}`);
        arr.forEach((i) => {
          lines.push(`  - ${i.name}${i.qty ? ` (${i.qty})` : ""}`);
        });
      });
      try {
        await navigator.clipboard.writeText(lines.join("\n"));
        showToast("Liste copiée dans le presse-papiers.", "ok");
      } catch {
        showToast("Impossible d'accéder au presse-papiers.", "error");
      }
    });

    // Nutrition (clé Gemini, scan photo, ajout manuel, objectifs, suppression)
    $("toggle-gemini-visibility").addEventListener("click", () => {
      const inp = $("input-gemini-key");
      inp.type = inp.type === "password" ? "text" : "password";
    });

    $("btn-save-gemini-key").addEventListener("click", () => {
      const val = $("input-gemini-key").value.replace(/\s+/g, "");
      if (!val) {
        showToast("Collez d'abord votre clé Google Gemini.", "error");
        return;
      }
      state.geminiKey = val;
      cachedGeminiModelsKey = "";
      cachedGeminiModels = [];
      localStorage.setItem(STORAGE_KEY_GEMINI, val);
      updateGeminiKeyUi();
      showToast("Clé IA enregistrée sur cet appareil.", "ok");
    });

    $("btn-clear-gemini-key").addEventListener("click", () => {
      state.geminiKey = "";
      localStorage.removeItem(STORAGE_KEY_GEMINI);
      updateGeminiKeyUi();
      showToast("Clé IA effacée de cet appareil.");
    });

    $("nutrition-camera-input").addEventListener("change", (e) => {
      handleNutritionPhotoFile(e.target.files[0]);
      e.target.value = "";
    });

    $("nutrition-gallery-input").addEventListener("change", (e) => {
      handleNutritionPhotoFile(e.target.files[0]);
      e.target.value = "";
    });

    $("nutrition-text-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const desc = $("nutrition-hint-input").value.trim();
      if (!desc) {
        showToast("Décrivez votre repas pour obtenir une estimation.", "error");
        $("nutrition-hint-input").focus();
        return;
      }
      // Si une photo est déjà chargée, on réanalyse avec la nouvelle précision ; sinon mode texte sans photo
      if (state.scanPhotoDataUrl) {
        runNutritionAnalysis({ isRefinement: Boolean(state.scanAnalysis), textOnly: false });
      } else {
        state.scanAnalysis = null;
        state.scanContextNotes = [];
        $("result-refine-input").value = "";
        runNutritionAnalysis({ isRefinement: false, textOnly: true });
      }
    });

    $("btn-reanalyze-photo").addEventListener("click", () => {
      runNutritionAnalysis({ isRefinement: Boolean(state.scanAnalysis), textOnly: false });
    });

    $("btn-refine-analysis").addEventListener("click", () => {
      runNutritionAnalysis({ isRefinement: true, textOnly: !state.scanPhotoDataUrl });
    });

    $("result-refine-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runNutritionAnalysis({ isRefinement: true, textOnly: !state.scanPhotoDataUrl });
      }
    });

    $("btn-reset-scan").addEventListener("click", resetNutritionScan);
    $("btn-cancel-result").addEventListener("click", resetNutritionScan);

    $("nutrition-result-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const saveBtn = $("btn-save-nutrition-entry");
      saveBtn.disabled = true;
      try {
        const name = $("result-meal-name").value.trim();
        if (!name) return;
        const period = $("result-meal-period").value;
        const calories = Math.max(0, Math.round(Number($("result-calories").value) || 0));
        const proteins = Math.max(0, Math.round(Number($("result-proteins").value) || 0));

        let imgKey = "";
        if (state.scanThumbDataUrl) {
          imgKey = `meal_${Date.now().toString(36)}`;
          if (state.mode === "github") {
            saveBtn.textContent = "Envoi de la photo…";
            await uploadDishImageToGitHub(imgKey, state.scanThumbDataUrl);
          } else {
            state.imageCache.set(imgKey, state.scanThumbDataUrl);
          }
        }

        const entry = {
          id: `nut_${Date.now().toString(36)}`,
          date: getTodayIsoDate(),
          createdAt: Date.now(),
          name,
          period,
          calories,
          proteins,
          carbs: state.scanAnalysis?.carbs || 0,
          fat: state.scanAnalysis?.fat || 0,
          items: state.scanAnalysis?.items || [],
          comment: state.scanAnalysis?.comment || "",
          imgKey,
        };

        state.data.nutritionLog.unshift(entry);
        resetNutritionScan();

        markDirty();
        renderNutrition();
        showToast("Repas enregistré dans votre suivi du jour.", "ok");
      } catch (err) {
        showToast(err.message || "Erreur lors de l'enregistrement.", "error");
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = "Enregistrer dans mon suivi du jour";
      }
    });

    $("btn-toggle-manual-nutrition").addEventListener("click", () => {
      const form = $("nutrition-manual-form");
      form.hidden = !form.hidden;
      if (!form.hidden) {
        $("manual-meal-period").value = guessMealPeriodByHour();
        $("manual-meal-name").focus();
      }
    });

    $("nutrition-manual-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const name = $("manual-meal-name").value.trim();
      if (!name) return;
      const period = $("manual-meal-period").value;
      const calories = Math.max(0, Math.round(Number($("manual-calories").value) || 0));
      const proteins = Math.max(0, Math.round(Number($("manual-proteins").value) || 0));

      state.data.nutritionLog.unshift({
        id: `nut_${Date.now().toString(36)}`,
        date: getTodayIsoDate(),
        createdAt: Date.now(),
        name,
        period,
        calories,
        proteins,
        carbs: 0,
        fat: 0,
        items: [],
        comment: "",
        imgKey: "",
      });

      $("manual-meal-name").value = "";
      $("manual-calories").value = "";
      $("manual-proteins").value = "";
      $("nutrition-manual-form").hidden = true;

      markDirty();
      renderNutrition();
      showToast("Repas ajouté au suivi du jour.", "ok");
    });

    const openSportForm = (dateIso = getTodayIsoDate()) => {
      $("nutrition-goals-form").hidden = true;
      const form = $("nutrition-sport-form");
      form.hidden = false;
      $("sport-date").value = dateIso || getTodayIsoDate();
      form.scrollIntoView({ behavior: "smooth", block: "nearest" });
      $("sport-calories").focus();
    };

    $("btn-toggle-sport").addEventListener("click", () => {
      const form = $("nutrition-sport-form");
      if (form.hidden) {
        openSportForm(getTodayIsoDate());
      } else {
        form.hidden = true;
      }
    });

    $("daily-sport-summary").addEventListener("click", (e) => {
      if (e.target.closest("[data-open-sport-form]")) {
        openSportForm(getTodayIsoDate());
      }
    });

    $("nutrition-sport-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const date = $("sport-date").value || getTodayIsoDate();
      const activity = $("sport-activity").value.trim() || "Séance de sport";
      const calories = Math.max(0, Math.round(Number($("sport-calories").value) || 0));
      if (!calories) return;

      if (!Array.isArray(state.data.sportLog)) state.data.sportLog = [];
      state.data.sportLog.unshift({
        id: `s_${Date.now().toString(36)}`,
        date,
        activity,
        calories,
        createdAt: Date.now(),
      });
      $("sport-activity").value = "";
      $("sport-calories").value = "";
      $("nutrition-sport-form").hidden = true;
      markDirty();
      renderNutrition();
      showToast(`Séance « ${activity} » (−${calories} kcal) ajoutée !`, "ok");
    });

    $("btn-toggle-goals").addEventListener("click", () => {
      $("nutrition-sport-form").hidden = true;
      $("nutrition-goals-form").hidden = !$("nutrition-goals-form").hidden;
    });

    $("nutrition-goals-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const cal = Math.max(800, Math.round(Number($("goal-calories").value) || 2000));
      const prot = Math.max(20, Math.round(Number($("goal-proteins").value) || 90));
      state.data.nutritionGoals = { calories: cal, proteins: prot };
      $("nutrition-goals-form").hidden = true;
      markDirty();
      renderNutrition();
      showToast("Objectifs mis à jour.", "ok");
    });

    $("nutrition-log-list").addEventListener(
      "toggle",
      (e) => {
        const el = e.target;
        if (!el || el.tagName !== "DETAILS") return;
        if (el.dataset.nutWeek) {
          nutritionOpenWeeks.set(el.dataset.nutWeek, el.open);
        } else if (el.dataset.nutDay) {
          nutritionOpenDays.set(el.dataset.nutDay, el.open);
        }
      },
      true
    );

    $("nutrition-log-list").addEventListener("click", (e) => {
      const addSportBtn = e.target.closest("[data-add-sport-date]");
      if (addSportBtn) {
        openSportForm(addSportBtn.dataset.addSportDate);
        return;
      }
      const delSportBtn = e.target.closest("[data-delete-sport]");
      if (delSportBtn) {
        if (!confirm("Supprimer cette séance de sport ?")) return;
        const id = delSportBtn.dataset.deleteSport;
        state.data.sportLog = (state.data.sportLog || []).filter((item) => item.id !== id);
        markDirty();
        renderNutrition();
        showToast("Séance de sport supprimée.");
        return;
      }
      const editBtn = e.target.closest("[data-edit-nutrition]");
      if (editBtn) {
        openNutritionEditModal(editBtn.dataset.editNutrition);
        return;
      }
      const delBtn = e.target.closest("[data-delete-nutrition]");
      if (!delBtn) return;
      if (!confirm("Supprimer ce repas de votre suivi nutrition ?")) return;
      const id = delBtn.dataset.deleteNutrition;
      state.data.nutritionLog = (state.data.nutritionLog || []).filter((item) => item.id !== id);
      markDirty();
      renderNutrition();
      showToast("Entrée supprimée.");
    });

    $("nutrition-edit-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const id = $("edit-nut-id").value;
      const entry = (state.data.nutritionLog || []).find((item) => item.id === id);
      if (!entry) return;

      const name = $("edit-nut-name").value.trim();
      if (!name) return;

      entry.name = name;
      entry.period = $("edit-nut-period").value;
      entry.date = $("edit-nut-date").value || entry.date || getTodayIsoDate();
      entry.calories = Math.max(0, Math.round(Number($("edit-nut-calories").value) || 0));
      entry.proteins = Math.max(0, Math.round(Number($("edit-nut-proteins").value) || 0));
      entry.carbs = Math.max(0, Math.round(Number($("edit-nut-carbs").value) || 0));
      entry.fat = Math.max(0, Math.round(Number($("edit-nut-fat").value) || 0));
      entry.comment = $("edit-nut-comment").value.trim();
      if (Array.isArray(editingNutritionItems)) {
        entry.items = editingNutritionItems;
      }

      $("modal-nutrition-edit").hidden = true;
      markDirty();
      renderNutrition();
      showToast("Repas mis à jour.", "ok");
    });

    $("btn-edit-nut-delete").addEventListener("click", () => {
      const id = $("edit-nut-id").value;
      if (!id) return;
      if (!confirm("Supprimer ce repas de votre suivi nutrition ?")) return;
      state.data.nutritionLog = (state.data.nutritionLog || []).filter((item) => item.id !== id);
      $("modal-nutrition-edit").hidden = true;
      markDirty();
      renderNutrition();
      showToast("Entrée supprimée.");
    });

    async function recalculateEditingNutritionEntry() {
      const id = $("edit-nut-id").value;
      const entry = (state.data.nutritionLog || []).find((item) => item.id === id);
      if (!entry) return;

      const btn = $("btn-edit-nut-recalc");
      const errBox = $("edit-nut-error");
      errBox.hidden = true;
      btn.disabled = true;
      btn.textContent = "Calcul…";

      try {
        const editedMealName = $("edit-nut-name").value.trim();
        const refinement = $("edit-nut-refine").value.trim();
        const photoUrl = entry.imgKey ? await fetchDishImage(entry.imgKey) : null;

        const result = await analyzeMealWithGemini({
          dataUrl: photoUrl,
          description: editedMealName || entry.name,
          previousAnalysis: {
            mealName: entry.name,
            calories: Number($("edit-nut-calories").value) || entry.calories || 0,
            proteins: Number($("edit-nut-proteins").value) || entry.proteins || 0,
          },
          editedMealName,
          refinement,
          contextNotes: [],
        });

        $("edit-nut-name").value = result.mealName;
        $("edit-nut-calories").value = result.calories;
        $("edit-nut-proteins").value = result.proteins;
        $("edit-nut-carbs").value = result.carbs || "";
        $("edit-nut-fat").value = result.fat || "";
        if (result.comment) $("edit-nut-comment").value = result.comment;
        editingNutritionItems = result.items || [];
        $("edit-nut-refine").value = "";
        showToast("Valeurs recalculées ! Cliquez sur Enregistrer pour valider.", "ok");
      } catch (err) {
        errBox.textContent = err.message || "Impossible de recalculer par IA.";
        errBox.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = "Recalculer";
      }
    }

    $("btn-edit-nut-recalc").addEventListener("click", recalculateEditingNutritionEntry);
    $("edit-nut-refine").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        recalculateEditingNutritionEntry();
      }
    });

    // Archives
    $("btn-export-json").addEventListener("click", downloadBackupJson);

    $("archives-list").addEventListener("click", (e) => {
      const restoreBtn = e.target.closest("[data-restore-archive]");
      if (restoreBtn) {
        const idx = parseInt(restoreBtn.dataset.restoreArchive, 10);
        const arch = state.data.archives[idx];
        if (!arch) return;
        const targetWeek = arch.weekKey && state.data.weeks[arch.weekKey] ? arch.weekKey : state.activeWeek;
        if (!confirm(`Restaurer « ${arch.label} » dans ${formatWeekLabel(targetWeek)} ?`)) return;
        state.data.weeks[targetWeek] = JSON.parse(JSON.stringify(arch.slots || {}));
        state.activeWeek = targetWeek;
        markDirty();
        renderAll();
        switchView("planning");
        showToast("Semaine restaurée dans le planning.", "ok");
        return;
      }

      const delBtn = e.target.closest("[data-delete-archive]");
      if (delBtn) {
        const idx = parseInt(delBtn.dataset.deleteArchive, 10);
        if (!confirm("Supprimer cette archive ?")) return;
        state.data.archives.splice(idx, 1);
        markDirty();
        renderArchives();
      }
    });

    // Modale Paramètres
    $("toggle-autosave").addEventListener("change", (e) => {
      state.prefs.autosave = e.target.checked;
      savePrefs();
    });

    $("btn-settings-export").addEventListener("click", downloadBackupJson);

    $("settings-import-input").addEventListener("change", (e) => {
      handleLocalFileImport(e.target.files[0], { keepGitHubMode: state.mode === "github" });
      e.target.value = "";
      $("modal-settings").hidden = true;
    });

    $("btn-disconnect").addEventListener("click", () => {
      if (!confirm("Effacer le jeton GitHub et la clé IA de cet appareil et verrouiller le carnet ?")) return;
      clearTimeout(state.saveTimer);
      clearSavedConfig();
      localStorage.removeItem(STORAGE_KEY_GEMINI);
      state.geminiKey = "";
      state.data = null;
      state.dirty = false;
      state.imageCache.clear();
      state.imageMissing.clear();
      closeAllModals();
      $("app-shell").hidden = true;
      $("auth-screen").hidden = false;
      fillAuthForm();
      showToast("Jeton effacé de cet appareil.");
    });

    // Fermeture des modales
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = $(btn.dataset.closeModal);
        if (target) target.hidden = true;
      });
    });

    document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) backdrop.hidden = true;
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeAllModals();
    });
  }

  // ==================== INITIALISATION ====================
  async function init() {
    loadSavedConfig();
    fillAuthForm();
    bindEvents();

    // Auto-reconnexion si le jeton est déjà enregistré sur cet appareil
    if (state.cfg.token && state.cfg.owner) {
      const btn = $("btn-connect");
      btn.disabled = true;
      btn.querySelector("span").textContent = "Ouverture automatique…";
      try {
        const { data, sha } = await fetchFromGitHub(state.cfg);
        state.data = data;
        state.sha = sha;
        state.mode = "github";
        updateSyncStatus("ok", "Synchronisé");
        openApp();
      } catch (err) {
        const errBox = $("auth-error");
        errBox.textContent = err.message || "Reconnexion automatique impossible. Vérifiez votre jeton.";
        errBox.hidden = false;
      } finally {
        btn.disabled = false;
        btn.querySelector("span").textContent = "Ouvrir mon carnet";
      }
    }
  }

  init();
})();
