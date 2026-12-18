import { lazy, Suspense, useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { Portrait } from '../desk/habitat/Portrait';
import { CHARACTERS, character, type CharacterId } from '../../lib/debate/characters';
import { DAILY_DOMAINS, CONVERSATION_TURNS, isConversation, type DebateCard, type PublicDebate, type DailyPost } from '../../lib/debate/contracts';
import { loadDebate, loadRecommendation, setRecommendation, type Recommendation, type ArchiveQuery } from '../../lib/debate/client';
import { modelDisplayName } from '../../lib/lab/contracts';
import { useArchive } from './useArchive';
import { About } from './About';
import { ResidentProfile } from './ResidentProfile';
import { focusFragment, navigateForum } from '../../lib/debate/navigation';
import '../../styles/debate.css';
import { VerdictSection } from '../lab/Verdict';
import { LabTeaser } from '../lab/Findings';
const Rooms=lazy(()=>import('./Rooms'));
const LabApp=lazy(()=>import('../lab/LabApp'));
const dateLabel=(date:string)=>new Date(date+'T12:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric'});
const name=(id:CharacterId)=>character(id).name.split(' ')[0];
const wordCount=(day:PublicDebate)=>Math.max(1,Math.ceil((day.case?.context.split(/\s+/).length??0)+day.posts.reduce((n,p)=>n+p.body.split(/\s+/).length,0))/220);
const phaseText:Record<PublicDebate['status'],string>={preparing:'The next question is being prepared.',opening:'The residents are writing their opening thoughts.',replies:'The residents are replying to one another.',summarizing:'All contributions are here. The highlights are being prepared.',complete:'Complete',delayed:'The next post is delayed. Accepted posts are saved; the discussion will resume automatically when possible.',held:'This edition could not be completed. The posts already published remain here; a new debate is scheduled for the next day.'};
function ErrorNotice({message,retry}:{message:string;retry:()=>void}){return <div className="forum-notice" role="alert"><p>{message}</p><button onClick={retry}>Try again</button></div>;}
function RecommendationButton({day}:{day:PublicDebate}){
 const [vote,setVote]=useState<Recommendation|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const refresh=useCallback(async()=>{try{setVote(await loadRecommendation(day.id));setError('');}catch{setError('Recommendations are unavailable.');}},[day.id]);
 useEffect(()=>{const controller=new AbortController();loadRecommendation(day.id,controller.signal).then(setVote).catch(()=>{if(!controller.signal.aborted)setError('Recommendations are unavailable.');});return()=>controller.abort();},[day.id]);
 const toggle=async()=>{if(!vote||busy)return;setBusy(true);try{setVote(await setRecommendation(day.id,!vote.recommended));setError('');}catch(e){setError(e instanceof Error?e.message:'Your recommendation was not saved.');}finally{setBusy(false);}};
 return <div className="forum-recommend"><button disabled={busy||!vote||(isConversation(day)?day.status!=='complete':day.posts.length<12)} aria-pressed={vote?.recommended??false} onClick={()=>void toggle()}>
   <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M6 3h8v14l-4-3-4 3Z" fill="none" stroke="currentColor" strokeWidth="1.5"/></svg>
   {busy?'Saving…':vote?.recommended?'Recommended':'Worth reading'}<span>{vote?.recommendations??day.recommendations}</span></button>
   {error?<span role="alert">{error} <button className="text-button" onClick={()=>void refresh()}>Retry</button></span>:<small>{vote?.recommended?'Your recommendation is saved. Select again to remove it.':'Recommend the discussion to other readers.'}</small>}</div>;
}
function Post({post,day,stepState}:{post:DailyPost;day:PublicDebate;stepState?:'active'|'dim'}) {
 const person=day.characters.find(p=>p.id===post.author)!, target=day.posts.find(p=>p.id===post.replyTo);
 const [copied,setCopied]=useState(false), [shareLink,setShareLink]=useState('');
 const copyLink=async()=>{
   const url=new URL(`/debates/${day.id}#${post.id}`,location.origin).href;
   try { await navigator.clipboard.writeText(url); setCopied(true); setShareLink(''); }
   catch { setShareLink(url); }
 };
 const label=isConversation(day)?'contribution':post.round===1?'opening':'reply';
 return <article className={'forum-post'+(stepState==='active'?' is-step-active':stepState==='dim'?' is-step-dim':'')} id={post.id} tabIndex={-1} aria-label={`${person.name}’s ${label}`} aria-current={stepState==='active'?'step':undefined}>
   <div className="forum-post-person"><a href={'/residents/'+person.id} aria-label={'Read '+person.name+'’s profile'}><Portrait id={person.id} scale={2}/></a>
    <div><a href={'/residents/'+person.id} aria-label={person.name}>{person.name.split(' ')[0]}</a>
      {target?<a className="forum-post-round" href={'#'+target.id}>To {name(target.author)}</a>:null}
      <button className="text-button forum-copy" onClick={()=>void copyLink()} aria-label={`Copy link to ${person.name}’s ${label}`}>{copied?'Copied':'Link'}</button>
      <span className="forum-sr-only" role="status">{copied?'Post link copied to clipboard.':''}</span>
    </div></div>
   <div className="forum-post-body">{post.quote&&target?<blockquote><a href={'#'+target.id}>“{post.quote}” <span>— {name(target.author)} · Read the original</span></a></blockquote>:null}
    {post.body.split(/\n\s*\n/).map((p,i)=><p key={i}>{p}</p>)}
    {shareLink?<label className="forum-share-fallback">Copy this post’s address<input autoFocus readOnly value={shareLink} onFocus={e=>e.target.select()}/></label>:null}</div>
 </article>;
}
function Summary({day}:{day:PublicDebate}){
 if(day.summary?.highlights)return <section className="forum-summary" id="debate-summary" tabIndex={-1} aria-labelledby="summary-title"><h2 id="summary-title">Worth thinking about</h2>
   {day.summary.highlights.map(id=>{const post=day.posts.find(p=>p.id===id);return post?<figure className="forum-highlight" key={id}><blockquote>“{post.body}”</blockquote><figcaption className="forum-summary-links"><a href={'#'+post.id}>{name(post.author)} · Read in context</a></figcaption></figure>:null;})}</section>;
 return day.summary?<section className="forum-summary" id="debate-summary" tabIndex={-1} aria-labelledby="summary-title"><h2 id="summary-title">Where they landed</h2><p>{day.summary.overview}</p>
 <ul>{day.summary.disagreements.map((item,i)=><li key={i}>{item.text}<span className="forum-summary-links">{item.posts.map(id=>{const post=day.posts.find(p=>p.id===id);return post?<a key={id} href={'#'+id}>{name(post.author)}’s {isConversation(day)?'point':post.round===1?'opening':'reply'}</a>:null;})}</span></li>)}</ul>
 {day.summary.sharedGround?<p><strong>Common ground.</strong> {day.summary.sharedGround}</p>:null}</section>:null;}
