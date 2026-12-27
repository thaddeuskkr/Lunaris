---
name: Lunaris
description: A directory-first file manager with the measured spacing of a photographic contact sheet.
colors:
  accent: "#4752d6"
  link: "#3e48bc"
  focus: "#ebecfa"
  danger: "#bd334c"
  base: "#ffffff"
  rail: "#f5f5fd"
  paper: "#ffffff"
  surface: "#f7f8fb"
  ink: "#1a2033"
  muted: "#566078"
  edge: "#dde1eb"
  stroke: "#cdd3e1"
  tint: "#edf0f7"
  hover: "#e8ecf6"
  folder-tab: "#454cc6"
  folder-sheet: "#cedaff"
typography:
  login:
    fontFamily: "Inter Variable, serif"
    fontSize: "2.3rem"
    fontWeight: 565
    lineHeight: 1.2
    letterSpacing: "-0.04em"
  heading:
    fontFamily: "Inter Variable, serif"
    fontSize: "1.875rem"
    fontWeight: 565
    lineHeight: 1.2
    letterSpacing: "-0.04em"
  section:
    fontFamily: "Inter Variable, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 620
    lineHeight: 1.45
  body:
    fontFamily: "Inter Variable, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
  field:
    fontFamily: "Inter Variable, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 430
    lineHeight: 1.45
  label:
    fontFamily: "Inter Variable, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 560
    lineHeight: 1.45
  caption:
    fontFamily: "Inter Variable, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.45
  filename:
    fontFamily: "Inter Variable, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 520
    lineHeight: 1.45
  metadata:
    fontFamily: "Inter Variable, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.45
  action:
    fontFamily: "Inter Variable, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 590
    lineHeight: 1.45
    letterSpacing: "-0.01em"
  column:
    fontFamily: "Inter Variable, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 560
    lineHeight: 1.45
rounded:
  control: "0.55rem"
  menu: "0.6rem"
  tile: "0.75rem"
  confirmation: "1rem"
spacing:
  control-height: "2.875rem"
  compact-height: "2.25rem"
  field-gap: "1rem"
  label-gap: "0.5rem"
  row-height: "3.65rem"
  tile-height: "11rem"
  grid-gap: "0.75rem"
  gutter: "2rem"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.paper}"
    typography: "{typography.action}"
    height: "{spacing.control-height}"
    padding: "0 1rem"
    rounded: "{rounded.control}"
  button-secondary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.action}"
    height: "{spacing.control-height}"
    padding: "0 1rem"
    rounded: "{rounded.control}"
  button-quiet:
    typography: "{typography.action}"
    height: "{spacing.control-height}"
    padding: "0 1rem"
    rounded: "{rounded.control}"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.paper}"
    typography: "{typography.action}"
    height: "{spacing.control-height}"
    padding: "0 1rem"
    rounded: "{rounded.control}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.field}"
    height: "{spacing.control-height}"
    padding: "0.625rem 0.75rem"
    rounded: "{rounded.control}"
  location-current:
    backgroundColor: "{colors.focus}"
    textColor: "{colors.link}"
    height: "2.75rem"
    padding: "0 0.75rem"
    rounded: "{rounded.control}"
  file-row:
    height: "{spacing.row-height}"
    padding: "0 0.75rem"
  file-row-selected:
    backgroundColor: "{colors.focus}"
    textColor: "{colors.link}"
  file-tile:
    height: "{spacing.tile-height}"
    padding: "1rem 0.625rem"
    rounded: "{rounded.tile}"
  selection:
    backgroundColor: "{colors.focus}"
    textColor: "{colors.link}"
    padding: "0 0.5rem"
    rounded: "{rounded.menu}"
---

# Design System: Lunaris

## Overview

**Creative North Star: "The Photographic Contact Sheet"**

Lunaris gives the current directory most of the window. A cool navigation rail frames a continuous sheet of files. Names line up in the list and sit directly under the artwork in the grid. The spacing stays regular so a change in selection is easy to spot.

