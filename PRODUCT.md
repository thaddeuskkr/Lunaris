# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Product Purpose

Lunaris is a self-hosted file manager for existing directories. People should be able to tell where a file lives, who can access it and how to finish an interrupted transfer.

## Users

Everyday users and administrators have equal priority. Ask the project owner before resolving a tradeoff in favour of either group.

- People who manage files need to find, organize, review and share work across private and shared drives on desktop and mobile.
- Administrators connect storage, configure sign-in and control access and quotas. They may also use the same workspace for their own files.
- Photographers can [review and compare images](docs/MEDIA.md#review-photos) and invite others to [review a shared folder](docs/SHARING.md#review-a-shared-folder).

## Capabilities and Constraints

- Files stay on the server’s filesystem. The web app, [CLI](docs/CLI.md) and [mounted clients](docs/PROTOCOLS.md) use the same underlying storage.
- Distinguish drive access, [direct shares](docs/SHARING.md#share) and [public links](docs/SHARING.md#public-link-permissions). A public link can cover a file, a live folder or a selection of files.
- Public portfolios and galleries are planned. How photographers select, publish and withdraw images remains open.

## Product Principles

1. **Show the consequences.** Identify the destination and who gains or loses access. Before replacement or deletion, explain whether [retention](docs/DRIVES.md#trash-and-versions) allows recovery.
2. **Make interruptions recoverable.** Distinguish local checks, server-confirmed progress and completion. Show which [jobs continue](docs/BROWSER.md#background-jobs) after a tab closes, how to [resume a transfer](docs/BROWSER.md#retries-and-resume) and what changed after a partial failure.
3. **Preserve context.** Keep the current folder and active transfers available when people visit settings or administration.

## Brand Commitments

Lunaris is the default identity. Respect the administrator’s [branding and appearance](docs/ADMINISTRATION.md#branding) and each person’s colour mode. Follow the [design system](DESIGN.md) across the workspace and guest pages.

## Accessibility & Inclusion

Keep keyboard focus visible, name controls and offer alternatives to dragging. Honour reduced motion. Communicate progress, errors and completion without relying on animation or colour alone.
