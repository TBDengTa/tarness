---
description: "Built-in design MCP server exposing WCAG contrast checks, palette generation, type scales, and token validation under tarness_design_ tools."
kind: "package-reference"
---

# @tarness/dsh-mcp-server-design

## Summary

Exposes deterministic design utilities to external engines: `tarness_design_check_contrast`, `tarness_design_generate_palette`, `tarness_design_type_scale`, and `tarness_design_validate_tokens`.

## Usage

```json
{
  "mcpServers": {
    "tarness-design": {
      "command": "node",
      "args": ["packages/mcp/mcp-server-design/lib/stdio.js"]
    }
  }
}
```

## Model Experience

Tools return JSON text with numeric calculations (contrast ratios, px/rem sizes, hex shades) and validation findings, so engines can apply them without guessing.

## Known Limitations and Deferred Work

- Color conversion supports hex input only; alpha compositing is not computed.
- Palette lightness steps are fixed presets, not perceptual OKLCH tuning.