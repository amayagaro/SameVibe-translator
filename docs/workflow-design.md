# Workflow design

[← Back to README](../README.md) · [Architecture](architecture.md) · [Workflow design](workflow-design.md) · [Testing](testing.md)


> Feedback we received: *"consider applying AI workflow design patterns such as routing, parallelization or reflection to balance translation quality, costs and latency (especially when several users are online at once)."*

Our priorities, in order: **latency** (students read a message and want to answer now), **cost** (one free allowance of 10,000 neurons a day for everyone), then **quality**. Most messages are short and easy; a few are hard. So SameVibe uses **routing** as its backbone, and **reflection only on hard cases**.

```mermaid
flowchart TD
    A["Message"] --> B{"Single glossary term,<br/>or already answered in this tab?"}
    B -- yes --> I["⚡ Instant answer<br/>no AI call"]
    B -- no --> R{"Router in the page<br/>plain rules, no AI"}
    R -- "short and simple" --> Q["Quick prompt<br/>key slang only · 700 tokens max"]
    R -- "Explain mode, context,<br/>unknown abbreviation, > 120 characters" --> F["Full prompt<br/>full analysis · 2,500 tokens max"]
    R -- "hard case" --> H["Full prompt<br/>+ review"]
    Q --> W{"Worker: same message<br/>already translated?"}
    F --> W
    H --> W
    W -- "yes (shared cache)" --> S["⚡ Instant · shared<br/>0 neurons"]
    W -- no --> L["Rate limit, then<br/>Workers AI, streamed"]
    L --> D["Answer on screen"]
    D -- "hard case only" --> V["Reflection: short review pass<br/>returns ok, or a fix"]
    V --> X["✓ Double-checked<br/>or ✎ Corrected"]
```

## Why routing, and not parallelization or reflection everywhere

SameVibe's traffic is uneven: most messages are short and easy, a few are hard. **Routing** fits that shape: plain rules in the page, which cost no time and no tokens, send each message down the cheapest path that is still good enough (the glossary, the shared cache, a short *quick* prompt, or the full analysis). **Parallelization** would run several model calls per message; it only helps when one call is very long, and it multiplies calls and neurons, so with several users on one free quota it would reach the daily limit and the provider's rate limits sooner. **Reflection on every message** would roughly double the calls and add a second wait. Reflection is therefore one branch of the router, used only on hard cases, and it runs after the draft is already on screen.

## The four tiers

| Tier | When | What the model returns | Tag shown |
|:--|:--|:--|:--|
| **0. Glossary or cache** | The message is one glossary term, was answered in this tab, or was sent by someone else without context in the last 7 days | Nothing: no AI call | *Instant · glossary* / *Instant · shared* |
| **1. Quick** | ≤ 120 characters, ≤ 2 glossary terms, no context, *Same Vibe* or *Neutral* mode, not to a professor | Translation, pinyin, one-sentence meaning, tone, up to 3 slang items | *Quick*, with a **Full analysis** button |
| **2. Full** | *Explain* mode, context added, an abbreviation not in the glossary, or 121-280 characters | The complete analysis: up to 6 slang items, who it suits, alternatives | *Full analysis* |
| **3. Full + review** | A hard case: an ambiguous glossary term inside a sentence (`111`, `grave`, `nsdd`, `666`, `绝绝子`), 3 or more glossary terms, more than 280 characters, or a message to a professor | The full analysis, then a second short pass that answers `{"verdict":"ok"}` or a corrected translation | *Double-checking* → *Double-checked* or *Corrected* |

Design choices:

- **The router costs nothing.** It is a few string checks on the glossary hits, the length, the mode and the audience. An AI router would add a call and a wait to every message.
- **The draft is never held back.** The review runs after the answer is on screen, so a hard case is not slower than before; at worst the translation updates a second later, with the reason.
- **The user can always ask for more.** A quick answer offers *Full analysis*; tapping the tag says which path was taken and why.
- **Only private-safe answers are shared.** Context often holds names and plans, so prompts with context are never cached.
- **Clear limits instead of silent degradation.** When the daily allowance is used up, the page says so and gives the reset time; glossary terms and cached messages keep working.

## Before and after

Measured on the real page and the real Worker code in headless Chromium, with a **simulated model** (first token after 0.45 s, then 50 tokens/s, 120 ms network). The model speed is an assumption, so read the ratios rather than the seconds. "Answer" is the time until the full answer is on screen; the first words appear after ≈ 0.9 s in both versions thanks to streaming.

**One student, 14 test messages, empty cache**

| Message | Before | Before, neurons | After: path | After | After, neurons |
|:--|--:|--:|:--|--:|--:|
| `111`, `520`, `mdr` | 0.0 s | 0 | Instant · glossary | 0.0 s | 0 |
| `tkt jsp` | 7.1 s | 16.4 | Quick | 3.7 s | 9.4 |
| *Are you coming to the library later?…* | 4.6 s | 11.1 | Quick | 2.1 s | 5.9 |
| `Mdr je suis au sol` | 6.0 s | 14.3 | Quick | 3.1 s | 8.3 |
| `笑死我了，他真的是yyds` | 7.1 s | 16.5 | Quick | 3.7 s | 9.6 |
| `no cap that midterm was brutal, I'm cooked` → 中文 | 8.5 s | 19.0 | Quick | 4.3 s | 10.8 |
| `Wesh, t'es chaud pour un grec ce soir ?` | 6.4 s | 14.9 | Quick | 3.2 s | 8.5 |
| `111，明天见` | 6.0 s | 14.5 | Double-checked | 6.0 s (+0.8 s check) | 17.8 |
| `nsdd，但是这个方案真的不行` | 6.0 s | 14.4 | **Corrected** | 6.0 s (+1.4 s fix) | 18.7 |
| `grave, on se capte demain à la BU ?` (Explain) | 7.8 s | 17.5 | Double-checked | 7.7 s (+0.8 s) | 20.7 |
| A 300-character message | 15.1 s | 31.7 | Double-checked | 15.1 s (+0.9 s) | 37.2 |
| A message to a professor | 7.9 s | 18.0 | Double-checked | 7.9 s (+0.8 s) | 21.5 |
| **Total / median** | **median 7.1 s** | **188** | | **median 4.3 s** | **168** |

**Five students at once**, each sending the 14 messages in a different order, 3 s apart:

| Scenario | Version | Model calls | Neurons | Median answer | 90th percentile |
|:--|:--|--:|--:|--:|--:|
| Same messages (like a class demo) | Before | 55 | 942 | 7.1 s | 8.5 s |
| | **After** | **18** (62 cache hits) | **194 (−79 %)** | **0.2 s** | 6.0 s |
| Different wording for each student | Before | 55 | 945 | 7.1 s | 8.6 s |
| | **After** | 80 (25 are short reviews) | **845 (−11 %)** | **4.4 s (−39 %)** | 8.0 s |

What the numbers say:

- **Latency**: routing halves the wait for the common case (short messages). Hard cases keep the same wait, plus a check that runs while the user is already reading.
- **Cost**: routing alone saves about 11 % of neurons, because reviews spend part of what quick answers save. The big saving is the shared cache when many people send the same messages, which is exactly the demo situation.
- **Quality**: the review is spent where errors are likely (ambiguous terms, dense slang) or costly (a professor). In the test, it caught `nsdd` read literally instead of ironically.
- **Several users at once**: the rate limit first blocked the five simulated students because they shared one IP address, like a campus Wi-Fi. The IP limit is now ten times looser than the per-browser limit.
