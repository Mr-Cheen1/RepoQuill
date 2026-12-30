"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { inspect, install, remove } = require("../extension/integration.cjs");

const html = '\uFEFF<!DOCTYPE html>\r\n<html lang="ru"><head></head><body></body>\r\n<script type="module" src="./workbench.js"></script></html>\r\n';

function fixture(t, flavor = "electron-sandbox") {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "repoquill-")));
  t.after(() => fs.rmSync(temp, {recursive:true, force:true}));
  const appRoot = path.join(temp, "resources", "app");
  const dir = path.join(appRoot, "out", "vs", "code", flavor, "workbench");
  const file = path.join(dir, "workbench.html");
  const asset = path.join(dir, "repoquill.js");
  const product = path.join(appRoot, "product.json");
  const config = {appRoot, extensionPath:path.resolve(__dirname, "../extension"), storage:path.join(temp, "storage")};
  fs.mkdirSync(dir, {recursive:true});
  fs.writeFileSync(file, html);
  fs.writeFileSync(product, '{"checksums":{"file":"test"}}');
  return {plan:() => inspect(config), file, dir, asset, product, config};
}

for (const flavor of ["electron-sandbox", "electron-browser"]) {
  test("Чистая установка, повторный запуск и удаление в " + flavor, t => {
    const {plan, file, asset, product, config} = fixture(t, flavor);
    const start = plan();
    assert.equal(start.state, "new");
    assert.equal(fs.existsSync(config.storage), false);
    assert.equal(fs.existsSync(asset), false);
    assert.equal(fs.readFileSync(file,"utf8"), html);
    install(start);
    const enabled = plan();
    assert.equal(enabled.state, "ready");
    assert.equal(enabled.key, start.key);
    assert.match(enabled.key, /^[a-f0-9]{64}$/);
    const copy = path.join(enabled.folder, enabled.record.htmlHash + ".html.bak");
    assert.equal(fs.readFileSync(copy,"utf8"), html);
    assert.ok(fs.readFileSync(asset, "utf8").includes(start.key));
    install(enabled);
    assert.equal(plan().text.split('src="./repoquill.js"').length, 2);
    assert.ok(remove(plan()));
    assert.equal(fs.readFileSync(file, "utf8"), html);
    assert.equal(fs.existsSync(asset), false);
    assert.equal(fs.readFileSync(product, "utf8"), '{"checksums":{"file":"test"}}');
    assert.equal(remove(plan()), false);
  });
}

test("Удаление сохраняет независимые изменения редактора", t => {
  const {plan,file} = fixture(t);
  install(plan());
  fs.appendFileSync(file, "<!-- editor -->");
  remove(plan());
  assert.equal(fs.readFileSync(file,"utf8"), html + "<!-- editor -->");
});

test("После обновления редактора кнопка восстанавливается без дубликата", t => {
  const {plan,file,asset} = fixture(t);
  install(plan());
  fs.writeFileSync(file,html);
  assert.equal(plan().state,"repair");
  install(plan());
  fs.unlinkSync(asset);
  assert.equal(plan().state,"repair");
  install(plan());
  assert.equal(plan().state,"ready");
  remove(plan());
  assert.equal(fs.readFileSync(file,"utf8"),html);
});

test("Изменения после предпросмотра, неизвестные файлы и двойные подключения отклоняются", t => {
  const {plan,file,asset} = fixture(t);
  const first = plan();
  fs.appendFileSync(file,"<!-- update -->");
  assert.throws(() => install(first));
  assert.equal(fs.existsSync(asset),false);
  fs.writeFileSync(asset,"other");
  assert.throws(plan);
  assert.equal(fs.readFileSync(asset,"utf8"),"other");
  fs.unlinkSync(asset);
  fs.writeFileSync(file,html+html.replace("</body>",'<script src="./repoquill.js"></script></body>'));
  assert.throws(plan);
  fs.writeFileSync(file, "unrecognized");
  assert.throws(plan);
});

test("Жёсткая ссылка на другой файл отклоняется", t => {
  const {plan,asset,product} = fixture(t);
  fs.linkSync(product,asset);
  assert.throws(plan);
  assert.equal(fs.readFileSync(product,"utf8"),'{"checksums":{"file":"test"}}');
});

test("Ошибка записи состояния откатывает оба изменения и удаляет временные файлы", t => {
  const {plan,file,asset,dir} = fixture(t);
  const target = plan();
  const copy = fs.copyFileSync;
  t.mock.method(fs,"copyFileSync", (source,dest,mode) => {
    if (dest === target.recordFile) throw Error("simulated failure");
    return copy(source,dest,mode);
  });
  assert.throws(() => install(target), /simulated failure/);
  assert.equal(fs.readFileSync(file,"utf8"),html);
  assert.equal(fs.existsSync(asset),false);
  assert.deepEqual(fs.readdirSync(dir),["workbench.html"]);
  assert.ok(!fs.readdirSync(target.folder).some(name=>name.endsWith(".tmp")));
});

test("Пакет запускается самостоятельно и содержит все команды управления", () => {
  const pkg = require("../extension/package.json");
  assert.equal(pkg.publisher + "." + pkg.name, "mr-cheen1.repoquill");
  assert.deepEqual(pkg.extensionDependencies || [],[]);
  assert.deepEqual(pkg.contributes.commands.map(item=>item.command),
    ["repoquill.enable","repoquill.update","repoquill.disable"]);
  assert.ok(fs.readFileSync(path.resolve(__dirname, "../extension/repoquill.js"),"utf8")
    .includes('const SCRIPT_VERSION = "'+pkg.version+'";'));
});
