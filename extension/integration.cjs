// Reversible UI setup. The only possible targets are the editor's chat
// integration script and, on a fresh install, one marked block in workbench.html.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const {legacyUI, legacySlot, knownPrevious} = require("./compat.cjs");

const FILENAME = "repoquill.js";
const TAG = '<!-- RepoQuill:begin --><script defer src="./repoquill.js"></script><!-- RepoQuill:end -->';
const MARK = 'const RQ_PAIR = "__REPOQUILL_LOCAL_KEY__";';
const CHANGED = "Файл интерфейса изменился. RepoQuill не будет заменять неизвестный файл.";
const hash = data => crypto.createHash("sha256").update(data).digest("hex");
const same = (a,b) => a === b || (Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.equals(b));

function read(file, optional = false) {
  let st;
  try { st = fs.lstatSync(file); }
  catch (error) {
    if (optional && error.code === "ENOENT") return null;
    throw error;
  }
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 4 * 1024 * 1024) throw Error(CHANGED);
  return fs.readFileSync(file);
}

function workbench(appRoot) {
  const root = fs.realpathSync(appRoot);
  for (const flavor of ["electron-sandbox", "electron-browser"]) {
    const dir = path.join(root, "out", "vs", "code", flavor, "workbench");
    const html = path.join(dir, "workbench.html");
    if (!fs.existsSync(html)) continue;
    if (path.relative(dir, fs.realpathSync(dir)) !== "") throw Error(CHANGED);
    return {html,dir};
  }
  throw Error("В этой установке Cursor не найден файл workbench.html. Проверьте настольную версию редактора.");
}

// Compute the exact effect without writing. Re-check the same bytes after confirmation.
function inspect({appRoot, extensionPath, storage}) {
  const {html, dir} = workbench(appRoot);
  const bytes = read(html);
  const text = bytes.toString("utf8");
  if (!Buffer.from(text).equals(bytes) || !/<html\b/i.test(text) || !/<\/html\s*>/i.test(text))
    throw Error("Неизвестный формат интерфейса Cursor. Файлы оставлены без изменений.");
  const old = legacySlot(text);
  const tagged = text.includes(TAG);
  const without = tagged ? text.replace(TAG, "") : text;
  if ((old && tagged) || /RepoQuill:(?:begin|end)|<script\b[^>]*\brepoquill\.js\b/i.test(without))
    throw Error(CHANGED);
  const script = path.join(dir, old ? legacyUI : FILENAME);
  const current = read(script, true);
  const template = read(path.join(extensionPath, FILENAME)).toString("utf8");
  if (template.split(MARK).length !== 2) throw Error("Файл интерфейса RepoQuill повреждён.");
  const keyMatch = current?.toString("utf8").match(/const RQ_PAIR = "([0-9a-f]{64})";/);
  const key = keyMatch?.[1] || crypto.randomBytes(32).toString("hex");
  const next = Buffer.from(template.replace(MARK, 'const RQ_PAIR = "' + key + '";'));
  const ready = same(current,next) && (old || tagged);
  const identifier = hash(path.resolve(script)).slice(0,32);
  const folder = path.join(storage, "ui", identifier);
  const recordFile = path.join(folder, "installed.json");
  const saved = read(recordFile, true);
  const record = saved ? JSON.parse(saved.toString("utf8")) : null;
  const tracked = !!(keyMatch && record?.scriptHash === hash(current));
  const previous = old && knownPrevious(current);
  if (old && !current) throw Error("Файл предыдущей кнопки отсутствует. Восстановите интерфейс Cursor.");
  if (current && !same(current,next) && !tracked && !previous) throw Error(CHANGED);
  const state = ready ? "ready" : previous ? "migrate" : (current || tagged) ? "repair" : "new";
  return {state, html, dir, bytes, text, script, current, next, key, old, tagged, folder, recordFile, saved, record};
}

