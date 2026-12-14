# Process-tree killing (issue #21)
Implements cross-platform process-tree killing for fkill. The fix lives on main in this fork (commit 11905a7): index.js, index.d.ts, package.json, readme.md and the new dependency-free process-tree.js module, which enumerates and kills the full descendant tree of a target process on macOS, Linux and Windows. Tests: 8/8 passing locally.
Full explanation and compare link were posted on the upstream issue: https://github.com/sindresorhus/fkill/issues/21
Compare: https://github.com/sindresorhus/fkill/compare/main...randombreakers:main