The default mark cuts a white crescent into a blue folder. Its folded edge reappears at a much larger scale in the sign-in landscape. Inside the workspace the simpler tabbed folders leave room for the files themselves.

**Key Characteristics**

- Edge-to-edge paper and a narrow blue-grey rail
- Clear filenames, fine dividers and aligned numbers
- Layered folder artwork and restrained indigo actions
- Contextual tools within reach of the selection

## Colors

The tokens describe a new installation in Light mode. Rail, focus and link are rounded sRGB samples of the default mixes. Use the live CSS variables in the interface so appearance changes carry through.

### Primary

Indigo fills the principal action and checked boxes. A deeper mix carries links and selected names. The pale focus mix connects the current location, selected entries and selection bar.

**The Selection Rule.** Pair the tinted row with a checked box and a visible count. Keyboard focus has its own outline.

### Neutral

The sidebar meter is always labelled **Storage**. Its supporting text explains account usage, reservations and limits.

Paper holds the directory. Surface distinguishes fields and column headings. Use the finer edge for dividers and the stronger stroke around secondary buttons. Ink carries filenames and muted blue-grey carries dates, sizes and paths.

Dark mode starts with charcoal paper (#191c25) and near-white ink (#f1f3fa). System follows the device. Each theme has its own Base and Accent. Base fills the workspace. The sidebar, fields and headers, selections and folder artwork follow the palette unless an administrator overrides them. The preview and application share the colour calculations in `palette.ts`. Keep the saved values intact when adjusting a rendered colour for contrast.

The wallpaper is shared across themes. The administrator can choose the bundled illustration, a solid colour or an uploaded image. New installations use opaque panes. Lowering opacity lets the wallpaper show through the panes, column headings, sticky editor header and form controls. Keep text, icons and primary actions fully legible. Menus and dialogs keep a solid background over other content.

### Destructive actions

Use the red danger fill for a destructive confirmation. Use white text on red confirmations. Primary action labels and checkmarks switch between black and white for contrast with the chosen accent.

## Typography

Inter Variable is the default for both headings and body text. The installation can set each family independently. Headings fall back through the body family to serif. Body text falls back to system UI and sans-serif.

### Hierarchy

- The wide sign-in heading is the largest type. Page titles use the configured heading family, including on guest pages. Editor and preview titles are smaller to leave room for long names. Section headings use the body family with a heavier weight.
- Filenames share a medium weight across the browser, guest links and transfers. Column labels carry more weight than the metadata below. Dates and sizes use tabular numerals.
- Standard and compact buttons share one label style. Field labels are slightly lighter. Captions and help text use regular weight, even inside a label.
- The root size is 87.5% on desktop and 93.75% at 800px and below. At 800px and below, page titles use 1.8rem and the search header is 64px high. At 600px and below, names use 0.9375rem, file metadata uses 0.8125rem and settings tabs use 0.875rem. Wrap the tabs in pairs when larger text needs more room.

**The Filename Rule.** When space runs out, truncate the stem first and keep room for the extension. Search results place the parent path on a second line.

## Layout

The workspace fills the viewport inside the device safe areas. The desktop rail groups locations and folders above storage and account controls. Search and Transfers share the top strip. The directory title, view tools and creation actions sit above the scrolling files.

- **List.** A flexible Name column takes the space between selection and metadata. Modified, Size and Type use 19%, 13% and 11% of the wide row. A trailing menu keeps file actions aligned.
- **Grid.** Tiles fill available columns with a 10rem minimum. Search results with parent paths gain 1.25rem in height.
- **Compact widths.** At 1080px and below, Type drops out and tools wrap. A listing container at most 36rem wide also drops Modified. At 800px and below the rail becomes a drawer, rows grow to 60px and the grid uses a minimum of the smaller of 9rem and 46%. The phone list keeps Name and Size until Size drops out at 380px.
- **Phone actions.** New and Upload share the bottom edge with equal widths and 44px targets. Selection replaces them with a count, the first available action and More. Keep the Download icon visible at every width and give the selection controls equal vertical padding. Inline editing also hides creation actions.

## Elevation & Depth

The workspace panes meet at a hairline. The default wallpaper sits behind them. A configured blur applies to the wallpaper layer. Menus and confirmations cast shadows over the work they affect.

### Shadow Vocabulary

- The active segment uses a short shadow (`0 1px 4px var(--shadow)`).
- File menus use a wider shadow (`0 6px 22px #090a1926`).
- Standard confirmations use a broad shadow (`0 16px 60px #0003`) over a dimmed, softly blurred backdrop.

Motion follows the interaction. A menu takes 150ms to appear. The drawer opens in 260ms and closes in 200ms. Reduced motion removes these transitions and keeps the resulting state visible.

## Shapes

The shell has square outer corners. Controls and menus have small, closely related radii. Tiles and dialogs have progressively softer corners. A folder combines a dark tab, a pale inset sheet and a sloped front with a blue gradient. The front tips forward slightly on pointer hover.

## Components

### Buttons and fields

Upload and other primary actions use a solid accent fill without a border or inset shadow. New has a fine outline. Quiet actions inherit the surrounding text color. Filled buttons darken on hover, secondary buttons take a tint and quiet buttons gain a soft background. Disabled buttons fade to half opacity. Keyboard focus uses a 2px link-colored outline.

Leave 0.5rem between a button icon and its label, including in selection bars and photo controls. Align the sidebar’s location, storage and account labels to one left edge. Use the same responsive spacing for filenames and breadcrumbs in the workspace and on guest pages.

Standard buttons and fields share a 2.875rem height. Compact desktop actions use 2.25rem. Both sizes grow to at least 44px on phones and coarse pointers. Leave 1rem between fields and 0.5rem between a field and its label or help text.

Fields use a pale surface, a thin border and a 3px focus halo around the accent border. Mark invalid fields with an error border and place validation text beside the affected control. On small screens and touch devices, text inputs and editors use at least 16px type. Disabled controls keep their appearance on hover.

### Navigation and selection

Keep **Back to files** in the sidebar when Settings or Administration replaces the file navigation, including in the mobile drawer. Put a quiet back arrow before the page title on **Transfers** and **File history**. Omit the back button on **Favourites** and **Trash and versions**. In preview, place the arrow before the filename and return to the folder or Favourites that opened it.

Across file locations, Favourites, Transfers and both history views, keep the search field and the first line of the title level. Reserve one control height for the heading even when there are no actions. On narrow screens, wrap the drive selector and Refresh together below the title.

Keep tab and filter widths stable when selection changes. Use an inset underline on the active Settings or Administration tab. When icons crowd the labels, hide the icons across the entire tab row. Give file selection and menu controls 44px touch targets while keeping the checkbox itself compact.

The active location pairs a tinted background with a stronger icon and label. List and grid controls share a sliding raised segment. Keep a visible focus outline inside filename buttons. Show a pane outline for keyboard navigation only. Desktop selection anchors the count at the left of the bottom bar and actions at the right.

### Files and transfers

List rows share a fine bottom border. Grid tiles center the folder or thumbnail above the name. On a fine pointer the tile reveals its checkbox and menu on hover, focus or selection. Transfer status combines text with progress so the state remains readable without motion.

Keep the date column and its format consistent during inline rename. Use the same short, named month on guest pages and reserve the action column across files and folders. In audio previews, fit playback controls to the space left by the player and the header.

### Sign-in and guest access

At 840px and above the sign-in form occupies the left side beside the configured background. On narrower screens it sits in a centered panel. Respect the installation’s mark, name and sign-in copy. Guest pages retain the brand and expiry in a slim header, then show the shared item and permitted actions. Directory content is capped at 88rem and direct file content at 44rem.

## Do's and Don'ts

### Do:

- **Do** align metadata with its column heading and keep filenames easy to scan.
- **Do** use the configured type, accent and imagery across sign-in and the workspace.
- **Do** preserve keyboard focus and keep phone actions reachable when selection changes.

### Don't:

- **Don't** use a tinted background as the only sign of selection.
- **Don't** give every file row a floating panel or a shadow.
- **Don't** hide the file extension to make room for secondary metadata.
