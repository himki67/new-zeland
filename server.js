const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QUESTIONS = require('./questions.json');
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true }, pingInterval: 25000, pingTimeout: 20000 });
const rooms = new Map();
const MAX_PLAYERS = 24;
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size, questions: QUESTIONS.length }));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
const clean = (v, fallback='Игрок') => String(v || fallback).trim().replace(/[<>]/g,'').slice(0,24) || fallback;
const safeQuestion = (q, reveal=false) => ({ text:q[0], textRu:q[4] || '', options:q[1], explanation:q[3], ...(reveal ? {correct:q[2]} : {}) });
function state(r) {
  const current = r.order[r.index];
  const answered = r.players.filter(p => p.answer !== null).length;
  return {
    code:r.code, phase:r.phase, hostId:r.hostId,
    players:r.players.map(p=>({id:p.id,name:p.name,team:p.team,score:p.score,answered:p.answer!==null})),
    index:r.index, total:r.order.length, answered, currentQuestion: current === undefined ? null : safeQuestion(QUESTIONS[current], r.phase==='reveal'||r.phase==='finished'),
    lastAnswers:r.phase==='reveal'||r.phase==='finished' ? r.players.map(p=>({id:p.id,name:p.name,team:p.team,answer:p.answer,correct:p.answer===QUESTIONS[current]?.[2]})) : [],
    teamScores:[0,1].map(t=>r.players.filter(p=>p.team===t).reduce((n,p)=>n+p.score,0)),
    isHostCanStart:r.players.length>=2 && r.phase==='lobby'
  };
}
function send(r) { io.to(r.code).emit('state', state(r)); }
function nextQuestion(r) {
  if (r.phase !== 'reveal') return;
  if (r.index >= r.order.length-1) r.phase='finished';
  else { r.index++; r.players.forEach(p=>p.answer=null); r.phase='question'; }
  send(r);
}
io.on('connection', socket => {
  socket.on('create', ({name}={}) => {
    let code; do { code=String(100000+crypto.randomInt(900000)); } while(rooms.has(code));
    const r={code,hostId:socket.id,players:[{id:socket.id,name:clean(name,'Ведущий'),team:0,score:0,answer:null}],order:[],index:0,phase:'lobby',timer:null};
    rooms.set(code,r); socket.join(code); socket.data.code=code; socket.emit('created',{code}); send(r);
  });
  socket.on('join', ({code,name}={}) => {
    const c=String(code||'').replace(/\D/g,''); const r=rooms.get(c);
    if(!r || r.phase!=='lobby' || r.players.length>=MAX_PLAYERS){socket.emit('errorMessage',{message:'Лобби не найдено, игра уже началась или достигнут лимит игроков.'});return;}
    if(r.players.some(p=>p.id===socket.id)) return;
    const team = r.players.filter(p=>p.team===0).length <= r.players.filter(p=>p.team===1).length ? 0 : 1;
    r.players.push({id:socket.id,name:clean(name),team,score:0,answer:null});
    socket.join(c); socket.data.code=c; socket.emit('joined',{code:c}); send(r);
  });
  socket.on('start', ({count}={}) => {
    const r=rooms.get(socket.data.code); if(!r || r.hostId!==socket.id || r.phase!=='lobby' || r.players.length<2) return;
    const n=Math.max(5,Math.min(40,Number(count)||10));
    r.order=Array.from({length:QUESTIONS.length},(_,i)=>i).sort(()=>Math.random()-.5).slice(0,n);
    r.index=0; r.players.forEach(p=>{p.score=0;p.answer=null;}); r.phase='question'; send(r);
  });
  socket.on('answer', ({choice}={}) => {
    const r=rooms.get(socket.data.code); if(!r || r.phase!=='question' || !Number.isInteger(choice)) return;
    const p=r.players.find(x=>x.id===socket.id); if(!p || p.answer!==null || choice<0 || choice>3) return;
    p.answer=choice; if(choice===QUESTIONS[r.order[r.index]][2]) p.score++;
    if(r.players.every(x=>x.answer!==null)) { r.phase='reveal'; send(r); r.timer=setTimeout(()=>nextQuestion(r),3200); }
    else send(r);
  });
  socket.on('reveal', () => {
    const r=rooms.get(socket.data.code); if(!r || r.hostId!==socket.id || r.phase!=='question') return;
    r.phase='reveal'; send(r); r.timer=setTimeout(()=>nextQuestion(r),3200);
  });
  socket.on('next', () => {
    const r=rooms.get(socket.data.code); if(!r || r.hostId!==socket.id || r.phase!=='reveal') return;
    if(r.timer) clearTimeout(r.timer); nextQuestion(r);
  });
  socket.on('disconnect', () => {
    const code=socket.data.code, r=rooms.get(code); if(!r) return;
    r.players=r.players.filter(p=>p.id!==socket.id);
    if(!r.players.length){if(r.timer)clearTimeout(r.timer);rooms.delete(code);return;}
    if(r.hostId===socket.id){r.hostId=r.players[0].id;io.to(code).emit('notice','Ведущий вышел. Ведущим стал '+r.players[0].name+'.');}
    if(r.phase==='question' && r.players.every(p=>p.answer!==null)){r.phase='reveal';send(r);r.timer=setTimeout(()=>nextQuestion(r),2500);} else send(r);
  });
});
const port=process.env.PORT||3000; server.listen(port,'0.0.0.0',()=>console.log(`Aotearoa Quest online on ${port}`));
