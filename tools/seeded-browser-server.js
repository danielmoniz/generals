// Test-only process: give the real map generator and match shared seed a replayable
// RNG stream. Production uses its original randomness.
const Game = require('../chat/game');
const original = Game;
const seed = Number(process.env.GENERALS_TEST_SEED || 42) >>> 0;
const random = () => {
  // LCG used only to reproduce the generated *map* in browser tests.
  return (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
};
let state = seed;
require.cache[require.resolve('../chat/game')].exports = function TestGame(io) {
  const game = new original(io);
  const startGame = game.startGame;
  game.startGame = function(options) {
    const saved = Math.random;
    state = seed;
    try {
      Math.random = random;
      return startGame.call(this, options);
    } finally { Math.random = saved; }
  };
  const nextTurn = game.nextTurn;
  const delayMs = Number(process.env.GENERALS_TEST_RELAY_DELAY_MS || 0);
  if (delayMs > 0) {
    game.nextTurn = function(...args) {
      setTimeout(() => nextTurn.apply(this,args), delayMs);
    };
  }
  return game;
};
require('../index.js');
