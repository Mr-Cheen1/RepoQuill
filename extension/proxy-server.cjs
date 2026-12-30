// Host transport for RepoQuill. Only the editor may submit a JSON model
// request. No settings, keys or prompts are served or logged by this service.
"use strict";
const http = require("node:http");
const net = require("node:net");
const crypto = require("node:crypto");
const {collect,isCurrent}=require("./project.cjs");
const HOST = "127.0.0.1";
let owner=null;
const VERSION = "1.4.12-ru.1";
const SERVICE = "promptspark-ru";
const ORIGINS = new Set(["vscode-file://vscode-app","cursor-file://cursor-app","cursor-file://vscode-app","vscode-file://cursor-app"]);
const MAX = 4*1024*1024;
let server=null;
let starting=null;

function send(res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
  res.end(JSON.stringify(value));
}
function fail(res,status,message) {
  send(res,status,{ok:false,error:message});
}
function isPublicHost(host) {
  const name = host.toLowerCase().replace(/\.$/,"");
  if (name.startsWith("[") || !name.includes(".") || /(?:^|\.)(?:localhost|local|internal|lan|home)$/.test(name)) return false;
  if (!net.isIP(name)) return true;
  const [a,b]=name.split(".").map(Number);
  return !(a===0 || a===10 || a===127 || (a===100 && b>=64 && b<=127) ||
         (a===169 && b===254) || (a===172 && b>=16 && b<=31) ||
         (a===192 && b===168) || a>=224);
}
function optionsFor(payload) {
  const url = new URL(payload.url);
  const method=String(payload.method || "POST").toUpperCase();
  if (url.protocol!=="https:" || url.username || url.password || !isPublicHost(url.hostname)) throw Error();
  if (method==="GET" ? !/\/models\/?$/i.test(url.pathname) :
      method!=="POST" || !/\/(?:chat\/completions|messages)\/?$/i.test(url.pathname)) throw Error();
  const headers = {};
  for (const [k,v] of Object.entries(payload.headers || {})) {
    if (typeof v==="string" && /^(?:authorization|x-api-key|anthropic-version)$/i.test(k)) headers[k.toLowerCase()]=v;
  }
  if (!headers.authorization && !headers["x-api-key"]) throw Error();
  if (method==="POST") {
    const body=JSON.parse(payload.body);
    if (!Array.isArray(body.messages) || typeof body.model!=="string") throw Error();
    headers["content-type"]="application/json";
  }
  return {url,init:{method,headers,body:method==="POST"?payload.body:undefined,redirect:"error"}};
}
async function handle(req,res) {
  const origin=req.headers.origin;
  const port=req.socket.localPort;
  if (req.headers.host!==HOST+":"+port || !ORIGINS.has(origin))
    return fail(res,403,"Доступ разрешён только из Cursor.");
  res.setHeader("Access-Control-Allow-Origin",origin);
  res.setHeader("Vary","Origin");
  if (req.method==="OPTIONS") {
    res.writeHead(204,{"Access-Control-Allow-Methods":"GET,POST,OPTIONS",
      "Access-Control-Allow-Headers":"Content-Type, X-PromptSpark-Client","Access-Control-Allow-Private-Network":"true","Access-Control-Max-Age":"600"});
    return res.end();
  }
  const nonce = /^\/health\?challenge=([a-f0-9]{32})$/.exec(req.url)?.[1];
  if(req.method==="GET" && (req.url==="/health" || nonce)){
    const info={ok:true,service:SERVICE,version:VERSION,build:owner?.prior ? "1.4.14-ru.1" : "1.5.0",focused:!!isCurrent(owner?.vs)};
    if(owner?.key && nonce)info.proof=crypto.createHmac("sha256",owner.key).update(port+"/"+nonce).digest("hex");
    return send(res,200,info);
  }
  const supplied = req.headers["x-promptspark-client"];
  const valid = !!owner?.key && typeof supplied==="string" && /^[0-9a-f]{64}$/.test(supplied)
    && crypto.timingSafeEqual(Buffer.from(owner.key),Buffer.from(supplied));
  if(req.method==="POST" && req.url==="/context"){
    if(!valid || !isCurrent(owner.vs))return fail(res,403,"Запрос отклонён.");
    if(!/^application\/json(?:$|;)/i.test(req.headers["content-type"]||""))return fail(res,415,"Требуется JSON.");
    const aborter=new AbortController();
    res.once("close",()=>aborter.abort());
    try {
      const buf=[];let size=0;
      for await(const part of req){
        size+=part.length;
        if(size>96*1024)return fail(res,413,"Запрос слишком длинный.");
        buf.push(part);
      }
      const {draft}=JSON.parse(Buffer.concat(buf).toString("utf8"));
      if(typeof draft!=="string" || !draft.trim())return fail(res,400,"Нет текста.");
      if(owner.collecting)return fail(res,409,"Подбор уже выполняется.");
      const session=owner;
      session.collecting=true;
      try {
        const data=await collect(session.vs,session.ctx,draft,aborter.signal);
        if(session!==owner || !isCurrent(session.vs))return fail(res,409,"Активное окно сменилось.");
        return send(res,200,data);
      } finally {session.collecting=false;}
    } catch {return fail(res,400,"Не удалось прочитать данные проекта.");}
  }
  if(req.method==="POST" && req.url==="/proxy" && owner?.key && !valid)
    return fail(res,403,"Обновите окно RepoQuill.");
  if (req.method!=="POST" || req.url!=="/proxy") return fail(res,404,"Метод недоступен.");
  if (!/^application\/json(?:$|;)/i.test(req.headers["content-type"] || "")) return fail(res,415,"Требуется JSON.");
  if (Number(req.headers["content-length"])>MAX) return fail(res,413,"Запрос слишком длинный.");
  let options;
  try {
    let n=0;
    const chunks=[];
    for await (const chunk of req) {
      n+=chunk.length;
      if (n>MAX) return fail(res,413,"Запрос слишком длинный.");
      chunks.push(chunk);
    }
    options=optionsFor(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {return fail(res,400,"Проверьте адрес модели, протокол и ключ API.");}
  const controller = new AbortController();
  const timer=setTimeout(()=>controller.abort(),120000);
  res.once("close",()=>{if(!res.writableEnded)controller.abort()});
  try {
    const upstream=await fetch(options.url,{...options.init,signal:controller.signal});
    let body;
    if (upstream.body && typeof upstream.body[Symbol.asyncIterator]==="function") {
      const buf=[];let total=0;
      for await (const chunk of upstream.body) {
        total+=chunk.length;
        if (total>MAX*3) return fail(res,502,"Ответ модели слишком большой.");
        buf.push(Buffer.from(chunk));
      }
      body=Buffer.concat(buf).toString("utf8");
    } else body=await upstream.text();
    return send(res,200,{ok:upstream.ok,status:upstream.status,body});
  } catch {
    return fail(res,502,controller.signal.aborted?"Модель не ответила за две минуты.":"Нет ответа от провайдера. Проверьте подключение и адрес API.");
  } finally {clearTimeout(timer);}
}
function startProxy(session) {
  owner=session;
  if (server?.listening) return Promise.resolve("already");
  if (starting) return starting;
  starting=new Promise(resolve=>{
    function listen(port) {
      const instance=http.createServer((req,res)=>{handle(req,res).catch(()=>fail(res,500,"Локальная ошибка запроса."));});
      instance.requestTimeout=30000;
      instance.once("error",error=>{
        if(error.code==="EADDRINUSE" && port<37849)return listen(port+1);
        resolve("failed");
      });
      instance.listen(port,HOST,()=>{server=instance; resolve("started")});
    }
    listen(37842);
  }).finally(()=>{starting=null});
  return starting;
}
function stopProxy() {
  owner=null;
  if (server) {server.close();server.closeAllConnections?.();server=null;}
}
module.exports={startProxy, stopProxy};
