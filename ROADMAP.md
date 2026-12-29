# Roadmap

The goal is a runtime that matches StackBlitz WebContainers where it matters and
beats it on openness, isolation requirements and extensibility. Each milestone
ships on its own.

Only open work is listed here. Shipped work is in [DONE.md](DONE.md); release notes are in [CHANGELOG.md](CHANGELOG.md).

## Open

1. **HTTPS from inside containers**, so `npm install` and `pip install` work there.
2. **A `container` command** (`run`, `ps`, `exec`, `logs`) and an interactive Linux terminal.
3. **Compose import, private registries and image push.**
4. **Desktop:** nested environments and agents in one tree, and a **Containers** sidebar entry. Builderforce.ai pins
   runtime `2026.11.76`, so this needs `2026.11.77` published first.

Item 15 (Nuxt) is declined until rolldown or oxc-parser ships a
single-threaded WASI build; see [DONE.md](DONE.md). Builderforce-side W9 work is
tracked in Builderforce `HOST-G001`.

## Principles

- Ports over hard dependencies: compiler, package CDN and transport are swappable.
- Never require cross-origin isolation.
- Decline what we cannot run, with a reason; never show a half-broken preview.
