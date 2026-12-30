// Migration only. Nothing here is loaded or downloaded from another extension.
"use strict";
const crypto = require("node:crypto");

const legacyUI = "promptspark.js";
const legacyIDs = ["local-ru.promptspark-ru", "xiaoyangtx996.promptspark"];
const known = new Set([
  "139c43a4dd503159c447593d045d3319384751121417d3c3344cbabe465ec82c",
  "426cb391a9c9146dc55994369c8bede90d149677d1e0e8da7470c25544087b7c",
  "4748f699b1a205736fd020a935dc39c81c2865f52b2af92e43f4b0e7a811ecf4",
  "3547262587b6792cb83b4b3def6cdab638be9d472b8107222181e8b11797687b",
  "6791e41a5bfb073d67198962d84f649083b6eaf5c08bea52ed7e06e145ee92eb",
]);

function knownPrevious(bytes) {
  if (!bytes) return false;
  const text = bytes.toString("utf8").replace(/\r\n/g, "\n")
    .replace(/const PS_PAIR = "[a-f0-9]{64}";/, 'const PS_PAIR = "__PSRU_LOCAL_KEY__";');
  return known.has(crypto.createHash("sha256").update(text).digest("hex"));
}

function legacySlot(html) {
  const sources = [...html.matchAll(/<script\b[^>]*\bsrc=["'](?:\.\/)?promptspark\.js["'][^>]*>/gi)];
  if (sources.length > 1) throw Error("Найдено несколько прежних кнопок. Изменения отменены.");
  return sources.length === 1;
}

module.exports = {legacyIDs, legacyUI, legacySlot, knownPrevious};
