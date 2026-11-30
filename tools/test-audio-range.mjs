import assert from 'node:assert/strict'
import { resolveAudioRange, resolveItemRange, sanitizeAudioRange, rangeProgress, prepareAudioRange, formatAudioTime, formatAudioRange } from '../src/reader/audioRange.ts'
import { normalizeReaderManifest } from '../src/libraryValidation.ts'
import { continuesAcrossPage } from '../src/reader/usePageAudio.ts'

class FakePlayer {
 constructor(){this._time=0;this.seeking=false;this.readyState=0;this.duration=15;this.pauses=0;this.listeners=new Map()}
 get currentTime(){return this._time}
 set currentTime(value){this._time=value;this.seeking=true}
 addEventListener(type,fn){this.listeners.set(type,[...(this.listeners.get(type)??[]),fn])}
 removeEventListener(type,fn){this.listeners.set(type,(this.listeners.get(type)??[]).filter(item=>item!==fn))}
 emit(type){for(const fn of [...(this.listeners.get(type)??[])])fn()}
 pause(){this.pauses++}
 setTime(value){this._time=value;this.seeking=false}
 finishSeek(){this.seeking=false;this.emit('seeked')}
}

// 字段解析：只有终点大于起点才启用区间，老数据/残缺数据保持整段播放。
assert.deepEqual(resolveAudioRange({audioStart:3,audioEnd:5}),{start:3,end:5})
assert.deepEqual(resolveAudioRange({audioEnd:2}),{start:0,end:2})
assert.equal(resolveAudioRange({}),null)
assert.equal(resolveAudioRange({audioStart:3}),null)
assert.equal(resolveAudioRange({audioStart:3,audioEnd:3}),null)
assert.equal(resolveAudioRange({audioStart:3,audioEnd:2}),null)
assert.equal(resolveAudioRange({audioStart:Number.NaN,audioEnd:5}).start,0)
assert.equal(resolveAudioRange({audioEnd:Number.POSITIVE_INFINITY}),null)
// 区间只属于教材音轨；没有 audio 而回退到单词音频时不能套用区间。
assert.deepEqual(resolveItemRange({audio:'audio/1.mp3',audioStart:3,audioEnd:5}),{start:3,end:5})
assert.equal(resolveItemRange({audioStart:3,audioEnd:5}),null)
assert.equal(resolveItemRange({audio:'',audioStart:3,audioEnd:5}),null)

// 有区间：元数据后跳到起点，seek 完成前不判结束；到达终点只回调一次并暂停。
{
 const player=new FakePlayer();player.readyState=1
 let ended=0
 const detach=prepareAudioRange(player,{audioStart:3,audioEnd:5},()=>ended++)
 assert.equal(player.currentTime,3)
 assert.equal(ended,0)
 player.emit('timeupdate');assert.equal(ended,0) // seek 尚未完成
 player.finishSeek()
 player.setTime(4.5);player.emit('timeupdate');assert.equal(ended,0)
 player.setTime(4.97);player.emit('timeupdate');assert.equal(ended,1)
 assert.equal(player.pauses,1)
 player.emit('timeupdate');assert.equal(ended,1)
 detach();detach()
}
// 首次播放：元数据还没到时先播放，loadedmetadata 后再跳起点，期间不误判为播完。
{
 const player=new FakePlayer();let ended=0
 prepareAudioRange(player,{audioStart:2,audioEnd:4},()=>ended++)
 player.emit('timeupdate');assert.equal(ended,0)
 player.readyState=1;player.emit('loadedmetadata')
 assert.equal(player.currentTime,2);assert.equal(ended,0)
 player.emit('timeupdate');assert.equal(ended,0)
 player.finishSeek()
 player.setTime(3.98);player.emit('timeupdate');assert.equal(ended,1)
}
// 无区间：回到开头且不挂任何区间监听，行为与旧版本一致。
{
 const player=new FakePlayer();player.setTime(9)
 let ended=0
 assert.equal(prepareAudioRange(player,{},()=>ended++),null)
 assert.equal(player.currentTime,0)
 assert.equal(player.pauses,0)
 assert.equal(player.listeners.get('timeupdate'),undefined)
 assert.equal(ended,0)
}
// 进度按片段计算：片段 3–5 秒，总长 2 秒；终点与越界位置夹在片段范围内。
assert.deepEqual(rangeProgress(4,{start:3,end:5},15),{current:1,total:2})
assert.deepEqual(rangeProgress(9,{start:3,end:5},15),{current:2,total:2})
assert.deepEqual(rangeProgress(2.5,{start:3,end:5},15),{current:0,total:2})
assert.deepEqual(rangeProgress(4,{start:3,end:5},4.5),{current:1,total:1.5})
assert.deepEqual(rangeProgress(4,{start:3,end:5},Number.NaN),{current:1,total:2})
assert.deepEqual(rangeProgress(10,null,15),{current:10,total:15})
assert.equal(formatAudioTime(2),'0:02')
assert.equal(formatAudioTime(65),'1:05')
assert.equal(formatAudioTime(Number.NaN),'0:00')
assert.equal(formatAudioRange(2,4),'0:02–0:04')
assert.equal(formatAudioRange(33.104,33.738),'0:33.1–0:33.7')
assert.equal(formatAudioRange(Number.NaN,0),'0:00.0–0:00.0')

