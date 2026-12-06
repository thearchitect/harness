// The documents tools of a built bundle (HARNESS_BUNDLE; skipped without it), on the agent's PATH
// as the manifest names it: harness-python makes docx, xlsx and pptx and reads them back; pandoc
// turns a docx into Markdown and Markdown into a docx and back; an HTML report with Cyrillic, a
// table and an SVG chart prints to PDF in the bundle's fonts and its text and table read back;
// pandoc prints Markdown to PDF; pypdf merges; a page renders to an image.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

describe("the documents tools", { skip, timeout: 300_000 }, () => {
  const manifest = skip === false ? (JSON.parse(readFileSync(join(bundle ?? "", "share/harness/manifest.json"), "utf8")) as { bundled: Record<string, { mode: string; path?: string }> }) : undefined;
  const dir = mkdtempSync(join(tmpdir(), "documents-test-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  // the agent's PATH: the documents tools at its end, as the launcher puts them
  const env = { ...process.env, PATH: `${process.env.PATH ?? ""}:${manifest?.bundled.documents?.path ?? ""}` };
  const python = async (script: string): Promise<string> => {
    const file = join(dir, `script-${Math.random().toString(36).slice(2)}.py`);
    writeFileSync(file, script);
    return (await run("harness-python", [file], { cwd: dir, env })).stdout;
  };
  const pandoc = async (...args: string[]): Promise<string> => (await run("pandoc", args, { cwd: dir, env })).stdout;

  test("installed for the agent", () => {
    assert.notEqual(manifest?.bundled.documents?.mode, "none");
    assert.ok((manifest?.bundled.documents?.path ?? "") !== "");
  });

  test("docx, xlsx and pptx are made and read back", async () => {
    const out = await python(`
import docx, openpyxl
from pptx import Presentation
d = docx.Document(); d.add_heading("Договор", 1); d.add_paragraph("Стороны договорились.")
t = d.add_table(rows=2, cols=2)
for (r, c), text in {(0, 0): "Пункт", (0, 1): "Срок", (1, 0): "Поставка", (1, 1): "30 дней"}.items():
    t.cell(r, c).text = text
d.save("contract.docx")
wb = openpyxl.Workbook(); ws = wb.active; ws["A1"] = 2; ws["A2"] = "=A1*21"; ws["A1"].number_format = "0.00"; wb.save("book.xlsx")
deck = Presentation(); slide = deck.slides.add_slide(deck.slide_layouts[1]); slide.shapes.title.text = "Итоги"; deck.save("deck.pptx")
back = docx.Document("contract.docx")
print([p.text for p in back.paragraphs][:2], [[c.text for c in row.cells] for row in back.tables[0].rows])
book = openpyxl.load_workbook("book.xlsx"); print(book.active["A2"].value, book.active["A1"].number_format)
print(Presentation("deck.pptx").slides[0].shapes.title.text)
`);
    assert.match(out, /\['Договор', 'Стороны договорились\.'\] \[\['Пункт', 'Срок'\], \['Поставка', '30 дней'\]\]/);
    assert.match(out, /=A1\*21 0\.00/);
    assert.match(out, /Итоги/);
  });

  test("pandoc: a docx as Markdown; Markdown to a docx and back", async () => {
    const markdown = await pandoc("contract.docx", "-t", "gfm");
    assert.match(markdown, /# Договор/);
    assert.match(markdown, /\| Поставка +\| 30 дней +\|/);
    writeFileSync(join(dir, "note.md"), "# Заметка\n\n- пункт один\n- пункт два\n");
    await pandoc("note.md", "-o", "note.docx");
    assert.equal(await pandoc("note.docx", "-t", "gfm"), "# Заметка\n\n- пункт один\n- пункт два\n");
  });

  test("an HTML report prints to PDF in the bundle's fonts; its text and table read back; a page renders", async () => {
    const out = await python(`
import weasyprint, pdfplumber
html = """<html><head><style>@page { size: A4; margin: 2cm } body { font-family: 'Liberation Serif' }
td, th { border: 1px solid #888; padding: 4px }</style></head><body>
<h1>Отчёт за квартал</h1><table><tr><th>Показатель</th><th>Значение</th></tr><tr><td>Выручка</td><td>1 200</td></tr></table>
<svg width="200" height="40"><rect x="0" y="10" width="150" height="20" fill="#4a7"/></svg></body></html>"""
weasyprint.HTML(string=html).write_pdf("report.pdf")
page = pdfplumber.open("report.pdf").pages[0]
print(page.extract_text().splitlines()[0]); print(page.extract_tables()); print(sorted({c["fontname"] for c in page.chars}))
page.to_image(resolution=60).save("report.png")
`);
    assert.match(out, /^Отчёт за квартал$/m);
    assert.match(out, /\[\[\['Показатель', 'Значение'\], \['Выручка', '1 200'\]\]\]/);
    assert.match(out, /Liberation-Serif/, "the bundle's font, embedded");
    assert.ok(statSync(join(dir, "report.png")).size > 0);
  });

  test("pandoc prints Markdown to PDF; pypdf merges", async () => {
    writeFileSync(join(dir, "summary.md"), "# Сводка\n\nТекст.\n");
    await pandoc("summary.md", "--pdf-engine=weasyprint", "-o", "summary.pdf");
    const out = await python(`
import pdfplumber, pypdf
print(pdfplumber.open("summary.pdf").pages[0].extract_text().splitlines()[0])
w = pypdf.PdfWriter()
for name in ["report.pdf", "summary.pdf"]:
    w.append(name)
w.write("merged.pdf"); print(len(pypdf.PdfReader("merged.pdf").pages))
`);
    assert.match(out, /^Сводка$/m);
    assert.match(out, /^2$/m);
  });
});
