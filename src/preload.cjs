const { contextBridge, ipcRenderer } = require('electron');
const api={};
for(const method of ['initialize','open','recent','snapshot','contents','blame','save','history','preferences']) {
  api[method]=(...args)=>ipcRenderer.invoke(method,...args);
}
contextBridge.exposeInMainWorld('diffluent',Object.freeze(api));
