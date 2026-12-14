---
name: book-pdf
description: Export final semantic ScriptaHub book HTML to a downloadable PDF. Preserve the reader HTML and put a rights notice in the PDF footer.
---

Run the ScriptaHub task helper with skill `book-pdf` and args `["export", "INPUT.html", "--output", "book.pdf", "--language", "LANG"]` using paths inside the current task. Use the full staged reader in that language. The isolated runtime prints with Chromium and returns the SHA-256 of the HTML and PDF. It has no editorial or translation step. The footer identifies the edition and attributes rights to their holders without changing the licence.

For generated books, author a semantic chapter fragment, with headings starting at h2. Its relative asset paths must match the directory of the resulting book. Place book-specific typography and design in an optional local stylesheet. The sanitizer preserves semantic markup and leaves inline styles out of the chapter fragment.

Run native exec with skill `book-pdf` and args `["render-html", "CHAPTERS.html", "--output", "BOOK.html", "--title=TITLE", "--language", "TAG"]` before auditing and pinning the HTML. Use `--stylesheet BOOK.css` to link a local stylesheet beside the output or under its assets directory. Chromium parses the book and keeps passive chapter markup, local images and safe links. The template supplies the document head, language, title, reader content root and default typography. If the fragment breaks the reader container, correct it and rerun. Regenerate from the chapter fragment and stylesheet whenever the layout audit requires a correction.

Keep the document vertically scrollable and let chapters grow with their content. Do not set vertical overflow to hidden or clip on html or body, including through the overflow shorthand or in media queries. Wide tables may use horizontal overflow with no vertical height cap.

For an approved replacement cover, add `--cover IMAGE` using the staged local image. The export puts it on a separate first page without editing the source HTML and includes `coverSha256` in the receipt.

The exporter uses the book stylesheet and its local fonts. Prose is justified by default, with intentional source alignment taking precedence. The exporter paginates the final HTML and checks printable text, rights notice and text bounds on every PDF page before saving. The response includes the resulting page count. Use `--receipt FILE.json` to save the exact response outside the publication package. It keeps short compounds together with their original hyphens and allows extraction to split a longer word across physical lines. For a local command use Node.js 22+, `VALIDATEBOOK_CHROMIUM` pointing to Chromium, and Poppler `pdftotext`. This skill reuses the browser and document readiness helpers from `validate-book`.

An imported reader that links to the application’s standalone stylesheet uses the installed ScriptaHub copy during rendering, in the original stylesheet order. Book files retain their original bytes and the browser keeps reader scripts disabled.
