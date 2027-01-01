---
description: Compare peak RSS, unsubscribe time, memory per atom and retained compute buffers in Nrgy 2.1 and 2.0.
aside: false
---

# Memory and lifecycle

Peak RSS includes the Node.js runtime, the loaded library, the graph and
temporary allocations. It measures the whole process. The separate tests
below measure retained buffers, unsubscribe time and heap per graph.

<BenchmarkResults view="memory" />

## What the difference means

On Mac, the first unsubscribe from a 12-node chain took **396 ns** in 2.1
and **14 ns** in 2.0. The extra work tracks detached results so that the
runtime can release them when the source is destroyed. The computations
along a single chain can share one atom's bookkeeping.
A reader at the sixth node changes this path.

The buffer test keeps references to the computed readers. It checks for
retention before any new read. Zero means the original buffers were released.
The computation can allocate a fresh buffer on the next read. Results depend
on the graph shape, engine and garbage collector.

[Method and data](./method.md) · [Library comparison](./README.md)
