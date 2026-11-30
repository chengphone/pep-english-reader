import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Pause, Play, RotateCcw, Volume2 } from 'lucide-react'
import { resolveDictationAudios } from './textbookAudio'
import type { VocabularyWord } from './vocabularyExtraction'
import type { WordAudio } from './wordAudio'
type Word=VocabularyWord
type Status='ready'|'speaking'|'writing'|'paused'|'finished'|'error'
export default function DictationSession({words,title,repeat,audio,allowFallback:initialFallback,onBack,onReplay}:{words:Word[];title:string;repeat:number;audio:(WordAudio|undefined)[];allowFallback:boolean;onBack:()=>void;onReplay:(indices:number[],allowFallback:boolean)=>void}){
 const [index,setIndex]=useState(0),[played,setPlayed]=useState(0),[started,setStarted]=useState(false),[status,setStatus]=useState<Status>('ready'),[autoNext,setAutoNext]=useState(false),[waitSeconds,setWaitSeconds]=useState(5),[remaining,setRemaining]=useState(5),[revealed,setRevealed]=useState(false),[marked,setMarked]=useState<Set<number>>(()=>new Set())
 const [source,setSource]=useState('正在读取音频…'),[allowFallback,setAllowFallback]=useState(initialFallback),[settingsOpen,setSettingsOpen]=useState(false)
 const run=useRef(0),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),utterance=useRef<SpeechSynthesisUtterance|null>(null),playQuestionRef=useRef<(at:number,alreadyPlayed?:number,fallback?:boolean,retryMissing?:boolean)=>Promise<void>>(async()=>{})
 const player=useRef<HTMLAudioElement|null>(null),objectUrl=useRef('')
 const SILENT_AUDIO='data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA='
 function audioPlayer(){player.current??=new Audio();return player.current}
 function stop(){run.current++;clearTimeout(timer.current);if(player.current){player.current.onended=null;player.current.onerror=null;player.current.pause()}if(objectUrl.current){URL.revokeObjectURL(objectUrl.current);objectUrl.current=''}if(utterance.current){utterance.current.onend=null;utterance.current.onerror=null;utterance.current=null}window.speechSynthesis?.cancel()}
 async function playQuestion(at:number,alreadyPlayed=0,fallback=allowFallback,retryMissing=false){
  stop();setIndex(at);setPlayed(alreadyPlayed)
  if(at>=words.length){setStatus('finished');return}
  if(alreadyPlayed>=repeat){setStatus('writing');return}
  setStatus('speaking');setSource('正在准备音频…');const token=run.current;let done=alreadyPlayed
  const fail=(message:string)=>{if(token!==run.current)return;stop();setSource(message);setStatus('error')}
  const ended=()=>{if(token!==run.current)return;done++;setPlayed(done);if(done>=repeat)setStatus('writing');else timer.current=setTimeout(say,450)}
  let record:WordAudio|undefined
  try{record=audio[at]??(!words[at].audio||retryMissing?(await resolveDictationAudios([words[at]]))[0]:undefined)}catch{fail('本地音频读取失败，请返回检查音频。');return}
  if(token!==run.current)return
  if(record){objectUrl.current=URL.createObjectURL(record.blob);const audio=audioPlayer();audio.src=objectUrl.current;setSource(record.voice.startsWith('网站音频')?record.voice:'本地音频 · '+record.voice)}
  else if(words[at].audio){fail('本题教材原音未能加载，请联网后重试；不会使用备用合成语音。');return}
  else if(!fallback){fail('本题缺少本地音频，请返回“管理词表”导入，或开启备用朗读。');return}
  else if(!('speechSynthesis'in window)){fail('当前浏览器没有备用语音，请导入本地音频。');return}
  else setSource('浏览器备用朗读 · 发音因设备而异')
  function say(){
   if(token!==run.current)return
   if(record&&player.current){const audio=player.current;audio.onended=ended;audio.onerror=()=>fail('本地音频播放失败，请重听或重新导入。');void audio.play().catch(()=>fail('播放未启动，请点击重听。'));return}
   const u=new SpeechSynthesisUtterance(words[at].english);u.lang='en-US';u.rate=.85
   const voices=window.speechSynthesis.getVoices();u.voice=voices.find(v=>v.lang==='en-US'&&/Aria|Jenny|Samantha|Google US English/.test(v.name))??voices.find(v=>v.lang==='en-US')??null
   utterance.current=u;let watchdog:ReturnType<typeof setTimeout>|undefined;let settled=false
   const finish=()=>{if(settled)return;settled=true;if(watchdog)clearTimeout(watchdog);ended()}
   const failOnce=(message:string)=>{if(settled)return;settled=true;if(watchdog)clearTimeout(watchdog);fail(message)}
   u.onend=finish;u.onerror=()=>failOnce('备用语音播放失败，请导入本地音频。');try{window.speechSynthesis.speak(u)}catch{failOnce('备用语音播放失败');return}watchdog=setTimeout(()=>{if(token===run.current)failOnce('备用语音没有响应，请重试或导入本地音频。')},8000)
  }
  say()
 }
 playQuestionRef.current=playQuestion
 function begin(){if(started)return;setStarted(true);const audio=audioPlayer();audio.muted=true;audio.src=SILENT_AUDIO;void audio.play().catch(()=>{}).finally(()=>{audio.muted=false});void playQuestion(0)}
 function advance(){void playQuestionRef.current(index+1)}
 function togglePause(){if(status==='paused'){if(played<repeat)void playQuestion(index,played);else setStatus('writing')}else{stop();setStatus('paused')}}
 useEffect(()=>stop,[])
 useEffect(()=>{if(status!=='writing'||!autoNext)return;setRemaining(waitSeconds);const startedAt=Date.now();const countdown=setInterval(()=>{const left=Math.max(0,waitSeconds-Math.ceil((Date.now()-startedAt)/1000));setRemaining(current=>current===left?current:left);if(left<=0){clearInterval(countdown);void playQuestionRef.current(index+1)}},250);return()=>clearInterval(countdown)},[status,autoNext,waitSeconds,index])
 const completed=status==='finished'?words.length:status==='writing'?index+1:index
 const percent=100*completed/Math.max(1,words.length)
 const bars=Array.from({length:24},(_,i)=>({height:12+Math.abs(Math.sin(i*1.7))*28,delay:-i*0.07}))
 return <section className="dictation-screen"><div className="session-shell"><header className="session-head"><button className="session-exit" onClick={()=>{stop();onBack()}}><ArrowLeft size={16}/>返回词表</button><span className="session-progress">{started?Math.min(index+1,words.length):0} / {words.length}</span><span className="session-timer">{title}</span></header><div className={`dictation-card${status==='speaking'?' is-playing':''}`}><div className="dictation-progress" role="progressbar" aria-label="听写进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}><i style={{width:`${percent}%`}}/></div><div className="dictation-progress-label">已完成 {completed} / {words.length} 题 · {Math.round(percent)}%</div>{!started?<><span className="dictation-kicker">READY TO START</span><div className="sound-orb" aria-hidden="true"><Volume2 size={30}/></div><h2>准备开始听写</h2><p>共 {words.length} 题 · 每题播放 {repeat} 遍</p><p>点击开始后播放第一题，写完再手动进入下一题。</p><button className="solid-btn" onClick={begin}>开始听写</button></>:status!=='finished'?<><div className="session-label"><strong>听音写词</strong><span>{title}</span></div><h2>听到什么，就写什么</h2><button className="sound-orb" aria-label="播放读音" onClick={()=>void playQuestionRef.current(index,0,allowFallback,true)}><Volume2 size={30}/></button><div className="waveform" aria-hidden="true">{bars.map((bar,i)=><i key={i} style={{height:`${bar.height}px`,animationDelay:`${bar.delay}s`}}/>)}</div><p aria-live="polite">第 {index+1} 题 · 已读 {played} / {repeat} 遍{status==='speaking'?(played===0?' · 正在准备声音':' · 正在朗读'):status==='writing'?(autoNext?` · ${remaining} 秒后自动下一题`:' · 等待手动下一题'):status==='paused'?' · 已暂停':' · 发音失败，请重听或手动下一题'}</p><p className="dictation-audio-source" role="status">{source}</p><button className="dictation-settings-toggle" aria-expanded={settingsOpen} onClick={()=>setSettingsOpen(value=>!value)}>{settingsOpen?'收起本轮设置':'本轮设置'}</button>{settingsOpen&&<div className="dictation-play-settings"><label><input type="checkbox" disabled={!!words[index]?.audio} checked={words[index]?.audio?false:allowFallback} onChange={event=>{setAllowFallback(event.target.checked);void playQuestion(index,0,event.target.checked)}}/>缺少音频时允许浏览器备用朗读</label><label className="auto-next-switch"><input type="checkbox" role="switch" aria-label="自动下一词" checked={autoNext} onChange={event=>setAutoNext(event.target.checked)}/><span className="switch-track" aria-hidden="true"/><span>自动下一词</span></label><label>书写间隔<select aria-label="书写间隔" value={waitSeconds} onChange={event=>setWaitSeconds(Number(event.target.value))}>{[2,5,8,10,15].map(n=><option key={n} value={n}>{n} 秒</option>)}</select></label></div>}<div className="dictation-actions"><button className="soft-btn" onClick={()=>void playQuestionRef.current(index,0,allowFallback,true)}><RotateCcw size={16}/>重听 {repeat} 遍</button><button className="soft-btn" onClick={togglePause}>{status==='paused'?<Play size={16}/>:<Pause size={16}/>}{status==='paused'?'继续':'暂停'}</button><button className="solid-btn" onClick={advance}>{index+1===words.length?'完成本轮':'下一个'}<Check size={16}/></button></div></>:<><span className="dictation-kicker">ROUND COMPLETE</span><h2>本轮听写完成</h2><p>共 {words.length} 题。写完后再查看答案。</p><button className="solid-btn" onClick={()=>setRevealed(true)}>对答案</button></>}{revealed&&<div className="answer-key"><h3>答案 · {title}</h3><p>“还要练”标记仅在本轮有效，不会跨设备保存。</p>{words.map((word,i)=><div key={`${word.id}:${i}`}><span>{i+1}</span><b>{word.english}</b><em>{word.meaning}</em><label><input type="checkbox" aria-label={`标记还要练 ${word.english} 第 ${i+1} 题`} checked={marked.has(i)} onChange={event=>setMarked(current=>{const next=new Set(current);if(event.target.checked)next.add(i);else next.delete(i);return next})}/>还要练</label></div>)}<div className="dictation-actions"><button className="soft-btn" disabled={!marked.size} onClick={()=>onReplay([...marked], allowFallback)}>只练标记项（{marked.size}）</button><button className="soft-btn" onClick={()=>onReplay(words.map((_,i)=>i), allowFallback)}>再练本轮</button><button className="soft-btn" onClick={onBack}>返回选择</button></div></div>}</div></div></section>
}
