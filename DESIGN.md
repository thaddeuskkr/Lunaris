---
name: Lunaris
description: A file workspace with aligned rows and a photographic contact sheet view.
colors:
  accent: "#7447dc"
  link: "#643fc1"
  focus: "#f0ebfb"
  danger: "#bd334c"
  base: "#ffffff"
  rail: "#f7f5fd"
  surface: "#f7f8fb"
  ink: "#1a2033"
  dark-base: "#191c25"
  dark-ink: "#f1f3fa"
  dark-link: "#cdbdf2"
  dark-focus: "#362a60"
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
  floating: "1rem"
spacing:
  control-height: "2.875rem"
  compact-height: "2.25rem"
  field-gap: "1rem"
  label-gap: "0.5rem"
  row-height: "3.65rem"
  tile-min-height: "11rem"
  grid-gap: "0.75rem"
  gutter: "2rem"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.base}"
    typography: "{typography.action}"
    height: "{spacing.control-height}"
    padding: "0 1rem"
    rounded: "{rounded.control}"
  button-secondary:
    backgroundColor: "{colors.base}"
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
    textColor: "{colors.base}"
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
    padding: "2.25rem 0.5rem 0.75rem"
    rounded: "{rounded.tile}"
  selection-floating:
    backgroundColor: "{colors.focus}"
    textColor: "{colors.link}"
    padding: "0.4rem"
    rounded: "{rounded.floating}"
---

# Design System: Lunaris

<!-- impeccable:design-map -->

## Overview

**The Photographic Contact Sheet**

Give the current folder most of the window. Align list metadata with its headings. Let grid tiles grow with captions and reserve the top corners for selection and actions.

## Colors

Tokens describe desktop defaults. Use [theme variables](web/src/style.css) for surfaces, borders and folder artwork. [The palette](web/src/palette.ts) adjusts text and highlights for contrast in both colour modes.

**The Selection Rule.** Pair a tinted row or tile with a checked box and a visible selection count.

## Typography

Use the configured heading and interface fonts.

**The Filename Rule.** Keep extensions and distinguishing version or sequence numbers visible when [shortening names](web/src/FileLabel.tsx).

## Layout

The sidebar becomes a drawer at widths up to 800px or with a coarse pointer at heights up to 480px. Keep selection actions reachable in split view.

## Components

- Keep keyboard focus visible through transitions in [controls](web/src/controls.tsx) and [dialogs](web/src/DialogLayer.tsx).
- Keep rows flat. Reserve shadows for floating actions, menus and dialogs.
- Respect [reduced motion](web/src/motion.ts) on entrance, exit and resize.

See the [archived design brief](.impeccable/design-full.md) for the original rationale.
