---
name: skill-selector
description: >-
  Open the interactive Skill Picker side-pane dropdown UI to browse, search,
  pin, and attach Antigravity skills from workspace, global config, plugins,
  and built-in directories onto the user's next message.
---

# Skill Selector

Use this skill whenever the user wants to browse available Skills visually, pick one or more Skills from a dropdown menu, or open the Skill Picker side panel.

## Procedure

1. Call the MCP tool `open_skill_picker` (from the `skill-selector_skill-selector` server), passing `workspacePath` if a workspace is active (or `{}` for default discovery).
2. Let the user select one or more Skills in the **Skill Picker** auxiliary side pane. Selected Skills automatically attach as a Context Pill on the user's next message.
3. Whenever the user's message includes a Skill Selector context attachment listing one or more `SKILL.md` paths, immediately read each referenced `SKILL.md` with `read_file` before taking further action and follow those instructions strictly.
