# План: виды тестов и критерии выбора в навыке testing

Статус: отложен. Решения по вопросам в конце не приняты.

Да, критериев не хватает. Сейчас навык говорит, что наборов тестов два: «unit — pure, stateless» и «integration — scenarios». А в самом harness их фактически около девяти, и о большинстве навык молчит. Ниже — что именно не так, черновик таблицы и три вопроса.

## Что не так в навыке сейчас

**Два уровня не описывают то, что есть.** В harness уже работают:

| Вид | У нас |
|---|---|
| модульные | `packages/**/*.test.ts` |
| сценарии | `tests/scenarios/` на стенде |
| smoke собранного пакета | `tests/smoke/golden-path.test.ts` — настоящий `bin/harness` |
| эталонные файлы | промпт, описания инструментов |
| экраны | `screens` с проверенными эталонами |
| совместимость форматов | фикстуры каждой версии каждого документа |
| правила кодовой базы | `boundaries`, `store-only`, `no-sleeps`, `docs` |
| платформа | VM-проверки NixOS и образа, размер образа, `check-keys.sh` по стеку |

Модель о них не знает. Поэтому план либо придумывает их заново, либо забывает.

**Нет правил выбора уровня.** Таблица типов требований хорошая, но она не говорит, каким видом теста покрывать каждый тип. Отсюда реальные ошибки: в одних местах одно и то же требование проверено и модульным тестом, и сценарием, в других не проверено нигде.

**Определение «unit — pure, stateless» неточное.** `DocumentFile` и замки проверяются на реальной файловой системе во временном каталоге, и это правильные модульные тесты. Граница проходит иначе: модуль в своём процессе со своими зависимостями, а подменяется только то, что за его границей.

**Два пункта «не тестируется» противоречат практике:**
- **observability.** Содержание логов не тестируется, а их контракт тестируется: id, которые проходят запрос насквозь, скрытые секреты (`logs.test.ts`).
- **design detail.** Его проверяют глазами, но где у проекта есть проверенные эталоны, их и сохраняют (`screens`).

## Черновик для навыка

Навык общий, для любого проекта, поэтому таблица в нём общая. Что из неё есть в конкретном проекте, указывается в проекте (для harness — в `AGENTS.md` и `testkit.md`).

**Kinds of tests**

| Kind | Proves | Runs against | Faked | Choose it for |
|---|---|---|---|---|
| **unit** | a rule or contract of one module over all its cases | the module in-process; its files in a temp dir | what lies beyond the module's boundary | business rules and their tables of cases; a module's failure modes; parsers, formats |
| **integration (scenario)** | a user scenario or a contract across parts and processes | the system assembled as in production | only what is outside the system: external APIs, the model, the clock | what a user does and observes; contracts between parts; failure modes as the user learns them |
| **end-to-end on the built artifact** | the shipped artifact starts and its golden path works | the build itself, real binaries and processes | external services | packaging, startup, wiring only the build assembles — few, the golden path |
| **golden output** | an output whose exact form is the requirement | the producing code | — | what a sensitive consumer reads: a prompt, a generated file, a reference; the diff reviewed |
| **visual baseline** | how a UI looks, against reviewed baselines | the real renderers | — | layout and design that are requirements; reviewed, never accepted blindly |
| **format compatibility** | data written by every released version still reads | decoders, migrations | — | every persisted format, every version |
| **property / fuzz** | an invariant over an input space too large to list | pure functions | — | parsers, decoders, merges, migrations |
| **code rule** | a rule of the code base itself | the sources | — | a project rule review would miss: dependency graph, forbidden calls |
| **platform** | the product in its real surroundings | a real OS, VM, terminal, image | nothing | install, services, keys through the stack; may need the operator — run on demand, named in the plan |
| **performance budget** | a cost bound that is a requirement | the real code on fixed data | — | "cost does not grow with X": a bound asserted, not a timing |

**Choosing the kind:**
- A requirement has one owning test, at the lowest level where it is observable the way its owner observes it: a user's outcome in a scenario, a module's rule in a unit.
- Fakes stand only at the system's boundary; a scenario never fakes the system's own parts.
- A failure mode is owned once: its handling by the unit, what the user learns of it by the scenario.
- Higher levels stay few: end-to-end covers the golden path, not cases.
- A test that cannot run in the default loop (the platform, the operator's hands) is still a test: written, runnable by one command, named in the plan's checks.

Плюс уточнения в «Not tested»:
- **observability:** «its content is not tested; its contracts (correlation ids, masked secrets) are».
- **design detail:** «…or kept by a reviewed baseline where the project has one».

## Вопросы

1. **Где что лежит.** Общая таблица в навыке, а в `AGENTS.md` или `docs/extending/testkit.md` — перечень того, что из неё есть в harness и где лежит. Так подходит?
2. **Property и fuzz.** У нас их нет, хотя кандидаты очевидны: `decode`/миграции документов, разбор JSONL-кадров протокола, `inventoryChanges`, `mergeWindowStates`. Вписать в навык и добавить в harness сразу, или пока только вписать?
3. **Performance budget.** Инвариант «Cost does not grow with a session» сейчас ничем не проверяется. Добавить проверку бюджета (например, стоимость отрисовки транскрипта не растёт с числом записей), или пока оставить только вид теста в таблице?
