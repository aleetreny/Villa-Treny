import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { RoomAtlas, observerRoom } from '../desk/habitat/RoomAtlas';
import { RoomScene } from '../desk/habitat/RoomScene';
import { Portrait } from '../desk/habitat/Portrait';
import { navigateForum } from '../../lib/debate/navigation';
import { CHARACTERS, type CharacterId } from '../../lib/debate/characters';
import { loadArchive, loadDebate } from '../../lib/debate/client';
import type { DailyPost, PublicDebate } from '../../lib/debate/contracts';
import { loadOverview } from '../../lib/lab/client';
import type { LabRun } from '../../lib/lab/contracts';
import { ROOM_BY_ID, ROOMS, type RoomId } from '../../lib/habitat/rooms';
import type { HabitatSnapshot } from '../../lib/habitat/snapshot';
import { useObserverPresence } from '../../lib/habitat/useObserverPresence';
import { useReducedMotion } from '../../lib/habitat/observer-preferences';
import '../../styles/habitat-observer.css';

const homes: RoomId[] = ['records','hold','infirmary','dock','common','garden'];
const compactQuery = '(max-width: 760px), (pointer: coarse)';
const subscribeCompact = (notify: () => void) => {
  const media = matchMedia(compactQuery);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
};
const given = (id: CharacterId) => CHARACTERS.find(p => p.id === id)!.name.split(' ')[0]!;
const validIds = new Set<string>(CHARACTERS.map(p => p.id));

function excerpt(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[.,;:!?—-]+$/, '') + '…';
}

function latestPostsByAuthor(debate: PublicDebate | null): Partial<Record<CharacterId, DailyPost>> {
  if (!debate) return {};
  const byAuthor: Partial<Record<CharacterId, DailyPost>> = {};
  for (const post of debate.posts) byAuthor[post.author] = post;
  return byAuthor;
}

function walksFromRun(run: LabRun | null | undefined): Partial<Record<CharacterId, [CharacterId, CharacterId]>> {
  if (!run) return {};
  const map: Partial<Record<CharacterId, [CharacterId, CharacterId]>> = {};
  for (const unit of run.units) {
    if (unit.status !== 'accepted' || !unit.output || typeof unit.output !== 'object') continue;
    const choices = (unit.output as { choices?: unknown }).choices;
    if (Array.isArray(choices) && choices.length === 2 && choices.every(c => typeof c === 'string' && validIds.has(c))) {
      map[unit.resident] = [choices[0] as CharacterId, choices[1] as CharacterId];
    }
  }
  return map;
}

