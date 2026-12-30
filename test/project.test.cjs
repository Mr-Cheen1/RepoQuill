"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { collect } = require("../extension/project.cjs");

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "repoquill-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = await fs.realpath(temp);
  const write = async (relative, text) => {
    const filename = path.join(root, relative);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, text);
  };
  const editor = {
    env: {},
    window: { state: { focused: true } },
    workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: root } }] },
  };
  const scan = (draft = "Объясни задачу 07.") =>
    collect(editor, {}, draft, new AbortController().signal);
  return { write, scan, editor, root };
}

test("Номер, актуальная папка и правила проекта", async (t) => {
  const { write, scan } = await fixture(t);
  const task = "tasks/task_07_unicode_case.md";
  await write(task, "# Задача 07. Unicode");
  await write("tasks/task_70_other.md", "Другое задание");
  await write("completed/task_07_old.md", "Старая версия");
  await write("AGENTS.md", "Объясняй по шагам.");
  await write("go.mod", "module example/learn\ngo 1.24\n");
  await write("README.md", "Практика по Go");
  for (const draft of ["Объясни задачу 07.", "Задание №7", "Explain task 7"]) {
    const data = await scan(draft);
    assert.equal(data.ambiguous, false);
    assert.deepEqual(data.snippets.filter(s => s.path).map(s => s.path),
      [task, "AGENTS.md", "go.mod", "README.md"]);
  }
  await write(task, "# Задача 07. Обновлённое условие");
  assert.match((await scan()).snippets[0].text, /Обновлённое/);
});

test("Неоднозначный номер и явный путь", async (t) => {
  const { write, scan } = await fixture(t);
  await write("tasks/task_07_a.md", "Первая");
  await write("tasks/task_07_b.md", "Вторая");
  assert.equal((await scan()).ambiguous, true);
  const selected = await scan("Объясни задачу 07 из @tasks/task_07_b.md");
  assert.equal(selected.ambiguous, false);
  assert.deepEqual(selected.snippets.filter(s => s.kind === "task").map(s => s.text), ["Вторая"]);
  assert.equal((await scan("Задание 08")).missing, true);
});

test("Исключённые файлы и тестовые секреты не попадают в выборку", async (t) => {
  const { write, scan } = await fixture(t);
  await write("tasks/task_07_public.md", "Открытое задание");
  const rules = [".gitignore", ".repoquillignore", ".promptsparkignore", ".cursorignore", ".cursorindexingignore"];
  for (const [i, rule] of rules.entries()) {
    await write(rule, "tasks/*hidden" + i + ".md\n");
    await write("tasks/task_07_hidden" + i + ".md", "Скрытый текст");
  }
  await write("tasks/task_07_extra.md", ["password", "= EXAMPLE_ONLY"].join(" "));
  await write("tasks/task_07_binary.md", Buffer.from([1, 0, 3]));
  const result = await scan();
  assert.doesNotMatch(JSON.stringify(result), /Скрытый текст|EXAMPLE_ONLY/);
  assert.deepEqual(result.snippets.filter(s => s.kind === "task").map(s => s.text), ["Открытое задание"]);
});

test("Файлы недоверенной, неактивной или удалённой папки не читаются", async (t) => {
  const { write, scan, editor } = await fixture(t);
  await write("tasks/task_07.md", "Условие");
  editor.workspace.isTrusted = false;
  assert.deepEqual(await scan(), { reason: "untrusted" });
  editor.workspace.isTrusted = true;
  editor.window.state.focused = false;
  assert.deepEqual(await scan(), { reason: "inactive" });
  editor.window.state.focused = true;
  editor.env.remoteName = "ssh-remote";
  assert.deepEqual(await scan(), { reason: "remote" });
});

test("Правила RepoQuill и обратная совместимость", async (t) => {
  const { write, scan } = await fixture(t);
  await write("tasks/task_07.md", "Тестовое задание");
  await write("REPOQUILL.md", "Сначала приведи пример.");
  await write("PROMPTSPARK.md", "Учитывай правила курса.");
  assert.deepEqual((await scan()).snippets.filter(r => r.kind === "rules").map(r => r.path),
    ["REPOQUILL.md", "PROMPTSPARK.md"]);
});
