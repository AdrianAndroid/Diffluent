import { app, BrowserWindow, dialog, ipcMain, nativeImage, net, protocol, screen, session } from 'electron';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { repository, snapshot, contents, blame, save, replayEdit } from './git.mjs';

const testing = process.env.DIFFLUENT_TEST_MODE === '1' && !!process.env.DIFFLUENT_TEST_DATA;
const appName='Diffluent';
const iconPath=join(app.getAppPath(),'public','diffluent.png');
if(testing) app.setPath('userData',process.env.DIFFLUENT_TEST_DATA);
const args=(app.isPackaged?process.argv.slice(1):process.argv.slice(2));
function launchArgs(values) {
  const read=key=>{const i=values.indexOf(key);return i<0?null:values[i+1]??null;};
  return {repo:read('--repo'),file:read('--file')};
}
let launch=launchArgs(args), window, activeRoot, current, serial=Promise.resolve();
const known=new Set();
const histories=new Map();
function editHistory(){
  if(!current||current.targetOid||!current.current)throw new Error('只有当前分支的工作区支持撤销或重做。');
  const key=JSON.stringify([current.root,current.current]);
  if(!histories.has(key))histories.set(key,{undo:[],redo:[]});
  return histories.get(key);
}
let preferences={};
let preferenceWrites=Promise.resolve();
const origin='diffluent://app';
protocol.registerSchemesAsPrivileged([{scheme:'diffluent', privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
const dist=join(app.getAppPath(),'dist');
function bind(channel, fn, queue=false) {
  ipcMain.handle(channel, (event,...values)=>{
    const frame=event.senderFrame;
    if(event.sender!==window?.webContents || !frame || frame.parent || !frame.url.startsWith(origin+'/')) throw new Error('未授权请求');
    if(!queue) return fn(...values);
    const result=serial.then(()=>fn(...values));
    serial=result.catch(()=>{});
    return result;
  });
}
async function select(path) {
  const root=await repository(path);
  known.add(root); activeRoot=root; current=null; return root;
}
function capture(id,path) {
  const snap=current;
  if(!snap || snap.id!==id) throw new Error('快照已更新，请重试');
  const file=snap.byPath.get(path);
  if(!file) throw new Error('文件不在当前比较范围中');
  return {snap,file};
}
function makeWindow() {
  const {x,y,width,height}=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  window=new BrowserWindow({x,y,width,height,minWidth:Math.min(730,width),minHeight:Math.min(480,height),show:!testing,backgroundColor:'#11161e',title:appName,titleBarStyle:'hiddenInset',trafficLightPosition:{x:12,y:12},webPreferences:{preload:join(import.meta.dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  window.on('closed',()=>{window=null;});
  window.loadURL(origin+'/');
}
app.whenReady().then(async()=>{
  if(!app.isPackaged&&app.dock){
    const icon=nativeImage.createFromPath(iconPath);
    if(!icon.isEmpty())app.dock.setIcon(icon);
  }
  protocol.handle('diffluent',async request=>{
    const url=new URL(request.url);
    const path=resolve(dist,'.'+decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname));
    if(url.hostname!=='app'||!path.startsWith(dist+sep)) return new Response('Not found',{status:404});
    if(path===join(dist,'index.html')){
      const nonce=randomBytes(18).toString('base64');
      const html=await readFile(path,'utf8');
      return new Response(html.replaceAll('__DIFFLUENT_STYLE_NONCE__',nonce),{headers:{'Content-Type':'text/html; charset=utf-8'}});
    }
    return net.fetch(pathToFileURL(path).href);
  });
  session.defaultSession.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));
  const settings=join(app.getPath('userData'),'preferences.json');
  preferences=await readFile(settings,'utf8').then(JSON.parse).catch(()=>({}));
  for(const path of preferences.recent??[]) if(typeof path==='string') known.add(path);
  bind('initialize',async()=>{
    const requested=launch; launch={repo:null,file:null};
    let root=null, warning='';
    const path=requested.repo||preferences.last;
    if(path) try { root=await select(path); } catch{warning='无法打开仓库：'+path;}
    return {root,preferences,file:requested.file,warning};
  },true);
  bind('open',async()=>{
    const result=await dialog.showOpenDialog(window,{properties:['openDirectory'],title:'打开本地 Git 仓库'});
    return result.canceled ? null : select(result.filePaths[0]);
  },true);
  bind('recent',path=>{if(!known.has(path)) throw new Error('未知仓库');return select(path);},true);
  bind('snapshot',async selection=>{
    if(!activeRoot) throw new Error('尚未打开 Git 仓库');
    const snap=await snapshot(activeRoot,selection);
    current={...snap,byPath:new Map(snap.files.map(file=>[file.path,file]))};
    return {...snap,files:snap.files.map(({path,from,status,oldMode,newMode,disk})=>({path,from,status,oldMode,newMode,disk}))};
  },true);
  bind('contents',(id,path)=>{const {snap,file}=capture(id,path);return contents(snap,file);});
  bind('blame',(id,path)=>{const {snap,file}=capture(id,path);return blame(snap,file);});
  bind('save',async(id,path,token,value)=>{
    const {snap,file}=capture(id,path), history=editHistory();
    const data=await contents(snap,file);
    if(!data.editable||data.token!==token)throw new Error('文件已被外部修改或不可编辑，未保存。');
    if(data.after===value)return;
    await save(snap,file,token,value);
    history.undo.push({path,before:data.after,after:value});history.redo.length=0;
  },true);
  bind('history',async(id,redo)=>{
    if(current?.id!==id)throw new Error('快照已更新，请重试。');
    const {undo,redo:forward}=editHistory(), from=redo?forward:undo, to=redo?undo:forward;
    const entry=from.at(-1);if(!entry)return null;
    await replayEdit(current,entry,redo);
    to.push(from.pop());return entry.path;
  },true);
  bind('preferences',value=>{
    const json=JSON.stringify(value);
    if(json.length>1024*1024) return;
    preferences=value;
    preferenceWrites=preferenceWrites.catch(()=>{}).then(async()=>{
      await writeFile(settings+'.tmp',json,{mode:0o600}); await rename(settings+'.tmp',settings);
    });
    return preferenceWrites;
  });
  makeWindow();
  app.on('activate',()=>{if(!window)makeWindow();});
});
app.on('window-all-closed',()=>app.quit());
