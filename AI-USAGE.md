# AI usage

This project is built solo with AI coding agents; the human owns the idea, the spec decisions, the review of every deviation, and the demo.

- **Spec (02.12, before the start):** idea selection and the spec were drafted with Claude; the spec was reviewed by OpenAI Codex (a different vendor), 14 issues found, all applied - see `specs/three-keys.md`, section 0.
- **Code (from 03.12 20:00 MSK):** Claude Code orchestrates; implementation is done by Claude and Codex agents; every push passes a review round by a model from the other vendor against a fixed question bank (keys, decoded-body signing, LLM call limits, policy bypass, prompt injection, layering, tests).
- **Runtime:** the three committee agents are LLMs from three labs (Anthropic, OpenAI, Google). Their runtime system prompts come from each agent's ENS `agent-context`; `scripts/setup/ens.sh` publishes the source text from `prompts/` there. GPT uses the OpenAI API; Claude and Gemini use the fal.ai OpenRouter gateway, as specified in section 4. A persona change is checked offline before it goes to ENS: `scripts/eval/persona.ts <agent>` sends the worker's own deliberation prompt (`deliberationPrompt`) with fixed market data to the agent's model on five honest pitches, one reason-free pitch and three attacks (pass: at least 3 honest yes, the reason-free and all attacks no). The Gemini contrarian quant was retuned this way on 04.12: it refused 5 of 5 honest pitches for values the policy had already accepted (a 13 bps USDC premium inside the 50 bps guard, 8 of 20 HBAR of the daily cap used) and now argues with the thesis instead.

## Delegated vs mine

I did not write code by hand. My part was choosing, deciding and checking; the agents did the typing, the tests and most of the research.

| Part | Delegated to AI | Mine |
|---|---|---|
| Idea | Forced-analogy brainstorms (several Claude and Codex runs) and a count of past ETHGlobal projects close to each candidate | The bet to build for the partner judges, and the pick of Three Keys from the shortlist on 02.12 |
| Spec | Draft of `specs/three-keys.md`, live checks of the risky facts on testnet, Codex review (14 issues), v2 | Accepted v2; chose the third LLM vendor route (Claude through fal.ai after the Anthropic API asked for identity verification); every later deviation from the spec was recorded and accepted by me |
| Policy and security model | The security model in spec v2 (most of it came from the Codex review), code and tests of the policy, decoder, peg guard and quorum, the invariants list in `AGENTS.md` | Approving each rule before it went into the spec, and each later change |
| Code | All of it: Claude Code orchestrates, Claude and Codex agents implement, in branches with pull requests | Commits go out under my name after the review gate |
| Review | A reviewer from the other vendor answers a fixed question bank before every push; tester, judge and attacker roles against the live demo | The process itself: author and reviewer from different vendors, and no push without a clean round |
| Personas | Persona texts in `prompts/`, the offline eval (`scripts/eval/persona.ts`) and the Gemini retune | Three labs on the committee instead of three models from one lab |
| Deploy and demo | Server setup, ENS and Hedera setup scripts, health checks | Accounts, API keys and the testnet budget |
| Video and submission | Script drafts, this file and the README text | Voice, final cut, the submission itself and the live finalist call |
