const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true }, pingInterval: 25000, pingTimeout: 20000 });
const rooms = new Map();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
const cleanName = n => String(n || 'Player').trim().slice(0, 24) || 'Player';
function publicState(r) { return { round: r.round, index: r.index, players: r.players.map(p => ({ id:p.id, name:p.name, score:p.score })), turn:r.turn, answered:r.answered, finished:r.finished, last:r.last }; }
function broadcast(r) { io.to(r.code).emit('game:state', publicState(r)); }
io.on('connection', socket => {
  socket.on('room:create', ({name} = {}) => {
    let code; do { code = String(100000 + crypto.randomInt(900000)); } while (rooms.has(code));
    const room = { code, host:socket.id, players:[{id:socket.id,name:cleanName(name),score:0}], round:[],index:0,turn:0,answered:false,finished:false,last:null };
    rooms.set(code, room); socket.join(code); socket.data.room=code; socket.emit('room:created',{code});
  });
  socket.on('room:join', ({code,name} = {}) => {
    code=String(code||'').replace(/\D/g,''); const r=rooms.get(code);
    if(!r || r.players.length>=2 || r.players.some(p=>p.id===socket.id)){socket.emit('room:error',{message:'Room not found or already full. Check the code.'});return;}
    r.players.push({id:socket.id,name:cleanName(name),score:0}); socket.join(code); socket.data.room=code;
    socket.emit('room:joined',{code,hostName:r.players[0].name}); io.to(r.host).emit('room:player',{name:r.players[1].name});
  });
  socket.on('game:start', ({code,questions} = {}) => {
    const r=rooms.get(String(code)); if(!r || r.host!==socket.id || r.players.length!==2 || !Array.isArray(questions))return;
    r.round=questions.slice(0,40).filter(q=>Array.isArray(q)&&q.length>=4&&Array.isArray(q[1])&&q[1].length===4&&Number.isInteger(q[2])&&q[2]>=0&&q[2]<4);
    if(!r.round.length)return; r.players.forEach(p=>p.score=0);r.index=0;r.turn=0;r.answered=false;r.finished=false;r.last=null;broadcast(r);
  });
  socket.on('game:answer', ({code,choice} = {}) => {
    const r=rooms.get(String(code)); if(!r||r.finished||r.answered||r.players[r.turn]?.id!==socket.id||!Number.isInteger(choice)||choice<0||choice>3)return;
    const q=r.round[r.index],ok=choice===q[2];r.answered=true;r.last={choice,ok,correct:q[2],player:r.turn};if(ok)r.players[r.turn].score++;broadcast(r);
  });
  socket.on('game:next', ({code} = {}) => {
    const r=rooms.get(String(code));if(!r||r.host!==socket.id||!r.answered||r.finished)return;
    if(r.index>=r.round.length-1)r.finished=true;else{r.index++;r.turn=(r.turn+1)%2;r.answered=false;r.last=null;}broadcast(r);
  });
  socket.on('disconnect',()=>{const code=socket.data.room,r=rooms.get(code);if(!r)return;if(r.host===socket.id){io.to(code).emit('room:closed');rooms.delete(code);}else{r.players=r.players.filter(p=>p.id!==socket.id);io.to(code).emit('room:player',{name:'Player left'});}});
});
const port=process.env.PORT||3000;server.listen(port,'0.0.0.0',()=>console.log(`Aotearoa Quest listening on ${port}`));
