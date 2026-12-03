# AI usage

This project is built solo with AI coding agents; the human owns the idea, the spec decisions, the review of every deviation, and the demo.

- **Spec (02.12, before the start):** idea selection and the spec were drafted with Claude; the spec was reviewed by OpenAI Codex (a different vendor), 14 issues found, all applied - see `specs/three-keys.md`, section 0.
- **Code (from 03.12 20:00 MSK):** Claude Code orchestrates; implementation is done by Claude and Codex agents; every push passes a review round by a model from the other vendor against a fixed question bank (keys, decoded-body signing, LLM call limits, policy bypass, prompt injection, layering, tests).
- **Runtime:** the three committee agents are LLMs from three labs (Anthropic, OpenAI, Google). Their runtime system prompts come from each agent's ENS `agent-context`; `prompts/` is the source text to be published there by the setup script (planned, not in the repo yet). GPT uses the OpenAI API; Claude and Gemini use the fal.ai OpenRouter gateway, as specified in section 4.
