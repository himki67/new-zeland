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

// All site files (index.html and milford-sound.png) are in the repository root.
app.use(express.static(__dirname));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size, questions: QUESTIONS.length }));

const clean = (v, fallback='Игрок') => String(v || fallback).trim().replace(/[<>]/g,'').slice(0,24) || fallback;
const safeQuestion = (q, reveal=false) => ({ text:q[0], textRu:q[4] || '', options:q[1], explanation:q[3], factRu:q[5] || '', ...(reveal ? {correct:q[2]} : {}) });
function state(r) {
  const current = r.order[r.index];
  const answered = r.players.filter(p => p.answer !== null).length;
  return {
    code:r.code, phase:r.phase, hostId:r.hostId, mode:r.mode,
    players:r.players.map(p=>({id:p.id,name:p.name,team:p.team,score:p.score,answered:p.answer!==null,online:p.online!==false})),
    index:r.index, total:r.order.length, answered, revealUntil:r.revealUntil||null, currentQuestion: current === undefined ? null : safeQuestion(QUESTIONS[current], r.phase==='reveal'||r.phase==='finished'),
    lastAnswers:r.phase==='reveal'||r.phase==='finished' ? r.players.map(p=>({id:p.id,name:p.name,team:p.team,answer:p.answer,correct:p.answer===QUESTIONS[current]?.[2]})) : [],
    teamScores:[0,1].map(t=>r.players.filter(p=>p.team===t).reduce((n,p)=>n+p.score,0)),
    isHostCanStart:r.players.length>=(r.mode==='solo'?1:2) && r.phase==='lobby'
  };
}
function send(r) { io.to(r.code).emit('state', state(r)); }
function nextQuestion(r) {
  if (r.phase !== 'reveal') return;
  if (r.timer) { clearTimeout(r.timer); r.timer=null; }
  r.revealUntil=null;
  if (r.index >= r.order.length-1) r.phase='finished';
  else { r.index++; r.players.forEach(p=>p.answer=null); r.phase='question'; }
  send(r);
}
io.on('connection', socket => {
  socket.on('create', ({name,mode}={}) => {
    let code; do { code=String(100000+crypto.randomInt(900000)); } while(rooms.has(code));
    const gameMode=['solo','duo','teams'].includes(mode)?mode:'duo';
    const r={code,mode:gameMode,hostId:socket.id,players:[{id:socket.id,token:crypto.randomBytes(24).toString('hex'),name:clean(name,'Ведущий'),team:0,score:0,answer:null,online:true}],order:[],index:0,phase:'lobby',timer:null};
    rooms.set(code,r); socket.join(code); socket.data.code=code; socket.emit('created',{code,token:r.players[0].token}); send(r);
  });
  socket.on('join', ({code,name}={}) => {
    const c=String(code||'').replace(/\\D/g,''); const r=rooms.get(c);
    if(!r || r.phase!=='lobby' || r.mode==='solo' || r.players.length>=(r.mode==='duo'?2:MAX_PLAYERS)){socket.emit('errorMessage',{message:!r?'Лобби не найдено.':r.mode==='solo'?'Это одиночный квиз — подключиться к нему нельзя.':'Игра уже началась или достигнут лимит игроков.'});return;}
    if(r.players.some(p=>p.id===socket.id)) return;
    const team = r.players.filter(p=>p.team===0).length <= r.players.filter(p=>p.team===1).length ? 0 : 1;
    const player={id:socket.id,token:crypto.randomBytes(24).toString('hex'),name:clean(name),team,score:0,answer:null,online:true}; r.players.push(player);
    socket.join(c); socket.data.code=c; socket.emit('joined',{code:c,token:player.token}); send(r);
  });
  socket.on('resume', ({token}={}) => {
    if(!token) return;
    for(const r of rooms.values()){
      const p=r.players.find(x=>x.token===token);
      if(!p) continue;
      const oldId=p.id;
      if(p.disconnectTimer) clearTimeout(p.disconnectTimer);
      p.disconnectTimer=null; p.id=socket.id; p.online=true;
      if(r.hostId===oldId) r.hostId=socket.id;
      socket.join(r.code); socket.data.code=r.code;
      socket.emit('resumed',{code:r.code,token}); send(r); return;
    }
    socket.emit('resumeFailed');
  });
  socket.on('start', ({count}={}) => {
    const r=rooms.get(socket.data.code); if(!r || r.hostId!==socket.id || r.phase!=='lobby' || r.players.length<(r.mode==='solo'?1:2)) return;
    const n=Math.max(5,Math.min(40,Number(count)||10));
    r.order=Array.from({length:QUESTIONS.length},(_,i)=>i).sort(()=>Math.random()-.5).slice(0,n);
    r.index=0; r.players.forEach(p=>{p.score=0;p.answer=null;}); r.phase='question'; send(r);
  });
  socket.on('answer', ({choice}={}) => {
    const r=rooms.get(socket.data.code); if(!r || r.phase!=='question' || !Number.isInteger(choice)) return;
    const p=r.players.find(x=>x.id===socket.id); if(!p || p.answer!==null || choice<0 || choice>3) return;
    p.answer=choice; if(choice===QUESTIONS[r.order[r.index]][2]) p.score++;
    if(r.players.every(x=>x.answer!==null)) { r.phase='reveal'; r.revealUntil=Date.now()+25000; send(r); r.timer=setTimeout(()=>nextQuestion(r),25000); }
    else send(r);
  });
  socket.on('reveal', () => {
    const r=rooms.get(socket.data.code); if(!r || r.hostId!==socket.id || r.phase!=='question') return;
    r.phase='reveal'; r.revealUntil=Date.now()+25000; send(r); r.timer=setTimeout(()=>nextQuestion(r),25000);
  });
  socket.on('next', () => {
    const r=rooms.get(socket.data.code); if(!r || r.hostId!==socket.id || r.phase!=='reveal' || Date.now()<(r.revealUntil||0)) return;
    if(r.timer) clearTimeout(r.timer); nextQuestion(r);
  });
  socket.on('disconnect', () => {
    const code=socket.data.code, r=rooms.get(code); if(!r) return;
    const p=r.players.find(x=>x.id===socket.id); if(!p) return;
    p.online=false;
    p.disconnectTimer=setTimeout(()=>{
      const current=rooms.get(code); if(!current) return;
      current.players=current.players.filter(x=>x.token!==p.token);
      if(!current.players.length){if(current.timer)clearTimeout(current.timer);rooms.delete(code);return;}
      if(current.hostId===socket.id){current.hostId=current.players[0].id;io.to(code).emit('notice','Ведущий не вернулся. Ведущим стал '+current.players[0].name+'.');}
      const active=current.players.filter(x=>x.online!==false);
      if(current.phase==='question' && active.length && active.every(x=>x.answer!==null)){current.phase='reveal';current.revealUntil=Date.now()+25000;send(current);current.timer=setTimeout(()=>nextQuestion(current),25000);} else send(current);
    },120000);
    const active=r.players.filter(x=>x.online!==false);
    if(r.phase==='question' && active.length && active.every(x=>x.answer!==null)){r.phase='reveal';r.revealUntil=Date.now()+25000;send(r);r.timer=setTimeout(()=>nextQuestion(r),25000);} else send(r);
  });
});
const port=process.env.PORT||3000; server.listen(port,'0.0.0.0',()=>console.log(`Aotearoa Quest online on ${port}`));
