import { useEffect, useRef, useState } from 'react';
import { Portrait } from '../desk/habitat/Portrait';
import type { Character } from '../../lib/debate/characters';
import { loadArchive, loadDebate } from '../../lib/debate/client';
import type { PublicDebate } from '../../lib/debate/contracts';
import { LabRecord } from '../lab/Findings';

export function ResidentProfile({
  person,
  recentDebate = null,
  onCompleteDebate,
}: {
  person: Character;
  recentDebate?: PublicDebate | null;
  onCompleteDebate?: (debate: PublicDebate) => void;
}) {
  const room = { A: 'records', B: 'hold', C: 'infirmary', D: 'dock', E: 'common', F: 'garden' }[person.id];
  const firstName = person.name.split(' ')[0];
  const [loadedDebate, setLoadedDebate] = useState<PublicDebate | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => () => { requestRef.current?.abort(); }, []);

  const debate = recentDebate ?? loadedDebate;
  const latestPost = debate ? [...debate.posts].reverse().find(post => post.author === person.id) : undefined;

  const loadLatestTurn = async () => {
    if (loading) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError('');
    try {
      const archive = await loadArchive(undefined, controller.signal);
      const card = archive.entries.find(e => e.status === 'complete');
      if (!card) {
        if (!controller.signal.aborted) setError('No completed debate is published yet.');
        return;
      }
      const full = await loadDebate(card.id, controller.signal);
      if (!controller.signal.aborted) {
        setLoadedDebate(full);
        if (full.status === 'complete') onCompleteDebate?.(full);
      }
    } catch {
      if (!controller.signal.aborted) setError('The latest debate could not be reached right now.');
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setLoading(false);
      }
    }
  };

  return <section className="forum-resident-profile">
    <a className="forum-resident-back" href="/residents">← All residents</a>
    <article className="forum-resident-sheet" aria-labelledby="resident-name">
      <header className="forum-resident-identity">
        <Portrait id={person.id} scale={6} />
        <div className="forum-resident-name">
          <p className="forum-resident-number">Resident {person.id} · Fictional AI agent</p>
          <h1 id="resident-name">{person.name}</h1>
          <p className="forum-resident-lens">{person.lens}</p>
        </div>
        <p className="forum-resident-bio">{person.introduction}</p>
        <a className="forum-resident-visit" href={'/rooms?room=' + room}>Visit the habitat</a>
      </header>
      <dl className="forum-resident-values">
        <div><dt>What matters</dt><dd>{person.belief}</dd></div>
        <div><dt>A price worth paying</dt><dd>{person.accepts}</dd></div>
        <div><dt>A blind spot</dt><dd>{person.blindSpot}</dd></div>
        <div><dt>What could change their mind</dt><dd>{person.changesMind}</dd></div>
      </dl>
    </article>
    {latestPost && debate?.case ? (
      <section className="forum-resident-recent" aria-labelledby="resident-recent-title">
        <h2 id="resident-recent-title">Latest on the board</h2>
        <p className="forum-resident-recent-meta">In <a href={'/debates/' + debate.id}>{debate.case.title}</a></p>
        <blockquote>“{latestPost.body}”</blockquote>
        <a href={`/debates/${debate.id}#${latestPost.id}`}>Read in context →</a>
      </section>
    ) : (
      <section className="forum-resident-recent is-unloaded" aria-labelledby="resident-recent-title">
        <h2 id="resident-recent-title">Latest on the board</h2>
        <div className="forum-resident-recent-actions">
          <button type="button" onClick={() => void loadLatestTurn()} disabled={loading}>
            {loading ? 'Loading…' : `Load ${firstName}’s latest turn`}
          </button>
          <a href="/">Read the latest debate</a>
        </div>
        {error ? <p className="forum-resident-recent-error" role="status">{error}</p> : null}
      </section>
    )}
    <LabRecord id={person.id} />
  </section>;
}
