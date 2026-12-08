import React, { useEffect, useMemo, useState } from 'react';
import { doc, onSnapshot, setDoc, deleteField } from 'firebase/firestore';
import { db } from '../firebase';
import { localYMD } from '../services/lotteReserve';

// 윙 첫 화면 달력. 일정은 wingSchedule/{YYYY-MM} 한 문서의 items 맵 — 구독이라 모든 PC에 바로 반영.
// done=true면 불 꺼짐(어둡게), false면 불 켜짐(자기 색으로 빛남).
type Item = { date: string; title: string; color: string; done: boolean; createdAt: number };
type Items = Record<string, Item>;

const COLORS = ['#f43f5e', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899'];
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

const ym = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, '0')}`;
const ymdOf = (y: number, m: number, d: number) => `${ym(y, m)}-${String(d).padStart(2, '0')}`;
const monthRef = (key: string) => doc(db, 'wingSchedule', key);

// date의 달 문서에 쓰기. item=null이면 지움
const writeItem = (date: string, id: string, item: Item | null) =>
  setDoc(monthRef(date.slice(0, 7)), { items: { [id]: item ?? deleteField() } }, { merge: true })
    .catch(err => { console.error('[달력] 저장 실패', err); alert('일정 저장 실패: ' + (err?.message || err)); });

const ScheduleCalendar: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const today = localYMD(new Date());
  const [year, setYear] = useState(() => Number(today.slice(0, 4)));
  const [month, setMonth] = useState(() => Number(today.slice(5, 7)) - 1);
  const [selected, setSelected] = useState(today);
  const [items, setItems] = useState<Items>({});
  const [newTitle, setNewTitle] = useState('');
  const [newColor, setNewColor] = useState(COLORS[5]);
  const [editId, setEditId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');

  const key = ym(year, month);
  useEffect(() => {
    setItems({});
    return onSnapshot(monthRef(key), snap => setItems((snap.data()?.items as Items) || {}),
      err => console.error('[달력] 구독 실패', err));
  }, [key]);

  const byDate = useMemo(() => {
    const map: Record<string, [string, Item][]> = {};
    (Object.entries(items) as [string, Item][]).forEach(([id, it]) => { (map[it.date] ||= []).push([id, it]); });
    Object.values(map).forEach(list => list.sort((a, b) => Number(a[1].done) - Number(b[1].done) || a[1].createdAt - b[1].createdAt));
    return map;
  }, [items]);

  const cells = useMemo(() => {
    const first = new Date(year, month, 1).getDay();
    const days = new Date(year, month + 1, 0).getDate();
    const out: (number | null)[] = Array(first).fill(null);
    for (let d = 1; d <= days; d++) out.push(d);
    while (out.length % 7) out.push(null);
    return out;
  }, [year, month]);

  const move = (delta: number) => {
    const d = new Date(year, month + delta, 1);
    setYear(d.getFullYear()); setMonth(d.getMonth());
  };
  const goToday = () => { setYear(Number(today.slice(0, 4))); setMonth(Number(today.slice(5, 7)) - 1); setSelected(today); };

  const add = () => {
    const title = newTitle.trim();
    if (!title) return;
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    writeItem(selected, id, { date: selected, title, color: newColor, done: false, createdAt: Date.now() });
    setNewTitle('');
  };
  const update = (id: string, patch: Partial<Item>) => { const it = items[id]; if (it) writeItem(it.date, id, { ...it, ...patch }); };
  const remove = (id: string, it: Item) => { if (window.confirm(`'${it.title}' 일정을 지울까요?`)) writeItem(it.date, id, null); };
  const saveEdit = () => {
    if (editId && editTitle.trim()) update(editId, { title: editTitle.trim() });
    setEditId(null);
  };

  const selItems = selected.startsWith(key) ? byDate[selected] || [] : [];
  const monthLeft = (Object.values(items) as Item[]).filter(i => !i.done).length;
  const selDate = new Date(selected + 'T00:00:00');

  return (
    <div className="fixed inset-0 z-[200] flex bg-zinc-950 text-zinc-50"
      style={{ backgroundImage: 'radial-gradient(circle at 15% 0%, rgba(139,92,246,0.18), transparent 45%), radial-gradient(circle at 90% 100%, rgba(236,72,153,0.15), transparent 45%)' }}>
      {/* 왼쪽: 버튼·선택한 날 일정 (세로) */}
      <div className="w-[300px] flex-shrink-0 border-r border-zinc-800/60 p-4 flex flex-col gap-3 overflow-y-auto custom-scrollbar">
        <button onClick={onClose}
          className="w-full py-2.5 rounded-xl font-black text-sm text-white bg-gradient-to-r from-violet-600 to-fuchsia-600 hover:brightness-110 active:scale-95 transition-all">
          업무 화면으로 →
        </button>
        <div className="flex flex-col gap-1.5">
          <button onClick={() => move(-1)} className="py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-black">← 이전 달</button>
          <button onClick={goToday} className="py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-xs font-black">오늘</button>
          <button onClick={() => move(1)} className="py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-black">다음 달 →</button>
        </div>

        <div className="mt-1 pt-3 border-t border-zinc-800/60">
          <p className="text-lg font-black">{selDate.getMonth() + 1}월 {selDate.getDate()}일 <span className="text-zinc-500 text-sm">({WEEK[selDate.getDay()]})</span></p>
          <p className="text-[11px] text-zinc-500 font-bold">켜진 불 = 아직 안 한 일 · 누르면 끔</p>
        </div>

        <div className="flex flex-col gap-1.5">
          <input value={newTitle} onChange={e => setNewTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) add(); }}
            placeholder="새 일정 입력 후 Enter"
            className="w-full px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-700 text-sm font-bold outline-none focus:border-violet-500" />
          <div className="flex gap-1.5">
            {COLORS.map(c => (
              <button key={c} onClick={() => setNewColor(c)} title="색 고르기"
                className="w-6 h-6 rounded-full transition-transform"
                style={{ backgroundColor: c, transform: newColor === c ? 'scale(1.2)' : undefined, boxShadow: newColor === c ? `0 0 0 2px #09090b, 0 0 0 4px ${c}` : undefined }} />
            ))}
          </div>
          <button onClick={add} className="py-1.5 rounded-lg text-xs font-black text-white hover:brightness-110" style={{ backgroundColor: newColor }}>+ 추가</button>
        </div>

        <div className="flex flex-col gap-1.5">
          {selItems.length === 0 && <p className="text-xs text-zinc-600 font-bold py-2">일정 없음</p>}
          {selItems.map(([id, it]) => (
            <div key={id} className="flex items-center gap-2 px-2 py-1.5 rounded-lg border transition-all"
              style={it.done
                ? { borderColor: '#e4e4e7', backgroundColor: '#f4f4f5' }
                : { borderColor: it.color, backgroundColor: it.color + '22', boxShadow: `0 0 12px ${it.color}55` }}>
              <button onClick={() => update(id, { done: !it.done })} title={it.done ? '다시 켜기' : '다 했으면 끄기'}
                className="w-6 h-6 flex-shrink-0 rounded-full flex items-center justify-center text-sm transition-all"
                style={it.done ? { backgroundColor: '#d4d4d8', filter: 'grayscale(1)', opacity: 0.45 } : { backgroundColor: it.color, boxShadow: `0 0 10px ${it.color}` }}>
                💡
              </button>
              {editId === id ? (
                <input autoFocus value={editTitle} onChange={e => setEditTitle(e.target.value)} onBlur={saveEdit}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) saveEdit(); if (e.key === 'Escape') setEditId(null); }}
                  className="flex-1 min-w-0 px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-600 text-sm font-bold outline-none" />
              ) : (
                <span onClick={() => { setEditId(id); setEditTitle(it.title); }} title="눌러서 수정"
                  className={`flex-1 min-w-0 text-sm font-bold cursor-text break-words ${it.done ? 'text-zinc-500 line-through' : 'text-zinc-50'}`}>{it.title}</span>
              )}
              <div className="flex flex-col gap-0.5 flex-shrink-0">
                <div className="flex gap-0.5">
                  {COLORS.slice(0, 4).map(c => <button key={c} onClick={() => update(id, { color: c })} className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: c }} title="색 바꾸기" />)}
                </div>
                <div className="flex gap-0.5">
                  {COLORS.slice(4).map(c => <button key={c} onClick={() => update(id, { color: c })} className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: c }} title="색 바꾸기" />)}
                </div>
              </div>
              <button onClick={() => remove(id, it)} title="삭제"
                className="w-5 h-5 flex-shrink-0 rounded-full bg-zinc-800 hover:bg-red-500 text-zinc-400 hover:text-white text-[11px] font-black">×</button>
            </div>
          ))}
        </div>
      </div>

      {/* 오른쪽: 달력 */}
      <div className="flex-1 min-w-0 p-4 flex flex-col gap-3">
        <div className="flex items-baseline gap-3">
          <h1 className="text-3xl font-black bg-gradient-to-r from-amber-300 via-pink-400 to-violet-400 bg-clip-text text-transparent">{year}년 {month + 1}월</h1>
          <span className="text-sm font-black text-zinc-400">남은 일 <span className="text-amber-300">{monthLeft}</span>개</span>
        </div>
        <div className="grid grid-cols-7 gap-1.5">
          {WEEK.map((w, i) => (
            <div key={w} className={`text-center text-xs font-black py-1 ${i === 0 ? 'text-rose-400' : i === 6 ? 'text-sky-400' : 'text-zinc-500'}`}>{w}</div>
          ))}
        </div>
        <div className="flex-1 min-h-0 grid grid-cols-7 gap-1.5" style={{ gridAutoRows: '1fr' }}>
          {cells.map((d, i) => {
            if (d == null) return <div key={i} className="rounded-xl bg-zinc-900/20" />;
            const date = ymdOf(year, month, d);
            const list = byDate[date] || [];
            const isToday = date === today;
            const isSel = date === selected;
            const dow = i % 7;
            return (
              <div key={i} onClick={() => setSelected(date)}
                className={`rounded-xl p-1.5 flex flex-col gap-1 overflow-hidden cursor-pointer border transition-all ${isSel ? 'border-violet-400 bg-violet-500/10' : 'border-zinc-800/70 bg-zinc-900/60 hover:border-zinc-600'}`}>
                <div className="flex items-center justify-between">
                  <span className={`text-xs font-black w-6 h-6 flex items-center justify-center rounded-full ${isToday ? 'bg-gradient-to-br from-amber-400 to-pink-500 text-white' : dow === 0 ? 'text-rose-400' : dow === 6 ? 'text-sky-400' : 'text-zinc-300'}`}>{d}</span>
                  {list.some(([, it]) => !it.done) && <span className="text-[10px] font-black text-amber-300">💡{list.filter(([, it]) => !it.done).length}</span>}
                </div>
                <div className="flex flex-col gap-0.5 min-h-0 overflow-hidden">
                  {list.map(([id, it]) => (
                    <div key={id} onClick={e => { e.stopPropagation(); setSelected(date); update(id, { done: !it.done }); }}
                      title={it.done ? '다시 켜기' : '다 했으면 끄기'}
                      className={`px-1.5 py-0.5 rounded-md text-[11px] font-bold truncate transition-all ${it.done ? 'text-zinc-500 line-through' : 'text-white'}`}
                      style={it.done ? { backgroundColor: '#e4e4e7' } : { backgroundColor: it.color, boxShadow: `0 0 8px ${it.color}99` }}>
                      {it.title}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default ScheduleCalendar;
