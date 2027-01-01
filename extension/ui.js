/* Shared UI controller for popup.html and manager.html (EN default / RU switcher). */
(function () {
  "use strict";

  const isManager = document.body.classList.contains("mode-manager");
  const urlParams = new URLSearchParams(window.location.search);
  const initialTabId = urlParams.get("tabId") ? Number(urlParams.get("tabId")) : null;
  const initialGuildId = urlParams.get("guildId") || null;
  const initialMode = urlParams.get("mode") === "channel" ? "channel" : "server";

  const DEFAULT_OPTS = {
    formatMode: "auto",
    sizeMode: "original",
    downloadMode: "zip",
    includeStickers: true,
    splitFolders: true,
    includeMetadata: true,
    includeIcon: true,
    includeIdInName: false,
    saveAs: false,
  };

  const state = {
    lang: "en",
    tabId: initialTabId,
    mode: initialMode, // "server" | "channel"
    guild: null,
    guilds: [],
    emojis: [],
    stickers: [],
    channelName: null,
    channelHintCount: 0,
    channelEmojisMap: new Map(),
    channelStickersMap: new Map(),
    source: "none",
    diagnostics: null,
    filter: "all",
    search: "",
    selectedEmojiIds: new Set(),
    selectedStickerIds: new Set(),
    options: { ...DEFAULT_OPTS },
    job: null,
    previewItem: null,
    lastView: null, // tracks empty/error view so switching language re-renders it cleanly
  };

  const els = {
    sourceBadge: document.getElementById("source-badge"),
    btnLang: document.getElementById("btn-lang"),
    modeSwitch: document.getElementById("mode-switch"),
    channelHintPill: document.getElementById("channel-hint-pill"),
    channelBar: document.getElementById("channel-bar"),
    channelNameLabel: document.getElementById("channel-name-label"),
    btnChannelMerge: document.getElementById("btn-channel-merge"),
    btnChannelClear: document.getElementById("btn-channel-clear"),
    btnRefresh: document.getElementById("btn-refresh"),
    btnOpenManager: document.getElementById("btn-open-manager"),
    stateBox: document.getElementById("state-box"),
    serverBar: document.getElementById("server-bar"),
    guildIconWrap: document.getElementById("guild-icon-wrap"),
    guildSelect: document.getElementById("guild-select"),
    guildIdRow: document.getElementById("guild-id-row"),
    guildIdInput: document.getElementById("guild-id-input"),
    btnLoadGuildId: document.getElementById("btn-load-guild-id"),
    guildList: document.getElementById("guild-list"),
    managerGuildTitle: document.getElementById("manager-guild-title"),
    statsRow: document.getElementById("stats-row"),
    controlsBar: document.getElementById("controls-bar"),
    filterTabs: document.getElementById("filter-tabs"),
    searchInput: document.getElementById("search-input"),
    btnSelectToggle: document.getElementById("btn-select-toggle"),
    gridWrap: document.getElementById("grid-wrap"),
    emojiGrid: document.getElementById("emoji-grid"),
    optionsHint: document.getElementById("options-hint"),
    optFormat: document.getElementById("opt-format"),
    optSize: document.getElementById("opt-size"),
    optMode: document.getElementById("opt-mode"),
    optStickers: document.getElementById("opt-stickers"),
    optFolders: document.getElementById("opt-folders"),
    optMeta: document.getElementById("opt-meta"),
    optIcon: document.getElementById("opt-icon"),
    optId: document.getElementById("opt-id"),
    optSaveAs: document.getElementById("opt-saveas"),
    progressBox: document.getElementById("progress-box"),
    progressTitle: document.getElementById("progress-title"),
    progressPct: document.getElementById("progress-pct"),
    progressFill: document.getElementById("progress-fill"),
    progressDetail: document.getElementById("progress-detail"),
    btnCancel: document.getElementById("btn-cancel"),
    btnDownload: document.getElementById("btn-download"),
    btnDownloadLabel: document.getElementById("btn-download-label"),
    modal: document.getElementById("preview-modal"),
    modalBackdrop: document.getElementById("modal-backdrop"),
    modalClose: document.getElementById("modal-close"),
    modalImg: document.getElementById("modal-img"),
    modalTitle: document.getElementById("modal-title"),
    modalTags: document.getElementById("modal-tags"),
    modalDetails: document.getElementById("modal-details"),
    modalCopyUrl: document.getElementById("modal-copy-url"),
    modalDownloadOne: document.getElementById("modal-download-one"),
  };

  function tr() {
    return globalThis.DED_I18N.get(state.lang);
  }

  function applyStaticTranslations() {
    const t = tr();
    document.documentElement.lang = state.lang;
    if (isManager) document.title = t.managerPageTitle;

    if (els.btnLang) {
      els.btnLang.textContent = state.lang.toUpperCase();
      els.btnLang.title = t.langToggleTitle;
    }

    for (const node of document.querySelectorAll("[data-i18n]")) {
      const key = node.getAttribute("data-i18n");
      if (typeof t[key] === "string") node.textContent = t[key];
    }
    for (const node of document.querySelectorAll("[data-i18n-title]")) {
      const key = node.getAttribute("data-i18n-title");
      if (typeof t[key] === "string") node.title = t[key];
    }
    for (const node of document.querySelectorAll("[data-i18n-placeholder]")) {
      const key = node.getAttribute("data-i18n-placeholder");
      if (typeof t[key] === "string") node.placeholder = t[key];
    }
    for (const node of document.querySelectorAll("[data-i18n-aria]")) {
      const key = node.getAttribute("data-i18n-aria");
      if (typeof t[key] === "string") node.setAttribute("aria-label", t[key]);
    }

    updateOptionsHint();
    updateModeSwitchUI();
    updateDownloadButton();
    if (state.guild) {
      renderServerHeader();
      if (!els.gridWrap.classList.contains("hidden")) {
        renderGrid();
      }
    } else if (els.sourceBadge) {
      els.sourceBadge.textContent = t.brandSubDefault;
    }
    if (state.job && state.job.phase !== "idle") {
      renderProgress(state.job);
    }
    if (state.previewItem && !els.modal.classList.contains("hidden")) {
      openPreviewModal(state.previewItem.kind, state.previewItem.item);
    }
    if (state.lastView && !els.stateBox.classList.contains("hidden")) {
      renderSavedStateView(state.lastView);
    }
  }

  async function toggleLanguage() {
    state.lang = state.lang === "en" ? "ru" : "en";
    await browser.storage.local.set({ ded_lang: state.lang }).catch(() => {});
    applyStaticTranslations();
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function formatBytes(bytes) {
    const t = tr();
    if (!bytes) return `0 ${t.unitB}`;
    if (bytes < 1024) return `${bytes} ${t.unitB}`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ${t.unitKB}`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} ${t.unitMB}`;
  }

  function initials(name) {
    const parts = String(name || "D").trim().split(/\s+/).filter(Boolean);
    return parts.slice(0, 2).map((p) => p[0]).join("").toUpperCase() || "D";
  }

  function emojiPreviewUrl(emoji) {
    if (emoji.animated) {
      return `https://cdn.discordapp.com/emojis/${emoji.id}.webp?size=96&animated=true`;
    }
    return `https://cdn.discordapp.com/emojis/${emoji.id}.webp?size=96`;
  }

  function emojiFullUrl(emoji) {
    if (emoji.animated) {
      return `https://cdn.discordapp.com/emojis/${emoji.id}.gif`;
    }
    return `https://cdn.discordapp.com/emojis/${emoji.id}.png`;
  }

  function stickerPreviewUrl(sticker) {
    const ft = Number(sticker.format_type) || 1;
    if (ft === 3) return null; // Lottie JSON
    if (ft === 4) return `https://media.discordapp.net/stickers/${sticker.id}.gif`;
    if (ft === 2) return `https://cdn.discordapp.com/stickers/${sticker.id}.png`;
    return `https://media.discordapp.net/stickers/${sticker.id}.png?size=160`;
  }

  function stickerFullUrl(sticker) {
    const ft = Number(sticker.format_type) || 1;
    if (ft === 3) return `https://cdn.discordapp.com/stickers/${sticker.id}.json`;
    if (ft === 4) return `https://media.discordapp.net/stickers/${sticker.id}.gif`;
    return `https://cdn.discordapp.com/stickers/${sticker.id}.png`;
  }

  function showState(title, message, isError, actions, diagText) {
    els.stateBox.innerHTML = "";
    els.stateBox.classList.remove("hidden", "error");
    if (isError) els.stateBox.classList.add("error");
    els.stateBox.appendChild(el("div", "state-title", title));
    els.stateBox.appendChild(el("div", "", message));
    if (Array.isArray(actions) && actions.length > 0) {
      const row = el("div", "state-actions");
      for (const act of actions) {
        const b = el("button", "mini-btn", act.label);
        if (act.primary) {
          b.style.borderColor = "rgba(88, 101, 242, 0.65)";
          b.style.color = "#fff";
          b.style.background = "rgba(88, 101, 242, 0.25)";
        }
        b.addEventListener("click", act.onClick);
        row.appendChild(b);
      }
      els.stateBox.appendChild(row);
    }
    if (diagText) {
      els.stateBox.appendChild(el("pre", "state-diag", diagText));
    }
  }

  function hideState() {
    state.lastView = null;
    els.stateBox.classList.add("hidden");
  }

  function localizeBackendError(res) {
    const t = tr();
    if (!res) return t.noDiscordDefault;
    if (res.code === "NO_DISCORD_TAB") return t.errNoDiscordTab;
    if (res.code === "EMPTY_RESULT") return t.errEmptyResult;
    if (res.code === "MAIN_WORLD_ERROR" && res.rawError) return t.errMainWorld(res.rawError);
    if (res.code === "SCRIPT_ERROR" && res.rawError) return t.errScript(res.rawError);
    return res.error || t.noDiscordDefault;
  }

  function renderSavedStateView(view) {
    const t = tr();
    state.lastView = view;
    if (view.kind === "loading") {
      const msg = view.mode === "channel"
        ? t.loadingChannel
        : view.mode === "picker"
          ? t.loadingPicker
          : t.loadingServer;
      showState(t.loadingTitle, msg, false);
      return;
    }
    if (view.kind === "no_discord") {
      showState(t.noDiscordTitle, localizeBackendError(view.res), true);
      return;
    }
    if (view.kind === "invalid_id") {
      showState(t.invalidGuildIdTitle, t.invalidGuildIdMsg, true);
      return;
    }
    if (view.kind === "channel_empty") {
      showState(t.channelEmptyTitle, t.channelEmptyMsg, false);
      return;
    }
    if (view.kind === "channel_cleared") {
      showState(t.channelClearedTitle, t.channelClearedMsg, false);
      return;
    }
    if (view.kind === "picker_empty") {
      showState(t.pickerEmptyTitle, t.pickerEmptyMsg, false, [
        { label: t.btnRetryPicker, primary: true, onClick: () => fetchGuildData(state.guild ? state.guild.id : null, "picker") },
        { label: t.btnBackToServer, onClick: () => fetchGuildData(state.guild ? state.guild.id : null, "server") },
      ]);
      return;
    }
    if (view.kind === "server_empty") {
      const d = view.diagnostics || {};
      const diagSummary = [
        `webpack: ${d.hasWebpack ? "yes" : "no"} (${d.chunkKey || "-"}, c=${d.moduleCount || 0}, m=${d.factoryCount || 0}, matched=${d.matchedFactories || 0})`,
        `RestAPI: ${d.restClientCount || 0} | API status: ${d.apiStatus || "-"} ${d.apiError || ""}`.trim(),
        `EmojiStore: ${d.emojiStoreCount || 0} | GuildStore: ${d.guildStoreCount || 0} | StickersStore: ${d.stickersStoreCount || 0}`,
        `guildId: ${d.targetGuildId || "none"}`,
        d.emojiStoreMethods && d.emojiStoreMethods.length ? `${t.diagMethods}: ${d.emojiStoreMethods.slice(0, 8).join(", ")}` : "",
      ].filter(Boolean).join("\n");

      const actions = [
        {
          label: t.btnRetryServer,
          primary: true,
          onClick: () => fetchGuildData(state.guild ? state.guild.id : null, "server", false, true),
        },
        {
          label: t.btnManualPicker,
          onClick: () => fetchGuildData(state.guild ? state.guild.id : null, "picker", false, false),
        },
      ];
      if (state.channelHintCount > 0) {
        actions.push({
          label: t.btnOpenChat(state.channelHintCount),
          onClick: () => switchMode("channel"),
        });
      }
      actions.push({
        label: t.btnCopyDiag,
        onClick: async (ev) => {
          try {
            await navigator.clipboard.writeText(JSON.stringify(d, null, 2));
            const btn = ev.currentTarget;
            if (btn) {
              btn.textContent = tr().btnCopied;
              setTimeout(() => { btn.textContent = tr().btnCopyDiag; }, 1200);
            }
          } catch (_) {}
        },
      });

      const apiNote = view.apiStatus === 403 || view.apiStatus === 404
        ? t.serverEmptyApi403(view.apiStatus)
        : t.serverEmptyDefault;

      showState(t.serverEmptyTitle, apiNote, Boolean(view.apiStatus && view.apiStatus >= 400), actions, diagSummary);
      return;
    }
    if (view.kind === "error") {
      showState(t.errorTitle, view.message, true);
    }
  }

  function updateModeSwitchUI() {
    const t = tr();
    if (els.modeSwitch) {
      for (const btn of els.modeSwitch.querySelectorAll(".mode-btn")) {
        btn.classList.toggle("active", btn.dataset.mode === state.mode);
      }
    }
    if (els.channelHintPill) {
      const count = state.mode === "channel"
        ? (state.emojis.length + state.stickers.length)
        : state.channelHintCount;
      if (count > 0) {
        els.channelHintPill.textContent = String(count);
        els.channelHintPill.classList.remove("hidden");
      } else {
        els.channelHintPill.classList.add("hidden");
      }
    }
    if (els.channelBar) {
      els.channelBar.classList.toggle("hidden", state.mode !== "channel");
    }
    if (els.guildIdRow && !isManager) {
      els.guildIdRow.classList.toggle("hidden", state.mode !== "server");
    }
    if (els.channelNameLabel) {
      els.channelNameLabel.textContent = state.channelName
        ? `#${state.channelName}`
        : t.channelCurrent;
    }
  }

  async function loadPreferences() {
    try {
      const saved = await browser.storage.local.get(["ded_options", "ded_lang"]);
      if (saved && saved.ded_options) {
        state.options = { ...DEFAULT_OPTS, ...saved.ded_options };
      }
      if (saved && (saved.ded_lang === "en" || saved.ded_lang === "ru")) {
        state.lang = saved.ded_lang;
      } else {
        state.lang = globalThis.DED_I18N.DEFAULT_LANG;
      }
    } catch (_) {
      state.lang = globalThis.DED_I18N.DEFAULT_LANG;
    }
    applyOptionsToUI();
    applyStaticTranslations();
  }

  function applyOptionsToUI() {
    const o = state.options;
    els.optFormat.value = o.formatMode;
    els.optSize.value = o.sizeMode;
    els.optMode.value = o.downloadMode;
    els.optStickers.checked = o.includeStickers;
    els.optFolders.checked = o.splitFolders;
    els.optMeta.checked = o.includeMetadata;
    els.optIcon.checked = o.includeIcon;
    els.optId.checked = o.includeIdInName;
    els.optSaveAs.checked = o.saveAs;
    updateOptionsHint();
  }

  function readOptionsFromUI() {
    state.options = {
      formatMode: els.optFormat.value,
      sizeMode: els.optSize.value,
      downloadMode: els.optMode.value,
      includeStickers: els.optStickers.checked,
      splitFolders: els.optFolders.checked,
      includeMetadata: els.optMeta.checked,
      includeIcon: els.optIcon.checked,
      includeIdInName: els.optId.checked,
      saveAs: els.optSaveAs.checked,
    };
    browser.storage.local.set({ ded_options: state.options }).catch(() => {});
    updateOptionsHint();
    updateDownloadButton();
  }

  function updateOptionsHint() {
    if (!els.optionsHint) return;
    const t = tr();
    const modeLabel = state.options.downloadMode === "zip" ? t.hintZip : t.hintFiles;
    const fmtMap = {
      auto: t.hintAuto,
      gif_first: t.hintOriginal,
      webp: t.hintWebp,
    };
    const sizeLabel = state.options.sizeMode === "original" ? "" : ` • ${state.options.sizeMode}px`;
    els.optionsHint.textContent = `${modeLabel} • ${fmtMap[state.options.formatMode] || t.hintAuto}${sizeLabel}`;
  }

  function getVisibleItems() {
    const q = state.search.trim().toLowerCase();
    const list = [];

    if (state.filter === "all" || state.filter === "animated" || state.filter === "static") {
      for (const e of state.emojis) {
        if (state.filter === "animated" && !e.animated) continue;
        if (state.filter === "static" && e.animated) continue;
        if (q && !e.name.toLowerCase().includes(q) && !e.id.includes(q)) continue;
        list.push({ kind: "emoji", item: e });
      }
    }

    if (state.filter === "all" || state.filter === "stickers") {
      for (const s of state.stickers) {
        if (
          q &&
          !s.name.toLowerCase().includes(q) &&
          !s.id.includes(q) &&
          !(s.tags || "").toLowerCase().includes(q)
        ) {
          continue;
        }
        list.push({ kind: "sticker", item: s });
      }
    }

    return list;
  }

  function renderServerHeader() {
    const t = tr();
    const g = state.guild;
    if (!g) {
      els.serverBar.classList.add("hidden");
      return;
    }
    els.serverBar.classList.remove("hidden");

    els.guildIconWrap.innerHTML = "";
    if (g.icon) {
      const img = document.createElement("img");
      img.src = g.icon;
      img.alt = "";
      img.addEventListener("error", () => {
        els.guildIconWrap.textContent = initials(g.name);
      });
      els.guildIconWrap.appendChild(img);
    } else {
      els.guildIconWrap.textContent = initials(g.name);
    }

    if (els.managerGuildTitle) {
      els.managerGuildTitle.textContent = g.name;
    }

    els.guildSelect.innerHTML = "";
    const guildOptions = state.guilds.length > 0 ? state.guilds : [{ id: g.id, name: g.name, emojiCount: state.emojis.length }];
    for (const item of guildOptions) {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = `${item.name} (${item.emojiCount ?? 0})`;
      if (item.id === g.id) opt.selected = true;
      els.guildSelect.appendChild(opt);
    }

    if (els.guildList) {
      els.guildList.innerHTML = "";
      for (const item of guildOptions) {
        const btn = el("button", "guild-item" + (item.id === g.id ? " active" : ""));
        const iconWrap = el("div", "guild-item-icon");
        if (item.icon) {
          const im = document.createElement("img");
          im.src = item.icon;
          im.alt = "";
          im.addEventListener("error", () => {
            iconWrap.textContent = initials(item.name);
          });
          iconWrap.appendChild(im);
        } else {
          iconWrap.textContent = initials(item.name);
        }
        const info = el("div", "guild-item-info");
        info.appendChild(el("div", "guild-item-name", item.name));
        info.appendChild(el("div", "guild-item-count", t.guildEmojiCount(item.emojiCount, item.animatedCount, item.stickerCount)));
        btn.appendChild(iconWrap);
        btn.appendChild(info);
        btn.addEventListener("click", () => {
          if (item.id !== g.id || state.mode !== "server") {
            state.mode = "server";
            updateModeSwitchUI();
            fetchGuildData(item.id, "server", false, true);
          }
        });
        els.guildList.appendChild(btn);
      }
    }

    const animCount = state.emojis.filter((e) => e.animated).length;
    const staticCount = state.emojis.length - animCount;
    els.statsRow.innerHTML = "";
    els.statsRow.appendChild(el("span", "pill", t.statTotal(state.emojis.length)));
    if (animCount > 0) els.statsRow.appendChild(el("span", "pill anim", `GIF: ${animCount}`));
    if (staticCount > 0) els.statsRow.appendChild(el("span", "pill static", t.statStatic(staticCount)));
    if (state.stickers.length > 0) els.statsRow.appendChild(el("span", "pill sticker", t.statStickers(state.stickers.length)));

    const srcLabels = {
      api: t.srcApi(g ? g.name : ""),
      store: t.srcStore(g ? g.name : ""),
      picker: t.srcPicker,
      channel: t.srcChannel(state.channelName),
      none: state.mode === "channel" ? t.srcNoneChannel : t.srcNoneServer,
    };
    els.sourceBadge.textContent = srcLabels[state.source] || t.brandSubDefault;
    if (els.guildIdInput && g && /^\d{15,22}$/.test(String(g.id)) && document.activeElement !== els.guildIdInput) {
      els.guildIdInput.value = String(g.id);
    }
    updateModeSwitchUI();
  }

  function renderGrid() {
    const items = getVisibleItems();
    els.emojiGrid.innerHTML = "";

    if (items.length === 0) {
      els.emojiGrid.appendChild(el("div", "grid-empty", tr().gridEmpty));
      updateSelectToggleLabel(items);
      updateDownloadButton();
      return;
    }

    const frag = document.createDocumentFragment();
    for (const entry of items) {
      const { kind, item } = entry;
      const isSelected = kind === "emoji"
        ? state.selectedEmojiIds.has(item.id)
        : state.selectedStickerIds.has(item.id);

      const card = el("div", `emoji-card ${isSelected ? "selected" : "unselected"}`);
      card.title = `${item.name} (${item.id})`;

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = isSelected;
      cb.addEventListener("click", (ev) => {
        ev.stopPropagation();
        toggleItemSelection(kind, item.id, cb.checked, card);
      });
      card.appendChild(cb);

      if (kind === "emoji" && item.animated) {
        card.appendChild(el("span", "emoji-badge gif", "GIF"));
      } else if (kind === "sticker") {
        if (item.format_type === 2) card.appendChild(el("span", "emoji-badge apng", "APNG"));
        else if (item.format_type === 3) card.appendChild(el("span", "emoji-badge json", "LOTTIE"));
        else if (item.format_type === 4) card.appendChild(el("span", "emoji-badge gif", "GIF"));
      }

      const thumbWrap = el("div", "emoji-thumb-wrap");
      const previewUrl = kind === "emoji" ? emojiPreviewUrl(item) : stickerPreviewUrl(item);
      if (previewUrl) {
        const img = document.createElement("img");
        img.className = "emoji-thumb";
        img.loading = "lazy";
        img.decoding = "async";
        img.src = previewUrl;
        img.alt = item.name;
        img.addEventListener("error", () => {
          const fallback = kind === "emoji" ? emojiFullUrl(item) : stickerFullUrl(item);
          if (img.src !== fallback) img.src = fallback;
        });
        thumbWrap.appendChild(img);
      } else {
        thumbWrap.appendChild(el("div", "lottie-placeholder", "JSON"));
      }
      card.appendChild(thumbWrap);
      card.appendChild(el("div", "emoji-name", item.name));

      card.addEventListener("click", () => {
        if (isManager) {
          openPreviewModal(kind, item);
        } else {
          const next = !cb.checked;
          cb.checked = next;
          toggleItemSelection(kind, item.id, next, card);
        }
      });

      card.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        openPreviewModal(kind, item);
      });

      frag.appendChild(card);
    }

    els.emojiGrid.appendChild(frag);
    updateSelectToggleLabel(items);
    updateDownloadButton();
  }

  function toggleItemSelection(kind, id, checked, card) {
    const set = kind === "emoji" ? state.selectedEmojiIds : state.selectedStickerIds;
    if (checked) set.add(id);
    else set.delete(id);
    card.classList.toggle("selected", checked);
    card.classList.toggle("unselected", !checked);
    updateSelectToggleLabel(getVisibleItems());
    updateDownloadButton();
  }

  function updateSelectToggleLabel(visibleItems) {
    if (!els.btnSelectToggle) return;
    const t = tr();
    if (visibleItems.length === 0) {
      els.btnSelectToggle.textContent = t.selectAll;
      return;
    }
    const allSelected = visibleItems.every(({ kind, item }) =>
      kind === "emoji" ? state.selectedEmojiIds.has(item.id) : state.selectedStickerIds.has(item.id)
    );
    els.btnSelectToggle.textContent = allSelected ? t.deselectAll : t.selectAll;
  }

  function updateDownloadButton() {
    const t = tr();
    const emojisCount = state.selectedEmojiIds.size;
    const stickersCount = state.options.includeStickers ? state.selectedStickerIds.size : 0;
    const total = emojisCount + stickersCount;
    const running = state.job && state.job.running;

    els.btnDownload.disabled = running || total === 0 || !state.guild;
    if (running) {
      els.btnDownloadLabel.textContent = t.btnDownloading;
    } else if (total === 0) {
      els.btnDownloadLabel.textContent = t.btnSelectEmojis;
    } else if (state.options.downloadMode === "zip") {
      els.btnDownloadLabel.textContent = t.btnDownloadZip(total);
    } else {
      els.btnDownloadLabel.textContent = t.btnDownloadFiles(total);
    }
  }

  function renderProgress(job) {
    const t = tr();
    state.job = job;
    if (!job || job.phase === "idle") {
      els.progressBox.classList.add("hidden");
      updateDownloadButton();
      return;
    }

    els.progressBox.classList.remove("hidden", "done", "error");
    const pct = job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0;
    els.progressFill.style.width = `${job.phase === "done" ? 100 : pct}%`;
    els.progressPct.textContent = `${job.phase === "done" ? 100 : pct}%`;

    if (job.phase === "downloading") {
      els.progressTitle.textContent = t.progressDownloading(job.done, job.total);
      els.progressDetail.textContent = `${formatBytes(job.savedBytes)}${job.failed ? t.progressFailedPart(job.failed) : ""}${job.lastFile ? ` • ${job.lastFile}` : ""}`;
      els.btnCancel.classList.remove("hidden");
    } else if (job.phase === "zipping") {
      els.progressTitle.textContent = t.progressZipping;
      els.progressFill.style.width = "100%";
      els.progressPct.textContent = "100%";
      els.progressDetail.textContent = t.progressFilesCount(job.done - job.failed, formatBytes(job.savedBytes));
      els.btnCancel.classList.remove("hidden");
    } else if (job.phase === "saving") {
      els.progressTitle.textContent = t.progressSaving;
      els.progressFill.style.width = "100%";
      els.progressDetail.textContent = job.filename || "";
      els.btnCancel.classList.add("hidden");
    } else if (job.phase === "done") {
      els.progressBox.classList.add("done");
      els.progressTitle.textContent = t.progressDone(job.done - job.failed, formatBytes(job.savedBytes));
      els.progressDetail.textContent = (job.filename || "") + (job.failed ? t.progressFailedPart(job.failed) : "");
      els.btnCancel.classList.add("hidden");
    } else if (job.phase === "cancelled") {
      els.progressTitle.textContent = t.progressCancelled;
      els.progressDetail.textContent = t.progressCancelledDetail(job.done - job.failed);
      els.btnCancel.classList.add("hidden");
    } else if (job.phase === "error") {
      els.progressBox.classList.add("error");
      els.progressTitle.textContent = t.progressError;
      els.progressDetail.textContent = job.error || t.progressUnknownError;
      els.btnCancel.classList.add("hidden");
    }

    updateDownloadButton();
  }

  function openPreviewModal(kind, item) {
    const t = tr();
    state.previewItem = { kind, item };
    const url = kind === "emoji" ? emojiFullUrl(item) : stickerFullUrl(item);
    els.modalTitle.textContent = kind === "emoji" ? `:${item.name}:` : item.name;
    els.modalTags.innerHTML = "";
    els.modalImg.style.display = "block";
    if (kind === "sticker" && item.format_type === 3) {
      els.modalImg.style.display = "none";
      els.modalTags.appendChild(el("span", "pill sticker", "Lottie JSON"));
    } else {
      els.modalImg.src = kind === "emoji" ? emojiFullUrl(item) : stickerPreviewUrl(item);
      if (kind === "emoji" && item.animated) els.modalTags.appendChild(el("span", "pill anim", t.tagAnimated));
      if (kind === "emoji" && !item.animated) els.modalTags.appendChild(el("span", "pill static", t.tagStatic));
      if (kind === "sticker" && item.format_type === 2) els.modalTags.appendChild(el("span", "pill sticker", "APNG"));
      if (kind === "sticker" && item.format_type === 4) els.modalTags.appendChild(el("span", "pill anim", t.tagGifSticker));
    }
    if (kind === "emoji" && item.managed) els.modalTags.appendChild(el("span", "pill", t.tagManaged));
    if (kind === "emoji" && item.available === false) els.modalTags.appendChild(el("span", "pill", t.tagUnavailable));

    const lines = [`ID: ${item.id}`, `URL: ${url}`];
    if (kind === "emoji" && item.roles && item.roles.length > 0) {
      lines.push(`${t.detailRoles}: ${item.roles.map((r) => r.name || r.id).join(", ")}`);
    }
    if (kind === "sticker" && item.description) {
      lines.push(`${t.detailDescription}: ${item.description}`);
    }
    els.modalDetails.textContent = lines.join("\n");
    els.modalCopyUrl.textContent = t.modalCopyUrl;
    els.modal.classList.remove("hidden");
  }

  function closePreviewModal() {
    els.modal.classList.add("hidden");
    state.previewItem = null;
  }

  async function fetchGuildData(requestedGuildId, overrideMode, mergeChannel, forceApi) {
    const modeToUse = overrideMode || state.mode;
    els.btnRefresh.classList.add("spinning");
    updateModeSwitchUI();
    renderSavedStateView({ kind: "loading", mode: modeToUse });

    try {
      const res = await browser.runtime.sendMessage({
        type: "EXTRACT_GUILD",
        tabId: state.tabId,
        guildId: requestedGuildId || null,
        mode: modeToUse,
        forceApi: Boolean(forceApi),
      });

      if (!res || !res.ok) {
        els.serverBar.classList.add("hidden");
        els.controlsBar.classList.add("hidden");
        els.gridWrap.classList.add("hidden");
        renderSavedStateView({ kind: "no_discord", res });
        return;
      }

      state.tabId = res.tabId || state.tabId;
      state.guild = res.guild;
      state.guilds = res.guilds || [];
      state.channelName = res.channelName || state.channelName;
      state.diagnostics = res.diagnostics || null;
      state.source = res.source || "none";

      if (modeToUse === "server") {
        state.channelHintCount = Number(res.channelHintCount) || 0;
      }

      if (modeToUse === "channel") {
        if (!mergeChannel) {
          state.channelEmojisMap.clear();
          state.channelStickersMap.clear();
        }
        for (const e of res.emojis || []) {
          const prev = state.channelEmojisMap.get(e.id);
          if (!prev || (e.animated && !prev.animated)) {
            state.channelEmojisMap.set(e.id, e);
          }
        }
        for (const s of res.stickers || []) {
          if (!state.channelStickersMap.has(s.id)) {
            state.channelStickersMap.set(s.id, s);
          }
        }
        state.emojis = Array.from(state.channelEmojisMap.values()).sort((a, b) => a.name.localeCompare(b.name, "en"));
        state.stickers = Array.from(state.channelStickersMap.values()).sort((a, b) => a.name.localeCompare(b.name, "en"));
        state.channelHintCount = state.emojis.length + state.stickers.length;
        state.source = state.channelHintCount > 0 ? "channel" : "none";
      } else {
        state.emojis = res.emojis || [];
        state.stickers = res.stickers || [];
      }

      state.selectedEmojiIds = new Set(state.emojis.map((e) => e.id));
      state.selectedStickerIds = new Set(state.stickers.map((s) => s.id));
      updateModeSwitchUI();

      if (!state.guild || (state.emojis.length === 0 && state.stickers.length === 0)) {
        renderServerHeader();
        els.controlsBar.classList.add("hidden");
        els.gridWrap.classList.add("hidden");

        if (modeToUse === "channel") {
          renderSavedStateView({ kind: "channel_empty" });
        } else if (modeToUse === "picker") {
          renderSavedStateView({ kind: "picker_empty" });
        } else {
          renderSavedStateView({
            kind: "server_empty",
            diagnostics: state.diagnostics,
            apiStatus: res.apiStatus,
          });
        }
        updateDownloadButton();
        return;
      }

      hideState();
      els.controlsBar.classList.remove("hidden");
      els.gridWrap.classList.remove("hidden");
      renderServerHeader();
      renderGrid();
    } catch (err) {
      renderSavedStateView({ kind: "error", message: String((err && err.message) || err) });
    } finally {
      els.btnRefresh.classList.remove("spinning");
    }
  }

  function switchMode(newMode) {
    if (newMode !== "server" && newMode !== "channel") return;
    state.mode = newMode;
    state.filter = "all";
    for (const t of els.filterTabs.querySelectorAll(".tab")) {
      t.classList.toggle("active", t.dataset.filter === "all");
    }
    updateModeSwitchUI();
    fetchGuildData(state.guild ? state.guild.id : null, newMode, false);
  }

  async function startDownload() {
    if (!state.guild) return;
    const emojis = state.emojis.filter((e) => state.selectedEmojiIds.has(e.id));
    const stickers = state.options.includeStickers
      ? state.stickers.filter((s) => state.selectedStickerIds.has(s.id))
      : [];

    if (emojis.length === 0 && stickers.length === 0) return;

    await browser.runtime.sendMessage({
      type: "START_DOWNLOAD",
      payload: {
        guild: state.guild,
        emojis,
        stickers,
        options: {
          ...state.options,
          sourceMode: state.source === "picker" ? "picker" : state.mode,
        },
      },
    });
  }

  function bindEvents() {
    if (els.btnLang) {
      els.btnLang.addEventListener("click", toggleLanguage);
    }

    els.btnRefresh.addEventListener("click", () => {
      fetchGuildData(state.guild ? state.guild.id : null, state.mode, state.mode === "channel", state.mode === "server");
    });

    if (els.btnLoadGuildId && els.guildIdInput) {
      const loadById = () => {
        const raw = els.guildIdInput.value.trim();
        const idMatch = raw.match(/(\d{15,22})/);
        if (!idMatch) {
          renderSavedStateView({ kind: "invalid_id" });
          return;
        }
        state.mode = "server";
        updateModeSwitchUI();
        fetchGuildData(idMatch[1], "server", false, true);
      };
      els.btnLoadGuildId.addEventListener("click", loadById);
      els.guildIdInput.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          loadById();
        }
      });
    }

    if (els.modeSwitch) {
      els.modeSwitch.addEventListener("click", (ev) => {
        const btn = ev.target.closest(".mode-btn");
        if (!btn) return;
        const target = btn.dataset.mode;
        if (target && target !== state.mode) switchMode(target);
      });
    }

    if (els.btnChannelMerge) {
      els.btnChannelMerge.addEventListener("click", () => {
        fetchGuildData(state.guild ? state.guild.id : null, "channel", true);
      });
    }

    if (els.btnChannelClear) {
      els.btnChannelClear.addEventListener("click", () => {
        state.channelEmojisMap.clear();
        state.channelStickersMap.clear();
        state.emojis = [];
        state.stickers = [];
        state.selectedEmojiIds.clear();
        state.selectedStickerIds.clear();
        state.channelHintCount = 0;
        renderServerHeader();
        renderGrid();
        renderSavedStateView({ kind: "channel_cleared" });
        els.controlsBar.classList.add("hidden");
        els.gridWrap.classList.add("hidden");
      });
    }

    if (els.btnOpenManager) {
      els.btnOpenManager.addEventListener("click", async () => {
        await browser.runtime.sendMessage({
          type: "OPEN_MANAGER",
          tabId: state.tabId,
          guildId: state.guild ? state.guild.id : null,
          mode: state.mode,
        });
        window.close();
      });
    }

    els.guildSelect.addEventListener("change", () => {
      if (els.guildSelect.value) {
        state.mode = "server";
        updateModeSwitchUI();
        fetchGuildData(els.guildSelect.value, "server", false, true);
      }
    });

    els.filterTabs.addEventListener("click", (ev) => {
      const btn = ev.target.closest(".tab");
      if (!btn) return;
      state.filter = btn.dataset.filter || "all";
      for (const t of els.filterTabs.querySelectorAll(".tab")) {
        t.classList.toggle("active", t === btn);
      }
      renderGrid();
    });

    els.searchInput.addEventListener("input", () => {
      state.search = els.searchInput.value;
      renderGrid();
    });

    els.btnSelectToggle.addEventListener("click", () => {
      const visible = getVisibleItems();
      const allSelected = visible.length > 0 && visible.every(({ kind, item }) =>
        kind === "emoji" ? state.selectedEmojiIds.has(item.id) : state.selectedStickerIds.has(item.id)
      );
      for (const { kind, item } of visible) {
        const set = kind === "emoji" ? state.selectedEmojiIds : state.selectedStickerIds;
        if (allSelected) set.delete(item.id);
        else set.add(item.id);
      }
      renderGrid();
    });

    for (const input of [
      els.optFormat, els.optSize, els.optMode,
      els.optStickers, els.optFolders, els.optMeta,
      els.optIcon, els.optId, els.optSaveAs,
    ]) {
      input.addEventListener("change", readOptionsFromUI);
    }

    els.btnDownload.addEventListener("click", startDownload);

    els.btnCancel.addEventListener("click", () => {
      browser.runtime.sendMessage({ type: "CANCEL_DOWNLOAD" }).catch(() => {});
    });

    // Modal
    els.modalBackdrop.addEventListener("click", closePreviewModal);
    els.modalClose.addEventListener("click", closePreviewModal);
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closePreviewModal();
    });
    els.modalCopyUrl.addEventListener("click", async () => {
      if (!state.previewItem) return;
      const { kind, item } = state.previewItem;
      const url = kind === "emoji" ? emojiFullUrl(item) : stickerFullUrl(item);
      try {
        await navigator.clipboard.writeText(url);
        els.modalCopyUrl.textContent = tr().btnCopied;
        setTimeout(() => { els.modalCopyUrl.textContent = tr().modalCopyUrl; }, 1200);
      } catch (_) {}
    });
    els.modalDownloadOne.addEventListener("click", async () => {
      if (!state.previewItem || !state.guild) return;
      const { kind, item } = state.previewItem;
      await browser.runtime.sendMessage({
        type: "START_DOWNLOAD",
        payload: {
          guild: state.guild,
          emojis: kind === "emoji" ? [item] : [],
          stickers: kind === "sticker" ? [item] : [],
          options: {
            ...state.options,
            downloadMode: "files",
            includeMetadata: false,
            includeIcon: false,
            splitFolders: false,
          },
        },
      });
      closePreviewModal();
    });

    browser.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === "DOWNLOAD_PROGRESS") {
        renderProgress(msg.job);
      }
    });
  }

  async function init() {
    bindEvents();
    await loadPreferences();

    try {
      const status = await browser.runtime.sendMessage({ type: "GET_STATUS" });
      if (status && status.ok && status.job && status.job.phase !== "idle") {
        renderProgress(status.job);
      }
    } catch (_) {}

    await fetchGuildData(initialGuildId, state.mode, false);
  }

  init();
})();
