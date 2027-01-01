---
description: Compare Nrgy 2.1 and 2.0 in milliseconds and percentages for each js-reactivity-benchmark task on macOS and Fedora.
aside: false
---

# Nrgy 2.0 vs 2.1

In Stock mode, the geometric mean of 34 task medians fell by **11.38% on Mac**.
On **Fedora** the difference was only **0.25%**, too small to draw a firm conclusion.

<BenchmarkResults view="versions" />

## How to interpret the results

On Fedora the 2.1 time was lower in 15 of 34 Stock tasks and 16 of 34
Explicit tasks. The size of each change matters. A few large improvements can
lower the geometric mean even when most tasks take longer.

The [memory tests](./memory.md) show another trade-off. Detaching a chain of
computations costs more than in 2.0. The new runtime releases cached buffers
in two cases where 2.0 retained them.

[All libraries](./README.md) · [Method and data](./method.md)
