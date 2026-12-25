'use strict';

const MAX_PLAYERS = 1000;
const QUESTION_DURATION_MS = 10_000;

class Game {
  constructor({ now = Date.now, maxPlayers = MAX_PLAYERS } = {}) {
    this.now = now;
    this.maxPlayers = maxPlayers;
    this.players = new Map();
    this.question = null;
    this.finished = false;
  }

  addPlayer({ id, token, name }) {
    if (this.finished) return { error: 'This quiz has ended.' };
    if (this.players.size >= this.maxPlayers) return { error: 'This room is full.' };
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 24) {
      return { error: 'Name must be between 1 and 24 characters.' };
    }
    const player = {
      id,
      token,
      name: name.trim(),
      score: 0,
      correctTime: 0,
      answer: null
    };
    this.players.set(id, player);
    return { player };
  }

  resumePlayer(id, token) {
    const player = this.players.get(id);
    if (!player || player.token !== token) return { error: 'That player seat could not be restored.' };
    return { player };
  }

  ask({ text, options, correctIndex, startsAt, endsAt }) {
    if (this.finished) return { error: 'This quiz has ended.' };
    if (this.question && !this.question.closed) return { error: 'The current question is still open.' };
    if (typeof text !== 'string' || !text.trim() || text.trim().length > 200) {
      return { error: 'Question must be between 1 and 200 characters.' };
    }
    if (!Array.isArray(options) || options.length !== 4 ||
        options.some(option => typeof option !== 'string' || !option.trim() || option.trim().length > 100)) {
      return { error: 'Provide exactly four options, each between 1 and 100 characters.' };
    }
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) {
      return { error: 'Choose a correct option from 1 to 4.' };
    }
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) {
      return { error: 'Question timing is invalid.' };
    }

    this.question = {
      text: text.trim(),
      options: options.map(option => option.trim()),
      correctIndex,
      startsAt,
      endsAt,
      closed: false,
      answers: new Map()
    };
    for (const player of this.players.values()) player.answer = null;
    return { question: this.question };
  }

  answer(playerId, optionIndex, receivedAt = this.now()) {
    const question = this.question;
    if (!question) return { error: 'There is no active question.' };
    if (receivedAt < question.startsAt) return { error: 'The question has not started.' };
    if (question.closed || receivedAt > question.endsAt) return { error: 'Time is up.' };
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex > 3) {
      return { error: 'Choose an option from 1 to 4.' };
    }
    const player = this.players.get(playerId);
    if (!player) return { error: 'Player not found.' };
    if (question.answers.has(playerId)) return { error: 'You already answered.' };

    const correct = optionIndex === question.correctIndex;
    const elapsed = Math.max(0, Math.min(QUESTION_DURATION_MS, receivedAt - question.startsAt));
    const points = correct
      ? 500 + Math.round(500 * (QUESTION_DURATION_MS - elapsed) / QUESTION_DURATION_MS)
      : 0;
    const answer = { optionIndex, correct, elapsed, points };
    question.answers.set(playerId, answer);
    player.answer = answer;
    return { answer, player };
  }

  close(receivedAt = this.now()) {
    const question = this.question;
    if (!question || question.closed) return null;
    question.closed = true;
    for (const [playerId, answer] of question.answers) {
      if (!answer.correct) continue;
      const player = this.players.get(playerId);
      player.score += answer.points;
      player.correctTime += answer.elapsed;
    }
    return this.leaderboard();
  }

  finish() {
    this.finished = true;
    return this.leaderboard();
  }

  leaderboard() {
    return [...this.players.values()]
      .sort((a, b) => b.score - a.score || a.correctTime - b.correctTime || a.name.localeCompare(b.name))
      .map((player, index) => ({
        rank: index + 1,
        id: player.id,
        name: player.name,
        score: player.score,
        correctTime: player.correctTime
      }));
  }
}

module.exports = { Game, MAX_PLAYERS, QUESTION_DURATION_MS };
