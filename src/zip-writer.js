/**
 * Pure JavaScript zero-dependency ZIP archive writer (PKZIP STORE method + IEEE CRC-32 + UTF-8).
 * Works in both Browser (<script>) and Node.js (CommonJS / ESM).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.BasZipWriter = factory();
  }
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var i = 0; i < 256; i++) {
      var c = i;
      for (var k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    var crc = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function encodeUtf8(str) {
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(str);
    }
    // Fallback for legacy environments
    var escaped = unescape(encodeURIComponent(str));
    var out = new Uint8Array(escaped.length);
    for (var i = 0; i < escaped.length; i++) {
      out[i] = escaped.charCodeAt(i);
    }
    return out;
  }

  function getDosDateTime(date) {
    var d = date || new Date();
    var year = Math.max(1980, d.getFullYear());
    var dosTime =
      ((d.getHours() & 0x1f) << 11) |
      ((d.getMinutes() & 0x3f) << 5) |
      ((d.getSeconds() >> 1) & 0x1f);
    var dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((d.getMonth() + 1) & 0x0f) << 5) |
      (d.getDate() & 0x1f);
    return { time: dosTime, date: dosDate };
  }

  /**
   * Pack an array of `{ name: string, content: string | Uint8Array }` into a standard `.zip` Uint8Array.
   */
  function createZipUint8Array(entries, nowDate) {
    var dos = getDosDateTime(nowDate);
    var prepared = [];
    var totalLocalSize = 0;
    var totalCentralSize = 0;

    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var nameBytes = encodeUtf8(String(entry.name || "file_" + i + ".txt"));
      var dataBytes =
        entry.content instanceof Uint8Array
          ? entry.content
          : encodeUtf8(String(entry.content == null ? "" : entry.content));
      var crc = crc32(dataBytes);

      prepared.push({
        nameBytes: nameBytes,
        dataBytes: dataBytes,
        crc: crc,
        localOffset: totalLocalSize,
      });

      totalLocalSize += 30 + nameBytes.length + dataBytes.length;
      totalCentralSize += 46 + nameBytes.length;
    }

    var totalSize = totalLocalSize + totalCentralSize + 22;
    var out = new Uint8Array(totalSize);
    var view = new DataView(out.buffer);
    var pos = 0;

    // 1. Local file headers + file data
    for (var j = 0; j < prepared.length; j++) {
      var item = prepared[j];
      var nLen = item.nameBytes.length;
      var dLen = item.dataBytes.length;

      view.setUint32(pos, 0x04034b50, true); // Local file header signature
      view.setUint16(pos + 4, 20, true); // Version needed to extract (2.0)
      view.setUint16(pos + 6, 0x0800, true); // UTF-8 filename flag
      view.setUint16(pos + 8, 0, true); // Compression method: 0 (STORE)
      view.setUint16(pos + 10, dos.time, true);
      view.setUint16(pos + 12, dos.date, true);
      view.setUint32(pos + 14, item.crc, true);
      view.setUint32(pos + 18, dLen, true); // Compressed size
      view.setUint32(pos + 22, dLen, true); // Uncompressed size
      view.setUint16(pos + 26, nLen, true);
      view.setUint16(pos + 28, 0, true); // Extra field length
      pos += 30;

      out.set(item.nameBytes, pos);
      pos += nLen;
      out.set(item.dataBytes, pos);
      pos += dLen;
    }

    // 2. Central directory file headers
    var centralStart = pos;
    for (var c = 0; c < prepared.length; c++) {
      var cItem = prepared[c];
      var cnLen = cItem.nameBytes.length;
      var cdLen = cItem.dataBytes.length;

      view.setUint32(pos, 0x02014b50, true); // Central file header signature
      view.setUint16(pos + 4, 20, true); // Version made by
      view.setUint16(pos + 6, 20, true); // Version needed to extract
      view.setUint16(pos + 8, 0x0800, true); // UTF-8 flag
      view.setUint16(pos + 10, 0, true); // Compression method: STORE
      view.setUint16(pos + 12, dos.time, true);
      view.setUint16(pos + 14, dos.date, true);
      view.setUint32(pos + 16, cItem.crc, true);
      view.setUint32(pos + 20, cdLen, true);
      view.setUint32(pos + 24, cdLen, true);
      view.setUint16(pos + 28, cnLen, true);
      view.setUint16(pos + 30, 0, true); // Extra field length
      view.setUint16(pos + 32, 0, true); // File comment length
      view.setUint16(pos + 34, 0, true); // Disk number start
      view.setUint16(pos + 36, 0, true); // Internal file attributes
      view.setUint32(pos + 38, 0, true); // External file attributes
      view.setUint32(pos + 42, cItem.localOffset, true);
      pos += 46;

      out.set(cItem.nameBytes, pos);
      pos += cnLen;
    }

    // 3. End of central directory record
    view.setUint32(pos, 0x06054b50, true); // EOCD signature
    view.setUint16(pos + 4, 0, true); // Number of this disk
    view.setUint16(pos + 6, 0, true); // Disk where central directory starts
    view.setUint16(pos + 8, prepared.length, true); // Entries on this disk
    view.setUint16(pos + 10, prepared.length, true); // Total entries
    view.setUint32(pos + 12, totalCentralSize, true); // Size of central directory
    view.setUint32(pos + 16, centralStart, true); // Offset of central directory
    view.setUint16(pos + 20, 0, true); // Comment length

    return out;
  }

  function createZipBlob(entries, nowDate) {
    var bytes = createZipUint8Array(entries, nowDate);
    return new Blob([bytes], { type: "application/zip" });
  }

  return {
    crc32: crc32,
    createZipUint8Array: createZipUint8Array,
    createZipBlob: createZipBlob,
  };
});
