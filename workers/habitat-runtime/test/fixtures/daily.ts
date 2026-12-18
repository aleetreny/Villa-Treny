import { applyDailyResult, newDebate, nextDailyTask, type DailyRecord, type DailyTask } from '../../src/debate/daily';
import type { GeminiResult } from '../../src/providers/gemini';
import { character } from '../../../../src/lib/debate/characters';
export const sampleCase = {
  title: 'The last quiet hour',
  context: 'A lunar settlement has one shared garden, used by people who work different shifts. The garden is the only place with living plants. Some residents meet there to sing after their shifts, while others use the same hour to sit quietly. Both groups have asked the elected council for reliable access. Sound carries through the whole garden, and the settlement cannot build another one for a year. The existing timetable changes every week, which makes planning difficult for both groups. Nobody has a private garden. The council can change how the space is scheduled, but any new arrangement must still leave time for maintenance.',
  question: 'What would a fair, lasting arrangement for sharing this garden look like?',
  facts: ['The garden is the only place with living plants.', 'Nobody has a private garden.', 'The existing timetable changes every week, which makes planning difficult for both groups.'],
  unknowns: ['The number of residents in each group is not specified.'],
  tension: 'Predictability and equal access to a shared space cannot give everyone their preferred hour.',
};
export const editorialOptions = [{proposal:'Publish a fixed timetable for each group.',reason:'Reliable hours make access practical for residents.',cost:'Some residents cannot attend their allocated session.'},{proposal:'Let residents book sessions each month.',reason:'Changing needs can be represented as shifts change.',cost:'Negotiation takes time and leaves schedules less predictable.'}];
export const openingParagraphs = [
  'I would give each group regular hours and leave some time open to everyone else. This is the only place with living plants. People should know when they can enjoy it without negotiating every week.',
  'That means neither group gets its favourite time every day. Some people will miss out because of their shifts. I would rotate the best hours each month so that the same people do not always lose.'
];
export const replyParagraphs = [
  'You want reliable hours, and so do I. But rotating the best slots every month still leaves some residents waiting weeks for a quiet visit.',
  'I would keep a little quiet time every day instead. Singers would get shorter sessions, which seems a fair price for daily access.'
];
const conversationBodies = [
  'I would keep a quiet hour every day. That gives people a reliable visit, though singers would have to accept shorter sessions.',
  'Shortening rehearsals every evening still squeezes the choir right after a heavy shift. Give them two full nights a week instead.',
  'Two choir nights work only if the timetable stays fixed for a whole month so quiet visitors know when to arrive.',
  'A fixed monthly calendar still leaves night-shift technicians stuck with whichever slot falls during sleep hours.',
  'Let residents vote on the monthly grid rather than letting council officers assign quiet and singing blocks behind closed doors.',
  'Putting every schedule tweak to a ballot turns neighbourly compromise into campaigning. Rotate the prime slot between shifts instead.',
  'A shift rotation still needs clear maintenance windows written in, or both groups end up crowding the planters.',
  'Split the evening cleanly into forty minutes for music and forty for silence, then let people pick what fits.',
  'Publish a four-week schedule with two choir nights, daily quiet blocks and posted maintenance times so nobody guesses.',
];
export function payloadFor(day: DailyRecord, task: DailyTask): unknown {
  if (task.kind === 'draft') return {candidates:[sampleCase,sampleCase,sampleCase]};
  if (task.kind === 'edit') return { publish: true, reasons: [], decisiveConstraint: sampleCase.facts[0], viableResponses: editorialOptions, case: sampleCase };
  if (task.kind === 'summary' && day.protocol === 'villa-debate-v6') return { postIndices: [1, 2] };
  if (task.kind === 'summary') return { overview: 'The residents propose different ways to share a scarce public space. Their discussion turns on whether equal time, reliable access or flexibility should carry the most weight.',
    disagreements: [{ text: `${character(day.posts[0]!.author).name.split(' ')[0]} favours predictable access, while ${character(day.posts[1]!.author).name.split(' ')[0]} favours accommodating changing shifts.`, posts: [day.posts[0]!.id,day.posts[1]!.id] }], sharedGround: 'The garden should remain a shared resource.' };
  if (task.kind === 'turn') return { theirPoint: day.posts.length ? 'They propose a daily quiet hour, accepting shorter singing sessions.' : 'There is no earlier contribution.',
    newPoint: 'Keep a quiet period every day instead of rotating whole weeks.',
    replyToIndex: day.posts.length, body: conversationBodies[day.posts.length % conversationBodies.length]!,
    position: 'Keep a quiet hour every day.', factsUsed: [1, 2] };
  return { paragraphs: task.kind === 'reply' ? replyParagraphs : openingParagraphs, position: 'Publish a predictable timetable and review who can use it.', factsUsed: [1,2], ...(task.kind === 'reply' ? { quoteIndex: 1, engagement: 'agree_and_extend' } : {}) };
}
export function successful(payload: unknown): GeminiResult { return { ok: true, code: 'ok', model: 'gemini-3.5-flash-lite', modelVersion: 'gemini-3.5-flash-lite', responseId: 'fixture', status: 200, text: JSON.stringify(payload), payload,
  usage: { inputTokens: 10, outputTokens: 20, thinkingTokens: 0, totalTokens: 30, complete: true }, latencyMs: 10, retryAfterMs: null }; }
export function completedDay(date = '2026-09-09') {
  let day = { ...newDebate(date, 'gemini-3.5-flash-lite', Date.parse(date+'T09:00:00Z')), protocol: 'villa-debate-v5' };
  for (let i=0; i<15; i++) { const task=nextDailyTask(day,[])!; day=applyDailyResult(day,task,successful(payloadFor(day,task)),[],day.updatedAt+1000).day; }
  return day;
}
export function completedConversation(date = '2026-09-20') {
  let day = newDebate(date, 'gemini-3.5-flash-lite', Date.parse(date+'T09:00:00Z'));
  for (let i = 0; i < 12; i++) { const task = nextDailyTask(day, [])!; day = applyDailyResult(day, task, successful(payloadFor(day, task)), [], day.updatedAt + 1000).day; }
  return day;
}
