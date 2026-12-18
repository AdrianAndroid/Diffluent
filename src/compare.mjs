import { diffArrays } from 'diff';

const split = text => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
export const visibleLine = line => line.replace(/\r?\n$/,'');
export function compare(before,after,ignoreSpace=false) {
  const a=split(before), b=split(after);
  const changes=diffArrays(a,b,{timeout:250,maxEditLength:12000,comparator:ignoreSpace?(a,b)=>a.replace(/[^\S\n]/g,'')===b.replace(/[^\S\n]/g,''):undefined});
  if(!changes) return null;
  const groups=[];
  let l=0,r=0;
  for (const change of changes) {
    if(!change.added && !change.removed) {
      const rows=[];
      for(let i=0;i<change.count;i++) rows.push({l:l+1,r:r+1,a:a[l++],b:b[r++]});
      groups.push({rows}); continue;
    }
    let group=groups.at(-1);
    if(!group?.changed) {group={changed:true,left:[],right:[],start:r};groups.push(group);}
    for(let i=0;i<change.count;i++) {
      if(change.removed) group.left.push({l:l+1,a:a[l++]});
      else group.right.push({r:r+1,b:b[r++]});
    }
  }
  return {groups,added:groups.reduce((n,g)=>n+(g.right?.length??0),0),removed:groups.reduce((n,g)=>n+(g.left?.length??0),0)};
}
// Keep UTF-16 offsets for DOM and editor selections, but never split a code point.
export function inlineChanges(before,after,ignoreSpace=false) {
  const tokens=value=>{
    const result=[];let offset=0;
    for(const char of visibleLine(value)){
      if(!ignoreSpace||!/\s/u.test(char))result.push({char,from:offset,to:offset+char.length});
      offset+=char.length;
    }
    return result;
  };
  if(before.length+after.length>16000)return null;
  const a=tokens(before), b=tokens(after);
  const changes=diffArrays(a,b,{comparator:(a,b)=>a.char===b.char,timeout:8,maxEditLength:1000});
  if(!changes)return null;
  const left=[],right=[];let l=0,r=0;
  function add(ranges,items,start,count){
    for(let i=start;i<start+count;i++){
      const {from,to}=items[i];
      if(ranges.at(-1)?.to===from)ranges.at(-1).to=to;
      else ranges.push({from,to});
    }
  }
  for(const change of changes){
    if(change.removed)add(left,a,l,change.count);
    if(change.added)add(right,b,r,change.count);
    if(!change.added)l+=change.count;
    if(!change.removed)r+=change.count;
  }
  return {left,right};
}
export function replaceLine(content,line,value) {
  const rows=split(content), original=rows[line-1];
  if(original===undefined)throw new Error('该行不存在，请刷新后重试。');
  const ending=original.match(/\r?\n$/)?.[0]??'';
  const eol=ending||content.match(/\r?\n/)?.[0]||'\n';
  rows[line-1]=value.replace(/\r\n?|\n/g,eol)+ending;
  return rows.join('');
}
// Keep original endings on untouched lines when the editor normalizes CRLF to LF.
export function restoreLineEndings(original,value) {
  const ending=original.match(/\r?\n/)?.[0]??'\n';
  if(!original.includes('\r\n'))return value;
  if(!/(?<!\r)\n/.test(original))return value.replaceAll('\n','\r\n');
  const diff=compare(original.replaceAll('\r\n','\n'),value);
  if(!diff)throw new Error('无法安全保留混合换行符，请缩小单次修改范围。');
  const rows=split(original);
  return diff.groups.map(group=>group.changed
    ?group.right.map((row,i)=>row.b.replace(/\n$/,rows[group.left[i]?.l-1]?.match(/\r?\n$/)?.[0]??ending)).join('')
    :group.rows.map(row=>rows[row.l-1]).join('')).join('');
}
export function restoreGroup(after,group) {
  const rows=split(after);
  rows.splice(group.start,group.right.length,...group.left.map(row=>row.a));
  return rows.join('');
}
