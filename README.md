# Live Quiz Game

A small real-time multiplayer quiz app. A host creates a room and sends questions one at a time; players join from their phones, answer during a 10-second window, and see the leaderboard after each question. Player seats can be restored after a refresh or temporary disconnect.

## Requirements

- Node.js 18 or newer
- npm

## Run locally

```sh
npm install
npm test
npm start
```

Open [http://localhost:3000](http://localhost:3000). Host a game in one window and join it from another browser or phone using the displayed room code. For devices on the same Wi-Fi, use the computer's local network address instead of `localhost`.

## How it works

- `game.js` contains the game rules and can be tested with a controllable clock.
- `server.js` provides Express static hosting, Socket.IO events, room/host authorization, timers, and reconnect sessions.
- `public/` contains the no-build browser client and responsive purple-and-gold UI.
- `test/` covers game rules and a full question/reconnect flow over real Socket.IO connections.

All game state is in memory. Restarting the server ends active quizzes. Rooms currently allow up to 1,000 players; scaling beyond one server requires external shared state and a message broker.

## Deployment

Create a Render Web Service from this repository and configure:

- **Build command:** `npm install`
- **Start command:** `npm start`

The app listens on the `PORT` environment variable supplied by the host. For local demos, a sleeping free service should be opened a few minutes before play.

## Fairness and limits

The server sets the start and end timestamps and accepts at most one answer per player. The client estimates server-clock offset using four time samples and keeps the shortest round-trip sample. Correct answers earn up to 1,000 points, with faster answers earning more; ties are broken by lower cumulative time on correct answers. The correct option is only revealed after the question closes.

Questions are delivered before their start timestamp, so a technically sophisticated player could inspect them early. Network delay can affect answer time. For a large-scale deployment, move room state to Redis or another shared store and add load testing, rate limiting, and distributed coordination.
