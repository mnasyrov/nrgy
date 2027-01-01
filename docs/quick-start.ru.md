---
description: Установите @nrgyjs/core, запустите счётчик, вычислите значение через compute и подключите контроллер к компоненту React.
---

# Быстрый старт

## Установка

Для первых двух примеров достаточно ядра. Выполните команду в папке проекта.

```sh
npm install @nrgyjs/core
```

Сохраните первый пример в файле `counter.mjs` и запустите его командой
`node counter.mjs`. Можно также изменить код и выполнить его на этой странице.

## Ментальная модель

У Nrgy.js есть два основных слоя:

1. Реактивное ядро на базе `atom()`, `compute()` и `effect()`.
2. Слой контроллеров для выноса бизнес-логики из UI-компонентов.

Можно использовать только реактивный слой, а можно строить поверх него
контроллеры и view model.

## Первый реактивный пример

```js [counter.mjs]
import { atom, compute, syncEffect } from '@nrgyjs/core';

const count = atom(0);
const doubled = compute(() => count() * 2);
const sub = syncEffect(doubled, value => console.log(value));

count.set(1);
count.set(2);
sub.destroy();
```

В консоли последовательно появятся **0**, **2** и **4**. Функция `atom`
хранит счётчик, а `compute` возвращает его удвоенное значение. `syncEffect`
сразу передаёт начальное значение обработчику и вызывает его после каждой
записи. В конце `sub.destroy()` отменяет подписку.

Обычный `effect` вызывает обработчик асинхронно. Если сразу уничтожить
подписку, обработчик не успеет выполниться. Оставьте подписку активной
до завершения работы или используйте `syncEffect` для синхронной доставки.

## Первый пример контроллера

```ts
import { declareController, readonlyAtom } from '@nrgyjs/core';

export const CounterController = declareController(({ scope }) => {
  const count = scope.atom(0, { label: 'count' });

  return {
    state: {
      count: readonlyAtom(count),
    },
    increase: () => count.update((value) => value + 1),
    decrease: () => count.update((value) => value - 1),
  };
});

const controller = new CounterController();

controller.increase();
console.log(controller.state.count());

controller.destroy();
```

После вызова `increase()` в консоли появится **1**.

- `scope` владеет ресурсами, созданными логикой контроллера.
- Контроллер наружу отдаёт контракт, а не UI-специфичное состояние.
- `destroy()` освобождает ресурсы контроллера.

## Использование в React

В проекте на React 18 или новее установите интеграцию и используйте
`CounterController` из предыдущего примера.

```sh
npm install @nrgyjs/react
```

```tsx
import React from 'react';
import { useAtom, useController } from '@nrgyjs/react';

function CounterScreen() {
  const controller = useController(CounterController);
  const count = useAtom(controller.state.count);

  return (
    <button onClick={controller.increase}>
      Count: {count}
    </button>
  );
}
```

## Рекомендуемый путь изучения

1. Освоить примитивы из [Core](./core/README.ru.md).
2. Понять [Архитектуру](./architecture/README.ru.md).
3. Перейти к [MVVM и Controllers](./mvvm/README.ru.md).
4. Для приложения использовать [Интеграции](./integrations/README.ru.md)
   и [Рецепты](./recipes/README.ru.md).
