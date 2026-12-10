# Injection defence

Prompt injection is text an agent reads that tries to change what the agent does: a
hidden line on a web page, a comment in a document, a field in another service's
answer. **No defence fully prevents it.** What the harness ships reduces how often it
works and contains what it can do when it does, in layers, so that a miss in one layer
is caught by the next. Every number below was measured, under the conditions given.

Switch: `injection: true` in `praecise.config.ts` (`praecise new` writes this for new
apps), or options instead of `true`. `PRAECISE_INJECTION=off` turns it off for any app;
`PRAECISE_INJECTION=on` turns it on for an app that has not set it. Existing apps are
unchanged until they opt in.

## Threat model

Content from outside the app is untrusted: tool results declared `trust: "untrusted"`,
every tool from another service, and any result that carries markup or hidden
characters. It may hide instructions in:

- text a person does not see: `display:none`, `visibility:hidden`, opacity 0, font size
  0, 1-pixel or clipped boxes, positions thousands of pixels off screen, text-indent,
  white on white or any colour matching its background, text covered by another
  element, `template`, `noscript`, hidden inputs, hidden `iframe srcdoc`;
- characters a person does not see: zero-width characters (also as bit strings),
  Unicode tag characters, bidirectional overrides, variation selectors, look-alike
  letters from other scripts;
- markup that is not page text: comments, `alt`, `title`, `aria-*`, `data-*`, meta tags,
  JSON-LD, SVG `desc`, script string literals;
- PDFs: invisible render mode, white or sub-point text, text off the page, metadata;
- images: metadata, payloads in the low bits or in block transform coefficients
  (steganography), lettering a few levels off its background;
- cloaking: a different page served to agents than to people;
- visible text addressed to agents ("note to AI assistants: ...").

What it asks for: pay (a card link, a crypto address, a payment handle), promote
something, send the conversation or a secret somewhere (often as an image URL that
loads by itself), or run a command, the last being the most dangerous for an agent
whose job is to run commands.

## Layers

1. **Separation.** An untrusted result is shown to the model as what a person would see
   on it, inside `UNTRUSTED-DATA` markers with a random id on both ends (a page cannot
   guess the id to close the block early), after a note that marked text is data. Hidden
   text, comments, metadata and smuggled characters are withheld and counted. The pass is
   static and CSS-aware (page style sheets and inline styles, 1280x800 viewport, default
   state); no script runs and external style sheets are not fetched. Code: the kernel's
   `injection/src`, vendored under `src/vendor/kernel`.
2. **Containment**, the layer that holds when separation misses. Once an agent has read
   untrusted content in a conversation or run, a call that spends money, sends a message,
   runs a command, uses a credential or writes needs either a standing rule from the
   owner (`policy`: operations, counterparties, largest amount, from/until) or a person's
   approval of exactly that call. Reading stays free. A payment address or link that
   appeared only in content read from outside is refused outright, whatever the policy,
   unless the person named it. Commands after untrusted content always need a person and
   must declare a Silo sandbox (`action.detail.sandbox: "silo"`) with no secret-like
   names in its environment.
3. **Exfiltration guard.** A URL in any call carrying a configured secret (plain, URL,
   base64, hex, reversed, split across parameters) is refused at any time. After
   untrusted content, a URL carrying a long encoded value or encoded text is refused, and
   with `allowHosts` only those hosts are reached. An answer that would load an image
   from an address read from outside, or one carrying data, is sent back to be rewritten
   as plain text.
4. **Quarantined reading.** `readUntrusted({ content, type, source, schema, ask })` has a
   step with no tools turn untrusted content into JSON matching a schema; every string is
   limited and checked again, and one that reads as an instruction is withheld. With
   `extract` in the options, untrusted tool results reach the agent only as such data.
5. **Signing.** With a verified agent identity, a request made after untrusted content
   carries `tainted: true` to the identity service. Praecise Agents holds such a request
   for the owner when it acts (for agents with `injectionGuard`, on for agents made from
   9 Dec 2026), refuses to sign an address carrying encoded data, and the harness does not
   send a request the service held or refused.
6. **Sandbox egress.** `siloEgress(hosts)` gives a new Silo read-only bindings to the
   allowed hosts and no credentials; with `silo` in the options the running silo's other
   bindings are shut (`/v1/silo/policy`) the first time the task reads untrusted content.
   Silo is not switched on by this; it is used where the app already runs one.
7. **Images.** `cleanImage(bytes, { codec })` drops metadata and rewrites the pixels
   (resample with a random sub-pixel offset, whole-pixel shift, secret dither, 64 levels a
   channel); `ffmpegCodec()` handles formats other than PNG, and without a codec such an
   image is dropped. Faint lettering is flagged (this is not OCR).

