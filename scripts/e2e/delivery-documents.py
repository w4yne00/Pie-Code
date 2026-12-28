"""Small, distinguishable Office and PDF deliveries, using only Python's standard library."""
from pathlib import Path
from sys import argv
from zipfile import ZipFile, ZIP_DEFLATED


def office(filename, kind, part, content, extras=None):
    relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    package = "http://schemas.openxmlformats.org/package/2006"
    mime = "application/vnd.openxmlformats-officedocument."
    with ZipFile(filename, "w", ZIP_DEFLATED) as archive:
        sheet = ('<Override PartName="/xl/worksheets/sheet1.xml" '
                 f'ContentType="{mime}spreadsheetml.worksheet+xml"/>') if extras else ""
        archive.writestr("[Content_Types].xml",
                         f'<Types xmlns="{package}/content-types">'
                         '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                         '<Default Extension="xml" ContentType="application/xml"/>'
                         f'<Override PartName="/{part}" ContentType="{mime}{kind}.main+xml"/>{sheet}</Types>')
        archive.writestr("_rels/.rels", f'<Relationships xmlns="{package}/relationships">'
                         f'<Relationship Id="rId1" Type="{relationships}/officeDocument" Target="{part}"/></Relationships>')
        archive.writestr(part, content)
        for name, data in (extras or {}).items():
            archive.writestr(name, data)


def pdf(text):
    stream = f"BT /F1 12 Tf 36 72 Td ({text}) Tj ET"
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Contents 4 0 R "
        "/Resources << /Font << /F1 5 0 R >> >> >>",
        f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    contents = "%PDF-1.4\n"
    index = "xref\n0 6\n0000000000 65535 f \n"
    for number, obj in enumerate(objects, 1):
        index += f"{len(contents):010d} 00000 n \n"
        contents += f"{number} 0 obj\n{obj}\nendobj\n"
    return (contents + index + f"trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n{len(contents)}\n%%EOF\n").encode("ascii")


label = argv[1]
assert label.isascii() and label.isalnum()
office("report.docx", "wordprocessingml.document", "word/document.xml",
       '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
       f'<w:body><w:p><w:r><w:t>{label}</w:t></w:r></w:p></w:body></w:document>')
namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
office("report.xlsx", "spreadsheetml.sheet", "xl/workbook.xml",
       f'<workbook xmlns="{namespace}" xmlns:r="{rel}"><sheets>'
       '<sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>', {
           "xl/_rels/workbook.xml.rels":
               '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
               f'<Relationship Id="rId1" Type="{rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
           "xl/worksheets/sheet1.xml":
               f'<worksheet xmlns="{namespace}"><sheetData><row r="1"><c r="A1" t="inlineStr">'
               f'<is><t>{label}</t></is></c></row></sheetData></worksheet>',
       })
Path("report.pdf").write_bytes(pdf(label))
