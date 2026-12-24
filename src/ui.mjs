import './ui.css';
import './studio.css';
import hljs from 'highlight.js/lib/core';
import typescript from 'highlight.js/lib/languages/typescript';
import javascript from 'highlight.js/lib/languages/javascript';
import java from 'highlight.js/lib/languages/java';
import kotlin from 'highlight.js/lib/languages/kotlin';
import python from 'highlight.js/lib/languages/python';
import yaml from 'highlight.js/lib/languages/yaml';
import ini from 'highlight.js/lib/languages/ini';
import css from 'highlight.js/lib/languages/css';
import markdown from 'highlight.js/lib/languages/markdown';
import bash from 'highlight.js/lib/languages/bash';
import golang from 'highlight.js/lib/languages/go';
import sql from 'highlight.js/lib/languages/sql';
import diff from 'highlight.js/lib/languages/diff';
import xml from 'highlight.js/lib/languages/xml';
import rust from 'highlight.js/lib/languages/rust';
import cpp from 'highlight.js/lib/languages/cpp';
import {EditorState, StateEffect, StateField} from '@codemirror/state';
import {Decoration, EditorView, keymap, ViewPlugin, WidgetType} from '@codemirror/view';
import {defaultKeymap, history, historyKeymap, undo} from '@codemirror/commands';
import {compare, alignChangedRows, inlineChanges, restoreGroup, visibleLine, restoreLineEndings} from './compare.mjs';

