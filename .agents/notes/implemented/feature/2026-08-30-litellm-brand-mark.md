# Agent Note: LiteLLM brand mark on the Models page

Status: implemented

## Problem

The Models page draws a provider's brand mark from a curated set of inline logomarks — OpenAI, Anthropic, xAI, GitHub, Kimi, OpenRouter, Ollama — and any other provider falls back to a lettered monogram tile. A LiteLLM gateway configured as an OpenAI-compatible route therefore showed an "L" tile, so it did not read as LiteLLM the way the local runtime reads as a llama. The user runs LiteLLM as a first-class provider and wanted it to carry its own mark like the shipped ones.

## Decision

Add a `LiteLlmMark` component to `BrandMarks.tsx` and a `case 'litellm'` to `ProviderMark`, drawn as LiteLLM's signature high-speed train (its 🚅 identity) — an inline 24×24 `currentColor` SVG in the same style as the other marks, with a domed body, windscreen, two headlights, and a bumper. A route references it through the existing display-metadata path: `logo: litellm` on its `ui-provider-overlay` entry, exactly how the shipped OAuth providers name their marks. No vendor string enters the switch beyond the id, so the module keeps its "logo artwork only, selection is overlay data" shape.

## Consequences

A route whose overlay names `logo: litellm` now renders the train mark instead of a monogram; a LiteLLM hub reads as LiteLLM at a glance. The mark is hand-inlined SVG that ships in the client bundle and takes the row's text color, so there is no network fetch and no theming break — but it is a monochrome stylization of the train, not LiteLLM's official multi-color wordmark. The `BrandMarks` unit test now iterates the full shipped set, adding `ollama` and `litellm`, so every `ProviderMark` case renders under test rather than only a subset.

## Alternatives considered

**Leave the monogram tile.** Rejected: the "L" tile was the status quo the user asked to replace, and it does not read as a provider identity the way the inlined marks do.

**Reuse the OpenRouter mark as a stand-in.** Shipped first as an overlay-only change (`logo: openrouter`) so the row carried a router glyph with no code, then replaced at the user's request for LiteLLM's own identity. The stand-in needed no new artwork but conflated two different gateways under one mark.

**Fetch LiteLLM's official color SVG at runtime.** Rejected: the mark set is inline `currentColor` art that inherits the row's text color and adds no request; a fetched color raster would break both the theming and the no-network property the other marks hold.
