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
