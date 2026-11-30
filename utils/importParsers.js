// Reads product lists from Excel (.xlsx), CSV, Word (.docx) and PDF files into
// { columns: [...], rows: [{ [column]: value }], images: { [rowIndex]: [buffer info] } }.
//
//   Excel: first sheet with data (or the chosen one); the first non-empty row is the header.
//          Pictures placed on a row are returned per row (saved later as product photos).
//   CSV:   comma, semicolon or tab separated; quotes supported.
//   Word:  the first table (header row + one product per row; pictures in cells are kept),
//          or, without tables, blocks of "Label: value" lines separated by an empty line.
//   PDF:   a table rebuilt from the text positions (header row + one product per row),
//          or "Label: value" blocks like Word.
const MAX_ROWS = 5000;

const cleanText = (value) => String(value ?? "").replace(/ /g, " ").replace(/[ \t]+/g, " ").trim();

function uniqueColumns(headers) {
  const seen = new Map();
  return headers.map((raw, i) => {
    let name = cleanText(raw) || `Column ${i + 1}`;
    if (name.length > 80) name = name.slice(0, 80);
    const count = seen.get(name.toLowerCase()) || 0;
    seen.set(name.toLowerCase(), count + 1);
    return count ? `${name} (${count + 1})` : name;
  });
}

// [[header...], [cells...], ...] -> { columns, rows }
function fromMatrix(matrix) {
  const nonEmpty = matrix.filter((row) => row.some((cell) => cleanText(cell)));
  if (nonEmpty.length < 2) return { columns: [], rows: [] };
  const width = Math.max(...nonEmpty.map((row) => row.length));
  const columns = uniqueColumns(Array.from({ length: width }, (_, i) => nonEmpty[0][i]));
  const rows = nonEmpty.slice(1, MAX_ROWS + 1).map((row) => Object.fromEntries(columns.map((col, i) => [col, row[i] ?? ""])));
  return { columns, rows, truncated: nonEmpty.length - 1 > MAX_ROWS };
}

// ---------- CSV ----------

function parseCsv(text) {
  text = text.replace(/^﻿/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  const delimiter = [",", ";", "\t", "|"].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field); rows.push(row); row = []; field = "";
      if (rows.length > MAX_ROWS + 50) break;
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return fromMatrix(rows);
}

// ---------- Excel ----------

function cellValue(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text).join("");
    if (value.text !== undefined && value.hyperlink) return value.hyperlink.startsWith("mailto:") ? value.text : value.hyperlink;
    if (value.text !== undefined) return cellValue(value.text);
    if (value.result !== undefined) return cellValue(value.result);
    if (value.error) return "";
    return "";
  }
  return value;
}

async function parseExcel(buffer, { sheet } = {}) {
  const ExcelJS = require("exceljs");
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw Object.assign(new Error("This Excel file can't be read. Save it as .xlsx (Excel 2007 or newer) or CSV and try again."), { status: 400, expose: true });
  }
  const sheets = workbook.worksheets.map((ws) => ws.name);
  const ws = (sheet && workbook.getWorksheet(sheet)) || workbook.worksheets.find((w) => w.actualRowCount > 1) || workbook.worksheets[0];
  if (!ws) return { columns: [], rows: [], sheets };

  const matrix = [];
  const rowNumbers = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const values = [];
    for (let c = 1; c <= ws.columnCount; c += 1) values.push(cellValue(row.getCell(c).value));
    matrix.push(values);
    rowNumbers.push(rowNumber);
  });
  const result = fromMatrix(matrix);

  // Pictures anchored on a data row -> that product's photos (left to right)
  const images = {};
  const headerRow = rowNumbers[matrix.findIndex((r) => r.some((c) => cleanText(c)))];
  for (const img of ws.getImages()) {
    const media = workbook.getImage(Number(img.imageId));
    if (!media?.buffer) continue;
    const excelRow = Math.round(img.range.tl.nativeRow ?? img.range.tl.row) + 1; // 1-based like rowNumber
    const dataIndex = rowNumbers.filter((n) => n > headerRow).indexOf(excelRow);
    if (dataIndex < 0 || dataIndex >= result.rows.length) continue;
    (images[dataIndex] ||= []).push({ buffer: media.buffer, ext: media.extension, col: img.range.tl.nativeCol ?? 0 });
  }
  for (const list of Object.values(images)) list.sort((a, b) => a.col - b.col);
  return { ...result, images, sheets, sheet: ws.name };
}

