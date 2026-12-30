// Read-only project context for local, trusted Cursor workspace folders.
// No shell, subprocesses, URL downloads, arbitrary path parameter or background watcher.
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const ignore = require("./ignore.cjs");
const SKIP = /^(?:node_modules|vendor|third_party|dist|out|build|target|bin|obj|coverage|bower_components|packages-cache|__pycache__|__generated__|generated|logs?|tmp|temp|venv|cache|backups?|dumps?|artifacts|certs?|secrets?|credentials?|private|keys?|appdata|downloads|users)$/i;
const FORBIDDEN = /(?:^|[-_ .])(?:env|secret[s]?|passw(?:or)?d[s]?|credentials?|tokens?|priv(?:ate)?[_-]?key|api[_-]?keys?|access[_-]?keys?|auth[_-]?keys?|keystore|wallet|cert(?:ificate)?s?|service[_-]?account|id_(?:rsa|dsa|ecdsa|ed25519)|kubeconfig|dump|backup|production|prod|секрет[ы]?|парол[ьи])(?:$|[-_ .])/iu;
const EXT = /\.(?:md|mdx|rst|txt|go|rs|ts|tsx|js|jsx|mjs|cjs|java|kt|kts|cs|py|rb|php|swift|cpp|cc|c|h|hpp|css|scss|less|html|vue|svelte|dart|scala|lua|sql|proto|ex|exs|clj|zig|sh|ps1|fs)$/i;
const MANIFEST = /^(?:go\.mod|package\.json|Cargo\.toml|pyproject\.toml|requirements\.txt|composer\.json|pom\.xml|build\.gradle(?:\.kts)?|[^/]+\.csproj|pubspec\.yaml|Gemfile)$/i;
const PROFILE = /^(?:AGENTS\.md|REPOQUILL\.md|PROMPTSPARK\.md|README(?:\.(?:md|rst|txt))?)$/i;
const TASKDIR = /(?:^|\/)(?:tasks?|exercises?|lessons?|assignments?|задания|задачи|упражнения|уроки)(?:\/|$)/iu;
const ARCHIVE = /(?:^|\/)(?:completed|done|archives?|old|история|выполненные)(?:\/|$)/iu;
const BAD_NAME = /[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|[. ]$/u;
const IGNORE = [".gitignore",".cursorignore",".cursorindexingignore",".promptsparkignore",".repoquillignore"];
const SENSITIVE = /(?:-----BEGIN [^\n]{0,40}PRIVATE KEY-----|(?:sk-(?:proj-|or-v1-)?|gh[pousr]_|github_pat_|xox[baprs]-|AIza|AKIA|ASIA)[a-zA-Z0-9._-]{12,}|Bearer\s+\S{7,}|(?:^|[\s"'.,{])(?:[a-z0-9_.-]*?(?:api[_-]?key|passw(?:or)?d|secret|access[_-]?key|token|private[_-]?key|connectionstring|database[_-]?url|пароль|секрет)|authorization|cookie|set-cookie)["']?\s*[:=]\s*["']?[^"'\s,}]{3,}|[a-z][a-z+.-]*:\/\/[^\s/:@]+:[^\s@/]+@|eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.)/iu;
const ALLOWED_LIMITS={files:4200,dirs:240,depth:8,bytes:180*1024,chars:11500,items:8};
const lower=s=>String(s).toLowerCase().replace(/ё/gu,"е");
const folderOf=rel=>rel.includes("/")?rel.slice(0,rel.lastIndexOf("/")):"";
function within(root,file) {
  const sub = path.relative(root,file);
  return !!sub && !sub.startsWith(".."+path.sep) && sub!==".." && !path.isAbsolute(sub);
}
const isCurrent = vs => vs?.window?.state?.focused===true;
function getRoot(vs) {
  if (!vs.workspace?.isTrusted) return {reason:"untrusted"};
  const folders = vs.workspace.workspaceFolders || [];
  if (!folders.length) return {reason:"empty"};
  const uri=vs.window?.activeTextEditor?.document?.uri;
  const folder=folders.length===1 ? folders[0] : uri && vs.workspace.getWorkspaceFolder(uri);
  if (!folder) return {reason:"choose"};
  if(folder.uri?.scheme!=="file" || vs.env?.remoteName) return {reason:"remote"};
  const root=path.resolve(folder.uri.fsPath);
  if (root===path.parse(root).root || root===path.resolve(os.homedir()) || /^[/\\]{2}/.test(root)) return {reason:"wide"};
  const active = uri?.scheme==="file" && within(root,uri.fsPath) ? path.relative(root,uri.fsPath).split(path.sep).join("/") : "";
  return {root,active};
}

// Walk only real directories, and verify the actual path and open file before reading.
async function regular(root,rel,size=ALLOWED_LIMITS.bytes) {
  const f=path.join(root,...rel.split("/"));
  if(!within(root,f)) return null;
  let handle;
  try {
    const st=await fs.lstat(f);
    if(!st.isFile() || st.isSymbolicLink() || st.nlink!==1 || st.size>size || path.relative(f,await fs.realpath(f))!=="")return null;
    handle=await fs.open(f,"r");
    const now=await handle.stat();
    if(now.dev!==st.dev || now.ino!==st.ino || now.size>size || now.nlink!==1 || !now.isFile())return null;
    const buf=Buffer.alloc(now.size+1);
    const {bytesRead}=await handle.read(buf,0,buf.length,0);
    if(bytesRead!==now.size || buf.subarray(0,bytesRead).includes(0))return null;
    const s=new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(0,bytesRead));
    return s.replace(/\r\n?/g,"\n").replace(/[\u202A-\u202E\u2066-\u2069]/g,"");
  } catch {return null;} finally {if(handle)await handle.close().catch(()=>{});}
}

function safeName(name) {
  return name.length<=115 && !name.startsWith(".") && !BAD_NAME.test(name) && !FORBIDDEN.test(name)
    && !SENSITIVE.test(name) && !/(?:\.min\.|\.generated\.|\.gen\.|\.lock\.|^.*lock\.json$|(?:^|[_-])config\.local)/i.test(name);
}
async function inventory(root,signal) {
  const paths=[], q=[{rel:"",guards:[]}];
  const deadline=Date.now()+3200;
  let dirs=0,visited=0,limited=false;
  while(q.length && !signal?.aborted) {
    if(++dirs>ALLOWED_LIMITS.dirs || Date.now()>deadline || paths.length>=ALLOWED_LIMITS.files || visited>=19000){limited=true;break;}
    const {rel,guards}=q.shift();
    const dir=path.join(root,...rel.split("/"));
    let entries;
    try {
      if(path.relative(dir,await fs.realpath(dir))!=="")continue;
      entries=await fs.readdir(dir,{withFileTypes:true});
    } catch {continue;}
    const prefix=rel?rel+"/":"";
    const rules=guards.slice();
    let blocked=false;
    for(const entry of entries.filter(e=>IGNORE.includes(e.name.toLowerCase()))) {
      const raw=await regular(root,prefix+entry.name,64*1024);
      if(raw===null){blocked=true;break;}
      try {rules.push({prefix,filter:ignore().add(raw)});}catch {blocked=true;break;}
    }
    if(blocked)continue;
    const allowed = (r,directory=false)=>{
      try{return !rules.some(g=>g.filter.ignores(r.slice(g.prefix.length)+(directory?"/":"")));}
      catch{return false;}
    };
    entries.sort((a,b)=>{
      const priority=x=>TASKDIR.test(x.name)?-4:PROFILE.test(x.name)||MANIFEST.test(x.name)?-3:/^(?:src|lib|docs|cmd|internal)$/i.test(x.name)?-2:ARCHIVE.test(x.name)?2:0;
      return priority(a)-priority(b)||a.name.localeCompare(b.name);
    });
    for(const e of entries) {
      if(++visited>19000 || paths.length>=ALLOWED_LIMITS.files || signal?.aborted){limited=true;break;}
      const p=prefix+e.name;
      if(p.length>270 || !safeName(e.name) || e.isSymbolicLink() || (e.isDirectory() && SKIP.test(e.name)) || !allowed(p,e.isDirectory()))continue;
      if(e.isDirectory()) {
        if(p.split("/").length<ALLOWED_LIMITS.depth)q.push({rel:p,guards:rules});
      } else if(e.isFile() && (PROFILE.test(e.name)||MANIFEST.test(e.name)||EXT.test(e.name))) paths.push(p);
    }
  }
  return {paths,limited};
}

function requestNumber(text) {
  const found=[...text.matchAll(/(?:^|[^\p{L}\d])(?:задач[а-яё]*|задани[а-яё]*|упражнени[а-яё]*|урок[а-яё]*|task|assignment|exercise|lesson)[ _.-]*(?:номер\s*|[№#n]\s*)?0*(\d{1,6})(?!\d)/giu)].map(m=>Number(m[1]));
  return new Set(found).size===1 ? found[0] : null;
}
function taskMatch(rel,n) {
  if(n===null || !/\.(?:mdx?|txt|rst|go|rs|py|ts|js|cpp|cs|java)$/i.test(rel))return 0;
  const base=path.posix.basename(rel);
  const pattern=new RegExp("(?:^|[_. -])(?:task|assignment|exercise|lesson|задач[а-яё]*|задани[а-яё]*|упражнени[а-яё]*|урок)[ №#_.-]*0*"+n+"(?=$|[_. -])","iu");
  const number=new RegExp("^0*"+n+"(?=$|[ _.\\\\-])","u");
  const inTask=TASKDIR.test(rel), documentation=/\.(mdx?|txt|rst)$/i.test(rel);
  if(pattern.test(base) || (number.test(base)&& (inTask||documentation)))return (documentation?300:170)+(inTask?45:0);
  if (/^readme\./i.test(base) && rel.split("/").slice(0,-1).some(d=>pattern.test(d)||(inTask&&number.test(d))))return 325;
  return 0;
}

const STOP=new Set("задача задачу задание урок объясни расскажи сделай добавь что это такое есть как для код файл мне надо нужно сделай здесь исправь этот этом проекта проект программа напиши сейчас пожалуйста когда или помоги работает explain add fix file from and with this that task code the for what where how about".split(" "));
function terms(s) {
  return [...new Set(lower(s.replace(/([a-z])([A-Z])/g,"$1 $2")).split(/[^\p{L}\p{N}]+/u).filter(x=>x.length>=3&&!STOP.has(x)&&! /^\d+$/.test(x)))].slice(0,18);
}
function mention(draft,p) {
  const text=lower(draft);
  for(const name of new Set([lower(p), lower(path.posix.basename(p))])) {
    let pos=-1;
    while ((pos=text.indexOf(name,pos+1))>=0) {
      const before=text[pos-1]||"",after=text[pos+name.length]||"";
      if ((!before||/[\s@'"`([]/u.test(before)) && (!after||/[\s'"\]`),;:.!?]/u.test(after))) return name===lower(p)?2:1;
    }
  }
  return 0;
}
function stackSummary(paths) {
  const labels=new Map();
  for(const p of paths){
    const b=path.posix.basename(p);
    const spec=[
      [/^(?:go\.mod|.*\.go)$/i,"Go"],[/^(?:cargo\.toml|.*\.rs)$/i,"Rust"],[/^(?:package\.json|.*\.m?jsx?)$/i,"JavaScript"],
      [/\.tsx?$/i,"TypeScript"],[/^(?:pyproject\.toml|requirements\.txt|.*\.py)$/i,"Python"],[/\.vue$/i,"Vue"],
      [/^(?:pom.xml|.*\.java)$/i,"Java"],[/\.cs(?:proj)?$/i,"C#"],[/\.(?:cpp|hpp)$/i,"C++"],[/\.php$/i,"PHP"],[/\.swift$/i,"Swift"],[/\.dart$/i,"Dart"]
    ].find(([re])=>re.test(b));
    if(spec)labels.set(spec[1],(labels.get(spec[1])||0)+1);
  }
  return [...labels].sort((a,b)=>b[1]-a[1]).slice(0,5).map(x=>x[0]);
}
function manifestText(p,raw){
  const name=path.posix.basename(p);
  if(/^go\.mod$/i.test(name)){
    const lines=raw.split("\n").filter(l=>/^\s*(?:module|go|toolchain|require)\s+\S+|^\s+\S+\s+v\d+\.\d+/.test(l)).map(l=>l.trim().replace(/\s+\/\/.*$/,""));
    return lines.slice(0,10).join("\n");
  }
  if(name==="package.json" || name==="composer.json"){
    try {
      const a=JSON.parse(raw);
      const deps=Object.entries({...a.dependencies,...a.devDependencies,...a.require}).filter(([n,v])=>/^[@\w./-]+$/.test(n)&&typeof v==="string"&&/^[\d.~^>=<* |+-]+$/.test(v)).slice(0,22);
      return deps.length?"Зависимости\n"+deps.map(([n,v])=>n+" "+v).join("\n"):"";
    }catch{return "";}
  }
  return raw.split("\n").filter(l=>l.trim() && !/^\s*(?:#|\/\/)/.test(l) && !/https?:\/\/|git@|:\s*\\|file:|(?:auth|secret|token|password|url|credentials)/i.test(l)).slice(0,12).join("\n");
}
function excerpt(raw,budget,words) {
  if(raw.length<=budget)return raw.trim();
  const lines=raw.split("\n");
  let best=-1, at=0;
  for(let i=0;i<lines.length;i++){
    const s=lower(lines[i].slice(0,600));
    const score=words.filter(w=>s.includes(w)).length;
    if(score>best){at=i;best=score;}
  }
  const pos=raw.indexOf(lines[at]);
  if(best<=0 || pos<budget*.65) return raw.slice(0,budget-2).trimEnd()+"\n…";
  const start=Math.max(0,pos-Math.floor(budget*.2));
  return "…\n"+raw.slice(start,start+budget-4).trim()+"\n…";
}
function projectId(root) {
  return crypto.createHash("sha256").update(root).digest("hex").slice(0,32);
}

async function collect(vs,ctx,draft,signal) {
  if (!isCurrent(vs)) return {reason:"inactive"};
  const chosen=getRoot(vs);
  if (!chosen.root)return chosen;
  const {root,active}=chosen;
  if(path.relative(root,await fs.realpath(root))!=="")return {reason:"wide"};
  const {paths,limited}=await inventory(root,signal);
  if(signal?.aborted || !isCurrent(vs) || getRoot(vs).root!==root)return {reason:"inactive"};
  const set=new Set(paths),number=requestNumber(draft), words=terms(draft);
  const ranked=paths.map(p=>{
    const ref=mention(draft,p);
    const tm=taskMatch(p,number);
    let links=0;
    const name=lower(p);
    for(const word of words)if(name.includes(word))links++;
    const score=ref*1100+tm+Math.min(links,4)*23+(p===active?12:0);
    return {p,ref,tm,links,score};
  }).filter(r=>r.score>0 && (!ARCHIVE.test(r.p)||r.ref)).sort((a,b)=>b.score-a.score||a.p.localeCompare(b.p));
  const taskHits=ranked.filter(x=>x.tm>0).sort((a,b)=>b.tm-a.tm);
  const listed=taskHits.filter(x=>x.ref);
  const matches=(listed.length?listed:taskHits.filter(x=>x.tm===taskHits[0]?.tm)).map(x=>x.p);
  const pending=[],added=new Set();
  function add(p,kind,cap,why){
    if (!p || added.has(p) || !set.has(p))return;
    if (pending.length>=15)return;
    pending.push({p,kind,cap,why});added.add(p);
  }
  for(const p of matches.slice(0,4))add(p,"task",matches.length===1?4200:1750,"Условие задания");
  for(const r of ranked.filter(r=>r.ref).slice(0,3))add(r.p,"file",2700,"Упоминание в запросе");
  if(!matches.length && !ranked.some(x=>x.ref) && number===null && active && !PROFILE.test(path.posix.basename(active)) && !MANIFEST.test(path.posix.basename(active)))add(active,"active",2400,"Открытый файл");
  const main=matches.length===1?matches[0]:pending[0]?.p || "";
  const scope=matches.length>1 && !matches.every(p=>folderOf(p)===folderOf(main))?"":folderOf(main);
  const parents=scope?scope.split("/").map((_,i)=>scope.split("/").slice(0,i+1).join("/")).reverse():[];
  const byName=new Map(paths.map(p=>[p.toLowerCase(),p]));
  for(const p of ["AGENTS.md","REPOQUILL.md","PROMPTSPARK.md",...parents.map(d=>d+"/AGENTS.md")])
    add(byName.get(p.toLowerCase()),"rules",1550,"Правила проекта");
  const manifests=paths.filter(p=>MANIFEST.test(path.posix.basename(p)) && (!folderOf(p) || parents.includes(folderOf(p)))).sort((a,b)=>folderOf(b).length-folderOf(a).length);
  for(const p of manifests.slice(0,2))add(p,"stack",660,"Технологии");
  const readme=paths.find(p=>/^readme(?:\.(?:md|rst|txt))?$/i.test(p));
  add(readme,"doc",1250,"Описание проекта");
  if(matches.length<2 && (number===null || matches.length===1)){
    const target=main&&path.posix.basename(main).replace(/\.[^.]+$/,"");
    const keywords=target?terms(target).filter(w=>w!=="readme"&&w!=="main"):[];
    const similar=paths.filter(p=>!added.has(p) && !ARCHIVE.test(p) && !MANIFEST.test(path.posix.basename(p)) && !PROFILE.test(path.posix.basename(p)) && !TASKDIR.test(p)).map(p=>{
      let n=lower(p);return {p,score:words.filter(w=>n.includes(w)).length*3+keywords.filter(w=>n.includes(w)).length};
    }).filter(x=>x.score>=2).sort((a,b)=>b.score-a.score);
    for(const f of similar.slice(0,2))add(f.p,"related",1300,"По теме запроса");
  }
  const snippets=[];
  let budget=ALLOWED_LIMITS.chars, skipped=0;
  for(const {p,kind,cap,why} of pending) {
    if (signal?.aborted || !isCurrent(vs))return {reason:"inactive"};
    if (snippets.length>=ALLOWED_LIMITS.items || budget<220)break;
    const raw=await regular(root,p);
    if(!raw?.trim()||SENSITIVE.test(raw)){skipped++;continue;}
    const src=MANIFEST.test(path.posix.basename(p))?manifestText(p,raw):raw;
    if(!src.trim() || SENSITIVE.test(src))continue;
    const sample=excerpt(src,Math.min(cap,budget),words);
    if(!sample)continue;
    const item={path:p,kind,why,text:sample};
    snippets.push(item);budget-=sample.length;
  }
  if(!isCurrent(vs) || getRoot(vs).root!==root || signal?.aborted)return {reason:"inactive"};
  const stack=stackSummary(paths);
  const areas=[...new Set(paths.filter(p=>p.includes("/") && !ARCHIVE.test(p)).map(p=>p.split("/")[0]))].slice(0,10);
  const id=projectId(root);
  // Only a compact description persists with the workspace. Rebuild on every click, including after edits.
  const profile={stack,areas};
  const key="promptsparkRU.profile."+id;
  try{
    if(JSON.stringify(ctx?.workspaceState?.get(key))!==JSON.stringify(profile))await ctx?.workspaceState?.update(key,profile);
  }catch{}
  const summary=[stack.length?"Языки и технологии — "+stack.join(", "):"",areas.length?"Папки — "+areas.join(", "):""].filter(Boolean).join("\n");
  if(summary)snippets.push({kind:"layout",path:"",why:"Структура проекта",text:summary});
  const taskCount=snippets.filter(s=>s.kind==="task").length;
  return {id,folder:path.basename(root).slice(0,100),snippets,limited:limited||matches.length>4,skipped,number,ambiguous:matches.length>1&&taskCount>0,missing:number!==null&&!taskCount};
}

module.exports={collect,getRoot,isCurrent};
