# Adaptive layout and evidence

Read this when designing responsive screens, grids, dashboards or resizable workspaces, or diagnosing their layout.

## Layout contract

- Separate canvas guides from structural CSS Grid. Guides do not change document flow.
- Prefer native Grid for two-dimensional layout and Flexbox for one-dimensional layout. Use intrinsic sizing, wrapping and min/max constraints before adding breakpoints.
- Hug means content-driven sizing; fill means available space in the relevant parent axis; fixed means an intentional dimension. These are contextual, not universal CSS translations.
- Use media queries for viewport-wide changes and container queries for components inside independently resized panels. Set containment on an appropriate wrapper; do not apply it indiscriminately.
- Keep primary content in normal flow. Absolute positioning, clipping and fixed sizes are valid for intentional overlays, icons and other bounded elements.
- Preserve selection, input, scroll and focus where appropriate when panels collapse or layouts change. Keep overflow actions reachable by keyboard.

## Evidence and correction

Read the current artifact and installed design system before editing. Reuse actual components and semantic tokens rather than reconstructing their appearance. Preserve locks and unrelated changes.

Use the existing check operation. Follow the parent skill's verification policy: when runtime verification is requested and supported, inspect the rendered target at representative widths and around observed layout transitions, including narrow panel widths. Exercise relevant states and themes. Record actual widths tested, not an untested continuous range.

Use available browser inspection to compare bounding rectangles, scroll/client dimensions, computed styles and declared CSS. Distinguish intentional scrolling or overlays from defects. Screenshots complement measurements; they do not prove token provenance, interaction behavior or accessibility.

For external references, distinguish measured runtime values, declared rules, documented contracts, inferred patterns and unknowns. Do not claim source components or tokens from screenshots alone. Use only authorized sources and do not execute untrusted code or transmit private data.

Correct the smallest appropriate scope, then repeat the relevant checks if authorized. Stop when the requested criteria pass or report remaining defects and unavailable evidence. Do not claim tests that were not run.

## References

- https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/CSS_layout/Responsive_Design
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Containment/Container_queries
- https://developer.chrome.com/docs/modern-web-guidance/guides/css/css-layout
