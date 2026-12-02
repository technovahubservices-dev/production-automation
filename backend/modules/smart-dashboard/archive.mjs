import ExcelJS from "exceljs";
import yauzl from "yauzl";
import { Transform } from "node:stream";
import { config, MiB } from "./config.mjs";
import { openScratch } from "./scratch.mjs";

const metadata = [
  ["xl/workbook.xml", "_parseWorkbook"],
  ["xl/_rels/workbook.xml.rels", "_parseRels"],
  ["xl/styles.xml", "_parseStyles"],
  ["xl/sharedStrings.xml", "_parseSharedStrings"],
];
const worksheetName = /^xl\/worksheets\/sheet(\d+)\.xml$/;

function openArchive(path) {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (error, zip) => {
      if (error) reject(Error("Invalid XLSX ZIP container."));
      else resolve(zip);
    });
  });
}

function readEntries(zip) {
  return new Promise((resolve, reject) => {
    const entries = new Map();
    let count = 0;
    let size = 0;
    zip.once("error", () => reject(Error("Invalid XLSX archive.")));
    zip.on("entry", (entry) => {
      count++;
      size += entry.uncompressedSize;
      if (size > config.expandedMB * 1024 * 1024 || count > 10000) {
        return reject(Error("Workbook exceeds expanded archive limits."));
      }
      if (/vbaProject|externalLinks|embeddings/i.test(entry.fileName) || entry.generalPurposeBitFlag & 1) {
        return reject(Error("Encrypted files, macros, embedded objects and external links are unsupported."));
      }
      if (metadata.some(([name]) => name === entry.fileName) || worksheetName.test(entry.fileName)) {
        if (entries.has(entry.fileName)) return reject(Error("Workbook contains duplicate archive entries."));
        if (entry.fileName !== "xl/sharedStrings.xml" && !worksheetName.test(entry.fileName) && entry.uncompressedSize > 8 * MiB) {
          return reject(Error("Workbook metadata exceeds 8 MiB."));
        }
        entries.set(entry.fileName, entry);
      }
      zip.readEntry();
    });
    zip.once("end", () => {
      if (!entries.has("xl/workbook.xml")) reject(Error("Not an XLSX workbook."));
      else resolve(entries);
    });
    zip.readEntry();
  });
}

function openEntry(zip, entry) {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => error ? reject(error) : resolve(stream));
  });
}

function trackEntry(stream, stats) {
  // Standard worksheet XML has bounded cell values and tags. Catch oversized tokens
  // before ExcelJS's SAX parser accumulates an entire value in memory.
  let textLength = 0;
  let markupLength = 0;
  const tracker = new Transform({
    transform(chunk, _encoding, callback) {
      for (let index = 0; index < chunk.length; index++) {
        const byte = chunk[index];
        textLength = byte === 60 ? 0 : textLength + 1;
        markupLength = byte === 62 ? 0 : markupLength + 1;
        if (textLength > 512 * 1024 || markupLength > 512 * 1024) {
          return callback(Error("The workbook contains an oversized XML value."));
        }
      }
      stats.bytes += chunk.length;
      callback(null, chunk);
    },
  });
  stream.once("error", (error) => tracker.destroy(error));
  tracker.once("close", () => stream.destroy());
  return stream.pipe(tracker);
}

export async function* readWorksheets(path, { scratchPath = ":memory:", onArchive = async () => {} } = {}) {
  const zip = await openArchive(path);
  let strings;
  try {
    const entries = await readEntries(zip);
    const stats = {
      bytes: 0,
      totalBytes: [...entries.values()].reduce((total, entry) => total + entry.uncompressedSize, 0),
    };
    const sheetCount = [...entries.keys()].filter((name) => worksheetName.test(name)).length;
    if (sheetCount > config.maxSheets) throw Error("Worksheet limit exceeded (" + config.maxSheets + ").");
    await onArchive({ ...stats, sheetCount, phase: "reading" });
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(undefined, {
      worksheets: "emit", sharedStrings: "emit", styles: "cache", hyperlinks: "ignore",
    });

    // The pinned ExcelJS reader exposes metadata and worksheet parsers. Opening
    // entries serially makes row writes safe under backpressure.
    for (const [name, parse] of metadata) {
      const entry = entries.get(name);
      if (!entry) continue;
      const stream = trackEntry(await openEntry(zip, entry), stats);
      try {
        if (name === "xl/sharedStrings.xml") {
          strings = openScratch(scratchPath);
          strings.exec("CREATE TABLE strings (id INTEGER PRIMARY KEY, value TEXT)");
          const insert = strings.prepare("INSERT INTO strings VALUES (?, ?)");
          strings.exec("BEGIN");
          let reportedBytes = stats.bytes;
          for await (const { index, text } of reader._parseSharedStrings(stream)) {
            const value = typeof text === "object" && text?.richText ?
              text.richText.map((part) => part.text || "").join("") : text;
            if (value?.length > 32767) throw Error("A cell exceeds Excel's 32,767-character limit.");
            insert.run(index, value);
            if (index % 4096 === 4095) strings.exec("COMMIT; BEGIN");
            if (stats.bytes - reportedBytes >= 2 * MiB) {
              reportedBytes = stats.bytes;
              await onArchive({ ...stats, sheetCount, phase: "reading" });
            }
          }
          strings.exec("COMMIT");
          const get = strings.prepare("SELECT value FROM strings WHERE id = ?");
          const cache = new Map();
          let cacheBytes = 0;
          reader.sharedStrings = new Proxy(Object.create(null), {
            get(_target, key) {
              if (typeof key !== "string" || !/^\d+$/.test(key)) return undefined;
              const index = Number(key);
              let value = cache.get(index);
              if (cache.has(index)) {
                cache.delete(index);
                cache.set(index, value);
                return value;
              }
              const record = get.get(index);
              if (!record) throw Error("A cell references a missing shared string.");
              value = record.value;
              const bytes = (value?.length || 0) * 2 + 64;
              cache.set(index, value);
              cacheBytes += bytes;
              while (cacheBytes > MiB) {
                const oldest = cache.keys().next().value;
                cacheBytes -= (cache.get(oldest)?.length || 0) * 2 + 64;
                cache.delete(oldest);
              }
              return value;
            },
          });
        } else {
          await reader[parse](stream);
        }
      } finally {
        stream.destroy();
      }
    }

    for (const [name, entry] of entries) {
      const match = worksheetName.exec(name);
      if (!match) continue;
      const stream = trackEntry(await openEntry(zip, entry), stats);
      try {
        const [{ value: worksheet }] = reader._parseWorksheet(stream, match[1]);
        yield { worksheet, date1904: reader.properties?.model?.date1904 === true, stats, sheetCount };
      } finally {
        stream.destroy();
      }
    }
  } finally {
    strings?.close();
    zip.close();
  }
}
