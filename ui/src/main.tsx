import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './desk.css';
import { IslandView } from './views/IslandView';
import { LiveCardView } from './views/LiveCardView';
import { StickyNoteView } from './views/StickyNoteView';
import { WorkbenchView } from './views/WorkbenchView';

function resolveView() {
  const hash = window.location.hash.replace(/^#/, '');
  const [route, queryStr] = hash.split('?');
  const params = new URLSearchParams(queryStr ?? '');

  if (route === 'card') return <LiveCardView />;
  if (route === 'note') return <StickyNoteView noteId={params.get('id') ?? ''} />;
  if (route === 'workbench') return <WorkbenchView />;
  return <IslandView />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{resolveView()}</StrictMode>,
);
