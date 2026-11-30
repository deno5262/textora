import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { SpeechRecognition } from '@capacitor-community/speech-recognition'
import { Check, Mic, Send, Volume2, VolumeX, X } from 'lucide-react'
import { supabase } from './supabase'
import { useAuth } from './AuthContext'
import { Avatar } from './ui'
import { useCall } from './calls'
import { fetchFriendIds, startDirect } from './textora'

type P = { id: string; username: string; full_name: string; avatar_url: string | null }
type Action = { type: 'send'; friend_ids: string[]; text: string } | { type: 'open_chat'; friend_id: string } | { type: 'call'; friend_id: string; kind: 'audio' | 'video' }
type Line = { role: 'me' | 'gen'; text: string }

export const GenFace = ({ s = 56 }: { s?: number }) => (
  <svg width={s} height={s} viewBox="0 0 64 64" aria-hidden><defs><radialGradient id="gen-g" cx=".35" cy=".3" r=".9"><stop offset="0" stopColor="#fff" /><stop offset=".45" stopColor="#9be7ff" /><stop offset="1" stopColor="#b388ff" /></radialGradient></defs>
    <circle cx="32" cy="32" r="30" fill="url(#gen-g)" /><g className="gen-eyes"><ellipse cx="23" cy="29" rx="4" ry="5.5" fill="#2b1b5a" /><ellipse cx="41" cy="29" rx="4" ry="5.5" fill="#2b1b5a" /></g>
    <path d="M24 40 Q32 48 40 40" stroke="#2b1b5a" strokeWidth="3" fill="none" strokeLinecap="round" /><circle cx="17" cy="38" r="3.5" fill="#ff8fb1" opacity=".6" /><circle cx="47" cy="38" r="3.5" fill="#ff8fb1" opacity=".6" /></svg>)

let friendCache: { at: number; list: P[] } | null = null
async function loadFriends(uid: string): Promise<P[]> {
  if (friendCache && Date.now() - friendCache.at < 300000) return friendCache.list
  const ids = [...(await fetchFriendIds(uid))]; if (!ids.length) return []
  const { data } = await supabase.from('profiles').select('id,username,full_name,avatar_url').in('id', ids)
  friendCache = { at: Date.now(), list: (data ?? []) as P[] }; return friendCache.list
}
const CONFIRM = /^\s*(send|send it|send all|go|do it|yes|ok|okay|পাঠাও|পাঠিয়ে দাও|পাঠিয়ে দিন|হ্যাঁ|হ্যা|ঠিক আছে)\s*[.!।]?\s*$/i

/** The floating glowing Gen orb. Drag it anywhere. Tap it to talk. */
export default function GenOrb() {
  const [pos, setPos] = useState<{ x: number; y: number }>(() => { try { const p = JSON.parse(localStorage.getItem('genPos') ?? 'null'); if (p) return p } catch { /* ignore */ } return { x: window.innerWidth - 72, y: window.innerHeight - 200 } })
  const [open, setOpen] = useState(false); const drag = useRef<{ dx: number; dy: number; sx: number; sy: number; moved: boolean } | null>(null)
  const clamp = (x: number, y: number) => ({ x: Math.min(window.innerWidth - 64, Math.max(4, x)), y: Math.min(window.innerHeight - 110, Math.max(70, y)) })
  return (<>
    <div onPointerDown={e => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y, sx: e.clientX, sy: e.clientY, moved: false } }}
      onPointerMove={e => { const d = drag.current; if (!d) return; if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 8) d.moved = true; if (d.moved) setPos(clamp(e.clientX - d.dx, e.clientY - d.dy)) }}
      onPointerUp={() => { const d = drag.current; drag.current = null; if (!d) return; if (d.moved) { try { localStorage.setItem('genPos', JSON.stringify(pos)) } catch { /* ignore */ } } else setOpen(true) }}
      onPointerCancel={() => { drag.current = null }}
      aria-label="Gen AI" role="button" className="gen-orb fixed z-[55] grid h-14 w-14 select-none place-items-center rounded-full" style={{ left: pos.x, top: pos.y, touchAction: 'none' }}><GenFace s={56} /></div>
    {open && <GenPanel onClose={() => setOpen(false)} />}
  </>)
}

