# pickaxe-md

Набор ESM-расширений для редактирования Markdown в CodeMirror 6. В режиме Live Preview редактор скрывает маркеры поддерживаемой разметки. Строки с курсором или выделением показывают исходник. Режим Source снимает все декорации библиотеки.

Единственный источник текста — документ CodeMirror. Библиотека не сериализует дерево Lezer, не загружает файлы и не зависит от фреймворка приложения.

## Установка из локального архива

В каталоге библиотеки выполните следующие команды. Для разработки подойдёт Node.js 26 с npm.

```sh
npm ci
npm test
npm pack
```

Команда `npm pack` запускает сборку и создаёт `pickaxe-md-0.1.0.tgz`. Пакет закрытый (`private: true`, `UNLICENSED`). Публикация в реестре не требуется.

В проекте приложения установите архив и зависимости примера, подставив путь к архиву.

```sh
npm install /path/to/pickaxe-md-0.1.0.tgz \
  @codemirror/state@6 @codemirror/view@6 @codemirror/language@6 \
  @codemirror/lang-markdown@6 @lezer/common@1 @lezer/markdown@1
```

Пакеты CodeMirror и `@lezer/common` объявлены как peer dependencies. Библиотека и приложение должны использовать один экземпляр каждого пакета CodeMirror.

## Пример

Для страницы с `<button id="mode">Source</button><div id="editor"></div>` подключите следующий модуль через сборщик приложения.

```ts
import { EditorView } from "@codemirror/view"
import { markdown } from "@codemirror/lang-markdown"
import { TaskList } from "@lezer/markdown"
import { livePreview, previewMode, setPreviewMode } from "pickaxe-md"
import { headings } from "pickaxe-md/headings"
import { inline } from "pickaxe-md/inline"
import { tasks } from "pickaxe-md/tasks"

const view = new EditorView({
  parent: document.querySelector<HTMLElement>("#editor")!,
  doc: "Вступление\n\n# План\n\n- [ ] Проверить **текст** и _курсив_",
  extensions: [
    markdown({ extensions: TaskList }),
    livePreview({ features: [headings, inline, tasks] }),
  ],
})

const button = document.querySelector<HTMLButtonElement>("#mode")!
button.onclick = () => {
  const next = previewMode(view.state) === "live" ? "source" : "live"
  view.dispatch({ effects: setPreviewMode.of(next) })
  button.textContent = next === "live" ? "Source" : "Live Preview"
}

export function readMarkdown() {
  return view.state.sliceDoc()
}

export function dispose() {
  button.onclick = null
  view.destroy()
}
```

При размонтировании вызовите `dispose()`. Чтобы открыть документ в Source, передайте `mode: "source"` в `livePreview`. Смена режима сохраняет выделение и историю правок. Подсветка синтаксиса и команды других расширений CodeMirror продолжают работать.

## Выбор возможностей

Ядро подключается один раз. Оно обходит дерево синтаксиса в видимой области и применяет только явно переданные правила. Для одних заголовков достаточно `[markdown(), livePreview({ features: [headings] })]` и соответствующих импортов. Парсер Markdown выбирает приложение.

| Импорт относительно пакета | Экспорт | Поведение |
| --- | --- | --- |
| `/headings` | `headings` | ATX-заголовки H1–H6, включая закрывающие решётки. Пустые заголовки остаются видимыми. |
| `/inline` | `inline` | Жирное выделение, курсив и строчный код, включая вложенное выделение. |
| `/tasks` | `tasks` | Заменяет маркеры задач чекбоксами, если парсер поддерживает `TaskList`. Щелчок заменяет один символ внутри скобок. В режиме `EditorState.readOnly` чекбоксы отключены. |

Для своего правила реализуйте тип `PreviewFeature` из ядра. Метод `decorate(node, state, ranges)` получает узел Lezer и добавляет в `ranges` строчные декорации CodeMirror. Не сохраняйте ссылку на курсор обхода дерева. Блочные виджеты и замена диапазонов с переносами строк этим механизмом не поддерживаются.

Стили задаются через `EditorView.baseTheme`. Приложение может переопределить классы `.cm-lp-heading`, `.cm-lp-h1`–`.cm-lp-h6`, `.cm-lp-strong`, `.cm-lp-em`, `.cm-lp-code` и `.cm-lp-task`.

## Сохранение и ограничения

- Для сохранения читайте `view.state.sliceDoc()`. Разметка незнакомых плагинов остаётся в тексте дословно. Если внутри неё Lezer распознаёт обычный Markdown, он может получить оформление.
- CodeMirror по умолчанию нормализует переводы строк до LF. Для файла с CRLF добавьте `EditorState.lineSeparator.of("\r\n")` из `@codemirror/state` при создании редактора. Смешанные окончания строк, кодировку и BOM контролирует приложение.
- Учитываются все курсоры и обе границы выделения. При редактировании многострочного выделения Markdown раскрываются оба его маркера. Для отмены правок подключите `history()` и команды отмены из `@codemirror/commands`.
- Таблицы, Wiki-ссылки, вложения и другие будущие возможности описаны в [плане проекта](https://github.com/illkle/pickaxe-md/blob/main/ROADMAP.md).