// ---------- "Label: value" blocks (Word / PDF without tables) ----------

function parseLabelBlocks(text) {
  const blocks = text.replace(/\r/g, "").split(/\n\s*\n/);
  const rows = [];
  const columns = [];
  for (const block of blocks) {
    const row = {};
    let lastKey = null;
    for (const line of block.split("\n")) {
      const match = /^\s*([^:\n]{1,40}?)\s*[:：]\s*(.*)$/.exec(line);
      if (match && !/^https?$/i.test(match[1])) {
        lastKey = cleanText(match[1]);
        row[lastKey] = cleanText(match[2]);
        if (!columns.includes(lastKey)) columns.push(lastKey);
      } else if (lastKey && cleanText(line)) {
        row[lastKey] = `${row[lastKey]}\n${cleanText(line)}`.trim(); // continued value
      }
    }
    if (Object.keys(row).length >= 2) rows.push(row);
    if (rows.length >= MAX_ROWS) break;
  }
  return { columns, rows };
}

// ---------- Word ----------

const decodeEntities = (s) => s
  .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, "&");

async function parseWord(buffer) {
  const mammoth = require("mammoth");
  const pictures = [];
  let html;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer }, {
      convertImage: mammoth.images.imgElement(async (image) => {
        const data = await image.readAsBuffer();
        pictures.push({ buffer: data, ext: (image.contentType || "image/png").split("/")[1] });
        return { src: `trendjr-picture:${pictures.length - 1}` };
      }),
    }));
  } catch {
    throw Object.assign(new Error("This Word file can't be read. Save it as .docx and try again."), { status: 400, expose: true });
  }

  const tableMatch = /<table[\s\S]*?<\/table>/i.exec(html);
  if (tableMatch) {
    const matrix = [];
    const rowPictures = [];
    for (const tr of tableMatch[0].match(/<tr[\s\S]*?<\/tr>/gi) || []) {
      const cells = [];
      const pics = [];
      for (const td of tr.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) || []) {
        for (const m of td.matchAll(/trendjr-picture:(\d+)/g)) pics.push(Number(m[1]));
        const text = decodeEntities(td.replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]+>/g, ""));
        cells.push(text.split("\n").map(cleanText).filter(Boolean).join("\n"));
      }
      matrix.push(cells);
      rowPictures.push(pics);
    }
    const firstData = matrix.findIndex((r) => r.some((c) => cleanText(c)));
    const result = fromMatrix(matrix);
    const images = {};
    rowPictures.slice(firstData + 1).forEach((pics, i) => {
      if (pics.length && i < result.rows.length) images[i] = pics.map((n) => pictures[n]).filter(Boolean);
    });
    return { ...result, images };
  }
  const { value: text } = await mammoth.extractRawText({ buffer });
  return parseLabelBlocks(text);
}

// ---------- PDF ----------

async function pdfLines(buffer) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useSystemFonts: true, verbosity: 0 }).promise;
  } catch {
    throw Object.assign(new Error("This PDF can't be read (it may be damaged or password-protected)."), { status: 400, expose: true });
  }
  const lines = [];
  for (let p = 1; p <= Math.min(doc.numPages, 200); p += 1) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const items = content.items
      .filter((it) => typeof it.str === "string" && it.str.trim())
      .map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, size: Math.abs(it.transform[0]) || 10 }));
    // Group into lines (same baseline), top to bottom
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const pageLines = [];
    for (const item of items) {
      const line = pageLines.find((l) => Math.abs(l.y - item.y) <= Math.max(2, item.size * 0.3));
      if (line) line.items.push(item);
      else pageLines.push({ y: item.y, items: [item], page: p });
    }
    for (const line of pageLines) {
      line.items.sort((a, b) => a.x - b.x);
      // Merge runs that sit close together into one cell
      const segments = [];
      for (const it of line.items) {
        const last = segments[segments.length - 1];
        if (last && it.x - (last.x + last.w) < it.size * 0.8) {
          last.text += (it.x - (last.x + last.w) > it.size * 0.15 ? " " : "") + it.str;
          last.w = it.x + it.w - last.x;
        } else segments.push({ text: it.str, x: it.x, w: it.w });
      }
      line.segments = segments.map((s) => ({ ...s, text: cleanText(s.text) })).filter((s) => s.text);
      lines.push(line);
    }
  }
  await doc.destroy();
  return lines;
}

