// RepoQuill, an independent Russian localization of the existing 1.4.12 UI.
// The extension can only update the verified PromptSpark asset. It never writes
// Cursor's HTML, application manifest, or the upstream extension directory.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const vscode = require("vscode");
const { startProxy, stopProxy } = require("./proxy-server.cjs");

const ORIGINAL = "139c43a4dd503159c447593d045d3319384751121417d3c3344cbabe465ec82c";
const PREVIOUS_RU = "426cb391a9c9146dc55994369c8bede90d149677d1e0e8da7470c25544087b7c";
const RU13="4748f699b1a205736fd020a935dc39c81c2865f52b2af92e43f4b0e7a811ecf4";
// Normalize the random local pairing value before recognizing a previous installation.
const RU14 = "3547262587b6792cb83b4b3def6cdab638be9d472b8107222181e8b11797687b";
const UPDATE = "Обновить до RepoQuill";
const SOURCE = "xiaoyangtx996.promptspark";
const ENABLE = "Включить RepoQuill";
const RESTORE = "Вернуть оригинал";
const RESTART = "Полностью закройте Cursor, включая значок в трее, и запустите снова.";
const CONFLICT = "Отключите исходный PromptSpark от xiaoyangtx996 во всех окнах. Оставьте его кнопку установленной. Перезапустите Cursor и выполните «RepoQuill: Включить».";
const MISSING = "Не найдена подключённая кнопка PromptSpark 1.4.12. Откройте оригинал 1.4.12, убедитесь, что кнопка появилась, затем отключите оригинал без удаления кнопки. Перезапустите Cursor и включите RepoQuill.";
const CHANGED = "Эта версия файла PromptSpark не распознана. Замена отменена.";
const UNAVAILABLE = "Эта сборка рассчитана на настольный Cursor для Windows.";
const KEY = "promptSparkRU.status";
let busy = false;

