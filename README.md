# webai-guide

A grounded, tool-using guide for a web app. The model never computes anything itself: it asks the app for facts through tools, answers only from those facts, and asks the page to show what it explains. Every answer is checked before anyone sees it.

webai-guide is the generic half of Guruji, the voice guide on [Visual Astro](https://visualastro.in). It knows nothing about astrology. It runs on Sarvam 105B's tool calling. Any app that gives it tools and instructions gets the same loop.

```
webai-guide/
  src/
    index.js    exports
    loop.js     createAgent: start(), advance(), retry()
    tools.js    defineTool, tourTool, and the final tools: answer, clarify, outside, handover
    check.js    checkAnswer, checkTour, namesIn
    sarvam.js   sarvamChat: Sarvam chat completions with tool calling
    page.js     GuidePage.createPageActions, GuidePage.createTour (browser, plain <script>)
  test/
    guide.test.mjs
```

No dependencies. Node 18+ on the server, any modern browser for `page.js`. Run the tests with `npm test` inside the folder.

---

## The design in one picture

```
 page ── question + page state ──▶ server ── messages + tools ──▶ model
   ▲                                  │                              │
   │                                  │◀──── tool calls ─────────────┘
   │                                  │
   │   ◀── "need": what the page shows (a day's sky, the open match…)
   │   ── page data ──▶               │
   │                                  │── runs compute tools → facts with IDs ──▶ model (next step)
   │                                  │◀──── final tool call: answer + cited IDs
   │                                  │── checkAnswer ── fails? retry once ── still fails? plain answer from facts
   │◀── answer + page actions ────────┘
   └── applies page actions (only if the page is still where it was)
```

At most three model steps per question. Each step is a separate request, so no single request runs long.

## Principles

1. **The app computes, the model explains.** Scores, verdicts, dates and lookups come from the app's own code. The model chooses what to look up, picks the facts that matter for the question, connects them, and says it briefly. It never invents a number.
2. **Every fact has an ID, and every answer cites IDs.** The answer is a tool call (`answer`) with `sources`. A source the tools didn't return fails the check.
3. **Simulate first, then read.** When a question is about a different state of the page (another date, another profile, a match), the page moves there first and sends back what it now shows. The answer then always matches the screen.
4. **Show only what applies.** Tools return facts about this user, never the app's full rule list or catalogue. What the model never sees, it can't leak.
5. **The app owns money and limits.** Quotas, plans and sign-in live in the app. webai-guide never sees a database, a key or another user's data.
6. **Fail closed, but never empty.** A failed check gets one retry with the reason. If that fails too, the user gets a plain answer built from the same facts.

## Tools

A tool is plain data: a name, a description the model reads, JSON parameters, and a kind.

| Kind | Who runs it | Example |
| --- | --- | --- |
| `compute` | The app, on its server. Returns facts. | `get_reading(area)`, `get_planet(planet)` |
| `page` | The page, after the answer passes the check. Returns nothing to the model. | `open(view)`, `highlight(planet)` |
| `final` | Ends the question. Built in. | `answer`, `clarify`, `outside`, `handover` |

```js
import {defineTool} from './webai-guide/src/index.js';

const getReading = defineTool({
  name: 'get_reading', kind: 'compute',
  description: 'The user\'s birth reading for one life area. Use for "explain my reading".',
  parameters: {type: 'object', required: ['area'], properties: {area: {type: 'string', enum: AREAS}}},
});

const open = defineTool({
  name: 'open', kind: 'page',
  description: 'Open a page of the site, shown with your answer.',
  parameters: {type: 'object', required: ['view'], properties: {view: {type: 'string', enum: VIEWS}}},
  validate: ({view}) => VIEWS.includes(view) ? {view} : null,   // null = refused, never applied
});
```

The final tools:

| Tool | Meaning | What the app usually does |
| --- | --- | --- |
| `answer` | `{answer, sources}` | Check it, then show it |
| `clarify` | `{question}` | Ask the user; don't count it against a quota |
| `outside` | Not about this app | A short fixed line |
| `handover` | No tool can answer this | A short "I can't look that up yet" |
| `tour` | `{parts:[{section, text, sources}]}`, only when the app passes one | Check each part, then walk the page through them |

**Writing descriptions is most of the work.** The model picks tools by their descriptions. Say what the tool returns and give the user's own words for when to use it ("how is my day", "explain my reading"). If the model picks `outside` for real questions, the instructions are too vague about what's in scope.

## Facts

A compute tool returns facts:

```js
{id: 'period:Career:June 2027:verdict', text: 'Career in June 2027 reads Balanced on the period meter.',
 names: ['Ju'], verdict: 'Balanced'}
```

- `id`: stable and unique in this question; the model cites it.
- `text`: one plain English sentence. The model translates when it answers in another language.
- `names` (optional): IDs of the named things the text mentions (planets, signs, products). The checker refuses an answer that names something no cited fact names. `namesIn(text, entries)` tags them for you.
- `verdict` (optional): a fixed label from the app. The checker refuses an answer that states a different one. Apps usually add the verdict sentence themselves and tell the model not to state it.

## The loop

```js
import {createAgent, sarvamChat} from './webai-guide/src/index.js';

const agent = createAgent({
  complete: sarvamChat({key}),          // or any ({messages, tools, toolChoice}) => {toolCalls, content}
  tools: [getReading, getPeriod, open],
  instructions: 'You are Guruji… Always call a tool before answering…',
  maxSteps: 3,
});

let step = await agent.advance(agent.start({question, previousQuestion, context:{currentView, currentArea}}));
while (step.calls) {
  const results = await runYourTools(step.calls);        // [{id, facts}] or [{id, error}]
  step = await agent.advance(step.state, results);
}
// step.final: {kind:'answer', answer, sources, actions} | {kind:'clarify', question} | {kind:'outside'} | {kind:'handover'} | {kind:'unverified'}
```

- `step.state` is plain JSON. Store it between requests (a database row for a question in progress), and clear it when the question ends.
- `advance` throws `AgentError('results-mismatch')` if the results don't match the pending calls exactly.
- `retry(state, feedback)` asks once more after a failed check, offering only the final tools.
- At most 2 compute calls and 4 page actions per step.

### Tools that need the page

Some facts exist only in the browser: the sky the chart is showing, the match on screen, a list the page loaded. Visual Astro handles this in the app, outside webai-guide:

1. The model calls `get_period(date)`.
2. The server answers the page with a **need** (`{id, kind:'sky', date}`) instead of running the tool.
3. The page moves to that date and sends back what it shows.
4. The server checks that data for shape and range, runs the tool on it, and calls `advance`.

Page data only ever feeds that user's own answer. It is still validated, so a broken or tampered page can't put arbitrary text into a fact.

## Tours

A tour is the answer in a few parts, each tied to one section of the page. The page shows each part's section while that part is read or spoken, like an astrologer going through the charts with a family. Visual Astro uses it for "explain our match" (verdict, nakshatra porutham, findings, 7th house, timing…) and "walk me through my jathagam" (one part per life area).

```js
import {tourTool, checkTour} from './webai-guide/src/index.js';

const tour = tourTool({sections:['match.verdict', 'match.stars', 'match.seventh'], maxParts:7});
const agent = createAgent({complete, tools, instructions, tour});   // tour: null offers no tour tool
// step.final: {kind:'tour', parts:[{section, text, sources}], actions}
const result = checkTour({parts:final.parts, facts:state.facts, sections, sectionOf:fact => fact?.section,
  language, names, scripts, maxWordsPerPart:60});
```

- **Sections are the app's.** The model picks from a fixed list; it can't point anywhere else on the page.
- **Facts carry their section.** With `sectionOf`, each part must cite a fact of its own section, so the words always match what is on screen while they are read.
- **Every part is checked like an answer** (sources, numbers, names, language, length), plus: at least two parts, no repeats, known sections. `retry` works for tours too; the feedback can name the part.
- **Summaries stay answers.** The tool's description tells the model to use `answer` for "summarise it" or a narrow question.

In the browser:

```js
const tour = GuidePage.createTour({
  show: section => scrollToAndOutline(section),          // switch tab, scroll, outline
  speak: (part, index) => playClip(index),               // a promise: moves on when it settles; undefined: waits for next()
  onPart: (part, index, total) => drawControls(part, index, total),
  onEnd: () => hideControls(),
});
tour.play(reply.parts);  // tour.next(), tour.back(), tour.stop()
```

Visual Astro synthesizes one audio clip per part, in parallel, and counts the tour as one spoken reply.

## The answer check

```js
const result = checkAnswer({answer, sources, facts:state.facts, language,
  names, bands, scripts:{ta:/[\u0B80-\u0BFF]/u, hi:/[\u0900-\u097F]/u}, maxWords:120, allowedNumbers});
// {ok:true} | {ok:false, reason}
```

| Reason | Fails when |
| --- | --- |
| `empty`, `no-sources`, `unknown-source` | No answer, nothing cited, or a cited ID the tools never returned |
| `new-number` | A number or date that is in no cited fact (and not in the question) |
| `new-name` | A planet, sign or other named thing that no cited fact names |
| `verdict` | A verdict label that differs from the cited facts' verdict |
| `language` | The answer isn't in the requested script |
| `too-long` | More than `maxWords` words |

Numbers in Tamil and Devanagari digits count as numbers. Latin names match whole words; Indic names match inside words, because case endings attach to them.

## In the browser

```html
<script src="webai-guide/src/page.js"></script>
<script>
  const page = GuidePage.createPageActions({
    open: ({view}) => showView(view),
    highlight: ({planet}) => selectPlanet(planet),
  });
  // after the answer arrives:
  page.apply(reply.actions, {isCurrent: () => panelContext === contextWhenAsked});
</script>
```

Only registered actions run, and none run if the page has moved on (another profile, another question).

## Security model

| Concern | Where it's handled |
| --- | --- |
| Quotas, plans, sign-in | The app. Reserve the question before the first model call; count it once, when it's answered |
| Replayed or out-of-order steps | The app stores the state per question and session, and refuses a step it isn't waiting for. A retried step gets the same reply |
| Paid content | Inside the compute tools: the tool decides what this reader may see, whatever the model asks for |
| Prompt injection | Page text and names are passed as data. Page actions accept only known values (`validate`) |
| Leaking the rule set | Tools return only what applies to this user |
| Keys | Passed to `sarvamChat` by the app; never in state, facts or messages |

## Lessons from building Visual Astro's Guruji

- **Tool calling with Sarvam 105B works** (`sarvam-105b-conversations`, `tool_choice:"required"`): a tool call and a structured final answer each take under half a second.
- **Vague scope makes the model pick `outside`.** List what is always in scope, in users' own words, and say which tool covers each kind of question.
- **Don't let the model state verdicts.** Add the verdict sentence from the app's own number, and have the model explain why.
- **Read the screen, don't re-derive it.** Moving the page first and reading what it shows removed a whole class of "the answer says balanced but the meter says supportive" bugs.
- **Hand-written routing doesn't scale.** Regexes for intent in three languages kept misfiring. Tools plus good descriptions replaced about 700 lines of them.

## Not included

- The app's tools, instructions and storage. Visual Astro's own are private and not in this repository.
- Voice. Visual Astro uses Saaras for speech-to-text and Bulbul for speech alongside webai-guide.

## Licence

Copyright © 2026 Daev Mithran. All rights reserved. The code is published for reading and review; no licence to reuse it is granted.
