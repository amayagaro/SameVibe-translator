<div align="center">

# SameVibe

**Translate the vibe, not just the words.**

A slang-aware translator for international students who text in French, English and Chinese.

[![Live demo](https://img.shields.io/badge/demo-live-0a6fe8?style=flat-square)](https://amayagaro.github.io/SameVibe-translator/)
[![License: MIT](https://img.shields.io/badge/license-MIT-1c1c1f?style=flat-square)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-49%20passing-1f9d55?style=flat-square)](docs/testing.md)
![Vanilla JS](https://img.shields.io/badge/vanilla-JavaScript-f7df1e?style=flat-square&logo=javascript&logoColor=black)
![Cloudflare Workers AI](https://img.shields.io/badge/Cloudflare-Workers%20AI-f38020?style=flat-square&logo=cloudflare&logoColor=white)
![Running cost](https://img.shields.io/badge/running%20cost-%240-1f9d55?style=flat-square)

[**Live demo**](https://amayagaro.github.io/SameVibe-translator/) · [Features](#features) · [How it works](#how-it-works) · [Getting started](#getting-started) · [Docs](#documentation)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img src="docs/screenshot-light.png" alt="SameVibe translating a Chinese slang message into English, with each slang term decoded" width="820">
</picture>

</div>

## Overview

On an international campus, daily life happens in group chats, and group chats are full of slang, abbreviations and number codes. Standard translators work word for word and miss the point:

| Message | Word-for-word translation | What it actually means |
|:--|:--|:--|
| `笑死我了` | *Laughing me to death* | **I'm dead lol** |
| `J'ai la dalle` | *I have the slab* | **I'm starving** |
| `111` in a WeChat group | *One hundred eleven* | **OK, got it** |

SameVibe translates the **intent and the tone**, explains each slang term, and helps students reply in the right register. It runs entirely on free tiers, needs no account and no install, and keeps personal data on the device.

## Features

**Translate**
- Three modes: **Same Vibe** (slang becomes equivalent slang), **Neutral** (clear standard language), **Explain** (what the sender really means).
- French, English and Chinese in any direction, with automatic language detection and pinyin on every Chinese output.
- Instant, offline answers for known terms such as `520`, `111` or `mdr`, from a curated 68-entry glossary.

**Understand**
- Each slang term highlighted and colour-linked to its equivalent, with its literal and real meaning.
- A tone meter (formal to slang), who the wording suits and who could take it badly.
- A tag on every answer that says how it was produced (*Quick*, *Full analysis*, *Double-checked*, *Instant*) and why.

**Reply**
- Alternative wordings and three suggested replies in the other person's language; one tap copies a reply for WeChat.

**Privacy and comfort**
- Phone numbers, emails, links, @names and WeChat IDs are masked before anything is sent, then restored on screen.
- History and phrasebook stored in the browser only; settings remembered between visits.
- Trilingual interface (EN / FR / 中文), light and dark themes, keyboard shortcuts, mobile first.

## How it works

```mermaid
flowchart LR
    U["Browser · index.html<br/>glossary, router, masking"] -- "masked prompt + tier" --> W["Cloudflare Worker<br/>worker.js"]
    W <--> K[("Workers KV<br/>shared cache")]
    W --> M["Workers AI<br/>GLM-4.7-Flash"]
    M -- "stream" --> W -- "stream" --> U
```

The page is a single static file. Before calling the AI, it answers what it can locally (glossary terms, messages already translated in the tab) and masks personal details. A rule-based **router** then picks one of four tiers: an instant answer, a **quick** prompt for short simple messages, the **full** analysis, or the full analysis plus a short **review** pass for hard cases such as ambiguous terms or messages to a professor. The Worker keeps credentials server-side, serves repeated messages from a shared cache, rate-limits each user, caps each tier's output and streams the answer back.

| Measured with a simulated model | Before routing | After routing |
|:--|--:|--:|
| Median wait for a full answer, one user | 7.1 s | **4.3 s** |
| Neurons used, 5 users sending the same messages | 942 | **194 (−79 %)** |
| Neurons used, 5 users sending different messages | 945 | **845 (−11 %)** |

Full design, rationale and measurements: [docs/workflow-design.md](docs/workflow-design.md).

### Tech stack

| Layer | Technology |
|:--|:--|
| Front end | One `index.html`: HTML, CSS and vanilla JavaScript. No framework, no build step |
| Hosting | GitHub Pages |
| API proxy | Cloudflare Worker (ES module) |
| Model | `@cf/zai-org/glm-4.7-flash` on Workers AI, or any OpenAI-compatible API |
| Cache and logs | Workers KV, Workers Logs |
| Storage | Browser `localStorage` only |
| Tests | Node.js and Playwright, with a simulated model |

## Getting started

Users need nothing: they open the link. To deploy your own copy:

### 1. Deploy the Worker

1. In the [Cloudflare dashboard](https://dash.cloudflare.com), open **Workers & Pages → Create → Start with Hello World!**
2. Select **Edit code**, replace everything with [`worker.js`](worker.js), then **Deploy**.
3. Under **Settings**, add:

   | Name | Type | Value |
   |:--|:--|:--|
   | `AI` | Workers AI binding | |
   | `ALLOWED_ORIGIN` | Text | `https://<username>.github.io` |
   | `CACHE` | KV namespace binding | Any namespace, e.g. `samevibe-cache` *(recommended)* |

4. Turn on **Settings → Observability → Workers Logs** to get one log line per request.

Optional settings (rate limit, other models, an OpenAI-compatible API) are listed in [docs/architecture.md](docs/architecture.md#configuration).

### 2. Point the page to your Worker

```html
<meta name="samevibe-api" content="https://<worker-name>.<subdomain>.workers.dev">
```

### 3. Publish

Push to GitHub, then enable **Settings → Pages → Deploy from a branch**.

### Run it locally

No Cloudflare account is needed to try the code: the test server serves the page and runs the real Worker against a simulated model.

```bash
npm i playwright && npx playwright install chromium
node tests/server.mjs 8808 8807 0.2   # then open http://localhost:8808
```

## Testing

```bash
RATE_PER_MIN=100 node tests/server.mjs 8808 8807 0.2 &
node tests/run.mjs
```

**49 automated checks** cover routing, masking (no personal detail in any request body), error states, history, remembered settings, keyboard shortcuts, the three interface languages, the 375 px layout and data saved by earlier versions. The manual test campaign on the live site and its fixes are in [docs/testing.md](docs/testing.md).

## Privacy

- **Sent to the AI**: the message and optional context, after masking personal details as `[phone 1]`, `[email 1]`, `[link 1]`, `[mention 1]` or `[wechat 1]`.
- **Never sent**: the masked details, history, phrasebook and settings. They stay in the browser.
- **Shared cache**: only messages with no context and nothing masked, kept 7 days.
- **Not caught by masking**: first names written in plain text; the page asks users to remove them.

Details: [docs/architecture.md](docs/architecture.md#privacy).

## Documentation

| Document | Contents |
|:--|:--|
| [Architecture](docs/architecture.md) | Translation pipeline, response schema, prompt rules, glossary, Worker security, privacy, configuration, free-tier budget |
| [Workflow design](docs/workflow-design.md) | Routing and reflection, the four tiers, before/after measurements |
| [Testing](docs/testing.md) | Automated checks and manual test results |

## Project structure

```
.
├── index.html            # The web app: UI, i18n, glossary, router, masking, rendering
├── worker.js             # Cloudflare Worker: proxy, shared cache, rate limit, logs
├── tests/
│   ├── server.mjs        # Local server: the page + the Worker with a simulated model
│   └── run.mjs           # 49 automated browser checks
├── docs/                 # Architecture, workflow design, testing, screenshots
├── LICENSE
└── README.md
```

## Roadmap

- [x] Three translation modes with slang decoding
- [x] Trilingual interface and glossary with instant answers
- [x] Free hosting with streaming
- [x] Routing, shared cache, review of hard cases, rate limit, request logs
- [x] Personal data masking, error states, remembered settings
- [ ] Native-speaker review of every glossary entry
- [ ] Grow the glossary to 150-300 entries from Wiktionary
- [ ] Use the previous message as automatic context (`111` after `收到请扣1`)
- [ ] Tune the routing rules on a week of real logs
- [ ] Hosting reachable from mainland China without a VPN

## Known limitations

- **Access from mainland China**: `github.io` and `workers.dev` are often slow or blocked without a VPN. Glossary answers still work offline. Hosting inside mainland China would require an ICP licence.
- **Model quality**: a free model is weaker on slang; the glossary only covers the terms it contains.
- **Shared daily quota**: 10,000 neurons a day for all users. The cache helps only when people send the same messages.
- **Masking**: first names written in plain text are not detected.
- **Approximate rate limit**: counters live in each Worker instance; enough to stop one person flooding the model, not a security control.
- **Freshness**: slang changes fast; the glossary needs a review every semester.

## Team

Built by **Group 11** for *MIS3011 Advanced AI for Business*, CUHK Shenzhen, Fall 2026.

**Amaya Garo** · **Faustine Lepauvre** · **Farida Benandrianina** · **Luc Zhan** · **Tiana Chérel-Robson**

<details>
<summary><b>Business case</b></summary>
<br>

| | |
|:--|:--|
| **Target users** | International and exchange students, student associations, university international offices |
| **Value proposition** | Understand group chats instantly, reply in the right tone, avoid cultural mistakes |
| **Differentiator** | A curated trilingual slang glossary; no open dataset aligns slang across FR, EN and ZH |
| **Cost structure** | $0 marginal cost today: everything runs on free tiers |
| **Growth options** | WeChat mini-program, partnerships with international offices, a premium tier with a stronger model and higher limits |

</details>

## Acknowledgements

- [Wiktionary](https://en.wiktionary.org/wiki/Category:Chinese_internet_slang) and [Wiktionnaire](https://fr.wiktionary.org/wiki/Cat%C3%A9gorie:Langage_SMS_en_fran%C3%A7ais) for slang references
- [CHIME](https://github.com/yuboxie/chime) (EMNLP 2025) for Chinese internet meme data
- [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/) and Zhipu AI's GLM-4.7-Flash
- Developed with [Claude](https://claude.ai) (Anthropic) as an AI pair programmer; AI-assisted commits are marked `Co-Authored-By`

## License

Code released under the [MIT License](LICENSE). Glossary content is partly derived from Wiktionary and shared under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
