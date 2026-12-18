import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {_electron} from 'playwright';

const run=promisify(execFile);
const dir=await mkdtemp(join(tmpdir(),'diffluent-icon-'));
const source=join(import.meta.dirname,'..','public','diffluent.svg');
let electron;
try {
  electron=await _electron.launch({args:[join(import.meta.dirname,'icon-render.cjs')]});
  const page=await electron.firstWindow();
  const svg=(await readFile(source)).toString('base64');
  await page.evaluate(async src=>{const img=new Image();img.src=src;await img.decode();document.body.style.margin='0';document.body.append(img);},`data:image/svg+xml;base64,${svg}`);
  const master=join(dir,'master.png');
  await page.locator('img').screenshot({path:master,omitBackground:true,scale:'css'});
  const iconset=join(dir,'Diffluent.iconset');
  await mkdir(iconset);
  await run('/usr/bin/sips',['-z','512','512',master,'--out',join(import.meta.dirname,'..','public','diffluent.png')]);
  for(const size of [16,32,128,256,512]){
    for(const scale of [1,2]){
      const pixels=String(size*scale);
      await run('/usr/bin/sips',['-z',pixels,pixels,master,'--out',join(iconset,`icon_${size}x${size}${scale===2?'@2x':''}.png`)]);
    }
  }
  await run('/usr/bin/iconutil',['-c','icns',iconset,'-o',join(import.meta.dirname,'..','public','diffluent.icns')]);
} finally {await electron?.close();await rm(dir,{recursive:true,force:true});}
