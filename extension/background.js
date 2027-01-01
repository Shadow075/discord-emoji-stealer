/* Background script for Discord Emoji Stealer (Zen Browser / Firefox MV3). */
(function () {
  "use strict";

  const DISCORD_HOST_RE = /^https:\/\/([a-z0-9-]+\.)?discord\.com\//i;
  const RESERVED_WIN_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  const DEFAULT_CONCURRENCY = 6;
  const MAX_RETRIES = 3;

  const activeBlobUrls = new Map(); // downloadId -> { url, timer }

  let currentJob = {
    running: false,
    phase: "idle", // idle | downloading | zipping | saving | done | error | cancelled
    guildId: null,
    guildName: "",
    done: 0,
    total: 0,
    failed: 0,
    savedBytes: 0,
    lastFile: "",
    filename: "",
    error: "",
    failedItems: [],
    startedAt: 0,
    finishedAt: 0,
  };

  let currentAbortController = null;

  function sanitizeName(name, fallback = "item") {
    let s = String(name || "")
      .normalize("NFKC")
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .replace(/\s+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^[._\s]+|[._\s]+$/g, "");
    if (!s) s = fallback;
    if (s.length > 64) s = s.slice(0, 64).replace(/[._]+$/g, "") || fallback;
    if (RESERVED_WIN_NAMES.test(s)) s = "_" + s;
    return s;
  }

  function detectExtension(bytes, fallbackExt) {
    if (!bytes || bytes.length < 4) return fallbackExt;
    // GIF87a / GIF89a
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
      return "gif";
    }
    // PNG / APNG
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    ) {
      return "png";
    }
    // WebP (RIFF....WEBP)
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return "webp";
    }
    // AVIF (....ftypavif / ftypavis)
    if (
      bytes.length >= 12 &&
      bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
    ) {
      const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
      if (brand === "avif" || brand === "avis") return "avif";
    }
    // JSON (Lottie sticker)
    let firstNonWs = 0;
    while (firstNonWs < bytes.length && (bytes[firstNonWs] === 0x20 || bytes[firstNonWs] === 0x0a || bytes[firstNonWs] === 0x0d || bytes[firstNonWs] === 0x09)) {
      firstNonWs++;
    }
    if (bytes[firstNonWs] === 0x7b) {
      return "json";
    }
    return fallbackExt;
  }

  function isWebPAnimated(bytes) {
    if (!bytes || bytes.length < 21) return false;
    // Check RIFF....WEBP
    if (
      bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
      bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50
    ) {
      return false;
    }
    // VP8X header chunk flag bit 1 (0x02) indicates animation
    if (bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38 && bytes[15] === 0x58) {
      return (bytes[20] & 0x02) !== 0;
    }
    // Fallback scan for ANIM chunk tag
    for (let i = 12; i < Math.min(bytes.length - 4, 256); i++) {
      if (bytes[i] === 0x41 && bytes[i + 1] === 0x4e && bytes[i + 2] === 0x49 && bytes[i + 3] === 0x4d) {
        return true;
      }
    }
    return false;
  }

  function buildEmojiCandidates(emoji, options) {
    const id = encodeURIComponent(String(emoji.id));
    const formatMode = options.formatMode || "auto";
    const sizeMode = options.sizeMode || "original";
    const sizeParam = sizeMode !== "original" ? `size=${encodeURIComponent(sizeMode)}` : "";

    const makeUrl = (ext, extra = []) => {
      const qs = [...extra];
      if (sizeParam) qs.push(sizeParam);
      return `https://cdn.discordapp.com/emojis/${id}.${ext}${qs.length ? "?" + qs.join("&") : ""}`;
    };

    const urls = [];
    if (emoji.animated) {
      if (formatMode === "webp") {
        urls.push({ url: makeUrl("webp", ["animated=true", "quality=lossless"]), ext: "webp" });
        urls.push({ url: `https://cdn.discordapp.com/emojis/${id}.webp?animated=true&quality=lossless`, ext: "webp" });
        urls.push({ url: makeUrl("gif"), ext: "gif" });
        urls.push({ url: `https://cdn.discordapp.com/emojis/${id}.gif`, ext: "gif" });
      } else {
        // "auto" and "gif_first": prefer original GIF (no loss of animation), fallback to animated WebP
        if (sizeParam && formatMode === "auto") {
          urls.push({ url: makeUrl("gif", ["quality=lossless"]), ext: "gif" });
        }
        urls.push({ url: `https://cdn.discordapp.com/emojis/${id}.gif`, ext: "gif" });
        urls.push({ url: makeUrl("webp", ["animated=true", "quality=lossless"]), ext: "webp" });
        urls.push({ url: `https://cdn.discordapp.com/emojis/${id}.webp?animated=true`, ext: "webp" });
      }
    } else {
      if (formatMode === "webp") {
        urls.push({ url: makeUrl("webp", ["quality=lossless"]), ext: "webp" });
        urls.push({ url: `https://cdn.discordapp.com/emojis/${id}.webp?quality=lossless`, ext: "webp" });
        urls.push({ url: makeUrl("png", ["quality=lossless"]), ext: "png" });
      } else {
        if (sizeParam) {
          urls.push({ url: makeUrl("png", ["quality=lossless"]), ext: "png" });
        }
        urls.push({ url: `https://cdn.discordapp.com/emojis/${id}.png`, ext: "png" });
        urls.push({ url: makeUrl("webp", ["quality=lossless"]), ext: "webp" });
        urls.push({ url: `https://cdn.discordapp.com/emojis/${id}.webp`, ext: "webp" });
      }
    }

    // Deduplicate while preserving order
    const seen = new Set();
    return urls.filter((c) => {
      if (seen.has(c.url)) return false;
      seen.add(c.url);
      return true;
    });
  }

  function buildStickerCandidates(sticker) {
    const id = encodeURIComponent(String(sticker.id));
    const ft = Number(sticker.format_type) || 1;
    if (ft === 3) {
      return [
        { url: `https://cdn.discordapp.com/stickers/${id}.json`, ext: "json" },
      ];
    }
    if (ft === 4) {
      return [
        { url: `https://media.discordapp.net/stickers/${id}.gif`, ext: "gif" },
        { url: `https://cdn.discordapp.com/stickers/${id}.gif`, ext: "gif" },
        { url: `https://media.discordapp.net/stickers/${id}.png`, ext: "png" },
      ];
    }
    if (ft === 2) {
      // APNG: omit ?size= so Discord CDN keeps animation frames intact
      return [
        { url: `https://cdn.discordapp.com/stickers/${id}.png`, ext: "png" },
        { url: `https://media.discordapp.net/stickers/${id}.png`, ext: "png" },
      ];
    }
    // PNG static sticker
    return [
      { url: `https://cdn.discordapp.com/stickers/${id}.png`, ext: "png" },
      { url: `https://media.discordapp.net/stickers/${id}.png?size=320`, ext: "png" },
      { url: `https://media.discordapp.net/stickers/${id}.png`, ext: "png" },
    ];
  }

  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const timer = setTimeout(resolve, ms);
      if (signal) {
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      }
    });
  }

  async function fetchWithRetry(url, signal) {
    let lastError = null;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
      try {
        const res = await fetch(url, {
          signal,
          credentials: "omit",
          cache: "no-store",
        });
        if (res.ok) {
          const buf = await res.arrayBuffer();
          return {
            ok: true,
            bytes: new Uint8Array(buf),
            contentType: res.headers.get("content-type") || "",
          };
        }
        // Non-retryable client errors (except 429)
        if (res.status !== 429 && res.status >= 400 && res.status < 500) {
          return { ok: false, status: res.status, fatalForCandidate: true, error: `HTTP ${res.status}` };
        }
        lastError = `HTTP ${res.status}`;
        if (attempt < MAX_RETRIES) {
          let waitMs = 450 * Math.pow(2, attempt);
          if (res.status === 429) {
            const ra = Number(res.headers.get("retry-after"));
            if (!Number.isNaN(ra) && ra > 0) waitMs = Math.min(ra * 1000, 10000);
          }
          await sleep(waitMs, signal);
        }
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
        lastError = String((err && err.message) || err);
        if (attempt < MAX_RETRIES) {
          await sleep(400 * Math.pow(2, attempt), signal);
        }
      }
    }
    return { ok: false, error: lastError || "Network error" };
  }

  async function downloadFromCandidates(candidates, expectAnimated, signal) {
    let lastErr = "No candidate URLs";
    let bestStaticFallback = null;

    for (const candidate of candidates) {
      const res = await fetchWithRetry(candidate.url, signal);
      if (!res.ok) {
        lastErr = res.error || lastErr;
        continue;
      }
      const ext = detectExtension(res.bytes, candidate.ext);

      // Guard: if an animated emoji returned a static WebP, try the next candidate first
      if (expectAnimated && ext === "webp" && !isWebPAnimated(res.bytes)) {
        if (!bestStaticFallback) {
          bestStaticFallback = { bytes: res.bytes, ext, url: candidate.url, contentType: res.contentType };
        }
        continue;
      }

      return {
        ok: true,
        bytes: res.bytes,
        ext,
        url: candidate.url,
        contentType: res.contentType,
      };
    }

    if (bestStaticFallback) {
      return { ok: true, ...bestStaticFallback };
    }
    return { ok: false, error: lastErr };
  }

  function makeUniquePath(folder, baseName, ext, usedPaths, id, includeId) {
    const cleanBase = sanitizeName(baseName, "emoji");
    const suffixId = includeId && id ? `_${id}` : "";
    const prefix = folder ? `${folder}/` : "";
    let candidate = `${prefix}${cleanBase}${suffixId}.${ext}`;
    if (!usedPaths.has(candidate.toLowerCase())) {
      usedPaths.add(candidate.toLowerCase());
      return candidate;
    }
    let idx = 2;
    while (true) {
      const next = `${prefix}${cleanBase}${suffixId}_${idx}.${ext}`;
      if (!usedPaths.has(next.toLowerCase())) {
        usedPaths.add(next.toLowerCase());
        return next;
      }
      idx++;
    }
  }

  function mimeForExt(ext) {
    switch (ext) {
      case "gif": return "image/gif";
      case "webp": return "image/webp";
      case "png": return "image/png";
      case "avif": return "image/avif";
      case "json": return "application/json";
      default: return "application/octet-stream";
    }
  }

  function broadcastProgress() {
    browser.runtime.sendMessage({
      type: "DOWNLOAD_PROGRESS",
      job: { ...currentJob },
    }).catch(() => {});
  }

  function registerBlobCleanup(downloadId, url) {
    const timer = setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch (_) {}
      activeBlobUrls.delete(downloadId);
    }, 10 * 60 * 1000);
    activeBlobUrls.set(downloadId, { url, timer });
  }

  browser.downloads.onChanged.addListener((delta) => {
    if (!delta || !delta.state) return;
    if (delta.state.current === "complete" || delta.state.current === "interrupted") {
      const entry = activeBlobUrls.get(delta.id);
      if (entry) {
        clearTimeout(entry.timer);
        try { URL.revokeObjectURL(entry.url); } catch (_) {}
        activeBlobUrls.delete(delta.id);
      }
    }
  });

  async function findDiscordTab(preferredTabId) {
    if (preferredTabId) {
      try {
        const t = await browser.tabs.get(preferredTabId);
        if (t && t.url && DISCORD_HOST_RE.test(t.url)) return t;
      } catch (_) {}
    }

    const active = await browser.tabs.query({ active: true, currentWindow: true });
    if (active[0] && active[0].url && DISCORD_HOST_RE.test(active[0].url)) {
      return active[0];
    }

    const allDiscord = await browser.tabs.query({
      url: ["https://discord.com/*", "https://*.discord.com/*"],
    });
    if (allDiscord.length > 0) {
      // Prefer a tab on a channel/guild route
      const onGuild = allDiscord.find((t) => /\/channels\/\d+/.test(t.url || ""));
      return onGuild || allDiscord[0];
    }
    return null;
  }

  async function extractFromTab(tabId, guildId, mode, forceApi) {
    const tab = await findDiscordTab(tabId);
    if (!tab) {
      return {
        ok: false,
        error: "Open Discord in your browser (discord.com), go to a server, and click Refresh.",
        code: "NO_DISCORD_TAB",
      };
    }

    const extractMode = mode === "channel" || mode === "picker" ? mode : "server";
    try {
      const results = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        world: "MAIN",
        func: globalThis.extractDiscordServerData,
        args: [guildId || null, { mode: extractMode, forceApi: Boolean(forceApi) }],
      });
      const first = results && results[0];
      if (first && first.error) {
        const rawError = String(first.error.message || first.error);
        return {
          ok: false,
          error: "Discord page context error: " + rawError,
          rawError,
          code: "MAIN_WORLD_ERROR",
        };
      }
      const payload = first && first.result;
      if (!payload || !payload.ok) {
        return {
          ok: false,
          error: "Could not read Discord page data. Make sure Discord has finished loading.",
          code: "EMPTY_RESULT",
        };
      }
      return {
        ...payload,
        tabId: tab.id,
        tabTitle: tab.title || "",
      };
    } catch (err) {
      const rawError = String((err && err.message) || err);
      return {
        ok: false,
        error: "Tab access error: " + rawError,
        rawError,
        code: "SCRIPT_ERROR",
      };
    }
  }

  async function runDownloadJob(payload) {
    if (currentJob.running) {
      return { ok: false, error: "Download is already in progress." };
    }

    const {
      guild,
      emojis = [],
      stickers = [],
      options = {},
    } = payload;

    const includeIconAsset = Boolean(options.includeIcon && guild && guild.icon);
    const includeBannerAsset = Boolean(options.includeIcon && guild && guild.banner);
    const totalItems = emojis.length + stickers.length + (includeIconAsset ? 1 : 0) + (includeBannerAsset ? 1 : 0);
    if (totalItems === 0) {
      return { ok: false, error: "Nothing to download: list is empty." };
    }

    currentAbortController = new AbortController();
    const signal = currentAbortController.signal;

    const safeGuildName = sanitizeName(guild && guild.name, "discord_server");
    const sourceMode = options.sourceMode === "channel" ? "channel" : options.sourceMode === "picker" ? "picker" : "server";
    const archiveBaseName = sourceMode === "channel"
      ? `${safeGuildName}_channel`
      : sourceMode === "picker"
        ? `${safeGuildName}_picker`
        : safeGuildName;
    const useZip = options.downloadMode !== "files";
    const splitFolders = options.splitFolders !== false;
    const includeMetadata = options.includeMetadata !== false;
    const includeIdInName = Boolean(options.includeIdInName);
    const saveAs = Boolean(options.saveAs);

    currentJob = {
      running: true,
      phase: "downloading",
      guildId: guild ? guild.id : null,
      guildName: (guild && guild.name) || safeGuildName,
      done: 0,
      total: totalItems,
      failed: 0,
      savedBytes: 0,
      lastFile: "",
      filename: "",
      error: "",
      failedItems: [],
      startedAt: Date.now(),
      finishedAt: 0,
    };
    broadcastProgress();

    const tasks = [];
    if (includeIconAsset) {
      tasks.push({ kind: "icon", item: guild });
    }
    if (includeBannerAsset) {
      tasks.push({ kind: "banner", item: guild });
    }
    for (const emoji of emojis) {
      tasks.push({ kind: "emoji", item: emoji });
    }
    for (const sticker of stickers) {
      tasks.push({ kind: "sticker", item: sticker });
    }

    const usedPaths = new Set();
    const results = [];
    let cursor = 0;

    async function worker() {
      while (true) {
        if (signal.aborted) return;
        const idx = cursor++;
        if (idx >= tasks.length) return;
        const task = tasks[idx];

        let dl;
        if (task.kind === "emoji") {
          const candidates = buildEmojiCandidates(task.item, options);
          dl = await downloadFromCandidates(candidates, Boolean(task.item.animated), signal);
        } else if (task.kind === "sticker") {
          const candidates = buildStickerCandidates(task.item);
          const isAnimSticker = task.item.format_type === 2 || task.item.format_type === 4;
          dl = await downloadFromCandidates(candidates, isAnimSticker, signal);
        } else if (task.kind === "banner") {
          // Server banner
          const baseBannerUrl = String(task.item.banner).replace(/\?.*$/, "");
          const isAnimBanner = baseBannerUrl.endsWith(".gif");
          const candidates = isAnimBanner
            ? [
                { url: `${baseBannerUrl}?size=1024`, ext: "gif" },
                { url: baseBannerUrl, ext: "gif" },
              ]
            : [
                { url: `${baseBannerUrl}?size=4096`, ext: "png" },
                { url: baseBannerUrl.replace(/\.webp$/i, ".png") + "?size=1024", ext: "png" },
                { url: `${baseBannerUrl}?size=1024`, ext: "webp" },
                { url: baseBannerUrl, ext: "webp" },
              ];
          dl = await downloadFromCandidates(candidates, isAnimBanner, signal);
        } else {
          // Server icon
          const baseIconUrl = String(task.item.icon).replace(/\?.*$/, "");
          const isAnimIcon = baseIconUrl.endsWith(".gif");
          const candidates = isAnimIcon
            ? [
                { url: `${baseIconUrl}?size=1024`, ext: "gif" },
                { url: baseIconUrl, ext: "gif" },
              ]
            : [
                { url: `${baseIconUrl}?size=1024`, ext: "png" },
                { url: baseIconUrl.replace(/\.webp$/i, ".png") + "?size=1024", ext: "png" },
                { url: baseIconUrl, ext: "webp" },
              ];
          dl = await downloadFromCandidates(candidates, isAnimIcon, signal);
        }

        if (signal.aborted) return;

        if (!dl.ok) {
          currentJob.failed++;
          currentJob.failedItems.push({
            kind: task.kind,
            id: task.item.id,
            name: task.item.name,
            error: dl.error,
          });
          currentJob.done++;
          currentJob.lastFile = `Error: ${task.item.name}`;
          broadcastProgress();
          continue;
        }

        let folder = "";
        let relPath;
        if (task.kind === "icon") {
          relPath = makeUniquePath("", "server_icon", dl.ext, usedPaths, task.item.id, false);
        } else if (task.kind === "banner") {
          relPath = makeUniquePath("", "server_banner", dl.ext, usedPaths, task.item.id, false);
        } else if (task.kind === "emoji") {
          if (splitFolders) {
            folder = task.item.animated ? "emojis/animated" : "emojis/static";
          }
          relPath = makeUniquePath(folder, task.item.name, dl.ext, usedPaths, task.item.id, includeIdInName);
        } else {
          if (splitFolders) {
            folder = dl.ext === "json" ? "stickers/lottie" : "stickers";
          }
          relPath = makeUniquePath(folder, task.item.name, dl.ext, usedPaths, task.item.id, includeIdInName);
        }

        results.push({
          kind: task.kind,
          item: task.item,
          path: relPath,
          ext: dl.ext,
          bytes: dl.bytes,
          url: dl.url,
        });

        currentJob.done++;
        currentJob.savedBytes += dl.bytes.length;
        currentJob.lastFile = relPath;
        broadcastProgress();
      }
    }

    try {
      const workerCount = Math.min(DEFAULT_CONCURRENCY, tasks.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      if (signal.aborted) {
        currentJob.phase = "cancelled";
        currentJob.running = false;
        currentJob.finishedAt = Date.now();
        broadcastProgress();
        return { ok: false, cancelled: true };
      }

      if (results.length === 0) {
        throw new Error("Could not download any files from Discord CDN.");
      }

      // Build metadata JSON if enabled
      let metadataJson = null;
      if (includeMetadata) {
        const meta = {
          guild: guild || null,
          sourceMode,
          exportedAt: new Date().toISOString(),
          options: {
            formatMode: options.formatMode || "auto",
            sizeMode: options.sizeMode || "original",
            splitFolders,
            includeIdInName,
          },
          stats: {
            emojisTotal: emojis.length,
            emojisAnimated: emojis.filter((e) => e.animated).length,
            emojisStatic: emojis.filter((e) => !e.animated).length,
            stickersTotal: stickers.length,
            downloaded: results.length,
            failed: currentJob.failed,
          },
          emojis: results
            .filter((r) => r.kind === "emoji")
            .map((r) => ({
              id: r.item.id,
              name: r.item.name,
              animated: Boolean(r.item.animated),
              available: r.item.available !== false,
              managed: Boolean(r.item.managed),
              require_colons: r.item.require_colons !== false,
              roles: r.item.roles || [],
              file: r.path,
              ext: r.ext,
              bytes: r.bytes.length,
              sourceUrl: r.url,
            })),
          stickers: results
            .filter((r) => r.kind === "sticker")
            .map((r) => ({
              id: r.item.id,
              name: r.item.name,
              description: r.item.description || "",
              tags: r.item.tags || "",
              format_type: r.item.format_type,
              file: r.path,
              ext: r.ext,
              bytes: r.bytes.length,
              sourceUrl: r.url,
            })),
          failed: currentJob.failedItems,
        };
        metadataJson = JSON.stringify(meta, null, 2);
      }

      if (useZip) {
        currentJob.phase = "zipping";
        broadcastProgress();

        const zip = new globalThis.ZipBuilder();
        for (const r of results) {
          zip.addFile(r.path, r.bytes);
        }
        if (metadataJson !== null) {
          zip.addFile("metadata.json", metadataJson);
        }

        const blob = zip.buildBlob();
        const blobUrl = URL.createObjectURL(blob);
        const timestamp = new Date().toISOString().slice(0, 10);
        const zipFilename = `discord-emojis/${archiveBaseName}_${timestamp}.zip`;

        currentJob.phase = "saving";
        currentJob.filename = zipFilename;
        broadcastProgress();

        const downloadId = await browser.downloads.download({
          url: blobUrl,
          filename: zipFilename,
          saveAs,
          conflictAction: "uniquify",
        });
        registerBlobCleanup(downloadId, blobUrl);
      } else {
        currentJob.phase = "saving";
        currentJob.filename = `discord-emojis/${archiveBaseName}/`;
        broadcastProgress();

        const baseDir = `discord-emojis/${archiveBaseName}`;
        for (const r of results) {
          if (signal.aborted) break;
          const blob = new Blob([r.bytes], { type: mimeForExt(r.ext) });
          const blobUrl = URL.createObjectURL(blob);
          const id = await browser.downloads.download({
            url: blobUrl,
            filename: `${baseDir}/${r.path}`,
            saveAs: false,
            conflictAction: "uniquify",
          });
          registerBlobCleanup(id, blobUrl);
          await sleep(25, signal);
        }
        if (metadataJson !== null && !signal.aborted) {
          const blob = new Blob([metadataJson], { type: "application/json;charset=utf-8" });
          const blobUrl = URL.createObjectURL(blob);
          const id = await browser.downloads.download({
            url: blobUrl,
            filename: `${baseDir}/metadata.json`,
            saveAs: false,
            conflictAction: "uniquify",
          });
          registerBlobCleanup(id, blobUrl);
        }
      }

      currentJob.phase = "done";
      currentJob.running = false;
      currentJob.finishedAt = Date.now();
      broadcastProgress();
      return {
        ok: true,
        filename: currentJob.filename,
        downloaded: results.length,
        failed: currentJob.failed,
        bytes: currentJob.savedBytes,
      };
    } catch (err) {
      if (err && err.name === "AbortError") {
        currentJob.phase = "cancelled";
        currentJob.running = false;
        currentJob.finishedAt = Date.now();
        broadcastProgress();
        return { ok: false, cancelled: true };
      }
      currentJob.phase = "error";
      currentJob.error = String((err && err.message) || err);
      currentJob.running = false;
      currentJob.finishedAt = Date.now();
      broadcastProgress();
      return { ok: false, error: currentJob.error };
    } finally {
      currentAbortController = null;
    }
  }

  browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object") return false;

    if (message.type === "EXTRACT_GUILD") {
      extractFromTab(
        message.tabId || null,
        message.guildId || null,
        message.mode || "server",
        Boolean(message.forceApi)
      )
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
      return true;
    }

    if (message.type === "GET_STATUS") {
      sendResponse({ ok: true, job: { ...currentJob } });
      return false;
    }

    if (message.type === "CANCEL_DOWNLOAD") {
      if (currentAbortController) {
        currentAbortController.abort();
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "START_DOWNLOAD") {
      runDownloadJob(message.payload || {})
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
      return true;
    }

    if (message.type === "OPEN_MANAGER") {
      const url = new URL(browser.runtime.getURL("manager.html"));
      if (message.tabId) url.searchParams.set("tabId", String(message.tabId));
      if (message.guildId) url.searchParams.set("guildId", String(message.guildId));
      if (message.mode) url.searchParams.set("mode", String(message.mode));
      browser.tabs.create({ url: url.toString() }).then(() => sendResponse({ ok: true }));
      return true;
    }

    return false;
  });
})();
