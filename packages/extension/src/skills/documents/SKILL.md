---
name: documents
description: "Read when a task reads, converts or creates documents: Word, Excel, PowerPoint, PDF, OpenDocument, RTF, EPUB, HTML reports."
---

# Documents

Two tools do it all: `harness-python` (Python with the office and PDF libraries; plain `python3`
does not have them) and `pandoc`. Write a script into the session workspace and run it with
`harness-python script.py`: one script reads, computes and writes, the data stays data.

| Task | With |
|---|---|
| Read or create docx | `docx` (python-docx) |
| Read or create xlsx (formulas, formats, Excel's charts) | `openpyxl` |
| Read or create pptx | `pptx` (python-pptx) |
| PDF: text and tables | `pdfplumber` |
| PDF: merge, split, rotate, forms, passwords | `pypdf` |
| A PDF page as an image (check a report, read a scan) | `pdfplumber`: `page.to_image(resolution=110).save("p1.png")`, then `read` the PNG |
| A PDF report | HTML and CSS printed by `weasyprint`; from Markdown: `pandoc in.md --pdf-engine=weasyprint -o out.pdf` |
| Convert docx, odt, rtf, epub, html ↔ Markdown; Markdown → docx, pptx | `pandoc` |

## Reading

```python
import docx, openpyxl, pdfplumber
doc = docx.Document("in.docx")
paragraphs = [p.text for p in doc.paragraphs]
tables = [[[cell.text for cell in row.cells] for row in table.rows] for table in doc.tables]
book = openpyxl.load_workbook("in.xlsx", data_only=True)   # values; data_only=False: the formulas
rows = list(book.active.iter_rows(values_only=True))
with pdfplumber.open("in.pdf") as pdf:
    text = pdf.pages[0].extract_text()
    page_tables = pdf.pages[0].extract_tables()
```

`pandoc in.docx -t gfm` gives a document as Markdown to read whole. A scanned PDF has no text:
render its pages to images and read them.

## Creating

```python
import docx, openpyxl
from pptx import Presentation
d = docx.Document(); d.add_heading("Report", 1); d.add_paragraph("Text.")
t = d.add_table(rows=1, cols=2); t.rows[0].cells[0].text = "Metric"; d.save("out.docx")
wb = openpyxl.Workbook(); ws = wb.active; ws.append(["A", 1]); ws["B2"] = "=B1*2"; wb.save("out.xlsx")
deck = Presentation(); slide = deck.slides.add_slide(deck.slide_layouts[1])
slide.shapes.title.text = "Title"; deck.save("out.pptx")
```

A PDF report is HTML: `@page { size: A4; margin: 2cm }`, tables, charts as inline SVG.

```python
import weasyprint
weasyprint.HTML(string=html, base_url=".").write_pdf("report.pdf")
```

Fonts: Liberation Serif, Sans and Mono (the metrics of Times New Roman, Arial and Courier New) and
DejaVu; Latin and Cyrillic. Name them in CSS; there are no others, so a PDF looks the same on every
machine.

## Checking

What you made is checked before it is reported: a PDF's pages rendered to images and looked at
(`read`), a docx, xlsx or pptx read back with the same library.

## What is not here

When `soffice` is on PATH (the operator added LibreOffice), it converts office documents to PDF as
they look and reads the old `.doc`, `.xls`, `.ppt`: `soffice --headless --convert-to pdf in.docx`.
Without it, these are out of reach, and so are OCR of many pages, data analysis libraries (pandas,
matplotlib) and fonts beyond Latin and Cyrillic: say so to the operator and name what would be
needed, rather than working around it.
