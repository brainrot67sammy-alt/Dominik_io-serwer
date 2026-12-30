const http = require("http");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 3000;
const ARENA_W = 1400;
const ARENA_H = 1000;
const SEG_SPACING = 9;
const BASE_SPEED = 4.2;
const BOOST_SPEED = 7.4;
const COLORS = ["#22d3ee", "#a78bfa", "#22c55e", "#f59e0b", "#ec4899", "#38bdf8", "#f97316"];

const rooms = new Map();

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function spawnFood(count = 1) {
  const palette = ["#22d3ee", "#a78bfa", "#22c55e", "#f59e0b", "#f43f5e", "#38bdf8"];
  const items = [];
  for (let i = 0; i < count; i++) {
    items.push({
      id: crypto.randomBytes(4).toString("hex"),
      x: 60 + Math.random() * (ARENA_W - 120),
      y: 60 + Math.random() * (ARENA_H - 120),
      val: Math.random() < 0.15 ? 3 : 1,
      color: palette[Math.floor(Math.random() * palette.length)]
    });
  }
  return items;
}

function getOrCreateRoom(rawCode) {
  let code = String(rawCode || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  if (!code) {
    do { code = makeCode(); } while (rooms.has(code));
  }
  if (!rooms.has(code)) {
    rooms.set(code, { code, players: new Map(), food: spawnFood(75) });
  }
  return rooms.get(code);
}

function createSnake(id, name, color) {
  const cx = 250 + Math.random() * (ARENA_W - 500);
  const cy = 200 + Math.random() * (ARENA_H - 400);
  const angle = Math.random() * Math.PI * 2;
  const segments = [];
  for (let i = 0; i < 14; i++) {
    segments.push({ x: cx - Math.cos(angle) * i * SEG_SPACING, y: cy - Math.sin(angle) * i * SEG_SPACING });
  }
  return { id, name: String(name || "Gracz").slice(0, 18), color, angle, targetAngle: angle, boost: false, score: 0, alive: true, segments };
}

function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (url.pathname === "/join") {
    const code = (url.searchParams.get("code") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    const serverParam = url.searchParams.get("server") || `${url.protocol}//${url.host}`;
    const intentUrl = `intent://gra.example.com/join?server=${encodeURIComponent(serverParam)}&code=${encodeURIComponent(code)}#Intent;scheme=https;package=pl.snakeroom.game;end`;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <body style="font-family:system-ui;background:#050811;color:#f8fafc;padding:24px;">
      <h2>Dominik_io — pokój ${code}</h2>
      <p><a style="color:#22d3ee" href="${intentUrl}">Otwórz w aplikacji Dominik_io</a></p>
      <script>location.href = ${JSON.stringify(intentUrl)};</script></body></html>`);
    return;
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ ok: true, app: "Dominik_io", rooms: rooms.size }));
});

const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (ws) => {
  let currentRoom = null;
  let playerId = null;

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }

    if (msg.type === "join") {
      currentRoom = getOrCreateRoom(msg.code);
      playerId = crypto.randomBytes(4).toString("hex");
      const color = COLORS[currentRoom.players.size % COLORS.length];
      currentRoom.players.set(playerId, { ws, snake: createSnake(playerId, msg.name, color) });
      ws.send(JSON.stringify({ type: "joined", id: playerId, code: currentRoom.code }));
      return;
    }

    if (!currentRoom || !playerId) return;
    const entry = currentRoom.players.get(playerId);
    if (!entry) return;

    if (msg.type === "input" && entry.snake.alive) {
      entry.snake.targetAngle = Number(msg.angle) || 0;
      entry.snake.boost = Boolean(msg.boost);
    } else if (msg.type === "respawn") {
      entry.snake = createSnake(playerId, entry.snake.name, entry.snake.color);
    }
  });

  ws.on("close", () => {
    if (currentRoom && playerId) {
      currentRoom.players.delete(playerId);
      if (currentRoom.players.size === 0) rooms.delete(currentRoom.code);
    }
  });
});

setInterval(() => {
  for (const [code, room] of rooms.entries()) {
    if (room.players.size === 0) { rooms.delete(code); continue; }
    if (room.food.length < 65) room.food.push(...spawnFood(65 - room.food.length));
    const aliveSnakes = [];
    for (const entry of room.players.values()) {
      const s = entry.snake;
      if (!s.alive) continue;
      let diff = s.targetAngle - s.angle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      s.angle += Math.max(-0.22, Math.min(0.22, diff));
      const canBoost = s.boost && s.segments.length > 10;
      const speed = canBoost ? BOOST_SPEED : BASE_SPEED;
      const head = s.segments[0];
      const nextHead = { x: head.x + Math.cos(s.angle) * speed, y: head.y + Math.sin(s.angle) * speed };
      if (nextHead.x < 16 || nextHead.x > ARENA_W - 16 || nextHead.y < 16 || nextHead.y > ARENA_H - 16) {
        s.alive = false; continue;
      }
      const newSegs = [nextHead];
      for (let i = 1; i < s.segments.length; i++) {
        const prev = newSegs[i - 1], cur = s.segments[i], d = dist(prev, cur);
        const k = d > SEG_SPACING ? SEG_SPACING / d : 1;
        newSegs.push({ x: prev.x + (cur.x - prev.x) * k, y: prev.y + (cur.y - prev.y) * k });
      }
      s.segments = newSegs;
      for (let i = room.food.length - 1; i >= 0; i--) {
        const f = room.food[i];
        if (dist(nextHead, f) < 20) {
          s.score += f.val;
          const grow = Math.min(3, f.val);
          for (let g = 0; g < grow; g++) s.segments.push({ ...s.segments[s.segments.length - 1] });
          room.food.splice(i, 1);
        }
      }
      aliveSnakes.push(s);
    }
    for (const s of aliveSnakes) {
      const head = s.segments[0];
      for (const other of aliveSnakes) {
        if (other.id === s.id) continue;
        for (let i = 0; i < other.segments.length; i++) {
          if (dist(head, other.segments[i]) < 13) {
            s.alive = false;
            for (let k = 0; k < s.segments.length; k += 2) {
              const seg = s.segments[k];
              room.food.push({ id: crypto.randomBytes(4).toString("hex"), x: seg.x, y: seg.y, val: 2, color: s.color });
            }
            break;
          }
        }
        if (!s.alive) break;
      }
    }
    const leaderboard = [...room.players.values()]
      .map((p) => ({ id: p.snake.id, name: p.snake.name, score: p.snake.score, alive: p.snake.alive }))
      .sort((a, b) => b.score - a.score).slice(0, 10);
    const snakesPayload = [...room.players.values()].map((p) => ({
      id: p.snake.id, name: p.snake.name, color: p.snake.color, score: p.snake.score, alive: p.snake.alive, segments: p.snake.segments
    }));
    const packet = JSON.stringify({ type: "state", code, arena: { w: ARENA_W, h: ARENA_H }, food: room.food, snakes: snakesPayload, leaderboard });
    for (const p of room.players.values()) {
      if (p.ws.readyState === 1) p.ws.send(packet);
    }
  }
}, 50);

server.listen(PORT, () => console.log(`Dominik_io server listening on :${PORT}`));
