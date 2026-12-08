# Multi-hop questions

Synthetic documents about an invented company, too big for the prompt, and twenty
questions needing one, two or three sections, or none that exist.

```sh
npm run build
node examples/multi-hop/evaluate.ts                          # stand-in model, free
HOPS_EVAL_MODELS=models.json node examples/multi-hop/evaluate.ts   # your endpoint, costs money
```

It compares reading with `read_knowledge`, one plain search, and `hops: true`: right
answers, answers citing exactly the sections that hold them, model calls, tokens and time.
The stand-in reads perfectly and knows each question's steps, so its accuracy says only
that the passages arrive; compare costs with it, not quality.

## Measured on a real model

`qwen4-35b-a3b`, 8 December 2026, one run, 20 questions an arm, documents too big for the prompt.
Calls, input tokens and seconds are means per question.

| Arm | Questions | Right | Cited right | Calls | Input tokens | Seconds |
|---|---|---|---|---|---|---|
| reading (today) | one-hop | 4/4 | 4/4 | 2.0 | 5594 | 11.2 |
| reading (today) | multi-hop | 12/12 | 12/12 | 2.4 | 7367 | 14.4 |
| reading (today) | unanswerable | 4/4 | | 1.0 | 2696 | 5.7 |
| one search | one-hop | 4/4 | 4/4 | 1.0 | 549 | 5.7 |
| one search | multi-hop | 1/12 | 0/12 | 1.0 | 559 | 5.8 |
| one search | unanswerable | 2/4 | | 1.0 | 554 | 5.8 |
| `hops` | one-hop | 4/4 | 4/4 | 2.0 | 5836 | 12.2 |
| `hops` | multi-hop | 12/12 | 10/12 | 4.0 | 7690 | 20.9 |
| `hops` | unanswerable | 3/4 | | 1.0 | 2817 | 5.5 |

The one unanswerable question counted wrong for `hops` said the documents do not state it,
without the words the score looks for. The two citation misses are answers that left out a source.

`hops` stays off by default: turning it on needed ten points more on multi-hop with no one-hop loss,
and reading was already at the top. The set is small and its headings name what is in each section,
which suits reading; it does not say how either does on documents whose headings do not.
