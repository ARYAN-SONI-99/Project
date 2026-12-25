'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Game } = require('../game');

function setup() {
  const game = new Game();
  game.addPlayer({ id: 'p1', token: 'secret-1', name: 'Ada' });
  game.addPlayer({ id: 'p2', token: 'secret-2', name: 'Grace' });
  game.ask({
    text: 'Pick the right answer',
    options: ['A', 'B', 'C', 'D'],
    correctIndex: 1,
    startsAt: 2000,
    endsAt: 12000
  });
  return game;
}

test('rejects early, invalid, late, and duplicate answers', () => {
  const game = setup();
  assert.equal(game.answer('p1', 1, 1999).error, 'The question has not started.');
  assert.equal(game.answer('p1', 8, 2000).error, 'Choose an option from 1 to 4.');
  assert.equal(game.answer('p1', 0, 2000).answer.correct, false);
  assert.equal(game.answer('p1', 0, 2001).error, 'You already answered.');
  assert.equal(game.answer('p2', 1, 12001).error, 'Time is up.');
});

test('scores correct answers by speed and ranks ties by correct-answer time', () => {
  const game = setup();
  game.answer('p1', 1, 3000);
  game.answer('p2', 1, 11000);
  const leaderboard = game.close(12000);
  assert.deepEqual(leaderboard.map(player => player.score), [950, 550]);
  assert.deepEqual(leaderboard.map(player => player.name), ['Ada', 'Grace']);
  assert.equal(game.players.get('p1').correctTime, 1000);
});

test('resume requires the seat token and preserves player score', () => {
  const game = setup();
  game.answer('p1', 1, 3000);
  game.close(12000);
  assert.equal(game.resumePlayer('p1', 'wrong').error, 'That player seat could not be restored.');
  assert.equal(game.resumePlayer('p1', 'secret-1').player.score, 950);
});

test('validates question input and the room player cap', () => {
  const game = new Game({ maxPlayers: 1 });
  assert.equal(game.addPlayer({ id: 'p1', token: 't', name: 'Ada' }).player.name, 'Ada');
  assert.equal(game.addPlayer({ id: 'p2', token: 't', name: 'Grace' }).error, 'This room is full.');
  assert.equal(game.ask({
    text: 'Bad choices', options: ['A', 'B'], correctIndex: 0, startsAt: 10, endsAt: 20
  }).error, 'Provide exactly four options, each between 1 and 100 characters.');
});
