const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3001;

// ===== Maze configuration =====
const COLS = 21;
const ROWS = 15;
const TILE = 32;

// 1 = wall, 0 = path
// Generate maze with recursive backtracking on odd-cell grid
function generateMaze(cols, rows) {
  const grid = Array.from({ length: rows }, () => Array(cols).fill(1));
  const stack = [];
  const startX = 1, startY = 1;
  grid[startY][startX] = 0;
  stack.push([startX, startY]);

  const dirs = [[0, -2], [2, 0], [0, 2], [-2, 0]];

  while (stack.length) {
    const [cx, cy] = stack[stack.length - 1];
    const neighbours = [];
    for (const [dx, dy] of dirs) {
      const nx = cx + dx, ny = cy + dy;
      if (nx > 0 && ny > 0 && nx < cols - 1 && ny < rows - 1 && grid[ny][nx] === 1) {
        neighbours.push([nx, ny, dx, dy]);
      }
    }
    if (neighbours.length === 0) {
      stack.pop();
      continue;
    }
    const [nx, ny, dx, dy] = neighbours[Math.floor(Math.random() * neighbours.length)];
    grid[ny - dy / 2][nx - dx / 2] = 0;
    grid[ny][nx] = 0;
    stack.push([nx, ny]);
  }
  return grid;
}

const KEY_COUNT = 3;

// Pick KEY_COUNT path tiles for keys. Prefer dead-ends (cells with one open
// neighbour), far from spawns/goal, and spaced apart so they're not clustered.
function findKeyPositions(maze, goal, spawns) {
  const candidates = [];
  for (let y = 1; y < ROWS - 1; y++) {
    for (let x = 1; x < COLS - 1; x++) {
      if (maze[y][x] !== 0) continue;
      if (x === goal.x && y === goal.y) continue;
      if (spawns.some(s => Math.abs(s.x - x) + Math.abs(s.y - y) < 3)) continue;
      let exits = 0;
      if (maze[y - 1][x] === 0) exits++;
      if (maze[y + 1][x] === 0) exits++;
      if (maze[y][x - 1] === 0) exits++;
      if (maze[y][x + 1] === 0) exits++;
      const distGoal = Math.abs(x - goal.x) + Math.abs(y - goal.y);
      candidates.push({ x, y, exits, distGoal });
    }
  }
  // Dead-ends first, then prefer ones farther from goal (force exploration)
  candidates.sort((a, b) => {
    if (a.exits !== b.exits) return a.exits - b.exits;
    return b.distGoal - a.distGoal;
  });
  const chosen = [];
  for (const c of candidates) {
    const minDist = 5;
    if (chosen.every(k => Math.abs(k.x - c.x) + Math.abs(k.y - c.y) >= minDist)) {
      chosen.push(c);
      if (chosen.length === KEY_COUNT) break;
    }
  }
  // Fallback: if spacing constraint left us short, fill from remaining candidates
  for (const c of candidates) {
    if (chosen.length === KEY_COUNT) break;
    if (!chosen.some(k => k.x === c.x && k.y === c.y)) chosen.push(c);
  }
  return chosen.map((c, i) => ({ id: 'k' + i, x: c.x, y: c.y }));
}

// ===== Game state =====
let rooms = {};

function createRoom() {
  const id = 'room_' + Math.random().toString(36).slice(2, 8);
  const maze = generateMaze(COLS, ROWS);
  const spawns = [
    { x: 1, y: 1 },
    { x: COLS - 2, y: ROWS - 2 }
  ];
  const goal = { x: Math.floor(COLS / 2), y: Math.floor(ROWS / 2) };
  maze[goal.y][goal.x] = 0;
  const keys = findKeyPositions(maze, goal, spawns);
  rooms[id] = {
    id,
    players: {},
    spectators: {}, // socketId -> true
    maze,
    spawns,
    goal,
    keys,
    collected: {}, // playerId -> Set of keyIds
    started: false,
    winner: null
  };
  return rooms[id];
}

function roomSummary(r) {
  return {
    id: r.id,
    players: Object.values(r.players).map(p => ({
      name: p.name,
      color: p.color,
      keys: (r.collected[p.id] ? r.collected[p.id].size : 0)
    })),
    spectators: Object.keys(r.spectators).length,
    keyTotal: r.keys.length,
    started: r.started,
    finished: !!r.winner
  };
}

function findOpenRoom() {
  for (const id in rooms) {
    const r = rooms[id];
    if (Object.keys(r.players).length < 2 && !r.winner) return r;
  }
  return createRoom();
}

const COLORS = ['#3b82f6', '#ef4444'];

