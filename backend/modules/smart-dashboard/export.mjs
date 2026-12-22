import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import yazl from "yazl";

const root = "http://schemas.openxmlformats.org";
const spreadsheet = root + "/spreadsheetml/2006/main";
const office = root + "/officeDocument/2006/relationships";
const packages = root + "/package/2006/relationships";
const xmlHeader = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function xml(value) {
  return String(value)
    .replace(/_x[0-9a-f]{4}_/gi, (text) => "_x005F_" + text.slice(1))
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,
      (character) => "_x" + character.charCodeAt(0).toString(16).padStart(4, "0") + "_")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\r", "&#13;");
}

function columnName(index) {
  let letters = "";
  for (let number = index + 1; number; number = Math.floor((number - 1) / 26)) {
    letters = String.fromCharCode(65 + (number - 1) % 26) + letters;
  }
  return letters;
}

export async function streamWorksheet(res, columns, records) {
  const zip = new yazl.ZipFile();
  const add = (name, body) => zip.addBuffer(Buffer.from(xmlHeader + body), name);
  add("[Content_Types].xml", '<Types xmlns="' + root + '/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  add("_rels/.rels", '<Relationships xmlns="' + packages + '"><Relationship Id="rId1" Type="' + office +
    '/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  add("xl/workbook.xml", '<workbook xmlns="' + spreadsheet + '" xmlns:r="' + office +
    '"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>');
  add("xl/_rels/workbook.xml.rels", '<Relationships xmlns="' + packages + '"><Relationship Id="rId1" Type="' + office +
    '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
  const letters = columns.map((_column, index) => columnName(index));

  function rowXml(number, values) {
    const cells = values.map((value, index) => {
      if (value == null) return "";
      const ref = '<c r="' + letters[index] + number + '"';
      if (typeof value === "number") return ref + '><v>' + value + '</v></c>';
      if (typeof value === "boolean") return ref + ' t="b"><v>' + Number(value) + '</v></c>';
      return ref + ' t="inlineStr"><is><t xml:space="preserve">' + xml(value) + '</t></is></c>';
    });
    return '<row r="' + number + '">' + cells.join("") + '</row>';
  }

  const worksheet = Readable.from((async function* () {
    yield xmlHeader + '<worksheet xmlns="' + spreadsheet + '"><sheetData>' + rowXml(1, columns.map((c) => c.label));
    let number = 1;
    for await (const row of records) yield rowXml(++number, columns.map((c) => row.values[c.key]));
    yield '</sheetData></worksheet>';
  })(), { objectMode: false });
  worksheet.on("error", (error) => zip.outputStream.destroy(error));
  zip.on("error", (error) => zip.outputStream.destroy(error));
  zip.addReadStream(worksheet, "xl/worksheets/sheet1.xml");
  zip.end();
  try {
    await pipeline(zip.outputStream, res);
  } finally {
    worksheet.destroy();
  }
}
