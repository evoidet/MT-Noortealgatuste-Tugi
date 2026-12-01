# Financial templates

New invoices and quotations share the measured A4 layout in
`staff-app/src/financial-layout.js`. It uses the palette, original logo, table
structure and appendix style from the Word references. Both the PDFKit file and
the editable Word file are rendered in memory from the same measured rows and
text, with the same optional page break and bundled DejaVu Sans typography.
The generator checks the page tree and A4 sizes in the exported PDF before issue.

The historical `invoice.docx` and `quotation.docx` templates support re-export
of older records without a presentation format. `quotation-reference.docx` is
the older design source. The fonts are covered by `FONT-LICENSE.txt`.

Newly finalized invoices and quotations store both exported files in PostgreSQL.
Downloads and outgoing mail reuse stored files where available. Legacy
submission exports continue to use the historical invoice layout.

Generate synthetic samples locally without a database or email transport.

```sh
node staff-app/scripts/preview-financial-docx.mjs
```

The script writes representative one-page and appendix pairs under the ignored
`staff-app/private/generated/financial-docx` directory. Pass a directory as the
first argument to store specimens elsewhere.