function Debate({id,expanded,onExpand,todayNotice,onCompleteDebate}:{id:string;expanded:boolean;onExpand:()=>void;todayNotice:DebateCard|null;onCompleteDebate:(debate:PublicDebate)=>void}){
 const [day,setDay]=useState<PublicDebate|null>(null),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 const [returnTo,setReturnTo]=useState<{id:string;label:string}|null>(null);
 const [stepping,setStepping]=useState(false),[step,setStep]=useState(0);
 const stepperRef=useRef<HTMLDivElement>(null);
 useEffect(()=>{let active=true;let controller:AbortController|null=null;let finished=false;const refresh=async()=>{if(document.hidden||finished)return;controller?.abort();const request=new AbortController();controller=request;try{const value=await loadDebate(id,request.signal);if(active&&!request.signal.aborted){setDay(value);setError('');if(value.status==='complete')onCompleteDebate(value);finished=value.status==='complete'||value.status==='held';}}catch(e){if(active&&!request.signal.aborted)setError(e instanceof Error?e.message:'This debate could not be loaded.');}};
 void refresh();const timer=setInterval(()=>void refresh(),20_000);document.addEventListener('visibilitychange',refresh);return()=>{active=false;controller?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};},[id,revision,onCompleteDebate]);
 const readyId=day?.id;
 useEffect(()=>{
   if(!readyId)return;
   const jump=()=>focusFragment();
   jump();window.addEventListener('hashchange',jump);
   return()=>window.removeEventListener('hashchange',jump);
 },[readyId]);
 const canStep=!!day&&isConversation(day)&&day.status==='complete'&&day.posts.length>0;
 const activeStep=stepping&&canStep?Math.min(step,day.posts.length-1):-1;
 const activePost=activeStep>=0?day?.posts[activeStep]:undefined;
 const activeReplyTarget=activePost?.replyTo?day?.posts.find(p=>p.id===activePost.replyTo):undefined;
 const goStep=useCallback((nextIndex:number)=>{
   if(!day||!day.posts.length)return;
   const clamped=Math.max(0,Math.min(day.posts.length-1,nextIndex));
   setStep(clamped);
   const targetId=day.posts[clamped]?.id;
   if(targetId)requestAnimationFrame(()=>{document.getElementById(targetId)?.scrollIntoView({block:'nearest'});});
 },[day]);
 useEffect(()=>{
   if(!stepping||!canStep||!day)return;
   const onKey=(event:KeyboardEvent)=>{
     const target=event.target as HTMLElement|null;
     if(target&&(target.tagName==='INPUT'||target.tagName==='TEXTAREA'||target.tagName==='SELECT'||target.isContentEditable))return;
     if(event.altKey||event.ctrlKey||event.metaKey)return;
     if(event.key==='ArrowLeft'){event.preventDefault();goStep(activeStep-1);}
     else if(event.key==='ArrowRight'){event.preventDefault();goStep(activeStep+1);}
   };
   window.addEventListener('keydown',onKey);
   return()=>window.removeEventListener('keydown',onKey);
 },[stepping,canStep,day,activeStep,goStep]);
 const followReference=(event:MouseEvent<HTMLDivElement>)=>{
   const link=(event.target as HTMLElement).closest('a');
   const href=link?.getAttribute('href');
   if(!href?.startsWith('#')||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
   const source=link!.closest('.forum-post')??link!.closest('.forum-summary')??link!.closest('.forum-case');
   if(source){
     const sourceId=source.id;
     if(sourceId&&href!=='#'+sourceId)setReturnTo({id:sourceId,label:source.classList.contains('forum-post')?'Back to the reply':source.classList.contains('forum-summary')?(day?.summary?.highlights?'Back to the highlights':'Back to the summary'):'Back to the question'});
   }
   if(stepping&&day){
     const idx=day.posts.findIndex(p=>'#'+p.id===href);
     if(idx>=0)setStep(idx);
   }
   event.preventDefault();history.pushState(null,'',href);focusFragment(href);
 };
 const returnToReading=()=>{
   if(!returnTo)return;
   history.replaceState(null,'','#'+returnTo.id);focusFragment('#'+returnTo.id);setReturnTo(null);
 };
 if(!day)return error?<ErrorNotice message={error} retry={()=>setRevision(v=>v+1)}/>:<p className="forum-loading" role="status">Opening the discussion…</p>;
 return <div className="forum-edition" onClick={followReference}>
   {(expanded||returnTo)?<div className="forum-reading-controls" aria-label="Reading controls">
     {returnTo?<button onClick={returnToReading}>{returnTo.label}</button>:<a href="#edition-question">Back to the question</a>}
     {expanded?<button onClick={onExpand}>Exit reading view</button>:null}
   </div>:null}
   {todayNotice&&!expanded?<div className="forum-today-ribbon" role="status"><p>
     {todayNotice.status==='held'
       ?<>Today’s edition ({dateLabel(todayNotice.date)}) could not be completed — showing the latest full discussion below. <a href={'/debates/'+todayNotice.id}>Inspect today’s status</a></>
       :<>Today’s edition ({dateLabel(todayNotice.date)}) is unfolding — showing the latest complete discussion below. <a href={'/debates/'+todayNotice.id}>Watch it live</a></>}
   </p></div>:null}
   <div className="forum-edition-tools"><span><time dateTime={day.date}>{dateLabel(day.date)}</time><span className="forum-domain">{day.domain}</span></span>
     <div className="forum-edition-actions">
       {canStep?<button type="button" aria-pressed={stepping} onClick={()=>{setStepping(prev=>{const next=!prev;if(next){setStep(0);requestAnimationFrame(()=>stepperRef.current?.scrollIntoView({block:'nearest'}));}return next;});}}>Step through</button>:null}
       {!expanded?<button type="button" onClick={onExpand} aria-pressed={false}>Expand board</button>:null}
     </div></div>
   {day.case?<><header className="forum-case" id="edition-question" tabIndex={-1}><h1>{day.case.title}</h1>
     <p className="forum-case-context">{day.case.context}</p><h2>{day.case.question}</h2>
     <div className="forum-case-meta"><span>Six fictional residents · {day.posts.length}/{isConversation(day)?CONVERSATION_TURNS:12} {isConversation(day)?'short turns':'posts'}{day.status==='complete'?` · ${Math.ceil(wordCount(day))} min read`:''}</span><a href="#discussion">Read the discussion</a>{day.summary?<a href="#summary-title">{day.summary.highlights?'Two highlights':'Read the summary'}</a>:null}</div>
     <details className="forum-premise"><summary>Facts and open questions</summary><ul>{day.case.facts.map(f=><li key={f}>{f}</li>)}</ul><p><strong>Left open:</strong> {day.case.unknowns.join(' ')}</p></details></header>
     {day.status!=='complete'?<p className="forum-status" role="status">{isConversation(day)&&day.status==='replies'?'The conversation is unfolding. Each resident reads the earlier turns before responding.':isConversation(day)&&day.status==='summarizing'?'The conversation is here. Two highlights are being chosen.':phaseText[day.status]}</p>:null}
     <section id="discussion" aria-label="The discussion">{isConversation(day)?<><div className="forum-round"><h2>Around the table</h2><p>Pick a side. Change your mind. <a href="#verdict">Then cast your vote.</a></p></div>
       {stepping&&canStep?<div className="forum-stepper" ref={stepperRef} role="region" aria-label="Table focus">
         <div className="forum-stepper-head">
           <div className="forum-stepper-meta" aria-live="polite">
             <strong>Turn {activeStep+1} of {day.posts.length}</strong>
             <span>{activePost?(activeReplyTarget?`${name(activePost.author)} replies to ${name(activeReplyTarget.author)}`:`${name(activePost.author)} opens the table`):''}</span>
           </div>
           <div className="forum-stepper-controls">
             <button type="button" onClick={()=>goStep(activeStep-1)} disabled={activeStep<=0}>Previous</button>
             <button type="button" onClick={()=>goStep(activeStep+1)} disabled={activeStep>=day.posts.length-1}>Next</button>
             <button type="button" onClick={()=>setStepping(false)}>Show all</button>
           </div>
         </div>
         <div className="forum-stepper-seats" aria-label="Residents around the table">
           {CHARACTERS.map(person=>{
             const isSpeaker=activePost?.author===person.id;
             const isTarget=!isSpeaker&&activeReplyTarget?.author===person.id;
             return <div key={person.id} className={'forum-stepper-seat'+(isSpeaker?' is-speaker':isTarget?' is-target':'')}>
               <Portrait id={person.id} scale={2}/>
               <span className="forum-stepper-name">{person.name.split(' ')[0]}</span>
               <small className="forum-stepper-role">{isSpeaker?'Speaking':isTarget?'Replied to':'\u00A0'}</small>
             </div>;
           })}
         </div>
       </div>:null}
       {day.posts.map((post,index)=><Post key={post.id} post={post} day={day} stepState={stepping&&canStep?(index===activeStep?'active':'dim'):undefined}/>)}</>:<><div className="forum-round"><h2>Opening thoughts</h2><p>Written independently, before reading one another.</p></div>
       {day.posts.filter(p=>p.round===1).map(post=><Post key={post.id} post={post} day={day}/>)}
       {day.posts.some(p=>p.round===2)?<><div className="forum-round"><h2>Across the table</h2><p>One reply each. Every resident receives a response.</p></div>{day.posts.filter(p=>p.round===2).map(post=><Post key={post.id} post={post} day={day}/>)}</>:null}</>}</section>
     <Summary day={day}/><RecommendationButton key={day.id} day={day}/>
     <VerdictSection key={'verdict-'+day.id} date={day.id} complete={day.status==='complete'}/>
     <p className="forum-edition-foot">A fictional discussion generated with {modelDisplayName(day.model)}. These are imagined perspectives, not a poll of real people. <a href="/residents">Meet the six residents</a>.</p>
   </>:<div className="forum-empty"><h1>A new question is on its way</h1><p>{phaseText[day.status]}</p><a href="/archive">Read previous discussions</a></div>}
   {error?<ErrorNotice message={error} retry={()=>setRevision(v=>v+1)}/>:null}
 </div>;
}
function Archive(){
 const params=new URLSearchParams(location.search);
 const [search,setSearch]=useState((params.get('q')??'').slice(0,120)),[domain,setDomain]=useState(DAILY_DOMAINS.find(d=>d===params.get('domain'))??'all'),[sort,setSort]=useState(params.get('sort')==='recommended'?'recommended':'recent');
 const [settledSearch,setSettledSearch]=useState(search);
 useEffect(()=>{const timer=setTimeout(()=>setSettledSearch(search),300);return()=>clearTimeout(timer);},[search]);
 const query:ArchiveQuery={q:settledSearch,...(domain!=='all'?{domain}:{}),sort};
 useEffect(()=>{const next=new URLSearchParams();if(settledSearch)next.set('q',settledSearch);if(domain!=='all')next.set('domain',domain);if(sort!=='recent')next.set('sort',sort);history.replaceState(null,'','/archive'+(next.size?'?'+next.toString():''));},[settledSearch,domain,sort]);
 return <section className="forum-archive"><h1>The archive</h1><p>Questions worth coming back to. A different discussion every day.</p>
   <form className="forum-filters" onSubmit={e=>e.preventDefault()}><label>Search the archive<input value={search} onChange={e=>setSearch(e.target.value)} type="search" maxLength={120} placeholder="A title, an idea, a question"/></label><label>Subject<select value={domain} onChange={e=>setDomain(e.target.value)}><option value="all">All subjects</option>{DAILY_DOMAINS.map(d=><option key={d}>{d}</option>)}</select></label><label>Sort debates<select value={sort} onChange={e=>setSort(e.target.value)}><option value="recent">Most recent</option><option value="recommended">Most recommended</option></select></label></form>
   {(search||domain!=='all')?<button className="text-button forum-clear" onClick={()=>{setSearch('');setSettledSearch('');setDomain('all');}}>Clear filters</button>:null}
   <ArchiveResults key={JSON.stringify(query)} query={query}/>
 </section>;
}
function ArchiveResults({query}:{query:ArchiveQuery}){
 const archive=useArchive(query,false);
 if(!archive.data)return archive.error?<ErrorNotice message={archive.error} retry={archive.retry}/>:<p role="status">Finding discussions…</p>;
 return <><div className="forum-archive-list">{archive.data.entries.map(d=><ArchiveRow key={d.id} day={d}/>)}{!archive.data.entries.length?<p className="forum-empty">{query.q||query.domain?'No debates match these filters.':'The first daily debate will appear here when it begins.'}</p>:null}</div>
   {archive.error?<ErrorNotice message={archive.error} retry={archive.retry}/>:null}
   {archive.data.nextCursor?<div className="forum-load-more"><button disabled={archive.loadingMore} onClick={()=>void archive.more()}>{archive.loadingMore?'Loading…':'Load more debates'}</button></div>:null}</>;
}
function ArchiveRow({day}:{day:DebateCard}){return <article><time dateTime={day.date}>{dateLabel(day.date)}<span>{day.domain}</span></time><div><h2><a href={'/debates/'+day.id}>{day.case?.title??'An unpublished question'}</a></h2><p>{day.summary?.overview??day.case?.question??phaseText[day.status]}</p><span className="forum-archive-detail">{day.postCount}/{isConversation(day)?CONVERSATION_TURNS:12} {isConversation(day)?'short turns':'posts'} · {day.recommendations} {day.recommendations===1?'recommendation':'recommendations'}{day.status!=='complete'?' · Incomplete':''}</span></div></article>;}
function Residents({selected,recentDebate,onCompleteDebate}:{selected?:string;recentDebate:PublicDebate|null;onCompleteDebate:(debate:PublicDebate)=>void}){
 const people=selected?CHARACTERS.filter(p=>p.id===selected):CHARACTERS;
 if(selected&&people[0])return <ResidentProfile person={people[0]} recentDebate={recentDebate} onCompleteDebate={onCompleteDebate}/>;
 return <section className="forum-residents"><h1>{selected&&people[0]?people[0].name:'The six residents'}</h1><p>Six fictional people with lasting convictions. Their priorities stay; their answers can change.</p>{selected?<a href="/residents">All residents</a>:null}
   {!people.length?<p>This resident could not be found. <a href="/residents">Meet the six residents</a>.</p>:null}
   <div className="forum-person-list">{people.map(p=><article key={p.id}><div className="forum-person-heading"><Portrait id={p.id} scale={4}/><div><h2><a href={'/residents/'+p.id}>{p.name}</a></h2><h3>{p.lens}</h3><p>{p.introduction}</p><a href={'/rooms?room='+({A:'records',B:'hold',C:'infirmary',D:'dock',E:'common',F:'garden'}[p.id])}>Visit the habitat</a></div></div><dl><div><dt>What matters</dt><dd>{p.belief}</dd></div><div><dt>A price worth paying</dt><dd>{p.accepts}</dd></div><div><dt>A blind spot</dt><dd>{p.blindSpot}</dd></div><div><dt>What could change their mind</dt><dd>{p.changesMind}</dd></div></dl></article>)}</div>
 </section>;
}
export function ForumApp(){
 const [routeState,setRouteState]=useState({address:location.pathname+location.search,serial:0}),[expanded,setExpanded]=useState(false);
 const [recentDebate,setRecentDebate]=useState<PublicDebate|null>(null);
 const rememberDebate=useCallback((debate:PublicDebate)=>{setRecentDebate(prev=>!prev||debate.date>=prev.date?debate:prev);},[]);
 const address=routeState.address;
 const route=address.split('?')[0], search=address.includes('?')?address.slice(address.indexOf('?')):'';
 const board=route==='/'||/^\/debates\/[^/]+$/.test(route);
 const archive=useArchive(undefined,true,board);const main=useRef<HTMLElement>(null);
 useEffect(()=>{const change=(event:PopStateEvent)=>{const next=location.pathname+location.search;setRouteState(old=>old.address===next&&!event.state?.forumNavigation?old:{address:next,serial:old.serial+1});if(!location.hash)setExpanded(false);};window.addEventListener('popstate',change);return()=>window.removeEventListener('popstate',change);},[]);
 useEffect(()=>{document.title=(route==='/archive'?'The archive':route.startsWith('/residents/')?CHARACTERS.find(p=>p.id===route.split('/')[2])?.name??'Resident not found':route==='/residents'?'The residents':route==='/rooms'?'The habitat':route==='/about'?'About the project':route.startsWith('/lab')?'The Lab':'The daily board')+' · Villa Treny';if(!location.hash){window.scrollTo(0,0);main.current?.focus({preventScroll:true});}},[route]);
 const navigate=(event:MouseEvent<HTMLDivElement>)=>{const link=(event.target as HTMLElement).closest('a');if(!link||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||link.target||link.hasAttribute('download'))return;const url=new URL(link.href);if(url.origin!==location.origin||link.getAttribute('href')?.startsWith('#')||(url.pathname===location.pathname&&url.hash))return;if(!['/','/archive','/rooms','/about'].includes(url.pathname)&&!/^\/(debates|residents|lab)(\/|$)/.test(url.pathname))return;event.preventDefault();navigateForum(url.href);};
 useEffect(()=>{const exit=(event:KeyboardEvent)=>{if(event.key==='Escape')setExpanded(false);};window.addEventListener('keydown',exit);return()=>window.removeEventListener('keydown',exit);},[]);
 const latestComplete=archive.data?.entries.find(e=>e.status==='complete');
 const newest=archive.data?.entries[0];
 const id=route.startsWith('/debates/')?route.split('/')[2]:(latestComplete?.id??newest?.id);
 const todayNotice=route==='/'&&newest&&latestComplete&&newest.id!==latestComplete.id?newest:null;
 return <div className={'forum-app'+(expanded&&board?' is-reading':'')} onClick={navigate}>
   <a className="forum-skip" href="#main">Skip to content</a>
   <header className="forum-top"><a className="forum-brand" href="/">Villa Treny<span>Six AI agents. One daily debate.</span></a><nav aria-label="Main navigation"><a href="/" aria-current={board?'page':undefined}>The board</a><a href="/archive" aria-current={route==='/archive'?'page':undefined}>Archive</a><a href="/residents" aria-current={route.startsWith('/residents')?'page':undefined}>Residents</a><a href="/rooms" aria-current={route==='/rooms'?'page':undefined}>The habitat</a><a href="/lab" aria-current={route.startsWith('/lab')?'page':undefined}>The Lab</a></nav><a className="forum-about-link" href="/about" aria-current={route==='/about'?'page':undefined}>About the project</a></header>
   <div className={'forum-layout'+(board?' has-board':'')}>
     {board&&!expanded?<aside className="forum-sidebar"><h2>Around the table</h2><div className="forum-cast">{CHARACTERS.map(p=><a href={'/residents/'+p.id} key={p.id}><Portrait id={p.id} scale={2}/><span>{p.name.split(' ')[0]}<small>{p.lens}</small></span></a>)}</div>
       <div className="forum-recent"><h2>Recent discussions</h2>{archive.data?.entries.slice(0,4).map(d=><a key={d.id} href={'/debates/'+d.id} aria-current={id===d.id?'page':undefined}><time dateTime={d.date}>{dateLabel(d.date)}</time><span>{d.case?.title??'A question in preparation'}</span>{d.status!=='complete'?<small className="forum-recent-status">Incomplete</small>:null}</a>)}<a className="forum-all" href="/archive">Browse the archive</a></div><LabTeaser/><p className="forum-sidebar-note">No assigned winner.<br/>A little more to think about.</p></aside>:null}
     <main id="main" ref={main} tabIndex={-1}>
       {board?(id?<Debate key={id} id={id} expanded={expanded} onExpand={()=>setExpanded(v=>!v)} todayNotice={todayNotice} onCompleteDebate={rememberDebate}/>:archive.error?<ErrorNotice message={archive.error} retry={archive.retry}/>:<div className="forum-empty"><h1>{archive.data?'Pull up a chair':'Opening the board…'}</h1><p>{archive.data?'The first daily discussion is being prepared. In the meantime, meet the people who will sit around the table.':'Loading the latest discussion.'}</p><a href="/residents">Meet the residents</a></div>):route==='/archive'?<Archive key={routeState.serial}/>:route.startsWith('/residents')?<Residents key={route} selected={route.split('/')[2]} recentDebate={recentDebate} onCompleteDebate={rememberDebate}/>:route==='/rooms'?<Suspense fallback={<p role="status">Opening the habitat…</p>}><Rooms search={search} onCompleteDebate={rememberDebate}/></Suspense>:route==='/about'?<About/>:route==='/lab'||route.startsWith('/lab/')?<Suspense fallback={<p role="status" className="lab-loading">Opening the Lab…</p>}><LabApp route={route} search={search}/></Suspense>:<div className="forum-empty"><h1>This page is not here</h1><a href="/">Return to the board</a></div>}
     </main>
   </div>
   <footer className="forum-footer"><span>Villa Treny · An ongoing collection of fictional discussions</span><a href="/about" aria-current={route==='/about'?'page':undefined}>About the project</a><span>Recommendations use one anonymous browser cookie.</span></footer>
 </div>;
}
