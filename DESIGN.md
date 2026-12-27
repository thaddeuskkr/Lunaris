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

<!-- impeccable:design-map -->
Name: Lunaris
Colors: primary: accent #4752d6; secondary: folder-tab #454cc6; neutral: base #ffffff; error: danger #bd334c; primary: link #3e48bc; primary: focus #ebecfa; secondary: folder-sheet #cedaff (+9 more in the sidecar)
Fonts: Inter Variable (login, heading, section, body, field, label, caption, filename, metadata, action, column)
Type sizes: login 2.3rem, heading 1.875rem, section 1.0625rem, body 1rem, field 1rem, label 0.9375rem, caption 0.875rem, filename 1rem, metadata 0.9375rem, action 0.9375rem, column 0.875rem
Spacing: control-height 2.875rem, compact-height 2.25rem, field-gap 1rem, label-gap 0.5rem, row-height 3.65rem, tile-height 11rem, grid-gap 0.75rem, gutter 2rem
Radius: control 0.55rem, menu 0.6rem, tile 0.75rem, confirmation 1rem
North Star: "The Photographic Contact Sheet"
Rules:
- The Selection Rule. Pair the tinted row with a checked box and a visible count.
- The Filename Rule. When space runs out, truncate the stem first and keep room for the extension.
Don't:
- Don't use a tinted background as the only sign of selection.
- Don't give every file row a floating panel or a shadow.
- Don't hide the file extension to make room for secondary metadata.
Do:
- Do align metadata with its column heading and keep filenames easy to scan.
- Do use the configured type, accent and imagery across sign-in and the workspace.
- Do preserve keyboard focus and keep phone actions reachable when selection changes.
Components (12): Buttons and fields, Navigation and selection, Files and transfers, Upload, New, Cancel, Delete, Text field, Current location, Folder row, Folder tile, Selection actions
Full: .impeccable/design-full.md (read a section when you need its detail)
