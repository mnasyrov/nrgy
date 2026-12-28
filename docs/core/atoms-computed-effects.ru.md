# Atoms, Computed и Effects

## Назначение

Эта страница описывает три примитива, которые используются в Nrgy.js чаще
всего.

## Atom

`atom()` хранит изменяемое реактивное состояние.

```ts
import { atom } from '@nrgyjs/core';

const userName = atom('Alice', { label: 'userName' });

userName.set('Bob');
userName.update((value) => value.trim());
```

Можно также переопределить equality и cleanup-поведение:

```ts
import { atom } from '@nrgyjs/core';

const user = atom(
  { id: '1', name: 'Alice' },
  {
    equal: (a, b) => a.id === b.id && a.name === b.name,
    onDestroy: () => {
      console.log('user atom destroyed');
    },
  },
);
```

Важные свойства:

- Атом является функцией. Чтобы прочитать значение, нужно вызвать его.
- Source atom имеет `set()`, `update()`, `mutate()` и `destroy()`.
- `withUpdates()` позволяет описать именованные update helpers поверх atom.
- По умолчанию `atom()` и `compute()` сравнивают значения через `Object.is`.
  Для объектов это сравнение по ссылке. Свой способ сравнения можно задать
  через `equal`.
- Cleanup можно привязать через `onDestroy`.

Atom подходит для состояния, которое меняется во времени и должно наблюдаться
другими частями системы.

Если несколько обновлений образуют стабильное API, `withUpdates()` позволяет
сделать его явным:

```ts
const count = atom(0).withUpdates({
  increase: (value, step: number = 1) => value + step,
  decrease: (value, step: number = 1) => value - step,
});

count.updates.increase();
count.updates.decrease(2);
```

С версии 2.1 доступна и отдельная функция. Она возвращает представление
с собственными действиями. Представление и исходный атом разделяют
значение и время жизни.

```ts
import { atom, withUpdates } from '@nrgyjs/core';

const source = atom(2);
const counter = withUpdates(source, {
  add: (value, by: number) => value + by,
});

counter.updates.add(3);
counter(); // 5
source(); // 5
```

## Compute

`compute()` создаёт производный atom из других atoms.

```ts
import { atom, compute } from '@nrgyjs/core';

const price = atom(100);
const quantity = atom(2);
const total = compute(() => price() * quantity(), { label: 'total' });
```

`compute()` использует динамический трекинг зависимостей. Он подписывается на
те atoms, которые действительно были прочитаны во время выполнения вычисления.

```ts
const mode = atom<'price' | 'quantity'>('price');
const selected = compute(() => {
  return mode() === 'price' ? price() : quantity();
});
```

В этом примере активная зависимость может меняться между запусками. Поэтому
вычисление должно оставаться чистым и детерминированным.

### На что влияет сравнение

Если в `set()` или `update()` новое значение равно прежнему, атом сохраняет
прежнее значение и не инициирует обновление. При изменении данных создайте
новый объект или явно сообщите об изменении на месте через `mutate()`.

У вычисляемого значения `equal` сравнивает результат **после** вычисления.
Если сравнение вернуло `true`, сохраняются прежнее значение и его версия.
Прямые эффекты не получают уведомление об изменении значения. Зависимое
вычисление при этом может выполниться. Например, `compute(() => count() % 2)`
сохраняет результат при переходе счётчика с 1 на 3. Не полагайтесь на
конкретное число вызовов вычисления.

Правила для `compute()`:

- Оставлять выражение чистым.
- Не записывать значения в атомы во время вычисления.
- Делать вычисление быстрым.
- Не перегружать `compute()` тяжёлыми сортировками и большими преобразованиями,
  если это можно организовать в другом слое.

### Запись внутри `compute()`

`runAsUntracked()` приостанавливает отслеживание зависимостей для текущего
наблюдателя на время синхронного выполнения переданной функции. Даже при
вложенных вызовах внутри `compute()` сохраняется запрет на запись.
Попытка записи в действующий атом вызывает `AtomUpdateError`.

Если раньше вычисление вызывало `runAsUntracked(() => target.set(value))`,
возвращайте из него `value`, а запись перенесите в обработчик события
или в отдельный эффект. Вне вычисления `runAsUntracked()` разрешает запись.
Если целевой атом должен обновляться синхронно, используйте `syncEffect()`.

```ts
import { atom, compute, syncEffect } from '@nrgyjs/core';

const count = atom(1);
const doubled = compute(() => count() * 2);
const target = atom(0);
const subscription = syncEffect(doubled, (value) => target.set(value));

count.set(2);
target(); // 4
```

Когда эффект больше не нужен, вызовите `subscription.destroy()`.

Почему внутри `compute()` запрещены записи в state:

- это ломает разделение между derivation и effects
- это может создавать нестабильные или циклические графы обновлений
- это усложняет модель dependency tracking
- это превращает чистую фазу чтения в скрытое выполнение workflow

## Effect

`effect()` реагирует на изменения atoms или computed atoms.

```ts
import { atom, effect } from '@nrgyjs/core';

const count = atom(0);

const subscription = effect(count, (value) => {
  console.log('Count changed:', value);
});

count.set(1);
subscription.destroy();
```

По умолчанию `effect()` работает отложенно. `syncEffect()` выполняется в
синхронной очереди.

```ts
import { atom, effect, syncEffect } from '@nrgyjs/core';

const value = atom(0);

effect(value, (next) => {
  console.log('deferred', next);
});

syncEffect(value, (next) => {
  console.log('sync', next);
});

value.set(1);
```

`effect()` нужен для:

- логирования
- синхронизации с внешними системами
- запуска асинхронной работы
- обновления UI-адаптеров

`syncEffect()` стоит использовать только там, где действительно нужна
синхронная реакция и понятен порядок выполнения.

Модель выполнения:

- создание эффекта обычно вызывает initial run, чтобы подписчик сразу увидел
  текущее значение
- `effect()` обычно наблюдается после завершения текущего синхронного update
  flow
- `syncEffect()` реагирует в синхронной очереди
- batched updates позволяют отложенным эффектам увидеть финальное согласованное
  состояние
- первый запуск эффекта является частью setup подписки, если иное не задано
  его опциями

## Как выбирать примитив

Нужно задавать три вопроса:

- Это изменяемое состояние? Значит `atom()`.
- Это чистое производное значение? Значит `compute()`.
- Это реакция с сайд-эффектом? Значит `effect()`.

## Частые ошибки

- Изменение состояния внутри `compute()`.
- Использование `compute()` как места для async workflow.
- Хранение больших объектов без явной стратегии destruction.
- Использование effects как замены доменному моделированию.
- Использование `syncEffect()` по умолчанию без реальной необходимости в
  строгом порядке.
- Перенос workflow в UI-код вместо контроллеров.
