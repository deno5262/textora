import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { SpeechRecognition } from '@capacitor-community/speech-recognition'
import { Check, Hand, Mic, Send, Volume2, VolumeX, X } from 'lucide-react'
import { supabase } from './supabase'
import { useAuth } from './AuthContext'
import { Avatar } from './ui'
import { useCall } from './calls'
import { fetchFriendIds, startDirect } from './textora'

type P = { id: string; username: string; full_name: string; avatar_url: string | null }
type Action = { type: 'send'; friend_ids: string[]; text: string } | { type: 'open_chat'; friend_id: string } | { type: 'call'; friend_id: string; kind: 'audio' | 'video' }
type Line = { role: 'me' | 'gen'; text: string }
export type Mood = 'idle' | 'listening' | 'thinking' | 'talking' | 'happy'

/** Gen's face: blinks, looks around, listens with big eyes, talks with its mouth, thinks with bubbles, hops when happy. */
export const GenFace = ({ s = 56, mood = 'idle' }: { s?: number; mood?: Mood }) => (
  <svg width={s} height={s} viewBox="0 0 64 64" aria-hidden className={mood === 'happy' ? 'gen-hop' : ''}>
    <defs><radialGradient id="gen-g" cx=".35" cy=".3" r=".9"><stop offset="0" stopColor="#fff" /><stop offset=".45" stopColor="#9be7ff" /><stop offset="1" stopColor="#b388ff" /></radialGradient></defs>
    <circle cx="32" cy="32" r="30" fill="url(#gen-g)" />
    <g className="gen-look"><ellipse className="gen-eye" cx="23" cy="29" rx="4" ry={mood === 'listening' ? 6.8 : 5.5} fill="#2b1b5a" /><ellipse className="gen-eye" cx="41" cy="29" rx="4" ry={mood === 'listening' ? 6.8 : 5.5} fill="#2b1b5a" />
      <circle cx="24.4" cy="27" r="1.4" fill="#fff" /><circle cx="42.4" cy="27" r="1.4" fill="#fff" /></g>
    {mood === 'talking' ? <ellipse className="gen-mouth" cx="32" cy="43" rx="5.5" ry="4.5" fill="#2b1b5a" />
      : mood === 'thinking' ? <path d="M27 43 H37" stroke="#2b1b5a" strokeWidth="3" strokeLinecap="round" />
      : <path d="M24 40 Q32 48 40 40" stroke="#2b1b5a" strokeWidth="3" fill="none" strokeLinecap="round" />}
    <circle cx="16.5" cy="38" r="3.5" fill="#ff8fb1" opacity=".65" /><circle cx="47.5" cy="38" r="3.5" fill="#ff8fb1" opacity=".65" />
    {mood === 'thinking' && <g className="gen-dots"><circle cx="48" cy="9" r="2.4" fill="#fff" /><circle cx="54" cy="14" r="2" fill="#fff" /><circle cx="58" cy="21" r="1.6" fill="#fff" /></g>}
  </svg>)

let friendCache: { at: number; list: P[] } | null = null
async function loadFriends(uid: string): Promise<P[]> {
  if (friendCache && Date.now() - friendCache.at < 300000) return friendCache.list
  const ids = [...(await fetchFriendIds(uid))]; if (!ids.length) return []
  const { data } = await supabase.from('profiles').select('id,username,full_name,avatar_url').in('id', ids)
  friendCache = { at: Date.now(), list: (data ?? []) as P[] }; return friendCache.list
}

/** The floating glowing Gen orb. Drag it anywhere. Tap it and just talk. */
export default function GenOrb() {
  const [pos, setPos] = useState<{ x: number; y: number }>(() => { try { const p = JSON.parse(localStorage.getItem('genPos') ?? 'null'); if (p) return p } catch { /* ignore */ } return { x: window.innerWidth - 72, y: window.innerHeight - 200 } })
  const [open, setOpen] = useState(false); const [squish, setSquish] = useState(false); const drag = useRef<{ dx: number; dy: number; sx: number; sy: number; moved: boolean } | null>(null)
  const clamp = (x: number, y: number) => ({ x: Math.min(window.innerWidth - 64, Math.max(4, x)), y: Math.min(window.innerHeight - 110, Math.max(70, y)) })
  return (<>
    <div onPointerDown={e => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y, sx: e.clientX, sy: e.clientY, moved: false }; setSquish(true) }}
      onPointerMove={e => { const d = drag.current; if (!d) return; if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 8) d.moved = true; if (d.moved) setPos(clamp(e.clientX - d.dx, e.clientY - d.dy)) }}
      onPointerUp={() => { const d = drag.current; drag.current = null; setSquish(false); if (!d) return; if (d.moved) { try { localStorage.setItem('genPos', JSON.stringify(pos)) } catch { /* ignore */ } } else setOpen(true) }}
      onPointerCancel={() => { drag.current = null; setSquish(false) }}
      aria-label="Gen AI" role="button" className="gen-orb fixed z-[55] grid h-14 w-14 select-none place-items-center rounded-full" style={{ left: pos.x, top: pos.y, touchAction: 'none', transform: squish ? 'scale(.86)' : undefined, transition: 'transform .15s' }}><GenFace s={56} mood={squish ? 'happy' : 'idle'} /></div>
    {open && <GenPanel onClose={() => setOpen(false)} />}
  </>)
}

