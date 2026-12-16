"""Fixed worker inside the manuscript sandbox. Its only input is a verified attachment."""
import io
import re
import resource
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

MAX_TEXT = 2 * 1024 * 1024
MAX_INPUT = 50_000_000
WORD_NAMESPACES = (
    '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}',
    '{http://purl.oclc.org/ooxml/wordprocessingml/main}',
)


def poppler(*command):
    result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, check=True, timeout=15)
    if result.stderr:
        raise ValueError('PDF parser warning')
    return result.stdout.decode('utf-8', 'strict')


def pdf_text(data):
    filename = '/tmp/input.pdf'
    with open(filename, 'xb') as pdf:
        pdf.write(data)
    info = poppler('/usr/bin/pdfinfo', filename)
    counts = re.findall(r'^Pages:[ \t]*(\d+)[ \t]*$', info, re.M)
    if len(counts) != 1 or not 1 <= int(counts[0]) <= 1000 or re.search(r'^Encrypted:\s*yes', info, re.M | re.I):
        raise ValueError('Unsupported PDF')
    pages = poppler('/usr/bin/pdftotext', '-enc', 'UTF-8', filename, '-').removesuffix('\f').split('\f')
    if len(pages) != int(counts[0]) or any(not page.strip() for page in pages):
        raise ValueError('Incomplete PDF text')
    return '\n'.join(pages)


def word_text(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        names = {entry.filename.casefold() for entry in entries}
        if len(entries) > 10_000 or len(names) != len(entries) or any(entry.flag_bits & 1 for entry in entries):
            raise ValueError('Unsupported archive')
        if sum(entry.file_size for entry in entries) > 100_000_000:
            raise ValueError('Archive too large')
        # Read only the body XML, without unpacking paths or resolving relationships.
        document = archive.getinfo('word/document.xml')
        if document.file_size > 16 * 1024 * 1024:
            raise ValueError('Document too large')
        xml = archive.read(document).decode('utf-8', 'strict')
    if '\x00' in xml or re.search(r'<!\s*(DOCTYPE|ENTITY)', xml, re.I):
        raise ValueError('XML declarations are not supported')
    root = ET.fromstring(xml)
    ns = next(ns for ns in WORD_NAMESPACES if root.tag == ns + 'document')
    bodies = root.findall(ns + 'body')
    if len(bodies) != 1:
        raise ValueError('Invalid document body')
    body = bodies[0]
    # Interpret controls only inside runs. A tab stop in paragraph formatting
    # must not turn into a literal tab. Refuse ambiguous visible run content.
    controls = {ns + name: text for name, text in (
        ('tab', '\t'), ('ptab', '\t'), ('br', '\n'), ('cr', '\n'),
        ('noBreakHyphen', '\u2011'), ('softHyphen', '\u00ad'),
    )}
    formatting = {ns + name for name in ('rPr', 'lastRenderedPageBreak', 'commentReference')}
    unsupported = {ns + name for name in ('altChunk', 'ins', 'del', 'moveFrom', 'moveTo', 'subDoc')}
    unsupported.add('{http://schemas.openxmlformats.org/markup-compatibility/2006}AlternateContent')
    chunks = []
    for node in body.iter():
        if node.tag in unsupported or node.tag.endswith(('}oMath', '}oMathPara')):
            raise ValueError('Unsupported body content')
        if node.tag == ns + 'p':
            chunks.append('\n')
        elif node.tag == ns + 'r':
            for child in node:
                if child.tag == ns + 't':
                    chunks.append(child.text or '')
                elif child.tag in controls:
                    chunks.append(controls[child.tag])
                elif child.tag not in formatting:
                    raise ValueError('Unsupported Word run')
    return ''.join(chunks).removeprefix('\n')


def main():
    for limit, value in ((resource.RLIMIT_AS, 512 * 1024 * 1024), (resource.RLIMIT_CPU, 20),
                         (resource.RLIMIT_FSIZE, MAX_INPUT), (resource.RLIMIT_NOFILE, 64)):
        resource.setrlimit(limit, (value, value))
    data = sys.stdin.buffer.read(MAX_INPUT + 1)
    if not 0 < len(data) <= MAX_INPUT:
        raise ValueError('Invalid input length')
    text = {'pdf': pdf_text, 'docx': word_text}[sys.argv[1]](data)
    encoded = text.encode('utf-8', 'strict')
    if not text.strip() or len(encoded) > MAX_TEXT or '\x00' in text:
        raise ValueError('Invalid text')
    sys.stdout.buffer.write(encoded)


if __name__ == '__main__':
    main()