function serializeCollected(room) {
  const out = {};
  for (const pid in room.collected) out[pid] = Array.from(room.collected[pid]);
  return out;
}

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('joinGame', ({ name }) => {
    const room = findOpenRoom();
    const slot = Object.keys(room.players).length;
    const spawn = room.spawns[slot];
    room.players[socket.id] = {
      id: socket.id,
      name: name || ('Player ' + (slot + 1)),
      x: spawn.x,
      y: spawn.y,
      color: COLORS[slot],
      slot
    };
    room.collected[socket.id] = new Set();
    socket.join(room.id);
    socket.data.roomId = room.id;

    // Send init data to this player. Collected map is serialized as
    // { playerId: [keyId, ...] } for the wire.
    socket.emit('init', {
      roomId: room.id,
      selfId: socket.id,
      maze: room.maze,
      goal: room.goal,
      keys: room.keys,
      keyTotal: KEY_COUNT,
      collected: serializeCollected(room),
      tile: TILE,
      cols: COLS,
      rows: ROWS,
      players: room.players
    });

    // Notify others
    socket.to(room.id).emit('playerJoined', room.players[socket.id]);

    // Start when 2 players
    if (Object.keys(room.players).length === 2) {
      room.started = true;
      io.to(room.id).emit('gameStart', { players: room.players });
    } else {
      socket.emit('waiting', { count: Object.keys(room.players).length });
    }
  });

  socket.on('move', ({ x, y }) => {
    if (socket.data.isSpectator) return;
    const roomId = socket.data.roomId;
    if (!roomId || !rooms[roomId]) return;
    const room = rooms[roomId];
    if (!room.started || room.winner) return;

    const player = room.players[socket.id];
    if (!player) return;

    // Validate: must be inside grid and not a wall, and adjacent (1 tile move)
    if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return;
    if (room.maze[y][x] === 1) return;
    const dx = Math.abs(x - player.x);
    const dy = Math.abs(y - player.y);
    if (dx + dy !== 1) return;

    player.x = x;
    player.y = y;

    io.to(room.id).emit('playerMoved', { id: socket.id, x, y });

    // Pick up key on this tile (per-player; doesn't affect opponent)
    const mine = room.collected[socket.id];
    const keyHere = room.keys.find(k => k.x === x && k.y === y && !mine.has(k.id));
    if (keyHere) {
      mine.add(keyHere.id);
      io.to(room.id).emit('keyCollected', {
        playerId: socket.id,
        keyId: keyHere.id,
        count: mine.size,
        total: room.keys.length
      });
    }

    // Goal only counts if this player has collected all keys
    if (x === room.goal.x && y === room.goal.y && mine.size === room.keys.length) {
      room.winner = socket.id;
      io.to(room.id).emit('gameOver', {
        winnerId: socket.id,
        winnerName: player.name
      });
    }
  });

  socket.on('restart', () => {
    if (socket.data.isSpectator) return;
    const roomId = socket.data.roomId;
    if (!roomId || !rooms[roomId]) return;
    const room = rooms[roomId];
    room.maze = generateMaze(COLS, ROWS);
    room.maze[room.goal.y][room.goal.x] = 0;
    room.keys = findKeyPositions(room.maze, room.goal, room.spawns);
    room.winner = null;
    let slot = 0;
    for (const pid in room.players) {
      const spawn = room.spawns[slot];
      room.players[pid].x = spawn.x;
      room.players[pid].y = spawn.y;
      room.players[pid].slot = slot;
      room.collected[pid] = new Set();
      slot++;
    }
    io.to(room.id).emit('restart', {
      maze: room.maze,
      goal: room.goal,
      keys: room.keys,
      collected: serializeCollected(room),
      players: room.players
    });
  });

  socket.on('listRooms', () => {
    const list = Object.values(rooms).map(roomSummary);
    socket.emit('roomList', { rooms: list });
  });

  socket.on('spectateGame', ({ roomId } = {}) => {
    let room;
    if (roomId && rooms[roomId]) {
      room = rooms[roomId];
    } else {
      // Auto-pick: prefer rooms with 2 players, not yet finished
      const active = Object.values(rooms).filter(r => !r.winner && Object.keys(r.players).length > 0);
      active.sort((a, b) => Object.keys(b.players).length - Object.keys(a.players).length);
      room = active[0];
    }
    if (!room) {
      socket.emit('spectateError', { message: 'Belum ada game berlangsung. Coba lagi sebentar.' });
      return;
    }
    socket.join(room.id);
    socket.data.roomId = room.id;
    socket.data.isSpectator = true;
    room.spectators[socket.id] = true;

    socket.emit('spectateInit', {
      roomId: room.id,
      maze: room.maze,
      goal: room.goal,
      keys: room.keys,
      keyTotal: room.keys.length,
      collected: serializeCollected(room),
      players: room.players,
      tile: TILE,
      cols: COLS,
      rows: ROWS,
      started: room.started,
      winnerId: room.winner
    });

    io.to(room.id).emit('spectatorCount', {
      count: Object.keys(room.spectators).length
    });
  });

  socket.on('disconnect', () => {
    const roomId = socket.data.roomId;
    if (!roomId || !rooms[roomId]) return;
    const room = rooms[roomId];

    if (socket.data.isSpectator) {
      delete room.spectators[socket.id];
      io.to(room.id).emit('spectatorCount', {
        count: Object.keys(room.spectators).length
      });
    } else {
      delete room.players[socket.id];
      delete room.collected[socket.id];
      io.to(room.id).emit('playerLeft', { id: socket.id });
    }

    if (Object.keys(room.players).length === 0 && Object.keys(room.spectators).length === 0) {
      delete rooms[roomId];
    }
    console.log('Client disconnected:', socket.id);
  });
});

server.listen(PORT, () => {
  console.log(`Maze multiplayer server running at http://localhost:${PORT}`);
});