function GenPanel({ onClose }: { onClose: () => void }) {
  const { session } = useAuth(); const uid = session!.user.id; const nav = useNavigate(); const { startCall } = useCall()
  const [friends, setFriends] = useState<P[]>([]); const [log, setLog] = useState<Line[]>([]); const [text, setText] = useState('')
  const [mood, setMood] = useState<Mood>('idle'); const [plan, setPlan] = useState<Action[] | null>(null); const [count, setCount] = useState<number | null>(null); const [anim, setAnim] = useState<Record<string, 'enter' | 'sent' | 'fail'>>({}); const [note, setNote] = useState('')
  const [lang, setLang] = useState(() => localStorage.getItem('genLang') ?? 'bn-BD'); const [voice, setVoice] = useState(() => localStorage.getItem('genVoice') !== 'off'); const [handsFree, setHandsFree] = useState(true)
  const alive = useRef(true); const hf = useRef(true); const langRef = useRef(lang); const voiceRef = useRef(voice); const friendsRef = useRef<P[]>([]); const logRef = useRef<Line[]>([]); const cancelled = useRef(false); const running = useRef(false); const end = useRef<HTMLDivElement>(null)
  langRef.current = lang; voiceRef.current = voice; hf.current = handsFree; friendsRef.current = friends; logRef.current = log
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [log.length, plan, anim, count])
  const byId = (id: string) => friendsRef.current.find(f => f.id === id)
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

  const speak = (t: string): Promise<void> => new Promise(resolve => {
    setLog(l => [...l, { role: 'gen', text: t }])
    if (!voiceRef.current || !('speechSynthesis' in window)) return resolve()
    try {
      const s = window.speechSynthesis; s.cancel(); const u = new SpeechSynthesisUtterance(t); u.pitch = 1.8; u.rate = 1.08; u.lang = langRef.current
      const stop = window.setTimeout(done, Math.max(2500, t.length * 130)); function done() { window.clearTimeout(stop); setMood('idle'); resolve() }
      u.onstart = () => setMood('talking'); u.onend = done; u.onerror = done; setMood('talking'); s.speak(u)
    } catch { resolve() }
  })

  const listenOnce = (): Promise<string> => new Promise(resolve => {
    let last = ''; let done = false; let timer = 0
    const finish = (v: string) => { if (done) return; done = true; window.clearTimeout(timer); SpeechRecognition.removeAllListeners().catch(() => {}); resolve(v) }
    ;(async () => {
      try {
        if (!Capacitor.isNativePlatform()) { const W: any = window; const R = W.SpeechRecognition || W.webkitSpeechRecognition; if (!R) { setNote('Voice works in the Android app. Type to Gen here.'); return finish('') } const rec = new R(); rec.lang = langRef.current; rec.onresult = (e: any) => finish(e.results[0][0].transcript); rec.onerror = () => finish(''); rec.onend = () => finish(''); rec.start(); return }
        const av = await SpeechRecognition.available(); if (!av.available) { setNote('Voice recognition is not available on this phone.'); return finish('') }
        const perm: any = await SpeechRecognition.requestPermissions(); if (perm.speechRecognition !== 'granted') { setNote('Allow the microphone so I can hear you.'); return finish('') }
        await SpeechRecognition.addListener('partialResults', (d: any) => { last = d.matches?.[0] ?? last; window.clearTimeout(timer); timer = window.setTimeout(() => { SpeechRecognition.stop().catch(() => {}) }, 1600) })
        await SpeechRecognition.addListener('listeningState', (d: any) => { if (d.status === 'stopped') finish(last) })
        timer = window.setTimeout(() => { SpeechRecognition.stop().catch(() => {}) }, 9000)   // nobody spoke
        await SpeechRecognition.start({ language: langRef.current, maxResults: 1, partialResults: true, popup: false })
      } catch (e) { setNote('Could not listen: ' + String((e as Error).message ?? e)); finish('') }
    })()
  })

  const execute = async (actions: Action[]) => {
    const rows = actions.flatMap(a => (a.type === 'send' ? a.friend_ids.map(id => ({ id, text: a.text })) : [])); let ok = 0, bad = 0; let leave = false
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]; const key = r.id + i; setAnim(a => ({ ...a, [key]: 'enter' })); await wait(900)
      try { const cid = await startDirect(r.id); const { error } = await supabase.from('messages').insert({ conversation_id: cid, sender_id: uid, kind: 'text', body: r.text }); if (error) throw error; ok++; setAnim(a => ({ ...a, [key]: 'sent' })) } catch (e) { bad++; setAnim(a => ({ ...a, [key]: 'fail' })); setNote(String((e as Error).message ?? e)) }
    }
    for (const a of actions) {
      if (a.type === 'open_chat') { try { const cid = await startDirect(a.friend_id); leave = true; onClose(); nav('/textora/c/' + cid) } catch (e) { setNote(String((e as Error).message ?? e)) } }
      if (a.type === 'call') { const peer = byId(a.friend_id); if (peer) { try { const cid = await startDirect(a.friend_id); leave = true; onClose(); startCall(peer, cid, a.kind) } catch (e) { setNote(String((e as Error).message ?? e)) } } }
    }
    setPlan(null)
    if (rows.length && !leave) { setMood('happy'); await speak(bad ? (langRef.current === 'bn-BD' ? `${ok}টা গেছে, ${bad}টা যায়নি।` : `Sent ${ok}, but ${bad} did not go through.`) : (langRef.current === 'bn-BD' ? 'হয়ে গেছে! পাঠিয়ে দিয়েছি ✨' : ok === 1 ? 'Done! Sent! ✨' : `Done! I sent ${ok} messages! ✨`)) }
  }
  // sends after a 3 second countdown, so you can stop a mistake. No button needed.
  const countdown = (actions: Action[]) => new Promise<void>(resolve => {
    setPlan(actions); setAnim({}); cancelled.current = false; let n = 3; setCount(n)
    const iv = window.setInterval(async () => {
      if (cancelled.current || !alive.current) { window.clearInterval(iv); setPlan(null); setCount(null); return resolve() }
      n -= 1; setCount(n)
      if (n <= 0) { window.clearInterval(iv); setCount(null); await execute(actions); resolve() }
    }, 1000)
  })

  const ask = async (raw: string) => {
    const said = raw.trim(); if (!said) return; setText(''); setNote(''); setLog(l => [...l, { role: 'me', text: said }]); setMood('thinking'); setPlan(null)
    const { data, error } = await supabase.functions.invoke('gen', { body: { text: said, friends: friendsRef.current.map(f => ({ id: f.id, name: f.full_name || f.username, username: f.username })), history: logRef.current.slice(-8) } })
    if (error) { let m = error.message; try { const j = await (error as any).context?.json(); if (j?.error) m = j.error } catch { /* ignore */ } setMood('idle'); return speak('Oops: ' + m) }
    const d = data as { reply: string; actions: Action[] }
    if (d.reply) await speak(d.reply); else setMood('idle')
    if (d.actions?.length && alive.current) await countdown(d.actions)
  }
  const converse = async () => {
    if (running.current) return; running.current = true; let quiet = 0
    while (alive.current && hf.current) {
      setMood('listening'); const said = await listenOnce(); if (!alive.current) break
      if (!said) { if (++quiet >= 2) break; continue }
      quiet = 0; await ask(said)
    }
    running.current = false; if (alive.current) setMood('idle')
  }
  useEffect(() => {
    alive.current = true; loadFriends(uid).then(setFriends)
    ;(async () => { await wait(250); if (!alive.current) return; await speak(langRef.current === 'bn-BD' ? 'হ্যালো! আমি জেন। বলো, কী করব?' : 'Hi! I am Gen. Tell me what to do!'); if (alive.current) converse() })()
    return () => { alive.current = false; try { window.speechSynthesis?.cancel() } catch { /* ignore */ } SpeechRecognition.stop().catch(() => {}); SpeechRecognition.removeAllListeners().catch(() => {}) }
  }, [])

  const rows = plan ? plan.flatMap((a, ai) => (a.type === 'send' ? a.friend_ids.map((id, i) => ({ key: id + (plan.slice(0, ai).reduce((n, x) => n + (x.type === 'send' ? x.friend_ids.length : 0), 0) + i), id, text: a.text })) : [])) : []
  const micTap = () => { if (running.current) { setHandsFree(false); hf.current = false; SpeechRecognition.stop().catch(() => {}) } else { setHandsFree(true); hf.current = true; converse() } }
  const status = mood === 'listening' ? (lang === 'bn-BD' ? 'শুনছি… বলো' : 'Listening… talk to me') : mood === 'thinking' ? 'Thinking…' : mood === 'talking' ? '' : mood === 'happy' ? '✨' : (lang === 'bn-BD' ? 'মাইকে চাপো, কথা বলো' : 'Tap the mic and talk')

  return createPortal(<div className="fixed inset-0 z-[90] flex items-end bg-black/55" onClick={onClose}>
    <div onClick={e => e.stopPropagation()} className="flex h-[82vh] w-full flex-col rounded-t-3xl bg-surface" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div className="flex items-center gap-2 px-4 pt-3"><b className="flex-1 text-lg">Gen AI</b>
        <button onClick={() => { const n = lang === 'bn-BD' ? 'en-US' : 'bn-BD'; setLang(n); localStorage.setItem('genLang', n) }} className="rounded-full border border-line px-3 py-1 text-xs">{lang === 'bn-BD' ? 'বাংলা' : 'English'}</button>
        <button onClick={() => { setVoice(v => { localStorage.setItem('genVoice', v ? 'off' : 'on'); return !v }) }} aria-label="Gen voice" className="p-2 text-mute">{voice ? <Volume2 size={20} /> : <VolumeX size={20} />}</button>
        <button onClick={onClose} aria-label="Close" className="p-2 text-mute"><X size={20} /></button></div>
      <div className="flex flex-col items-center px-4 pb-2 pt-1">
        <span className={`gen-orb relative grid h-28 w-28 place-items-center rounded-full ${mood === 'listening' ? 'gen-ring' : ''}`}><GenFace s={112} mood={mood} /></span>
        <p className="mt-2 h-5 text-sm text-mute">{status}</p></div>
      <div className="flex-1 overflow-y-auto px-4">
        {log.slice(-12).map((l, i) => <p key={i} className={`mb-2 max-w-[85%] rounded-2xl px-3 py-2 text-sm ${l.role === 'me' ? 'ml-auto bg-accent text-on' : 'bg-bg'}`}>{l.text}</p>)}
        {plan && <div className="mb-2 rounded-2xl border border-line bg-bg p-3">
          {rows.map(r => { const f = byId(r.id); const st = anim[r.key]; return (<div key={r.key} className="mb-2 flex items-center gap-2 text-sm">
            <span className="relative grid h-9 w-9 place-items-center">{st === 'enter' && <span className="gen-fly absolute left-0"><GenFace s={26} /></span>}{!st && <span className="opacity-70"><GenFace s={26} /></span>}{st === 'sent' && <Check size={20} className="text-green-400" />}{st === 'fail' && <X size={20} className="text-red-400" />}</span>
            <span className={`text-xl ${st === 'enter' ? 'gen-door' : ''}`}>🚪</span>{f && <Avatar a={f} s={30} />}<span className="min-w-0 flex-1"><b className="block truncate">{f?.full_name || f?.username}</b><span className="block truncate text-xs text-mute">{r.text}</span></span></div>) })}
          {plan.filter(a => a.type !== 'send').map((a, i) => <p key={i} className="mb-1 text-sm">{a.type === 'call' ? `📞 Call ${byId(a.friend_id)?.full_name ?? ''} (${a.kind})` : `💬 Open chat with ${byId((a as any).friend_id)?.full_name ?? ''}`}</p>)}
          {count !== null && <button onClick={() => { cancelled.current = true }} className="mt-1 flex w-full items-center justify-center gap-2 rounded-xl border border-red-500 py-2 font-semibold text-red-400"><Hand size={16} />Sending in {count}… tap to stop</button>}</div>}
        {note && <p role="alert" className="mb-2 text-xs text-red-400">{note}</p>}<div ref={end} /></div>
      <div className="flex items-center gap-2 border-t border-line px-3 py-3">
        <button onClick={micTap} aria-label="Talk to Gen" className={`grid h-12 w-12 shrink-0 place-items-center rounded-full ${mood === 'listening' ? 'animate-pulse bg-red-600 text-white' : 'bg-accent text-on'}`}><Mic size={22} /></button>
        <input className="input min-w-0 flex-1" placeholder="…or type here" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') ask(text) }} />
        <button onClick={() => ask(text)} disabled={!text.trim()} aria-label="Send" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-bg text-accent disabled:opacity-50"><Send size={18} /></button></div></div></div>, document.body)
}