const jsonLike=hljs=>({contains:[
  {className:'attr',begin:/(?:(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|[\w$.-]+)(?=\s*:)/},
  hljs.QUOTE_STRING_MODE,hljs.APOS_STRING_MODE,hljs.C_LINE_COMMENT_MODE,hljs.C_BLOCK_COMMENT_MODE,
  {className:'literal',begin:/\b(?:true|false|null|Infinity|NaN)\b/},hljs.C_NUMBER_MODE
]});
const plainTokens=hljs=>({contains:[hljs.QUOTE_STRING_MODE,hljs.APOS_STRING_MODE,hljs.C_NUMBER_MODE]});
const languages={plain:plainTokens,ts:typescript,js:javascript,java,kt:kotlin,py:python,json:jsonLike,xml,rs:rust,cpp,yaml,ini,css,markdown,bash,go:golang,sql,diff};
for(const [name,plugin] of Object.entries(languages)) hljs.registerLanguage(name,plugin);
const aliases={ets:'ts',tsx:'ts',jsx:'js',mjs:'js',cjs:'js',kts:'kt',json5:'json',jsonc:'json',html:'xml',svg:'xml',yml:'yaml',toml:'ini',properties:'ini',conf:'ini',md:'markdown',sh:'bash',zsh:'bash',h:'cpp',c:'cpp',cc:'cpp',hpp:'cpp',patch:'diff'};
const api=window.diffluent;
const $=id=>document.getElementById(id);
const node=(tag,cls,text)=>{const result=document.createElement(tag);if(cls)result.className=cls;if(text!=null)result.textContent=text;return result;};
const button=(text,handler,cls)=>{const b=node('button',cls,text);b.onclick=handler;return b;};
const reader=$('reader'), panel=$('drawer');
let preferences={recent:[],repositories:{},mode:'split',blame:false,space:false}, root=null, snap=null, busy=false, pending=false, interval, meta=new Map();
const foldedPaths=new Set(), editors=new WeakMap();
let opening=false, latestSnapshot;
let selection={}, pinned=false, requestedPath=null, editing=null, afterRefresh, scrollTimer, saveTimer, currentPath, selectedPath;
const status=(message='')=>{$('status').textContent=message || (snap ? `${snap.files.length} 个文件 · ${snap.targetOid ? '分支对比，只读' : snap.target&&snap.current?'当前分支 · 工作区':'工作区'}${$('freeze').checked?' · 快照已冻结':''}` : '选择本地 Git 仓库开始。');};
const errorMessage=error=>String(error?.message??error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');
const repoPrefs=()=>preferences.repositories[root]??={spots:{}};
const viewKey=(view=snap)=>JSON.stringify(view?.targetOid?[view.base,view.target,'branch']:[view?.base??'',view?.current||'HEAD']);
function persist(delay=120){clearTimeout(saveTimer);if(!delay){api.preferences(preferences).catch(()=>{});return;}saveTimer=setTimeout(()=>api.preferences(preferences).catch(()=>{}),delay);}
function anchor(){
  const top=reader.getBoundingClientRect().top;
  const entries=[...meta.values()];
  let lo=0,hi=entries.length;
  while(lo<hi){const mid=(lo+hi)>>1;if(entries[mid].block.getBoundingClientRect().bottom<=top+1)lo=mid+1;else hi=mid;}
  const m=entries[Math.min(lo,entries.length-1)];
  return m?{path:m.file.path,offset:m.resumeOffset||Math.max(0,top-m.block.getBoundingClientRect().top),index:lo}:null;
}
function restore(spot){
  if(!spot||!meta.size)return;
  const sameFile=meta.get(spot.path);
  const m=sameFile??[...meta.values()][Math.max(0,Math.min(spot.index??0,meta.size-1))];
  if(!m)return;
  if(sameFile&&spot.line&&m.loaded&&!m.folded){
    const numbers=m.body.querySelectorAll('.ln.right[data-line]');
    const row=(m.body.querySelector(`.ln.right[data-line="${spot.line}"]`)??numbers[numbers.length-1])?.closest('.line');
    if(row){
      const y=Math.max(spot.y,m.block.firstElementChild.offsetHeight);
      reader.scrollTop+=row.getBoundingClientRect().top-reader.getBoundingClientRect().top-y;
      return;
    }
  }
  const requested=sameFile?spot.offset||0:0;
  if(!m.loaded&&!m.folded&&requested>0){m.resumeOffset=requested;queueLoad(m);}
  const offset=Math.min(requested,m.block.offsetHeight-8);
  reader.scrollTop+=m.block.getBoundingClientRect().top-reader.getBoundingClientRect().top+Math.max(0,offset);
}
function saveAnchor(){
  const spot=anchor();
  const path=root&&spot?`${root.replace(/\/$/,'')}/${spot.path}`:'';
  if(currentPath!==path){
    currentPath=path;
    $('position').textContent=path||'尚未定位文件';$('position').title=path;
  }
  if(root&&snap&&spot){
    const records=repoPrefs().spots;const key=viewKey();
    records[key]=spot;
    if(Object.keys(records).length>80) delete records[Object.keys(records).find(x=>x!==key)];
    persist();
  }
}
reader.addEventListener('scroll',()=>{clearTimeout(scrollTimer);scrollTimer=setTimeout(saveAnchor,90);}, {passive:true});
window.addEventListener('beforeunload',()=>{saveAnchor();persist(0);});
function updateRecents(){
  const select=$('recent');select.replaceChildren(new Option('最近仓库',''));
  for(const path of preferences.recent) select.add(new Option(path.split('/').at(-1)+' — '+path,path));
}
function setDrawer(open){panel.hidden=!open;$('files').setAttribute('aria-expanded',String(open));if(open)$('filter').focus({preventScroll:true});}
function go(path,{offset=0,focus=true,close=true}={}){
  const m=meta.get(path);if(!m)return false;
  selectedPath=path;
  if(close&&!pinned)setDrawer(false);
  restore({path,offset});queueLoad(m);paintSelection();saveAnchor();
  if(focus)reader.focus({preventScroll:true});return true;
}
function paintSelection(){
  panel.querySelector('[aria-current=true]')?.removeAttribute('aria-current');
  const item=meta.get(selectedPath)?.treeItem;
  if(item?.isConnected)item.setAttribute('aria-current','true');
}
function renderTree(){
  const tree=$('tree'), filter=$('filter').value.toLocaleLowerCase();tree.replaceChildren();
  const dirs=new Map([['',tree]]);
  const directory=(path)=>{
    if(dirs.has(path))return dirs.get(path);
    const i=path.lastIndexOf('/'), parent=directory(i<0?'':path.slice(0,i));
    const detail=node('details','dir'), head=node('summary','',path.slice(i+1));
    detail.open=true; detail.append(head);parent.append(detail);dirs.set(path,detail);return detail;
  };
  for(const m of meta.values()){
    const path=m.file.path;
    if(filter&&!path.toLocaleLowerCase().includes(filter))continue;
    const separator=path.lastIndexOf('/'), grouped=meta.size<=400 && separator>=0;
    const parent=grouped?directory(path.slice(0,separator)):tree;
    const item=button('',()=>go(path),'tree-item');item.title=path;
    item.append(node('span','badge '+m.file.status,m.file.status),node('span','tree-path',grouped?path.slice(separator+1):path),node('small','stats',m.stats??''));
    m.treeItem=item;parent.append(item);
  }
  if(!tree.childElementCount)tree.append(node('div','empty small','没有匹配的文件'));paintSelection();
}
const branchPicker=$('branch-picker'), branchSearch=$('branch-search'), branchOptions=$('branch-options');
let picking, matches=[], activeOption=-1, pickerKey='';
function branchItems(which){
  const branches=(snap?.branches??[]).map(b=>({...b,label:b.label+(b.ref===snap.current?'（当前）':'')}));
  return which==='target'?[{ref:'',label:'工作区'},...branches]:branches;
}
function branchValue(which){return selection[which]??snap?.[which]??'';}
function syncBranches(){
  for(const which of ['base','target']){
    const trigger=$(which), ref=branchValue(which), item=snap&&branchItems(which).find(b=>b.ref===ref);
    trigger.textContent=item?.label??(snap?'暂无分支':'正在读取分支…');
    trigger.title=item?.label??'';
    trigger.disabled=!snap||(which==='base'&&!snap.branches.length);
  }
  if(picking){if($(picking).disabled)closeBranches();else renderBranches();}
}
function renderBranches(){
  const query=branchSearch.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const ref=branchValue(picking), items=branchItems(picking);
  const key=JSON.stringify([picking,query,ref,items.map(b=>[b.ref,b.label])]);
  if(key===pickerKey)return;
  pickerKey=key;
  matches=items.filter(b=>query.every(term=>`${b.label} ${b.ref}`.toLowerCase().includes(term)));
  branchOptions.replaceChildren(...matches.map((b,i)=>{
    const option=node('div','branch-option',b.label);
    option.id=`branch-option-${i}`;option.title=b.ref||b.label;
    option.setAttribute('role','option');option.setAttribute('aria-selected',String(b.ref===ref));
    option.onmousedown=event=>event.preventDefault();
    option.onclick=()=>submitBranch(b.ref);
    return option;
  }));
  $('branch-empty').hidden=!!matches.length;
  const selected=matches.findIndex(b=>b.ref===ref);
  highlightBranch(matches.length?Math.max(0,selected):-1);
}
function highlightBranch(index){
  branchOptions.children[activeOption]?.classList.remove('active');activeOption=index;
  const option=branchOptions.children[index];
  if(!option){branchSearch.removeAttribute('aria-activedescendant');return;}
  option.classList.add('active');branchSearch.setAttribute('aria-activedescendant',option.id);
  option.scrollIntoView({block:'nearest'});
}
function closeBranches(restoreFocus=false){
  if(!picking)return;
  const trigger=$(picking);picking=null;pickerKey='';activeOption=-1;branchPicker.hidden=true;
  trigger.setAttribute('aria-expanded','false');branchSearch.setAttribute('aria-expanded','false');
  branchSearch.removeAttribute('aria-activedescendant');
  if(restoreFocus)trigger.focus();
}
function toggleBranches(which){
  if(editing){
    status(editing.saving?'正在保存，请稍后再试。':'请先保存或取消右栏编辑，再切换分支。');
    return;
  }
  if(picking===which){closeBranches(true);return;}
  closeBranches();picking=which;
  const trigger=$(which);trigger.after(branchPicker);branchPicker.hidden=false;branchSearch.value='';
  trigger.setAttribute('aria-expanded','true');branchSearch.setAttribute('aria-expanded','true');
  branchSearch.focus();renderBranches();
}
function submitBranch(ref){
  const which=picking;closeBranches(true);
  selection={...selection,[which]:ref};syncBranches();refresh(true);
}
async function openRoot(path){
  if(!path)return;
  if(snap){saveAnchor();persist(0);}
  root=path;snap=null;updateSplitter(); selection={base:repoPrefs().base||''};syncBranches();
  preferences.last=path;preferences.recent=[path,...preferences.recent.filter(x=>x!==path)].slice(0,12);
  updateRecents();persist();
  $('recent').parentElement.dataset.tip=`最近仓库：当前打开 ${path}`;
  setDrawer(false);await refresh(true);
}
let refreshButtonTimer, manualRefreshRunning=false;
function runPendingRefresh(){
  const action=pending;pending=false;
  void refresh(true,action==='restart',action==='reload');
}
async function refresh(force=false,restart=false,reload=false,restored){
  if(!root||(!force&&$('freeze').checked))return;
  if(editing){
    if(force)status(editing.saving?'正在保存，请稍后再试。':'请先保存或取消右栏编辑。');
    return;
  }
  if(busy){if(force)pending=restart?'restart':reload&&pending!=='restart'?'reload':pending||'refresh';return;}
  busy=true;
  manualRefreshRunning=restart||reload;
  const active=root, old=snap, wanted=selection;
  if(force)status('正在读取 Git changeset…');
  try {
    const next=await api.snapshot(wanted);
    if(root!==active)return;
    latestSnapshot=next;
    if(editing)return;
    const sameView=old&&viewKey(old)===viewKey(next);
    if(restart||!sameView)foldedPaths.clear();
    let spot=!restart&&sameView?anchor():null;
    let ready=null;
    if(sameView&&restored&&next.id!==old.id){
      const {path}=restored;
      if(next.files.some(file=>file.path===path)){
        let data;
        try {data=await api.contents(next.id,path);}
        catch(error){data={issue:errorMessage(error)};}
        if(root!==active||editing)return;
        ready={path,data};spot=restored;
      }else{
        const remaining=new Set(next.files.map(file=>file.path));
        const paths=[...meta.keys()], i=paths.indexOf(path);
        const neighbor=paths.slice(i+1).find(path=>remaining.has(path))??paths.slice(0,i).findLast(path=>remaining.has(path));
        spot={path:neighbor,offset:0,index:i};
      }
    }
    snap=next;updateSplitter();
    if(selection===wanted)selection={base:next.base,...(wanted.target===undefined?{}:{target:next.target})};
    repoPrefs().base=next.base;
    syncBranches();
    if(next.id!==old?.id || restart || reload){
      findCache={snapshot:null,entries:new Map(),bytes:0};
      renderFiles(spot??(!restart?repoPrefs().spots[viewKey()]:null),restart||reload,!!sameView&&!restart,ready);
      if(!findPanel.hidden)scheduleFind();
    }else if(!findPanel.hidden&&findPaused){scheduleFind();}
    if(requestedPath){go(requestedPath);requestedPath=null;}
    status(next.warning||(reload?'已刷新差异 · 保留阅读位置':''));
  }catch(error){status(errorMessage(error));}
  finally {
    manualRefreshRunning=false;busy=false;clearTimeout(interval);
    if(pending)runPendingRefresh();
    else {interval=setTimeout(()=>refresh(),2200);const resume=afterRefresh;afterRefresh=null;resume?.();}
  }
}
const watch=new IntersectionObserver(entries=>{
  for(const entry of entries){
    const m=meta.get(entry.target.dataset.path);
    if(m?.block!==entry.target)continue;
    m.near=entry.isIntersecting;
    if(m.near)queueLoad(m);
  }
  trimLoaded();
},{root:reader,rootMargin:'500px 0px'});
function trimLoaded(keep){
  const loaded=[...meta.values()].filter(m=>m.loaded);
  let excess=loaded.length-20;
  const viewport=reader.getBoundingClientRect();
  for(const m of loaded){
    if(excess<=0)break;
    const bounds=m.block.getBoundingClientRect();
    if((bounds.bottom>viewport.top-500&&bounds.top<viewport.bottom+500)||m===keep||m===editing?.m||m.data.issue||$('freeze').checked)continue;
    const height=m.body.offsetHeight;
    unmountEditor(m);
    if(!m.folded)m.body.style.minHeight=`${height}px`;
    m.body.className='file-body waiting';m.body.textContent='等待进入视口…';
    m.loaded=false;m.loading=false;m.data=null;m.blames=null;excess--;
  }
}
const queue=[];let inflight=0;
function queueLoad(m){
  if(m.folded||m.loaded)return;
  if(m.loading)return m.loadDone;
  m.loading=true;
  m.loadDone=new Promise(done=>queue.push({m,done}));pump();
  return m.loadDone;
}
function pump(){
  while(inflight<4 && queue.length){
    const {m,done}=queue.shift();if(meta.get(m.file.path)!==m||m.loaded||m.folded){m.loading=false;done();continue;}
    const id=snap.id;let retry=false;inflight++;
    api.contents(id,m.file.path).then(data=>{
      if(meta.get(m.file.path)!==m)return;
      if(id!==snap.id){retry=true;return;}
      const spot=anchor();
      if(spot?.path===m.file.path && m.resumeOffset)spot.offset=m.resumeOffset;
      m.resumeOffset=0;m.data=data;m.loaded=true;m.body.style.minHeight='';draw(m);restore(spot);trimLoaded(m);
    }).catch(error=>{
      if(meta.get(m.file.path)!==m)return;
      if(id!==snap.id){retry=true;return;}
      m.data={issue:errorMessage(error)};m.loaded=true;withAnchor(()=>draw(m));
    }).finally(()=>{inflight--;if(retry)queue.push({m,done});else done();pump();});
  }
}
function withAnchor(change){const spot=anchor();change();restore(spot);}
function fold(m,folded,redraw=true){
  m.folded=folded;m.toggle.textContent=folded?'▸':'▾';m.toggle.setAttribute('aria-expanded',String(!folded));m.body.hidden=folded;
  if(redraw&&!folded){if(m.loaded){if(preferences.blame)loadBlame(m);}else queueLoad(m);}
}
function renderFiles(spot,rebuild=false,preserveLayout=false,ready=null){
  const old=meta, next=new Map();
  const focused=[...old.values()].find(m=>editors.get(m.body)?.view.hasFocus);
  const scope=JSON.stringify([root,viewKey()]);
  for(const file of snap.files){
    const prior=old.get(file.path);
    const identity=JSON.stringify([scope,snap.baseOid,snap.targetOid,snap.head,file]);
    let m=!rebuild&&prior?.identity===identity ? prior : null;
    if(!m){
      const block=node('article','file'), title=node('div','file-title'), body=node('div','file-body waiting','等待进入视口…');
      block.dataset.path=file.path;
      const flag=node('span','badge '+file.status,file.status);
      m={file,block,body,identity,loaded:false,loading:false,renderToken:0};
      m.toggle=button('',()=>toggleFold(m),'fold');
      m.toggle.setAttribute('aria-label','折叠或展开 '+file.path);
      const name=file.path.split('/').at(-1), dir=file.path.slice(0,-name.length);
      const path=node('div','file-path');
      path.title=file.from===file.path?file.path:`${file.from} → ${file.path}`;
      path.append(node('strong','file-name',name));
      if(dir)path.append(node('span','file-dir',dir.slice(0,-1)));
      if(file.from!==file.path)path.append(node('span','file-dir',`← ${file.from}`));
      m.ordinal=node('span','file-ordinal');
      m.info=node('span','stats');
      title.append(m.toggle,flag,path,m.ordinal,m.info);block.append(title,body);
      if(preserveLayout&&prior){
        if(!prior.folded)body.style.minHeight=`${prior.body.offsetHeight}px`;
        syncHorizontal(body,Number(prior.body.dataset.horizontalScroll||0));
      }
    }
    const ordinal=`${next.size+1}/${snap.files.length}`;
    m.ordinal.textContent=ordinal;
    m.ordinal.title=`第 ${next.size+1} 个差异文件，共 ${snap.files.length} 个`;
    fold(m,foldedPaths.has(file.path),false);
    next.set(file.path,m);
  }
  if(rebuild||!preserveLayout){
    const fragment=document.createDocumentFragment();
    for(const m of next.values())fragment.append(m.block);
    fragment.append(next.size?node('div','reader-tail'):node('div','empty','没有差异。试试切换基准或目标分支。'));
    for(const m of old.values())if(next.get(m.file.path)!==m){watch.unobserve(m.block);unmountEditor(m);}
    meta=next;reader.replaceChildren(fragment);
  }else{
    for(const m of old.values())if(next.get(m.file.path)!==m){
      watch.unobserve(m.block);unmountEditor(m);m.block.remove();
    }
    meta=next;
    // Leave unchanged files attached so a save doesn't detach all their editors.
    let cursor=reader.firstChild;
    for(const m of meta.values()){
      if(m.block!==cursor)reader.insertBefore(m.block,cursor);
      cursor=m.block.nextSibling;
    }
    const tailClass=meta.size?'reader-tail':'empty';
    if(cursor?.className!==tailClass){
      cursor?.remove();
      reader.append(node('div',tailClass,meta.size?'':'没有差异。试试切换基准或目标分支。'));
    }
  }
  const readyFile=ready&&meta.get(ready.path);
  if(readyFile){
    readyFile.data=ready.data;readyFile.loaded=true;readyFile.body.style.minHeight='';draw(readyFile);
  }
  if(focused&&next.get(focused.file.path)===focused&&!editors.get(focused.body)?.view.hasFocus)editors.get(focused.body)?.view.focus();
  if(spot)restore(spot);else reader.scrollTop=0;
  meta.forEach(m=>watch.observe(m.block));renderTree();saveAnchor();
}
function toggleFold(m){
  if(editing?.m===m)return;
  withAnchor(()=>{
    const folded=!m.folded;
    if(folded)foldedPaths.add(m.file.path);else foldedPaths.delete(m.file.path);
    fold(m,folded);
  });
}
const tabSize=4;
function indentColumns(text){
  let columns=0;
  for(let i=0;i<text.length;i++){
    if(text[i]===' ')columns++;
    else if(text[i]==='\t')columns+=tabSize-columns%tabSize;
    else return columns;
  }
  return 0;
}
function indentStep(text){
  let step=tabSize;
  for(const line of text.split('\n')){
    const columns=indentColumns(visibleLine(line));
    if(columns>=2)step=Math.min(step,columns);
    if(step===2)break;
  }
  return step;
}
function indentGuide(columns,step){
  const guide=node('span','indent-guide');
  guide.setAttribute('aria-hidden','true');
  guide.style.width=`${columns}ch`;
  guide.style.setProperty('--indent-step',`${step}ch`);
  return guide;
}
const editableInlineRanges=new WeakMap();
function editableCode(value,language,m,line,ranges){
  const code=codeCell(value,language,ranges,'added',m.rightIndent);
  if(!m.data.editable||!line)return code;
  if(ranges?.length)editableInlineRanges.set(code,{line,ranges});
  code.classList.add('editable-code');
  return code;
}
function codeCell(value,language,ranges,kind,step=tabSize){
  const n=node('code','code'), text=node('span','code-text');value=visibleLine(value??'');
  const columns=indentColumns(value);
  if(columns>=step)text.append(indentGuide(columns,step));
  const code=language&&value?hljs.highlight(value,{language,ignoreIllegals:true}).value:null;
  if(code!==null)text.insertAdjacentHTML('beforeend',code);
  else text.append(value);
  if(ranges?.length){
    const walker=document.createTreeWalker(text,NodeFilter.SHOW_TEXT), leaves=[];
    for(let leaf=walker.nextNode();leaf;leaf=walker.nextNode())leaves.push(leaf);
    let offset=0,index=0;
    for(const leaf of leaves){
      const end=offset+leaf.length;
      if(ranges[index]?.from<end){
        const fragment=document.createDocumentFragment();let cursor=offset;
        while(ranges[index]?.from<end){
          const {from,to}=ranges[index], start=Math.max(from,offset), stop=Math.min(to,end);
          fragment.append(leaf.data.slice(cursor-offset,start-offset),node('span',`inline-change inline-${kind}`,leaf.data.slice(start-offset,stop-offset)));
          cursor=stop;
          if(to>end)break;
          index++;
        }
        fragment.append(leaf.data.slice(cursor-offset));leaf.replaceWith(fragment);
      }
      offset=end;
    }
  }
  n.append(text);return n;
}
function syncHorizontal(body,next){
  body.dataset.horizontalScroll=next;
  body.style.setProperty('--code-scroll',`${-next}px`);
  const view=editors.get(body)?.view;
  if(view)view.scrollDOM.scrollLeft=next;
}
reader.addEventListener('wheel',event=>{
  if(event.ctrlKey)return;
  const delta=event.shiftKey?(event.deltaX||event.deltaY):event.deltaX;
  if(!delta||(!event.shiftKey&&Math.abs(delta)<=Math.abs(event.deltaY)))return;
  const body=event.target.closest('.file-body');
  if(!body)return;
  const view=editors.get(body)?.view;
  let limit=view?view.scrollDOM.scrollWidth-view.scrollDOM.clientWidth:0;
  for(const text of body.querySelectorAll('.code-text')){
    limit=Math.max(limit,text.offsetWidth+14-text.parentElement.clientWidth);
  }
  const offset=Number(body.dataset.horizontalScroll||0);
  if(!limit&&!offset)return;
  event.preventDefault();
  syncHorizontal(body,Math.max(0,Math.min(limit,offset+delta*(event.deltaMode===1?20:event.deltaMode===2?reader.clientWidth:1))));
},{passive:false,capture:true});
function fileLanguage(path){
  const name=path.split('/').at(-1).toLowerCase();
  const ext=name.split('.').at(-1), lang=Object.hasOwn(aliases,ext)?aliases[ext]:ext;
  return ['dockerfile','makefile'].includes(name)?'bash':Object.hasOwn(languages,lang)?lang:'plain';
}
class EditorIndentGuide extends WidgetType {
  constructor(columns,step){super();this.columns=columns;this.step=step;}
  eq(other){return this.columns===other.columns&&this.step===other.step;}
  toDOM(){return indentGuide(this.columns,this.step);}
}
function editorHighlight(language,step){
  function decorations(view){
    const marks=[], template=document.createElement('template');
    let lastLine=0;
    for(const {from,to} of view.visibleRanges){
      for(let line=view.state.doc.lineAt(from);line.from<=to;line=view.state.doc.line(line.number+1)){
        if(line.number>lastLine&&line.length){
          const columns=indentColumns(line.text);
          if(columns>=step)marks.push(Decoration.widget({widget:new EditorIndentGuide(columns,step),side:1}).range(line.from));
          template.innerHTML=hljs.highlight(line.text,{language,ignoreIllegals:true}).value;
          let pos=line.from;
          function visit(parent){
            for(const child of parent.childNodes){
              if(child.nodeType===Node.TEXT_NODE){pos+=child.length;continue;}
              const start=pos;visit(child);
              if(pos>start&&child.className)marks.push(Decoration.mark({class:child.className}).range(start,pos));
            }
          }
          visit(template.content);
        }
        lastLine=Math.max(lastLine,line.number);
        if(line.to>=to)break;
      }
    }
    return Decoration.set(marks,true);
  }
  return ViewPlugin.fromClass(class {
    constructor(view){this.decorations=decorations(view);}
    update(update){if(update.docChanged||update.viewportChanged)this.decorations=decorations(update.view);}
  },{decorations:plugin=>plugin.decorations});
}
const parsedFiles=new WeakMap();
function compareFile(data){
  const space=preferences.space;
  const cached=parsedFiles.get(data);
  if(cached?.space===space)return cached.parsed;
  const parsed=compare(data.before,data.after,space);
  parsedFiles.set(data,{space,parsed});
  return parsed;
}
function draw(m){
  if(m.folded||!m.loaded||m===editing?.m)return;
  unmountEditor(m);
  const {data,body,file}=m;body.className='file-body';body.replaceChildren();
  if(data.issue){body.append(node('div','notice',data.issue));return;}
  const parsed=compareFile(data);
  if(!parsed){body.append(node('div','notice','差异太复杂，已停止计算；可以在外部编辑器查看原文件。'));return;}
  const language=fileLanguage(file.path), leftIndent=indentStep(data.before);
  m.rightIndent=indentStep(data.after);
  m.stats=`+${parsed.added} / −${parsed.removed}`;m.info.textContent=m.stats;
  if(m.treeItem?.isConnected)m.treeItem.querySelector('.stats').textContent=m.stats;
  const unified=preferences.mode==='unified';
  const aligned=new Map();
  const inlineDeadline=performance.now()+80;
  for(const group of parsed.groups){
    if(!group.changed)continue;
    aligned.set(group,alignChangedRows(group).map(({old,next})=>({old,next,
      changes:old&&next&&performance.now()<inlineDeadline?inlineChanges(old.a,next.b,preferences.space):null
    })));
  }
  function line(parent,{l,r,a,b},kind='',changes){
    const row=node('div',`line ${unified?'unified':'split'} ${kind}`);
    const number=(value,side)=>{
      const n=node('span',`ln ${side}`,value??'');
      if(value){n.dataset.line=value;n.dataset.side=side;annotate(n,m);}
      return n;
    };
    if(unified)row.append(number(l,'left'),number(r,'right'),node('span','mark',kind==='deleted'?'−':kind==='added'?'+':''),
      kind==='deleted'?codeCell(a,language,changes?.left,'removed',leftIndent):editableCode(b??a,language,m,r,changes?.right));
    else {
      const tint=value=>kind==='changed'?(l&&r?'modified':value?(l?'deleted':'added'):'gap'):'';
      const left=node('div',`side ${tint(l)}`),right=node('div',`side ${tint(r)}`);
      left.dataset.pane='left';right.dataset.pane='right';
      left.append(number(l,'left'),codeCell(a,language,changes?.left,'removed',leftIndent));
      right.append(number(r,'right'),editableCode(b,language,m,r,changes?.right));row.append(left,right);
    }
    parent.append(row);
  }
  for(const group of parsed.groups){
    if(group.changed){
      const chunk=node('div','hunk');body.append(chunk);
      const leftChanges=new Map(), rightChanges=new Map();
      for(const {old,next,changes} of aligned.get(group)){
        if(unified){
          if(changes){leftChanges.set(old.l,changes);rightChanges.set(next.r,changes);}
        }else line(chunk,{...old,...next},'changed',changes);
      }
      if(unified){
        group.left.forEach(row=>line(chunk,row,'deleted',leftChanges.get(row.l)));
        group.right.forEach(row=>line(chunk,row,'added',rightChanges.get(row.r)));
      }
      if(data.editable&&!preferences.space){
        const restore=button(unified?'还原此处…':'',()=>restoreChunk(m,group,chunk),unified?'restore-unified':'restore-chunk');
        restore.title='用左侧基准恢复此处（可撤销）';restore.setAttribute('aria-label','用左侧基准恢复此处');
        chunk.append(restore);
      }
    }else group.rows.forEach(row=>line(body,row));
  }
  if(!parsed.added&&!parsed.removed)body.prepend(node('div','notice','无文本差异（可能为重命名、权限变化或仅空白不同）。'));
  if(data.editable)mountEditor(m);
  paintFindMatches(m);
  if(preferences.blame)loadBlame(m);
}
function annotate(n,m){
  if(!preferences.blame)return;
  const annotation=m.blames?.[n.dataset.side]?.[Number(n.dataset.line)-1];
  if(!annotation||n.querySelector('.blame'))return;
  n.append(node('span','blame',`${annotation.date} ${annotation.name}`.trim()));
  n.title=`${annotation.date} ${annotation.name}`.trim();
}
let blameSerial=Promise.resolve();
function loadBlame(m){
  if(m.blames||m.blaming||m.data.issue)return;
  m.blaming=true;const id=snap.id;
  blameSerial=blameSerial.then(async()=>{
    if(meta.get(m.file.path)!==m||!preferences.blame||m.folded||id!==snap.id)return;
    m.blames=await api.blame(id,m.file.path);
    if(preferences.blame&&meta.get(m.file.path)===m)m.body.querySelectorAll('[data-line]').forEach(n=>annotate(n,m));
  }).catch(()=>{}).finally(()=>{m.blaming=false;});
}
const checkoutKey=()=>JSON.stringify([root,snap?.current??snap?.head]);
class DiffGap extends WidgetType {
  constructor(height){super();this.height=height;}
  eq(other){return this.height===other.height;}
  get estimatedHeight(){return this.height;}
  toDOM(){const gap=node('div','editor-gap');gap.style.height=`${this.height}px`;gap.setAttribute('aria-hidden','true');return gap;}
}
const findMark=StateEffect.define();
const editorFind=StateField.define({
  create:()=>Decoration.none,
  update:(value,tr)=>{
    if(tr.docChanged)value=Decoration.none;
    for(const effect of tr.effects)if(effect.is(findMark)){
      value=Decoration.set(effect.value,true);
    }
    return value;
  },
  provide:field=>EditorView.decorations.from(field)
});
function mountEditor(m){
  const {body}=m, bodyBounds=body.getBoundingClientRect();
  const editableCells=[...body.querySelectorAll('.editable-code')];
  const code=editableCells[0]??body.querySelector('.side[data-pane=right] > .code, .line.unified > .code');
  const cells=editableCells.map(cell=>cell.getBoundingClientRect().top);
  const gaps=cells.flatMap((top,i)=>{
    const previous=i?cells[i-1]+20:bodyBounds.top;
    const height=top-previous;
    return height>0?[[i+1,height]]:[];
  });
  if(!cells.length&&body.offsetHeight)gaps.push([1,body.offsetHeight]);
  const doc=m.data.after.replaceAll('\r\n','\n');
  const inlineField=StateField.define({
    create:state=>Decoration.set(editableCells.flatMap(cell=>{
      const change=editableInlineRanges.get(cell);
      if(!change)return [];
      const offset=state.doc.line(change.line).from;
      return change.ranges.map(({from,to})=>Decoration.mark({class:'inline-change inline-added'}).range(offset+from,offset+to));
    }),true),
    update:(value,tr)=>value.map(tr.changes),
    provide:field=>EditorView.decorations.from(field)
  });
  const host=node('div','diff-editor');
  const place=()=>{
    if(code?.getClientRects().length)host.style.left=`${code.getBoundingClientRect().left-body.getBoundingClientRect().left}px`;
    else if(!code)host.style.left=preferences.mode==='split'?'calc(var(--left-width, 50%) + 39px)':'96px';
  };
  place();
  const observer=new ResizeObserver(place);
  observer.observe(body);
  if(code)observer.observe(code);
  body.append(host);body.classList.add('has-editor');
  const nonce=document.querySelector('meta[http-equiv="Content-Security-Policy"]').content.match(/'nonce-([^']+)'/)?.[1]??'';
  const gapField=StateField.define({
    create:state=>Decoration.set(gaps.map(([line,height])=>Decoration.widget({widget:new DiffGap(height),block:true,side:-1}).range(state.doc.line(line).from))),
    update:(value,tr)=>value.map(tr.changes),
    provide:field=>EditorView.decorations.from(field)
  });
  const e={m,checkout:checkoutKey(),host,observer,height:body.offsetHeight};
  const extensions=[
    EditorState.tabSize.of(tabSize),EditorView.cspNonce.of(nonce),gapField,history(),EditorView.darkTheme.of(true),
    editorHighlight(fileLanguage(m.file.path),m.rightIndent),inlineField,editorFind,
    EditorState.changeFilter.of(()=>{
      if(opening||e.saving||meta.get(m.file.path)!==m||checkoutKey()!==e.checkout||
        selection.base!==snap.base||(selection.target!==undefined&&selection.target!==snap.target))return false;
      if(editing&&editing!==e){status('请先保存或取消另一文件的修改。');return false;}
      return true;
    }),
    EditorView.contentAttributes.of({'aria-label':'编辑当前分支代码',spellcheck:'false'}),
    keymap.of([
      {key:'Mod-s',run:()=>{if(editing===e)void commitEdit();return true;}},
      {key:'Escape',run:()=>{if(!menu.hidden)menu.hidden=true;else if(editing===e)cancelEdit(e);return true;}},
      ...historyKeymap,...defaultKeymap
    ]),
    EditorView.updateListener.of(update=>{
      if(!update.docChanged)return;
      const dirty=!update.state.doc.eq(e.originalDoc);
      editing=dirty?e:null;fitEditor(e);
      status(dirty?'有未保存修改 · ⌘S 保存 · Esc 取消':'');
      if(!findPanel.hidden)scheduleFind();
    })
  ];
  const initial=EditorState.create({doc,extensions});
  Object.assign(e,{originalDoc:initial.doc,extensions,view:new EditorView({state:initial,parent:host})});
  editors.set(body,e);
  fitEditor(e);
  e.view.scrollDOM.scrollLeft=Number(body.dataset.horizontalScroll||0);
  e.view.scrollDOM.addEventListener('scroll',()=>{
    const {scrollLeft:x,scrollWidth,clientWidth}=e.view.scrollDOM;
    if(x!==Number(body.dataset.horizontalScroll||0)&&x<scrollWidth-clientWidth)syncHorizontal(body,x);
  });
}
function fitEditor({m,view,originalDoc,height}){
  const doc=view.state.doc;
  const rows=text=>text.lines-Number(text.lines>1&&!text.line(text.lines).length);
  m.body.style.minHeight=`${Math.max(height+Math.max(0,rows(doc)-rows(originalDoc))*20,20)}px`;
}
function unmountEditor(m){
  dropFindMatches(m);
  const e=editors.get(m.body);
  if(!e)return;
  editors.delete(m.body);e.observer.disconnect();e.view.destroy();e.host.remove();
  m.body.classList.remove('has-editor');m.body.style.minHeight='';
}
function cancelEdit(e){
  if(e.saving)return;
  const {view,m,extensions,originalDoc}=e;
  withAnchor(()=>{
    const selection={anchor:Math.min(view.state.selection.main.head,originalDoc.length)};
    view.setState(EditorState.create({doc:originalDoc,selection,extensions}));
    editing=null;fitEditor(e);syncHorizontal(m.body,Number(m.body.dataset.horizontalScroll||0));
  });
  if(!findPanel.hidden)scheduleFind();
  status();void refresh();
}
function restoreChunk(m,group,chunk){
  if(busy){
    const data=m.data;
    afterRefresh=()=>{
      if(m.data===data&&meta.get(m.file.path)===m)restoreChunk(m,group,chunk);
      else status('差异已更新，请重新点击要恢复的改动。');
    };
    return;
  }
  if(!m.data?.editable||meta.get(m.file.path)!==m)return;
  if(editing){status(editing.saving?'正在保存，请稍后再试。':'请先保存或取消右栏编辑。');return;}
  const value=restoreGroup(m.data.after,group);
  const restored={path:m.file.path,line:group.start+1,
    y:chunk.getBoundingClientRect().top-reader.getBoundingClientRect().top};
  editing={m,checkout:checkoutKey(),value,restored};void commitEdit();
}
async function commitEdit(){
  const e=editing;if(!e||e.saving)return;
  e.saving=true;
  try {
    if(!snap||snap.targetOid||checkoutKey()!==e.checkout)throw new Error('当前不是原工作区，请切回后再保存。');
    if(busy){
      e.saving=false;afterRefresh=()=>{if(editing===e)void commitEdit();};return;
    }
    const draft=e.view?.state.doc;
    const value=draft?restoreLineEndings(e.m.data.after,draft.toString()):e.value;
    if(e.view)e.view.contentDOM.contentEditable='false';
    const next=latestSnapshot;
    const id=next&&viewKey(next)===viewKey()&&next.root===root?next.id:snap.id;
    await api.save(id,e.m.file.path,e.m.data.token,value);
    if(e.restored){
      editing=null;await refresh(true,false,false,e.restored);return;
    }
    const height=e.m.body.offsetHeight;
    editing=null;unmountEditor(e.m);
    // Keep the file's footprint while replacing the stale Diff.
    e.m.body.style.minHeight=`${height}px`;
    e.m.body.className='file-body waiting';e.m.body.textContent='正在刷新…';
    await refresh(true);
    if(meta.get(e.m.file.path)===e.m){
      e.m.loaded=false;e.m.blames=null;queueLoad(e.m);
    }
  }catch(error){
    if(!e.view)editing=null;
    status(errorMessage(error));
  } finally {e.saving=false;if(editing===e&&e.view)e.view.contentDOM.contentEditable='true';}
}
async function replayHistory(redo){
  if(editing||!snap||snap.targetOid||!snap.current)return;
  if(busy){
    const checkout=checkoutKey();
    afterRefresh=()=>{if(checkoutKey()===checkout)void replayHistory(redo);};
    return;
  }
  const action=redo?'重做':'撤销';
  busy=true;
  let path;
  try {path=await api.history(snap.id,redo);}
  catch(error){status(errorMessage(error));}
  finally{busy=false;}
  clearTimeout(interval);interval=setTimeout(()=>refresh(),2200);
  if(path){await refresh(true);if(!busy)status(`已${action}：${path}`);}
  else {
    if(path===null)status(`没有可${action}的操作。`);
    const resume=afterRefresh;afterRefresh=null;resume?.();
    if(pending&&!busy)runPendingRefresh();
  }
}
function redraw(){
  withAnchor(()=>meta.forEach(m=>{if(m.loaded&&!m.folded)draw(m);}));
  if(!findPanel.hidden)scheduleFind();
}
let navigation=0, lastJump;
async function navigate(direction){
  const files=[...meta.values()], activeRoot=root, view=viewKey(), request=++navigation;
  const center=reader.getBoundingClientRect().top+reader.clientHeight/2;
  const previous=lastJump?.hunk.isConnected&&Math.abs(reader.scrollTop-lastJump.scrollTop)<2?lastJump.hunk:null;
  const current=previous?files.findIndex(m=>m.body.contains(previous))
    :files.findIndex(m=>m.block.getBoundingClientRect().bottom>center);
  const start=current<0&&direction<0?files.length-1:current;
  for(let i=start;i>=0&&i<files.length;i+=direction){
    const m=files[i];
    if(m.folded)continue;
    if(!m.loaded)await queueLoad(m);
    if(request!==navigation||root!==activeRoot||viewKey()!==view||meta.get(m.file.path)!==m)return;
    if(m.folded)continue;
    const middle=reader.getBoundingClientRect().top+reader.clientHeight/2;
    const titleHeight=m.block.firstElementChild.getBoundingClientRect().height;
    const point=hunk=>{
      const rect=hunk.getBoundingClientRect();
      // Keep the start of tall changes visible, even when the whole block cannot fit.
      return rect.top+Math.min(rect.height/2,Math.max(0,reader.clientHeight/2-titleHeight-20));
    };
    const hunks=[...m.body.querySelectorAll('.hunk')];
    const active=i===current?hunks.indexOf(previous):-1;
    const matches=(h,index)=>i!==current||(active>=0?direction*(index-active)>0:direction*(point(h)-middle)>4);
    const next=direction>0?hunks.find(matches):hunks.findLast(matches);
    if(!next)continue;
    reader.scrollTop+=point(next)-middle;
    lastJump={hunk:next,scrollTop:reader.scrollTop};
    selectedPath=m.file.path;paintSelection();saveAnchor();return;
  }
}
async function pickRoot(pick){
  if(editing){status('请先保存或取消右栏编辑。');return;}
  if(opening)return;
  opening=true;
  try {await openRoot(await pick());}
  catch(error){status(errorMessage(error));}
  finally {opening=false;}
}
$('open').onclick=()=>void pickRoot(()=>api.open());
$('recent').onchange=e=>{const path=e.target.value;e.target.value='';if(path)void pickRoot(()=>api.recent(path));};
for(const which of ['base','target'])$(which).onclick=()=>toggleBranches(which);
branchSearch.oninput=renderBranches;
branchSearch.onkeydown=event=>{
  if(event.isComposing)return;
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeBranches(true);return;}
  if(event.key==='Tab'){closeBranches(true);return;}
  if(!matches.length)return;
  if(event.key==='Enter'){event.preventDefault();submitBranch(matches[activeOption].ref);}
  if(event.key==='ArrowDown'||event.key==='ArrowUp'){
    event.preventDefault();highlightBranch(Math.max(0,Math.min(matches.length-1,activeOption+(event.key==='ArrowDown'?1:-1))));
  }
};
window.addEventListener('pointerdown',event=>{
  if(picking&&!branchPicker.contains(event.target)&&!$(picking).contains(event.target))closeBranches();
});
$('files').onclick=()=>setDrawer(panel.hidden);
$('filter').oninput=renderTree;
$('pin').onclick=()=>{pinned=!pinned;$('pin').setAttribute('aria-pressed',String(pinned));};
$('locate').onclick=()=>{const spot=anchor();if(!spot)return;$('filter').value='';selectedPath=spot.path;renderTree();const item=meta.get(spot.path)?.treeItem;if(item){let p=item.parentElement;while(p&&p!==panel){if(p.tagName==='DETAILS')p.open=true;p=p.parentElement;}item.scrollIntoView({block:'nearest'});}};
$('prev').onclick=()=>navigate(-1);$('next').onclick=()=>navigate(1);
$('undo').onclick=()=>{
  if(editing?.saving){status('正在保存，请稍后再试。');return;}
  if(editing?.view){
    const {view}=editing;
    if(!undo(view))status('没有可撤销的输入。');
    view.focus();
    return;
  }
  if(!snap||snap.targetOid||!snap.current){status('只能撤销当前工作区中的修改。');return;}
  void replayHistory(false);
};
$('freeze').onchange=()=>{status();clearTimeout(interval);if(!$('freeze').checked)refresh(true);};
function requestManualRefresh(restart){
  if(manualRefreshRunning)return;
  clearTimeout(refreshButtonTimer);
  const activeRoot=root, activeSelection=selection;
  refreshButtonTimer=setTimeout(()=>{
    // Ignore a delayed click if the user has since switched comparisons.
    if(root===activeRoot&&selection.base===activeSelection.base&&selection.target===activeSelection.target){
      void refresh(true,restart,!restart);
    }
  },250);
}
$('refresh').onclick=()=>requestManualRefresh(false);
$('restart').onclick=()=>requestManualRefresh(true);
const splitter=$('splitter');
let splitWidth=50, splitDrag;
function setSplitWidth(value){
  splitWidth=Math.max(20,Math.min(80,value));
  reader.style.setProperty('--left-width',`${splitWidth}%`);
  splitter.style.left=`${reader.clientWidth*splitWidth/100}px`;
  splitter.setAttribute('aria-valuenow',String(Math.round(splitWidth)));
}
function updateSplitter(){splitter.hidden=preferences.mode!=='split'||!snap?.files.length;}
function saveSplitWidth(){preferences.splitWidth=splitWidth;persist();}
new ResizeObserver(()=>setSplitWidth(splitWidth)).observe(reader);
splitter.onpointerdown=event=>{
  if(event.button!==0)return;
  event.preventDefault();splitDrag={id:event.pointerId,spot:anchor()};
  splitter.setPointerCapture(event.pointerId);splitter.classList.add('dragging');
};
splitter.onpointermove=event=>{
  if(splitDrag?.id!==event.pointerId)return;
  setSplitWidth(100*(event.clientX-reader.getBoundingClientRect().left)/reader.clientWidth);restore(splitDrag.spot);
};
splitter.onlostpointercapture=()=>{splitDrag=null;splitter.classList.remove('dragging');saveSplitWidth();};
splitter.ondblclick=()=>{withAnchor(()=>setSplitWidth(50));saveSplitWidth();};
splitter.onkeydown=event=>{
  const value={ArrowLeft:splitWidth-5,ArrowRight:splitWidth+5,Home:20,End:80}[event.key];
  if(typeof value!=='number')return;
  event.preventDefault();withAnchor(()=>setSplitWidth(value));saveSplitWidth();
};
function syncMode(){
  const unified=preferences.mode==='unified', mode=$('mode');
  mode.setAttribute('aria-pressed',String(unified));
  mode.querySelector('use').setAttribute('href',unified?'#i-unified':'#i-split');
  mode.dataset.tip=unified?'当前：统一差异；点击切换为并排差异':'当前：并排差异；点击切换为统一差异';
}
$('mode').onclick=()=>{if(editing){status('请先保存或取消右栏编辑。');return;}preferences.mode=preferences.mode==='split'?'unified':'split';syncMode();updateSplitter();redraw();persist();};
$('space').onchange=()=>{if(editing){$('space').checked=preferences.space;status('请先保存或取消右栏编辑。');return;}preferences.space=$('space').checked;redraw();persist();};
const menu=$('context');let contextFile;
reader.parentElement.oncontextmenu=event=>{
  if((!reader.contains(event.target)&&event.target!==splitter)||!snap)return;
  event.preventDefault();
  const hit=event.target.closest('.file')??document.elementsFromPoint(event.clientX,event.clientY).map(el=>el.closest('.file')).find(Boolean);
  contextFile=meta.get(hit?.dataset.path);
  $('fold-file').hidden=!contextFile;$('fold-file').disabled=editing?.m===contextFile&&!!editing;
  $('fold-file').textContent=contextFile?.folded?'展开此文件':'折叠此文件';
  for(const id of ['undo-edit','redo-edit'])$(id).disabled=!!editing||!!snap.targetOid||!snap.current;
  for(const id of ['expand-all','collapse-all'])$(id).disabled=!!editing||!snap.files.length;
  $('blame-toggle').textContent=preferences.blame?'隐藏 Git Blame':'显示 Git Blame';menu.hidden=false;
  const {width,height}=menu.getBoundingClientRect();
  const x=event.clientX+width>innerWidth?event.clientX-width:event.clientX;
  const y=event.clientY+height>innerHeight?event.clientY-height:event.clientY;
  menu.style.left=`${Math.max(0,x)}px`;
  menu.style.top=`${Math.max(0,y)}px`;
  $('blame-toggle').focus({preventScroll:true});
};
window.addEventListener('pointerdown',e=>{if(!menu.contains(e.target))menu.hidden=true;});
for(const [id,redo] of [['undo-edit',false],['redo-edit',true]])$(id).onclick=()=>{menu.hidden=true;void replayHistory(redo);};
$('blame-toggle').onclick=()=>{preferences.blame=!preferences.blame;menu.hidden=true;redraw();persist();};
$('fold-file').onclick=()=>{menu.hidden=true;const m=contextFile&&meta.get(contextFile.file.path);if(m)toggleFold(m);};
function foldAll(state){
  menu.hidden=true;if(editing)return;
  withAnchor(()=>{
    foldedPaths.clear();
    for(const m of meta.values()){
      if(state)foldedPaths.add(m.file.path);
      fold(m,state,false);
      if(!state){if(m.loaded)draw(m);watch.unobserve(m.block);watch.observe(m.block);}
    }
  });
}
$('expand-all').onclick=()=>foldAll(false);$('collapse-all').onclick=()=>foldAll(true);
const findPanel=$('code-find'), findQuery=$('find-query'), findCount=$('find-count');
const findToggle=$('find-open'), findScope=$('find-scope');
let findVersion=0, findTimer, findResults=[], findIndex=-1, findFocus, findPaused=false, findSearching=false, pendingFindMove=0;
const findCacheLimit=16*1024*1024;
let findCache={snapshot:null,entries:new Map(),bytes:0};
function searchFileContents(cache,id,m){
  if(m.loaded)return m.data;
  const cached=cache.entries.get(m.file.path);
  if(cached)return cached;
  const pending=api.contents(id,m.file.path).then(data=>{
    const bytes=data.issue?0:(data.before.length+data.after.length)*2;
    if(bytes&&cache.bytes+bytes<=findCacheLimit)cache.bytes+=bytes;
    else cache.entries.delete(m.file.path);
    return data;
  },()=>{cache.entries.delete(m.file.path);return null;});
  cache.entries.set(m.file.path,pending);
  return pending;
}
let findByPath=new Map(), activeFindMatch;
const findPainted=new Map();
const ordinaryFindMark=Decoration.mark({class:'editor-find-hit'});
const activeFindMark=Decoration.mark({class:'editor-find-match'});
function dropFindMatches(m){
  const painted=findPainted.get(m);
  if(!painted)return;
  const hits=CSS.highlights.get('diff-find-hit');
  for(const range of painted.ranges)hits?.delete(range);
  if(activeFindMatch?.path===m.file.path)CSS.highlights.delete('diff-find-match');
  findPainted.delete(m);
}
function clearFindMatch(){
  CSS.highlights.delete('diff-find-hit');CSS.highlights.delete('diff-find-match');
  for(const {view} of findPainted.values()){
    // The editor that just changed its document already cleared its own marks.
    if(view?.state.field(editorFind).size)view.dispatch({effects:findMark.of([])});
  }
  findPainted.clear();findByPath.clear();activeFindMatch=null;
}
function findRange(code,{from,to}){
  if(!code)return;
  const walker=document.createTreeWalker(code,NodeFilter.SHOW_TEXT), range=document.createRange();
  let offset=0, started=false;
  for(let leaf=walker.nextNode();leaf;leaf=walker.nextNode()){
    const end=offset+leaf.length;
    if(!started&&from<end){range.setStart(leaf,from-offset);started=true;}
    if(started&&to<=end){range.setEnd(leaf,to-offset);return range;}
    offset=end;
  }
}
function paintEditorFind(m){
  const painted=findPainted.get(m);
  if(!painted?.view)return;
  const {view,positions}=painted;
  view.dispatch({effects:findMark.of(positions.map(({match,from,to})=>
    (match===activeFindMatch?activeFindMark:ordinaryFindMark).range(from,to)))});
}
function paintActiveFind(range){
  const active=new Highlight(range);active.priority=1;
  CSS.highlights.set('diff-find-match',active);
}
function paintFindMatches(m){
  const matches=findByPath.get(m.file.path);
  if(!matches?.length||!m.loaded||m.data?.issue)return;
  const hits=CSS.highlights.get('diff-find-hit');
  const view=editors.get(m.body)?.view, positions=[], ranges=[];
  const codes=new Map();
  for(const number of m.body.querySelectorAll('.ln[data-line]')){
    codes.set(`${number.dataset.side}:${number.dataset.line}`,
      (number.closest('.side')??number.closest('.line')).querySelector('.code-text'));
  }
  for(const match of matches){
    const code=codes.get(`${match.side}:${match.line}`);
    if(match===activeFindMatch){
      const active=findRange(code,match);
      if(active)paintActiveFind(active);
    }
    if(view&&code?.parentElement.classList.contains('editable-code')){
      // In unified view an unchanged row is shared by both sides.
      const line=code.closest('.line').querySelector('.ln.right').dataset.line;
      const {from,length}=view.state.doc.line(Number(line));
      if(match.to<=length)positions.push({match,from:from+match.from,to:from+match.to});
    }else{
      const range=findRange(code,match);
      if(range){ranges.push(range);hits.add(range);}
    }
  }
  findPainted.set(m,{view,positions,ranges});
  paintEditorFind(m);
}
function showFindCount(text=findResults.length?`${findIndex+1} / ${findResults.length}`:'无匹配'){
  findCount.textContent=text;
  $('find-prev').disabled=$('find-next').disabled=!findResults.length;
}
function closeFind(restoreFocus=true){
  if(findPanel.hidden)return;
  findPanel.hidden=true;findToggle.setAttribute('aria-expanded','false');
  ++findVersion;clearTimeout(findTimer);findSearching=false;pendingFindMove=0;clearFindMatch();
  if(restoreFocus)(findFocus?.isConnected?findFocus:reader).focus({preventScroll:true});
}
function openFind(){
  if(findPanel.hidden){
    findFocus=document.activeElement;findPanel.hidden=false;findToggle.setAttribute('aria-expanded','true');
    scheduleFind();
  }else if(!editing&&findPaused)scheduleFind();
  findQuery.focus({preventScroll:true});findQuery.select();
}
function scheduleFind(){
  clearTimeout(findTimer);clearFindMatch();findResults=[];findIndex=-1;
  const version=++findVersion, query=findQuery.value, id=snap?.id;
  pendingFindMove=0;
  findPaused=!!editing;
  findSearching=!!(query&&id&&!findPaused);
  if(findPaused){showFindCount('请先保存或取消右栏编辑');return;}
  showFindCount(query&&id?'搜索中…':'');
  if(!findSearching)return;
  findTimer=setTimeout(()=>void searchDiff(query,id,version),120);
}
async function searchDiff(query,id,version){
  const sensitive=$('find-case').getAttribute('aria-pressed')==='true';
  const whole=$('find-word').getAttribute('aria-pressed')==='true';
  const literal=query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'), word='[\\p{L}\\p{N}\\p{M}_$]';
  const pattern=new RegExp(whole?`(?<!${word})${literal}(?!${word})`:literal,sensitive?'gu':'giu');
  const scope=findScope.value;
  if(findCache.snapshot!==id)findCache={snapshot:id,entries:new Map(),bytes:0};
  const cache=findCache, files=[...meta.values()], results=[], limit=5000;
  const valid=()=>version===findVersion&&snap?.id===id&&!findPanel.hidden;
  const unified=preferences.mode==='unified';
  function hasMatch(text){
    pattern.lastIndex=0;
    const matched=pattern.test(text);
    pattern.lastIndex=0;
    return matched;
  }
  function collect(m,side,line,text){
    for(const match of visibleLine(text).matchAll(pattern)){
      results.push({path:m.file.path,side,line,from:match.index,to:match.index+match[0].length});
      if(results.length>limit)break;
    }
  }
  for(let i=0;i<files.length&&results.length<=limit;i+=4){
    const batch=files.slice(i,i+4);
    const data=await Promise.all(batch.map(m=>searchFileContents(cache,id,m)));
    if(!valid())return;
    for(const [index,file] of data.entries()){
      if(!file||file.issue)continue;
      const leftMatch=scope!=='right'&&hasMatch(file.before);
      const rightMatch=scope!=='left'&&hasMatch(file.after);
      if(!leftMatch&&!rightMatch)continue;
      const m=batch[index], parsed=compareFile(file);
      if(!parsed)continue;
      for(const group of parsed.groups){
        const rows=group.changed?Math.max(group.left.length,group.right.length):group.rows.length;
        for(let j=0;j<rows&&results.length<=limit;j++){
          const left=group.changed?group.left[j]:group.rows[j], right=group.changed?group.right[j]:group.rows[j];
          if(leftMatch&&left&&(!unified||group.changed||scope==='left'))collect(m,'left',left.l,left.a);
          if(rightMatch&&right&&results.length<=limit)collect(m,'right',right.r,right.b);
        }
        if(results.length>limit)break;
      }
      if(results.length>limit)break;
    }
  }
  if(!valid())return;
  findResults=results;
  const hits=new Highlight();
  CSS.highlights.set('diff-find-hit',hits);
  for(const match of results.slice(0,limit)){
    if(!findByPath.has(match.path))findByPath.set(match.path,[]);
    findByPath.get(match.path).push(match);
  }
  for(const path of findByPath.keys()){
    const m=meta.get(path);
    if(m)paintFindMatches(m);
  }
  const count=Math.min(results.length,limit);
  showFindCount(count?`共 ${count}${results.length>limit?'+':''} 个匹配`:'无匹配');
  findSearching=false;
  const direction=pendingFindMove;pendingFindMove=0;
  if(direction)void moveFind(direction);
}
async function moveFind(direction){
  if(findSearching){pendingFindMove=direction;return;}
  const size=Math.min(findResults.length,5000);
  if(!size||editing)return;
  findIndex=findIndex<0?(direction>0?0:size-1):(findIndex+direction+size)%size;
  findCount.textContent=`${findIndex+1} / ${size}${findResults.length>size?'+':''}`;
  const index=findIndex, version=findVersion, match=findResults[index], m=meta.get(match.path);
  if(!m)return;
  if(m.folded)toggleFold(m);
  if(!m.loaded)await queueLoad(m);
  if(version!==findVersion||index!==findIndex||editing||meta.get(match.path)!==m)return;
  const number=m.body.querySelector(`.ln.${match.side}[data-line="${match.line}"]`);
  const code=(number?.closest('.side')??number?.closest('.line'))?.querySelector('.code-text');
  const range=findRange(code,match);
  if(!range)return;
  const previous=activeFindMatch&&meta.get(activeFindMatch.path);
  activeFindMatch=match;
  paintActiveFind(range);
  if(previous&&previous!==m)paintEditorFind(previous);
  paintEditorFind(m);
  const rect=range.getBoundingClientRect(), pane=code.parentElement.getBoundingClientRect();
  if(rect.left<pane.left||rect.right>pane.right){
    syncHorizontal(m.body,Math.max(0,Number(m.body.dataset.horizontalScroll||0)+rect.left-pane.left-pane.width/3));
  }
  reader.scrollTop+=rect.top-reader.getBoundingClientRect().top-reader.clientHeight/2;
  selectedPath=m.file.path;paintSelection();saveAnchor();
}
findToggle.onclick=()=>{if(findPanel.hidden)openFind();else closeFind();};
findQuery.oninput=scheduleFind;
findScope.onchange=scheduleFind;
for(const id of ['find-case','find-word'])$(id).onclick=()=>{
  const control=$(id);
  control.setAttribute('aria-pressed',String(control.getAttribute('aria-pressed')!=='true'));
  scheduleFind();findQuery.focus();
};
$('find-prev').onclick=()=>void moveFind(-1);
$('find-next').onclick=()=>void moveFind(1);
$('find-close').onclick=closeFind;
findPanel.onkeydown=event=>{
  if(event.isComposing)return;
  if(event.key==='Enter'&&event.target===findQuery){event.preventDefault();void moveFind(event.shiftKey?-1:1);}
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeFind();}
};
window.addEventListener('keydown',event=>{
  if((event.metaKey||event.ctrlKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='f'){
    event.preventDefault();openFind();return;
  }
  if(event.key==='Escape'&&!menu.hidden){menu.hidden=true;return;}
  const textInput=event.target.closest?.('input,textarea,[contenteditable=true]');
  if(!event.defaultPrevented&&!textInput&&(event.metaKey||event.ctrlKey)&&!event.altKey&&event.key.toLowerCase()==='z'){
    event.preventDefault();menu.hidden=true;void replayHistory(event.shiftKey);return;
  }
  if(editing||textInput)return;
  if(event.altKey&&event.code==='KeyB'){event.preventDefault();setDrawer(panel.hidden);return;}
  if(/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement?.tagName))return;
  if(event.key==='j'||event.key==='k')navigate(event.key==='j'?1:-1);
  if(event.key==='/'){event.preventDefault();setDrawer(true);}
});
const toolbarTip=$('toolbar-tip');
let tipTimer;
for(const control of document.querySelectorAll('.toolbar [data-tip]')){
  const focusable=control.matches('button')?control:control.querySelector('input,select');
  const hide=()=>{clearTimeout(tipTimer);toolbarTip.hidden=true;focusable.removeAttribute('aria-describedby');};
  const show=()=>{
    hide();tipTimer=setTimeout(()=>{
      toolbarTip.textContent=control.dataset.tip;toolbarTip.hidden=false;
      const {left,bottom}=control.getBoundingClientRect();
      toolbarTip.style.left=`${Math.max(6,Math.min(left,innerWidth-toolbarTip.offsetWidth-6))}px`;
      toolbarTip.style.top=`${bottom+6}px`;
      focusable.setAttribute('aria-describedby','toolbar-tip');
    },300);
  };
  control.addEventListener('pointerenter',show);control.addEventListener('pointerleave',hide);
  control.addEventListener('pointerdown',hide);control.addEventListener('focusout',hide);
  control.addEventListener('focusin',()=>{if(focusable.matches(':focus-visible'))show();});
  control.addEventListener('keydown',event=>{if(event.key==='Escape')hide();});
}
api.initialize().then(async result=>{
  preferences={...preferences,...result.preferences};updateRecents();
  setSplitWidth(Number.isFinite(preferences.splitWidth)?preferences.splitWidth:50);
  syncMode();$('space').checked=!!preferences.space;
  requestedPath=result.file;
  if(result.root)await openRoot(result.root);
  else if(result.warning)status(result.warning);
}).catch(err=>status(errorMessage(err)));
