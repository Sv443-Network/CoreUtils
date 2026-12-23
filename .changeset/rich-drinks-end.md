---
"@sv443-network/coreutils": patch
---

Fixed `digitCount()` returning `-Infinity` when presented with negative values or scientific notation (e.g. `1e-5`)