// 清单导入：没有区间字段的老清单原样保留；合法区间保留；无效区间退回整段播放。
const oldManifest={schemaVersion:1,bookId:'b',title:'t',publisherId:'pep',pages:[{page:1,image:'pages/1.svg',items:[{id:'i1',text:'Hello',order:1,rects:[[0,0,1,1]],audio:'audio/1.mp3'}]}]}
const legacy=normalizeReaderManifest(structuredClone(oldManifest))
assert.deepEqual(legacy,oldManifest)
assert.equal(resolveAudioRange(legacy.pages[0].items[0]),null)
const ranged=structuredClone(oldManifest);ranged.pages[0].items[0].audioStart=1.25;ranged.pages[0].items[0].audioEnd=2.75
assert.deepEqual(normalizeReaderManifest(ranged).pages[0].items[0],{...oldManifest.pages[0].items[0],audioStart:1.25,audioEnd:2.75})
const endOnly=structuredClone(oldManifest);endOnly.pages[0].items[0].audioEnd=2
assert.deepEqual(normalizeReaderManifest(endOnly).pages[0].items[0],{...oldManifest.pages[0].items[0],audioStart:0,audioEnd:2})
const startOnly=structuredClone(oldManifest);startOnly.pages[0].items[0].audioStart=2
assert.deepEqual(normalizeReaderManifest(startOnly).pages[0].items[0],oldManifest.pages[0].items[0])
const reversed=structuredClone(oldManifest);reversed.pages[0].items[0].audioStart=3;reversed.pages[0].items[0].audioEnd=2
assert.deepEqual(normalizeReaderManifest(reversed).pages[0].items[0],oldManifest.pages[0].items[0])
const invalid=structuredClone(oldManifest);invalid.pages[0].items[0].audioStart='1'
assert.throws(()=>normalizeReaderManifest(invalid))
assert.throws(()=>normalizeReaderManifest({...oldManifest,pages:[{...oldManifest.pages[0],items:[{...oldManifest.pages[0].items[0],audioEnd:-1}]}]}))

// 损坏的条目和热区坐标不能带进阅读页：渲染时会直接解构 rects 并计算百分比。
{
 const dirty=structuredClone(oldManifest)
 dirty.pages[0].items=[
  ...dirty.pages[0].items,
  null,
  'broken',
  [],
  {id:'i2',text:'Junk',rects:[[0,0,1],[0,0,1,1],['0','0','1','1'],[0,0,Infinity,1],[0.1,0.2,0.3,0.4],[0.9,0.2,0.3,0.4],[-0.1,0,0.2,0.3],[0,0,1.1,1],[0.2,0.2,0.2,0.4]]},
  {id:'i3',text:'NoRects'},
 ]
 const items=normalizeReaderManifest(dirty).pages[0].items
 assert.deepEqual(items.map(item=>item.id),['i1','i2','i3'])
 assert.deepEqual(items[0].rects,[[0,0,1,1]])
 assert.deepEqual(items[1].rects,[[0,0,1,1],[0.1,0.2,0.3,0.4]])
 assert.deepEqual(items[2].rects,[])
 // 非数组的 items 原样保留，由导入流程整体拒绝，而不是在打开时崩溃。
 assert.equal(normalizeReaderManifest({pages:[{page:1,items:'nope'}]}).pages[0].items,'nope')
}

// 重复热区 id 会让同名词条被一起修改或删除；归一化后全书身份必须唯一，
// 并避开清单中已有的后缀 id。
{
 const dirty={pages:[
  {page:1,items:[
   {id:'same',text:'apple',rects:[]},
   {id:'same',text:'book',rects:[]},
   {id:'same~2',text:'cat',rects:[]},
  ]},
  {page:2,items:[{id:'same',text:'dog',rects:[]}]},
 ]}
 const items=normalizeReaderManifest(dirty).pages.flatMap(page=>page.items)
 assert.deepEqual(items.map(item=>item.id),['same','same~3','same~2','same~4'])
 assert.equal(new Set(items.map(item=>item.id)).size,items.length)
 const changed=items.map(item=>item.id==='same~3'?{...item,text:'changed'}:item)
 assert.deepEqual(changed.map(item=>item.text),['apple','changed','cat','dog'])
}