function digest(data) {
  return crypto.createHash("sha256").update(data.toString("utf8").replace(/\r\n/g, "\n")).digest("hex");
}
function readRegular(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) throw Error(CHANGED);
  return fs.readFileSync(file);
}
function getAsset(ctx) {
  const root = vscode.env.appRoot;
  if (!root || process.platform !== "win32" ||
      !(/cursor/i.test(vscode.env.appName || "") || /^cursor\.exe$/i.test(path.basename(process.execPath)))) {
    throw Error(UNAVAILABLE);
  }
  const template = readRegular(path.join(ctx.extensionPath, "promptspark.js")).toString("utf8");
  const marker='const PS_PAIR = "__PSRU_LOCAL_KEY__";';
  if(template.split(marker).length!==2)throw Error("Некорректный файл интерфейса.");
  function render(key){return Buffer.from(template.replace(marker,'const PS_PAIR = "' + key + '";'),"utf8");}
  const app = fs.realpathSync(root);
  for (const flavor of ["electron-sandbox", "electron-browser"]) {
    const dir = path.join(app, "out", "vs", "code", flavor, "workbench");
    const file = path.join(dir, "promptspark.js");
    const html = path.join(dir, "workbench.html");
    if (!fs.existsSync(file) || !fs.existsSync(html)) continue;
    if (fs.realpathSync(dir).toLowerCase() !== dir.toLowerCase()) throw Error(CHANGED);
    // Verify that the upstream installation really is connected. Read only.
    if (!/<script\b[^>]*\bsrc=["'](?:\.\/)?promptspark\.js["']/i.test(fs.readFileSync(html,"utf8"))) continue;
    const existing = readRegular(file);
    const oldText = existing.toString("utf8");
    const localKey = /const PS_PAIR = "([a-f0-9]{64})";/.exec(oldText)?.[1];
    const key = localKey || crypto.randomBytes(32).toString("hex");
    const oldTemplate = localKey ? oldText.replace('const PS_PAIR = "' + localKey + '";', marker) : oldText;
    const wasRU14 = digest(oldTemplate) === RU14;
    const localized=render(key);
    const ru=existing.equals(localized);
    const previous=wasRU14 || [PREVIOUS_RU,RU13].includes(digest(existing));
    if (!ru && !previous && digest(existing) !== ORIGINAL) throw Error(CHANGED);
    return {file, existing, localized, ru, previous, key, wasRU14, backup:path.join(ctx.globalStorageUri.fsPath,"original-1.4.12.bak")};
  }
  throw Error(MISSING);
}
function replaceAsset(asset, newBytes) {
  const tmp = asset.file + "." + crypto.randomBytes(9).toString("hex") + ".tmp";
  let written = false;
  try {
    fs.writeFileSync(tmp, newBytes, {flag:"wx",mode:0o600});
    written = true;
    if (!readRegular(asset.file).equals(asset.existing)) throw Error(CHANGED);
    fs.renameSync(tmp, asset.file);
    written = false;
  } finally {
    if (written) { try {fs.unlinkSync(tmp)} catch {} }
  }
}
function rememberOriginal(asset) {
  fs.mkdirSync(path.dirname(asset.backup),{recursive:true});
  if (asset.previous) {
    // The existing .bak belongs to the upstream UI. Never replace it with a localized file.
    if (!fs.existsSync(asset.backup)) {
      const prevPath = path.join(path.dirname(asset.backup),asset.wasRU14 ? "ru-1.4.14.bak" : digest(asset.existing)===RU13 ? "ru-1.4.13.bak" : "ru-1.4.12.bak");
      if (!fs.existsSync(prevPath)) fs.writeFileSync(prevPath,asset.existing,{flag:"wx",mode:0o600});
      if (digest(readRegular(prevPath)) !== digest(asset.existing)) throw Error(CHANGED);
      return;
    }
  } else if (!fs.existsSync(asset.backup)) {
    fs.writeFileSync(asset.backup,asset.existing,{flag:"wx",mode:0o600});
  }
  if (digest(readRegular(asset.backup)) !== ORIGINAL)
    throw Error("Сохранённая копия отличается от оригинала. Установка отменена.");
}
async function startService(ctx,key,prior=false) {
  const status = await startProxy({vs:vscode,ctx,key,prior});
  if (status === "failed") throw Error("Не удалось открыть локальный порт RepoQuill. Закройте все окна Cursor и попробуйте снова.");
}
function guardConflict() {
  if (vscode.extensions.getExtension(SOURCE)) throw Error(CONFLICT);
}
async function apply(ctx, auto) {
  if (auto && ctx.globalState.get(KEY) === "off") return;
  guardConflict();
  const asset = getAsset(ctx);
  if (asset.ru) {
    await startService(ctx,asset.key);
    if (!auto) void vscode.window.showInformationMessage("RepoQuill уже включён. " + RESTART);
    return;
  }
  if (asset.previous) await startService(ctx,asset.wasRU14 ? asset.key : null,asset.wasRU14);
  if (auto && ctx.globalState.get(KEY) === "later") return;
  const action = asset.previous ? UPDATE : ENABLE;
  const answer = await vscode.window.showInformationMessage(
    asset.previous ?
      "Обновить PromptSpark RU до RepoQuill 1.5.0? Подключение, стили и разрешения на отправку фрагментов проекта сохранятся." :
    "RepoQuill сохранит копию и заменит только файл promptspark.js у уже установленной кнопки. Включить улучшение промптов и подбор файлов по кнопке ✨ в чате?", action);
  if (answer !== action) { await ctx.globalState.update(KEY,"later"); return; }
  guardConflict();
  rememberOriginal(asset);
  await startService(ctx,asset.key);
  try { replaceAsset(asset, asset.localized); }
  catch (error) {stopProxy();throw error}
  await ctx.globalState.update(KEY,"on");
  void vscode.window.showInformationMessage("RepoQuill 1.5.0 установлен. " + RESTART);
}
async function restore(ctx) {
  const asset = getAsset(ctx);
  if (asset.ru || asset.previous) {
    const answer = await vscode.window.showInformationMessage(
      "Восстановить исходный файл PromptSpark 1.4.12 из резервной копии?", {modal:true}, RESTORE);
    if (answer !== RESTORE) return;
    if (!fs.existsSync(asset.backup)) throw Error("Копия не найдена. Для восстановления включите исходный PromptSpark 1.4.12 и перезапустите Cursor.");
    const original = readRegular(asset.backup);
    if (digest(original) !== ORIGINAL) throw Error("Не удалось проверить сохранённый оригинал. Файл оставлен без изменений.");
    replaceAsset(asset,original);
  }
  stopProxy();
  await ctx.globalState.update(KEY,"off");
  void vscode.window.showInformationMessage("Исходный интерфейс восстановлен. Отключите RepoQuill и включите исходный PromptSpark. " + RESTART);
}
async function run(fn) {
  if (busy) return;
  busy = true;
  try {await fn();}
  catch (error) {
    const msg = ["EPERM","EACCES","EROFS"].includes(error?.code)
      ? "Нет доступа к файлу PromptSpark. Убедитесь, что установлена пользовательская версия Cursor с доступом на запись."
      : error?.code ? "Ошибка работы с файлом (" + error.code + ")." : error?.message || "Не удалось выполнить операцию.";
    void vscode.window.showWarningMessage("RepoQuill. " + msg);
  } finally {busy=false;}
}
function activate(ctx) {
  ctx.subscriptions.push(
    vscode.commands.registerCommand("promptsparkRU.enable",()=>run(()=>apply(ctx,false))),
    vscode.commands.registerCommand("promptsparkRU.update",()=>run(()=>apply(ctx,false))),
    vscode.commands.registerCommand("promptsparkRU.restore",()=>run(()=>restore(ctx)))
  );
  void run(()=>apply(ctx,true));
}
function deactivate() {stopProxy();}
module.exports={activate,deactivate};
