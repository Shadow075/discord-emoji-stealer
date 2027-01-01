/*
 * Self-contained async MAIN-world extractor for Discord Web.
 *
 * Modes (passed via options.mode):
 *   - "server"  (default): ONLY emojis/stickers belonging to the specified server itself.
 *                          Uses Discord's own in-memory Flux stores AND internal RestAPI client
 *                          (/guilds/{id}/emojis & /guilds/{id}/stickers) so ALL server emojis
 *                          are fetched WITHOUT opening the emoji panel or touching chat DOM.
 *                          NEVER extracts, reads, stores, or transmits any auth token.
 *   - "channel":           ONLY emojis/stickers sent in the currently open chat channel
 *                          (messages & reactions).
 *   - "picker":            Manual-only scan of an open Emoji Picker / Server Settings -> Emoji page.
 *
 * Passed as `func` to browser.scripting.executeScript({ world: "MAIN" }),
 * so it MUST NOT reference any variables outside its own function body.
 */
globalThis.extractDiscordServerData = async function extractDiscordServerData(requestedGuildId, options) {
  "use strict";

  const opts = options && typeof options === "object" ? options : {};
  const mode = opts.mode === "channel" || opts.mode === "picker" ? opts.mode : "server";
  const forceApi = Boolean(opts.forceApi);
  const warnings = [];
  const urlMatch = window.location.pathname.match(/\/channels\/(\d+)/);
  const channelMatch = window.location.pathname.match(/\/channels\/(?:\d+|@me)\/(\d+)/);
  let activeGuildId = urlMatch ? urlMatch[1] : null;
  const activeChannelId = channelMatch ? channelMatch[1] : null;

  function isSnowflake(v) {
    return typeof v === "string" && /^\d{15,22}$/.test(v);
  }

  function looksLikeEmoji(obj) {
    if (!obj || typeof obj !== "object") return false;
    if (!isSnowflake(String(obj.id || ""))) return false;
    if (typeof obj.name !== "string" || !obj.name) return false;
    if ("format_type" in obj) return false;
    if ("permission_overwrites" in obj || "topic" in obj) return false;
    if ("hoist" in obj && "permissions" in obj) return false;
    if ("memberCount" in obj || "ownerId" in obj) return false;
    return (
      "animated" in obj ||
      "require_colons" in obj ||
      "allNamesString" in obj ||
      "originalName" in obj ||
      "guildId" in obj ||
      "managed" in obj ||
      "available" in obj ||
      "url" in obj
    );
  }

  function safeArray(val) {
    if (!val) return [];
    if (Array.isArray(val)) return val;
    if (val instanceof Set || val instanceof Map) return Array.from(val.values());
    if (typeof val.values === "function") {
      try {
        return Array.from(val.values());
      } catch (_) {}
    }
    if (typeof val === "object") {
      try {
        return Object.values(val);
      } catch (_) {}
    }
    return [];
  }

  function safeGetName(obj) {
    try {
      if (!obj) return null;
      if (typeof obj.getName === "function") {
        const n = obj.getName();
        if (typeof n === "string") return n;
      }
      if (typeof obj.displayName === "string") return obj.displayName;
      if (obj.constructor && typeof obj.constructor.displayName === "string") {
        return obj.constructor.displayName;
      }
    } catch (_) {}
    return null;
  }

  function safeKeys(obj, limit = 40) {
    const out = new Set();
    if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return [];
    try {
      for (const k of Object.getOwnPropertyNames(obj)) out.add(k);
    } catch (_) {}
    try {
      const proto = Object.getPrototypeOf(obj);
      if (proto && proto !== Object.prototype) {
        for (const k of Object.getOwnPropertyNames(proto)) out.add(k);
      }
    } catch (_) {}
    return Array.from(out).slice(0, limit);
  }

  function findChunkArrays() {
    const found = [];
    const seen = new Set();
    const names = [];
    try {
      for (const k of Object.getOwnPropertyNames(window)) {
        if (/webpack|rspack|chunk|discord/i.test(k)) {
          names.push(k);
        }
        if (/^(webpackChunk|rspackChunk)/i.test(k)) {
          const val = window[k];
          if (Array.isArray(val) && !seen.has(val)) {
            seen.add(val);
            found.push({ key: k, arr: val });
          }
        }
      }
    } catch (_) {}
    // Prioritize webpackChunkdiscord_app first
    found.sort((a, b) => (a.key === "webpackChunkdiscord_app" ? -1 : b.key === "webpackChunkdiscord_app" ? 1 : 0));
    return { chunks: found, windowKeys: names.slice(0, 40) };
  }

  function getWpRequires() {
    const { chunks, windowKeys } = findChunkArrays();
    const reqs = [];
    const seenReq = new Set();
    let chunkArrayLength = 0;

    for (const item of chunks) {
      chunkArrayLength = Math.max(chunkArrayLength, item.arr.length);
      let wpRequire = null;
      const dummyId = "ded_" + Date.now() + "_" + Math.floor(Math.random() * 1e6);
      try {
        item.arr.push([
          [dummyId],
          {},
          (req) => {
            if (req && !seenReq.has(req)) {
              wpRequire = req;
            }
          },
        ]);
        const idx = item.arr.findIndex(
          (c) => Array.isArray(c) && Array.isArray(c[0]) && c[0][0] === dummyId
        );
        if (idx !== -1) item.arr.splice(idx, 1);
      } catch (err) {
        warnings.push(`hook_${item.key}_failed: ` + String((err && err.message) || err));
        continue;
      }
      if (wpRequire && wpRequire.c) {
        seenReq.add(wpRequire);
        reqs.push({ key: item.key, req: wpRequire, arrLen: item.arr.length });
      }
    }

    // Fallback: check window.__webpack_require__ if exposed directly
    try {
      const direct = window.__webpack_require__;
      if (direct && direct.c && !seenReq.has(direct)) {
        reqs.push({ key: "__webpack_require__", req: direct, arrLen: 0 });
      }
    } catch (_) {}

    return {
      reqs,
      chunkKey: reqs[0] ? reqs[0].key : (chunks[0] ? chunks[0].key : null),
      windowKeys,
      chunkArrayLength,
    };
  }

  function isProxyFake(val) {
    if (!val || (typeof val !== "object" && typeof val !== "function")) return false;
    try {
      const hasOwn = Object.prototype.hasOwnProperty;
      if (hasOwn.call(val, "$$baseObject") && hasOwn.call(val, "$$loader")) {
        return true;
      }
      const tag = Object.getOwnPropertyDescriptor(val, Symbol.toStringTag);
      if (tag && tag.value === "IntlMessagesProxy") return true;
    } catch (_) {}
    return false;
  }

  function scoreRestClient(val) {
    try {
      if (!val || typeof val !== "object") return 0;
      if (isProxyFake(val)) return 0;
      const hasDel = typeof val.del === "function" || typeof val.delete === "function";
      if (
        typeof val.get !== "function" ||
        typeof val.post !== "function" ||
        typeof val.patch !== "function" ||
        !hasDel
      ) {
        return 0;
      }
      let score = 1;
      if (typeof val.put === "function") score += 2;
      if (typeof val.getAPIBaseURL === "function") score += 10;
      if (typeof val.setRequestInterceptor === "function") score += 6;
      if (typeof val.HTTP === "object") score -= 2; // wrapper, prefer inner
      try {
        const fnSrc = Function.prototype.toString.call(val.get);
        if (/rejectWithError|oldFormErrors|retries|rateLimit|url\b|Authorization/i.test(fnSrc)) score += 4;
      } catch (_) {}
      if (typeof val.getName === "function") score -= 5;
      return score;
    } catch (_) {
      return 0;
    }
  }

  function collectModules(reqEntries) {
    const emojiStores = [];
    const guildStores = [];
    const selectedGuildStores = [];
    const stickersStores = [];
    const roleStores = [];
    const channelStores = [];
    const restCandidates = [];
    const seen = new Set();
    const storeNamesFound = new Set();
    const allStoreNames = new Set();
    const sampleModuleExports = [];
    let moduleCount = 0;
    let factoryCount = 0;
    let matchedFactories = 0;
    const factoryTypes = {};
    let sampleFactoryHead = "";
    const keywordList = [
      ["EmojiStore", /EmojiStore/],
      ["GuildStore", /GuildStore/],
      ["StickersStore", /StickersStore/],
      ["getGuildEmoji", /getGuildEmoji/],
      ["getDisambiguated", /getDisambiguatedEmojiContext/],
      ["getStickersByGuildId", /getStickersByGuildId/],
      ["getAPIBaseURL", /getAPIBaseURL/],
      ["rejectWithError", /rejectWithError/],
      ["oldFormErrors", /oldFormErrors/],
      ["guildsPath", /\/guilds\//],
      ["emojisPath", /\/emojis/],
      ["stickersPath", /\/stickers/],
      ["API_ENDPOINT", /API_ENDPOINT/],
      ["GLOBAL_ENV", /GLOBAL_ENV/],
    ];
    const keywordHits = {};
    const cachedHits = {};
    const matchedSampleIds = [];
    const snippets = {};
    const refIdsToInspect = new Set();
    const directTargets = { emoji: [], rest: [] };
    const directProbes = { emoji: null, rest: null };
    let followedRefCount = 0;
    let cacheEntryShape = "";
    for (const [k] of keywordList) {
      keywordHits[k] = 0;
      cachedHits[k] = 0;
    }

    function registerObject(val) {
      if (!val || (typeof val !== "object" && typeof val !== "function")) return;
      if (seen.has(val)) return;
      seen.add(val);
      if (isProxyFake(val)) return;

      const restScore = scoreRestClient(val);
      if (restScore > 0) {
        restCandidates.push({ client: val, score: restScore });
      }

      const name = safeGetName(val);
      if (name) {
        allStoreNames.add(name);
        storeNamesFound.add(name);
        if (name === "EmojiStore" || name === "GuildEmojiStore") emojiStores.push(val);
        if (name === "GuildStore") guildStores.push(val);
        if (name === "SelectedGuildStore") selectedGuildStores.push(val);
        if (name === "StickersStore") stickersStores.push(val);
        if (name === "GuildRoleStore") roleStores.push(val);
        if (name === "ChannelStore") channelStores.push(val);
      }

      try {
        if (
          typeof val.getGuildEmoji === "function" ||
          typeof val.getCustomEmojiById === "function" ||
          typeof val.getDisambiguatedEmojiContext === "function" ||
          typeof val.getUsableCustomEmojiById === "function"
        ) {
          if (!emojiStores.includes(val)) emojiStores.push(val);
        }
      } catch (_) {}

      try {
        if (
          typeof val.getGuild === "function" &&
          typeof val.getGuilds === "function" &&
          typeof val.getGuildCount === "function"
        ) {
          if (!guildStores.includes(val)) guildStores.push(val);
        }
      } catch (_) {}

      try {
        if (
          typeof val.getGuildId === "function" &&
          typeof val.getLastSelectedGuildId === "function"
        ) {
          if (!selectedGuildStores.includes(val)) selectedGuildStores.push(val);
        }
      } catch (_) {}

      try {
        if (typeof val.getStickersByGuildId === "function") {
          if (!stickersStores.includes(val)) stickersStores.push(val);
        }
      } catch (_) {}

      try {
        if (
          (typeof val.getRolesSnapshot === "function" || typeof val.getRole === "function") &&
          typeof val.getSortedRoles === "function"
        ) {
          if (!roleStores.includes(val)) roleStores.push(val);
        }
      } catch (_) {}

      try {
        if (typeof val.getChannel === "function" && typeof val.getDMFromUserId === "function") {
          if (!channelStores.includes(val)) channelStores.push(val);
        }
      } catch (_) {}

      try {
        if (typeof val.getAll === "function" && val.prototype && typeof val.prototype.getName === "function") {
          const all = val.getAll();
          if (Array.isArray(all)) {
            for (const s of all) registerObject(s);
          }
        }
      } catch (_) {}
    }

    function inspectExports(mod, modId, depth = 0) {
      if (!mod || (typeof mod !== "object" && typeof mod !== "function")) return;
      if (depth > 2) return;
      if (isProxyFake(mod)) return;
      registerObject(mod);

      let propNames;
      try {
        propNames = Object.getOwnPropertyNames(mod);
      } catch (_) {
        return;
      }
      if (depth === 0 && sampleModuleExports.length < 15) {
        sampleModuleExports.push(`${modId}:${propNames.slice(0, 6).join(",")}`);
      }
      if (propNames.length > 120) return; // skip huge dicts / window
      for (let j = 0; j < propNames.length; j++) {
        const pn = propNames[j];
        if (pn === "prototype" || pn === "length" || pn === "name" || pn === "__esModule" || pn === "window" || pn === "globalThis" || pn === "self") continue;
        let val;
        try {
          val = mod[pn];
        } catch (_) {
          continue;
        }
        if (!val || (typeof val !== "object" && typeof val !== "function")) continue;
        if (val === window) continue;
        if (isProxyFake(val)) continue;
        registerObject(val);
        if (depth === 0 && typeof val === "object" && !Array.isArray(val) && !(val instanceof Map) && !(val instanceof Set)) {
          inspectExports(val, modId + "." + pn, 1);
        }
      }
    }

    let reqKeys = [];
    for (const entry of reqEntries) {
      const wpRequire = entry.req;
      if (reqKeys.length === 0) {
        try { reqKeys = Object.getOwnPropertyNames(wpRequire).slice(0, 25); } catch (_) {}
      }

      const cache = wpRequire.c || {};
      const moduleIds = Object.keys(cache);
      moduleCount += moduleIds.length;
      for (let i = 0; i < moduleIds.length; i++) {
        let mod;
        try {
          const ce = cache[moduleIds[i]];
          if (!cacheEntryShape && ce && typeof ce === "object") {
            cacheEntryShape = `${moduleIds[i]}:[${Object.getOwnPropertyNames(ce).join(",")}]`;
          }
          mod = ce && (ce.exports !== undefined ? ce.exports : ce);
        } catch (_) {
          continue;
        }
        inspectExports(mod, moduleIds[i], 0);
      }

      // Inspect ALL wpRequire.m factories (both cached and uncached) for real Discord keywords
      if (wpRequire.m && typeof wpRequire.m === "object") {
        const factoryIds = Object.keys(wpRequire.m);
        factoryCount += factoryIds.length;
        const evalPattern = /EmojiStore|GuildStore|StickersStore|getGuildEmoji|getDisambiguatedEmojiContext|getStickersByGuildId|getAPIBaseURL|rejectWithError|oldFormErrors/;

        for (let i = 0; i < factoryIds.length; i++) {
          const fid = factoryIds[i];
          const factory = wpRequire.m[fid];
          const t = typeof factory;
          factoryTypes[t] = (factoryTypes[t] || 0) + 1;
          if (t !== "function") continue;

          let src = "";
          try {
            src = Function.prototype.toString.call(factory);
          } catch (_) {
            try { src = String(factory); } catch (_) { continue; }
          }
          if (!sampleFactoryHead && src.length > 20) {
            sampleFactoryHead = `${fid}: ${src.slice(0, 180)}`;
          }

          const inCache = Boolean(cache[fid]);
          let firstMatchedKey = null;
          for (let k = 0; k < keywordList.length; k++) {
            const [kName, kRe] = keywordList[k];
            if (kRe.test(src)) {
              keywordHits[kName]++;
              if (inCache) cachedHits[kName]++;
              if (!firstMatchedKey) firstMatchedKey = kName;
              if (
                !snippets[kName] &&
                (kName === "getGuildEmoji" || kName === "guildsPath" || kName === "emojisPath" || kName === "rejectWithError")
              ) {
                const pos = Math.max(0, src.search(kRe) - 90);
                snippets[kName] = `${fid}(${inCache ? "c" : "m"}): ${src.slice(pos, pos + 320)}`;
              }
              if (
                kName === "getGuildEmoji" ||
                kName === "getDisambiguated" ||
                kName === "guildsPath" ||
                kName === "emojisPath" ||
                (kName === "rejectWithError" && refIdsToInspect.size < 45)
              ) {
                // Collect referenced module IDs like r(12345) / n(12345) / e(12345)
                const refRe = /\b[a-zA-Z_$][\w$]*\((\d{3,8})\)/g;
                let rm;
                while ((rm = refRe.exec(src)) !== null && refIdsToInspect.size < 200) {
                  refIdsToInspect.add(rm[1]);
                }
              }
            }
          }
          if (firstMatchedKey && matchedSampleIds.length < 12) {
            matchedSampleIds.push(`${fid}(${firstMatchedKey}${inCache ? ",c" : ""})`);
          }

          // Direct alias extraction: e.g. `o=n(121681)` + `o.Ay.getGuildEmoji(...)`
          if (/\.getGuildEmoji\(/.test(src)) {
            const callM = src.match(/([a-zA-Z_$][\w$]*)(?:\.([a-zA-Z_$][\w$]*))?\.getGuildEmoji\(/);
            if (callM) {
              const varName = callM[1];
              const propName = callM[2] || null;
              const defRe = new RegExp(`(?:,|;|\\b(?:var|let|const)\\s)\\s*${varName.replace(/\$/g, "\\$")}\\s*=\\s*[a-zA-Z_$][\\w$]*\\((\\d{3,8})\\)`);
              const defM = src.match(defRe);
              if (defM) directTargets.emoji.push({ caller: fid, id: defM[1], prop: propName });
            }
          }
          // Direct alias extraction: e.g. `i=n(12345)` + `i.Bo.(get|post)(...)`
          if (directTargets.rest.length < 5 && /\.Bo\.(?:get|post|put|patch|del)\(/.test(src)) {
            const callM = src.match(/([a-zA-Z_$][\w$]*)\.Bo\.(?:get|post|put|patch|del)\(/);
            if (callM) {
              const varName = callM[1];
              const defRe = new RegExp(`(?:,|;|\\b(?:var|let|const)\\s)\\s*${varName.replace(/\$/g, "\\$")}\\s*=\\s*[a-zA-Z_$][\\w$]*\\((\\d{3,8})\\)`);
              const defM = src.match(defRe);
              if (defM) directTargets.rest.push({ caller: fid, id: defM[1], prop: "Bo" });
            }
          }

          if (!inCache && typeof wpRequire === "function" && evalPattern.test(src) && matchedFactories < 40) {
            matchedFactories++;
            try {
              const exp = wpRequire(fid);
              inspectExports(exp, "m:" + fid, 0);
            } catch (_) {}
          }
        }

        // Execute direct probes for EmojiStore (e.g. n(121681).Ay) and RestAPI (e.g. n(620632).Bo)
        if (typeof wpRequire === "function") {
          function tryRequireId(id) {
            const numId = Number(id);
            const results = [];
            try {
              const c1 = cache[id];
              if (c1 && c1.exports !== undefined) results.push({ how: "cache_str", mod: c1.exports });
            } catch (_) {}
            try {
              const r1 = wpRequire(numId);
              if (r1 !== undefined) results.push({ how: "req_num", mod: r1 });
            } catch (err) {
              results.push({ how: "req_num_err", err: String((err && err.message) || err) });
            }
            if (results.every((x) => !x.mod || Object.getOwnPropertyNames(x.mod).length === 0)) {
              try {
                const r2 = wpRequire(String(id));
                if (r2 !== undefined) results.push({ how: "req_str", mod: r2 });
              } catch (err) {
                results.push({ how: "req_str_err", err: String((err && err.message) || err) });
              }
            }
            return results;
          }

          function safeRuntimeInfo(id) {
            const out = {};
            try {
              const ce = cache[id];
              out.cacheKeys = ce ? Object.getOwnPropertyNames(ce) : null;
              out.cacheSymbols = ce && ce.exports ? Object.getOwnPropertySymbols(ce.exports).map(String) : [];
              out.cacheStr = ce ? Object.keys(ce.exports || {}) : null;
            } catch (_) {}
            try {
              const f = wpRequire.m && wpRequire.m[id];
              out.factoryHead = typeof f === "function" ? Function.prototype.toString.call(f).slice(0, 320) : typeof f;
            } catch (_) {}
            return out;
          }

          for (const dt of directTargets.emoji) {
            const info = { caller: dt.caller, id: dt.id, prop: dt.prop, inCache: Boolean(cache[dt.id]) };
            const tries = tryRequireId(dt.id);
            info.attempts = tries.map((x) => ({
              how: x.how,
              err: x.err,
              keys: x.mod ? Object.getOwnPropertyNames(x.mod).slice(0, 12) : null,
            }));
            for (const x of tries) {
              if (!x.mod) continue;
              const target = dt.prop ? x.mod[dt.prop] : x.mod;
              if (target && !isProxyFake(target) && typeof target.getGuildEmoji === "function") {
                if (!emojiStores.includes(target)) emojiStores.unshift(target);
                info.registered = true;
                info.usedHow = x.how;
                info.targetKeys = safeKeys(target, 16);
                break;
              }
            }
            if (!info.registered) {
              info.debug = safeRuntimeInfo(dt.id);
            }
            if (!directProbes.emoji || info.registered) directProbes.emoji = info;
            if (info.registered) break;
          }

          for (const dt of directTargets.rest) {
            const info = { caller: dt.caller, id: dt.id, prop: dt.prop, inCache: Boolean(cache[dt.id]) };
            const tries = tryRequireId(dt.id);
            info.attempts = tries.map((x) => ({
              how: x.how,
              err: x.err,
              keys: x.mod ? Object.getOwnPropertyNames(x.mod).slice(0, 12) : null,
            }));
            for (const x of tries) {
              if (!x.mod) continue;
              const target = dt.prop ? x.mod[dt.prop] : x.mod;
              if (target && !isProxyFake(target) && typeof target.get === "function") {
                restCandidates.unshift({ client: target, score: 100 });
                info.registered = true;
                info.usedHow = x.how;
                info.targetKeys = safeKeys(target, 16);
                break;
              }
            }
            if (!info.registered) {
              info.debug = safeRuntimeInfo(dt.id);
            }
            if (!directProbes.rest || info.registered) directProbes.rest = info;
            if (info.registered) break;
          }

          // Runtime helper inspection only if both failed
          if (emojiStores.length === 0 && restCandidates.length === 0) {
            const rt = {};
            try { rt.reqFn = Function.prototype.toString.call(wpRequire).slice(0, 260); } catch (_) {}
            try { rt.dFn = typeof wpRequire.d === "function" ? Function.prototype.toString.call(wpRequire.d).slice(0, 260) : typeof wpRequire.d; } catch (_) {}
            for (const k of ["aE", "zS", "zT"]) {
              try {
                const v = wpRequire[k];
                rt[k] = typeof v === "function" ? Function.prototype.toString.call(v).slice(0, 180) : typeof v;
              } catch (_) {}
            }
            directProbes.runtime = rt;
          }
        }

        // Inspect all referenced module IDs collected from getGuildEmoji / guildsPath / emojisPath / rejectWithError
        if (refIdsToInspect.size > 0 && typeof wpRequire === "function") {
          for (const rid of refIdsToInspect) {
            if (!wpRequire.m[rid] && !cache[rid]) continue;
            followedRefCount++;
            try {
              const ce = cache[rid];
              if (ce && ce.exports !== undefined) {
                inspectExports(ce.exports, "ref_c:" + rid, 0);
              }
              if (emojiStores.length === 0 || restCandidates.length === 0 || guildStores.length === 0) {
                const exp = wpRequire(rid);
                inspectExports(exp, "ref_r:" + rid, 0);
              }
            } catch (_) {}
          }
        }
      }
    }

    const rawChunkHits = { id121681: false, id620632: false, totalRawChunks: 0 };
    try {
      const ch = window.webpackChunkdiscord_app;
      if (Array.isArray(ch)) {
        rawChunkHits.totalRawChunks = ch.length;
        for (let i = 0; i < ch.length; i++) {
          const entry = ch[i];
          if (!Array.isArray(entry) || !entry[1] || typeof entry[1] !== "object") continue;
          const mods = entry[1];
          if (mods["121681"]) {
            rawChunkHits.id121681 = true;
            try {
              const fakeMod = { id: 121681, exports: {} };
              mods["121681"].call(fakeMod.exports, fakeMod, fakeMod.exports, reqEntries[0] && reqEntries[0].req);
              inspectExports(fakeMod.exports, "raw:121681", 0);
            } catch (_) {}
          }
          if (mods["620632"]) {
            rawChunkHits.id620632 = true;
            try {
              const fakeMod = { id: 620632, exports: {} };
              mods["620632"].call(fakeMod.exports, fakeMod, fakeMod.exports, reqEntries[0] && reqEntries[0].req);
              inspectExports(fakeMod.exports, "raw:620632", 0);
            } catch (_) {}
          }
        }
      }
    } catch (_) {}

    // Walk live React Fiber tree (#app-mount) to grab real hydrated Flux stores!
    let fiberVisited = 0;
    let fluxGetAllCount = 0;
    let fiberRootFound = false;
    function expandFromAnyFluxStore(obj) {
      if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return;
      try {
        const ctor = obj.constructor;
        if (ctor && typeof ctor.getAll === "function") {
          const all = ctor.getAll();
          if (Array.isArray(all) && all.length > fluxGetAllCount) {
            fluxGetAllCount = all.length;
            for (const s of all) registerObject(s);
          }
        }
        const protoCtor = ctor && Object.getPrototypeOf(ctor);
        if (protoCtor && typeof protoCtor.getAll === "function") {
          const all = protoCtor.getAll();
          if (Array.isArray(all) && all.length > fluxGetAllCount) {
            fluxGetAllCount = all.length;
            for (const s of all) registerObject(s);
          }
        }
      } catch (_) {}
    }

    function scanFiberValue(val, depth, visitedVals) {
      if (!val || depth > 3) return;
      const t = typeof val;
      if (t !== "object" && t !== "function") return;
      if (visitedVals.has(val)) return;
      if (val === window || val === document) return;
      if (val.nodeType || val.$$typeof) return; // skip DOM & React elements
      if (isProxyFake(val)) return;
      visitedVals.add(val);

      registerObject(val);
      // Fast check: if this looks like a Flux Store, expand ALL registered stores via constructor.getAll()!
      try {
        if (typeof val.getName === "function" && (val._dispatcher || typeof val.addChangeListener === "function")) {
          expandFromAnyFluxStore(val);
        }
      } catch (_) {}

      if (depth >= 3) return;
      if (Array.isArray(val)) {
        const len = Math.min(val.length, 24);
        for (let i = 0; i < len; i++) {
          scanFiberValue(val[i], depth + 1, visitedVals);
        }
        return;
      }
      if (val instanceof Map || val instanceof Set) return;

      // Skip huge objects or Fiber nodes themselves
      if (val.stateNode !== undefined && val.memoizedProps !== undefined) return;
      let keys;
      try {
        keys = Object.keys(val);
      } catch (_) {
        return;
      }
      if (keys.length > 35) return;
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k === "children" || k === "return" || k === "sibling" || k === "child" || k === "alternate") continue;
        let child;
        try {
          child = val[k];
        } catch (_) {
          continue;
        }
        if (child && (typeof child === "object" || typeof child === "function")) {
          scanFiberValue(child, depth + 1, visitedVals);
        }
      }
    }

    if (emojiStores.length === 0 || guildStores.length === 0 || stickersStores.length === 0) {
      try {
        const mount = document.getElementById("app-mount") || document.querySelector("#app-mount");
        let rootFiber = null;
        if (mount) {
          for (const k of Object.keys(mount)) {
            if (k.startsWith("__reactContainer$") || k.startsWith("__reactFiber$")) {
              rootFiber = mount[k];
              break;
            }
          }
          if (!rootFiber && mount._reactRootContainer && mount._reactRootContainer._internalRoot) {
            rootFiber = mount._reactRootContainer._internalRoot.current;
          }
        }
        if (rootFiber) {
          fiberRootFound = true;
          const stack = [rootFiber];
          const visitedFibers = new Set();
          const visitedVals = new WeakSet();
          const MAX_FIBERS = 15000;

          while (stack.length > 0 && fiberVisited < MAX_FIBERS) {
            const f = stack.pop();
            if (!f || visitedFibers.has(f)) continue;
            visitedFibers.add(f);
            fiberVisited++;

            // Scan hooks linked list (useStateFromStores / useMemo / useCallback deps!)
            let ms = f.memoizedState;
            let hookSteps = 0;
            while (ms && hookSteps < 30) {
              hookSteps++;
              if (ms.memoizedState !== undefined) {
                scanFiberValue(ms.memoizedState, 0, visitedVals);
              }
              ms = ms.next;
            }

            // Scan context dependencies & props
            if (f.dependencies && f.dependencies.firstContext) {
              let ctx = f.dependencies.firstContext;
              let cSteps = 0;
              while (ctx && cSteps < 15) {
                cSteps++;
                if (ctx.memoizedValue) scanFiberValue(ctx.memoizedValue, 0, visitedVals);
                ctx = ctx.next;
              }
            }
            if (f.memoizedProps) {
              scanFiberValue(f.memoizedProps, 1, visitedVals);
            }

            // Stop early once we have all key stores!
            if (emojiStores.length > 0 && guildStores.length > 0 && stickersStores.length > 0) {
              break;
            }

            if (f.sibling) stack.push(f.sibling);
            if (f.child) stack.push(f.child);
          }
        }
      } catch (err) {
        warnings.push("fiber_scan_failed: " + String((err && err.message) || err));
      }
    }

    restCandidates.sort((a, b) => b.score - a.score);

    return {
      moduleCount,
      factoryCount,
      matchedFactories,
      factoryTypes,
      sampleFactoryHead,
      keywordHits,
      cachedHits,
      matchedSampleIds,
      snippets,
      directTargets,
      directProbes,
      rawChunkHits,
      fiberRootFound,
      fiberVisited,
      fluxGetAllCount,
      followedRefCount,
      cacheEntryShape,
      reqKeys,
      sampleModuleExports,
      allStoreNames: Array.from(allStoreNames).slice(0, 30),
      storeNamesFound: Array.from(storeNamesFound)
        .filter((n) => /emoji|guild|sticker|role|channel/i.test(n))
        .slice(0, 40),
      emojiStores,
      guildStores,
      selectedGuildStores,
      stickersStores,
      roleStores,
      channelStores,
      restClients: restCandidates.map((r) => r.client),
    };
  }

  function extractEmojisFromGuildContainer(container, targetGuildId, outMap) {
    if (!container) return;

    function addIfEmoji(e) {
      if (!looksLikeEmoji(e)) return;
      const eid = String(e.id);
      if (e.guildId && String(e.guildId) !== targetGuildId) return;
      if (!outMap.has(eid)) outMap.set(eid, e);
    }

    if (Array.isArray(container) || container instanceof Set || container instanceof Map) {
      for (const item of safeArray(container)) addIfEmoji(item);
      return;
    }
    if (typeof container !== "object") return;

    const knownProps = [
      "emojis",
      "_emojis",
      "rawEmojis",
      "usableEmojis",
      "guildEmojis",
      "customEmojis",
      "disambiguatedEmoji",
    ];
    for (const p of knownProps) {
      try {
        const v = container[p];
        if (!v) continue;
        if (Array.isArray(v) || v instanceof Set || v instanceof Map) {
          for (const item of safeArray(v)) addIfEmoji(item);
        } else if (typeof v === "object") {
          for (const item of Object.values(v)) addIfEmoji(item);
        }
      } catch (_) {}
    }

    for (const m of ["getEmojis", "getCustomEmoji", "getUsableCustomEmoji", "getGuildEmoji"]) {
      try {
        if (typeof container[m] === "function") {
          for (const item of safeArray(container[m]())) addIfEmoji(item);
        }
      } catch (_) {}
    }

    try {
      for (const k of Object.keys(container)) {
        const v = container[k];
        if (!v) continue;
        if (looksLikeEmoji(v)) {
          addIfEmoji(v);
        } else if (Array.isArray(v) && v.length > 0 && looksLikeEmoji(v[0])) {
          for (const item of v) addIfEmoji(item);
        } else if ((v instanceof Map || v instanceof Set) && v.size > 0) {
          const first = v.values().next().value;
          if (looksLikeEmoji(first)) {
            for (const item of v.values()) addIfEmoji(item);
          }
        }
      }
    } catch (_) {}
  }

  function getGuildEmojisFromStores(stores, guildId, guildStores, deep = true) {
    const byId = new Map();
    if (!guildId) return [];

    function addEmoji(e, forceMatch) {
      if (!e || typeof e !== "object") return;
      if (!isSnowflake(String(e.id || ""))) return;
      if (!forceMatch && e.guildId && String(e.guildId) !== guildId) return;
      const eid = String(e.id);
      if (!byId.has(eid) || (e.animated && !byId.get(eid).animated)) {
        byId.set(eid, e);
      }
    }

    for (const store of stores) {
      for (const method of [
        "getGuildEmoji",
        "getGuildEmojis",
        "getCustomEmojisByGuildId",
        "getAllGuildEmoji",
        "getUsableGuildEmoji",
      ]) {
        try {
          if (typeof store[method] === "function") {
            const list = store[method](guildId);
            extractEmojisFromGuildContainer(list, guildId, byId);
            if (Array.isArray(list)) {
              for (const e of list) {
                if (looksLikeEmoji(e)) addEmoji(e, false);
              }
            }
          }
        } catch (_) {}
      }

      try {
        if (typeof store.getGuilds === "function") {
          const map = store.getGuilds();
          const guildData =
            map instanceof Map
              ? map.get(guildId)
              : map && typeof map === "object"
                ? map[guildId]
                : null;
          if (guildData) {
            extractEmojisFromGuildContainer(guildData, guildId, byId);
          }
        }
      } catch (_) {}

      if (!deep) continue;

      try {
        if (typeof store.getDisambiguatedEmojiContext === "function") {
          const ctx = store.getDisambiguatedEmojiContext(guildId);
          if (ctx) {
            if (typeof ctx.getGroupedCustomEmoji === "function") {
              const grouped = ctx.getGroupedCustomEmoji();
              const gList =
                grouped instanceof Map
                  ? grouped.get(guildId)
                  : grouped && typeof grouped === "object"
                    ? grouped[guildId]
                    : null;
              extractEmojisFromGuildContainer(gList, guildId, byId);
            }
            if (typeof ctx.getCustomEmoji === "function") {
              for (const e of safeArray(ctx.getCustomEmoji())) {
                if (looksLikeEmoji(e) && String(e.guildId) === guildId) addEmoji(e, true);
              }
            }
            if (typeof ctx.getDisambiguatedEmoji === "function") {
              for (const e of safeArray(ctx.getDisambiguatedEmoji())) {
                if (looksLikeEmoji(e) && String(e.guildId) === guildId) addEmoji(e, true);
              }
            }
          }
        }
      } catch (_) {}

      for (const method of ["getAllCustomEmojis", "getCustomEmojis", "getUsableCustomEmoji"]) {
        try {
          if (typeof store[method] === "function") {
            for (const e of safeArray(store[method]())) {
              if (looksLikeEmoji(e) && String(e.guildId) === guildId) addEmoji(e, true);
            }
          }
        } catch (_) {}
      }

      try {
        if (byId.size === 0) {
          for (const key of Object.getOwnPropertyNames(store)) {
            const val = store[key];
            if (!val || typeof val !== "object") continue;
            if (val instanceof Map && val.has(guildId)) {
              extractEmojisFromGuildContainer(val.get(guildId), guildId, byId);
            } else if (Object.prototype.hasOwnProperty.call(val, guildId)) {
              extractEmojisFromGuildContainer(val[guildId], guildId, byId);
            }
          }
        }
      } catch (_) {}
    }

    if (byId.size === 0 && guildStores) {
      for (const gs of guildStores) {
        try {
          const g = typeof gs.getGuild === "function" ? gs.getGuild(guildId) : null;
          if (g && g.emojis) {
            extractEmojisFromGuildContainer(g.emojis, guildId, byId);
          }
        } catch (_) {}
      }
    }

    return Array.from(byId.values());
  }

  function getGuildStickersFromStores(stickersStores, guildId) {
    const byId = new Map();
    if (!guildId) return [];
    for (const store of stickersStores) {
      try {
        if (typeof store.getStickersByGuildId === "function") {
          for (const s of safeArray(store.getStickersByGuildId(guildId))) {
            if (s && s.id && !byId.has(String(s.id))) {
              byId.set(String(s.id), {
                id: String(s.id),
                name: String(s.name || "sticker_" + s.id),
                description: s.description ? String(s.description) : "",
                tags: s.tags ? String(s.tags) : "",
                format_type: Number(s.format_type) || 1,
                available: s.available !== false,
                guild_id: String(s.guild_id || guildId),
                source: "store",
              });
            }
          }
        }
      } catch (_) {}
    }
    return Array.from(byId.values());
  }

  function getRoleMap(guildStores, roleStores, guildId) {
    const roleMap = {};
    for (const rs of roleStores) {
      try {
        if (typeof rs.getRolesSnapshot === "function") {
          const snap = rs.getRolesSnapshot(guildId);
          if (snap && typeof snap === "object") {
            for (const r of safeArray(snap)) {
              if (r && r.id) roleMap[String(r.id)] = String(r.name || r.id);
            }
          }
        }
      } catch (_) {}
    }
    if (Object.keys(roleMap).length === 0) {
      for (const gs of guildStores) {
        try {
          const g = typeof gs.getGuild === "function" ? gs.getGuild(guildId) : null;
          if (g && g.roles && typeof g.roles === "object") {
            for (const r of safeArray(g.roles)) {
              if (r && r.id) roleMap[String(r.id)] = String(r.name || r.id);
            }
          }
        } catch (_) {}
      }
    }
    return roleMap;
  }

  async function restGet(restClients, urlPath) {
    let lastError = null;
    for (let i = 0; i < Math.min(restClients.length, 4); i++) {
      const client = restClients[i];
      try {
        const res = await client.get({
          url: urlPath,
          oldFormErrors: true,
          rejectWithError: false,
        });
        if (!res || typeof res !== "object") continue;
        const hasStatus = typeof res.status === "number";
        const body = "body" in res ? res.body : res;
        if (!hasStatus && !Array.isArray(body) && !(body && body.id)) continue;
        const status = hasStatus ? res.status : (res.ok === false ? 500 : 200);
        if (status >= 200 && status < 300) {
          return { ok: true, status, body };
        }
        return { ok: false, status, error: `HTTP ${status}` };
      } catch (err) {
        const status = err && (err.status || err.httpStatus);
        if (typeof status === "number" && status >= 400) {
          return { ok: false, status, error: `HTTP ${status}` };
        }
        lastError = String((err && err.message) || err);
      }
    }
    return { ok: false, status: 0, error: lastError || "RestAPI client not found" };
  }

  function guildIconUrl(guild) {
    if (!guild || !guild.id || !guild.icon) return null;
    const ext = String(guild.icon).startsWith("a_") ? "gif" : "webp";
    return `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.${ext}?size=128`;
  }

  function guildBannerUrl(guild) {
    if (!guild || !guild.id || !guild.banner) return null;
    const ext = String(guild.banner).startsWith("a_") ? "gif" : "webp";
    return `https://cdn.discordapp.com/banners/${guild.id}/${guild.banner}.${ext}?size=1024`;
  }

  function normalizeEmoji(raw, roleMap, sourceLabel, fallbackGuildId) {
    const id = String(raw.id);
    const roles = Array.isArray(raw.roles)
      ? raw.roles.map((r) => {
          const rid = typeof r === "object" && r ? String(r.id) : String(r);
          return { id: rid, name: roleMap[rid] || rid };
        })
      : [];
    return {
      id,
      name: String(raw.name || "emoji_" + id),
      animated: Boolean(raw.animated),
      available: raw.available !== false,
      managed: Boolean(raw.managed),
      require_colons: raw.require_colons !== false,
      roles,
      guildId: raw.guildId ? String(raw.guildId) : fallbackGuildId || undefined,
      source: sourceLabel || raw._domSource || "store",
    };
  }

  function normalizeSticker(raw, sourceLabel, fallbackGuildId) {
    return {
      id: String(raw.id),
      name: String(raw.name || "sticker_" + raw.id),
      description: raw.description ? String(raw.description) : "",
      tags: raw.tags ? String(raw.tags) : "",
      format_type: Number(raw.format_type) || 1,
      available: raw.available !== false,
      guild_id: String(raw.guild_id || fallbackGuildId || ""),
      source: sourceLabel || raw.source || "store",
    };
  }

  function parseImgElement(img, sourceLabel, guildId) {
    const src = img.getAttribute("src") || img.currentSrc || "";
    const eMatch = src.match(/\/emojis\/(\d{15,22})\.(gif|webp|png|avif)(\?[^#\s]*)?/i);
    if (eMatch) {
      const id = eMatch[1];
      const ext = eMatch[2].toLowerCase();
      const qs = eMatch[3] || "";
      const animated =
        ext === "gif" ||
        /[?&]animated=true/i.test(qs) ||
        img.getAttribute("data-animated") === "true";

      let rawName =
        img.getAttribute("data-name") ||
        img.getAttribute("alt") ||
        img.getAttribute("aria-label") ||
        "";
      rawName = rawName.replace(/^:+|:+$/g, "").trim();
      if (!rawName) {
        const holder = img.closest("[data-name], [aria-label]");
        if (holder) {
          rawName = (holder.getAttribute("data-name") || holder.getAttribute("aria-label") || "")
            .replace(/^:+|:+$/g, "")
            .trim();
        }
      }
      if (!rawName || /\s{2,}/.test(rawName)) {
        rawName = "emoji_" + id;
      } else {
        rawName =
          rawName
            .replace(/^custom emoji\s*/i, "")
            .replace(/^эмодзи\s*/i, "")
            .replace(/[^\w.-]/g, "_")
            .replace(/^_+|_+$/g, "")
            .slice(0, 64) || "emoji_" + id;
      }

      return {
        kind: "emoji",
        item: {
          id,
          name: rawName,
          animated,
          available: true,
          managed: false,
          require_colons: true,
          roles: [],
          _domSource: sourceLabel,
        },
      };
    }

    const sMatch = src.match(/\/stickers\/(\d{15,22})\.(png|gif|webp|json)(\?[^#\s]*)?/i);
    if (sMatch) {
      const id = sMatch[1];
      const ext = sMatch[2].toLowerCase();
      const rawName = (img.getAttribute("alt") || "sticker_" + id).trim();
      let formatType = 1;
      if (ext === "gif") formatType = 4;
      else if (ext === "json") formatType = 3;
      return {
        kind: "sticker",
        item: {
          id,
          name: rawName || "sticker_" + id,
          description: "",
          tags: "",
          format_type: formatType,
          available: true,
          guild_id: guildId || sourceLabel,
          source: sourceLabel,
        },
      };
    }
    return null;
  }

  function scanContainers(containers, sourceLabel, guildId) {
    const emojis = new Map();
    const stickers = new Map();
    const seenImgs = new Set();

    for (const root of containers) {
      if (!root || !root.querySelectorAll) continue;
      const imgs = root.querySelectorAll("img[src]");
      for (const img of imgs) {
        if (seenImgs.has(img)) continue;
        seenImgs.add(img);
        const parsed = parseImgElement(img, sourceLabel, guildId);
        if (!parsed) continue;
        if (parsed.kind === "emoji") {
          const e = parsed.item;
          const prev = emojis.get(e.id);
          if (!prev || (e.animated && !prev.animated)) {
            emojis.set(e.id, {
              ...e,
              name: prev && !prev.name.startsWith("emoji_") && e.name.startsWith("emoji_") ? prev.name : e.name,
            });
          }
        } else {
          if (!stickers.has(parsed.item.id)) stickers.set(parsed.item.id, parsed.item);
        }
      }
    }
    return {
      emojis: Array.from(emojis.values()),
      stickers: Array.from(stickers.values()),
    };
  }

  function scanChannelDom(guildId) {
    const selectors = [
      'ol[data-list-id="chat-messages"]',
      '[data-list-id="chat-messages"]',
      '[class*="messagesWrapper"]',
      '[class*="messageListItem"]',
      'main [role="log"]',
    ];
    let containers = [];
    for (const sel of selectors) {
      const found = Array.from(document.querySelectorAll(sel));
      if (found.length > 0) {
        containers = found;
        break;
      }
    }
    if (containers.length === 0) {
      const main = document.querySelector("main");
      if (main) containers = [main];
    }
    return scanContainers(containers, "channel", guildId);
  }

  function scanPickerOrSettingsDom(guildId) {
    const selectors = [
      '[data-list-id="emoji-picker-grid"]',
      "#emoji-picker-tab-panel",
      '[class*="emojiPicker"]',
      '[aria-label*="Emoji Settings" i]',
      '[aria-label*="Настройки эмодзи" i]',
      '[class*="contentColumn"] [class*="emojiRow"]',
      '[class*="standardSidebarView"]',
    ];
    const containers = [];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        containers.push(el);
      }
    }
    return scanContainers(containers, "picker", guildId);
  }

  const { reqs: wpReqs, chunkKey, windowKeys, chunkArrayLength } = getWpRequires();
  const stores = wpReqs.length > 0 ? collectModules(wpReqs) : null;

  if (stores && stores.selectedGuildStores.length > 0) {
    for (const sgs of stores.selectedGuildStores) {
      try {
        const sid = sgs.getGuildId && sgs.getGuildId();
        if (!activeGuildId && sid) activeGuildId = String(sid);
      } catch (_) {}
    }
  }

  const guildsById = new Map();
  if (stores) {
    for (const gs of stores.guildStores) {
      try {
        const all = safeArray(gs.getGuilds && gs.getGuilds());
        for (const g of all) {
          if (!g || !g.id || !isSnowflake(String(g.id))) continue;
          const gid = String(g.id);
          if (guildsById.has(gid)) continue;
          const gEmojis = getGuildEmojisFromStores(stores.emojiStores, gid, stores.guildStores, false);
          const gStickers = getGuildStickersFromStores(stores.stickersStores, gid);
          const animCount = gEmojis.reduce((acc, e) => acc + (e.animated ? 1 : 0), 0);
          guildsById.set(gid, {
            id: gid,
            name: String(g.name || "Server " + gid),
            icon: guildIconUrl(g),
            emojiCount: gEmojis.length,
            animatedCount: animCount,
            stickerCount: gStickers.length,
          });
        }
      } catch (err) {
        warnings.push("guild_list_failed: " + String((err && err.message) || err));
      }
    }

    if (guildsById.size === 0) {
      for (const es of stores.emojiStores) {
        try {
          if (typeof es.getGuilds === "function") {
            const map = es.getGuilds();
            const keys =
              map instanceof Map
                ? Array.from(map.keys())
                : map && typeof map === "object"
                  ? Object.keys(map)
                  : [];
            for (const gid of keys) {
              if (!isSnowflake(gid) || guildsById.has(gid)) continue;
              const gEmojis = getGuildEmojisFromStores(stores.emojiStores, gid, stores.guildStores, false);
              const animCount = gEmojis.reduce((acc, e) => acc + (e.animated ? 1 : 0), 0);
              guildsById.set(gid, {
                id: gid,
                name: "Server " + gid,
                icon: null,
                emojiCount: gEmojis.length,
                animatedCount: animCount,
                stickerCount: 0,
              });
            }
          }
        } catch (_) {}
      }
    }
  }

  const guilds = Array.from(guildsById.values()).sort((a, b) => a.name.localeCompare(b.name, "ru"));

  let targetGuildId = requestedGuildId ? String(requestedGuildId).trim() : activeGuildId;
  if (!targetGuildId && mode === "server" && guilds.length > 0) {
    targetGuildId = guilds[0].id;
  }

  let guildMeta = null;
  if (targetGuildId && stores) {
    for (const gs of stores.guildStores) {
      try {
        const g = gs.getGuild && gs.getGuild(targetGuildId);
        if (g && isSnowflake(String(g.id || ""))) {
          guildMeta = {
            id: String(g.id),
            name: String(g.name || "Server " + g.id),
            icon: guildIconUrl(g),
            banner: guildBannerUrl(g),
            description: g.description || "",
            memberCount: g.memberCount || null,
          };
          break;
        }
      } catch (_) {}
    }
  }

  let channelName = null;
  if (activeChannelId && stores) {
    for (const cs of stores.channelStores) {
      try {
        const ch = cs.getChannel && cs.getChannel(activeChannelId);
        if (ch && ch.name) {
          channelName = String(ch.name);
          break;
        }
      } catch (_) {}
    }
  }

  let roleMap =
    targetGuildId && stores
      ? getRoleMap(stores.guildStores, stores.roleStores, targetGuildId)
      : {};

  let emojis = [];
  let stickers = [];
  let source = "none";
  let apiStatus = null;
  let apiError = null;

  if (mode === "channel") {
    const ch = scanChannelDom(targetGuildId);
    emojis = ch.emojis.map((e) => normalizeEmoji(e, roleMap, "channel", targetGuildId));
    stickers = ch.stickers.map((s) => normalizeSticker(s, "channel", targetGuildId));
    source = emojis.length > 0 || stickers.length > 0 ? "channel" : "none";
  } else if (mode === "picker") {
    const pk = scanPickerOrSettingsDom(targetGuildId);
    emojis = pk.emojis.map((e) => normalizeEmoji(e, roleMap, "picker", targetGuildId));
    stickers = pk.stickers.map((s) => normalizeSticker(s, "picker", targetGuildId));
    source = emojis.length > 0 || stickers.length > 0 ? "picker" : "none";
  } else {
    // STRICT "server" mode: NEVER touch emoji picker DOM or chat DOM!
    let storeEmojis = [];
    let storeStickers = [];
    if (stores && targetGuildId && isSnowflake(targetGuildId)) {
      storeEmojis = getGuildEmojisFromStores(stores.emojiStores, targetGuildId, stores.guildStores, true);
      storeStickers = getGuildStickersFromStores(stores.stickersStores, targetGuildId);
    }

    // Call Discord's own internal RestAPI client for the target guild
    // (guarantees 100% of ALL server emojis even when lazy-loaded or not viewing the server/picker)
    const shouldCallApi =
      isSnowflake(targetGuildId || "") &&
      stores &&
      stores.restClients.length > 0 &&
      (forceApi || storeEmojis.length === 0 || Boolean(requestedGuildId));

    if (shouldCallApi) {
      const emojiRes = await restGet(stores.restClients, `/guilds/${targetGuildId}/emojis`);
      apiStatus = emojiRes.status || null;
      if (emojiRes.ok && Array.isArray(emojiRes.body)) {
        emojis = emojiRes.body
          .filter((e) => e && e.id)
          .map((e) => normalizeEmoji(e, roleMap, "api", targetGuildId));
        source = "api";

        // Also fetch stickers for the target guild
        const stickerRes = await restGet(stores.restClients, `/guilds/${targetGuildId}/stickers`);
        if (stickerRes.ok && Array.isArray(stickerRes.body)) {
          stickers = stickerRes.body
            .filter((s) => s && s.id)
            .map((s) => normalizeSticker(s, "api", targetGuildId));
        } else {
          stickers = storeStickers;
        }

        // If guild name/icon wasn't in GuildStore (e.g. entered arbitrary server ID), fetch guild info
        if (!guildMeta || guildMeta.name.startsWith("Server ")) {
          const guildRes = await restGet(stores.restClients, `/guilds/${targetGuildId}`);
          if (guildRes.ok && guildRes.body && guildRes.body.id) {
            const g = guildRes.body;
            guildMeta = {
              id: String(g.id),
              name: String(g.name || "Server " + g.id),
              icon: guildIconUrl(g),
              banner: guildBannerUrl(g),
              description: g.description || "",
              memberCount: g.approximate_member_count || g.member_count || null,
            };
            if (Array.isArray(g.roles)) {
              const apiRoles = {};
              for (const r of g.roles) {
                if (r && r.id) apiRoles[String(r.id)] = String(r.name || r.id);
              }
              roleMap = { ...roleMap, ...apiRoles };
              emojis = emojis.map((e) => ({
                ...e,
                roles: (e.roles || []).map((r) => ({ id: r.id, name: roleMap[r.id] || r.id })),
              }));
            }
          }
        }
      } else {
        apiError = emojiRes.error || "API error";
        warnings.push("rest_emojis_failed: " + apiError);
      }
    }

    // Fallback to in-memory Flux stores if RestAPI wasn't called or failed
    if (source === "none" && (storeEmojis.length > 0 || storeStickers.length > 0)) {
      emojis = storeEmojis.map((e) => normalizeEmoji(e, roleMap, "store", targetGuildId));
      stickers = storeStickers;
      source = "store";
    }
  }

  if (!guildMeta) {
    const cleanTitle = (document.title || "Discord")
      .replace(/\s*\|\s*Discord.*$/i, "")
      .replace(/^\(\d+\)\s*/, "")
      .trim();
    guildMeta = {
      id: targetGuildId || "discord",
      name: targetGuildId ? "Server " + targetGuildId : cleanTitle || "Discord",
      icon: null,
    };
  }

  // Only count chat emojis as a passive hint for the separate "Из канала (чат)" tab
  let channelHintCount = 0;
  if (mode === "server") {
    try {
      const hint = scanChannelDom(targetGuildId);
      channelHintCount = hint.emojis.length + hint.stickers.length;
    } catch (_) {}
  }

  emojis.sort((a, b) => a.name.localeCompare(b.name, "en"));
  stickers.sort((a, b) => a.name.localeCompare(b.name, "en"));

  // Update the sidebar entry count if we just fetched authoritative API data
  if (source === "api" && targetGuildId) {
    const idx = guilds.findIndex((g) => g.id === targetGuildId);
    const animCount = emojis.reduce((acc, e) => acc + (e.animated ? 1 : 0), 0);
    if (idx !== -1) {
      guilds[idx] = {
        ...guilds[idx],
        name: guildMeta.name,
        icon: guildMeta.icon || guilds[idx].icon,
        emojiCount: emojis.length,
        animatedCount: animCount,
        stickerCount: stickers.length,
      };
    } else if (isSnowflake(targetGuildId)) {
      guilds.unshift({
        id: targetGuildId,
        name: guildMeta.name,
        icon: guildMeta.icon,
        emojiCount: emojis.length,
        animatedCount: animCount,
        stickerCount: stickers.length,
      });
    }
  }

  const diagnostics = {
    mode,
    chunkKey,
    hasWebpack: wpReqs.length > 0,
    runtimeCount: wpReqs.length,
    chunkArrayLength,
    windowKeys,
    reqKeys: stores ? stores.reqKeys : [],
    moduleCount: stores ? stores.moduleCount : 0,
    factoryCount: stores ? stores.factoryCount : 0,
    matchedFactories: stores ? stores.matchedFactories : 0,
    factoryTypes: stores ? stores.factoryTypes : {},
    sampleFactoryHead: stores ? stores.sampleFactoryHead : "",
    keywordHits: stores ? stores.keywordHits : {},
    cachedHits: stores ? stores.cachedHits : {},
    matchedSampleIds: stores ? stores.matchedSampleIds : [],
    snippets: stores ? stores.snippets : {},
    directTargets: stores ? stores.directTargets : {},
    directProbes: stores ? stores.directProbes : {},
    rawChunkHits: stores ? stores.rawChunkHits : {},
    fiberRootFound: stores ? stores.fiberRootFound : false,
    fiberVisited: stores ? stores.fiberVisited : 0,
    fluxGetAllCount: stores ? stores.fluxGetAllCount : 0,
    followedRefCount: stores ? stores.followedRefCount : 0,
    cacheEntryShape: stores ? stores.cacheEntryShape : "",
    hasReactFiber: (() => {
      try {
        const mount = document.getElementById("app-mount");
        if (!mount) return false;
        return Object.keys(mount).some((k) => k.startsWith("__react"));
      } catch (_) { return false; }
    })(),
    sampleModuleExports: stores ? stores.sampleModuleExports : [],
    allStoreNames: stores ? stores.allStoreNames : [],
    storeNamesFound: stores ? stores.storeNamesFound : [],
    emojiStoreCount: stores ? stores.emojiStores.length : 0,
    guildStoreCount: stores ? stores.guildStores.length : 0,
    stickersStoreCount: stores ? stores.stickersStores.length : 0,
    restClientCount: stores ? stores.restClients.length : 0,
    apiStatus,
    apiError,
    globalEnvApi: (() => {
      try { return window.GLOBAL_ENV && window.GLOBAL_ENV.API_ENDPOINT || null; } catch (_) { return null; }
    })(),
    emojiStoreMethods: stores && stores.emojiStores[0] ? safeKeys(stores.emojiStores[0], 30) : [],
    activeGuildId,
    targetGuildId,
    activeChannelId,
    channelName,
    extractedAt: new Date().toISOString(),
  };

  return {
    ok: true,
    mode,
    url: window.location.href,
    activeGuildId,
    targetGuildId,
    activeChannelId,
    channelName,
    guild: guildMeta,
    guilds,
    emojis,
    stickers,
    channelHintCount,
    source,
    apiStatus,
    apiError,
    warnings,
    diagnostics,
  };
};
