# Two-room generic V5 test fixture (`two-room.z5`)

An **original, purpose-built, redistributable Z-machine v5 story** for verifying
generic Edit mode on the opening scene without a story-specific adapter.

- Story file: `two-room.z5` (86,528 bytes, SHA-256 `2513f19a93da2e467a5d9060640b02303ee1b13a66755d3cee3a5a6d3420aa60`)
- Source: `two-room.inf` (Inform 6, standard library `../lib/`)
- Digest manifest: `../fixture.sha256`

## Redistribution rights

This story (`two-room.inf` and compiled `two-room.z5`) was written for the
`zmachine_if_remix_plugin` project and contains no third-party or user-supplied
story content. **Permission is explicitly granted to copy, redistribute, modify,
and reuse the source and compiled story file for any purpose, without
restriction.**

## Design

- Two lit rooms (`Stone Courtyard` ↔ `Timber Study`) with distinct descriptions,
  connected by one standard directional command (`north` / `south`).
- Zero custom verbs, zero timers or daemons, and zero story-specific adapter
  hooks.
- `Serial "261215"` is pinned so recompilation with Inform 6.44 and Library
  6.12.8 is byte-identical.

## Build procedure

From the parent directory (`tests/fixtures/zmachine/`):

```powershell
& ./tools/inform6-6.44/inform6.exe -v5 '+include_path=lib' two-room/two-room.inf two-room/two-room.z5
```
