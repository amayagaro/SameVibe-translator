# Testing

[← Back to README](../README.md) · [Architecture](architecture.md) · [Workflow design](workflow-design.md) · [Testing](testing.md)

## Automated checks

`tests/` runs the real page and the real Worker code in headless Chromium at 375 px, with a simulated streaming model and an in-memory KV. **49 automated checks, all passing.**

```bash
npm i playwright && npx playwright install chromium
RATE_PER_MIN=100 node tests/server.mjs 8808 8807 0.2 &
node tests/run.mjs
```

| Area | Checks |
|:--|:--|
| Upgrade | History and phrasebook saved by the previous version still load |
| Routing (unchanged) | `tkt jsp` → Quick · `nsdd，但是这个方案真的不行` → review and correction |
| Masking | `+86 138 0013 8000`, emails, @names, links and WeChat IDs never appear in any request body (translation, review and replies); placeholders are sent instead; originals come back on screen; the badge lists them; a masked prompt is not cached; `5201314`, `111`, `520`, `23333333` and dates are not masked; the switch turns masking off |
| Errors | Worker unreachable → card, *Try again* works, *Copy my message* copies · offline message, glossary still works offline · quota message with the reset time |
| Replies | One block, pinyin under Chinese replies, tap copies with the "paste it in WeChat" toast |
| History | Delete one item · *Translate again* |
| Settings | Target language, mode and audience remembered after a reload; a returning visit opens on an empty input |
| Keyboard | Esc stops a running translation · C copies the translation |
| Interface | No untranslated labels in English, French or Chinese · mode help with an example · no horizontal scroll at 375 px in dark mode · no JavaScript errors |

Earlier checks (still valid): instant glossary answers, cut or malformed JSON retry, legacy event format, foreign origin or prompt refused (`403` / `400`), same message from a second browser served from the cache, context never cached, rate limit message. The before/after measurements are in [Workflow design](workflow-design.md).

**Not tested automatically**: the real Workers AI model and its speed, iOS Safari and the WeChat in-app browser, screen readers. Try those by hand before the demo.

## Manual test results

Tested by hand on the live site on 1 December 2026, then fixed and covered by automated checks.

| Test | Result | Fix |
|:--|:--|:--|
| Long messages, mixed languages, traditional Chinese, typos | ✅ | |
| A message that gives an order to the AI | ✅ Translated, not obeyed | |
| Airplane mode, single glossary term | ✅ Answered from the glossary | |
| Slang number codes (`520`, `111`…) | ✅ | |
| `06 12 34 56 78` in a message | ❌ The number was hidden from the AI, but the model dropped the placeholder, so it vanished from the translation | Reworded placeholders are recognised, and a dropped one is added back after the translation |
| `C'est grave` (serious) | ❌ Translated as slang `fr` | The glossary note now says `grave` is slang only alone or as an intensifier; new rule: never turn a standard word into slang |
| `J'ai trop le seum frr` | ⚠️ Slang decoded, but `frr` became `fr` (for real) | New entries `frr` (frère → *bro*) and `le seum` |
| `It's giving` | ❌ Word for word: *ça donne* | New entry *ça rend bien*; marked as two-sided, so a sentence gets the full analysis with alternatives |
| `It's giving, slayy`, French interface | ⚠️ Good explanation, weak translation; fine with the English interface | Same entry, plus `slayy` matches `slay` |
| `Slt tfk dm?` | ❌ `tfk dm` left as is | New entries `tfk` (tu fais quoi → *wyd*) and `dm` (demain, with a note that DM means private message in English) |
| `Slt tfk dm?` without VPN | ❌ No answer | Not fixable for free: see *Known limitations* in the [README](../README.md#known-limitations) |

Not tested yet: VoiceOver, other browsers, the daily quota under load, timed latency on the real model.