// 用户 ZIP 的标题、条目文本和页面资源会直接进入渲染；坏值必须在这里净化。
{
 const dirty={schemaVersion:1,bookId:'b',title:123,publisherId:'pep',pages:[{page:1,image:'pages/1.svg',resources:{nope:true},items:[
  {id:'ok',text:'Hello',order:1,rects:[]},
  {id:'badText',text:{zh:'苹果'},order:2,rects:[]},
  {id:'nullText',text:null,order:3,rects:[]},
  {text:'Missing id',order:4,rects:[]},
  {id:7,text:'Numeric id',order:5,rects:[]},
  {id:'   ',text:'Blank id',order:6,rects:[]},
  {id:' spaced ',text:'Valid id',order:7,rects:[]},
 ]}]}
 const clean=normalizeReaderManifest(dirty)
 assert.equal('title' in clean,false)
 assert.deepEqual(clean.pages[0].items.map(item=>item.id),['ok','spaced'])
 assert.equal(clean.pages[0].items[1].text,'Valid id')
 assert.deepEqual(clean.pages[0].resources,[])
}
{
 const dirty={schemaVersion:1,bookId:'b',title:'T',publisherId:'pep',pages:[{page:1,image:'pages/1.svg',items:[],resources:[
  null,
  'broken',
  {id:'a',kind:'audio',title:{bad:1},src:'audio/1.mp3',duration:-1,startAt:Number.NaN,continuous:'yes'},
  {id:'v',kind:'video',title:'V',src:'video/1.mp4',poster:{}},
  {id:'',kind:'audio',title:'No id',src:'audio/2.mp3'},
 ]}]}
 const resources=normalizeReaderManifest(dirty).pages[0].resources
 assert.equal(resources.length,2)
 assert.equal(resources[0].title,'本页音频')
 assert.equal('duration' in resources[0],false)
 assert.equal('startAt' in resources[0],false)
 assert.equal('continuous' in resources[0],false)
 assert.equal(resources[1].title,'V')
 assert.equal('poster' in resources[1],false)
}
// 同一页重复的资源 id 会让 React key 冲突、两条音频同时显示为播放中；
// 补后缀时必须避开清单里本来就有的 ~2 编号，同时不能影响跨页连续播的 id。
{
 const clean={schemaVersion:1,bookId:'b',title:'T',publisherId:'pep',pages:[
  {page:1,image:'pages/1.svg',items:[],resources:[
   {id:'same',kind:'audio',src:'a.mp3'},
   {id:'same',kind:'audio',src:'b.mp3'},
   {id:'same~2',kind:'audio',src:'c.mp3'},
  ]},
  {page:2,image:'pages/2.svg',items:[],resources:[
   {id:'same',kind:'audio',src:'a.mp3',continuous:true},
  ]},
 ]}
 const normalized=normalizeReaderManifest(clean)
 assert.deepEqual(normalized.pages[0].resources.map(resource=>resource.id),['same','same~3','same~2'])
 assert.equal(normalized.pages[1].resources[0].id,'same','跨页连续播依赖相邻页保持同一个 id')
 assert.deepEqual(normalizeReaderManifest(normalized).pages[0].resources.map(resource=>resource.id),['same','same~3','same~2'])
}

// 翻页续播只认两页都标记 continuous 的同一段音频。
{
 const base={id:'a',kind:'audio',title:'T',src:'a.mp3'}
 assert.equal(continuesAcrossPage({...base,continuous:true},{...base,continuous:true}),true)
 assert.equal(continuesAcrossPage(base,{...base,continuous:true}),false)
 assert.equal(continuesAcrossPage({...base,continuous:true},base),false)
 assert.equal(continuesAcrossPage({...base,continuous:true},{...base,id:'b',continuous:true}),false)
 assert.equal(continuesAcrossPage({...base,kind:'video',continuous:true},{...base,kind:'video',continuous:true}),false)
}

// 保存/导出前清理手填区间：只保留播放器真正会用的值，其余字段原样。
{
 const item={id:'i1',text:'Hello',order:1,rects:[[0,0,1,1]],audio:'audio/1.mp3'}
 assert.deepEqual(sanitizeAudioRange({...item,audioStart:3,audioEnd:5}),{...item,audioStart:3,audioEnd:5})
 assert.deepEqual(sanitizeAudioRange({...item,audioEnd:2}),{...item,audioStart:0,audioEnd:2})
 const negative=sanitizeAudioRange({...item,audioStart:-3,audioEnd:5})
 assert.equal(negative.audioStart,0);assert.equal(negative.audioEnd,5)
 const nanStart=sanitizeAudioRange({...item,audioStart:Number.NaN,audioEnd:5})
 assert.equal(nanStart.audioStart,0);assert.equal(nanStart.audioEnd,5)
 const reversed=sanitizeAudioRange({...item,audioStart:5,audioEnd:3})
 assert.equal('audioStart' in reversed,false);assert.equal('audioEnd' in reversed,false)
 assert.deepEqual(reversed,item)
 const startOnly=sanitizeAudioRange({...item,audioStart:2})
 assert.equal('audioStart' in startOnly,false);assert.equal('audioEnd' in startOnly,false)
 const plain=sanitizeAudioRange(item)
 assert.equal(plain,item,'无需清理时应原样返回同一对象')
}
console.log('Passed: clip start/end parsing, seek gating, stop at segment end, legacy full-audio behavior, segment progress, old manifest compatibility, saving hotspot ranges, textbook-only ranges, resource and continuous-page sanitizing')
