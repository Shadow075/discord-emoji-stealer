# Discord Emoji Stealer (for Zen Browser / Firefox)

A Manifest V3 WebExtension for **Zen Browser** (and any Firefox 128+ based browser) that lets you grab **all emojis, stickers, avatar (icon), and banner** of a Discord server in one click — **preserving animations, original quality, and metadata**.

> **UI Languages:** English (default) & Russian (`EN` / `RU` switcher right in the header).

---

## Features & Capabilities

- **Full Server Extraction (no need to open the emoji picker)**
  - Pulls all custom emojis and stickers belonging to the server directly from Discord's live Flux stores (including React Fiber → `Flux.Store.getAll()` discovery and internal `RestAPI` fallback when needed).
  - Never reads, stores, logs, or transmits your account token.
  - Supports **pasting any Server ID** (or a `https://discord.com/channels/<ID>/...` URL) directly to inspect and download emojis from a specific server without switching channels.
  - Includes a **server switcher** in both the popup and the full-tab manager.
- **Separate "From channel (chat)" Mode**
  - Dedicated tab strictly separated from server emojis.
  - Scans custom emojis and stickers posted in messages and reactions of the currently open channel (including emojis from other servers).
  - Includes **"+ Rescan"** so you can scroll up the chat and accumulate everything without duplicates.
- **Server Avatar (Icon) & Banner**
  - Optionally exports the server's **avatar/icon** (`server_icon.png` / `.gif`, up to `1024px`, keeping animation for `a_` animated icons).
  - Optionally exports the server's **banner** (`server_banner.png` / `.gif` / `.webp`, up to `4096px` for static banners and animated `.gif` for `a_` banners, when the server has one).
- **Stickers Support**
  - Static **PNG** stickers.
  - **APNG** animated stickers (requested without `?size=` so Discord CDN keeps animation frames intact).
  - **GIF** stickers.
  - **Lottie JSON** stickers (`stickers/lottie/`).
- **Animation Preservation & Smart Format Detection**
  - Animated emojis download as original `.gif` first, automatically falling back to `.webp?animated=true`.
  - Checks real file **magic bytes** (`GIF8`, `PNG`, `RIFF/WEBP`, `AVIF`, `JSON`) and WebP animation chunks (`VP8X`/`ANIM`) so the saved extension always matches the actual format and animations are never flattened into static frames.
  - Choose between **Auto (GIF + PNG, WebP fallback)**, **Original (no resize)**, or **WebP (animated)**, plus size presets (`Original`, `128`, `96`, `64`, `48 px`).
- **Two Download Modes**
  - **Single ZIP archive** (zero-dependency pure-JS ZIP builder with UTF-8 filenames and CRC-32) neatly organized into `emojis/animated/`, `emojis/static/`, `stickers/`, `stickers/lottie/`, `server_icon.*`, `server_banner.*`, and `metadata.json`.
  - **Separate files** saved directly to `Downloads/discord-emojis/<Server>/`.
- **Rich `metadata.json` Export**
  - Stores server info, export options, stats, and per-item details: `id`, `name`, `animated`, `available`, `managed`, `require_colons`, role IDs **and role names**, archive path, extension, byte size, and source URL.
- **Full-Tab Manager (`↗`) & Preview Modal**
  - Spacious grid with checkboxes, search by name/ID/tag, filters (`All` / `GIF` / `Static` / `Stickers`), select/deselect all, animated preview modal (click in manager or right-click in popup), copy direct CDN URL, and single-file download.
- **Background Downloading**
  - Downloads run inside the background script with concurrency + retry/backoff (`429 Retry-After` aware) and cancel support — closing the popup does not interrupt the download.
- **Manual Picker Scan Fallback & Safe Diagnostics**
  - Optional manual scan of an open Emoji Picker / Server Settings → Emoji page if ever needed, plus one-click safe JSON diagnostics copy (no tokens, cookies, or messages).

---

## Installation (Zen Browser / Firefox 128+)

### Option 1: Quick Temporary Load (`about:debugging`)
1. Open `about:debugging` in Zen Browser.
2. Select **This Zen Browser** (or **This Firefox**).
3. Click **Load Temporary Add-on…**.
4. Choose `extension/manifest.json` (or the packaged `discord-emoji-stealer.xpi`).

> Temporary add-ons stay loaded until the browser is closed.

