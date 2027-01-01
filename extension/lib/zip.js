/* Pure-JS Store-only ZIP builder (UTF-8 filenames, CRC-32, zero dependencies). */
(function (root) {
  "use strict";

  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function dosDateTime(date) {
    const d = date instanceof Date ? date : new Date();
    const year = Math.max(1980, d.getFullYear());
    const dosTime = ((d.getHours() & 0x1f) << 11) |
                    ((d.getMinutes() & 0x3f) << 5) |
                    ((Math.floor(d.getSeconds() / 2)) & 0x1f);
    const dosDate = (((year - 1980) & 0x7f) << 9) |
                    (((d.getMonth() + 1) & 0x0f) << 5) |
                    (d.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  const encoder = new TextEncoder();

  class ZipBuilder {
    constructor() {
      this.entries = [];
    }

    addFile(name, data, date) {
      const normalized = String(name).replace(/\\/g, "/").replace(/^\/+/, "");
      const nameBytes = encoder.encode(normalized);
      let bytes;
      if (data instanceof Uint8Array) {
        bytes = data;
      } else if (data instanceof ArrayBuffer) {
        bytes = new Uint8Array(data);
      } else if (typeof data === "string") {
        bytes = encoder.encode(data);
      } else {
        throw new TypeError("Unsupported ZIP entry data type for " + normalized);
      }
      const { dosTime, dosDate } = dosDateTime(date);
      this.entries.push({
        name: normalized,
        nameBytes,
        bytes,
        crc: crc32(bytes),
        dosTime,
        dosDate,
      });
    }

    buildBlob() {
      const parts = [];
      const centralHeaders = [];
      let offset = 0;
      const UTF8_FLAG = 0x0800;

      for (const entry of this.entries) {
        const size = entry.bytes.length;
        const nameLen = entry.nameBytes.length;

        // Local file header (30 bytes + filename)
        const local = new Uint8Array(30 + nameLen);
        const lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true); // signature
        lv.setUint16(4, 20, true);         // version needed (2.0)
        lv.setUint16(6, UTF8_FLAG, true);  // flags (UTF-8)
        lv.setUint16(8, 0, true);          // method: 0 (store)
        lv.setUint16(10, entry.dosTime, true);
        lv.setUint16(12, entry.dosDate, true);
        lv.setUint32(14, entry.crc, true);
        lv.setUint32(18, size, true);      // compressed size
        lv.setUint32(22, size, true);      // uncompressed size
        lv.setUint16(26, nameLen, true);
        lv.setUint16(28, 0, true);         // extra len
        local.set(entry.nameBytes, 30);

        parts.push(local);
        parts.push(entry.bytes);

        // Central directory file header (46 bytes + filename)
        const central = new Uint8Array(46 + nameLen);
        const cv = new DataView(central.buffer);
        cv.setUint32(0, 0x02014b50, true); // signature
        cv.setUint16(4, 20, true);         // version made by
        cv.setUint16(6, 20, true);         // version needed
        cv.setUint16(8, UTF8_FLAG, true);  // flags (UTF-8)
        cv.setUint16(10, 0, true);         // method: 0 (store)
        cv.setUint16(12, entry.dosTime, true);
        cv.setUint16(14, entry.dosDate, true);
        cv.setUint32(16, entry.crc, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, nameLen, true);
        cv.setUint16(30, 0, true);         // extra len
        cv.setUint16(32, 0, true);         // comment len
        cv.setUint16(34, 0, true);         // disk start
        cv.setUint16(36, 0, true);         // internal attrs
        cv.setUint32(38, 0, true);         // external attrs
        cv.setUint32(42, offset, true);    // local header offset
        central.set(entry.nameBytes, 46);
        centralHeaders.push(central);

        offset += local.length + size;
      }

      const centralOffset = offset;
      let centralSize = 0;
      for (const ch of centralHeaders) {
        parts.push(ch);
        centralSize += ch.length;
      }

      // End of central directory record (22 bytes)
      const eocd = new Uint8Array(22);
      const ev = new DataView(eocd.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(4, 0, true);
      ev.setUint16(6, 0, true);
      ev.setUint16(8, this.entries.length, true);
      ev.setUint16(10, this.entries.length, true);
      ev.setUint32(12, centralSize, true);
      ev.setUint32(16, centralOffset, true);
      ev.setUint16(20, 0, true);
      parts.push(eocd);

      return new Blob(parts, { type: "application/zip" });
    }
  }

  root.ZipBuilder = ZipBuilder;
})(typeof globalThis !== "undefined" ? globalThis : this);
