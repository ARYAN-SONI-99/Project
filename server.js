'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { Server } = require('socket.io');
const { Game, MAX_PLAYERS, QUESTION_DURATION_MS } = require('./game');

const START_DELAY_MS = 2000;
const ROOM_CODE_LENGTH = 6;
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function createServer({
  now = Date.now,
  startDelayMs = START_DELAY_MS,
  questionDurationMs = QUESTION_DURATION_MS,
  maxPlayers = MAX_PLAYERS
} = {}) {
  const app = express();
  app.use(express.static(path.join(__dirname, 'public')));
  const httpServer = http.createServer(app);
  const io = new Server(httpServer);
  const rooms = new Map();
  const sessions = new Map();

  function makeRoomCode() {
    let code;
    do {
      code = Array.from({ length: ROOM_CODE_LENGTH }, () =>
        ROOM_CODE_CHARS[crypto.randomInt(ROOM_CODE_CHARS.length)]
      ).join('');
    } while (rooms.has(code));
    return code;
  }

  function ackError(ack, message) {
    if (typeof ack === 'function') ack({ ok: false, error: message });
  }

  function playerState(room, playerId) {
    const player = room.game.players.get(playerId);
    const question = room.game.question;
    return {
      role: 'player',
      code: room.code,
      player: player && { id: player.id, name: player.name, score: player.score },
      question: question && {
        text: question.text,
        options: question.options,
        startsAt: question.startsAt,
        endsAt: question.endsAt,
        closed: question.closed,
        answered: question.answers.has(playerId),
        selectedIndex: question.answers.get(playerId)?.optionIndex,
        correctIndex: question.closed ? question.correctIndex : undefined,
        correctAnswer: question.closed ? question.options[question.correctIndex] : undefined
      },
      leaderboard: room.game.leaderboard(),
      finished: room.game.finished
    };
  }

  function hostState(room) {
    const question = room.game.question;
    return {
      role: 'host',
      code: room.code,
      players: room.game.players.size,
      question: question && {
        text: question.text,
        options: question.options,
        startsAt: question.startsAt,
        endsAt: question.endsAt,
        closed: question.closed,
        correctIndex: question.closed ? question.correctIndex : undefined,
        correctAnswer: question.closed ? question.options[question.correctIndex] : undefined,
        answerCount: question.answers.size
      },
      leaderboard: room.game.leaderboard(),
      finished: room.game.finished
    };
  }

  function emitRoomState(room) {
    for (const socketId of room.playerSockets.values()) {
      const socket = io.sockets.sockets.get(socketId);
      if (socket) socket.emit('state', playerState(room, socket.data.playerId));
    }
    if (room.hostSocketId) {
      io.to(room.hostSocketId).emit('state', hostState(room));
    }
  }

  function attachPlayer(socket, room, player) {
    socket.join(room.code);
    socket.data.role = 'player';
    socket.data.roomCode = room.code;
    socket.data.playerId = player.id;
    room.playerSockets.set(player.id, socket.id);
    sessions.set(socket.id, { role: 'player', code: room.code, playerId: player.id });
  }

  function attachHost(socket, room) {
    if (room.hostSocketId && room.hostSocketId !== socket.id) {
      const previous = io.sockets.sockets.get(room.hostSocketId);
      if (previous) previous.disconnect(true);
    }
    socket.join(room.code);
    socket.data.role = 'host';
    socket.data.roomCode = room.code;
    room.hostSocketId = socket.id;
    sessions.set(socket.id, { role: 'host', code: room.code });
  }

  function getRoom(socket, role) {
    const room = rooms.get(socket.data.roomCode);
    if (!room || socket.data.role !== role) return null;
    if (role === 'host' && room.hostSocketId !== socket.id) return null;
    return room;
  }

  function publicResults(room, leaderboard) {
    return {
      correctIndex: room.game.question?.correctIndex,
      correctAnswer: room.game.question?.options[room.game.question.correctIndex],
      leaderboard,
      answerCount: room.game.question?.answers.size ?? 0
    };
  }

  function broadcastClosedQuestion(room, leaderboard) {
    const results = publicResults(room, leaderboard);
    io.to(room.code).emit('results', results);
    emitRoomState(room);
  }

  io.on('connection', socket => {
    socket.on('time', (payload, ack) => {
      if (typeof ack === 'function') {
        ack({ ok: true, serverNow: now(), clientSentAt: payload?.clientSentAt });
      }
    });

    socket.on('host:create', (_payload, ack) => {
      const code = makeRoomCode();
      const hostKey = crypto.randomBytes(24).toString('hex');
      const room = {
        code,
        hostKey,
        game: new Game({ now, maxPlayers }),
        hostSocketId: null,
        playerSockets: new Map(),
        closeTimer: null
      };
      rooms.set(code, room);
      attachHost(socket, room);
      if (typeof ack === 'function') ack({ ok: true, code, hostKey, state: hostState(room) });
      emitRoomState(room);
    });

    socket.on('host:resume', (payload, ack) => {
      const room = rooms.get(String(payload?.code || '').toUpperCase());
      if (!room || typeof payload?.hostKey !== 'string' || payload.hostKey !== room.hostKey) {
        return ackError(ack, 'Room or host key is invalid.');
      }
      attachHost(socket, room);
      if (typeof ack === 'function') ack({ ok: true, code: room.code, state: hostState(room) });
      emitRoomState(room);
    });

    socket.on('join', (payload, ack) => {
      const code = String(payload?.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) return ackError(ack, 'Room not found.');
      const id = crypto.randomUUID();
      const token = crypto.randomBytes(24).toString('hex');
      const result = room.game.addPlayer({ id, token, name: payload?.name });
      if (result.error) return ackError(ack, result.error);
      attachPlayer(socket, room, result.player);
      if (typeof ack === 'function') {
        ack({ ok: true, code, playerId: id, token, state: playerState(room, id) });
      }
      if (room.hostSocketId) io.to(room.hostSocketId).emit('state', hostState(room));
    });

    socket.on('resume', (payload, ack) => {
      const code = String(payload?.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) return ackError(ack, 'Room not found.');
      const result = room.game.resumePlayer(payload?.playerId, payload?.token);
      if (result.error) return ackError(ack, result.error);
      attachPlayer(socket, room, result.player);
      if (typeof ack === 'function') ack({ ok: true, code, state: playerState(room, result.player.id) });
    });

    socket.on('ask', (payload, ack) => {
      const room = getRoom(socket, 'host');
      if (!room) return ackError(ack, 'Only the active host can ask a question.');
      const startsAt = now() + startDelayMs;
      const result = room.game.ask({
        text: payload?.text,
        options: payload?.options,
        correctIndex: payload?.correctIndex,
        startsAt,
        endsAt: startsAt + questionDurationMs
      });
      if (result.error) return ackError(ack, result.error);
      if (room.closeTimer) clearTimeout(room.closeTimer);
      room.closeTimer = setTimeout(() => {
        const leaderboard = room.game.close(now());
        if (leaderboard) broadcastClosedQuestion(room, leaderboard);
      }, Math.max(0, result.question.endsAt - now()));
      if (typeof ack === 'function') ack({ ok: true, startsAt, endsAt: result.question.endsAt });
      emitRoomState(room);
      io.to(room.code).emit('question', {
        text: result.question.text,
        options: result.question.options,
        startsAt: result.question.startsAt,
        endsAt: result.question.endsAt
      });
    });

    socket.on('answer', (payload, ack) => {
      const room = getRoom(socket, 'player');
      if (!room) return ackError(ack, 'Join a room before answering.');
      const result = room.game.answer(socket.data.playerId, payload?.optionIndex, now());
      if (result.error) return ackError(ack, result.error);
      if (typeof ack === 'function') ack({ ok: true, correct: result.answer.correct });
      if (room.hostSocketId) {
        io.to(room.hostSocketId).emit('answered', {
          answerCount: room.game.question.answers.size,
          players: room.game.players.size
        });
      }
    });

    socket.on('finish', (_payload, ack) => {
      const room = getRoom(socket, 'host');
      if (!room) return ackError(ack, 'Only the active host can end the quiz.');
      if (room.closeTimer) clearTimeout(room.closeTimer);
      if (room.game.question && !room.game.question.closed) {
        const leaderboard = room.game.close(now());
        if (leaderboard) broadcastClosedQuestion(room, leaderboard);
      }
      const leaderboard = room.game.finish();
      if (typeof ack === 'function') ack({ ok: true });
      io.to(room.code).emit('finished', { leaderboard });
      emitRoomState(room);
    });

    socket.on('disconnect', () => {
      const session = sessions.get(socket.id);
      sessions.delete(socket.id);
      if (!session) return;
      const room = rooms.get(session.code);
      if (!room) return;
      if (session.role === 'host' && room.hostSocketId === socket.id) {
        room.hostSocketId = null;
      } else if (session.role === 'player' && room.playerSockets.get(session.playerId) === socket.id) {
        room.playerSockets.delete(session.playerId);
      }
    });
  });

  return { app, httpServer, io, rooms };
}

if (require.main === module) {
  const { httpServer } = createServer();
  const port = Number(process.env.PORT) || 3000;
  httpServer.listen(port, () => {
    console.log(`Live Quiz Game listening on port ${port}`);
  });
}

module.exports = { createServer, START_DELAY_MS };