### Option 2: Permanent Install (`.xpi`)
Stable Zen Browser / Firefox builds enforce add-on signing:
- Upload `discord-emoji-stealer.xpi` to the [Mozilla Add-ons Developer Hub](https://addons.mozilla.org/developers/) as **Unlisted (On your own)** for free automated signing, then drag the signed `.xpi` into Zen Browser.
- On builds where `xpinstall.signatures.required` is honored (Nightly/Dev/unbranded), setting it to `false` in `about:config` lets you install the unsigned `.xpi` directly.

---

## Usage

1. Open `discord.com` in Zen Browser and go to a server.
2. Click the **Emoji Stealer** toolbar icon.
3. Wait for the server emojis, stickers, icon, and banner metadata to load — or paste any **Server ID** and click **Load**.
4. Adjust **Download options** if desired (format, size, ZIP vs separate files, stickers, folders, `metadata.json`, icon & banner, ID in filename, Save As).
5. Click **Download ZIP** (or click `↗` to open the full-tab manager).
6. To grab emojis sent in chat messages/reactions instead, switch to the **From channel (chat)** tab.

---

## Project Structure

```text
├── extension/
│   ├── manifest.json            # MV3 manifest (Zen Browser / Firefox 128+)
│   ├── background.js            # Concurrent CDN downloader, animation checks, retries, ZIP, downloads API
│   ├── popup.html               # Compact popup UI
│   ├── manager.html             # Full-tab manager UI
│   ├── ui.css / ui.js           # Shared UI controller
│   ├── lib/
│   │   ├── i18n.js              # English (default) & Russian translations
│   │   ├── zip.js               # Pure-JS Store ZIP builder (UTF-8, CRC-32)
│   │   └── discord-extractor.js # Flux Store / React Fiber / RestAPI / DOM extractor
│   └── icons/                   # PNG icons (16–128 px)
├── tools/
│   ├── generate_assets.py       # Icon generator (Python stdlib)
│   └── build_xpi.py             # Packages & validates discord-emoji-stealer.xpi
└── discord-emoji-stealer.xpi    # Ready-to-use packaged extension
```

---

## Privacy & Security

- Does **not** extract, store, log, or send Discord auth tokens, passwords, cookies, or messages.
- Asset downloads go directly to `cdn.discordapp.com` and `media.discordapp.net` with `credentials: "omit"`.
- ZIP archiving happens 100% locally in your browser.

## Rebuilding the `.xpi`

```bash
python tools/generate_assets.py
python tools/build_xpi.py
```

---

## Описание на русском

**Discord Emoji Stealer** — браузерное расширение (MV3) для **Zen Browser** и Firefox 128+, которое одним кликом вытягивает **все эмодзи, стикеры, аватарку (иконку) и баннер** сервера Discord, сохраняя анимации, оригинальное качество и метаданные.

### Основные возможности
- **Все эмодзи сервера без открытия панели эмодзи** — читает их напрямую из живых Flux-сторов Discord (обход React Fiber → `Flux.Store.getAll()` + внутренний `RestAPI`) без доступа к токену аккаунта. Можно выбрать любой сервер из списка или вставить **ID сервера** / ссылку `discord.com/channels/<ID>/...`.
- **Отдельный подраздел «Из канала (чат)»** — сканирует эмодзи и стикеры, отправленные в сообщения и реакции открытого канала (включая чужие серверы), с кнопкой **«+ Досканировать»** при прокрутке.
- **Аватарка и баннер сервера** — при включённом пункте **«Иконка и баннер»** сохраняет `server_icon.*` (до 1024 px, с сохранением анимации `a_`) и `server_banner.*` (до 4096 px для статики и `.gif` для анимированного баннера, если он есть у сервера).
- **Стикеры** — PNG, APNG (без `?size=`, чтобы анимация не сплющивалась), GIF и Lottie JSON.
- **Сохранение анимаций и автоопределение формата** — проверка магических байтов и флага анимации WebP (`VP8X`/`ANIM`), режимы `Auto` / `Original` / `WebP`, выбор размера.
- **Два режима сохранения** — один **ZIP-архив** (с папками `emojis/animated/`, `emojis/static/`, `stickers/`, `stickers/lottie/`, файлами `server_icon.*`, `server_banner.*` и `metadata.json` с ролями, ID и флагами) либо **отдельные файлы** в `Загрузки/discord-emojis/<Сервер>/`.
- **Два языка (`EN` / `RU`)** — по умолчанию включён английский, переключается кнопкой в шапке без потери состояния.
- **Полноэкранный менеджер (`↗`)**, предпросмотр с копированием URL и фоновая загрузка (закрытие попапа не прерывает скачивание).

### Установка
- **Быстро:** `about:debugging` → **Этот Zen Browser** → **Загрузить временное дополнение…** → выбери `extension/manifest.json` или `discord-emoji-stealer.xpi`.
- **Навсегда:** подпиши `discord-emoji-stealer.xpi` как *Unlisted (On your own)* на [addons.mozilla.org/developers](https://addons.mozilla.org/developers/) и перетащи подписанный файл в Zen Browser.
