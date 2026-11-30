import { useEffect, useRef, useState } from 'react'
export function useReadingFullscreen() {
 const ref=useRef<HTMLElement|null>(null),[expanded,setExpanded]=useState(false)
 useEffect(()=>{const element=ref.current;const update=()=>{if(!document.fullscreenElement)setExpanded(false)};document.addEventListener('fullscreenchange',update);return()=>{document.removeEventListener('fullscreenchange',update);/* 卸载时 ref.current 已被 React 置空，必须在挂载时先保存元素，否则离开阅读器（例如浏览器后退）会一直停在全屏。 */if(element&&document.fullscreenElement===element)void document.exitFullscreen?.().catch(()=>{})}},[])
 async function toggle(){
  if(expanded){try{if(ref.current&&document.fullscreenElement===ref.current)await document.exitFullscreen()}catch{}setExpanded(false);return}
  try{if(ref.current?.requestFullscreen)await ref.current.requestFullscreen()}catch{/* CSS fullscreen also works where the native API is unavailable. */}
  setExpanded(true)
 }
 async function leave(){try{if(ref.current&&document.fullscreenElement===ref.current)await document.exitFullscreen()}catch{}setExpanded(false)}
 return {ref,expanded,toggle,leave}
}
