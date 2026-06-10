(() => {
  // Vision radius in tiles (fog-of-war). Try 2.5 for harder, 4.5 for easier.
  const VISION_TILES = 1.5;

  const socket = io();
  const lobby = document.getElementById('lobby');
  const statusEl = document.getElementById('status');
  const hudEl = document.getElementById('hud');
  const joinBtn = document.getElementById('joinBtn');
  const spectateBtn = document.getElementById('spectateBtn');
  const roomListEl = document.getElementById('roomList');
  const spectatorBadge = document.getElementById('spectatorBadge');
  const visionToggle = document.getElementById('visionToggle');
  const nameInput = document.getElementById('nameInput');
  const restartBtn = document.getElementById('restartBtn');

  function updateHud() {
    if (!hudEl) return;
    const total = state.keyTotal || 0;
    if (total === 0) { hudEl.innerHTML = ''; return; }

    if (state.isSpectator) {
      const parts = [];
      for (const pid in state.players) {
        const p = state.players[pid];
        const got = (state.collected[pid] || []).length;
        const done = got === total;
        parts.push(
          `<span class="pill" style="color:${p.color};font-weight:bold;">` +
          `🗝️ ${escapeHtml(p.name)}: ${got}/${total}` +
          `${done ? ' <span class="unlocked">→ 🏁</span>' : ''}` +
          `</span>`
        );
      }
      parts.push(`<span class="pill opp">👀 ${state.spectatorCount || 1} penonton</span>`);
      hudEl.innerHTML = parts.join('');
      return;
    }

    if (!state.selfId) { hudEl.innerHTML = ''; return; }
    const myCount = (state.collected[state.selfId] || []).length;
    let oppCount = 0;
    let oppName = 'Lawan';
    for (const pid in state.players) {
      if (pid === state.selfId) continue;
      oppCount = (state.collected[pid] || []).length;
      oppName = state.players[pid].name || 'Lawan';
      break;
    }
    const youDone = myCount === total;
    const tail = state.spectatorCount > 0 ? ` <span class="opp">• 👀 ${state.spectatorCount}</span>` : '';
    hudEl.innerHTML =
      `<span class="pill you">🗝️ Kamu: ${myCount}/${total}${youDone ? ' <span class="unlocked">→ 🏁 terbuka!</span>' : ''}</span>` +
      `<span class="pill opp">🗝️ ${escapeHtml(oppName)}: ${oppCount}/${total}</span>` +
      tail;
  }

//  Preset  │ COLS │ ROWS │ TILE │ Canvas (px) │       Kesan        │
//├─────────┼──────┼──────┼──────┼─────────────┼────────────────────┤
//│ Default │ 21   │ 15   │ 32   │ 672 × 480   │ Cepat, ~30 detik   │
//├─────────┼──────┼──────┼──────┼─────────────┼────────────────────┤
//│ Sedang  │ 31   │ 21   │ 28   │ 868 × 588   │ Menantang          │
//├─────────┼──────┼──────┼──────┼─────────────┼────────────────────┤
//│ Besar   │ 41   │ 29   │ 24   │ 984 × 696   │ Eksplorasi panjang │
//├─────────┼──────┼──────┼──────┼─────────────┼────────────────────┤
//│ Raksasa │ 51   │ 35   │ 20   │ 1020 × 700  │ Hardcore           │
//

  let phaserGame = null;
  let sceneRef = null;
  let state = {
    selfId: null,
    maze: null,
    goal: null,
    tile: 20,
    cols: 51,
    rows: 35,
    players: {},
    keys: [],
    keyTotal: 3,
    collected: {}, // playerId -> array of keyIds
    started: false,
    gameOver: false,
    isSpectator: false,
    spectatorCount: 0,
    spectatorVisionMode: 'fog' // 'fog' = union of both players' vision, 'map' = full reveal
  };

  joinBtn.addEventListener('click', () => {
    const name = nameInput.value.trim() || 'Player';
    socket.emit('joinGame', { name });
    lobby.style.display = 'none';
    statusEl.textContent = 'Menunggu lawan...';
  });

  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') joinBtn.click();
  });

  restartBtn.addEventListener('click', () => {
    socket.emit('restart');
    restartBtn.style.display = 'none';
  });

  spectateBtn.addEventListener('click', () => {
    socket.emit('listRooms');
    roomListEl.style.display = 'block';
    roomListEl.innerHTML = '<div class="empty">Memuat daftar room...</div>';
  });

  function updateVisionToggleLabel() {
    if (!visionToggle) return;
    visionToggle.textContent = state.spectatorVisionMode === 'fog' ? '🌫️ Vision' : '🗺️ Map';
  }

  if (visionToggle) {
    visionToggle.addEventListener('click', () => {
      if (!state.isSpectator) return;
      state.spectatorVisionMode = state.spectatorVisionMode === 'fog' ? 'map' : 'fog';
      updateVisionToggleLabel();
      if (sceneRef) sceneRef.rebuild();
    });
  }

  function renderRoomList(rooms) {
    if (!rooms.length) {
      roomListEl.innerHTML = '<div class="empty">Belum ada game berlangsung.<br>Coba refresh sebentar lagi.</div>' +
        '<button class="secondary" id="refreshRooms" style="margin-top:8px;">🔄 Refresh</button>';
    } else {
      const html = rooms.map(r => {
        const names = r.players.map(p => `<b style="color:${p.color}">${escapeHtml(p.name)}</b>`).join(' vs ');
        const status = r.finished ? '🏆 Selesai' : (r.started ? '🎮 Berlangsung' : '⏳ Menunggu');
        const progress = r.players.map(p => `${escapeHtml(p.name)} ${p.keys}/${r.keyTotal}`).join(' • ');
        return `<div class="room" data-room="${r.id}">
          <div>${names || '(kosong)'}</div>
          <div class="meta">${status} • 🗝️ ${progress} • 👀 ${r.spectators}</div>
        </div>`;
      }).join('') + '<button class="secondary" id="refreshRooms" style="margin-top:8px;">🔄 Refresh</button>';
      roomListEl.innerHTML = html;
    }
    roomListEl.querySelectorAll('.room').forEach(el => {
      el.addEventListener('click', () => {
        socket.emit('spectateGame', { roomId: el.dataset.room });
      });
    });
    const refreshBtn = document.getElementById('refreshRooms');
    if (refreshBtn) refreshBtn.addEventListener('click', () => socket.emit('listRooms'));
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  socket.on('roomList', ({ rooms }) => {
    renderRoomList(rooms);
  });

  socket.on('spectateError', ({ message }) => {
    roomListEl.innerHTML = `<div class="empty">${escapeHtml(message)}</div>` +
      '<button class="secondary" id="refreshRooms" style="margin-top:8px;">🔄 Refresh</button>';
    const refreshBtn = document.getElementById('refreshRooms');
    if (refreshBtn) refreshBtn.addEventListener('click', () => socket.emit('listRooms'));
  });

  socket.on('spectateInit', (data) => {
    state.isSpectator = true;
    state.selfId = null;
    state.maze = data.maze;
    state.goal = data.goal;
    state.tile = data.tile;
    state.cols = data.cols;
    state.rows = data.rows;
    state.players = data.players;
    state.keys = data.keys || [];
    state.keyTotal = data.keyTotal || state.keys.length;
    state.collected = data.collected || {};
    state.started = data.started;
    state.gameOver = !!data.winnerId;
    spectatorBadge.classList.add('shown');
    lobby.style.display = 'none';
    updateVisionToggleLabel();
    statusEl.textContent = data.started
      ? '👀 Kamu sedang menonton game ini'
      : '👀 Menunggu pemain memulai...';
    updateHud();
    startPhaser();
  });

  socket.on('spectatorCount', ({ count }) => {
    state.spectatorCount = count;
    updateHud();
  });

  socket.on('init', (data) => {
    state.selfId = data.selfId;
    state.maze = data.maze;
    state.goal = data.goal;
    state.tile = data.tile;
    state.cols = data.cols;
    state.rows = data.rows;
    state.players = data.players;
    state.keys = data.keys || [];
    state.keyTotal = data.keyTotal || state.keys.length;
    state.collected = data.collected || {};
    state.gameOver = false;
    updateHud();
    startPhaser();
  });

  socket.on('waiting', ({ count }) => {
    statusEl.textContent = `Menunggu pemain lain... (${count}/2)`;
  });

  socket.on('playerJoined', (player) => {
    state.players[player.id] = player;
    if (sceneRef) sceneRef.addPlayerSprite(player);
  });

  socket.on('gameStart', ({ players }) => {
    state.players = players;
    state.started = true;
    state.gameOver = false;
    statusEl.textContent = state.isSpectator
      ? '👀 Game dimulai — selamat menonton!'
      : '🎮 Game dimulai! Kumpulkan 🗝️ lalu menuju 🏁';
    if (sceneRef) sceneRef.syncAllPlayers();
  });

  socket.on('playerMoved', ({ id, x, y }) => {
    if (state.players[id]) {
      state.players[id].x = x;
      state.players[id].y = y;
      if (sceneRef) sceneRef.movePlayer(id, x, y);
    }
  });

  socket.on('gameOver', ({ winnerId, winnerName }) => {
    state.gameOver = true;
    if (state.isSpectator) {
      statusEl.innerHTML = `🏆 <b>${escapeHtml(winnerName)} menang!</b> Menunggu pemain mulai lagi...`;
    } else {
      const isMe = winnerId === state.selfId;
      statusEl.innerHTML = isMe
        ? `🏆 <b>Kamu MENANG!</b> Selamat ${escapeHtml(winnerName)}!`
        : `😢 <b>${escapeHtml(winnerName)} menang!</b> Coba lagi yuk.`;
      restartBtn.style.display = 'inline-block';
    }
    if (sceneRef) sceneRef.flashWinner(winnerId);
  });

  socket.on('playerLeft', ({ id }) => {
    const leftName = state.players[id] ? state.players[id].name : 'Pemain';
    if (sceneRef) sceneRef.removePlayerSprite(id);
    delete state.players[id];
    if (!state.gameOver) {
      statusEl.textContent = state.isSpectator
        ? `👀 ${leftName} keluar. Menunggu pemain lain...`
        : 'Lawan keluar. Menunggu pemain lain...';
      state.started = false;
    }
    updateHud();
  });

  socket.on('restart', ({ maze, goal, players, keys, collected }) => {
    state.maze = maze;
    state.goal = goal;
    state.players = players;
    state.keys = keys || [];
    state.collected = collected || {};
    state.gameOver = false;
    state.started = true;
    statusEl.textContent = state.isSpectator
      ? '👀 Ronde baru dimulai — selamat menonton!'
      : '🎮 Game dimulai! Kumpulkan 🗝️ lalu menuju 🏁';
    updateHud();
    if (sceneRef) sceneRef.rebuild();
  });

  socket.on('keyCollected', ({ playerId, keyId, count, total }) => {
    if (!state.collected[playerId]) state.collected[playerId] = [];
    if (!state.collected[playerId].includes(keyId)) state.collected[playerId].push(keyId);
    state.keyTotal = total;
    updateHud();
    if (sceneRef) sceneRef.onKeyCollected(playerId, keyId);
  });

  // ===== Phaser =====
  function startPhaser() {
    if (phaserGame) {
      phaserGame.destroy(true);
      phaserGame = null;
    }
    const width = state.cols * state.tile;
    const height = state.rows * state.tile;

    phaserGame = new Phaser.Game({
      type: Phaser.AUTO,
      width,
      height,
      parent: 'game',
      backgroundColor: '#0f172a',
      scene: { create, update }
    });
  }

  function create() {
    sceneRef = this;
    this.playerSprites = {};
    this.labels = {};
    this.lastMoveTime = 0;
    this.moveCooldown = 130;

    drawMaze(this);
    drawGoal(this);
    drawKeys(this);

    this.addPlayerSprite = addPlayerSprite.bind(this);
    for (const id in state.players) {
      this.addPlayerSprite(state.players[id]);
    }

    // Fog: players always see fog (self vision). Spectators see fog only if
    // Vision mode is active (union of both players' visions).
    if (!state.isSpectator || state.spectatorVisionMode === 'fog') {
      drawFog(this);
    }

    this.movePlayer = (id, x, y) => {
      const sprite = this.playerSprites[id];
      if (!sprite) return;
      const tx = x * state.tile + state.tile / 2;
      const ty = y * state.tile + state.tile / 2;
      this.tweens.add({
        targets: [sprite, this.labels[id]],
        x: (target) => target === this.labels[id] ? tx : tx,
        y: (target) => target === this.labels[id] ? ty - state.tile / 2 - 6 : ty,
        duration: 100,
        ease: 'Power1'
      });
    };

    this.removePlayerSprite = (id) => {
      if (this.playerSprites[id]) {
        this.playerSprites[id].destroy();
        delete this.playerSprites[id];
      }
      if (this.labels[id]) {
        this.labels[id].destroy();
        delete this.labels[id];
      }
    };

    this.addPlayerSprite = addPlayerSprite.bind(this);

    this.syncAllPlayers = () => {
      for (const id in state.players) {
        if (!this.playerSprites[id]) this.addPlayerSprite(state.players[id]);
        const p = state.players[id];
        const sprite = this.playerSprites[id];
        if (sprite) {
          sprite.x = p.x * state.tile + state.tile / 2;
          sprite.y = p.y * state.tile + state.tile / 2;
          if (this.labels[id]) {
            this.labels[id].x = sprite.x;
            this.labels[id].y = sprite.y - state.tile / 2 - 6;
          }
        }
      }
    };

    this.flashWinner = (winnerId) => {
      const sprite = this.playerSprites[winnerId];
      if (!sprite) return;
      this.tweens.add({
        targets: sprite,
        scale: 1.8,
        yoyo: true,
        repeat: 4,
        duration: 200,
        ease: 'Sine.easeInOut'
      });
    };

    this.rebuild = () => {
      this.children.removeAll();
      this.playerSprites = {};
      this.labels = {};
      this.keySprites = {};
      drawMaze(this);
      drawGoal(this);
      drawKeys(this);
      for (const id in state.players) this.addPlayerSprite(state.players[id]);
      if (!state.isSpectator || state.spectatorVisionMode === 'fog') drawFog(this);
    };

    // Input
    this.cursors = this.input.keyboard.createCursorKeys();
    this.wasd = this.input.keyboard.addKeys({
      up: Phaser.Input.Keyboard.KeyCodes.W,
      down: Phaser.Input.Keyboard.KeyCodes.S,
      left: Phaser.Input.Keyboard.KeyCodes.A,
      right: Phaser.Input.Keyboard.KeyCodes.D
    });
  }

  function addPlayerSprite(player) {
    const tx = player.x * state.tile + state.tile / 2;
    const ty = player.y * state.tile + state.tile / 2;
    const colorNum = Phaser.Display.Color.HexStringToColor(player.color).color;
    const circle = this.add.circle(tx, ty, state.tile / 2 - 4, colorNum);
    circle.setStrokeStyle(2, 0xffffff);
    this.playerSprites[player.id] = circle;

    const label = this.add.text(tx, ty - state.tile / 2 - 6, player.name, {
      fontFamily: 'sans-serif',
      fontSize: '12px',
      color: '#ffffff',
      stroke: '#000',
      strokeThickness: 3
    }).setOrigin(0.5, 0.5);
    this.labels[player.id] = label;
  }

  function drawMaze(scene) {
    const t = state.tile;
    const g = scene.add.graphics();
    for (let y = 0; y < state.rows; y++) {
      for (let x = 0; x < state.cols; x++) {
        if (state.maze[y][x] === 1) {
          g.fillStyle(0x1e293b, 1);
          g.fillRect(x * t, y * t, t, t);
          g.lineStyle(1, 0x334155, 1);
          g.strokeRect(x * t, y * t, t, t);
        } else {
          g.fillStyle(0x0f172a, 1);
          g.fillRect(x * t, y * t, t, t);
        }
      }
    }
  }

  function fogVisionSourceIds() {
    // Spectator (Vision mode): both players cast visibility.
    // Player: only self casts visibility.
    if (state.isSpectator) return Object.keys(state.players);
    return state.selfId ? [state.selfId] : [];
  }

  function drawFog(scene) {
    const w = state.cols * state.tile;
    const h = state.rows * state.tile;

    scene.fog = scene.add.graphics();
    scene.fog.fillStyle(0x000000, 1);
    scene.fog.fillRect(0, 0, w, h);
    scene.fog.setDepth(1000);

    scene.fogMask = scene.make.graphics({ add: false });

    scene.updateFogMask = () => {
      const radius = state.tile * VISION_TILES;
      scene.fogMask.clear();
      scene.fogMask.fillStyle(0xffffff);
      for (const sid of fogVisionSourceIds()) {
        const sprite = scene.playerSprites[sid];
        if (!sprite) continue;
        scene.fogMask.fillCircle(sprite.x, sprite.y, radius);
      }
    };
    scene.updateFogMask();

    const mask = scene.fogMask.createGeometryMask();
    mask.invertAlpha = true;
    scene.fog.setMask(mask);

    // Lift sprites & labels of every vision source above fog so they stay visible
    for (const sid of fogVisionSourceIds()) {
      if (scene.playerSprites[sid]) scene.playerSprites[sid].setDepth(1001);
      if (scene.labels[sid]) scene.labels[sid].setDepth(1001);
    }
  }

  function selfHasAllKeys() {
    if (state.isSpectator) return true; // goal always shown as 🏁 for spectators
    const got = state.collected[state.selfId] || [];
    return got.length >= (state.keyTotal || 0) && state.keyTotal > 0;
  }

  function drawGoal(scene) {
    const t = state.tile;
    const gx = state.goal.x * t + t / 2;
    const gy = state.goal.y * t + t / 2;
    const unlocked = selfHasAllKeys();
    const color = unlocked ? 0x22c55e : 0x64748b;

    const flag = scene.add.circle(gx, gy, t / 2 - 6, color);
    flag.setStrokeStyle(2, 0xffffff);
    scene.goalCircle = flag;
    scene.goalIcon = scene.add.text(gx, gy, unlocked ? '🏁' : '🔒', {
      fontSize: Math.floor(t * 0.55) + 'px'
    }).setOrigin(0.5, 0.5);

    scene.tweens.add({
      targets: flag,
      scale: unlocked ? 1.25 : 1.08,
      yoyo: true,
      repeat: -1,
      duration: unlocked ? 700 : 1100,
      ease: 'Sine.easeInOut'
    });

    scene.refreshGoal = () => {
      const unlockedNow = selfHasAllKeys();
      const newColor = unlockedNow ? 0x22c55e : 0x64748b;
      scene.goalCircle.fillColor = newColor;
      scene.goalIcon.setText(unlockedNow ? '🏁' : '🔒');
    };
  }

  function drawKeys(scene) {
    const t = state.tile;
    scene.keySprites = {};
    const myCollected = new Set(state.collected[state.selfId] || []);
    for (const k of state.keys) {
      const kx = k.x * t + t / 2;
      const ky = k.y * t + t / 2;
      const ring = scene.add.circle(kx, ky, t / 2 - 7, 0xfacc15);
      ring.setStrokeStyle(2, 0xffffff);
      const icon = scene.add.text(kx, ky, '🗝️', {
        fontSize: Math.floor(t * 0.5) + 'px'
      }).setOrigin(0.5, 0.5);
      const group = { ring, icon };
      scene.keySprites[k.id] = group;
      if (myCollected.has(k.id)) {
        ring.setAlpha(0.18);
        icon.setAlpha(0.25);
      } else {
        scene.tweens.add({
          targets: ring,
          scale: 1.2,
          yoyo: true,
          repeat: -1,
          duration: 600,
          ease: 'Sine.easeInOut'
        });
      }
    }

    scene.onKeyCollected = (playerId, keyId) => {
      // Players see only their own pickups fade. Spectators see any pickup fade.
      if (!state.isSpectator && playerId !== state.selfId) return;
      const g = scene.keySprites[keyId];
      if (g) {
        scene.tweens.killTweensOf(g.ring);
        scene.tweens.add({
          targets: [g.ring, g.icon],
          alpha: 0.2,
          scale: 0.5,
          duration: 250,
          ease: 'Power1',
          onComplete: () => {
            g.ring.setScale(1);
            g.icon.setScale(1);
          }
        });
      }
      if (scene.refreshGoal) scene.refreshGoal();
    };
  }

  function update(time) {
    if (this.updateFogMask) this.updateFogMask();
    if (state.isSpectator) return;
    if (!state.started || state.gameOver) return;
    if (time - this.lastMoveTime < this.moveCooldown) return;

    const me = state.players[state.selfId];
    if (!me) return;

    let dx = 0, dy = 0;
    if (this.cursors.left.isDown || this.wasd.left.isDown) dx = -1;
    else if (this.cursors.right.isDown || this.wasd.right.isDown) dx = 1;
    else if (this.cursors.up.isDown || this.wasd.up.isDown) dy = -1;
    else if (this.cursors.down.isDown || this.wasd.down.isDown) dy = 1;

    if (dx === 0 && dy === 0) return;

    const nx = me.x + dx;
    const ny = me.y + dy;
    if (nx < 0 || ny < 0 || nx >= state.cols || ny >= state.rows) return;
    if (state.maze[ny][nx] === 1) return;

    // Optimistic local update, server will confirm
    me.x = nx;
    me.y = ny;
    const sprite = this.playerSprites[state.selfId];
    if (sprite) {
      const tx = nx * state.tile + state.tile / 2;
      const ty = ny * state.tile + state.tile / 2;
      this.tweens.add({
        targets: sprite,
        x: tx, y: ty,
        duration: 100,
        ease: 'Power1'
      });
      const lbl = this.labels[state.selfId];
      if (lbl) this.tweens.add({ targets: lbl, x: tx, y: ty - state.tile / 2 - 6, duration: 100 });
    }
    socket.emit('move', { x: nx, y: ny });
    this.lastMoveTime = time;
  }
})();
