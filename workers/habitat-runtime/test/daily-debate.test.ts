import { describe, expect, it } from 'vitest';
import { applyDailyResult, dailyRecordSchema, newDebate as newCurrentDebate, nextDailyTask, publicDay, replyTarget, turnOrder, verifyCompletedDay, conversationOrder } from '../src/debate/daily';
import { conversationPrompt, dailyBrief, draftPrompt, editPrompt, highlightsPrompt, recentNames, rotatedSeeds } from '../src/debate/daily-prompts';
import { CASE_SEEDS } from '../src/debate/daily-seeds';
import { debateHttp } from '../src/debate/http';
import { nextQuotaDay, quotaDate, unknownResult } from '../src/debate/budget';
import { completedDay, completedConversation, sampleCase, payloadFor, successful, editorialOptions, openingParagraphs, replyParagraphs } from './fixtures/daily';
import { CHARACTER_IDS, type CharacterId } from '../../../src/lib/debate/characters';
import { DAILY_DOMAINS, caseIssues, conversationCraftIssues, isRepeatedCase, publicDebateSchema, type DailyCase, type HumanJuryVote } from '../../../src/lib/debate/contracts';
const newDebate = (...args: Parameters<typeof newCurrentDebate>) => ({ ...newCurrentDebate(...args), protocol: 'villa-debate-v5' });

