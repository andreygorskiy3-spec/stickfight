const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const http = createServer(app);
const io = new Server(http);

app.use(express.static(path.join(__dirname, '../client')));

const MAX_PLAYERS = 5;
const PLAYER_SPEED = 5;
const MAP_W = 900, MAP_H = 550;

const COLORS = ['#e74c3c','#3498db','#2ecc71','#f39c12','#9b59b6'];
const NAMES_DEFAULT = ['Red','Blue','Green','Orange','Purple'];

let players = {};
let gamePhase = 'waiting'; // waiting | fighting | roundEnd
let roundTimer = 0;
let roundInterval = null;

function startRound() {
  gamePhase = 'fighting';
  roundTimer = 60;

  // Spawn positions
  const spawns = [
    {x:100, y:275}, {x:800, y:275}, {x:450, y:100},
    {x:200, y:450}, {x:700, y:450}
  ];
  let i = 0;
  Object.values(players).forEach(p => {
    const sp = spawns[i++ % spawns.length];
    p.x = sp.x; p.y = sp.y;
    p.hp = 100; p.alive = true;
    p.vx = 0; p.vy = 0;
    p.attacking = false; p.attackTimer = 0;
    p.hitCooldown = 0;
  });

  io.emit('roundStart', { players: sanitize(players) });

  if (roundInterval) clearInterval(roundInterval);
  roundInterval = setInterval(() => {
    roundTimer--;

    // Update physics
    Object.values(players).forEach(p => {
      if (!p.alive) return;
      p.x = Math.max(20, Math.min(MAP_W - 20, p.x + p.vx));
      p.y = Math.max(20, Math.min(MAP_H - 20, p.y + p.vy));
      p.vx *= 0.85;
      p.vy *= 0.85;
      if (p.attackTimer > 0) p.attackTimer--;
      else p.attacking = false;
      if (p.hitCooldown > 0) p.hitCooldown--;
    });

    // Check win
    const alive = Object.values(players).filter(p => p.alive);
    if (alive.length <= 1 || roundTimer <= 0) {
      clearInterval(roundInterval);
      roundInterval = null;
      gamePhase = 'roundEnd';
      const winner = alive.length === 1 ? alive[0] : null;
      if (winner) winner.score = (winner.score || 0) + 1;
      io.emit('roundEnd', {
        winner: winner ? winner.id : null,
        winnerName: winner ? winner.name : 'Draw!',
        players: sanitize(players)
      });
      setTimeout(() => {
        if (Object.keys(players).length >= 1) startRound();
        else gamePhase = 'waiting';
      }, 4000);
    } else {
      io.emit('tick', { players: sanitize(players), timer: roundTimer });
    }
  }, 100);
}

function sanitize(ps) {
  const out = {};
  Object.entries(ps).forEach(([id, p]) => {
    out[id] = { id:p.id, name:p.name, color:p.color, x:p.x, y:p.y, hp:p.hp, alive:p.alive, score:p.score||0, attacking:p.attacking, dir:p.dir||1, attackAngle:p.attackAngle||0 };
  });
  return out;
}

io.on('connection', socket => {
  console.log('+ connect', socket.id);

  socket.on('join', ({ name }) => {
    if (Object.keys(players).length >= MAX_PLAYERS) {
      socket.emit('full'); return;
    }
    const idx = Object.keys(players).length;
    players[socket.id] = {
      id: socket.id,
      name: (name||'').trim().slice(0,16) || NAMES_DEFAULT[idx],
      color: COLORS[idx],
      x: 100 + idx * 150, y: 275,
      hp: 100, alive: true,
      vx: 0, vy: 0,
      score: 0,
      attacking: false, attackTimer: 0,
      hitCooldown: 0, dir: 1, attackAngle: 0
    };

    socket.emit('joined', {
      id: socket.id,
      players: sanitize(players),
      phase: gamePhase,
      timer: roundTimer
    });
    socket.broadcast.emit('playerJoined', { players: sanitize(players) });

    if (gamePhase === 'waiting' && Object.keys(players).length >= 1) {
      setTimeout(() => { if (Object.keys(players).length >= 1) startRound(); }, 2000);
    }
  });

  socket.on('input', ({ dx, dy, attack }) => {
    const p = players[socket.id];
    if (!p || !p.alive || gamePhase !== 'fighting') return;

    if (dx !== 0 || dy !== 0) {
      const len = Math.sqrt(dx*dx + dy*dy) || 1;
      p.vx = (dx/len) * PLAYER_SPEED;
      p.vy = (dy/len) * PLAYER_SPEED;
      if (dx !== 0) p.dir = dx > 0 ? 1 : -1;
    }

    if (attack && !p.attacking && p.attackTimer === 0) {
      p.attacking = true;
      p.attackTimer = 8;
      p.attackAngle = Math.atan2(dy || 0, dx || p.dir);

      // Hit detection
      Object.values(players).forEach(other => {
        if (other.id === p.id || !other.alive || other.hitCooldown > 0) return;
        const ddx = other.x - p.x, ddy = other.y - p.y;
        const dist = Math.sqrt(ddx*ddx + ddy*ddy);
        if (dist < 80) {
          other.hp -= 25;
          other.hitCooldown = 5;
          // Knockback
          const nx = ddx/dist, ny = ddy/dist;
          other.vx += nx * 12;
          other.vy += ny * 12;
          if (other.hp <= 0) {
            other.hp = 0;
            other.alive = false;
          }
          io.emit('hit', { attacker: p.id, victim: other.id, hp: other.hp });
        }
      });
    }
  });

  socket.on('disconnect', () => {
    delete players[socket.id];
    io.emit('playerLeft', { id: socket.id, players: sanitize(players) });
    if (Object.keys(players).length === 0) {
      if (roundInterval) clearInterval(roundInterval);
      roundInterval = null;
      gamePhase = 'waiting';
    }
    console.log('- disconnect', socket.id);
  });
});

const PORT = process.env.PORT || 3000;
http.listen(PORT, () => console.log('StickFight running on port', PORT));