function GenPanel({ onClose }: { onClose: () => void }) {
  const { session } = useAuth(); const uid = session!.user.id; const nav = useNavigate(); const { startCall } = useCall()
  const [friends, setFriends] = useState<P[]>([]); const [log, setLog] = useState<Line[]>([{ role: 'gen', text: 'Hi! I am Gen 💫 Tell me who to message, or just chat with me!' }]); const [text, setText] = useState('')
  const [busy, setBusy] = useState(false); const [plan, setPlan] = useState<Action[] | null>(null); const [anim, setAnim] = useState<Record<string, 'enter' | 'sent' | 'fail'>>({}); const [note, setNote] = useState('')
  const [listening, setListening] = useState(false); const [lang, setLang] = useState(() => localStorage.getItem('genLang') ?? 'bn-BD'); const [voice, setVoice] = useState(() => localStorage.getItem('genVoice') !== 'off')
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => { loadFriends(uid).then(setFriends) }, [])
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [log.length, plan, anim])
  const byId = (id: string) => friends.find(f => f.id === id)
  const say = (t: string) => { setLog(l => [...l, { role: 'gen', text: t }]); if (!voice) return; try { const s = window.speechSynthesis; if (!s) return; s.cancel(); const u = new SpeechSynthesisUtterance(t); u.pitch = 1.8; u.rate = 1.08; u.lang = lang; s.speak(u) } catch { /* ignore */ } }

  const execute = async (actions: Action[]) => {
    setPlan(null); const rows = actions.flatMap(a => (a.type === 'send' ? a.friend_ids.map(id => ({ id, text: a.text })) : []))
    let ok = 0, bad = 0
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]; const key = r.id + i
      setAnim(a => ({ ...a, [key]: 'enter' })); await new Promise(res => setTimeout(res, 900))
      try { const cid = await startDirect(r.id); const { error } = await supabase.from('messages').insert({ conversation_id: cid, sender_id: uid, kind: 'text', body: r.text }); if (error) throw error; ok++; setAnim(a => ({ ...a, [key]: 'sent' })) } catch (e) { bad++; setAnim(a => ({ ...a, [key]: 'fail' })); setNote(String((e as Error).message ?? e)) }
    }
    for (const a of actions) {
      if (a.type === 'open_chat') { try { const cid = await startDirect(a.friend_id); onClose(); nav('/textora/c/' + cid) } catch (e) { setNote(String((e as Error).message ?? e)) } }
      if (a.type === 'call') { const peer = byId(a.friend_id); if (peer) { try { const cid = await startDirect(a.friend_id); onClose(); startCall(peer, cid, a.kind) } catch (e) { setNote(String((e as Error).message ?? e)) } } }
    }
    if (rows.length) say(bad ? `Sent ${ok}, but ${bad} did not go through.` : ok === 1 ? 'Done! Sent! ✨' : `Done! I sent ${ok} messages! ✨`)
  }
  const ask = async (raw: string) => {
    const said = raw.trim(); if (!said || busy) return; setText(''); setNote('')
    if (plan && CONFIRM.test(said)) { setLog(l => [...l, { role: 'me', text: said }]); return execute(plan) }
    setLog(l => [...l, { role: 'me', text: said }]); setBusy(true); setPlan(null); setAnim({})
    const { data, error } = await supabase.functions.invoke('gen', { body: { text: said, friends: friends.map(f => ({ id: f.id, name: f.full_name || f.username, username: f.username })), history: log.slice(-8) } })
    setBusy(false)
    if (error) { let m = error.message; try { const j = await (error as any).context?.json(); if (j?.error) m = j.error } catch { /* ignore */ } return say('Oops: ' + m) }
    const d = data as { reply: string; actions: Action[] }
    if (d.reply) say(d.reply)
    if (d.actions?.length) { if (d.actions.length === 1 && d.actions[0].type === 'open_chat') execute(d.actions); else setPlan(d.actions) }
  }
  const listen = async () => {
    if (listening) return; setNote('')
    try {
      if (!Capacitor.isNativePlatform()) { const W: any = window; const R = W.SpeechRecognition || W.webkitSpeechRecognition; if (!R) return setNote('Voice works in the Android app. Type to Gen here.'); const rec = new R(); rec.lang = lang; setListening(true); rec.onresult = (e: any) => { setListening(false); ask(e.results[0][0].transcript) }; rec.onerror = () => setListening(false); rec.onend = () => setListening(false); rec.start(); return }
      const av = await SpeechRecognition.available(); if (!av.available) return setNote('Voice recognition is not available on this phone.')
      const perm = await SpeechRecognition.requestPermissions(); if ((perm as any).speechRecognition !== 'granted') return setNote('Allow the microphone to talk to Gen.')
      setListening(true); const r = await SpeechRecognition.start({ language: lang, maxResults: 1, prompt: 'Talk to Gen', partialResults: false, popup: true }); setListening(false)
      const said = (r as any)?.matches?.[0]; if (said) ask(said)
    } catch (e) { setListening(false); setNote('Could not listen: ' + String((e as Error).message ?? e)) }
  }
  const rows = plan ? plan.flatMap((a, ai) => (a.type === 'send' ? a.friend_ids.map((id, i) => ({ key: id + (plan.slice(0, ai).reduce((n, x) => n + (x.type === 'send' ? x.friend_ids.length : 0), 0) + i), id, text: a.text })) : [])) : []

  return createPortal(<div className="fixed inset-0 z-[90] flex items-end bg-black/55" onClick={onClose}>
    <div onClick={e => e.stopPropagation()} className="flex h-[78vh] w-full flex-col rounded-t-3xl bg-surface" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div className="flex items-center gap-3 border-b border-line px-4 py-3"><span className="gen-orb grid h-10 w-10 place-items-center rounded-full"><GenFace s={40} /></span><div className="min-w-0 flex-1"><b>Gen AI</b><span className="block text-xs text-mute">Your cute assistant</span></div>
        <button onClick={() => { const n = lang === 'bn-BD' ? 'en-US' : 'bn-BD'; setLang(n); localStorage.setItem('genLang', n) }} className="rounded-full border border-line px-3 py-1 text-xs">{lang === 'bn-BD' ? 'বাংলা' : 'English'}</button>
        <button onClick={() => { setVoice(v => { localStorage.setItem('genVoice', v ? 'off' : 'on'); return !v }) }} aria-label="Gen voice" className="p-2 text-mute">{voice ? <Volume2 size={20} /> : <VolumeX size={20} />}</button>
        <button onClick={onClose} aria-label="Close" className="p-2 text-mute"><X size={20} /></button></div>
      <div className="flex-1 overflow-y-auto px-4 py-3">
        {log.map((l, i) => <p key={i} className={`mb-2 max-w-[85%] rounded-2xl px-3 py-2 text-sm ${l.role === 'me' ? 'ml-auto bg-accent text-on' : 'bg-bg'}`}>{l.text}</p>)}
        {busy && <p className="mb-2 w-fit rounded-2xl bg-bg px-3 py-2 text-sm text-mute">Gen is thinking…</p>}
        {plan && <div className="mb-2 rounded-2xl border border-line bg-bg p-3"><b className="mb-2 block text-sm">I will do this:</b>
          {rows.map(r => { const f = byId(r.id); const st = anim[r.key]; return (<div key={r.key} className="mb-2 flex items-center gap-2 text-sm">
            <span className="relative grid h-9 w-9 place-items-center">{st === 'enter' && <span className="gen-fly absolute left-0"><GenFace s={26} /></span>}{st !== 'sent' && st !== 'fail' && st !== 'enter' && <span className="opacity-60"><GenFace s={26} /></span>}{st === 'sent' && <Check size={20} className="text-green-400" />}{st === 'fail' && <X size={20} className="text-red-400" />}</span>
            <span className={`text-xl ${st === 'enter' ? 'gen-door' : ''}`}>🚪</span>{f && <Avatar a={f} s={30} />}<span className="min-w-0 flex-1"><b className="block truncate">{f?.full_name || f?.username}</b><span className="block truncate text-xs text-mute">{r.text}</span></span></div>) })}
          {plan.filter(a => a.type !== 'send').map((a, i) => <p key={i} className="mb-1 text-sm">{a.type === 'call' ? `📞 Call ${byId(a.friend_id)?.full_name ?? ''} (${a.kind})` : `💬 Open chat with ${byId((a as any).friend_id)?.full_name ?? ''}`}</p>)}
          <div className="flex gap-2"><button onClick={() => execute(plan)} className="flex-1 rounded-xl bg-accent py-2 font-semibold text-on">Do it ✨</button><button onClick={() => setPlan(null)} className="rounded-xl border border-line px-4 py-2">Cancel</button></div>
          <p className="mt-1 text-center text-xs text-mute">You can also say “send”.</p></div>}
        {note && <p role="alert" className="mb-2 text-xs text-red-400">{note}</p>}<div ref={end} /></div>
      <div className="flex items-center gap-2 border-t border-line px-3 py-3">
        <button onClick={listen} aria-label="Talk to Gen" className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${listening ? 'animate-pulse bg-red-600 text-white' : 'bg-bg text-accent'}`}><Mic size={20} /></button>
        <input className="input min-w-0 flex-1" placeholder={listening ? 'Listening…' : 'Tell Gen what to do…'} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') ask(text) }} />
        <button onClick={() => ask(text)} disabled={!text.trim() || busy} aria-label="Send" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-accent text-on disabled:opacity-50"><Send size={18} /></button></div></div></div>, document.body)
}
