// RepoQuill for Cursor on Windows. Local integration is an explicit user choice.
"use strict";
const path = require("node:path");
const vscode = require("vscode");
const { inspect, install, remove } = require("./integration.cjs");
const { legacyIDs } = require("./compat.cjs");
const { startProxy, stopProxy } = require("./proxy-server.cjs");

const STATUS = "repoquill.status";
const RESTART = "Полностью закройте Cursor, включая значок в трее, и запустите снова.";
const INTRO = "RepoQuill встроит кнопку ✨ в чат Cursor. Для этого нужны права на запись в каталог редактора.";
const CONFIRM = "Включить RepoQuill";
const RESTORE = "Отключить кнопку";
let busy = false;

function options(ctx) {
  if (process.platform !== "win32" || !vscode.env.appRoot ||
      !(/cursor/i.test(vscode.env.appName || "") || /^cursor\.exe$/i.test(path.basename(process.execPath)))) {
    throw Error("RepoQuill рассчитан на настольный Cursor для Windows.");
  }
  return {appRoot:vscode.env.appRoot, extensionPath:ctx.extensionPath, storage:ctx.globalStorageUri.fsPath};
}

function guard() {
  if (legacyIDs.some(id=>vscode.extensions.getExtension(id))) {
    throw Error("Активна предыдущая версия кнопки. Отключите её в разделе расширений во всех окнах, перезапустите Cursor и выполните «RepoQuill: Включить кнопку в чате».");
  }
}

async function start(ctx,key) {
  const result = await startProxy({vs:vscode,ctx,key});
  if (result==="failed") throw Error("Локальная служба занята. Закройте все окна Cursor и откройте проект заново.");
}

async function enable(ctx,auto) {
  const status=ctx.globalState.get(STATUS);
  if (auto && status==="off") return;
  guard();
  const config=options(ctx);
  const plan=inspect(config);
  if (plan.state==="ready") {
    await start(ctx,plan.key);
    if (!auto) void vscode.window.showInformationMessage("RepoQuill уже подключён. "+RESTART);
    return;
  }
  if (auto && status==="later") return;
  const details = plan.old
    ? "Найдена прежняя кнопка. RepoQuill сохранит копию её скрипта и заменит только этот скрипт."
    : "Будет сохранена резервная копия, добавлен repoquill.js и подключён в workbench.html. Cursor может предупредить об изменении файлов. Проверки целостности останутся включёнными.";
  const choice=await vscode.window.showInformationMessage(INTRO, {
    modal:true, detail:details+"\n\nУдалить интеграцию можно командой «RepoQuill: Отключить кнопку в чате». При первом улучшении с файлами вы сможете проверить фрагменты перед отправкой провайдеру.",
  }, CONFIRM);
  if (choice!==CONFIRM) {
    await ctx.globalState.update(STATUS,"later");
    return;
  }
  guard();
  await start(ctx,plan.key);
  try {install(plan);}
  catch (error) {stopProxy();throw error;}
  await ctx.globalState.update(STATUS,"on");
  void vscode.window.showInformationMessage("RepoQuill 2.0.0 подключён. "+RESTART);
}

async function disable(ctx) {
  const plan=inspect(options(ctx));
  if (plan.state!=="new" && plan.state!=="migrate") {
    const message = plan.old ? "Восстановить прежнюю кнопку из резервной копии?" :
      "Удалить кнопку RepoQuill и её подключение из интерфейса Cursor?";
    if (await vscode.window.showWarningMessage(message,{modal:true},RESTORE)!==RESTORE) return;
    remove(plan);
  }
  stopProxy();
  await ctx.globalState.update(STATUS,"off");
  void vscode.window.showInformationMessage("Интеграция RepoQuill отключена. "+RESTART);
}

async function run(action) {
  if (busy) return;
  busy=true;
  try {await action();}
  catch (error) {
    const message = ["EPERM","EACCES","EROFS"].includes(error?.code)
      ? "У текущего пользователя нет прав на запись. Проверьте права на папку установки Cursor."
      : error?.code ? "Ошибка работы с файлами ("+error.code+")." : error?.message || "Не удалось выполнить операцию.";
    void vscode.window.showWarningMessage("RepoQuill. "+message);
  } finally {busy=false;}
}

function activate(ctx) {
  ctx.subscriptions.push(
    vscode.commands.registerCommand("repoquill.enable",()=>run(()=>enable(ctx,false))),
    vscode.commands.registerCommand("repoquill.update",()=>run(()=>enable(ctx,false))),
    vscode.commands.registerCommand("repoquill.disable",()=>run(()=>disable(ctx)))
  );
  return run(()=>enable(ctx,true));
}
function deactivate() {stopProxy();}
module.exports={activate,deactivate};
