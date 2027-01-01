---
description: Compare Nrgy 2.1 and 2.0 with 16 other libraries across 34 tasks. Explore Stock and Explicit times on Mac and Fedora.
aside: false
---

# Benchmarks

[js-reactivity-benchmark](https://github.com/transitive-bullshit/js-reactivity-benchmark/tree/b79242895c35307da995dd271d6f1b570472a826) · 34 tasks · Nrgy **2.1.0**, **2.0.0** and 16 other libraries.

[2.0 vs 2.1](./versions.md) · [Memory](./memory.md) · [Method](./method.md) · [Full PDF in Russian](/assets/benchmarks/js-reactivity-benchmark.pdf) · [CSV](/assets/benchmarks/results.csv)

<BenchmarkResults view="libraries" />

## What changes between modes?

**Stock** uses the standard adapters. **Explicit** lets a library subscribe
directly when the benchmark already knows the source. This applies to 17 of
the 34 tasks. The 17 tasks in group S use the same code in both runs.

Lower times are better. Compare builds within one system and mode. Each group score gives equal
weight to its tasks. The overall score gives equal weight to all 34 tasks.
The color scale uses the fastest of all 18 builds before rounding.
