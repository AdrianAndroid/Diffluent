const { app, BrowserWindow } = require('electron');
let window;
app.whenReady().then(()=>{
  window=new BrowserWindow({width:1024,height:1024,useContentSize:true,show:false,frame:false,transparent:true,webPreferences:{offscreen:true}});
  return window.loadURL('data:text/html,<html><body></body></html>');
});
