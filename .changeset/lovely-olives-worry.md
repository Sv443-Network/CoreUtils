---
"@sv443-network/coreutils": patch
---

Fixed `lightenColor()`, `darkenColor()` and `rgbToHex()` not preserving fully transparent alpha channels and misinterpreting decimal values without a `0` prefix.