export default function Rooms({ search, onCompleteDebate }: { search: string; onCompleteDebate?: (debate: PublicDebate) => void }) {
  const compact = useSyncExternalStore(subscribeCompact, () => matchMedia(compactQuery).matches, () => false);
  const stage = useRef<HTMLElement>(null);
  const params = new URLSearchParams(search);
  const initial = params.get('room');
  const selected: RoomId = initial && Object.hasOwn(ROOM_BY_ID, initial) && initial !== 'breach'
    ? observerRoom(initial as RoomId) : 'common';
  const followed: CharacterId | null = CHARACTERS.find(p => p.id === params.get('follow'))?.id ?? null;
  const [walking, setWalking] = useState(true);
  const [latestDebate, setLatestDebate] = useState<PublicDebate | null>(null);
  const [walks, setWalks] = useState<Partial<Record<CharacterId, [CharacterId, CharacterId]>>>({});
  const [showToday, setShowToday] = useState(true);
  const reduced = useReducedMotion();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    // Read-only stored context only; never initiates model inference.
    loadArchive(undefined, signal)
      .then(archive => {
        const card = archive.entries.find(e => e.status === 'complete');
        if (!card || signal.aborted) return;
        return loadDebate(card.id, signal).then(debate => {
          if (!signal.aborted && debate.status === 'complete') {
            setLatestDebate(debate);
            onCompleteDebate?.(debate);
          }
        });
      })
      .catch(() => {});
    loadOverview(signal)
      .then(overview => {
        if (signal.aborted) return;
        setWalks(walksFromRun(overview.today.companions?.run));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [onCompleteDebate]);

  const origin = useMemo<HabitatSnapshot>(() => ({day:1,watch:1,power:1,record:[],rooms:ROOMS.map(r=>({id:r.id,lit:true,occupants:[]})),
    people:CHARACTERS.map((p,i)=>({id:p.id,room:homes[i]!,at:{x:1,y:1},doing:'spending a quiet moment in the habitat'}))}),[]);
  const snapshot = useObserverPresence(origin,walking)!;
  const room = followed ? observerRoom(snapshot.people.find(p=>p.id===followed)!.room) : selected;
  const choose = (id: RoomId) => navigateForum('/rooms?room='+observerRoom(id));
  const follow = (id: CharacterId) => {
    navigateForum('/rooms?room='+room+(followed===id?'':'&follow='+id));
    if(compact && followed!==id) requestAnimationFrame(()=>stage.current?.scrollIntoView({block:'start'}));
  };

  const postsByAuthor = useMemo(() => latestPostsByAuthor(latestDebate), [latestDebate]);
  const occupants = snapshot.people.filter(p => observerRoom(p.room) === room);
  const roomVoices = occupants
    .map(p => ({ person: CHARACTERS.find(c => c.id === p.id)!, post: postsByAuthor[p.id as CharacterId], walk: walks[p.id as CharacterId] }))
    .filter(v => v.person && (v.post || v.walk));
  const hasVillaContext = !!latestDebate || Object.keys(walks).length > 0;

  return <div className="forum-rooms nightshift">
    <RoomAtlas selected={room} snapshot={snapshot} onSelect={choose} compact={compact}/>
    <section ref={stage} className="forum-room-stage" aria-label="Room view">
      <header className="ns-roomhead"><div><h1>{ROOM_BY_ID[room].name}</h1><p>{occupants.length} of six residents here</p></div>
        <button onClick={()=>setWalking(v=>!v)} aria-pressed={!walking} disabled={reduced}>{reduced?'Reduced motion':walking?'Pause movement':'Resume movement'}</button></header>
      <RoomScene room={room} snapshot={snapshot} followed={followed} onPick={id=>navigateForum('/residents/'+id)} walking={walking}/>
      <p className="forum-room-note">A place to spend time with the residents. Their walks are ambient; the daily discussion unfolds on the board.</p>
      {hasVillaContext ? (
        <section className="forum-room-voices" aria-label="In this room">
          <div className="forum-room-voices-head">
            <span className="forum-room-voices-title">
              {roomVoices.length ? 'In this room' : 'Today in the Villa'}
              {latestDebate?.case ? <> · <a href={'/debates/' + latestDebate.id}>{latestDebate.case.title}</a></> : null}
            </span>
            <button type="button" className="text-button forum-voices-toggle" aria-expanded={showToday} onClick={() => setShowToday(v => !v)}>
              {showToday ? 'Hide' : 'Today in the Villa'}
            </button>
          </div>
          {showToday ? (
            roomVoices.length ? (
              <ul className="forum-room-voices-list">
                {roomVoices.map(({ person, post, walk }) => (
                  <li key={person.id}>
                    <a className="forum-room-voice-who" href={'/residents/' + person.id}>{person.name.split(' ')[0]}</a>
                    {post && latestDebate ? (
                      <a className="forum-room-voice-line" href={`/debates/${latestDebate.id}#${post.id}`}>“{excerpt(post.body, 115)}”</a>
                    ) : null}
                    {walk ? (
                      <a className="forum-room-voice-walk" href="/lab/companions">Walking with {given(walk[0])} &amp; {given(walk[1])}</a>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="forum-room-voices-empty">
                Quiet room right now.{latestDebate?.case ? <> Read <a href={'/debates/' + latestDebate.id}>{latestDebate.case.title}</a> on the board.</> : null}
              </p>
            )
          ) : null}
        </section>
      ) : null}
    </section>
    <aside className="forum-room-roster" aria-label="Find a resident"><h2>Find someone</h2>{CHARACTERS.map(p => {
      const post = postsByAuthor[p.id];
      const walk = walks[p.id];
      return <div key={p.id}>
        <a className="forum-roster-portrait" href={'/residents/'+p.id} aria-label={'Read '+p.name+'’s profile'}><Portrait id={p.id} scale={2}/></a>
        <div>
          <a href={'/residents/'+p.id}>{p.name}</a>
          <p>{ROOM_BY_ID[observerRoom(snapshot.people.find(x=>x.id===p.id)!.room)].name}</p>
          <button onClick={()=>follow(p.id)} aria-pressed={followed===p.id}>{followed===p.id?'Stop following':'Follow '+p.name.split(' ')[0]}</button>
          {post && latestDebate ? <a className="forum-roster-quote" href={`/debates/${latestDebate.id}#${post.id}`}>“{excerpt(post.body, 82)}”</a> : null}
          {walk ? <a className="forum-roster-walk" href="/lab/companions">Walking with {given(walk[0])} &amp; {given(walk[1])}</a> : null}
        </div>
      </div>;
    })}</aside>
  </div>;
}
