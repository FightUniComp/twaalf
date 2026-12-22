// Waiting that also works while the page is hidden. A browser may run the timers of a hidden page up to a minute late,
// and a record has to stop on time while you do something else. Timers in a worker keep going.
const alarm = new Worker(new URL('./alarm.js', import.meta.url));
const waiting = new Map();
let last = 0;
alarm.onmessage = ({ data: id }) => {
  waiting.get(id)();
  waiting.delete(id);
};

export const sleep = (ms) => new Promise((done) => {
  last += 1;
  waiting.set(last, done);
  alarm.postMessage([last, Math.max(0, ms)]);
});
