// Example usage of core-full.js (ES module)
// Import this file in a browser with <script type="module" src="/script/core-usage.js"></script>
// or run with Node (Node must support ES modules and relative imports).

import GameEngine from './core-full.js';

const engine = new GameEngine({ tickInterval: 1 });

// Subscribe to some events
engine.on('tick', (state) => console.log('[tick]', state));
engine.on('stateUpdate', (update) => console.log('[stateUpdate]', update));
engine.on('event', (ev) => console.log('[event]', ev));
engine.on('fire', (f) => console.log('[fire]', f));
engine.on('built', (b) => console.log('[built]', b));

// Start automatic ticking
engine.start();

// Do some sample actions with delays to show flows
setTimeout(() => {
  console.log('-> perform gather');
  engine.performAction('gather');
}, 500);

setTimeout(() => {
  console.log('-> perform light');
  console.log(engine.performAction('light'));
}, 1200);

setTimeout(() => {
  console.log('-> perform stoke');
  console.log(engine.performAction('stoke'));
}, 2200);

setTimeout(() => {
  console.log('-> build trap');
  console.log(engine.performAction('build', { thing: 'trap' }));
}, 3200);

setTimeout(() => {
  console.log('-> list events (Room)');
  console.log(engine.listAvailableEvents('Room'));
  console.log('-> trigger first available Room event');
  const list = engine.listAvailableEvents('Room');
  if(list.length) engine.performAction('triggerEvent', { eventIndex: list[0].index });
}, 4200);

// Stop after 8 seconds and print save string
setTimeout(() => {
  engine.stop();
  const save = engine.exportSave();
  console.log('Final state (save):', save);
}, 8000);
