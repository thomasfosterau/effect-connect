---
"@thomasfosterau/effect-connect": patch
---

`EmailText` fixes. `text` dedents only the template's own lines, so an interpolated multi-line value keeps its indentation. `fromHtml` writes a link whose label is its URL once inside a list item (the list marker no longer counts as part of the label), numbers `<ol start="0">` (and negative starts) from that value, and runs in time linear in its output instead of quadratic: a 500 KiB newsletter converts in about 18 ms instead of 1.8 s.