describe('continuous conversation protocol', () => {
  it('uses twelve calls for nine connected turns, with all six residents and exact earlier references', () => {
    let day = newCurrentDebate('2026-09-20', 'gemini-3.5-flash-lite', 0), calls = 0;
    while (nextDailyTask(day, [])) {
      const task = nextDailyTask(day, [])!;
      if (task.kind === 'turn') {
        const input = JSON.parse(task.prompt.user);
        expect(input.conversation.map((p: {body: string}) => p.body)).toEqual(day.posts.map(p => p.body));
      }
      const next = applyDailyResult(day, task, successful(payloadFor(day, task)), [], ++calls * 1000);
      expect(next.issues).toEqual([]); day = next.day;
    }
    expect(calls).toBe(12); expect(day.posts).toHaveLength(9); expect(day.status).toBe('complete');
    expect(day.posts.map(p => p.author)).toEqual(conversationOrder(day.date));
    expect(new Set(day.posts.map(p => p.author)).size).toBe(6);
    expect(day.posts.every(p => p.quote === null && !p.body.includes('\n'))).toBe(true);
    expect(day.posts[1]!.replyTo).toBe(day.posts[0]!.id);
    expect(day.posts[0]).not.toHaveProperty('newPoint');
    expect(day.posts[0]).not.toHaveProperty('theirPoint');
    expect(verifyCompletedDay(day)).toEqual(day);
  });
  it('retries only a bad reference and preserves accepted contributions on replay', () => {
    const full = completedConversation();
    const day = { ...full, posts: full.posts.slice(0, 2), summary: null, phase: 'conversation' as const, status: 'replies' as const, attempts: {} };
    const task = nextDailyTask(day, [])!;
    const bad = applyDailyResult(day, task, successful({ ...payloadFor(day, task) as object, replyToIndex: 1 }), [], 1);
    expect(bad.issues).toEqual(['conversation_reference']);
    expect(bad.day.posts).toEqual(day.posts);
    expect(nextDailyTask(bad.day, [])!.prompt.user).toContain('someone else');
    const accepted = applyDailyResult(bad.day, task, successful(payloadFor(day, task)), [], 2);
    expect(accepted.day.posts).toHaveLength(3);
    expect(applyDailyResult(accepted.day, task, successful(payloadFor(day, task)), [], 3).day).toBe(accepted.day);
  });
  it('rejects dense paragraphs, fabricated fact IDs and corrupt imports', () => {
    const full = completedConversation();
    const day = { ...full, posts: [], summary: null, phase: 'conversation' as const, status: 'replies' as const, attempts: {} };
    const task = nextDailyTask(day, [])!, payload = payloadFor(day, task) as object;
    expect(applyDailyResult(day, task, successful({ ...payload, body: 'A b c. '.repeat(18).trim() }), [], 1).issues).toContain('conversation_length');
    expect(applyDailyResult(day, task, successful({ ...payload, factsUsed: [5] }), [], 1).issues).toContain('invalid_fact_reference');
    const broken = structuredClone(full); broken.posts[2]!.replyTo = broken.posts[8]!.id;
    expect(() => verifyCompletedDay(broken)).toThrow('invalid_reply');
    expect(verifyCompletedDay(completedDay()).protocol).toBe('villa-debate-v5');
  });
  it('accepts a short question without padding and rotates the extra speaking turns fairly', () => {
    const full = completedConversation();
    const day = { ...full, posts: full.posts.slice(0, 1), summary: null, phase: 'conversation' as const, status: 'replies' as const, attempts: {} };
    const task = nextDailyTask(day, [])!;
    const short = applyDailyResult(day, task, successful({ ...payloadFor(day, task) as object, body: 'What about singers?' }), [], 1);
    expect(short.issues).toEqual([]);
    expect(short.day.posts[1]!.body).toBe('What about singers?');
    const total = Object.fromEntries(CHARACTER_IDS.map(id => [id, 0]));
    const first = new Set<string>();
    for (let i = 0; i < 6; i++) {
      const order = conversationOrder(new Date(Date.UTC(2026, 8, 20 + i)).toISOString().slice(0, 10));
      expect(new Set(order).size).toBe(6); first.add(order[0]!);
      for (const id of order) total[id]!++;
    }
    expect(first.size).toBe(6); expect(Object.values(total)).toEqual([9, 9, 9, 9, 9, 9]);
  });
  it('selects literal highlights without inventing a recap, attribution or disagreement', () => {
    const full = completedConversation();
    const day = { ...full, summary: null, phase: 'summary' as const, status: 'summarizing' as const, attempts: {} };
    const task = nextDailyTask(day, [])!;
    expect(JSON.parse(task.prompt.user).posts[0]).not.toHaveProperty('position');
    const rejected = applyDailyResult(day, task, successful({ postIndices: [1, 3] }), [], 1);
    expect(rejected.issues).toEqual(['highlight_references']);
    expect(rejected.day.posts).toEqual(day.posts);
    expect(applyDailyResult(day, task, successful({ postIndices: [2, 1] }), [], 1).issues).toEqual(['highlight_references']);
    expect(applyDailyResult(day, task, successful({ postIndices: [1, 10] }), [], 1).issues).toEqual(['highlight_schema']);
    const retry = nextDailyTask(rejected.day, [])!;
    const accepted = applyDailyResult(rejected.day, retry, successful({ postIndices: [1, 2] }), [], 2).day;
    expect(accepted.status).toBe('complete');
    expect(accepted.summary).toEqual(full.summary);
    expect(accepted.summary!.overview).toContain(day.posts[0]!.body);
    expect(accepted.summary!.highlights).toEqual(day.posts.slice(0, 2).map(p => p.id));
    expect(accepted.summary!.disagreements).toEqual([]);
    expect(() => verifyCompletedDay({ ...full, summary: { ...full.summary!, overview: 'An invented conclusion that nobody in the discussion ever actually said.' } })).toThrow('invalid_summary_references');
    const shortDay = { ...day, posts: day.posts.map((p, i) => i ? p : { ...p, body: 'What about singers?' }) };
    const shortTask = nextDailyTask(shortDay, [])!;
    const short = applyDailyResult(shortDay, shortTask, successful({ postIndices: [1, 2] }), [], 3);
    expect(short.issues).toEqual([]);
    expect(short.day.summary!.overview).toContain('“What about singers?”');
  });
});

