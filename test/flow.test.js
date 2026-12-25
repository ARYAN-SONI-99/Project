'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: createClient } = require('socket.io-client');
const { createServer } = require('../server');

function emitAck(socket, event, payload = {}) {
  return new Promise((resolve, reject) => {
    socket.timeout(3000).emit(event, payload, (timeoutError, response) => {
      if (timeoutError) return reject(timeoutError);
      if (!response?.ok) return reject(new Error(response?.error || 'Event failed'));
      resolve(response);
    });
  });
}

function once(socket, event, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), timeoutMs);
    socket.once(event, value => {
      clearTimeout(timeout);
      resolve(value);
    });
  });
}

test('a player can reconnect after answering and keeps their score through a full round', async t => {
  const instance = createServer({ startDelayMs: 30, questionDurationMs: 500 });
  await new Promise(resolve => instance.httpServer.listen(0, resolve));
  const address = instance.httpServer.address();
  const url = `http://127.0.0.1:${address.port}`;
  const host = createClient(url, { reconnection: false });
  const player = createClient(url, { reconnection: false });
  t.after(() => {
    host.close();
    player.close();
    instance.io.close();
  });
  await Promise.all([
    new Promise(resolve => host.once('connect', resolve)),
    new Promise(resolve => player.once('connect', resolve))
  ]);
  const time = await emitAck(player, 'time', { clientSentAt: Date.now() });
  assert.equal(Number.isFinite(time.serverNow), true);

  const room = await emitAck(host, 'host:create');
  const joined = await emitAck(player, 'join', { code: room.code, name: 'Player One' });
  const questionReady = once(player, 'question');
  const resultsReady = once(host, 'results');
  await emitAck(host, 'ask', {
    text: 'Choose the correct option',
    options: ['Wrong', 'Right', 'Nope', 'Nah'],
    correctIndex: 1
  });
  const question = await questionReady;
  await new Promise(resolve => setTimeout(resolve, Math.max(0, question.startsAt - Date.now() + 5)));
  const answer = await emitAck(player, 'answer', { optionIndex: 1 });
  assert.equal(answer.correct, true);
  player.disconnect();

  const restoredPlayer = createClient(url, { reconnection: false });
  t.after(() => restoredPlayer.close());
  await new Promise(resolve => restoredPlayer.once('connect', resolve));
  const restored = await emitAck(restoredPlayer, 'resume', {
    code: room.code,
    playerId: joined.playerId,
    token: joined.token
  });
  assert.equal(restored.state.question.answered, true);
  const results = await resultsReady;
  assert.equal(results.leaderboard[0].score, 1000);
});