function replace(file, expected, next) {
  if (!same(read(file,true),expected)) throw Error(CHANGED);
  if (same(expected,next)) return;
  if (next === null) {
    fs.unlinkSync(file);
    return;
  }
  const tmp = file + "." + crypto.randomBytes(9).toString("hex") + ".tmp";
  let written = false;
  try {
    fs.writeFileSync(tmp, next, { flag:"wx", mode:0o600 });
    written = true;
    if (!same(read(file,true),expected)) throw Error(CHANGED);
    if (expected === null) {
      // Exclusive create protects any unrelated file that appeared during setup.
      fs.copyFileSync(tmp,file,fs.constants.COPYFILE_EXCL);
    } else {
      fs.renameSync(tmp,file);
      written = false;
    }
  } finally {
    if (written) { try {fs.unlinkSync(tmp);} catch {} }
  }
}

function commit(changes) {
  const done = [];
  try {
    for (const [file,before,after] of changes) {
      replace(file,before,after);
      if (!same(before,after)) done.push([file,after,before]);
    }
  } catch (error) {
    let rolledBack = true;
    for (const item of done.reverse()) {
      try { replace(...item); } catch { rolledBack = false; }
    }
    if (!rolledBack) throw Error("Откат выполнен частично. Проверьте файлы интерфейса и резервную копию RepoQuill.");
    throw error;
  }
}

function backup(folder, bytes, ext) {
  const digest = hash(bytes);
  const file = path.join(folder,digest+ext);
  if (!fs.existsSync(file)) fs.writeFileSync(file,bytes,{flag:"wx",mode:0o600});
  if (!read(file).equals(bytes)) throw Error("Копия интерфейса не прошла проверку. Установка отменена.");
  return digest;
}

function install(plan) {
  if (plan.state === "ready") return;
  if (!same(read(plan.html),plan.bytes) || !same(read(plan.script,true),plan.current)) throw Error(CHANGED);
  fs.mkdirSync(plan.folder,{recursive:true});
  if (path.relative(path.resolve(plan.folder),fs.realpathSync(plan.folder))!=="") throw Error(CHANGED);
  const oldHash = plan.old
    ? plan.state === "migrate" ? backup(plan.folder,plan.current,".js.bak") : plan.record?.oldHash
    : null;
  if (plan.old && !oldHash) throw Error("Не найдена резервная копия прежней кнопки.");
  let target = plan.text;
  if (!plan.old && !plan.tagged) {
    const position = target.search(/<\/body\s*>/i);
    const at = position >= 0 ? position : target.search(/<\/html\s*>/i);
    target = target.slice(0,at) + TAG + target.slice(at);
  }
  const original = Buffer.from(plan.tagged ? plan.text.replace(TAG,"") : plan.text);
  const saved = Buffer.from(JSON.stringify({
    scriptHash:hash(plan.next), htmlHash:backup(plan.folder,original,".html.bak"), oldHash,
  }));
  commit([
    [plan.script,plan.current,plan.next],
    [plan.html,plan.bytes,Buffer.from(target)],
    [plan.recordFile,plan.saved,saved],
  ]);
}

function remove(plan) {
  if (plan.state === "new" || plan.state === "migrate") return false;
  let previous = null;
  if (plan.old) {
    const oldHash = plan.record?.oldHash;
    if (!/^[a-f0-9]{64}$/.test(oldHash || "")) throw Error("Не найдена резервная копия прежней кнопки.");
    previous = read(path.join(plan.folder,oldHash+".js.bak"),true);
    if (!previous || hash(previous)!==oldHash || !knownPrevious(previous)) throw Error("Не удалось проверить сохранённую копию. Изменения отменены.");
  }
  // Remove only our block, preserving unrelated changes and future editor updates.
  const neutral = Buffer.from(plan.text.replace(TAG,""));
  commit([
    [plan.html,plan.bytes,neutral],
    [plan.script,plan.current,previous],
    [plan.recordFile,plan.saved,null],
  ]);
  return true;
}

module.exports={inspect,install,remove};
