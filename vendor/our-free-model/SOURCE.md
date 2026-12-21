# Our Free Model (vendored runtime)

Source: https://github.com/Ebony-Vinyl/dsh-our-free-model

- Pinned commit: `81bd24033707723222b11d0c798fc63bbb49bd2b`
- Runtime version: `3.1.3` (`packages/standalone`)
- License: MIT (see `LICENSE` and `vendor/channel-pack/NOTICE.md`)

This directory contains a trimmed snapshot of the standalone runtime needed to run
Our Free Model as a loopback-only sidecar inside Tarness. The unused Magpie engine
parts, frontend sources, tests and documentation were omitted. Files are not
modified except for being copied from the pinned commit.