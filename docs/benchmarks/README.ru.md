---
description: Сравнение Nrgy 2.1 и 2.0 с 16 другими библиотеками. Время выполнения 34 сценариев Stock и Explicit на Mac и Fedora.
aside: false
---

# Benchmarks

[js-reactivity-benchmark](https://github.com/transitive-bullshit/js-reactivity-benchmark/tree/b79242895c35307da995dd271d6f1b570472a826) · 34 сценария · Nrgy **2.1.0**, **2.0.0** и 16 других библиотек.

[2.0 и 2.1](./versions.ru.md) · [Память](./memory.ru.md) · [Методика](./method.ru.md) · [PDF](/assets/benchmarks/js-reactivity-benchmark.pdf) · [CSV](/assets/benchmarks/results.csv)

<BenchmarkResults view="libraries" />

## Чем отличаются режимы?

**Stock** использует штатные адаптеры. В **Explicit** библиотека может
подписаться напрямую, когда стенду уже известен источник. Это применимо
к 17 из 34 сценариев. Код 17 сценариев группы S одинаков в обоих запусках.

Чем меньше время, тем лучше. Сравнивайте сборки на одной системе в одном режиме. Внутри группы у каждого
сценария одинаковый вес. В общем итоге равные веса у всех 34 сценариев.
Цвет зависит от результата лучшей из 18 сборок до округления.
