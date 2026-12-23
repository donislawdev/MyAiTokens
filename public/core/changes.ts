// Drawing after something changed. A part of the page says what it depends on. Whoever changes that only names it, and every part that
// depends on it is drawn again, once, however many changes came in the meantime.
//
//   app        the server's settings, conversations, models, and money       open      which conversation is open, its messages and actions
//   run        what the running conversations are doing                      composer  the message that is being written
//   files, git the project of the open conversation                          layout    which side panels are shown, and the connection
type Topic = 'app' | 'open' | 'run' | 'composer' | 'files' | 'git' | 'layout';

const views: { topics: Topic[]; draw: () => void }[] = [];
let waiting = new Set<Topic>();

export function drawOn(topics: Topic[], draw: () => void) {
  views.push({ topics, draw });
}

export function changed(...topics: Topic[]) {
  if (!waiting.size) {
    // Browsers do not run animation frames for a page in the background, so a hidden page is drawn by a timer instead.
    if (document.hidden) setTimeout(drawNow, 300);
    else requestAnimationFrame(drawNow);
  }
  for (const topic of topics) waiting.add(topic);
}
export function drawNow() {
  if (!waiting.size) return;
  const topics = waiting;
  waiting = new Set();
  for (const view of views) {
    if (!view.topics.some(topic => topics.has(topic))) continue;
    // One part that fails must not keep the others from showing what is true now.
    try {
      view.draw();
    } catch (error) {
      reportError(error);
    }
  }
}
