'use strict';

const socket = io();
const $ = selector => document.querySelector(selector);
const screens = ['welcome', 'host-setup', 'join-setup', 'lobby', 'question-screen', 'results-screen', 'finished-screen'];
const storageKeys = { player: 'live-quiz-player', host: 'live-quiz-host' };
let session = null;
let serverOffset = 0;
let clockInterval = null;
let currentQuestion = null;
let questionCount = 0;
let isHost = false;

function showScreen(id) {
  for (const screen of screens) $(`#${screen}`).classList.toggle('hidden', screen !== id);
}

function notice(message = '') {
  $('#notice').textContent = message;
}

function request(event, payload = {}) {
  return new Promise((resolve, reject) => {
    socket.timeout(5000).emit(event, payload, (timeoutError, response) => {
      if (timeoutError) return reject(new Error('The server did not respond. Try again.'));
      if (!response?.ok) return reject(new Error(response?.error || 'Something went wrong.'));
      resolve(response);
    });
  });
}

async function synchronizeClock() {
  const samples = [];
  for (let i = 0; i < 4; i += 1) {
    const sentAt = Date.now();
    const result = await request('time', { clientSentAt: sentAt });
    const receivedAt = Date.now();
    samples.push({
      roundTrip: receivedAt - sentAt,
      offset: result.serverNow - (sentAt + (receivedAt - sentAt) / 2)
    });
  }
  samples.sort((a, b) => a.roundTrip - b.roundTrip);
  serverOffset = samples[0].offset;
}

function renderQuestion(question) {
  currentQuestion = question;
  showScreen('question-screen');
  $('#question-title').textContent = question.text;
  $('#question-number').textContent = `QUESTION ${questionCount}`;
  $('#answer-feedback').textContent = question.answered ? 'Answer locked in — good luck!' : '';
  const grid = $('#answer-grid');
  grid.replaceChildren();
  question.options.forEach((option, index) => {
    const button = document.createElement('button');
    button.className = 'answer-option';
    button.textContent = `${String.fromCharCode(65 + index)}  ${option}`;
    button.disabled = isHost || question.answered || question.closed || Date.now() + serverOffset < question.startsAt;
    if (question.selectedIndex === index) button.classList.add('selected');
    if (question.closed && question.correctIndex === index) button.classList.add('correct');
    if (question.closed && question.selectedIndex === index && question.correctIndex !== index) button.classList.add('wrong');
    button.addEventListener('click', () => sendAnswer(index));
    grid.append(button);
  });
  $('#host-answer-count').classList.toggle('hidden', !isHost);
  updateTimer();
}

async function sendAnswer(optionIndex) {
  if (!session || !currentQuestion || currentQuestion.answered) return;
  notice();
  try {
    await request('answer', { optionIndex });
    currentQuestion.answered = true;
    currentQuestion.selectedIndex = optionIndex;
    renderQuestion(currentQuestion);
    $('#answer-feedback').textContent = 'Answer locked in — good luck!';
  } catch (error) {
    notice(error.message);
  }
}

function updateTimer() {
  if (!currentQuestion) return;
  const now = Date.now() + serverOffset;
  const locked = isHost || currentQuestion.answered || currentQuestion.closed ||
    now < currentQuestion.startsAt || now > currentQuestion.endsAt;
  for (const button of $('#answer-grid').querySelectorAll('.answer-option')) {
    button.disabled = locked;
  }
  const bar = $('#timer-bar');
  if (now < currentQuestion.startsAt) {
    $('#time-label').textContent = 'Get ready';
    bar.style.transform = 'scaleX(1)';
  } else if (now <= currentQuestion.endsAt) {
    const left = currentQuestion.endsAt - now;
    $('#time-label').textContent = `${Math.ceil(left / 1000)}s`;
    bar.style.transform = `scaleX(${Math.max(0, left / (currentQuestion.endsAt - currentQuestion.startsAt))})`;
  } else {
    $('#time-label').textContent = 'Time';
    bar.style.transform = 'scaleX(0)';
  }
}

function renderLeaderboard(target, leaderboard) {
  const list = $(target);
  list.replaceChildren();
  leaderboard.forEach(item => {
    const row = document.createElement('li');
    const rank = document.createElement('span');
    rank.className = 'rank';
    rank.textContent = `${item.rank}.`;
    const name = document.createElement('span');
    name.className = 'player';
    name.textContent = item.name;
    const score = document.createElement('span');
    score.className = 'score';
    score.textContent = `${item.score} pts`;
    row.append(rank, name, score);
    list.append(row);
  });
}

function renderState(state) {
  isHost = state.role === 'host';
  $('#room-code').textContent = state.code;
  $('#lobby-role').textContent = isHost ? 'YOUR ROOM CODE' : 'YOU’RE IN';
  $('#lobby-message').textContent = isHost
    ? 'Share this code with your players. Add a question when everyone is ready.'
    : `You’re in, ${state.player?.name || 'player'}! Hang tight for the next question.`;
  $('#host-question').classList.toggle('hidden', !isHost);
  $('#host-next').classList.toggle('hidden', !isHost);
  if (state.finished) {
    renderLeaderboard('#final-leaderboard', state.leaderboard || []);
    showScreen('finished-screen');
  } else if (state.question && !state.question.closed) {
    renderQuestion(state.question);
  } else if (state.question?.closed) {
    showResults({
      correctIndex: state.question.correctIndex,
      correctAnswer: state.question.correctAnswer,
      leaderboard: state.leaderboard
    });
  } else {
    showScreen('lobby');
  }
}

