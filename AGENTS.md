# Project

The macOS app is named `abf` (lowercase). Older installations and task branches may still use legacy names in their paths and Git references.

# Agent prompts

- Write all built-in agent instructions, prompt templates, and generated draft text in English, including new prompts.
- Keep reusable prompt text in `desktop/prompts.ts` or `src/prompts.ts`. Keep localized interface labels separate.
- Preserve the original language of user input, custom rules, history, and quoted data. Follow the user's preferred response language.

# Verification

- Test only changed functionality and directly affected behavior. Run the full suite only when explicitly requested by the user.
- For simple UI changes, use build and type checks only by default. If a test script covers unrelated workflows, use a focused check instead.
