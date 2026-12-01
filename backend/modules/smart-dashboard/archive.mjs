import yauzl from "yauzl";
import yazl from "yazl";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { unlink } from "node:fs/promises";

// ExcelJS requires metadata before worksheets. ZIP ordering is otherwise arbitrary.
// Repack streams to disk, keeping only the bounded central directory in memory.
export async function orderArchive(path) {
  const output = `${path}.ordered.xlsx`;
  const source = await new Promise((resolve, reject) =>
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (err, zip) =>
      err ? reject(err) : resolve(zip),
    ),
  );
  try {
    const entries = await new Promise((resolve, reject) => {
      const list = [];
      source.on("error", reject);
      source.on("entry", (entry) => {
        if (!entry.fileName.endsWith("/")) list.push(entry);
        source.readEntry();
      });
      source.on("end", () => resolve(list));
      source.readEntry();
    });
    const metadata = [
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/sharedStrings.xml",
    ];
    const rank = (entry) => {
      const i = metadata.indexOf(entry.fileName);
      return i < 0 ? 10 : i;
    };
    entries.sort((a, b) => rank(a) - rank(b));
    const target = new yazl.ZipFile();
    const done = pipeline(target.outputStream, createWriteStream(output));
    target.on("error", (error) => target.outputStream.destroy(error));
    for (const entry of entries)
      target.addReadStreamLazy(
        entry.fileName,
        { compress: true, size: entry.uncompressedSize },
        (cb) => source.openReadStream(entry, cb),
      );
    target.end();
    await done;
    return output;
  } catch (error) {
    await unlink(output).catch(() => {});
    throw error;
  } finally {
    source.close();
  }
}