function overlap(a, b) {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
}

async function parsePdf(buffer) {
  const lines = await pdfLines(buffer);
  // Header: the first line with 2+ cells followed by a line with 2+ cells
  const headerIndex = lines.findIndex((line, i) => line.segments.length >= 2 && lines[i + 1]?.segments.length >= 2);
  if (headerIndex >= 0) {
    const header = lines[headerIndex].segments;
    const headerKey = header.map((s) => s.text.toLowerCase()).join("|");
    const matrix = [header.map((s) => s.text)];
    for (const line of lines.slice(headerIndex + 1)) {
      if (!line.segments.length) continue;
      if (line.segments.map((s) => s.text.toLowerCase()).join("|") === headerKey) continue; // header repeated on a new page
      if (/^(--\s*)?\d+\s*(of|\/)\s*\d+(\s*--)?$/i.test(line.segments.map((s) => s.text).join(" "))) continue; // page numbers
      const cells = Array(header.length).fill("");
      for (const seg of line.segments) {
        let best = -1;
        let bestScore = 0;
        header.forEach((h, i) => {
          const score = overlap(seg, h);
          if (score > bestScore) { bestScore = score; best = i; }
        });
        if (best < 0) {
          // No overlap: the nearest column by center
          const center = seg.x + seg.w / 2;
          best = header.reduce((bi, h, i) => (Math.abs(h.x + h.w / 2 - center) < Math.abs(header[bi].x + header[bi].w / 2 - center) ? i : bi), 0);
        }
        cells[best] = cells[best] ? `${cells[best]} ${seg.text}` : seg.text;
      }
      const filled = cells.filter(Boolean).length;
      // A wrapped cell: a short line without the first column continues the row above
      if (matrix.length > 1 && !cells[0] && filled <= Math.ceil(header.length / 2)) {
        const prev = matrix[matrix.length - 1];
        cells.forEach((text, i) => { if (text) prev[i] = prev[i] ? `${prev[i]} ${text}` : text; });
        continue;
      }
      if (filled >= Math.min(2, header.length)) matrix.push(cells);
    }
    const result = fromMatrix(matrix);
    if (result.rows.length) return result;
  }
  const text = lines.map((line) => line.segments.map((s) => s.text).join(" ")).join("\n");
  // Lines -> text with empty lines where there are big vertical gaps
  return parseLabelBlocks(text);
}

// ---------- entry ----------

const FORMATS = {
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel": "xlsx", // many browsers send this for .xlsx too
  "text/csv": "csv",
  "application/csv": "csv",
  "text/plain": "csv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/pdf": "pdf",
};

function detectFormat(buffer, type, filename = "") {
  const ext = (filename.split(".").pop() || "").toLowerCase();
  if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) {
    // ZIP container: .xlsx or .docx
    const head = buffer.subarray(0, Math.min(buffer.length, 4000)).toString("latin1");
    if (ext === "docx" || head.includes("word/")) return "docx";
    return "xlsx";
  }
  if (buffer[0] === 0xd0 && buffer[1] === 0xcf) return "legacy"; // old .xls / .doc
  if (ext === "csv" || ext === "txt" || FORMATS[type] === "csv") return "csv";
  return null;
}

async function parseFile(buffer, { type, filename, sheet } = {}) {
  const format = detectFormat(buffer, type, filename);
  if (format === "legacy") {
    throw Object.assign(new Error("Old .xls / .doc files aren't supported. In Excel or Word use \"Save as\" .xlsx / .docx (or CSV) and upload that."), { status: 415, expose: true });
  }
  if (!format) throw Object.assign(new Error("Upload an Excel (.xlsx), CSV, Word (.docx) or PDF file"), { status: 415, expose: true });
  let result;
  if (format === "xlsx") result = await parseExcel(buffer, { sheet });
  else if (format === "docx") result = await parseWord(buffer);
  else if (format === "pdf") result = await parsePdf(buffer);
  else result = parseCsv(buffer.toString("utf8"));
  return { format, images: {}, ...result };
}

module.exports = { parseFile, parseCsv, parseLabelBlocks, FORMATS, MAX_ROWS };
