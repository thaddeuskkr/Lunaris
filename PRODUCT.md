# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Everyday users and administrators have equal priority. When their needs conflict and a decision would favor one group, ask the project owner before choosing.

- Everyday users need to find, organize and transfer files in their own storage and in shared directories, including when a large upload is interrupted.
- Administrators connect existing directories, manage sign-in and decide who can access each shared volume and how much storage each account can use.
- Photographers are a future audience for publishing. They should be able to build a portfolio website or make selected images publicly available through a gallery.

## Product Purpose

Lunaris is a self-hosted file manager for reliable large-file transfers and controlled access to personal and shared storage. Success means people can tell where their files went, who can access them and how to finish an interrupted transfer without resending verified chunks.

## Positioning

Lunaris works directly with existing directory trees. Files stay on the server's filesystem, where other tools can continue to use them. A single Go executable serves the web app and versioned API. SQLite tracks identities, permissions and transfer progress. The server verifies uploaded chunks and remembers which ones it has accepted across restarts.

## Operating Context

People browse, search, preview and manage files on desktop and mobile. They can open Transfers, personal settings or Administration in the same tab while transfers continue, then use **Back to files** to return to their folder.

Administrators set up local accounts, OpenID Connect or both. They manage shared volumes, user and group permissions, storage limits and instance branding. An administrator may also use Lunaris for their own files.

## Capabilities and Constraints

- **Access.** Under **Locations**, the sidebar lists accessible shared drives first, followed by **Private files**. Only the owner can browse **Private files** through Lunaris. Administrators have full access to enabled shared volumes. Other users receive the combined **List**, **Read**, **Write**, **Delete** and **Share** permissions granted to them and their groups. The API enforces these rules.
- **Transfers.** Keep the tab open for active transfers. After closing it, users can resume a recorded upload by reselecting the original file in **Transfers**. The client checks the source again and skips verified chunks. Managed download resume depends on browser support and the running tab. ZIP downloads restart from the beginning.
- **File safety.** Deletion is permanent. **Cancel upload** discards pending work. **Delete uploaded file** can remove an unchanged upload within 24 hours. It cannot restore overwritten contents. Detaching a volume leaves its files on disk.
- **Future gallery.** Public portfolios and image galleries are planned. Public links grant selected guest actions on an individual file or folder. Browsing the full workspace requires sign-in. How photographers select, publish and withdraw images remains open. Keep private storage, shared access and public publication distinct.

## Brand Commitments

Preserve a clean, modern look with smooth motion. Lunaris is the default identity. Respect each installation's configured name, icons, sign-in copy and appearance, along with each account’s Light, System or Dark colour mode. Only administrators can edit the shared style.

## Evidence on Hand

- [README.md](README.md) covers setup, operating limits and recovery. [docs/API.md](docs/API.md) defines access and transfer behavior.
- [Desktop](docs/desktop.png), [mobile](docs/mobile.png), [selection](docs/selection.png) and [branded sign-in](docs/branded-login.png) screenshots show existing workflows and customization.
- [Browser tests](web/e2e.mjs) exercise interrupted uploads, corrupt chunk retries and download recovery. The [server tests](internal/server/server_test.go) cover authorization and storage behavior.

## Product Principles

Evaluate changes against reliability, security and usability for both everyday users and administrators.

1. **Make recovery predictable.** Distinguish hashing, server-confirmed progress and completion. After interruption, explain what was saved and what the user needs to do next.
2. **Make access understandable.** Show the current storage location and the consequences of a permission change. Never imply that shared files are public.
3. **Protect real files.** Explain what will be removed or replaced before confirmation. After a partial failure, show what actually changed.
4. **Keep everyday tasks usable.** Preserve the current folder and active transfers as people move between file management and administration. Keep frequent actions within reach on both desktop and mobile.

## Accessibility & Inclusion

Preserve keyboard navigation, visible focus, accessible control names and alternatives to dragging. Respect reduced-motion preferences. Progress, errors and completion must remain understandable without animation.