describe('daily debate protocol', () => {
  it('finishes in 15 calls with six blind openings and one incoming reply per resident', () => {
    let day = newDebate('2026-09-09','gemini-3.5-flash-lite',0); let calls=0;
    while (nextDailyTask(day,[])) {
      const task = nextDailyTask(day,[])!;
      if (task.kind==='opening') expect(task.prompt.user).not.toContain('published timetable');
      if (task.kind==='reply') {
        const input=JSON.parse(task.prompt.user);
        expect(input).not.toHaveProperty('openings');
        expect(input.ownOpening.author).toBe(task.author);
        expect(input.ownOpening.round).toBe(1);
        expect(input.target.body).toBe(day.posts.find(p=>p.id===task.replyTo)!.body);
      }
      const next=applyDailyResult(day,task,successful(payloadFor(day,task)),[],++calls*1000);
      expect(next.issues).toEqual([]); day=next.day;
    }
    expect(calls).toBe(15); expect(day.posts).toHaveLength(12); expect(day.status).toBe('complete');
    expect(new Set(day.posts.filter(p=>p.round===2).map(p=>p.replyTo)).size).toBe(6);
    expect(day.posts.every(p=>p.body.split('\n\n').length===2)).toBe(true);
    expect(day.posts[0]!.body).toBe(openingParagraphs.join('\n\n'));
    expect(day.posts[6]!.body).toBe(replyParagraphs.join('\n\n'));
    expect(day.posts[6]).not.toHaveProperty('engagement');
    expect(verifyCompletedDay(day)).toEqual(day);
    expect(publicDay(day,2)).not.toHaveProperty('attempts');
  });
  it('rotates first speaker and covers every directed peer pair over 30 days', () => {
    const pairs=new Set<string>(), first=new Set<string>();
    for(let i=0;i<30;i++){ const date=new Date(Date.UTC(2026,8,1+i)).toISOString().slice(0,10); const day=completedDay(date); first.add(turnOrder(date)[0]!);
      for(const actor of CHARACTER_IDS){const target=replyTarget(date,actor,day.posts.filter(p=>p.round===1)); expect(target.author).not.toBe(actor);pairs.add(actor+target.author);}}
    expect(first.size).toBe(6);expect(pairs.size).toBe(30);
  });
  it('rejects invented quotations and resumes only the failed turn', () => {
    const full=completedDay();const day={...full,posts:full.posts.slice(0,6),summary:null,phase:'replies' as const,status:'replies' as const,attempts:{}};
    const task=nextDailyTask(day,[])!;
    const bad=applyDailyResult(day,task,successful({...payloadFor(day,task) as object,quoteIndex:16}),[],20_000);
    expect(bad.issues).toContain('exact_target_quote');expect(bad.day.posts).toHaveLength(6);expect(nextDailyTask(bad.day,[])?.id).toBe(task.id);
    const good=applyDailyResult(bad.day,task,successful(payloadFor(day,task)),[],80_000);
    expect(good.day.posts).toHaveLength(7);expect(good.day.attempts[task.id]).toBe(2);
    expect(applyDailyResult(good.day,task,successful(payloadFor(day,task)),[],90_000).day).toBe(good.day);
  });
  it('holds a repeatedly failing turn with exponential backoff for transient errors and does not spin on authentication errors', () => {
    // Content/validation failures hold after 3 attempts with fast 30s * attempt retry.
    let contentDay = newCurrentDebate('2026-09-20', 'gemini-3.5-flash-lite', 0);
    const contentTask = nextDailyTask(contentDay, [])!;
    const contentDelays: number[] = [];
    for (let i = 0; i < 3; i++) {
      const now = (i + 1) * 10_000;
      contentDay = applyDailyResult(contentDay, contentTask, successful({ candidates: [] }), [], now).day;
      if (i < 2) {
        expect(contentDay.status).toBe('delayed');
        contentDelays.push(contentDay.nextAttemptAt! - now);
      }
    }
    expect(contentDelays).toEqual([30_000, 60_000]);
    expect(contentDay.status).toBe('held');
    expect(contentDay.heldReason).toBe('attempt_limit');
    expect(contentDay.nextAttemptAt).toBeNull();
    expect(contentDay.attempts[contentTask.id]).toBe(3);
    expect(nextDailyTask(contentDay, [])).toBeNull();

    // Transient provider/timeout failures retry up to 5 attempts with 3m, 12m, 35m, 90m backoff.
    let transientDay = newCurrentDebate('2026-09-20', 'gemini-3.5-flash-lite', 0);
    const transientTask = nextDailyTask(transientDay, [])!;
    const transientDelays: number[] = [];
    for (let i = 0; i < 5; i++) {
      const now = (i + 1) * 10_000;
      const err = i % 2 === 0 ? { ...unknownResult(transientDay.model), code: 'provider_error' as const } : unknownResult(transientDay.model);
      transientDay = applyDailyResult(transientDay, transientTask, err, [], now).day;
      if (i < 4) {
        expect(transientDay.status).toBe('delayed');
        transientDelays.push(transientDay.nextAttemptAt! - now);
      }
    }
    expect(transientDelays).toEqual([180_000, 720_000, 2_100_000, 5_400_000]);
    expect(transientDay.status).toBe('held');
    expect(transientDay.heldReason).toBe('attempt_limit');
    expect(transientDay.nextAttemptAt).toBeNull();
    expect(transientDay.attempts[transientTask.id]).toBe(5);
    expect(nextDailyTask(transientDay, [])).toBeNull();
    expect(dailyRecordSchema.parse(transientDay).attempts[transientTask.id]).toBe(5);

    // Larger Retry-After headers are respected, while smaller ones do not shorten the backoff.
    const retryBase = newCurrentDebate('2026-09-20', 'gemini-3.5-flash-lite', 0);
    const retryTask = nextDailyTask(retryBase, [])!;
    expect(applyDailyResult(retryBase, retryTask, { ...unknownResult(retryBase.model), code: 'provider_error', retryAfterMs: 300_000 }, [], 1_000).day.nextAttemptAt).toBe(301_000);
    expect(applyDailyResult(retryBase, retryTask, { ...unknownResult(retryBase.model), code: 'provider_error', retryAfterMs: 60_000 }, [], 1_000).day.nextAttemptAt).toBe(181_000);
    expect(applyDailyResult(retryBase, retryTask, { ...unknownResult(retryBase.model), code: 'rate_limited', retryAfterMs: null }, [], 1_000).day.nextAttemptAt).toBe(3_601_000);
    expect(applyDailyResult(retryBase, retryTask, { ...unknownResult(retryBase.model), code: 'rate_limited', retryAfterMs: 10_000 }, [], 1_000).day.nextAttemptAt).toBe(31_000);

    // Fatal authentication errors hold immediately on the first attempt.
    const fresh = newDebate('2026-09-09', 'gemini-3.5-flash-lite', 0);
    const authHeld = applyDailyResult(fresh, nextDailyTask(fresh, [])!, { ...unknownResult(fresh.model), code: 'authentication' }, [], 1).day;
    expect(authHeld.status).toBe('held');
    expect(authHeld.heldReason).toBe('authentication');
    expect(authHeld.nextAttemptAt).toBeNull();
    expect(Object.values(authHeld.attempts)).toEqual([1]);
  });
  it('allows one replacement draft, never publishes an editorial rejection', () => {
    let day=newDebate('2026-09-09','gemini-3.5-flash-lite',0);
    for(let i=0;i<2;i++){let task=nextDailyTask(day,[])!;day=applyDailyResult(day,task,successful({candidates:[sampleCase,sampleCase,sampleCase]}),[],1).day;task=nextDailyTask(day,[])!;day=applyDailyResult(day,task,successful({publish:false,reasons:['The case has a trivial escape.'],decisiveConstraint:sampleCase.facts[0],viableResponses:editorialOptions,case:sampleCase}),[],2).day;}
    expect(day.status).toBe('held');expect(day.case).toBeNull();expect(day.posts).toHaveLength(0);
  });
  it('protects imported history and literal summary references', () => {
    const day=completedDay();day.summary!.disagreements[0]!.posts=['invented','invented2'];expect(()=>verifyCompletedDay(day)).toThrow('invalid_summary_references');
    const invalid=completedDay();invalid.posts[0]!.id='fake';expect(()=>verifyCompletedDay(invalid)).toThrow();
  });
  it('rejects long or malformed posts and gives a bounded retry useful feedback', () => {
    const full=completedDay();
    const day={...full,posts:[],summary:null,phase:'opening' as const,status:'opening' as const,attempts:{}};
    const task=nextDailyTask(day,[])!;
    const tooLong=['This is a point. '.repeat(13).trim(),'This is another point. '.repeat(14).trim()];
    const bad=applyDailyResult(day,task,successful({...payloadFor(day,task) as object,paragraphs:tooLong}),[],20_000);
    expect(bad.issues).toContain('post_length');
    expect(bad.day.posts).toHaveLength(0);
    const retry=nextDailyTask(bad.day,[])!;
    expect(retry.id).toBe(task.id);
    expect(JSON.parse(retry.prompt.user).validationFeedback.join(' ')).toContain('50–105');
    expect(retry.prompt.system.startsWith('Your previous attempt was rejected.')).toBe(true);
    const good=applyDailyResult(bad.day,retry,successful(payloadFor(bad.day,retry)),[],80_000);
    expect(good.day.posts).toHaveLength(1);
    expect(nextDailyTask(good.day,[])!.prompt.user).not.toContain('validationFeedback');
    const malformed=[openingParagraphs[0]!.replace('. ','.\n'),openingParagraphs[1]];
    expect(applyDailyResult(day,task,successful({...payloadFor(day,task) as object,paragraphs:malformed}),[],1).issues).toContain('post_paragraphs');
    const legacyBody={body:openingParagraphs.join(' '),position:'Give both groups a predictable timetable.',factsUsed:[1]};
    expect(applyDailyResult(day,task,successful(legacyBody),[],1).issues).toContain('post_schema');
    expect(nextDailyTask({...day,lastFailure:'network_error,untrusted_provider_text',attempts:{[task.id]:1}},[])!.prompt.user).not.toContain('untrusted_provider_text');
    expect(nextDailyTask({...day,lastFailure:'network_error,untrusted_provider_text',attempts:{[task.id]:1}},[])!.prompt.system).not.toContain('untrusted_provider_text');
  });
  it('applies the shorter reply limit without weakening fact and quotation checks', () => {
    const full=completedDay();
    const day={...full,posts:full.posts.slice(0,6),summary:null,phase:'replies' as const,status:'replies' as const,attempts:{}};
    const task=nextDailyTask(day,[])!;
    expect(applyDailyResult(day,task,successful({...payloadFor(day,task) as object,engagement:'invent_a_disagreement'}),[],1).issues).toEqual(['post_schema']);
    const tooLong=['These are all plain words. '.repeat(8).trim(),'These are all plain words. '.repeat(8).trim()];
    expect(applyDailyResult(day,task,successful({...payloadFor(day,task) as object,paragraphs:tooLong}),[],1).issues).toEqual(['post_length']);
    expect(applyDailyResult(day,task,successful({...payloadFor(day,task) as object,factsUsed:[5]}),[],1).issues).toContain('invalid_fact_reference');
    const brief=['You are right to keep a little quiet time every day.', 'I would rotate the hours so everyone can enjoy that time.'];
    expect(applyDailyResult(day,task,successful({...payloadFor(day,task) as object,paragraphs:brief}),[],1).issues).toEqual([]);
    const invalid=completedDay();invalid.posts[6]!.body=tooLong.join('\n\n');
    expect(()=>verifyCompletedDay(invalid)).toThrow('invalid_post');
  });
  it('requires the editor to put the decisive constraint in the reader-visible case', () => {
    const fresh=newDebate('2026-09-09','gemini-3.5-flash-lite',0);
    const draft=nextDailyTask(fresh,[])!;
    const day=applyDailyResult(fresh,draft,successful(payloadFor(fresh,draft)),[],1).day;
    const task=nextDailyTask(day,[])!;
    const bad=applyDailyResult(day,task,successful({...payloadFor(day,task) as object,decisiveConstraint:'An invented deadline leaves them only one day.'}),[],2);
    expect(bad.issues).toEqual(['constraint_must_quote_context']);expect(bad.day.case).toBeNull();
    expect(caseIssues({...sampleCase,question:'How should the director balance access against preservation?'},[])).toContain('stock_balance_template');
    expect(caseIssues({...sampleCase,question:'What should the director do with the proposed offer?'},[])).toEqual([]);
  });
  it('lets the editor repair draft questions but never publishes an invalid final case', () => {
    const day=newDebate('2026-09-09','gemini-3.5-flash-lite',0);
    const candidate={...sampleCase,question:'Should residents use a fixed timetable to share the garden?'};
    const drafted=applyDailyResult(day,nextDailyTask(day,[])!,successful({candidates:[candidate,candidate,candidate]}),[],1);
    expect(drafted.accepted).toBe(true);expect(drafted.day.case).toBeNull();
    const task=nextDailyTask(drafted.day,[])!;
    const bad=applyDailyResult(drafted.day,task,successful({...payloadFor(drafted.day,task) as object,case:candidate}),[],2);
    expect(bad.issues).toEqual(['closed_question']);expect(bad.day.case).toBeNull();
    expect(JSON.parse(nextDailyTask(bad.day,[])!.prompt.user).validationFeedback.join(' ')).toContain('What should');
    const repaired=applyDailyResult(bad.day,nextDailyTask(bad.day,[])!,successful(payloadFor(bad.day,task)),[],3);
    expect(repaired.day.case).toEqual(sampleCase);expect(repaired.day.posts).toHaveLength(0);
    const rejected=applyDailyResult(drafted.day,task,successful({...payloadFor(drafted.day,task) as object,publish:false,case:candidate,reasons:['The draft forces a false choice.']}),[],4);
    expect(rejected.accepted).toBe(true);expect(rejected.day.phase).toBe('draft');
    expect(rejected.day.draftNumber).toBe(2);expect(rejected.day.case).toBeNull();
  });
  it('allows an honest summary with no disagreement and still rejects invented references', () => {
    const full=completedDay();const day={...full,summary:null,phase:'summary' as const,status:'summarizing' as const,attempts:{}};
    const task=nextDailyTask(day,[])!;
    const summary={...payloadFor(day,task) as object,disagreements:[]};
    const result=applyDailyResult(day,task,successful(summary),[],1);
    expect(result.issues).toEqual([]);expect(verifyCompletedDay(result.day).summary!.disagreements).toEqual([]);
    const invalid={...summary,disagreements:[{text:'A disagreement that cites posts which were never published.',posts:['fake1','fake2']}]};
    expect(applyDailyResult(day,task,successful(invalid),[],1).issues).toEqual(['summary_references']);
  });
  it('keeps the public archive compatible with longer, single-paragraph v3 editions', () => {
    const old=publicDay(completedDay(),0);old.protocol='villa-debate-v3';old.personaVersion=4;
    old.characters=old.characters.map(person=>({...person,version:4}));
    old.case!.context=sampleCase.context+' '+sampleCase.context;
    old.posts=old.posts.map(post=>({...post,body:openingParagraphs.join(' ')+' '+openingParagraphs.join(' ')}));
    old.summary!.overview='Earlier summaries could be longer. '.repeat(14);
    expect(publicDebateSchema.parse(old)).toEqual(old);
  });
  it('bounds new drafts without making earlier stored drafts unreadable', () => {
    const longCase={...sampleCase,context:sampleCase.context+' '+sampleCase.context};
    expect(longCase.context.length).toBeGreaterThan(800);
    expect(longCase.context.length).toBeLessThanOrEqual(1600);
    const draft={candidates:[longCase,longCase,longCase]};
    const fresh=newDebate('2026-09-20','gemini-3.5-flash-lite',0);
    expect(applyDailyResult(fresh,nextDailyTask(fresh,[])!,successful(draft),[],1).issues).toEqual(['candidate_schema']);
    const previous={...fresh,protocol:'villa-debate-v4',draft};
    expect(dailyRecordSchema.parse(previous).draft).toEqual(draft);
  });
  it('uses the Pacific quota reset through daylight saving transitions', () => {
    for(const date of ['2026-03-08T07:59:59Z','2026-11-01T06:59:59Z','2026-09-09T19:00:00Z']){ const now=Date.parse(date),next=nextQuotaDay(now);expect(quotaDate(next)).not.toBe(quotaDate(now));expect(quotaDate(next-1)).toBe(quotaDate(now));}
  });
  it('catches near-duplicate cases by token overlap while allowing distinct premises', () => {
    const folkBallad: DailyCase = {
      ...sampleCase,
      title: 'The Festival Folk Ballad Translation',
      question: 'What should Clara do about translating her family song for the festival?',
    };
    const dialectSong: DailyCase = {
      ...sampleCase,
      title: 'The Dialect Song Translation',
      question: 'What should Mateo do about performing the family song in translation for the festival?',
    };
    expect(isRepeatedCase(dialectSong, folkBallad)).toBe(true);
    expect(caseIssues(dialectSong, [folkBallad])).toContain('repeated_case');

    const rescueCat: DailyCase = {
      ...sampleCase,
      title: 'The Free-Roaming Rescue Cat',
      question: 'What should Priya do about letting her rescue cat roam outside?',
    };
    const catDilemma: DailyCase = {
      ...sampleCase,
      title: 'The Free-Roaming Cat Dilemma',
      question: 'How should Jonas respond when neighbours ask him to keep his pet indoors?',
    };
    expect(isRepeatedCase(catDilemma, rescueCat)).toBe(true);
    expect(caseIssues(catDilemma, [rescueCat])).toContain('repeated_case');

    const distinct: DailyCase = {
      ...sampleCase,
      title: 'The Lunar Telescope Budget',
      question: 'What should Tariq propose for the lunar council budget?',
    };
    expect(isRepeatedCase(distinct, folkBallad)).toBe(false);
    expect(isRepeatedCase(distinct, rescueCat)).toBe(false);
    expect(caseIssues(distinct, [folkBallad, rescueCat])).not.toContain('repeated_case');
  });
  it('provides at least 7 distinct seeds per domain and rotates seeds with avoidNames and prompt guardrails', () => {
    for (const domain of DAILY_DOMAINS) {
      const seeds = CASE_SEEDS[domain];
      expect(seeds.length, domain).toBeGreaterThanOrEqual(7);
      expect(new Set(seeds).size, domain).toBe(seeds.length);
      const first = rotatedSeeds(domain, '2026-09-20');
      const nextCycle = rotatedSeeds(domain, '2026-10-02');
      expect(first).toHaveLength(2);
      expect(first[0]).not.toBe(first[1]);
      expect(seeds).toContain(first[0]);
      expect(seeds).toContain(first[1]);
      expect(nextCycle.some(seed => first.includes(seed))).toBe(false);
    }

    const namedCases: DailyCase[] = [
      { ...sampleCase, title: 'Case One', context: 'Clara wants to keep the print shop open on Monday. Her friend Tariq disagrees about Earth shipping.', question: 'What should Clara tell Tariq?' },
      { ...sampleCase, title: 'Case Two', context: 'Elena runs a bakery with Sam. Her sister Maya wants to change the menu.', question: 'What should Elena decide with Sam and Maya?' },
      { ...sampleCase, title: 'Case Three', context: 'Leo asked Nadia to lend him the boat on Sunday.', question: 'How should Nadia answer Leo?' },
    ];
    const history: DailyCase[] = [...Array.from({ length: 37 }, (_, i) => ({ ...sampleCase, title: `Archive Case ${i + 1}` })), ...namedCases];
    const names = recentNames(history);
    for (const expected of ['Clara', 'Maya', 'Leo', 'Sam', 'Elena', 'Tariq', 'Nadia']) expect(names).toContain(expected);
    for (const nonName of ['Earth', 'Monday', 'Sunday', 'Sound', 'Nobody', 'What']) expect(names).not.toContain(nonName);

    const date = '2026-09-20';
    const domain = dailyBrief(date).domain;
    const draft = draftPrompt(date, 'gemini-3.5-flash-lite', history, []);
    const draftUser = JSON.parse(draft.user) as { optionalInspiration: string[]; avoidNames: string[]; avoidRecent: Array<{ title: string; tension: string; question: string; context?: string }> };
    expect(draftUser.optionalInspiration).toEqual(rotatedSeeds(domain, date));
    expect(draftUser.avoidNames).toEqual(names);
    expect(draftUser.avoidRecent).toHaveLength(36);
    expect(draftUser.avoidRecent[0]).not.toHaveProperty('context');
    expect(draftUser.avoidRecent.at(-1)?.title).toBe('Case Three');

    const edit = editPrompt({ candidates: [sampleCase, sampleCase, sampleCase] }, 'gemini-3.5-flash-lite', history, date);
    const editUser = JSON.parse(edit.user) as { optionalInspiration: string[]; avoidNames: string[]; recent: Array<{ title: string; tension: string; question: string }> };
    expect(editUser.optionalInspiration).toEqual(rotatedSeeds(domain, date));
    expect(editUser.avoidNames).toEqual(names);
    expect(editUser.recent).toHaveLength(24);

    const turn = conversationPrompt(sampleCase, 'D', 'gemini-3.5-flash-lite', []);
    expect(turn.system).toContain("Never reuse stock catchphrases verbatim from your voice note (such as 'once the excitement fades' or 'let's talk it out').");
    const hl = highlightsPrompt(sampleCase, 'gemini-3.5-flash-lite', completedConversation().posts);
    expect(hl.system).toContain('Avoid defaulting to turns 1 and 2 unless they truly contain the sharpest shift in the discussion');
  });
  it('handles anonymous jury-vote HTTP routes with signed reader cookies and updated recommendation copy', async () => {
    const emptyCounts = Object.fromEntries(CHARACTER_IDS.map(id => [id, 0])) as Record<CharacterId, number>;
    let voteStatus: 'ok' | 'not_ready' | 'rate_limited' = 'ok';
    let currentPick: CharacterId | null = null;
    const mockStub = {
      async getJuryVote(id: string): Promise<HumanJuryVote | null> {
        if (id === '2026-01-01') return null;
        return { myPick: currentPick, counts: { ...emptyCounts, ...(currentPick ? { [currentPick]: 1 } : {}) }, total: currentPick ? 1 : 0 };
      },
      async setJuryVote(_id: string, _reader: string, pick: CharacterId | null): Promise<HumanJuryVote | { error: string }> {
        if (voteStatus !== 'ok') return { error: voteStatus };
        currentPick = pick;
        return { myPick: currentPick, counts: { ...emptyCounts, ...(currentPick ? { [currentPick]: 1 } : {}) }, total: currentPick ? 1 : 0 };
      },
      async vote() { return { error: 'not_ready' }; },
    };
    const mockEnv = { ADMIN_TOKEN: 'test-jury-secret', DEBATE_FORUM: { getByName: () => mockStub } } as unknown as Env;

    expect((await debateHttp(new Request('https://forum.test/v1/debates/2026-01-01/jury-vote'), mockEnv))?.status).toBe(404);
    const get = await debateHttp(new Request('https://forum.test/v1/debates/2026-09-20/jury-vote'), mockEnv);
    expect(get?.status).toBe(200);
    expect(get?.headers.get('cache-control')).toBe('private, no-store');
    const cookie = get!.headers.get('set-cookie')!.split(';')[0]!;
    expect(get!.headers.get('set-cookie')).toContain('__Host-villa-reader=');
    expect(get!.headers.get('set-cookie')).toContain('HttpOnly');

    const put = (path: string, body: unknown, origin = 'https://forum.test', cookieValue = cookie) =>
      debateHttp(new Request('https://forum.test' + path, { method: 'PUT', headers: { origin, cookie: cookieValue, 'content-type': 'application/json' }, body: JSON.stringify(body) }), mockEnv);
    expect((await put('/v1/debates/2026-09-20/jury-vote', { pick: 'B' }, 'https://evil.test'))?.status).toBe(403);
    expect((await put('/v1/debates/2026-09-20/jury-vote', { pick: 'B' }, 'https://forum.test', cookie + 'a'))?.status).toBe(409);
    expect((await put('/v1/debates/2026-09-20/jury-vote', { pick: 'Z' }))?.status).toBe(400);

    const accepted = await put('/v1/debates/2026-09-20/jury-vote', { pick: 'B' });
    expect(accepted?.status).toBe(200);
    expect(accepted?.headers.get('cache-control')).toBe('private, no-store');
    expect(await accepted!.json()).toMatchObject({ myPick: 'B', total: 1 });

    const retracted = await put('/v1/debates/2026-09-20/jury-vote', { pick: null });
    expect(retracted?.status).toBe(200);
    expect(await retracted!.json()).toMatchObject({ myPick: null, total: 0 });

    voteStatus = 'not_ready';
    expect((await put('/v1/debates/2026-09-20/jury-vote', { pick: 'A' }))?.status).toBe(409);
    voteStatus = 'rate_limited';
    expect((await put('/v1/debates/2026-09-20/jury-vote', { pick: 'A' }))?.status).toBe(429);

    const recNotReady = await put('/v1/debates/2026-09-20/recommendation', { recommended: true });
    expect(recNotReady?.status).toBe(409);
    expect(await recNotReady!.json()).toMatchObject({ error: { code: 'not_ready', message: 'Recommendations open once the debate is complete.' } });
  });
  it('flags robotic named openers, stock clichés and adjacent/self echoes without blocking crisp turns', () => {
    const prior = [
      { author: 'A' as const, body: 'Waiting for a repair verdict wastes days Fiona needs for her portrait commissions.' },
      { author: 'B' as const, body: 'Dragging out a repair verdict wastes days Fiona needs for her portrait commissions.' },
    ];
    expect(conversationCraftIssues('Dima wants to protect the club album, but honesty matters more.', [], 'E')).toEqual(['conversation_opener_template']);
    expect(conversationCraftIssues('Focusing on the glass sounds neat, but who maintains it when the excitement fades?', [], 'D')).toEqual(['conversation_cliche']);
    expect(conversationCraftIssues('Waiting on a repair verdict wastes days Fiona needs for her portrait commissions.', prior.slice(0, 1), 'C')).toEqual(['conversation_echo']);
    expect(conversationCraftIssues('Waiting for a repair verdict wastes days Fiona needs for her portrait commissions.', prior, 'A')).toEqual(['conversation_echo']);
    expect(conversationCraftIssues('An hour at the repair shop is courtesy, not a cover-up.', prior, 'F')).toEqual([]);
    expect(conversationCraftIssues('What about singers?', prior, 'C')).toEqual([]);

    const full = completedConversation();
    const day = { ...full, posts: full.posts.slice(0, 1), summary: null, phase: 'conversation' as const, status: 'replies' as const, attempts: {} };
    const task = nextDailyTask(day, [])!;
    const rejected = applyDailyResult(day, task, successful({ ...payloadFor(day, task) as object, body: 'Ama wants to open the garden early, but that misses the point.' }), [], 10_000);
    expect(rejected.accepted).toBe(false);
    expect(rejected.issues).toContain('conversation_opener_template');
    expect(nextDailyTask(rejected.day, [])!.prompt.system).toContain('Do not begin with a neighbour’s name');
  });
});
