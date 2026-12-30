# The Glass Atrium

An original, purpose-built Inform 6 Z-machine v5 fixture for #123. The source
and compiled story may be copied, redistributed, modified, and reused without
restriction. The vendored Inform library terms are in [COPYING](../lib/COPYING)
and [ARTISTIC](../lib/ARTISTIC).

The story opens in Glass Atrium with a visible copper lamp. Its dictionary
names are `copper`, `lamp`, and `beacon`. An ivory cipher in the same room
is concealed. A woven spool is outside the player's view in Weaving Gallery.
Taking the lamp by its alias places it in inventory. East reveals the spool.
West moves away from the spool while preserving the carried lamp.

On the exact verified story/runtime/adapter tuple, active Modified Play
context can return per-object synonyms for the current native room and
inventory at a line prompt. It requires the verified lit room, a matching
player and room link, a non-concealed object, and matching live Inform name
property references into the story's dictionary. The generic room capability
by itself grants no object visibility.

## Build

From `tests/fixtures/zmachine/` with the pinned Inform 6.44 compiler and
vendored 6.12.8 library:

```powershell
& ./tools/inform6-6.44/inform6.exe -v5 '+include_path=lib' visible-aliases/visible-aliases.inf visible-aliases/visible-aliases.z5
```

The 86,528-byte story SHA-256 is
`a7ae75020e58fe3d9c2ee6126c69f23c13231d40b417aab54a4ea8fe2974756a`.
A second build with `-k` produced identical story bytes. Its debug symbols
identify rooms 26 and 27, player object 21, fixture objects 28–30, the
`concealed` and `light` attributes at 3 and 9, `location` at G01,
`player` at G23, `turns` at G13, and the `name` property at 1.