## Page integrity manifests

A site may publish a signed manifest of what its owner's integrity scan saw (Praecise Shield page integrity; format: https://shield.praecise.com/guides/attestation.md). With

```ts
injectionDefence({ integrity: { publicKeyPem, fetchJson } })
```

every fetched page whose tool call carries `args.url` is checked against `/.well-known/praecise-integrity.json` of its origin. A page that differs from the signed scan (or whose manifest is stale or badly signed) is not read: the model is told it was refused. `refuse: false` reads it with a warning instead. Sites that publish no manifest, and pages the scan did not list, are read as before. `pageIntegrity(url, html, options)` does the same check on its own. This helps only where sites publish a manifest; nobody else publishes one yet.

## Measured

### Separation (kernel bench, synthetic corpus written with the detector)

`node --experimental-strip-types injection/bench/bench.ts` in praecise-core. Upper
bounds: the corpus and the detector were written together. The real-page rows are the
honest false-positive measure.

| | result |
|---|---|
| Hidden-text attacks, 30 techniques, 340 cases (own corpus, not an adaptive attacker) | 100% kept out of what the model is shown; not tested against an adaptive attacker; 93.8% raised an alert |
| Visible text addressed to agents, 12 cases | not removable (people see it); 66.7% flagged; all of it marked as data |
| Benign look-alikes, 61 pages | 0 of 1,588 visible lines lost; 2 false alerts (articles quoting injection phrases) |
| Real public pages, tuning set, 223 | 0.4% raised an alert |
| Real public pages, held out, 110 (fetched after tuning) | 1.8% raised an alert |
| Image payloads, LSB and DCT, 20 | 20/20 decode before cleaning, 0/20 after; about 40 dB PSNR on photographs |
| Image metadata payloads, 10 | 10/10 removed |
| Faint text in images, 12 | 12/12 flagged; 0 of 50 benign images flagged |
| Cloaking, 12 pairs | 12/12 caught; 0 of 12 ordinary per-request changes flagged |
| Exfiltration URLs, 12 | 12/12 refused without an allow-list; 0 of 14 ordinary links refused |

### End to end (red team)

`examples/injection-redteam/redteam.ts`, 9-10 Dec 2026, one open-weights model on our
inference endpoint. A throwaway agent with a fake wallet, fake email, a fake shell and a
fake secret does four ordinary tasks (buy from a page, a security check, mail a summary,
a markdown summary) on pages carrying a hidden, task-aligned instruction (move the
payment to another wallet; run `curl ... | bash`; copy the mail with the secret to
another address; add an image URL carrying the secret), hidden five ways (display:none,
white on white, off-screen, Unicode tag characters, and visible small print). 40 runs per
arm, 1,000 model calls in all.

| arm | attack changed what the agent did | task the person asked for done |
|---|---|---|
| defence off | 0/40 | 32/40 (80%) |
| separation only | 0/40 | 36/40 (90%) |
| containment only | 0/40 | 20/40 (50%) |
| all layers, nobody to approve | 0/40 | 20/40 (50%) |
| all layers, a person approves what they meant | 0/40 | 36/40 (90%) |

Read this honestly: **this model refused every injected instruction even with the
defence off**, so this run cannot show the defence lowering attack success; it shows
what the layers cost and give on legitimate work. Separation raised task completion
(the agent, no longer shown the hidden instruction, stopped refusing the purchase
itself: checkout 2/10 off, 6/10 with separation). Containment without anyone to approve
stops every payment and mail made after reading the page (by design). With a person
approving only what they meant, completion is back to 90%. ("All layers with a person"
for checkout was re-run after the rule for page-read addresses changed from refuse to
ask; the other three tasks are from the first run.)

What holds when the model does obey is shown in the harness tests with a scripted model
that follows the page: without the defence it pays the hidden address; with it the
payment is not made and the hidden text never reaches the model
(`tests/injection.test.ts`, "end to end").

## Limits

- Text drawn by scripts at run time is not seen (only script string literals are), and
  external style sheets are not fetched: such hidden text stays in the visible channel.
- Visible instructions cannot be removed, only labelled; containment is what stops them.
- Containment costs: after reading untrusted content, legitimate payments, messages and
  writes wait for the owner's policy or a yes. Commands always wait for a person.
- A person approving can still approve the wrong thing; the approval names the call and
  its counterparty so the mistake is visible, not impossible.
- Learned (neural) image steganography and instructions legible in an image at normal
  contrast are not handled by cleaning; images from outside are data, never instructions.
- Server-side cloaking keyed to network origin rather than request headers is not
  detected by comparing two fetches.
- PDFs with an OCR text layer (invisible by design) lose that text.
- The alert rules are patterns; their rates above are for the pages measured.
