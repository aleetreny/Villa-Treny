import { env } from 'cloudflare:workers';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DebateForum } from '../src/debate/forum';
import { debateHttp } from '../src/debate/http';
import { nextDailyTask } from '../src/debate/daily';
import { runGemini } from '../src/providers/gemini';
import { completedDay, completedConversation, payloadFor, successful } from './fixtures/daily';
import { applyLabResult, newMysteryRun, newVerdictRun } from '../src/lab/experiments';
import { CHARACTER_IDS } from '../../../src/lib/debate/characters';
vi.mock('../src/providers/gemini', async original => ({...await original<typeof import('../src/providers/gemini')>(),runGemini:vi.fn()}));
beforeEach(()=>vi.clearAllMocks());
afterEach(()=>vi.restoreAllMocks());
const stub=()=>env.DEBATE_FORUM.getByName('test-'+crypto.randomUUID());
const seed=async(s:DurableObjectStub<DebateForum>,day=completedDay())=>runInDurableObject(s,(_i,ctx)=>{ctx.storage.sql.exec('INSERT INTO debate_days(id,body) VALUES(?,?)',day.id,JSON.stringify(day));});
// Date.now is mocked inside the Worker, but workerd dispatches native alarms
// using wall time. Keep test alarms in the future and consume them explicitly.
const futureEditionTime=()=>{const date=new Date();date.setUTCDate(date.getUTCDate()+1);date.setUTCHours(9,0,0,0);return +date;};
describe('durable daily forum',()=>{
 it('keeps reads inert and default scheduling disabled',async()=>{const s=stub();expect((await s.getArchive()).schedule.enabled).toBe(false);expect(await s.getEdition('2026-09-09')).toBeNull();await runInDurableObject(s,async(_i,ctx)=>expect(await ctx.storage.getAlarm()).toBeNull());expect(runGemini).not.toHaveBeenCalled();});
 it('stores idempotent recommendations across requests and rejects unfinished editions',async()=>{const s=stub();await seed(s);expect(await s.vote('2026-09-09','reader',true,'net')).toEqual({recommended:true,recommendations:1});expect(await s.vote('2026-09-09','reader',true,'net')).toEqual({recommended:true,recommendations:1});expect(await s.getVote('2026-09-09','reader')).toEqual({recommended:true,recommendations:1});expect(await s.vote('2026-09-09','other',true,'net')).toEqual({recommended:true,recommendations:2});expect(await s.vote('2026-09-09','reader',false,'net')).toEqual({recommended:false,recommendations:1});expect((await s.getEdition('2026-09-09'))?.recommendations).toBe(1);expect(await s.vote('2099-01-01','reader',true,'net')).toEqual({error:'not_ready'});});
 it('pages permanent history without repeating or dropping editions',async()=>{const s=stub();for(let i=1;i<=23;i++)await seed(s,completedDay('2026-08-'+String(i).padStart(2,'0')));const first=await s.getArchive();expect(first.entries).toHaveLength(20);const last=await s.getArchive(first.nextCursor!);expect(last.entries).toHaveLength(3);expect(last.nextCursor).toBeNull();expect(new Set([...first.entries,...last.entries].map(d=>d.id)).size).toBe(23);});
 it('reserves calls before dispatch and completes an edition without visitor triggers',async()=>{
   const s=stub(),start=futureEditionTime(),date=new Date(start).toISOString().slice(0,10);let now=start;vi.spyOn(Date,'now').mockImplementation(()=>now);
   await s.configure({enabled:true,model:'gemini-3.5-flash-lite'});
   for(let i=0;i<12;i++){
     const exported=await s.exportEdition(date);const day=exported.day!;const task=nextDailyTask(day,[])!;
     now+=61_000;await runInDurableObject(s,(_instance,ctx)=>{vi.mocked(runGemini).mockImplementationOnce(async()=>{expect(ctx.storage.sql.exec('SELECT COUNT(*) AS count FROM debate_attempts').one().count).toBe(i+1);return successful(payloadFor(day,task));});});
     expect(await runDurableObjectAlarm(s)).toBe(true);
   }
   expect((await s.getEdition(date))?.status).toBe('complete');expect((await s.getEdition(date))?.posts).toHaveLength(9);
   expect(await runDurableObjectAlarm(s)).toBe(true);expect((await s.exportEdition(date)).attempts).toHaveLength(12);expect((await s.diagnostics()).nextAlarmAt).toBe(start+86_400_000);
 });
 it('accepts recommendations only after the new conversation is complete',async()=>{
   const s=stub(),day=completedConversation();await seed(s,{...day,status:'summarizing',phase:'summary',summary:null});
   expect(await s.vote(day.id,'reader',true,'net')).toEqual({error:'not_ready'});
   await runInDurableObject(s,(_i,ctx)=>{ctx.storage.sql.exec('UPDATE debate_days SET body=? WHERE id=?',JSON.stringify(day),day.id);});
   expect(await s.vote(day.id,'reader',true,'net')).toEqual({recommended:true,recommendations:1});
   expect(runGemini).not.toHaveBeenCalled();
 });
 it('charges uncertain outcomes, recovers saved responses, and blocks exhausted quota',async()=>{
   const s=stub(),now=futureEditionTime(),date=new Date(now).toISOString().slice(0,10),draftId=date+'-draft-1';vi.spyOn(Date,'now').mockReturnValue(now);await s.configure({enabled:true,model:'gemini-3.8-flash'});
   await s.accountExternal([{date,model:'gemini-3.8-flash',count:20}]);expect(await runDurableObjectAlarm(s)).toBe(true);
   expect((await s.exportEdition(date)).attempts).toHaveLength(0);expect((await s.getEdition(date))?.status).toBe('delayed');
   const t=stub();await t.configure({enabled:true,model:'gemini-3.5-flash-lite'});
   await runInDurableObject(t,(_instance,ctx)=>{ctx.storage.sql.exec("INSERT INTO debate_attempts(id,day,task,model,quota_day,started,deadline,state,result) VALUES('crashed',?,?,'gemini-3.5-flash-lite',?,?,?, 'pending',NULL)",date,draftId,date,now-200000,now-1);});
   expect(await runDurableObjectAlarm(t)).toBe(true);const recovered=await t.exportEdition(date);expect(recovered.day?.attempts[draftId]).toBe(1);expect(recovered.attempts).toHaveLength(1);
   const draftTask=nextDailyTask(recovered.day!,[])!;const response=successful(payloadFor(recovered.day!,draftTask));
   await runInDurableObject(t,(_instance,ctx)=>{ctx.storage.sql.exec("INSERT INTO debate_attempts(id,day,task,model,quota_day,started,deadline,state,result) VALUES('saved',?,?,'gemini-3.5-flash-lite',?,?,?, 'result',?)",date,draftId,date,now-1000,now+200000,JSON.stringify(response));});
   expect(await runDurableObjectAlarm(t)).toBe(true);expect((await t.exportEdition(date)).day?.phase).toBe('edit');
 });
 it('imports acceptance once, accounts external quota monotonically and refuses changed history',async()=>{
   const s=stub(),day=completedDay();
   await runInDurableObject(s,instance=>expect(()=>instance.adopt(day,[])).toThrow('acceptance_usage_required'));
   const usage=[{model:day.model,date:day.id,count:15}];
   expect((await s.adopt(day,usage))?.posts).toHaveLength(12);
   await s.vote(day.id,'reader',true,'net');
   expect((await s.adopt(day,usage))?.recommendations).toBe(1);
   await s.accountExternal([{...usage[0]!,count:5}]);
   expect((await s.diagnostics()).external).toEqual([{model:day.model,date:day.id,count:15}]);
   await runInDurableObject(s,instance=>expect(()=>instance.adopt({...day,updatedAt:day.updatedAt+1},usage)).toThrow('edition_already_exists'));
   expect((await s.getArchive()).entries).toHaveLength(1);expect(runGemini).not.toHaveBeenCalled();
 });
 it('filters all history and paginates recommendation ties with literal search characters',async()=>{
   const s=stub();for(let i=1;i<=23;i++){const day=completedDay('2026-08-'+String(i).padStart(2,'0'));day.domain=i===1?'space':'bodies';if(i===1)day.case!.title='A promise of 100%';await seed(s,day);}
   await s.vote('2026-08-01','reader',true,'net');
   const first=await s.getArchive({sort:'recommended'});expect(first.entries[0]?.id).toBe('2026-08-01');
   const second=await s.getArchive({sort:'recommended',before:first.nextCursor,score:first.nextScore});
   expect(new Set([...first.entries,...second.entries].map(d=>d.id)).size).toBe(23);
   expect((await s.getArchive({q:'100%'})).entries.map(d=>d.id)).toEqual(['2026-08-01']);
   expect((await s.getArchive({q:'_'})).entries).toHaveLength(0);
   expect((await s.getArchive({domain:'space'})).entries.map(d=>d.id)).toEqual(['2026-08-01']);
 });
 it('holds an unfinished older protocol on upgrade without issuing a request',async()=>{
   const s=stub(),now=futureEditionTime(),date=new Date(now).toISOString().slice(0,10);vi.spyOn(Date,'now').mockReturnValue(now);await s.configure({enabled:true,model:'gemini-3.5-flash-lite'});
   await runInDurableObject(s,(_instance,ctx)=>{ctx.storage.sql.exec("UPDATE debate_days SET body=json_set(body,'$.protocol','villa-debate-v1','$.phase','edit','$.draft',NULL)");});
   expect(await runDurableObjectAlarm(s)).toBe(true);expect((await s.exportEdition(date)).day?.heldReason).toBe('protocol_changed');expect(runGemini).not.toHaveBeenCalled();
 });
 it('serves signed cookie votes and rejects cross-site or forged writes',async()=>{
   const s=env.DEBATE_FORUM.getByName('villa-treny-daily-v1');await seed(s);
   const testEnv={...env,ADMIN_TOKEN:'test-debate-admin-secret'};
   const get=await debateHttp(new Request('https://forum.test/v1/debates/2026-09-09/recommendation'),testEnv);expect(get?.status).toBe(200);
   const cookie=get!.headers.get('set-cookie')!.split(';')[0]!;expect(get!.headers.get('set-cookie')).toContain('HttpOnly');
   const make=(origin:string,cookieValue=cookie)=>new Request('https://forum.test/v1/debates/2026-09-09/recommendation',{method:'PUT',headers:{origin,cookie:cookieValue,'content-type':'application/json'},body:JSON.stringify({recommended:true})});
   expect((await debateHttp(make('https://evil.test'),testEnv))?.status).toBe(403);
   expect((await debateHttp(make('https://forum.test',cookie+'a'),testEnv))?.status).toBe(409);
   expect((await debateHttp(make('https://forum.test'),testEnv))?.status).toBe(200);
   expect(await s.getEdition('2026-09-09')).toMatchObject({recommendations:1});
 });
 it('records anonymous human jury votes, mystery guesses and AI verdict agreement', async () => {
   const s = stub();
   const day = completedConversation('2026-10-20');
   await seed(s, { ...day, status: 'summarizing', phase: 'summary', summary: null });
   expect(await s.setJuryVote(day.id, 'r1', 'A', 'net')).toEqual({ error: 'not_ready' });
   expect(await s.getJuryVote('2099-01-01', 'r1')).toBeNull();

   await runInDurableObject(s, (_i, ctx) => {
     ctx.storage.sql.exec('UPDATE debate_days SET body=? WHERE id=?', JSON.stringify(day), day.id);
   });
   expect(await s.setJuryVote(day.id, 'r1', 'A', 'net')).toEqual({ myPick: 'A', counts: { A: 1, B: 0, C: 0, D: 0, E: 0, F: 0 }, total: 1 });
   // Idempotent repeat does not double count.
   expect(await s.setJuryVote(day.id, 'r1', 'A', 'net')).toEqual({ myPick: 'A', counts: { A: 1, B: 0, C: 0, D: 0, E: 0, F: 0 }, total: 1 });
   expect(await s.setJuryVote(day.id, 'r2', 'B', 'net')).toEqual({ myPick: 'B', counts: { A: 1, B: 1, C: 0, D: 0, E: 0, F: 0 }, total: 2 });
   expect(await s.setJuryVote(day.id, 'r2', null, 'net')).toEqual({ myPick: null, counts: { A: 1, B: 0, C: 0, D: 0, E: 0, F: 0 }, total: 1 });
   expect(await s.setJuryVote(day.id, 'r2', 'B', 'net')).toEqual({ myPick: 'B', counts: { A: 1, B: 1, C: 0, D: 0, E: 0, F: 0 }, total: 2 });

   // Seed a completed primary AI verdict where A is the clear winner.
   const now = Date.parse(day.id + 'T11:00:00Z');
   let verdictRun = newVerdictRun({ id: day.id, protocol: day.protocol, case: day.case!, posts: day.posts }, 'gemini-3.5-flash-lite', now);
   for (const voter of CHARACTER_IDS) {
     const others = CHARACTER_IDS.filter(id => id !== voter);
     const ranking = voter === 'A' ? others : ['A', ...others.filter(id => id !== 'A')];
     verdictRun = applyLabResult(verdictRun, voter, `v#${voter}`, now, 'sha256:x', successful({ ranking, reason: 'Clear argument on the main constraint.' }), now + 10);
   }
   expect(verdictRun.status).toBe('complete');

   // Also seed a mystery run and record one correct and one wrong human guess.
   const mysteryRun = newMysteryRun(day.id, 'gemini-3.5-flash-lite', now);
   const culprit = (mysteryRun.input as { culprit: (typeof CHARACTER_IDS)[number] }).culprit;
   const wrong = CHARACTER_IDS.find(id => id !== culprit)!;
   await runInDurableObject(s, (_i, ctx) => {
     ctx.storage.sql.exec('INSERT INTO lab_runs(id,experiment,date,body) VALUES(?,?,?,?)', verdictRun.id, verdictRun.experiment, verdictRun.date, JSON.stringify(verdictRun));
     ctx.storage.sql.exec('INSERT INTO lab_runs(id,experiment,date,body) VALUES(?,?,?,?)', mysteryRun.id, mysteryRun.experiment, mysteryRun.date, JSON.stringify(mysteryRun));
   });
   expect(await s.setMysteryGuess(day.id, 'r1', culprit, 'net')).toMatchObject({ myGuess: culprit, solved: 1, total: 1 });
   expect(await s.setMysteryGuess(day.id, 'r2', wrong, 'net')).toMatchObject({ myGuess: wrong, solved: 1, total: 2 });

   expect(await s.getHumanSummary()).toEqual({
     juryVotes: 2,
     juryDebates: 1,
     agreedWithAi: 1,
     comparedWithAi: 2,
     picks: { A: 1, B: 1, C: 0, D: 0, E: 0, F: 0 },
     mysterySolved: 1,
     mysteryTotal: 2,
   });

   // Verify signed-cookie HTTP integration on /v1/debates/:id/jury-vote too.
   const shared = env.DEBATE_FORUM.getByName('villa-treny-daily-v1');
   await seed(shared, day);
   const testEnv = { ...env, ADMIN_TOKEN: 'test-debate-admin-secret' };
   const getJury = await debateHttp(new Request(`https://forum.test/v1/debates/${day.id}/jury-vote`), testEnv);
   expect(getJury?.status).toBe(200);
   const cookie = getJury!.headers.get('set-cookie')!.split(';')[0]!;
   const putJury = await debateHttp(new Request(`https://forum.test/v1/debates/${day.id}/jury-vote`, {
     method: 'PUT',
     headers: { origin: 'https://forum.test', cookie, 'content-type': 'application/json' },
     body: JSON.stringify({ pick: 'C' }),
   }), testEnv);
   expect(putJury?.status).toBe(200);
   expect(await putJury!.json()).toEqual({ myPick: 'C', counts: { A: 0, B: 0, C: 1, D: 0, E: 0, F: 0 }, total: 1 });
   expect(runGemini).not.toHaveBeenCalled();
 });
});