function showResults(results) {
  currentQuestion = null;
  showScreen('results-screen');
  $('#correct-answer').textContent = results.correctIndex == null
    ? ''
    : `Correct answer: ${String.fromCharCode(65 + results.correctIndex)} · ${results.correctAnswer || ''}`;
  renderLeaderboard('#leaderboard', results.leaderboard || []);
}

function saveSession() {
  if (!session) return;
  localStorage.setItem(session.role === 'host' ? storageKeys.host : storageKeys.player, JSON.stringify(session));
}

function restoreSavedSession() {
  const savedHost = JSON.parse(localStorage.getItem(storageKeys.host) || 'null');
  const savedPlayer = JSON.parse(localStorage.getItem(storageKeys.player) || 'null');
  session = savedHost || savedPlayer;
  if (!session) return;
  const event = session.role === 'host' ? 'host:resume' : 'resume';
  const payload = session.role === 'host'
    ? { code: session.code, hostKey: session.hostKey }
    : { code: session.code, playerId: session.playerId, token: session.token };
  request(event, payload)
    .then(response => {
      session = { ...session, code: response.code, state: response.state };
      saveSession();
      renderState(response.state);
    })
    .catch(() => {
      localStorage.removeItem(session.role === 'host' ? storageKeys.host : storageKeys.player);
      session = null;
    });
}

function makeOptionInputs() {
  const editor = $('#option-editor');
  for (let i = 0; i < 4; i += 1) {
    const input = document.createElement('input');
    input.maxLength = 100;
    input.placeholder = `Option ${i + 1}`;
    input.setAttribute('aria-label', `Option ${i + 1}`);
    editor.append(input);
  }
}

async function createRoom() {
  notice();
  try {
    const response = await request('host:create');
    session = { role: 'host', code: response.code, hostKey: response.hostKey };
    saveSession();
    renderState(response.state);
  } catch (error) { notice(error.message); }
}

async function joinRoom() {
  notice();
  try {
    const response = await request('join', {
      code: $('#join-code').value,
      name: $('#player-name').value
    });
    session = {
      role: 'player',
      code: response.code,
      playerId: response.playerId,
      token: response.token
    };
    saveSession();
    renderState(response.state);
  } catch (error) { notice(error.message); }
}

async function askQuestion() {
  notice();
  const options = [...$('#option-editor').querySelectorAll('input')].map(input => input.value);
  try {
    const response = await request('ask', {
      text: $('#question-text').value,
      options,
      correctIndex: Number($('#correct-option').value)
    });
    questionCount += 1;
    $('#question-text').value = '';
    for (const input of $('#option-editor').querySelectorAll('input')) input.value = '';
    return response;
  } catch (error) { notice(error.message); }
}

async function finishQuiz() {
  notice();
  try {
    await request('finish');
  } catch (error) { notice(error.message); }
}

$('#show-host').addEventListener('click', () => showScreen('host-setup'));
$('#show-join').addEventListener('click', () => showScreen('join-setup'));
$('#create-room').addEventListener('click', createRoom);
$('#join-room').addEventListener('click', joinRoom);
$('#ask-question').addEventListener('click', askQuestion);
$('#next-question').addEventListener('click', () => showScreen('lobby'));
$('#finish-quiz').addEventListener('click', finishQuiz);
$('#finish-from-results').addEventListener('click', finishQuiz);
$('#home-button').addEventListener('click', () => {
  localStorage.removeItem(storageKeys.host);
  localStorage.removeItem(storageKeys.player);
  session = null;
  showScreen('welcome');
});
document.querySelectorAll('.back-link').forEach(button => {
  button.addEventListener('click', () => showScreen(button.dataset.screen));
});
$('#join-code').addEventListener('input', event => {
  event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
});
makeOptionInputs();

socket.on('connect', async () => {
  $('#connection').textContent = 'Connected';
  $('#connection').classList.add('connected');
  try {
    await synchronizeClock();
    restoreSavedSession();
  } catch (error) {
    notice(error.message);
  }
});
socket.on('disconnect', () => {
  $('#connection').textContent = 'Reconnecting…';
  $('#connection').classList.remove('connected');
});
socket.on('connect_error', () => {
  $('#connection').textContent = 'Reconnecting…';
  $('#connection').classList.remove('connected');
});
socket.on('question', question => {
  questionCount += 1;
  renderQuestion({ ...question, answered: false });
});
socket.on('state', renderState);
socket.on('answered', result => {
  $('#host-answer-count').textContent = `${result.answerCount} of ${result.players} players answered`;
});
socket.on('results', showResults);
socket.on('finished', result => {
  renderLeaderboard('#final-leaderboard', result.leaderboard);
  showScreen('finished-screen');
});

clockInterval = setInterval(updateTimer, 100);
window.addEventListener('beforeunload', () => clearInterval(clockInterval));
